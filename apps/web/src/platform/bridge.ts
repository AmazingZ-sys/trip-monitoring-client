import {
  safeHttpsUrl,
  type OtaManagerState,
  type OtaPlatformId,
} from '@farewatch/shared';

export type ConnectionMode = 'local' | 'remote';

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
}

export interface AppUpdateState {
  status: UpdateStatusKind;
  currentVersion: string;
  platform: string;
  arch: string;
  installMode: UpdateInstallMode;
  autoCheckUpdates: boolean;
  allowPrerelease: boolean;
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

export interface DesktopBridge {
  isDesktop: boolean;
  platform: string;
  arch?: string;
  getVersion(): Promise<string>;
  getLocalEngineUrl(): Promise<string | null>;
  getLocalEngineStatus(): Promise<{
    running: boolean;
    serverUrl: string | null;
    scraperUrl: string | null;
    error: string | null;
  }>;
  restartLocalEngine(): Promise<{
    running: boolean;
    serverUrl: string | null;
    scraperUrl: string | null;
    error: string | null;
  }>;
  getConfig(): Promise<{
    mode: ConnectionMode;
    remoteUrl: string;
  }>;
  setConfig(config: { mode: ConnectionMode; remoteUrl: string }): Promise<void>;
  getToken(): Promise<string | null>;
  setToken(token: string | null): Promise<void>;
  openExternal(url: string): Promise<boolean>;

  getUpdateState?(): Promise<AppUpdateState | null>;
  checkForUpdates?(): Promise<AppUpdateState | null>;
  downloadUpdate?(): Promise<AppUpdateState | null>;
  cancelUpdateDownload?(): Promise<AppUpdateState | null>;
  installUpdate?(): Promise<{ ok: boolean; error?: string }>;
  revealUpdateFile?(): Promise<boolean>;
  setUpdatePreferences?(prefs: Partial<UpdatePreferences>): Promise<AppUpdateState | null>;
  onUpdateStatus?(callback: (state: AppUpdateState) => void): () => void;
  onOpenUpdateDialog?(callback: () => void): () => void;

  getOtaStatus?(): Promise<OtaManagerState | null>;
  openOtaLogin?(platformId: OtaPlatformId): Promise<OtaManagerState | null>;
  logoutOtaPlatform?(platformId: OtaPlatformId): Promise<OtaManagerState | null>;
  setOtaPlatformEnabled?(platformId: OtaPlatformId, enabled: boolean): Promise<OtaManagerState | null>;
  setOtaShowWindow?(show: boolean): Promise<OtaManagerState | null>;
  testOtaScrape?(params: {
    from: string;
    to: string;
    date: string;
    fromName?: string;
    toName?: string;
    fromAirports?: string[];
    toAirports?: string[];
    platforms?: OtaPlatformId[];
  }): Promise<{ ok: boolean; offers: unknown[]; state: OtaManagerState | null; error?: string }>;
  onOtaStatus?(callback: (state: OtaManagerState) => void): () => void;
}

declare global {
  interface Window {
    desktopBridge?: DesktopBridge;
  }
}

const TOKEN_KEY = 'farewatch_auth_token';
const SERVER_URL_KEY = 'farewatch_server_url';

export const GITHUB_RELEASES_PAGE = 'https://github.com/AmazingZ-sys/trip-monitoring-client/releases';
export const GITHUB_RELEASES_API =
  'https://api.github.com/repos/AmazingZ-sys/trip-monitoring-client/releases?per_page=10';

export function isDesktopApp(): boolean {
  return Boolean(window.desktopBridge?.isDesktop);
}

export async function getAppVersion(): Promise<string> {
  if (window.desktopBridge?.isDesktop) {
    try {
      const ver = await window.desktopBridge.getVersion();
      if (ver) return ver;
    } catch {
      // fall back to build-time version
    }
  }
  return typeof __APP_VERSION__ === 'string' && __APP_VERSION__ ? __APP_VERSION__ : '2.0.0';
}

export async function loadInitialConnection(): Promise<{
  mode: ConnectionMode;
  baseUrl: string;
  remoteUrl: string;
  token: string | null;
}> {
  if (window.desktopBridge?.isDesktop) {
    const [cfg, localUrl, token] = await Promise.all([
      window.desktopBridge.getConfig(),
      window.desktopBridge.getLocalEngineUrl(),
      window.desktopBridge.getToken(),
    ]);
    const mode = cfg.mode || 'local';
    const baseUrl = mode === 'local' ? localUrl || 'http://127.0.0.1:8787' : cfg.remoteUrl;
    return { mode, baseUrl, remoteUrl: cfg.remoteUrl, token };
  }

  const envBase = (import.meta.env.VITE_API_BASE_URL as string | undefined) || '';
  const storedUrl = localStorage.getItem(SERVER_URL_KEY) || '';
  const token = localStorage.getItem(TOKEN_KEY);
  const remoteUrl = storedUrl || envBase;
  return {
    mode: 'remote',
    baseUrl: remoteUrl,
    remoteUrl,
    token,
  };
}

export async function persistToken(token: string | null): Promise<void> {
  if (window.desktopBridge?.isDesktop) {
    await window.desktopBridge.setToken(token);
    return;
  }
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

export async function persistConnectionConfig(mode: ConnectionMode, remoteUrl: string): Promise<void> {
  if (window.desktopBridge?.isDesktop) {
    await window.desktopBridge.setConfig({ mode, remoteUrl });
    return;
  }
  if (remoteUrl) localStorage.setItem(SERVER_URL_KEY, remoteUrl);
  else localStorage.removeItem(SERVER_URL_KEY);
}

export async function openExternalUrl(url: string | null | undefined): Promise<void> {
  const safe = safeHttpsUrl(url);
  if (!safe) return;
  if (window.desktopBridge?.isDesktop) {
    await window.desktopBridge.openExternal(safe);
    return;
  }
  window.open(safe, '_blank', 'noopener,noreferrer');
}
