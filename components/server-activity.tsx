'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { formatDistanceToNow } from 'date-fns';
import { id as idLocale } from 'date-fns/locale';
import {
  Activity,
  Archive,
  CalendarClock,
  Database,
  FolderOpen,
  KeyRound,
  Power,
  RefreshCw,
  Search,
  Settings,
  Terminal,
  Users,
  X,
} from 'lucide-react';
import { apiFetch } from '@/lib/api';
import { usePanel } from './panel-shell';
import { showErrorToast } from '@/lib/alerts';
import { ShimmerBlock } from './skeletons';
import type { AuditLogCategory, AuditLogEntry } from '@/lib/types';

interface ServerActivityTabProps {
  serverId: string;
}

const CATEGORY_TABS: { id: 'all' | AuditLogCategory; label: string }[] = [
  { id: 'all', label: 'Semua' },
  { id: 'power', label: 'Power' },
  { id: 'files', label: 'Files' },
  { id: 'database', label: 'Database' },
  { id: 'backup', label: 'Backup' },
  { id: 'schedule', label: 'Jadwal' },
  { id: 'subuser', label: 'Kolaborator' },
  { id: 'settings', label: 'Pengaturan' },
  { id: 'console', label: 'Console' },
  { id: 'api', label: 'API' },
];

function getCategoryIcon(cat: AuditLogCategory) {
  switch (cat) {
    case 'power':
      return Power;
    case 'files':
      return FolderOpen;
    case 'database':
      return Database;
    case 'backup':
      return Archive;
    case 'schedule':
      return CalendarClock;
    case 'subuser':
      return Users;
    case 'settings':
      return Settings;
    case 'console':
      return Terminal;
    case 'api':
      return KeyRound;
    default:
      return Activity;
  }
}

function formatTimestamp(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '—';
  try {
    const rel = formatDistanceToNow(new Date(ts), { addSuffix: true, locale: idLocale });
    const exact = new Date(ts).toLocaleString('id-ID', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    return `${exact} · ${rel}`;
  } catch {
    return '—';
  }
}

export default function ServerActivityTab({ serverId }: ServerActivityTabProps) {
  const { domainVersions } = usePanel();
  const activityVersion = domainVersions[`server:${serverId}:activity`] || 0;
  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [category, setCategory] = useState<'all' | AuditLogCategory>('all');
  const [query, setQuery] = useState('');

  const fetchLogs = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const params = new URLSearchParams();
        if (category !== 'all') params.set('category', category);
        if (query.trim()) params.set('q', query.trim());
        const res = await apiFetch<{ logs: AuditLogEntry[] }>(
          `/api/servers/${encodeURIComponent(serverId)}/activity?${params.toString()}`
        );
        setLogs(res.logs || []);
      } catch (err) {
        if (!silent) {
          void showErrorToast(
            'Gagal Memuat Log Aktivitas',
            err instanceof Error ? err.message : 'Tidak dapat memuat audit aktivitas server.'
          );
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [serverId, category, query]
  );

  useEffect(() => {
    const timer = setTimeout(() => {
      void fetchLogs();
    }, 150);
    return () => clearTimeout(timer);
  }, [fetchLogs]);

  useEffect(() => {
    if (activityVersion <= 0) return;
    const timer = setTimeout(() => {
      void fetchLogs(true);
    }, 60);
    return () => clearTimeout(timer);
  }, [activityVersion, fetchLogs]);

  return (
    <div className="space-y-4 max-w-5xl mx-auto pb-12">
      {/* Filter Toolbar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
        <div
          className="flex items-center gap-1 p-1 rounded-md bg-zinc-100 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 overflow-x-auto"
          role="group"
          aria-label="Filter kategori log aktivitas"
        >
          {CATEGORY_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setCategory(tab.id)}
              className={`h-7 px-2.5 rounded text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                category === tab.id
                  ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xs'
                  : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <div className="relative flex-1 sm:w-56">
            <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              aria-label="Cari aktivitas"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Cari aktor, aksi, detail..."
              className="w-full h-9 pl-8 pr-7 rounded-md bg-white dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-800 text-xs text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-cyan-600"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                aria-label="Hapus pencarian"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-700 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => void fetchLogs()}
            disabled={loading}
            className="h-9 px-3 rounded-md border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-xs font-medium text-zinc-700 dark:text-zinc-200 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Activity Table */}
      <div className="border border-zinc-200 dark:border-zinc-800 rounded-lg overflow-hidden bg-white dark:bg-[#0C0C0E]">
        <div className="px-4 py-2.5 bg-zinc-50 dark:bg-zinc-900/60 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between text-xs font-semibold text-zinc-800 dark:text-zinc-200">
          <span>Jejak Audit Server ({logs.length})</span>
          <span className="text-[11px] font-normal text-zinc-500">
            Menampilkan hingga 200 kejadian terbaru
          </span>
        </div>

        {loading ? (
          <div className="p-4 space-y-3">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="flex items-center justify-between gap-3 py-1.5">
                <div className="space-y-1.5 flex-1">
                  <ShimmerBlock className="h-3.5 w-64 max-w-full" />
                  <ShimmerBlock className="h-3 w-44" />
                </div>
                <ShimmerBlock className="h-3 w-28" />
              </div>
            ))}
          </div>
        ) : logs.length === 0 ? (
          <div className="py-14 px-4 text-center space-y-2">
            <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
              Belum ada catatan aktivitas
            </div>
            <p className="text-xs text-zinc-500 max-w-md mx-auto">
              Semua perubahan konfigurasi, aksi power, operasi file, backup, jadwal, dan manajemen akses akan terekam otomatis di sini.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-zinc-100 dark:divide-zinc-800/70">
            {logs.map((entry) => {
              const Icon = getCategoryIcon(entry.category);
              return (
                <div
                  key={entry.id}
                  className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 hover:bg-zinc-50/70 dark:hover:bg-zinc-900/35 transition-colors"
                >
                  <div className="flex items-start gap-2.5 min-w-0">
                    <Icon className="w-3.5 h-3.5 text-zinc-400 shrink-0 mt-0.5" />
                    <div className="min-w-0 space-y-0.5">
                      <div className="text-xs font-medium text-zinc-900 dark:text-zinc-100 break-words">
                        {entry.detail}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-zinc-500">
                        <span>{entry.actorName}</span>
                        <span>·</span>
                        <span className="font-mono">{entry.actorEmail}</span>
                        <span>·</span>
                        <span className="font-mono text-zinc-400">{entry.action}</span>
                        <span>·</span>
                        <span className="font-mono text-zinc-400">IP {entry.ip}</span>
                      </div>
                    </div>
                  </div>

                  <div className="text-[11px] font-mono text-zinc-500 whitespace-nowrap shrink-0 sm:text-right pl-6 sm:pl-0 tabular-nums">
                    {formatTimestamp(entry.timestamp)}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
