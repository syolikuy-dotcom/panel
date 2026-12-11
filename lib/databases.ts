import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import {
  createServerDatabaseRecord,
  deleteServerDatabaseRecord,
  getServerDatabaseById,
  getServerDatabaseDirectory,
  updateServerDatabaseRecord,
} from './db';
import { emitFilesChanged } from './events';
import type {
  DatabaseQueryResult,
  DatabaseTableInfo,
  ServerDatabase,
} from './types';

interface SqliteRunResult {
  changes: number | bigint;
  lastInsertRowid: number | bigint;
}

interface SqliteStatement {
  all: (...params: unknown[]) => Record<string, unknown>[];
  get: (...params: unknown[]) => Record<string, unknown> | undefined;
  run: (...params: unknown[]) => SqliteRunResult;
}

interface SqliteDatabaseSync {
  exec: (sql: string) => void;
  prepare: (sql: string) => SqliteStatement;
  close: () => void;
}

interface SqliteModule {
  DatabaseSync: new (path: string, options?: { readOnly?: boolean }) => SqliteDatabaseSync;
}

const require = createRequire(import.meta.url);

function loadSqliteModule(): SqliteModule {
  return require('node:sqlite') as SqliteModule;
}

const DB_NAME_REGEX = /^[a-z][a-z0-9_]{1,31}$/;
const TABLE_NAME_REGEX = /^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/;
const MAX_RETURNED_ROWS = 250;

export function validateDatabaseName(rawName: string): string {
  const normalized = rawName.trim().toLowerCase();
  if (!DB_NAME_REGEX.test(normalized)) {
    throw new Error(
      'Nama database harus 2-32 karakter, diawali huruf kecil, dan hanya boleh huruf kecil, angka, atau underscore (_).'
    );
  }
  if (normalized.startsWith('sqlite_')) {
    throw new Error('Nama database tidak boleh diawali "sqlite_".');
  }
  return normalized;
}

export function getDatabaseFilePath(serverId: string, filename: string): string {
  const dir = getServerDatabaseDirectory(serverId);
  const resolved = path.resolve(dir, filename);
  if (!resolved.startsWith(dir + path.sep) && resolved !== dir) {
    throw new Error('Path file database tidak valid.');
  }
  return resolved;
}

export function getDatabaseFileSizeBytes(serverId: string, filename: string): number {
  try {
    const filePath = getDatabaseFilePath(serverId, filename);
    if (!fs.existsSync(filePath)) return 0;
    return fs.statSync(filePath).size;
  } catch {
    return 0;
  }
}

function generateDatabasePassword(): string {
  return crypto.randomBytes(15).toString('base64url');
}

function openServerSqlite(
  serverId: string,
  dbRecord: ServerDatabase,
  readOnly = false
): SqliteDatabaseSync {
  const { DatabaseSync } = loadSqliteModule();
  const filePath = getDatabaseFilePath(serverId, dbRecord.filename);
  return new DatabaseSync(filePath, { readOnly });
}

export async function createServerDatabaseInstance(input: {
  serverId: string;
  name: string;
  createdBy: string;
}): Promise<ServerDatabase> {
  const safeName = validateDatabaseName(input.name);
  const id = `db_${crypto.randomBytes(5).toString('hex')}`;
  const filename = `${safeName}.sqlite`;
  const now = new Date().toISOString();
  const cleanServerPrefix = input.serverId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 6) || 'srv';
  const username = `u_${cleanServerPrefix}_${crypto.randomBytes(3).toString('hex')}`;
  const password = generateDatabasePassword();

  const record: ServerDatabase = {
    id,
    serverId: input.serverId,
    name: safeName,
    username,
    password,
    host: '127.0.0.1',
    port: 3306,
    engine: 'sqlite',
    filename,
    createdBy: input.createdBy,
    createdAt: now,
    updatedAt: now,
  };

  const filePath = getDatabaseFilePath(input.serverId, filename);
  const { DatabaseSync } = loadSqliteModule();
  const conn = new DatabaseSync(filePath);
  try {
    conn.exec('PRAGMA journal_mode = DELETE;');
    conn.exec(`
      CREATE TABLE IF NOT EXISTS _cmnty_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      INSERT OR REPLACE INTO _cmnty_meta (key, value) VALUES ('database_name', '${safeName}');
      INSERT OR REPLACE INTO _cmnty_meta (key, value) VALUES ('created_at', '${now}');
    `);
  } finally {
    conn.close();
  }

  try {
    const created = await createServerDatabaseRecord(record);
    emitFilesChanged(input.serverId);
    return created;
  } catch (err) {
    if (fs.existsSync(filePath)) {
      try {
        fs.unlinkSync(filePath);
      } catch {}
    }
    throw err;
  }
}

