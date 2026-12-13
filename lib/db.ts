import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { hashPassword, verifyPassword } from './auth';
import { emitChatEvent, emitDomainChanged, emitWorkspaceChanged } from './events';
import { ALL_SERVER_PERMISSIONS } from './permissions';
import type {
  AuditLogCategory,
  AuditLogEntry,
  ChatMessageRecord,
  ChatMessageReplyPreview,
  ChatServerAttachment,
  ServerConfig,
  ServerPermission,
  ServerSchedule,
  UserRecord,
  UserRole,
} from './types';

interface DatabaseState {
  users: UserRecord[];
  servers: ServerConfig[];
  schedules: ServerSchedule[];
  auditLogs: AuditLogEntry[];
  chatMessages: ChatMessageRecord[];
  chatPinnedMessageId: string | null;
}

export const DATA_ROOT = process.env.PANEL_DATA_DIR?.trim()
  ? path.resolve(process.env.PANEL_DATA_DIR.trim())
  : path.join(process.cwd(), 'data');
const DB_PATH = path.join(DATA_ROOT, 'panel-db.json');
export const SERVERS_ROOT = path.join(DATA_ROOT, 'servers');

const MAX_AUDIT_LOGS = 600;
const MAX_CHAT_MESSAGES = 300;

const globalForDb = globalThis as unknown as {
  __nodalDbLock?: Promise<void>;
  __cmntyEnvAdminSig?: string;
  __cmntyLastGoodDb?: DatabaseState;
  __cmntyDbCache?: { mtimeMs: number; state: DatabaseState };
};

function cloneChatMessage(m: ChatMessageRecord): ChatMessageRecord {
  const reactions: Record<string, string[]> = {};
  for (const [emoji, userIds] of Object.entries(m.reactions || {})) {
    reactions[emoji] = Array.isArray(userIds) ? [...userIds] : [];
  }
  return {
    ...m,
    replyTo: m.replyTo ? { ...m.replyTo } : null,
    attachment: m.attachment ? { ...m.attachment } : null,
    reactions,
  };
}

function cloneDatabaseState(state: DatabaseState): DatabaseState {
  return {
    users: state.users.map((u) => ({ ...u })),
    servers: state.servers.map((s) => ({ ...s })),
    schedules: state.schedules.map((sc) => ({ ...sc })),
    auditLogs: state.auditLogs.map((a) => ({ ...a })),
    chatMessages: state.chatMessages.map(cloneChatMessage),
    chatPinnedMessageId: state.chatPinnedMessageId ?? null,
  };
}

function readEnvAdminConfig(): { name: string; email: string; password: string } | null {
  const email = (process.env.ADMIN_EMAIL ?? process.env.admin_email ?? '').trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD ?? process.env.admin_password ?? '';
  const rawName = (process.env.ADMIN_USER ?? process.env.admin_user ?? '').trim();

  if (!email || !password) {
    return null;
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return null;
  }
  if (password.length < 6 || password.length > 128) {
    return null;
  }
  const name = rawName.length >= 2 && rawName.length <= 60 ? rawName : 'Admin';
  return { name, email, password };
}

function syncEnvAdminOnState(state: DatabaseState): void {
  const cfg = readEnvAdminConfig();
  if (!cfg) {
    globalForDb.__cmntyEnvAdminSig = undefined;
    return;
  }

  const sig = crypto
    .createHash('sha256')
    .update(`${DATA_ROOT}|${cfg.name}|${cfg.email}|${cfg.password}`)
    .digest('hex');

  const existingIdx = state.users.findIndex(
    (u) => u.email.toLowerCase() === cfg.email
  );

  if (globalForDb.__cmntyEnvAdminSig === sig && existingIdx !== -1) {
    return;
  }

  let dirty = false;
  if (existingIdx === -1) {
    state.users.push({
      id: `usr_${crypto.randomBytes(6).toString('hex')}`,
      name: cfg.name,
      email: cfg.email,
      passwordHash: hashPassword(cfg.password),
      role: 'admin',
      tokenVersion: 1,
      createdAt: new Date().toISOString(),
    });
    dirty = true;
  } else {
    const existing = state.users[existingIdx];
    const needsRole = existing.role !== 'admin';
    const needsName = existing.name !== cfg.name;
    const needsPassword = !verifyPassword(cfg.password, existing.passwordHash);
    if (needsRole || needsName || needsPassword) {
      state.users[existingIdx] = {
        ...existing,
        name: cfg.name,
        role: 'admin',
        passwordHash: needsPassword ? hashPassword(cfg.password) : existing.passwordHash,
      };
      dirty = true;
    }
  }

  if (dirty) {
    writeDbSync(state);
  }
  globalForDb.__cmntyEnvAdminSig = sig;
}

