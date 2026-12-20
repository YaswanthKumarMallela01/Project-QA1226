import { useEffect, useState } from 'react';
import {
  ArrowUp,
  Check,
  Code2,
  Copy,
  Cpu,
  Database,
  Download,
  ExternalLink,
  FolderArchive,
  GitBranch,
  HardDrive,
  Layers,
  Linkedin,
  Lock,
  Moon,
  Play,
  ShieldCheck,
  Sparkles,
  Sun,
  Terminal,
} from 'lucide-react';
import { InteractiveSandbox } from './components/InteractiveSandbox';
import { PROJECT_LINKS } from './demoData';

const NAV_ITEMS = [
  { id: 'video', label: 'Demo Video' },
  { id: 'sandbox', label: 'Try Sandbox' },
  { id: 'architecture', label: 'Architecture' },
  { id: 'stack', label: 'Tech Stack' },
  { id: 'install', label: 'Download & Run' },
  { id: 'links', label: 'Links' },
];

function CopyCommand({ label, command }: { label: string; command: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard fallback ignored if disallowed
    }
  };

  return (
    <div className="rounded-2xl border border-[#A6E3E9] bg-[#041416] dark:border-zinc-800 dark:bg-black overflow-hidden">
      <div className="flex items-center justify-between border-b border-white/10 px-4 py-2 text-[11px] font-bold text-zinc-400">
        <span className="inline-flex items-center gap-1.5">
          <Terminal className="h-3.5 w-3.5 text-[#FF2E63]" />
          {label}
        </span>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 text-[10px] font-bold text-zinc-200 hover:border-[#FF2E63]/60 hover:text-white transition"
        >
          {copied ? (
            <>
              <Check className="h-3 w-3 text-emerald-400" />
              Copied
            </>
          ) : (
            <>
              <Copy className="h-3 w-3" />
              Copy
            </>
          )}
        </button>
      </div>
      <pre className="overflow-x-auto px-4 py-3 text-xs leading-relaxed text-emerald-300 font-mono">
        {command}
      </pre>
    </div>
  );
}