export async function rotateServerDatabasePassword(
  serverId: string,
  databaseId: string
): Promise<ServerDatabase> {
  const existing = getServerDatabaseById(serverId, databaseId);
  if (!existing) {
    throw new Error('Database tidak ditemukan.');
  }
  return updateServerDatabaseRecord(serverId, databaseId, {
    password: generateDatabasePassword(),
  });
}

export async function deleteServerDatabaseInstance(
  serverId: string,
  databaseId: string
): Promise<ServerDatabase | null> {
  const removed = await deleteServerDatabaseRecord(serverId, databaseId);
  if (!removed) return null;
  const filePath = getDatabaseFilePath(serverId, removed.filename);
  for (const candidate of [filePath, `${filePath}-wal`, `${filePath}-shm`]) {
    if (fs.existsSync(candidate)) {
      try {
        fs.unlinkSync(candidate);
      } catch {}
    }
  }
  emitFilesChanged(serverId);
  return removed;
}

export function inspectServerDatabase(
  serverId: string,
  databaseId: string
): {
  database: ServerDatabase;
  sizeBytes: number;
  tables: DatabaseTableInfo[];
} {
  const dbRecord = getServerDatabaseById(serverId, databaseId);
  if (!dbRecord) {
    throw new Error('Database tidak ditemukan.');
  }

  const conn = openServerSqlite(serverId, dbRecord);
  try {
    const rawTables = conn
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name ASC"
      )
      .all() as { name: string }[];

    const tables: DatabaseTableInfo[] = [];
    for (const row of rawTables) {
      const tableName = String(row.name || '');
      if (!TABLE_NAME_REGEX.test(tableName)) continue;

      const countRow = conn
        .prepare(`SELECT COUNT(*) AS cnt FROM "${tableName}"`)
        .get() as { cnt?: number | bigint } | undefined;
      const colRows = conn
        .prepare(`PRAGMA table_info("${tableName}")`)
        .all() as {
        name?: string;
        type?: string;
        notnull?: number;
        pk?: number;
      }[];

      tables.push({
        name: tableName,
        rowCount: Number(countRow?.cnt ?? 0),
        columns: colRows.map((c) => ({
          name: String(c.name || ''),
          type: String(c.type || 'TEXT'),
          notnull: Boolean(c.notnull),
          pk: Boolean(c.pk),
        })),
      });
    }

    return {
      database: dbRecord,
      sizeBytes: getDatabaseFileSizeBytes(serverId, dbRecord.filename),
      tables,
    };
  } finally {
    conn.close();
  }
}

function sanitizeJsonCell(value: unknown): unknown {
  if (typeof value === 'bigint') {
    return Number.isSafeInteger(Number(value)) ? Number(value) : value.toString();
  }
  if (value instanceof Uint8Array || Buffer.isBuffer(value)) {
    return `<BLOB ${value.byteLength} bytes>`;
  }
  return value;
}

function stripSqlComments(sql: string, preserveStrings = false): string {
  let out = '';
  let inSingle = false;
  let inDouble = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    const next = sql[i + 1] || '';

    if (inLineComment) {
      if (ch === '\n' || ch === '\r') {
        inLineComment = false;
        out += ch;
      }
      continue;
    }

    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i += 1;
        out += ' ';
      }
      continue;
    }

    if (inSingle) {
      if (preserveStrings) out += ch;
      if (ch === "'" && next === "'") {
        if (preserveStrings) out += next;
        i += 1;
      } else if (ch === "'") {
        inSingle = false;
        if (!preserveStrings) out += ' ';
      }
      continue;
    }

    if (inDouble) {
      if (preserveStrings) out += ch;
      if (ch === '"' && next === '"') {
        if (preserveStrings) out += next;
        i += 1;
      } else if (ch === '"') {
        inDouble = false;
        if (!preserveStrings) out += ' ';
      }
      continue;
    }

    if (ch === '-' && next === '-') {
      inLineComment = true;
      i += 1;
      out += ' ';
      continue;
    }

    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i += 1;
      out += ' ';
      continue;
    }

    if (ch === "'") {
      inSingle = true;
      out += preserveStrings ? ch : ' ';
      continue;
    }

    if (ch === '"') {
      inDouble = true;
      out += preserveStrings ? ch : ' ';
      continue;
    }

    out += ch;
  }

  return out;
}

function splitTopLevelSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let start = 0;
  let inSingle = false;
  let inDouble = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    const next = sql[i + 1] || '';

    if (inLineComment) {
      if (ch === '\n' || ch === '\r') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i += 1;
      }
      continue;
    }
    if (inSingle) {
      if (ch === "'" && next === "'") i += 1;
      else if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === '"' && next === '"') i += 1;
      else if (ch === '"') inDouble = false;
      continue;
    }

    if (ch === '-' && next === '-') {
      inLineComment = true;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i += 1;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    if (ch === ';') {
      const piece = sql.slice(start, i).trim();
      if (stripSqlComments(piece, true).trim()) {
        statements.push(piece);
      }
      start = i + 1;
    }
  }

  const tail = sql.slice(start).trim();
  if (stripSqlComments(tail, true).trim()) {
    statements.push(tail);
  }
  return statements;
}

function assertSafeSqlQuery(sql: string): string {
  const trimmed = sql.trim();
  if (!trimmed) {
    throw new Error('Query SQL tidak boleh kosong.');
  }
  if (trimmed.length > 16_000) {
    throw new Error('Panjang query SQL maksimal 16.000 karakter.');
  }
  const normalizedNoStrings = stripSqlComments(trimmed, false)
    .replace(/\s+/g, ' ')
    .toUpperCase();
  if (
    /\b(ATTACH|DETACH)\b/.test(normalizedNoStrings) ||
    /\bLOAD_EXTENSION\s*\(/.test(normalizedNoStrings) ||
    /\bVACUUM\s+INTO\b/.test(normalizedNoStrings)
  ) {
    throw new Error('Perintah SQL tersebut diblokir demi keamanan sandbox panel.');
  }
  return trimmed;
}

export function executeServerDatabaseQuery(
  serverId: string,
  databaseId: string,
  rawSql: string
): DatabaseQueryResult {
  const dbRecord = getServerDatabaseById(serverId, databaseId);
  if (!dbRecord) {
    throw new Error('Database tidak ditemukan.');
  }

  const sql = assertSafeSqlQuery(rawSql);
  const start = performance.now();
  const conn = openServerSqlite(serverId, dbRecord);

  try {
    const statements = splitTopLevelSqlStatements(sql);
    if (statements.length === 0) {
      return {
        columns: [],
        rows: [],
        changes: 0,
        lastInsertRowid: null,
        durationMs: Math.round((performance.now() - start) * 100) / 100,
        truncated: false,
      };
    }

    let priorChanges = 0;
    if (statements.length > 1) {
      const beforeChanges = Number(
        ((conn.prepare('SELECT total_changes() AS total').get() as { total?: number | bigint })?.total) ?? 0
      );
      conn.exec(statements.slice(0, -1).join(';\n') + ';');
      const afterChanges = Number(
        ((conn.prepare('SELECT total_changes() AS total').get() as { total?: number | bigint })?.total) ?? 0
      );
      priorChanges = Math.max(0, afterChanges - beforeChanges);
    }

    const lastStmt = statements[statements.length - 1];
    const normalized = stripSqlComments(lastStmt, true).trim();
    const leadingKeyword = normalized.split(/\s+/)[0]?.toUpperCase() || '';
    const hasReturning = /\bRETURNING\b/i.test(stripSqlComments(lastStmt, false));
    const isReadStatement =
      leadingKeyword === 'SELECT' ||
      leadingKeyword === 'WITH' ||
      leadingKeyword === 'PRAGMA' ||
      leadingKeyword === 'EXPLAIN' ||
      hasReturning;

    if (isReadStatement) {
      const stmt = conn.prepare(lastStmt);
      const rawRows = stmt.all();
      const truncated = rawRows.length > MAX_RETURNED_ROWS;
      const sliced = truncated ? rawRows.slice(0, MAX_RETURNED_ROWS) : rawRows;
      const rows = sliced.map((r) => {
        const clean: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(r)) {
          clean[k] = sanitizeJsonCell(v);
        }
        return clean;
      });
      const columns = rows.length > 0 ? Object.keys(rows[0]) : [];
      return {
        columns,
        rows,
        changes: priorChanges,
        lastInsertRowid: null,
        durationMs: Math.round((performance.now() - start) * 100) / 100,
        truncated,
      };
    }

    const stmt = conn.prepare(lastStmt);
    const runInfo = stmt.run();
    return {
      columns: [],
      rows: [],
      changes: priorChanges + Number(runInfo.changes ?? 0),
      lastInsertRowid:
        runInfo.lastInsertRowid !== undefined && runInfo.lastInsertRowid !== null
          ? Number(runInfo.lastInsertRowid)
          : null,
      durationMs: Math.round((performance.now() - start) * 100) / 100,
      truncated: false,
    };
  } finally {
    conn.close();
  }
}

