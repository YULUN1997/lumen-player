import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { EmbyClient } from '../api/emby';
import { storage, type Session, type Settings } from './storage';
import { resolveLang, setLang, t } from './i18n';

interface AppState {
  session: Session | null;
  client: EmbyClient | null;
  settings: Settings;
  updateSettings: (patch: Partial<Settings>) => void;
  signIn: (client: EmbyClient, session: Session) => void;
  signOut: () => Promise<void>;
  toast: (msg: string) => void;
}

const Ctx = createContext<AppState | null>(null);

export function AppProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(() => storage.getSession());
  const [settings, setSettings] = useState<Settings>(() => storage.getSettings());
  const [toasts, setToasts] = useState<{ id: number; msg: string }[]>([]);
  const toastId = useRef(0);

  const client = useMemo(() => (session ? new EmbyClient(session.serverUrl, session) : null), [session]);

  const toast = useCallback((msg: string) => {
    const id = ++toastId.current;
    setToasts((l) => [...l.slice(-2), { id, msg }]);
    setTimeout(() => setToasts((l) => l.filter((x) => x.id !== id)), msg.length > 40 ? 8000 : 3200);
  }, []);

  const signIn = useCallback((_c: EmbyClient, s: Session) => {
    storage.setSession(s);
    storage.addRecentServer(s.serverUrl);
    setSession(s);
  }, []);

  const signOut = useCallback(async () => {
    if (client) await client.logout();
    storage.setSession(null);
    setSession(null);
  }, [client]);

  // 令牌失效时自动退出
  useEffect(() => {
    if (!client) return;
    return client.onUnauthorized(() => {
      storage.setSession(null);
      setSession(null);
      toast(t('sessionExpired'));
    });
  }, [client, toast]);

  const updateSettings = useCallback((patch: Partial<Settings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      storage.setSettings(next);
      if (patch.language) setLang(resolveLang());
      return next;
    });
  }, []);

  useEffect(() => {
    const off = () => toast(t('offline'));
    window.addEventListener('offline', off);
    return () => window.removeEventListener('offline', off);
  }, [toast]);

  const value = useMemo(
    () => ({ session, client, settings, updateSettings, signIn, signOut, toast }),
    [session, client, settings, updateSettings, signIn, signOut, toast],
  );

  return (
    <Ctx.Provider value={value}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((x) => (
          <div key={x.id} className="toast">
            {x.msg}
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}

export function useApp() {
  const v = useContext(Ctx);
  if (!v) throw new Error('AppProvider missing');
  return v;
}

/** 已登录状态下使用：client 一定存在 */
export function useClient(): EmbyClient {
  const { client } = useApp();
  if (!client) throw new Error('not signed in');
  return client;
}

/** 简单的异步数据 Hook，带重试和竞态保护 */
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [state, setState] = useState<{ data: T | null; error: unknown; loading: boolean }>({
    data: null,
    error: null,
    loading: true,
  });
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    let alive = true;
    setState((s) => ({ data: s.data, error: null, loading: true }));
    fn().then(
      (data) => alive && setState({ data, error: null, loading: false }),
      (error) => alive && setState({ data: null, error, loading: false }),
    );
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, nonce]);
  const reload = useCallback(() => setNonce((n) => n + 1), []);
  const setData = useCallback((updater: (d: T | null) => T | null) => setState((s) => ({ ...s, data: updater(s.data) })), []);
  return { ...state, reload, setData };
}
