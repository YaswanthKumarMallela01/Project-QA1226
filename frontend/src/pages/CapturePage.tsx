import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { MemoryCard } from '../components/MemoryCard';
import type { Note, UserInfo } from '../types';

const STAGES = [
  'Saving',
  'Embedding',
  'Extracting details',
  'Linking to your memory map',
  'Stored',
] as const;

interface CapturePageProps {
  user: UserInfo;
  onNoteSaved: () => void;
}

export function CapturePage({ user, onNoteSaved }: CapturePageProps) {
  const draftKey = `qa1226_draft_${user.id}`;
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const retryTimerRef = useRef<number | null>(null);
  const textRef = useRef<string>('');

  const [text, setText] = useState<string>(() => {
    try {
      return window.localStorage.getItem(draftKey) || '';
    } catch {
      return '';
    }
  });
  textRef.current = text;
  const [saving, setSaving] = useState(false);
  const [retryStatus, setRetryStatus] = useState<string | null>(null);
  const [activeStage, setActiveStage] = useState<string | null>(null);
  const [stageNotice, setStageNotice] = useState<string | null>(null);
  const [savedCard, setSavedCard] = useState<Note | null>(null);

  // Auto-focus writing box on mount and restore draft
  useEffect(() => {
    textareaRef.current?.focus();
    return () => {
      if (retryTimerRef.current) {
        window.clearTimeout(retryTimerRef.current);
      }
    };
  }, []);

  // Global "/" shortcut focuses the writing box when not typing in another field
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== '/') return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) {
        return;
      }
      e.preventDefault();
      textareaRef.current?.focus();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const updateDraft = (next: string) => {
    setText(next);
    textRef.current = next;
    if (retryTimerRef.current) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    try {
      if (next) {
        window.localStorage.setItem(draftKey, next);
      } else {
        window.localStorage.removeItem(draftKey);
      }
    } catch {
      // Ignore storage quota or private browsing errors
    }
  };

  const subscribeToProgress = useCallback(
    (initialNote: Note) => {
      setSavedCard(initialNote);
      setActiveStage('Saving');
      setStageNotice(null);

      try {
        const es = new EventSource(`/api/notes/${initialNote.id}/stream`, {
          withCredentials: true,
        });
        es.addEventListener('progress', (event) => {
          try {
            const data = JSON.parse((event as MessageEvent).data);
            if (data.stage) {
              setActiveStage(data.stage);
            }
            if (data.message) {
              setStageNotice(data.message);
            }
            if (data.note) {
              setSavedCard(data.note);
            }
            if (data.stage === 'Stored') {
              es.close();
              onNoteSaved();
            }
          } catch {
            // ignore parse hiccup
          }
        });
        es.onerror = () => {
          es.close();
          // Fetch latest note state gracefully if SSE closes early
          void api
            .getNote(initialNote.id)
            .then((res) => {
              setSavedCard(res.note);
              setActiveStage('Stored');
              onNoteSaved();
            })
            .catch(() => {});
        };
      } catch {
        setActiveStage('Stored');
        onNoteSaved();
      }
    },
    [onNoteSaved],
  );

  const attemptSave = useCallback(
    async (payloadText: string, retryDelayMs = 2000) => {
      if (!payloadText.trim()) return;
      if (retryTimerRef.current) {
        window.clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
      setSaving(true);
      setRetryStatus(null);
      setActiveStage('Saving');

      try {
        const res = await api.captureNote(payloadText);
        // Server confirmed DB commit -> ONLY NOW clear localStorage draft & box
        try {
          window.localStorage.removeItem(draftKey);
        } catch {
          // ignore
        }
        setText('');
        setSaving(false);
        setRetryStatus(null);
        subscribeToProgress(res.note);
        onNoteSaved();
      } catch {
        // Keep text in box and localStorage; never lose draft; retry automatically
        setSaving(false);
        setActiveStage(null);
        setRetryStatus('Not saved yet - retrying');
        const nextDelay = Math.min(30000, retryDelayMs * 2);
        retryTimerRef.current = window.setTimeout(() => {
          void attemptSave(textRef.current || payloadText, nextDelay);
        }, retryDelayMs);
      }
    },
    [draftKey, onNoteSaved, subscribeToProgress],
  );

  const handleSubmit = (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!text.trim() || saving) return;
    void attemptSave(text);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  const stageIndex = activeStage ? STAGES.indexOf(activeStage as (typeof STAGES)[number]) : -1;

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <section className="rounded-3xl border border-[#A6E3E9] bg-[#CBF1F5] p-6 sm:p-8 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <h1 className="text-xl font-bold text-[#0F3D40]">Capture a memory</h1>
          <span className="text-xs text-[#0F3D40]/75">
            Press <kbd className="rounded bg-[#E3FDFD] px-1.5 py-0.5 border border-[#A6E3E9]">/</kbd> to focus ·{' '}
            <kbd className="rounded bg-[#E3FDFD] px-1.5 py-0.5 border border-[#A6E3E9]">Enter</kbd> to save ·{' '}
            <kbd className="rounded bg-[#E3FDFD] px-1.5 py-0.5 border border-[#A6E3E9]">Shift+Enter</kbd> newline
          </span>
        </div>

        <form onSubmit={handleSubmit}>
          <textarea
            ref={textareaRef}
            aria-label="Write a thought, quote, or note"
            value={text}
            maxLength={10000}
            rows={5}
            onChange={(e) => updateDraft(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Write a thought, quote, podcast insight, or idea..."
            className="w-full resize-y rounded-2xl border border-[#A6E3E9] bg-[#E3FDFD] p-4 text-base leading-relaxed text-[#0F3D40] placeholder:text-[#0F3D40]/50 focus:border-[#71C9CE] focus:outline-none focus:ring-2 focus:ring-[#71C9CE]/40"
          />

          <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3 text-xs text-[#0F3D40]/80">
              <span>{text.length.toLocaleString()} / 10,000</span>
              {retryStatus && (
                <span role="status" className="rounded-full bg-[#E3FDFD] border border-[#A6E3E9] px-3 py-1 font-semibold">
                  {retryStatus}
                </span>
              )}
            </div>

            <button
              type="submit"
              disabled={!text.trim() || saving}
              className="rounded-xl bg-[#71C9CE] px-5 py-2.5 text-sm font-bold text-[#0F3D40] hover:bg-[#A6E3E9] transition disabled:opacity-50"
            >
              {saving ? 'Saving...' : 'Save memory'}
            </button>
          </div>
        </form>

        {activeStage && (
          <div className="mt-5 rounded-2xl border border-[#A6E3E9] bg-[#E3FDFD] p-4" aria-live="polite">
            <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
              {STAGES.map((stage, idx) => {
                const done = stageIndex > idx || (stage === 'Stored' && activeStage === 'Stored');
                const current = stage === activeStage && activeStage !== 'Stored';
                return (
                  <span
                    key={stage}
                    className={`rounded-full px-3 py-1 transition ${
                      done
                        ? 'bg-[#71C9CE] text-[#0F3D40]'
                        : current
                          ? 'bg-[#A6E3E9] text-[#0F3D40]'
                          : 'bg-[#CBF1F5] text-[#0F3D40]/60'
                    }`}
                  >
                    {stage}
                  </span>
                );
              })}
            </div>
            {stageNotice && <p className="mt-2 text-xs text-[#0F3D40]/85">{stageNotice}</p>}
          </div>
        )}
      </section>

      {savedCard && <MemoryCard note={savedCard} />}
    </div>
  );
}
