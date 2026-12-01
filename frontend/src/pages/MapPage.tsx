import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import ForceGraph2D, { type ForceGraphMethods } from 'react-force-graph-2d';
import { api } from '../api';
import { NoteEditorModal } from '../components/NoteEditorModal';
import type { MapLink, MapNode, MapResponse } from '../types';

export function MapPage() {
  const navigate = useNavigate();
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
        const h = Math.max(420, Math.min(620, Math.floor(window.innerHeight * 0.62)));
        setSize({ width: w, height: h });
      }
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  const fitViewSafely = useCallback(() => {
    const fg = fgRef.current;
    if (!fg) return;
    fg.zoomToFit(250, 95);
    window.setTimeout(() => {
      const currentZoom = fg.zoom();
      if (typeof currentZoom === 'number' && currentZoom > 2.2) {
        fg.zoom(2.2, 200);
      }
    }, 280);
  }, []);

  const drawNode = useCallback(
    (node: MapNode, ctx: CanvasRenderingContext2D, globalScale: number) => {
      const x = node.x ?? 0;
      const y = node.y ?? 0;
      const radius = node.kind === 'source' ? 7 : node.kind === 'author' ? 6.5 : node.kind === 'cluster' ? 8 : 5.5;

      ctx.beginPath();
      ctx.arc(x, y, radius, 0, 2 * Math.PI, false);
      if (node.kind === 'source') {
        ctx.fillStyle = '#71C9CE';
      } else if (node.kind === 'author') {
        ctx.fillStyle = '#A6E3E9';
      } else if (node.kind === 'cluster') {
        ctx.fillStyle = '#E3FDFD';
      } else {
        ctx.fillStyle = node.is_pinned ? '#FF2E63' : '#CBF1F5';
      }
      ctx.fill();
      ctx.lineWidth = node.id === selected?.id ? 2.5 / globalScale : 1.2 / globalScale;
      ctx.strokeStyle = node.id === selected?.id ? '#FF2E63' : '#0F3D40';
      ctx.stroke();

      const showLabel = globalScale >= 0.7 || node.kind !== 'note' || node.is_pinned;
      if (!showLabel) return;

      const fontSize = Math.max(11 / globalScale, 3.5);
      ctx.font = `600 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
      const label = node.label.length > 24 ? `${node.label.slice(0, 23)}…` : node.label;
      const textWidth = ctx.measureText(label).width;
      const padX = 4 / globalScale;
      const padY = 2 / globalScale;
      const labelY = y + radius + fontSize * 0.95;

      ctx.fillStyle = 'rgba(227, 253, 253, 0.92)';
      ctx.fillRect(
        x - textWidth / 2 - padX,
        labelY - fontSize / 2 - padY,
        textWidth + padX * 2,
        fontSize + padY * 2,
      );

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#0F3D40';
      ctx.fillText(label, x, labelY);
    },
    [selected],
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

  return (
    <div className="space-y-5">
      <section className="rounded-3xl border border-[#A6E3E9] bg-[#CBF1F5] p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold">Memory Map</h1>
            <p className="text-xs text-[#0F3D40]/80">
              Showing sources, authors/speakers, and important or pinned memories (capped around 60 visible nodes).
            </p>
          </div>
          {data && (
            <span className="rounded-full bg-[#E3FDFD] border border-[#A6E3E9] px-3 py-1 text-xs font-semibold">
              {data.stats.visible_nodes} visible nodes
              {data.stats.collapsed_nodes > 0 ? ` (${data.stats.collapsed_nodes} collapsed)` : ''}
            </span>
          )}
        </div>

        <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-5">
          <select
            aria-label="Filter by author"
            value={authorFilter}
            onChange={(e) => setAuthorFilter(e.target.value)}
            className="rounded-xl border border-[#A6E3E9] bg-[#E3FDFD] px-3 py-2 text-xs font-medium"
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
            className="rounded-xl border border-[#A6E3E9] bg-[#E3FDFD] px-3 py-2 text-xs font-medium"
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
            className="rounded-xl border border-[#A6E3E9] bg-[#E3FDFD] px-3 py-2 text-xs font-medium"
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
            className="rounded-xl border border-[#A6E3E9] bg-[#E3FDFD] px-3 py-2 text-xs"
          />
          <div className="flex gap-2">
            <input
              aria-label="To date"
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="flex-1 rounded-xl border border-[#A6E3E9] bg-[#E3FDFD] px-3 py-2 text-xs"
            />
            {(authorFilter || sourceFilter || topicFilter || dateFrom || dateTo) && (
              <button
                type="button"
                onClick={() => {
                  setAuthorFilter('');
                  setSourceFilter('');
                  setTopicFilter('');
                  setDateFrom('');
                  setDateTo('');
                }}
                className="rounded-xl border border-[#A6E3E9] bg-[#E3FDFD] px-2.5 text-xs font-semibold hover:bg-[#A6E3E9]"
              >
                Reset
              </button>
            )}
          </div>
        </div>
      </section>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <div
          ref={containerRef}
          className="relative lg:col-span-2 overflow-hidden rounded-3xl border border-[#A6E3E9] bg-[#E3FDFD] shadow-sm min-h-[420px]"
        >
          <div className="absolute right-3 top-3 z-10 flex gap-1.5">
            <button
              type="button"
              onClick={() => fgRef.current?.zoom((fgRef.current.zoom() || 1) * 1.25, 250)}
              className="rounded-lg border border-[#A6E3E9] bg-[#CBF1F5] px-2.5 py-1 text-xs font-bold hover:bg-[#A6E3E9]"
            >
              +
            </button>
            <button
              type="button"
              onClick={() => fgRef.current?.zoom((fgRef.current.zoom() || 1) * 0.8, 250)}
              className="rounded-lg border border-[#A6E3E9] bg-[#CBF1F5] px-2.5 py-1 text-xs font-bold hover:bg-[#A6E3E9]"
            >
              -
            </button>
            <button
              type="button"
              onClick={fitViewSafely}
              className="rounded-lg border border-[#A6E3E9] bg-[#CBF1F5] px-2.5 py-1 text-xs font-bold hover:bg-[#A6E3E9]"
            >
              Fit
            </button>
          </div>

          {loading ? (
            <div className="flex h-[420px] items-center justify-center text-sm">Loading Memory Map...</div>
          ) : !data || data.nodes.length === 0 ? (
            <div className="flex h-[420px] flex-col items-center justify-center p-8 text-center">
              <h2 className="text-lg font-bold">Your Memory Map is waiting to grow</h2>
              <p className="mt-2 max-w-md text-sm text-[#0F3D40]/80">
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
              linkColor={() => '#A6E3E9'}
              linkWidth={1.5}
              onNodeClick={(node) => setSelected(node)}
              cooldownTicks={80}
              onEngineStop={fitViewSafely}
            />
          )}
        </div>

        <aside className="rounded-3xl border border-[#A6E3E9] bg-[#CBF1F5] p-5 shadow-sm max-h-[620px] overflow-y-auto">
          {!selected ? (
            <div className="text-sm text-[#0F3D40]/80 space-y-2">
              <h2 className="text-base font-bold text-[#0F3D40]">Node inspector</h2>
              <p>
                Click any source, author, or memory node on the map to inspect details, ask across all notes by an author (combined), or pick an individual note.
              </p>
              <div className="pt-2 space-y-1.5 text-xs">
                <div className="flex items-center gap-2"><span className="h-3 w-3 rounded-full bg-[#71C9CE] border border-[#0F3D40]" /> Source</div>
                <div className="flex items-center gap-2"><span className="h-3 w-3 rounded-full bg-[#A6E3E9] border border-[#0F3D40]" /> Author / Speaker</div>
                <div className="flex items-center gap-2"><span className="h-3 w-3 rounded-full bg-[#CBF1F5] border border-[#0F3D40]" /> Important Memory</div>
                <div className="flex items-center gap-2"><span className="h-3 w-3 rounded-full bg-[#FF2E63] border border-[#0F3D40]" /> Pinned Memory</div>
              </div>
            </div>
          ) : (
            <div className="space-y-3 text-sm">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <span className="rounded-full bg-[#E3FDFD] border border-[#A6E3E9] px-2.5 py-0.5 text-xs font-semibold">
                    {selected.kind}
                  </span>
                  <h2 className="mt-1.5 text-lg font-bold">{selected.label}</h2>
                </div>
                <button
                  type="button"
                  onClick={() => setSelected(null)}
                  className="text-xs underline"
                >
                  Close
                </button>
              </div>

              {selected.kind === 'cluster' ? (
                <ul className="space-y-1 text-xs">
                  {selected.items?.map((item) => (
                    <li key={item.id} className="rounded-lg bg-[#E3FDFD] px-3 py-1.5 border border-[#A6E3E9]">
                      {item.label}
                    </li>
                  ))}
                </ul>
              ) : (
                <>
                  {selected.summary && <p className="text-sm leading-relaxed">{selected.summary}</p>}
                  {selected.raw_text && (
                    <blockquote className="rounded-xl border-l-4 border-[#71C9CE] bg-[#E3FDFD] p-3 text-xs whitespace-pre-wrap">
                      {selected.raw_text}
                    </blockquote>
                  )}
                  <div className="space-y-1 text-xs">
                    {selected.author_or_speaker && (
                      <p><span className="font-semibold">Author:</span> {selected.author_or_speaker}</p>
                    )}
                    {selected.source_title && (
                      <p><span className="font-semibold">Source:</span> {selected.source_title}</p>
                    )}
                    {selected.created_at_local && (
                      <p><span className="font-semibold">Saved:</span> {selected.created_at_local}</p>
                    )}
                    {selected.updated_at_local && (
                      <p><span className="font-semibold">Edited:</span> {selected.updated_at_local}</p>
                    )}
                    {selected.note_count !== undefined && (
                      <p><span className="font-semibold">Connected notes:</span> {selected.note_count}</p>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2 pt-1">
                    {selected.note_id && (
                      <>
                        <button
                          type="button"
                          onClick={() => void handleTogglePin(selected)}
                          className="rounded-xl border border-[#A6E3E9] bg-[#E3FDFD] px-3 py-2 text-xs font-bold hover:bg-[#A6E3E9]"
                        >
                          {selected.is_pinned ? 'Unpin' : 'Pin'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingNoteId(selected.note_id!)}
                          className="rounded-xl border border-[#A6E3E9] bg-[#E3FDFD] px-3 py-2 text-xs font-bold hover:bg-[#A6E3E9]"
                        >
                          Edit
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => askAboutNode(selected)}
                      className="rounded-xl bg-[#71C9CE] px-3.5 py-2 text-xs font-bold text-[#0F3D40] hover:bg-[#A6E3E9]"
                    >
                      {selected.kind === 'author'
                        ? `Ask combined (${selected.note_count || 1} notes)`
                        : selected.kind === 'source'
                          ? `Ask about this source (${selected.note_count || 1})`
                          : 'Ask about this note'}
                    </button>
                  </div>

                  {selected.connected_notes && selected.connected_notes.length > 0 && (
                    <div className="pt-3 border-t border-[#A6E3E9] space-y-2">
                      <h3 className="text-xs font-bold uppercase tracking-wide opacity-80">
                        Individual notes
                      </h3>
                      {selected.connected_notes.map((cn) => (
                        <div
                          key={cn.id}
                          className="rounded-xl border border-[#A6E3E9] bg-[#E3FDFD] p-3 text-xs space-y-1.5"
                        >
                          <div className="font-bold text-[#0F3D40]">{cn.title}</div>
                          <p className="text-[#0F3D40]/80">{cn.excerpt}</p>
                          <div className="text-[11px] opacity-70">{cn.created_at_local}</div>
                          <div className="flex flex-wrap gap-1.5 pt-1">
                            <button
                              type="button"
                              onClick={() => askAboutIndividualNote(cn.id, cn.title)}
                              className="rounded-lg bg-[#71C9CE] px-2.5 py-1 font-bold text-[#0F3D40] hover:bg-[#A6E3E9]"
                            >
                              Ask about this note
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingNoteId(cn.id)}
                              className="rounded-lg border border-[#A6E3E9] bg-[#CBF1F5] px-2.5 py-1 font-semibold hover:bg-[#A6E3E9]"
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
