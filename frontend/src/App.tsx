import { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { api } from './api';
import { Layout } from './components/Layout';
import { AuthPage } from './pages/AuthPage';
import { CapturePage } from './pages/CapturePage';
import { subscribeNoteSync } from './sync';
import type { HabitStats, UserInfo } from './types';

const RecallPage = lazy(() => import('./pages/RecallPage').then((m) => ({ default: m.RecallPage })));
const DecisionMakerPage = lazy(() =>
  import('./pages/DecisionMakerPage').then((m) => ({ default: m.DecisionMakerPage })),
);
const MapPage = lazy(() => import('./pages/MapPage').then((m) => ({ default: m.MapPage })));
const NotesPage = lazy(() => import('./pages/NotesPage').then((m) => ({ default: m.NotesPage })));
const ProfilePage = lazy(() => import('./pages/ProfilePage').then((m) => ({ default: m.ProfilePage })));

function RouteFallback() {
  return (
    <div className="flex min-h-[320px] flex-col items-center justify-center gap-2.5 text-[#0F3D40] dark:text-zinc-200">
      <div className="h-7 w-7 animate-spin rounded-full border-3 border-[#A6E3E9] dark:border-zinc-800 border-t-[#FF2E63]" />
      <span className="text-xs font-bold tracking-tight">Loading view...</span>
    </div>
  );
}

export function App() {
  const [user, setUser] = useState<UserInfo | null>(null);
  const [stats, setStats] = useState<HabitStats | null>(null);
  const [booting, setBooting] = useState(true);

  const refreshStats = useCallback(async () => {
    try {
      const s = await api.getStats();
      setStats(s);
    } catch {
      // ignore if logged out
    }
  }, []);

  useEffect(() => {
    api
      .getMe()
      .then((res) => {
        setUser(res.user);
        return refreshStats();
      })
      .catch(() => {
        setUser(null);
      })
      .finally(() => setBooting(false));
  }, [refreshStats]);

  useEffect(() => {
    if (!user) return;
    const unsub = subscribeNoteSync(() => {
      void refreshStats();
    });
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void refreshStats();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      unsub();
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [user, refreshStats]);

  const handleAuthenticated = (u: UserInfo) => {
    setUser(u);
    void refreshStats();
  };

  const handleLogout = async () => {
    await api.logout();
    setUser(null);
    setStats(null);
  };

  if (booting) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-3 text-[#0F3D40] dark:text-zinc-100">
        <div className="h-9 w-9 animate-spin rounded-full border-4 border-[#A6E3E9] dark:border-zinc-800 border-t-[#FF2E63]" />
        <span className="text-sm font-bold tracking-tight">Loading Project -QA1226...</span>
      </div>
    );
  }

  if (!user) {
    return <AuthPage onAuthenticated={handleAuthenticated} />;
  }

  return (
    <BrowserRouter>
      <Layout user={user} stats={stats} onLogout={handleLogout}>
        <Suspense fallback={<RouteFallback />}>
          <Routes>
            <Route
              path="/"
              element={
                <CapturePage
                  user={user}
                  onNoteSaved={() => void refreshStats()}
                  onUserUpdated={(name) => setUser((prev) => (prev ? { ...prev, name } : prev))}
                />
              }
            />
            <Route path="/recall" element={<RecallPage user={user} />} />
            <Route path="/decisions" element={<DecisionMakerPage user={user} />} />
            <Route path="/map" element={<MapPage />} />
            <Route path="/notes" element={<NotesPage onNotesChanged={() => void refreshStats()} />} />
            <Route
              path="/profile"
              element={
                <ProfilePage
                  onProfileUpdated={(name) => setUser((prev) => (prev ? { ...prev, name } : prev))}
                />
              }
            />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </Layout>
    </BrowserRouter>
  );
}

export default App;
