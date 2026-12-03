import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import {
  BookOpen,
  CalendarHeart,
  Compass,
  LogOut,
  MessageSquareText,
  Moon,
  Sparkles,
  Sun,
  User as UserIcon,
} from 'lucide-react';
import type { HabitStats, UserInfo } from '../types';
import { api } from '../api';
import { useTheme } from '../theme';

interface LayoutProps {
  user: UserInfo;
  stats: HabitStats | null;
  onLogout: () => Promise<void>;
  children: React.ReactNode;
}

export function Layout({ user, stats, onLogout, children }: LayoutProps) {
  const location = useLocation();
  const [loggingOut, setLoggingOut] = useState(false);
  const { isDark, toggleTheme } = useTheme();

  useEffect(() => {
    document.title = 'Project -QA1226';
  }, []);

  const navItems = [
    { to: '/', label: 'Capture', icon: Sparkles },
    { to: '/recall', label: 'Recall', icon: MessageSquareText },
    { to: '/map', label: 'Memory Map', icon: Compass },
    { to: '/notes', label: 'Notes', icon: BookOpen },
    { to: '/profile', label: 'Profile', icon: UserIcon },
  ];

  const handleLogout = async () => {
    setLoggingOut(true);
    try {
      try {
        window.sessionStorage.removeItem(`qa1226_capture_session_${user.id}`);
        window.sessionStorage.removeItem(`qa1226_recall_session_${user.id}`);
      } catch {
        // ignore
      }
      await onLogout();
    } finally {
      setLoggingOut(false);
    }
  };

  const renderHabitItems = (compact = false) =>
    stats ? (
      <div
        aria-label="Gentle cumulative progress"
        className={`flex items-center gap-2 text-xs font-semibold text-[#0F3D40] dark:text-[#CBEFF2] ${
          compact ? 'flex-wrap justify-center' : 'whitespace-nowrap'
        }`}
      >
        <span className="inline-flex items-center gap-1.5">
          <CalendarHeart className="h-3.5 w-3.5 text-[#FF2E63]" />
          <span>Days you&apos;ve written: {stats.days_written}</span>
        </span>
        <span className="text-[#0F3D40]/35 dark:text-[#71C9CE]/40" aria-hidden="true">
          •
        </span>
        <span>Memories: {stats.total_memories}</span>
        <span className="text-[#0F3D40]/35 dark:text-[#71C9CE]/40" aria-hidden="true">
          •
        </span>
        <span>This week: {stats.this_week}</span>
      </div>
    ) : null;

  return (
    <div className="min-h-screen flex flex-col text-[#0F3D40] dark:text-[#E3FDFD]">
      {/* Signature rose-teal top stripe */}
      <div className="h-1 w-full bg-gradient-to-r from-[#71C9CE] via-[#FF2E63] to-[#71C9CE]" />

      <header className="sticky top-0 z-30 border-b border-[#A6E3E9]/90 bg-[#E3FDFD]/90 dark:border-[#1B4B52] dark:bg-[#071A1D]/90 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-3 px-4 sm:px-6 lg:px-8">
          {/* Left: Brand */}
          <Link
            to="/"
            className="group inline-flex shrink-0 items-center gap-2.5 rounded-xl py-1 pr-2 text-base font-extrabold tracking-tight text-[#0F3D40] dark:text-[#E3FDFD] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#FF2E63] whitespace-nowrap"
          >
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-br from-[#FF2E63] to-[#ff527d] text-white shadow-sm shadow-[#FF2E63]/30 transition group-hover:scale-105">
              <Sparkles className="h-4 w-4" />
            </span>
            <span>Project -QA1226</span>
          </Link>

          {/* Center: Unified segmented nav rail on md+ */}
          <nav
            aria-label="Primary navigation"
            className="hidden md:flex items-center gap-1 rounded-2xl border border-[#A6E3E9] bg-[#CBF1F5]/85 dark:border-[#1E535A] dark:bg-[#0C262B] p-1 shadow-2xs"
          >
            {navItems.map((item) => {
              const active = location.pathname === item.to;
              const Icon = item.icon;
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-[13px] font-bold whitespace-nowrap transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-[#FF2E63] ${
                    active
                      ? 'bg-white text-[#0F3D40] shadow-xs ring-1 ring-[#FF2E63]/35 dark:bg-[#143D44] dark:text-[#E3FDFD] dark:ring-[#FF2E63]/60'
                      : 'text-[#0F3D40]/75 hover:bg-white/60 hover:text-[#0F3D40] dark:text-[#A6E3E9]/75 dark:hover:bg-[#143D44]/60 dark:hover:text-[#E3FDFD]'
                  }`}
                >
                  <Icon className={`h-3.5 w-3.5 ${active ? 'text-[#FF2E63]' : 'text-[#0F3D40]/65 dark:text-[#71C9CE]/80'}`} />
                  <span>{item.label}</span>
                  {active && <span className="ml-0.5 h-1.5 w-1.5 rounded-full bg-[#FF2E63]" />}
                </Link>
              );
            })}
          </nav>

          {/* Right: Cumulative stats (xl+), theme toggle, Log out */}
          <div className="flex shrink-0 items-center gap-2">
            {stats && (
              <div className="hidden xl:flex items-center rounded-full border border-[#A6E3E9] bg-white/80 dark:border-[#1E535A] dark:bg-[#0C262B] px-3.5 py-1.5 shadow-2xs">
                {renderHabitItems(false)}
              </div>
            )}
            <button
              type="button"
              onClick={toggleTheme}
              aria-label="Toggle dark mode"
              title={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
              className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-[#A6E3E9] bg-white/85 text-[#0F3D40] shadow-2xs hover:border-[#FF2E63]/50 hover:text-[#FF2E63] dark:border-[#1E535A] dark:bg-[#0C262B] dark:text-[#E3FDFD] dark:hover:border-[#FF2E63]/60 dark:hover:text-[#FF2E63] transition"
            >
              {isDark ? <Sun className="h-4 w-4 text-[#FF2E63]" /> : <Moon className="h-4 w-4" />}
            </button>
            <button
              type="button"
              onClick={handleLogout}
              disabled={loggingOut}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#A6E3E9] bg-white/85 px-3.5 py-1.5 text-[13px] font-bold text-[#0F3D40] shadow-2xs hover:border-[#FF2E63]/50 hover:text-[#FF2E63] dark:border-[#1E535A] dark:bg-[#0C262B] dark:text-[#E3FDFD] dark:hover:border-[#FF2E63]/60 dark:hover:text-[#FF2E63] transition whitespace-nowrap disabled:opacity-60"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>{loggingOut ? 'Leaving...' : 'Log out'}</span>
            </button>
          </div>
        </div>

        {/* Clean mobile nav row */}
        <nav
          aria-label="Mobile navigation"
          className="flex md:hidden items-center gap-1.5 overflow-x-auto border-t border-[#A6E3E9]/60 bg-[#CBF1F5]/50 dark:border-[#1B4B52] dark:bg-[#0C262B]/60 px-4 py-2"
        >
          {navItems.map((item) => {
            const active = location.pathname === item.to;
            const Icon = item.icon;
            return (
              <Link
                key={item.to}
                to={item.to}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-bold whitespace-nowrap transition ${
                  active
                    ? 'bg-white text-[#0F3D40] shadow-2xs ring-1 ring-[#FF2E63]/35 dark:bg-[#143D44] dark:text-[#E3FDFD] dark:ring-[#FF2E63]/60'
                    : 'text-[#0F3D40]/75 hover:bg-white/60 dark:text-[#A6E3E9]/75 dark:hover:bg-[#143D44]/60'
                }`}
              >
                <Icon className={`h-3.5 w-3.5 ${active ? 'text-[#FF2E63]' : 'text-[#0F3D40]/65 dark:text-[#71C9CE]/80'}`} />
                <span>{item.label}</span>
              </Link>
            );
          })}
        </nav>

        {/* Clean balanced habit summary bar below navbar on viewports < xl */}
        {stats && (
          <div className="flex xl:hidden items-center justify-center border-t border-[#A6E3E9]/60 bg-white/55 dark:border-[#1B4B52] dark:bg-[#0C262B]/60 px-4 py-1.5">
            {renderHabitItems(true)}
          </div>
        )}
      </header>

      <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6 sm:py-8 lg:px-8">
        {children}
      </main>

      <footer className="border-t border-[#A6E3E9]/80 bg-white/65 dark:border-[#1B4B52] dark:bg-[#071A1D]/85 py-4 text-center text-xs text-[#0F3D40]/75 dark:text-[#A6E3E9]/70 px-4">
        <p className="max-w-4xl mx-auto">
          100% private local-first vault · AI runs locally via Ollama (Gemma 4) — zero external API calls. Signed in as{' '}
          <span className="font-bold text-[#0F3D40] dark:text-[#E3FDFD]">{user.name || user.email}</span> ({user.timezone}).
          {' · '}
          <button
            type="button"
            onClick={() => void api.getStats()}
            className="font-semibold underline decoration-[#FF2E63]/60 hover:decoration-[#FF2E63]"
          >
            Local-first memory vault
          </button>
        </p>
      </footer>
    </div>
  );
}
