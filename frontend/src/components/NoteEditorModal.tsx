import { useEffect, useState } from 'react';
import { ApiError, api } from '../api';
import type { Note, NoteRevision } from '../types';

interface NoteEditorModalProps {
  noteId: string;
  onClose: () => void;
  onUpdated: (note: Note) => void;
}

export function NoteEditorModal({ noteId, onClose, onUpdated }: NoteEditorModalProps) {
  const [note, setNote] = useState<Note | null>(null);
  const [tab, setTab] = useState<'text' | 'details' | 'history'>('text');
  const [rawText, setRawText] = useState('');
  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [noteType, setNoteType] = useState('thought');
  const [author, setAuthor] = useState('');
  const [sourceTitle, setSourceTitle] = useState('');
  const [sourceType, setSourceType] = useState('');
  const [topicsText, setTopicsText] = useState('');
  const [importance, setImportance] = useState<string>('3');
  const [isPinned, setIsPinned] = useState(false);

  const [revisions, setRevisions] = useState<NoteRevision[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const hydrate = (n: Note) => {
    setNote(n);
    setRawText(n.raw_text);
    setTitle(n.title || '');
    setSummary(n.summary || '');
    setNoteType(n.note_type || 'thought');
    setAuthor(n.author_or_speaker || '');
    setSourceTitle(n.source_title || '');
    setSourceType(n.source_type || '');
    setTopicsText((n.topics || []).join(', '));
    setImportance(n.importance ? String(n.importance) : '3');
    setIsPinned(n.is_pinned);
  };

  useEffect(() => {
    let active = true;
    setLoading(true);
    Promise.all([api.getNote(noteId), api.getRevisions(noteId)])
      .then(([nRes, rRes]) => {
        if (!active) return;
        hydrate(nRes.note);
        setRevisions(rRes.revisions);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Failed loading note.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [noteId]);

  const reloadRevisions = async () => {
    const rRes = await api.getRevisions(noteId);
    setRevisions(rRes.revisions);
  };

  const handleSaveText = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!note) return;
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      const res = await api.editNoteText(note.id, rawText, note.version);
      hydrate(res.note);
      await reloadRevisions();
      onUpdated(res.note);
      setMessage('Note text saved and re-indexing started.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not update note text.');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveDetails = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!note) return;
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      const topics = topicsText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 5);
      const res = await api.editNoteDetails(note.id, {
        expected_version: note.version,
        title: title || null,
        summary: summary || null,
        note_type: noteType,
        author_or_speaker: author || null,
        source_title: sourceTitle || null,
        source_type: sourceType || null,
        topics,
        importance: Number(importance) || 3,
        is_pinned: isPinned,
      });
      hydrate(res.note);
      await reloadRevisions();
      onUpdated(res.note);
      setMessage('Details updated and preserved from automatic overwrite.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not update details.');
    } finally {
      setSaving(false);
    }
  };

  const handleRestoreRevision = async (revId: string) => {
    if (!note) return;
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      const res = await api.restoreRevision(note.id, revId, note.version);
      hydrate(res.note);
      await reloadRevisions();
      onUpdated(res.note);
      setMessage('Restored selected revision as a new version.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Restore failed.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Edit memory"
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#0F3D40]/40 p-4 backdrop-blur-xs"
    >
      <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-3xl border border-[#A6E3E9] bg-[#E3FDFD] p-6 shadow-xl text-[#0F3D40]">
        <div className="flex items-center justify-between gap-3 border-b border-[#A6E3E9] pb-3">
          <div>
            <h2 className="text-lg font-bold">Edit Memory</h2>
            {note && (
              <p className="text-xs text-[#0F3D40]/75">
                Version {note.version} · Saved {new Date(note.created_at).toLocaleString()}
                {note.updated_at ? ` · Edited ${new Date(note.updated_at).toLocaleString()}` : ''}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-[#A6E3E9] bg-[#CBF1F5] px-3 py-1.5 text-sm font-semibold hover:bg-[#A6E3E9]"
          >
            Close
          </button>
        </div>

        <div className="mt-4 flex gap-2 border-b border-[#A6E3E9] pb-3 text-sm font-semibold">
          <button
            type="button"
            onClick={() => setTab('text')}
            className={`rounded-xl px-3.5 py-1.5 ${tab === 'text' ? 'bg-[#71C9CE]' : 'bg-[#CBF1F5] hover:bg-[#A6E3E9]/60'}`}
          >
            Edit text
          </button>
          <button
            type="button"
            onClick={() => setTab('details')}
            className={`rounded-xl px-3.5 py-1.5 ${tab === 'details' ? 'bg-[#71C9CE]' : 'bg-[#CBF1F5] hover:bg-[#A6E3E9]/60'}`}
          >
            Edit details
          </button>
          <button
            type="button"
            onClick={() => setTab('history')}
            className={`rounded-xl px-3.5 py-1.5 ${tab === 'history' ? 'bg-[#71C9CE]' : 'bg-[#CBF1F5] hover:bg-[#A6E3E9]/60'}`}
          >
            History ({revisions.length})
          </button>
        </div>

        {error && (
          <div role="alert" className="mt-4 rounded-xl border border-[#0F3D40]/30 bg-[#CBF1F5] p-3 text-sm font-semibold">
            {error}
          </div>
        )}
        {message && (
          <div className="mt-4 rounded-xl border border-[#71C9CE] bg-[#CBF1F5] p-3 text-sm font-medium">
            {message}
          </div>
        )}

        {loading ? (
          <p className="py-8 text-center text-sm">Loading memory...</p>
        ) : tab === 'text' ? (
          <form onSubmit={handleSaveText} className="mt-4 space-y-4">
            <textarea
              aria-label="Note raw text"
              rows={7}
              maxLength={10000}
              required
              value={rawText}
              onChange={(e) => setRawText(e.target.value)}
              className="w-full rounded-2xl border border-[#A6E3E9] bg-[#CBF1F5]/50 p-4 text-sm leading-relaxed focus:border-[#71C9CE] focus:outline-none"
            />
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={saving}
                className="rounded-xl bg-[#71C9CE] px-5 py-2 font-bold hover:bg-[#A6E3E9] disabled:opacity-60"
              >
                {saving ? 'Saving...' : 'Save text'}
              </button>
            </div>
          </form>
        ) : tab === 'details' ? (
          <form onSubmit={handleSaveDetails} className="mt-4 space-y-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-semibold mb-1">Title</label>
                <input
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className="w-full rounded-xl border border-[#A6E3E9] bg-[#CBF1F5]/60 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">Note type</label>
                <select
                  value={noteType}
                  onChange={(e) => setNoteType(e.target.value)}
                  className="w-full rounded-xl border border-[#A6E3E9] bg-[#CBF1F5]/60 px-3 py-2 text-sm"
                >
                  <option value="thought">thought</option>
                  <option value="quote">quote</option>
                  <option value="podcast-note">podcast-note</option>
                  <option value="video-note">video-note</option>
                  <option value="idea">idea</option>
                  <option value="other">other</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">Author / Speaker</label>
                <input
                  value={author}
                  onChange={(e) => setAuthor(e.target.value)}
                  placeholder="Leave blank if none"
                  className="w-full rounded-xl border border-[#A6E3E9] bg-[#CBF1F5]/60 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">Source title</label>
                <input
                  value={sourceTitle}
                  onChange={(e) => setSourceTitle(e.target.value)}
                  placeholder="Book, podcast, video..."
                  className="w-full rounded-xl border border-[#A6E3E9] bg-[#CBF1F5]/60 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">Source type</label>
                <input
                  value={sourceType}
                  onChange={(e) => setSourceType(e.target.value)}
                  placeholder="book, podcast, video, article"
                  className="w-full rounded-xl border border-[#A6E3E9] bg-[#CBF1F5]/60 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">Importance (1-5)</label>
                <select
                  value={importance}
                  onChange={(e) => setImportance(e.target.value)}
                  className="w-full rounded-xl border border-[#A6E3E9] bg-[#CBF1F5]/60 px-3 py-2 text-sm"
                >
                  {[1, 2, 3, 4, 5].map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1">Summary</label>
              <textarea
                rows={2}
                value={summary}
                onChange={(e) => setSummary(e.target.value)}
                className="w-full rounded-xl border border-[#A6E3E9] bg-[#CBF1F5]/60 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1">Topics (comma separated, max 5)</label>
              <input
                value={topicsText}
                onChange={(e) => setTopicsText(e.target.value)}
                className="w-full rounded-xl border border-[#A6E3E9] bg-[#CBF1F5]/60 px-3 py-2 text-sm"
              />
            </div>
            <label className="flex items-center gap-2 text-sm font-medium pt-1">
              <input
                type="checkbox"
                checked={isPinned}
                onChange={(e) => setIsPinned(e.target.checked)}
                className="h-4 w-4 accent-[#71C9CE]"
              />
              Pin on Memory Map
            </label>
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={saving}
                className="rounded-xl bg-[#71C9CE] px-5 py-2 font-bold hover:bg-[#A6E3E9] disabled:opacity-60"
              >
                {saving ? 'Saving...' : 'Save details'}
              </button>
            </div>
          </form>
        ) : (
          <div className="mt-4 space-y-3">
            {revisions.map((rev) => (
              <div
                key={rev.id}
                className="rounded-2xl border border-[#A6E3E9] bg-[#CBF1F5]/70 p-4 text-sm"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold">
                    Version {rev.version} · {rev.change_reason}
                  </span>
                  <span className="text-xs opacity-75">
                    {new Date(rev.created_at).toLocaleString()}
                  </span>
                </div>
                <p className="mt-2 whitespace-pre-wrap rounded-xl bg-[#E3FDFD] p-3 text-xs">
                  {rev.raw_text}
                </p>
                <div className="mt-2 flex items-center justify-between text-xs">
                  <span className="font-mono opacity-65">sha256: {rev.raw_checksum.slice(0, 12)}...</span>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => handleRestoreRevision(rev.id)}
                    className="rounded-lg bg-[#71C9CE] px-3 py-1 font-bold hover:bg-[#A6E3E9]"
                  >
                    Restore this version
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
