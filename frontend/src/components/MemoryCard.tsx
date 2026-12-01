import type { Note } from '../types';

interface MemoryCardProps {
  note: Note;
  onEdit?: (note: Note) => void;
  onRetryEnrichment?: (note: Note) => void;
}

export function MemoryCard({ note, onEdit, onRetryEnrichment }: MemoryCardProps) {
  const isPending = note.enrichment_status !== 'completed';
  const savedLabel = new Date(note.created_at).toLocaleString();
  const editedLabel = note.updated_at ? new Date(note.updated_at).toLocaleString() : null;

  return (
    <article
      data-testid="memory-card"
      className="animate-memory-card rounded-2xl border border-[#A6E3E9] bg-[#CBF1F5] p-6 shadow-sm"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-full bg-[#E3FDFD] px-3 py-0.5 text-xs font-semibold text-[#0F3D40] border border-[#A6E3E9]">
              {note.note_type || 'thought'}
            </span>
            {isPending ? (
              <span className="rounded-full bg-[#E3FDFD] px-3 py-0.5 text-xs font-medium text-[#0F3D40] border border-[#A6E3E9]">
                Details pending
              </span>
            ) : note.importance ? (
              <span className="rounded-full bg-[#71C9CE] px-3 py-0.5 text-xs font-semibold text-[#0F3D40]">
                Importance {note.importance}/5
              </span>
            ) : null}
            {note.is_pinned && (
              <span className="rounded-full bg-[#71C9CE] px-3 py-0.5 text-xs font-semibold text-[#0F3D40]">
                Pinned
              </span>
            )}
          </div>
          <h3 className="mt-2 text-lg font-bold text-[#0F3D40]">
            {note.title || 'Saved memory'}
          </h3>
        </div>
        <span className="text-xs font-mono text-[#0F3D40]/75">
          #{note.id.slice(0, 8)}
        </span>
      </div>

      {note.summary && (
        <p className="mt-2 text-sm leading-relaxed text-[#0F3D40]/90">{note.summary}</p>
      )}

      <blockquote className="mt-3 rounded-xl border-l-4 border-[#71C9CE] bg-[#E3FDFD] px-4 py-3 text-sm leading-relaxed text-[#0F3D40] whitespace-pre-wrap">
        {note.raw_text}
      </blockquote>

      <dl className="mt-4 grid grid-cols-1 gap-2 text-xs text-[#0F3D40] sm:grid-cols-3">
        <div className="rounded-lg bg-[#E3FDFD]/75 px-3 py-2 border border-[#A6E3E9]/70">
          <dt className="font-semibold opacity-75">Author / Speaker</dt>
          <dd className="mt-0.5 font-medium">{note.author_or_speaker || 'Not mentioned'}</dd>
        </div>
        <div className="rounded-lg bg-[#E3FDFD]/75 px-3 py-2 border border-[#A6E3E9]/70">
          <dt className="font-semibold opacity-75">Source</dt>
          <dd className="mt-0.5 font-medium">{note.source_title || 'Not mentioned'}</dd>
        </div>
        <div className="rounded-lg bg-[#E3FDFD]/75 px-3 py-2 border border-[#A6E3E9]/70">
          <dt className="font-semibold opacity-75">Saved</dt>
          <dd className="mt-0.5 font-medium">
            {savedLabel}
            {editedLabel && <span className="block opacity-75">edited · {editedLabel}</span>}
          </dd>
        </div>
      </dl>

      {note.topics && note.topics.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {note.topics.map((topic) => (
            <span
              key={topic}
              className="rounded-full border border-[#A6E3E9] bg-[#E3FDFD] px-2.5 py-0.5 text-xs font-medium text-[#0F3D40]"
            >
              {topic}
            </span>
          ))}
        </div>
      )}

      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-xs text-[#0F3D40]/75">
        <span>
          {note.importance_reason ||
            (isPending ? 'Raw text safely stored; click Retry AI or add details manually.' : '')}
        </span>
        <div className="flex flex-wrap gap-2">
          {isPending && onRetryEnrichment && (
            <button
              type="button"
              onClick={() => onRetryEnrichment(note)}
              className="rounded-lg bg-[#71C9CE] px-3 py-1.5 font-bold text-[#0F3D40] hover:bg-[#A6E3E9] transition"
            >
              Retry AI extraction
            </button>
          )}
          {onEdit && (
            <button
              type="button"
              onClick={() => onEdit(note)}
              className="rounded-lg border border-[#A6E3E9] bg-[#E3FDFD] px-3 py-1.5 font-semibold text-[#0F3D40] hover:bg-[#A6E3E9]/60 transition"
            >
              Edit / Add details
            </button>
          )}
        </div>
      </div>
    </article>
  );
}
