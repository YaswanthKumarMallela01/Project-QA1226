import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  CalendarClock,
  Compass,
  ExternalLink,
  Focus,
  Layers,
  Maximize2,
  Minus,
  Pause,
  Pin,
  Play,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  UserCheck,
  X,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import ForceGraph2D, { type ForceGraphMethods } from 'react-force-graph-2d';
import { api } from '../api';
import { NoteEditorModal } from '../components/NoteEditorModal';
import { RichText } from '../components/RichText';
import { useTheme } from '../theme';
import type { MapLink, MapNode, MapResponse, MapViewMode } from '../types';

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

function linkEndpointId(endpoint: string | MapNode): string {
  return typeof endpoint === 'string' ? endpoint : endpoint.id;
}

/**
 * Custom anisotropic d3 collision force treating each node + horizontal pill label
 * as an ellipse (~172x60 layout units) so labels never stack on top of one another.
 */
function createPillCollideForce() {
  let simNodes: MapNode[] = [];
  const force = (alpha: number) => {
    const strength = Math.min(1, Math.max(0.15, alpha * 1.45));
    for (let i = 0; i < simNodes.length; i++) {
      const a = simNodes[i];
      if (a.x == null || a.y == null) continue;
      for (let j = i + 1; j < simNodes.length; j++) {
        const b = simNodes[j];
        if (b.x == null || b.y == null) continue;
        const dx = b.x - a.x || (i % 2 === 0 ? 0.5 : -0.5);
        const dy = b.y - a.y || (j % 2 === 0 ? 0.5 : -0.5);
        const isHubA = a.kind !== 'note';
        const isHubB = b.kind !== 'note';
        const minW = isHubA || isHubB ? 180 : 168;
        const minH = isHubA || isHubB ? 66 : 58;
        const nx = dx / minW;
        const ny = dy / minH;
        const dist = Math.sqrt(nx * nx + ny * ny) || 0.01;
        if (dist < 1) {
          const overlap = (1 - dist) / dist;
          const ox = dx * overlap * 0.48 * strength;
          const oy = dy * overlap * 0.48 * strength;
          a.vx = (a.vx || 0) - ox;
          a.vy = (a.vy || 0) - oy;
          b.vx = (b.vx || 0) + ox;
          b.vy = (b.vy || 0) + oy;
        }
      }
    }
  };
  force.initialize = (nodes: MapNode[]) => {
    simNodes = nodes;
  };
  return force;
}

