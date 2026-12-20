import { useMemo, useState } from 'react';
import {
  Compass,
  Lock,
  MessageSquareText,
  Pin,
  PlusCircle,
  Scale,
  Search,
  Send,
  Sparkles,
  Terminal,
  User,
} from 'lucide-react';
import {
  INITIAL_ABOUT_ME,
  INITIAL_DEMO_NOTES,
  SANDBOX_DECISIONS,
  runSandboxRecall,
  type DemoNote,
  type SandboxRecallMode,
} from '../demoData';
import { RichText } from './RichText';

type SandboxTab = 'recall' | 'decisions' | 'capture' | 'map' | 'profile';

const PRESET_QUERIES = [
  'How many movies have I watched this year?',
  'How many times have I used the word calm in my notes?',
  'What is my opinion on movies?',
  'Summarize everything across all my notes about focus and systems',
];

const SAMPLE_LIVE_NOTE =
  'I finally understand why great books like Deep Work and quiet films like Arrival hit harder than endless feeds: they demand slow attention, reward calm patience, and stay with you long after the noise stops.';

export function InteractiveSandbox() {
  const [tab, setTab] = useState<SandboxTab>('recall');
  const [notes, setNotes] = useState<DemoNote[]>(INITIAL_DEMO_NOTES);
  const [aboutMe, setAboutMe] = useState(INITIAL_ABOUT_ME);
  const [revisions, setRevisions] = useState<{ reason: string; date: string; text: string }[]>([
    {
      reason: 'initial_synthesis',
      date: '2026-12-09 22:02 IST',
      text: INITIAL_ABOUT_ME,
    },
  ]);
  const [profileDot, setProfileDot] = useState(false);

  // Recall sandbox state
  const [query, setQuery] = useState(PRESET_QUERIES[0]);
  const [recallMode, setRecallMode] = useState<SandboxRecallMode>('auto');
  const [recallResult, setRecallResult] = useState(() =>
    runSandboxRecall(PRESET_QUERIES[0], INITIAL_DEMO_NOTES, INITIAL_ABOUT_ME, 'auto'),
  );

  // Capture sandbox state
  const [draft, setDraft] = useState(SAMPLE_LIVE_NOTE);
  const [capturing, setCapturing] = useState(false);
  const [captureStep, setCaptureStep] = useState(0);
  const [streamTokens, setStreamTokens] = useState('');

  // Map sandbox state
  const [activeTopic, setActiveTopic] = useState<string | null>(null);
  const [selectedMapNodeId, setSelectedMapNodeId] = useState<string>('topic:Cinema');

  // Decision Maker sandbox state
  const [decisionIdx, setDecisionIdx] = useState(0);
  const [decisionStep, setDecisionStep] = useState<'qa' | 'result'>('qa');
  const [decisionAnswers, setDecisionAnswers] = useState<Record<string, string>>({});
  const currentDecision = SANDBOX_DECISIONS[decisionIdx];

  const firstPersonDetected = /\b(i|i'm|i've|my|mine|me)\b/i.test(draft);

  const executeQuery = (qText: string, modeOverride?: SandboxRecallMode) => {
    const clean = qText.trim();
    if (!clean) return;
    const effectiveMode = modeOverride ?? recallMode;
    setQuery(clean);
    setRecallResult(runSandboxRecall(clean, notes, aboutMe, effectiveMode));
  };

  const simulateCapture = () => {
    const clean = draft.trim();
    if (!clean || capturing) return;
    setCapturing(true);
    setCaptureStep(1);
    setStreamTokens('');

    const inferredMovie = /\bwatched\s+([A-Z][a-zA-Z0-9\s]{2,24})/.exec(clean)?.[1]?.trim() || null;
    const newNote: DemoNote = {
      id: `n-${Date.now()}`,
      title: inferredMovie ? `Reflection on ${inferredMovie}` : 'Calm Attention & Creative Patience',
      rawText: clean,
      summary:
        clean.slice(0, 125) + (clean.length > 125 ? '...' : ''),
      noteType: firstPersonDetected ? 'insight' : 'thought',
      author: firstPersonDetected ? 'Rohan Kulkarni' : 'Captured Note',
      sourceTitle: inferredMovie || (/\bdeep work\b/i.test(clean) ? 'Deep Work' : null),
      sourceType: inferredMovie ? 'movie' : 'reflection',
      topics: /\bcinema|arrival|film|movie\b/i.test(clean)
        ? ['Cinema', 'Philosophy']
        : ['Habits', 'Philosophy'],
      importance: 4,
      pinned: true,
      savedAt: 'Just now (local sandbox)',
    };

    const jsonStream = JSON.stringify(
      {
        title: newNote.title,
        note_type: newNote.noteType,
        author_or_speaker: newNote.author,
        source_title: newNote.sourceTitle,
        topics: newNote.topics,
        importance: newNote.importance,
      },
      null,
      2,
    );

    window.setTimeout(() => setCaptureStep(2), 260);
    window.setTimeout(() => {
      setCaptureStep(3);
      let idx = 0;
      const timer = window.setInterval(() => {
        idx += 18;
        setStreamTokens(jsonStream.slice(0, idx));
        if (idx >= jsonStream.length) {
          window.clearInterval(timer);
          setCaptureStep(4);
          window.setTimeout(() => {
            setCaptureStep(5);
            const updatedNotes = [newNote, ...notes];
            setNotes(updatedNotes);
            const nextPersona = `${aboutMe}\n\n**Latest evolution:** Increasingly links deliberate attention—choosing patient books and quiet cinema over shallow feeds—to durable clarity.`;
            setAboutMe(nextPersona);
            setRevisions((prev) => [
              { reason: 'incremental_note_update', date: 'Just now', text: nextPersona },
              ...prev,
            ]);
            setProfileDot(true);
            setDraft('');
            setCapturing(false);
            setRecallResult(runSandboxRecall(query, updatedNotes, nextPersona, recallMode));
          }, 260);
        }
      }, 45);
    }, 520);
  };

  // Topic Hub SVG graph layout for crisp zero-overlap visual inspection
  const mapGraph = useMemo(() => {
    const topicBuckets = new Map<string, DemoNote[]>();
    for (const n of notes) {
      const primary = n.topics[0] || 'Reflections';
      if (!topicBuckets.has(primary)) topicBuckets.set(primary, []);
      topicBuckets.get(primary)!.push(n);
    }
    const topics = [...topicBuckets.entries()].slice(0, 5);
    const cx = 310;
    const cy = 205;
    const hubRadius = 112;

    const hubNodes = topics.map(([topic, items], idx) => {
      const angle = (idx / Math.max(1, topics.length)) * Math.PI * 2 - Math.PI / 2;
      const x = cx + Math.cos(angle) * hubRadius;
      const y = cy + Math.sin(angle) * hubRadius;
      return { id: `topic:${topic}`, topic, count: items.length, x, y, items, angle };
    });

    const leafNodes: {
      id: string;
      note: DemoNote;
      hubId: string;
      x: number;
      y: number;
      hubX: number;
      hubY: number;
    }[] = [];

    for (const h of hubNodes) {
      const shown = h.items.slice(0, activeTopic === h.topic ? 4 : 2);
      shown.forEach((n, lIdx) => {
        const spread = (lIdx - (shown.length - 1) / 2) * 0.48;
        const a = h.angle + spread;
        const dist = 76;
        leafNodes.push({
          id: `note:${n.id}`,
          note: n,
          hubId: h.id,
          x: h.x + Math.cos(a) * dist,
          y: h.y + Math.sin(a) * dist,
          hubX: h.x,
          hubY: h.y,
        });
      });
    }
    return { hubNodes, leafNodes };
  }, [notes, activeTopic]);

  const selectedHub = mapGraph.hubNodes.find((h) => h.id === selectedMapNodeId) || null;
  const selectedLeaf = mapGraph.leafNodes.find((l) => l.id === selectedMapNodeId) || null;

  return (
    <div className="surface-card rounded-3xl border border-[#A6E3E9] dark:border-zinc-800 shadow-[0_22px_50px_-20px_rgba(15,61,64,0.22)] dark:shadow-none overflow-hidden">
      {/* Sandbox Top App Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#A6E3E9]/70 dark:border-zinc-800 bg-[#E3FDFD]/70 dark:bg-[#09090B] px-4 py-3 sm:px-6">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 mr-2">
            <span className="h-2.5 w-2.5 rounded-full bg-[#FF2E63]" />
            <span className="h-2.5 w-2.5 rounded-full bg-[#71C9CE]" />
            <span className="h-2.5 w-2.5 rounded-full bg-[#A6E3E9] dark:bg-zinc-600" />
          </div>
          {(
            [
              { id: 'recall', label: 'Recall', icon: MessageSquareText },
              { id: 'decisions', label: 'Decision Maker', icon: Scale },
              { id: 'capture', label: 'Capture', icon: PlusCircle },
              { id: 'map', label: 'Memory Map', icon: Compass },
              { id: 'profile', label: 'Profile', icon: User },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setTab(item.id);
                  if (item.id === 'profile') setProfileDot(false);
                }}
                className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-bold transition ${
                  active
                    ? 'bg-white text-[#0F3D40] shadow-xs ring-1 ring-[#FF2E63]/40 dark:bg-[#18181D] dark:text-zinc-100 dark:ring-[#FF2E63]/70'
                    : 'text-[#0F3D40]/75 hover:bg-white/75 dark:text-zinc-400 dark:hover:bg-[#141418] dark:hover:text-zinc-200'
                }`}
              >
                <Icon className={`h-3.5 w-3.5 ${active ? 'text-[#FF2E63]' : ''}`} />
                <span>{item.label}</span>
                {item.id === 'profile' && profileDot && (
                  <span className="h-2 w-2 rounded-full bg-[#FF2E63] animate-pulse" />
                )}
              </button>
            );
          })}
        </div>

        <span className="inline-flex items-center gap-1.5 rounded-full border border-[#A6E3E9] bg-white px-3 py-1 text-[11px] font-bold text-[#0F3D40]/80 dark:border-zinc-800 dark:bg-[#111115] dark:text-zinc-300">
          <Sparkles className="h-3 w-3 text-[#FF2E63]" />
          Interactive Sample Vault · {notes.length} notes loaded locally
        </span>
      </div>

      {/* Sandbox Content */}
      <div className="p-4 sm:p-6">
        {tab === 'recall' && (
          <div className="space-y-5">
            <div className="rounded-2xl border border-[#A6E3E9]/80 bg-[#CBF1F5]/45 dark:border-zinc-800 dark:bg-black p-4 space-y-3">
              <div className="flex flex-wrap items-center gap-2 text-xs font-bold">
                <span className="text-[#0F3D40]/70 dark:text-zinc-400">Recall mode:</span>
                {(
                  [
                    { id: 'auto', label: 'Auto Router' },
                    { id: 'focused', label: 'Focused Top-6' },
                    { id: 'analytics', label: 'Counting & SQL' },
                    { id: 'deep', label: 'Deep Reflection (Map-Reduce)' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => {
                      setRecallMode(opt.id);
                      executeQuery(query, opt.id);
                    }}
                    className={`rounded-xl px-3 py-1 transition ${
                      recallMode === opt.id
                        ? 'bg-white text-[#0F3D40] ring-1 ring-[#FF2E63]/50 dark:bg-[#18181D] dark:text-zinc-100'
                        : 'bg-white/60 text-[#0F3D40]/75 hover:bg-white dark:bg-[#111115] dark:text-zinc-400'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              <div className="flex flex-col gap-2.5 sm:flex-row">
                <div className="relative flex-1">
                  <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#0F3D40]/45 dark:text-zinc-500" />
                  <input
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') executeQuery(query);
                    }}
                    placeholder="Ask anything or test counting/semantic recall..."
                    className="h-11 w-full rounded-2xl border border-[#A6E3E9] bg-white pl-10 pr-4 text-sm font-medium focus:border-[#FF2E63] focus:outline-none dark:border-zinc-800 dark:bg-[#09090B] dark:text-zinc-100"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => executeQuery(query)}
                  className="inline-flex h-11 items-center justify-center gap-2 rounded-2xl bg-[#FF2E63] px-5 text-sm font-bold text-white shadow-xs hover:bg-[#e02454] transition"
                >
                  <Sparkles className="h-4 w-4" />
                  Ask memory
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <span className="font-bold text-[#0F3D40]/70 dark:text-zinc-400 mr-1">Try presets:</span>
                {PRESET_QUERIES.map((pq) => (
                  <button
                    key={pq}
                    type="button"
                    onClick={() => executeQuery(pq, 'auto')}
                    className={`rounded-full border px-2.5 py-1 font-semibold transition ${
                      query === pq
                        ? 'border-[#FF2E63] bg-[#FF2E63] text-white'
                        : 'border-[#A6E3E9] bg-white text-[#0F3D40] hover:border-[#FF2E63]/50 dark:border-zinc-800 dark:bg-[#111115] dark:text-zinc-200'
                    }`}
                  >
                    {pq}
                  </button>
                ))}
              </div>
            </div>

            {/* Trace Strip */}
            <div className="rounded-2xl border border-[#A6E3E9]/70 bg-[#041416] p-3.5 font-mono text-[11px] text-emerald-300 dark:border-zinc-800 dark:bg-black space-y-1">
              <div className="flex items-center justify-between text-zinc-400 pb-1 border-b border-white/10">
                <span className="inline-flex items-center gap-1.5 font-bold uppercase tracking-wider text-[10px]">
                  <Terminal className="h-3 w-3 text-[#FF2E63]" />
                  Pipeline Inspector Trace
                </span>
                <span className="rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-bold text-white">
                  {recallResult.routeLabel}
                </span>
              </div>
              {recallResult.traces.map((tr) => (
                <div key={tr} className="leading-snug opacity-95">
                  {tr}
                </div>
              ))}
            </div>

            {/* Answer */}
            <div className="rounded-2xl border border-[#A6E3E9] bg-white/95 dark:border-zinc-800 dark:bg-[#09090B] p-5 space-y-3">
              <div className="flex items-center gap-2">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wider text-[#FF2E63]">
                  <Sparkles className="h-3.5 w-3.5" />
                  Synthesized Answer
                </span>
                <span className="rounded-full border border-[#A6E3E9] bg-[#E3FDFD] px-2.5 py-0.5 text-[10px] font-mono font-bold uppercase text-[#0F3D40] dark:border-zinc-700 dark:bg-[#141418] dark:text-zinc-300">
                  {recallResult.routeLabel}
                </span>
              </div>

              <RichText
                text={recallResult.message}
                className="text-sm sm:text-[15px] font-medium text-[#0F3D40] dark:text-zinc-100"
              />

              {recallResult.analytics && (
                <div className="rounded-2xl border border-[#A6E3E9]/80 bg-[#E3FDFD]/60 dark:border-zinc-800 dark:bg-black p-4 space-y-3">
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3 text-xs">
                    <div className="rounded-xl border border-[#A6E3E9] bg-white dark:border-zinc-800 dark:bg-[#111115] px-3.5 py-2.5">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-[#0F3D40]/60 dark:text-zinc-500">
                        {recallResult.analytics.metricLabel}
                      </div>
                      <div className="mt-0.5 text-xl font-extrabold text-[#FF2E63] tabular-nums">
                        {recallResult.analytics.primaryCount}
                      </div>
                    </div>
                    <div className="rounded-xl border border-[#A6E3E9] bg-white dark:border-zinc-800 dark:bg-[#111115] px-3.5 py-2.5">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-[#0F3D40]/60 dark:text-zinc-500">
                        Matching notes
                      </div>
                      <div className="mt-0.5 text-xl font-extrabold text-[#0F3D40] dark:text-zinc-100 tabular-nums">
                        {recallResult.analytics.matchingNotes}
                      </div>
                    </div>
                    <div className="rounded-xl border border-[#A6E3E9] bg-white dark:border-zinc-800 dark:bg-[#111115] px-3.5 py-2.5">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-[#0F3D40]/60 dark:text-zinc-500">
                        {recallResult.analytics.thirdBoxLabel}
                      </div>
                      <div className="mt-0.5 text-sm font-bold text-[#0F3D40] dark:text-zinc-200">
                        {recallResult.analytics.thirdBoxValue}
                      </div>
                    </div>
                  </div>

                  {recallResult.analytics.chips.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {recallResult.analytics.chips.map((c) => (
                        <span
                          key={c.title}
                          className="rounded-full border border-[#A6E3E9] bg-white px-2.5 py-0.5 text-[11px] font-bold dark:border-zinc-700 dark:bg-[#141418]"
                        >
                          {c.title}
                          {c.count > 1 && <span className="ml-1 text-[#FF2E63]">({c.count})</span>}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Retrieved Evidence Cards */}
            {recallResult.matches.length > 0 && (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {recallResult.matches.slice(0, 4).map((m) => (
                  <div
                    key={m.note.id}
                    className="rounded-2xl border border-[#A6E3E9] bg-white/90 dark:border-zinc-800 dark:bg-[#09090B] p-4 space-y-2 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-extrabold text-sm text-[#0F3D40] dark:text-zinc-100">
                        {m.note.title}
                      </span>
                      <span className="shrink-0 rounded-full bg-[#FF2E63]/10 px-2 py-0.5 text-[10px] font-bold uppercase text-[#FF2E63]">
                        {m.note.noteType}
                      </span>
                    </div>
                    <p className="text-[#0F3D40]/85 dark:text-zinc-300 leading-relaxed line-clamp-2">
                      {m.note.rawText}
                    </p>
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-[#A6E3E9]/50 dark:border-zinc-800">
                      <span className="text-[11px] text-[#0F3D40]/70 dark:text-zinc-400">
                        {m.reason}
                      </span>
                      <div className="flex flex-wrap gap-1 font-mono text-[10px]">
                        {typeof m.signals.exact === 'number' && (
                          <span className="rounded bg-[#FF2E63]/15 px-1.5 py-0.5 font-bold text-[#FF2E63]">
                            exact {m.signals.exact}x
                          </span>
                        )}
                        {typeof m.signals.vec === 'number' && (
                          <span className="rounded bg-[#E3FDFD] border border-[#A6E3E9] px-1.5 py-0.5 dark:bg-[#111115] dark:border-zinc-800">
                            vec {m.signals.vec.toFixed(2)}
                          </span>
                        )}
                        {typeof m.signals.rerank === 'number' && (
                          <span className="rounded bg-[#FF2E63]/15 px-1.5 py-0.5 font-bold text-[#FF2E63]">
                            rerank {m.signals.rerank.toFixed(2)}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {tab === 'capture' && (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            <div className="lg:col-span-6 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-extrabold">Capture a thought into the sample vault</h3>
                {firstPersonDetected && (
                  <span className="rounded-full bg-[#FF2E63]/10 border border-[#FF2E63]/35 px-2.5 py-0.5 text-[11px] font-bold text-[#FF2E63]">
                    Auto-author: Rohan Kulkarni
                  </span>
                )}
              </div>
              <textarea
                rows={5}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder="Write a personal note, movie reflection, or quote (first-person I/my auto-tags author)..."
                className="w-full rounded-2xl border border-[#A6E3E9] bg-white p-3.5 text-sm leading-relaxed focus:border-[#FF2E63] focus:outline-none dark:border-zinc-800 dark:bg-black dark:text-zinc-100"
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setDraft(SAMPLE_LIVE_NOTE)}
                  className="text-xs font-bold text-[#0F3D40]/70 hover:text-[#FF2E63] dark:text-zinc-400"
                >
                  Load demo recording note
                </button>
                <button
                  type="button"
                  disabled={capturing || !draft.trim()}
                  onClick={simulateCapture}
                  className="inline-flex items-center gap-2 rounded-2xl bg-[#FF2E63] px-5 py-2.5 text-xs font-bold text-white shadow-xs hover:bg-[#e02454] disabled:opacity-50 transition"
                >
                  <Send className="h-3.5 w-3.5" />
                  {capturing ? 'Streaming Gemma 4...' : 'Save memory'}
                </button>
              </div>
            </div>

            <div className="lg:col-span-6 space-y-3">
              <div className="rounded-2xl border border-[#A6E3E9] bg-white/90 dark:border-zinc-800 dark:bg-black p-4 space-y-2 text-xs">
                {[
                  { id: 1, name: 'Saving raw note + SHA-256 commit' },
                  { id: 2, name: '768d nomic-embed-text dense embedding' },
                  { id: 3, name: 'Extracting structured JSON via Gemma 4' },
                  { id: 4, name: 'Linking Memory Map + triggering Profile evolution' },
                  { id: 5, name: 'Stored & indexed cleanly' },
                ].map((st) => {
                  const done = captureStep >= st.id;
                  const active = capturing && captureStep === st.id - 1;
                  return (
                    <div
                      key={st.id}
                      className="flex items-center justify-between rounded-xl border border-[#A6E3E9]/60 dark:border-zinc-800 px-3 py-2"
                    >
                      <span className="font-semibold">{st.name}</span>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold ${
                          done
                            ? 'bg-[#FF2E63] text-white'
                            : active
                              ? 'bg-[#CBF1F5] text-[#0F3D40] dark:bg-zinc-800 dark:text-zinc-200'
                              : 'bg-zinc-100 text-zinc-400 dark:bg-zinc-900 dark:text-zinc-600'
                        }`}
                      >
                        {done ? 'Done' : active ? 'Running' : 'Queued'}
                      </span>
                    </div>
                  );
                })}
              </div>

              <div className="rounded-2xl border border-[#A6E3E9]/80 bg-[#041416] p-3.5 font-mono text-[11px] text-emerald-300 dark:border-zinc-800 dark:bg-black">
                <div className="text-[10px] font-bold uppercase tracking-wider text-zinc-400 mb-1.5">
                  Ollama / Gemma 4 Structured JSON Stream
                </div>
                <pre className="whitespace-pre-wrap text-zinc-200 min-h-[84px] text-[11px]">
                  {streamTokens || '// Click "Save memory" to watch the Capture + Persona evolution flow...'}
                </pre>
              </div>
            </div>
          </div>
        )}

        {tab === 'map' && (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            <div className="lg:col-span-8 rounded-2xl border border-[#A6E3E9] bg-[#E3FDFD]/45 dark:border-zinc-800 dark:bg-black p-3 relative">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 text-xs">
                <span className="font-extrabold text-[#0F3D40] dark:text-zinc-200">
                  Topics Atlas Preview (Zero Label Overlap)
                </span>
                {activeTopic && (
                  <button
                    type="button"
                    onClick={() => setActiveTopic(null)}
                    className="rounded-full bg-[#FF2E63] px-2.5 py-0.5 text-[11px] font-bold text-white"
                  >
                    Focused: {activeTopic} ×
                  </button>
                )}
              </div>
              <svg viewBox="0 0 620 410" className="w-full h-auto select-none">
                {mapGraph.leafNodes.map((leaf) => {
                  const isFocused = selectedMapNodeId === leaf.id || selectedMapNodeId === leaf.hubId;
                  return (
                    <line
                      key={`lnk-${leaf.id}`}
                      x1={leaf.hubX}
                      y1={leaf.hubY}
                      x2={leaf.x}
                      y2={leaf.y}
                      stroke={isFocused ? '#FF2E63' : '#71C9CE'}
                      strokeOpacity={isFocused ? 0.9 : 0.45}
                      strokeWidth={isFocused ? 2.2 : 1.4}
                    />
                  );
                })}

                {mapGraph.leafNodes.map((leaf) => {
                  const sel = selectedMapNodeId === leaf.id;
                  return (
                    <g
                      key={leaf.id}
                      className="cursor-pointer"
                      onClick={() => setSelectedMapNodeId(leaf.id)}
                    >
                      <circle
                        cx={leaf.x}
                        cy={leaf.y}
                        r={leaf.note.pinned ? 7 : 5.5}
                        fill={leaf.note.pinned ? '#FF2E63' : '#CBF1F5'}
                        stroke={sel ? '#FF2E63' : '#0F3D40'}
                        strokeWidth={sel ? 2.4 : 1.4}
                      />
                      <rect
                        x={leaf.x - 56}
                        y={leaf.y + 9}
                        width={112}
                        height={18}
                        rx={6}
                        fill={sel ? '#FF2E63' : 'rgba(255,255,255,0.92)'}
                        stroke={sel ? '#FF2E63' : '#A6E3E9'}
                      />
                      <text
                        x={leaf.x}
                        y={leaf.y + 21}
                        textAnchor="middle"
                        fontSize="9.5"
                        fontWeight="700"
                        fill={sel ? '#FFFFFF' : '#0F3D40'}
                      >
                        {leaf.note.title.length > 18
                          ? `${leaf.note.title.slice(0, 17)}…`
                          : leaf.note.title}
                      </text>
                    </g>
                  );
                })}

                {mapGraph.hubNodes.map((hub) => {
                  const sel = selectedMapNodeId === hub.id;
                  return (
                    <g
                      key={hub.id}
                      className="cursor-pointer"
                      onClick={() => {
                        setSelectedMapNodeId(hub.id);
                        setActiveTopic(hub.topic);
                      }}
                    >
                      <circle
                        cx={hub.x}
                        cy={hub.y}
                        r={12}
                        fill="#0F766E"
                        stroke={sel ? '#FF2E63' : '#ffffff'}
                        strokeWidth={2.5}
                      />
                      <rect
                        x={hub.x - 58}
                        y={hub.y - 29}
                        width={116}
                        height={19}
                        rx={8}
                        fill={sel ? '#FF2E63' : '#0F766E'}
                      />
                      <text
                        x={hub.x}
                        y={hub.y - 16}
                        textAnchor="middle"
                        fontSize="10"
                        fontWeight="800"
                        fill="#FFFFFF"
                      >
                        {hub.topic} ({hub.count})
                      </text>
                    </g>
                  );
                })}
              </svg>
            </div>

            <div className="lg:col-span-4 rounded-2xl border border-[#A6E3E9] bg-white/90 dark:border-zinc-800 dark:bg-[#09090B] p-4 space-y-3 text-xs">
              {selectedHub ? (
                <>
                  <span className="inline-block rounded-full bg-[#0F766E]/15 px-2.5 py-0.5 font-bold uppercase text-[#0F766E] dark:text-teal-300">
                    Topic Hub
                  </span>
                  <h4 className="text-base font-extrabold">{selectedHub.topic}</h4>
                  <p className="text-[#0F3D40]/75 dark:text-zinc-400">
                    {selectedHub.count} connected memories organized without hairball clutter.
                  </p>
                  <ul className="space-y-1.5">
                    {selectedHub.items.slice(0, 5).map((item) => (
                      <li
                        key={item.id}
                        className="rounded-xl border border-[#A6E3E9]/80 bg-[#E3FDFD]/60 dark:border-zinc-800 dark:bg-[#111115] p-2.5 font-semibold"
                      >
                        {item.title}
                      </li>
                    ))}
                  </ul>
                </>
              ) : selectedLeaf ? (
                <>
                  <span className="inline-flex items-center gap-1 rounded-full bg-[#FF2E63]/10 px-2.5 py-0.5 font-bold uppercase text-[#FF2E63]">
                    {selectedLeaf.note.pinned && <Pin className="h-3 w-3" />}
                    Memory Node
                  </span>
                  <h4 className="text-base font-extrabold">{selectedLeaf.note.title}</h4>
                  <p className="leading-relaxed text-[#0F3D40]/85 dark:text-zinc-300">
                    {selectedLeaf.note.rawText}
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setTab('recall');
                      executeQuery(`What did I write in ${selectedLeaf.note.title}?`, 'focused');
                    }}
                    className="w-full rounded-xl bg-[#FF2E63] py-2 font-bold text-white hover:bg-[#e02454] transition"
                  >
                    Ask Recall about this note
                  </button>
                </>
              ) : null}
            </div>
          </div>
        )}

        {tab === 'decisions' && (
          <div className="space-y-4">
            <div className="flex flex-wrap gap-2">
              {SANDBOX_DECISIONS.map((d, idx) => (
                <button
                  key={d.id}
                  type="button"
                  onClick={() => {
                    setDecisionIdx(idx);
                    setDecisionStep('qa');
                    setDecisionAnswers({});
                  }}
                  className={`rounded-full border px-3 py-1.5 text-xs font-bold transition ${
                    decisionIdx === idx
                      ? 'border-[#FF2E63] bg-[#FF2E63] text-white'
                      : 'border-[#A6E3E9] bg-white text-[#0F3D40] hover:border-[#FF2E63]/50 dark:border-zinc-800 dark:bg-[#111115] dark:text-zinc-200'
                  }`}
                >
                  Scenario {idx + 1}
                </button>
              ))}
            </div>

            <div className="rounded-2xl border border-[#A6E3E9] bg-[#E3FDFD]/55 dark:border-zinc-800 dark:bg-black p-4 space-y-2">
              <div className="text-[10px] font-extrabold uppercase tracking-wider text-[#FF2E63]">
                Situation Question
              </div>
              <p className="text-sm font-bold text-[#0F3D40] dark:text-zinc-100">{currentDecision.situation}</p>
            </div>

            {decisionStep === 'qa' ? (
              <div className="space-y-3 rounded-2xl border border-[#A6E3E9] bg-white/90 dark:border-zinc-800 dark:bg-[#09090B] p-5">
                <div className="text-xs font-extrabold uppercase tracking-wider text-[#FF2E63]">
                  Step 2 · Quick Clarifying Questions (Optional)
                </div>
                {currentDecision.questions.map((q) => (
                  <div key={q.id} className="space-y-2 rounded-xl border border-[#A6E3E9]/70 bg-[#E3FDFD]/45 dark:border-zinc-800 dark:bg-[#111115] p-3.5">
                    <div className="text-xs font-extrabold">{q.q}</div>
                    <div className="flex flex-wrap gap-1.5">
                      {q.options.map((opt) => (
                        <button
                          key={opt}
                          type="button"
                          onClick={() => setDecisionAnswers((prev) => ({ ...prev, [q.id]: opt }))}
                          className={`rounded-full border px-3 py-1 text-[11px] font-bold transition ${
                            decisionAnswers[q.id] === opt
                              ? 'border-[#FF2E63] bg-[#FF2E63] text-white'
                              : 'border-[#A6E3E9] bg-white text-[#0F3D40] dark:border-zinc-700 dark:bg-[#18181D] dark:text-zinc-200'
                          }`}
                        >
                          {opt}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
                <div className="flex flex-wrap justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setDecisionStep('result')}
                    className="rounded-xl border border-[#A6E3E9] px-4 py-2 text-xs font-bold dark:border-zinc-700"
                  >
                    Skip &amp; suggest now
                  </button>
                  <button
                    type="button"
                    onClick={() => setDecisionStep('result')}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[#FF2E63] px-4 py-2 text-xs font-extrabold text-white hover:bg-[#e02454] transition"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    Get my reaction &amp; suggestions
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="rounded-2xl border border-[#A6E3E9] border-l-4 border-l-[#FF2E63] bg-white/95 dark:border-zinc-800 dark:border-l-[#FF2E63] dark:bg-[#09090B] p-5 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-extrabold uppercase tracking-wider text-[#FF2E63]">
                      How You Would Likely React
                    </span>
                    <button
                      type="button"
                      onClick={() => setDecisionStep('qa')}
                      className="text-[11px] font-bold underline decoration-[#FF2E63]/60"
                    >
                      Change answers
                    </button>
                  </div>
                  <RichText text={currentDecision.likelyReaction} className="text-xs sm:text-sm text-[#0F3D40] dark:text-zinc-100" />
                  <div className="rounded-xl bg-[#E3FDFD]/60 dark:bg-[#111115] p-3 text-xs space-y-1">
                    <div className="font-extrabold uppercase tracking-wider text-[10px] opacity-70">
                      Why this fits your pattern
                    </div>
                    <RichText text={currentDecision.whyPattern} />
                  </div>
                </div>
                <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                  {currentDecision.options.map((opt) => (
                    <div
                      key={opt.title}
                      className={`rounded-2xl border p-4 space-y-2 text-xs ${
                        opt.best
                          ? 'border-[#FF2E63] bg-[#FF2E63]/6 dark:bg-[#FF2E63]/10'
                          : 'border-[#A6E3E9] bg-white/85 dark:border-zinc-800 dark:bg-[#0B0B0F]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-extrabold">{opt.title}</span>
                        {opt.best && (
                          <span className="rounded-full bg-[#FF2E63] px-2 py-0.5 text-[10px] font-bold text-white">
                            Best
                          </span>
                        )}
                      </div>
                      <p className="leading-relaxed opacity-90">{opt.action}</p>
                      <p className="border-t border-[#A6E3E9]/50 dark:border-zinc-800 pt-2 text-[11px] opacity-75">
                        <strong>Trade-off:</strong> {opt.tradeOff}
                      </p>
                    </div>
                  ))}
                </div>
                <div className="flex flex-wrap items-center gap-2 text-[11px] font-semibold opacity-80">
                  <span>Grounded in:</span>
                  {currentDecision.citations.map((c) => (
                    <span
                      key={c}
                      className="rounded-full border border-[#A6E3E9] bg-white px-2.5 py-0.5 dark:border-zinc-700 dark:bg-[#141418]"
                    >
                      {c}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {tab === 'profile' && (
          <div className="space-y-4">
            <div
              aria-readonly="true"
              className="rounded-2xl border border-[#A6E3E9] bg-[#E3FDFD]/55 dark:border-zinc-800 dark:bg-black p-5 space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Lock className="h-4 w-4 text-[#FF2E63]" />
                  <h3 className="text-sm font-extrabold">
                    Living &ldquo;About Me&rdquo; Character Portrait
                  </h3>
                </div>
                <span className="rounded-full border border-[#A6E3E9] bg-white px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[#0F3D40]/80 dark:border-zinc-700 dark:bg-[#141418] dark:text-zinc-300">
                  AI-Managed · Read-Only (403 manual edit locked)
                </span>
              </div>
              <RichText text={aboutMe} className="text-sm font-medium text-[#0F3D40] dark:text-zinc-100" />
            </div>

            <div className="space-y-2">
              <h4 className="text-xs font-extrabold uppercase tracking-wider text-[#0F3D40]/70 dark:text-zinc-400">
                Immutable Persona Revision Trail ({revisions.length})
              </h4>
              {revisions.map((rev, idx) => (
                <div
                  key={`${rev.date}-${idx}`}
                  className="rounded-2xl border border-[#A6E3E9]/80 bg-white/80 dark:border-zinc-800 dark:bg-[#09090B] p-3.5 text-xs space-y-1"
                >
                  <div className="flex items-center justify-between font-bold text-[10px] uppercase tracking-wider text-[#FF2E63]">
                    <span>{rev.reason.replace(/_/g, ' ')}</span>
                    <span className="text-[#0F3D40]/60 dark:text-zinc-500">{rev.date}</span>
                  </div>
                  <p className="text-[#0F3D40]/85 dark:text-zinc-300 line-clamp-2">
                    <RichText text={rev.text} inline />
                  </p>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
