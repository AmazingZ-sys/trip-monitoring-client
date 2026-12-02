import { app, session, shell } from 'electron';
import { autoUpdater, type ProgressInfo, type UpdateDownloadedEvent } from 'electron-updater';
import fs from 'node:fs';
import path from 'node:path';
import {
  formatUpdaterNetworkError,
  GITHUB_OWNER,
  GITHUB_REPO,
  GITHUB_RELEASES_API,
  GITHUB_RELEASES_PAGE,
  isPrereleaseVersion,
  normalizeUpdateProxyUrl,
  normalizeVersion,
  parseContentRangeTotal,
  pickPlatformAsset,
  resolveEffectiveProxyConfig,
  selectLatestRelease,
  type AppUpdateState,
  type GitHubReleaseItem,
  type UpdateInstallMode,
  type UpdatePreferences,
} from './update-utils';

const UPDATER_SESSION_PARTITION = 'electron-updater';
const CHECK_TIMEOUT_MS = 15_000;
const DOWNLOAD_STALL_TIMEOUT_MS = 30_000;
const MAX_DOWNLOAD_ATTEMPTS = 3;

interface RetryableError extends Error {
  retryable?: boolean;
}

function createRetryableError(message: string, retryable = true): RetryableError {
  const err = new Error(message) as RetryableError;
  err.retryable = retryable;
  return err;
}

function createAbortError(): Error {
  const err = new Error('The operation was aborted');
  err.name = 'AbortError';
  return err;
}

function safeUnlink(filePath: string): void {
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch {
    // ignore
  }
}

async function destroyWriteStream(stream: fs.WriteStream | null): Promise<void> {
  if (!stream) return;
  await new Promise<void>((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(guard);
      resolve();
    };
    const guard = setTimeout(done, 500);
    stream.once('close', done);
    try {
      stream.destroy();
    } catch {
      done();
    }
  });
}

function waitForRetryDelay(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(createAbortError());
  }
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function isRetryableDownloadError(err: unknown): boolean {
  if (err && typeof err === 'object' && 'retryable' in err) {
    return Boolean((err as RetryableError).retryable);
  }
  return true;
}

export interface AppUpdaterOptions {
  currentVersion: string;
  isPackaged: boolean;
  platform?: string;
  arch?: string;
  getPreferences: () => UpdatePreferences;
  savePreferences: (prefs: UpdatePreferences) => void;
  onStateChanged: (state: AppUpdateState) => void;
  onBeforeInstall: () => Promise<void>;
}

