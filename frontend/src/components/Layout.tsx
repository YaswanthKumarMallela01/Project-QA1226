import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import {
  BookOpen,
  CalendarHeart,
  Compass,
  LogOut,
  MessageSquareText,
  Moon,
  Scale,
  Sparkles,
  Sun,
  User as UserIcon,
} from 'lucide-react';
import type { AIQueueStatus, HabitStats, HealthStatus, UserInfo } from '../types';
import { api } from '../api';
import { subscribeNoteSync } from '../sync';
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
  const [personaUpdating, setPersonaUpdating] = useState(false);
  const [pendingPersonaCount, setPendingPersonaCount] = useState(0);
  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [aiQueue, setAiQueue] = useState<AIQueueStatus | null>(null);
  const { isDark, toggleTheme } = useTheme();

  useEffect(() => {
    document.title = 'Project -QA1226';
  }, []);

  useEffect(() => {
    let active = true;
    let timerId: number | null = null;

    const pollHealthAndQueue = () => {
      void Promise.all([
        api.getHealth().catch(() => null),
        api.getAIQueueStatus().catch(() => null),
      ]).then(([h, q]) => {
        if (!active) return;
        if (h) setHealth(h);
        if (q) setAiQueue(q);
        const fast = Boolean((q && q.total_queued > 0) || (h && h.ai_reachable === false));
        if (timerId) window.clearTimeout(timerId);
        timerId = window.setTimeout(pollHealthAndQueue, fast ? 6000 : 20000);
      });
    };

    const handleNotesEvent = () => {
      if (timerId) window.clearTimeout(timerId);
      timerId = window.setTimeout(pollHealthAndQueue, 300);
    };

    pollHealthAndQueue();
    window.addEventListener('qa1226:notes-activity', handleNotesEvent);
    const unsubSync = subscribeNoteSync(() => {
      handleNotesEvent();
    });
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        handleNotesEvent();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      active = false;
      if (timerId) window.clearTimeout(timerId);
      window.removeEventListener('qa1226:notes-activity', handleNotesEvent);
      unsubSync();
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [user.id]);

  useEffect(() => {
    let active = true;
    let timerId: number | null = null;

    const pollPersonaStatus = () => {
      void api
        .getPersonaStatus()
        .then((res) => {
          if (!active) return;
          setPersonaUpdating(res.updating);
          setPendingPersonaCount(res.pending_count ?? 0);
          if (timerId) window.clearTimeout(timerId);
          timerId = window.setTimeout(pollPersonaStatus, res.updating ? 1800 : 12000);
        })
        .catch(() => {
          if (!active) return;
          if (timerId) window.clearTimeout(timerId);
          timerId = window.setTimeout(pollPersonaStatus, 12000);
        });
    };

    const handleActivityEvent = () => {
      if (timerId) window.clearTimeout(timerId);
      timerId = window.setTimeout(pollPersonaStatus, 250);
    };

    pollPersonaStatus();
    window.addEventListener('qa1226:persona-activity', handleActivityEvent);
    return () => {
      active = false;
      if (timerId) window.clearTimeout(timerId);
      window.removeEventListener('qa1226:persona-activity', handleActivityEvent);
    };
  }, [user.id]);

  const navItems = [
    { to: '/', label: 'Capture', icon: Sparkles },
    { to: '/recall', label: 'Recall', icon: MessageSquareText },
    { to: '/decisions', label: 'Decision Maker', icon: Scale },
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
        window.sessionStorage.removeItem(`qa1226_decision_session_${user.id}`);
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
        className={`flex items-center gap-2 text-xs font-semibold text-[#0F3D40] dark:text-zinc-200 ${
          compact ? 'flex-wrap justify-center' : 'whitespace-nowrap'
        }`}
      >
        <span className="inline-flex items-center gap-1.5">
          <CalendarHeart className="h-3.5 w-3.5 text-[#FF2E63]" />
          <span>Days you&apos;ve written: {stats.days_written}</span>
        </span>
        <span className="text-[#0F3D40]/35 dark:text-zinc-600" aria-hidden="true">
          •
        </span>
        <span>Memories: {stats.total_memories}</span>
        <span className="text-[#0F3D40]/35 dark:text-zinc-600" aria-hidden="true">
          •
        </span>
        <span>This week: {stats.this_week}</span>
      </div>
    ) : null;

  return (
    <div className="min-h-screen flex flex-col text-[#0F3D40] dark:text-zinc-100">
      {/* Signature rose-teal top stripe */}
      <div className="h-1 w-full bg-gradient-to-r from-[#71C9CE] via-[#FF2E63] to-[#71C9CE]" />

      <header className="sticky top-0 z-30 border-b border-[#A6E3E9]/90 bg-[#E3FDFD]/90 dark:border-zinc-800 dark:bg-black/95 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-2 px-4 sm:px-6 xl:px-8">
          {/* Left: Brand */}
          <Link
            to="/"
            className="group inline-flex shrink-0 items-center gap-2 rounded-xl py-1 pr-1 text-[15px] lg:text-base font-extrabold tracking-tight text-[#0F3D40] dark:text-zinc-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#FF2E63] whitespace-nowrap"
          >
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-br from-[#FF2E63] to-[#ff527d] text-white shadow-sm shadow-[#FF2E63]/30 transition group-hover:scale-105">
              <Sparkles className="h-4 w-4" />
            </span>
            <span>Project -QA1226</span>
          </Link>

          {/* Center: Unified segmented nav rail on lg+ (mobile/tablet uses scrollable row below) */}
          <nav
            aria-label="Primary navigation"
            className="hidden lg:flex items-center gap-1 rounded-2xl border border-[#A6E3E9] bg-[#CBF1F5]/85 dark:border-zinc-800 dark:bg-[#0D0D10] p-1 shadow-2xs"
          >
            {navItems.map((item) => {
              const active = location.pathname === item.to;
              const Icon = item.icon;
              const isUpdatingProfile = item.to === '/profile' && personaUpdating;
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  className={`inline-flex items-center gap-1.5 rounded-xl px-2.5 xl:px-3 py-1.5 text-[12.5px] xl:text-[13px] font-bold whitespace-nowrap transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-[#FF2E63] ${
                    active
                      ? 'bg-white text-[#0F3D40] shadow-xs ring-1 ring-[#FF2E63]/35 dark:bg-[#19191F] dark:text-white dark:ring-[#FF2E63]/70'
                      : 'text-[#0F3D40]/75 hover:bg-white/60 hover:text-[#0F3D40] dark:text-zinc-400 dark:hover:bg-[#141418] dark:hover:text-zinc-100'
                  }`}
                >
                  <Icon className={`h-3.5 w-3.5 ${active ? 'text-[#FF2E63]' : 'text-[#0F3D40]/65 dark:text-zinc-400'}`} />
                  <span>{item.label}</span>
                  {isUpdatingProfile ? (
                    <span
                      data-testid="profile-updating-dot"
                      title="Gemma 4 is updating your About Me in the background"
                      className="relative ml-0.5 flex h-2 w-2"
                    >
                      <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#FF2E63] opacity-80" />
                      <span className="relative inline-flex h-2 w-2 rounded-full bg-[#FF2E63]" />
                    </span>
                  ) : item.to === '/profile' && pendingPersonaCount > 0 ? (
                    <span
                      data-testid="profile-pending-badge"
                      title={`${pendingPersonaCount} note(s) waiting for About Me approval`}
                      className="ml-0.5 rounded-full bg-[#FF2E63] px-1.5 py-0.2 text-[10px] font-bold text-white tabular-nums"
                    >
                      {pendingPersonaCount}
                    </span>
                  ) : (
                    active && <span className="ml-0.5 h-1.5 w-1.5 rounded-full bg-[#FF2E63]" />
                  )}
                </Link>
              );
            })}
          </nav>

          {/* Right: Ollama status chip, theme toggle, Log out (stats live in balanced sub-bar below so nothing ever clips) */}
          <div className="flex shrink-0 items-center gap-2">
            {(health || aiQueue) && (
              <Link
                to={aiQueue && aiQueue.total_queued > 0 ? '/notes?filter=pending' : '/notes'}
                data-testid="ollama-status-chip"
                title={
                  (aiQueue?.ai_reachable ?? health?.ai_reachable ?? true)
                    ? `Local AI (${health?.chat_model || 'gemma4:latest'}) is online${aiQueue?.total_queued ? ` · ${aiQueue.total_queued} queued` : ''}`
                    : 'Local Ollama daemon is paused or offline — saved notes stay safe and will retry automatically'
                }
                className={`inline-flex h-8 items-center gap-1.5 rounded-xl border px-2.5 text-[11px] font-bold whitespace-nowrap transition ${
                  !(aiQueue?.ai_reachable ?? health?.ai_reachable ?? true)
                    ? 'border-amber-400/70 bg-amber-50 text-amber-800 dark:border-amber-500/40 dark:bg-amber-950/40 dark:text-amber-200'
                    : aiQueue && aiQueue.total_queued > 0
                      ? 'border-[#FF2E63]/45 bg-[#FF2E63]/10 text-[#FF2E63]'
                      : 'border-[#A6E3E9] bg-white/80 text-[#0F3D40] dark:border-zinc-800 dark:bg-[#0A0A0D] dark:text-zinc-200'
                }`}
              >
                <span
                  className={`h-2 w-2 rounded-full ${
                    !(aiQueue?.ai_reachable ?? health?.ai_reachable ?? true)
                      ? 'bg-amber-500 animate-pulse'
                      : aiQueue && aiQueue.total_queued > 0
                        ? 'bg-[#FF2E63] animate-pulse'
                        : 'bg-emerald-500'
                  }`}
                />
                <span className="hidden xl:inline">
                  {!(aiQueue?.ai_reachable ?? health?.ai_reachable ?? true) ? 'Ollama paused' : 'Ollama'}
                </span>
                {aiQueue && aiQueue.total_queued > 0 && (
                  <span className="rounded-full bg-[#FF2E63] px-1.5 py-0.2 text-[10px] text-white tabular-nums">
                    {aiQueue.total_queued}
                  </span>
                )}
              </Link>
            )}
            <button
              type="button"
              onClick={toggleTheme}
              aria-label="Toggle dark mode"
              title={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
              className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-[#A6E3E9] bg-white/85 text-[#0F3D40] shadow-2xs hover:border-[#FF2E63]/50 hover:text-[#FF2E63] dark:border-zinc-800 dark:bg-[#0A0A0D] dark:text-zinc-200 dark:hover:border-[#FF2E63]/60 dark:hover:text-[#FF2E63] transition"
            >
              {isDark ? <Sun className="h-4 w-4 text-[#FF2E63]" /> : <Moon className="h-4 w-4" />}
            </button>
            <button
              type="button"
              onClick={handleLogout}
              disabled={loggingOut}
              aria-label={loggingOut ? 'Leaving...' : 'Log out'}
              title="Log out"
              className="inline-flex h-8 xl:h-auto items-center justify-center gap-1.5 rounded-xl border border-[#A6E3E9] bg-white/85 px-2.5 xl:px-3.5 py-1.5 text-[13px] font-bold text-[#0F3D40] shadow-2xs hover:border-[#FF2E63]/50 hover:text-[#FF2E63] dark:border-zinc-800 dark:bg-[#0A0A0D] dark:text-zinc-200 dark:hover:border-[#FF2E63]/60 dark:hover:text-[#FF2E63] transition whitespace-nowrap disabled:opacity-60"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span className="hidden xl:inline">{loggingOut ? 'Leaving...' : 'Log out'}</span>
            </button>
          </div>
        </div>

        {/* Clean mobile/tablet nav row (< lg) */}
        <nav
          aria-label="Mobile navigation"
          className="flex lg:hidden items-center gap-1.5 overflow-x-auto border-t border-[#A6E3E9]/60 bg-[#CBF1F5]/50 dark:border-zinc-800 dark:bg-[#09090B] px-4 py-2"
        >
          {navItems.map((item) => {
            const active = location.pathname === item.to;
            const Icon = item.icon;
            const isUpdatingProfile = item.to === '/profile' && personaUpdating;
            return (
              <Link
                key={item.to}
                to={item.to}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-bold whitespace-nowrap transition ${
                  active
                    ? 'bg-white text-[#0F3D40] shadow-2xs ring-1 ring-[#FF2E63]/35 dark:bg-[#19191F] dark:text-white dark:ring-[#FF2E63]/70'
                    : 'text-[#0F3D40]/75 hover:bg-white/60 dark:text-zinc-400 dark:hover:bg-[#141418]'
                }`}
              >
                <Icon className={`h-3.5 w-3.5 ${active ? 'text-[#FF2E63]' : 'text-[#0F3D40]/65 dark:text-zinc-400'}`} />
                <span>{item.label}</span>
                {isUpdatingProfile && (
                  <span
                    data-testid="profile-updating-dot-mobile"
                    title="Gemma 4 is updating your About Me in the background"
                    className="h-2 w-2 rounded-full bg-[#FF2E63] animate-pulse"
                  />
                )}
              </Link>
            );
          })}
        </nav>

        {/* Calm Ollama offline / pending enrichment notice bar */}
        {((aiQueue && !aiQueue.ai_reachable) || (health && health.ai_reachable === false)) && (
          <div
            role="status"
            data-testid="ollama-offline-banner"
            className="flex flex-wrap items-center justify-center gap-2 border-t border-amber-300/60 bg-amber-50/90 dark:border-amber-500/30 dark:bg-amber-950/35 px-4 py-1.5 text-xs font-semibold text-amber-900 dark:text-amber-200"
          >
            <span>
              Local Ollama appears offline — captured notes stay saved safely and will enrich when Ollama restarts
              {aiQueue && aiQueue.total_queued > 0 ? ` (${aiQueue.total_queued} pending)` : ''}.
            </span>
            <Link
              to="/notes?filter=pending"
              className="rounded-lg bg-amber-900/10 dark:bg-amber-400/20 px-2.5 py-0.5 font-bold underline decoration-[#FF2E63]/60 hover:text-[#FF2E63]"
            >
              Open Pending AI Queue
            </Link>
          </div>
        )}

        {/* Clean balanced habit summary bar below navbar so top row stays airy at every zoom/viewport */}
        {stats && (
          <div className="flex items-center justify-center border-t border-[#A6E3E9]/60 bg-white/55 dark:border-zinc-800 dark:bg-[#08080A] px-4 py-1.5">
            {renderHabitItems(true)}
          </div>
        )}
      </header>

      <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6 sm:py-8 lg:px-8">
        {children}
      </main>

      <footer className="border-t border-[#A6E3E9]/80 bg-white/65 dark:border-zinc-800 dark:bg-black/95 py-4 text-center text-xs text-[#0F3D40]/75 dark:text-zinc-400 px-4">
        <p className="max-w-4xl mx-auto">
          100% private local-first vault · AI runs locally via Ollama (
          {health ? `${health.chat_model} · ${health.embed_model}` : 'gemma4:latest'}) — zero external API calls. Signed in as{' '}
          <span className="font-bold text-[#0F3D40] dark:text-zinc-100">{user.name || user.email}</span> ({user.timezone}).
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
