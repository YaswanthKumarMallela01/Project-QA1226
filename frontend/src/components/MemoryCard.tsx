import { BookOpen, Clock, Edit3, ExternalLink, Pin, RefreshCw, Sparkles, UserCheck } from 'lucide-react';
import { RichText } from './RichText';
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
      className="animate-memory-card surface-card flex h-full flex-col justify-between rounded-3xl border border-[#A6E3E9] dark:border-zinc-800 p-6 shadow-[0_12px_30px_-16px_rgba(15,61,64,0.18)] dark:shadow-none transition hover:-translate-y-0.5 hover:border-[#71C9CE] dark:hover:border-[#FF2E63]/50 hover:shadow-[0_16px_36px_-14px_rgba(15,61,64,0.22)]"
    >
      <div className="space-y-3.5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-[#CBF1F5] px-3 py-0.5 text-[11px] font-bold uppercase tracking-wide text-[#0F3D40] border border-[#A6E3E9] dark:bg-[#141418] dark:text-zinc-200 dark:border-zinc-700">
                {note.note_type || 'thought'}
              </span>
              {isPending ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-[#FF2E63]/10 px-3 py-0.5 text-[11px] font-bold text-[#FF2E63] border border-[#FF2E63]/35 dark:bg-[#FF2E63]/15">
                  <Clock className="h-3 w-3" />
                  Details pending
                </span>
              ) : note.importance ? (
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-3 py-0.5 text-[11px] font-bold ${
                    isHighImportance
                      ? 'bg-[#FF2E63] text-white shadow-2xs'
                      : 'bg-[#71C9CE]/85 text-[#0F3D40] dark:bg-zinc-800 dark:text-zinc-200'
                  }`}
                >
                  <Sparkles className="h-3 w-3" />
                  Importance {note.importance}/5
                </span>
              ) : null}
              {note.is_pinned && (
                <span className="inline-flex items-center gap-1 rounded-full bg-[#FF2E63]/12 border border-[#FF2E63]/40 px-3 py-0.5 text-[11px] font-bold text-[#FF2E63]">
                  <Pin className="h-3 w-3" />
                  Pinned
                </span>
              )}
            </div>
            <h3 className="text-lg font-extrabold tracking-tight text-[#0F3D40] dark:text-zinc-100 leading-snug">
              {note.title || 'Saved memory'}
            </h3>
          </div>
          <span className="shrink-0 rounded-lg bg-[#E3FDFD] border border-[#A6E3E9] px-2.5 py-1 text-[11px] font-mono font-bold text-[#0F3D40]/70 dark:bg-[#111115] dark:border-zinc-800 dark:text-zinc-400">
            #{note.id.slice(0, 8)}
          </span>
        </div>

        {note.summary && (
          <RichText text={note.summary} className="text-sm text-[#0F3D40]/85 dark:text-zinc-300" />
        )}

        <blockquote
          className={`rounded-2xl border-l-4 bg-[#E3FDFD]/75 px-4 py-3.5 text-sm leading-relaxed text-[#0F3D40] whitespace-pre-wrap border border-y-[#A6E3E9]/50 border-r-[#A6E3E9]/50 dark:bg-black dark:text-zinc-100 dark:border-y-zinc-800 dark:border-r-zinc-800 ${
            isQuote ? 'border-l-[#FF2E63]' : 'border-l-[#71C9CE] dark:border-l-zinc-500'
          }`}
        >
          {note.raw_text}
        </blockquote>

        <dl className="grid grid-cols-1 gap-2.5 text-xs text-[#0F3D40] dark:text-zinc-100 sm:grid-cols-3">
          <div className="rounded-2xl bg-[#CBF1F5]/45 px-3.5 py-2.5 border border-[#A6E3E9]/70 dark:bg-[#111115] dark:border-zinc-800">
            <dt className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-[#0F3D40]/65 dark:text-zinc-400">
              <UserCheck className="h-3.5 w-3.5 text-[#FF2E63]" />
              Author / Speaker
            </dt>
            <dd className="mt-1 font-bold text-[#0F3D40] dark:text-zinc-100 truncate" title={note.author_or_speaker || 'Not mentioned'}>
              {note.author_or_speaker || 'Not mentioned'}
            </dd>
          </div>
          <div className="rounded-2xl bg-[#CBF1F5]/45 px-3.5 py-2.5 border border-[#A6E3E9]/70 dark:bg-[#111115] dark:border-zinc-800">
            <dt className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-[#0F3D40]/65 dark:text-zinc-400">
              <BookOpen className="h-3.5 w-3.5 text-[#71C9CE] dark:text-zinc-400" />
              Source
            </dt>
            <dd className="mt-1 font-bold text-[#0F3D40] dark:text-zinc-100 truncate" title={note.source_title || note.source_url || 'Not mentioned'}>
              {note.source_title || (note.source_url ? 'Source link' : 'Not mentioned')}
            </dd>
            {note.source_url && (
              <a
                href={note.source_url}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-1 inline-flex max-w-full items-center gap-1 text-[11px] font-bold text-[#FF2E63] hover:underline truncate"
                title={note.source_url}
              >
                <ExternalLink className="h-3 w-3 shrink-0" />
                <span className="truncate">{note.source_url.replace(/^https?:\/\//i, '')}</span>
              </a>
            )}
          </div>
          <div className="rounded-2xl bg-[#CBF1F5]/45 px-3.5 py-2.5 border border-[#A6E3E9]/70 dark:bg-[#111115] dark:border-zinc-800">
            <dt className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-[#0F3D40]/65 dark:text-zinc-400">
              <Clock className="h-3.5 w-3.5 text-[#0F3D40]/65 dark:text-zinc-400" />
              Saved
            </dt>
            <dd className="mt-1 font-semibold text-[#0F3D40] dark:text-zinc-100">
              {savedLabel}
              {editedLabel && <span className="block text-[11px] opacity-70 font-normal">edited · {editedLabel}</span>}
            </dd>
          </div>
        </dl>

        {note.topics && note.topics.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {note.topics.map((topic) => (
              <span
                key={topic}
                className="rounded-full border border-[#A6E3E9] bg-[#E3FDFD] px-3 py-0.5 text-xs font-semibold text-[#0F3D40] dark:border-zinc-800 dark:bg-[#111115] dark:text-zinc-300"
              >
                #{topic}
              </span>
            ))}
          </div>
        )}
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-[#A6E3E9]/60 dark:border-zinc-800 text-xs text-[#0F3D40]/75 dark:text-zinc-400">
        <span className="min-w-0 flex-1">
          {note.importance_reason ||
            (isPending ? 'Raw text safely stored; click Retry AI or add details manually.' : '')}
        </span>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {isPending && onRetryEnrichment && (
            <button
              type="button"
              onClick={() => onRetryEnrichment(note)}
              className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-[#FF2E63] px-3.5 font-bold text-white hover:bg-[#e02454] transition shadow-2xs"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Re-run Gemma 4
            </button>
          )}
          {onEdit && (
            <button
              type="button"
              onClick={() => onEdit(note)}
              className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-[#A6E3E9] bg-white px-3.5 font-bold text-[#0F3D40] hover:border-[#FF2E63]/50 hover:text-[#FF2E63] dark:border-zinc-800 dark:bg-[#141418] dark:text-zinc-200 dark:hover:border-[#FF2E63]/60 dark:hover:text-[#FF2E63] transition"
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
