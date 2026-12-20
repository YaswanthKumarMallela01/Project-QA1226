export interface UserInfo {
  id: string;
  email: string;
  name: string;
  about_me?: string;
  social_links?: SocialLink[];
  timezone: string;
  digest_unsubscribed?: boolean;
  created_at?: string;
}

export interface SocialLink {
  label: string;
  url: string;
}

export interface HabitStats {
  days_written: number;
  total_memories: number;
  this_week: number;
}

export interface Note {
  id: string;
  raw_text: string;
  raw_checksum: string;
  version: number;
  enrichment_status: 'pending' | 'processing' | 'completed' | 'failed';
  enrichment_error?: string | null;
  title?: string | null;
  summary?: string | null;
  note_type?: string | null;
  author_or_speaker?: string | null;
  source_title?: string | null;
  source_type?: string | null;
  source_url?: string | null;
  persona_status?: 'pending' | 'approved' | 'skipped';
  topics: string[];
  tags: string[];
  importance?: number | null;
  importance_reason?: string | null;
  is_pinned: boolean;
  manual_overrides: string[];
  created_at: string;
  created_at_local: string;
  updated_at?: string | null;
  updated_at_local?: string | null;
  deleted_at?: string | null;
}

export interface NoteRevision {
  id: string;
  version: number;
  raw_text: string;
  raw_checksum: string;
  metadata_snapshot: Record<string, unknown>;
  change_reason: string;
  created_at: string;
}

export type RecallMode = 'auto' | 'focused' | 'analytics' | 'deep';

export interface RecallAnalyticsItem {
  title: string;
  note_count: number;
  note_ids: string[];
  author_or_speaker?: string | null;
  source_title?: string | null;
  source_url?: string | null;
  note_type?: string | null;
  summary?: string | null;
  saved_at?: string | null;
  topics?: string[];
  importance?: number | null;
}

export interface RecallAnalyticsSummary {
  route: string;
  literal_term?: string | null;
  total_matching_notes: number;
  unique_items_count: number;
  untitled_count: number;
  excluded_watchlist_count: number;
  metric_label: string;
  unique_items: RecallAnalyticsItem[];
}

export interface RecallMatch {
  note_id: string;
  original_text: string;
  short_summary: string;
  author_or_speaker: string;
  source_title: string;
  source_url?: string | null;
  note_type: string;
  saved_at: string;
  edited_at?: string | null;
  confidence: 'high' | 'medium' | 'low';
  confidence_reason: string;
  label?: string | null;
  title?: string | null;
  signals?: Record<string, number>;
}

export interface RecallHistoryItem {
  id: string;
  asked_at: string;
  created_at: string;
  query: string;
  scope_mode: 'all' | 'author' | 'note';
  scope_label: string;
  selected_author: string;
  selected_note_id: string;
  extra_scope_type: string | null;
  extra_scope_value: string | null;
  allow_general: boolean;
  result: RecallResponse;
}

export interface RecallResponse {
  status: 'matched' | 'not_found';
  route?: string;
  message: string;
  time_filter?: string | null;
  analytics?: RecallAnalyticsSummary | null;
  diagnostics?: Record<string, unknown> | null;
  matches: RecallMatch[];
  closest_matches: RecallMatch[];
  general_knowledge?: { label: string; text: string } | null;
  llm_degraded?: boolean;
  history_item?: RecallHistoryItem;
}

export interface NoteFacets {
  titles: string[];
  authors: string[];
  sources: string[];
  source_types: string[];
  topics: string[];
}

export interface ManualCaptureDetails {
  title?: string;
  note_type?: string;
  author_or_speaker?: string;
  source_title?: string;
  source_type?: string;
  source_url?: string;
  topics?: string[];
  importance?: number;
}

export interface ConnectedNoteSummary {
  id: string;
  title: string;
  summary?: string;
  excerpt: string;
  note_type?: string;
  author_or_speaker?: string | null;
  source_title?: string | null;
  source_url?: string | null;
  topics?: string[];
  importance?: number | null;
  is_pinned?: boolean;
  created_at_local: string;
}

export interface AuthorGroupNote {
  id: string;
  title: string;
  summary?: string;
  raw_text: string;
  excerpt: string;
  note_type: string;
  author_or_speaker?: string | null;
  source_title?: string | null;
  source_type?: string | null;
  source_url?: string | null;
  topics: string[];
  importance?: number | null;
  is_pinned: boolean;
  created_at_local: string;
  updated_at_local?: string | null;
}

export interface AuthorGroup {
  author: string;
  is_unattributed: boolean;
  note_count: number;
  sources: string[];
  topics: string[];
  notes: AuthorGroupNote[];
}

export type MapViewMode = 'clustered' | 'topics' | 'network';

export interface MapNode {
  id: string;
  kind: 'author' | 'source' | 'topic' | 'note' | 'cluster';
  label: string;
  val: number;
  scope_type?: string;
  scope_value?: string;
  note_id?: string;
  is_pinned?: boolean;
  importance?: number | null;
  raw_text?: string;
  summary?: string | null;
  author_or_speaker?: string | null;
  source_title?: string | null;
  source_type?: string | null;
  source_url?: string | null;
  topics?: string[];
  created_at_local?: string;
  updated_at_local?: string | null;
  note_count?: number;
  connected_notes?: ConnectedNoteSummary[];
  count?: number;
  cluster_kind?: string;
  items?: { id: string; label: string }[];
  x?: number;
  y?: number;
  vx?: number;
  vy?: number;
}

