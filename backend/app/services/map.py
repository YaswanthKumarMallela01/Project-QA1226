from __future__ import annotations

import uuid
from collections import defaultdict
from datetime import datetime, timezone
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import Note, User


def build_memory_map(
    db: Session,
    user: User,
    *,
    author_filter: str | None = None,
    source_filter: str | None = None,
    topic_filter: str | None = None,
    date_from: datetime | None = None,
    date_to: datetime | None = None,
    view_mode: str = "clustered",
    include_topics: bool = False,
    max_nodes: int = 60,
) -> dict[str, Any]:
    """
    Build user-scoped Memory Map graph.
    Supports:
      - 'clustered' (default): Author/Source/Topic-aware overview that collapses large note overflow per topic.
      - 'topics': Topic Atlas organizing memories cleanly into Topic Hubs (ideal for 100s of self-authored notes).
      - 'network': Classic author/source/note graph.
    Optionally adds Topic Hub nodes alongside authors/sources (`include_topics=True`) and returns
    chronological `timeline_dates` metadata so the UI can replay Memory Map growth over time.
    """
    notes = list(
        db.execute(
            select(Note)
            .where(Note.user_id == user.id, Note.deleted_at.is_(None))
            .order_by(Note.created_at.desc())
        ).scalars().all()
    )

    try:
        tz = ZoneInfo(user.timezone or "UTC")
    except Exception:
        tz = ZoneInfo("UTC")

    # Gather filter facets and chronological milestone dates from all active notes
    all_authors: set[str] = set()
    all_sources: set[str] = set()
    all_topics: set[str] = set()
    timeline_date_set: set[str] = set()
    for n in notes:
        timeline_date_set.add(n.created_at.astimezone(tz).strftime("%Y-%m-%d"))
        if n.author_or_speaker:
            all_authors.add(n.author_or_speaker.strip())
        if n.source_title:
            all_sources.add(n.source_title.strip())
        for t in n.topics or []:
            if t and t.strip():
                all_topics.add(t.strip())
    timeline_dates = sorted(timeline_date_set)

    # Apply user filters
    filtered_notes: list[Note] = []
    for n in notes:
        if author_filter and (n.author_or_speaker or "").strip().lower() != author_filter.strip().lower():
            continue
        if source_filter and (n.source_title or "").strip().lower() != source_filter.strip().lower():
            continue
        if topic_filter and topic_filter.strip().lower() not in {t.strip().lower() for t in (n.topics or [])}:
            continue
        if date_from and n.created_at < date_from:
            continue
        if date_to and n.created_at > date_to:
            continue
        filtered_notes.append(n)

    raw_nodes: dict[str, dict[str, Any]] = {}
    edge_set: dict[tuple[str, str, str], dict[str, Any]] = {}
    mode = (view_mode or "clustered").strip().lower()
    if mode not in ("clustered", "topics", "network"):
        mode = "clustered"

    def add_edge(src: str, tgt: str, relation: str, label: str = "") -> None:
        if src == tgt:
            return
        pair = (src, tgt, relation) if src < tgt or relation != "shared_topic" else (tgt, src, relation)
        if pair not in edge_set:
            edge_set[pair] = {
                "source": pair[0],
                "target": pair[1],
                "relation": relation,
                "label": label,
            }

    important_notes: list[Note] = []
    topic_hub_counts: dict[str, int] = defaultdict(int)
    for n in filtered_notes:
        for t in n.topics or []:
            nt = (t or "").strip().lower()
            if nt:
                topic_hub_counts[nt] += 1

    # In 'topics' view mode, promote all matching notes (when filtered by topic/author/source) or important notes
    has_scope_filter = bool(author_filter or source_filter or topic_filter)

    for n in filtered_notes:
        author_id: str | None = None
        source_id: str | None = None
        primary_topic_id: str | None = None
        note_topics = [t.strip() for t in (n.topics or []) if t and t.strip()]

        note_summary_item = {
            "id": str(n.id),
            "title": n.title or (n.raw_text[:48] + ("..." if len(n.raw_text) > 48 else "")),
            "summary": n.summary or "",
            "excerpt": n.raw_text[:140] + ("..." if len(n.raw_text) > 140 else ""),
            "note_type": n.note_type or "thought",
            "author_or_speaker": n.author_or_speaker,
            "source_title": n.source_title,
            "source_url": n.source_url,
            "topics": note_topics,
            "importance": n.importance,
            "is_pinned": n.is_pinned,
            "created_at_local": n.created_at.astimezone(tz).strftime("%Y-%m-%d %H:%M %Z"),
        }

        show_topic_hubs = mode == "topics" or include_topics
        if show_topic_hubs:
            for idx_t, t_disp in enumerate(note_topics[:2]):
                t_norm = t_disp.lower()
                tid = f"topic:{t_norm}"
                if idx_t == 0:
                    primary_topic_id = tid
                if tid not in raw_nodes:
                    raw_nodes[tid] = {
                        "id": tid,
                        "kind": "topic",
                        "label": t_disp,
                        "val": 8,
                        "scope_type": "topic",
                        "scope_value": t_disp,
                        "note_count": 0,
                        "connected_notes": [],
                    }
                raw_nodes[tid]["note_count"] += 1
                if len(raw_nodes[tid]["connected_notes"]) < 25:
                    raw_nodes[tid]["connected_notes"].append(note_summary_item)

        if n.author_or_speaker and n.author_or_speaker.strip():
            aname = n.author_or_speaker.strip()
            author_id = f"author:{aname.lower()}"
            # In Topics Atlas, skip creating one giant owner-hub when notes are grouped by topics unless author_filter is set
            include_author_node = mode != "topics" or bool(author_filter) or not note_topics
            if include_author_node:
                if author_id not in raw_nodes:
                    raw_nodes[author_id] = {
                        "id": author_id,
                        "kind": "author",
                        "label": aname,
                        "val": 6,
                        "scope_type": "author",
                        "scope_value": aname,
                        "note_count": 0,
                        "connected_notes": [],
                    }
                raw_nodes[author_id]["note_count"] += 1
                if len(raw_nodes[author_id]["connected_notes"]) < 25:
                    raw_nodes[author_id]["connected_notes"].append(note_summary_item)
            else:
                author_id = None

        if n.source_title and n.source_title.strip():
            sname = n.source_title.strip()
            source_id = f"source:{sname.lower()}"
            if source_id not in raw_nodes:
                raw_nodes[source_id] = {
                    "id": source_id,
                    "kind": "source",
                    "label": sname,
                    "val": 7,
                    "scope_type": "source",
                    "scope_value": sname,
                    "source_type": n.source_type,
                    "note_count": 0,
                    "connected_notes": [],
                }
            raw_nodes[source_id]["note_count"] += 1
            if len(raw_nodes[source_id]["connected_notes"]) < 25:
                raw_nodes[source_id]["connected_notes"].append(note_summary_item)

        if author_id and source_id:
            add_edge(author_id, source_id, "author_source", "created")
        if source_id and primary_topic_id:
            add_edge(primary_topic_id, source_id, "topic_source", "covers")
        elif author_id and primary_topic_id:
            add_edge(primary_topic_id, author_id, "topic_author", "writes about")

        is_important = n.is_pinned or (n.importance is not None and n.importance >= 4)
        include_note = is_important or ((mode == "topics" or include_topics) and (has_scope_filter or len(filtered_notes) <= 12))
        if include_note:
            important_notes.append(n)
            note_node_id = f"note:{n.id}"
            raw_nodes[note_node_id] = {
                "id": note_node_id,
                "kind": "note",
                "label": n.title or (n.raw_text[:36] + ("..." if len(n.raw_text) > 36 else "")),
                "val": 9 if n.is_pinned else 6,
                "note_id": str(n.id),
                "scope_type": "note",
                "scope_value": str(n.id),
                "is_pinned": n.is_pinned,
                "importance": n.importance,
                "raw_text": n.raw_text,
                "summary": n.summary,
                "author_or_speaker": n.author_or_speaker,
                "source_title": n.source_title,
                "source_url": n.source_url,
                "topics": note_topics,
                "created_at_local": n.created_at.astimezone(tz).strftime("%Y-%m-%d %H:%M %Z"),
                "updated_at_local": n.updated_at.astimezone(tz).strftime("%Y-%m-%d %H:%M %Z") if n.updated_at else None,
            }
            if mode == "topics":
                if primary_topic_id:
                    add_edge(primary_topic_id, note_node_id, "topic_note", "in topic")
                elif source_id:
                    add_edge(source_id, note_node_id, "source_note", "from source")
                elif author_id:
                    add_edge(author_id, note_node_id, "author_note", "by author")
            else:
                if source_id:
                    add_edge(source_id, note_node_id, "source_note", "from source")
                elif author_id:
                    add_edge(author_id, note_node_id, "author_note", "by author")
                if include_topics and primary_topic_id:
                    add_edge(primary_topic_id, note_node_id, "topic_note", "in topic")

    # Shared topic edges between important notes (skipped when topic hubs already connect them cleanly)
    if mode != "topics" and not include_topics:
        topic_index: dict[str, list[Note]] = defaultdict(list)
        for n in important_notes:
            for t in n.topics or []:
                norm_t = t.strip().lower()
                if norm_t:
                    topic_index[norm_t].append(n)
        for norm_t, grp in topic_index.items():
            if len(grp) < 2:
                continue
            # Connect conservatively within topic to avoid O(N^2) hairball clutter
            anchor = grp[0]
            for other in grp[1:5]:
                add_edge(f"note:{anchor.id}", f"note:{other.id}", "shared_topic", norm_t)

    # Compute node degrees and cap cleanly at max_nodes
    degree: dict[str, int] = defaultdict(int)
    for e in edge_set.values():
        degree[e["source"]] += 1
        degree[e["target"]] += 1

    all_node_list = list(raw_nodes.values())
    if len(all_node_list) <= max_nodes:
        visible_nodes = all_node_list
        visible_ids = {n["id"] for n in visible_nodes}
        visible_links = [
            e for e in edge_set.values() if e["source"] in visible_ids and e["target"] in visible_ids
        ]
        collapsed_count = 0
    else:
        def priority_key(node: dict[str, Any]) -> tuple[int, int, int, int]:
            is_hub = 1 if node.get("kind") in ("topic", "source", "author") else 0
            pinned = 1 if node.get("is_pinned") else 0
            imp = int(node.get("importance") or node.get("note_count") or 1)
            deg = degree.get(node["id"], 0)
            return (pinned, is_hub, deg, imp)

        sorted_nodes = sorted(all_node_list, key=priority_key, reverse=True)
        max_cluster_slots = 8
        keep_budget = max(6, max_nodes - max_cluster_slots)
        visible_nodes = sorted_nodes[:keep_budget]
        hidden_nodes = sorted_nodes[keep_budget:]
        visible_ids = {n["id"] for n in visible_nodes}
        collapsed_count = len(hidden_nodes)

        # In clustered/topics modes, group hidden note overflow by primary topic (up to 5 thematic clusters + kind buckets)
        cluster_buckets: dict[str, dict[str, Any]] = {}
        topic_buckets: dict[str, list[dict[str, Any]]] = defaultdict(list)
        other_hidden: dict[str, list[dict[str, Any]]] = defaultdict(list)

        for hn in hidden_nodes:
            if mode != "network" and hn["kind"] == "note" and hn.get("topics"):
                prim_t = str(hn["topics"][0]).strip()
                topic_buckets[prim_t].append(hn)
            else:
                other_hidden[hn["kind"]].append(hn)

        top_topic_groups = sorted(topic_buckets.items(), key=lambda kv: len(kv[1]), reverse=True)
        for idx_g, (t_label, items) in enumerate(top_topic_groups):
            if idx_g < 5 and len(items) >= 2:
                cid = f"cluster:topic:{t_label.lower()}"
                cluster_buckets[cid] = {
                    "id": cid,
                    "kind": "cluster",
                    "cluster_kind": "topic",
                    "scope_type": "topic",
                    "scope_value": t_label,
                    "label": f"+{len(items)} {t_label}",
                    "val": 8,
                    "count": len(items),
                    "items": [{"id": i["id"], "label": i["label"]} for i in items[:25]],
                    "_raw": items,
                }
            else:
                other_hidden["note"].extend(items)

        for kind, items in other_hidden.items():
            if not items:
                continue
            cid = f"cluster:{kind}"
            label_word = {"author": "Authors", "source": "Sources", "topic": "Topics", "note": "More Notes"}.get(
                kind, "More"
            )
            cluster_buckets[cid] = {
                "id": cid,
                "kind": "cluster",
                "cluster_kind": kind,
                "label": f"+{len(items)} {label_word}",
                "val": 8,
                "count": len(items),
                "items": [{"id": i["id"], "label": i["label"]} for i in items[:25]],
                "_raw": items,
            }

        cluster_id_map: dict[str, str] = {}
        for cid, cnode in cluster_buckets.items():
            raw_items = cnode.pop("_raw")
            visible_nodes.append(cnode)
            visible_ids.add(cid)
            for item in raw_items:
                cluster_id_map[item["id"]] = cid

        remapped_links: dict[tuple[str, str, str], dict[str, Any]] = {}
        for e in edge_set.values():
            s = e["source"] if e["source"] in visible_ids else cluster_id_map.get(e["source"])
            t = e["target"] if e["target"] in visible_ids else cluster_id_map.get(e["target"])
            if not s or not t or s == t:
                continue
            key = (s, t, e["relation"])
            if key not in remapped_links:
                remapped_links[key] = {"source": s, "target": t, "relation": e["relation"], "label": e["label"]}
        visible_links = list(remapped_links.values())

    # Build clean author-divided sections across all filtered notes (Issue #10)
    author_bucket_map: dict[str, dict[str, Any]] = {}
    for n in filtered_notes:
        a_display = (n.author_or_speaker or "").strip() or "Unattributed / Self"
        a_key = a_display.lower()
        if a_key not in author_bucket_map:
            author_bucket_map[a_key] = {
                "author": a_display,
                "is_unattributed": not bool((n.author_or_speaker or "").strip()),
                "note_count": 0,
                "sources": set(),
                "topics": set(),
                "notes": [],
            }
        bucket = author_bucket_map[a_key]
        bucket["note_count"] += 1
        if n.source_title and n.source_title.strip():
            bucket["sources"].add(n.source_title.strip())
        for t in n.topics or []:
            if t and t.strip():
                bucket["topics"].add(t.strip())
        bucket["notes"].append(
            {
                "id": str(n.id),
                "title": n.title or (n.raw_text[:52] + ("..." if len(n.raw_text) > 52 else "")),
                "summary": n.summary or "",
                "raw_text": n.raw_text,
                "excerpt": n.raw_text[:180] + ("..." if len(n.raw_text) > 180 else ""),
                "note_type": n.note_type or "thought",
                "author_or_speaker": n.author_or_speaker,
                "source_title": n.source_title,
                "source_type": n.source_type,
                "source_url": n.source_url,
                "topics": [t.strip() for t in (n.topics or []) if t and t.strip()],
                "importance": n.importance,
                "is_pinned": n.is_pinned,
                "created_at_local": n.created_at.astimezone(tz).strftime("%Y-%m-%d %H:%M %Z"),
                "updated_at_local": n.updated_at.astimezone(tz).strftime("%Y-%m-%d %H:%M %Z") if n.updated_at else None,
            }
        )

    author_groups = sorted(
        [
            {
                "author": b["author"],
                "is_unattributed": b["is_unattributed"],
                "note_count": b["note_count"],
                "sources": sorted(b["sources"]),
                "topics": sorted(b["topics"]),
                "notes": b["notes"],
            }
            for b in author_bucket_map.values()
        ],
        key=lambda g: (1 if g["is_unattributed"] else 0, -g["note_count"], g["author"].lower()),
    )

    return {
        "nodes": visible_nodes,
        "links": visible_links,
        "author_groups": author_groups,
        "stats": {
            "total_active_notes": len(notes),
            "filtered_notes": len(filtered_notes),
            "total_graph_nodes": len(all_node_list),
            "visible_nodes": len(visible_nodes),
            "collapsed_nodes": collapsed_count,
            "view_mode": mode,
            "include_topics": mode == "topics" or include_topics,
            "earliest_date": timeline_dates[0] if timeline_dates else None,
            "latest_date": timeline_dates[-1] if timeline_dates else None,
            "timeline_dates": timeline_dates,
        },
        "facets": {
            "authors": sorted(all_authors),
            "sources": sorted(all_sources),
            "topics": sorted(all_topics),
        },
    }
