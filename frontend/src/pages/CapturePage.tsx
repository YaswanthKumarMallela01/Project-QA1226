import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, Clock, Loader2, Send, SlidersHorizontal, Sparkles, X } from 'lucide-react';
import { api } from '../api';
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

const DEFAULT_STAGE_DETAILS: Record<(typeof STAGES)[number], string> = {
  Saving: 'Commit raw text & SHA-256 checksum to PostgreSQL',
  Embedding: 'Chunk text and compute vector embeddings',
  'Extracting details': 'Run Gemini structured extraction for author, source, title & topics',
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

interface CaptureSessionState {
  sessionNotes: Note[];
  activeNoteId: string | null;
  pipelineVisible: boolean;
  processing: boolean;
  stageStates: Record<string, StageItemState>;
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
}

export function CapturePage({ user, onNoteSaved }: CapturePageProps) {
  const draftKey = `qa1226_draft_${user.id}`;
  const sessionKey = `qa1226_capture_session_${user.id}`;
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const retryTimerRef = useRef<number | null>(null);
  const pollTimerRef = useRef<number | null>(null);
  const esRef = useRef<EventSource | null>(null);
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

  const [saving, setSaving] = useState(false);
  const [processing, setProcessing] = useState<boolean>(Boolean(initialSession.processing));
  const [retryStatus, setRetryStatus] = useState<string | null>(null);
  const [pipelineVisible, setPipelineVisible] = useState<boolean>(
    Boolean(initialSession.pipelineVisible),
  );
  const [stageStates, setStageStates] = useState<Record<string, StageItemState>>(
    () => initialSession.stageStates || makeInitialStages(),
  );
  const [sessionNotes, setSessionNotes] = useState<Note[]>(() => initialSession.sessionNotes || []);
  const [activeNoteId, setActiveNoteId] = useState<string | null>(
    initialSession.activeNoteId || null,
  );
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);

  // Mirror current-tab Capture session state into sessionStorage (persists across tab switches, clears when browser tab closes)
  useEffect(() => {
    try {
      const payload: CaptureSessionState = {
        sessionNotes,
        activeNoteId,
        pipelineVisible,
        processing,
        stageStates,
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

  // When returning to Capture tab during the same session, refresh cards (sync edits/trash) & resume polling if still processing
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

  // Fast safety poll while processing so UI never gets stuck if an SSE event is missed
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

  // Global "/" shortcut focuses the writing box when not typing in another field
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
      // Ignore storage quota or private browsing errors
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
  };

  const buildManualDetails = (): ManualCaptureDetails | undefined => {
    const out: ManualCaptureDetails = {};
    if (manualTitle.trim()) out.title = manualTitle.trim();
    if (manualAuthor.trim()) out.author_or_speaker = manualAuthor.trim();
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

  const subscribeToProgress = useCallback(
    (initialNote: Note) => {
      esRef.current?.close();
      upsertSessionNote(initialNote);
      setActiveNoteId(initialNote.id);
      setPipelineVisible(true);
      setProcessing(true);

      const init = makeInitialStages();
      init.Saving = {
        status: 'completed',
        detail: `Raw note committed (${initialNote.raw_text.length.toLocaleString()} chars).`,
      };
      init.Embedding = {
        status: 'in_progress',
        detail: 'Connecting to RAG processing pipeline...',
      };
      setStageStates(init);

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

            if (stage) {
              setStageStates((prev) => ({
                ...prev,
                [stage]: {
                  status,
                  detail: detail || prev[stage]?.detail || '',
                },
              }));
            }
            if (data.note) {
              upsertSessionNote(data.note);
            }
            if (stage === 'Stored') {
              es.close();
              setProcessing(false);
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
        const manualDetails = buildManualDetails();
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
    [draftKey, manualAuthor, manualTitle, manualSource, manualSourceType, manualNoteType, manualTopics, manualImportance, onNoteSaved, subscribeToProgress],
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
    setStageStates(makeInitialStages());
  };

  const completedCount = STAGES.filter((s) => stageStates[s]?.status === 'completed').length;
  const progressPct = Math.round((completedCount / STAGES.length) * 100);

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <section className="glass-panel rounded-3xl border border-[#A6E3E9] p-6 sm:p-8 shadow-[0_14px_34px_-16px_rgba(15,61,64,0.25)]">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <div className="flex items-center gap-2">
            <span className="h-2.5 w-2.5 rounded-full bg-[#FF2E63]" />
            <h1 className="text-xl font-extrabold tracking-tight text-[#0F3D40]">
              Capture a memory
            </h1>
          </div>
          <span className="text-xs text-[#0F3D40]/75">
            Press <kbd className="rounded bg-[#E3FDFD] px-1.5 py-0.5 border border-[#A6E3E9]">/</kbd> to focus ·{' '}
            <kbd className="rounded bg-[#E3FDFD] px-1.5 py-0.5 border border-[#A6E3E9]">Enter</kbd> for newline ·{' '}
            Click <strong>Save memory</strong> to capture
          </span>
        </div>

        <form onSubmit={handleSubmit}>
          <textarea
            ref={textareaRef}
            aria-label="Write a thought, quote, or note"
            value={text}
            maxLength={10000}
            rows={5}
            onChange={(e) => updateDraft(e.target.value)}
            placeholder="Write a thought, quote, podcast insight, or idea (you can mention the author & source inside your note, or fill optional details below)..."
            className="w-full resize-y rounded-2xl border border-[#A6E3E9] bg-[#E3FDFD] p-4 text-base leading-relaxed text-[#0F3D40] placeholder:text-[#0F3D40]/50 focus:border-[#FF2E63]/60 focus:outline-none focus:ring-2 focus:ring-[#FF2E63]/20 shadow-inner"
          />

          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setShowManualFields((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#A6E3E9] bg-[#E3FDFD] px-3.5 py-1.5 text-xs font-bold text-[#0F3D40] hover:border-[#FF2E63]/40 hover:bg-[#A6E3E9]/50 transition"
            >
              <SlidersHorizontal className="h-3.5 w-3.5 text-[#FF2E63]" />
              {showManualFields ? 'Hide manual details' : '+ Add details manually (optional)'}
            </button>
            <div className="flex items-center gap-3 text-xs text-[#0F3D40]/80 font-medium">
              <span>{text.length.toLocaleString()} / 10,000</span>
              {retryStatus && (
                <span
                  role="status"
                  className="rounded-full bg-[#FF2E63]/10 border border-[#FF2E63]/40 px-3 py-1 font-bold text-[#0F3D40]"
                >
                  {retryStatus}
                </span>
              )}
            </div>
          </div>

          {showManualFields && (
            <div className="mt-4 rounded-2xl border border-[#A6E3E9] bg-[#E3FDFD]/95 p-4 space-y-3">
              <p className="text-xs text-[#0F3D40]/80">
                Optional: use this if the author, source, or title isn&apos;t written inside your note text. Existing registered names appear as selectable suggestions.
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
                  <label className="block text-xs font-semibold mb-1" htmlFor="manual-author">
                    Author / Speaker
                  </label>
                  <input
                    id="manual-author"
                    list="cap-authors-list"
                    value={manualAuthor}
                    onChange={(e) => setManualAuthor(e.target.value)}
                    placeholder="Pick registered author or type new"
                    className="w-full rounded-xl border border-[#A6E3E9] bg-[#E3FDFD] px-3 py-2 text-sm"
                  />
                  {facets.authors.length > 0 && (
                    <select
                      aria-label="Select existing author"
                      value=""
                      onChange={(e) => {
                        if (e.target.value) setManualAuthor(e.target.value);
                      }}
                      className="mt-1 w-full rounded-lg border border-[#A6E3E9] bg-[#CBF1F5]/70 px-2.5 py-1 text-xs"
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
                  <label className="block text-xs font-semibold mb-1" htmlFor="manual-title">
                    Title
                  </label>
                  <input
                    id="manual-title"
                    list="cap-titles-list"
                    value={manualTitle}
                    onChange={(e) => setManualTitle(e.target.value)}
                    placeholder="Optional custom title"
                    className="w-full rounded-xl border border-[#A6E3E9] bg-[#E3FDFD] px-3 py-2 text-sm"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold mb-1" htmlFor="manual-source">
                    Source title
                  </label>
                  <input
                    id="manual-source"
                    list="cap-sources-list"
                    value={manualSource}
                    onChange={(e) => setManualSource(e.target.value)}
                    placeholder="Book, podcast, talk, or URL"
                    className="w-full rounded-xl border border-[#A6E3E9] bg-[#E3FDFD] px-3 py-2 text-sm"
                  />
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label
                      className="block text-xs font-semibold mb-1"
                      htmlFor="manual-source-type"
                    >
                      Source type
                    </label>
                    <input
                      id="manual-source-type"
                      list="cap-source-types-list"
                      value={manualSourceType}
                      onChange={(e) => setManualSourceType(e.target.value)}
                      placeholder="book, podcast..."
                      className="w-full rounded-xl border border-[#A6E3E9] bg-[#E3FDFD] px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold mb-1" htmlFor="manual-note-type">
                      Note type
                    </label>
                    <select
                      id="manual-note-type"
                      value={manualNoteType}
                      onChange={(e) => setManualNoteType(e.target.value)}
                      className="w-full rounded-xl border border-[#A6E3E9] bg-[#E3FDFD] px-3 py-2 text-sm"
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
                  <label className="block text-xs font-semibold mb-1" htmlFor="manual-topics">
                    Topics (comma separated)
                  </label>
                  <input
                    id="manual-topics"
                    value={manualTopics}
                    onChange={(e) => setManualTopics(e.target.value)}
                    placeholder="e.g. systems, habits"
                    className="w-full rounded-xl border border-[#A6E3E9] bg-[#E3FDFD] px-3 py-2 text-sm"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold mb-1" htmlFor="manual-importance">
                    Importance
                  </label>
                  <select
                    id="manual-importance"
                    value={manualImportance}
                    onChange={(e) => setManualImportance(e.target.value)}
                    className="w-full rounded-xl border border-[#A6E3E9] bg-[#E3FDFD] px-3 py-2 text-sm"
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

          <div className="mt-4 flex justify-end">
            <button
              type="submit"
              disabled={!text.trim() || saving}
              className="inline-flex items-center gap-2 rounded-2xl bg-[#FF2E63] px-6 py-2.5 text-sm font-bold text-white shadow-[0_6px_18px_-4px_rgba(255,46,99,0.5)] hover:bg-[#e02454] transition disabled:opacity-45 disabled:shadow-none"
            >
              <Send className="h-4 w-4" />
              <span>{saving ? 'Saving...' : 'Save memory'}</span>
            </button>
          </div>
        </form>

        {pipelineVisible && (
          <div
            data-testid="rag-pipeline"
            className="mt-5 rounded-2xl border border-[#A6E3E9] bg-[#E3FDFD] p-5 space-y-3 shadow-xs"
            aria-live="polite"
          >
            <div className="flex items-center justify-between text-xs font-bold">
              <span className="inline-flex items-center gap-2">
                <Sparkles className={`h-4 w-4 text-[#FF2E63] ${processing ? 'animate-spin' : ''}`} />
                {processing ? 'RAG pipeline running live...' : 'RAG pipeline complete'}
              </span>
              <span className="rounded-full bg-[#CBF1F5] border border-[#A6E3E9] px-2.5 py-0.5">
                {progressPct}%
              </span>
            </div>
            <div className="h-2.5 w-full overflow-hidden rounded-full bg-[#CBF1F5]">
              <div
                className="h-full rounded-full bg-gradient-to-r from-[#71C9CE] to-[#FF2E63] transition-all duration-300"
                style={{ width: `${Math.max(12, progressPct)}%` }}
              />
            </div>

            <ol className="space-y-2 pt-1">
              {STAGES.map((stage) => {
                const info = stageStates[stage] || { status: 'waiting', detail: '' };
                const isRunning = info.status === 'in_progress';
                const isDone = info.status === 'completed';
                const isPending = info.status === 'failed' || info.status === 'pending';

                return (
                  <li
                    key={stage}
                    className={`flex items-start justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-xs transition ${
                      isRunning
                        ? 'border-[#FF2E63]/50 bg-[#CBF1F5] shadow-xs'
                        : isDone
                          ? 'border-[#A6E3E9] bg-[#CBF1F5]/65'
                          : 'border-[#A6E3E9]/60 bg-[#E3FDFD]'
                    }`}
                  >
                    <div className="space-y-0.5">
                      <div className="font-bold text-[#0F3D40]">{stage}</div>
                      <div className="text-[#0F3D40]/80">{info.detail}</div>
                    </div>
                    <span
                      className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-0.5 font-bold ${
                        isDone
                          ? 'bg-[#71C9CE] text-[#0F3D40]'
                          : isRunning
                            ? 'bg-[#FF2E63] text-white'
                            : isPending
                              ? 'bg-[#FF2E63]/15 text-[#0F3D40] border border-[#FF2E63]/30'
                              : 'bg-[#CBF1F5] text-[#0F3D40]/70'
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
                          <Clock className="h-3 w-3 text-[#FF2E63]" /> Pending
                        </>
                      ) : (
                        'Waiting'
                      )}
                    </span>
                  </li>
                );
              })}
            </ol>
          </div>
        )}
      </section>

      {sessionNotes.length > 0 && (
        <section className="space-y-4">
          <div className="flex items-center justify-between px-1">
            <h2 className="text-sm font-extrabold uppercase tracking-wider text-[#0F3D40]/75">
              Captured in this session ({sessionNotes.length})
            </h2>
            <button
              type="button"
              onClick={clearSessionDisplay}
              className="inline-flex items-center gap-1 rounded-xl border border-[#A6E3E9] bg-[#CBF1F5] px-3 py-1 text-xs font-semibold hover:border-[#FF2E63]/40 transition"
              title="Hides cards from Capture view only; all notes remain safely saved in Notes."
            >
              <X className="h-3 w-3" />
              Clear session view
            </button>
          </div>

          {sessionNotes.map((note) => (
            <MemoryCard
              key={note.id}
              note={note}
              onEdit={(n) => setEditingNoteId(n.id)}
              onRetryEnrichment={(n) => void handleRetryEnrichment(n)}
            />
          ))}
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
