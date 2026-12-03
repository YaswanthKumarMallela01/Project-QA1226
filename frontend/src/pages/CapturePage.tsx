import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Cpu,
  Loader2,
  Send,
  SlidersHorizontal,
  Sparkles,
  Terminal,
  UserCheck,
  X,
} from 'lucide-react';
import { ApiError, api } from '../api';
import { MemoryCard } from '../components/MemoryCard';
import { NoteEditorModal } from '../components/NoteEditorModal';
import type { ManualCaptureDetails, Note, NoteFacets, UserInfo } from '../types';

const STAGES = [
  'Saving',
  'Embedding',
  'Extracting details',
  'Linking to your memory map',
  'Stored',
] as const;

type StageStatus = 'waiting' | 'in_progress' | 'completed' | 'failed' | 'pending';

interface StageItemState {
  status: StageStatus;
  detail: string;
}

interface ConsoleTraceEntry {
  offset: string;
  line: string;
  level: 'info' | 'ok' | 'warn';
}

interface PipelineTelemetry {
  provider: string;
  model: string;
  embedModel: string;
  tokens: number;
  tokPerSec: number;
  elapsedMs: number;
  phase: string;
}

const DEFAULT_TELEMETRY: PipelineTelemetry = {
  provider: 'ollama',
  model: 'gemma4:latest',
  embedModel: 'local-ngram-768',
  tokens: 0,
  tokPerSec: 0,
  elapsedMs: 0,
  phase: 'idle',
};

const DEFAULT_STAGE_DETAILS: Record<(typeof STAGES)[number], string> = {
  Saving: 'Commit raw text & SHA-256 checksum to PostgreSQL',
  Embedding: 'Chunk text and compute local vector embeddings',
  'Extracting details': 'Run local Gemma 4 (Ollama) structured extraction for title, author, source & topics',
  'Linking to your memory map': 'Connect entities into Memory Map & search indexes',
  Stored: 'Ready for hybrid recall',
};

function makeInitialStages(): Record<string, StageItemState> {
  return Object.fromEntries(
    STAGES.map((s) => [s, { status: 'waiting' as StageStatus, detail: DEFAULT_STAGE_DETAILS[s] }]),
  );
}

function makeCompletedStages(note: Note): Record<string, StageItemState> {
  return {
    Saving: {
      status: 'completed',
      detail: `Raw note committed with SHA-256 checksum (${note.raw_text.length.toLocaleString()} chars).`,
    },
    Embedding: {
      status: 'completed',
      detail: 'Vector embeddings computed and stored.',
    },
    'Extracting details': {
      status: 'completed',
      detail: `Title: ${note.title || '—'} · Author: ${note.author_or_speaker || 'Not mentioned'} · Source: ${
        note.source_title || 'Not mentioned'
      }`,
    },
    'Linking to your memory map': {
      status: 'completed',
      detail: 'Knowledge graph nodes and hybrid search indexes updated.',
    },
    Stored: {
      status: 'completed',
      detail: 'All embeddings, extracted details, and graph links stored.',
    },
  };
}