function ensureDirs(): void {
  if (!fs.existsSync(DATA_ROOT)) {
    fs.mkdirSync(DATA_ROOT, { recursive: true });
  }
  if (!fs.existsSync(SERVERS_ROOT)) {
    fs.mkdirSync(SERVERS_ROOT, { recursive: true });
  }
}

function emptyDatabaseState(): DatabaseState {
  return {
    users: [],
    servers: [],
    schedules: [],
    auditLogs: [],
    chatMessages: [],
    chatPinnedMessageId: null,
  };
}

function readDbSync(): DatabaseState {
  ensureDirs();
  if (!fs.existsSync(DB_PATH)) {
    if (globalForDb.__cmntyLastGoodDb) {
      return cloneDatabaseState(globalForDb.__cmntyLastGoodDb);
    }
    const initial = emptyDatabaseState();
    writeDbSync(initial);
    syncEnvAdminOnState(initial);
    globalForDb.__cmntyLastGoodDb = cloneDatabaseState(initial);
    return initial;
  }

  try {
    const stat = fs.statSync(DB_PATH);
    const cached = globalForDb.__cmntyDbCache;
    if (cached && cached.mtimeMs === stat.mtimeMs) {
      return cloneDatabaseState(cached.state);
    }
  } catch {
  }

  let lastErr: unknown = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const stat = fs.statSync(DB_PATH);
      const raw = fs.readFileSync(DB_PATH, 'utf8');
      const parsed = JSON.parse(raw) as Partial<DatabaseState> | null;
      if (!parsed || typeof parsed !== 'object') {
        throw new Error('Invalid database structure');
      }
      const state: DatabaseState = {
        users: Array.isArray(parsed.users) ? parsed.users : [],
        servers: Array.isArray(parsed.servers) ? parsed.servers : [],
        schedules: Array.isArray(parsed.schedules) ? parsed.schedules : [],
        auditLogs: Array.isArray(parsed.auditLogs) ? parsed.auditLogs : [],
        chatMessages: Array.isArray(parsed.chatMessages) ? parsed.chatMessages : [],
        chatPinnedMessageId:
          typeof parsed.chatPinnedMessageId === 'string' ? parsed.chatPinnedMessageId : null,
      };
      syncEnvAdminOnState(state);
      const snapshot = cloneDatabaseState(state);
      let finalMtimeMs = stat.mtimeMs;
      try {
        finalMtimeMs = fs.statSync(DB_PATH).mtimeMs;
      } catch {
      }
      globalForDb.__cmntyLastGoodDb = snapshot;
      globalForDb.__cmntyDbCache = { mtimeMs: finalMtimeMs, state: cloneDatabaseState(snapshot) };
      return state;
    } catch (err) {
      lastErr = err;
    }
  }

  console.warn('[cmnty-db] Transient error reading database file, preserving last-known state:', lastErr);
  if (globalForDb.__cmntyLastGoodDb) {
    return cloneDatabaseState(globalForDb.__cmntyLastGoodDb);
  }
  return emptyDatabaseState();
}

