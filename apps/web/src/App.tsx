import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FarewatchClient, type AuthStatus, type RouteSettings } from '@farewatch/shared';
import { AuthSettingsDialog } from './components/AuthSettingsDialog';
import { NotifySettingsDialog } from './components/NotifySettingsDialog';
import { RouteSettingsDialog } from './components/RouteSettingsDialog';
import { ServerSettingsDialog } from './components/ServerSettingsDialog';
import { SourceSettingsDialog } from './components/SourceSettingsDialog';
import { UpdateDialog } from './components/UpdateDialog';
import { DashboardPage } from './pages/DashboardPage';
import { LoginPage } from './pages/LoginPage';
import {
  getAppVersion,
  loadInitialConnection,
  persistConnectionConfig,
  persistToken,
  type AppUpdateState,
  type ConnectionMode,
} from './platform/bridge';

export function App() {
  const [ready, setReady] = useState(false);
  const [mode, setMode] = useState<ConnectionMode>('remote');
  const [baseUrl, setBaseUrl] = useState('');
  const [remoteUrl, setRemoteUrl] = useState('');
  const [token, setToken] = useState<string | null>(null);
  const [authStatus, setAuthStatus] = useState<AuthStatus | null>(null);
  const [connectionError, setConnectionError] = useState('');
  const [appVersion, setAppVersion] = useState(() =>
    typeof __APP_VERSION__ === 'string' && __APP_VERSION__ ? __APP_VERSION__ : '0.1.0-beta.5',
  );
  const [updateState, setUpdateState] = useState<AppUpdateState | null>(null);

  const [sourceOpen, setSourceOpen] = useState(false);
  const [notifyOpen, setNotifyOpen] = useState(false);
  const [routeOpen, setRouteOpen] = useState(false);
  const [authOpen, setAuthOpen] = useState(false);
  const [serverOpen, setServerOpen] = useState(false);
  const [updateOpen, setUpdateOpen] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);
  const [activeRoute, setActiveRoute] = useState<RouteSettings | undefined>(undefined);
  const [nextWatchDate, setNextWatchDate] = useState<string | undefined>(undefined);

  const baseUrlRef = useRef(baseUrl);
  const tokenRef = useRef(token);
  baseUrlRef.current = baseUrl;
  tokenRef.current = token;

  const client = useMemo(
    () =>
      new FarewatchClient({
        getBaseUrl: () => baseUrlRef.current,
        getToken: () => tokenRef.current,
        onUnauthorized: () => {
          tokenRef.current = null;
          setToken(null);
          persistToken(null);
          setAuthStatus((prev) => (prev ? { ...prev, authenticated: false } : prev));
        },
      }),
    [],
  );

  const checkAuthStatus = useCallback(async () => {
    try {
      const status = await client.authStatus();
      setAuthStatus(status);
      setConnectionError('');
    } catch (err) {
      setConnectionError(err instanceof Error ? err.message : '无法连接后端服务');
    }
  }, [client]);

  useEffect(() => {
    getAppVersion().then(setAppVersion);

    const unsubStatus = window.desktopBridge?.onUpdateStatus?.((next) => {
      setUpdateState(next);
    });
    const unsubOpen = window.desktopBridge?.onOpenUpdateDialog?.(() => {
      setUpdateOpen(true);
    });

    window.desktopBridge
      ?.getUpdateState?.()
      .then((initialUpdate) => {
        if (initialUpdate) setUpdateState(initialUpdate);
      })
      .catch(() => {});

    loadInitialConnection().then(async (initial) => {
      setMode(initial.mode);
      setBaseUrl(initial.baseUrl);
      setRemoteUrl(initial.remoteUrl);
      setToken(initial.token);
      baseUrlRef.current = initial.baseUrl;
      tokenRef.current = initial.token;
      await checkAuthStatus();
      setReady(true);
    });

    return () => {
      unsubStatus?.();
      unsubOpen?.();
    };
  }, [checkAuthStatus]);

  async function handleLoginSuccess(newToken: string | null) {
    tokenRef.current = newToken;
    setToken(newToken);
    await persistToken(newToken);
    await checkAuthStatus();
  }

  async function handleLogout() {
    try {
      await client.logout();
    } catch {
      // Clear local session regardless of server response
    }
    tokenRef.current = null;
    setToken(null);
    await persistToken(null);
    await checkAuthStatus();
  }

  async function handleApplyServer(nextMode: ConnectionMode, nextRemoteUrl: string) {
    await persistConnectionConfig(nextMode, nextRemoteUrl);
    let nextBase = nextRemoteUrl;
    if (nextMode === 'local' && window.desktopBridge?.isDesktop) {
      nextBase = (await window.desktopBridge.getLocalEngineUrl()) || 'http://127.0.0.1:8787';
    }
    setMode(nextMode);
    setRemoteUrl(nextRemoteUrl);
    setBaseUrl(nextBase);
    baseUrlRef.current = nextBase;
    await checkAuthStatus();
    setRefreshTick((t) => t + 1);
  }

  if (!ready) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 text-sm text-slate-500">
        正在初始化连接…
      </div>
    );
  }

  if (connectionError && !authStatus) {
    return (
      <>
        <div className="min-h-screen flex items-center justify-center bg-slate-50 px-4">
          <div className="max-w-md w-full rounded-2xl border border-slate-200 bg-white p-6 text-center space-y-4 shadow-sm">
            <h1 className="text-lg font-bold text-slate-900">无法连接后端服务</h1>
            <p className="text-xs text-rose-600">{connectionError}</p>
            <div className="flex justify-center gap-2.5 flex-wrap">
              <button
                type="button"
                onClick={checkAuthStatus}
                className="rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
              >
                重试连接
              </button>
              <button
                type="button"
                onClick={() => setServerOpen(true)}
                className="rounded-xl border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                配置服务器地址
              </button>
              <button
                type="button"
                onClick={() => setUpdateOpen(true)}
                className="rounded-xl border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                v{appVersion} · 检查更新
              </button>
            </div>
          </div>
        </div>
        <ServerSettingsDialog
          open={serverOpen}
          mode={mode}
          remoteUrl={remoteUrl}
          onClose={() => setServerOpen(false)}
          onApply={handleApplyServer}
        />
        <UpdateDialog
          open={updateOpen}
          appVersion={appVersion}
          serverVersion={null}
          updateState={updateState}
          onUpdateStateChange={setUpdateState}
          onClose={() => setUpdateOpen(false)}
        />
      </>
    );
  }

  const needsLogin = Boolean(authStatus?.auth_enabled && !authStatus?.authenticated);

  return (
    <>
      {needsLogin ? (
        <LoginPage
          client={client}
          onSuccess={handleLoginSuccess}
          onOpenServerSettings={() => setServerOpen(true)}
        />
      ) : (
        <DashboardPage
          client={client}
          connectionMode={mode}
          appVersion={appVersion}
          updateState={updateState}
          onOpenSources={() => setSourceOpen(true)}
          onOpenNotify={() => setNotifyOpen(true)}
          onOpenRoute={() => setRouteOpen(true)}
          onOpenAuth={() => setAuthOpen(true)}
          onOpenServer={() => setServerOpen(true)}
          onOpenUpdate={() => setUpdateOpen(true)}
          onLogout={handleLogout}
          onStateSync={(route, nextDate) => {
            setActiveRoute(route);
            setNextWatchDate(nextDate);
          }}
          refreshTick={refreshTick}
        />
      )}

      <SourceSettingsDialog
        open={sourceOpen}
        demo={Boolean(authStatus?.demo)}
        client={client}
        route={activeRoute}
        nextWatchDate={nextWatchDate}
        onClose={() => setSourceOpen(false)}
      />
      <RouteSettingsDialog
        open={routeOpen}
        client={client}
        onClose={() => setRouteOpen(false)}
        onSaved={() => setRefreshTick((t) => t + 1)}
      />
      <NotifySettingsDialog
        open={notifyOpen}
        client={client}
        onClose={() => setNotifyOpen(false)}
        onSaved={() => setRefreshTick((t) => t + 1)}
      />
      <AuthSettingsDialog
        open={authOpen}
        client={client}
        onClose={() => setAuthOpen(false)}
        onAuthChanged={async (nextToken) => {
          await handleLoginSuccess(nextToken);
          setRefreshTick((t) => t + 1);
        }}
      />
      <ServerSettingsDialog
        open={serverOpen}
        mode={mode}
        remoteUrl={remoteUrl}
        onClose={() => setServerOpen(false)}
        onApply={handleApplyServer}
      />
      <UpdateDialog
        open={updateOpen}
        appVersion={appVersion}
        serverVersion={authStatus?.version}
        updateState={updateState}
        onUpdateStateChange={setUpdateState}
        onClose={() => setUpdateOpen(false)}
      />
    </>
  );
}