function sanitizeFilename(name: string): string {
  return path.basename(name).replace(/[<>:"/\\|?*\x00-\x1F]/g, '_');
}

export class AppUpdaterManager {
  private readonly platform: string;
  private readonly arch: string;
  private readonly supportsNativeAutoUpdate: boolean;
  private state: AppUpdateState;
  private checkInFlight: Promise<AppUpdateState> | null = null;
  private downloadAbort: AbortController | null = null;
  private activePartFile: string | null = null;
  private nativeWired = false;
  private nativeReady = false;
  private suppressNativeErrorEvent = false;

  constructor(private readonly options: AppUpdaterOptions) {
    this.platform = options.platform ?? process.platform;
    this.arch = options.arch ?? process.arch;
    this.supportsNativeAutoUpdate = Boolean(
      options.isPackaged &&
        ((this.platform === 'win32' && !process.env.PORTABLE_EXECUTABLE_FILE) ||
          (this.platform === 'linux' && Boolean(process.env.APPIMAGE))),
    );

    const prefs = options.getPreferences();
    this.state = {
      status: 'idle',
      currentVersion: normalizeVersion(options.currentVersion),
      platform: this.platform,
      arch: this.arch,
      installMode: this.defaultInstallMode(),
      autoCheckUpdates: prefs.autoCheckUpdates,
      allowPrerelease: prefs.allowPrerelease,
      proxyUrl: prefs.proxyUrl || '',
      latestVersion: null,
      releaseName: null,
      releaseNotes: null,
      releaseUrl: GITHUB_RELEASES_PAGE,
      publishedAt: null,
      isPrerelease: false,
      assetName: null,
      assetUrl: null,
      assetSize: null,
      progress: null,
      downloadedFilePath: null,
      checkedAt: null,
      error: null,
    };

    if (this.supportsNativeAutoUpdate) {
      this.wireNativeUpdater();
    }
  }

  private defaultInstallMode(): UpdateInstallMode {
    return this.supportsNativeAutoUpdate ? 'auto' : 'installer';
  }

  getState(): AppUpdateState {
    return {
      ...this.state,
      progress: this.state.progress ? { ...this.state.progress } : null,
    };
  }

  private updateState(patch: Partial<AppUpdateState>): AppUpdateState {
    this.state = {
      ...this.state,
      ...patch,
    };
    const snapshot = this.getState();
    this.options.onStateChanged(snapshot);
    return snapshot;
  }

  private getUpdaterSession(): Electron.Session {
    return session.fromPartition(UPDATER_SESSION_PARTITION, { cache: false });
  }

  private async applyUpdaterProxy(proxyUrl?: string): Promise<void> {
    const updaterSession = this.getUpdaterSession();
    const resolved = resolveEffectiveProxyConfig(proxyUrl ?? this.state.proxyUrl);
    if (resolved.mode === 'fixed_servers' && resolved.proxyRules) {
      await updaterSession.setProxy({
        mode: 'fixed_servers',
        proxyRules: resolved.proxyRules,
        proxyBypassRules: resolved.proxyBypassRules || '<local>',
      });
    } else {
      await updaterSession.setProxy({ mode: 'system' });
    }
  }

  private async fetchWithUpdaterSession(url: string, init: RequestInit): Promise<Response> {
    await this.applyUpdaterProxy();
    return (await this.getUpdaterSession().fetch(url, init)) as unknown as Response;
  }

  private wireNativeUpdater(): void {
    if (this.nativeWired) return;
    this.nativeWired = true;

    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.setFeedURL({
      provider: 'github',
      owner: GITHUB_OWNER,
      repo: GITHUB_REPO,
      releaseType: 'release',
    });

    autoUpdater.on('download-progress', (info: ProgressInfo) => {
      if (this.state.installMode !== 'auto') return;
      this.updateState({
        status: 'downloading',
        progress: {
          percent: Math.max(0, Math.min(100, info.percent)),
          transferred: info.transferred,
          total: info.total,
          bytesPerSecond: info.bytesPerSecond,
        },
        error: null,
      });
    });

    autoUpdater.on('update-downloaded', (event: UpdateDownloadedEvent) => {
      if (this.state.installMode !== 'auto') return;
      this.nativeReady = true;
      this.updateState({
        status: 'downloaded',
        downloadedFilePath: event.downloadedFile || null,
        progress: {
          percent: 100,
          transferred: this.state.assetSize || 0,
          total: this.state.assetSize || 0,
          bytesPerSecond: 0,
        },
        error: null,
      });
    });

    autoUpdater.on('error', (err: Error) => {
      if (this.suppressNativeErrorEvent) return;
      if (this.state.status === 'downloading' && this.state.installMode === 'auto') {
        this.updateState({
          status: 'error',
          error: formatUpdaterNetworkError(err, '自动更新下载失败'),
        });
      }
    });
  }

  setPreferences(next: Partial<UpdatePreferences>): AppUpdateState {
    const current = this.options.getPreferences();
    let nextProxyUrl = current.proxyUrl || '';
    if (typeof next.proxyUrl === 'string') {
      const parsed = normalizeUpdateProxyUrl(next.proxyUrl);
      if (!parsed.valid) {
        return this.updateState({
          error: parsed.error || '代理地址格式无效',
        });
      }
      nextProxyUrl = parsed.normalized;
    }

    const merged: UpdatePreferences = {
      autoCheckUpdates:
        typeof next.autoCheckUpdates === 'boolean' ? next.autoCheckUpdates : current.autoCheckUpdates,
      allowPrerelease:
        typeof next.allowPrerelease === 'boolean' ? next.allowPrerelease : current.allowPrerelease,
      proxyUrl: nextProxyUrl,
    };
    this.options.savePreferences(merged);
    void this.applyUpdaterProxy(merged.proxyUrl).catch(() => {});
    return this.updateState({
      autoCheckUpdates: merged.autoCheckUpdates,
      allowPrerelease: merged.allowPrerelease,
      proxyUrl: merged.proxyUrl,
      error: null,
    });
  }

  async checkForUpdates(opts?: { silent?: boolean }): Promise<AppUpdateState> {
    if (this.checkInFlight) {
      return this.checkInFlight;
    }

    const silent = Boolean(opts?.silent);
    if (this.state.status === 'downloading') {
      return this.getState();
    }

    this.checkInFlight = this.runCheck(silent).finally(() => {
      this.checkInFlight = null;
    });
    return this.checkInFlight;
  }

  private async runCheck(silent: boolean): Promise<AppUpdateState> {
    const prefs = this.options.getPreferences();
    this.updateState({
      status: 'checking',
      autoCheckUpdates: prefs.autoCheckUpdates,
      allowPrerelease: prefs.allowPrerelease,
      proxyUrl: prefs.proxyUrl || '',
      error: null,
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS);

    try {
      const res = await this.fetchWithUpdaterSession(GITHUB_RELEASES_API, {
        signal: controller.signal,
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': `${GITHUB_REPO}/${this.state.currentVersion}`,
        },
      });
      if (!res.ok) {
        if (res.status === 403) {
          throw new Error('GitHub API 请求受限，请稍后重试或前往 Releases 页面查看');
        }
        throw new Error(`检查更新失败（HTTP ${res.status}）`);
      }

      const releases = (await res.json()) as GitHubReleaseItem[];
      const chosen = selectLatestRelease(releases, this.state.currentVersion, prefs.allowPrerelease);
      const checkedAt = Math.floor(Date.now() / 1000);

      if (!chosen) {
        return this.updateState({
          status: 'not-available',
          latestVersion: this.state.currentVersion,
          releaseName: null,
          releaseNotes: null,
          releaseUrl: GITHUB_RELEASES_PAGE,
          publishedAt: null,
          isPrerelease: isPrereleaseVersion(this.state.currentVersion),
          assetName: null,
          assetUrl: null,
          assetSize: null,
          progress: null,
          downloadedFilePath: null,
          checkedAt,
          error: null,
        });
      }

      const latestVersion = normalizeVersion(chosen.tag_name);
      const asset = pickPlatformAsset(chosen.assets, this.platform, this.arch);
      const isPre = Boolean(chosen.prerelease) || isPrereleaseVersion(latestVersion);
      this.nativeReady = false;

      return this.updateState({
        status: 'available',
        installMode: this.defaultInstallMode(),
        latestVersion,
        releaseName: chosen.name?.trim() || chosen.tag_name,
        releaseNotes: chosen.body?.trim() || '暂无更新说明',
        releaseUrl: chosen.html_url || GITHUB_RELEASES_PAGE,
        publishedAt: chosen.published_at || null,
        isPrerelease: isPre,
        assetName: asset?.name || null,
        assetUrl: asset?.browser_download_url || null,
        assetSize: typeof asset?.size === 'number' ? asset.size : null,
        progress: null,
        downloadedFilePath: null,
        checkedAt,
        error: null,
      });
    } catch (err) {
      const message = formatUpdaterNetworkError(err, '检查更新失败');
      if (silent) {
        return this.updateState({
          status: 'idle',
          checkedAt: Math.floor(Date.now() / 1000),
          error: null,
        });
      }
      return this.updateState({
        status: 'error',
        error: message,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  async downloadUpdate(): Promise<AppUpdateState> {
    if (this.state.status === 'downloading') {
      return this.getState();
    }

    if (
      !this.state.latestVersion ||
      !this.state.assetUrl ||
      this.state.status === 'not-available' ||
      this.state.status === 'idle'
    ) {
      const checked = await this.checkForUpdates({ silent: false });
      if (checked.status !== 'available') {
        return checked;
      }
    }

    if (this.supportsNativeAutoUpdate && this.state.installMode === 'auto') {
      this.suppressNativeErrorEvent = true;
      try {
        this.wireNativeUpdater();
        await this.applyUpdaterProxy();
        autoUpdater.allowPrerelease = this.state.allowPrerelease;
        this.updateState({
          status: 'downloading',
          progress: {
            percent: 0,
            transferred: 0,
            total: this.state.assetSize || 0,
            bytesPerSecond: 0,
          },
          error: null,
        });

        const checkResult = await autoUpdater.checkForUpdates();
        if (checkResult && checkResult.updateInfo) {
          await autoUpdater.downloadUpdate();
          return this.getState();
        }
      } catch {
        // Fall back to direct installer download if latest*.yml is missing or autoUpdater fails
        this.updateState({ installMode: 'installer' });
      } finally {
        this.suppressNativeErrorEvent = false;
      }
    }

    return this.downloadInstallerDirect();
  }

  private async downloadInstallerDirect(): Promise<AppUpdateState> {
    const assetUrl = this.state.assetUrl;
    const assetName = this.state.assetName;
    if (!assetUrl || !assetName) {
      return this.updateState({
        status: 'error',
        error: '当前版本未找到适配本机架构的安装包，请前往 GitHub Releases 手动下载',
      });
    }

    const downloadsDir = app.getPath('downloads');
    fs.mkdirSync(downloadsDir, { recursive: true });
    const safeName = sanitizeFilename(assetName);
    const destPath = path.join(downloadsDir, safeName);
    const partPath = `${destPath}.part`;

    if (fs.existsSync(destPath) && this.state.assetSize && fs.statSync(destPath).size === this.state.assetSize) {
      return this.updateState({
        status: 'downloaded',
        installMode: 'installer',
        downloadedFilePath: destPath,
        progress: {
          percent: 100,
          transferred: this.state.assetSize,
          total: this.state.assetSize,
          bytesPerSecond: 0,
        },
        error: null,
      });
    }

    if (fs.existsSync(partPath) && this.state.assetSize && fs.statSync(partPath).size >= this.state.assetSize) {
      safeUnlink(partPath);
    }

    const downloadAbort = new AbortController();
    this.downloadAbort = downloadAbort;
    this.activePartFile = partPath;

    try {
      for (let attempt = 1; attempt <= MAX_DOWNLOAD_ATTEMPTS; attempt++) {
        let resumeOffset = 0;
        if (fs.existsSync(partPath)) {
          const existingSize = fs.statSync(partPath).size;
          if (existingSize > 0 && (!this.state.assetSize || existingSize < this.state.assetSize)) {
            resumeOffset = existingSize;
          } else if (existingSize > 0) {
            safeUnlink(partPath);
          }
        }

        const attemptController = new AbortController();
        const onOuterAbort = () => attemptController.abort();
        downloadAbort.signal.addEventListener('abort', onOuterAbort, { once: true });

        let stallTimer: ReturnType<typeof setTimeout> | null = null;
        let timedOut = false;
        const clearStallTimer = () => {
          if (stallTimer) {
            clearTimeout(stallTimer);
            stallTimer = null;
          }
        };
        const resetStallTimer = () => {
          clearStallTimer();
          stallTimer = setTimeout(() => {
            timedOut = true;
            attemptController.abort();
          }, DOWNLOAD_STALL_TIMEOUT_MS);
        };

        let fileStream: fs.WriteStream | null = null;

        try {
          const initialTotal = this.state.assetSize || 0;
          this.updateState({
            status: 'downloading',
            installMode: 'installer',
            progress: {
              percent: initialTotal > 0 ? Math.min(99.9, (resumeOffset / initialTotal) * 100) : 0,
              transferred: resumeOffset,
              total: initialTotal,
              bytesPerSecond: 0,
            },
            error: null,
          });

          const headers: Record<string, string> = {
            'User-Agent': `${GITHUB_REPO}/${this.state.currentVersion}`,
          };
          if (resumeOffset > 0) {
            headers.Range = `bytes=${resumeOffset}-`;
          }

          resetStallTimer();
          const res = await this.fetchWithUpdaterSession(assetUrl, {
            signal: attemptController.signal,
            headers,
          });
          resetStallTimer();

          if (res.status === 416 && resumeOffset > 0) {
            safeUnlink(partPath);
            throw createRetryableError('断点续传偏移无效，正在重新下载');
          }

          const contentRange = res.headers.get('content-range');
          const headerLen = Number(res.headers.get('content-length') || 0);
          let appendMode = false;
          let transferred = 0;
          let total = this.state.assetSize || 0;

          if (res.status === 206 && resumeOffset > 0 && res.body) {
            if (!contentRange || !contentRange.toLowerCase().startsWith(`bytes ${resumeOffset}-`)) {
              safeUnlink(partPath);
              throw createRetryableError('服务端返回的断点续传范围不匹配，正在重新下载');
            }
            appendMode = true;
            transferred = resumeOffset;
            const rangeTotal = parseContentRangeTotal(contentRange);
            total = rangeTotal || (headerLen > 0 ? resumeOffset + headerLen : this.state.assetSize || 0);
          } else if (res.ok && res.body) {
            appendMode = false;
            transferred = 0;
            total = headerLen > 0 ? headerLen : this.state.assetSize || 0;
          } else {
            const retryable = res.status >= 500 || res.status === 429 || res.status === 408;
            throw createRetryableError(`下载安装包失败（HTTP ${res.status}）`, retryable);
          }

          this.updateState({
            status: 'downloading',
            installMode: 'installer',
            progress: {
              percent: total > 0 ? Math.min(99.9, (transferred / total) * 100) : 0,
              transferred,
              total,
              bytesPerSecond: 0,
            },
            error: null,
          });

          fileStream = fs.createWriteStream(partPath, { flags: appendMode ? 'a' : 'w' });
          const reader = res.body.getReader();
          let lastEmit = Date.now();
          let lastBytes = transferred;

          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            resetStallTimer();
            if (value) {
              await new Promise<void>((resolve, reject) => {
                if (!fileStream!.write(value)) {
                  fileStream!.once('drain', resolve);
                  fileStream!.once('error', reject);
                } else {
                  resolve();
                }
              });
              transferred += value.byteLength;

              const now = Date.now();
              if (now - lastEmit >= 200) {
                const elapsedSec = Math.max(0.05, (now - lastEmit) / 1000);
                const speed = Math.round((transferred - lastBytes) / elapsedSec);
                const percent = total > 0 ? Math.min(99.9, (transferred / total) * 100) : 0;
                this.updateState({
                  status: 'downloading',
                  progress: {
                    percent,
                    transferred,
                    total,
                    bytesPerSecond: speed,
                  },
                });
                lastEmit = now;
                lastBytes = transferred;
              }
            }
          }

          clearStallTimer();
          await new Promise<void>((resolve, reject) => {
            fileStream!.end(() => resolve());
            fileStream!.once('error', reject);
          });
          fileStream = null;

          if (total > 0 && transferred < total) {
            throw createRetryableError(`下载连接提前断开（已接收 ${transferred}/${total} 字节）`);
          }

          safeUnlink(destPath);
          fs.renameSync(partPath, destPath);
          this.activePartFile = null;

          return this.updateState({
            status: 'downloaded',
            installMode: 'installer',
            downloadedFilePath: destPath,
            progress: {
              percent: 100,
              transferred,
              total: total || transferred,
              bytesPerSecond: 0,
            },
            error: null,
          });
        } catch (err) {
          clearStallTimer();
          await destroyWriteStream(fileStream);
          fileStream = null;

          if (downloadAbort.signal.aborted) {
            safeUnlink(partPath);
            if (this.activePartFile === partPath) {
              this.activePartFile = null;
            }
            return this.updateState({
              status: 'available',
              progress: null,
              error: null,
            });
          }

          if (isRetryableDownloadError(err) && attempt < MAX_DOWNLOAD_ATTEMPTS) {
            try {
              await waitForRetryDelay(attempt * 1500, downloadAbort.signal);
              continue;
            } catch {
              safeUnlink(partPath);
              if (this.activePartFile === partPath) {
                this.activePartFile = null;
              }
              return this.updateState({
                status: 'available',
                progress: null,
                error: null,
              });
            }
          }

          return this.updateState({
            status: 'error',
            progress: null,
            error: timedOut
              ? '下载安装包超时（长时间无数据返回），请检查网络或代理设置'
              : formatUpdaterNetworkError(err, '下载更新失败'),
          });
        } finally {
          clearStallTimer();
          downloadAbort.signal.removeEventListener('abort', onOuterAbort);
        }
      }

      return this.updateState({
        status: 'error',
        progress: null,
        error: '下载更新失败，请重试',
      });
    } finally {
      if (this.downloadAbort === downloadAbort) {
        this.downloadAbort = null;
      }
    }
  }

  cancelDownload(): AppUpdateState {
    if (this.downloadAbort) {
      this.downloadAbort.abort();
      this.downloadAbort = null;
    }
    if (this.activePartFile && fs.existsSync(this.activePartFile)) {
      try {
        fs.unlinkSync(this.activePartFile);
      } catch {
        // ignore
      }
      this.activePartFile = null;
    }
    return this.updateState({
      status: this.state.latestVersion && this.state.latestVersion !== this.state.currentVersion ? 'available' : 'idle',
      progress: null,
      error: null,
    });
  }

  async installUpdate(): Promise<{ ok: boolean; error?: string }> {
    if (this.state.installMode === 'auto' && this.nativeReady) {
      await this.options.onBeforeInstall();
      setImmediate(() => {
        autoUpdater.quitAndInstall(false, true);
      });
      return { ok: true };
    }

    const filePath = this.state.downloadedFilePath;
    if (!filePath || !fs.existsSync(filePath)) {
      return { ok: false, error: '未找到已下载的安装包文件' };
    }
    const openError = await shell.openPath(filePath);
    if (openError) {
      return { ok: false, error: openError };
    }
    return { ok: true };
  }

  revealDownloadedFile(): boolean {
    const filePath = this.state.downloadedFilePath;
    if (!filePath || !fs.existsSync(filePath)) return false;
    shell.showItemInFolder(filePath);
    return true;
  }
}