export function MapPage() {
  const navigate = useNavigate();
  const { isDark } = useTheme();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const fgRef = useRef<ForceGraphMethods<MapNode, MapLink> | undefined>(undefined);

  const [size, setSize] = useState({ width: 760, height: 540 });
  const [data, setData] = useState<MapResponse | null>(null);
  const [selected, setSelected] = useState<MapNode | null>(null);
  const [hoveredNode, setHoveredNode] = useState<MapNode | null>(null);

  const [authorFilter, setAuthorFilter] = useState('');
  const [sourceFilter, setSourceFilter] = useState('');
  const [topicFilter, setTopicFilter] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [displayMode, setDisplayMode] = useState<'authors' | 'graph'>('authors');
  const [viewMode, setViewMode] = useState<MapViewMode>('clustered');
  const [includeTopicHubs, setIncludeTopicHubs] = useState(false);
  const [densityCap, setDensityCap] = useState<number>(32);
  const [nodeSearch, setNodeSearch] = useState('');
  const [timelineDates, setTimelineDates] = useState<string[]>([]);
  const [timelineIndex, setTimelineIndex] = useState<number | null>(null);
  const [isPlayingGrowth, setIsPlayingGrowth] = useState(false);

  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const suppressAutoFitRef = useRef(false);

  const effectiveDateTo =
    timelineIndex !== null && timelineDates[timelineIndex] ? timelineDates[timelineIndex] : dateTo;

  const loadMap = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getMap({
        author: authorFilter || undefined,
        source: sourceFilter || undefined,
        topic: topicFilter || undefined,
        date_from: dateFrom ? new Date(`${dateFrom}T00:00:00`).toISOString() : undefined,
        date_to: effectiveDateTo ? new Date(`${effectiveDateTo}T23:59:59`).toISOString() : undefined,
        view: viewMode,
        topic_hubs: includeTopicHubs || undefined,
        max_nodes: densityCap,
      });
      setData(res);
      if (res.stats.timeline_dates && res.stats.timeline_dates.length > 0) {
        setTimelineDates(res.stats.timeline_dates);
      }
      setSelected((prev) => (prev ? res.nodes.find((n) => n.id === prev.id) || null : null));
    } finally {
      setLoading(false);
    }
  }, [authorFilter, sourceFilter, topicFilter, dateFrom, effectiveDateTo, viewMode, includeTopicHubs, densityCap]);

  useEffect(() => {
    const delayMs = timelineIndex !== null ? 90 : 0;
    const t = window.setTimeout(() => {
      void loadMap();
    }, delayMs);
    return () => window.clearTimeout(t);
  }, [loadMap, timelineIndex]);

  useEffect(() => {
    if (!isPlayingGrowth || timelineDates.length <= 1) return;
    const id = window.setInterval(() => {
      setTimelineIndex((prev) => {
        const current = prev === null ? 0 : prev;
        if (current >= timelineDates.length - 1) {
          setIsPlayingGrowth(false);
          return null;
        }
        return current + 1;
      });
    }, 650);
    return () => window.clearInterval(id);
  }, [isPlayingGrowth, timelineDates.length]);

  useEffect(() => {
    if (displayMode !== 'graph') return;
    const el = containerRef.current;
    if (!el) return;
    const obs = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.max(320, Math.floor(entry.contentRect.width));
        const h = Math.max(460, Math.min(640, Math.floor(window.innerHeight * 0.64)));
        setSize({ width: w, height: h });
      }
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, [displayMode]);

  useEffect(() => {
    if (displayMode !== 'graph') return;
    const fg = fgRef.current;
    if (!fg || !data) return;
    const linkForce = fg.d3Force('link') as { distance?: (fn: (l: MapLink) => number) => void } | undefined;
    if (linkForce?.distance) {
      linkForce.distance((lnk) => (lnk.relation === 'shared_topic' ? 165 : 138));
    }
    const chargeForce = fg.d3Force('charge') as { strength?: (s: number) => void } | undefined;
    if (chargeForce?.strength) {
      chargeForce.strength(data.nodes.length <= 12 ? -640 : -520);
    }
    // Register elliptical pill collision avoidance so node labels never overlap
    (fg.d3Force as (name: string, fn: unknown) => void)('collide', createPillCollideForce());
    fg.d3ReheatSimulation();
  }, [data, displayMode]);

  const fitViewSafely = useCallback(() => {
    if (suppressAutoFitRef.current) {
      suppressAutoFitRef.current = false;
      return;
    }
    const fg = fgRef.current;
    if (!fg) return;
    fg.zoomToFit(280, 88);
    window.setTimeout(() => {
      const currentZoom = fg.zoom();
      if (typeof currentZoom === 'number' && currentZoom > 1.25) {
        fg.zoom(1.25, 220);
      }
    }, 300);
  }, []);

  const focusSubgraphOnNode = useCallback((node: MapNode) => {
    if (node.scope_type === 'topic' && node.scope_value) {
      setTopicFilter(node.scope_value);
      setAuthorFilter('');
      setSourceFilter('');
      setSelected(null);
      return;
    }
    if (node.scope_type === 'source' && node.scope_value) {
      setSourceFilter(node.scope_value);
      setTopicFilter('');
      setAuthorFilter('');
      setSelected(null);
      return;
    }
    if (node.scope_type === 'author' && node.scope_value) {
      setAuthorFilter(node.scope_value);
      setTopicFilter('');
      setSourceFilter('');
      setSelected(null);
    }
  }, []);

  const activeFocusId = hoveredNode?.id || selected?.id || null;

  // CRITICAL (Issue #10): Memoize graphData strictly on `data` so hovering/selecting NEVER resets ForceGraph2D physics
  const graphData = useMemo(() => {
    if (!data) return { nodes: [] as MapNode[], links: [] as MapLink[] };
    const authorOrder = new Map<string, number>();
    let idx = 0;
    for (const n of data.nodes) {
      const aKey = (n.author_or_speaker || (n.kind === 'author' ? n.label : '') || 'unattributed').toLowerCase();
      if (!authorOrder.has(aKey)) {
        authorOrder.set(aKey, idx++);
      }
    }
    const cols = Math.max(1, Math.min(4, authorOrder.size));
    const clonedNodes = data.nodes.map((n, i) => {
      const aKey = (n.author_or_speaker || (n.kind === 'author' ? n.label : '') || 'unattributed').toLowerCase();
      const col = (authorOrder.get(aKey) ?? 0) % cols;
      const row = Math.floor((authorOrder.get(aKey) ?? 0) / cols);
      const jitterX = ((i * 53) % 120) - 60;
      const jitterY = ((i * 37) % 120) - 60;
      return {
        ...n,
        x: (col - (cols - 1) / 2) * 320 + jitterX,
        y: row * 240 + jitterY,
      };
    });
    const clonedLinks = data.links.map((l) => ({
      source: linkEndpointId(l.source),
      target: linkEndpointId(l.target),
      relation: l.relation,
      label: l.label,
    }));
    return { nodes: clonedNodes, links: clonedLinks };
  }, [data]);

  const filteredAuthorGroups = useMemo(() => {
    const groups = data?.author_groups || [];
    const q = nodeSearch.trim().toLowerCase();
    if (!q) return groups;
    return groups
      .map((g) => {
        if (g.author.toLowerCase().includes(q)) return g;
        const matchedNotes = g.notes.filter((n) =>
          [
            n.title,
            n.summary || '',
            n.raw_text,
            n.source_title || '',
            n.author_or_speaker || '',
            ...(n.topics || []),
          ]
            .join(' ')
            .toLowerCase()
            .includes(q),
        );
        if (matchedNotes.length === 0) return null;
        return { ...g, note_count: matchedNotes.length, notes: matchedNotes };
      })
      .filter((g): g is NonNullable<typeof g> => g !== null);
  }, [data?.author_groups, nodeSearch]);

  const neighborsById = useMemo(() => {
    const map = new Map<string, Set<string>>();
    if (!data) return map;
    for (const lnk of data.links) {
      const s = linkEndpointId(lnk.source);
      const t = linkEndpointId(lnk.target);
      if (!map.has(s)) map.set(s, new Set());
      if (!map.has(t)) map.set(t, new Set());
      map.get(s)!.add(t);
      map.get(t)!.add(s);
    }
    return map;
  }, [data]);

  const searchNeedle = nodeSearch.trim().toLowerCase();
  const matchedNodes = useMemo(() => {
    if (!data || !searchNeedle) return [] as MapNode[];
    const scored: { node: MapNode; score: number }[] = [];
    for (const n of data.nodes) {
      const labelLow = n.label.toLowerCase();
      const metaBlob = [
        ...(n.topics || []),
        n.author_or_speaker || '',
        n.source_title || '',
        n.scope_value || '',
      ]
        .join(' ')
        .toLowerCase();
      const childBlob = [
        ...(n.connected_notes || []).map((c) => `${c.title} ${c.author_or_speaker || ''} ${c.source_title || ''}`),
        ...(n.items || []).map((it) => it.label),
      ]
        .join(' ')
        .toLowerCase();

      let score = 0;
      if (labelLow === searchNeedle) score = 5;
      else if (labelLow.startsWith(searchNeedle)) score = 4;
      else if (labelLow.includes(searchNeedle)) score = 3;
      else if (metaBlob.includes(searchNeedle)) score = 2;
      else if (childBlob.includes(searchNeedle)) score = 1;

      if (score > 0) {
        // Prefer hub nodes cleanly over cluster buckets on exact ties
        const kindBonus = n.kind === 'author' || n.kind === 'topic' || n.kind === 'source' ? 0.2 : 0;
        scored.push({ node: n, score: score + kindBonus });
      }
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.map((s) => s.node);
  }, [data, searchNeedle]);
  const matchedIdSet = useMemo(() => new Set(matchedNodes.map((m) => m.id)), [matchedNodes]);

  const jumpToNode = (node: MapNode) => {
    suppressAutoFitRef.current = true;
    // Also resolve cloned node coordinates inside graphData when canvas is active
    const targetNode = graphData.nodes.find((gn) => gn.id === node.id) || node;
    setSelected(targetNode);
    if (displayMode === 'graph') {
      const fg = fgRef.current;
      if (fg && typeof targetNode.x === 'number' && typeof targetNode.y === 'number') {
        fg.centerAt(targetNode.x, targetNode.y, 350);
        fg.zoom(1.25, 350);
      }
    }
  };

  const drawNode = useCallback(
    (node: MapNode, ctx: CanvasRenderingContext2D, globalScale: number) => {
      const x = node.x ?? 0;
      const y = node.y ?? 0;
      const isSelected = node.id === selected?.id;
      const isHovered = node.id === hoveredNode?.id;
      const isSearchHit = searchNeedle.length > 0 && matchedIdSet.has(node.id);
      const activeNeighbors = activeFocusId ? neighborsById.get(activeFocusId) : undefined;
      const isInFocusNeighborhood =
        !activeFocusId || node.id === activeFocusId || Boolean(activeNeighbors?.has(node.id));
      const isDimmed =
        (Boolean(activeFocusId) && !isInFocusNeighborhood) ||
        (searchNeedle.length > 0 && !isSearchHit && !isSelected);

      ctx.save();
      ctx.globalAlpha = isDimmed ? 0.22 : 1.0;

      const radius =
        node.kind === 'topic'
          ? 8.5
          : node.kind === 'source'
            ? 7.5
            : node.kind === 'author'
              ? 7
              : node.kind === 'cluster'
                ? 8.5
                : 5.8;

      if (isSelected || isHovered || node.is_pinned || isSearchHit) {
        ctx.beginPath();
        ctx.arc(x, y, radius + 4.5 / globalScale, 0, 2 * Math.PI, false);
        ctx.fillStyle = isSearchHit
          ? 'rgba(255, 46, 99, 0.34)'
          : isDark
            ? 'rgba(255, 46, 99, 0.28)'
            : 'rgba(255, 46, 99, 0.18)';
        ctx.fill();
      }

      ctx.beginPath();
      ctx.arc(x, y, radius, 0, 2 * Math.PI, false);
      if (node.kind === 'topic') {
        ctx.fillStyle = isDark ? '#14B8A6' : '#0F766E';
      } else if (node.kind === 'source') {
        ctx.fillStyle = '#71C9CE';
      } else if (node.kind === 'author') {
        ctx.fillStyle = isDark ? '#3F3F46' : '#A6E3E9';
      } else if (node.kind === 'cluster') {
        ctx.fillStyle = isDark ? '#18181B' : '#FFFFFF';
      } else {
        ctx.fillStyle = node.is_pinned ? '#FF2E63' : isDark ? '#27272A' : '#CBF1F5';
      }
      ctx.fill();
      ctx.lineWidth = isSelected || isHovered ? 2.4 / globalScale : 1.5 / globalScale;
      ctx.strokeStyle =
        isSelected || isHovered || isSearchHit
          ? '#FF2E63'
          : node.is_pinned
            ? '#be1241'
            : node.kind === 'cluster'
              ? '#FF2E63'
              : isDark
                ? '#D4D4D8'
                : '#0F3D40';
      ctx.stroke();

      const totalVisible = data?.nodes.length ?? 0;
      const showLabel =
        totalVisible <= 18 ||
        globalScale >= 0.85 ||
        node.kind !== 'note' ||
        Boolean(node.is_pinned) ||
        isSelected ||
        isHovered ||
        isSearchHit ||
        Boolean(activeFocusId && isInFocusNeighborhood);

      if (!showLabel) {
        ctx.restore();
        return;
      }

      const fontSize = Math.max(10.5 / globalScale, 3.2);
      ctx.font = `700 ${fontSize}px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
      const baseLabel = node.label.length > 24 ? `${node.label.slice(0, 23)}…` : node.label;
      const label =
        node.kind === 'topic' && node.note_count ? `${baseLabel} (${node.note_count})` : baseLabel;
      const textWidth = ctx.measureText(label).width;
      const padX = 5.5 / globalScale;
      const padY = 2.8 / globalScale;
      const labelY = y + radius + fontSize * 1.15;
      const boxW = textWidth + padX * 2;
      const boxH = fontSize + padY * 2;

      drawRoundedRect(ctx, x - boxW / 2, labelY - boxH / 2, boxW, boxH, 4.5 / globalScale);
      ctx.fillStyle = isSelected
        ? '#FF2E63'
        : node.kind === 'topic'
          ? isDark
            ? 'rgba(13, 45, 44, 0.96)'
            : 'rgba(240, 253, 250, 0.96)'
          : isDark
            ? 'rgba(10, 10, 13, 0.96)'
            : 'rgba(255, 255, 255, 0.95)';
      ctx.fill();
      ctx.lineWidth = (isSelected || isSearchHit ? 1.2 : 0.8) / globalScale;
      ctx.strokeStyle =
        isSelected || isSearchHit
          ? '#FF2E63'
          : node.kind === 'topic'
            ? '#14B8A6'
            : isDark
              ? '#3F3F46'
              : '#A6E3E9';
      ctx.stroke();

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = isSelected
        ? '#FFFFFF'
        : node.kind === 'topic'
          ? isDark
            ? '#5EEAD4'
            : '#0F766E'
          : isDark
            ? '#F4F4F5'
            : '#0F3D40';
      ctx.fillText(label, x, labelY);
      ctx.restore();
    },
    [
      activeFocusId,
      data?.nodes.length,
      hoveredNode?.id,
      isDark,
      matchedIdSet,
      neighborsById,
      searchNeedle.length,
      selected?.id,
    ],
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

  const hasFilters = Boolean(
    authorFilter || sourceFilter || topicFilter || dateFrom || dateTo || nodeSearch || includeTopicHubs || timelineIndex !== null,
  );
  const clearAllFilters = () => {
    setAuthorFilter('');
    setSourceFilter('');
    setTopicFilter('');
    setDateFrom('');
    setDateTo('');
    setNodeSearch('');
    setIncludeTopicHubs(false);
    setTimelineIndex(null);
    setIsPlayingGrowth(false);
  };

  const filterClass =
    'h-9 rounded-xl border border-[#A6E3E9] bg-white px-3 text-xs font-semibold focus:border-[#FF2E63] focus:outline-none dark:border-zinc-800 dark:bg-[#09090B] dark:text-zinc-100';

  return (
    <div className="space-y-6">
      <section className="surface-card rounded-3xl border border-[#A6E3E9] dark:border-zinc-800 p-5 sm:p-6 shadow-[0_14px_34px_-16px_rgba(15,61,64,0.18)] dark:shadow-none space-y-4">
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
                Interactive graph organized by topic clusters, sources, and authors—built to stay spacious as your vault grows.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {data && (
              <span className="rounded-full bg-[#FF2E63] px-3 py-1 text-xs font-bold text-white shadow-2xs">
                {data.stats.visible_nodes} visible nodes
                {data.stats.collapsed_nodes > 0 ? ` · ${data.stats.collapsed_nodes} clustered` : ''}
              </span>
            )}
            {hasFilters && (
              <button
                type="button"
                onClick={clearAllFilters}
                className="inline-flex h-8 items-center gap-1 rounded-xl border border-[#A6E3E9] bg-white px-3 text-xs font-bold hover:border-[#FF2E63]/50 hover:text-[#FF2E63] dark:border-zinc-800 dark:bg-[#141418] dark:text-zinc-200 transition"
              >
                <RotateCcw className="h-3 w-3" />
                Reset
              </button>
            )}
          </div>
        </div>

        {/* View layout & Density controls for scaling to 100s of notes */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#A6E3E9]/70 bg-[#CBF1F5]/45 dark:border-zinc-800 dark:bg-[#09090B] px-3.5 py-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-1.5 font-bold">
            <span className="text-[#0F3D40]/70 dark:text-zinc-400 mr-1">Layout:</span>
            <button
              type="button"
              data-testid="layout-by-author"
              onClick={() => setDisplayMode('authors')}
              className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1 transition ${
                displayMode === 'authors'
                  ? 'bg-white text-[#0F3D40] shadow-2xs ring-1 ring-[#FF2E63]/40 dark:bg-[#18181D] dark:text-zinc-100 dark:ring-[#FF2E63]/70'
                  : 'bg-white/60 text-[#0F3D40]/75 hover:bg-white dark:bg-[#111115] dark:text-zinc-400 dark:hover:bg-[#18181D] dark:hover:text-zinc-200'
              }`}
            >
              {displayMode === 'authors' && <span className="h-1.5 w-1.5 rounded-full bg-[#FF2E63]" />}
              By Author
            </button>
            {(
              [
                { id: 'clustered', label: 'Smart Overview' },
                { id: 'topics', label: 'Topics Atlas' },
                { id: 'network', label: 'Full Network' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  setDisplayMode('graph');
                  setViewMode(opt.id);
                }}
                className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1 transition ${
                  displayMode === 'graph' && viewMode === opt.id
                    ? 'bg-white text-[#0F3D40] shadow-2xs ring-1 ring-[#FF2E63]/40 dark:bg-[#18181D] dark:text-zinc-100 dark:ring-[#FF2E63]/70'
                    : 'bg-white/60 text-[#0F3D40]/75 hover:bg-white dark:bg-[#111115] dark:text-zinc-400 dark:hover:bg-[#18181D] dark:hover:text-zinc-200'
                }`}
              >
                {displayMode === 'graph' && viewMode === opt.id && (
                  <span className="h-1.5 w-1.5 rounded-full bg-[#FF2E63]" />
                )}
                {opt.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2 font-bold">
            {viewMode !== 'topics' && (
              <button
                type="button"
                aria-pressed={includeTopicHubs}
                data-testid="toggle-topic-hubs"
                onClick={() => setIncludeTopicHubs((v) => !v)}
                className={`inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1 transition ${
                  includeTopicHubs
                    ? 'border-[#0F766E]/50 bg-[#0F766E]/10 text-[#0F766E] dark:border-[#14B8A6]/50 dark:bg-[#14B8A6]/15 dark:text-[#5EEAD4]'
                    : 'border-[#A6E3E9] bg-white/75 text-[#0F3D40]/75 hover:bg-white dark:border-zinc-800 dark:bg-[#111115] dark:text-zinc-300 dark:hover:bg-[#18181D]'
                }`}
              >
                <Layers className="h-3.5 w-3.5" />
                <span>Topic Hubs</span>
              </button>
            )}
            <span className="text-[#0F3D40]/70 dark:text-zinc-400">Density:</span>
            {(
              [
                { cap: 24, label: 'Clean · 24' },
                { cap: 32, label: 'Balanced · 32' },
                { cap: 60, label: 'Detailed · 60' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.cap}
                type="button"
                onClick={() => setDensityCap(opt.cap)}
                className={`rounded-xl px-2.5 py-1 transition ${
                  densityCap === opt.cap
                    ? 'bg-[#FF2E63] text-white'
                    : 'bg-white/65 text-[#0F3D40]/75 hover:bg-white dark:bg-[#111115] dark:text-zinc-400 dark:hover:bg-[#18181D]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-6">
          <div className="relative lg:col-span-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#0F3D40]/45 dark:text-zinc-500" />
            <input
              type="text"
              aria-label="Search nodes on map"
              value={nodeSearch}
              onChange={(e) => setNodeSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && matchedNodes.length > 0) {
                  jumpToNode(matchedNodes[0]);
                }
              }}
              placeholder="Find node..."
              className={`${filterClass} w-full pl-8 pr-7`}
            />
            {nodeSearch && (
              <button
                type="button"
                aria-label="Clear node search"
                onClick={() => setNodeSearch('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-[#0F3D40]/55 hover:text-[#FF2E63]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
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
            value={effectiveDateTo}
            onChange={(e) => {
              setTimelineIndex(null);
              setIsPlayingGrowth(false);
              setDateTo(e.target.value);
            }}
            className={filterClass}
          />
        </div>

        {timelineDates.length > 0 && (
          <div
            data-testid="map-timeline-scrubber"
            className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#A6E3E9]/70 bg-white/80 dark:border-zinc-800 dark:bg-[#0A0A0D] px-3.5 py-2.5 text-xs"
          >
            <div className="flex items-center gap-2 font-bold text-[#0F3D40] dark:text-zinc-100">
              <CalendarClock className="h-4 w-4 text-[#FF2E63]" />
              <span>Growth Timeline</span>
              {timelineDates.length > 1 && (
                <button
                  type="button"
                  data-testid="replay-growth-btn"
                  onClick={() => {
                    if (isPlayingGrowth) {
                      setIsPlayingGrowth(false);
                    } else {
                      if (timelineIndex === null || timelineIndex >= timelineDates.length - 1) {
                        setTimelineIndex(0);
                      }
                      setIsPlayingGrowth(true);
                    }
                  }}
                  className="inline-flex items-center gap-1 rounded-xl border border-[#FF2E63]/35 bg-[#FF2E63]/10 px-2.5 py-1 text-[11px] font-bold text-[#FF2E63] hover:bg-[#FF2E63] hover:text-white transition"
                >
                  {isPlayingGrowth ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                  {isPlayingGrowth ? 'Pause' : 'Replay'}
                </button>
              )}
            </div>

            <div className="flex flex-1 min-w-[200px] items-center gap-2.5">
              <span className="shrink-0 text-[11px] font-mono text-[#0F3D40]/70 dark:text-zinc-400">
                {timelineDates[0]}
              </span>
              <input
                type="range"
                aria-label="Chronological growth timeline"
                min={0}
                max={Math.max(0, timelineDates.length - 1)}
                value={timelineIndex !== null ? Math.min(timelineIndex, timelineDates.length - 1) : timelineDates.length - 1}
                disabled={timelineDates.length <= 1}
                onChange={(e) => {
                  const idx = Number(e.target.value);
                  setIsPlayingGrowth(false);
                  if (idx >= timelineDates.length - 1 && !dateTo) {
                    setTimelineIndex(null);
                  } else {
                    setTimelineIndex(idx);
                  }
                }}
                className="h-1.5 flex-1 cursor-pointer accent-[#FF2E63] disabled:opacity-50"
              />
              <span className="shrink-0 text-[11px] font-mono font-bold text-[#0F3D40] dark:text-zinc-200">
                {timelineIndex !== null
                  ? timelineDates[Math.min(timelineIndex, timelineDates.length - 1)]
                  : timelineDates[timelineDates.length - 1]}
              </span>
            </div>

            <div className="flex items-center gap-2 text-[11px] font-semibold text-[#0F3D40]/75 dark:text-zinc-400 tabular-nums">
              <span>
                {data ? `${data.stats.filtered_notes} / ${data.stats.total_active_notes} memories` : ''}
              </span>
              {timelineIndex !== null && (
                <button
                  type="button"
                  onClick={() => {
                    setTimelineIndex(null);
                    setIsPlayingGrowth(false);
                  }}
                  className="rounded-lg border border-[#A6E3E9] dark:border-zinc-700 px-2 py-0.5 text-[11px] font-bold hover:border-[#FF2E63]/50 hover:text-[#FF2E63]"
                >
                  Today
                </button>
              )}
            </div>
          </div>
        )}

        {searchNeedle && matchedNodes.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <span className="font-bold text-[#0F3D40]/70 dark:text-zinc-400">
              Jump to ({matchedNodes.length}):
            </span>
            {matchedNodes.slice(0, 6).map((mn) => (
              <button
                key={mn.id}
                type="button"
                onClick={() => jumpToNode(mn)}
                className="rounded-full border border-[#FF2E63]/35 bg-[#FF2E63]/10 px-2.5 py-0.5 font-bold text-[#FF2E63] hover:bg-[#FF2E63] hover:text-white transition"
              >
                {mn.label}
              </button>
            ))}
          </div>
        )}
      </section>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
        {displayMode === 'authors' ? (
          <div className="lg:col-span-8 space-y-4" data-testid="memory-map-authors-view">
            {data?.facets.authors && data.facets.authors.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setAuthorFilter('')}
                  className={`rounded-full px-3 py-1 text-xs font-bold border transition ${
                    !authorFilter
                      ? 'bg-[#FF2E63] border-[#FF2E63] text-white'
                      : 'bg-white dark:bg-[#0D0D10] border-[#A6E3E9] dark:border-zinc-800 text-[#0F3D40] dark:text-zinc-300 hover:border-[#FF2E63]/50'
                  }`}
                >
                  All Authors ({data.stats.total_active_notes})
                </button>
                {data.facets.authors.map((a) => (
                  <button
                    key={a}
                    type="button"
                    onClick={() => setAuthorFilter(authorFilter === a ? '' : a)}
                    className={`rounded-full px-3 py-1 text-xs font-bold border transition ${
                      authorFilter === a
                        ? 'bg-[#FF2E63] border-[#FF2E63] text-white'
                        : 'bg-white dark:bg-[#0D0D10] border-[#A6E3E9] dark:border-zinc-800 text-[#0F3D40] dark:text-zinc-300 hover:border-[#FF2E63]/50'
                    }`}
                  >
                    {a}
                  </button>
                ))}
              </div>
            )}

            {loading && !data ? (
              <div className="surface-card rounded-3xl border border-[#A6E3E9] dark:border-zinc-800 p-10 text-center text-sm font-semibold">
                Loading memories by author...
              </div>
            ) : filteredAuthorGroups.length === 0 ? (
              <div className="surface-card rounded-3xl border border-[#A6E3E9] dark:border-zinc-800 p-10 text-center space-y-2">
                <Sparkles className="h-7 w-7 text-[#FF2E63] mx-auto" />
                <h2 className="text-base font-extrabold">No matching memories found</h2>
                <p className="text-xs text-[#0F3D40]/75 dark:text-zinc-400">
                  Capture a note or clear your filters to browse your vault organized by author.
                </p>
              </div>
            ) : (
              <div className="space-y-4">
                {filteredAuthorGroups.map((group) => (
                  <section
                    key={group.author}
                    data-testid="author-group-card"
                    className="surface-card rounded-3xl border border-[#A6E3E9] dark:border-zinc-800 p-5 space-y-3.5 shadow-[0_10px_28px_-16px_rgba(15,61,64,0.16)] dark:shadow-none"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-[#A6E3E9]/60 dark:border-zinc-800">
                      <button
                        type="button"
                        onClick={() =>
                          setSelected({
                            id: `author:${group.author.toLowerCase()}`,
                            kind: 'author',
                            label: group.author,
                            val: 6,
                            scope_type: group.is_unattributed ? undefined : 'author',
                            scope_value: group.is_unattributed ? undefined : group.author,
                            note_count: group.note_count,
                            connected_notes: group.notes.map((n) => ({
                              id: n.id,
                              title: n.title,
                              summary: n.summary,
                              excerpt: n.excerpt,
                              note_type: n.note_type,
                              author_or_speaker: n.author_or_speaker,
                              source_title: n.source_title,
                              source_url: n.source_url,
                              topics: n.topics,
                              importance: n.importance,
                              is_pinned: n.is_pinned,
                              created_at_local: n.created_at_local,
                            })),
                          })
                        }
                        className="inline-flex items-center gap-2 text-left group"
                      >
                        <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-[#FF2E63]/12 text-[#FF2E63]">
                          <UserCheck className="h-4 w-4" />
                        </span>
                        <div>
                          <h2 className="text-base font-extrabold text-[#0F3D40] dark:text-zinc-100 group-hover:text-[#FF2E63] transition">
                            {group.author}
                          </h2>
                          <div className="text-[11px] font-semibold text-[#0F3D40]/65 dark:text-zinc-400">
                            {group.note_count} {group.note_count === 1 ? 'memory' : 'memories'}
                            {group.sources.length > 0 ? ` · ${group.sources.slice(0, 2).join(', ')}` : ''}
                          </div>
                        </div>
                      </button>

                      {!group.is_unattributed && (
                        <button
                          type="button"
                          onClick={() => {
                            const sp = new URLSearchParams({
                              scope_type: 'author',
                              scope_value: group.author,
                              label: group.author,
                            });
                            navigate(`/recall?${sp.toString()}`);
                          }}
                          className="rounded-xl border border-[#FF2E63]/35 bg-[#FF2E63]/10 px-3 py-1.5 text-xs font-bold text-[#FF2E63] hover:bg-[#FF2E63] hover:text-white transition"
                        >
                          Ask Recall ({group.note_count})
                        </button>
                      )}
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      {group.notes.map((n) => {
                        const isPicked = selected?.note_id === n.id;
                        return (
                          <button
                            key={n.id}
                            type="button"
                            onClick={() =>
                              setSelected({
                                id: `note:${n.id}`,
                                kind: 'note',
                                label: n.title,
                                val: 6,
                                note_id: n.id,
                                scope_type: 'note',
                                scope_value: n.id,
                                is_pinned: n.is_pinned,
                                importance: n.importance,
                                raw_text: n.raw_text,
                                summary: n.summary,
                                author_or_speaker: n.author_or_speaker,
                                source_title: n.source_title,
                                source_type: n.source_type,
                                source_url: n.source_url,
                                topics: n.topics,
                                created_at_local: n.created_at_local,
                                updated_at_local: n.updated_at_local,
                              })
                            }
                            className={`text-left rounded-2xl border p-3.5 space-y-2 transition ${
                              isPicked
                                ? 'border-[#FF2E63] bg-[#FF2E63]/6 dark:bg-[#190B10]'
                                : 'border-[#A6E3E9]/80 bg-[#E3FDFD]/60 dark:border-zinc-800 dark:bg-[#0B0B0F] hover:border-[#FF2E63]/55'
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <span className="text-sm font-extrabold text-[#0F3D40] dark:text-zinc-100 leading-snug line-clamp-2">
                                {n.title}
                              </span>
                              {n.is_pinned && <Pin className="h-3.5 w-3.5 shrink-0 text-[#FF2E63] mt-0.5" />}
                            </div>
                            <p className="text-xs text-[#0F3D40]/80 dark:text-zinc-300 line-clamp-2">
                              {n.summary || n.excerpt}
                            </p>
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] font-semibold text-[#0F3D40]/65 dark:text-zinc-400">
                              <span className="rounded-md bg-white/85 dark:bg-[#18181D] border border-[#A6E3E9]/70 dark:border-zinc-700 px-1.5 py-0.5 text-[10px] uppercase">
                                {n.note_type}
                              </span>
                              {n.source_title && (
                                <span className="inline-flex items-center gap-1 truncate max-w-[170px]">
                                  <BookOpen className="h-3 w-3 text-[#71C9CE] shrink-0" />
                                  <span className="truncate">{n.source_title}</span>
                                </span>
                              )}
                              <span className="ml-auto text-[10px] font-mono">{n.created_at_local.slice(0, 10)}</span>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </section>
                ))}
              </div>
            )}
          </div>
        ) : (
        <div
          ref={containerRef}
          className="relative lg:col-span-8 overflow-hidden rounded-3xl border border-[#A6E3E9] bg-white/85 dark:border-zinc-800 dark:bg-black shadow-[0_14px_34px_-16px_rgba(15,61,64,0.18)] dark:shadow-none min-h-[460px]"
        >
          {(topicFilter || sourceFilter || authorFilter) && (
            <div className="absolute left-3.5 top-3.5 z-10 inline-flex items-center gap-2 rounded-xl border border-[#FF2E63]/35 bg-white/95 dark:bg-[#0D0D10]/95 px-3 py-1.5 text-xs font-bold shadow-xs">
              <span className="text-[#FF2E63]">
                Focused:{' '}
                {topicFilter
                  ? `Topic "${topicFilter}"`
                  : sourceFilter
                    ? `Source "${sourceFilter}"`
                    : `Author "${authorFilter}"`}
              </span>
              <button
                type="button"
                onClick={() => {
                  setTopicFilter('');
                  setSourceFilter('');
                  setAuthorFilter('');
                }}
                className="rounded-md bg-[#CBF1F5] px-1.5 py-0.5 text-[11px] text-[#0F3D40] hover:bg-[#FF2E63] hover:text-white dark:bg-[#19191F] dark:text-zinc-200 transition"
              >
                Show all
              </button>
            </div>
          )}

          <div className="absolute right-3.5 top-3.5 z-10 inline-flex items-center gap-1 rounded-xl border border-[#A6E3E9] bg-white/95 dark:border-zinc-800 dark:bg-[#0D0D10]/95 p-1 shadow-xs backdrop-blur-xs">
            {loading && data && (
              <span className="px-2 text-[11px] font-bold text-[#FF2E63]">Syncing...</span>
            )}
            <button
              type="button"
              aria-label="Zoom in"
              onClick={() => {
                suppressAutoFitRef.current = true;
                fgRef.current?.zoom((fgRef.current.zoom() || 1) * 1.25, 250);
              }}
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-xs font-bold hover:bg-[#CBF1F5] dark:hover:bg-[#19191F] transition"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              aria-label="Zoom out"
              onClick={() => {
                suppressAutoFitRef.current = true;
                fgRef.current?.zoom((fgRef.current.zoom() || 1) * 0.8, 250);
              }}
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-xs font-bold hover:bg-[#CBF1F5] dark:hover:bg-[#19191F] transition"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                suppressAutoFitRef.current = false;
                fitViewSafely();
              }}
              className="inline-flex h-7 items-center gap-1 rounded-lg bg-[#CBF1F5] px-2.5 text-xs font-bold hover:bg-[#A6E3E9] dark:bg-[#19191F] dark:text-zinc-200 dark:hover:bg-[#24242C] transition"
            >
              <Maximize2 className="h-3 w-3" />
              Fit
            </button>
          </div>

          <div className="pointer-events-none absolute bottom-3 left-3.5 z-10 flex flex-wrap items-center gap-3 rounded-xl border border-[#A6E3E9]/80 bg-white/90 dark:border-zinc-800 dark:bg-[#0D0D10]/90 px-3 py-1.5 text-[11px] font-semibold backdrop-blur-xs">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-[#0F766E] dark:bg-[#14B8A6]" /> Topic
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-[#71C9CE]" /> Source
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-[#A6E3E9] dark:bg-zinc-600" /> Author
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-[#CBF1F5] border border-[#0F3D40] dark:bg-zinc-800 dark:border-zinc-400" /> Memory
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-[#FF2E63]" /> Pinned
            </span>
          </div>

          {loading && !data ? (
            <div className="flex h-[460px] items-center justify-center text-sm font-semibold">
              Loading Memory Map...
            </div>
          ) : !data || data.nodes.length === 0 ? (
            <div className="flex h-[460px] flex-col items-center justify-center p-8 text-center">
              <Sparkles className="h-8 w-8 text-[#FF2E63] mb-2" />
              <h2 className="text-lg font-extrabold">Your Memory Map is waiting to grow</h2>
              <p className="mt-2 max-w-md text-sm text-[#0F3D40]/75 dark:text-zinc-400">
                Save notes mentioning authors, podcasts, books, or pin an important memory — your map will organize and connect them automatically.
              </p>
            </div>
          ) : (
            <ForceGraph2D
              ref={fgRef}
              width={size.width}
              height={size.height}
              graphData={graphData}
              nodeId="id"
              minZoom={0.35}
              maxZoom={2.5}
              d3VelocityDecay={0.42}
              warmupTicks={100}
              enableNodeDrag={false}
              nodeCanvasObjectMode={() => 'replace'}
              nodeCanvasObject={(node, ctx, globalScale) => drawNode(node as MapNode, ctx, globalScale)}
              nodePointerAreaPaint={(node, color, ctx) => {
                const n = node as MapNode;
                ctx.fillStyle = color;
                ctx.beginPath();
                ctx.arc(n.x ?? 0, n.y ?? 0, 22, 0, 2 * Math.PI, false);
                ctx.fill();
              }}
              linkColor={(lnk) => {
                const s = linkEndpointId(lnk.source);
                const t = linkEndpointId(lnk.target);
                if (activeFocusId && s !== activeFocusId && t !== activeFocusId) {
                  return isDark ? 'rgba(39, 39, 42, 0.25)' : 'rgba(166, 227, 233, 0.25)';
                }
                if (activeFocusId && (s === activeFocusId || t === activeFocusId)) {
                  return '#FF2E63';
                }
                return isDark ? '#3F3F46' : '#8EDCE1';
              }}
              linkWidth={(lnk) => {
                const s = linkEndpointId(lnk.source);
                const t = linkEndpointId(lnk.target);
                return activeFocusId && (s === activeFocusId || t === activeFocusId) ? 2.4 : 1.5;
              }}
              onNodeHover={(node) => setHoveredNode((node as MapNode) || null)}
              onNodeClick={(node) => setSelected(node as MapNode)}
              cooldownTicks={60}
              onEngineStop={() => {
                for (const gn of graphData.nodes) {
                  (gn as MapNode & { fx?: number; fy?: number }).fx = gn.x;
                  (gn as MapNode & { fx?: number; fy?: number }).fy = gn.y;
                }
                fitViewSafely();
              }}
            />
          )}
        </div>
        )}

        <aside className="surface-card lg:col-span-4 flex flex-col justify-between rounded-3xl border border-[#A6E3E9] dark:border-zinc-800 p-5 shadow-[0_14px_34px_-16px_rgba(15,61,64,0.18)] dark:shadow-none min-h-[460px] max-h-[640px] overflow-y-auto">
          {!selected ? (
            <div className="flex h-full flex-col justify-between text-sm text-[#0F3D40]/80 dark:text-zinc-300 space-y-4">
              <div className="space-y-4">
                <div>
                  <h2 className="text-base font-extrabold text-[#0F3D40] dark:text-zinc-100">
                    Node inspector
                  </h2>
                  <p className="mt-1 text-xs leading-relaxed text-[#0F3D40]/75 dark:text-zinc-400">
                    Hover any node to isolate its direct links, or click to read its notes, drill into a single topic cluster, or query Recall with that exact scope.
                  </p>
                </div>
                <div className="rounded-2xl border border-[#A6E3E9]/80 bg-[#CBF1F5]/45 dark:border-zinc-800 dark:bg-[#111115] p-3.5 space-y-2 text-xs text-[#0F3D40]/80 dark:text-zinc-300">
                  <div className="font-bold text-[#0F3D40] dark:text-zinc-100">Tips for 100+ notes</div>
                  <ul className="list-disc pl-4 space-y-1">
                    <li>Switch to <strong>Topics Atlas</strong> to group self-authored notes by theme instead of one author star.</li>
                    <li>Click any <strong>+N Topic</strong> cluster and press <strong>Focus on map</strong> to inspect that subset alone.</li>
                    <li>Use <strong>Clean · 24</strong> density to keep labels breathable at a glance.</li>
                  </ul>
                </div>
              </div>
              {data && (
                <div className="rounded-2xl border border-[#A6E3E9]/70 bg-[#E3FDFD]/60 dark:border-zinc-800 dark:bg-[#111115] p-3.5 text-xs space-y-1">
                  <div className="font-bold text-[#0F3D40] dark:text-zinc-100">Graph overview</div>
                  <div className="text-[#0F3D40]/70 dark:text-zinc-400 tabular-nums">
                    {data.stats.total_active_notes} active note(s) · {data.stats.visible_nodes} visible node(s) · {data.links.length} link(s)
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
                <div className="space-y-3">
                  {selected.scope_type && selected.scope_value && (
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => focusSubgraphOnNode(selected)}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-[#FF2E63] px-3 py-1.5 text-xs font-bold text-white shadow-xs hover:bg-[#e02454] transition"
                      >
                        <Focus className="h-3.5 w-3.5" />
                        Focus &ldquo;{selected.scope_value}&rdquo; on map
                      </button>
                      <button
                        type="button"
                        onClick={() => askAboutNode(selected)}
                        className="rounded-xl border border-[#A6E3E9] bg-white px-3 py-1.5 text-xs font-bold hover:border-[#FF2E63]/50 hover:text-[#FF2E63] dark:border-zinc-800 dark:bg-[#141418] dark:text-zinc-200 transition"
                      >
                        Ask Recall ({selected.count || selected.items?.length || 0})
                      </button>
                    </div>
                  )}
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
                </div>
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
                      <p>
                        <span className="font-bold">Author:</span> {selected.author_or_speaker}
                      </p>
                    )}
                    {selected.source_title && (
                      <p>
                        <span className="font-bold">Source:</span> {selected.source_title}
                      </p>
                    )}
                    {selected.source_url && (
                      <p>
                        <a
                          href={selected.source_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 font-bold text-[#FF2E63] hover:underline"
                        >
                          <ExternalLink className="h-3 w-3" />
                          Open source link
                        </a>
                      </p>
                    )}
                    {selected.created_at_local && (
                      <p>
                        <span className="font-bold">Saved:</span> {selected.created_at_local}
                      </p>
                    )}
                    {selected.updated_at_local && (
                      <p>
                        <span className="font-bold">Edited:</span> {selected.updated_at_local}
                      </p>
                    )}
                    {selected.note_count !== undefined && (
                      <p>
                        <span className="font-bold">Connected notes:</span> {selected.note_count}
                      </p>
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
                    {(selected.kind === 'topic' || selected.kind === 'source' || selected.kind === 'author') && (
                      <button
                        type="button"
                        onClick={() => focusSubgraphOnNode(selected)}
                        className="inline-flex items-center gap-1 rounded-xl border border-[#A6E3E9] bg-white px-3 py-2 text-xs font-bold hover:border-[#FF2E63]/50 hover:text-[#FF2E63] dark:border-zinc-800 dark:bg-[#141418] dark:text-zinc-200 transition"
                      >
                        <Focus className="h-3.5 w-3.5" />
                        Focus on map
                      </button>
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
                          : selected.kind === 'topic'
                            ? `Ask about topic (${selected.note_count || 1})`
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