function escapeSqlLiteral(val: unknown): string {
  if (val === null || val === undefined) return 'NULL';
  if (typeof val === 'number') return Number.isFinite(val) ? String(val) : 'NULL';
  if (typeof val === 'bigint') return val.toString();
  if (typeof val === 'boolean') return val ? '1' : '0';
  if (val instanceof Uint8Array || Buffer.isBuffer(val)) {
    return `X'${Buffer.from(val).toString('hex')}'`;
  }
  return `'${String(val).replace(/'/g, "''")}'`;
}

export function exportServerDatabase(
  serverId: string,
  databaseId: string,
  format: 'sql' | 'json' | 'sqlite'
): { filename: string; contentType: string; body: Buffer | string } {
  const dbRecord = getServerDatabaseById(serverId, databaseId);
  if (!dbRecord) {
    throw new Error('Database tidak ditemukan.');
  }

  const filePath = getDatabaseFilePath(serverId, dbRecord.filename);
  if (format === 'sqlite') {
    const buffer = fs.existsSync(filePath) ? fs.readFileSync(filePath) : Buffer.alloc(0);
    return {
      filename: `${dbRecord.name}.sqlite`,
      contentType: 'application/x-sqlite3',
      body: buffer,
    };
  }

  const conn = openServerSqlite(serverId, dbRecord, true);
  try {
    const objects = conn
      .prepare(
        "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND sql IS NOT NULL ORDER BY CASE type WHEN 'table' THEN 0 ELSE 1 END, name ASC"
      )
      .all() as { type: string; name: string; sql: string }[];

    if (format === 'json') {
      const dump: Record<string, Record<string, unknown>[]> = {};
      for (const obj of objects) {
        if (obj.type !== 'table' || !TABLE_NAME_REGEX.test(obj.name)) continue;
        const rows = conn.prepare(`SELECT * FROM "${obj.name}" LIMIT 10000`).all();
        dump[obj.name] = rows.map((row) => {
          const clean: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(row)) {
            clean[k] = sanitizeJsonCell(v);
          }
          return clean;
        });
      }
      return {
        filename: `${dbRecord.name}.json`,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify(
          {
            database: dbRecord.name,
            engine: dbRecord.engine,
            exportedAt: new Date().toISOString(),
            tables: dump,
          },
          null,
          2
        ),
      };
    }

    const lines: string[] = [
      `-- cmnty SQLite Dump for "${dbRecord.name}"`,
      `-- Exported at: ${new Date().toISOString()}`,
      'PRAGMA foreign_keys=OFF;',
      'BEGIN TRANSACTION;',
      '',
    ];

    for (const obj of objects) {
      lines.push(`${obj.sql};`);
      if (obj.type === 'table' && TABLE_NAME_REGEX.test(obj.name)) {
        const rows = conn.prepare(`SELECT * FROM "${obj.name}" LIMIT 10000`).all();
        for (const row of rows) {
          const cols = Object.keys(row);
          if (cols.length === 0) continue;
          const colList = cols.map((c) => `"${c.replace(/"/g, '""')}"`).join(', ');
          const valList = cols.map((c) => escapeSqlLiteral(row[c])).join(', ');
          lines.push(`INSERT INTO "${obj.name}" (${colList}) VALUES (${valList});`);
        }
      }
      lines.push('');
    }

    lines.push('COMMIT;');
    return {
      filename: `${dbRecord.name}.sql`,
      contentType: 'application/sql; charset=utf-8',
      body: lines.join('\n'),
    };
  } finally {
    conn.close();
  }
}
