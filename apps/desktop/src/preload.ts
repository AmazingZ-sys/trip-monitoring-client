import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('desktopBridge', {
  isDesktop: true,
  platform: process.platform,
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
});
