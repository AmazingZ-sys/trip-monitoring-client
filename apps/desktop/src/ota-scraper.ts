import { app, BrowserWindow, session } from 'electron';
import { randomBytes } from 'node:crypto';
import http from 'node:http';
import {
  OTA_PLATFORMS,
  OTA_PLATFORM_IDS,
  dedupeAndSortOffers,
  detectAuthOrVerificationWall,
  extractOffersFromApiJson,
  extractOffersFromDomItems,
  hasLoginCookie,
  type DomFlightCardInput,
  type OtaLoginState,
  type OtaPlatformId,
  type ScrapeRouteRequest,
  type ScrapedFlightOffer,
} from './ota-platforms';

export interface OtaPlatformStatus {
  id: OtaPlatformId;
  name: string;
  description: string;
  enabled: boolean;
  loginState: OtaLoginState;
  scraping: boolean;
  lastScrapeAt: number | null;
  lastOfferCount: number;
  lastError: string | null;
}

export interface OtaManagerState {
  platforms: OtaPlatformStatus[];
  showScraperWindow: boolean;
  callbackUrl: string | null;
}

export interface OtaPreferences {
  enabledPlatforms: Record<OtaPlatformId, boolean>;
  showScraperWindow: boolean;
}

export interface OtaScraperManagerOptions {
  getPreferences: () => OtaPreferences;
  savePreferences: (prefs: OtaPreferences) => void;
  onStatusChanged?: (state: OtaManagerState) => void;
}

const SCRAPE_TIMEOUT_MS = 25000;
const SETTLE_WINDOW_MS = 12000;
const EARLY_EXIT_SETTLE_MS = 2500;
const PLATFORM_THROTTLE_MS = 2000;

function cleanDesktopUserAgent(): string {
  const base = app.userAgentFallback || '';
  return base
    .replace(/\s*Electron\/[^\s]+/gi, '')
    .replace(/\s*trip-monitoring-client\/[^\s]+/gi, '')
    .trim();
}

const DOM_EXTRACT_SCRIPT = `
(() => {
  const results = [];
  const seen = new Set();
  const nodes = document.querySelectorAll('[class*="flight"], [class*="item"], [class*="list-row"], li, article, section');
  for (const el of nodes) {
    if (results.length >= 60) break;
    const text = (el.innerText || '').replace(/\\s+/g, ' ').trim();
    if (text.length < 18 || text.length > 360) continue;
    if (!/[¥￥]\\s*\\d{2,5}/.test(text)) continue;
    if (!/\\b([01]\\d|2[0-3]):[0-5]\\d\\b/.test(text)) continue;
    if (seen.has(text)) continue;
    seen.add(text);
    results.push({ text });
  }
  return results;
})()
`;

const WALL_CHECK_SCRIPT = `
(() => ({
  title: document.title || '',
  body: (document.body && document.body.innerText ? document.body.innerText : '').slice(0, 800),
}))()
`;

export class OtaScraperManager {
  private readonly getPrefs: () => OtaPreferences;
  private readonly savePrefs: (prefs: OtaPreferences) => void;
  private readonly onStatusChanged?: (state: OtaManagerState) => void;

  private readonly loginWindows = new Map<OtaPlatformId, BrowserWindow>();
  private readonly statuses = new Map<OtaPlatformId, OtaPlatformStatus>();
  private readonly lastRunTimestamp = new Map<OtaPlatformId, number>();

  private server: http.Server | null = null;
  private callbackUrl: string | null = null;
  private callbackToken: string = randomBytes(24).toString('hex');

  constructor(options: OtaScraperManagerOptions) {
    this.getPrefs = options.getPreferences;
    this.savePrefs = options.savePreferences;
    this.onStatusChanged = options.onStatusChanged;

    const prefs = this.getPrefs();
    for (const id of OTA_PLATFORM_IDS) {
      const meta = OTA_PLATFORMS[id];
      this.statuses.set(id, {
        id,
        name: meta.name,
        description: meta.description,
        enabled: prefs.enabledPlatforms[id] ?? true,
        loginState: 'unknown',
        scraping: false,
        lastScrapeAt: null,
        lastOfferCount: 0,
        lastError: null,
      });
    }
  }

  getState(): OtaManagerState {
    const prefs = this.getPrefs();
    return {
      platforms: OTA_PLATFORM_IDS.map((id) => ({
        ...this.statuses.get(id)!,
        enabled: prefs.enabledPlatforms[id] ?? true,
      })),
      showScraperWindow: prefs.showScraperWindow,
      callbackUrl: this.callbackUrl,
    };
  }

  getCallbackConfig(): { url: string; token: string } | null {
    if (!this.callbackUrl) return null;
    return { url: this.callbackUrl, token: this.callbackToken };
  }

