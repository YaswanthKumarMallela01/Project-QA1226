import { useEffect, useRef } from 'react';
import {
  Activity,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Cpu,
  Loader2,
  Terminal,
} from 'lucide-react';
import type { ConsoleTraceEntry, PipelineTelemetry, StageItemState } from '../types';

export const DEFAULT_TELEMETRY: PipelineTelemetry = {
  provider: 'ollama',
  model: 'gemma4:latest',
  embedModel: 'local-ngram-768',
  tokens: 0,
  tokPerSec: 0,
  elapsedMs: 0,
  phase: 'idle',
};

interface PipelineStagesPanelProps {
  stages: readonly string[];
  stageStates: Record<string, StageItemState>;
  processing: boolean;
  progressPct: number;
  elapsedSecondsLabel: string;
  runningTitle: string;
  completeTitle: string;
  pausedTitle?: string;
  telemetry: PipelineTelemetry;
  testId?: string;
}

export function PipelineStagesPanel({
  stages,
  stageStates,
  processing,
  progressPct,
  elapsedSecondsLabel,
  runningTitle,
  completeTitle,
  pausedTitle = 'Pipeline paused',
  telemetry,
  testId = 'rag-pipeline',
}: PipelineStagesPanelProps) {
  const isPaused = stages.some(
    (s) => stageStates[s]?.status === 'pending' || stageStates[s]?.status === 'failed',
  );

  return (
    <div
      data-testid={testId}
      aria-live="polite"
      className="surface-card flex h-full flex-col justify-between rounded-3xl border border-[#A6E3E9] dark:border-zinc-800 p-5 sm:p-6 shadow-[0_14px_34px_-16px_rgba(15,61,64,0.18)] dark:shadow-none space-y-3.5"
    >
      <div className="space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#A6E3E9]/60 dark:border-zinc-800">
          <div className="flex items-center gap-2 min-w-0">
            <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-[#FF2E63]/12 text-[#FF2E63]">
              <Cpu className={`h-4 w-4 ${processing ? 'animate-pulse' : ''}`} />
            </span>
            <div className="min-w-0">
              <div className="text-sm font-extrabold text-[#0F3D40] dark:text-zinc-100 truncate">
                {processing ? runningTitle : isPaused ? pausedTitle : completeTitle}
              </div>
              <div className="text-[10px] font-mono font-semibold text-[#0F3D40]/65 dark:text-zinc-400 uppercase tracking-wider">
                {telemetry.provider} · {telemetry.model}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="rounded-full border border-[#A6E3E9] bg-[#E3FDFD] px-2.5 py-0.5 text-[11px] font-mono font-bold text-[#0F3D40] tabular-nums dark:border-zinc-800 dark:bg-[#111115] dark:text-zinc-200">
              {elapsedSecondsLabel}
            </span>
            <span
              className={`rounded-full px-3 py-0.5 text-xs font-extrabold tabular-nums ${
                progressPct === 100
                  ? 'bg-[#FF2E63] text-white shadow-xs'
                  : 'bg-[#FF2E63]/12 text-[#FF2E63] border border-[#FF2E63]/35'
              }`}
            >
              {progressPct}%
            </span>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2 text-[11px] font-mono">
          <div className="rounded-xl border border-[#A6E3E9]/80 bg-[#E3FDFD]/70 dark:border-zinc-800 dark:bg-[#111115] px-2.5 py-1.5">
            <div className="text-[9px] uppercase tracking-wider text-[#0F3D40]/60 dark:text-zinc-500">
              Engine
            </div>
            <div className="font-bold text-[#0F3D40] dark:text-zinc-100 truncate" title={telemetry.model}>
              {telemetry.model}
            </div>
          </div>
          <div className="rounded-xl border border-[#A6E3E9]/80 bg-[#E3FDFD]/70 dark:border-zinc-800 dark:bg-[#111115] px-2.5 py-1.5">
            <div className="text-[9px] uppercase tracking-wider text-[#0F3D40]/60 dark:text-zinc-500">
              Streamed
            </div>
            <div className="font-bold text-[#0F3D40] dark:text-zinc-100 tabular-nums">
              {telemetry.tokens} tok
            </div>
          </div>
          <div className="rounded-xl border border-[#A6E3E9]/80 bg-[#E3FDFD]/70 dark:border-zinc-800 dark:bg-[#111115] px-2.5 py-1.5">
            <div className="text-[9px] uppercase tracking-wider text-[#0F3D40]/60 dark:text-zinc-500">
              Throughput
            </div>
            <div className="font-bold text-[#FF2E63] tabular-nums">
              {telemetry.tokPerSec > 0
                ? `${telemetry.tokPerSec.toFixed(1)} tok/s`
                : processing
                  ? 'warming...'
                  : '—'}
            </div>
          </div>
        </div>

        <div className="h-2 w-full overflow-hidden rounded-full bg-[#CBF1F5] dark:bg-zinc-900">
          <div
            className="h-full rounded-full bg-gradient-to-r from-[#71C9CE] via-[#d94d78] to-[#FF2E63] transition-all duration-150"
            style={{ width: `${Math.max(12, progressPct)}%` }}
          />
        </div>
      </div>

      <ol className="space-y-1.5">
        {stages.map((stage) => {
          const info = stageStates[stage] || { status: 'waiting', detail: '' };
          const isRunning = info.status === 'in_progress';
          const isDone = info.status === 'completed';
          const isPending = info.status === 'failed' || info.status === 'pending';

          return (
            <li
              key={stage}
              className={`flex items-center justify-between gap-3 rounded-2xl border px-3 py-2 text-xs transition ${
                isRunning
                  ? 'border-[#FF2E63]/60 bg-[#FF2E63]/5 dark:bg-[#FF2E63]/10 shadow-2xs'
                  : isDone
                    ? 'border-[#A6E3E9] bg-[#E3FDFD]/75 dark:border-zinc-800 dark:bg-[#111115]'
                    : 'border-[#A6E3E9]/50 bg-white/70 dark:border-zinc-900 dark:bg-[#09090B] opacity-75'
              }`}
            >
              <div className="min-w-0">
                <div className="font-bold text-[#0F3D40] dark:text-zinc-100 leading-tight">{stage}</div>
                <div className="text-[11px] leading-snug text-[#0F3D40]/75 dark:text-zinc-400 truncate" title={info.detail}>
                  {info.detail}
                </div>
              </div>
              <span
                className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                  isDone
                    ? 'bg-[#FF2E63] text-white shadow-2xs'
                    : isRunning
                      ? 'border border-[#FF2E63]/50 bg-white text-[#FF2E63] dark:bg-[#18181D]'
                      : isPending
                        ? 'border border-[#FF2E63]/35 bg-[#FF2E63]/10 text-[#FF2E63]'
                        : 'bg-[#CBF1F5]/80 text-[#0F3D40]/65 dark:bg-[#18181D] dark:text-zinc-500'
                }`}
              >
                {isDone ? (
                  <>
                    <CheckCircle2 className="h-3 w-3" /> Done
                  </>
                ) : isRunning ? (
                  <>
                    <Loader2 className="h-3 w-3 animate-spin" /> Running
                  </>
                ) : isPending ? (
                  <>
                    <Clock className="h-3 w-3" /> Pending
                  </>
                ) : (
                  'Waiting'
                )}
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

interface PipelineTerminalPanelProps {
  consoleLogs: ConsoleTraceEntry[];
  streamText: string;
  thinkingTail: string;
  telemetry: PipelineTelemetry;
  processing: boolean;
  expanded: boolean;
  onToggleExpanded: () => void;
  splitLayout?: boolean;
  title?: string;
  streamLabel?: string;
  testId?: string;
}

export function PipelineTerminalPanel({
  consoleLogs,
  streamText,
  thinkingTail,
  telemetry,
  processing,
  expanded,
  onToggleExpanded,
  splitLayout = true,
  title = 'Pipeline Inspector',
  streamLabel,
  testId = 'developer-console',
}: PipelineTerminalPanelProps) {
  const traceScrollRef = useRef<HTMLDivElement | null>(null);
  const streamScrollRef = useRef<HTMLPreElement | null>(null);

  useEffect(() => {
    if (traceScrollRef.current) {
      traceScrollRef.current.scrollTop = traceScrollRef.current.scrollHeight;
    }
  }, [consoleLogs]);

  useEffect(() => {
    if (streamScrollRef.current) {
      streamScrollRef.current.scrollTop = streamScrollRef.current.scrollHeight;
    }
  }, [streamText, thinkingTail]);

  return (
    <div className="flex h-full flex-col overflow-hidden rounded-3xl border border-[#A6E3E9] bg-[#09090B] text-zinc-100 shadow-[0_14px_34px_-16px_rgba(15,61,64,0.28)] dark:border-zinc-800 dark:bg-[#050507] dark:shadow-none">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-zinc-800 bg-[#050507] dark:bg-black px-4 py-2.5">
        <div className="flex items-center gap-2 text-[11px] font-mono font-bold text-zinc-200">
          <span className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-[#FF2E63]" />
            <span className="h-2.5 w-2.5 rounded-full bg-zinc-600" />
            <span className="h-2.5 w-2.5 rounded-full bg-zinc-700" />
          </span>
          <Terminal className="h-3.5 w-3.5 text-[#FF2E63] ml-1" />
          <span>{title}</span>
          <span className="hidden sm:inline text-zinc-500">
            · {telemetry.provider}/{telemetry.model}
          </span>
          {processing && (
            <span className="inline-flex items-center gap-1 rounded-full bg-[#FF2E63]/20 px-2 py-0.5 text-[10px] text-[#FF7A9C]">
              <Activity className="h-2.5 w-2.5 animate-pulse" /> LIVE
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={onToggleExpanded}
          aria-label="Toggle developer inspector"
          className="inline-flex items-center gap-1 text-[11px] font-mono font-semibold text-zinc-400 hover:text-white transition"
        >
          {expanded ? (
            <>
              Hide <ChevronUp className="h-3.5 w-3.5" />
            </>
          ) : (
            <>
              Show <ChevronDown className="h-3.5 w-3.5" />
            </>
          )}
        </button>
      </div>

      {expanded && (
        <div
          data-testid={testId}
          className={`flex-1 font-mono text-[11px] ${
            splitLayout
              ? 'grid grid-cols-1 lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x divide-zinc-800'
              : 'flex flex-col divide-y divide-zinc-800'
          }`}
        >
          <div className={`${splitLayout ? 'lg:col-span-6' : 'flex-1 min-h-[168px]'} flex flex-col`}>
            <div className="flex shrink-0 items-center justify-between border-b border-zinc-900 bg-[#070709] px-4 py-1.5 text-[10px] uppercase tracking-wider text-zinc-400">
              <span>Execution Trace</span>
              <span className="text-zinc-500 tabular-nums">{consoleLogs.length} step(s)</span>
            </div>
            <div
              ref={traceScrollRef}
              className={`${splitLayout ? 'h-44' : 'flex-1 max-h-48 min-h-[140px]'} overflow-y-auto px-4 py-2.5 space-y-1 leading-relaxed`}
            >
              {consoleLogs.length === 0 ? (
                <div className="text-zinc-500">// Waiting for pipeline telemetry...</div>
              ) : (
                consoleLogs.map((entry, i) => (
                  <div key={i} className="flex items-start gap-2 break-words">
                    <span className="shrink-0 text-zinc-500 tabular-nums">{entry.offset}</span>
                    <span
                      className={
                        entry.level === 'warn'
                          ? 'text-rose-400'
                          : entry.level === 'ok'
                            ? 'text-emerald-400'
                            : 'text-zinc-200'
                      }
                    >
                      {entry.line}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className={`${splitLayout ? 'lg:col-span-6' : 'flex-1 min-h-[168px]'} flex flex-col bg-[#050507]`}>
            <div className="flex shrink-0 items-center justify-between border-b border-zinc-900 bg-[#070709] px-4 py-1.5 text-[10px] uppercase tracking-wider text-zinc-400">
              <span>{streamLabel || `${telemetry.model} structured JSON stream`}</span>
              <span className="text-zinc-500 tabular-nums">
                {streamText
                  ? `${streamText.length} chars`
                  : telemetry.phase === 'thinking'
                    ? 'reasoning...'
                    : 'awaiting tokens...'}
              </span>
            </div>
            <div className={`${splitLayout ? 'h-44' : 'flex-1 max-h-48 min-h-[140px]'} overflow-hidden px-4 py-2.5 flex flex-col gap-1.5`}>
              {thinkingTail && !streamText && (
                <div className="rounded-lg border border-zinc-800 bg-[#0B0B0E] px-2.5 py-1.5 text-[10px] text-zinc-400 italic line-clamp-2">
                  {thinkingTail}
                </div>
              )}
              <pre
                ref={streamScrollRef}
                className="flex-1 overflow-y-auto whitespace-pre-wrap break-words text-[10.5px] leading-relaxed text-zinc-100"
              >
                {streamText || '// Waiting for first token from local Ollama runtime...'}
                {processing && (
                  <span className="inline-block ml-0.5 text-[#FF2E63] animate-pulse">▍</span>
                )}
              </pre>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
