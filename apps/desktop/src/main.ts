import { app, BrowserWindow, Menu, Tray, ipcMain, nativeImage, safeStorage, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { LocalEngineManager } from './local-engine';

interface DesktopConfig {
  mode: 'local' | 'remote';
  remoteUrl: string;
}

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let engine: LocalEngineManager | null = null;
let isQuitting = false;

function configFilePath(): string {
  return path.join(app.getPath('userData'), 'desktop-config.json');
}

function tokenFilePath(): string {
  return path.join(app.getPath('userData'), 'desktop-token.bin');
}

function readConfig(): DesktopConfig {
  try {
    const raw = fs.readFileSync(configFilePath(), 'utf-8');
    const parsed = JSON.parse(raw) as Partial<DesktopConfig>;
    return {
      mode: parsed.mode === 'remote' ? 'remote' : 'local',
      remoteUrl: typeof parsed.remoteUrl === 'string' ? parsed.remoteUrl : '',
    };
  } catch {
    return { mode: 'local', remoteUrl: '' };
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

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 380,
    minHeight: 600,
    title: '京昆出行票价监控',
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
  const iconPath = path.resolve(__dirname, '../build/tray-icon.png');
  const icon = fs.existsSync(iconPath)
    ? nativeImage.createFromPath(iconPath)
    : nativeImage.createEmpty();
  try {
    tray = new Tray(icon);
  } catch {
    tray = null;
    return;
  }
  tray.setToolTip('京昆出行票价监控');
  const menu = Menu.buildFromTemplate([
    {
      label: '打开监控面板',
      click: () => {
        if (!mainWindow) createWindow();
        mainWindow?.show();
        mainWindow?.focus();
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
    mainWindow?.show();
    mainWindow?.focus();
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
  ipcMain.handle('desktop:get-config', () => readConfig());
  ipcMain.handle('desktop:set-config', async (_event, config: DesktopConfig) => {
    const next: DesktopConfig = {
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
}

app.whenReady().then(async () => {
  const repoRoot = path.resolve(__dirname, '../../..');
  engine = new LocalEngineManager(app.isPackaged, app.getPath('userData'), repoRoot);
  const cfg = readConfig();
  if (cfg.mode === 'local') {
    await engine.start();
  }
  registerIpc();
  createWindow();
  setupTray();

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
  if (engine) {
    event.preventDefault();
    await engine.stop();
    app.quit();
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && !tray) {
    app.quit();
  }
});
