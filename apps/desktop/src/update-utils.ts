export const GITHUB_OWNER = 'AmazingZ-sys';
export const GITHUB_REPO = 'trip-monitoring-client';
export const GITHUB_RELEASES_PAGE = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases`;
export const GITHUB_RELEASES_API = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases?per_page=20`;

export type UpdateStatusKind =
  | 'idle'
  | 'checking'
  | 'available'
  | 'not-available'
  | 'downloading'
  | 'downloaded'
  | 'error';

export type UpdateInstallMode = 'auto' | 'installer';

export interface UpdateProgress {
  percent: number;
  transferred: number;
  total: number;
  bytesPerSecond: number;
}

export interface UpdatePreferences {
  autoCheckUpdates: boolean;
  allowPrerelease: boolean;
  proxyUrl: string;
}

export interface AppUpdateState {
  status: UpdateStatusKind;
  currentVersion: string;
  platform: string;
  arch: string;
  installMode: UpdateInstallMode;
  autoCheckUpdates: boolean;
  allowPrerelease: boolean;
  proxyUrl: string;
  latestVersion: string | null;
  releaseName: string | null;
  releaseNotes: string | null;
  releaseUrl: string | null;
  publishedAt: string | null;
  isPrerelease: boolean;
  assetName: string | null;
  assetUrl: string | null;
  assetSize: number | null;
  progress: UpdateProgress | null;
  downloadedFilePath: string | null;
  checkedAt: number | null;
  error: string | null;
}

export interface GitHubReleaseAsset {
  name: string;
  browser_download_url: string;
  size?: number;
}

export interface GitHubReleaseItem {
  tag_name: string;
  name?: string | null;
  body?: string | null;
  html_url?: string;
  draft?: boolean;
  prerelease?: boolean;
  published_at?: string | null;
  assets?: GitHubReleaseAsset[];
}

export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

export function normalizeVersion(raw: string): string {
  return raw.trim().replace(/^v/i, '');
}

export function parseSemver(raw: string): ParsedSemver | null {
  const cleaned = normalizeVersion(raw).split('+')[0];
  const match = cleaned.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.').filter(Boolean) : [],
  };
}

export function isPrereleaseVersion(raw: string): boolean {
  const parsed = parseSemver(raw);
  return Boolean(parsed && parsed.prerelease.length > 0);
}

/**
 * Returns >0 if `a > b`, <0 if `a < b`, 0 if equal (per SemVer 2.0.0).
 */
export function compareSemver(aRaw: string, bRaw: string): number {
  const a = parseSemver(aRaw);
  const b = parseSemver(bRaw);
  if (!a || !b) {
    return normalizeVersion(aRaw).localeCompare(normalizeVersion(bRaw));
  }
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  if (a.patch !== b.patch) return a.patch - b.patch;

  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
  if (a.prerelease.length === 0) return 1; // stable > prerelease
  if (b.prerelease.length === 0) return -1;

  const len = Math.max(a.prerelease.length, b.prerelease.length);
  for (let i = 0; i < len; i++) {
    const segA = a.prerelease[i];
    const segB = b.prerelease[i];
    if (segA === undefined) return -1;
    if (segB === undefined) return 1;

    const numA = /^\d+$/.test(segA) ? Number(segA) : null;
    const numB = /^\d+$/.test(segB) ? Number(segB) : null;

    if (numA !== null && numB !== null) {
      if (numA !== numB) return numA - numB;
    } else if (numA !== null) {
      return -1; // numeric < non-numeric
    } else if (numB !== null) {
      return 1;
    } else {
      const cmp = segA.localeCompare(segB);
      if (cmp !== 0) return cmp;
    }
  }
  return 0;
}

export function selectLatestRelease(
  releases: GitHubReleaseItem[],
  currentVersion: string,
  allowPrerelease: boolean,
): GitHubReleaseItem | null {
  const candidates = releases.filter((rel) => {
    if (!rel || rel.draft) return false;
    const ver = normalizeVersion(rel.tag_name || '');
    if (!parseSemver(ver)) return false;
    const isPre = Boolean(rel.prerelease) || isPrereleaseVersion(ver);
    if (!allowPrerelease && isPre) return false;
    return true;
  });

  if (candidates.length === 0) return null;

  candidates.sort((a, b) => compareSemver(b.tag_name, a.tag_name));
  const best = candidates[0];
  if (compareSemver(best.tag_name, currentVersion) > 0) {
    return best;
  }
  return null;
}

