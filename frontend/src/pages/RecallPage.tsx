import { useEffect, useState } from 'react';
import { BookOpen, Clock, Edit3, MessageSquareText, RotateCcw, Search, Sparkles, UserCheck } from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import { ApiError, api } from '../api';
import { NoteEditorModal } from '../components/NoteEditorModal';
import type { Note, NoteFacets, RecallMatch, RecallResponse } from '../types';

type ScopeMode = 'all' | 'author' | 'note';

export function RecallPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const initialScopeType = searchParams.get('scope_type');
  const initialScopeValue = searchParams.get('scope_value');
  const initialScopeNoteId = searchParams.get('scope_note_id');
  const initialLabel = searchParams.get('label') || initialScopeValue;

  const [scopeMode, setScopeMode] = useState<ScopeMode>(() => {
    if (initialScopeNoteId || initialScopeType === 'note') return 'note';
    if (initialScopeType === 'author') return 'author';
    return 'all';
  });
  const [selectedAuthor, setSelectedAuthor] = useState<string>(
    initialScopeType === 'author' && initialScopeValue ? initialScopeValue : '',
  );
  const [selectedNoteId, setSelectedNoteId] = useState<string>(initialScopeNoteId || '');
  const [extraScopeType, setExtraScopeType] = useState<string | null>(
    initialScopeType && initialScopeType !== 'author' && initialScopeType !== 'note'
      ? initialScopeType
      : null,
  );
  const [extraScopeValue, setExtraScopeValue] = useState<string | null>(
    initialScopeType && initialScopeType !== 'author' && initialScopeType !== 'note'
      ? initialScopeValue
      : null,
  );

  const [facets, setFacets] = useState<NoteFacets>({
    titles: [],
    authors: [],
    sources: [],
    source_types: [],
    topics: [],
  });
  const [availableNotes, setAvailableNotes] = useState<Note[]>([]);

  const [query, setQuery] = useState(() =>
    initialLabel ? `What did I save about ${initialLabel}?` : '',
  );
  const [allowGeneral, setAllowGeneral] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<RecallResponse | null>(null);
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);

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

  const clearAllScope = () => {
    setScopeMode('all');
    setSelectedAuthor('');
    setSelectedNoteId('');
    setExtraScopeType(null);
    setExtraScopeValue(null);
    setSearchParams({});
  };

  const runRecall = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!query.trim()) return;
    setLoading(true);
    setError(null);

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
      });
      setResult(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to search memories.');
    } finally {
      setLoading(false);
    }
  };

  const renderMatchCard = (m: RecallMatch, idx: number) => {
    const isHigh = m.confidence === 'high';
    return (
      <article
        key={`${m.note_id}-${idx}`}
        className="animate-memory-card surface-card rounded-3xl border border-[#A6E3E9] p-6 shadow-[0_10px_28px_-14px_rgba(15,61,64,0.18)] space-y-3.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`rounded-full px-3 py-0.5 text-[11px] font-bold uppercase tracking-wide ${
                isHigh
                  ? 'bg-[#FF2E63] text-white shadow-2xs'
                  : 'bg-[#71C9CE]/85 text-[#0F3D40]'
              }`}
            >
              Confidence: {m.confidence}
            </span>
            <span className="rounded-full bg-[#CBF1F5] border border-[#A6E3E9] px-3 py-0.5 text-[11px] font-bold text-[#0F3D40]">
              {m.note_type}
            </span>
            {m.label && (
              <span className="rounded-full bg-[#E3FDFD] border border-[#FF2E63]/35 px-3 py-0.5 text-[11px] font-bold text-[#FF2E63]">
                {m.label}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => setEditingNoteId(m.note_id)}
            className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-[#A6E3E9] bg-white px-3 text-xs font-bold hover:border-[#FF2E63]/50 hover:text-[#FF2E63] transition"
          >
            <Edit3 className="h-3.5 w-3.5" />
            Edit
          </button>
        </div>

        <blockquote className="rounded-2xl border-l-4 border-[#FF2E63] bg-[#E3FDFD]/75 px-4 py-3.5 text-sm leading-relaxed whitespace-pre-wrap border border-y-[#A6E3E9]/50 border-r-[#A6E3E9]/50">
          {m.original_text}
        </blockquote>

        <p className="text-sm font-semibold text-[#0F3D40] leading-relaxed">{m.short_summary}</p>

        <div className="grid grid-cols-1 gap-2.5 text-xs sm:grid-cols-3">
          <div className="rounded-2xl bg-[#CBF1F5]/45 px-3.5 py-2.5 border border-[#A6E3E9]/70">
            <span className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-[#0F3D40]/65">
              <UserCheck className="h-3.5 w-3.5 text-[#FF2E63]" />
              Author / Speaker
            </span>
            <span className="mt-1 block font-bold text-[#0F3D40]">{m.author_or_speaker}</span>
          </div>
          <div className="rounded-2xl bg-[#CBF1F5]/45 px-3.5 py-2.5 border border-[#A6E3E9]/70">
            <span className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-[#0F3D40]/65">
              <BookOpen className="h-3.5 w-3.5 text-[#71C9CE]" />
              Source
            </span>
            <span className="mt-1 block font-bold text-[#0F3D40]">{m.source_title}</span>
          </div>
          <div className="rounded-2xl bg-[#CBF1F5]/45 px-3.5 py-2.5 border border-[#A6E3E9]/70">
            <span className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-[#0F3D40]/65">
              <Clock className="h-3.5 w-3.5 text-[#0F3D40]/65" />
              Saved
            </span>
            <span className="mt-1 block font-semibold text-[#0F3D40]">
              {m.saved_at}
              {m.edited_at && <span className="block text-[11px] font-normal opacity-75">Edited: {m.edited_at}</span>}
            </span>
          </div>
        </div>

        <p className="text-xs text-[#0F3D40]/75 border-t border-[#A6E3E9]/50 pt-2.5">{m.confidence_reason}</p>
      </article>
    );
  };

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <section className="surface-card rounded-3xl border border-[#A6E3E9] p-6 sm:p-7 shadow-[0_14px_34px_-16px_rgba(15,61,64,0.18)] space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#A6E3E9]/60">
          <div className="flex items-center gap-2.5">
            <span className="inline-flex h-7 w-7 items-center justify-center rounded-xl bg-[#FF2E63]/12 text-[#FF2E63]">
              <MessageSquareText className="h-4 w-4" />
            </span>
            <div>
              <h1 className="text-lg font-extrabold tracking-tight text-[#0F3D40]">
                Recall from your memory
              </h1>
              <p className="text-xs text-[#0F3D40]/75">
                Search across all memories, combine all notes by an author, or focus on one individual note.
              </p>
            </div>
          </div>

          {(scopeMode !== 'all' || extraScopeType) && (
            <button
              type="button"
              onClick={clearAllScope}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#A6E3E9] bg-white px-3 py-1.5 text-xs font-bold text-[#0F3D40] hover:border-[#FF2E63]/50 hover:text-[#FF2E63] transition"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Reset scope
            </button>
          )}
        </div>

        {/* Scope Mode Picker: All memories | Combined Author | Individual Note */}
        <div className="rounded-2xl border border-[#A6E3E9]/80 bg-[#CBF1F5]/45 p-3.5 space-y-3">
          <div className="flex flex-wrap items-center gap-2 text-xs font-bold">
            <span className="text-[#0F3D40]/70 mr-1">Ask scope:</span>
            <button
              type="button"
              onClick={() => {
                setScopeMode('all');
                setExtraScopeType(null);
                setExtraScopeValue(null);
              }}
              className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 transition ${
                scopeMode === 'all' && !extraScopeType
                  ? 'bg-white text-[#0F3D40] shadow-2xs ring-1 ring-[#FF2E63]/40'
                  : 'bg-white/60 text-[#0F3D40]/75 hover:bg-white'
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
                  ? 'bg-white text-[#0F3D40] shadow-2xs ring-1 ring-[#FF2E63]/40'
                  : 'bg-white/60 text-[#0F3D40]/75 hover:bg-white'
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
                  ? 'bg-white text-[#0F3D40] shadow-2xs ring-1 ring-[#FF2E63]/40'
                  : 'bg-white/60 text-[#0F3D40]/75 hover:bg-white'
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
                className="h-9 flex-1 min-w-[220px] rounded-xl border border-[#A6E3E9] bg-white px-3 text-xs font-semibold focus:border-[#FF2E63] focus:outline-none"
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
                className="h-9 rounded-xl border border-[#A6E3E9] bg-white px-3 font-semibold focus:border-[#FF2E63] focus:outline-none"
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
                className="h-9 rounded-xl border border-[#A6E3E9] bg-white px-3 font-semibold focus:border-[#FF2E63] focus:outline-none"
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
              <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#0F3D40]/45" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search or ask about a thought, quote, or podcast..."
                className="h-11 w-full rounded-2xl border border-[#A6E3E9] bg-white pl-10 pr-4 text-sm text-[#0F3D40] focus:border-[#FF2E63] focus:outline-none focus:ring-4 focus:ring-[#FF2E63]/10"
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

          <label className="inline-flex items-center gap-2 text-xs font-semibold cursor-pointer text-[#0F3D40]/85">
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
          <div className="surface-card rounded-2xl border border-[#A6E3E9] p-4 sm:p-5 text-sm shadow-2xs">
            <p className="font-semibold text-[#0F3D40] leading-relaxed">{result.message}</p>
            {result.time_filter && (
              <p className="mt-1.5 text-xs font-medium text-[#FF2E63]">
                Applied time filter: {result.time_filter}
              </p>
            )}
          </div>

          {result.matches.map((m, idx) => renderMatchCard(m, idx))}

          {result.closest_matches.length > 0 && (
            <div className="space-y-3 pt-2">
              <h2 className="text-xs font-extrabold uppercase tracking-wider text-[#0F3D40]/70 px-1">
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
              <p className="leading-relaxed text-[#0F3D40]">{result.general_knowledge.text}</p>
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