function writeDbSync(state: DatabaseState): void {
  ensureDirs();
  const tmpPath = `${DB_PATH}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), 'utf8');
  fs.renameSync(tmpPath, DB_PATH);
  let mtimeMs = Date.now();
  try {
    mtimeMs = fs.statSync(DB_PATH).mtimeMs;
  } catch {
  }
  const snapshot = cloneDatabaseState(state);
  globalForDb.__cmntyLastGoodDb = snapshot;
  globalForDb.__cmntyDbCache = { mtimeMs, state: cloneDatabaseState(snapshot) };
}

async function withWriteLock<T>(fn: () => T | Promise<T>): Promise<T> {
  const prev = globalForDb.__nodalDbLock || Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  globalForDb.__nodalDbLock = prev.then(() => next);
  await prev;
  try {
    return await fn();
  } finally {
    release();
  }
}

export function getServerDirectory(serverId: string): string {
  ensureDirs();
  const safeId = serverId.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeId || safeId !== serverId) {
    throw new Error('Server ID tidak valid.');
  }
  return path.join(SERVERS_ROOT, safeId);
}

export function getUserByEmail(email: string): UserRecord | undefined {
  const db = readDbSync();
  return db.users.find((u) => u.email.toLowerCase() === email.toLowerCase());
}

export function getUserById(id: string): UserRecord | undefined {
  const db = readDbSync();
  return db.users.find((u) => u.id === id);
}

export function getUserCount(): number {
  return readDbSync().users.length;
}

export function listAllUsers(): UserRecord[] {
  return readDbSync().users;
}

export async function createUser(input: {
  name: string;
  email: string;
  passwordHash: string;
}): Promise<UserRecord> {
  return withWriteLock(() => {
    const db = readDbSync();
    if (db.users.some((u) => u.email.toLowerCase() === input.email.toLowerCase())) {
      throw new Error('Email sudah terdaftar. Silakan masuk.');
    }

    const isFirstUser = db.users.length === 0;
    const now = new Date().toISOString();
    const user: UserRecord = {
      id: `usr_${crypto.randomBytes(6).toString('hex')}`,
      name: input.name,
      email: input.email.toLowerCase(),
      passwordHash: input.passwordHash,
      role: isFirstUser ? 'admin' : 'user',
      tokenVersion: 1,
      lastLoginAt: now,
      createdAt: now,
    };
    db.users.push(user);
    writeDbSync(db);
    emitWorkspaceChanged('user:create');
    return user;
  });
}

export async function createUserByAdmin(input: {
  name: string;
  email: string;
  passwordHash: string;
  role: UserRole;
}): Promise<UserRecord> {
  return withWriteLock(() => {
    const db = readDbSync();
    if (db.users.some((u) => u.email.toLowerCase() === input.email.toLowerCase())) {
      throw new Error('Email sudah terdaftar.');
    }

    const user: UserRecord = {
      id: `usr_${crypto.randomBytes(6).toString('hex')}`,
      name: input.name,
      email: input.email.toLowerCase(),
      passwordHash: input.passwordHash,
      role: input.role,
      tokenVersion: 1,
      createdAt: new Date().toISOString(),
    };
    db.users.push(user);
    writeDbSync(db);
    emitWorkspaceChanged('user:create');
    return user;
  });
}

export async function updateUserRecord(
  userId: string,
  patch: Partial<
    Pick<
      UserRecord,
      | 'name'
      | 'email'
      | 'role'
      | 'passwordHash'
      | 'tokenVersion'
      | 'suspended'
      | 'suspendedReason'
      | 'suspendedAt'
      | 'lastLoginAt'
    >
  >
): Promise<UserRecord> {
  return withWriteLock(() => {
    const db = readDbSync();
    const idx = db.users.findIndex((u) => u.id === userId);
    if (idx === -1) {
      throw new Error('User tidak ditemukan.');
    }

    if (patch.email) {
      const normalized = patch.email.toLowerCase();
      if (db.users.some((u) => u.id !== userId && u.email.toLowerCase() === normalized)) {
        throw new Error('Email sudah digunakan oleh akun lain.');
      }
    }

    const current = db.users[idx];
    if (current.role === 'admin' && patch.role === 'user') {
      const activeAdminCount = db.users.filter((u) => u.role === 'admin' && !u.suspended).length;
      if (activeAdminCount <= 1 && !current.suspended) {
        throw new Error('Minimal harus ada satu admin aktif di sistem.');
      }
    }
    if (current.role === 'admin' && patch.suspended === true) {
      const otherActiveAdmins = db.users.filter(
        (u) => u.id !== userId && u.role === 'admin' && !u.suspended
      ).length;
      if (otherActiveAdmins < 1) {
        throw new Error('Tidak dapat men-suspend satu-satunya akun admin aktif.');
      }
    }

    const shouldBumpSession =
      Boolean(patch.passwordHash) ||
      (patch.suspended === true && !current.suspended);

    const nextTokenVersion =
      patch.tokenVersion !== undefined
        ? patch.tokenVersion
        : shouldBumpSession
        ? (current.tokenVersion ?? 1) + 1
        : current.tokenVersion ?? 1;

    const updated: UserRecord = {
      ...current,
      ...patch,
      tokenVersion: nextTokenVersion,
      email: patch.email ? patch.email.toLowerCase() : current.email,
    };
    db.users[idx] = updated;

    writeDbSync(db);
    emitWorkspaceChanged('user:update');
    return updated;
  });
}

export async function bumpUserTokenVersion(userId: string): Promise<UserRecord> {
  const current = getUserById(userId);
  if (!current) {
    throw new Error('User tidak ditemukan.');
  }
  return updateUserRecord(userId, { tokenVersion: (current.tokenVersion ?? 1) + 1 });
}

export async function recordUserLoginTime(userId: string): Promise<void> {
  try {
    await updateUserRecord(userId, { lastLoginAt: new Date().toISOString() });
  } catch {
  }
}

export async function deleteUserRecord(userId: string): Promise<void> {
  return withWriteLock(() => {
    const db = readDbSync();
    const target = db.users.find((u) => u.id === userId);
    if (!target) {
      throw new Error('User tidak ditemukan.');
    }
    if (target.role === 'admin') {
      const adminCount = db.users.filter((u) => u.role === 'admin').length;
      if (adminCount <= 1) {
        throw new Error('Tidak dapat menghapus satu-satunya akun admin.');
      }
    }
    db.users = db.users.filter((u) => u.id !== userId);
    writeDbSync(db);
    emitWorkspaceChanged('user:delete');
  });
}

export function listAllServers(): ServerConfig[] {
  return readDbSync().servers;
}

export function listServersForUser(userId: string, role: string): ServerConfig[] {
  const db = readDbSync();
  if (role === 'admin') {
    return db.servers;
  }
  return db.servers.filter((s) => s.ownerId === userId);
}

export function getEffectiveServerAccess(
  user: Pick<UserRecord, 'id' | 'role'>,
  server: ServerConfig
): {
  allowed: boolean;
  accessRole: 'owner' | 'admin';
  permissions: ServerPermission[];
} {
  if (user.role === 'admin') {
    return {
      allowed: true,
      accessRole: server.ownerId === user.id ? 'owner' : 'admin',
      permissions: [...ALL_SERVER_PERMISSIONS],
    };
  }
  if (server.ownerId === user.id) {
    return {
      allowed: true,
      accessRole: 'owner',
      permissions: [...ALL_SERVER_PERMISSIONS],
    };
  }
  return {
    allowed: false,
    accessRole: 'owner',
    permissions: [],
  };
}

export function getServerById(serverId: string): ServerConfig | undefined {
  return readDbSync().servers.find((s) => s.id === serverId);
}

export async function createServerRecord(
  config: Omit<ServerConfig, 'id' | 'createdAt' | 'updatedAt'>
): Promise<ServerConfig> {
  return withWriteLock(() => {
    const db = readDbSync();
    const now = new Date().toISOString();
    let generatedId = crypto.randomBytes(4).toString('hex');
    while (db.servers.some((s) => s.id === generatedId)) {
      generatedId = crypto.randomBytes(4).toString('hex');
    }
    const server: ServerConfig = {
      ...config,
      id: generatedId,
      createdAt: now,
      updatedAt: now,
    };
    db.servers.push(server);
    writeDbSync(db);

    const dir = getServerDirectory(server.id);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    emitWorkspaceChanged('server:create');
    return server;
  });
}

export async function updateServerRecord(
  serverId: string,
  patch: Partial<
    Pick<
      ServerConfig,
      | 'ownerId'
      | 'name'
      | 'description'
      | 'startupCommand'
      | 'port'
      | 'memoryLimitMb'
      | 'cpuLimitPercent'
      | 'autoRestart'
      | 'suspended'
      | 'suspendedReason'
      | 'suspendedAt'
    >
  >
): Promise<ServerConfig> {
  return withWriteLock(() => {
    const db = readDbSync();
    const idx = db.servers.findIndex((s) => s.id === serverId);
    if (idx === -1) {
      throw new Error('Server tidak ditemukan.');
    }
    const updated: ServerConfig = {
      ...db.servers[idx],
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    db.servers[idx] = updated;
    writeDbSync(db);
    emitWorkspaceChanged('server:update');
    return updated;
  });
}

export async function deleteServerRecord(serverId: string): Promise<void> {
  return withWriteLock(() => {
    const db = readDbSync();
    db.servers = db.servers.filter((s) => s.id !== serverId);
    db.schedules = db.schedules.filter((sc) => sc.serverId !== serverId);
    writeDbSync(db);

    const dir = getServerDirectory(serverId);
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    emitWorkspaceChanged('server:delete');
  });
}

// --- Schedules ---
export function listAllSchedules(): ServerSchedule[] {
  return readDbSync().schedules;
}

export function listServerSchedules(serverId: string): ServerSchedule[] {
  return readDbSync()
    .schedules.filter((s) => s.serverId === serverId)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

export function getServerScheduleById(serverId: string, scheduleId: string): ServerSchedule | undefined {
  return readDbSync().schedules.find((s) => s.serverId === serverId && s.id === scheduleId);
}

export async function createServerScheduleRecord(schedule: ServerSchedule): Promise<ServerSchedule> {
  return withWriteLock(() => {
    const db = readDbSync();
    db.schedules.push(schedule);
    writeDbSync(db);
    emitWorkspaceChanged('schedule:create');
    emitDomainChanged({ scope: 'server', serverId: schedule.serverId, domain: 'schedules' });
    return schedule;
  });
}

export async function updateServerScheduleRecord(
  serverId: string,
  scheduleId: string,
  patch: Partial<Omit<ServerSchedule, 'id' | 'serverId' | 'createdAt'>>
): Promise<ServerSchedule> {
  return withWriteLock(() => {
    const db = readDbSync();
    const idx = db.schedules.findIndex((s) => s.serverId === serverId && s.id === scheduleId);
    if (idx === -1) {
      throw new Error('Jadwal tidak ditemukan.');
    }
    const updated: ServerSchedule = {
      ...db.schedules[idx],
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    db.schedules[idx] = updated;
    writeDbSync(db);
    emitWorkspaceChanged('schedule:update');
    emitDomainChanged({ scope: 'server', serverId, domain: 'schedules' });
    return updated;
  });
}

export async function deleteServerScheduleRecord(serverId: string, scheduleId: string): Promise<boolean> {
  return withWriteLock(() => {
    const db = readDbSync();
    const before = db.schedules.length;
    db.schedules = db.schedules.filter((s) => !(s.serverId === serverId && s.id === scheduleId));
    if (db.schedules.length === before) return false;
    writeDbSync(db);
    emitWorkspaceChanged('schedule:delete');
    emitDomainChanged({ scope: 'server', serverId, domain: 'schedules' });
    return true;
  });
}

// --- Global Chat ---
function hydrateChatMessage(
  msg: ChatMessageRecord,
  userMap: Map<string, UserRecord>
): ChatMessageRecord {
  const author = userMap.get(msg.userId);
  return {
    ...cloneChatMessage(msg),
    userName: author?.name || msg.userName,
    userRole: author?.role || msg.userRole,
  };
}

export function listChatMessages(limit = 160): {
  messages: ChatMessageRecord[];
  pinnedMessage: ChatMessageRecord | null;
} {
  const db = readDbSync();
  const userMap = new Map(db.users.map((u) => [u.id, u]));
  const total = db.chatMessages.length;
  const start = Math.max(0, total - Math.max(1, limit));
  const messages = db.chatMessages.slice(start).map((m) => hydrateChatMessage(m, userMap));
  const pinnedRaw = db.chatPinnedMessageId
    ? db.chatMessages.find((m) => m.id === db.chatPinnedMessageId) ?? null
    : null;
  return {
    messages,
    pinnedMessage: pinnedRaw ? hydrateChatMessage(pinnedRaw, userMap) : null,
  };
}

export function getChatMessageById(messageId: string): ChatMessageRecord | undefined {
  const db = readDbSync();
  const found = db.chatMessages.find((m) => m.id === messageId);
  if (!found) return undefined;
  const userMap = new Map(db.users.map((u) => [u.id, u]));
  return hydrateChatMessage(found, userMap);
}

export async function createChatMessage(input: {
  userId: string;
  userName: string;
  userRole: UserRole;
  text: string;
  replyTo?: ChatMessageReplyPreview | null;
  attachment?: ChatServerAttachment | null;
}): Promise<ChatMessageRecord> {
  return withWriteLock(() => {
    const db = readDbSync();
    const record: ChatMessageRecord = {
      id: `msg_${crypto.randomBytes(6).toString('hex')}`,
      userId: input.userId,
      userName: input.userName,
      userRole: input.userRole,
      text: input.text,
      replyTo: input.replyTo ?? null,
      attachment: input.attachment ?? null,
      reactions: {},
      editedAt: null,
      createdAt: new Date().toISOString(),
    };
    db.chatMessages.push(record);
    if (db.chatMessages.length > MAX_CHAT_MESSAGES) {
      db.chatMessages = db.chatMessages.slice(db.chatMessages.length - MAX_CHAT_MESSAGES);
      if (
        db.chatPinnedMessageId &&
        !db.chatMessages.some((m) => m.id === db.chatPinnedMessageId)
      ) {
        db.chatPinnedMessageId = null;
      }
    }
    writeDbSync(db);
    emitChatEvent({ type: 'message', message: cloneChatMessage(record) });
    return record;
  });
}

export async function editChatMessage(
  messageId: string,
  nextText: string
): Promise<ChatMessageRecord | null> {
  return withWriteLock(() => {
    const db = readDbSync();
    const idx = db.chatMessages.findIndex((m) => m.id === messageId);
    if (idx === -1) return null;
    const updated: ChatMessageRecord = {
      ...db.chatMessages[idx],
      text: nextText,
      editedAt: new Date().toISOString(),
    };
    db.chatMessages[idx] = updated;
    writeDbSync(db);
    const userMap = new Map(db.users.map((u) => [u.id, u]));
    const hydrated = hydrateChatMessage(updated, userMap);
    emitChatEvent({ type: 'update', message: hydrated });
    return hydrated;
  });
}

export async function deleteChatMessage(messageId: string): Promise<ChatMessageRecord | null> {
  return withWriteLock(() => {
    const db = readDbSync();
    const target = db.chatMessages.find((m) => m.id === messageId);
    if (!target) return null;
    db.chatMessages = db.chatMessages.filter((m) => m.id !== messageId);
    const wasPinned = db.chatPinnedMessageId === messageId;
    if (wasPinned) {
      db.chatPinnedMessageId = null;
    }
    writeDbSync(db);
    emitChatEvent({ type: 'delete', messageId });
    if (wasPinned) {
      emitChatEvent({ type: 'pin', pinnedMessage: null });
    }
    return target;
  });
}

export async function toggleChatReaction(
  messageId: string,
  emoji: string,
  userId: string
): Promise<ChatMessageRecord | null> {
  return withWriteLock(() => {
    const db = readDbSync();
    const idx = db.chatMessages.findIndex((m) => m.id === messageId);
    if (idx === -1) return null;
    const current = cloneChatMessage(db.chatMessages[idx]);
    const existingList = Array.isArray(current.reactions[emoji]) ? current.reactions[emoji] : [];
    const hasReacted = existingList.includes(userId);
    const nextList = hasReacted
      ? existingList.filter((id) => id !== userId)
      : [...existingList, userId];

    if (nextList.length === 0) {
      delete current.reactions[emoji];
    } else {
      current.reactions[emoji] = nextList;
    }

    db.chatMessages[idx] = current;
    writeDbSync(db);
    const userMap = new Map(db.users.map((u) => [u.id, u]));
    const hydrated = hydrateChatMessage(current, userMap);
    emitChatEvent({ type: 'update', message: hydrated });
    return hydrated;
  });
}

export async function setChatPinnedMessage(
  messageId: string | null
): Promise<ChatMessageRecord | null> {
  return withWriteLock(() => {
    const db = readDbSync();
    const userMap = new Map(db.users.map((u) => [u.id, u]));
    if (!messageId) {
      db.chatPinnedMessageId = null;
      writeDbSync(db);
      emitChatEvent({ type: 'pin', pinnedMessage: null });
      return null;
    }
    const target = db.chatMessages.find((m) => m.id === messageId);
    if (!target) {
      throw new Error('Pesan tidak ditemukan.');
    }
    db.chatPinnedMessageId = target.id;
    writeDbSync(db);
    const hydrated = hydrateChatMessage(target, userMap);
    emitChatEvent({ type: 'pin', pinnedMessage: hydrated });
    return hydrated;
  });
}

// --- Audit Logs ---
export async function recordAuditLog(input: {
  serverId?: string | null;
  serverName?: string;
  actorId?: string | null;
  actorEmail: string;
  actorName: string;
  category: AuditLogCategory;
  action: string;
  detail: string;
  ip?: string;
}): Promise<AuditLogEntry> {
  return withWriteLock(() => {
    const db = readDbSync();
    const entry: AuditLogEntry = {
      id: `log_${crypto.randomBytes(6).toString('hex')}`,
      timestamp: new Date().toISOString(),
      serverId: input.serverId ?? null,
      serverName: input.serverName,
      actorId: input.actorId ?? null,
      actorEmail: input.actorEmail,
      actorName: input.actorName,
      category: input.category,
      action: input.action,
      detail: input.detail.slice(0, 240),
      ip: (input.ip || 'system').slice(0, 64),
    };
    db.auditLogs.unshift(entry);
    if (db.auditLogs.length > MAX_AUDIT_LOGS) {
      db.auditLogs = db.auditLogs.slice(0, MAX_AUDIT_LOGS);
    }
    writeDbSync(db);
    if (entry.serverId) {
      emitDomainChanged({ scope: 'server', serverId: entry.serverId, domain: 'activity' });
    }
    emitDomainChanged({ scope: 'security', domain: 'logs' });
    emitDomainChanged({ scope: 'admin', domain: 'logs' });
    return entry;
  });
}

export function listAuditLogs(filter?: {
  serverId?: string;
  actorId?: string;
  limit?: number;
}): AuditLogEntry[] {
  const all = readDbSync().auditLogs;
  let result = all;
  if (filter?.serverId) {
    result = result.filter((e) => e.serverId === filter.serverId);
  }
  if (filter?.actorId) {
    result = result.filter((e) => e.actorId === filter.actorId);
  }
  const limit = filter?.limit ?? 100;
  return result.slice(0, limit);
}