export function pickPlatformAsset(
  assets: GitHubReleaseAsset[] | undefined,
  platform: string,
  arch: string,
): GitHubReleaseAsset | null {
  if (!assets || assets.length === 0) return null;

  const findBy = (pred: (name: string) => boolean) =>
    assets.find((asset) => {
      const name = asset.name.toLowerCase();
      if (name.endsWith('.blockmap') || name.endsWith('.yml')) return false;
      return pred(name);
    }) ?? null;

  if (platform === 'darwin') {
    const isArm = arch === 'arm64';
    if (isArm) {
      return (
        findBy((n) => n.includes('mac-arm64') && n.endsWith('.dmg')) ||
        findBy((n) => n.includes('arm64') && n.endsWith('.dmg')) ||
        findBy((n) => n.includes('mac-arm64') && n.endsWith('.zip')) ||
        findBy((n) => n.includes('arm64') && n.endsWith('.zip'))
      );
    }
    return (
      findBy((n) => n.includes('mac-x64') && n.endsWith('.dmg')) ||
      findBy((n) => n.includes('x64') && n.endsWith('.dmg')) ||
      findBy((n) => n.includes('mac-x64') && n.endsWith('.zip')) ||
      findBy((n) => n.includes('x64') && n.endsWith('.zip'))
    );
  }

  if (platform === 'win32') {
    return (
      findBy((n) => n.includes('win-x64-setup') && n.endsWith('.exe')) ||
      findBy((n) => n.includes('setup') && n.endsWith('.exe')) ||
      findBy((n) => n.includes('win-x64-portable') && n.endsWith('.exe')) ||
      findBy((n) => n.endsWith('.exe'))
    );
  }

  if (platform === 'linux') {
    return (
      findBy((n) => n.endsWith('.appimage')) ||
      findBy((n) => n.endsWith('.deb'))
    );
  }

  return null;
}

export function formatPlatformLabel(platform: string, arch: string): string {
  if (platform === 'darwin') {
    return arch === 'arm64' ? 'macOS (Apple Silicon)' : 'macOS (Intel x64)';
  }
  if (platform === 'win32') {
    return `Windows (${arch})`;
  }
  if (platform === 'linux') {
    return `Linux (${arch})`;
  }
  return `${platform} (${arch})`;
}

export interface NormalizedProxyResult {
  valid: boolean;
  normalized: string;
  proxyRules: string;
  error?: string;
}

const ALLOWED_PROXY_PROTOCOLS = new Set(['http:', 'https:', 'socks4:', 'socks5:', 'socks:']);

/**
 * Validates and normalizes a user-supplied or environment proxy URL for Chromium `setProxy`.
 */
export function normalizeUpdateProxyUrl(raw: string | null | undefined): NormalizedProxyResult {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed) {
    return { valid: true, normalized: '', proxyRules: '' };
  }

  const candidate = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed) ? trimmed : `http://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return {
      valid: false,
      normalized: '',
      proxyRules: '',
      error: '代理地址格式无效，请使用 http://、https:// 或 socks5://，例如 http://127.0.0.1:7890',
    };
  }

  const protocol = parsed.protocol.toLowerCase();
  if (!ALLOWED_PROXY_PROTOCOLS.has(protocol) || !parsed.hostname) {
    return {
      valid: false,
      normalized: '',
      proxyRules: '',
      error: '代理地址格式无效，请使用 http://、https:// 或 socks5://，例如 http://127.0.0.1:7890',
    };
  }

  if (parsed.username || parsed.password) {
    return {
      valid: false,
      normalized: '',
      proxyRules: '',
      error: '暂不支持带认证信息的代理地址，请使用本地代理（如 http://127.0.0.1:7890）',
    };
  }

  const scheme = protocol === 'socks:' ? 'socks5:' : protocol;
  const clean = `${scheme}//${parsed.host}`;
  return { valid: true, normalized: clean, proxyRules: clean };
}

export interface EffectiveProxyConfig {
  mode: 'fixed_servers' | 'system';
  proxyRules?: string;
  proxyBypassRules?: string;
  source: 'custom' | 'env' | 'system';
  displayUrl: string;
}

const PROXY_ENV_KEYS = ['HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy', 'HTTP_PROXY', 'http_proxy'] as const;

/**
 * Resolves the effective proxy config in priority order: custom setting -> env vars -> OS system proxy.
 */
export function resolveEffectiveProxyConfig(
  userProxyUrl: string | null | undefined,
  env: Record<string, string | undefined> = process.env,
): EffectiveProxyConfig {
  const userTrimmed = typeof userProxyUrl === 'string' ? userProxyUrl.trim() : '';
  if (userTrimmed) {
    const parsed = normalizeUpdateProxyUrl(userTrimmed);
    if (parsed.valid && parsed.normalized) {
      return {
        mode: 'fixed_servers',
        proxyRules: parsed.proxyRules,
        proxyBypassRules: '<local>',
        source: 'custom',
        displayUrl: parsed.normalized,
      };
    }
  }

  for (const key of PROXY_ENV_KEYS) {
    const envVal = env[key]?.trim();
    if (!envVal) continue;
    const parsed = normalizeUpdateProxyUrl(envVal);
    if (parsed.valid && parsed.normalized) {
      return {
        mode: 'fixed_servers',
        proxyRules: parsed.proxyRules,
        proxyBypassRules: '<local>',
        source: 'env',
        displayUrl: parsed.normalized,
      };
    }
  }

  return {
    mode: 'system',
    source: 'system',
    displayUrl: '',
  };
}

