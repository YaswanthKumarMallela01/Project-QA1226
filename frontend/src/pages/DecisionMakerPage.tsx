import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  History,
  Lightbulb,
  RotateCcw,
  Scale,
  Sparkles,
  UserCheck,
  X,
} from 'lucide-react';
import { ApiError, api } from '../api';
import { RichText } from '../components/RichText';
import {
  DEFAULT_TELEMETRY,
  PipelineStagesPanel,
  PipelineTerminalPanel,
} from '../components/PipelineInspector';
import type {
  ConsoleTraceEntry,
  DecisionSession,
  PipelineProgressEvent,
  PipelineTelemetry,
  StageItemState,
  UserInfo,
} from '../types';

const START_STAGES = [
  'Reading About Me',
  'Searching notes',
  'Clarifying questions',
  'Ready',
] as const;

const COMPLETE_STAGES = [
  'Reading About Me',
  'Searching notes',
  'Building advice',
  'Ready',
] as const;

const EXAMPLE_SITUATIONS = [
  'Someone takes credit for my idea in front of others. How would I react, and how should I react?',
  'A close friend keeps making excuses and ignoring my messages. What should I do?',
  'I feel upset and tempted to scroll on my phone for hours instead of working on my goals.',
];

function makeStages(stageList: readonly string[]): Record<string, StageItemState> {
  const rec: Record<string, StageItemState> = {};
  for (const s of stageList) {
    rec[s] = { status: 'waiting', detail: 'Waiting to run...' };
  }
  return rec;
}

interface DecisionMakerPageProps {
  user: UserInfo;
}