  private emit(): void {
    this.onStatusChanged?.(this.getState());
  }

  async refreshLoginStates(): Promise<OtaManagerState> {
    await Promise.all(
      OTA_PLATFORM_IDS.map(async (id) => {
        const meta = OTA_PLATFORMS[id];
        const status = this.statuses.get(id)!;
        try {
          const ses = session.fromPartition(meta.partition);
          const cookies = await ses.cookies.get({});
          const logged = hasLoginCookie(id, cookies);
          if (logged) {
            status.loginState = 'logged_in';
            if (status.lastError === '需要登录平台账号' || status.lastError === '需手动完成安全验证') {
              status.lastError = null;
            }
          } else if (status.loginState === 'unknown' || status.loginState === 'logged_in') {
            status.loginState = 'not_logged_in';
          }
        } catch {
          // keep current loginState
        }
      }),
    );
    this.emit();
    return this.getState();
  }

  setPlatformEnabled(platformId: OtaPlatformId, enabled: boolean): OtaManagerState {
    const prefs = this.getPrefs();
    const nextPrefs: OtaPreferences = {
      ...prefs,
      enabledPlatforms: {
        ...prefs.enabledPlatforms,
        [platformId]: Boolean(enabled),
      },
    };
    this.savePrefs(nextPrefs);
    const status = this.statuses.get(platformId);
    if (status) {
      status.enabled = Boolean(enabled);
    }
    this.emit();
    return this.getState();
  }

  setShowScraperWindow(show: boolean): OtaManagerState {
    const prefs = this.getPrefs();
    this.savePrefs({
      ...prefs,
      showScraperWindow: Boolean(show),
    });
    this.emit();
    return this.getState();
  }