export interface MapLink {
  source: string | MapNode;
  target: string | MapNode;
  relation: string;
  label: string;
}

export interface MapResponse {
  nodes: MapNode[];
  links: MapLink[];
  author_groups?: AuthorGroup[];
  stats: {
    total_active_notes: number;
    filtered_notes: number;
    total_graph_nodes: number;
    visible_nodes: number;
    collapsed_nodes: number;
    view_mode?: string;
    include_topics?: boolean;
    earliest_date?: string | null;
    latest_date?: string | null;
    timeline_dates?: string[];
  };
  facets: {
    authors: string[];
    sources: string[];
    topics: string[];
  };
}

export type StageStatus = 'waiting' | 'in_progress' | 'completed' | 'failed' | 'pending';

export interface StageItemState {
  status: StageStatus;
  detail: string;
}

export interface ConsoleTraceEntry {
  offset: string;
  line: string;
  level: 'info' | 'ok' | 'warn';
}

export interface PipelineTelemetry {
  provider: string;
  model: string;
  embedModel: string;
  tokens: number;
  tokPerSec: number;
  elapsedMs: number;
  phase: string;
}

export interface PersonaRevision {
  id: string;
  about_me_text: string;
  source_note_id: string | null;
  change_reason: string;
  model_used: string | null;
  created_at: string;
  created_at_local?: string | null;
}

export interface PendingPersonaNote {
  id: string;
  title: string;
  summary: string;
  excerpt: string;
  note_type: string;
  author_or_speaker?: string | null;
  source_title?: string | null;
  source_url?: string | null;
  created_at: string;
  created_at_local?: string | null;
}

export interface ProfilePayload {
  email: string;
  name: string;
  about_me: string;
  about_me_status: 'idle' | 'processing' | 'completed' | 'failed';
  about_me_updated_at?: string | null;
  about_me_error?: string | null;
  about_me_model?: string | null;
  about_me_updating: boolean;
  pending_persona_notes?: PendingPersonaNote[];
  pending_persona_count?: number;
  persona_revisions: PersonaRevision[];
  social_links: SocialLink[];
  timezone: string;
}

export interface PersonaStatusPayload {
  updating: boolean;
  status: 'idle' | 'processing' | 'completed' | 'failed';
  about_me_updated_at?: string | null;
  about_me_model?: string | null;
  about_me_error?: string | null;
  has_about_me: boolean;
  pending_count?: number;
}

export interface HealthStatus {
  status: string;
  database: string;
  ai_provider: string;
  ai_reachable?: boolean;
  ai_status?: 'online' | 'offline' | 'paused';
  chat_model: string;
  embed_model: string;
  vector_mode?: 'neural' | 'lexical_hash';
  embed_hint?: string | null;
}

export interface AIQueueStatus {
  pending_count: number;
  failed_count: number;
  total_queued: number;
  ai_reachable: boolean;
  ai_status: 'online' | 'offline' | 'paused';
}

export interface PipelineProgressEvent {
  stage?: string;
  status?: StageStatus;
  detail?: string;
  trace_line?: string;
  ephemeral_delta?: boolean;
  provider?: string;
  model?: string;
  embed_model?: string;
  elapsed_ms?: number;
  total_ms?: number;
  phase?: string;
  tokens?: number;
  tokens_per_sec?: number;
  stream_text?: string;
  thinking_tail?: string;
  note?: Note;
  result?: RecallResponse;
  session?: DecisionSession;
  about_me?: string;
  about_me_status?: 'idle' | 'processing' | 'completed' | 'failed';
  about_me_updated_at?: string | null;
  about_me_error?: string | null;
  about_me_model?: string | null;
  revisions?: PersonaRevision[];
  error?: string;
}

export interface DecisionMatchedNote {
  note_id: string;
  title: string;
  summary?: string;
  excerpt: string;
  author_or_speaker?: string;
  source_title?: string;
  source_url?: string | null;
  note_type?: string;
  saved_at?: string;
  matched_keywords?: string[];
  signals?: Record<string, number>;
}

export interface DecisionClarifyingQuestion {
  id: string;
  question: string;
  why_it_matters: string;
  suggested_options: string[];
}

export interface DecisionUserAnswer {
  question_id: string;
  question: string;
  answer: string;
}

export interface DecisionOption {
  title: string;
  action: string;
  trade_off: string;
  is_best: boolean;
}

export interface DecisionCitation {
  note_id: string;
  title: string;
  author_or_speaker?: string;
  source_title?: string;
  source_url?: string | null;
  saved_at?: string;
  how_it_applies: string;
}

export interface DecisionFinalResponse {
  likely_reaction: string;
  why_based_on_you: string;
  recommended_options: DecisionOption[];
  watch_out_for: string;
  next_step: string;
  citations: DecisionCitation[];
  llm_degraded?: boolean;
}

export interface DecisionSession {
  id: string;
  situation: string;
  status: 'clarifying' | 'completed';
  about_me_used: boolean;
  about_me_chars: number;
  matched_notes: DecisionMatchedNote[];
  clarifying_questions: DecisionClarifyingQuestion[];
  user_answers: DecisionUserAnswer[];
  final_response?: DecisionFinalResponse | null;
  model_used?: string | null;
  reasoning_summary?: string;
  llm_degraded?: boolean;
  created_at: string;
  created_at_local: string;
  updated_at: string;
  updated_at_local: string;
}
