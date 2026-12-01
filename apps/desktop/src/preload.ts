import { contextBridge, ipcRenderer } from 'electron';
import type { AppUpdateState, UpdatePreferences } from './update-utils';

contextBridge.exposeInMainWorld('desktopBridge', {
  isDesktop: true,
  platform: process.platform,
  arch: process.arch,
  getVersion: (): Promise<string> => ipcRenderer.invoke('desktop:get-version'),
  getLocalEngineUrl: (): Promise<string | null> => ipcRenderer.invoke('desktop:get-engine-url'),
  getLocalEngineStatus: () => ipcRenderer.invoke('desktop:get-engine-status'),
  restartLocalEngine: () => ipcRenderer.invoke('desktop:restart-engine'),
  getConfig: () => ipcRenderer.invoke('desktop:get-config'),
  setConfig: (config: { mode: 'local' | 'remote'; remoteUrl: string }) =>
    ipcRenderer.invoke('desktop:set-config', config),
  getToken: (): Promise<string | null> => ipcRenderer.invoke('desktop:get-token'),
  setToken: (token: string | null) => ipcRenderer.invoke('desktop:set-token', token),
  openExternal: (url: string): Promise<boolean> => ipcRenderer.invoke('desktop:open-external', url),

  // Version & auto-update APIs
  getUpdateState: (): Promise<AppUpdateState | null> => ipcRenderer.invoke('desktop:get-update-state'),
  checkForUpdates: (): Promise<AppUpdateState | null> => ipcRenderer.invoke('desktop:check-updates'),
  downloadUpdate: (): Promise<AppUpdateState | null> => ipcRenderer.invoke('desktop:download-update'),
  cancelUpdateDownload: (): Promise<AppUpdateState | null> =>
    ipcRenderer.invoke('desktop:cancel-update-download'),
  installUpdate: (): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('desktop:install-update'),
  revealUpdateFile: (): Promise<boolean> => ipcRenderer.invoke('desktop:reveal-update-file'),
  setUpdatePreferences: (prefs: Partial<UpdatePreferences>): Promise<AppUpdateState | null> =>
    ipcRenderer.invoke('desktop:set-update-prefs', prefs),
  onUpdateStatus: (callback: (state: AppUpdateState) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: AppUpdateState) => callback(state);
    ipcRenderer.on('desktop:update-status', handler);
    return () => ipcRenderer.removeListener('desktop:update-status', handler);
  },
  onOpenUpdateDialog: (callback: () => void): (() => void) => {
    const handler = () => callback();
    ipcRenderer.on('desktop:open-update-dialog', handler);
    return () => ipcRenderer.removeListener('desktop:open-update-dialog', handler);
  },
});
