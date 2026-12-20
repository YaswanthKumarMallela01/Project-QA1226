import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  History,
  Lock,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  User as UserIcon,
} from 'lucide-react';
import { ApiError, api } from '../api';
import { RichText } from '../components/RichText';
import {
  DEFAULT_TELEMETRY,
  PipelineStagesPanel,
  PipelineTerminalPanel,
} from '../components/PipelineInspector';
import type {
  ConsoleTraceEntry,
  PendingPersonaNote,
  PersonaRevision,
  PipelineProgressEvent,
  PipelineTelemetry,
  SocialLink,
  StageItemState,
} from '../types';

const PERSONA_STAGES = [
  'Loading baseline',
  'Analyzing memory',
  'Synthesizing persona',
  'Saving portrait',
] as const;

function makeIdleStages(hasAboutMe: boolean, modelName?: string | null): Record<string, StageItemState> {
  if (hasAboutMe) {
    return {
      'Loading baseline': { status: 'completed', detail: 'Baseline character & active notes loaded.' },
      'Analyzing memory': { status: 'completed', detail: 'First-person thoughts separated from external quotes.' },
      'Synthesizing persona': {
        status: 'completed',
        detail: `Simple first-person About Me written via ${modelName || 'gemma4:latest'}.`,
      },
      'Saving portrait': { status: 'completed', detail: 'Read-only About Me & revision history stored in PostgreSQL.' },
    };
  }
  return {
    'Loading baseline': { status: 'waiting', detail: 'Waiting for your notes or manual rebuild.' },
    'Analyzing memory': { status: 'waiting', detail: 'Separating personal reflections from quoted sources.' },
    'Synthesizing persona': { status: 'waiting', detail: 'Writing a simple About Me via Gemma 4.' },
    'Saving portrait': { status: 'waiting', detail: 'Saving read-only About Me & revision history.' },
  };
}

interface ProfilePageProps {
  onProfileUpdated: (name: string) => void;
}

