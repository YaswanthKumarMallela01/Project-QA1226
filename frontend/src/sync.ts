export type NoteSyncKind =
  | 'note_created'
  | 'note_updated'
  | 'note_enriched'
  | 'note_queued'
  | 'persona_updated';

export interface NoteSyncMessage {
  kind: NoteSyncKind;
  noteId?: string;
  ts: number;
}

const CHANNEL_NAME = 'qa1226_sync';
const STORAGE_KEY = 'qa1226:sync_pulse';

export function broadcastNoteSync(kind: NoteSyncKind, noteId?: string): void {
  const payload: NoteSyncMessage = { kind, noteId, ts: Date.now() };
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const ch = new BroadcastChannel(CHANNEL_NAME);
      ch.postMessage(payload);
      ch.close();
    }
  } catch {
    // ignore BroadcastChannel failures in restricted contexts
  }
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // ignore storage errors
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('qa1226:notes-activity', { detail: payload }));
  }
}

export function subscribeNoteSync(handler: (msg: NoteSyncMessage) => void): () => void {
  let ch: BroadcastChannel | null = null;
  let lastSeenTs = 0;

  const dispatchOnce = (msg: NoteSyncMessage | null) => {
    if (!msg || typeof msg.ts !== 'number') return;
    if (msg.ts <= lastSeenTs) return;
    lastSeenTs = msg.ts;
    handler(msg);
  };

  try {
    if (typeof BroadcastChannel !== 'undefined') {
      ch = new BroadcastChannel(CHANNEL_NAME);
      ch.onmessage = (event: MessageEvent<NoteSyncMessage>) => {
        dispatchOnce(event.data);
      };
    }
  } catch {
    ch = null;
  }

  const onStorage = (ev: StorageEvent) => {
    if (ev.key !== STORAGE_KEY || !ev.newValue) return;
    try {
      dispatchOnce(JSON.parse(ev.newValue) as NoteSyncMessage);
    } catch {
      // ignore malformed payload
    }
  };

  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener('storage', onStorage);
    try {
      ch?.close();
    } catch {
      // ignore close errors
    }
  };
}
