import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import {
  BookOpen,
  CalendarHeart,
  Compass,
  LogOut,
  MessageSquareText,
  Sparkles,
  User as UserIcon,
} from 'lucide-react';
import type { HabitStats, UserInfo } from '../types';
import { api } from '../api';

interface LayoutProps {
  user: UserInfo;
  stats: HabitStats | null;
  onLogout: () => Promise<void>;
  children: React.ReactNode;
}

export function Layout({ user, stats, onLogout, children }: LayoutProps) {
  const location = useLocation();
  const [loggingOut, setLoggingOut] = useState(false);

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
      } catch {
        // ignore
      }
      await onLogout();
    } finally {
      setLoggingOut(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col text-[#0F3D40]">
      {/* Subtle signature top accent line */}
      <div className="h-1 w-full bg-gradient-to-r from-[#71C9CE] via-[#FF2E63] to-[#71C9CE]" />

      <header className="sticky top-0 z-20 border-b border-[#A6E3E9] bg-[#E3FDFD]/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <Link
              to="/"
              className="group inline-flex items-center gap-2 rounded-xl px-1.5 py-1 text-lg font-extrabold tracking-tight text-[#0F3D40] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#FF2E63]"
            >
              <span className="inline-flex h-7 w-7 items-center justify-center rounded-xl bg-[#FF2E63] text-white shadow-xs transition group-hover:scale-105">
                <Sparkles className="h-4 w-4" />
              </span>
              <span>Project -QA1226</span>
            </Link>
            {stats && (
              <div
                aria-label="Gentle cumulative progress"
                className="hidden lg:flex items-center gap-2 text-xs font-semibold text-[#0F3D40]"
              >
                <span className="inline-flex items-center gap-1.5 rounded-full bg-[#CBF1F5] border border-[#A6E3E9] px-3 py-1 shadow-2xs">
                  <CalendarHeart className="h-3.5 w-3.5 text-[#FF2E63]" />
                  Days you&apos;ve written: {stats.days_written}
                </span>
                <span className="rounded-full bg-[#CBF1F5] border border-[#A6E3E9] px-3 py-1 shadow-2xs">
                  Memories: {stats.total_memories}
                </span>
                <span className="rounded-full bg-[#CBF1F5] border border-[#A6E3E9] px-3 py-1 shadow-2xs">
                  This week: {stats.this_week}
                </span>
              </div>
            )}
          </div>

          <nav aria-label="Primary navigation" className="flex flex-wrap items-center gap-1.5">
            {navItems.map((item) => {
              const active = location.pathname === item.to;
              const Icon = item.icon;
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  className={`relative inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-sm font-semibold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[#FF2E63] ${
                    active
                      ? 'bg-[#71C9CE] text-[#0F3D40] shadow-xs'
                      : 'text-[#0F3D40]/85 hover:bg-[#CBF1F5] hover:text-[#0F3D40]'
                  }`}
                >
                  <Icon className={`h-4 w-4 ${active ? 'text-[#FF2E63]' : 'text-[#0F3D40]/70'}`} />
                  <span>{item.label}</span>
                  {active && (
                    <span className="absolute bottom-0.5 left-1/2 h-0.5 w-6 -translate-x-1/2 rounded-full bg-[#FF2E63]" />
                  )}
                </Link>
              );
            })}
            <button
              type="button"
              onClick={handleLogout}
              disabled={loggingOut}
              className="ml-1 inline-flex items-center gap-1.5 rounded-xl border border-[#A6E3E9] bg-[#CBF1F5] px-3 py-2 text-sm font-semibold text-[#0F3D40] hover:border-[#FF2E63]/50 hover:bg-[#A6E3E9] transition disabled:opacity-60"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>{loggingOut ? 'Leaving...' : 'Log out'}</span>
            </button>
          </nav>
        </div>

        {stats && (
          <div className="mx-auto flex lg:hidden max-w-6xl flex-wrap gap-2 px-4 pb-2.5 text-xs font-semibold text-[#0F3D40]">
            <span className="inline-flex items-center gap-1 rounded-full bg-[#CBF1F5] border border-[#A6E3E9] px-2.5 py-0.5">
              <CalendarHeart className="h-3 w-3 text-[#FF2E63]" />
              Days you&apos;ve written: {stats.days_written}
            </span>
            <span className="rounded-full bg-[#CBF1F5] border border-[#A6E3E9] px-2.5 py-0.5">
              Memories: {stats.total_memories}
            </span>
            <span className="rounded-full bg-[#CBF1F5] border border-[#A6E3E9] px-2.5 py-0.5">
              This week: {stats.this_week}
            </span>
          </div>
        )}
      </header>

      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6 sm:py-8">
        {children}
      </main>

      <footer className="border-t border-[#A6E3E9]/80 bg-[#CBF1F5]/60 py-4 text-center text-xs text-[#0F3D40]/80 px-4">
        <p className="max-w-3xl mx-auto">
          Notes are processed by Google&apos;s Gemini API for embeddings and summaries. Signed in as{' '}
          <span className="font-semibold text-[#0F3D40]">{user.name || user.email}</span> ({user.timezone}).
          {' · '}
          <button
            type="button"
            onClick={() => void api.getStats()}
            className="underline decoration-[#FF2E63]/60 hover:decoration-[#FF2E63]"
          >
            Local-first memory vault
          </button>
        </p>
      </footer>
    </div>
  );
}
