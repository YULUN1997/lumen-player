import appIcon from '../assets/icon.svg';
import { useEffect, useLayoutEffect, useRef } from 'react';
import { NavLink, Outlet, useLocation, useNavigationType } from 'react-router-dom';
import { useApp, useAsync, useClient } from '../lib/context';
import { t } from '../lib/i18n';
import { Icon } from './Icon';
import { Img } from './Cards';

export function libraryIcon(collectionType?: string) {
  switch (collectionType) {
    case 'movies':
      return 'film';
    case 'tvshows':
      return 'tv';
    case 'boxsets':
      return 'library';
    default:
      return 'folder';
  }
}

/** 视频类媒体库（本应用只处理视频） */
export function isVideoLibrary(collectionType?: string) {
  return !collectionType || ['movies', 'tvshows', 'homevideos', 'boxsets', 'mixed', 'musicvideos', 'folders'].includes(collectionType);
}

const scrollPositions = new Map<string, number>();

/** 前进时回到顶部，后退时恢复滚动位置（等待内容渲染出足够高度） */
function ScrollManager() {
  const location = useLocation();
  const navType = useNavigationType();
  const keyRef = useRef(location.key);

  useEffect(() => {
    const onScroll = () => scrollPositions.set(keyRef.current, window.scrollY);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useLayoutEffect(() => {
    keyRef.current = location.key;
    if (navType !== 'POP') {
      window.scrollTo(0, 0);
      return;
    }
    const target = scrollPositions.get(location.key) || 0;
    let tries = 0;
    let raf = 0;
    const attempt = () => {
      const max = document.documentElement.scrollHeight - window.innerHeight;
      if (max >= target - 2 || tries > 90) {
        window.scrollTo(0, target);
        return;
      }
      tries++;
      raf = requestAnimationFrame(attempt);
    };
    attempt();
    return () => cancelAnimationFrame(raf);
  }, [location.key, navType]);
  return null;
}

export function Layout() {
  const { session } = useApp();
  const client = useClient();
  const views = useAsync(() => client.getViews(), [client]);
  const libs = (views.data?.Items || []).filter((v) => isVideoLibrary(v.CollectionType));

  return (
    <div className="shell">
      <ScrollManager />
      <aside className="sidebar">
        <div className="brand">
          <img src={appIcon} alt="" width={30} height={30} />
          <span>Lumen</span>
        </div>
        <nav>
          <NavLink to="/" end className="nav-item">
            <Icon name="home" size={20} /> {t('home')}
          </NavLink>
          <NavLink to="/search" className="nav-item">
            <Icon name="search" size={20} /> {t('search')}
          </NavLink>
          <NavLink to="/favorites" className="nav-item">
            <Icon name="heart" size={20} /> {t('favorites')}
          </NavLink>
          <div className="nav-section">{t('libraries')}</div>
          {libs.map((l) => (
            <NavLink key={l.Id} to={`/library/${l.Id}`} className="nav-item">
              <Icon name={libraryIcon(l.CollectionType)} size={20} /> <span className="ellipsis">{l.Name}</span>
            </NavLink>
          ))}
        </nav>
        <NavLink to="/settings" className="nav-item nav-user">
          <Img
            className="avatar"
            src={session?.userImageTag ? client.userImageUrl(session.userId, session.userImageTag) : null}
            alt={session?.userName || ''}
            fallback={<span>{session?.userName?.slice(0, 1).toUpperCase()}</span>}
          />
          <span className="ellipsis">
            {session?.userName}
            <small>{session?.serverName}</small>
          </span>
          <Icon name="settings" size={18} />
        </NavLink>
      </aside>
      <main className="main">
        <Outlet />
      </main>
      <nav className="tabbar">
        <NavLink to="/" end className="tab">
          <Icon name="home" size={24} />
          <span>{t('home')}</span>
        </NavLink>
        <NavLink to="/libraries" className="tab">
          <Icon name="library" size={24} />
          <span>{t('libraries')}</span>
        </NavLink>
        <NavLink to="/search" className="tab">
          <Icon name="search" size={24} />
          <span>{t('search')}</span>
        </NavLink>
        <NavLink to="/favorites" className="tab">
          <Icon name="heart" size={24} />
          <span>{t('favorites')}</span>
        </NavLink>
        <NavLink to="/settings" className="tab">
          <Icon name="user" size={24} />
          <span>{t('me')}</span>
        </NavLink>
      </nav>
    </div>
  );
}

/** 页面顶部标题栏（带返回按钮） */
export function PageHeader({ title, back, right }: { title?: string; back?: boolean; right?: React.ReactNode }) {
  return (
    <header className="page-header">
      {back && (
        <button className="icon-btn" onClick={() => history.back()} aria-label={t('back')}>
          <Icon name="back" size={22} />
        </button>
      )}
      {title && <h1>{title}</h1>}
      <div className="page-header-right">{right}</div>
    </header>
  );
}
