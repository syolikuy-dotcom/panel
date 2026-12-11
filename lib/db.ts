import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { hashPassword, verifyPassword } from './auth';
import { emitDomainChanged, emitWorkspaceChanged } from './events';
import { ALL_SERVER_PERMISSIONS } from './permissions';
import type {
  ApiKeyRecord,
  ApiKeyScope,
  ApplicationApiKeyRecord,
  ApplicationApiPermissions,
  AuditLogCategory,
  AuditLogEntry,
  ServerBackup,
  ServerConfig,
  ServerDatabase,
  ServerPermission,
  ServerSchedule,
  ServerSubuser,
  UserRecord,
  UserRole,
} from './types';

interface DatabaseState {
  users: UserRecord[];
  servers: ServerConfig[];
  subusers: ServerSubuser[];
  backups: ServerBackup[];
  databases: ServerDatabase[];
  schedules: ServerSchedule[];
  apiKeys: ApiKeyRecord[];
  applicationApiKeys: ApplicationApiKeyRecord[];
  auditLogs: AuditLogEntry[];
}

export const DATA_ROOT = process.env.PANEL_DATA_DIR?.trim()
  ? path.resolve(process.env.PANEL_DATA_DIR.trim())
  : path.join(process.cwd(), 'data');
const DB_PATH = path.join(DATA_ROOT, 'panel-db.json');
export const SERVERS_ROOT = path.join(DATA_ROOT, 'servers');
export const BACKUPS_ROOT = path.join(DATA_ROOT, 'backups');
export const DATABASES_ROOT = path.join(DATA_ROOT, 'databases');

const MAX_AUDIT_LOGS = 600;

const globalForDb = globalThis as unknown as {
  __nodalDbLock?: Promise<void>;
  __cmntyEnvAdminSig?: string;
  __cmntyLastGoodDb?: DatabaseState;
};

