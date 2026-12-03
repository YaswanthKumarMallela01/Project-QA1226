import { useCallback, useEffect, useState } from 'react';
import { BookOpen, Download, RotateCcw, Search, Trash2 } from 'lucide-react';
import { api } from '../api';
import { MemoryCard } from '../components/MemoryCard';
import { NoteEditorModal } from '../components/NoteEditorModal';
import type { Note } from '../types';

interface NotesPageProps {
  onNotesChanged: () => void;
}

export function NotesPage({ onNotesChanged }: NotesPageProps) {
  const [notes, setNotes] = useState<Note[]>([]);
  const [search, setSearch] = useState('');
  const [showTrash, setShowTrash] = useState(false);
  const [loading, setLoading] = useState(true);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmPermanentId, setConfirmPermanentId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.listNotes({ q: search || undefined, trash: showTrash });
      setNotes(res.notes);
    } finally {
      setLoading(false);
    }
  }, [search, showTrash]);

  useEffect(() => {
    const t = window.setTimeout(() => void load(), 150);
    return () => window.clearTimeout(t);
  }, [load]);

  const handleMoveToTrash = async (id: string) => {
    await api.moveToTrash(id);
    await load();
    onNotesChanged();
  };

  const handleRestore = async (id: string) => {
    await api.restoreFromTrash(id);
    await load();
    onNotesChanged();
  };

  const handlePermanentDelete = async (id: string) => {
    await api.deletePermanently(id);
    setConfirmPermanentId(null);
    await load();
    onNotesChanged();
  };

  const handleRetryEnrichment = async (note: Note) => {
    await api.retryEnrichment(note.id);
    window.setTimeout(() => void load(), 800);
  };

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <section className="surface-card rounded-3xl border border-[#A6E3E9] dark:border-[#1D4F56] p-6 sm:p-7 shadow-[0_14px_34px_-16px_rgba(15,61,64,0.18)]">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#A6E3E9]/60 dark:border-[#1D4F56]">
          <div className="flex items-center gap-2.5">
            <span className="inline-flex h-7 w-7 items-center justify-center rounded-xl bg-[#FF2E63]/12 text-[#FF2E63]">
              {showTrash ? <Trash2 className="h-4 w-4" /> : <BookOpen className="h-4 w-4" />}
            </span>
            <h1 className="text-lg font-extrabold tracking-tight text-[#0F3D40] dark:text-[#E3FDFD]">
              {showTrash ? 'Trash' : 'Your Notes Timeline'}
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowTrash((v) => !v)}
              className={`inline-flex h-9 items-center gap-1.5 rounded-xl border px-4 text-xs font-bold transition ${
                showTrash
                  ? 'border-[#FF2E63]/50 bg-[#FF2E63]/10 text-[#FF2E63]'
                  : 'border-[#A6E3E9] dark:border-[#1D4F56] bg-white dark:bg-[#081F23] text-[#0F3D40] dark:text-[#E3FDFD] hover:border-[#FF2E63]/40'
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
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#0F3D40]/45 dark:text-[#A6E3E9]/50" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter notes by text, title, author, or source..."
            className="h-10 w-full rounded-2xl border border-[#A6E3E9] dark:border-[#1D4F56] bg-white dark:bg-[#081F23] pl-10 pr-4 text-sm text-[#0F3D40] dark:text-[#E3FDFD] placeholder:text-[#0F3D40]/45 dark:placeholder:text-[#A6E3E9]/45 focus:border-[#FF2E63] focus:outline-none focus:ring-4 focus:ring-[#FF2E63]/10"
          />
        </div>
        {showTrash && (
          <p className="mt-2.5 text-xs text-[#0F3D40]/75 dark:text-[#A6E3E9]/75">
            Items in Trash are kept for 30 days and are only purged automatically after a recent verified backup is confirmed.
          </p>
        )}
      </section>

      {loading ? (
        <p className="text-center text-sm py-8 font-medium">Loading notes...</p>
      ) : notes.length === 0 ? (
        <div className="surface-card rounded-3xl border border-[#A6E3E9] dark:border-[#1D4F56] p-8 text-center text-sm font-medium">
          {showTrash ? 'Trash is empty.' : 'No notes yet. Head to Capture to save your first memory.'}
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
                    className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-[#A6E3E9] dark:border-[#1D4F56] bg-white/85 dark:bg-[#081F23] px-3 text-xs font-bold text-[#0F3D40]/80 dark:text-[#A6E3E9] hover:border-[#FF2E63]/50 hover:text-[#FF2E63] transition"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Move to Trash
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => void handleRestore(n.id)}
                      className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-[#71C9CE] dark:bg-[#143D44] px-3.5 text-xs font-bold text-[#0F3D40] dark:text-[#E3FDFD] hover:bg-[#A6E3E9] dark:hover:bg-[#1B4D56] transition"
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
                        className="h-8 rounded-xl border border-[#FF2E63]/35 bg-white dark:bg-[#081F23] px-3 text-xs font-bold text-[#FF2E63] hover:bg-[#FF2E63]/10 transition"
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
          }}
        />
      )}
    </div>
  );
}
