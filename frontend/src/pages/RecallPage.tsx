import { useCallback, useEffect, useRef, useState } from 'react';
import {
  BookOpen,
  Clock,
  Edit3,
  ExternalLink,
  History,
  MessageSquareText,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  UserCheck,
  X,
} from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import { ApiError, api } from '../api';
import { NoteEditorModal } from '../components/NoteEditorModal';
import { RichText } from '../components/RichText';
import {
  DEFAULT_TELEMETRY,
  PipelineStagesPanel,
  PipelineTerminalPanel,
} from '../components/PipelineInspector';
import type {
  ConsoleTraceEntry,
  Note,
  NoteFacets,
  PipelineTelemetry,
  RecallHistoryItem,
  RecallMatch,
  RecallMode,
  RecallResponse,
  StageItemState,
  UserInfo,
} from '../types';

type ScopeMode = 'all' | 'author' | 'note';

const RECALL_STAGES = [
  'Parsing query',
  'Embedding query',
  'Hybrid search',
  'Synthesizing answer',
  'Complete',
] as const;

function buildDefaultRecallStages(): Record<string, StageItemState> {
  return {
    'Parsing query': { status: 'waiting', detail: 'Detecting natural-language time cues & scope' },
    'Embedding query': { status: 'waiting', detail: 'Computing local 768-dim search vector' },
    'Hybrid search': { status: 'waiting', detail: 'Running pgvector cosine + FTS + trigram RRF' },
    'Synthesizing answer': { status: 'waiting', detail: 'Streaming grounded synthesis from Gemma 4' },
    Complete: { status: 'waiting', detail: 'Answer ready & saved to Search History' },
  };
}

interface RecallTabViewState {
  query: string;
  recallMode?: RecallMode;
  scopeMode: ScopeMode;
  selectedAuthor: string;
  selectedNoteId: string;
  extraScopeType: string | null;
  extraScopeValue: string | null;
  allowGeneral: boolean;
  result: RecallResponse | null;
  activeHistoryId: string | null;
  pipelineVisible: boolean;
  stageStates: Record<string, StageItemState>;
  consoleLogs: ConsoleTraceEntry[];
  streamText: string;
  thinkingTail: string;
  telemetry: PipelineTelemetry;
  showDevConsole: boolean;
}

interface RecallPageProps {
  user: UserInfo;
}