export function App() {
  const [isDark, setIsDark] = useState<boolean>(() => {
    try {
      return localStorage.getItem('qa1226_showcase_theme') === 'dark';
    } catch {
      return false;
    }
  });
  const [scrollPct, setScrollPct] = useState(0);
  const [activeSection, setActiveSection] = useState('video');
  const [showTopBtn, setShowTopBtn] = useState(false);

  useEffect(() => {
    const root = document.documentElement;
    if (isDark) root.classList.add('dark');
    else root.classList.remove('dark');
    try {
      localStorage.setItem('qa1226_showcase_theme', isDark ? 'dark' : 'light');
    } catch {
      // ignore
    }
  }, [isDark]);

  useEffect(() => {
    const onScroll = () => {
      const y = window.scrollY;
      const max = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
      setScrollPct(Math.min(100, Math.round((y / max) * 100)));
      setShowTopBtn(y > 480);

      for (const item of [...NAV_ITEMS].reverse()) {
        const el = document.getElementById(item.id);
        if (el && el.getBoundingClientRect().top <= 140) {
          setActiveSection(item.id);
          break;
        }
      }
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  const scrollTo = (id: string) => {
    const el = document.getElementById(id);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <div className="min-h-screen flex flex-col">
      {/* Reading Progress Bar */}
      <div className="fixed top-0 left-0 right-0 z-50 h-0.5 bg-transparent pointer-events-none">
        <div
          className="h-full bg-[#FF2E63] transition-[width] duration-150"
          style={{ width: `${scrollPct}%` }}
        />
      </div>

      {/* Sticky Glass Header */}
      <header className="sticky top-0 z-40 border-b border-[#A6E3E9]/80 bg-[#E3FDFD]/88 backdrop-blur-md dark:border-zinc-800 dark:bg-black/92">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <a
            href="#hero"
            onClick={(e) => {
              e.preventDefault();
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            className="flex items-center gap-2.5 shrink-0"
          >
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-[#FF2E63] text-white shadow-xs">
              <Sparkles className="h-4 w-4" />
            </span>
            <span className="text-base font-extrabold tracking-tight">Project -QA1226</span>
          </a>

          <nav aria-label="Section navigation" className="hidden md:flex items-center gap-1 rounded-full border border-[#A6E3E9] bg-white/75 p-1 dark:border-zinc-800 dark:bg-[#0D0D10]">
            {NAV_ITEMS.map((item) => {
              const active = activeSection === item.id;
              return (
                <a
                  key={item.id}
                  href={`#${item.id}`}
                  onClick={(e) => {
                    e.preventDefault();
                    scrollTo(item.id);
                  }}
                  className={`rounded-full px-3.5 py-1.5 text-xs font-bold transition ${
                    active
                      ? 'bg-[#FF2E63] text-white shadow-xs'
                      : 'text-[#0F3D40]/80 hover:text-[#0F3D40] dark:text-zinc-400 dark:hover:text-zinc-100'
                  }`}
                >
                  {item.label}
                </a>
              );
            })}
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            <a
              href={PROJECT_LINKS.repo}
              target="_blank"
              rel="noreferrer"
              aria-label="GitHub Repository"
              className="hidden sm:inline-flex h-9 items-center gap-1.5 rounded-xl border border-[#A6E3E9] bg-white px-3 text-xs font-bold hover:border-[#FF2E63]/50 hover:text-[#FF2E63] dark:border-zinc-800 dark:bg-[#111115] dark:text-zinc-200 transition"
            >
              <GitBranch className="h-3.5 w-3.5" />
              GitHub
            </a>
            <a
              href={PROJECT_LINKS.linkedin}
              target="_blank"
              rel="noreferrer"
              aria-label="LinkedIn Profile"
              className="hidden sm:inline-flex h-9 items-center gap-1.5 rounded-xl border border-[#A6E3E9] bg-white px-3 text-xs font-bold hover:border-[#FF2E63]/50 hover:text-[#FF2E63] dark:border-zinc-800 dark:bg-[#111115] dark:text-zinc-200 transition"
            >
              <Linkedin className="h-3.5 w-3.5" />
              LinkedIn
            </a>
            <button
              type="button"
              aria-label="Toggle dark mode"
              onClick={() => setIsDark((v) => !v)}
              className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-[#A6E3E9] bg-white text-[#0F3D40] hover:border-[#FF2E63]/50 hover:text-[#FF2E63] dark:border-zinc-800 dark:bg-[#111115] dark:text-zinc-200 transition"
            >
              {isDark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-8 sm:px-6 sm:py-12 space-y-20">
        {/* HERO SECTION */}
        <section id="hero" className="text-center max-w-4xl mx-auto space-y-6 pt-2">
          <div className="inline-flex flex-wrap items-center justify-center gap-2 rounded-full border border-[#FF2E63]/35 bg-[#FF2E63]/10 px-4 py-1.5 text-xs font-extrabold text-[#FF2E63]">
            <Lock className="h-3.5 w-3.5" />
            <span>100% Local AI Privacy · Zero Cloud API Calls · Runs on Your Machine</span>
          </div>

          <h1 className="text-3xl sm:text-5xl font-black tracking-tight text-[#0F3D40] dark:text-white leading-[1.12]">
            Your Personal Memory Vault &mdash; Powered Locally by{' '}
            <span className="text-[#FF2E63]">Gemma 4</span> &amp;{' '}
            <span className="underline decoration-[#71C9CE] decoration-4 underline-offset-4">
              pgvector HNSW
            </span>
          </h1>

          <p className="text-base sm:text-lg text-[#0F3D40]/80 dark:text-zinc-300 leading-relaxed max-w-3xl mx-auto">
            Why trust third-party cloud APIs with your confidential thoughts?{' '}
            <strong>Project -QA1226</strong> keeps your raw notes strictly inside local PostgreSQL, runs
            inference via local Ollama (<strong>gemma4:latest</strong> +{' '}
            <strong>nomic-embed-text</strong>), routes counting vs. reflection queries cleanly, and protects
            against data loss with AES-256-GCM offsite backups.
          </p>

          <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
            <button
              type="button"
              onClick={() => scrollTo('video')}
              className="inline-flex items-center gap-2 rounded-2xl bg-[#FF2E63] px-6 py-3 text-sm font-bold text-white shadow-md hover:bg-[#e02454] transition"
            >
              <Play className="h-4 w-4 fill-current" />
              Watch 90s Live Demo
            </button>
            <button
              type="button"
              onClick={() => scrollTo('sandbox')}
              className="inline-flex items-center gap-2 rounded-2xl border border-[#A6E3E9] bg-white px-5 py-3 text-sm font-bold text-[#0F3D40] hover:border-[#FF2E63]/60 hover:text-[#FF2E63] dark:border-zinc-800 dark:bg-[#111115] dark:text-zinc-100 transition"
            >
              <Sparkles className="h-4 w-4 text-[#FF2E63]" />
              Try Interactive Sandbox
            </button>
            <button
              type="button"
              onClick={() => scrollTo('install')}
              className="inline-flex items-center gap-2 rounded-2xl border border-[#A6E3E9] bg-white/80 px-5 py-3 text-sm font-bold text-[#0F3D40] hover:border-[#FF2E63]/60 dark:border-zinc-800 dark:bg-[#0D0D10] dark:text-zinc-200 transition"
            >
              <Download className="h-4 w-4" />
              Run Locally
            </button>
          </div>

          {/* Engineering Metrics */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 pt-4 text-left">
            {[
              { metric: '0 bytes', label: 'Sent to external LLM APIs' },
              { metric: 'Digital Twin', label: 'Interactive Decision Maker' },
              { metric: '< 300ms', label: 'Exact SQL & Word Counting' },
              { metric: '37 Passed', label: 'Pytest + Playwright E2E Suite' },
            ].map((item) => (
              <div
                key={item.label}
                className="surface-card rounded-2xl border border-[#A6E3E9] dark:border-zinc-800 p-4"
              >
                <div className="text-xl font-black text-[#FF2E63] tabular-nums">{item.metric}</div>
                <div className="mt-0.5 text-xs font-semibold text-[#0F3D40]/75 dark:text-zinc-400">
                  {item.label}
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* DEMO VIDEO THEATER */}
        <section id="video" className="space-y-6">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <span className="text-xs font-extrabold uppercase tracking-widest text-[#FF2E63]">
                Recorded on Local Hardware (Ollama + Gemma 4)
              </span>
              <h2 className="mt-1 text-2xl sm:text-3xl font-black tracking-tight">
                Live Walkthrough Video
              </h2>
              <p className="mt-1 text-sm text-[#0F3D40]/75 dark:text-zinc-400 max-w-2xl">
                Watch live capture streaming tokens from local <code className="font-bold">gemma4:latest</code>,
                uncapped SQL movie &amp; exact-word counting, hybrid reranked recall, Topic Atlas Map, and
                evolving read-only <code className="font-bold">About Me</code> persona.
              </p>
            </div>
            <a
              href={PROJECT_LINKS.driveView}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-2 rounded-2xl border border-[#A6E3E9] bg-white px-4 py-2.5 text-xs font-bold hover:border-[#FF2E63]/60 hover:text-[#FF2E63] dark:border-zinc-800 dark:bg-[#111115] dark:text-zinc-100 transition"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              Open Full HD Video in Google Drive (110 MB)
            </a>
          </div>

          <div className="rounded-3xl border border-[#A6E3E9] dark:border-zinc-800 bg-[#041416] dark:bg-[#09090B] shadow-[0_24px_55px_-22px_rgba(15,61,64,0.35)] overflow-hidden">
            <div className="flex items-center justify-between border-b border-white/10 px-4 py-2.5 text-xs text-zinc-400">
              <div className="flex items-center gap-2">
                <span className="h-2.5 w-2.5 rounded-full bg-[#FF2E63]" />
                <span className="h-2.5 w-2.5 rounded-full bg-amber-400/80" />
                <span className="h-2.5 w-2.5 rounded-full bg-emerald-400/80" />
                <span className="ml-2 font-mono text-[11px] text-zinc-300">
                  Project -QA1226 · Local Docker + Gemma 4 Walkthrough
                </span>
              </div>
              <span className="hidden sm:inline font-mono text-[11px] text-emerald-400">
                100% LOCAL INFERENCE DEMO
              </span>
            </div>

            <div className="relative aspect-video w-full bg-black">
              <iframe
                src={PROJECT_LINKS.drivePreview}
                title="Project -QA1226 Live Local Gemma 4 Walkthrough"
                className="h-full w-full border-0"
                allow="autoplay; fullscreen"
                allowFullScreen
              />
            </div>

            <div className="grid grid-cols-1 gap-2 border-t border-white/10 bg-[#071B1E] dark:bg-black px-4 py-3 text-[11px] text-zinc-300 sm:grid-cols-5">
              {[
                { step: '01', title: 'Live Capture & Token Stream' },
                { step: '02', title: 'SQL Movie Counting (No Top-6 Cap)' },
                { step: '03', title: 'Sub-200ms Exact Word Scan' },
                { step: '04', title: 'Reranked Recall + About Me' },
                { step: '05', title: 'Memory Map & Pitch-Black UI' },
              ].map((ch) => (
                <div key={ch.step} className="flex items-center gap-2">
                  <span className="rounded bg-[#FF2E63]/20 px-1.5 py-0.5 font-mono font-bold text-[#FF2E63]">
                    {ch.step}
                  </span>
                  <span className="truncate font-semibold">{ch.title}</span>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* INTERACTIVE IN-BROWSER SANDBOX */}
        <section id="sandbox" className="space-y-5">
          <div className="max-w-3xl space-y-2">
            <span className="text-xs font-extrabold uppercase tracking-widest text-[#FF2E63]">
              Try Without Installing Anything
            </span>
            <h2 className="text-2xl sm:text-3xl font-black tracking-tight">
              Interactive Browser Sandbox
            </h2>
            <p className="text-sm text-[#0F3D40]/75 dark:text-zinc-400 leading-relaxed">
              Test the <strong>Query Intent Router</strong>, <strong>Decision Maker clarifying Q&amp;A</strong>,{' '}
              <strong>exact word occurrence counter</strong>, <strong>Capture pipeline simulator</strong>,{' '}
              <strong>Memory Map</strong>, and <strong>plain-English About Me evolution</strong> right below on
              pre-loaded sample data. (Real personal vaults run offline on your laptop with PostgreSQL + Gemma 4.)
            </p>
          </div>

          <InteractiveSandbox />
        </section>

        {/* ARCHITECTURE & PRIVACY RATIONALE */}
        <section id="architecture" className="space-y-6">
          <div className="max-w-3xl space-y-2">
            <span className="text-xs font-extrabold uppercase tracking-widest text-[#FF2E63]">
              Why Local-First Architecture Matters
            </span>
            <h2 className="text-2xl sm:text-3xl font-black tracking-tight">
              Designed for Privacy, Retrieval Precision &amp; Zero Data Loss
            </h2>
          </div>

          {/* Privacy Warning Callout */}
          <div className="surface-card rounded-3xl border border-[#FF2E63]/40 p-6 sm:p-7 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-2 max-w-3xl">
              <div className="inline-flex items-center gap-2 text-xs font-extrabold uppercase tracking-wider text-[#FF2E63]">
                <ShieldCheck className="h-4 w-4" />
                Architectural Stance: Your Notes Never Leave Your Hardware
              </div>
              <p className="text-sm leading-relaxed text-[#0F3D40]/85 dark:text-zinc-300">
                Most AI note apps send your unfiltered journals, feelings, and confidential drafts to hosted
                cloud APIs. <strong>Project -QA1226</strong> keeps inference 100% inside your own local Ollama
                daemon (<code className="font-bold">http://127.0.0.1:11434</code>) and stores every byte in your
                own PostgreSQL volume—meaning you never leak private data to test or host a demo.
              </p>
            </div>
            <a
              href={PROJECT_LINKS.issues}
              target="_blank"
              rel="noreferrer"
              className="shrink-0 inline-flex items-center gap-1.5 rounded-2xl border border-[#FF2E63]/40 bg-[#FF2E63]/10 px-4 py-2.5 text-xs font-bold text-[#FF2E63] hover:bg-[#FF2E63] hover:text-white transition"
            >
              Read Resolved Design Issues
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          </div>

          <div className="grid grid-cols-1 gap-5 md:grid-cols-2 lg:grid-cols-3">
            {[
              {
                icon: HardDrive,
                title: 'Save-First Durability & Crash Guard',
                body: 'Every keystroke mirrors to localStorage until PostgreSQL commits. Raw text, SHA-256 checksum, and an initial NoteRevision commit in <50ms BEFORE Ollama runs—with automatic exponential-backoff retries if Ollama is closed.',
              },
              {
                icon: Layers,
                title: 'Dense HNSW + Hybrid RRF + Stage-2 Reranker',
                body: 'Auto-detects Ollama nomic-embed-text:latest (768d asymmetric search_document:/search_query: prefixes + partial pgvector HNSW index) fused with tsvector & pg_trgm typo similarity via RRF Top-25, then reranks to Top-6.',
              },
              {
                icon: Cpu,
                title: '3-Way Query Intent Router (Issue #3)',
                body: 'Pre-retrieval routing avoids Top-6 bias: counting queries route to uncapped SQL + Gemma 4 batch verification (separating unique movies from watchlist entries) and literal word counts resolve via full-text regex in <200ms.',
              },
              {
                icon: Lock,
                title: 'Simple "About Me" + Batch Approve All (Issues #1 & #9)',
                body: 'Writes a plain-English first-person About Me (including your name, favorite podcast/media habits, and varied sentences) with manual Update About Me, Skip, and Update All Pending (N) merge options plus immutable history.',
              },
              {
                icon: Sparkles,
                title: 'Decision Maker Digital Twin (Issue #12)',
                body: 'Asks 2-4 plain-English clarifying questions for real-life "how would I react?" dilemmas, re-scans notes with your answers, and gives deep instinct vs. best-reaction suggestions grounded in About Me and your captured memories.',
              },
              {
                icon: Database,
                title: 'Author-Grouped Map, Podcast Links & Encrypted Backups',
                body: 'Organizes memories in a stationary By Author view (plus drift-free graphs), auto-extracts podcast guests and clickable URLs, and secures everything with scrypt + AES-256-GCM offsite backups verified by pg_restore.',
              },
            ].map((card) => {
              const Icon = card.icon;
              return (
                <article
                  key={card.title}
                  className="surface-card rounded-3xl border border-[#A6E3E9] dark:border-zinc-800 p-6 space-y-2.5 shadow-2xs dark:shadow-none"
                >
                  <div className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-[#FF2E63]/12 text-[#FF2E63]">
                    <Icon className="h-4.5 w-4.5" />
                  </div>
                  <h3 className="text-base font-extrabold">{card.title}</h3>
                  <p className="text-xs sm:text-sm leading-relaxed text-[#0F3D40]/80 dark:text-zinc-400">
                    {card.body}
                  </p>
                </article>
              );
            })}
          </div>
        </section>

        {/* FULL TECH STACK */}
        <section id="stack" className="space-y-6">
          <div>
            <span className="text-xs font-extrabold uppercase tracking-widest text-[#FF2E63]">
              Production-Grade Engineering
            </span>
            <h2 className="mt-1 text-2xl sm:text-3xl font-black tracking-tight">Tech Stack</h2>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {[
              {
                group: 'Local AI & RAG',
                items: [
                  'Ollama Runtime (127.0.0.1:11434)',
                  'Gemma 4 (gemma4:latest JSON Stream)',
                  'nomic-embed-text (768d Neural Vectors)',
                  '3-Way Intent Router + Stage-2 Reranker',
                  'Batched Map-Reduce Synthesis',
                ],
              },
              {
                group: 'Backend & Database',
                items: [
                  'Python 3.14 + FastAPI + Uvicorn SSE',
                  'SQLAlchemy 2 + Alembic Migrations',
                  'PostgreSQL 17 + pgvector HNSW Index',
                  'tsvector FTS + pg_trgm Fuzzy Match',
                  'APScheduler 3 + Argon2id Auth',
                ],
              },
              {
                group: 'Frontend UI',
                items: [
                  'React 18 / TypeScript + Vite 6',
                  'Tailwind CSS v4 (OLED Dark & Teal)',
                  'react-force-graph-2d + Collision Force',
                  'Custom XSS-Safe RichText Renderer',
                  'Session-Persisted Search & Console',
                ],
              },
              {
                group: 'Security, Ops & Testing',
                items: [
                  'Docker Compose External Volumes',
                  'scrypt + AES-256-GCM Verified Backups',
                  'HMAC OTP + CSRF Double-Submit',
                  '37+ Automated Tests (Pytest + Postgres)',
                  'Playwright Headless Chromium E2E',
                ],
              },
            ].map((col) => (
              <div
                key={col.group}
                className="surface-card rounded-3xl border border-[#A6E3E9] dark:border-zinc-800 p-5 space-y-3"
              >
                <h3 className="text-xs font-extrabold uppercase tracking-wider text-[#FF2E63]">
                  {col.group}
                </h3>
                <ul className="space-y-2 text-xs font-semibold text-[#0F3D40]/90 dark:text-zinc-200">
                  {col.items.map((it) => (
                    <li key={it} className="flex items-start gap-2">
                      <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[#71C9CE]" />
                      <span>{it}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </section>

        {/* DOWNLOAD & INSTALL LOCALLY */}
        <section id="install" className="space-y-6">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="max-w-2xl">
              <span className="text-xs font-extrabold uppercase tracking-widest text-[#FF2E63]">
                100% Private Local Deployment
              </span>
              <h2 className="mt-1 text-2xl sm:text-3xl font-black tracking-tight">
                Download &amp; Run on Your Computer
              </h2>
              <p className="mt-1 text-sm text-[#0F3D40]/75 dark:text-zinc-400">
                Requires <strong>Docker Desktop</strong>, <strong>Python 3.12+</strong>, and{' '}
                <strong>Ollama</strong>. Zero external AI keys required.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <a
                href={PROJECT_LINKS.downloadZip}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-2 rounded-2xl bg-[#FF2E63] px-4 py-2.5 text-xs font-bold text-white shadow-xs hover:bg-[#e02454] transition"
              >
                <FolderArchive className="h-4 w-4" />
                Download Source (.ZIP)
              </a>
              <a
                href={PROJECT_LINKS.ollama}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-2 rounded-2xl border border-[#A6E3E9] bg-white px-4 py-2.5 text-xs font-bold hover:border-[#FF2E63]/50 hover:text-[#FF2E63] dark:border-zinc-800 dark:bg-[#111115] dark:text-zinc-200 transition"
              >
                <Download className="h-4 w-4" />
                Install Ollama
              </a>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            <CopyCommand
              label="Step 1 · Pull Local AI Models via Ollama"
              command={`ollama pull gemma4:latest\nollama pull nomic-embed-text:latest\nollama list   # verify both local models are ready`}
            />
            <CopyCommand
              label="Step 2 · Clone Repository & Initialize Secrets + External Volume"
              command={`git clone https://github.com/YaswanthKumarMallela01/Project-QA1226.git\ncd Project-QA1226\npython scripts/setup.py`}
            />
            <CopyCommand
              label="Step 3 · Launch Full PostgreSQL 17 + FastAPI + React Stack"
              command={`docker compose up -d --build\n# Open http://localhost:8000 in your browser`}
            />
            <CopyCommand
              label="Step 4 · Encrypted Backups & Battery-Saving Pause/Resume"
              command={`docker compose exec app python /app/scripts/backup.py --tier manual\npython scripts/sync_offsite.py\ndocker compose stop   # preserves external qa1226_pgdata volume\ndocker compose start  # catches up missed tasks automatically`}
            />
          </div>
        </section>

        {/* AUTHOR & LINKS */}
        <section id="links" className="space-y-5">
          <div className="surface-card rounded-3xl border border-[#A6E3E9] dark:border-zinc-800 p-6 sm:p-8 flex flex-col gap-6 lg:flex-row lg:items-center lg:justify-between">
            <div className="space-y-2 max-w-2xl">
              <span className="text-xs font-extrabold uppercase tracking-widest text-[#FF2E63]">
                Built &amp; Engineered By
              </span>
              <h2 className="text-2xl sm:text-3xl font-black tracking-tight">
                Yaswanth Kumar Mallela
              </h2>
              <p className="text-sm text-[#0F3D40]/80 dark:text-zinc-400 leading-relaxed">
                Full-Stack AI &amp; Backend Engineer focused on reliable hybrid RAG pipelines, PostgreSQL
                vector architecture, privacy-preserving local LLMs, and clean end-to-end product systems.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 shrink-0">
              <a
                href={PROJECT_LINKS.linkedin}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center justify-between gap-3 rounded-2xl bg-[#FF2E63] px-5 py-3 text-xs font-bold text-white shadow-xs hover:bg-[#e02454] transition"
              >
                <span className="inline-flex items-center gap-2">
                  <Linkedin className="h-4 w-4" />
                  LinkedIn Profile
                </span>
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
              <a
                href={PROJECT_LINKS.githubProfile}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center justify-between gap-3 rounded-2xl border border-[#A6E3E9] bg-white px-5 py-3 text-xs font-bold hover:border-[#FF2E63]/60 hover:text-[#FF2E63] dark:border-zinc-800 dark:bg-[#111115] dark:text-zinc-100 transition"
              >
                <span className="inline-flex items-center gap-2">
                  <Code2 className="h-4 w-4" />
                  GitHub Profile
                </span>
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
              <a
                href={PROJECT_LINKS.repo}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center justify-between gap-3 rounded-2xl border border-[#A6E3E9] bg-white px-5 py-3 text-xs font-bold hover:border-[#FF2E63]/60 hover:text-[#FF2E63] dark:border-zinc-800 dark:bg-[#111115] dark:text-zinc-100 transition"
              >
                <span className="inline-flex items-center gap-2">
                  <GitBranch className="h-4 w-4" />
                  Project Source Code
                </span>
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
              <a
                href={PROJECT_LINKS.driveView}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center justify-between gap-3 rounded-2xl border border-[#A6E3E9] bg-white px-5 py-3 text-xs font-bold hover:border-[#FF2E63]/60 hover:text-[#FF2E63] dark:border-zinc-800 dark:bg-[#111115] dark:text-zinc-100 transition"
              >
                <span className="inline-flex items-center gap-2">
                  <Play className="h-4 w-4 text-[#FF2E63]" />
                  Demo Video (Drive)
                </span>
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-[#A6E3E9]/70 dark:border-zinc-800 py-6 text-center text-xs text-[#0F3D40]/70 dark:text-zinc-500">
        <div className="mx-auto max-w-7xl px-4 flex flex-wrap items-center justify-between gap-2">
          <span>
            <strong>Project -QA1226</strong> · Built by Yaswanth Kumar Mallela · Private Local-First AI Vault
          </span>
          <span>Zero external telemetry · Gemma 4 + Ollama + PostgreSQL 17 pgvector</span>
        </div>
      </footer>

      {showTopBtn && (
        <button
          type="button"
          aria-label="Scroll to top"
          onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
          className="fixed bottom-5 right-5 z-40 inline-flex h-10 w-10 items-center justify-center rounded-full bg-[#FF2E63] text-white shadow-lg hover:bg-[#e02454] transition"
        >
          <ArrowUp className="h-4 w-4" />
        </button>
      )}
    </div>
  );
}
