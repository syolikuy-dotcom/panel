'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { formatDistanceToNow } from 'date-fns';
import { id as idLocale } from 'date-fns/locale';
import {
  Activity,
  CalendarClock,
  FolderOpen,
  MessageSquare,
  Power,
  RefreshCw,
  Search,
  Settings,
  Terminal,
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
  { id: 'schedule', label: 'Jadwal' },
  { id: 'settings', label: 'Pengaturan' },
  { id: 'console', label: 'Console' },
];

function getCategoryIcon(cat: AuditLogCategory) {
  switch (cat) {
    case 'power':
      return Power;
    case 'files':
      return FolderOpen;
    case 'schedule':
      return CalendarClock;
    case 'settings':
      return Settings;
    case 'console':
      return Terminal;
    case 'chat':
      return MessageSquare;
    default:
      return Activity;
  }
}

function getCategoryTileBg(cat: AuditLogCategory): string {
  switch (cat) {
    case 'power':
      return 'bg-[rgb(var(--acc))] text-[var(--me-t)]';
    case 'files':
      return 'bg-[var(--yellow)] text-[#241a00]';
    case 'schedule':
      return 'bg-[var(--sky)] text-[#0b2438]';
    case 'chat':
      return 'bg-[var(--pink)] text-[#360c20]';
    default:
      return 'bg-[var(--card2)] text-[var(--text)]';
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
    <div className="space-y-4 pb-12">
      {/* Filter Toolbar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div
          className="flex items-center gap-2 overflow-x-auto zh-no-scrollbar pb-1"
          role="group"
          aria-label="Filter kategori log aktivitas"
        >
          {CATEGORY_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setCategory(tab.id)}
              className={`zh-chip ${category === tab.id ? 'on' : ''}`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2 min-w-0 shrink-0">
          <div className="zh-search !h-10 flex-1 min-w-0 sm:w-56">
            <Search className="w-3.5 h-3.5 text-[var(--dim)] shrink-0" />
            <input
              type="text"
              aria-label="Cari aktivitas"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Cari aktor, aksi, detail..."
              className="!text-xs"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                aria-label="Hapus pencarian"
                className="text-[var(--dim)] hover:text-[var(--text)] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => void fetchLogs()}
            disabled={loading}
            className="zh-btn sec sm"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Activity Table */}
      <div className="zh-card overflow-hidden">
        <div className="px-4 py-3 bg-[var(--card2)] border-b-[2.5px] border-[var(--ink)] flex flex-wrap items-center justify-between gap-2 text-xs font-bold text-[var(--text)]">
          <span>Jejak Audit Server ({logs.length})</span>
          <span className="text-[11px] font-normal text-[var(--dim)]">
            Menampilkan hingga 200 kejadian terbaru
          </span>
        </div>

        {loading ? (
          <div className="p-4 space-y-3">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="flex items-center justify-between gap-3 py-1.5">
                <div className="space-y-1.5 flex-1">
                  <ShimmerBlock className="h-3.5 w-64 max-w-full rounded" />
                  <ShimmerBlock className="h-3 w-44 rounded" />
                </div>
                <ShimmerBlock className="h-3 w-28 rounded" />
              </div>
            ))}
          </div>
        ) : logs.length === 0 ? (
          <div className="py-14 px-4 text-center space-y-2">
            <div className="text-[14px] font-bold text-[var(--text)]">
              Belum ada catatan aktivitas
            </div>
            <p className="text-xs text-[var(--dim)] max-w-md mx-auto">
              Semua perubahan konfigurasi, aksi power, operasi file, jadwal, dan perintah console akan terekam otomatis di sini.
            </p>
          </div>
        ) : (
          <div className="divide-y-[2px] divide-[rgb(var(--wpc)/0.1)]">
            {logs.map((entry) => {
              const Icon = getCategoryIcon(entry.category);
              return (
                <div
                  key={entry.id}
                  className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 hover:bg-[var(--card2)]/60 transition-colors"
                >
                  <div className="flex items-start gap-3 min-w-0">
                    <span className={`zh-qi !w-8 !h-8 !rounded-[10px] ${getCategoryTileBg(entry.category)}`}>
                      <Icon className="w-3.5 h-3.5" />
                    </span>
                    <div className="min-w-0 space-y-0.5">
                      <div className="text-[13px] font-bold text-[var(--text)] break-words">
                        {entry.detail}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[var(--dim)]">
                        <span className="font-bold text-[var(--text)]">{entry.actorName}</span>
                        <span>·</span>
                        <span className="font-mono">{entry.actorEmail}</span>
                        <span>·</span>
                        <span className="font-mono">{entry.action}</span>
                        <span>·</span>
                        <span className="font-mono">IP {entry.ip}</span>
                      </div>
                    </div>
                  </div>

                  <div className="text-[11px] font-mono text-[var(--dim)] whitespace-nowrap shrink-0 sm:text-right pl-11 sm:pl-0 tabular-nums">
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
