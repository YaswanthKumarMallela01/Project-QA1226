import { useCallback, useEffect, useRef, useState } from 'react';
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

interface CapturePageProps {
  user: UserInfo;
  onNoteSaved: () => void;
}

export function CapturePage({ user, onNoteSaved }: CapturePageProps) {
  const draftKey = `qa1226_draft_${user.id}`;
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const retryTimerRef = useRef<number | null>(null);
  const textRef = useRef<string>('');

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
  const [showManualFields, setShowManualFields] = useState(false);
  const [manualAuthor, setManualAuthor] = useState('');
  const [manualTitle, setManualTitle] = useState('');
  const [manualSource, setManualSource] = useState('');
  const [manualSourceType, setManualSourceType] = useState('');
  const [manualNoteType, setManualNoteType] = useState('');
  const [manualTopics, setManualTopics] = useState('');
  const [manualImportance, setManualImportance] = useState('');

  const [saving, setSaving] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [retryStatus, setRetryStatus] = useState<string | null>(null);
  const [pipelineVisible, setPipelineVisible] = useState(false);
  const [stageStates, setStageStates] = useState<Record<string, StageItemState>>(makeInitialStages);
  const [savedCard, setSavedCard] = useState<Note | null>(null);
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);

  const loadFacets = useCallback(() => {
    void api
      .getNoteFacets()
      .then(setFacets)
      .catch(() => {});
  }, []);

  useEffect(() => {
    textareaRef.current?.focus();
    loadFacets();
    return () => {
      if (retryTimerRef.current) {
        window.clearTimeout(retryTimerRef.current);
      }
    };
  }, [loadFacets]);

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
      setSavedCard(initialNote);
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
        es.addEventListener('progress', (event) => {
          try {
            const data = JSON.parse((event as MessageEvent).data);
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
              setSavedCard(data.note);
            }
            if (stage === 'Stored') {
              es.close();
              setProcessing(false);
              loadFacets();
              onNoteSaved();
            }
          } catch {
            // ignore parse hiccup
          }
        });
        es.onerror = () => {
          es.close();
          setProcessing(false);
          void api
            .getNote(initialNote.id)
            .then((res) => {
              setSavedCard(res.note);
              setStageStates((prev) => ({
                ...prev,
                Stored: {
                  status: res.note.enrichment_status === 'completed' ? 'completed' : 'pending',
                  detail:
                    res.note.enrichment_status === 'completed'
                      ? 'All derived metadata & embeddings stored.'
                      : 'Raw note safely stored; AI extraction queued for retry.',
                },
              }));
              loadFacets();
              onNoteSaved();
            })
            .catch(() => {});
        };
      } catch {
        setProcessing(false);
        onNoteSaved();
      }
    },
    [loadFacets, onNoteSaved],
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

  const completedCount = STAGES.filter((s) => stageStates[s]?.status === 'completed').length;
  const progressPct = Math.round((completedCount / STAGES.length) * 100);

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <section className="rounded-3xl border border-[#A6E3E9] bg-[#CBF1F5] p-6 sm:p-8 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <h1 className="text-xl font-bold text-[#0F3D40]">Capture a memory</h1>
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
            className="w-full resize-y rounded-2xl border border-[#A6E3E9] bg-[#E3FDFD] p-4 text-base leading-relaxed text-[#0F3D40] placeholder:text-[#0F3D40]/50 focus:border-[#71C9CE] focus:outline-none focus:ring-2 focus:ring-[#71C9CE]/40"
          />

          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setShowManualFields((v) => !v)}
              className="rounded-xl border border-[#A6E3E9] bg-[#E3FDFD] px-3.5 py-1.5 text-xs font-semibold text-[#0F3D40] hover:bg-[#A6E3E9]/60 transition"
            >
              {showManualFields ? 'Hide manual details' : '+ Add details manually (optional)'}
            </button>
            <div className="flex items-center gap-3 text-xs text-[#0F3D40]/80">
              <span>{text.length.toLocaleString()} / 10,000</span>
              {retryStatus && (
                <span role="status" className="rounded-full bg-[#E3FDFD] border border-[#A6E3E9] px-3 py-1 font-semibold">
                  {retryStatus}
                </span>
              )}
            </div>
          </div>

          {showManualFields && (
            <div className="mt-4 rounded-2xl border border-[#A6E3E9] bg-[#E3FDFD]/90 p-4 space-y-3">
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
                {['book', 'podcast', 'video', 'article', 'conversation', ...facets.source_types].map((st) => (
                  <option key={st} value={st} />
                ))}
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
                    <label className="block text-xs font-semibold mb-1" htmlFor="manual-source-type">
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
              className="rounded-xl bg-[#71C9CE] px-6 py-2.5 text-sm font-bold text-[#0F3D40] hover:bg-[#A6E3E9] transition disabled:opacity-50 shadow-xs"
            >
              {saving ? 'Saving...' : 'Save memory'}
            </button>
          </div>
        </form>

        {pipelineVisible && (
          <div
            data-testid="rag-pipeline"
            className="mt-5 rounded-2xl border border-[#A6E3E9] bg-[#E3FDFD] p-5 space-y-3"
            aria-live="polite"
          >
            <div className="flex items-center justify-between text-xs font-bold">
              <span>{processing ? 'RAG pipeline running live...' : 'RAG pipeline summary'}</span>
              <span>{progressPct}%</span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-[#CBF1F5]">
              <div
                className="h-full rounded-full bg-[#71C9CE] transition-all duration-300"
                style={{ width: `${Math.max(12, progressPct)}%` }}
              />
            </div>

            <ol className="space-y-2 pt-1">
              {STAGES.map((stage) => {
                const info = stageStates[stage] || { status: 'waiting', detail: '' };
                const badge =
                  info.status === 'completed'
                    ? '✓ Done'
                    : info.status === 'in_progress'
                      ? '● Running'
                      : info.status === 'failed' || info.status === 'pending'
                        ? '⏸ Pending'
                        : '○ Waiting';

                return (
                  <li
                    key={stage}
                    className={`flex items-start justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-xs transition ${
                      info.status === 'in_progress'
                        ? 'border-[#71C9CE] bg-[#CBF1F5] shadow-xs'
                        : info.status === 'completed'
                          ? 'border-[#A6E3E9] bg-[#CBF1F5]/60'
                          : 'border-[#A6E3E9]/60 bg-[#E3FDFD]'
                    }`}
                  >
                    <div className="space-y-0.5">
                      <div className="font-bold text-[#0F3D40]">{stage}</div>
                      <div className="text-[#0F3D40]/80">{info.detail}</div>
                    </div>
                    <span
                      className={`shrink-0 rounded-full px-2.5 py-0.5 font-semibold ${
                        info.status === 'completed'
                          ? 'bg-[#71C9CE] text-[#0F3D40]'
                          : info.status === 'in_progress'
                            ? 'bg-[#A6E3E9] text-[#0F3D40] animate-pulse'
                            : 'bg-[#CBF1F5] text-[#0F3D40]/75'
                      }`}
                    >
                      {badge}
                    </span>
                  </li>
                );
              })}
            </ol>
          </div>
        )}
      </section>

      {savedCard && (
        <MemoryCard
          note={savedCard}
          onEdit={(n) => setEditingNoteId(n.id)}
          onRetryEnrichment={(n) => void handleRetryEnrichment(n)}
        />
      )}

      {editingNoteId && (
        <NoteEditorModal
          noteId={editingNoteId}
          initialTab="details"
          onClose={() => setEditingNoteId(null)}
          onUpdated={(updated) => {
            setSavedCard(updated);
            loadFacets();
            onNoteSaved();
          }}
        />
      )}
    </div>
  );
}
