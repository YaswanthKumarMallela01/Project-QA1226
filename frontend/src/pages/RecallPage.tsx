import { useCallback, useEffect, useState } from 'react';
import {
  BookOpen,
  Clock,
  Edit3,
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
import type { Note, NoteFacets, RecallHistoryItem, RecallMatch, RecallResponse, UserInfo } from '../types';

type ScopeMode = 'all' | 'author' | 'note';

interface RecallTabViewState {
  query: string;
  scopeMode: ScopeMode;
  selectedAuthor: string;
  selectedNoteId: string;
  extraScopeType: string | null;
  extraScopeValue: string | null;
  allowGeneral: boolean;
  result: RecallResponse | null;
  activeHistoryId: string | null;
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

  // Keep active composer/viewer convenience in sessionStorage across tab switches
  useEffect(() => {
    try {
      const payload: RecallTabViewState = {
        query,
        scopeMode,
        selectedAuthor,
        selectedNoteId,
        extraScopeType,
        extraScopeValue,
        allowGeneral,
        result,
        activeHistoryId,
      };
      window.sessionStorage.setItem(sessionKey, JSON.stringify(payload));
    } catch {
      // ignore storage failure
    }
  }, [
    sessionKey,
    query,
    scopeMode,
    selectedAuthor,
    selectedNoteId,
    extraScopeType,
    extraScopeValue,
    allowGeneral,
    result,
    activeHistoryId,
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
      const res = await api.recall({
        query,
        allow_general_knowledge: allowGeneral,
        scope_type: reqScopeType,
        scope_value: reqScopeValue,
        scope_note_id: reqScopeNoteId,
        scope_label: buildScopeLabel(),
      });
      setResult(res);

      if (res.history_item) {
        setActiveHistoryId(res.history_item.id);
        setHistory((prev) => [res.history_item!, ...prev.filter((i) => i.id !== res.history_item!.id)]);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to search memories.');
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
      // reload synced list if failed
      void api.getRecallHistory().then((r) => setHistory(r.items || [])).catch(() => {});
    }
  };

  const renderMatchCard = (m: RecallMatch, idx: number) => {
    const isHigh = m.confidence === 'high';
    return (
      <article
        key={`${m.note_id}-${idx}`}
        className="animate-memory-card surface-card rounded-3xl border border-[#A6E3E9] dark:border-[#1D4F56] p-6 shadow-[0_10px_28px_-14px_rgba(15,61,64,0.18)] space-y-3.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`rounded-full px-3 py-0.5 text-[11px] font-bold uppercase tracking-wide ${
                isHigh
                  ? 'bg-[#FF2E63] text-white shadow-2xs'
                  : 'bg-[#71C9CE]/85 text-[#0F3D40] dark:bg-[#1E535A] dark:text-[#E3FDFD]'
              }`}
            >
              Confidence: {m.confidence}
            </span>
            <span className="rounded-full bg-[#CBF1F5] border border-[#A6E3E9] px-3 py-0.5 text-[11px] font-bold text-[#0F3D40] dark:bg-[#143D44] dark:border-[#225B63] dark:text-[#E3FDFD]">
              {m.note_type}
            </span>
            {m.title && (
              <span className="rounded-full bg-[#E3FDFD] border border-[#A6E3E9] px-3 py-0.5 text-[11px] font-bold text-[#0F3D40] dark:bg-[#081F23] dark:border-[#1E535A] dark:text-[#A6E3E9]">
                {m.title}
              </span>
            )}
            {m.label && (
              <span className="rounded-full bg-[#E3FDFD] border border-[#FF2E63]/35 px-3 py-0.5 text-[11px] font-bold text-[#FF2E63] dark:bg-[#1A1320]">
                {m.label}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => setEditingNoteId(m.note_id)}
            className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-[#A6E3E9] bg-white px-3 text-xs font-bold hover:border-[#FF2E63]/50 hover:text-[#FF2E63] dark:border-[#1E535A] dark:bg-[#0D2B30] dark:text-[#E3FDFD] transition"
          >
            <Edit3 className="h-3.5 w-3.5" />
            Edit
          </button>
        </div>

        <blockquote className="rounded-2xl border-l-4 border-[#FF2E63] bg-[#E3FDFD]/75 px-4 py-3.5 text-sm leading-relaxed whitespace-pre-wrap border border-y-[#A6E3E9]/50 border-r-[#A6E3E9]/50 dark:bg-[#081F23] dark:text-[#E3FDFD] dark:border-y-[#1B4B52] dark:border-r-[#1B4B52]">
          {m.original_text}
        </blockquote>

        <p className="text-sm font-semibold text-[#0F3D40] dark:text-[#CBEFF2] leading-relaxed">
          {m.short_summary}
        </p>

        <div className="grid grid-cols-1 gap-2.5 text-xs sm:grid-cols-3">
          <div className="rounded-2xl bg-[#CBF1F5]/45 px-3.5 py-2.5 border border-[#A6E3E9]/70 dark:bg-[#0D2B30] dark:border-[#1B4B52]">
            <span className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-[#0F3D40]/65 dark:text-[#A6E3E9]/65">
              <UserCheck className="h-3.5 w-3.5 text-[#FF2E63]" />
              Author / Speaker
            </span>
            <span className="mt-1 block font-bold text-[#0F3D40] dark:text-[#E3FDFD]">{m.author_or_speaker}</span>
          </div>
          <div className="rounded-2xl bg-[#CBF1F5]/45 px-3.5 py-2.5 border border-[#A6E3E9]/70 dark:bg-[#0D2B30] dark:border-[#1B4B52]">
            <span className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-[#0F3D40]/65 dark:text-[#A6E3E9]/65">
              <BookOpen className="h-3.5 w-3.5 text-[#71C9CE]" />
              Source
            </span>
            <span className="mt-1 block font-bold text-[#0F3D40] dark:text-[#E3FDFD]">{m.source_title}</span>
          </div>
          <div className="rounded-2xl bg-[#CBF1F5]/45 px-3.5 py-2.5 border border-[#A6E3E9]/70 dark:bg-[#0D2B30] dark:border-[#1B4B52]">
            <span className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-[#0F3D40]/65 dark:text-[#A6E3E9]/65">
              <Clock className="h-3.5 w-3.5 text-[#0F3D40]/65 dark:text-[#A6E3E9]/65" />
              Saved
            </span>
            <span className="mt-1 block font-semibold text-[#0F3D40] dark:text-[#E3FDFD]">
              {m.saved_at}
              {m.edited_at && <span className="block text-[11px] font-normal opacity-75">Edited: {m.edited_at}</span>}
            </span>
          </div>
        </div>

        <p className="text-xs text-[#0F3D40]/75 dark:text-[#A6E3E9]/75 border-t border-[#A6E3E9]/50 dark:border-[#1B4B52] pt-2.5">
          {m.confidence_reason}
        </p>
      </article>
    );
  };

  return (
    <div className="mx-auto max-w-7xl grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
      {/* Main Recall search & results column */}
      <div className="lg:col-span-8 space-y-6">
        <section className="surface-card rounded-3xl border border-[#A6E3E9] dark:border-[#1D4F56] p-6 sm:p-7 shadow-[0_14px_34px_-16px_rgba(15,61,64,0.18)] space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#A6E3E9]/60 dark:border-[#1B4B52]">
            <div className="flex items-center gap-2.5">
              <span className="inline-flex h-7 w-7 items-center justify-center rounded-xl bg-[#FF2E63]/12 text-[#FF2E63]">
                <MessageSquareText className="h-4 w-4" />
              </span>
              <div>
                <h1 className="text-lg font-extrabold tracking-tight text-[#0F3D40] dark:text-[#E3FDFD]">
                  Recall from your memory
                </h1>
                <p className="text-xs text-[#0F3D40]/75 dark:text-[#A6E3E9]/75">
                  Search across all memories, combine all notes by an author, or focus on one individual note.
                </p>
              </div>
            </div>

            {(scopeMode !== 'all' || extraScopeType) && (
              <button
                type="button"
                onClick={clearAllScope}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[#A6E3E9] bg-white px-3 py-1.5 text-xs font-bold text-[#0F3D40] hover:border-[#FF2E63]/50 hover:text-[#FF2E63] dark:border-[#1E535A] dark:bg-[#0D2B30] dark:text-[#E3FDFD] transition"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reset scope
              </button>
            )}
          </div>

          {/* Scope Mode Picker: All memories | Combined Author | Individual Note */}
          <div className="rounded-2xl border border-[#A6E3E9]/80 bg-[#CBF1F5]/45 dark:border-[#1B4B52] dark:bg-[#081F23]/80 p-3.5 space-y-3">
            <div className="flex flex-wrap items-center gap-2 text-xs font-bold">
              <span className="text-[#0F3D40]/70 dark:text-[#A6E3E9]/75 mr-1">Ask scope:</span>
              <button
                type="button"
                onClick={() => {
                  setScopeMode('all');
                  setExtraScopeType(null);
                  setExtraScopeValue(null);
                }}
                className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 transition ${
                  scopeMode === 'all' && !extraScopeType
                    ? 'bg-white text-[#0F3D40] shadow-2xs ring-1 ring-[#FF2E63]/40 dark:bg-[#143D44] dark:text-[#E3FDFD] dark:ring-[#FF2E63]/60'
                    : 'bg-white/60 text-[#0F3D40]/75 hover:bg-white dark:bg-[#0D2B30] dark:text-[#A6E3E9]/75 dark:hover:bg-[#143D44]/70'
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
                    ? 'bg-white text-[#0F3D40] shadow-2xs ring-1 ring-[#FF2E63]/40 dark:bg-[#143D44] dark:text-[#E3FDFD] dark:ring-[#FF2E63]/60'
                    : 'bg-white/60 text-[#0F3D40]/75 hover:bg-white dark:bg-[#0D2B30] dark:text-[#A6E3E9]/75 dark:hover:bg-[#143D44]/70'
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
                    ? 'bg-white text-[#0F3D40] shadow-2xs ring-1 ring-[#FF2E63]/40 dark:bg-[#143D44] dark:text-[#E3FDFD] dark:ring-[#FF2E63]/60'
                    : 'bg-white/60 text-[#0F3D40]/75 hover:bg-white dark:bg-[#0D2B30] dark:text-[#A6E3E9]/75 dark:hover:bg-[#143D44]/70'
                }`}
              >
                {scopeMode === 'note' && <span className="h-1.5 w-1.5 rounded-full bg-[#FF2E63]" />}
                Individual note
              </button>
            </div>

            {scopeMode === 'author' && (
              <div className="flex flex-wrap items-center gap-2.5 text-xs">
                <label className="font-bold" htmlFor="recall-author-select">
                  Author (combines all notes):
                </label>
                <select
                  id="recall-author-select"
                  value={selectedAuthor}
                  onChange={(e) => setSelectedAuthor(e.target.value)}
                  className="h-9 flex-1 min-w-[220px] rounded-xl border border-[#A6E3E9] bg-white px-3 text-xs font-semibold focus:border-[#FF2E63] focus:outline-none dark:border-[#1E535A] dark:bg-[#0D2B30] dark:text-[#E3FDFD]"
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
                  className="h-9 rounded-xl border border-[#A6E3E9] bg-white px-3 font-semibold focus:border-[#FF2E63] focus:outline-none dark:border-[#1E535A] dark:bg-[#0D2B30] dark:text-[#E3FDFD]"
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
                  className="h-9 rounded-xl border border-[#A6E3E9] bg-white px-3 font-semibold focus:border-[#FF2E63] focus:outline-none dark:border-[#1E535A] dark:bg-[#0D2B30] dark:text-[#E3FDFD]"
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
          </div>

          <form onSubmit={runRecall} className="space-y-3">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#0F3D40]/45 dark:text-[#A6E3E9]/50" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search or ask about a thought, quote, or podcast..."
                  className="h-11 w-full rounded-2xl border border-[#A6E3E9] bg-white pl-10 pr-4 text-sm text-[#0F3D40] focus:border-[#FF2E63] focus:outline-none focus:ring-4 focus:ring-[#FF2E63]/10 dark:border-[#1E535A] dark:bg-[#081F23] dark:text-[#E3FDFD] dark:placeholder:text-[#A6E3E9]/45"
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

            <label className="inline-flex items-center gap-2 text-xs font-semibold cursor-pointer text-[#0F3D40]/85 dark:text-[#A6E3E9]/85">
              <input
                type="checkbox"
                checked={allowGeneral}
                onChange={(e) => setAllowGeneral(e.target.checked)}
                className="h-4 w-4 accent-[#FF2E63]"
              />
              Allow general knowledge (default OFF — anything external is labelled &ldquo;Not from your memory&rdquo;)
            </label>
          </form>
        </section>

        {error && (
          <div role="alert" className="surface-card rounded-2xl border border-[#FF2E63]/40 p-4 text-sm font-semibold text-[#FF2E63]">
            {error}
          </div>
        )}

        {result && (
          <section className="space-y-4">
            <div className="surface-card rounded-3xl border border-[#A6E3E9] dark:border-[#1D4F56] p-5 sm:p-6 shadow-2xs space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wider text-[#FF2E63]">
                  <Sparkles className="h-3.5 w-3.5" />
                  Synthesized Answer
                </span>
                {result.time_filter && (
                  <span className="rounded-full bg-[#FF2E63]/10 border border-[#FF2E63]/30 px-2.5 py-0.5 text-[11px] font-bold text-[#FF2E63]">
                    Filter: {result.time_filter}
                  </span>
                )}
              </div>
              <p className="whitespace-pre-line text-[15px] font-medium text-[#0F3D40] dark:text-[#E3FDFD] leading-relaxed">
                {result.message}
              </p>
            </div>

            {result.matches.map((m, idx) => renderMatchCard(m, idx))}

            {result.closest_matches.length > 0 && (
              <div className="space-y-3 pt-2">
                <h2 className="text-xs font-extrabold uppercase tracking-wider text-[#0F3D40]/70 dark:text-[#A6E3E9]/70 px-1">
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
                <p className="whitespace-pre-line leading-relaxed text-[#0F3D40] dark:text-[#E3FDFD]">
                  {result.general_knowledge.text}
                </p>
              </div>
            )}
          </section>
        )}
      </div>

      {/* Persistent Account Recall Search History Pane */}
      <aside
        data-testid="recall-history"
        aria-label="Recall search history"
        className="surface-card lg:col-span-4 lg:sticky lg:top-24 rounded-3xl border border-[#A6E3E9] dark:border-[#1D4F56] p-5 shadow-[0_14px_34px_-16px_rgba(15,61,64,0.18)] space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#A6E3E9]/60 dark:border-[#1B4B52]">
          <div className="flex items-center gap-2">
            <span className="inline-flex h-7 w-7 items-center justify-center rounded-xl bg-[#FF2E63]/12 text-[#FF2E63]">
              <History className="h-4 w-4" />
            </span>
            <h2 className="text-sm font-extrabold tracking-tight text-[#0F3D40] dark:text-[#E3FDFD]">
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
                  className="text-[11px] font-semibold underline px-1"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmClearAll(true)}
                className="inline-flex items-center gap-1 rounded-xl border border-[#A6E3E9] bg-white px-2.5 py-1 text-[11px] font-bold text-[#0F3D40] hover:border-[#FF2E63]/50 hover:text-[#FF2E63] dark:border-[#1E535A] dark:bg-[#0D2B30] dark:text-[#E3FDFD] transition"
                title="Permanently delete saved Recall history from your account"
              >
                <Trash2 className="h-3 w-3" />
                Clear history
              </button>
            ))}
        </div>

        {historyLoading ? (
          <p className="py-6 text-center text-xs font-medium text-[#0F3D40]/70 dark:text-[#A6E3E9]/70">
            Loading saved history...
          </p>
        ) : history.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-[#A6E3E9] bg-[#E3FDFD]/60 dark:border-[#1E535A] dark:bg-[#081F23]/70 p-4 text-xs leading-relaxed text-[#0F3D40]/75 dark:text-[#A6E3E9]/75">
            Your Recall searches and answers are saved to your account automatically until you delete them manually. Click any entry here anytime to revisit what you asked.
          </div>
        ) : (
          <ul className="space-y-2.5 max-h-[64vh] overflow-y-auto pr-1">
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
                        : 'border-[#A6E3E9]/85 bg-white/85 hover:border-[#FF2E63]/40 dark:border-[#1E535A] dark:bg-[#0D2B30]/90 dark:hover:border-[#FF2E63]/55'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => restoreHistoryItem(item)}
                      className="w-full text-left p-3.5 pr-8 space-y-1.5 focus:outline-none"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
                        <span className="rounded-full bg-[#CBF1F5] border border-[#A6E3E9] px-2 py-0.5 font-bold text-[#0F3D40] truncate max-w-[160px] dark:bg-[#143D44] dark:border-[#225B63] dark:text-[#E3FDFD]">
                          {item.scope_label}
                        </span>
                        <span className="text-[#0F3D40]/60 dark:text-[#A6E3E9]/60 font-medium tabular-nums">
                          {item.asked_at}
                        </span>
                      </div>

                      <p className="text-xs font-extrabold text-[#0F3D40] dark:text-[#E3FDFD] line-clamp-2 leading-snug">
                        {item.query}
                      </p>

                      <p className="text-[11px] text-[#0F3D40]/75 dark:text-[#CBEFF2]/75 line-clamp-2 leading-relaxed">
                        {item.result?.message || ''}
                      </p>

                      <div className="pt-0.5 flex items-center gap-1.5 text-[10px] font-bold">
                        <span
                          className={`rounded-full px-2 py-0.5 ${
                            matchCount > 0
                              ? 'bg-[#FF2E63] text-white'
                              : 'bg-[#E3FDFD] border border-[#A6E3E9] text-[#0F3D40]/75 dark:bg-[#081F23] dark:border-[#1E535A] dark:text-[#A6E3E9]/80'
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
                      className="absolute right-2 top-2 inline-flex h-6 w-6 items-center justify-center rounded-lg text-[#0F3D40]/45 hover:bg-white hover:text-[#FF2E63] dark:text-[#A6E3E9]/50 dark:hover:bg-[#143D44] dark:hover:text-[#FF2E63] transition"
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
