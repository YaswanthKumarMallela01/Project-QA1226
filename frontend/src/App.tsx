import { useCallback, useEffect, useState } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { api } from './api';
import { Layout } from './components/Layout';
import { AuthPage } from './pages/AuthPage';
import { CapturePage } from './pages/CapturePage';
import { MapPage } from './pages/MapPage';
import { NotesPage } from './pages/NotesPage';
import { ProfilePage } from './pages/ProfilePage';
import { RecallPage } from './pages/RecallPage';
import type { HabitStats, UserInfo } from './types';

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
      <div className="min-h-screen flex flex-col items-center justify-center gap-3 text-[#0F3D40] dark:text-[#E3FDFD]">
        <div className="h-9 w-9 animate-spin rounded-full border-4 border-[#A6E3E9] dark:border-[#1E535A] border-t-[#FF2E63]" />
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
      </Layout>
    </BrowserRouter>
  );
}

export default App;