  async openLoginWindow(platformId: OtaPlatformId): Promise<OtaManagerState> {
    const meta = OTA_PLATFORMS[platformId];
    const existing = this.loginWindows.get(platformId);
    if (existing && !existing.isDestroyed()) {
      existing.show();
      existing.focus();
      return this.getState();
    }

    const win = new BrowserWindow({
      width: 1120,
      height: 780,
      title: `${meta.name} - 平台账号登录与验证`,
      autoHideMenuBar: true,
      webPreferences: {
        partition: meta.partition,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    const ua = cleanDesktopUserAgent();
    if (ua) {
      win.webContents.setUserAgent(ua);
    }

    this.loginWindows.set(platformId, win);

    const checkCookies = async () => {
      try {
        const ses = session.fromPartition(meta.partition);
        const cookies = await ses.cookies.get({});
        if (hasLoginCookie(platformId, cookies)) {
          const status = this.statuses.get(platformId)!;
          status.loginState = 'logged_in';
          status.lastError = null;
          this.emit();
        }
      } catch {
        // ignore
      }
    };

    win.webContents.on('did-navigate', () => {
      void checkCookies();
    });
    win.webContents.on('did-finish-load', () => {
      void checkCookies();
    });
    win.on('closed', () => {
      this.loginWindows.delete(platformId);
      void this.refreshLoginStates();
    });

    win.loadURL(meta.loginUrl).catch(() => {});
    return this.getState();
  }

  async logoutPlatform(platformId: OtaPlatformId): Promise<OtaManagerState> {
    const existing = this.loginWindows.get(platformId);
    if (existing && !existing.isDestroyed()) {
      existing.close();
    }
    const meta = OTA_PLATFORMS[platformId];
    const ses = session.fromPartition(meta.partition);
    await ses.clearStorageData();
    await ses.clearCache();
    const status = this.statuses.get(platformId)!;
    status.loginState = 'not_logged_in';
    status.lastError = null;
    this.emit();
    return this.getState();
  }

  async scrape(
    req: ScrapeRouteRequest,
    platformFilter?: OtaPlatformId[],
  ): Promise<{ offers: ScrapedFlightOffer[]; state: OtaManagerState }> {
    const prefs = this.getPrefs();
    const targets = OTA_PLATFORM_IDS.filter((id) => {
      if (platformFilter && platformFilter.length > 0 && !platformFilter.includes(id)) {
        return false;
      }
      return prefs.enabledPlatforms[id] ?? true;
    });

    const collected: ScrapedFlightOffer[] = [];
    // Bounded concurrency of 2 to keep resource usage low and reduce anti-bot triggers
    const queue = [...targets];
    const workers = Array.from({ length: Math.min(2, queue.length) }, async () => {
      while (queue.length > 0) {
        const id = queue.shift();
        if (!id) break;
        const offers = await this.scrapePlatform(id, req, prefs.showScraperWindow);
        collected.push(...offers);
      }
    });
    await Promise.all(workers);

    return {
      offers: collected,
      state: this.getState(),
    };
  }

  private async scrapePlatform(
    platformId: OtaPlatformId,
    req: ScrapeRouteRequest,
    showWindow: boolean,
  ): Promise<ScrapedFlightOffer[]> {
    const meta = OTA_PLATFORMS[platformId];
    const status = this.statuses.get(platformId)!;

    const lastRun = this.lastRunTimestamp.get(platformId) || 0;
    const wait = lastRun + PLATFORM_THROTTLE_MS - Date.now();
    if (wait > 0) {
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
    this.lastRunTimestamp.set(platformId, Date.now());

    status.scraping = true;
    status.lastError = null;
    this.emit();

    const searchUrl = meta.buildSearchUrl(req);
    const apiOffers: ScrapedFlightOffer[] = [];
    let win: BrowserWindow | null = null;
    let debuggerAttached = false;

    try {
      win = new BrowserWindow({
        show: showWindow,
        width: 1280,
        height: 860,
        title: `${meta.name} - 正在获取实时报价`,
        autoHideMenuBar: true,
        webPreferences: {
          partition: meta.partition,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      });

      const ua = cleanDesktopUserAgent();
      if (ua) {
        win.webContents.setUserAgent(ua);
      }

      const pendingRequests = new Map<string, string>();
      const bodyPromises: Promise<void>[] = [];

      try {
        win.webContents.debugger.attach('1.3');
        debuggerAttached = true;
        await win.webContents.debugger.sendCommand('Network.enable');

        win.webContents.debugger.on('message', (_event, method, params) => {
          if (!win || win.isDestroyed()) return;
          if (method === 'Network.responseReceived') {
            const resp = params?.response;
            const requestId = params?.requestId as string | undefined;
            const mime = String(resp?.mimeType || '').toLowerCase();
            const url = String(resp?.url || '');
            if (
              requestId &&
              (mime.includes('json') ||
                /flight|search|query|list|price|itinerary|lowprice/i.test(url))
            ) {
              pendingRequests.set(requestId, url);
            }
          } else if (method === 'Network.loadingFinished') {
            const requestId = params?.requestId as string | undefined;
            if (!requestId || !pendingRequests.has(requestId)) return;
            const respUrl = pendingRequests.get(requestId)!;
            pendingRequests.delete(requestId);
            const task = win.webContents.debugger
              .sendCommand('Network.getResponseBody', { requestId })
              .then((res) => {
                if (!res || typeof res.body !== 'string') return;
                const text = res.base64Encoded
                  ? Buffer.from(res.body, 'base64').toString('utf-8')
                  : res.body;
                const extracted = extractOffersFromApiJson(platformId, respUrl, text, req);
                if (extracted.length > 0) {
                  apiOffers.push(...extracted);
                }
              })
              .catch(() => {});
            bodyPromises.push(task);
          }
        });
      } catch {
        debuggerAttached = false;
      }

      const loadPromise = win.loadURL(searchUrl).catch(() => {});
      const deadline = Date.now() + SCRAPE_TIMEOUT_MS;

      await Promise.race([
        loadPromise,
        new Promise((resolve) => setTimeout(resolve, 14000)),
      ]);

      // Wait for XHR flight search JSON responses to settle
      const settleEnd = Math.min(deadline, Date.now() + SETTLE_WINDOW_MS);
      let foundAt: number | null = null;
      while (Date.now() < settleEnd) {
        await Promise.allSettled(bodyPromises.splice(0, bodyPromises.length));
        if (apiOffers.length >= 3) {
          if (foundAt === null) foundAt = Date.now();
          if (Date.now() - foundAt >= EARLY_EXIT_SETTLE_MS) break;
        }
        await new Promise((resolve) => setTimeout(resolve, 450));
      }
      await Promise.allSettled(bodyPromises.splice(0, bodyPromises.length));

      let wall: 'needs_login' | 'verification_required' | null = null;
      let domOffers: ScrapedFlightOffer[] = [];

      if (!win.isDestroyed()) {
        const currentUrl = win.webContents.getURL();
        const wallData = (await win.webContents
          .executeJavaScript(WALL_CHECK_SCRIPT)
          .catch(() => ({ title: '', body: '' }))) as { title: string; body: string };
        wall = detectAuthOrVerificationWall(platformId, currentUrl, wallData.title, wallData.body);

        if (!wall && apiOffers.length === 0) {
          const domItems = (await win.webContents
            .executeJavaScript(DOM_EXTRACT_SCRIPT)
            .catch(() => [])) as DomFlightCardInput[];
          if (Array.isArray(domItems) && domItems.length > 0) {
            domOffers = extractOffersFromDomItems(platformId, domItems, req);
          }
        }
      }

      const finalOffers = dedupeAndSortOffers([...apiOffers, ...domOffers]);
      const ses = session.fromPartition(meta.partition);
      const cookies = await ses.cookies.get({});
      const logged = hasLoginCookie(platformId, cookies);

      status.lastScrapeAt = Math.floor(Date.now() / 1000);
      status.lastOfferCount = finalOffers.length;

      if (finalOffers.length > 0) {
        status.loginState = logged ? 'logged_in' : status.loginState;
        status.lastError = null;
      } else if (wall === 'needs_login') {
        status.loginState = 'needs_login';
        status.lastError = '需要登录平台账号';
      } else if (wall === 'verification_required') {
        status.loginState = 'verification_required';
        status.lastError = '需手动完成安全验证';
      } else {
        status.loginState = logged ? 'logged_in' : 'not_logged_in';
        status.lastError = logged ? '暂未捕获到报价（可能页面改版或无直飞航班）' : '建议先登录账号后再查询';
      }

      return finalOffers;
    } catch (err) {
      status.lastScrapeAt = Math.floor(Date.now() / 1000);
      status.lastOfferCount = 0;
      status.lastError = err instanceof Error ? err.message : '采集窗口执行失败';
      return [];
    } finally {
      status.scraping = false;
      if (win && !win.isDestroyed()) {
        if (debuggerAttached) {
          try {
            win.webContents.debugger.detach();
          } catch {
            // ignore
          }
        }
        win.destroy();
      }
      this.emit();
    }
  }

  async startCallbackServer(): Promise<{ url: string; token: string }> {
    if (this.server && this.callbackUrl) {
      return { url: this.callbackUrl, token: this.callbackToken };
    }

    this.server = http.createServer((req, res) => {
      const sendJson = (code: number, payload: unknown) => {
        const body = JSON.stringify(payload);
        res.writeHead(code, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': Buffer.byteLength(body),
        });
        res.end(body);
      };

      const authHeader = req.headers.authorization || '';
      if (authHeader !== `Bearer ${this.callbackToken}`) {
        sendJson(401, { error: 'Unauthorized' });
        return;
      }

      if (req.method === 'GET' && req.url === '/status') {
        sendJson(200, this.getState());
        return;
      }

      if (req.method === 'POST' && req.url === '/scrape') {
        const chunks: Buffer[] = [];
        req.on('data', (chunk: Buffer) => chunks.push(chunk));
        req.on('end', () => {
          void (async () => {
            try {
              const raw = Buffer.concat(chunks).toString('utf-8') || '{}';
              const body = JSON.parse(raw) as Record<string, unknown>;
              const from = String(body.from || 'KMG').toUpperCase();
              const to = String(body.to || 'BJS').toUpperCase();
              const date = String(body.date || '').slice(0, 10);
              if (!date) {
                sendJson(400, { error: 'Missing date' });
                return;
              }
              const routeReq: ScrapeRouteRequest = {
                from,
                to,
                date,
                fromName: String(body.from_name || from),
                toName: String(body.to_name || to),
                fromAirports: Array.isArray(body.from_airports)
                  ? body.from_airports.map((v) => String(v).toUpperCase())
                  : [from],
                toAirports: Array.isArray(body.to_airports)
                  ? body.to_airports.map((v) => String(v).toUpperCase())
                  : [to],
              };
              const filter = Array.isArray(body.platforms)
                ? body.platforms.filter((p): p is OtaPlatformId =>
                    OTA_PLATFORM_IDS.includes(p as OtaPlatformId),
                  )
                : undefined;
              const result = await this.scrape(routeReq, filter);
              sendJson(200, { ok: true, offers: result.offers, state: result.state });
            } catch (err) {
              sendJson(500, { error: err instanceof Error ? err.message : 'Scrape failed' });
            }
          })();
        });
        return;
      }

      sendJson(404, { error: 'Not found' });
    });

    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(0, '127.0.0.1', () => {
        const address = this.server!.address();
        if (!address || typeof address === 'string') {
          reject(new Error('无法启动本地采集回调服务'));
          return;
        }
        this.callbackUrl = `http://127.0.0.1:${address.port}`;
        resolve();
      });
    });

    await this.refreshLoginStates();
    return { url: this.callbackUrl!, token: this.callbackToken };
  }

  async stopCallbackServer(): Promise<void> {
    for (const win of this.loginWindows.values()) {
      if (!win.isDestroyed()) win.destroy();
    }
    this.loginWindows.clear();
    if (this.server) {
      await new Promise<void>((resolve) => {
        this.server!.close(() => resolve());
      });
      this.server = null;
    }
    this.callbackUrl = null;
  }
}
