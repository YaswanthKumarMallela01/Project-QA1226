import { useEffect, useState } from 'react';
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

  const renderMatchCard = (m: RecallMatch, idx: number) => (
    <article
      key={`${m.note_id}-${idx}`}
      className="rounded-2xl border border-[#A6E3E9] bg-[#CBF1F5] p-5 shadow-xs space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-full bg-[#71C9CE] px-3 py-0.5 text-xs font-bold text-[#0F3D40]">
            Confidence: {m.confidence}
          </span>
          <span className="rounded-full bg-[#E3FDFD] border border-[#A6E3E9] px-3 py-0.5 text-xs font-semibold">
            {m.note_type}
          </span>
          {m.label && (
            <span className="rounded-full bg-[#E3FDFD] border border-[#0F3D40]/30 px-3 py-0.5 text-xs font-semibold">
              {m.label}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => setEditingNoteId(m.note_id)}
          className="rounded-lg border border-[#A6E3E9] bg-[#E3FDFD] px-3 py-1 text-xs font-bold hover:bg-[#A6E3E9]"
        >
          Edit
        </button>
      </div>

      <blockquote className="rounded-xl border-l-4 border-[#71C9CE] bg-[#E3FDFD] px-4 py-3 text-sm leading-relaxed whitespace-pre-wrap">
        {m.original_text}
      </blockquote>

      <p className="text-sm font-medium text-[#0F3D40]">{m.short_summary}</p>

      <div className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-3">
        <div className="rounded-lg bg-[#E3FDFD]/80 px-3 py-2 border border-[#A6E3E9]/70">
          <span className="font-semibold opacity-75">Author / Speaker: </span>
          <span>{m.author_or_speaker}</span>
        </div>
        <div className="rounded-lg bg-[#E3FDFD]/80 px-3 py-2 border border-[#A6E3E9]/70">
          <span className="font-semibold opacity-75">Source: </span>
          <span>{m.source_title}</span>
        </div>
        <div className="rounded-lg bg-[#E3FDFD]/80 px-3 py-2 border border-[#A6E3E9]/70">
          <span className="font-semibold opacity-75">Saved: </span>
          <span>{m.saved_at}</span>
          {m.edited_at && <span className="block opacity-75">Edited: {m.edited_at}</span>}
        </div>
      </div>

      <p className="text-xs text-[#0F3D40]/80">{m.confidence_reason}</p>
    </article>
  );

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <section className="glass-panel rounded-3xl border border-[#A6E3E9] p-6 shadow-[0_14px_34px_-16px_rgba(15,61,64,0.22)] space-y-4">
        <div>
          <div className="flex items-center gap-2">
            <span className="h-2.5 w-2.5 rounded-full bg-[#FF2E63]" />
            <h1 className="text-xl font-extrabold tracking-tight">Recall from your memory</h1>
          </div>
          <p className="mt-1 text-sm text-[#0F3D40]/80">
            Search across all memories, combine all notes by an author, or ask about a single individual note.
          </p>
        </div>

        {/* Scope Mode Picker: All memories | Combined Author | Individual Note */}
        <div className="rounded-2xl border border-[#A6E3E9] bg-[#E3FDFD] p-3.5 space-y-3">
          <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
            <span className="opacity-75">Ask scope:</span>
            <button
              type="button"
              onClick={() => {
                setScopeMode('all');
                setExtraScopeType(null);
                setExtraScopeValue(null);
              }}
              className={`rounded-xl px-3 py-1.5 transition ${
                scopeMode === 'all' && !extraScopeType ? 'bg-[#71C9CE]' : 'bg-[#CBF1F5] hover:bg-[#A6E3E9]/60'
              }`}
            >
              All memories
            </button>
            <button
              type="button"
              onClick={() => {
                setScopeMode('author');
                setExtraScopeType(null);
                setExtraScopeValue(null);
              }}
              className={`rounded-xl px-3 py-1.5 transition ${
                scopeMode === 'author' ? 'bg-[#71C9CE]' : 'bg-[#CBF1F5] hover:bg-[#A6E3E9]/60'
              }`}
            >
              Combined by author
            </button>
            <button
              type="button"
              onClick={() => {
                setScopeMode('note');
                setExtraScopeType(null);
                setExtraScopeValue(null);
              }}
              className={`rounded-xl px-3 py-1.5 transition ${
                scopeMode === 'note' ? 'bg-[#71C9CE]' : 'bg-[#CBF1F5] hover:bg-[#A6E3E9]/60'
              }`}
            >
              Individual note
            </button>
            {(scopeMode !== 'all' || extraScopeType) && (
              <button type="button" onClick={clearAllScope} className="ml-auto underline">
                Reset scope
              </button>
            )}
          </div>

          {scopeMode === 'author' && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <label className="font-semibold" htmlFor="recall-author-select">
                Author (combines all their notes):
              </label>
              <select
                id="recall-author-select"
                value={selectedAuthor}
                onChange={(e) => setSelectedAuthor(e.target.value)}
                className="flex-1 min-w-[200px] rounded-xl border border-[#A6E3E9] bg-[#CBF1F5]/60 px-3 py-2 text-xs font-medium"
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
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 text-xs">
              <select
                aria-label="Filter individual notes by author"
                value={selectedAuthor}
                onChange={(e) => {
                  setSelectedAuthor(e.target.value);
                  setSelectedNoteId('');
                }}
                className="rounded-xl border border-[#A6E3E9] bg-[#CBF1F5]/60 px-3 py-2 font-medium"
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
                className="rounded-xl border border-[#A6E3E9] bg-[#CBF1F5]/60 px-3 py-2 font-medium"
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
              <span className="rounded-full bg-[#71C9CE] px-3 py-1 font-bold">
                Scoped to {extraScopeType}: {extraScopeValue}
              </span>
            </div>
          )}
        </div>

        <form onSubmit={runRecall} className="space-y-3">
          <div className="flex flex-col gap-3 sm:flex-row">
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search or ask about a thought, quote, or podcast..."
              className="flex-1 rounded-2xl border border-[#A6E3E9] bg-[#E3FDFD] px-4 py-3 text-base text-[#0F3D40] focus:border-[#71C9CE] focus:outline-none"
            />
            <button
              type="submit"
              disabled={loading || !query.trim()}
              className="rounded-2xl bg-[#FF2E63] px-6 py-3 font-bold text-white shadow-[0_6px_18px_-4px_rgba(255,46,99,0.5)] hover:bg-[#e02454] transition disabled:opacity-45 disabled:shadow-none"
            >
              {loading ? 'Searching...' : 'Ask memory'}
            </button>
          </div>

          <label className="inline-flex items-center gap-2 text-xs font-semibold cursor-pointer">
            <input
              type="checkbox"
              checked={allowGeneral}
              onChange={(e) => setAllowGeneral(e.target.checked)}
              className="h-4 w-4 accent-[#71C9CE]"
            />
            Allow general knowledge (default OFF — anything external is labelled &ldquo;Not from your memory&rdquo;)
          </label>
        </form>
      </section>

      {error && (
        <div role="alert" className="rounded-2xl border border-[#0F3D40]/30 bg-[#CBF1F5] p-4 text-sm font-semibold">
          {error}
        </div>
      )}

      {result && (
        <section className="space-y-4">
          <div className="rounded-2xl border border-[#A6E3E9] bg-[#CBF1F5]/75 p-4 text-sm">
            <p className="font-semibold">{result.message}</p>
            {result.time_filter && (
              <p className="mt-1 text-xs opacity-80">Applied time filter: {result.time_filter}</p>
            )}
          </div>

          {result.matches.map((m, idx) => renderMatchCard(m, idx))}

          {result.closest_matches.length > 0 && (
            <div className="space-y-3">
              <h2 className="text-sm font-bold uppercase tracking-wide opacity-80">
                Closest matches, not confirmed
              </h2>
              {result.closest_matches.map((m, idx) => renderMatchCard(m, idx))}
            </div>
          )}

          {result.general_knowledge && (
            <div className="rounded-2xl border border-[#A6E3E9] bg-[#CBF1F5]/60 p-5 text-sm">
              <span className="inline-block rounded-full bg-[#E3FDFD] border border-[#A6E3E9] px-3 py-0.5 text-xs font-bold mb-2">
                {result.general_knowledge.label}
              </span>
              <p className="leading-relaxed">{result.general_knowledge.text}</p>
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