export function RecallPage({ user }: RecallPageProps) {
  const sessionKey = `qa1226_recall_session_${user.id}`;
  const [searchParams, setSearchParams] = useSearchParams();
  const initialScopeType = searchParams.get('scope_type');
  const initialScopeValue = searchParams.get('scope_value');
  const initialScopeNoteId = searchParams.get('scope_note_id');
  const initialLabel = searchParams.get('label') || initialScopeValue;
  const hasDeepLink = Boolean(initialScopeType || initialScopeNoteId || initialLabel);

  const readTabViewState = (): Partial<RecallTabViewState> => {
    try {
      const raw = window.sessionStorage.getItem(sessionKey);
      return raw ? (JSON.parse(raw) as Partial<RecallTabViewState>) : {};
    } catch {
      return {};
    }
  };

  const initialSession = readTabViewState();

  const [scopeMode, setScopeMode] = useState<ScopeMode>(() => {
    if (hasDeepLink) {
      if (initialScopeNoteId || initialScopeType === 'note') return 'note';
      if (initialScopeType === 'author') return 'author';
      return 'all';
    }
    return initialSession.scopeMode || 'all';
  });
  const [selectedAuthor, setSelectedAuthor] = useState<string>(() => {
    if (hasDeepLink) {
      return initialScopeType === 'author' && initialScopeValue ? initialScopeValue : '';
    }
    return initialSession.selectedAuthor || '';
  });
  const [selectedNoteId, setSelectedNoteId] = useState<string>(() => {
    if (hasDeepLink) return initialScopeNoteId || '';
    return initialSession.selectedNoteId || '';
  });
  const [extraScopeType, setExtraScopeType] = useState<string | null>(() => {
    if (hasDeepLink) {
      return initialScopeType && initialScopeType !== 'author' && initialScopeType !== 'note'
        ? initialScopeType
        : null;
    }
    return initialSession.extraScopeType ?? null;
  });
  const [extraScopeValue, setExtraScopeValue] = useState<string | null>(() => {
    if (hasDeepLink) {
      return initialScopeType && initialScopeType !== 'author' && initialScopeType !== 'note'
        ? initialScopeValue
        : null;
    }
    return initialSession.extraScopeValue ?? null;
  });

  const [facets, setFacets] = useState<NoteFacets>({
    titles: [],
    authors: [],
    sources: [],
    source_types: [],
    topics: [],
  });
  const [availableNotes, setAvailableNotes] = useState<Note[]>([]);

  const [query, setQuery] = useState<string>(() => {
    if (hasDeepLink) {
      return initialLabel ? `What did I save about ${initialLabel}?` : '';
    }
    return initialSession.query || '';
  });
  const [allowGeneral, setAllowGeneral] = useState<boolean>(() =>
    hasDeepLink ? false : Boolean(initialSession.allowGeneral),
  );
  const [recallMode, setRecallMode] = useState<RecallMode>(() =>
    hasDeepLink ? 'auto' : initialSession.recallMode || 'auto',
  );
  const [loading, setLoading] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<RecallResponse | null>(() =>
    hasDeepLink ? null : initialSession.result || null,
  );
  const [history, setHistory] = useState<RecallHistoryItem[]>([]);
  const [activeHistoryId, setActiveHistoryId] = useState<string | null>(() =>
    hasDeepLink ? null : initialSession.activeHistoryId || null,
  );
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);

  const [pipelineVisible, setPipelineVisible] = useState<boolean>(() =>
    hasDeepLink ? false : Boolean(initialSession.pipelineVisible),
  );
  const [stageStates, setStageStates] = useState<Record<string, StageItemState>>(() =>
    !hasDeepLink && initialSession.stageStates
      ? initialSession.stageStates
      : buildDefaultRecallStages(),
  );
  const [consoleLogs, setConsoleLogs] = useState<ConsoleTraceEntry[]>(() =>
    !hasDeepLink && Array.isArray(initialSession.consoleLogs) ? initialSession.consoleLogs : [],
  );
  const [streamText, setStreamText] = useState<string>(() =>
    hasDeepLink ? '' : initialSession.streamText || '',
  );
  const [thinkingTail, setThinkingTail] = useState<string>(() =>
    hasDeepLink ? '' : initialSession.thinkingTail || '',
  );
  const [telemetry, setTelemetry] = useState<PipelineTelemetry>(() =>
    !hasDeepLink && initialSession.telemetry ? initialSession.telemetry : DEFAULT_TELEMETRY,
  );
  const [showDevConsole, setShowDevConsole] = useState<boolean>(() =>
    hasDeepLink ? true : initialSession.showDevConsole ?? true,
  );
  const [liveStopwatchMs, setLiveStopwatchMs] = useState<number>(0);
  const runStartMsRef = useRef<number>(0);

  useEffect(() => {
    if (!loading) return;
    runStartMsRef.current = Date.now();
    setLiveStopwatchMs(0);
    const timer = window.setInterval(() => {
      setLiveStopwatchMs(Date.now() - runStartMsRef.current);
    }, 100);
    return () => window.clearInterval(timer);
  }, [loading]);

  // Keep active composer/viewer & live telemetry in sessionStorage across tab switches
  useEffect(() => {
    try {
      const payload: RecallTabViewState = {
        query,
        recallMode,
        scopeMode,
        selectedAuthor,
        selectedNoteId,
        extraScopeType,
        extraScopeValue,
        allowGeneral,
        result,
        activeHistoryId,
        pipelineVisible,
        stageStates,
        consoleLogs: consoleLogs.slice(-80),
        streamText: streamText.slice(-6000),
        thinkingTail: thinkingTail.slice(-400),
        telemetry,
        showDevConsole,
      };
      window.sessionStorage.setItem(sessionKey, JSON.stringify(payload));
    } catch {
      // ignore storage failure
    }
  }, [
    sessionKey,
    query,
    recallMode,
    scopeMode,
    selectedAuthor,
    selectedNoteId,
    extraScopeType,
    extraScopeValue,
    allowGeneral,
    result,
    activeHistoryId,
    pipelineVisible,
    stageStates,
    consoleLogs,
    streamText,
    thinkingTail,
    telemetry,
    showDevConsole,
  ]);

  // Load persistent account-wide Recall Search History from PostgreSQL
  useEffect(() => {
    let active = true;
    setHistoryLoading(true);
    void api
      .getRecallHistory()
      .then((res) => {
        if (!active) return;
        setHistory(res.items || []);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setHistoryLoading(false);
      });
    return () => {
      active = false;
    };
  }, [user.id]);

  useEffect(() => {
    void api
      .getNoteFacets()
      .then(setFacets)
      .catch(() => {});
  }, []);

  useEffect(() => {
    void api
      .listNotes({ author: selectedAuthor || undefined })
      .then((res) => setAvailableNotes(res.notes))
      .catch(() => {});
  }, [selectedAuthor]);

  const buildScopeLabel = useCallback((): string => {
    if (scopeMode === 'author' && selectedAuthor) return `Author: ${selectedAuthor}`;
    if (scopeMode === 'note' && selectedNoteId) {
      const found = availableNotes.find((n) => n.id === selectedNoteId);
      return `Note: ${found?.title || found?.raw_text.slice(0, 28) || selectedNoteId.slice(0, 8)}`;
    }
    if (extraScopeType && extraScopeValue) return `${extraScopeType}: ${extraScopeValue}`;
    return 'All memories';
  }, [availableNotes, extraScopeType, extraScopeValue, scopeMode, selectedAuthor, selectedNoteId]);

  const clearAllScope = () => {
    setScopeMode('all');
    setSelectedAuthor('');
    setSelectedNoteId('');
    setExtraScopeType(null);
    setExtraScopeValue(null);
    setSearchParams({});
  };

  const handleClearAllHistory = async () => {
    try {
      await api.clearRecallHistory();
      setHistory([]);
      setActiveHistoryId(null);
      setResult(null);
      setQuery('');
      setConfirmClearAll(false);
      setPipelineVisible(false);
      setStageStates(buildDefaultRecallStages());
      setConsoleLogs([]);
      setStreamText('');
      setThinkingTail('');
      setTelemetry(DEFAULT_TELEMETRY);
      clearAllScope();
      setAllowGeneral(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not clear recall history.');
    }
  };

  const runRecall = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!query.trim()) return;
    setLoading(true);
    setError(null);
    setConfirmClearAll(false);

    setPipelineVisible(true);
    setShowDevConsole(true);
    setStreamText('');
    setThinkingTail('');
    setTelemetry({ ...DEFAULT_TELEMETRY, phase: 'parsing' });
    setConsoleLogs([
      {
        offset: '+0.00s',
        line: '[client] Opening live Recall SSE stream -> POST /api/recall/stream',
        level: 'info',
      },
    ]);
    setStageStates({
      ...buildDefaultRecallStages(),
      'Parsing query': { status: 'in_progress', detail: 'Detecting natural-language time cues & scope...' },
    });

    let reqScopeType: string | null = extraScopeType;
    let reqScopeValue: string | null = extraScopeValue;
    let reqScopeNoteId: string | null = null;

    if (scopeMode === 'author' && selectedAuthor) {
      reqScopeType = 'author';
      reqScopeValue = selectedAuthor;
    } else if (scopeMode === 'note' && selectedNoteId) {
      reqScopeType = 'note';
      reqScopeValue = selectedNoteId;
      reqScopeNoteId = selectedNoteId;
    }

    try {
      let receivedFinalResult = false;
      await api.recallStream(
        {
          query,
          allow_general_knowledge: allowGeneral,
          mode: recallMode,
          scope_type: reqScopeType,
          scope_value: reqScopeValue,
          scope_note_id: reqScopeNoteId,
          scope_label: buildScopeLabel(),
        },
        (ev) => {
          setTelemetry((prev) => ({
            provider: ev.provider || prev.provider,
            model: ev.model || prev.model,
            embedModel: ev.embed_model || prev.embedModel,
            tokens: typeof ev.tokens === 'number' ? ev.tokens : prev.tokens,
            tokPerSec: typeof ev.tokens_per_sec === 'number' ? ev.tokens_per_sec : prev.tokPerSec,
            elapsedMs: typeof ev.elapsed_ms === 'number' ? ev.elapsed_ms : prev.elapsedMs,
            phase: ev.phase || prev.phase,
          }));

          if (typeof ev.stream_text === 'string' && ev.stream_text.length > 0) {
            setStreamText(ev.stream_text);
          }
          if (typeof ev.thinking_tail === 'string' && ev.thinking_tail.length > 0) {
            setThinkingTail(ev.thinking_tail);
          }

          if (ev.trace_line) {
            const offsetSec =
              typeof ev.elapsed_ms === 'number' ? `+${(ev.elapsed_ms / 1000).toFixed(2)}s` : '+0.00s';
            const level: ConsoleTraceEntry['level'] =
              ev.status === 'failed' || ev.status === 'pending'
                ? 'warn'
                : ev.status === 'completed'
                  ? 'ok'
                  : 'info';
            setConsoleLogs((prev) => {
              const next = [...prev];
              if (
                ev.ephemeral_delta &&
                next.length > 0 &&
                next[next.length - 1].line.startsWith('[ollama] Generating')
              ) {
                next[next.length - 1] = { offset: offsetSec, line: ev.trace_line!, level };
                return next;
              }
              next.push({ offset: offsetSec, line: ev.trace_line!, level });
              return next.slice(-160);
            });
          }

          if (ev.stage) {
            const evStage = ev.stage;
            const evStatus = ev.status || 'in_progress';
            const mappedStage = evStage as (typeof RECALL_STAGES)[number];
            setStageStates((prev) => {
              const next: Record<string, StageItemState> = { ...prev };
              const idx = RECALL_STAGES.indexOf(mappedStage);
              if (idx >= 0) {
                for (let i = 0; i < idx; i++) {
                  const prior = RECALL_STAGES[i];
                  if (next[prior]?.status === 'in_progress' || next[prior]?.status === 'waiting') {
                    next[prior] = { ...next[prior], status: 'completed' };
                  }
                }
              }
              next[evStage] = {
                status: evStatus,
                detail: ev.detail ?? prev[evStage]?.detail ?? '',
              };
              if (evStage === 'Complete' && evStatus === 'completed') {
                for (const st of RECALL_STAGES) {
                  if (next[st]?.status === 'in_progress' || next[st]?.status === 'waiting') {
                    next[st] = { ...next[st], status: 'completed' };
                  }
                }
              }
              return next;
            });
          }

          if (ev.result) {
            const recallRes = ev.result as unknown as RecallResponse;
            receivedFinalResult = true;
            setResult(recallRes);
            if (recallRes.history_item) {
              setActiveHistoryId(recallRes.history_item.id);
              setHistory((prev) => [
                recallRes.history_item!,
                ...prev.filter((i) => i.id !== recallRes.history_item!.id),
              ]);
            }
          }

          if (ev.error) {
            setError(ev.error);
          }
        },
      );

      if (!receivedFinalResult) {
        setError('Recall stream closed before returning an answer.');
      }
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Unable to search memories.';
      setError(msg);
      setStageStates((prev) => ({
        ...prev,
        Complete: { status: 'failed', detail: msg },
      }));
    } finally {
      setLoading(false);
    }
  };

  const restoreHistoryItem = (item: RecallHistoryItem) => {
    setQuery(item.query);
    setScopeMode(item.scope_mode || 'all');
    setSelectedAuthor(item.selected_author || '');
    setSelectedNoteId(item.selected_note_id || '');
    setExtraScopeType(item.extra_scope_type ?? null);
    setExtraScopeValue(item.extra_scope_value ?? null);
    setAllowGeneral(Boolean(item.allow_general));
    setResult(item.result);
    setError(null);
    setActiveHistoryId(item.id);
    setSearchParams({});
  };

  const removeHistoryItem = async (id: string) => {
    setHistory((prev) => prev.filter((item) => item.id !== id));
    if (activeHistoryId === id) {
      setActiveHistoryId(null);
    }
    try {
      await api.deleteRecallHistoryItem(id);
    } catch {
      void api.getRecallHistory().then((r) => setHistory(r.items || [])).catch(() => {});
    }
  };

  const doneCount = RECALL_STAGES.filter((s) => stageStates[s]?.status === 'completed').length;
  const activeCount = RECALL_STAGES.filter((s) => stageStates[s]?.status === 'in_progress').length;
  const progressPct = loading
    ? Math.min(96, Math.round(((doneCount + activeCount * 0.45) / RECALL_STAGES.length) * 100))
    : Math.round((doneCount / RECALL_STAGES.length) * 100);
  const displayElapsedMs = loading ? Math.max(liveStopwatchMs, telemetry.elapsedMs) : telemetry.elapsedMs;
  const elapsedSecondsLabel =
    displayElapsedMs > 0 ? `${(displayElapsedMs / 1000).toFixed(1)}s` : '0.0s';

  const renderMatchCard = (m: RecallMatch, idx: number) => {
    const isHigh = m.confidence === 'high';
    return (
      <article
        key={`${m.note_id}-${idx}`}
        id={`match-card-${m.note_id}`}
        className="animate-memory-card surface-card rounded-3xl border border-[#A6E3E9] dark:border-zinc-800 p-6 shadow-[0_10px_28px_-14px_rgba(15,61,64,0.18)] dark:shadow-none space-y-3.5 scroll-mt-24"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`rounded-full px-3 py-0.5 text-[11px] font-bold uppercase tracking-wide ${
                isHigh
                  ? 'bg-[#FF2E63] text-white shadow-2xs'
                  : 'bg-[#71C9CE]/85 text-[#0F3D40] dark:bg-zinc-800 dark:text-zinc-200'
              }`}
            >
              Confidence: {m.confidence}
            </span>
            <span className="rounded-full bg-[#CBF1F5] border border-[#A6E3E9] px-3 py-0.5 text-[11px] font-bold text-[#0F3D40] dark:bg-[#141418] dark:border-zinc-700 dark:text-zinc-200">
              {m.note_type}
            </span>
            {m.title && (
              <span className="rounded-full bg-[#E3FDFD] border border-[#A6E3E9] px-3 py-0.5 text-[11px] font-bold text-[#0F3D40] dark:bg-[#111115] dark:border-zinc-800 dark:text-zinc-300">
                {m.title}
              </span>
            )}
            {m.label && (
              <span className="rounded-full bg-[#E3FDFD] border border-[#FF2E63]/35 px-3 py-0.5 text-[11px] font-bold text-[#FF2E63] dark:bg-[#FF2E63]/10">
                {m.label}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => setEditingNoteId(m.note_id)}
            className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-[#A6E3E9] bg-white px-3 text-xs font-bold hover:border-[#FF2E63]/50 hover:text-[#FF2E63] dark:border-zinc-800 dark:bg-[#141418] dark:text-zinc-200 dark:hover:border-[#FF2E63]/60 transition"
          >
            <Edit3 className="h-3.5 w-3.5" />
            Edit
          </button>
        </div>

        <blockquote className="rounded-2xl border-l-4 border-[#FF2E63] bg-[#E3FDFD]/75 px-4 py-3.5 text-sm leading-relaxed whitespace-pre-wrap border border-y-[#A6E3E9]/50 border-r-[#A6E3E9]/50 dark:bg-[#09090B] dark:text-zinc-100 dark:border-y-zinc-800 dark:border-r-zinc-800">
          {m.original_text}
        </blockquote>

        <p className="text-sm font-semibold text-[#0F3D40] dark:text-zinc-300 leading-relaxed">
          <RichText text={m.short_summary} inline />
        </p>

        <div className="grid grid-cols-1 gap-2.5 text-xs sm:grid-cols-3">
          <div className="rounded-2xl bg-[#CBF1F5]/45 px-3.5 py-2.5 border border-[#A6E3E9]/70 dark:bg-[#111115] dark:border-zinc-800">
            <span className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-[#0F3D40]/65 dark:text-zinc-400">
              <UserCheck className="h-3.5 w-3.5 text-[#FF2E63]" />
              Author / Speaker
            </span>
            <span className="mt-1 block font-bold text-[#0F3D40] dark:text-zinc-100">{m.author_or_speaker}</span>
          </div>
          <div className="rounded-2xl bg-[#CBF1F5]/45 px-3.5 py-2.5 border border-[#A6E3E9]/70 dark:bg-[#111115] dark:border-zinc-800">
            <span className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-[#0F3D40]/65 dark:text-zinc-400">
              <BookOpen className="h-3.5 w-3.5 text-[#71C9CE]" />
              Source
            </span>
            <span className="mt-1 block font-bold text-[#0F3D40] dark:text-zinc-100">{m.source_title}</span>
            {m.source_url && (
              <a
                href={m.source_url}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-1 inline-flex max-w-full items-center gap-1 text-[11px] font-bold text-[#FF2E63] hover:underline truncate"
                title={m.source_url}
              >
                <ExternalLink className="h-3 w-3 shrink-0" />
                <span className="truncate">{m.source_url.replace(/^https?:\/\//i, '')}</span>
              </a>
            )}
          </div>
          <div className="rounded-2xl bg-[#CBF1F5]/45 px-3.5 py-2.5 border border-[#A6E3E9]/70 dark:bg-[#111115] dark:border-zinc-800">
            <span className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-[#0F3D40]/65 dark:text-zinc-400">
              <Clock className="h-3.5 w-3.5 text-[#0F3D40]/65 dark:text-zinc-400" />
              Saved
            </span>
            <span className="mt-1 block font-semibold text-[#0F3D40] dark:text-zinc-100">
              {m.saved_at}
              {m.edited_at && <span className="block text-[11px] font-normal opacity-75">Edited: {m.edited_at}</span>}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#A6E3E9]/50 dark:border-zinc-800 pt-2.5 text-xs">
          <p className="text-[#0F3D40]/75 dark:text-zinc-400">
            <RichText text={m.confidence_reason} inline />
          </p>
          {m.signals && Object.keys(m.signals).length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px]">
              {typeof m.signals.vector === 'number' && (
                <span className="rounded-md bg-[#E3FDFD] border border-[#A6E3E9] px-1.5 py-0.5 text-[#0F3D40] dark:bg-[#111115] dark:border-zinc-800 dark:text-zinc-300">
                  vec {m.signals.vector.toFixed(2)}
                </span>
              )}
              {typeof m.signals.fts === 'number' && m.signals.fts > 0 && (
                <span className="rounded-md bg-[#E3FDFD] border border-[#A6E3E9] px-1.5 py-0.5 text-[#0F3D40] dark:bg-[#111115] dark:border-zinc-800 dark:text-zinc-300">
                  fts {m.signals.fts.toFixed(2)}
                </span>
              )}
              {typeof m.signals.trigram === 'number' && m.signals.trigram > 0 && (
                <span className="rounded-md bg-[#E3FDFD] border border-[#A6E3E9] px-1.5 py-0.5 text-[#0F3D40] dark:bg-[#111115] dark:border-zinc-800 dark:text-zinc-300">
                  trgm {m.signals.trigram.toFixed(2)}
                </span>
              )}
              {typeof m.signals.exact_matches === 'number' && m.signals.exact_matches > 0 && (
                <span className="rounded-md bg-[#FF2E63]/10 border border-[#FF2E63]/35 px-1.5 py-0.5 font-bold text-[#FF2E63]">
                  exact {m.signals.exact_matches}x
                </span>
              )}
              {typeof m.signals.rerank === 'number' && (
                <span className="rounded-md bg-[#FF2E63]/10 border border-[#FF2E63]/35 px-1.5 py-0.5 font-bold text-[#FF2E63]">
                  rerank {m.signals.rerank.toFixed(2)}
                </span>
              )}
            </div>
          )}
        </div>
      </article>
    );
  };

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      {/* Band 1: Equal-height Recall Search + Search History */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-stretch">
        <section className="surface-card lg:col-span-8 flex flex-col justify-between rounded-3xl border border-[#A6E3E9] dark:border-zinc-800 p-6 sm:p-7 shadow-[0_14px_34px_-16px_rgba(15,61,64,0.18)] dark:shadow-none space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#A6E3E9]/60 dark:border-zinc-800">
            <div className="flex items-center gap-2.5">
              <span className="inline-flex h-7 w-7 items-center justify-center rounded-xl bg-[#FF2E63]/12 text-[#FF2E63]">
                <MessageSquareText className="h-4 w-4" />
              </span>
              <div>
                <h1 className="text-lg font-extrabold tracking-tight text-[#0F3D40] dark:text-zinc-100">
                  Recall from your memory
                </h1>
                <p className="text-xs text-[#0F3D40]/75 dark:text-zinc-400">
                  Search across all memories, combine all notes by an author, or focus on one individual note.
                </p>
              </div>
            </div>

            {(scopeMode !== 'all' || extraScopeType) && (
              <button
                type="button"
                onClick={clearAllScope}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[#A6E3E9] bg-white px-3 py-1.5 text-xs font-bold text-[#0F3D40] hover:border-[#FF2E63]/50 hover:text-[#FF2E63] dark:border-zinc-800 dark:bg-[#141418] dark:text-zinc-200 transition"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reset scope
              </button>
            )}
          </div>

          <div className="space-y-4">
            {/* Scope Mode Picker: All memories | Combined Author | Individual Note */}
            <div className="rounded-2xl border border-[#A6E3E9]/80 bg-[#CBF1F5]/45 dark:border-zinc-800 dark:bg-[#09090B] p-3.5 space-y-3">
              <div className="flex flex-wrap items-center gap-2 text-xs font-bold">
                <span className="text-[#0F3D40]/70 dark:text-zinc-400 mr-1">Ask scope:</span>
                <button
                  type="button"
                  onClick={() => {
                    setScopeMode('all');
                    setExtraScopeType(null);
                    setExtraScopeValue(null);
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 transition ${
                    scopeMode === 'all' && !extraScopeType
                      ? 'bg-white text-[#0F3D40] shadow-2xs ring-1 ring-[#FF2E63]/40 dark:bg-[#18181D] dark:text-zinc-100 dark:ring-[#FF2E63]/70'
                      : 'bg-white/60 text-[#0F3D40]/75 hover:bg-white dark:bg-[#111115] dark:text-zinc-400 dark:hover:bg-[#18181D] dark:hover:text-zinc-200'
                  }`}
                >
                  {scopeMode === 'all' && !extraScopeType && (
                    <span className="h-1.5 w-1.5 rounded-full bg-[#FF2E63]" />
                  )}
                  All memories
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setScopeMode('author');
                    setExtraScopeType(null);
                    setExtraScopeValue(null);
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 transition ${
                    scopeMode === 'author'
                      ? 'bg-white text-[#0F3D40] shadow-2xs ring-1 ring-[#FF2E63]/40 dark:bg-[#18181D] dark:text-zinc-100 dark:ring-[#FF2E63]/70'
                      : 'bg-white/60 text-[#0F3D40]/75 hover:bg-white dark:bg-[#111115] dark:text-zinc-400 dark:hover:bg-[#18181D] dark:hover:text-zinc-200'
                  }`}
                >
                  {scopeMode === 'author' && <span className="h-1.5 w-1.5 rounded-full bg-[#FF2E63]" />}
                  Combined by author
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setScopeMode('note');
                    setExtraScopeType(null);
                    setExtraScopeValue(null);
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 transition ${
                    scopeMode === 'note'
                      ? 'bg-white text-[#0F3D40] shadow-2xs ring-1 ring-[#FF2E63]/40 dark:bg-[#18181D] dark:text-zinc-100 dark:ring-[#FF2E63]/70'
                      : 'bg-white/60 text-[#0F3D40]/75 hover:bg-white dark:bg-[#111115] dark:text-zinc-400 dark:hover:bg-[#18181D] dark:hover:text-zinc-200'
                  }`}
                >
                  {scopeMode === 'note' && <span className="h-1.5 w-1.5 rounded-full bg-[#FF2E63]" />}
                  Individual note
                </button>
              </div>

              {scopeMode === 'author' && (
                <div className="flex flex-wrap items-center gap-2.5 text-xs">
                  <label className="font-bold dark:text-zinc-200" htmlFor="recall-author-select">
                    Author (combines all notes):
                  </label>
                  <select
                    id="recall-author-select"
                    value={selectedAuthor}
                    onChange={(e) => setSelectedAuthor(e.target.value)}
                    className="h-9 flex-1 min-w-[220px] rounded-xl border border-[#A6E3E9] bg-white px-3 text-xs font-semibold focus:border-[#FF2E63] focus:outline-none dark:border-zinc-800 dark:bg-[#111115] dark:text-zinc-100"
                  >
                    <option value="">Choose an author...</option>
                    {facets.authors.map((a) => (
                      <option key={a} value={a}>
                        {a}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {scopeMode === 'note' && (
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 text-xs">
                  <select
                    aria-label="Filter individual notes by author"
                    value={selectedAuthor}
                    onChange={(e) => {
                      setSelectedAuthor(e.target.value);
                      setSelectedNoteId('');
                    }}
                    className="h-9 rounded-xl border border-[#A6E3E9] bg-white px-3 font-semibold focus:border-[#FF2E63] focus:outline-none dark:border-zinc-800 dark:bg-[#111115] dark:text-zinc-100"
                  >
                    <option value="">All authors (filter optional)</option>
                    {facets.authors.map((a) => (
                      <option key={a} value={a}>
                        {a}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="Choose individual note"
                    value={selectedNoteId}
                    onChange={(e) => setSelectedNoteId(e.target.value)}
                    className="h-9 rounded-xl border border-[#A6E3E9] bg-white px-3 font-semibold focus:border-[#FF2E63] focus:outline-none dark:border-zinc-800 dark:bg-[#111115] dark:text-zinc-100"
                  >
                    <option value="">Select individual note...</option>
                    {availableNotes.map((n) => (
                      <option key={n.id} value={n.id}>
                        {(n.title || n.raw_text.slice(0, 42)) + (n.author_or_speaker ? ` — ${n.author_or_speaker}` : '')}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {extraScopeType && extraScopeValue && (
                <div className="text-xs">
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-[#FF2E63] px-3 py-1 font-bold text-white">
                    Scoped to {extraScopeType}: {extraScopeValue}
                  </span>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2 border-t border-[#A6E3E9]/60 dark:border-zinc-800/80 pt-2.5 text-xs font-bold">
                <span className="text-[#0F3D40]/70 dark:text-zinc-400 mr-1">Recall mode:</span>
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
                    onClick={() => setRecallMode(opt.id)}
                    className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1 transition ${
                      recallMode === opt.id
                        ? 'bg-white text-[#0F3D40] shadow-2xs ring-1 ring-[#FF2E63]/40 dark:bg-[#18181D] dark:text-zinc-100 dark:ring-[#FF2E63]/70'
                        : 'bg-white/60 text-[#0F3D40]/75 hover:bg-white dark:bg-[#111115] dark:text-zinc-400 dark:hover:bg-[#18181D] dark:hover:text-zinc-200'
                    }`}
                  >
                    {recallMode === opt.id && <span className="h-1.5 w-1.5 rounded-full bg-[#FF2E63]" />}
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <form onSubmit={runRecall} className="space-y-3">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                <div className="relative flex-1">
                  <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#0F3D40]/45 dark:text-zinc-500" />
                  <input
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Search or ask about a thought, quote, or podcast..."
                    className="h-11 w-full rounded-2xl border border-[#A6E3E9] bg-white pl-10 pr-4 text-sm text-[#0F3D40] focus:border-[#FF2E63] focus:outline-none focus:ring-4 focus:ring-[#FF2E63]/10 dark:border-zinc-800 dark:bg-[#09090B] dark:text-zinc-100 dark:placeholder:text-zinc-500"
                  />
                </div>
                <button
                  type="submit"
                  disabled={loading || !query.trim()}
                  className="inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-2xl bg-[#FF2E63] px-6 text-sm font-bold text-white shadow-[0_6px_18px_-4px_rgba(255,46,99,0.5)] hover:bg-[#e02454] transition disabled:opacity-45 disabled:shadow-none"
                >
                  <Sparkles className="h-4 w-4" />
                  <span>{loading ? 'Searching...' : 'Ask memory'}</span>
                </button>
              </div>

              <label className="inline-flex items-center gap-2 text-xs font-semibold cursor-pointer text-[#0F3D40]/85 dark:text-zinc-400">
                <input
                  type="checkbox"
                  checked={allowGeneral}
                  onChange={(e) => setAllowGeneral(e.target.checked)}
                  className="h-4 w-4 accent-[#FF2E63]"
                />
                Allow general knowledge (default OFF — anything external is labelled &ldquo;Not from your memory&rdquo;)
              </label>
            </form>
          </div>
        </section>

        {/* Persistent Account Recall Search History Pane */}
        <aside
          data-testid="recall-history"
          aria-label="Recall search history"
          className="surface-card lg:col-span-4 flex flex-col rounded-3xl border border-[#A6E3E9] dark:border-zinc-800 p-5 shadow-[0_14px_34px_-16px_rgba(15,61,64,0.18)] dark:shadow-none space-y-3.5"
        >
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#A6E3E9]/60 dark:border-zinc-800">
            <div className="flex items-center gap-2">
              <span className="inline-flex h-7 w-7 items-center justify-center rounded-xl bg-[#FF2E63]/12 text-[#FF2E63]">
                <History className="h-4 w-4" />
              </span>
              <h2 className="text-sm font-extrabold tracking-tight text-[#0F3D40] dark:text-zinc-100">
                Search History
              </h2>
              {history.length > 0 && (
                <span className="rounded-full bg-[#FF2E63] px-2 py-0.5 text-[11px] font-bold text-white tabular-nums">
                  {history.length}
                </span>
              )}
            </div>

            {history.length > 0 &&
              (confirmClearAll ? (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleClearAllHistory()}
                    className="rounded-lg bg-[#FF2E63] px-2.5 py-1 text-[11px] font-bold text-white hover:bg-[#e02454] transition"
                  >
                    Confirm clear
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClearAll(false)}
                    className="text-[11px] font-semibold underline px-1 dark:text-zinc-300"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmClearAll(true)}
                  className="inline-flex items-center gap-1 rounded-xl border border-[#A6E3E9] bg-white px-2.5 py-1 text-[11px] font-bold text-[#0F3D40] hover:border-[#FF2E63]/50 hover:text-[#FF2E63] dark:border-zinc-800 dark:bg-[#141418] dark:text-zinc-200 transition"
                  title="Permanently delete saved Recall history from your account"
                >
                  <Trash2 className="h-3 w-3" />
                  Clear history
                </button>
              ))}
          </div>

          {historyLoading ? (
            <p className="py-6 text-center text-xs font-medium text-[#0F3D40]/70 dark:text-zinc-500">
              Loading saved history...
            </p>
          ) : history.length === 0 ? (
            <div className="flex flex-1 items-center rounded-2xl border border-dashed border-[#A6E3E9] bg-[#E3FDFD]/60 dark:border-zinc-800 dark:bg-[#09090B] p-4 text-xs leading-relaxed text-[#0F3D40]/75 dark:text-zinc-400">
              Your Recall searches and answers are saved to your account automatically until you delete them manually. Click any entry here anytime to revisit what you asked.
            </div>
          ) : (
            <ul className="space-y-2.5 max-h-[220px] lg:flex-1 lg:max-h-[245px] overflow-y-auto pr-1">
              {history.map((item) => {
                const isSelected = item.id === activeHistoryId;
                const matchCount = item.result?.matches?.length || 0;
                const closestCount = item.result?.closest_matches?.length || 0;
                return (
                  <li key={item.id}>
                    <div
                      className={`group relative rounded-2xl border transition ${
                        isSelected
                          ? 'border-[#FF2E63]/65 bg-[#FF2E63]/5 ring-1 ring-[#FF2E63]/30 shadow-2xs dark:bg-[#FF2E63]/12'
                          : 'border-[#A6E3E9]/85 bg-white/85 hover:border-[#FF2E63]/40 dark:border-zinc-800 dark:bg-[#111115] dark:hover:border-[#FF2E63]/55'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => restoreHistoryItem(item)}
                        className="w-full text-left p-3.5 pr-8 space-y-1.5 focus:outline-none"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
                          <span className="rounded-full bg-[#CBF1F5] border border-[#A6E3E9] px-2 py-0.5 font-bold text-[#0F3D40] truncate max-w-[160px] dark:bg-[#18181D] dark:border-zinc-700 dark:text-zinc-200">
                            {item.scope_label}
                          </span>
                          <span className="text-[#0F3D40]/60 dark:text-zinc-500 font-medium tabular-nums">
                            {item.asked_at}
                          </span>
                        </div>

                        <p className="text-xs font-extrabold text-[#0F3D40] dark:text-zinc-100 line-clamp-2 leading-snug">
                          {item.query}
                        </p>

                        <p className="text-[11px] text-[#0F3D40]/75 dark:text-zinc-400 line-clamp-2 leading-relaxed">
                          <RichText text={item.result?.message || ''} inline />
                        </p>

                        <div className="pt-0.5 flex items-center gap-1.5 text-[10px] font-bold">
                          <span
                            className={`rounded-full px-2 py-0.5 ${
                              matchCount > 0
                                ? 'bg-[#FF2E63] text-white'
                                : 'bg-[#E3FDFD] border border-[#A6E3E9] text-[#0F3D40]/75 dark:bg-[#09090B] dark:border-zinc-800 dark:text-zinc-400'
                            }`}
                          >
                            {matchCount > 0
                              ? `${matchCount} ${matchCount === 1 ? 'match' : 'matches'}`
                              : closestCount > 0
                                ? `${closestCount} closest`
                                : 'No match'}
                          </span>
                          {isSelected && <span className="text-[#FF2E63]">Viewing</span>}
                        </div>
                      </button>

                      <button
                        type="button"
                        aria-label={`Remove query "${item.query}" from history`}
                        onClick={(e) => {
                          e.stopPropagation();
                          void removeHistoryItem(item.id);
                        }}
                        className="absolute right-2 top-2 inline-flex h-6 w-6 items-center justify-center rounded-lg text-[#0F3D40]/45 hover:bg-white hover:text-[#FF2E63] dark:text-zinc-500 dark:hover:bg-[#18181D] dark:hover:text-[#FF2E63] transition"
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

      {/* Band 2: Live Gemma 4 Recall RAG Stages & Developer Streaming Console */}
      {pipelineVisible && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-stretch">
          <div className="lg:col-span-5">
            <PipelineStagesPanel
              stages={RECALL_STAGES}
              stageStates={stageStates}
              processing={loading}
              progressPct={progressPct}
              elapsedSecondsLabel={elapsedSecondsLabel}
              runningTitle="Local Recall RAG running..."
              completeTitle="Local Recall complete"
              pausedTitle="Recall finished with fallback"
              telemetry={telemetry}
              testId="recall-pipeline"
            />
          </div>
          <div className="lg:col-span-7">
            <PipelineTerminalPanel
              consoleLogs={consoleLogs}
              streamText={streamText}
              thinkingTail={thinkingTail}
              telemetry={telemetry}
              processing={loading}
              expanded={showDevConsole}
              onToggleExpanded={() => setShowDevConsole((v) => !v)}
              splitLayout={false}
              title="Recall Inspector"
              streamLabel={`${telemetry.model} answer synthesis stream`}
              testId="recall-console"
            />
          </div>
        </div>
      )}

      {error && (
        <div role="alert" className="surface-card rounded-2xl border border-[#FF2E63]/40 p-4 text-sm font-semibold text-[#FF2E63]">
          {error}
        </div>
      )}

      {/* Band 3: Synthesized Answer & Retrieved Memory Evidence */}
      {result && (
        <section className="space-y-4">
          <div className="surface-card rounded-3xl border border-[#A6E3E9] dark:border-zinc-800 p-5 sm:p-6 shadow-2xs dark:shadow-none space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wider text-[#FF2E63]">
                  <Sparkles className="h-3.5 w-3.5" />
                  Synthesized Answer
                </span>
                {result.route && (
                  <span className="rounded-full border border-[#A6E3E9] bg-[#E3FDFD] px-2.5 py-0.5 text-[10px] font-mono font-bold uppercase text-[#0F3D40] dark:border-zinc-700 dark:bg-[#141418] dark:text-zinc-300">
                    {result.route === 'analytics'
                      ? 'SQL Analytics'
                      : result.route === 'deep'
                        ? 'Deep Map-Reduce'
                        : 'Reranked Top-6'}
                  </span>
                )}
              </div>
              {result.time_filter && (
                <span className="rounded-full bg-[#FF2E63]/10 border border-[#FF2E63]/30 px-2.5 py-0.5 text-[11px] font-bold text-[#FF2E63]">
                  Filter: {result.time_filter}
                </span>
              )}
            </div>
            <RichText
              text={result.message}
              className="text-[15px] font-medium text-[#0F3D40] dark:text-zinc-100"
            />

            {result.analytics && (
              <div
                data-testid="recall-analytics-summary"
                className="mt-3 rounded-2xl border border-[#A6E3E9]/80 bg-[#E3FDFD]/60 dark:border-zinc-800 dark:bg-[#09090B] p-4 space-y-3"
              >
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3 text-xs">
                  <div className="rounded-xl border border-[#A6E3E9] bg-white dark:border-zinc-800 dark:bg-[#111115] px-3.5 py-2.5">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-[#0F3D40]/60 dark:text-zinc-500">
                      {result.analytics.metric_label}
                    </div>
                    <div className="mt-0.5 text-xl font-extrabold text-[#FF2E63] tabular-nums">
                      {result.analytics.unique_items_count}
                    </div>
                  </div>
                  <div className="rounded-xl border border-[#A6E3E9] bg-white dark:border-zinc-800 dark:bg-[#111115] px-3.5 py-2.5">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-[#0F3D40]/60 dark:text-zinc-500">
                      Matching notes
                    </div>
                    <div className="mt-0.5 text-xl font-extrabold text-[#0F3D40] dark:text-zinc-100 tabular-nums">
                      {result.analytics.total_matching_notes}
                    </div>
                  </div>
                  <div className="rounded-xl border border-[#A6E3E9] bg-white dark:border-zinc-800 dark:bg-[#111115] px-3.5 py-2.5">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-[#0F3D40]/60 dark:text-zinc-500">
                      {result.analytics.literal_term ? 'Match precision' : 'Untitled / Excluded'}
                    </div>
                    <div className="mt-0.5 text-sm font-bold text-[#0F3D40] dark:text-zinc-200 tabular-nums">
                      {result.analytics.literal_term
                        ? 'Exact word scan · full note text'
                        : `${result.analytics.untitled_count} untitled · ${result.analytics.excluded_watchlist_count} watchlist`}
                    </div>
                  </div>
                </div>
                {result.analytics.unique_items.length > 0 && (
                  <div className="space-y-2.5 pt-1">
                    {result.analytics.unique_items.map((it) => {
                      const targetId = it.note_ids?.[0];
                      return (
                        <div
                          key={it.title}
                          data-testid="analytics-item-card"
                          className="rounded-2xl border border-[#A6E3E9] bg-white dark:border-zinc-800 dark:bg-[#111115] p-3.5 text-xs space-y-2"
                        >
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="space-y-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="text-sm font-extrabold text-[#0F3D40] dark:text-zinc-100">
                                  {it.title}
                                </span>
                                {it.note_type && (
                                  <span className="rounded-full border border-[#A6E3E9] bg-[#E3FDFD] px-2 py-0.5 text-[10px] font-bold uppercase text-[#0F3D40] dark:border-zinc-700 dark:bg-[#18181D] dark:text-zinc-300">
                                    {it.note_type}
                                  </span>
                                )}
                                {it.note_count > 1 && (
                                  <span className="rounded-full bg-[#FF2E63]/12 border border-[#FF2E63]/35 px-2 py-0.5 text-[10px] font-bold text-[#FF2E63] tabular-nums">
                                    {it.note_count} notes
                                  </span>
                                )}
                              </div>
                              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-semibold text-[#0F3D40]/75 dark:text-zinc-400">
                                {it.author_or_speaker && (
                                  <span className="inline-flex items-center gap-1">
                                    <UserCheck className="h-3 w-3 text-[#FF2E63]" />
                                    {it.author_or_speaker}
                                  </span>
                                )}
                                {it.source_title && it.source_title !== it.title && (
                                  <span className="inline-flex items-center gap-1">
                                    <BookOpen className="h-3 w-3 text-[#71C9CE]" />
                                    {it.source_title}
                                  </span>
                                )}
                                {it.saved_at && (
                                  <span className="inline-flex items-center gap-1">
                                    <Clock className="h-3 w-3" />
                                    {it.saved_at}
                                  </span>
                                )}
                              </div>
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                              {it.source_url && (
                                <a
                                  href={it.source_url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex h-7 items-center gap-1 rounded-lg border border-[#FF2E63]/40 bg-[#FF2E63]/10 px-2.5 text-[11px] font-bold text-[#FF2E63] hover:bg-[#FF2E63] hover:text-white transition"
                                >
                                  <ExternalLink className="h-3 w-3" />
                                  Open link
                                </a>
                              )}
                              {targetId && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    const el = document.getElementById(`match-card-${targetId}`);
                                    el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                                  }}
                                  className="inline-flex h-7 items-center rounded-lg border border-[#A6E3E9] dark:border-zinc-700 bg-[#E3FDFD] dark:bg-[#18181D] px-2.5 text-[11px] font-bold text-[#0F3D40] dark:text-zinc-200 hover:border-[#FF2E63]/50 hover:text-[#FF2E63] transition"
                                >
                                  View note
                                </button>
                              )}
                            </div>
                          </div>

                          {it.summary && (
                            <p className="text-xs text-[#0F3D40]/85 dark:text-zinc-300 leading-relaxed">
                              <RichText text={it.summary} inline />
                            </p>
                          )}

                          {it.topics && it.topics.length > 0 && (
                            <div className="flex flex-wrap gap-1.5">
                              {it.topics.map((tp) => (
                                <span
                                  key={tp}
                                  className="rounded-full border border-[#A6E3E9]/80 bg-[#E3FDFD]/80 px-2 py-0.5 text-[10px] font-semibold text-[#0F3D40] dark:border-zinc-800 dark:bg-[#09090B] dark:text-zinc-400"
                                >
                                  #{tp}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>

          {result.matches.map((m, idx) => renderMatchCard(m, idx))}

          {result.closest_matches.length > 0 && (
            <div className="space-y-3 pt-2">
              <h2 className="text-xs font-extrabold uppercase tracking-wider text-[#0F3D40]/70 dark:text-zinc-400 px-1">
                Closest matches, not confirmed
              </h2>
              {result.closest_matches.map((m, idx) => renderMatchCard(m, idx))}
            </div>
          )}

          {result.general_knowledge && (
            <div className="surface-card rounded-2xl border border-[#FF2E63]/35 p-5 text-sm">
              <span className="inline-block rounded-full bg-[#FF2E63]/10 border border-[#FF2E63]/35 px-3 py-0.5 text-xs font-bold text-[#FF2E63] mb-2">
                {result.general_knowledge.label}
              </span>
              <RichText text={result.general_knowledge.text} className="text-[#0F3D40] dark:text-zinc-100" />
            </div>
          )}
        </section>
      )}

      {editingNoteId && (
        <NoteEditorModal
          noteId={editingNoteId}
          onClose={() => setEditingNoteId(null)}
          onUpdated={() => {
            void runRecall();
          }}
        />
      )}
    </div>
  );
}
