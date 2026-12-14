import { useCallback, useEffect, useState } from 'react';
import { BookOpen, Clock3, Download, RefreshCw, RotateCcw, Search, Trash2 } from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { MemoryCard } from '../components/MemoryCard';
import { NoteEditorModal } from '../components/NoteEditorModal';
import { broadcastNoteSync, subscribeNoteSync } from '../sync';
import type { Note } from '../types';

interface NotesPageProps {
  onNotesChanged: () => void;
}

export function NotesPage({ onNotesChanged }: NotesPageProps) {
  const [searchParams, setSearchParams] = useSearchParams();
  const [notes, setNotes] = useState<Note[]>([]);
  const [search, setSearch] = useState('');
  const [pendingCount, setPendingCount] = useState(0);
  const [retryingAll, setRetryingAll] = useState(false);
  const [retryNotice, setRetryNotice] = useState<string | null>(null);
  const [showTrash, setShowTrash] = useState(false);
  const [pendingOnly, setPendingOnly] = useState<boolean>(() => searchParams.get('filter') === 'pending');
  const [loading, setLoading] = useState(true);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmPermanentId, setConfirmPermanentId] = useState<string | null>(null);

  useEffect(() => {
    if (searchParams.get('filter') === 'pending') {
      setShowTrash(false);
      setPendingOnly(true);
    }
  }, [searchParams]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.listNotes({
        q: search || undefined,
        enrichment_status: !showTrash && pendingOnly ? 'pending_queue' : undefined,
        trash: showTrash,
      });
      setNotes(res.notes);
      setPendingCount(res.pending_count ?? 0);
    } finally {
      setLoading(false);
    }
  }, [search, showTrash, pendingOnly]);

  useEffect(() => {
    const t = window.setTimeout(() => void load(), 150);
    return () => window.clearTimeout(t);
  }, [load]);

  const hasInFlightNotes = notes.some(
    (n) => n.enrichment_status === 'pending' || n.enrichment_status === 'processing',
  );

  useEffect(() => {
    if (showTrash || !hasInFlightNotes) return;
    const id = window.setInterval(() => {
      void load();
    }, 2500);
    return () => window.clearInterval(id);
  }, [showTrash, hasInFlightNotes, load]);

  useEffect(() => {
    const unsub = subscribeNoteSync(() => {
      void load();
      onNotesChanged();
    });
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void load();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      unsub();
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [load, onNotesChanged]);

  const handleMoveToTrash = async (id: string) => {
    await api.moveToTrash(id);
    await load();
    onNotesChanged();
    broadcastNoteSync('note_updated', id);
  };

  const handleRestore = async (id: string) => {
    await api.restoreFromTrash(id);
    await load();
    onNotesChanged();
    broadcastNoteSync('note_updated', id);
  };

  const handlePermanentDelete = async (id: string) => {
    await api.deletePermanently(id);
    setConfirmPermanentId(null);
    await load();
    onNotesChanged();
    broadcastNoteSync('note_updated', id);
  };

  const handleRetryEnrichment = async (note: Note) => {
    await api.retryEnrichment(note.id);
    setRetryNotice('Queued Gemma 4 enrichment cleanly.');
    broadcastNoteSync('note_queued', note.id);
    window.setTimeout(() => void load(), 900);
  };

  const handleRetryAllPending = async () => {
    setRetryingAll(true);
    setRetryNotice(null);
    try {
      const res = await api.retryAllPending();
      setRetryNotice(`Re-queued ${res.queued} pending note(s) for local Gemma 4 enrichment.`);
      broadcastNoteSync('note_queued');
      window.setTimeout(() => void load(), 1200);
    } finally {
      setRetryingAll(false);
    }
  };

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <section className="surface-card rounded-3xl border border-[#A6E3E9] dark:border-zinc-800 p-6 sm:p-7 shadow-[0_14px_34px_-16px_rgba(15,61,64,0.18)] dark:shadow-none">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#A6E3E9]/60 dark:border-zinc-800">
          <div className="flex items-center gap-2.5">
            <span className="inline-flex h-7 w-7 items-center justify-center rounded-xl bg-[#FF2E63]/12 text-[#FF2E63]">
              {showTrash ? (
                <Trash2 className="h-4 w-4" />
              ) : pendingOnly ? (
                <Clock3 className="h-4 w-4" />
              ) : (
                <BookOpen className="h-4 w-4" />
              )}
            </span>
            <h1 className="text-lg font-extrabold tracking-tight text-[#0F3D40] dark:text-zinc-100">
              {showTrash ? 'Trash' : pendingOnly ? 'Pending AI Queue' : 'Your Notes Timeline'}
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                const next = !pendingOnly;
                setShowTrash(false);
                setPendingOnly(next);
                setSearchParams(next ? { filter: 'pending' } : {});
              }}
              className={`inline-flex h-9 items-center gap-1.5 rounded-xl border px-3.5 text-xs font-bold transition ${
                !showTrash && pendingOnly
                  ? 'border-[#FF2E63]/50 bg-[#FF2E63]/10 text-[#FF2E63]'
                  : 'border-[#A6E3E9] dark:border-zinc-800 bg-white dark:bg-[#141418] text-[#0F3D40] dark:text-zinc-100 hover:border-[#FF2E63]/40'
              }`}
            >
              <Clock3 className="h-3.5 w-3.5" />
              <span>Pending AI{pendingCount > 0 ? ` (${pendingCount})` : ''}</span>
            </button>
            {!showTrash && pendingCount > 0 && (
              <button
                type="button"
                disabled={retryingAll}
                onClick={() => void handleRetryAllPending()}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[#FF2E63]/40 bg-[#FF2E63]/10 px-3.5 text-xs font-bold text-[#FF2E63] hover:bg-[#FF2E63] hover:text-white transition disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${retryingAll ? 'animate-spin' : ''}`} />
                {retryingAll ? 'Queueing...' : `Re-run Gemma 4 (${pendingCount})`}
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setShowTrash((v) => !v);
                setPendingOnly(false);
                setSearchParams({});
              }}
              className={`inline-flex h-9 items-center gap-1.5 rounded-xl border px-4 text-xs font-bold transition ${
                showTrash
                  ? 'border-[#FF2E63]/50 bg-[#FF2E63]/10 text-[#FF2E63]'
                  : 'border-[#A6E3E9] dark:border-zinc-800 bg-white dark:bg-[#141418] text-[#0F3D40] dark:text-zinc-100 hover:border-[#FF2E63]/40'
              }`}
            >
              <Trash2 className="h-3.5 w-3.5" />
              {showTrash ? 'View Active Notes' : 'Trash'}
            </button>
            <a
              href="/api/notes/export"
              download="project-qa1226-export.zip"
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#FF2E63] px-4 text-xs font-bold text-white shadow-xs hover:bg-[#e02454] transition"
            >
              <Download className="h-3.5 w-3.5" />
              Export my data
            </a>
          </div>
        </div>

        <div className="relative mt-4">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#0F3D40]/45 dark:text-zinc-500" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter notes by text, title, author, or source..."
            className="h-10 w-full rounded-2xl border border-[#A6E3E9] dark:border-zinc-800 bg-white dark:bg-[#09090B] pl-10 pr-4 text-sm text-[#0F3D40] dark:text-zinc-100 placeholder:text-[#0F3D40]/45 dark:placeholder:text-zinc-500 focus:border-[#FF2E63] focus:outline-none focus:ring-4 focus:ring-[#FF2E63]/10"
          />
        </div>
        {showTrash && (
          <p className="mt-2.5 text-xs text-[#0F3D40]/75 dark:text-zinc-400">
            Items in Trash are kept for 30 days and are only purged automatically after a recent verified backup is confirmed.
          </p>
        )}
        {retryNotice && !showTrash && (
          <p className="mt-2.5 text-xs font-semibold text-[#FF2E63]">{retryNotice}</p>
        )}
      </section>

      {loading ? (
        <p className="text-center text-sm py-8 font-medium">Loading notes...</p>
      ) : notes.length === 0 ? (
        <div className="surface-card rounded-3xl border border-[#A6E3E9] dark:border-zinc-800 p-8 text-center text-sm font-medium">
          {showTrash
            ? 'Trash is empty.'
            : pendingOnly
              ? 'No pending notes — all memories are enriched with local AI.'
              : 'No notes yet. Head to Capture to save your first memory.'}
        </div>
      ) : (
        <div className="space-y-5">
          {notes.map((n) => (
            <div key={n.id} className="space-y-2">
              <MemoryCard
                note={n}
                onEdit={showTrash ? undefined : (item) => setEditingId(item.id)}
                onRetryEnrichment={showTrash ? undefined : (item) => void handleRetryEnrichment(item)}
              />
              <div className="flex justify-end gap-2 px-2">
                {!showTrash ? (
                  <button
                    type="button"
                    onClick={() => void handleMoveToTrash(n.id)}
                    className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-[#A6E3E9] dark:border-zinc-800 bg-white/85 dark:bg-[#141418] px-3 text-xs font-bold text-[#0F3D40]/80 dark:text-zinc-300 hover:border-[#FF2E63]/50 hover:text-[#FF2E63] transition"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Move to Trash
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => void handleRestore(n.id)}
                      className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-[#71C9CE] dark:bg-[#18181D] px-3.5 text-xs font-bold text-[#0F3D40] dark:text-zinc-100 hover:bg-[#A6E3E9] dark:hover:bg-[#24242C] transition"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      Restore
                    </button>
                    {confirmPermanentId === n.id ? (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handlePermanentDelete(n.id)}
                          className="h-8 rounded-xl bg-[#FF2E63] px-3.5 text-xs font-bold text-white hover:bg-[#e02454] transition"
                        >
                          Confirm Delete Permanently
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmPermanentId(null)}
                          className="text-xs font-semibold underline px-1"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmPermanentId(n.id)}
                        className="h-8 rounded-xl border border-[#FF2E63]/35 bg-white dark:bg-[#141418] px-3 text-xs font-bold text-[#FF2E63] hover:bg-[#FF2E63]/10 transition"
                      >
                        Delete permanently
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {editingId && (
        <NoteEditorModal
          noteId={editingId}
          onClose={() => setEditingId(null)}
          onUpdated={() => {
            void load();
            onNotesChanged();
            broadcastNoteSync('note_updated', editingId);
          }}
        />
      )}
    </div>
  );
}