function cloneDatabaseState(state: DatabaseState): DatabaseState {
  return {
    users: state.users.map((u) => ({ ...u })),
    servers: state.servers.map((s) => ({ ...s })),
    subusers: state.subusers.map((su) => ({ ...su, permissions: [...su.permissions] })),
    backups: state.backups.map((b) => ({ ...b })),
    databases: state.databases.map((d) => ({ ...d })),
    schedules: state.schedules.map((sc) => ({ ...sc })),
    apiKeys: state.apiKeys.map((k) => ({ ...k, scopes: [...k.scopes] })),
    applicationApiKeys: state.applicationApiKeys.map((k) => ({
      ...k,
      permissions: { ...k.permissions },
    })),
    auditLogs: state.auditLogs.map((a) => ({ ...a })),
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
  if (!fs.existsSync(BACKUPS_ROOT)) {
    fs.mkdirSync(BACKUPS_ROOT, { recursive: true });
  }
  if (!fs.existsSync(DATABASES_ROOT)) {
    fs.mkdirSync(DATABASES_ROOT, { recursive: true });
  }
}

function emptyDatabaseState(): DatabaseState {
  return {
    users: [],
    servers: [],
    subusers: [],
    backups: [],
    databases: [],
    schedules: [],
    apiKeys: [],
    applicationApiKeys: [],
    auditLogs: [],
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

  let lastErr: unknown = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const raw = fs.readFileSync(DB_PATH, 'utf8');
      const parsed = JSON.parse(raw) as Partial<DatabaseState> | null;
      if (!parsed || typeof parsed !== 'object') {
        throw new Error('Invalid database structure');
      }
      const state: DatabaseState = {
        users: Array.isArray(parsed.users) ? parsed.users : [],
        servers: Array.isArray(parsed.servers) ? parsed.servers : [],
        subusers: Array.isArray(parsed.subusers) ? parsed.subusers : [],
        backups: Array.isArray(parsed.backups) ? parsed.backups : [],
        databases: Array.isArray(parsed.databases) ? parsed.databases : [],
        schedules: Array.isArray(parsed.schedules) ? parsed.schedules : [],
        apiKeys: Array.isArray(parsed.apiKeys) ? parsed.apiKeys : [],
        applicationApiKeys: Array.isArray(parsed.applicationApiKeys) ? parsed.applicationApiKeys : [],
        auditLogs: Array.isArray(parsed.auditLogs) ? parsed.auditLogs : [],
      };
      syncEnvAdminOnState(state);
      globalForDb.__cmntyLastGoodDb = cloneDatabaseState(state);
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
  globalForDb.__cmntyLastGoodDb = cloneDatabaseState(state);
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

export function getServerBackupDirectory(serverId: string): string {
  ensureDirs();
  const safeId = serverId.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeId || safeId !== serverId) {
    throw new Error('Server ID tidak valid.');
  }
  const dir = path.join(BACKUPS_ROOT, safeId);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

export function getServerDatabaseDirectory(serverId: string): string {
  ensureDirs();
  const safeId = serverId.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeId || safeId !== serverId) {
    throw new Error('Server ID tidak valid.');
  }
  const serverDir = path.join(SERVERS_ROOT, safeId);
  if (!fs.existsSync(serverDir)) {
    fs.mkdirSync(serverDir, { recursive: true });
  }
  const dir = path.join(serverDir, '.cmnty_db');
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const legacyDir = path.join(DATABASES_ROOT, safeId);
  if (fs.existsSync(legacyDir)) {
    try {
      for (const entry of fs.readdirSync(legacyDir, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const src = path.join(legacyDir, entry.name);
        const dst = path.join(dir, entry.name);
        if (!fs.existsSync(dst)) {
          fs.renameSync(src, dst);
        }
      }
      if (fs.readdirSync(legacyDir).length === 0) {
        fs.rmdirSync(legacyDir);
      }
    } catch {
    }
  }
  return dir;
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

    if (patch.name || patch.email) {
      db.subusers = db.subusers.map((su) =>
        su.userId === userId
          ? {
              ...su,
              name: updated.name,
              email: updated.email,
              updatedAt: new Date().toISOString(),
            }
          : su
      );
    }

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
    db.subusers = db.subusers.filter((su) => su.userId !== userId);
    db.apiKeys = db.apiKeys.filter((k) => k.userId !== userId);
    db.applicationApiKeys = db.applicationApiKeys.filter((k) => k.createdByUserId !== userId);
    writeDbSync(db);
    emitWorkspaceChanged('user:delete');
  });
}

export function listAllServers(): ServerConfig[] {
  return readDbSync().servers;
}

export function getServerSubuser(serverId: string, userId: string): ServerSubuser | undefined {
  return readDbSync().subusers.find(
    (su) => su.serverId === serverId && su.userId === userId
  );
}

export function listServersForUser(userId: string, role: string): ServerConfig[] {
  const db = readDbSync();
  if (role === 'admin') {
    return db.servers;
  }
  const sharedServerIds = new Set(
    db.subusers.filter((su) => su.userId === userId).map((su) => su.serverId)
  );
  return db.servers.filter((s) => s.ownerId === userId || sharedServerIds.has(s.id));
}

export function getEffectiveServerAccess(
  user: Pick<UserRecord, 'id' | 'role'>,
  server: ServerConfig
): {
  allowed: boolean;
  accessRole: 'owner' | 'admin' | 'subuser';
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
  const subuser = getServerSubuser(server.id, user.id);
  if (!subuser) {
    return {
      allowed: false,
      accessRole: 'subuser',
      permissions: [],
    };
  }
  return {
    allowed: true,
    accessRole: 'subuser',
    permissions: subuser.permissions,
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
    if (patch.ownerId) {
      db.subusers = db.subusers.filter(
        (su) => !(su.serverId === serverId && su.userId === updated.ownerId)
      );
    }
    writeDbSync(db);
    emitWorkspaceChanged('server:update');
    if (patch.ownerId) {
      emitDomainChanged({ scope: 'server', serverId, domain: 'subusers' });
    }
    return updated;
  });
}

export async function deleteServerRecord(serverId: string): Promise<void> {
  return withWriteLock(() => {
    const db = readDbSync();
    db.servers = db.servers.filter((s) => s.id !== serverId);
    db.subusers = db.subusers.filter((su) => su.serverId !== serverId);
    db.backups = db.backups.filter((b) => b.serverId !== serverId);
    db.databases = db.databases.filter((d) => d.serverId !== serverId);
    db.schedules = db.schedules.filter((sc) => sc.serverId !== serverId);
    writeDbSync(db);

    const dir = getServerDirectory(serverId);
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    const safeId = serverId.replace(/[^a-zA-Z0-9_-]/g, '');
    const backupDir = path.join(BACKUPS_ROOT, safeId);
    if (fs.existsSync(backupDir)) {
      fs.rmSync(backupDir, { recursive: true, force: true });
    }
    const dbDir = path.join(DATABASES_ROOT, safeId);
    if (fs.existsSync(dbDir)) {
      fs.rmSync(dbDir, { recursive: true, force: true });
    }
    emitWorkspaceChanged('server:delete');
  });
}

