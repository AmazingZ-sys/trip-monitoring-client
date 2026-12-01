import type {
  AppState,
  AuthLoginResponse,
  AuthSettings,
  AuthStatus,
  HealthResponse,
  NotifyChannelId,
  NotifyDraft,
  NotifySettings,
  OtaManagerState,
  OtaPlatformId,
  RouteResponse,
  RouteSettings,
  ScheduleSettings,
  SourceId,
  SourceSettingsResponse,
  TicketMonitorSettings,
} from './types.js';

export class ApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export interface FarewatchClientOptions {
  getBaseUrl: () => string;
  getToken: () => string | null;
  onUnauthorized?: () => void;
}

export class FarewatchClient {
  private readonly getBaseUrl: () => string;
  private readonly getToken: () => string | null;
  private readonly onUnauthorized?: () => void;

  constructor(options: FarewatchClientOptions) {
    this.getBaseUrl = options.getBaseUrl;
    this.getToken = options.getToken;
    this.onUnauthorized = options.onUnauthorized;
  }

  private resolveUrl(path: string): string {
    const base = this.getBaseUrl().trim().replace(/\/+$/, '');
    return base ? `${base}${path}` : path;
  }

  async request<T>(path: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE' = 'GET', body?: unknown): Promise<T> {
    const headers: Record<string, string> = {
      'X-Farewatch': '1',
    };
    const token = this.getToken();
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    const response = await fetch(this.resolveUrl(path), {
      method,
      headers,
      credentials: 'include',
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });

    let payload: Record<string, unknown> = {};
    try {
      payload = (await response.json()) as Record<string, unknown>;
    } catch {
      payload = {};
    }

    if (response.status === 401 && path !== '/api/auth/login' && path !== '/api/login') {
      this.onUnauthorized?.();
    }

    if (!response.ok) {
      const message = typeof payload.error === 'string' && payload.error ? payload.error : `请求失败 (${response.status})`;
      throw new ApiError(message, response.status);
    }

    return payload as T;
  }

  health(): Promise<HealthResponse> {
    return this.request<HealthResponse>('/healthz');
  }

  authStatus(): Promise<AuthStatus> {
    return this.request<AuthStatus>('/api/auth/status');
  }

  login(username: string, password: string): Promise<AuthLoginResponse> {
    return this.request<AuthLoginResponse>('/api/auth/login', 'POST', { username, password });
  }

  logout(revokeAll = false): Promise<{ ok: boolean }> {
    return this.request<{ ok: boolean }>('/api/auth/logout', 'POST', { revoke_all: revokeAll });
  }

  getAuthSettings(): Promise<AuthSettings> {
    return this.request<AuthSettings>('/api/auth/settings');
  }

  updateAuthSettings(payload: {
    enabled: boolean;
    username: string;
    password?: string;
    current_password?: string;
    revoke_tokens?: boolean;
  }): Promise<AuthSettings> {
    return this.request<AuthSettings>('/api/auth/settings', 'PUT', payload);
  }

  getState(): Promise<AppState> {
    return this.request<AppState>('/api/state');
  }

  addDates(dates: string[]): Promise<{ dates: string[] }> {
    return this.request<{ dates: string[] }>('/api/dates', 'POST', { dates });
  }

  removeDate(day: string): Promise<{ ok: boolean }> {
    return this.request<{ ok: boolean }>(`/api/dates/${encodeURIComponent(day)}`, 'DELETE');
  }

  triggerCheck(): Promise<{ id: string; status: string }> {
    return this.request<{ id: string; status: string }>('/api/check', 'POST');
  }

  testPush(channel?: NotifyChannelId): Promise<{ ok: boolean }> {
    return this.request<{ ok: boolean }>('/api/notify/test', 'POST', channel ? { channel } : undefined);
  }

  getNotifySettings(): Promise<NotifySettings> {
    return this.request<NotifySettings>('/api/notify/settings');
  }

  updateNotifySettings(draft: NotifyDraft): Promise<NotifySettings> {
    return this.request<NotifySettings>('/api/notify/settings', 'PUT', draft);
  }

