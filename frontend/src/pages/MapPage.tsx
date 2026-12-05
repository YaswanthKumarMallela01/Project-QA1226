import { useCallback, useEffect, useRef, useState } from 'react';
import { Compass, Maximize2, Minus, Plus, RotateCcw, Sparkles } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import ForceGraph2D, { type ForceGraphMethods } from 'react-force-graph-2d';
import { api } from '../api';
import { NoteEditorModal } from '../components/NoteEditorModal';
import { RichText } from '../components/RichText';
import { useTheme } from '../theme';
import type { MapLink, MapNode, MapResponse } from '../types';

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

export function MapPage() {
  const navigate = useNavigate();
  const { isDark } = useTheme();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const fgRef = useRef<ForceGraphMethods<MapNode, MapLink> | undefined>(undefined);

  const [size, setSize] = useState({ width: 760, height: 520 });
  const [data, setData] = useState<MapResponse | null>(null);
  const [selected, setSelected] = useState<MapNode | null>(null);
  const [authorFilter, setAuthorFilter] = useState('');
  const [sourceFilter, setSourceFilter] = useState('');
  const [topicFilter, setTopicFilter] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const loadMap = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getMap({
        author: authorFilter || undefined,
        source: sourceFilter || undefined,
        topic: topicFilter || undefined,
        date_from: dateFrom ? new Date(`${dateFrom}T00:00:00`).toISOString() : undefined,
        date_to: dateTo ? new Date(`${dateTo}T23:59:59`).toISOString() : undefined,
      });
      setData(res);
    } finally {
      setLoading(false);
    }
  }, [authorFilter, sourceFilter, topicFilter, dateFrom, dateTo]);

  useEffect(() => {
    void loadMap();
  }, [loadMap]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const obs = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.max(320, Math.floor(entry.contentRect.width));
        const h = Math.max(440, Math.min(620, Math.floor(window.innerHeight * 0.62)));
        setSize({ width: w, height: h });
      }
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    const fg = fgRef.current;
    if (!fg || !data) return;
    const linkForce = fg.d3Force('link') as { distance?: (d: number) => void } | undefined;
    if (linkForce?.distance) linkForce.distance(95);
    const chargeForce = fg.d3Force('charge') as { strength?: (s: number) => void } | undefined;
    if (chargeForce?.strength) chargeForce.strength(-280);
    fg.d3ReheatSimulation();
  }, [data]);

  const fitViewSafely = useCallback(() => {
    const fg = fgRef.current;
    if (!fg) return;
    fg.zoomToFit(250, 120);
    window.setTimeout(() => {
      const currentZoom = fg.zoom();
      if (typeof currentZoom === 'number' && currentZoom > 1.6) {
        fg.zoom(1.6, 200);
      }
    }, 280);
  }, []);

  const drawNode = useCallback(
    (node: MapNode, ctx: CanvasRenderingContext2D, globalScale: number) => {
      const x = node.x ?? 0;
      const y = node.y ?? 0;
      const isSelected = node.id === selected?.id;
      const radius =
        node.kind === 'source'
          ? 7
          : node.kind === 'author'
            ? 6.5
            : node.kind === 'cluster'
              ? 8
              : 5.5;

      if (isSelected || node.is_pinned) {
        ctx.beginPath();
        ctx.arc(x, y, radius + 3.5 / globalScale, 0, 2 * Math.PI, false);
        ctx.fillStyle = isDark ? 'rgba(255, 46, 99, 0.28)' : 'rgba(255, 46, 99, 0.18)';
        ctx.fill();
      }

      ctx.beginPath();
      ctx.arc(x, y, radius, 0, 2 * Math.PI, false);
      if (node.kind === 'source') {
        ctx.fillStyle = '#71C9CE';
      } else if (node.kind === 'author') {
        ctx.fillStyle = isDark ? '#3F3F46' : '#A6E3E9';
      } else if (node.kind === 'cluster') {
        ctx.fillStyle = isDark ? '#18181B' : '#FFFFFF';
      } else {
        ctx.fillStyle = node.is_pinned ? '#FF2E63' : isDark ? '#27272A' : '#CBF1F5';
      }
      ctx.fill();
      ctx.lineWidth = isSelected ? 2.4 / globalScale : 1.4 / globalScale;
      ctx.strokeStyle = isSelected
        ? '#FF2E63'
        : node.is_pinned
          ? '#be1241'
          : isDark
            ? '#D4D4D8'
            : '#0F3D40';
      ctx.stroke();

      const showLabel = globalScale >= 0.7 || node.kind !== 'note' || node.is_pinned;
      if (!showLabel) return;

      const fontSize = Math.max(11 / globalScale, 3.4);
      ctx.font = `700 ${fontSize}px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
      const label = node.label.length > 26 ? `${node.label.slice(0, 25)}…` : node.label;
      const textWidth = ctx.measureText(label).width;
      const padX = 5 / globalScale;
      const padY = 2.5 / globalScale;
      const labelY = y + radius + fontSize * 1.1;
      const boxW = textWidth + padX * 2;
      const boxH = fontSize + padY * 2;

      drawRoundedRect(ctx, x - boxW / 2, labelY - boxH / 2, boxW, boxH, 4 / globalScale);
      ctx.fillStyle = isSelected
        ? '#FF2E63'
        : isDark
          ? 'rgba(10, 10, 13, 0.96)'
          : 'rgba(255, 255, 255, 0.94)';
      ctx.fill();
      ctx.lineWidth = 0.8 / globalScale;
      ctx.strokeStyle = isSelected ? '#FF2E63' : isDark ? '#3F3F46' : '#A6E3E9';
      ctx.stroke();

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = isSelected ? '#FFFFFF' : isDark ? '#F4F4F5' : '#0F3D40';
      ctx.fillText(label, x, labelY);
    },
    [isDark, selected],
  );

  const handleTogglePin = async (node: MapNode) => {
    if (!node.note_id) return;
    await api.togglePin(node.note_id, !node.is_pinned);
    await loadMap();
    setSelected((prev) => (prev ? { ...prev, is_pinned: !prev.is_pinned } : null));
  };

  const askAboutNode = (node: MapNode) => {
    if (!node.scope_type || !node.scope_value) return;
    const sp = new URLSearchParams({
      scope_type: node.scope_type,
      scope_value: node.scope_value,
      label: node.label,
    });
    if (node.note_id) sp.set('scope_note_id', node.note_id);
    navigate(`/recall?${sp.toString()}`);
  };

  const askAboutIndividualNote = (noteId: string, label: string) => {
    const sp = new URLSearchParams({
      scope_type: 'note',
      scope_value: noteId,
      scope_note_id: noteId,
      label,
    });
    navigate(`/recall?${sp.toString()}`);
  };

  const hasFilters = Boolean(authorFilter || sourceFilter || topicFilter || dateFrom || dateTo);
  const filterClass =
    'h-9 rounded-xl border border-[#A6E3E9] bg-white px-3 text-xs font-semibold focus:border-[#FF2E63] focus:outline-none dark:border-zinc-800 dark:bg-[#09090B] dark:text-zinc-100';

  return (
    <div className="space-y-6">
      <section className="surface-card rounded-3xl border border-[#A6E3E9] dark:border-zinc-800 p-5 sm:p-6 shadow-[0_14px_34px_-16px_rgba(15,61,64,0.18)] dark:shadow-none">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#A6E3E9]/60 dark:border-zinc-800">
          <div className="flex items-center gap-2.5">
            <span className="inline-flex h-7 w-7 items-center justify-center rounded-xl bg-[#FF2E63]/12 text-[#FF2E63]">
              <Compass className="h-4 w-4" />
            </span>
            <div>
              <h1 className="text-lg font-extrabold tracking-tight text-[#0F3D40] dark:text-zinc-100">
                Memory Map
              </h1>
              <p className="text-xs text-[#0F3D40]/75 dark:text-zinc-400">
                Sources, authors/speakers, and important or pinned memories (capped around 60 visible nodes).
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {data && (
              <span className="rounded-full bg-[#FF2E63] px-3 py-1 text-xs font-bold text-white shadow-2xs">
                {data.stats.visible_nodes} visible nodes
                {data.stats.collapsed_nodes > 0 ? ` (${data.stats.collapsed_nodes} collapsed)` : ''}
              </span>
            )}
            {hasFilters && (
              <button
                type="button"
                onClick={() => {
                  setAuthorFilter('');
                  setSourceFilter('');
                  setTopicFilter('');
                  setDateFrom('');
                  setDateTo('');
                }}
                className="inline-flex h-8 items-center gap-1 rounded-xl border border-[#A6E3E9] bg-white px-3 text-xs font-bold hover:border-[#FF2E63]/50 hover:text-[#FF2E63] dark:border-zinc-800 dark:bg-[#141418] dark:text-zinc-200 transition"
              >
                <RotateCcw className="h-3 w-3" />
                Reset
              </button>
            )}
          </div>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
          <select
            aria-label="Filter by author"
            value={authorFilter}
            onChange={(e) => setAuthorFilter(e.target.value)}
            className={filterClass}
          >
            <option value="">All authors</option>
            {data?.facets.authors.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>
          <select
            aria-label="Filter by source"
            value={sourceFilter}
            onChange={(e) => setSourceFilter(e.target.value)}
            className={filterClass}
          >
            <option value="">All sources</option>
            {data?.facets.sources.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
          <select
            aria-label="Filter by topic"
            value={topicFilter}
            onChange={(e) => setTopicFilter(e.target.value)}
            className={filterClass}
          >
            <option value="">All topics</option>
            {data?.facets.topics.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
          <input
            aria-label="From date"
            type="date"
            value={dateFrom}
            onChange={(e) => setDateFrom(e.target.value)}
            className={filterClass}
          />
          <input
            aria-label="To date"
            type="date"
            value={dateTo}
            onChange={(e) => setDateTo(e.target.value)}
            className={filterClass}
          />
        </div>
      </section>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-stretch">
        <div
          ref={containerRef}
          className="relative lg:col-span-8 overflow-hidden rounded-3xl border border-[#A6E3E9] bg-white/85 dark:border-zinc-800 dark:bg-black shadow-[0_14px_34px_-16px_rgba(15,61,64,0.18)] dark:shadow-none min-h-[440px]"
        >
          <div className="absolute right-3.5 top-3.5 z-10 inline-flex items-center gap-1 rounded-xl border border-[#A6E3E9] bg-white/95 dark:border-zinc-800 dark:bg-[#0D0D10]/95 p-1 shadow-xs backdrop-blur-xs">
            <button
              type="button"
              aria-label="Zoom in"
              onClick={() => fgRef.current?.zoom((fgRef.current.zoom() || 1) * 1.25, 250)}
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-xs font-bold hover:bg-[#CBF1F5] dark:hover:bg-[#19191F] transition"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              aria-label="Zoom out"
              onClick={() => fgRef.current?.zoom((fgRef.current.zoom() || 1) * 0.8, 250)}
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-xs font-bold hover:bg-[#CBF1F5] dark:hover:bg-[#19191F] transition"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={fitViewSafely}
              className="inline-flex h-7 items-center gap-1 rounded-lg bg-[#CBF1F5] px-2.5 text-xs font-bold hover:bg-[#A6E3E9] dark:bg-[#19191F] dark:text-zinc-200 dark:hover:bg-[#24242C] transition"
            >
              <Maximize2 className="h-3 w-3" />
              Fit
            </button>
          </div>

          {loading ? (
            <div className="flex h-[440px] items-center justify-center text-sm font-semibold">
              Loading Memory Map...
            </div>
          ) : !data || data.nodes.length === 0 ? (
            <div className="flex h-[440px] flex-col items-center justify-center p-8 text-center">
              <Sparkles className="h-8 w-8 text-[#FF2E63] mb-2" />
              <h2 className="text-lg font-extrabold">Your Memory Map is waiting to grow</h2>
              <p className="mt-2 max-w-md text-sm text-[#0F3D40]/75 dark:text-zinc-400">
                Save notes mentioning authors, podcasts, books, or pin an important memory — your map will connect them automatically as you capture.
              </p>
            </div>
          ) : (
            <ForceGraph2D
              ref={fgRef}
              width={size.width}
              height={size.height}
              graphData={{ nodes: data.nodes, links: data.links }}
              nodeId="id"
              minZoom={0.4}
              maxZoom={2.5}
              nodeCanvasObjectMode={() => 'replace'}
              nodeCanvasObject={drawNode}
              linkColor={() => (isDark ? '#27272A' : '#A6E3E9')}
              linkWidth={1.6}
              onNodeClick={(node) => setSelected(node)}
              cooldownTicks={80}
              onEngineStop={fitViewSafely}
            />
          )}
        </div>

        <aside className="surface-card lg:col-span-4 flex flex-col justify-between rounded-3xl border border-[#A6E3E9] dark:border-zinc-800 p-5 shadow-[0_14px_34px_-16px_rgba(15,61,64,0.18)] dark:shadow-none min-h-[440px] max-h-[620px] overflow-y-auto">
          {!selected ? (
            <div className="flex h-full flex-col justify-between text-sm text-[#0F3D40]/80 dark:text-zinc-300 space-y-4">
              <div className="space-y-4">
                <div>
                  <h2 className="text-base font-extrabold text-[#0F3D40] dark:text-zinc-100">
                    Node inspector
                  </h2>
                  <p className="mt-1 text-xs leading-relaxed text-[#0F3D40]/75 dark:text-zinc-400">
                    Click any source, author, or memory node on the map to inspect details, ask across all notes by an author (combined), or pick an individual note.
                  </p>
                </div>
                <div className="rounded-2xl border border-[#A6E3E9]/80 bg-[#CBF1F5]/45 dark:border-zinc-800 dark:bg-[#111115] p-3.5 space-y-2.5 text-xs font-semibold">
                  <div className="flex items-center gap-2.5">
                    <span className="h-3 w-3 rounded-full bg-[#71C9CE] border border-[#0F3D40] dark:border-zinc-300" /> Source
                  </div>
                  <div className="flex items-center gap-2.5">
                    <span className="h-3 w-3 rounded-full bg-[#A6E3E9] dark:bg-zinc-600 border border-[#0F3D40] dark:border-zinc-300" /> Author / Speaker
                  </div>
                  <div className="flex items-center gap-2.5">
                    <span className="h-3 w-3 rounded-full bg-[#CBF1F5] dark:bg-zinc-800 border border-[#0F3D40] dark:border-zinc-300" /> Important Memory
                  </div>
                  <div className="flex items-center gap-2.5">
                    <span className="h-3 w-3 rounded-full bg-[#FF2E63] border border-[#be1241]" /> Pinned Memory
                  </div>
                </div>
              </div>
              {data && (
                <div className="rounded-2xl border border-[#A6E3E9]/70 bg-[#E3FDFD]/60 dark:border-zinc-800 dark:bg-[#111115] p-3.5 text-xs space-y-1">
                  <div className="font-bold text-[#0F3D40] dark:text-zinc-100">Graph overview</div>
                  <div className="text-[#0F3D40]/70 dark:text-zinc-400 tabular-nums">
                    {data.stats.visible_nodes} visible node(s) · {data.links.length} connection(s)
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-3.5 text-sm">
              <div className="flex items-start justify-between gap-2 pb-2.5 border-b border-[#A6E3E9]/60 dark:border-zinc-800">
                <div>
                  <span className="rounded-full bg-[#FF2E63]/10 border border-[#FF2E63]/35 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide text-[#FF2E63]">
                    {selected.kind}
                  </span>
                  <h2 className="mt-1.5 text-lg font-extrabold leading-snug">{selected.label}</h2>
                </div>
                <button
                  type="button"
                  onClick={() => setSelected(null)}
                  className="rounded-lg border border-[#A6E3E9] bg-white px-2.5 py-1 text-xs font-bold hover:border-[#FF2E63]/50 hover:text-[#FF2E63] dark:border-zinc-800 dark:bg-[#141418] dark:text-zinc-200 transition"
                >
                  Close
                </button>
              </div>

              {selected.kind === 'cluster' ? (
                <ul className="space-y-1.5 text-xs">
                  {selected.items?.map((item) => (
                    <li
                      key={item.id}
                      className="rounded-xl bg-[#E3FDFD] dark:bg-[#111115] px-3 py-2 border border-[#A6E3E9] dark:border-zinc-800 font-medium"
                    >
                      {item.label}
                    </li>
                  ))}
                </ul>
              ) : (
                <>
                  {selected.summary && <RichText text={selected.summary} className="text-sm" />}
                  {selected.raw_text && (
                    <blockquote className="rounded-2xl border-l-4 border-[#FF2E63] bg-[#E3FDFD]/75 dark:bg-black p-3 text-xs whitespace-pre-wrap border border-y-[#A6E3E9]/50 border-r-[#A6E3E9]/50 dark:border-y-zinc-800 dark:border-r-zinc-800">
                      {selected.raw_text}
                    </blockquote>
                  )}
                  <div className="rounded-2xl bg-[#CBF1F5]/45 dark:bg-[#111115] p-3 space-y-1 text-xs border border-[#A6E3E9]/70 dark:border-zinc-800">
                    {selected.author_or_speaker && (
                      <p><span className="font-bold">Author:</span> {selected.author_or_speaker}</p>
                    )}
                    {selected.source_title && (
                      <p><span className="font-bold">Source:</span> {selected.source_title}</p>
                    )}
                    {selected.created_at_local && (
                      <p><span className="font-bold">Saved:</span> {selected.created_at_local}</p>
                    )}
                    {selected.updated_at_local && (
                      <p><span className="font-bold">Edited:</span> {selected.updated_at_local}</p>
                    )}
                    {selected.note_count !== undefined && (
                      <p><span className="font-bold">Connected notes:</span> {selected.note_count}</p>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2 pt-1">
                    {selected.note_id && (
                      <>
                        <button
                          type="button"
                          onClick={() => void handleTogglePin(selected)}
                          className="rounded-xl border border-[#A6E3E9] bg-white px-3 py-2 text-xs font-bold hover:border-[#FF2E63]/50 hover:text-[#FF2E63] dark:border-zinc-800 dark:bg-[#141418] dark:text-zinc-200 transition"
                        >
                          {selected.is_pinned ? 'Unpin' : 'Pin'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingNoteId(selected.note_id!)}
                          className="rounded-xl border border-[#A6E3E9] bg-white px-3 py-2 text-xs font-bold hover:border-[#FF2E63]/50 hover:text-[#FF2E63] dark:border-zinc-800 dark:bg-[#141418] dark:text-zinc-200 transition"
                        >
                          Edit
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => askAboutNode(selected)}
                      className="rounded-xl bg-[#FF2E63] px-3.5 py-2 text-xs font-bold text-white shadow-xs hover:bg-[#e02454] transition"
                    >
                      {selected.kind === 'author'
                        ? `Ask combined (${selected.note_count || 1} notes)`
                        : selected.kind === 'source'
                          ? `Ask about this source (${selected.note_count || 1})`
                          : 'Ask about this note'}
                    </button>
                  </div>

                  {selected.connected_notes && selected.connected_notes.length > 0 && (
                    <div className="pt-3 border-t border-[#A6E3E9]/80 dark:border-zinc-800 space-y-2.5">
                      <h3 className="text-[11px] font-extrabold uppercase tracking-wider text-[#0F3D40]/70 dark:text-zinc-400">
                        Individual notes
                      </h3>
                      {selected.connected_notes.map((cn) => (
                        <div
                          key={cn.id}
                          className="rounded-2xl border border-[#A6E3E9] bg-white/90 dark:border-zinc-800 dark:bg-[#111115] p-3 text-xs space-y-1.5"
                        >
                          <div className="font-bold text-[#0F3D40] dark:text-zinc-100">{cn.title}</div>
                          <p className="text-[#0F3D40]/80 dark:text-zinc-300 leading-relaxed">{cn.excerpt}</p>
                          <div className="text-[11px] text-[#0F3D40]/60 dark:text-zinc-500">{cn.created_at_local}</div>
                          <div className="flex flex-wrap gap-1.5 pt-1">
                            <button
                              type="button"
                              onClick={() => askAboutIndividualNote(cn.id, cn.title)}
                              className="rounded-lg bg-[#FF2E63] px-2.5 py-1 font-bold text-white hover:bg-[#e02454] transition"
                            >
                              Ask about this note
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingNoteId(cn.id)}
                              className="rounded-lg border border-[#A6E3E9] bg-[#E3FDFD] dark:border-zinc-700 dark:bg-[#09090B] px-2.5 py-1 font-bold hover:border-[#FF2E63]/50 transition"
                            >
                              Edit
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </aside>
      </div>

      {editingNoteId && (
        <NoteEditorModal
          noteId={editingNoteId}
          onClose={() => setEditingNoteId(null)}
          onUpdated={() => void loadMap()}
        />
      )}
    </div>
  );
}