export function DecisionMakerPage({ user }: DecisionMakerPageProps) {
  const sessionStorageKey = `qa1226_decision_session_${user.id}`;
  const [situation, setSituation] = useState('');
  const [activeSession, setActiveSession] = useState<DecisionSession | null>(null);
  const [history, setHistory] = useState<DecisionSession[]>([]);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [draftAnswers, setDraftAnswers] = useState<Record<string, string>>({});
  const [showMatchedNotes, setShowMatchedNotes] = useState(false);

  const [busyPhase, setBusyPhase] = useState<'idle' | 'starting' | 'completing'>('idle');
  const [error, setError] = useState<string | null>(null);

  const [pipelineVisible, setPipelineVisible] = useState(false);
  const [pipelineStages, setPipelineStages] = useState<readonly string[]>(START_STAGES);
  const [stageStates, setStageStates] = useState<Record<string, StageItemState>>(() =>
    makeStages(START_STAGES),
  );
  const [consoleLogs, setConsoleLogs] = useState<ConsoleTraceEntry[]>([]);
  const [streamText, setStreamText] = useState('');
  const [thinkingTail, setThinkingTail] = useState('');
  const [telemetry, setTelemetry] = useState<PipelineTelemetry>(DEFAULT_TELEMETRY);
  const [showDevConsole, setShowDevConsole] = useState(true);
  const [liveStopwatchMs, setLiveStopwatchMs] = useState(0);
  const runStartRef = useRef(0);

  const isBusy = busyPhase !== 'idle';

  const loadHistory = useCallback(async () => {
    setHistoryLoading(true);
    try {
      const res = await api.listDecisions();
      setHistory(res.items || []);
      try {
        const savedId = window.sessionStorage.getItem(sessionStorageKey);
        if (savedId) {
          const found = (res.items || []).find((it) => it.id === savedId);
          if (found) {
            setActiveSession(found);
            const prefill: Record<string, string> = {};
            for (const ua of found.user_answers || []) {
              prefill[ua.question_id] = ua.answer || '';
            }
            setDraftAnswers(prefill);
          }
        }
      } catch {
        // ignore
      }
    } catch {
      // keep quiet if transient
    } finally {
      setHistoryLoading(false);
    }
  }, [sessionStorageKey]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  useEffect(() => {
    if (!isBusy) return;
    runStartRef.current = Date.now();
    setLiveStopwatchMs(0);
    const timer = window.setInterval(() => {
      setLiveStopwatchMs(Date.now() - runStartRef.current);
    }, 100);
    return () => window.clearInterval(timer);
  }, [isBusy]);

  const rememberActiveSession = useCallback(
    (s: DecisionSession | null) => {
      setActiveSession(s);
      try {
        if (s) {
          window.sessionStorage.setItem(sessionStorageKey, s.id);
        } else {
          window.sessionStorage.removeItem(sessionStorageKey);
        }
      } catch {
        // ignore
      }
    },
    [sessionStorageKey],
  );

  const handlePipelineEvent = useCallback((ev: PipelineProgressEvent) => {
    if (ev.stage && ev.status) {
      setStageStates((prev) => ({
        ...prev,
        [ev.stage as string]: {
          status: ev.status as StageItemState['status'],
          detail: ev.detail || prev[ev.stage as string]?.detail || '',
        },
      }));
    }
    if (ev.trace_line && !ev.ephemeral_delta) {
      const sec = ((ev.elapsed_ms ?? 0) / 1000).toFixed(2);
      const lvl: ConsoleTraceEntry['level'] = ev.trace_line.startsWith('[warn]') || ev.trace_line.startsWith('[error]')
        ? 'warn'
        : ev.trace_line.includes('Done') || ev.trace_line.includes('Saved')
          ? 'ok'
          : 'info';
      setConsoleLogs((prev) => [...prev.slice(-80), { offset: `+${sec}s`, line: ev.trace_line as string, level: lvl }]);
    }
    if (typeof ev.stream_text === 'string' && ev.stream_text) {
      setStreamText(ev.stream_text.slice(-5000));
    }
    if (typeof ev.thinking_tail === 'string' && ev.thinking_tail) {
      setThinkingTail(ev.thinking_tail.slice(-300));
    }
    setTelemetry((prev) => ({
      provider: ev.provider || prev.provider,
      model: ev.model || prev.model,
      embedModel: ev.embed_model || prev.embedModel,
      tokens: typeof ev.tokens === 'number' ? ev.tokens : prev.tokens,
      tokPerSec: typeof ev.tokens_per_sec === 'number' ? ev.tokens_per_sec : prev.tokPerSec,
      elapsedMs: typeof ev.elapsed_ms === 'number' ? ev.elapsed_ms : prev.elapsedMs,
      phase: ev.phase || prev.phase,
    }));
  }, []);

  const resetTelemetryForRun = (stages: readonly string[], startTrace: string) => {
    setPipelineStages(stages);
    setStageStates(makeStages(stages));
    setConsoleLogs([{ offset: '+0.00s', line: startTrace, level: 'info' }]);
    setStreamText('');
    setThinkingTail('');
    setTelemetry({ ...DEFAULT_TELEMETRY });
    setPipelineVisible(true);
  };

  const handleStart = async (e?: React.FormEvent, overrideText?: string) => {
    if (e) e.preventDefault();
    const text = (overrideText ?? situation).trim();
    if (text.length < 3 || isBusy) return;
    if (overrideText) setSituation(overrideText);

    setError(null);
    setBusyPhase('starting');
    setDraftAnswers({});
    setShowMatchedNotes(false);
    resetTelemetryForRun(START_STAGES, '[client] Starting Decision Maker -> POST /api/decisions/start/stream');

    try {
      const session = await api.startDecisionStream(text, handlePipelineEvent);
      rememberActiveSession(session);
      setHistory((prev) => [session, ...prev.filter((it) => it.id !== session.id)]);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not start Decision Maker.');
    } finally {
      setBusyPhase('idle');
    }
  };

  const handleComplete = async (skipClarifications = false) => {
    if (!activeSession || isBusy) return;
    setError(null);
    setBusyPhase('completing');
    resetTelemetryForRun(
      COMPLETE_STAGES,
      `[client] Generating reaction advice -> POST /api/decisions/${activeSession.id}/complete/stream`,
    );

    const answers = (activeSession.clarifying_questions || []).map((q) => ({
      question_id: q.id,
      answer: (draftAnswers[q.id] || '').trim(),
    }));

    try {
      const updated = await api.completeDecisionStream(
        activeSession.id,
        { answers, skip_clarifications: skipClarifications },
        handlePipelineEvent,
      );
      rememberActiveSession(updated);
      setHistory((prev) => [updated, ...prev.filter((it) => it.id !== updated.id)]);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not build reaction suggestions.');
    } finally {
      setBusyPhase('idle');
    }
  };

  const handleSelectHistory = (item: DecisionSession) => {
    setError(null);
    rememberActiveSession(item);
    setSituation(item.situation);
    const prefill: Record<string, string> = {};
    for (const ua of item.user_answers || []) {
      prefill[ua.question_id] = ua.answer || '';
    }
    setDraftAnswers(prefill);
    setShowMatchedNotes(false);
    setPipelineVisible(false);
  };

  const handleDeleteHistory = async (id: string) => {
    try {
      await api.deleteDecision(id);
      setHistory((prev) => prev.filter((it) => it.id !== id));
      if (activeSession?.id === id) {
        rememberActiveSession(null);
        setDraftAnswers({});
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not delete past decision.');
    }
  };

  const handleAskAnother = () => {
    rememberActiveSession(null);
    setSituation('');
    setDraftAnswers({});
    setError(null);
    setPipelineVisible(false);
    setShowMatchedNotes(false);
  };

  const doneCount = pipelineStages.filter((s) => stageStates[s]?.status === 'completed').length;
  const progressPct = isBusy
    ? Math.min(96, Math.round(((doneCount + 0.45) / pipelineStages.length) * 100))
    : doneCount === pipelineStages.length
      ? 100
      : Math.round((doneCount / pipelineStages.length) * 100);
  const elapsedSecondsLabel = `${((isBusy ? liveStopwatchMs : telemetry.elapsedMs) / 1000).toFixed(1)}s`;

  const applyQuickOption = (questionId: string, option: string) => {
    setDraftAnswers((prev) => {
      const current = (prev[questionId] || '').trim();
      if (!current) return { ...prev, [questionId]: option };
      if (current.toLowerCase() === option.toLowerCase()) return { ...prev, [questionId]: '' };
      return { ...prev, [questionId]: option };
    });
  };

  return (
    <div className="space-y-6">
      {/* Band 1: Situation Composer + Past Decisions Sidebar */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
        <section className="lg:col-span-8 surface-card rounded-3xl border border-[#A6E3E9] dark:border-zinc-800 p-5 sm:p-6 shadow-2xs dark:shadow-none space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-3">
              <div className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-[#FF2E63]/12 text-[#FF2E63] border border-[#FF2E63]/25">
                <Scale className="h-5 w-5" />
              </div>
              <div>
                <h1 className="text-xl font-extrabold tracking-tight text-[#0F3D40] dark:text-zinc-100">
                  Decision Maker
                </h1>
                <p className="text-sm text-[#0F3D40]/75 dark:text-zinc-400">
                  Ask how you would react in a real situation. Your second brain checks your{' '}
                  <strong className="font-bold text-[#0F3D40] dark:text-zinc-200">About Me</strong> and notes, asks a
                  few quick questions if needed, and suggests your best reactions.
                </p>
              </div>
            </div>
          </div>

          <form onSubmit={(e) => void handleStart(e)} className="space-y-3">
            <label htmlFor="decision-situation-input" className="sr-only">
              Describe your situation
            </label>
            <textarea
              id="decision-situation-input"
              data-testid="decision-situation-input"
              rows={3}
              value={situation}
              onChange={(e) => setSituation(e.target.value)}
              disabled={isBusy}
              placeholder="Example: A coworker took credit for my work in front of everyone. How would I react, and how should I react?"
              className="w-full rounded-2xl border border-[#A6E3E9] bg-white px-4 py-3 text-[15px] text-[#0F3D40] placeholder:text-[#0F3D40]/45 focus:border-[#FF2E63] focus:outline-none focus:ring-2 focus:ring-[#FF2E63]/20 dark:border-zinc-800 dark:bg-[#0A0A0D] dark:text-zinc-100 dark:placeholder:text-zinc-500 disabled:opacity-60"
            />

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2 text-[11px] font-bold">
                <span className="inline-flex items-center gap-1 rounded-full border border-[#A6E3E9] bg-[#E3FDFD] px-2.5 py-1 text-[#0F3D40] dark:border-zinc-800 dark:bg-[#111115] dark:text-zinc-300">
                  <UserCheck className="h-3 w-3 text-[#FF2E63]" />
                  Uses Profile About Me
                </span>
                <span className="inline-flex items-center gap-1 rounded-full border border-[#A6E3E9] bg-[#E3FDFD] px-2.5 py-1 text-[#0F3D40] dark:border-zinc-800 dark:bg-[#111115] dark:text-zinc-300">
                  <BookOpen className="h-3 w-3 text-[#FF2E63]" />
                  Keyword + Hybrid Note Search
                </span>
              </div>

              <div className="flex items-center gap-2">
                {activeSession && (
                  <button
                    type="button"
                    onClick={handleAskAnother}
                    disabled={isBusy}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-[#A6E3E9] bg-white px-3.5 py-2 text-xs font-bold text-[#0F3D40] hover:border-[#FF2E63]/50 hover:text-[#FF2E63] dark:border-zinc-800 dark:bg-[#121216] dark:text-zinc-200 transition disabled:opacity-50"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    New situation
                  </button>
                )}
                <button
                  type="submit"
                  data-testid="decision-start-btn"
                  disabled={isBusy || situation.trim().length < 3}
                  className="inline-flex items-center gap-2 rounded-xl bg-[#FF2E63] px-5 py-2.5 text-sm font-extrabold text-white shadow-sm shadow-[#FF2E63]/30 hover:bg-[#e52556] transition disabled:opacity-50"
                >
                  <Sparkles className="h-4 w-4" />
                  {busyPhase === 'starting' ? 'Thinking...' : 'Think it through'}
                </button>
              </div>
            </div>
          </form>

          {!activeSession && (
            <div className="pt-1 space-y-2">
              <div className="text-[11px] font-bold uppercase tracking-wider text-[#0F3D40]/55 dark:text-zinc-500">
                Try an example
              </div>
              <div className="flex flex-wrap gap-2">
                {EXAMPLE_SITUATIONS.map((ex) => (
                  <button
                    key={ex}
                    type="button"
                    onClick={() => setSituation(ex)}
                    disabled={isBusy}
                    className="rounded-xl border border-[#A6E3E9]/80 bg-[#E3FDFD]/70 px-3 py-1.5 text-left text-xs font-semibold text-[#0F3D40]/85 hover:border-[#FF2E63]/50 hover:text-[#FF2E63] dark:border-zinc-800 dark:bg-[#0D0D10] dark:text-zinc-300 dark:hover:border-[#FF2E63]/60 dark:hover:text-white transition"
                  >
                    {ex}
                  </button>
                ))}
              </div>
            </div>
          )}
        </section>

        {/* Right sidebar: Past Decisions */}
        <aside
          data-testid="decision-history-panel"
          className="lg:col-span-4 surface-card rounded-3xl border border-[#A6E3E9] dark:border-zinc-800 p-5 shadow-2xs dark:shadow-none space-y-3"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <History className="h-4 w-4 text-[#FF2E63]" />
              <h2 className="text-sm font-extrabold text-[#0F3D40] dark:text-zinc-100">Past Decisions</h2>
              <span className="rounded-full bg-[#FF2E63] px-2 py-0.5 text-[10px] font-bold text-white tabular-nums">
                {history.length}
              </span>
            </div>
          </div>

          {historyLoading ? (
            <p className="text-xs text-[#0F3D40]/60 dark:text-zinc-500 py-4 text-center">Loading history...</p>
          ) : history.length === 0 ? (
            <p className="text-xs text-[#0F3D40]/65 dark:text-zinc-500 py-4 text-center">
              Your past situations, answers, and advice will show up here.
            </p>
          ) : (
            <ul className="max-h-[290px] space-y-2 overflow-y-auto pr-1">
              {history.map((item) => {
                const selected = activeSession?.id === item.id;
                return (
                  <li key={item.id}>
                    <div
                      className={`relative rounded-2xl border p-3 pr-8 transition ${
                        selected
                          ? 'border-[#FF2E63] bg-[#FF2E63]/6 dark:bg-[#FF2E63]/12'
                          : 'border-[#A6E3E9]/80 bg-[#E3FDFD]/55 hover:border-[#FF2E63]/45 dark:border-zinc-800 dark:bg-[#0B0B0F] dark:hover:border-zinc-700'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => handleSelectHistory(item)}
                        className="w-full text-left space-y-1.5"
                      >
                        <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-bold">
                          <span
                            className={`rounded-full px-2 py-0.5 ${
                              item.status === 'completed'
                                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                : 'bg-amber-500/15 text-amber-800 dark:text-amber-300'
                            }`}
                          >
                            {item.status === 'completed' ? 'Completed' : 'Waiting for answers'}
                          </span>
                          <span className="text-[#0F3D40]/55 dark:text-zinc-500">{item.updated_at_local}</span>
                        </div>
                        <p className="line-clamp-2 text-xs font-bold text-[#0F3D40] dark:text-zinc-100">
                          {item.situation}
                        </p>
                      </button>
                      <button
                        type="button"
                        aria-label={`Delete decision "${item.situation}"`}
                        onClick={() => void handleDeleteHistory(item.id)}
                        className="absolute right-2 top-2 inline-flex h-6 w-6 items-center justify-center rounded-lg text-[#0F3D40]/45 hover:bg-white hover:text-[#FF2E63] dark:text-zinc-500 dark:hover:bg-[#1A1A20] dark:hover:text-[#FF2E63] transition"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </aside>
      </div>

      {/* Band 2: Live Pipeline Inspector */}
      {pipelineVisible && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-stretch">
          <div className="lg:col-span-5">
            <PipelineStagesPanel
              stages={pipelineStages}
              stageStates={stageStates}
              processing={isBusy}
              progressPct={progressPct}
              elapsedSecondsLabel={elapsedSecondsLabel}
              runningTitle={
                busyPhase === 'completing'
                  ? 'Building your reaction advice...'
                  : 'Checking notes & preparing questions...'
              }
              completeTitle="Decision Maker ready"
              pausedTitle="Decision Maker finished with fallback"
              telemetry={telemetry}
              testId="decision-pipeline"
            />
          </div>
          <div className="lg:col-span-7">
            <PipelineTerminalPanel
              consoleLogs={consoleLogs}
              streamText={streamText}
              thinkingTail={thinkingTail}
              telemetry={telemetry}
              processing={isBusy}
              expanded={showDevConsole}
              onToggleExpanded={() => setShowDevConsole((v) => !v)}
              splitLayout={false}
              title="Decision Maker Inspector"
              streamLabel={`${telemetry.model} live reasoning stream`}
              testId="decision-console"
            />
          </div>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="surface-card rounded-2xl border border-[#FF2E63]/40 p-4 text-sm font-semibold text-[#FF2E63]"
        >
          {error}
        </div>
      )}

      {/* Band 3: Interactive Clarifying Q&A Step */}
      {activeSession && activeSession.status === 'clarifying' && (
        <section
          data-testid="decision-clarifying-section"
          className="surface-card rounded-3xl border border-[#A6E3E9] dark:border-zinc-800 p-5 sm:p-6 shadow-2xs dark:shadow-none space-y-5"
        >
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#A6E3E9]/60 dark:border-zinc-800 pb-4">
            <div className="space-y-1">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wider text-[#FF2E63]">
                <Sparkles className="h-3.5 w-3.5" />
                Step 2 · Quick Clarifying Questions
              </span>
              <h2 className="text-lg font-extrabold text-[#0F3D40] dark:text-zinc-100">
                Help your second brain understand the moment better
              </h2>
              {activeSession.reasoning_summary && (
                <p className="text-xs text-[#0F3D40]/75 dark:text-zinc-400">
                  {activeSession.reasoning_summary}
                </p>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2 text-[11px] font-bold">
              <span className="rounded-full border border-[#A6E3E9] bg-[#E3FDFD] px-2.5 py-1 text-[#0F3D40] dark:border-zinc-700 dark:bg-[#141418] dark:text-zinc-300">
                {activeSession.about_me_used ? 'About Me loaded' : 'No About Me yet'}
              </span>
              <button
                type="button"
                onClick={() => setShowMatchedNotes((v) => !v)}
                className="inline-flex items-center gap-1 rounded-full border border-[#A6E3E9] bg-white px-2.5 py-1 text-[#0F3D40] hover:border-[#FF2E63]/50 dark:border-zinc-700 dark:bg-[#141418] dark:text-zinc-200 transition"
              >
                <span>{activeSession.matched_notes.length} matched note(s)</span>
                {showMatchedNotes ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
              </button>
            </div>
          </div>

          {showMatchedNotes && activeSession.matched_notes.length > 0 && (
            <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2 rounded-2xl border border-[#A6E3E9]/70 bg-[#E3FDFD]/50 dark:border-zinc-800 dark:bg-[#09090B] p-3.5">
              {activeSession.matched_notes.map((n) => (
                <div
                  key={n.note_id}
                  className="rounded-xl border border-[#A6E3E9] bg-white dark:border-zinc-800 dark:bg-[#111115] p-3 space-y-1.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="text-xs font-extrabold text-[#0F3D40] dark:text-zinc-100">{n.title}</div>
                    <span className="shrink-0 text-[10px] font-semibold text-[#0F3D40]/55 dark:text-zinc-500">
                      {n.author_or_speaker || 'Self'}
                    </span>
                  </div>
                  <p className="line-clamp-2 text-[11px] text-[#0F3D40]/75 dark:text-zinc-400">
                    {n.summary || n.excerpt}
                  </p>
                  {n.matched_keywords && n.matched_keywords.length > 0 && (
                    <div className="flex flex-wrap gap-1 pt-0.5">
                      {n.matched_keywords.map((kw) => (
                        <span
                          key={kw}
                          className="rounded-md bg-[#FF2E63]/10 px-1.5 py-0.5 text-[10px] font-bold text-[#FF2E63]"
                        >
                          {kw}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {activeSession.clarifying_questions.length === 0 ? (
            <p className="text-sm text-[#0F3D40]/80 dark:text-zinc-300">
              Your situation already has enough detail — go ahead and generate your personalized reactions!
            </p>
          ) : (
            <div className="space-y-4">
              {activeSession.clarifying_questions.map((q, idx) => {
                const ansVal = draftAnswers[q.id] || '';
                return (
                  <div
                    key={q.id}
                    data-testid={`decision-question-${idx + 1}`}
                    className="rounded-2xl border border-[#A6E3E9] bg-[#E3FDFD]/45 dark:border-zinc-800 dark:bg-[#0A0A0D] p-4 space-y-2.5"
                  >
                    <div className="space-y-1">
                      <label
                        htmlFor={`decision-answer-${q.id}`}
                        className="block text-sm font-extrabold text-[#0F3D40] dark:text-zinc-100"
                      >
                        <span className="mr-1.5 text-[#FF2E63]">{idx + 1}.</span>
                        {q.question}
                      </label>
                      {q.why_it_matters && (
                        <p className="text-xs text-[#0F3D40]/65 dark:text-zinc-400">{q.why_it_matters}</p>
                      )}
                    </div>

                    {q.suggested_options && q.suggested_options.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {q.suggested_options.map((opt) => {
                          const picked = ansVal.trim().toLowerCase() === opt.trim().toLowerCase();
                          return (
                            <button
                              key={opt}
                              type="button"
                              onClick={() => applyQuickOption(q.id, opt)}
                              disabled={isBusy}
                              className={`rounded-full border px-3 py-1 text-xs font-bold transition ${
                                picked
                                  ? 'border-[#FF2E63] bg-[#FF2E63] text-white'
                                  : 'border-[#A6E3E9] bg-white text-[#0F3D40]/85 hover:border-[#FF2E63]/50 dark:border-zinc-700 dark:bg-[#141418] dark:text-zinc-200 dark:hover:border-[#FF2E63]/60'
                              }`}
                            >
                              {opt}
                            </button>
                          );
                        })}
                      </div>
                    )}

                    <input
                      id={`decision-answer-${q.id}`}
                      data-testid={`decision-answer-${idx + 1}`}
                      type="text"
                      value={ansVal}
                      disabled={isBusy}
                      onChange={(e) =>
                        setDraftAnswers((prev) => ({
                          ...prev,
                          [q.id]: e.target.value,
                        }))
                      }
                      placeholder="Type your own answer or tap an option above..."
                      className="w-full rounded-xl border border-[#A6E3E9] bg-white px-3.5 py-2 text-sm text-[#0F3D40] placeholder:text-[#0F3D40]/40 focus:border-[#FF2E63] focus:outline-none focus:ring-2 focus:ring-[#FF2E63]/20 dark:border-zinc-800 dark:bg-[#121216] dark:text-zinc-100 dark:placeholder:text-zinc-500"
                    />
                  </div>
                );
              })}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2 border-t border-[#A6E3E9]/60 dark:border-zinc-800">
            <button
              type="button"
              data-testid="decision-skip-btn"
              disabled={isBusy}
              onClick={() => void handleComplete(true)}
              className="rounded-xl border border-[#A6E3E9] bg-white px-4 py-2 text-xs font-bold text-[#0F3D40] hover:border-[#FF2E63]/50 hover:text-[#FF2E63] dark:border-zinc-800 dark:bg-[#121216] dark:text-zinc-200 transition disabled:opacity-50"
            >
              Skip questions &amp; suggest now
            </button>
            <button
              type="button"
              data-testid="decision-submit-answers-btn"
              disabled={isBusy}
              onClick={() => void handleComplete(false)}
              className="inline-flex items-center gap-2 rounded-xl bg-[#FF2E63] px-5 py-2.5 text-sm font-extrabold text-white shadow-sm shadow-[#FF2E63]/30 hover:bg-[#e52556] transition disabled:opacity-50"
            >
              <span>{busyPhase === 'completing' ? 'Building advice...' : 'Get my reaction & suggestions'}</span>
              <ArrowRight className="h-4 w-4" />
            </button>
          </div>
        </section>
      )}

      {/* Band 4: Final Reaction Prediction & Suggestions */}
      {activeSession && activeSession.status === 'completed' && activeSession.final_response && (
        <section data-testid="decision-result-section" className="space-y-4">
          {/* Primary mirror card */}
          <div className="surface-card rounded-3xl border border-[#A6E3E9] border-l-4 border-l-[#FF2E63] dark:border-zinc-800 dark:border-l-[#FF2E63] p-5 sm:p-6 shadow-2xs dark:shadow-none space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wider text-[#FF2E63]">
                  <Sparkles className="h-3.5 w-3.5" />
                  How You Would Likely React
                </span>
                {activeSession.final_response.llm_degraded && (
                  <span className="rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[10px] font-bold text-amber-800 dark:text-amber-300">
                    Offline fallback
                  </span>
                )}
              </div>
              <span className="text-[11px] font-semibold text-[#0F3D40]/60 dark:text-zinc-500">
                {activeSession.about_me_used ? 'About Me + ' : ''}
                {activeSession.matched_notes.length} note(s) +{' '}
                {(activeSession.user_answers || []).filter((a) => a.answer.trim()).length} answer(s)
              </span>
            </div>

            <RichText
              text={activeSession.final_response.likely_reaction}
              className="text-[15px] leading-relaxed font-medium text-[#0F3D40] dark:text-zinc-100"
            />

            <div className="rounded-2xl border border-[#A6E3E9]/70 bg-[#E3FDFD]/60 dark:border-zinc-800 dark:bg-[#09090B] p-4 space-y-1.5">
              <div className="text-[11px] font-extrabold uppercase tracking-wider text-[#0F3D40]/65 dark:text-zinc-400">
                Why this fits your pattern
              </div>
              <RichText
                text={activeSession.final_response.why_based_on_you}
                className="text-sm leading-relaxed text-[#0F3D40]/90 dark:text-zinc-200"
              />
            </div>
          </div>

          {/* Best reactions to consider */}
          {activeSession.final_response.recommended_options.length > 0 && (
            <div className="surface-card rounded-3xl border border-[#A6E3E9] dark:border-zinc-800 p-5 sm:p-6 shadow-2xs dark:shadow-none space-y-3.5">
              <div className="flex items-center gap-2">
                <Lightbulb className="h-4 w-4 text-[#FF2E63]" />
                <h2 className="text-base font-extrabold text-[#0F3D40] dark:text-zinc-100">
                  Best reactions to consider
                </h2>
              </div>

              <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                {activeSession.final_response.recommended_options.map((opt, idx) => (
                  <div
                    key={`${opt.title}-${idx}`}
                    data-testid="decision-option-card"
                    className={`rounded-2xl border p-4 flex flex-col justify-between gap-3 ${
                      opt.is_best
                        ? 'border-[#FF2E63] bg-[#FF2E63]/5 dark:bg-[#FF2E63]/10'
                        : 'border-[#A6E3E9] bg-[#E3FDFD]/45 dark:border-zinc-800 dark:bg-[#0A0A0D]'
                    }`}
                  >
                    <div className="space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="text-sm font-extrabold text-[#0F3D40] dark:text-zinc-100">
                          {opt.title}
                        </h3>
                        {opt.is_best && (
                          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#FF2E63] px-2 py-0.5 text-[10px] font-bold text-white">
                            <CheckCircle2 className="h-3 w-3" />
                            Best
                          </span>
                        )}
                      </div>
                      <p className="text-xs leading-relaxed text-[#0F3D40]/90 dark:text-zinc-200">{opt.action}</p>
                    </div>
                    {opt.trade_off && (
                      <p className="border-t border-[#A6E3E9]/60 dark:border-zinc-800 pt-2 text-[11px] text-[#0F3D40]/70 dark:text-zinc-400">
                        <strong className="font-bold">Trade-off:</strong> {opt.trade_off}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Watch out for & Small next step */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {activeSession.final_response.watch_out_for && (
              <div className="surface-card rounded-2xl border border-amber-300/70 bg-amber-50/70 dark:border-amber-500/30 dark:bg-amber-950/20 p-4 space-y-1.5">
                <div className="flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wider text-amber-800 dark:text-amber-300">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  Watch out for
                </div>
                <p className="text-sm text-amber-950 dark:text-amber-100">
                  {activeSession.final_response.watch_out_for}
                </p>
              </div>
            )}
            {activeSession.final_response.next_step && (
              <div className="surface-card rounded-2xl border border-emerald-300/70 bg-emerald-50/70 dark:border-emerald-500/30 dark:bg-emerald-950/20 p-4 space-y-1.5">
                <div className="flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wider text-emerald-800 dark:text-emerald-300">
                  <ArrowRight className="h-3.5 w-3.5" />
                  Small next step
                </div>
                <p className="text-sm text-emerald-950 dark:text-emerald-100">
                  {activeSession.final_response.next_step}
                </p>
              </div>
            )}
          </div>

          {/* Your clarifying answers recap */}
          {(activeSession.user_answers || []).filter((ua) => ua.answer.trim()).length > 0 && (
            <div className="surface-card rounded-2xl border border-[#A6E3E9] dark:border-zinc-800 p-4 space-y-2">
              <div className="text-[11px] font-extrabold uppercase tracking-wider text-[#0F3D40]/60 dark:text-zinc-500">
                Your answers that shaped this
              </div>
              <ul className="space-y-1.5 text-xs">
                {activeSession.user_answers
                  .filter((ua) => ua.answer.trim())
                  .map((ua) => (
                    <li key={ua.question_id} className="text-[#0F3D40]/85 dark:text-zinc-300">
                      <span className="font-bold text-[#0F3D40] dark:text-zinc-100">{ua.question}</span>{' '}
                      <span className="text-[#FF2E63] font-semibold">→ {ua.answer}</span>
                    </li>
                  ))}
              </ul>
            </div>
          )}

          {/* Grounding citations */}
          {(activeSession.final_response.citations.length > 0 || activeSession.matched_notes.length > 0) && (
            <div className="surface-card rounded-3xl border border-[#A6E3E9] dark:border-zinc-800 p-5 space-y-3">
              <div className="flex items-center gap-2">
                <BookOpen className="h-4 w-4 text-[#FF2E63]" />
                <h2 className="text-sm font-extrabold text-[#0F3D40] dark:text-zinc-100">
                  Memories &amp; notes used
                </h2>
              </div>
              <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                {(activeSession.final_response.citations.length > 0
                  ? activeSession.final_response.citations
                  : activeSession.matched_notes.slice(0, 6).map((m) => ({
                      note_id: m.note_id,
                      title: m.title,
                      author_or_speaker: m.author_or_speaker,
                      source_title: m.source_title,
                      source_url: m.source_url,
                      saved_at: m.saved_at,
                      how_it_applies: m.summary || m.excerpt,
                    }))
                ).map((c) => (
                  <div
                    key={c.note_id}
                    data-testid="decision-citation-card"
                    className="rounded-2xl border border-[#A6E3E9]/80 bg-[#E3FDFD]/45 dark:border-zinc-800 dark:bg-[#0B0B0F] p-3.5 space-y-1.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="text-xs font-extrabold text-[#0F3D40] dark:text-zinc-100">{c.title}</div>
                      {c.source_url && (
                        <a
                          href={c.source_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex shrink-0 items-center gap-1 text-[11px] font-bold text-[#FF2E63] hover:underline"
                        >
                          <span>Link</span>
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                    </div>
                    <div className="text-[11px] font-semibold text-[#0F3D40]/60 dark:text-zinc-400">
                      {c.author_or_speaker || 'Self'}
                      {c.source_title ? ` · ${c.source_title}` : ''}
                      {c.saved_at ? ` · ${c.saved_at}` : ''}
                    </div>
                    {c.how_it_applies && (
                      <p className="text-xs text-[#0F3D40]/85 dark:text-zinc-300">{c.how_it_applies}</p>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