  getSourceSettings(): Promise<SourceSettingsResponse> {
    return this.request<SourceSettingsResponse>('/api/source-settings');
  }

  updateSourceSettings(sources: Partial<Record<SourceId, string>>): Promise<SourceSettingsResponse> {
    return this.request<SourceSettingsResponse>('/api/source-settings', 'PUT', { sources });
  }

  getTicketMonitorSettings(): Promise<TicketMonitorSettings> {
    return this.request<TicketMonitorSettings>('/api/ticket-monitor/settings');
  }

  updateTicketMonitorSettings(payload: {
    url?: string;
    token?: string;
    estimate_tax?: boolean;
    airport_fee?: string;
    fuel_fee?: string;
  }): Promise<TicketMonitorSettings> {
    return this.request<TicketMonitorSettings>('/api/ticket-monitor/settings', 'PUT', payload);
  }

  getOtaStatus(): Promise<OtaManagerState> {
    return this.request<OtaManagerState>('/api/ticket-monitor/ota/status');
  }

  updateOtaPlatforms(payload: {
    enabled_platforms?: Partial<Record<OtaPlatformId, boolean>>;
    proxy?: string;
  }): Promise<OtaManagerState> {
    return this.request<OtaManagerState>('/api/ticket-monitor/ota/platforms', 'PUT', payload);
  }

  startOtaLogin(slot: string): Promise<{ ok: boolean; slot?: string; error?: string; status?: OtaManagerState }> {
    return this.request<{ ok: boolean; slot?: string; error?: string; status?: OtaManagerState }>(
      '/api/ticket-monitor/ota/login/start',
      'POST',
      { slot },
    );
  }

  finishOtaLogin(slot: string): Promise<{ ok: boolean; slot?: string; saved?: boolean; error?: string; status?: OtaManagerState }> {
    return this.request<{ ok: boolean; slot?: string; saved?: boolean; error?: string; status?: OtaManagerState }>(
      '/api/ticket-monitor/ota/login/finish',
      'POST',
      { slot },
    );
  }

  importOtaSession(
    slot: string,
    raw: string,
  ): Promise<{ ok: boolean; slot?: string; cookie_count?: number; auth_valid?: boolean; warning?: string | null; status?: OtaManagerState }> {
    return this.request('/api/ticket-monitor/ota/session/import', 'POST', { slot, raw });
  }

  exportOtaSession(slot: string): Promise<{ ok: boolean; slot: string; state: Record<string, unknown> }> {
    return this.request('/api/ticket-monitor/ota/session/export', 'POST', { slot });
  }

  clearOtaSession(slot: string): Promise<{ ok: boolean; slot?: string; status?: OtaManagerState }> {
    return this.request('/api/ticket-monitor/ota/session/clear', 'POST', { slot });
  }

  testOtaScrape(payload: {
    date: string;
    from?: string;
    to?: string;
    from_airports?: string[];
    to_airports?: string[];
    platforms?: OtaPlatformId[];
  }): Promise<{ ok: boolean; offers: unknown[]; error?: string; status?: OtaManagerState }> {
    return this.request('/api/ticket-monitor/ota/test-scrape', 'POST', payload);
  }

  getRouteSettings(): Promise<RouteResponse> {
    return this.request<RouteResponse>('/api/route');
  }

  updateRouteSettings(payload: Partial<RouteSettings> & { from_code: string; to_code: string }): Promise<{
    route: RouteSettings;
    cleared_cache: boolean;
  }> {
    return this.request<{ route: RouteSettings; cleared_cache: boolean }>('/api/route', 'PUT', payload);
  }

  getScheduleSettings(): Promise<ScheduleSettings> {
    return this.request<ScheduleSettings>('/api/schedule');
  }

  updateScheduleSettings(payload: Partial<ScheduleSettings>): Promise<ScheduleSettings> {
    return this.request<ScheduleSettings>('/api/schedule', 'PUT', payload);
  }
}
