import { safeHttpsUrl } from '@farewatch/shared';

export type ConnectionMode = 'local' | 'remote';

export interface DesktopBridge {
  isDesktop: boolean;
  platform: string;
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
}

declare global {
  interface Window {
    desktopBridge?: DesktopBridge;
  }
}

const TOKEN_KEY = 'farewatch_auth_token';
const SERVER_URL_KEY = 'farewatch_server_url';

export function isDesktopApp(): boolean {
  return Boolean(window.desktopBridge?.isDesktop);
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
