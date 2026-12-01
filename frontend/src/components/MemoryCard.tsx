import { BookOpen, Clock, Edit3, Pin, RefreshCw, Sparkles, UserCheck } from 'lucide-react';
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
  const isQuote = note.note_type === 'quote';
  const isHighImportance = (note.importance ?? 0) >= 4;

  return (
    <article
      data-testid="memory-card"
      className="animate-memory-card rounded-3xl border border-[#A6E3E9] bg-[#CBF1F5]/95 p-6 shadow-[0_10px_28px_-14px_rgba(15,61,64,0.22)] transition hover:border-[#71C9CE]"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-full bg-[#E3FDFD] px-3 py-0.5 text-xs font-bold text-[#0F3D40] border border-[#A6E3E9]">
              {note.note_type || 'thought'}
            </span>
            {isPending ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-[#E3FDFD] px-3 py-0.5 text-xs font-semibold text-[#0F3D40] border border-[#FF2E63]/40">
                <Clock className="h-3 w-3 text-[#FF2E63]" />
                Details pending
              </span>
            ) : note.importance ? (
              <span
                className={`inline-flex items-center gap-1 rounded-full px-3 py-0.5 text-xs font-bold ${
                  isHighImportance
                    ? 'bg-[#FF2E63] text-white shadow-2xs'
                    : 'bg-[#71C9CE] text-[#0F3D40]'
                }`}
              >
                <Sparkles className="h-3 w-3" />
                Importance {note.importance}/5
              </span>
            ) : null}
            {note.is_pinned && (
              <span className="inline-flex items-center gap-1 rounded-full bg-[#FF2E63]/15 border border-[#FF2E63]/40 px-3 py-0.5 text-xs font-bold text-[#0F3D40]">
                <Pin className="h-3 w-3 text-[#FF2E63]" />
                Pinned
              </span>
            )}
          </div>
          <h3 className="mt-2.5 text-lg font-extrabold tracking-tight text-[#0F3D40]">
            {note.title || 'Saved memory'}
          </h3>
        </div>
        <span className="rounded-lg bg-[#E3FDFD] border border-[#A6E3E9] px-2 py-0.5 text-[11px] font-mono font-semibold text-[#0F3D40]/75">
          #{note.id.slice(0, 8)}
        </span>
      </div>

      {note.summary && (
        <p className="mt-2 text-sm leading-relaxed text-[#0F3D40]/90">{note.summary}</p>
      )}

      <blockquote
        className={`mt-3 rounded-2xl border-l-4 bg-[#E3FDFD] px-4 py-3.5 text-sm leading-relaxed text-[#0F3D40] whitespace-pre-wrap shadow-2xs ${
          isQuote ? 'border-[#FF2E63]' : 'border-[#71C9CE]'
        }`}
      >
        {note.raw_text}
      </blockquote>

      <dl className="mt-4 grid grid-cols-1 gap-2.5 text-xs text-[#0F3D40] sm:grid-cols-3">
        <div className="rounded-xl bg-[#E3FDFD]/90 px-3 py-2.5 border border-[#A6E3E9]/80">
          <dt className="flex items-center gap-1 font-semibold opacity-75">
            <UserCheck className="h-3.5 w-3.5 text-[#FF2E63]" />
            Author / Speaker
          </dt>
          <dd className="mt-1 font-bold">{note.author_or_speaker || 'Not mentioned'}</dd>
        </div>
        <div className="rounded-xl bg-[#E3FDFD]/90 px-3 py-2.5 border border-[#A6E3E9]/80">
          <dt className="flex items-center gap-1 font-semibold opacity-75">
            <BookOpen className="h-3.5 w-3.5 text-[#71C9CE]" />
            Source
          </dt>
          <dd className="mt-1 font-bold">{note.source_title || 'Not mentioned'}</dd>
        </div>
        <div className="rounded-xl bg-[#E3FDFD]/90 px-3 py-2.5 border border-[#A6E3E9]/80">
          <dt className="flex items-center gap-1 font-semibold opacity-75">
            <Clock className="h-3.5 w-3.5 text-[#0F3D40]/70" />
            Saved
          </dt>
          <dd className="mt-1 font-semibold">
            {savedLabel}
            {editedLabel && <span className="block opacity-75 font-normal">edited · {editedLabel}</span>}
          </dd>
        </div>
      </dl>

      {note.topics && note.topics.length > 0 && (
        <div className="mt-3.5 flex flex-wrap gap-1.5">
          {note.topics.map((topic) => (
            <span
              key={topic}
              className="rounded-full border border-[#A6E3E9] bg-[#E3FDFD] px-3 py-0.5 text-xs font-semibold text-[#0F3D40]"
            >
              #{topic}
            </span>
          ))}
        </div>
      )}

      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#A6E3E9]/50 text-xs text-[#0F3D40]/80">
        <span>
          {note.importance_reason ||
            (isPending ? 'Raw text safely stored; click Retry AI or add details manually.' : '')}
        </span>
        <div className="flex flex-wrap gap-2">
          {isPending && onRetryEnrichment && (
            <button
              type="button"
              onClick={() => onRetryEnrichment(note)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#FF2E63] px-3.5 py-1.5 font-bold text-white hover:bg-[#e02454] transition shadow-xs"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Retry AI extraction
            </button>
          )}
          {onEdit && (
            <button
              type="button"
              onClick={() => onEdit(note)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#A6E3E9] bg-[#E3FDFD] px-3.5 py-1.5 font-bold text-[#0F3D40] hover:border-[#FF2E63]/50 hover:bg-[#A6E3E9]/50 transition"
            >
              <Edit3 className="h-3.5 w-3.5" />
              Edit / Add details
            </button>
          )}
        </div>
      </div>
    </article>
  );
}
