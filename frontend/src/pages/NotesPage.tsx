import { useCallback, useEffect, useState } from 'react';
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
    <div className="mx-auto max-w-4xl space-y-6">
      <section className="rounded-3xl border border-[#A6E3E9] bg-[#CBF1F5] p-6 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-xl font-bold">{showTrash ? 'Trash' : 'Your Notes Timeline'}</h1>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowTrash((v) => !v)}
              className={`rounded-xl px-4 py-2 text-sm font-semibold border border-[#A6E3E9] transition ${
                showTrash ? 'bg-[#71C9CE]' : 'bg-[#E3FDFD] hover:bg-[#A6E3E9]/60'
              }`}
            >
              {showTrash ? 'View Active Notes' : 'Trash'}
            </button>
            <a
              href="/api/notes/export"
              download="project-qa1226-export.zip"
              className="rounded-xl bg-[#71C9CE] px-4 py-2 text-sm font-bold text-[#0F3D40] hover:bg-[#A6E3E9] transition"
            >
              Export my data
            </a>
          </div>
        </div>

        <div className="mt-4">
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter notes by text, title, author, or source..."
            className="w-full rounded-2xl border border-[#A6E3E9] bg-[#E3FDFD] px-4 py-2.5 text-sm text-[#0F3D40] focus:border-[#71C9CE] focus:outline-none"
          />
        </div>
        {showTrash && (
          <p className="mt-2 text-xs text-[#0F3D40]/80">
            Items in Trash are kept for 30 days and are only purged automatically after a recent verified backup is confirmed.
          </p>
        )}
      </section>

      {loading ? (
        <p className="text-center text-sm py-8">Loading notes...</p>
      ) : notes.length === 0 ? (
        <div className="rounded-3xl border border-[#A6E3E9] bg-[#CBF1F5]/70 p-8 text-center text-sm">
          {showTrash ? 'Trash is empty.' : 'No notes yet. Head to Capture to save your first memory.'}
        </div>
      ) : (
        <div className="space-y-4">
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
                    className="rounded-xl border border-[#A6E3E9] bg-[#CBF1F5] px-3 py-1.5 text-xs font-semibold hover:bg-[#A6E3E9]"
                  >
                    Move to Trash
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => void handleRestore(n.id)}
                      className="rounded-xl bg-[#71C9CE] px-3.5 py-1.5 text-xs font-bold hover:bg-[#A6E3E9]"
                    >
                      Restore
                    </button>
                    {confirmPermanentId === n.id ? (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handlePermanentDelete(n.id)}
                          className="rounded-xl bg-[#FF2E63] px-3.5 py-1.5 text-xs font-bold text-white hover:bg-[#e02454]"
                        >
                          Confirm Delete Permanently
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmPermanentId(null)}
                          className="text-xs underline"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmPermanentId(n.id)}
                        className="rounded-xl border border-[#A6E3E9] bg-[#CBF1F5] px-3 py-1.5 text-xs font-semibold hover:bg-[#A6E3E9]"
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
