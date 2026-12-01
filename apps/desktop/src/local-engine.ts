import { ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

export interface EngineStatus {
  running: boolean;
  serverUrl: string | null;
  scraperUrl: string | null;
  error: string | null;
}

function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close(() => reject(new Error('无法分配本地端口')));
        return;
      }
      const { port } = address;
      server.close(() => resolve(port));
    });
  });
}

async function waitForHealth(url: string, timeoutMs = 15000, isAlive?: () => boolean): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (isAlive && !isAlive()) return false;
    try {
      const res = await fetch(`${url}/healthz`);
      if (res.ok) return true;
    } catch {
      // retry until deadline
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

function resolvePythonExecutable(isPackaged: boolean, repoRoot: string): string {
  const candidates: string[] = [];
  if (isPackaged) {
    const resPython = path.join(process.resourcesPath, 'python');
    candidates.push(
      process.platform === 'win32'
        ? path.join(resPython, 'python.exe')
        : path.join(resPython, 'bin', 'python3'),
    );
  }
  candidates.push(
    process.platform === 'win32'
      ? path.join(repoRoot, '.venv', 'Scripts', 'python.exe')
      : path.join(repoRoot, '.venv', 'bin', 'python'),
    process.platform === 'win32' ? 'python.exe' : 'python3.12',
    process.platform === 'win32' ? 'python' : 'python3',
  );
  for (const candidate of candidates) {
    if (candidate.includes(path.sep)) {
      if (fs.existsSync(candidate)) return candidate;
    } else {
      return candidate;
    }
  }
  return process.platform === 'win32' ? 'python' : 'python3';
}

export class LocalEngineManager {
  private serverProc: ChildProcess | null = null;
  private scraperProc: ChildProcess | null = null;
  private status: EngineStatus = {
    running: false,
    serverUrl: null,
    scraperUrl: null,
    error: null,
  };

  constructor(
    private readonly isPackaged: boolean,
    private readonly userDataDir: string,
    private readonly repoRoot: string,
  ) {}

  private pidFilePath(): string {
    return path.join(this.userDataDir, 'engine-pids.json');
  }

  private savePids(): void {
    try {
      const payload = {
        serverPid: this.serverProc?.pid ?? null,
        scraperPid: this.scraperProc?.pid ?? null,
      };
      fs.mkdirSync(this.userDataDir, { recursive: true });
      fs.writeFileSync(this.pidFilePath(), JSON.stringify(payload), 'utf-8');
    } catch {
      // ignore
    }
  }

  private clearPids(): void {
    try {
      const file = this.pidFilePath();
      if (fs.existsSync(file)) fs.unlinkSync(file);
    } catch {
      // ignore
    }
  }

  private async cleanupStaleProcesses(): Promise<void> {
    let raw = '';
    try {
      raw = fs.readFileSync(this.pidFilePath(), 'utf-8');
    } catch {
      return;
    }
    let pids: number[] = [];
    try {
      const parsed = JSON.parse(raw) as { serverPid?: unknown; scraperPid?: unknown };
      for (const candidate of [parsed.serverPid, parsed.scraperPid]) {
        if (typeof candidate === 'number' && Number.isInteger(candidate) && candidate > 1 && candidate !== process.pid) {
          pids.push(candidate);
        }
      }
    } catch {
      pids = [];
    }

    await Promise.all(
      pids.map(async (pid) => {
        try {
          process.kill(pid, 0);
        } catch {
          return;
        }
        try {
          process.kill(pid, 'SIGTERM');
        } catch {
          return;
        }
        const deadline = Date.now() + 2000;
        while (Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 100));
          try {
            process.kill(pid, 0);
          } catch {
            return;
          }
        }
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          // ignore
        }
      }),
    );
    this.clearPids();
  }

  getStatus(): EngineStatus {
    return { ...this.status };
  }

  async start(): Promise<EngineStatus> {
    if (this.status.running && this.status.serverUrl) {
      return this.getStatus();
    }
    await this.stop();
    await this.cleanupStaleProcesses();

    const pythonBin = resolvePythonExecutable(this.isPackaged, this.repoRoot);
    const serverRoot = this.isPackaged
      ? path.join(process.resourcesPath, 'server')
      : path.join(this.repoRoot, 'apps', 'server');
    const scraperRoot = this.isPackaged
      ? path.join(process.resourcesPath, 'ticket-scraper')
      : path.join(this.repoRoot, 'services', 'ticket-scraper');

    const dbPath = path.join(this.userDataDir, 'farewatch.db');
    const scraperDbPath = path.join(this.userDataDir, 'scraper.db');
    const scraperUserData = path.join(this.userDataDir, 'scraper_userdata');
    fs.mkdirSync(this.userDataDir, { recursive: true });
    fs.mkdirSync(scraperUserData, { recursive: true });

    let scraperUrl: string | null = null;
    const bridgeScript = path.join(scraperRoot, 'bridge.py');
    if (fs.existsSync(bridgeScript)) {
      try {
        const scraperPort = await findFreePort();
        this.scraperProc = spawn(pythonBin, [bridgeScript], {
          cwd: scraperRoot,
          env: {
            ...process.env,
            PYTHONUNBUFFERED: '1',
            WATCH_PARENT_STDIN: '1',
            TM_ALLOW_GUI: '1',
            SCRAPER_HOST: '127.0.0.1',
            SCRAPER_PORT: String(scraperPort),
            SCRAPER_DB_PATH: scraperDbPath,
            USER_DATA_DIR: scraperUserData,
            BROWSER_CHANNEL: 'auto',
          },
          stdio: ['pipe', 'pipe', 'pipe'],
        });
        this.scraperProc.stdin?.on('error', () => {});
        this.scraperProc.on('exit', () => {
          this.scraperProc = null;
        });
        const candidateUrl = `http://127.0.0.1:${scraperPort}`;
        if (
          await waitForHealth(
            candidateUrl,
            8000,
            () => Boolean(this.scraperProc && this.scraperProc.exitCode === null),
          )
        ) {
          scraperUrl = candidateUrl;
        }
      } catch {
        scraperUrl = null;
      }
    }

    try {
      const serverPort = await findFreePort();
      const serverUrl = `http://127.0.0.1:${serverPort}`;
      const stderrLogs: string[] = [];

      this.serverProc = spawn(pythonBin, ['-m', 'farewatch'], {
        cwd: serverRoot,
        env: {
          ...process.env,
          PYTHONUNBUFFERED: '1',
          WATCH_PARENT_STDIN: '1',
          PYTHONPATH: serverRoot,
          APP_HOST: '127.0.0.1',
          APP_PORT: String(serverPort),
          DATABASE_PATH: dbPath,
          SERVE_STATIC: 'false',
          ...(scraperUrl ? { TICKET_MONITOR_URL: scraperUrl } : {}),
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      this.serverProc.stdin?.on('error', () => {});
      this.savePids();
      this.serverProc.stderr?.on('data', (chunk) => {
        stderrLogs.push(String(chunk));
        if (stderrLogs.length > 20) stderrLogs.shift();
      });
      this.serverProc.on('exit', (code) => {
        this.serverProc = null;
        if (this.status.running) {
          this.status = {
            running: false,
            serverUrl: null,
            scraperUrl: null,
            error: `本地后端进程已退出 (${code ?? 'unknown'})`,
          };
        }
      });

      const ok = await waitForHealth(
        serverUrl,
        15000,
        () => Boolean(this.serverProc && this.serverProc.exitCode === null),
      );
      if (!ok) {
        await this.stop();
        const detail = stderrLogs.join('').trim();
        this.status = {
          running: false,
          serverUrl: null,
          scraperUrl: null,
          error: detail || '本地后端启动超时，请确认 Python 3.11+ 运行时可用',
        };
        return this.getStatus();
      }

      this.status = {
        running: true,
        serverUrl,
        scraperUrl,
        error: null,
      };
      return this.getStatus();
    } catch (err) {
      await this.stop();
      this.status = {
        running: false,
        serverUrl: null,
        scraperUrl: null,
        error: err instanceof Error ? err.message : '启动本地引擎失败',
      };
      return this.getStatus();
    }
  }

  async stop(): Promise<void> {
    const procs = [this.serverProc, this.scraperProc].filter(Boolean) as ChildProcess[];
    this.serverProc = null;
    this.scraperProc = null;
    this.status = {
      running: false,
      serverUrl: null,
      scraperUrl: null,
      error: null,
    };

    await Promise.all(
      procs.map(
        (proc) =>
          new Promise<void>((resolve) => {
            try {
              proc.stdin?.end();
            } catch {
              // ignore
            }
            if (proc.killed || proc.exitCode !== null) {
              resolve();
              return;
            }
            const timer = setTimeout(() => {
              try {
                proc.kill('SIGKILL');
              } catch {
                // ignore
              }
              resolve();
            }, 3000);
            proc.once('exit', () => {
              clearTimeout(timer);
              resolve();
            });
            try {
              proc.kill('SIGTERM');
            } catch {
              clearTimeout(timer);
              resolve();
            }
          }),
      ),
    );
    this.clearPids();
  }
}
