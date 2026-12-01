import { app, BrowserWindow, Menu, Tray, ipcMain, nativeImage, safeStorage, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { LocalEngineManager } from './local-engine';
import { OTA_PLATFORM_IDS, type OtaPlatformId } from './ota-platforms';
import { OtaScraperManager } from './ota-scraper';
import { isPrereleaseVersion, type UpdatePreferences } from './update-utils';
import { AppUpdaterManager } from './updater';

interface DesktopConfig {
  mode: 'local' | 'remote';
  remoteUrl: string;
  autoCheckUpdates: boolean;
  allowPrerelease: boolean;
  otaEnabledPlatforms?: Partial<Record<OtaPlatformId, boolean>>;
  otaShowScraperWindow?: boolean;
}

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let engine: LocalEngineManager | null = null;
let otaScraper: OtaScraperManager | null = null;
let updater: AppUpdaterManager | null = null;
let isQuitting = false;

function configFilePath(): string {
  return path.join(app.getPath('userData'), 'desktop-config.json');
}

function tokenFilePath(): string {
  return path.join(app.getPath('userData'), 'desktop-token.bin');
}

function defaultAllowPrerelease(): boolean {
  return isPrereleaseVersion(app.getVersion());
}

function defaultOtaEnabledPlatforms(): Record<OtaPlatformId, boolean> {
  return {
    ctrip: true,
    fliggy: true,
    ly: true,
    qunar: true,
  };
}

function readConfig(): DesktopConfig {
  try {
    const raw = fs.readFileSync(configFilePath(), 'utf-8');
    const parsed = JSON.parse(raw) as Partial<DesktopConfig>;
    return {
      mode: parsed.mode === 'remote' ? 'remote' : 'local',
      remoteUrl: typeof parsed.remoteUrl === 'string' ? parsed.remoteUrl : '',
      autoCheckUpdates: typeof parsed.autoCheckUpdates === 'boolean' ? parsed.autoCheckUpdates : true,
      allowPrerelease:
        typeof parsed.allowPrerelease === 'boolean' ? parsed.allowPrerelease : defaultAllowPrerelease(),
      otaEnabledPlatforms:
        parsed.otaEnabledPlatforms && typeof parsed.otaEnabledPlatforms === 'object'
          ? { ...defaultOtaEnabledPlatforms(), ...parsed.otaEnabledPlatforms }
          : defaultOtaEnabledPlatforms(),
      otaShowScraperWindow:
        typeof parsed.otaShowScraperWindow === 'boolean' ? parsed.otaShowScraperWindow : false,
    };
  } catch {
    return {
      mode: 'local',
      remoteUrl: '',
      autoCheckUpdates: true,
      allowPrerelease: defaultAllowPrerelease(),
      otaEnabledPlatforms: defaultOtaEnabledPlatforms(),
      otaShowScraperWindow: false,
    };
  }
}

function writeConfig(config: DesktopConfig): void {
  fs.mkdirSync(app.getPath('userData'), { recursive: true });
  fs.writeFileSync(configFilePath(), JSON.stringify(config, null, 2), 'utf-8');
}

function readToken(): string | null {
  try {
    const buf = fs.readFileSync(tokenFilePath());
    if (safeStorage.isEncryptionAvailable()) {
      return safeStorage.decryptString(buf);
    }
    return buf.toString('utf-8');
  } catch {
    return null;
  }
}

function writeToken(token: string | null): void {
  const file = tokenFilePath();
  if (!token) {
    if (fs.existsSync(file)) fs.unlinkSync(file);
    return;
  }
  fs.mkdirSync(app.getPath('userData'), { recursive: true });
  const content = safeStorage.isEncryptionAvailable()
    ? safeStorage.encryptString(token)
    : Buffer.from(token, 'utf-8');
  fs.writeFileSync(file, content);
}

function isSafeExternalUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

function resolveWebEntry(): string {
  const packagedEntry = path.join(app.getAppPath(), 'web-dist', 'index.html');
  if (fs.existsSync(packagedEntry)) return packagedEntry;
  return path.resolve(__dirname, '../../web/dist/index.html');
}

function resolveWindowIcon(): Electron.NativeImage | undefined {
  const iconPath = path.resolve(__dirname, '../build/icon.png');
  if (!fs.existsSync(iconPath)) return undefined;
  const img = nativeImage.createFromPath(iconPath);
  return img.isEmpty() ? undefined : img;
}

function resolveTrayIcon(): Electron.NativeImage {
  if (process.platform === 'darwin') {
    const templatePath = path.resolve(__dirname, '../build/tray-iconTemplate.png');
    if (fs.existsSync(templatePath)) {
      const img = nativeImage.createFromPath(templatePath);
      if (!img.isEmpty()) {
        img.setTemplateImage(true);
        return img;
      }
    }
  }
  const iconPath = path.resolve(__dirname, '../build/tray-icon.png');
  if (fs.existsSync(iconPath)) {
    const img = nativeImage.createFromPath(iconPath);
    if (!img.isEmpty()) return img;
  }
  return nativeImage.createEmpty();
}

function showMainWindow(): void {
  if (!mainWindow) createWindow();
  mainWindow?.show();
  mainWindow?.focus();
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 380,
    minHeight: 600,
    title: '出行票价监控',
    icon: resolveWindowIcon(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) {
      shell.openExternal(url).catch(() => {});
    }
    return { action: 'deny' };
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    mainWindow.loadURL(devUrl).catch(() => {});
  } else {
    mainWindow.loadFile(resolveWebEntry()).catch(() => {});
  }

  mainWindow.on('close', (event) => {
    if (!isQuitting && tray) {
      event.preventDefault();
      mainWindow?.hide();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function setupTray(): void {
  const icon = resolveTrayIcon();
  try {
    tray = new Tray(icon);
  } catch {
    tray = null;
    return;
  }
  tray.setToolTip('出行票价监控');
  const menu = Menu.buildFromTemplate([
    {
      label: '打开监控面板',
      click: () => {
        showMainWindow();
      },
    },
    {
      label: '立即触发一次查询',
      click: async () => {
        const status = engine?.getStatus();
        if (status?.serverUrl) {
          await fetch(`${status.serverUrl}/api/check`, {
            method: 'POST',
            headers: { 'X-Farewatch': '1' },
          }).catch(() => {});
        }
      },
    },
    {
      label: '检查更新…',
      click: () => {
        showMainWindow();
        mainWindow?.webContents.send('desktop:open-update-dialog');
        updater?.checkForUpdates({ silent: false }).catch(() => {});
      },
    },
    { type: 'separator' },
    {
      label: '退出',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(menu);
  tray.on('double-click', () => {
    showMainWindow();
  });
}

function registerIpc(): void {
  ipcMain.handle('desktop:get-version', () => app.getVersion());
  ipcMain.handle('desktop:get-engine-url', async () => {
    if (!engine) return null;
    const status = engine.getStatus();
    if (status.running && status.serverUrl) return status.serverUrl;
    const started = await engine.start();
    return started.serverUrl;
  });
  ipcMain.handle('desktop:get-engine-status', () => engine?.getStatus() ?? {
    running: false,
    serverUrl: null,
    scraperUrl: null,
    error: '未初始化',
  });
  ipcMain.handle('desktop:restart-engine', async () => {
    if (!engine) return { running: false, serverUrl: null, scraperUrl: null, error: '未初始化' };
    return engine.start();
  });
  ipcMain.handle('desktop:get-config', () => {
    const cfg = readConfig();
    return { mode: cfg.mode, remoteUrl: cfg.remoteUrl };
  });
  ipcMain.handle('desktop:set-config', async (_event, config: { mode: 'local' | 'remote'; remoteUrl: string }) => {
    const prev = readConfig();
    const next: DesktopConfig = {
      ...prev,
      mode: config.mode === 'remote' ? 'remote' : 'local',
      remoteUrl: typeof config.remoteUrl === 'string' ? config.remoteUrl : '',
    };
    writeConfig(next);
    if (next.mode === 'local' && engine && !engine.getStatus().running) {
      await engine.start();
    }
  });
  ipcMain.handle('desktop:get-token', () => readToken());
  ipcMain.handle('desktop:set-token', (_event, token: string | null) => writeToken(token));
  ipcMain.handle('desktop:open-external', async (_event, url: string) => {
    if (!isSafeExternalUrl(url)) return false;
    await shell.openExternal(url);
    return true;
  });

  // Version & auto-update IPC
  ipcMain.handle('desktop:get-update-state', () => updater?.getState() ?? null);
  ipcMain.handle('desktop:check-updates', async () => {
    if (!updater) return null;
    return updater.checkForUpdates({ silent: false });
  });
  ipcMain.handle('desktop:download-update', async () => {
    if (!updater) return null;
    return updater.downloadUpdate();
  });
  ipcMain.handle('desktop:cancel-update-download', () => updater?.cancelDownload() ?? null);
  ipcMain.handle('desktop:install-update', async () => {
    if (!updater) return { ok: false, error: '更新管理器未初始化' };
    return updater.installUpdate();
  });
  ipcMain.handle('desktop:reveal-update-file', () => updater?.revealDownloadedFile() ?? false);
  ipcMain.handle('desktop:set-update-prefs', (_event, prefs: Partial<UpdatePreferences>) => {
    if (!updater) return null;
    return updater.setPreferences(prefs);
  });

  // Built-in OTA login & scraper IPC
  ipcMain.handle('desktop:ota-get-status', async () => {
    if (!otaScraper) return null;
    return otaScraper.refreshLoginStates();
  });
  ipcMain.handle('desktop:ota-open-login', async (_event, platformId: OtaPlatformId) => {
    if (!otaScraper || !OTA_PLATFORM_IDS.includes(platformId)) return null;
    return otaScraper.openLoginWindow(platformId);
  });
  ipcMain.handle('desktop:ota-logout', async (_event, platformId: OtaPlatformId) => {
    if (!otaScraper || !OTA_PLATFORM_IDS.includes(platformId)) return null;
    return otaScraper.logoutPlatform(platformId);
  });
  ipcMain.handle('desktop:ota-set-enabled', (_event, platformId: OtaPlatformId, enabled: boolean) => {
    if (!otaScraper || !OTA_PLATFORM_IDS.includes(platformId)) return null;
    return otaScraper.setPlatformEnabled(platformId, enabled);
  });
  ipcMain.handle('desktop:ota-set-show-window', (_event, show: boolean) => {
    if (!otaScraper) return null;
    return otaScraper.setShowScraperWindow(show);
  });
  ipcMain.handle(
    'desktop:ota-test-scrape',
    async (
      _event,
      params: {
        from: string;
        to: string;
        date: string;
        fromName?: string;
        toName?: string;
        fromAirports?: string[];
        toAirports?: string[];
        platforms?: OtaPlatformId[];
      },
    ) => {
      if (!otaScraper) return { ok: false, offers: [], state: null, error: '采集器未初始化' };
      const req = {
        from: (params.from || 'KMG').toUpperCase(),
        to: (params.to || 'BJS').toUpperCase(),
        date: params.date,
        fromName: params.fromName || params.from || '昆明',
        toName: params.toName || params.to || '北京',
        fromAirports: params.fromAirports,
        toAirports: params.toAirports,
      };
      const result = await otaScraper.scrape(req, params.platforms);
      const scraperUrl = engine?.getStatus().scraperUrl;
      if (scraperUrl && result.offers.length > 0) {
        await fetch(`${scraperUrl}/api/offers`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            from: req.from,
            to: req.to,
            date: req.date,
            from_airports: req.fromAirports,
            to_airports: req.toAirports,
            offers: result.offers,
          }),
        }).catch(() => {});
      }
      return { ok: true, ...result };
    },
  );
}

app.whenReady().then(async () => {
  const repoRoot = path.resolve(__dirname, '../../..');
  otaScraper = new OtaScraperManager({
    getPreferences: () => {
      const latest = readConfig();
      return {
        enabledPlatforms: { ...defaultOtaEnabledPlatforms(), ...(latest.otaEnabledPlatforms || {}) },
        showScraperWindow: Boolean(latest.otaShowScraperWindow),
      };
    },
    savePreferences: (prefs) => {
      const latest = readConfig();
      writeConfig({
        ...latest,
        otaEnabledPlatforms: prefs.enabledPlatforms,
        otaShowScraperWindow: prefs.showScraperWindow,
      });
    },
    onStatusChanged: (state) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('desktop:ota-status', state);
      }
    },
  });
  await otaScraper.startCallbackServer();

  engine = new LocalEngineManager(
    app.isPackaged,
    app.getPath('userData'),
    repoRoot,
    () => otaScraper?.getCallbackConfig() ?? null,
  );
  const cfg = readConfig();
  if (cfg.mode === 'local') {
    await engine.start();
  }

  updater = new AppUpdaterManager({
    currentVersion: app.getVersion(),
    isPackaged: app.isPackaged,
    getPreferences: () => {
      const latest = readConfig();
      return {
        autoCheckUpdates: latest.autoCheckUpdates,
        allowPrerelease: latest.allowPrerelease,
      };
    },
    savePreferences: (prefs) => {
      const latest = readConfig();
      writeConfig({
        ...latest,
        autoCheckUpdates: prefs.autoCheckUpdates,
        allowPrerelease: prefs.allowPrerelease,
      });
    },
    onStateChanged: (state) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('desktop:update-status', state);
      }
    },
    onBeforeInstall: async () => {
      isQuitting = true;
      if (otaScraper) {
        await otaScraper.stopCallbackServer();
      }
      if (engine) {
        await engine.stop();
      }
    },
  });

  registerIpc();
  createWindow();
  setupTray();

  if (cfg.autoCheckUpdates) {
    setTimeout(() => {
      updater?.checkForUpdates({ silent: true }).catch(() => {});
    }, 5000);
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    } else {
      mainWindow?.show();
    }
  });
});

app.on('before-quit', async (event) => {
  if (isQuitting) return;
  isQuitting = true;
  if (engine || otaScraper) {
    event.preventDefault();
    if (otaScraper) await otaScraper.stopCallbackServer();
    if (engine) await engine.stop();
    app.quit();
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && !tray) {
    app.quit();
  }
});