export function ProfilePage({ onProfileUpdated }: ProfilePageProps) {
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [aboutMe, setAboutMe] = useState('');
  const [aboutMeStatus, setAboutMeStatus] = useState<'idle' | 'processing' | 'completed' | 'failed'>('idle');
  const [aboutMeUpdatedAt, setAboutMeUpdatedAt] = useState<string | null>(null);
  const [aboutMeModel, setAboutMeModel] = useState<string | null>(null);
  const [aboutMeError, setAboutMeError] = useState<string | null>(null);
  const [pendingNotes, setPendingNotes] = useState<PendingPersonaNote[]>([]);
  const [actingNoteId, setActingNoteId] = useState<string | null>(null);
  const [revisions, setRevisions] = useState<PersonaRevision[]>([]);
  const [showRevisions, setShowRevisions] = useState(false);

  const [socialLinks, setSocialLinks] = useState<SocialLink[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [stageStates, setStageStates] = useState<Record<string, StageItemState>>(() =>
    makeIdleStages(false),
  );
  const [consoleLogs, setConsoleLogs] = useState<ConsoleTraceEntry[]>([]);
  const [streamText, setStreamText] = useState('');
  const [thinkingTail, setThinkingTail] = useState('');
  const [telemetry, setTelemetry] = useState<PipelineTelemetry>(DEFAULT_TELEMETRY);
  const [showDevConsole, setShowDevConsole] = useState(true);
  const [liveStopwatchMs, setLiveStopwatchMs] = useState(0);

  const esRef = useRef<EventSource | null>(null);
  const runStartMsRef = useRef<number | null>(null);
  const telemetryElapsedRef = useRef<number>(0);
  telemetryElapsedRef.current = telemetry.elapsedMs;

  const applyProfileData = useCallback((res: Awaited<ReturnType<typeof api.getProfile>>) => {
    setEmail(res.email);
    setName(res.name);
    setAboutMe(res.about_me || '');
    setAboutMeStatus(res.about_me_status || 'idle');
    setAboutMeUpdatedAt(res.about_me_updated_at || null);
    setAboutMeModel(res.about_me_model || null);
    setAboutMeError(res.about_me_error || null);
    setPendingNotes(res.pending_persona_notes || []);
    setRevisions(res.persona_revisions || []);
    setSocialLinks(res.social_links || []);
    setUpdating(Boolean(res.about_me_updating));
    if (!res.about_me_updating) {
      setStageStates(makeIdleStages(Boolean((res.about_me || '').trim()), res.about_me_model));
    }
  }, []);

  const attachPersonaStream = useCallback((startImmediately = false) => {
    esRef.current?.close();
    const url = api.personaStreamUrl(startImmediately);
    const es = new EventSource(url, { withCredentials: true });
    esRef.current = es;

    es.addEventListener('progress', (msgEvt: MessageEvent<string>) => {
      try {
        const ev = JSON.parse(msgEvt.data) as PipelineProgressEvent;

        setTelemetry((prev) => ({
          provider: ev.provider || prev.provider,
          model: ev.model || prev.model,
          embedModel: ev.embed_model || prev.embedModel,
          tokens: typeof ev.tokens === 'number' ? ev.tokens : prev.tokens,
          tokPerSec: typeof ev.tokens_per_sec === 'number' ? ev.tokens_per_sec : prev.tokPerSec,
          elapsedMs: typeof ev.elapsed_ms === 'number' ? ev.elapsed_ms : prev.elapsedMs,
          phase: ev.phase || prev.phase,
        }));

        if (typeof ev.stream_text === 'string' && ev.stream_text.length > 0) {
          setStreamText(ev.stream_text);
        }
        if (typeof ev.thinking_tail === 'string' && ev.thinking_tail.length > 0) {
          setThinkingTail(ev.thinking_tail);
        }

        if (ev.trace_line) {
          const offsetSec =
            typeof ev.elapsed_ms === 'number' ? `+${(ev.elapsed_ms / 1000).toFixed(2)}s` : '+0.00s';
          const level: ConsoleTraceEntry['level'] =
            ev.status === 'failed' || ev.status === 'pending'
              ? 'warn'
              : ev.status === 'completed'
                ? 'ok'
                : 'info';
          setConsoleLogs((prev) => {
            const next = [...prev];
            if (
              ev.ephemeral_delta &&
              next.length > 0 &&
              next[next.length - 1].line.startsWith('[ollama]')
            ) {
              next[next.length - 1] = { offset: offsetSec, line: ev.trace_line!, level };
              return next;
            }
            next.push({ offset: offsetSec, line: ev.trace_line!, level });
            return next.slice(-160);
          });
        }

        if (ev.stage) {
          const evStage = ev.stage;
          const evStatus = ev.status || 'in_progress';
          const idx = PERSONA_STAGES.indexOf(evStage as (typeof PERSONA_STAGES)[number]);
          setStageStates((prev) => {
            const next: Record<string, StageItemState> = { ...prev };
            if (idx >= 0) {
              for (let i = 0; i < idx; i++) {
                const prior = PERSONA_STAGES[i];
                if (next[prior]?.status === 'in_progress' || next[prior]?.status === 'waiting') {
                  next[prior] = { ...next[prior], status: 'completed' };
                }
              }
            }
            next[evStage] = {
              status: evStatus,
              detail: ev.detail ?? prev[evStage]?.detail ?? '',
            };
            return next;
          });
        }

        if (typeof ev.about_me === 'string') {
          setAboutMe(ev.about_me);
        }
        if (ev.about_me_status) {
          setAboutMeStatus(ev.about_me_status);
        }
        if (ev.about_me_updated_at) {
          setAboutMeUpdatedAt(ev.about_me_updated_at);
        }
        if (ev.about_me_model) {
          setAboutMeModel(ev.about_me_model);
        }
        if (ev.about_me_error) {
          setAboutMeError(ev.about_me_error);
        }
        if (Array.isArray(ev.revisions)) {
          setRevisions(ev.revisions);
        }

        if (ev.stage === 'Saving portrait' && (ev.status === 'completed' || ev.status === 'pending')) {
          setUpdating(false);
          runStartMsRef.current = null;
          es.close();
          window.dispatchEvent(new Event('qa1226:persona-activity'));
        }
      } catch {
        // ignore keepalive frames
      }
    });

    es.onerror = () => {
      es.close();
    };
  }, []);

  useEffect(() => {
    let active = true;
    void api
      .getHealth()
      .then((h) => {
        if (!active) return;
        setTelemetry((prev) => ({
          ...prev,
          provider: h.ai_provider || prev.provider,
          model: h.chat_model || prev.model,
          embedModel: h.embed_model || prev.embedModel,
        }));
      })
      .catch(() => {});

    api
      .getProfile()
      .then((res) => {
        if (!active) return;
        applyProfileData(res);
        if (res.about_me_updating) {
          setUpdating(true);
          runStartMsRef.current = Date.now();
          attachPersonaStream(false);
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
      esRef.current?.close();
    };
  }, [applyProfileData, attachPersonaStream]);

  useEffect(() => {
    if (!updating) return;
    if (!runStartMsRef.current) {
      runStartMsRef.current = Date.now() - (telemetryElapsedRef.current || 0);
    }
    const sw = window.setInterval(() => {
      if (runStartMsRef.current) {
        setLiveStopwatchMs(Date.now() - runStartMsRef.current);
      }
    }, 100);
    const poll = window.setInterval(() => {
      void api
        .getProfile()
        .then((res) => {
          if (!res.about_me_updating) {
            applyProfileData(res);
            setUpdating(false);
            runStartMsRef.current = null;
            esRef.current?.close();
            window.dispatchEvent(new Event('qa1226:persona-activity'));
          }
        })
        .catch(() => {});
    }, 2500);
    return () => {
      window.clearInterval(sw);
      window.clearInterval(poll);
    };
  }, [applyProfileData, updating]);

  const handleApproveAllPending = async () => {
    if (pendingNotes.length === 0 || updating) return;
    setActingNoteId('__ALL__');
    setError(null);
    setMessage(null);
    const count = pendingNotes.length;
    try {
      const res = await api.approveAllPendingPersonaNotes();
      setPendingNotes([]);
      setUpdating(true);
      setAboutMeError(null);
      setStreamText('');
      setThinkingTail('');
      setStageStates({
        'Loading baseline': { status: 'in_progress', detail: `Merging About Me with all ${res.approved_count || count} pending notes...` },
        'Analyzing memory': { status: 'waiting', detail: 'Separating personal reflections from quoted sources.' },
        'Synthesizing persona': { status: 'waiting', detail: 'Writing complete first-person About Me via local Gemma 4.' },
        'Saving portrait': { status: 'waiting', detail: 'Saving portrait & immutable snapshot.' },
      });
      setMessage(res.message);
      runStartMsRef.current = Date.now();
      setLiveStopwatchMs(0);
      window.dispatchEvent(new Event('qa1226:persona-activity'));
      attachPersonaStream(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to merge all pending notes into About Me.');
    } finally {
      setActingNoteId(null);
    }
  };

  const handleApprovePending = async (noteId: string) => {
    setActingNoteId(noteId);
    setError(null);
    setMessage(null);
    try {
      await api.approvePersonaNote(noteId);
      setPendingNotes((prev) => prev.filter((n) => n.id !== noteId));
      setUpdating(true);
      setAboutMeError(null);
      setStreamText('');
      setThinkingTail('');
      setStageStates({
        'Loading baseline': { status: 'in_progress', detail: 'Loading baseline & approved memory...' },
        'Analyzing memory': { status: 'waiting', detail: 'Separating personal reflections from quoted sources.' },
        'Synthesizing persona': { status: 'waiting', detail: 'Writing first-person About Me via local Gemma 4.' },
        'Saving portrait': { status: 'waiting', detail: 'Saving portrait & immutable snapshot.' },
      });
      runStartMsRef.current = Date.now();
      setLiveStopwatchMs(0);
      window.dispatchEvent(new Event('qa1226:persona-activity'));
      attachPersonaStream(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to approve note for About Me.');
    } finally {
      setActingNoteId(null);
    }
  };

  const handleSkipPending = async (noteId: string) => {
    setActingNoteId(noteId);
    setError(null);
    setMessage(null);
    try {
      await api.skipPersonaNote(noteId);
      setPendingNotes((prev) => prev.filter((n) => n.id !== noteId));
      setMessage('Skipped note — it will not be included in About Me.');
      window.dispatchEvent(new Event('qa1226:persona-activity'));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to skip note.');
    } finally {
      setActingNoteId(null);
    }
  };

  const handleRebuildPersona = async () => {
    setError(null);
    setMessage(null);
    setUpdating(true);
    setAboutMeError(null);
    setStreamText('');
    setThinkingTail('');
    setConsoleLogs([
      {
        offset: '+0.00s',
        line: '[client] Requesting Gemma 4 character portrait synthesis...',
        level: 'info',
      },
    ]);
    setStageStates({
      'Loading baseline': { status: 'in_progress', detail: 'Collecting memories & baseline portrait...' },
      'Analyzing memory': { status: 'waiting', detail: 'Separating personal reflections from quoted sources.' },
      'Synthesizing persona': { status: 'waiting', detail: 'Streaming synthesis via local Gemma 4.' },
      'Saving portrait': { status: 'waiting', detail: 'Saving portrait & immutable snapshot.' },
    });
    runStartMsRef.current = Date.now();
    setLiveStopwatchMs(0);
    window.dispatchEvent(new Event('qa1226:persona-activity'));

    try {
      await api.rebuildPersona();
      attachPersonaStream(false);
    } catch (err) {
      setUpdating(false);
      setError(err instanceof ApiError ? err.message : 'Unable to start persona synthesis.');
    }
  };

  const addLink = () => {
    setSocialLinks((prev) => [...prev, { label: '', url: 'https://' }]);
  };

  const updateLink = (idx: number, field: 'label' | 'url', val: string) => {
    setSocialLinks((prev) => prev.map((item, i) => (i === idx ? { ...item, [field]: val } : item)));
  };

  const removeLink = (idx: number) => {
    setSocialLinks((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      const cleanedLinks = socialLinks.filter((l) => l.label.trim() && l.url.trim());
      const res = await api.updateProfile({
        name,
        social_links: cleanedLinks,
      });
      setName(res.name);
      setSocialLinks(res.social_links);
      onProfileUpdated(res.name);
      setMessage('Profile saved.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to save profile.');
    } finally {
      setSaving(false);
    }
  };

  const initials = (name || email || '?')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || '')
    .join('');

  const doneCount = PERSONA_STAGES.filter((s) => stageStates[s]?.status === 'completed').length;
  const activeCount = PERSONA_STAGES.filter((s) => stageStates[s]?.status === 'in_progress').length;
  const progressPct = updating
    ? Math.min(95, Math.round(((doneCount + activeCount * 0.45) / PERSONA_STAGES.length) * 100))
    : Math.round((doneCount / PERSONA_STAGES.length) * 100);
  const displayElapsedMs = updating ? Math.max(liveStopwatchMs, telemetry.elapsedMs) : telemetry.elapsedMs;
  const elapsedSecondsLabel =
    displayElapsedMs > 0 ? `${(displayElapsedMs / 1000).toFixed(1)}s` : '0.0s';

  if (loading) {
    return <p className="py-10 text-center text-sm font-medium">Loading profile...</p>;
  }

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      {/* Band 1: Profile + Read-Only AI About Me alongside Gemma 4 Persona Stages (items-start avoids giant empty white gaps) */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
        <div className="surface-card lg:col-span-7 flex flex-col rounded-3xl border border-[#A6E3E9] dark:border-zinc-800 p-6 sm:p-7 shadow-[0_14px_34px_-16px_rgba(15,61,64,0.18)] dark:shadow-none space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#A6E3E9]/60 dark:border-zinc-800">
            <div className="flex items-center gap-3.5">
              <div className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-[#FF2E63] to-[#ff5480] text-white font-extrabold text-sm shadow-sm shadow-[#FF2E63]/30">
                {initials || <UserIcon className="h-5 w-5" />}
              </div>
              <div>
                <h1 className="text-lg font-extrabold tracking-tight text-[#0F3D40] dark:text-zinc-100">
                  Profile &amp; Living Persona
                </h1>
                <p className="text-xs text-[#0F3D40]/75 dark:text-zinc-400">
                  Approve or skip newly captured notes below to keep your simple, first-person About Me up to date.
                </p>
              </div>
            </div>
            {updating && (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-[#FF2E63]/12 border border-[#FF2E63]/35 px-3 py-1 text-[11px] font-bold text-[#FF2E63]">
                <span className="h-2 w-2 rounded-full bg-[#FF2E63] animate-ping" />
                Updating About Me
              </span>
            )}
          </div>

          {message && (
            <div className="flex items-center gap-2 rounded-xl border border-[#FF2E63]/35 bg-[#FF2E63]/5 dark:bg-[#FF2E63]/15 px-4 py-2.5 text-sm font-bold text-[#0F3D40] dark:text-zinc-100">
              <CheckCircle2 className="h-4 w-4 text-[#FF2E63]" />
              <span>{message}</span>
            </div>
          )}
          {error && (
            <div role="alert" className="rounded-xl border border-[#FF2E63]/40 bg-white dark:bg-[#160B10] px-4 py-2.5 text-sm font-semibold text-[#FF2E63]">
              {error}
            </div>
          )}

          {/* Simple AI-Synthesized Read-Only About Me */}
          <section
            id="profile-about"
            data-testid="profile-about-card"
            aria-readonly="true"
            aria-label="About me (AI synthesized, read-only)"
            className="rounded-2xl border border-[#A6E3E9] border-l-4 border-l-[#FF2E63] bg-[#E3FDFD]/60 dark:border-zinc-800 dark:border-l-[#FF2E63] dark:bg-[#09090B] p-4 sm:p-5 space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 rounded-full bg-[#FF2E63] px-2.5 py-0.5 text-[11px] font-bold text-white">
                  <Sparkles className="h-3 w-3" />
                  About Me
                </span>
                <span className="inline-flex items-center gap-1 rounded-full border border-[#A6E3E9] bg-white px-2.5 py-0.5 text-[10px] font-bold text-[#0F3D40]/75 dark:border-zinc-800 dark:bg-[#141418] dark:text-zinc-400">
                  <Lock className="h-2.5 w-2.5 text-[#FF2E63]" />
                  AI-Managed · Read-only
                </span>
                {aboutMeModel && (
                  <span className="text-[10px] font-mono text-[#0F3D40]/60 dark:text-zinc-500">
                    {aboutMeModel}
                  </span>
                )}
              </div>

              <button
                type="button"
                onClick={() => void handleRebuildPersona()}
                disabled={updating}
                className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-[#A6E3E9] bg-white px-3 text-xs font-bold text-[#0F3D40] hover:border-[#FF2E63]/60 hover:text-[#FF2E63] dark:border-zinc-800 dark:bg-[#141418] dark:text-zinc-200 transition disabled:opacity-50"
              >
                <RefreshCw className={`h-3 w-3 ${updating ? 'animate-spin text-[#FF2E63]' : ''}`} />
                {updating ? 'Synthesizing...' : aboutMe ? 'Rebuild from all notes' : 'Generate from all notes'}
              </button>
            </div>

            {aboutMe.trim() ? (
              <RichText text={aboutMe} className="text-sm text-[#0F3D40] dark:text-zinc-100 font-medium" />
            ) : (
              <p className="text-xs leading-relaxed text-[#0F3D40]/70 dark:text-zinc-400 italic">
                No portrait crafted yet. Capture your next thought—or click &ldquo;Generate from all notes&rdquo;—and Gemma 4 will build a cinematic character portrait from your memories (and evolve it after every note).
              </p>
            )}

            {aboutMeError && aboutMeStatus === 'failed' && (
              <p className="text-[11px] text-[#FF2E63] font-semibold">
                Last background run note: {aboutMeError}
              </p>
            )}

            {pendingNotes.length > 0 && (
              <div
                data-testid="profile-pending-approvals"
                className="rounded-2xl border border-[#FF2E63]/35 bg-[#FF2E63]/5 dark:bg-[#140A0E] p-3.5 space-y-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-extrabold text-[#0F3D40] dark:text-zinc-100">
                    Pending About Me Approvals ({pendingNotes.length})
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    {pendingNotes.length >= 2 && (
                      <button
                        type="button"
                        data-testid="persona-approve-all-btn"
                        disabled={actingNoteId !== null || updating}
                        onClick={() => void handleApproveAllPending()}
                        className="inline-flex h-7 items-center gap-1 rounded-lg bg-[#FF2E63] px-3 text-[11px] font-bold text-white shadow-2xs hover:bg-[#e02454] transition disabled:opacity-50"
                      >
                        <Sparkles className="h-3 w-3" />
                        {actingNoteId === '__ALL__' ? 'Merging...' : `Update All Pending (${pendingNotes.length})`}
                      </button>
                    )}
                    <span className="text-[10px] font-bold uppercase tracking-wider text-[#FF2E63]">
                      Or review each
                    </span>
                  </div>
                </div>
                <ul className="space-y-2 max-h-56 overflow-y-auto pr-1">
                  {pendingNotes.map((pn) => (
                    <li
                      key={pn.id}
                      className="rounded-xl border border-[#A6E3E9]/80 dark:border-zinc-800 bg-white dark:bg-[#0B0B0E] p-3 text-xs space-y-2"
                    >
                      <div>
                        <div className="font-bold text-[#0F3D40] dark:text-zinc-100">{pn.title}</div>
                        <p className="mt-0.5 text-[11px] text-[#0F3D40]/70 dark:text-zinc-400 line-clamp-2">
                          {pn.summary || pn.excerpt}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[10px] font-mono text-[#0F3D40]/55 dark:text-zinc-500">
                          {pn.created_at_local || pn.created_at}
                          {pn.author_or_speaker ? ` · ${pn.author_or_speaker}` : ''}
                        </span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={actingNoteId === pn.id || updating}
                            onClick={() => void handleApprovePending(pn.id)}
                            className="inline-flex h-7 items-center gap-1 rounded-lg bg-[#FF2E63] px-2.5 text-[11px] font-bold text-white hover:bg-[#e02454] transition disabled:opacity-50"
                          >
                            Update About Me
                          </button>
                          <button
                            type="button"
                            disabled={actingNoteId === pn.id}
                            onClick={() => void handleSkipPending(pn.id)}
                            className="inline-flex h-7 items-center rounded-lg border border-[#A6E3E9] dark:border-zinc-700 bg-white dark:bg-[#141418] px-2.5 text-[11px] font-bold text-[#0F3D40] dark:text-zinc-200 hover:border-[#FF2E63]/50 hover:text-[#FF2E63] transition disabled:opacity-50"
                          >
                            Skip
                          </button>
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#A6E3E9]/50 dark:border-zinc-800 text-[11px] text-[#0F3D40]/65 dark:text-zinc-500">
              <span>
                {aboutMeUpdatedAt
                  ? `Last evolved ${new Date(aboutMeUpdatedAt).toLocaleString()}`
                  : 'Approve a newly captured note to craft your first-person About Me'}
              </span>
              {revisions.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowRevisions((v) => !v)}
                  className="inline-flex items-center gap-1 font-bold text-[#0F3D40]/80 hover:text-[#FF2E63] dark:text-zinc-300 dark:hover:text-[#FF2E63] transition"
                >
                  <History className="h-3 w-3" />
                  <span>Portrait history ({revisions.length})</span>
                  {showRevisions ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                </button>
              )}
            </div>

            {showRevisions && revisions.length > 0 && (
              <ul className="space-y-2 max-h-44 overflow-y-auto pt-1 pr-1">
                {revisions.map((rev) => (
                  <li
                    key={rev.id}
                    className="rounded-xl border border-[#A6E3E9]/80 bg-white/80 dark:border-zinc-800 dark:bg-[#111115] p-3 text-xs space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2 text-[10px] font-bold text-[#0F3D40]/65 dark:text-zinc-400">
                      <span className="uppercase tracking-wider text-[#FF2E63]">{rev.change_reason.replace(/_/g, ' ')}</span>
                      <span>{rev.created_at_local || rev.created_at}</span>
                    </div>
                    <p className="text-xs text-[#0F3D40] dark:text-zinc-200 line-clamp-3">
                      <RichText text={rev.about_me_text} inline />
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* Editable Account Details (Name + Social Links ONLY; Email & About Me remain read-only) */}
          <form onSubmit={handleSave} className="space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-bold mb-1" htmlFor="profile-name">
                  Name
                </label>
                <input
                  id="profile-name"
                  type="text"
                  maxLength={120}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Your name"
                  className="h-10 w-full rounded-xl border border-[#A6E3E9] dark:border-zinc-800 bg-white dark:bg-[#09090B] px-3.5 text-sm text-[#0F3D40] dark:text-zinc-100 placeholder:text-[#0F3D40]/45 dark:placeholder:text-zinc-500 focus:border-[#FF2E63] focus:outline-none focus:ring-4 focus:ring-[#FF2E63]/10"
                />
              </div>

              <div>
                <label className="block text-xs font-bold mb-1" htmlFor="profile-email">
                  Email (read-only)
                </label>
                <input
                  id="profile-email"
                  type="email"
                  readOnly
                  value={email}
                  className="h-10 w-full rounded-xl border border-[#A6E3E9] dark:border-zinc-800 bg-[#CBF1F5]/50 dark:bg-[#111115] px-3.5 text-sm text-[#0F3D40]/70 dark:text-zinc-400 cursor-not-allowed"
                />
              </div>
            </div>

            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold">Social links</span>
                <button
                  type="button"
                  onClick={addLink}
                  className="inline-flex h-8 items-center gap-1 rounded-xl border border-[#A6E3E9] dark:border-zinc-800 bg-white dark:bg-[#141418] px-3 text-xs font-bold hover:border-[#FF2E63]/50 hover:text-[#FF2E63] transition"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add link
                </button>
              </div>
              {socialLinks.map((link, idx) => (
                <div key={idx} className="flex flex-col gap-2 sm:flex-row sm:items-center">
                  <input
                    type="text"
                    placeholder="Label (e.g. Website)"
                    value={link.label}
                    onChange={(e) => updateLink(idx, 'label', e.target.value)}
                    className="h-9 sm:w-1/3 rounded-xl border border-[#A6E3E9] dark:border-zinc-800 bg-white dark:bg-[#09090B] px-3 text-sm text-[#0F3D40] dark:text-zinc-100 focus:border-[#FF2E63] focus:outline-none"
                  />
                  <input
                    type="url"
                    placeholder="https://..."
                    value={link.url}
                    onChange={(e) => updateLink(idx, 'url', e.target.value)}
                    className="h-9 flex-1 rounded-xl border border-[#A6E3E9] dark:border-zinc-800 bg-white dark:bg-[#09090B] px-3 text-sm text-[#0F3D40] dark:text-zinc-100 focus:border-[#FF2E63] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => removeLink(idx)}
                    className="inline-flex h-9 items-center justify-center gap-1 rounded-xl border border-[#A6E3E9] dark:border-zinc-800 bg-white dark:bg-[#141418] px-3 text-xs font-bold hover:border-[#FF2E63]/50 hover:text-[#FF2E63] transition"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Remove
                  </button>
                </div>
              ))}
            </div>

            <div className="flex justify-end pt-2 border-t border-[#A6E3E9]/60 dark:border-zinc-800">
              <button
                type="submit"
                disabled={saving}
                className="h-10 rounded-xl bg-[#FF2E63] px-7 text-sm font-bold text-white shadow-[0_6px_16px_-4px_rgba(255,46,99,0.5)] hover:bg-[#e02454] transition disabled:opacity-60"
              >
                {saving ? 'Saving...' : 'Save'}
              </button>
            </div>
          </form>
        </div>

        <div className="lg:col-span-5">
          <PipelineStagesPanel
            stages={PERSONA_STAGES}
            stageStates={stageStates}
            processing={updating}
            progressPct={progressPct}
            elapsedSecondsLabel={elapsedSecondsLabel}
            runningTitle="Gemma 4 crafting About Me..."
            completeTitle={aboutMe.trim() ? 'About Me synced' : 'About Me pipeline ready'}
            pausedTitle="Persona update paused"
            telemetry={telemetry}
            testId="profile-pipeline"
          />
        </div>
      </div>

      {/* Band 2: Full-width Split Gemma 4 Profile Inspector */}
      <PipelineTerminalPanel
        consoleLogs={consoleLogs}
        streamText={streamText}
        thinkingTail={thinkingTail}
        telemetry={telemetry}
        processing={updating}
        expanded={showDevConsole}
        onToggleExpanded={() => setShowDevConsole((v) => !v)}
        splitLayout={true}
        title="Profile Persona Inspector"
        streamLabel={`${telemetry.model} About Me synthesis stream`}
        testId="profile-console"
      />
    </div>
  );
}