/**
 * Extracts total byte size from an HTTP `Content-Range` response header (e.g. `bytes 100-999/1000`).
 */
export function parseContentRangeTotal(header: string | null | undefined): number | null {
  if (!header) return null;
  const match = header.trim().match(/^bytes\s+\d+-\d+\/(\d+)$/i);
  if (!match) return null;
  const total = Number(match[1]);
  return Number.isInteger(total) && total > 0 ? total : null;
}

function extractErrorDetails(err: unknown): { message: string; code: string; causeMessage: string; causeCode: string } {
  if (err instanceof Error) {
    const anyErr = err as Error & { code?: unknown; cause?: unknown };
    const code = typeof anyErr.code === 'string' ? anyErr.code : '';
    let causeMessage = '';
    let causeCode = '';
    const cause = anyErr.cause;
    if (cause && typeof cause === 'object') {
      const c = cause as { message?: unknown; code?: unknown };
      if (typeof c.message === 'string') causeMessage = c.message;
      if (typeof c.code === 'string') causeCode = c.code;
    }
    return { message: err.message || '', code, causeMessage, causeCode };
  }
  if (err && typeof err === 'object') {
    const obj = err as { message?: unknown; code?: unknown };
    return {
      message: typeof obj.message === 'string' ? obj.message : '',
      code: typeof obj.code === 'string' ? obj.code : '',
      causeMessage: '',
      causeCode: '',
    };
  }
  return { message: typeof err === 'string' ? err : '', code: '', causeMessage: '', causeCode: '' };
}

function findMatchedCode(combined: string, candidates: string[]): string {
  for (const candidate of candidates) {
    if (combined.includes(candidate)) {
      return candidate;
    }
  }
  return '';
}

/**
 * Formats Chromium `net::ERR_*` and Node network errors into actionable Chinese messages.
 */
export function formatUpdaterNetworkError(err: unknown, fallbackMessage = '请求失败'): string {
  const details = extractErrorDetails(err);
  const combined = [details.code, details.causeCode, details.message, details.causeMessage].filter(Boolean).join(' ');

  const proxyCode = findMatchedCode(combined, [
    'ERR_PROXY_CONNECTION_FAILED',
    'ERR_TUNNEL_CONNECTION_FAILED',
    'ERR_SOCKS_CONNECTION_FAILED',
  ]);
  if (proxyCode) {
    return `代理连接失败，请检查系统代理或自定义代理是否已启动（${proxyCode}）`;
  }

  const timeoutCode = findMatchedCode(combined, [
    'ERR_CONNECTION_TIMED_OUT',
    'ERR_TIMED_OUT',
    'ETIMEDOUT',
    'UND_ERR_CONNECT_TIMEOUT',
  ]);
  if (timeoutCode) {
    return `连接 GitHub 超时，请检查网络或代理设置（${timeoutCode}）`;
  }

  if (err instanceof Error && err.name === 'AbortError') {
    return '连接 GitHub 超时，请检查网络或代理设置';
  }

  const refusedCode = findMatchedCode(combined, ['ERR_CONNECTION_REFUSED', 'ECONNREFUSED']);
  if (refusedCode) {
    return `连接被拒绝，请检查代理端口或网络设置（${refusedCode}）`;
  }

  const resetCode = findMatchedCode(combined, [
    'ERR_CONNECTION_RESET',
    'ERR_CONNECTION_CLOSED',
    'ERR_NETWORK_CHANGED',
    'ECONNRESET',
  ]);
  if (resetCode) {
    return `网络连接中断，请检查网络或代理稳定性后重试（${resetCode}）`;
  }

  const dnsCode = findMatchedCode(combined, ['ERR_NAME_NOT_RESOLVED', 'ENOTFOUND']);
  if (dnsCode) {
    return `域名解析失败，请检查 DNS 或代理设置（${dnsCode}）`;
  }

  if (combined.includes('ERR_INTERNET_DISCONNECTED')) {
    return '当前无网络连接，请检查网络状态';
  }

  const certMatch = combined.match(/(ERR_CERT_[A-Z0-9_]+|UNABLE_TO_VERIFY_LEAF_SIGNATURE|CERT_HAS_EXPIRED)/);
  if (certMatch) {
    return `SSL 证书校验失败，请检查代理配置或系统时间（${certMatch[1]}）`;
  }

  if (details.message && details.message !== 'fetch failed') {
    return details.message;
  }

  if (details.message === 'fetch failed' && (details.causeMessage || details.causeCode)) {
    const suffix = [details.causeCode, details.causeMessage].filter(Boolean).join(': ');
    return `${fallbackMessage}（${suffix}）`;
  }

  return details.message || fallbackMessage;
}
