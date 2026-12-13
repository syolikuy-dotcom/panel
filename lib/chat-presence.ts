import { emitChatEvent } from './events';
import type { ChatOnlineUser, UserRole } from './types';

interface PresenceEntry {
  userId: string;
  name: string;
  role: UserRole;
  connections: number;
  lastSeenAt: number;
  typingUntil: number;
}

const ONLINE_TTL_MS = 35_000;
const TYPING_TTL_MS = 6_000;

const globalForPresence = globalThis as unknown as {
  __cmntyChatPresence?: Map<string, PresenceEntry>;
};

function getPresenceMap(): Map<string, PresenceEntry> {
  if (!globalForPresence.__cmntyChatPresence) {
    globalForPresence.__cmntyChatPresence = new Map();
  }
  return globalForPresence.__cmntyChatPresence;
}

function pruneAndSnapshot(): ChatOnlineUser[] {
  const map = getPresenceMap();
  const now = Date.now();
  const online: ChatOnlineUser[] = [];

  for (const [id, entry] of map.entries()) {
    if (entry.connections <= 0 && now - entry.lastSeenAt > ONLINE_TTL_MS) {
      map.delete(id);
      continue;
    }
    online.push({
      userId: entry.userId,
      name: entry.name,
      role: entry.role,
      isTyping: entry.typingUntil > now,
      lastSeenAt: entry.lastSeenAt,
    });
  }

  return online.sort((a, b) => {
    if (a.role !== b.role) return a.role === 'admin' ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

export function listOnlineChatUsers(): ChatOnlineUser[] {
  return pruneAndSnapshot();
}

export function registerChatConnection(user: {
  id: string;
  name: string;
  role: UserRole;
}): ChatOnlineUser[] {
  const map = getPresenceMap();
  const existing = map.get(user.id);
  const now = Date.now();
  const next: PresenceEntry = {
    userId: user.id,
    name: user.name,
    role: user.role,
    connections: (existing?.connections || 0) + 1,
    lastSeenAt: now,
    typingUntil: existing?.typingUntil || 0,
  };
  map.set(user.id, next);
  const snapshot = pruneAndSnapshot();
  emitChatEvent({ type: 'presence', onlineUsers: snapshot });
  return snapshot;
}

export function unregisterChatConnection(userId: string): ChatOnlineUser[] {
  const map = getPresenceMap();
  const existing = map.get(userId);
  if (existing) {
    existing.connections = Math.max(0, existing.connections - 1);
    existing.lastSeenAt = Date.now();
    if (existing.connections === 0) {
      existing.typingUntil = 0;
      map.delete(userId);
    }
  }
  const snapshot = pruneAndSnapshot();
  emitChatEvent({ type: 'presence', onlineUsers: snapshot });
  return snapshot;
}

export function refreshChatPresence(user: {
  id: string;
  name: string;
  role: UserRole;
}): ChatOnlineUser[] {
  const map = getPresenceMap();
  const existing = map.get(user.id);
  const now = Date.now();
  map.set(user.id, {
    userId: user.id,
    name: user.name,
    role: user.role,
    connections: existing?.connections || 0,
    lastSeenAt: now,
    typingUntil: existing?.typingUntil || 0,
  });
  return pruneAndSnapshot();
}

export function setChatTyping(
  user: { id: string; name: string; role: UserRole },
  isTyping: boolean
): ChatOnlineUser[] {
  const map = getPresenceMap();
  const existing = map.get(user.id);
  const now = Date.now();
  map.set(user.id, {
    userId: user.id,
    name: user.name,
    role: user.role,
    connections: existing?.connections || 0,
    lastSeenAt: now,
    typingUntil: isTyping ? now + TYPING_TTL_MS : 0,
  });
  const snapshot = pruneAndSnapshot();
  emitChatEvent({ type: 'presence', onlineUsers: snapshot });
  return snapshot;
}
