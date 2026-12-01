import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ApiError, api } from '../api';
import { NoteEditorModal } from '../components/NoteEditorModal';
import type { RecallMatch, RecallResponse } from '../types';

export function RecallPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const scopeType = searchParams.get('scope_type');
  const scopeValue = searchParams.get('scope_value');
  const scopeNoteId = searchParams.get('scope_note_id');
  const scopeLabel = searchParams.get('label') || scopeValue;

  const [query, setQuery] = useState('');
  const [allowGeneral, setAllowGeneral] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<RecallResponse | null>(null);
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);

  useEffect(() => {
    if (scopeLabel && !query) {
      setQuery(`What do I have saved about ${scopeLabel}?`);
    }
  }, [scopeLabel]);

  const runRecall = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!query.trim()) return;
    setLoading(true);
    setError(null);
    try {
      const res = await api.recall({
        query,
        allow_general_knowledge: allowGeneral,
        scope_type: scopeType,
        scope_value: scopeValue,
        scope_note_id: scopeNoteId,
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

      {/* (a) Original note verbatim in quote block */}
      <blockquote className="rounded-xl border-l-4 border-[#71C9CE] bg-[#E3FDFD] px-4 py-3 text-sm leading-relaxed whitespace-pre-wrap">
        {m.original_text}
      </blockquote>

      {/* (b) Short summary */}
      <p className="text-sm font-medium text-[#0F3D40]">{m.short_summary}</p>

      {/* (c) Author/speaker, source, note type & (d) saved/edited dates */}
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

      {/* (e) Match confidence reason */}
      <p className="text-xs text-[#0F3D40]/80">{m.confidence_reason}</p>
    </article>
  );

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <section className="rounded-3xl border border-[#A6E3E9] bg-[#CBF1F5] p-6 shadow-sm">
        <h1 className="text-xl font-bold">Recall from your memory</h1>
        <p className="mt-1 text-sm text-[#0F3D40]/80">
          Ask using half-remembered fragments, topics, authors, or dates like &ldquo;last Tuesday&rdquo; or &ldquo;in October&rdquo;.
        </p>

        {scopeLabel && (
          <div className="mt-3 flex items-center gap-2 text-xs">
            <span className="rounded-full bg-[#71C9CE] px-3 py-1 font-bold">
              Scoped to: {scopeLabel}
            </span>
            <button
              type="button"
              onClick={() => setSearchParams({})}
              className="underline font-semibold"
            >
              Clear scope
            </button>
          </div>
        )}

        <form onSubmit={runRecall} className="mt-4 space-y-3">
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
              className="rounded-2xl bg-[#71C9CE] px-6 py-3 font-bold text-[#0F3D40] hover:bg-[#A6E3E9] transition disabled:opacity-50"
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
