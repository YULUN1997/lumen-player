import appIcon from '../assets/icon.svg';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ApiError, EmbyClient, ProbeError, probeServer } from '../api/emby';
import type { PublicSystemInfo, UserDto } from '../api/types';
import { Img } from '../components/Cards';
import { Icon } from '../components/Icon';
import { useApp } from '../lib/context';
import { t } from '../lib/i18n';
import { storage } from '../lib/storage';
import { isIOS } from '../lib/platform';

/** iPhone / iPad 从“文件”App、微信等打开的本地 HTML 只是预览，系统不允许联网 */
const iosLocalFile = isIOS && typeof location !== 'undefined' && !/^https?:$/.test(location.protocol);

type Step = 'server' | 'users' | 'password';

export default function Login() {
  const { signIn } = useApp();
  const recent = useMemo(() => storage.getRecentServers(), []);
  const [step, setStep] = useState<Step>('server');
  const [address, setAddress] = useState(recent[0] || defaultAddress());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [server, setServer] = useState<{ url: string; info: PublicSystemInfo } | null>(null);
  const [users, setUsers] = useState<UserDto[]>([]);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [pickedUser, setPickedUser] = useState<UserDto | null>(null);
  const pwRef = useRef<HTMLInputElement>(null);

  const client = useMemo(() => (server ? new EmbyClient(server.url) : null), [server]);

  async function connect(e?: FormEvent, addr = address) {
    e?.preventDefault();
    setError('');
    if (!addr.trim()) return setError(t('errEmpty'));
    setBusy(true);
    try {
      const res = await probeServer(addr);
      setServer(res);
      const c = new EmbyClient(res.url);
      const list = await c.getPublicUsers().catch(() => [] as UserDto[]);
      setUsers(list);
      setStep(list.length ? 'users' : 'password');
    } catch (err) {
      const msg = (err as Error)?.message === 'mixed-content' ? t('errMixed') : t('errUnreachable');
      if (err instanceof ProbeError) {
        const why: Record<string, string> = {
          timeout: t('probeTimeout'),
          refused: t('probeRefused'),
          network: t('probeNetwork'),
          'mixed-content': t('probeMixed'),
          'not-emby': t('probeNotEmby'),
        };
        const lines = err.attempts.map((a) => `${a.url} → ${why[a.reason] || a.reason}`);
        setError(`${msg}\n${lines.join('\n')}\n${t('probePage')}: ${location.protocol.replace(':', '')}${iosLocalFile ? `\n\n${t('iosLocalFile')}` : ''}`);
      } else setError(msg);
    } finally {
      setBusy(false);
    }
  }

  function pickUser(u: UserDto | null) {
    setPickedUser(u);
    setUsername(u?.Name || '');
    setPassword('');
    setError('');
    setStep('password');
  }

  useEffect(() => {
    if (step === 'password') setTimeout(() => (pickedUser ? pwRef.current?.focus() : undefined), 50);
  }, [step, pickedUser]);

  async function login(e?: FormEvent) {
    e?.preventDefault();
    if (!client || !server) return;
    setBusy(true);
    setError('');
    try {
      const r = await client.authenticate(username.trim(), password);
      signIn(client, {
        serverUrl: server.url,
        serverId: r.ServerId || server.info.Id,
        serverName: server.info.ServerName,
        userId: r.User.Id,
        userName: r.User.Name,
        accessToken: r.AccessToken,
        userImageTag: r.User.PrimaryImageTag,
      });
    } catch (err) {
      setError(err instanceof ApiError && (err.status === 401 || err.status === 400) ? t('errAuth') : t('errUnreachable'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login">
      <div className="login-bg" />
      <div className="login-card">
        <div className="login-brand">
          <img src={appIcon} alt="" width={56} height={56} />
          <h1>Lumen</h1>
          <p>{t('appTagline')}</p>
        </div>

        {step === 'server' && iosLocalFile && <div className="form-error">{t('iosLocalFile')}</div>}

        {step === 'server' && (
          <form onSubmit={connect} className="form" noValidate>
            <h2>{t('connectTitle')}</h2>
            <label className="field">
              <span>{t('serverAddress')}</span>
              <input
                type="url"
                inputMode="url"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                placeholder={t('serverPlaceholder')}
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                autoFocus
              />
            </label>
            {error && <div className="form-error">{error}</div>}
            <button className="btn btn-primary btn-block" disabled={busy}>
              {busy ? t('connecting') : t('connect')}
            </button>
            {recent.length > 0 && (
              <div className="recent">
                <div className="recent-title">{t('recentServers')}</div>
                {recent.map((r) => (
                  <button
                    type="button"
                    key={r}
                    className="recent-item"
                    onClick={() => {
                      setAddress(r);
                      connect(undefined, r);
                    }}
                  >
                    <Icon name="server" size={18} />
                    <span className="ellipsis">{r}</span>
                  </button>
                ))}
              </div>
            )}
          </form>
        )}

        {step === 'users' && client && (
          <div className="form">
            <h2>{t('selectUser')}</h2>
            <p className="muted center">
              {t('signInAs')} {server?.info.ServerName}
            </p>
            <div className="user-grid">
              {users.map((u) => (
                <button key={u.Id} className="user-tile" onClick={() => pickUser(u)}>
                  <Img
                    className="avatar avatar-lg"
                    src={u.PrimaryImageTag ? client.userImageUrl(u.Id, u.PrimaryImageTag) : null}
                    alt={u.Name}
                    fallback={<span>{u.Name.slice(0, 1).toUpperCase()}</span>}
                  />
                  <span className="ellipsis">{u.Name}</span>
                </button>
              ))}
            </div>
            <button className="btn btn-ghost btn-block" onClick={() => pickUser(null)}>
              {t('manualLogin')}
            </button>
            <button className="btn btn-ghost btn-block" onClick={() => setStep('server')}>
              {t('changeServer')}
            </button>
          </div>
        )}

        {step === 'password' && (
          <form className="form" onSubmit={login}>
            <h2>
              {t('signInAs')} {server?.info.ServerName}
            </h2>
            {pickedUser && client && (
              <div className="picked-user">
                <Img
                  className="avatar avatar-lg"
                  src={pickedUser.PrimaryImageTag ? client.userImageUrl(pickedUser.Id, pickedUser.PrimaryImageTag) : null}
                  alt={pickedUser.Name}
                  fallback={<span>{pickedUser.Name.slice(0, 1).toUpperCase()}</span>}
                />
                <strong>{pickedUser.Name}</strong>
              </div>
            )}
            {!pickedUser && (
              <label className="field">
                <span>{t('username')}</span>
                <input
                  autoCapitalize="off"
                  autoCorrect="off"
                  autoComplete="username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  autoFocus
                />
              </label>
            )}
            <label className="field">
              <span>{t('password')}</span>
              <input
                ref={pwRef}
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>
            {error && <div className="form-error">{error}</div>}
            <button className="btn btn-primary btn-block" disabled={busy || !username.trim()}>
              {busy ? t('signingIn') : t('signIn')}
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-block"
              onClick={() => {
                setError('');
                setStep(users.length ? 'users' : 'server');
              }}
            >
              {t('back')}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}

/** 如果本应用和 Emby 部署在同一域名（反向代理），默认填入当前站点地址 */
function defaultAddress(): string {
  const cfg = (window as unknown as { LUMEN_CONFIG?: { defaultServer?: string } }).LUMEN_CONFIG;
  if (cfg?.defaultServer) return cfg.defaultServer === 'same-origin' ? location.origin : cfg.defaultServer;
  // 放在 Emby 自带的网页目录里（http://服务器:8096/web/lumen.html）时，服务器就是当前网址
  if (/^https?:$/.test(location.protocol) && /\/web\//i.test(location.pathname)) return location.origin;
  return '';
}