// --- Subusers ---
export function listServerSubusers(serverId: string): ServerSubuser[] {
  return readDbSync().subusers.filter((su) => su.serverId === serverId);
}

export async function upsertServerSubuser(input: {
  serverId: string;
  userId: string;
  email: string;
  name: string;
  permissions: ServerPermission[];
}): Promise<ServerSubuser> {
  return withWriteLock(() => {
    const db = readDbSync();
    const now = new Date().toISOString();
    const existingIdx = db.subusers.findIndex(
      (su) => su.serverId === input.serverId && su.userId === input.userId
    );
    const dedupedPerms = Array.from(new Set(input.permissions));
    if (existingIdx !== -1) {
      const updated: ServerSubuser = {
        ...db.subusers[existingIdx],
        email: input.email,
        name: input.name,
        permissions: dedupedPerms,
        updatedAt: now,
      };
      db.subusers[existingIdx] = updated;
      writeDbSync(db);
      emitWorkspaceChanged('subuser:update');
      emitDomainChanged({ scope: 'server', serverId: input.serverId, domain: 'subusers' });
      return updated;
    }

    const created: ServerSubuser = {
      id: `sub_${crypto.randomBytes(5).toString('hex')}`,
      serverId: input.serverId,
      userId: input.userId,
      email: input.email,
      name: input.name,
      permissions: dedupedPerms,
      createdAt: now,
      updatedAt: now,
    };
    db.subusers.push(created);
    writeDbSync(db);
    emitWorkspaceChanged('subuser:create');
    emitDomainChanged({ scope: 'server', serverId: input.serverId, domain: 'subusers' });
    return created;
  });
}

export async function removeServerSubuser(serverId: string, subuserId: string): Promise<ServerSubuser | null> {
  return withWriteLock(() => {
    const db = readDbSync();
    const target = db.subusers.find(
      (su) => su.serverId === serverId && (su.id === subuserId || su.userId === subuserId)
    );
    if (!target) return null;
    db.subusers = db.subusers.filter((su) => su.id !== target.id);
    writeDbSync(db);
    emitWorkspaceChanged('subuser:delete');
    emitDomainChanged({ scope: 'server', serverId, domain: 'subusers' });
    return target;
  });
}

