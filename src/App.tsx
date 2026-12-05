import { lazy, Suspense } from 'react';
import { HashRouter, Navigate, Route, Routes } from 'react-router-dom';
import { CenterSpinner } from './components/Common';
import { Layout } from './components/Layout';
import { AppProvider, useApp } from './lib/context';
import Home from './pages/Home';
import ItemPage from './pages/Item';
import LibraryPage, { LibrariesList } from './pages/Library';
import Login from './pages/Login';
import { FavoritesPage, PersonPage, SearchPage } from './pages/Misc';
import SettingsPage from './pages/Settings';

// 播放器（含 hls.js / assjs）按需加载，加快首屏
const Player = lazy(() => import('./player/Player'));

function AppRoutes() {
  const { session, settings } = useApp();
  if (!session) return <Login />;
  return (
    <Routes key={`${session.userId}-${settings.language}`}>
      <Route
        path="/play/:id"
        element={
          <Suspense fallback={<div className="player"><CenterSpinner /></div>}>
            <Player />
          </Suspense>
        }
      />
      <Route element={<Layout />}>
        <Route index element={<Home />} />
        <Route path="libraries" element={<LibrariesList />} />
        <Route path="library/:id" element={<LibraryPage />} />
        <Route path="item/:id" element={<ItemPage />} />
        <Route path="person/:id" element={<PersonPage />} />
        <Route path="search" element={<SearchPage />} />
        <Route path="favorites" element={<FavoritesPage />} />
        <Route path="settings" element={<SettingsPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}

export default function App() {
  return (
    <AppProvider>
      <HashRouter>
        <AppRoutes />
      </HashRouter>
    </AppProvider>
  );
}
