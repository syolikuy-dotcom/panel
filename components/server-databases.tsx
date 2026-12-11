'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Code2,
  Copy,
  Database,
  Download,
  Eye,
  EyeOff,
  FileCode,
  HardDrive,
  KeyRound,
  Play,
  Plus,
  RefreshCw,
  RotateCw,
  ShieldAlert,
  Table2,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { apiFetch, buildAuthHeaders } from '@/lib/api';
import { wrapTransportBody } from '@/lib/transport';
import { usePanel } from './panel-shell';
import {
  showConfirmDialog,
  showErrorAlert,
  showErrorToast,
  showSuccessToast,
} from '@/lib/alerts';
import { ShimmerBlock } from './skeletons';
import type {
  DatabaseQueryResult,
  DatabaseTableInfo,
  ServerDatabase,
} from '@/lib/types';

interface ServerDatabaseWithSize extends ServerDatabase {
  sizeBytes?: number;
}

interface ServerDatabasesTabProps {
  serverId: string;
  isSuspended?: boolean;
}

function formatBytes(bytes = 0): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(2)} MB`;
}

function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString('id-ID', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  } catch {
    return '—';
  }
}

function stripLeadingSqlComments(sql: string): string {
  let rest = sql.trimStart();
  while (rest.startsWith('--') || rest.startsWith('/*')) {
    if (rest.startsWith('--')) {
      const nl = rest.indexOf('\n');
      rest = nl === -1 ? '' : rest.slice(nl + 1).trimStart();
    } else {
      const end = rest.indexOf('*/');
      rest = end === -1 ? '' : rest.slice(end + 2).trimStart();
    }
  }
  return rest;
}

interface TableColumnDraft {
  id: string;
  name: string;
  type: 'INTEGER' | 'TEXT' | 'REAL' | 'BLOB';
  pk: boolean;
  notnull: boolean;
}

export default function ServerDatabasesTab({
  serverId,
  isSuspended = false,
}: ServerDatabasesTabProps) {
  const { domainVersions } = usePanel();
  const databasesVersion = domainVersions[`server:${serverId}:databases`] || 0;
  const [databases, setDatabases] = useState<ServerDatabaseWithSize[]>([]);
  const [maxDatabases, setMaxDatabases] = useState(8);
  const [loading, setLoading] = useState(true);

  const [newName, setNewName] = useState('');
  const [creating, setCreating] = useState(false);

  const [revealedIds, setRevealedIds] = useState<Record<string, boolean>>({});
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [snippetDbId, setSnippetDbId] = useState<string | null>(null);
  const [snippetLang, setSnippetLang] = useState<'nodejs' | 'python'>('nodejs');
  const [busyDbId, setBusyDbId] = useState<string | null>(null);
  const [exportingKey, setExportingKey] = useState<string | null>(null);

  // SQL Explorer state
  const [selectedDbId, setSelectedDbId] = useState<string | null>(null);
  const [tables, setTables] = useState<DatabaseTableInfo[]>([]);
  const [loadingInspect, setLoadingInspect] = useState(false);
  const [sqlInput, setSqlInput] = useState('SELECT name, type FROM sqlite_master WHERE type = \'table\' ORDER BY name;');
  const [runningQuery, setRunningQuery] = useState(false);
  const [queryResult, setQueryResult] = useState<DatabaseQueryResult | null>(null);
  const [queryError, setQueryError] = useState<string | null>(null);
  const [browseTable, setBrowseTable] = useState<string | null>(null);
  const [browseOffset, setBrowseOffset] = useState(0);

  // Quick Create Table state
  const [createTableOpen, setCreateTableOpen] = useState(false);
  const [tableNameInput, setTableNameInput] = useState('');
  const [creatingTable, setCreatingTable] = useState(false);
  const [tableColumns, setTableColumns] = useState<TableColumnDraft[]>([
    { id: 'col-1', name: 'id', type: 'INTEGER', pk: true, notnull: true },
    { id: 'col-2', name: 'name', type: 'TEXT', pk: false, notnull: true },
  ]);

  const fetchDatabases = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const res = await apiFetch<{
          databases: ServerDatabaseWithSize[];
          maxDatabases?: number;
        }>(`/api/servers/${encodeURIComponent(serverId)}/databases`);
        const list = res.databases || [];
        setDatabases(list);
        if (typeof res.maxDatabases === 'number') {
          setMaxDatabases(res.maxDatabases);
        }
        setSelectedDbId((prev) => {
          if (prev && list.some((d) => d.id === prev)) return prev;
          return list[0]?.id ?? null;
        });
      } catch (err) {
        if (!silent) {
          void showErrorToast(
            'Gagal Memuat Database',
            err instanceof Error ? err.message : 'Tidak dapat memuat daftar database.'
          );
        }
      } finally {
        setLoading(false);
      }
    },
    [serverId]
  );

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await apiFetch<{
          databases: ServerDatabaseWithSize[];
          maxDatabases?: number;
        }>(`/api/servers/${encodeURIComponent(serverId)}/databases`);
        if (!active) return;
        const list = res.databases || [];
        setDatabases(list);
        if (typeof res.maxDatabases === 'number') {
          setMaxDatabases(res.maxDatabases);
        }
        setSelectedDbId((prev) => {
          if (prev && list.some((d) => d.id === prev)) return prev;
          return list[0]?.id ?? null;
        });
      } catch (err) {
        if (active) {
          void showErrorToast(
            'Gagal Memuat Database',
            err instanceof Error ? err.message : 'Tidak dapat memuat daftar database.'
          );
        }
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [serverId]);

  useEffect(() => {
    if (databasesVersion <= 0) return;
    const timer = setTimeout(() => {
      void fetchDatabases(true);
    }, 60);
    return () => clearTimeout(timer);
  }, [databasesVersion, fetchDatabases]);

  const inspectDatabase = useCallback(
    async (databaseId: string) => {
      setLoadingInspect(true);
      try {
        const res = await apiFetch<{
          database: ServerDatabase;
          sizeBytes: number;
          tables: DatabaseTableInfo[];
        }>(
          `/api/servers/${encodeURIComponent(serverId)}/databases?mode=inspect&databaseId=${encodeURIComponent(
            databaseId
          )}`
        );
        setTables(res.tables || []);
        setDatabases((prev) =>
          prev.map((d) => (d.id === databaseId ? { ...d, sizeBytes: res.sizeBytes } : d))
        );
      } catch (err) {
        void showErrorToast(
          'Gagal Inspeksi Schema',
          err instanceof Error ? err.message : 'Tidak dapat membaca skema database.'
        );
      } finally {
        setLoadingInspect(false);
      }
    },
    [serverId]
  );

  useEffect(() => {
    if (!selectedDbId) return;
    let active = true;
    (async () => {
      try {
        const res = await apiFetch<{
          database: ServerDatabase;
          sizeBytes: number;
          tables: DatabaseTableInfo[];
        }>(
          `/api/servers/${encodeURIComponent(serverId)}/databases?mode=inspect&databaseId=${encodeURIComponent(
            selectedDbId
          )}`
        );
        if (!active) return;
        setTables(res.tables || []);
        setDatabases((prev) =>
          prev.map((d) => (d.id === selectedDbId ? { ...d, sizeBytes: res.sizeBytes } : d))
        );
      } catch (err) {
        if (active) {
          void showErrorToast(
            'Gagal Inspeksi Schema',
            err instanceof Error ? err.message : 'Tidak dapat membaca skema database.'
          );
        }
      } finally {
        if (active) setLoadingInspect(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [selectedDbId, serverId]);

  const selectedDb = useMemo(
    () => databases.find((d) => d.id === selectedDbId) || null,
    [databases, selectedDbId]
  );

  const totalStorageBytes = useMemo(
    () => databases.reduce((acc, db) => acc + (db.sizeBytes || 0), 0),
    [databases]
  );

  function copyValue(key: string, value: string, label: string) {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      void navigator.clipboard.writeText(value);
      setCopiedKey(key);
      void showSuccessToast(`${label} disalin`);
      setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1600);
    }
  }

  async function handleCreateDatabase(e: React.FormEvent) {
    e.preventDefault();
    if (isSuspended) return;
    setCreating(true);
    try {
      const res = await apiFetch<{ database: ServerDatabaseWithSize }>(
        `/api/servers/${encodeURIComponent(serverId)}/databases`,
        {
          method: 'POST',
          body: wrapTransportBody({
            action: 'create',
            name: newName,
          }),
        }
      );
      setNewName('');
      setDatabases((prev) => [res.database, ...prev]);
      setSelectedDbId(res.database.id);
      void showSuccessToast('Database dibuat', res.database.name);
    } catch (err) {
      await showErrorAlert(
        'Gagal Membuat Database',
        err instanceof Error ? err.message : 'Nama database tidak valid atau batas kuota tercapai.'
      );
    } finally {
      setCreating(false);
    }
  }

  async function handleRotatePassword(db: ServerDatabaseWithSize) {
    if (isSuspended) return;
    const confirmed = await showConfirmDialog({
      title: `Rotasi password "${db.name}"?`,
      text: 'Password koneksi lama akan langsung diganti dengan token acak baru.',
      confirmText: 'Ya, Rotasi Password',
      cancelText: 'Batal',
    });
    if (!confirmed) return;

    setBusyDbId(db.id);
    try {
      const res = await apiFetch<{ database: ServerDatabaseWithSize }>(
        `/api/servers/${encodeURIComponent(serverId)}/databases`,
        {
          method: 'POST',
          body: wrapTransportBody({
            action: 'rotate_password',
            databaseId: db.id,
          }),
        }
      );
      setDatabases((prev) => prev.map((d) => (d.id === db.id ? res.database : d)));
      setRevealedIds((prev) => ({ ...prev, [db.id]: true }));
      void showSuccessToast('Password dirotasi', db.name);
    } catch (err) {
      await showErrorAlert(
        'Gagal Rotasi Password',
        err instanceof Error ? err.message : 'Gagal memperbarui password.'
      );
    } finally {
      setBusyDbId(null);
    }
  }

  async function handleDeleteDatabase(db: ServerDatabaseWithSize) {
    if (isSuspended) return;
    const confirmed = await showConfirmDialog({
      title: `Hapus database "${db.name}"?`,
      text: 'Seluruh tabel, data, dan file SQLite database ini akan dihapus permanen.',
      confirmText: 'Ya, Hapus Permanen',
      cancelText: 'Batal',
      destructive: true,
    });
    if (!confirmed) return;

    setBusyDbId(db.id);
    try {
      await apiFetch(
        `/api/servers/${encodeURIComponent(serverId)}/databases`,
        {
          method: 'POST',
          body: wrapTransportBody({
            action: 'delete',
            databaseId: db.id,
          }),
        }
      );
      setDatabases((prev) => {
        const next = prev.filter((item) => item.id !== db.id);
        if (selectedDbId === db.id) {
          setSelectedDbId(next[0]?.id ?? null);
          setTables([]);
          setQueryResult(null);
          setQueryError(null);
        }
        return next;
      });
      void showSuccessToast('Database dihapus', db.name);
    } catch (err) {
      await showErrorAlert(
        'Gagal Menghapus Database',
        err instanceof Error ? err.message : 'Gagal menghapus database.'
      );
    } finally {
      setBusyDbId(null);
    }
  }

  async function handleExportDatabase(db: ServerDatabaseWithSize, format: 'sql' | 'json' | 'sqlite') {
    const key = `${db.id}:${format}`;
    setExportingKey(key);
    try {
      const res = await fetch(
        `/api/servers/${encodeURIComponent(serverId)}/databases?mode=export&databaseId=${encodeURIComponent(
          db.id
        )}&format=${format}`,
        {
          headers: buildAuthHeaders(),
        }
      );
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error((data as { error?: string }).error || 'Gagal mengekspor database.');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${db.name}.${format}`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      void showSuccessToast('Ekspor selesai', `${db.name}.${format}`);
    } catch (err) {
      void showErrorToast(
        'Ekspor Gagal',
        err instanceof Error ? err.message : 'Tidak dapat mengunduh dump database.'
      );
    } finally {
      setExportingKey(null);
    }
  }

  async function executeQuery(sqlOverride?: string, preserveBrowse = false) {
    if (!selectedDbId || isSuspended) return;
    const sqlToRun = (sqlOverride ?? sqlInput).trim();
    if (!sqlToRun) return;
    if (!preserveBrowse) {
      setBrowseTable(null);
      setBrowseOffset(0);
    }

    setRunningQuery(true);
    setQueryError(null);
    try {
      const res = await apiFetch<{
        result: DatabaseQueryResult;
        sizeBytes: number;
      }>(`/api/servers/${encodeURIComponent(serverId)}/databases`, {
        method: 'POST',
        body: wrapTransportBody({
          action: 'query',
          databaseId: selectedDbId,
          sql: sqlToRun,
        }),
      });
      setQueryResult(res.result);
      setDatabases((prev) =>
        prev.map((d) => (d.id === selectedDbId ? { ...d, sizeBytes: res.sizeBytes } : d))
      );
      const effectiveSql = stripLeadingSqlComments(sqlToRun);
      // Refresh schema whenever DDL/DML may have changed tables
      if (!/^(SELECT|PRAGMA|EXPLAIN)\b/i.test(effectiveSql)) {
        void inspectDatabase(selectedDbId);
      }
    } catch (err) {
      setQueryResult(null);
      setQueryError(err instanceof Error ? err.message : 'Gagal menjalankan query SQL.');
    } finally {
      setRunningQuery(false);
    }
  }

  async function browseTablePage(tableName: string, offset: number) {
    if (!selectedDbId || isSuspended) return;
    const safeOffset = Math.max(0, offset);
    const q = `SELECT * FROM "${tableName.replace(/"/g, '""')}" LIMIT 50 OFFSET ${safeOffset};`;
    setBrowseTable(tableName);
    setBrowseOffset(safeOffset);
    setSqlInput(q);
    await executeQuery(q, true);
  }

  async function handleQuickCreateTable(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedDbId || isSuspended) return;
    const cleanTable = tableNameInput.trim();
    if (!/^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/.test(cleanTable)) {
      await showErrorAlert(
        'Nama Tabel Tidak Valid',
        'Gunakan huruf, angka, dan underscore (diawali huruf atau underscore, maks 63 karakter).'
      );
      return;
    }
    const validCols = tableColumns.filter((c) => c.name.trim() !== '');
    if (validCols.length === 0) {
      await showErrorAlert('Kolom Wajib', 'Tambahkan minimal 1 kolom untuk membuat tabel.');
      return;
    }
    for (const col of validCols) {
      if (!/^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/.test(col.name.trim())) {
        await showErrorAlert(
          'Nama Kolom Tidak Valid',
          `Nama kolom "${col.name}" hanya boleh berisi huruf, angka, atau underscore.`
        );
        return;
      }
    }

    const columnDefs = validCols.map((col) => {
      const cname = `"${col.name.trim()}"`;
      const parts = [cname, col.type];
      if (col.pk) {
        parts.push('PRIMARY KEY');
        if (col.type === 'INTEGER') parts.push('AUTOINCREMENT');
      } else if (col.notnull) {
        parts.push('NOT NULL');
      }
      return `  ${parts.join(' ')}`;
    });

    const ddl = `CREATE TABLE IF NOT EXISTS "${cleanTable}" (\n${columnDefs.join(',\n')}\n);`;
    setCreatingTable(true);
    try {
      setSqlInput(ddl);
      await executeQuery(ddl, false);
      setCreateTableOpen(false);
      setTableNameInput('');
      setTableColumns([
        { id: 'col-1', name: 'id', type: 'INTEGER', pk: true, notnull: true },
        { id: 'col-2', name: 'name', type: 'TEXT', pk: false, notnull: true },
      ]);
      void showSuccessToast('Tabel dibuat', cleanTable);
    } finally {
      setCreatingTable(false);
    }
  }

  return (
    <div className="space-y-5 max-w-5xl mx-auto pb-12">
      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3">
        <div className="bg-zinc-50 dark:bg-zinc-900/55 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3.5 py-3 min-w-0">
          <div className="text-[11px] text-zinc-500 flex items-center gap-1.5">
            <Database className="w-3.5 h-3.5 text-cyan-500 shrink-0" />
            <span className="truncate">Database Aktif</span>
          </div>
          <div className="text-lg font-bold font-mono tabular-nums mt-0.5 text-zinc-900 dark:text-zinc-100">
            {loading ? '—' : `${databases.length} / ${maxDatabases}`}
          </div>
          <div className="text-[11px] text-zinc-500 truncate">Kuota per instance</div>
        </div>

        <div className="bg-zinc-50 dark:bg-zinc-900/55 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3.5 py-3 min-w-0">
          <div className="text-[11px] text-zinc-500 flex items-center gap-1.5">
            <Terminal className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
            <span className="truncate">Database Engine</span>
          </div>
          <div className="text-lg font-bold font-mono mt-0.5 text-zinc-900 dark:text-zinc-100">
            SQLite 3
          </div>
          <div className="text-[11px] text-zinc-500 truncate">Terisolasi di workspace</div>
        </div>

        <div className="bg-zinc-50 dark:bg-zinc-900/55 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3.5 py-3 min-w-0">
          <div className="text-[11px] text-zinc-500 flex items-center gap-1.5">
            <HardDrive className="w-3.5 h-3.5 text-amber-500 shrink-0" />
            <span className="truncate">Total Storage DB</span>
          </div>
          <div className="text-lg font-bold font-mono tabular-nums mt-0.5 text-zinc-900 dark:text-zinc-100">
            {loading ? '—' : formatBytes(totalStorageBytes)}
          </div>
          <div className="text-[11px] text-zinc-500 truncate">Ukuran berkas .sqlite</div>
        </div>

        <div className="bg-zinc-50 dark:bg-zinc-900/55 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3.5 py-3 min-w-0">
          <div className="text-[11px] text-zinc-500 flex items-center gap-1.5">
            <KeyRound className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
            <span className="truncate">Akses Lokal</span>
          </div>
          <div className="text-lg font-bold font-mono tabular-nums mt-0.5 text-zinc-900 dark:text-zinc-100 truncate">
            .cmnty_db/
          </div>
          <div className="text-[11px] text-zinc-500 truncate">Direktori dalam server</div>
        </div>
      </div>

      {isSuspended && (
        <div className="rounded-lg border border-red-500/30 bg-red-500/5 px-3.5 py-2.5 flex items-center gap-2.5 text-xs text-red-700 dark:text-red-300">
          <ShieldAlert className="w-4 h-4 shrink-0" />
          <span>
            Server dalam status <strong>suspended</strong>. Pembuatan database, rotasi password, query tulis, dan penghapusan dikunci sementara.
          </span>
        </div>
      )}

      {/* Create Database Bar */}
      <form
        onSubmit={handleCreateDatabase}
        className="bg-zinc-50 dark:bg-zinc-900/55 border border-zinc-200 dark:border-zinc-800 rounded-lg p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-end justify-between gap-3"
      >
        <div className="flex-1 min-w-0 space-y-1.5">
          <label
            htmlFor="new-db-name"
            className="block text-xs font-semibold text-zinc-900 dark:text-zinc-100"
          >
            Buat Database Baru
          </label>
          <input
            id="new-db-name"
            type="text"
            required
            disabled={isSuspended || creating || databases.length >= maxDatabases}
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="mis. app_data, users_db (huruf kecil, angka, _)"
            pattern="^[a-z][a-z0-9_]{1,31}$"
            className="w-full h-9 px-3 rounded-md bg-white dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-700 text-xs font-mono text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-zinc-500 disabled:opacity-50"
          />
          <p className="text-[11px] text-zinc-500">
            2–32 karakter, diawali huruf kecil (`a–z`), dapat diakses langsung oleh aplikasi via file `.cmnty_db/&lt;nama&gt;.sqlite`.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={loading}
            onClick={() => void fetchDatabases(false)}
            className="h-9 px-3 rounded-md border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Segarkan</span>
          </button>
          <button
            type="submit"
            disabled={isSuspended || creating || !newName.trim() || databases.length >= maxDatabases}
            className="h-9 px-4 rounded-md bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950 hover:opacity-90 disabled:opacity-45 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{creating ? 'Membuat...' : 'Buat Database'}</span>
          </button>
        </div>
      </form>

      {/* Database List */}
      <div className="space-y-3">
        {loading ? (
          <div className="space-y-3">
            {[0, 1].map((i) => (
              <div
                key={i}
                className="border border-zinc-200 dark:border-zinc-800 rounded-lg p-4 space-y-3 bg-white dark:bg-[#0C0C0E]"
              >
                <ShimmerBlock className="h-4 w-48" />
                <ShimmerBlock className="h-10 w-full rounded" />
              </div>
            ))}
          </div>
        ) : databases.length === 0 ? (
          <div className="border border-dashed border-zinc-300 dark:border-zinc-800 rounded-lg py-12 px-4 text-center space-y-2 bg-zinc-50/40 dark:bg-zinc-900/20">
            <Database className="w-6 h-6 text-zinc-400 mx-auto" />
            <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
              Belum ada database terpasang
            </div>
            <p className="text-[11px] text-zinc-500 max-w-md mx-auto">
              Buat database SQLite pertama di atas untuk menyimpan data aplikasi bot, API, atau backend server ini lengkap dengan SQL Explorer.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {databases.map((db) => {
              const isSelected = selectedDbId === db.id;
              const isRevealed = Boolean(revealedIds[db.id]);
              const showSnippet = snippetDbId === db.id;
              const isBusy = busyDbId === db.id;

              const nodeSnippet = `import { DatabaseSync } from 'node:sqlite';\nconst db = new DatabaseSync('.cmnty_db/${db.filename}');\nconst rows = db.prepare('SELECT * FROM _cmnty_meta').all();\nconsole.log(rows);`;
              const pythonSnippet = `import sqlite3\nconn = sqlite3.connect('.cmnty_db/${db.filename}')\nrows = conn.execute('SELECT * FROM _cmnty_meta').fetchall()\nprint(rows)`;

              return (
                <div
                  key={db.id}
                  className={`border rounded-lg transition-colors bg-white dark:bg-[#0C0C0E] overflow-hidden ${
                    isSelected
                      ? 'border-cyan-500/60 dark:border-cyan-500/50'
                      : 'border-zinc-200 dark:border-zinc-800'
                  }`}
                >
                  <div className="p-3.5 sm:p-4 space-y-3">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <Database className="w-3.5 h-3.5 text-cyan-500 shrink-0" />
                          <span className="text-sm font-semibold font-mono text-zinc-900 dark:text-zinc-100 truncate">
                            {db.name}
                          </span>
                          <span className="text-[11px] font-mono text-zinc-500">
                            · {db.filename}
                          </span>
                          <span className="text-[11px] font-mono tabular-nums text-zinc-500">
                            · {formatBytes(db.sizeBytes || 0)}
                          </span>
                        </div>
                        <div className="text-[11px] text-zinc-500 mt-0.5 truncate">
                          Dibuat oleh {db.createdBy} · {formatDate(db.createdAt)} · Path:{' '}
                          <span className="font-mono">.cmnty_db/{db.filename}</span>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => setSelectedDbId(db.id)}
                          className={`h-7 px-2.5 rounded text-xs font-medium inline-flex items-center gap-1 cursor-pointer transition-colors ${
                            isSelected
                              ? 'bg-cyan-600 text-white'
                              : 'border border-zinc-200 dark:border-zinc-800 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-700 dark:text-zinc-200'
                          }`}
                        >
                          <Table2 className="w-3 h-3" />
                          <span>{isSelected ? 'Aktif di Explorer' : 'SQL Explorer'}</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => setSnippetDbId(showSnippet ? null : db.id)}
                          className="h-7 px-2.5 rounded border border-zinc-200 dark:border-zinc-800 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-xs font-medium inline-flex items-center gap-1 cursor-pointer text-zinc-700 dark:text-zinc-200"
                        >
                          <Code2 className="w-3 h-3" />
                          <span>Kode</span>
                        </button>

                        <button
                          type="button"
                          disabled={isSuspended || isBusy}
                          onClick={() => void handleDeleteDatabase(db)}
                          title="Hapus database"
                          aria-label={`Hapus database ${db.name}`}
                          className="w-7 h-7 rounded border border-red-500/30 text-red-600 dark:text-red-400 hover:bg-red-500/10 disabled:opacity-40 flex items-center justify-center cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    </div>

                    {/* Credentials & Export Row */}
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-2 text-xs bg-zinc-50 dark:bg-zinc-900/55 border border-zinc-200/80 dark:border-zinc-800/80 rounded-md p-2.5">
                      <div className="min-w-0">
                        <div className="text-[10px] uppercase tracking-wider text-zinc-500">
                          Endpoint &amp; Port
                        </div>
                        <div className="flex items-center justify-between gap-1.5 mt-0.5">
                          <span className="font-mono text-zinc-900 dark:text-zinc-100 truncate tabular-nums">
                            {db.host}:{db.port}
                          </span>
                          <button
                            type="button"
                            onClick={() => copyValue(`${db.id}:host`, `${db.host}:${db.port}`, 'Host')}
                            className="p-1 text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 cursor-pointer shrink-0"
                            aria-label="Salin host"
                          >
                            {copiedKey === `${db.id}:host` ? (
                              <Check className="w-3 h-3 text-emerald-500" />
                            ) : (
                              <Copy className="w-3 h-3" />
                            )}
                          </button>
                        </div>
                      </div>

                      <div className="min-w-0">
                        <div className="text-[10px] uppercase tracking-wider text-zinc-500">
                          Username
                        </div>
                        <div className="flex items-center justify-between gap-1.5 mt-0.5">
                          <span className="font-mono text-zinc-900 dark:text-zinc-100 truncate">
                            {db.username}
                          </span>
                          <button
                            type="button"
                            onClick={() => copyValue(`${db.id}:user`, db.username, 'Username')}
                            className="p-1 text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 cursor-pointer shrink-0"
                            aria-label="Salin username"
                          >
                            {copiedKey === `${db.id}:user` ? (
                              <Check className="w-3 h-3 text-emerald-500" />
                            ) : (
                              <Copy className="w-3 h-3" />
                            )}
                          </button>
                        </div>
                      </div>

                      <div className="min-w-0">
                        <div className="text-[10px] uppercase tracking-wider text-zinc-500">
                          Password Token
                        </div>
                        <div className="flex items-center justify-between gap-1 mt-0.5">
                          <span className="font-mono text-zinc-900 dark:text-zinc-100 truncate">
                            {isRevealed ? db.password : '••••••••••••••••'}
                          </span>
                          <div className="flex items-center gap-0.5 shrink-0">
                            <button
                              type="button"
                              onClick={() =>
                                setRevealedIds((prev) => ({ ...prev, [db.id]: !isRevealed }))
                              }
                              className="p-1 text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 cursor-pointer"
                              aria-label={isRevealed ? 'Sembunyikan password' : 'Lihat password'}
                            >
                              {isRevealed ? (
                                <EyeOff className="w-3 h-3" />
                              ) : (
                                <Eye className="w-3 h-3" />
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() => copyValue(`${db.id}:pass`, db.password, 'Password')}
                              className="p-1 text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 cursor-pointer"
                              aria-label="Salin password"
                            >
                              {copiedKey === `${db.id}:pass` ? (
                                <Check className="w-3 h-3 text-emerald-500" />
                              ) : (
                                <Copy className="w-3 h-3" />
                              )}
                            </button>
                            <button
                              type="button"
                              disabled={isSuspended || isBusy}
                              onClick={() => void handleRotatePassword(db)}
                              title="Rotasi password baru"
                              aria-label="Rotasi password"
                              className="p-1 text-zinc-400 hover:text-amber-500 disabled:opacity-40 cursor-pointer"
                            >
                              <RotateCw className={`w-3 h-3 ${isBusy ? 'animate-spin' : ''}`} />
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Export bar */}
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                      <span className="text-[11px] text-zinc-500">
                        Unduh dump &amp; cadangan database:
                      </span>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {(['sql', 'json', 'sqlite'] as const).map((fmt) => {
                          const key = `${db.id}:${fmt}`;
                          const exporting = exportingKey === key;
                          return (
                            <button
                              key={fmt}
                              type="button"
                              disabled={Boolean(exportingKey)}
                              onClick={() => void handleExportDatabase(db, fmt)}
                              className="h-7 px-2.5 rounded border border-zinc-200 dark:border-zinc-800 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-[11px] font-mono text-zinc-700 dark:text-zinc-300 inline-flex items-center gap-1 cursor-pointer disabled:opacity-45"
                            >
                              <Download className="w-3 h-3" />
                              <span>{exporting ? '...' : `.${fmt}`}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Code Snippets */}
                    {showSnippet && (
                      <div className="border border-zinc-200 dark:border-zinc-800 rounded-md overflow-hidden bg-zinc-950 text-zinc-100">
                        <div className="px-3 py-1.5 bg-zinc-900 border-b border-zinc-800 flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1">
                            {(['nodejs', 'python'] as const).map((lang) => (
                              <button
                                key={lang}
                                type="button"
                                onClick={() => setSnippetLang(lang)}
                                className={`h-6 px-2 rounded text-[11px] font-mono cursor-pointer ${
                                  snippetLang === lang
                                    ? 'bg-zinc-800 text-white'
                                    : 'text-zinc-400 hover:text-zinc-200'
                                }`}
                              >
                                {lang === 'nodejs' ? 'Node.js (node:sqlite)' : 'Python (sqlite3)'}
                              </button>
                            ))}
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              copyValue(
                                `${db.id}:snippet`,
                                snippetLang === 'nodejs' ? nodeSnippet : pythonSnippet,
                                'Snippet koneksi'
                              )
                            }
                            className="h-6 px-2 rounded bg-zinc-800 hover:bg-zinc-700 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Copy className="w-3 h-3" />
                            <span>Salin</span>
                          </button>
                        </div>
                        <pre className="p-3 text-[11px] font-mono overflow-x-auto leading-relaxed">
                          {snippetLang === 'nodejs' ? nodeSnippet : pythonSnippet}
                        </pre>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Interactive SQL Query Console & Schema Explorer */}
      {selectedDb && (
        <section className="border border-zinc-200 dark:border-zinc-800 rounded-lg overflow-hidden bg-white dark:bg-[#0C0C0E]">
          <div className="px-3.5 sm:px-4 py-2.5 bg-zinc-50 dark:bg-zinc-900/60 border-b border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <FileCode className="w-4 h-4 text-cyan-500 shrink-0" />
              <div className="min-w-0">
                <h2 className="text-xs font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                  SQL Explorer &amp; Query Runner · <span className="font-mono">{selectedDb.name}</span>
                </h2>
              </div>
            </div>
            <button
              type="button"
              disabled={loadingInspect}
              onClick={() => void inspectDatabase(selectedDb.id)}
              className="h-7 px-2.5 rounded border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer disabled:opacity-45"
            >
              <RefreshCw className={`w-3 h-3 ${loadingInspect ? 'animate-spin' : ''}`} />
              <span>Segarkan Skema</span>
            </button>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12">
            {/* Schema Sidebar */}
            <aside className="lg:col-span-4 border-b lg:border-b-0 lg:border-r border-zinc-200 dark:border-zinc-800 p-3.5 space-y-3 bg-zinc-50/40 dark:bg-zinc-900/25">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
                  Daftar Tabel ({tables.length})
                </span>
              </div>

              {loadingInspect ? (
                <div className="space-y-2">
                  <ShimmerBlock className="h-8 w-full rounded" />
                  <ShimmerBlock className="h-8 w-full rounded" />
                </div>
              ) : tables.length === 0 ? (
                <div className="text-[11px] text-zinc-500 py-4 text-center">
                  Belum ada tabel user. Jalankan perintah CREATE TABLE di editor SQL.
                </div>
              ) : (
                <div className="space-y-2 max-h-72 overflow-y-auto pr-0.5">
                  {tables.map((tbl) => (
                    <button
                      key={tbl.name}
                      type="button"
                      disabled={isSuspended}
                      onClick={() => void browseTablePage(tbl.name, 0)}
                      className={`w-full text-left p-2.5 rounded-md border transition-colors cursor-pointer disabled:opacity-50 space-y-1.5 ${
                        browseTable === tbl.name
                          ? 'border-cyan-500/70 bg-cyan-500/5 dark:bg-cyan-950/20'
                          : 'border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 hover:border-cyan-500/60'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-mono font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                          {tbl.name}
                        </span>
                        <span className="text-[10px] font-mono tabular-nums text-zinc-500 shrink-0">
                          {tbl.rowCount} baris
                        </span>
                      </div>
                      <div className="text-[10px] font-mono text-zinc-500 truncate">
                        {tbl.columns
                          .map((c) => `${c.name}${c.pk ? ' [PK]' : ''}`)
                          .join(' · ')}
                      </div>
                    </button>
                  ))}
                </div>
              )}

              <div className="pt-2 border-t border-zinc-200 dark:border-zinc-800 space-y-1.5">
                <div className="text-[10px] uppercase tracking-wider text-zinc-500">
                  Template &amp; Aksi Cepat
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    disabled={isSuspended}
                    onClick={() => setCreateTableOpen(true)}
                    className="h-6 px-2 rounded border border-cyan-500/40 bg-cyan-500/10 text-cyan-700 dark:text-cyan-300 hover:bg-cyan-500/20 text-[11px] font-medium cursor-pointer disabled:opacity-45"
                  >
                    + Buat Tabel
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setSqlInput(
                        `CREATE TABLE IF NOT EXISTS items (\n  id INTEGER PRIMARY KEY AUTOINCREMENT,\n  title TEXT NOT NULL,\n  created_at TEXT DEFAULT CURRENT_TIMESTAMP\n);`
                      )
                    }
                    className="h-6 px-2 rounded border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-[11px] font-mono cursor-pointer"
                  >
                    Template SQL
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setSqlInput("SELECT * FROM _cmnty_meta;")
                    }
                    className="h-6 px-2 rounded border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-[11px] font-mono cursor-pointer"
                  >
                    SELECT _cmnty_meta
                  </button>
                </div>
              </div>
            </aside>

            {/* SQL Editor & Results */}
            <div className="lg:col-span-8 p-3.5 sm:p-4 space-y-3 min-w-0">
              <div className="space-y-2">
                <textarea
                  rows={5}
                  value={sqlInput}
                  disabled={isSuspended}
                  onChange={(e) => setSqlInput(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                      e.preventDefault();
                      void executeQuery();
                    }
                  }}
                  placeholder="Tulis perintah SQL (SELECT, INSERT, UPDATE, CREATE TABLE)..."
                  className="w-full p-3 rounded-md bg-zinc-950 text-zinc-100 border border-zinc-800 font-mono text-xs leading-relaxed focus:outline-none focus:border-cyan-500 disabled:opacity-50 resize-y"
                />

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] text-zinc-500">
                    Maksimal 250 baris hasil per kueri · Pintasan <kbd className="font-mono">Ctrl+Enter</kbd>
                  </span>
                  <button
                    type="button"
                    disabled={isSuspended || runningQuery || !sqlInput.trim()}
                    onClick={() => void executeQuery()}
                    className="h-8 px-3.5 rounded-md bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950 hover:opacity-90 disabled:opacity-45 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5" />
                    <span>{runningQuery ? 'Menjalankan...' : 'Jalankan Query'}</span>
                  </button>
                </div>
              </div>

              {queryError && (
                <div className="rounded-md border border-red-500/30 bg-red-500/5 p-3 text-xs font-mono text-red-600 dark:text-red-400">
                  {queryError}
                </div>
              )}

              {queryResult && (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-zinc-500 tabular-nums">
                    <span>
                      {queryResult.columns.length > 0
                        ? `${queryResult.rows.length} baris ditampilkan${
                            queryResult.truncated ? ' (dibatasi 250)' : ''
                          }`
                        : `Eksekusi selesai · ${queryResult.changes} baris terpengaruh`}
                    </span>
                    <span>{queryResult.durationMs} ms</span>
                  </div>

                  {queryResult.columns.length > 0 && (
                    <div className="border border-zinc-200 dark:border-zinc-800 rounded-md overflow-x-auto max-h-80">
                      <table className="w-full text-left border-collapse text-[11px] font-mono">
                        <thead>
                          <tr className="bg-zinc-50 dark:bg-zinc-900/80 border-b border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-400">
                            {queryResult.columns.map((col) => (
                              <th key={col} className="py-2 px-3 font-semibold whitespace-nowrap">
                                {col}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/70">
                          {queryResult.rows.map((row, rIdx) => (
                            <tr
                              key={rIdx}
                              className="hover:bg-zinc-50/70 dark:hover:bg-zinc-900/40"
                            >
                              {queryResult.columns.map((col) => {
                                const val = row[col];
                                return (
                                  <td
                                    key={col}
                                    className="py-1.5 px-3 whitespace-nowrap max-w-[260px] truncate text-zinc-800 dark:text-zinc-200"
                                    title={val === null ? 'NULL' : String(val)}
                                  >
                                    {val === null ? (
                                      <span className="italic text-zinc-400">NULL</span>
                                    ) : typeof val === 'object' ? (
                                      JSON.stringify(val)
                                    ) : (
                                      String(val)
                                    )}
                                  </td>
                                );
                              })}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {browseTable && (
                    <div className="flex items-center justify-between gap-2 pt-1 text-[11px]">
                      <span className="font-mono text-zinc-500 tabular-nums">
                        Tabel {browseTable} · Baris {browseOffset + 1}–{browseOffset + queryResult.rows.length}
                      </span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={runningQuery || browseOffset === 0}
                          onClick={() => void browseTablePage(browseTable, browseOffset - 50)}
                          className="h-7 px-2.5 rounded border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer"
                        >
                          <ChevronLeft className="w-3 h-3" />
                          <span>Prev 50</span>
                        </button>
                        <button
                          type="button"
                          disabled={runningQuery || queryResult.rows.length < 50}
                          onClick={() => void browseTablePage(browseTable, browseOffset + 50)}
                          className="h-7 px-2.5 rounded border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer"
                        >
                          <span>Next 50</span>
                          <ChevronRight className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      {createTableOpen && selectedDb && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-[2px] p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="quick-create-table-title"
          onClick={(e) => {
            if (e.target === e.currentTarget && !creatingTable) setCreateTableOpen(false);
          }}
        >
          <div className="w-full max-w-lg bg-white dark:bg-[#111113] border border-zinc-200 dark:border-zinc-800 rounded-xl overflow-hidden shadow-2xl">
            <div className="px-4 py-3 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <Table2 className="w-4 h-4 text-cyan-500 shrink-0" />
                <h3 id="quick-create-table-title" className="text-sm font-semibold truncate">
                  Buat Tabel Baru di {selectedDb.name}
                </h3>
              </div>
              <button
                type="button"
                disabled={creatingTable}
                onClick={() => setCreateTableOpen(false)}
                aria-label="Tutup modal buat tabel"
                className="w-7 h-7 rounded flex items-center justify-center text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleQuickCreateTable} className="p-4 space-y-4 max-h-[80vh] overflow-y-auto">
              <div className="space-y-1.5">
                <label htmlFor="quick-table-name" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                  Nama Tabel
                </label>
                <input
                  id="quick-table-name"
                  type="text"
                  required
                  value={tableNameInput}
                  onChange={(e) => setTableNameInput(e.target.value)}
                  placeholder="mis. users, players, orders"
                  className="w-full h-9 px-3 rounded-md bg-white dark:bg-[#09090B] border border-zinc-300 dark:border-zinc-800 text-xs font-mono focus:outline-none focus:border-cyan-500"
                />
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Daftar Kolom
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setTableColumns((prev) => [
                        ...prev,
                        {
                          id: `col-${Date.now()}-${prev.length}`,
                          name: '',
                          type: 'TEXT',
                          pk: false,
                          notnull: false,
                        },
                      ])
                    }
                    className="h-7 px-2.5 rounded border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                    <span>Tambah Kolom</span>
                  </button>
                </div>

                <div className="space-y-2">
                  {tableColumns.map((col, idx) => (
                    <div
                      key={col.id}
                      className="p-2.5 rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50/50 dark:bg-zinc-900/30 grid grid-cols-12 gap-2 items-center"
                    >
                      <input
                        type="text"
                        required
                        aria-label={`Nama kolom ${idx + 1}`}
                        value={col.name}
                        onChange={(e) =>
                          setTableColumns((prev) =>
                            prev.map((c) => (c.id === col.id ? { ...c, name: e.target.value } : c))
                          )
                        }
                        placeholder="nama_kolom"
                        className="col-span-5 h-8 px-2 rounded bg-white dark:bg-[#09090B] border border-zinc-300 dark:border-zinc-700 text-xs font-mono focus:outline-none"
                      />
                      <select
                        aria-label={`Tipe kolom ${idx + 1}`}
                        value={col.type}
                        onChange={(e) =>
                          setTableColumns((prev) =>
                            prev.map((c) =>
                              c.id === col.id
                                ? { ...c, type: e.target.value as TableColumnDraft['type'] }
                                : c
                            )
                          )
                        }
                        className="col-span-3 h-8 px-1.5 rounded bg-white dark:bg-[#09090B] border border-zinc-300 dark:border-zinc-700 text-[11px] font-mono focus:outline-none"
                      >
                        <option value="INTEGER">INTEGER</option>
                        <option value="TEXT">TEXT</option>
                        <option value="REAL">REAL</option>
                        <option value="BLOB">BLOB</option>
                      </select>
                      <label className="col-span-3 flex items-center gap-2 text-[11px] font-mono text-zinc-600 dark:text-zinc-400">
                        <input
                          type="checkbox"
                          checked={col.pk}
                          onChange={(e) =>
                            setTableColumns((prev) =>
                              prev.map((c) =>
                                c.id === col.id ? { ...c, pk: e.target.checked } : c
                              )
                            )
                          }
                          className="w-3.5 h-3.5 accent-cyan-600"
                        />
                        <span>PK</span>
                        <input
                          type="checkbox"
                          checked={col.notnull}
                          disabled={col.pk}
                          onChange={(e) =>
                            setTableColumns((prev) =>
                              prev.map((c) =>
                                c.id === col.id ? { ...c, notnull: e.target.checked } : c
                              )
                            )
                          }
                          className="w-3.5 h-3.5 accent-zinc-700 ml-1"
                        />
                        <span>NN</span>
                      </label>
                      <div className="col-span-1 flex justify-end">
                        <button
                          type="button"
                          disabled={tableColumns.length <= 1}
                          onClick={() =>
                            setTableColumns((prev) => prev.filter((c) => c.id !== col.id))
                          }
                          aria-label="Hapus kolom"
                          className="w-7 h-7 rounded text-zinc-400 hover:text-red-500 hover:bg-red-500/10 disabled:opacity-30 flex items-center justify-center cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="pt-2 flex justify-end gap-2 border-t border-zinc-200 dark:border-zinc-800">
                <button
                  type="button"
                  disabled={creatingTable}
                  onClick={() => setCreateTableOpen(false)}
                  className="h-8 px-3 rounded-md border border-zinc-200 dark:border-zinc-800 text-xs font-medium cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={creatingTable}
                  className="h-8 px-4 rounded-md bg-zinc-950 dark:bg-zinc-100 text-white dark:text-zinc-950 text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{creatingTable ? 'Membuat...' : 'Buat Tabel'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
