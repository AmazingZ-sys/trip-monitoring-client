export type QuoteKind = 'flight' | 'rail';
export type QuoteStatus = 'ok' | 'error' | 'unconfigured' | 'empty';
export type NotifyChannelId = 'feishu' | 'bark' | 'webhook' | 'dingtalk' | 'telegram';
export type NotifyStatus = 'local' | 'queued' | 'retrying' | 'failed' | 'sent';
export type SourceId = 'apish' | 'serpapi' | 'daoyou' | 'rail_juhe';

export interface Quote {
  total: string;
  base: string | null;
  airport_fee: string | null;
  fuel_fee: string | null;
  other_fees?: string | null;
  service: string;
  seat: string;
  departure: string;
  arrival: string;
  from_station: string;
  to_station: string;
  url: string | null;
  arrival_day_offset?: number | null;
}

export type OtaPlatformId = 'ctrip' | 'fliggy' | 'tongcheng' | 'tuniu';
export type OtaLoginState = 'unknown' | 'not_logged_in' | 'logged_in' | 'needs_login' | 'verification_required';

export interface OtaLoginSlotStatus {
  slot: string;
  platform: OtaPlatformId;
  surface: 'pc' | 'h5';
  surface_label: string;
  name: string;
  login_url: string;
  saved: boolean;
  auth_valid: boolean;
  saved_at: number;
  cookie_count: number;
  active_login: boolean;
  login_phase: string;
  error: string | null;
}

export interface OtaPlatformStatus {
  id: OtaPlatformId;
  name: string;
  description: string;
  enabled: boolean;
  login_state: OtaLoginState;
  scraping: boolean;
  last_scrape_at: number | null;
  last_offer_count: number;
  last_error: string | null;
  slots: OtaLoginSlotStatus[];
}

export interface OtaManagerState {
  ok: boolean;
  configured?: boolean;
  engine: string;
  engine_ready: boolean;
  engine_error: string | null;
  gui_available: boolean;
  browser_channel: string | null;
  proxy: string;
  platforms: OtaPlatformStatus[];
}

export interface CityOption {
  code: string;
  name: string;
  airports: string[];
  airport_names: Record<string, string>;
  rail_code: string;
  ctrip_code: string;
}

export interface RouteSettings {
  from_code: string;
  from_name: string;
  from_airports: string[];
  from_rail_code: string;
  from_ctrip_code: string;
  to_code: string;
  to_name: string;
  to_airports: string[];
  to_rail_code: string;
  to_ctrip_code: string;
}

export interface RouteResponse {
  route: RouteSettings;
  cities: CityOption[];
  cleared_cache?: boolean;
}

export interface ScheduleSettings {
  check_at: string;
  daily_enabled: boolean;
  notify_on_manual: boolean;
  origin?: 'saved' | 'default';
}

export interface FlightComparison {
  channel: string;
  channel_name: string;
  price: string;
  bare_price?: string | null;
  tax_included: boolean;
  estimated_tax?: boolean;
  service: string;
  departure: string;
  arrival: string;
  from_station: string;
  to_station: string;
  seat: string;
  url: string;
}

export interface FareReference {
  price: string;
  source: string;
  url: string;
  service?: string;
  departure?: string;
  arrival?: string;
  to_station?: string;
  tax_included?: boolean;
}

export interface StaleQuote {
  quote: Quote;
  source: string;
  checked_at: number;
}

export interface QuoteResult {
  status: QuoteStatus;
  source: string;
  message: string;
  quote: Quote | null;
  checked_at: number;
  stale?: StaleQuote;
  reference?: FareReference;
  comparisons?: FlightComparison[];
}

export interface DateRow {
  date: string;
  results: {
    flight?: QuoteResult;
    rail?: QuoteResult;
  };
}

export interface RunSummary {
  id: string;
  trigger: 'daily' | 'manual';
  created_at: number;
  completed_at: number | null;
  count: number;
  finished: number;
  next_at: number | null;
}

export interface NotificationRecord {
  id: string;
  title: string;
  body: string;
  created_at: number;
  next_at: number;
  attempts: number;
  status: NotifyStatus;
  channel: string | null;
  detail: string | null;
  target_channel: string | null;
}

export interface AppState {
  dates: DateRow[];
  run: RunSummary | null;
  notifications: NotificationRecord[];
  today: string;
  schedule: string;
  schedule_settings?: ScheduleSettings;
  route?: RouteSettings;
  channels: string[];
  links: {
    flight: string;
    rail: string;
  };
  can_logout: boolean;
  auth_enabled: boolean;
  username: string | null;
  demo: boolean;
}

export interface AuthStatus {
  auth_enabled: boolean;
  authenticated: boolean;
  username: string | null;
  demo: boolean;
  version: string;
}

export interface AuthLoginResponse {
  ok: boolean;
  auth_enabled: boolean;
  username: string;
  token: string | null;
  expires_at: number | null;
}

export interface AuthSettings {
  enabled: boolean;
  username: string;
  password_set: boolean;
  origin: 'saved' | 'environment' | 'override' | null;
  locked_by_override?: boolean;
  token?: string | null;
  expires_at?: number | null;
}

export interface SourceStatus {
  configured: boolean;
  origin: 'saved' | 'environment' | null;
}

export interface SourceSettingsResponse {
  sources: Record<SourceId, SourceStatus>;
}

export interface TicketMonitorSettings {
  url: string;
  url_origin: 'saved' | 'environment' | null;
  token_set: boolean;
  token_origin: 'saved' | 'environment' | null;
  estimate_tax: boolean;
  airport_fee: string;
  fuel_fee: string;
  configured: boolean;
}

export interface NotifyFieldState {
  set: boolean;
  value: string;
}

export interface NotifyChannelSettings {
  enabled: boolean;
  configured: boolean;
  fields: Record<string, NotifyFieldState>;
}

export interface NotifySettings {
  order: NotifyChannelId[];
  channels: Record<NotifyChannelId, NotifyChannelSettings>;
}

export interface NotifyDraft {
  order: NotifyChannelId[];
  channels: Record<
    NotifyChannelId,
    {
      enabled: boolean;
      fields: Record<string, string>;
    }
  >;
}

export interface HealthResponse {
  status: string;
  version?: string;
}

export interface StorageAdapter {
  get(key: string): Promise<string | null> | string | null;
  set(key: string, value: string): Promise<void> | void;
  remove(key: string): Promise<void> | void;
}
