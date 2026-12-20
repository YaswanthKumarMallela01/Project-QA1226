import type {
  AIQueueStatus,
  DecisionSession,
  HabitStats,
  HealthStatus,
  ManualCaptureDetails,
  MapResponse,
  Note,
  NoteFacets,
  NoteRevision,
  PersonaStatusPayload,
  PipelineProgressEvent,
  ProfilePayload,
  RecallHistoryItem,
  RecallMode,
  RecallResponse,
  SocialLink,
  UserInfo,
} from './types';

let inMemoryCsrf: string | null = null;

function readCookie(name: string): string | null {
  try {
    const match = document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`));
    return match ? decodeURIComponent(match[1]) : null;
  } catch {
    return null;
  }
}

export function setCsrfToken(token: string | null): void {
  inMemoryCsrf = token;
}

export function getCsrfToken(): string | null {
  return inMemoryCsrf || readCookie('qa1226_csrf');
}

export class ApiError extends Error {
  status: number;
  code?: string;
  canResend?: boolean;

  constructor(message: string, status: number, code?: string, canResend?: boolean) {
    super(message);
    this.status = status;
    this.code = code;
    this.canResend = canResend;
  }
}

async function apiFetch<T>(url: string, options: RequestInit = {}): Promise<T> {
  const method = (options.method || 'GET').toUpperCase();
  const headers = new Headers(options.headers || {});
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
    const csrf = getCsrfToken();
    if (csrf) {
      headers.set('X-CSRF-Token', csrf);
    }
  }

  const resp = await fetch(url, {
    ...options,
    method,
    headers,
    credentials: 'include',
  });

  if (!resp.ok) {
    let msg = `Request failed (${resp.status})`;
    let code: string | undefined;
    let canResend: boolean | undefined;
    try {
      const data = await resp.json();
      if (typeof data.detail === 'string') {
        msg = data.detail;
      } else if (Array.isArray(data.detail) && data.detail.length > 0) {
        msg = data.detail[0]?.msg || msg;
      } else if (data.detail && typeof data.detail === 'object') {
        msg = data.detail.message || msg;
        code = data.detail.code;
        canResend = data.detail.can_resend;
      }
    } catch {
      // keep fallback message
    }
    throw new ApiError(msg, resp.status, code, canResend);
  }

  if (resp.status === 204) {
    return undefined as T;
  }
  return resp.json() as Promise<T>;
}

export const api = {
  async getMe(): Promise<{ csrf_token: string; user: UserInfo }> {
    const res = await apiFetch<{ csrf_token: string; user: UserInfo }>('/api/auth/me');
    setCsrfToken(res.csrf_token);
    return res;
  },

  signup(payload: {
    email: string;
    password: string;
    confirm_password: string;
    timezone: string;
  }): Promise<{ message: string; email: string; requires_verification: boolean }> {
    return apiFetch('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async verifyOtp(payload: {
    email: string;
    otp: string;
  }): Promise<{ csrf_token: string; user: UserInfo }> {
    const res = await apiFetch<{ csrf_token: string; user: UserInfo }>('/api/auth/verify-otp', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    setCsrfToken(res.csrf_token);
    return res;
  },

  resendOtp(email: string): Promise<{ message: string }> {
    return apiFetch('/api/auth/resend-otp', {
      method: 'POST',
      body: JSON.stringify({ email }),
    });
  },

  async login(payload: {
    email: string;
    password: string;
  }): Promise<{ csrf_token: string; user: UserInfo }> {
    const res = await apiFetch<{ csrf_token: string; user: UserInfo }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    setCsrfToken(res.csrf_token);
    return res;
  },

  async logout(): Promise<void> {
    await apiFetch('/api/auth/logout', { method: 'POST' });
    setCsrfToken(null);
  },

  forgotPassword(email: string): Promise<{ message: string }> {
    return apiFetch('/api/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ email }),
    });
  },

  resetPassword(payload: {
    email: string;
    otp: string;
    new_password: string;
    confirm_password: string;
  }): Promise<{ message: string }> {
    return apiFetch('/api/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  captureNote(
    raw_text: string,
    options?: { manual_details?: ManualCaptureDetails; defer_enrichment?: boolean },
  ): Promise<{ note: Note }> {
    return apiFetch('/api/notes', {
      method: 'POST',
      body: JSON.stringify({
        raw_text,
        manual_details: options?.manual_details,
        defer_enrichment: options?.defer_enrichment ?? false,
      }),
    });
  },

  getNoteFacets(): Promise<NoteFacets> {
    return apiFetch('/api/notes/facets');
  },

  retryEnrichment(noteId: string): Promise<{ note: Note }> {
    return apiFetch(`/api/notes/${noteId}/retry-enrichment`, {
      method: 'POST',
    });
  },

  getAIQueueStatus(): Promise<AIQueueStatus> {
    return apiFetch('/api/notes/ai-status');
  },

  retryAllPending(): Promise<{ queued: number; note_ids: string[] }> {
    return apiFetch('/api/notes/retry-pending', {
      method: 'POST',
    });
  },

  listNotes(params?: {
    q?: string;
    author?: string;
    enrichment_status?: string;
    trash?: boolean;
  }): Promise<{ total: number; pending_count?: number; notes: Note[] }> {
    const sp = new URLSearchParams();
    if (params?.q) sp.set('q', params.q);
    if (params?.author) sp.set('author', params.author);
    if (params?.enrichment_status) sp.set('enrichment_status', params.enrichment_status);
    if (params?.trash) sp.set('trash', 'true');
    const qs = sp.toString();
    return apiFetch(`/api/notes${qs ? `?${qs}` : ''}`);
  },

  getNote(noteId: string): Promise<{ note: Note }> {
    return apiFetch(`/api/notes/${noteId}`);
  },

  editNoteText(noteId: string, raw_text: string, expected_version: number): Promise<{ note: Note }> {
    return apiFetch(`/api/notes/${noteId}/text`, {
      method: 'PUT',
      body: JSON.stringify({ raw_text, expected_version }),
    });
  },

  editNoteDetails(
    noteId: string,
    payload: {
      expected_version: number;
      title?: string | null;
      summary?: string | null;
      note_type?: string | null;
      author_or_speaker?: string | null;
      source_title?: string | null;
      source_type?: string | null;
      source_url?: string | null;
      topics?: string[];
      tags?: string[];
      importance?: number | null;
      importance_reason?: string | null;
      is_pinned?: boolean;
    },
  ): Promise<{ note: Note }> {
    return apiFetch(`/api/notes/${noteId}/details`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },

  getRevisions(noteId: string): Promise<{ revisions: NoteRevision[] }> {
    return apiFetch(`/api/notes/${noteId}/revisions`);
  },

  restoreRevision(noteId: string, revisionId: string, expected_version: number): Promise<{ note: Note }> {
    return apiFetch(`/api/notes/${noteId}/revisions/${revisionId}/restore`, {
      method: 'POST',
      body: JSON.stringify({ expected_version }),
    });
  },

  moveToTrash(noteId: string): Promise<{ note: Note }> {
    return apiFetch(`/api/notes/${noteId}`, { method: 'DELETE' });
  },

  restoreFromTrash(noteId: string): Promise<{ note: Note }> {
    return apiFetch(`/api/notes/${noteId}/restore`, { method: 'POST' });
  },

  deletePermanently(noteId: string): Promise<{ deleted: boolean }> {
    return apiFetch(`/api/notes/${noteId}/permanent`, {
      method: 'DELETE',
      body: JSON.stringify({ confirm: true }),
    });
  },

  recall(payload: {
    query: string;
    allow_general_knowledge?: boolean;
    mode?: RecallMode;
    scope_type?: string | null;
    scope_value?: string | null;
    scope_note_id?: string | null;
    scope_label?: string | null;
  }): Promise<RecallResponse> {
    return apiFetch('/api/recall', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async recallStream(
    payload: {
      query: string;
      allow_general_knowledge?: boolean;
      mode?: RecallMode;
      scope_type?: string | null;
      scope_value?: string | null;
      scope_note_id?: string | null;
      scope_label?: string | null;
    },
    onEvent: (ev: PipelineProgressEvent) => void,
  ): Promise<RecallResponse> {
    const headers = new Headers({ 'Content-Type': 'application/json' });
    const csrf = getCsrfToken();
    if (csrf) {
      headers.set('X-CSRF-Token', csrf);
    }
    const resp = await fetch('/api/recall/stream', {
      method: 'POST',
      headers,
      credentials: 'include',
      body: JSON.stringify(payload),
    });
    if (!resp.ok) {
      let msg = `Request failed (${resp.status})`;
      try {
        const data = await resp.json();
        if (typeof data.detail === 'string') msg = data.detail;
      } catch {
        // keep fallback
      }
      throw new ApiError(msg, resp.status);
    }
    if (!resp.body) {
      return api.recall(payload);
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let finalResult: RecallResponse | null = null;
    let streamError: string | null = null;

    const handleFrame = (frame: string) => {
      const lines = frame.split(/\r?\n/);
      const dataLines: string[] = [];
      for (const ln of lines) {
        if (ln.startsWith('data:')) {
          dataLines.push(ln.slice(5).trimStart());
        }
      }
      if (dataLines.length === 0) return;
      try {
        const ev = JSON.parse(dataLines.join('\n')) as PipelineProgressEvent;
        onEvent(ev);
        if (ev.result) finalResult = ev.result;
        if (ev.error) streamError = ev.error;
      } catch {
        // ignore partial keepalive/comment frames
      }
    };

    while (true) {
      const { value, done } = await reader.read();
      if (value) {
        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split(/\r?\n\r?\n/);
        buffer = parts.pop() || '';
        for (const frame of parts) {
          handleFrame(frame);
        }
      }
      if (done) break;
    }
    if (buffer.trim()) {
      handleFrame(buffer);
    }
    if (streamError) {
      throw new ApiError(streamError, 500);
    }
    if (!finalResult) {
      throw new ApiError('Recall stream closed without a final result.', 500);
    }
    return finalResult;
  },

  getRecallHistory(): Promise<{ items: RecallHistoryItem[] }> {
    return apiFetch('/api/recall/history');
  },

  deleteRecallHistoryItem(historyId: string): Promise<{ deleted: boolean }> {
    return apiFetch(`/api/recall/history/${historyId}`, { method: 'DELETE' });
  },

  clearRecallHistory(): Promise<{ cleared: number }> {
    return apiFetch('/api/recall/history', { method: 'DELETE' });
  },

  listDecisions(): Promise<{ items: DecisionSession[] }> {
    return apiFetch('/api/decisions');
  },

  deleteDecision(sessionId: string): Promise<{ deleted: boolean }> {
    return apiFetch(`/api/decisions/${sessionId}`, { method: 'DELETE' });
  },

  async startDecisionStream(
    situation: string,
    onEvent: (ev: PipelineProgressEvent) => void,
  ): Promise<DecisionSession> {
    const headers = new Headers({ 'Content-Type': 'application/json' });
    const csrf = getCsrfToken();
    if (csrf) headers.set('X-CSRF-Token', csrf);

    const resp = await fetch('/api/decisions/start/stream', {
      method: 'POST',
      headers,
      credentials: 'include',
      body: JSON.stringify({ situation }),
    });
    if (!resp.ok) {
      let msg = `Decision Maker failed (${resp.status})`;
      try {
        const errData = await resp.json();
        if (typeof errData.detail === 'string') msg = errData.detail;
      } catch {
        // keep fallback
      }
      throw new ApiError(msg, resp.status);
    }
    if (!resp.body) {
      const fallback = await apiFetch<{ session: DecisionSession }>('/api/decisions/start', {
        method: 'POST',
        body: JSON.stringify({ situation }),
      });
      return fallback.session;
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let finalSession: DecisionSession | null = null;
    let streamError: string | null = null;

    const handleFrame = (frame: string) => {
      const lines = frame.split(/\r?\n/);
      const dataLines: string[] = [];
      for (const ln of lines) {
        if (ln.startsWith('data:')) dataLines.push(ln.slice(5).trimStart());
      }
      if (dataLines.length === 0) return;
      try {
        const ev = JSON.parse(dataLines.join('\n')) as PipelineProgressEvent;
        onEvent(ev);
        if (ev.session) finalSession = ev.session;
        if (ev.error) streamError = ev.error;
      } catch {
        // ignore partial frames
      }
    };

    while (true) {
      const { value, done } = await reader.read();
      if (value) {
        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split(/\r?\n\r?\n/);
        buffer = parts.pop() || '';
        for (const frame of parts) handleFrame(frame);
      }
      if (done) break;
    }
    if (buffer.trim()) handleFrame(buffer);
    if (streamError) throw new ApiError(streamError, 500);
    if (!finalSession) throw new ApiError('Decision stream closed without a session.', 500);
    return finalSession;
  },

  async completeDecisionStream(
    sessionId: string,
    payload: { answers: { question_id: string; answer: string }[]; skip_clarifications?: boolean },
    onEvent: (ev: PipelineProgressEvent) => void,
  ): Promise<DecisionSession> {
    const headers = new Headers({ 'Content-Type': 'application/json' });
    const csrf = getCsrfToken();
    if (csrf) headers.set('X-CSRF-Token', csrf);

    const resp = await fetch(`/api/decisions/${sessionId}/complete/stream`, {
      method: 'POST',
      headers,
      credentials: 'include',
      body: JSON.stringify({
        answers: payload.answers,
        skip_clarifications: Boolean(payload.skip_clarifications),
      }),
    });
    if (!resp.ok) {
      let msg = `Decision Maker failed (${resp.status})`;
      try {
        const errData = await resp.json();
        if (typeof errData.detail === 'string') msg = errData.detail;
      } catch {
        // keep fallback
      }
      throw new ApiError(msg, resp.status);
    }
    if (!resp.body) {
      const fallback = await apiFetch<{ session: DecisionSession }>(`/api/decisions/${sessionId}/complete`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      return fallback.session;
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let finalSession: DecisionSession | null = null;
    let streamError: string | null = null;

    const handleFrame = (frame: string) => {
      const lines = frame.split(/\r?\n/);
      const dataLines: string[] = [];
      for (const ln of lines) {
        if (ln.startsWith('data:')) dataLines.push(ln.slice(5).trimStart());
      }
      if (dataLines.length === 0) return;
      try {
        const ev = JSON.parse(dataLines.join('\n')) as PipelineProgressEvent;
        onEvent(ev);
        if (ev.session) finalSession = ev.session;
        if (ev.error) streamError = ev.error;
      } catch {
        // ignore partial frames
      }
    };

    while (true) {
      const { value, done } = await reader.read();
      if (value) {
        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split(/\r?\n\r?\n/);
        buffer = parts.pop() || '';
        for (const frame of parts) handleFrame(frame);
      }
      if (done) break;
    }
    if (buffer.trim()) handleFrame(buffer);
    if (streamError) throw new ApiError(streamError, 500);
    if (!finalSession) throw new ApiError('Decision stream closed without final advice.', 500);
    return finalSession;
  },

  getMap(params?: {
    author?: string;
    source?: string;
    topic?: string;
    date_from?: string;
    date_to?: string;
    view?: 'clustered' | 'topics' | 'network';
    topic_hubs?: boolean;
    max_nodes?: number;
  }): Promise<MapResponse> {
    const sp = new URLSearchParams();
    if (params?.author) sp.set('author', params.author);
    if (params?.source) sp.set('source', params.source);
    if (params?.topic) sp.set('topic', params.topic);
    if (params?.date_from) sp.set('date_from', params.date_from);
    if (params?.date_to) sp.set('date_to', params.date_to);
    if (params?.view) sp.set('view', params.view);
    if (params?.topic_hubs) sp.set('topic_hubs', 'true');
    if (params?.max_nodes) sp.set('max_nodes', String(params.max_nodes));
    const qs = sp.toString();
    return apiFetch(`/api/map${qs ? `?${qs}` : ''}`);
  },

  togglePin(noteId: string, is_pinned: boolean, expected_version?: number): Promise<{ note: Note }> {
    return apiFetch(`/api/notes/${noteId}/pin`, {
      method: 'POST',
      body: JSON.stringify({ is_pinned, expected_version }),
    });
  },

  getProfile(): Promise<ProfilePayload> {
    return apiFetch('/api/profile');
  },

  updateProfile(payload: {
    name: string;
    social_links: SocialLink[];
  }): Promise<ProfilePayload> {
    return apiFetch('/api/profile', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  getPersonaStatus(): Promise<PersonaStatusPayload> {
    return apiFetch('/api/profile/persona/status');
  },

  rebuildPersona(): Promise<{ started: boolean; updating: boolean; message: string }> {
    return apiFetch('/api/profile/persona/rebuild', {
      method: 'POST',
    });
  },

  approvePersonaNote(noteId: string): Promise<{
    note_id: string;
    persona_status: 'approved';
    started: boolean;
    updating: boolean;
    message: string;
  }> {
    return apiFetch(`/api/profile/persona/notes/${noteId}/approve`, {
      method: 'POST',
    });
  },

  approveAllPendingPersonaNotes(): Promise<{
    approved_count: number;
    note_ids: string[];
    started: boolean;
    updating: boolean;
    message: string;
  }> {
    return apiFetch('/api/profile/persona/approve-all', {
      method: 'POST',
    });
  },

  skipPersonaNote(noteId: string): Promise<{
    note_id: string;
    persona_status: 'skipped';
    message: string;
  }> {
    return apiFetch(`/api/profile/persona/notes/${noteId}/skip`, {
      method: 'POST',
    });
  },

  personaStreamUrl(start = false): string {
    return `/api/profile/persona/stream${start ? '?start=true' : ''}`;
  },

  getHealth(): Promise<HealthStatus> {
    return apiFetch('/api/health');
  },

  getStats(): Promise<HabitStats> {
    return apiFetch('/api/stats');
  },
};
