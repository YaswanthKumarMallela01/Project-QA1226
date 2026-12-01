import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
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
    { to: '/', label: 'Capture' },
    { to: '/recall', label: 'Recall' },
    { to: '/map', label: 'Memory Map' },
    { to: '/notes', label: 'Notes' },
    { to: '/profile', label: 'Profile' },
  ];

  const handleLogout = async () => {
    setLoggingOut(true);
    try {
      await onLogout();
    } finally {
      setLoggingOut(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#E3FDFD] text-[#0F3D40]">
      <header className="sticky top-0 z-20 border-b border-[#A6E3E9] bg-[#E3FDFD]/95 backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <Link
              to="/"
              className="text-lg font-bold tracking-tight text-[#0F3D40] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#71C9CE] rounded-md px-1"
            >
              Project -QA1226
            </Link>
            {stats && (
              <div
                aria-label="Gentle cumulative progress"
                className="hidden md:flex items-center gap-2 text-xs font-medium text-[#0F3D40]"
              >
                <span className="rounded-full bg-[#CBF1F5] border border-[#A6E3E9] px-3 py-1">
                  Days you&apos;ve written: {stats.days_written}
                </span>
                <span className="rounded-full bg-[#CBF1F5] border border-[#A6E3E9] px-3 py-1">
                  Memories: {stats.total_memories}
                </span>
                <span className="rounded-full bg-[#CBF1F5] border border-[#A6E3E9] px-3 py-1">
                  This week: {stats.this_week}
                </span>
              </div>
            )}
          </div>

          <nav aria-label="Primary navigation" className="flex flex-wrap items-center gap-1.5">
            {navItems.map((item) => {
              const active = location.pathname === item.to;
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  className={`rounded-xl px-3.5 py-2 text-sm font-semibold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[#0F3D40] ${
                    active
                      ? 'bg-[#71C9CE] text-[#0F3D40] shadow-xs'
                      : 'text-[#0F3D40] hover:bg-[#A6E3E9]/60'
                  }`}
                >
                  {item.label}
                </Link>
              );
            })}
            <button
              type="button"
              onClick={handleLogout}
              disabled={loggingOut}
              className="ml-1 rounded-xl border border-[#A6E3E9] bg-[#CBF1F5] px-3 py-2 text-sm font-semibold text-[#0F3D40] hover:bg-[#A6E3E9] transition disabled:opacity-60"
            >
              {loggingOut ? 'Leaving...' : 'Log out'}
            </button>
          </nav>
        </div>

        {stats && (
          <div className="mx-auto flex md:hidden max-w-6xl flex-wrap gap-2 px-4 pb-2.5 text-xs font-medium text-[#0F3D40]">
            <span className="rounded-full bg-[#CBF1F5] border border-[#A6E3E9] px-2.5 py-0.5">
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

      <footer className="border-t border-[#A6E3E9]/70 bg-[#CBF1F5]/50 py-4 text-center text-xs text-[#0F3D40]/80 px-4">
        <p className="max-w-3xl mx-auto">
          Notes are processed by Google&apos;s Gemini API for embeddings and summaries. Signed in as{' '}
          <span className="font-semibold">{user.name || user.email}</span> ({user.timezone}).
          {' · '}
          <button
            type="button"
            onClick={() => void api.getStats()}
            className="underline decoration-[#71C9CE] hover:opacity-100"
          >
            Local-first memory vault
          </button>
        </p>
      </footer>
    </div>
  );
}