// --- Backups ---
export function listServerBackups(serverId: string): ServerBackup[] {
  return readDbSync()
    .backups.filter((b) => b.serverId === serverId)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

export function getServerBackupById(serverId: string, backupId: string): ServerBackup | undefined {
  return readDbSync().backups.find((b) => b.serverId === serverId && b.id === backupId);
}

export async function createServerBackupRecord(backup: ServerBackup): Promise<ServerBackup> {
  return withWriteLock(() => {
    const db = readDbSync();
    db.backups.push(backup);
    writeDbSync(db);
    emitWorkspaceChanged('backup:create');
    emitDomainChanged({ scope: 'server', serverId: backup.serverId, domain: 'backups' });
    return backup;
  });
}

export async function updateServerBackupRecord(
  serverId: string,
  backupId: string,
  patch: Partial<Pick<ServerBackup, 'locked' | 'name'>>
): Promise<ServerBackup> {
  return withWriteLock(() => {
    const db = readDbSync();
    const idx = db.backups.findIndex((b) => b.serverId === serverId && b.id === backupId);
    if (idx === -1) {
      throw new Error('Backup tidak ditemukan.');
    }
    const updated: ServerBackup = { ...db.backups[idx], ...patch };
    db.backups[idx] = updated;
    writeDbSync(db);
    emitWorkspaceChanged('backup:update');
    emitDomainChanged({ scope: 'server', serverId, domain: 'backups' });
    return updated;
  });
}

export async function deleteServerBackupRecord(serverId: string, backupId: string): Promise<ServerBackup | null> {
  return withWriteLock(() => {
    const db = readDbSync();
    const target = db.backups.find((b) => b.serverId === serverId && b.id === backupId);
    if (!target) return null;
    db.backups = db.backups.filter((b) => b.id !== backupId);
    writeDbSync(db);
    emitWorkspaceChanged('backup:delete');
    emitDomainChanged({ scope: 'server', serverId, domain: 'backups' });
    return target;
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

// --- Server Databases ---
export function listServerDatabases(serverId: string): ServerDatabase[] {
  return readDbSync()
    .databases.filter((d) => d.serverId === serverId)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

export function getServerDatabaseById(serverId: string, databaseId: string): ServerDatabase | undefined {
  return readDbSync().databases.find((d) => d.serverId === serverId && d.id === databaseId);
}

export async function createServerDatabaseRecord(dbRecord: ServerDatabase): Promise<ServerDatabase> {
  return withWriteLock(() => {
    const db = readDbSync();
    const existingForServer = db.databases.filter((d) => d.serverId === dbRecord.serverId);
    if (existingForServer.length >= 8) {
      throw new Error('Maksimal 8 database per server.');
    }
    if (
      existingForServer.some(
        (d) => d.name.toLowerCase() === dbRecord.name.toLowerCase()
      )
    ) {
      throw new Error(`Database "${dbRecord.name}" sudah ada pada server ini.`);
    }
    db.databases.push(dbRecord);
    writeDbSync(db);
    emitWorkspaceChanged('database:create');
    emitDomainChanged({ scope: 'server', serverId: dbRecord.serverId, domain: 'databases' });
    return dbRecord;
  });
}

export async function updateServerDatabaseRecord(
  serverId: string,
  databaseId: string,
  patch: Partial<Pick<ServerDatabase, 'password'>>
): Promise<ServerDatabase> {
  return withWriteLock(() => {
    const db = readDbSync();
    const idx = db.databases.findIndex((d) => d.serverId === serverId && d.id === databaseId);
    if (idx === -1) {
      throw new Error('Database tidak ditemukan.');
    }
    const updated: ServerDatabase = {
      ...db.databases[idx],
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    db.databases[idx] = updated;
    writeDbSync(db);
    emitWorkspaceChanged('database:update');
    emitDomainChanged({ scope: 'server', serverId, domain: 'databases' });
    return updated;
  });
}

export async function deleteServerDatabaseRecord(
  serverId: string,
  databaseId: string
): Promise<ServerDatabase | null> {
  return withWriteLock(() => {
    const db = readDbSync();
    const target = db.databases.find((d) => d.serverId === serverId && d.id === databaseId);
    if (!target) return null;
    db.databases = db.databases.filter((d) => d.id !== databaseId);
    writeDbSync(db);
    emitWorkspaceChanged('database:delete');
    emitDomainChanged({ scope: 'server', serverId, domain: 'databases' });
    return target;
  });
}

// --- Client API Keys (PLTC) ---
export function listUserApiKeys(userId: string): ApiKeyRecord[] {
  return readDbSync()
    .apiKeys.filter((k) => k.userId === userId)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

export function countAllApiKeys(): number {
  return readDbSync().apiKeys.length;
}

export function findApiKeyByHash(keyHash: string): ApiKeyRecord | undefined {
  return readDbSync().apiKeys.find((k) => k.keyHash === keyHash);
}

export async function createApiKeyRecord(input: {
  userId: string;
  name: string;
  prefix: string;
  keyHash: string;
  keyType?: 'pltc' | 'cmnty';
  scopes: ApiKeyScope[];
}): Promise<ApiKeyRecord> {
  return withWriteLock(() => {
    const db = readDbSync();
    const userKeys = db.apiKeys.filter((k) => k.userId === input.userId);
    if (userKeys.length >= 15) {
      throw new Error('Maksimal 15 Client API key aktif per akun.');
    }
    const record: ApiKeyRecord = {
      id: `key_${crypto.randomBytes(5).toString('hex')}`,
      userId: input.userId,
      name: input.name,
      prefix: input.prefix,
      keyHash: input.keyHash,
      keyType: input.keyType ?? (input.prefix.startsWith('cmnty_') ? 'cmnty' : 'pltc'),
      scopes: Array.from(new Set(input.scopes)),
      lastUsedAt: null,
      createdAt: new Date().toISOString(),
    };
    db.apiKeys.push(record);
    writeDbSync(db);
    emitDomainChanged({ scope: 'security', domain: 'api_keys' });
    emitDomainChanged({ scope: 'admin', domain: 'app_keys' });
    return record;
  });
}

export async function deleteUserApiKey(userId: string, keyId: string): Promise<ApiKeyRecord | null> {
  return withWriteLock(() => {
    const db = readDbSync();
    const target = db.apiKeys.find((k) => k.userId === userId && k.id === keyId);
    if (!target) return null;
    db.apiKeys = db.apiKeys.filter((k) => k.id !== target.id);
    writeDbSync(db);
    emitDomainChanged({ scope: 'security', domain: 'api_keys' });
    emitDomainChanged({ scope: 'admin', domain: 'app_keys' });
    return target;
  });
}

export function touchApiKeyLastUsed(keyId: string): void {
  const db = readDbSync();
  const idx = db.apiKeys.findIndex((k) => k.id === keyId);
  if (idx === -1) return;
  const current = db.apiKeys[idx];
  const nowMs = Date.now();
  const lastMs = current.lastUsedAt ? Date.parse(current.lastUsedAt) : 0;
  if (nowMs - lastMs < 60_000) return;
  void withWriteLock(() => {
    const fresh = readDbSync();
    const targetIdx = fresh.apiKeys.findIndex((k) => k.id === keyId);
    if (targetIdx !== -1) {
      fresh.apiKeys[targetIdx] = {
        ...fresh.apiKeys[targetIdx],
        lastUsedAt: new Date(nowMs).toISOString(),
      };
      writeDbSync(fresh);
    }
  });
}

// --- Application API Keys (PLTA, Admin-Only) ---
export function listAllApplicationApiKeys(): ApplicationApiKeyRecord[] {
  return readDbSync()
    .applicationApiKeys.slice()
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

export function countAllApplicationApiKeys(): number {
  return readDbSync().applicationApiKeys.length;
}

export function findApplicationApiKeyByHash(keyHash: string): ApplicationApiKeyRecord | undefined {
  return readDbSync().applicationApiKeys.find((k) => k.keyHash === keyHash);
}

export async function createApplicationApiKeyRecord(input: {
  createdByUserId: string;
  memo: string;
  prefix: string;
  keyHash: string;
  permissions: ApplicationApiPermissions;
}): Promise<ApplicationApiKeyRecord> {
  return withWriteLock(() => {
    const db = readDbSync();
    if (db.applicationApiKeys.length >= 25) {
      throw new Error('Maksimal 25 Application API key aktif pada panel.');
    }
    const record: ApplicationApiKeyRecord = {
      id: `appkey_${crypto.randomBytes(5).toString('hex')}`,
      createdByUserId: input.createdByUserId,
      memo: input.memo,
      prefix: input.prefix,
      keyHash: input.keyHash,
      permissions: { ...input.permissions },
      lastUsedAt: null,
      createdAt: new Date().toISOString(),
    };
    db.applicationApiKeys.push(record);
    writeDbSync(db);
    emitDomainChanged({ scope: 'admin', domain: 'app_keys' });
    return record;
  });
}

export async function deleteApplicationApiKeyRecord(
  keyId: string
): Promise<ApplicationApiKeyRecord | null> {
  return withWriteLock(() => {
    const db = readDbSync();
    const target = db.applicationApiKeys.find((k) => k.id === keyId);
    if (!target) return null;
    db.applicationApiKeys = db.applicationApiKeys.filter((k) => k.id !== keyId);
    writeDbSync(db);
    emitDomainChanged({ scope: 'admin', domain: 'app_keys' });
    return target;
  });
}

export function touchApplicationApiKeyLastUsed(keyId: string): void {
  const db = readDbSync();
  const idx = db.applicationApiKeys.findIndex((k) => k.id === keyId);
  if (idx === -1) return;
  const current = db.applicationApiKeys[idx];
  const nowMs = Date.now();
  const lastMs = current.lastUsedAt ? Date.parse(current.lastUsedAt) : 0;
  if (nowMs - lastMs < 60_000) return;
  void withWriteLock(() => {
    const fresh = readDbSync();
    const targetIdx = fresh.applicationApiKeys.findIndex((k) => k.id === keyId);
    if (targetIdx !== -1) {
      fresh.applicationApiKeys[targetIdx] = {
        ...fresh.applicationApiKeys[targetIdx],
        lastUsedAt: new Date(nowMs).toISOString(),
      };
      writeDbSync(fresh);
    }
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