function detectFirstPersonSignal(rawText: string): boolean {
  const withoutQuotes = rawText
    .replace(/["“][^"”\n]*["”]/g, ' ')
    .replace(/\bi\.e\./gi, ' ')
    .replace(/\b(?:part|chapter|phase|step|vol|volume|level|war|version)\s+i\b/gi, ' ')
    .trim();

  if (!withoutQuotes) return false;

  const hasExplicitOtherAttribution =
    /(?:^|\n)\s*[—–-]\s*[A-Za-z]/.test(rawText) ||
    /\b(?:speaker|author)\s*:\s*\S+/i.test(rawText) ||
    /\b(?:quote\s+by|by|from)\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+)*/.test(rawText);

  if (hasExplicitOtherAttribution) return false;

  return /\b(?:i|i['’]m|i['’]ve|i['’]d|i['’]ll|my|me|mine|myself)\b/i.test(withoutQuotes);
}

interface CaptureSessionState {
  sessionNotes: Note[];
  activeNoteId: string | null;
  pipelineVisible: boolean;
  processing: boolean;
  stageStates: Record<string, StageItemState>;
  consoleLogs: ConsoleTraceEntry[];
  streamText: string;
  thinkingTail: string;
  telemetry: PipelineTelemetry;
  showDevConsole: boolean;
  showManualFields: boolean;
  manualAuthor: string;
  manualTitle: string;
  manualSource: string;
  manualSourceType: string;
  manualNoteType: string;
  manualTopics: string;
  manualImportance: string;
}

interface CapturePageProps {
  user: UserInfo;
  onNoteSaved: () => void;
  onUserUpdated?: (name: string) => void;
}

export function CapturePage({ user, onNoteSaved, onUserUpdated }: CapturePageProps) {
  const draftKey = `qa1226_draft_${user.id}`;
  const sessionKey = `qa1226_capture_session_${user.id}`;
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const retryTimerRef = useRef<number | null>(null);
  const pollTimerRef = useRef<number | null>(null);
  const esRef = useRef<EventSource | null>(null);
  const runStartMsRef = useRef<number | null>(null);
  const traceScrollRef = useRef<HTMLDivElement | null>(null);
  const streamScrollRef = useRef<HTMLPreElement | null>(null);
  const textRef = useRef<string>('');

  const readSessionState = (): Partial<CaptureSessionState> => {
    try {
      const raw = window.sessionStorage.getItem(sessionKey);
      return raw ? (JSON.parse(raw) as Partial<CaptureSessionState>) : {};
    } catch {
      return {};
    }
  };

  const initialSession = readSessionState();

  const [text, setText] = useState<string>(() => {
    try {
      return window.localStorage.getItem(draftKey) || '';
    } catch {
      return '';
    }
  });
  textRef.current = text;

  const [facets, setFacets] = useState<NoteFacets>({
    titles: [],
    authors: [],
    sources: [],
    source_types: [],
    topics: [],
  });

  const [showManualFields, setShowManualFields] = useState<boolean>(
    Boolean(initialSession.showManualFields),
  );
  const [manualAuthor, setManualAuthor] = useState<string>(initialSession.manualAuthor || '');
  const [manualTitle, setManualTitle] = useState<string>(initialSession.manualTitle || '');
  const [manualSource, setManualSource] = useState<string>(initialSession.manualSource || '');
  const [manualSourceType, setManualSourceType] = useState<string>(
    initialSession.manualSourceType || '',
  );
  const [manualNoteType, setManualNoteType] = useState<string>(initialSession.manualNoteType || '');
  const [manualTopics, setManualTopics] = useState<string>(initialSession.manualTopics || '');
  const [manualImportance, setManualImportance] = useState<string>(
    initialSession.manualImportance || '',
  );

  const [ignoreAutoAuthor, setIgnoreAutoAuthor] = useState(false);
  const [quickName, setQuickName] = useState('');
  const [savingQuickName, setSavingQuickName] = useState(false);
  const [quickNameFeedback, setQuickNameFeedback] = useState<string | null>(null);

  const [saving, setSaving] = useState(false);
  const [processing, setProcessing] = useState<boolean>(Boolean(initialSession.processing));
  const [retryStatus, setRetryStatus] = useState<string | null>(null);
  const [pipelineVisible, setPipelineVisible] = useState<boolean>(
    Boolean(initialSession.pipelineVisible),
  );
  const [stageStates, setStageStates] = useState<Record<string, StageItemState>>(
    () => initialSession.stageStates || makeInitialStages(),
  );
  const [consoleLogs, setConsoleLogs] = useState<ConsoleTraceEntry[]>(
    () => initialSession.consoleLogs || [],
  );
  const [streamText, setStreamText] = useState<string>(initialSession.streamText || '');
  const [thinkingTail, setThinkingTail] = useState<string>(initialSession.thinkingTail || '');
  const [telemetry, setTelemetry] = useState<PipelineTelemetry>(
    () => initialSession.telemetry || DEFAULT_TELEMETRY,
  );
  const [showDevConsole, setShowDevConsole] = useState<boolean>(
    initialSession.showDevConsole ?? true,
  );
  const [liveStopwatchMs, setLiveStopwatchMs] = useState<number>(0);
  const [sessionNotes, setSessionNotes] = useState<Note[]>(() => initialSession.sessionNotes || []);
  const [activeNoteId, setActiveNoteId] = useState<string | null>(
    initialSession.activeNoteId || null,
  );
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);

  const firstPersonDetected = useMemo(() => detectFirstPersonSignal(text), [text]);
  const ownerName = (user.name || '').trim();
  const autoSelfAuthor =
    !manualAuthor.trim() && !ignoreAutoAuthor && firstPersonDetected && ownerName
      ? ownerName
      : undefined;

  useEffect(() => {
    try {
      const payload: CaptureSessionState = {
        sessionNotes,
        activeNoteId,
        pipelineVisible,
        processing,
        stageStates,
        consoleLogs,
        streamText,
        thinkingTail,
        telemetry,
        showDevConsole,
        showManualFields,
        manualAuthor,
        manualTitle,
        manualSource,
        manualSourceType,
        manualNoteType,
        manualTopics,
        manualImportance,
      };
      window.sessionStorage.setItem(sessionKey, JSON.stringify(payload));
    } catch {
      // ignore storage failure
    }
  }, [
    sessionKey,
    sessionNotes,
    activeNoteId,
    pipelineVisible,
    processing,
    stageStates,
    consoleLogs,
    streamText,
    thinkingTail,
    telemetry,
    showDevConsole,
    showManualFields,
    manualAuthor,
    manualTitle,
    manualSource,
    manualSourceType,
    manualNoteType,
    manualTopics,
    manualImportance,
  ]);

  const upsertSessionNote = useCallback((note: Note) => {
    setSessionNotes((prev) => {
      const exists = prev.some((item) => item.id === note.id);
      if (!exists) return [note, ...prev];
      return prev.map((item) => (item.id === note.id ? note : item));
    });
  }, []);

  const loadFacets = useCallback(() => {
    void api
      .getNoteFacets()
      .then(setFacets)
      .catch(() => {});
  }, []);

  const finishWithNote = useCallback(
    (note: Note) => {
      upsertSessionNote(note);
      if (note.enrichment_status === 'completed') {
        setStageStates(makeCompletedStages(note));
        setProcessing(false);
        runStartMsRef.current = null;
        if (pollTimerRef.current) {
          window.clearInterval(pollTimerRef.current);
          pollTimerRef.current = null;
        }
        loadFacets();
        onNoteSaved();
      }
    },
    [loadFacets, onNoteSaved, upsertSessionNote],
  );

  useEffect(() => {
    textareaRef.current?.focus();
    loadFacets();

    if (sessionNotes.length > 0) {
      void Promise.all(
        sessionNotes.map((sn) =>
          api
            .getNote(sn.id)
            .then((r) => (r.note.deleted_at ? null : r.note))
            .catch(() => sn),
        ),
      ).then((refreshed) => {
        const activeList = refreshed.filter((x): x is Note => x !== null);
        setSessionNotes(activeList);
        if (activeNoteId) {
          const active = activeList.find((x) => x.id === activeNoteId);
          if (active && active.enrichment_status === 'completed') {
            setStageStates(makeCompletedStages(active));
            setProcessing(false);
          }
        }
      });
    }

    return () => {
      if (retryTimerRef.current) window.clearTimeout(retryTimerRef.current);
      if (pollTimerRef.current) window.clearInterval(pollTimerRef.current);
      if (esRef.current) esRef.current.close();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!processing) return;
    if (!runStartMsRef.current) {
      runStartMsRef.current = Date.now() - (telemetry.elapsedMs || 0);
    }
    const id = window.setInterval(() => {
      if (runStartMsRef.current) {
        setLiveStopwatchMs(Date.now() - runStartMsRef.current);
      }
    }, 100);
    return () => window.clearInterval(id);
  }, [processing, telemetry.elapsedMs]);

  useEffect(() => {
    if (traceScrollRef.current) {
      traceScrollRef.current.scrollTop = traceScrollRef.current.scrollHeight;
    }
  }, [consoleLogs]);

  useEffect(() => {
    if (streamScrollRef.current) {
      streamScrollRef.current.scrollTop = streamScrollRef.current.scrollHeight;
    }
  }, [streamText, thinkingTail]);

  useEffect(() => {
    if (!processing || !activeNoteId) return;
    const idToPoll = activeNoteId;
    const timer = window.setInterval(() => {
      void api
        .getNote(idToPoll)
        .then((res) => {
          if (res.note.enrichment_status === 'completed') {
            esRef.current?.close();
            finishWithNote(res.note);
          } else if (res.note.enrichment_status === 'pending' && res.note.enrichment_error) {
            esRef.current?.close();
            upsertSessionNote(res.note);
            setProcessing(false);
            setStageStates((prev) => ({
              ...prev,
              Stored: {
                status: 'pending',
                detail: 'Raw note safely stored; AI extraction queued for automatic retry.',
              },
            }));
          }
        })
        .catch(() => {});
    }, 1500);
    pollTimerRef.current = timer;
    return () => {
      window.clearInterval(timer);
      pollTimerRef.current = null;
    };
  }, [processing, activeNoteId, finishWithNote, upsertSessionNote]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== '/') return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) {
        return;
      }
      e.preventDefault();
      textareaRef.current?.focus();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const updateDraft = (next: string) => {
    setText(next);
    textRef.current = next;
    if (!next.trim()) {
      setIgnoreAutoAuthor(false);
    }
    if (retryTimerRef.current) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    try {
      if (next) {
        window.localStorage.setItem(draftKey, next);
      } else {
        window.localStorage.removeItem(draftKey);
      }
    } catch {
      // Ignore storage errors
    }
  };

  const resetManualFields = () => {
    setManualAuthor('');
    setManualTitle('');
    setManualSource('');
    setManualSourceType('');
    setManualNoteType('');
    setManualTopics('');
    setManualImportance('');
    setIgnoreAutoAuthor(false);
  };

  const buildManualDetails = (payloadText: string): ManualCaptureDetails | undefined => {
    const out: ManualCaptureDetails = {};
    if (manualTitle.trim()) out.title = manualTitle.trim();
    const resolvedAuthor =
      manualAuthor.trim() ||
      (!ignoreAutoAuthor && ownerName && detectFirstPersonSignal(payloadText) ? ownerName : '');
    if (resolvedAuthor) out.author_or_speaker = resolvedAuthor;
    if (manualSource.trim()) out.source_title = manualSource.trim();
    if (manualSourceType.trim()) out.source_type = manualSourceType.trim();
    if (manualNoteType.trim()) out.note_type = manualNoteType.trim();
    const parsedTopics = manualTopics
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 5);
    if (parsedTopics.length > 0) out.topics = parsedTopics;
    if (manualImportance) out.importance = Number(manualImportance);
    return Object.keys(out).length > 0 ? out : undefined;
  };

  const handleSaveQuickName = async () => {
    const cleaned = quickName.trim();
    if (!cleaned) return;
    setSavingQuickName(true);
    setQuickNameFeedback(null);
    try {
      const profile = await api.getProfile();
      await api.updateProfile({
        name: cleaned,
        about_me: profile.about_me || '',
        social_links: profile.social_links || [],
      });
      onUserUpdated?.(cleaned);
      setQuickName('');
      setQuickNameFeedback(`Saved! Notes with "I / my" now auto-tag as ${cleaned}.`);
    } catch (err) {
      setQuickNameFeedback(err instanceof ApiError ? err.message : 'Could not save name.');
    } finally {
      setSavingQuickName(false);
    }
  };

  const subscribeToProgress = useCallback(
    (initialNote: Note) => {
      esRef.current?.close();
      upsertSessionNote(initialNote);
      setActiveNoteId(initialNote.id);
      setPipelineVisible(true);
      setProcessing(true);
      runStartMsRef.current = Date.now();
      setLiveStopwatchMs(0);

      const init = makeInitialStages();
      init.Saving = {
        status: 'completed',
        detail: `Raw note committed (${initialNote.raw_text.length.toLocaleString()} chars).`,
      };
      init.Embedding = {
        status: 'in_progress',
        detail: 'Connecting to local RAG processing pipeline...',
      };
      setStageStates(init);
      setStreamText('');
      setThinkingTail('');
      setTelemetry({ ...DEFAULT_TELEMETRY, phase: 'init' });
      setConsoleLogs([
        {
          offset: '+0.00s',
          line: `[postgres] COMMIT note id=${initialNote.id.slice(0, 8)} sha256=${initialNote.raw_checksum.slice(0, 12)}... (${initialNote.raw_text.length} chars)`,
          level: 'ok',
        },
        {
          offset: '+0.01s',
          line: `[sse] Subscribing to /api/notes/${initialNote.id.slice(0, 8)}.../stream`,
          level: 'info',
        },
      ]);

      const appendTrace = (offsetMs: number, line: string, level: 'info' | 'ok' | 'warn' = 'info') => {
        const offset = `+${(Math.max(0, offsetMs) / 1000).toFixed(2)}s`;
        setConsoleLogs((prev) => {
          if (prev.some((entry) => entry.line === line)) return prev;
          return [...prev.slice(-40), { offset, line, level }];
        });
      };

      try {
        const es = new EventSource(`/api/notes/${initialNote.id}/stream?start=1`, {
          withCredentials: true,
        });
        esRef.current = es;
        es.addEventListener('progress', (event) => {
          try {
            const rawParsed = JSON.parse((event as MessageEvent).data);
            const data = typeof rawParsed === 'string' ? JSON.parse(rawParsed) : rawParsed;
            const stage = data.stage as string | undefined;
            const status = (data.status || 'in_progress') as StageStatus;
            const detail = data.detail as string | undefined;
            const evMs =
              typeof data.elapsed_ms === 'number'
                ? data.elapsed_ms
                : runStartMsRef.current
                  ? Date.now() - runStartMsRef.current
                  : 0;

            if (stage) {
              setStageStates((prev) => ({
                ...prev,
                [stage]: {
                  status,
                  detail: detail || prev[stage]?.detail || '',
                },
              }));
            }

            if (typeof data.trace_line === 'string' && data.trace_line) {
              const lvl =
                status === 'failed' || status === 'pending'
                  ? 'warn'
                  : status === 'completed'
                    ? 'ok'
                    : 'info';
              appendTrace(evMs, data.trace_line, lvl);
            }

            if (typeof data.stream_text === 'string' && data.stream_text) {
              setStreamText(data.stream_text);
            }
            if (typeof data.thinking_tail === 'string' && data.thinking_tail) {
              setThinkingTail(data.thinking_tail);
            }

            setTelemetry((prev) => ({
              provider: (data.provider as string) || prev.provider,
              model: (data.model as string) || prev.model,
              embedModel: (data.embed_model as string) || prev.embedModel,
              tokens: typeof data.tokens === 'number' ? data.tokens : prev.tokens,
              tokPerSec: typeof data.tokens_per_sec === 'number' ? data.tokens_per_sec : prev.tokPerSec,
              elapsedMs:
                typeof data.total_ms === 'number'
                  ? data.total_ms
                  : evMs > prev.elapsedMs
                    ? evMs
                    : prev.elapsedMs,
              phase: (data.phase as string) || prev.phase,
            }));

            if (data.note) {
              upsertSessionNote(data.note);
            }
            if (stage === 'Stored') {
              es.close();
              setProcessing(false);
              if (typeof data.total_ms === 'number') {
                setLiveStopwatchMs(data.total_ms);
              }
              runStartMsRef.current = null;
              if (data.note && data.note.enrichment_status === 'completed') {
                setStageStates((prev) => ({
                  ...makeCompletedStages(data.note),
                  ...prev,
                  Stored: {
                    status: 'completed',
                    detail: detail || 'All embeddings, extracted details, and graph links stored.',
                  },
                }));
              }
              loadFacets();
              onNoteSaved();
            }
          } catch {
            // ignore parse hiccup
          }
        });
        es.onerror = () => {
          es.close();
          void api
            .getNote(initialNote.id)
            .then((res) => {
              if (res.note.enrichment_status === 'completed') {
                finishWithNote(res.note);
              }
            })
            .catch(() => {});
        };
      } catch {
        setProcessing(false);
        onNoteSaved();
      }
    },
    [finishWithNote, loadFacets, onNoteSaved, upsertSessionNote],
  );

  const attemptSave = useCallback(
    async (payloadText: string, retryDelayMs = 2000) => {
      if (!payloadText.trim()) return;
      if (retryTimerRef.current) {
        window.clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
      setSaving(true);
      setRetryStatus(null);

      try {
        const manualDetails = buildManualDetails(payloadText);
        const res = await api.captureNote(payloadText, {
          manual_details: manualDetails,
          defer_enrichment: true,
        });
        try {
          window.localStorage.removeItem(draftKey);
        } catch {
          // ignore
        }
        setText('');
        textRef.current = '';
        resetManualFields();
        setSaving(false);
        setRetryStatus(null);
        subscribeToProgress(res.note);
        onNoteSaved();
      } catch {
        setSaving(false);
        setRetryStatus('Not saved yet - retrying');
        const nextDelay = Math.min(30000, retryDelayMs * 2);
        retryTimerRef.current = window.setTimeout(() => {
          void attemptSave(textRef.current || payloadText, nextDelay);
        }, retryDelayMs);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      draftKey,
      manualAuthor,
      manualTitle,
      manualSource,
      manualSourceType,
      manualNoteType,
      manualTopics,
      manualImportance,
      ignoreAutoAuthor,
      ownerName,
      onNoteSaved,
      subscribeToProgress,
    ],
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!text.trim() || saving) return;
    void attemptSave(text);
  };

  const handleRetryEnrichment = async (note: Note) => {
    await api.retryEnrichment(note.id);
    subscribeToProgress(note);
  };

  const clearSessionDisplay = () => {
    setSessionNotes([]);
    setPipelineVisible(false);
    setActiveNoteId(null);
    setProcessing(false);
    runStartMsRef.current = null;
    setLiveStopwatchMs(0);
    setStageStates(makeInitialStages());
    setConsoleLogs([]);
    setStreamText('');
    setThinkingTail('');
    setTelemetry(DEFAULT_TELEMETRY);
  };

  const completedCount = STAGES.filter((s) => stageStates[s]?.status === 'completed').length;
  const progressPct = Math.round((completedCount / STAGES.length) * 100);
  const effectiveElapsedMs = processing ? Math.max(liveStopwatchMs, telemetry.elapsedMs) : telemetry.elapsedMs;
  const elapsedSecondsLabel = `${(effectiveElapsedMs / 1000).toFixed(1)}s`;

  const fieldClass =
    'h-9 w-full rounded-xl border border-[#A6E3E9] bg-white px-3 text-sm text-[#0F3D40] focus:border-[#FF2E63] focus:outline-none dark:border-[#1E535A] dark:bg-[#081F23] dark:text-[#E3FDFD]';

  return (
    <div className="mx-auto max-w-6xl space-y-8">
      <div
        className={`grid grid-cols-1 gap-6 items-start ${
          pipelineVisible ? 'lg:grid-cols-12' : 'max-w-4xl mx-auto'
        }`}
      >
        <section
          className={`surface-card rounded-3xl border border-[#A6E3E9] dark:border-[#1D4F56] p-6 sm:p-7 shadow-[0_14px_34px_-16px_rgba(15,61,64,0.18)] ${
            pipelineVisible ? 'lg:col-span-7' : ''
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#A6E3E9]/60 dark:border-[#1B4B52]">
            <div className="flex items-center gap-2.5">
              <span className="inline-flex h-7 w-7 items-center justify-center rounded-xl bg-[#FF2E63]/12 text-[#FF2E63]">
                <Sparkles className="h-4 w-4" />
              </span>
              <h1 className="text-lg font-extrabold tracking-tight text-[#0F3D40] dark:text-[#E3FDFD]">
                Capture a memory
              </h1>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-medium text-[#0F3D40]/70 dark:text-[#A6E3E9]/70">
              <span className="inline-flex items-center gap-1">
                <kbd className="rounded-md bg-[#E3FDFD] px-1.5 py-0.5 font-mono font-semibold border border-[#A6E3E9] text-[#0F3D40] dark:bg-[#0D2B30] dark:border-[#1E535A] dark:text-[#E3FDFD]">
                  /
                </kbd>
                focus
              </span>
              <span aria-hidden="true">·</span>
              <span className="inline-flex items-center gap-1">
                <kbd className="rounded-md bg-[#E3FDFD] px-1.5 py-0.5 font-mono font-semibold border border-[#A6E3E9] text-[#0F3D40] dark:bg-[#0D2B30] dark:border-[#1E535A] dark:text-[#E3FDFD]">
                  Enter
                </kbd>
                newline
              </span>
              <span aria-hidden="true">·</span>
              <span>Click Save memory</span>
            </div>
          </div>

          <form onSubmit={handleSubmit} className="mt-4 space-y-4">
            <textarea
              ref={textareaRef}
              aria-label="Write a thought, quote, or note"
              value={text}
              maxLength={10000}
              rows={6}
              onChange={(e) => updateDraft(e.target.value)}
              placeholder="Write a thought, quote, podcast insight, or idea (notes with I / i / my auto-tag as you, or fill optional details below)..."
              className="w-full resize-y rounded-2xl border border-[#A6E3E9] bg-white p-4 text-[15px] leading-relaxed text-[#0F3D40] placeholder:text-[#0F3D40]/45 focus:border-[#FF2E63] focus:outline-none focus:ring-4 focus:ring-[#FF2E63]/10 shadow-2xs transition dark:border-[#1E535A] dark:bg-[#081F23] dark:text-[#E3FDFD] dark:placeholder:text-[#A6E3E9]/45"
            />

            {autoSelfAuthor && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[#FF2E63]/30 bg-[#FF2E63]/5 dark:bg-[#FF2E63]/12 px-3.5 py-2 text-xs">
                <span className="inline-flex items-center gap-1.5 font-semibold text-[#0F3D40] dark:text-[#E3FDFD]">
                  <UserCheck className="h-3.5 w-3.5 text-[#FF2E63]" />
                  First-person (&ldquo;I / my&rdquo;) detected — auto-tagging author as{' '}
                  <strong className="text-[#FF2E63]">{autoSelfAuthor}</strong>
                </span>
                <button
                  type="button"
                  onClick={() => setIgnoreAutoAuthor(true)}
                  className="inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[11px] font-bold text-[#0F3D40]/75 hover:bg-white dark:text-[#A6E3E9] dark:hover:bg-[#143D44] transition"
                >
                  <X className="h-3 w-3" /> Ignore
                </button>
              </div>
            )}

            {firstPersonDetected && !ownerName && !manualAuthor.trim() && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[#FF2E63]/35 bg-[#CBF1F5]/55 dark:bg-[#0D2B30] px-3.5 py-2.5 text-xs">
                <span className="font-semibold text-[#0F3D40] dark:text-[#E3FDFD]">
                  Detected &ldquo;I / my&rdquo; — set your name once so personal thoughts auto-tag as you:
                </span>
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={quickName}
                    onChange={(e) => setQuickName(e.target.value)}
                    placeholder="Your name"
                    className="h-8 rounded-xl border border-[#A6E3E9] bg-white px-2.5 text-xs text-[#0F3D40] focus:border-[#FF2E63] focus:outline-none dark:border-[#1E535A] dark:bg-[#081F23] dark:text-[#E3FDFD]"
                  />
                  <button
                    type="button"
                    disabled={savingQuickName || !quickName.trim()}
                    onClick={() => void handleSaveQuickName()}
                    className="h-8 rounded-xl bg-[#FF2E63] px-3 text-xs font-bold text-white hover:bg-[#e02454] disabled:opacity-50 transition"
                  >
                    {savingQuickName ? 'Saving...' : 'Save name'}
                  </button>
                </div>
              </div>
            )}

            {quickNameFeedback && (
              <p className="text-xs font-semibold text-[#0F3D40] dark:text-[#E3FDFD] px-1">{quickNameFeedback}</p>
            )}

            {showManualFields && (
              <div className="rounded-2xl border border-[#A6E3E9] bg-[#CBF1F5]/45 dark:border-[#1B4B52] dark:bg-[#0D2B30]/75 p-4 space-y-3">
                <p className="text-xs text-[#0F3D40]/80 dark:text-[#A6E3E9]/80">
                  Optional: fill details if the author, source, or title isn&apos;t inside your note. Existing registered names appear in the suggestions below.
                </p>

                <datalist id="cap-authors-list">
                  {facets.authors.map((a) => (
                    <option key={a} value={a} />
                  ))}
                </datalist>
                <datalist id="cap-titles-list">
                  {facets.titles.map((t) => (
                    <option key={t} value={t} />
                  ))}
                </datalist>
                <datalist id="cap-sources-list">
                  {facets.sources.map((s) => (
                    <option key={s} value={s} />
                  ))}
                </datalist>
                <datalist id="cap-source-types-list">
                  {['book', 'podcast', 'video', 'article', 'conversation', ...facets.source_types].map(
                    (st) => (
                      <option key={st} value={st} />
                    ),
                  )}
                </datalist>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="block text-xs font-bold mb-1" htmlFor="manual-author">
                      Author / Speaker
                    </label>
                    <input
                      id="manual-author"
                      list="cap-authors-list"
                      value={manualAuthor}
                      onChange={(e) => setManualAuthor(e.target.value)}
                      placeholder="Pick registered author or type new"
                      className={fieldClass}
                    />
                    {facets.authors.length > 0 && (
                      <select
                        aria-label="Select existing author"
                        value=""
                        onChange={(e) => {
                          if (e.target.value) setManualAuthor(e.target.value);
                        }}
                        className="mt-1.5 h-8 w-full rounded-lg border border-[#A6E3E9] bg-[#E3FDFD] px-2.5 text-xs font-medium dark:border-[#1E535A] dark:bg-[#0C262B] dark:text-[#E3FDFD]"
                      >
                        <option value="">Choose registered author...</option>
                        {facets.authors.map((a) => (
                          <option key={a} value={a}>
                            {a}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>

                  <div>
                    <label className="block text-xs font-bold mb-1" htmlFor="manual-title">
                      Title
                    </label>
                    <input
                      id="manual-title"
                      list="cap-titles-list"
                      value={manualTitle}
                      onChange={(e) => setManualTitle(e.target.value)}
                      placeholder="Optional custom title"
                      className={fieldClass}
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-bold mb-1" htmlFor="manual-source">
                      Source title
                    </label>
                    <input
                      id="manual-source"
                      list="cap-sources-list"
                      value={manualSource}
                      onChange={(e) => setManualSource(e.target.value)}
                      placeholder="Book, podcast, talk, or URL"
                      className={fieldClass}
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-xs font-bold mb-1" htmlFor="manual-source-type">
                        Source type
                      </label>
                      <input
                        id="manual-source-type"
                        list="cap-source-types-list"
                        value={manualSourceType}
                        onChange={(e) => setManualSourceType(e.target.value)}
                        placeholder="book, podcast..."
                        className={fieldClass}
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold mb-1" htmlFor="manual-note-type">
                        Note type
                      </label>
                      <select
                        id="manual-note-type"
                        value={manualNoteType}
                        onChange={(e) => setManualNoteType(e.target.value)}
                        className={fieldClass}
                      >
                        <option value="">Auto-detect</option>
                        <option value="thought">thought</option>
                        <option value="quote">quote</option>
                        <option value="podcast-note">podcast-note</option>
                        <option value="video-note">video-note</option>
                        <option value="idea">idea</option>
                        <option value="other">other</option>
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-bold mb-1" htmlFor="manual-topics">
                      Topics (comma separated)
                    </label>
                    <input
                      id="manual-topics"
                      value={manualTopics}
                      onChange={(e) => setManualTopics(e.target.value)}
                      placeholder="e.g. systems, habits"
                      className={fieldClass}
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-bold mb-1" htmlFor="manual-importance">
                      Importance
                    </label>
                    <select
                      id="manual-importance"
                      value={manualImportance}
                      onChange={(e) => setManualImportance(e.target.value)}
                      className={fieldClass}
                    >
                      <option value="">Auto-score (1-5)</option>
                      {[1, 2, 3, 4, 5].map((n) => (
                        <option key={n} value={n}>
                          {n} / 5
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowManualFields((v) => !v)}
                  className={`inline-flex h-10 items-center gap-1.5 rounded-xl border px-3.5 text-xs font-bold transition ${
                    showManualFields
                      ? 'border-[#FF2E63]/50 bg-[#FF2E63]/10 text-[#0F3D40] dark:text-[#E3FDFD]'
                      : 'border-[#A6E3E9] bg-[#E3FDFD] text-[#0F3D40] hover:border-[#FF2E63]/40 hover:bg-[#CBF1F5] dark:border-[#1E535A] dark:bg-[#0D2B30] dark:text-[#E3FDFD] dark:hover:bg-[#143D44]'
                  }`}
                >
                  <SlidersHorizontal className="h-3.5 w-3.5 text-[#FF2E63]" />
                  {showManualFields ? 'Hide manual details' : '+ Add details manually (optional)'}
                </button>
                {retryStatus && (
                  <span
                    role="status"
                    className="rounded-full bg-[#FF2E63]/10 border border-[#FF2E63]/40 px-3 py-1 text-xs font-bold text-[#FF2E63]"
                  >
                    {retryStatus}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-3 ml-auto">
                <span className="text-xs font-semibold tabular-nums text-[#0F3D40]/60 dark:text-[#A6E3E9]/65">
                  {text.length.toLocaleString()} / 10,000
                </span>
                <button
                  type="submit"
                  disabled={!text.trim() || saving}
                  className={`inline-flex h-10 items-center gap-2 rounded-xl px-5 text-sm font-bold transition ${
                    !text.trim() || saving
                      ? 'bg-[#A6E3E9]/70 text-[#0F3D40]/45 dark:bg-[#143D44] dark:text-[#A6E3E9]/40 cursor-not-allowed'
                      : 'bg-[#FF2E63] text-white shadow-[0_6px_18px_-4px_rgba(255,46,99,0.55)] hover:bg-[#e02454]'
                  }`}
                >
                  <Send className="h-4 w-4" />
                  <span>{saving ? 'Saving...' : 'Save memory'}</span>
                </button>
              </div>
            </div>
          </form>
        </section>

        {pipelineVisible && (
          <aside
            data-testid="rag-pipeline"
            aria-live="polite"
            className="surface-card lg:col-span-5 rounded-3xl border border-[#A6E3E9] dark:border-[#1D4F56] p-5 sm:p-6 shadow-[0_14px_34px_-16px_rgba(15,61,64,0.18)] space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#A6E3E9]/60 dark:border-[#1B4B52]">
              <div className="flex items-center gap-2 min-w-0">
                <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-[#FF2E63]/12 text-[#FF2E63]">
                  <Cpu className={`h-3.5 w-3.5 ${processing ? 'animate-pulse' : ''}`} />
                </span>
                <div className="min-w-0">
                  <div className="text-sm font-extrabold text-[#0F3D40] dark:text-[#E3FDFD] truncate">
                    {processing
                      ? 'Local RAG pipeline running...'
                      : stageStates.Stored?.status === 'pending'
                        ? 'RAG pipeline paused (retry queued)'
                        : 'RAG pipeline complete'}
                  </div>
                  <div className="text-[10px] font-mono font-semibold text-[#0F3D40]/65 dark:text-[#71C9CE]/80 uppercase tracking-wider">
                    {telemetry.provider} · {telemetry.model}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="rounded-full border border-[#A6E3E9] bg-[#E3FDFD] px-2.5 py-0.5 text-[11px] font-mono font-bold text-[#0F3D40] tabular-nums dark:border-[#1E535A] dark:bg-[#081F23] dark:text-[#A6E3E9]">
                  {elapsedSecondsLabel}
                </span>
                <span
                  className={`rounded-full px-3 py-0.5 text-xs font-extrabold tabular-nums ${
                    progressPct === 100
                      ? 'bg-[#FF2E63] text-white shadow-xs'
                      : 'bg-[#FF2E63]/12 text-[#FF2E63] border border-[#FF2E63]/35'
                  }`}
                >
                  {progressPct}%
                </span>
              </div>
            </div>

            {/* Live Developer Telemetry Strip */}
            <div className="grid grid-cols-3 gap-2 text-[11px] font-mono">
              <div className="rounded-xl border border-[#A6E3E9]/80 bg-[#E3FDFD]/70 dark:border-[#1E535A] dark:bg-[#081F23]/80 px-2.5 py-1.5">
                <div className="text-[9px] uppercase tracking-wider text-[#0F3D40]/60 dark:text-[#71C9CE]/70">
                  Engine
                </div>
                <div className="font-bold text-[#0F3D40] dark:text-[#E3FDFD] truncate" title={telemetry.model}>
                  {telemetry.model}
                </div>
              </div>
              <div className="rounded-xl border border-[#A6E3E9]/80 bg-[#E3FDFD]/70 dark:border-[#1E535A] dark:bg-[#081F23]/80 px-2.5 py-1.5">
                <div className="text-[9px] uppercase tracking-wider text-[#0F3D40]/60 dark:text-[#71C9CE]/70">
                  Streamed
                </div>
                <div className="font-bold text-[#0F3D40] dark:text-[#E3FDFD] tabular-nums">
                  {telemetry.tokens} tok
                </div>
              </div>
              <div className="rounded-xl border border-[#A6E3E9]/80 bg-[#E3FDFD]/70 dark:border-[#1E535A] dark:bg-[#081F23]/80 px-2.5 py-1.5">
                <div className="text-[9px] uppercase tracking-wider text-[#0F3D40]/60 dark:text-[#71C9CE]/70">
                  Throughput
                </div>
                <div className="font-bold text-[#FF2E63] tabular-nums">
                  {telemetry.tokPerSec > 0 ? `${telemetry.tokPerSec.toFixed(1)} tok/s` : processing ? 'warming...' : '—'}
                </div>
              </div>
            </div>

            <div className="h-2 w-full overflow-hidden rounded-full bg-[#CBF1F5] dark:bg-[#081F23]">
              <div
                className="h-full rounded-full bg-gradient-to-r from-[#71C9CE] via-[#d94d78] to-[#FF2E63] transition-all duration-150"
                style={{ width: `${Math.max(12, progressPct)}%` }}
              />
            </div>

            <ol className="space-y-2">
              {STAGES.map((stage) => {
                const info = stageStates[stage] || { status: 'waiting', detail: '' };
                const isRunning = info.status === 'in_progress';
                const isDone = info.status === 'completed';
                const isPending = info.status === 'failed' || info.status === 'pending';

                return (
                  <li
                    key={stage}
                    className={`flex items-start justify-between gap-3 rounded-2xl border px-3.5 py-2.5 text-xs transition ${
                      isRunning
                        ? 'border-[#FF2E63]/60 bg-[#FF2E63]/5 dark:bg-[#FF2E63]/12 shadow-2xs'
                        : isDone
                          ? 'border-[#A6E3E9] bg-[#E3FDFD]/75 dark:border-[#1E535A] dark:bg-[#0D2B30]'
                          : 'border-[#A6E3E9]/50 bg-white/70 dark:border-[#1B4B52] dark:bg-[#081F23]/60 opacity-75'
                    }`}
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="font-bold text-[#0F3D40] dark:text-[#E3FDFD]">{stage}</div>
                      <div className="text-[11px] leading-snug text-[#0F3D40]/75 dark:text-[#A6E3E9]/75 break-words">
                        {info.detail}
                      </div>
                    </div>
                    <span
                      className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                        isDone
                          ? 'bg-[#FF2E63] text-white shadow-2xs'
                          : isRunning
                            ? 'border border-[#FF2E63]/50 bg-white text-[#FF2E63] dark:bg-[#143D44]'
                            : isPending
                              ? 'border border-[#FF2E63]/35 bg-[#FF2E63]/10 text-[#FF2E63]'
                              : 'bg-[#CBF1F5]/80 text-[#0F3D40]/65 dark:bg-[#143D44] dark:text-[#A6E3E9]/65'
                      }`}
                    >
                      {isDone ? (
                        <>
                          <CheckCircle2 className="h-3 w-3" /> Done
                        </>
                      ) : isRunning ? (
                        <>
                          <Loader2 className="h-3 w-3 animate-spin" /> Running
                        </>
                      ) : isPending ? (
                        <>
                          <Clock className="h-3 w-3" /> Pending
                        </>
                      ) : (
                        'Waiting'
                      )}
                    </span>
                  </li>
                );
              })}
            </ol>

            {/* Developer Terminal Trace & Live LLM Token Stream */}
            <div className="overflow-hidden rounded-2xl border border-[#1B4B52] bg-[#06161A] text-[#D7F5F8] shadow-inner">
              <div className="flex items-center justify-between gap-2 border-b border-[#163D44] bg-[#041013] px-3 py-2">
                <div className="flex items-center gap-2 text-[11px] font-mono font-bold text-[#A6E3E9]">
                  <span className="flex items-center gap-1">
                    <span className="h-2 w-2 rounded-full bg-[#FF2E63]" />
                    <span className="h-2 w-2 rounded-full bg-[#71C9CE]" />
                    <span className="h-2 w-2 rounded-full bg-[#3A8E96]" />
                  </span>
                  <Terminal className="h-3.5 w-3.5 text-[#FF2E63]" />
                  <span>Pipeline Inspector</span>
                  {processing && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-[#FF2E63]/20 px-2 py-0.5 text-[10px] text-[#FF7A9C]">
                      <Activity className="h-2.5 w-2.5 animate-pulse" /> LIVE
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setShowDevConsole((v) => !v)}
                  aria-label="Toggle developer inspector"
                  className="inline-flex items-center gap-1 text-[10px] font-mono font-semibold text-[#71C9CE] hover:text-white transition"
                >
                  {showDevConsole ? (
                    <>
                      Hide <ChevronUp className="h-3 w-3" />
                    </>
                  ) : (
                    <>
                      Show <ChevronDown className="h-3 w-3" />
                    </>
                  )}
                </button>
              </div>

              {showDevConsole && (
                <div data-testid="developer-console" className="divide-y divide-[#163D44] font-mono text-[11px]">
                  <div
                    ref={traceScrollRef}
                    className="max-h-36 overflow-y-auto px-3 py-2.5 space-y-1 leading-relaxed"
                  >
                    {consoleLogs.map((entry, i) => (
                      <div key={i} className="flex items-start gap-2 break-words">
                        <span className="shrink-0 text-[#5BA3AA] tabular-nums">{entry.offset}</span>
                        <span
                          className={
                            entry.level === 'warn'
                              ? 'text-[#FF85A5]'
                              : entry.level === 'ok'
                                ? 'text-[#7BE495]'
                                : 'text-[#CBEFF2]'
                          }
                        >
                          {entry.line}
                        </span>
                      </div>
                    ))}
                  </div>

                  {(streamText || thinkingTail || telemetry.phase === 'connect' || processing) && (
                    <div className="bg-[#041114] px-3 py-2.5 space-y-1.5">
                      <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-[#71C9CE]">
                        <span>{telemetry.model} structured JSON stream</span>
                        <span className="text-[#88C9D0]">
                          {streamText ? `${streamText.length} chars` : telemetry.phase === 'thinking' ? 'reasoning...' : 'awaiting tokens...'}
                        </span>
                      </div>
                      {thinkingTail && !streamText && (
                        <div className="rounded-lg border border-[#163D44] bg-[#071D22] px-2.5 py-1.5 text-[10px] text-[#7DAFB5] italic line-clamp-3">
                          {thinkingTail}
                        </div>
                      )}
                      <pre
                        ref={streamScrollRef}
                        className="max-h-36 overflow-y-auto whitespace-pre-wrap break-words text-[10.5px] leading-relaxed text-[#E3FDFD]"
                      >
                        {streamText || '// Waiting for first token from local Ollama runtime...'}
                        {processing && <span className="inline-block ml-0.5 text-[#FF2E63] animate-pulse">▍</span>}
                      </pre>
                    </div>
                  )}
                </div>
              )}
            </div>
          </aside>
        )}
      </div>

      {sessionNotes.length > 0 && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#A6E3E9]/70 dark:border-[#1B4B52] pb-3">
            <div className="flex items-center gap-2">
              <span className="h-2 w-2 rounded-full bg-[#FF2E63]" />
              <h2 className="text-sm font-extrabold uppercase tracking-wider text-[#0F3D40]/80 dark:text-[#CBEFF2]">
                Captured in this session ({sessionNotes.length})
              </h2>
            </div>
            <button
              type="button"
              onClick={clearSessionDisplay}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#A6E3E9] bg-white/85 px-3 py-1.5 text-xs font-bold text-[#0F3D40] hover:border-[#FF2E63]/50 hover:text-[#FF2E63] dark:border-[#1E535A] dark:bg-[#0D2B30] dark:text-[#E3FDFD] transition"
              title="Hides cards from Capture view only; all notes remain safely saved in Notes."
            >
              <X className="h-3.5 w-3.5" />
              Clear session view
            </button>
          </div>

          <div
            className={`grid grid-cols-1 gap-5 ${
              sessionNotes.length >= 2 ? 'lg:grid-cols-2 items-stretch' : ''
            }`}
          >
            {sessionNotes.map((note) => (
              <MemoryCard
                key={note.id}
                note={note}
                onEdit={(n) => setEditingNoteId(n.id)}
                onRetryEnrichment={(n) => void handleRetryEnrichment(n)}
              />
            ))}
          </div>
        </section>
      )}

      {editingNoteId && (
        <NoteEditorModal
          noteId={editingNoteId}
          initialTab="details"
          onClose={() => setEditingNoteId(null)}
          onUpdated={(updated) => {
            upsertSessionNote(updated);
            loadFacets();
            onNoteSaved();
          }}
        />
      )}
    </div>
  );
}
