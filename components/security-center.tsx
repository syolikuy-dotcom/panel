'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { formatDistanceToNow } from 'date-fns';
import { id as idLocale } from 'date-fns/locale';
import {
  Check,
  CheckSquare,
  Code2,
  Copy,
  KeyRound,
  LogOut,
  Plus,
  RefreshCw,
  ShieldCheck,
  Square,
  Terminal,
  Trash2,
  UserCog,
} from 'lucide-react';
import { apiFetch, setAuthToken } from '@/lib/api';
import { API_KEY_SCOPES } from '@/lib/permissions';
import { wrapTransportBody } from '@/lib/transport';
import { usePanel } from './panel-shell';
import {
  showConfirmDialog,
  showErrorAlert,
  showErrorToast,
  showSuccessToast,
} from '@/lib/alerts';
import { ShimmerBlock } from './skeletons';
import type { ApiKeyScope, ApiKeySummary, AuditLogEntry, PublicUser } from '@/lib/types';

interface SecurityDataResponse {
  user: PublicUser;
  tokenVersion: number;
  apiKeys: ApiKeySummary[];
  logs: AuditLogEntry[];
}

function formatRel(iso: string | null | undefined): string {
  if (!iso) return 'Belum tercatat';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '—';
  try {
    return formatDistanceToNow(new Date(ts), { addSuffix: true, locale: idLocale });
  } catch {
    return '—';
  }
}

export default function SecurityCenterView() {
  const { user, openProfileModal, domainVersions } = usePanel();
  const securityVersion =
    (domainVersions['global:api_keys'] || 0) + (domainVersions['global:logs'] || 0);
  const [data, setData] = useState<SecurityDataResponse | null>(null);
  const [loading, setLoading] = useState(true);

  const [keyName, setKeyName] = useState('');
  const [scopes, setScopes] = useState<ApiKeyScope[]>(['servers:read']);
  const [creatingKey, setCreatingKey] = useState(false);
  const [revealedKey, setRevealedKey] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);
  const [revokingSessions, setRevokingSessions] = useState(false);
  const [busyKeyId, setBusyKeyId] = useState<string | null>(null);
  const [docLang, setDocLang] = useState<'curl' | 'nodejs' | 'python'>('curl');
  const [copiedSnippet, setCopiedSnippet] = useState(false);

  const loadSecurity = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await apiFetch<SecurityDataResponse>('/api/security');
      setData(res);
    } catch (err) {
      if (!silent) {
        void showErrorToast(
          'Gagal Memuat Pusat Keamanan',
          err instanceof Error ? err.message : 'Tidak dapat memuat pengaturan keamanan akun.'
        );
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await apiFetch<SecurityDataResponse>('/api/security');
        if (active) setData(res);
      } catch (err) {
        if (active) {
          void showErrorToast(
            'Gagal Memuat Pusat Keamanan',
            err instanceof Error ? err.message : 'Tidak dapat memuat pengaturan keamanan akun.'
          );
        }
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (securityVersion <= 0) return;
    const timer = setTimeout(() => {
      void loadSecurity(true);
    }, 60);
    return () => clearTimeout(timer);
  }, [securityVersion, loadSecurity]);

  function toggleScope(scope: ApiKeyScope) {
    setScopes((prev) =>
      prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope]
    );
  }

  async function handleCreateApiKey(e: React.FormEvent) {
    e.preventDefault();
    if (keyName.trim().length < 2) {
      await showErrorAlert('Nama Key Wajib', 'Masukkan label API key minimal 2 karakter.');
      return;
    }
    if (scopes.length === 0) {
      await showErrorAlert('Pilih Scope', 'Pilih minimal satu scope izin API key.');
      return;
    }

    setCreatingKey(true);
    try {
      const res = await apiFetch<{ apiKey: ApiKeySummary; rawKey: string }>('/api/security', {
        method: 'POST',
        body: wrapTransportBody({
          action: 'create_api_key',
          name: keyName.trim(),
          scopes,
        }),
      });
      setRevealedKey(res.rawKey);
      setCopiedKey(false);
      setKeyName('');
      setData((prev) =>
        prev ? { ...prev, apiKeys: [res.apiKey, ...prev.apiKeys] } : prev
      );
      void showSuccessToast('API Key dibuat', 'Salin secret key sekarang sebelum ditutup.');
    } catch (err) {
      await showErrorAlert(
        'Gagal Membuat API Key',
        err instanceof Error ? err.message : 'Gagal membuat API key.'
      );
    } finally {
      setCreatingKey(false);
    }
  }

  async function handleRevokeApiKey(key: ApiKeySummary) {
    const confirmed = await showConfirmDialog({
      title: `Cabut API key "${key.name}"?`,
      text: `Skrip atau integrasi yang memakai key ${key.prefix}... akan langsung kehilangan akses.`,
      confirmText: 'Ya, Cabut Key',
      cancelText: 'Batal',
      destructive: true,
    });
    if (!confirmed) return;

    setBusyKeyId(key.id);
    try {
      await apiFetch('/api/security', {
        method: 'POST',
        body: wrapTransportBody({ action: 'revoke_api_key', keyId: key.id }),
      });
      setData((prev) =>
        prev
          ? { ...prev, apiKeys: prev.apiKeys.filter((item) => item.id !== key.id) }
          : prev
      );
      void showSuccessToast('API Key dicabut', key.name);
    } catch (err) {
      void showErrorToast(
        'Gagal Mencabut API Key',
        err instanceof Error ? err.message : 'Terjadi kesalahan.'
      );
    } finally {
      setBusyKeyId(null);
    }
  }

  async function handleRevokeAllSessions() {
    const confirmed = await showConfirmDialog({
      title: 'Cabut seluruh sesi di perangkat lain?',
      text: 'Versi token keamanan akan dinaikkan sehingga semua sesi browser/perangkat lain otomatis keluar. Perangkat ini tetap terautentikasi.',
      confirmText: 'Ya, Cabut Sesi Lain',
      cancelText: 'Batal',
      destructive: true,
    });
    if (!confirmed) return;

    setRevokingSessions(true);
    try {
      const res = await apiFetch<{ ok: boolean; token: string; tokenVersion: number }>(
        '/api/security',
        {
          method: 'POST',
          body: wrapTransportBody({ action: 'revoke_sessions' }),
        }
      );
      if (res.token) {
        setAuthToken(res.token);
      }
      setData((prev) => (prev ? { ...prev, tokenVersion: res.tokenVersion } : prev));
      void showSuccessToast(
        'Semua sesi lain dicabut',
        `Versi sesi diperbarui ke v${res.tokenVersion}`
      );
      void loadSecurity();
    } catch (err) {
      await showErrorAlert(
        'Gagal Mencabut Sesi',
        err instanceof Error ? err.message : 'Gagal memperbarui versi token.'
      );
    } finally {
      setRevokingSessions(false);
    }
  }

  async function copyRevealedKey() {
    if (!revealedKey) return;
    try {
      await navigator.clipboard.writeText(revealedKey);
      setCopiedKey(true);
      void showSuccessToast('API Key disalin ke clipboard');
    } catch {
      void showErrorToast('Gagal menyalin', 'Salin teks secara manual.');
    }
  }

  return (
    <div className="space-y-6 pb-12 max-w-5xl">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 pb-4 border-b border-zinc-200 dark:border-zinc-800">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-zinc-900 dark:text-zinc-100">
            Keamanan Akun &amp; PLTC Client API
          </h1>
          <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
            Kelola token PLTC Client API (<code className="font-mono">pltc_...</code>), validasi token sesi perangkat, dan audit riwayat akun Anda.
          </p>
        </div>

        <button
          type="button"
          onClick={openProfileModal}
          className="h-9 px-3.5 rounded-md border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-xs font-medium text-zinc-800 dark:text-zinc-200 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
        >
          <UserCog className="w-3.5 h-3.5" />
          <span>Ubah Nama / Password</span>
        </button>
      </div>

      {/* Security Posture Summary */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="bg-zinc-50 dark:bg-zinc-900/55 border border-zinc-200 dark:border-zinc-800 rounded-lg px-4 py-3.5">
          <div className="text-[11px] font-medium text-zinc-500">Versi Token Sesi</div>
          <div className="text-lg font-bold font-mono tabular-nums text-zinc-900 dark:text-zinc-100 mt-0.5">
            v{data?.tokenVersion ?? user.tokenVersion ?? 1}
          </div>
          <div className="text-[11px] text-zinc-500 mt-0.5">
            HMAC-SHA256 HttpOnly · {user.role === 'admin' ? 'Administrator' : 'User Standar'}
          </div>
        </div>

        <div className="bg-zinc-50 dark:bg-zinc-900/55 border border-zinc-200 dark:border-zinc-800 rounded-lg px-4 py-3.5">
          <div className="text-[11px] font-medium text-zinc-500">PLTC Client API Keys</div>
          <div className="text-lg font-bold font-mono tabular-nums text-cyan-600 dark:text-cyan-400 mt-0.5">
            {data ? data.apiKeys.length : '—'}
          </div>
          <div className="text-[11px] text-zinc-500 mt-0.5">
            Token <code className="font-mono">pltc_</code> ter-hash SHA-256 dengan scope granular
          </div>
        </div>

        <div className="bg-zinc-50 dark:bg-zinc-900/55 border border-zinc-200 dark:border-zinc-800 rounded-lg px-4 py-3.5">
          <div className="text-[11px] font-medium text-zinc-500">Aktivitas Masuk Terakhir</div>
          <div className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 mt-1 truncate">
            {formatRel(data?.user?.lastLoginAt ?? user.lastLoginAt)}
          </div>
          <div className="text-[11px] font-mono text-zinc-500 mt-0.5 truncate">
            {user.email}
          </div>
        </div>
      </div>

      {/* Session Revocation */}
      <div className="bg-zinc-50 dark:bg-zinc-900/45 border border-zinc-200 dark:border-zinc-800 rounded-lg p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2 text-xs font-semibold text-zinc-900 dark:text-zinc-100">
            <ShieldCheck className="w-4 h-4 text-emerald-500 shrink-0" />
            <span>Kontrol Sesi Multi-Perangkat</span>
          </div>
          <p className="text-xs text-zinc-500 max-w-2xl">
            Jika Anda merasa akun sempat terbuka di perangkat publik atau mencurigai akses tidak sah, cabut seluruh token sesi lain secara instan.
          </p>
        </div>
        <button
          type="button"
          disabled={revokingSessions}
          onClick={() => void handleRevokeAllSessions()}
          className="h-9 px-3.5 rounded-md border border-red-500/35 bg-red-500/5 hover:bg-red-500/15 text-red-600 dark:text-red-400 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50"
        >
          <LogOut className="w-3.5 h-3.5" />
          <span>{revokingSessions ? 'Memproses...' : 'Cabut Semua Sesi Lain'}</span>
        </button>
      </div>

      {/* One-time Revealed API Key */}
      {revealedKey && (
        <div className="bg-emerald-500/10 border border-emerald-500/35 rounded-lg p-4 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-emerald-700 dark:text-emerald-300">
              API Key Baru Siap Digunakan (Hanya Ditampilkan Sekali)
            </span>
            <button
              type="button"
              onClick={() => setRevealedKey(null)}
              className="text-[11px] text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 cursor-pointer"
            >
              Tutup
            </button>
          </div>
          <div className="flex items-center gap-2">
            <code className="flex-1 px-3 py-2 rounded bg-white dark:bg-[#09090B] border border-emerald-500/30 font-mono text-xs text-zinc-900 dark:text-zinc-100 break-all">
              {revealedKey}
            </code>
            <button
              type="button"
              onClick={() => void copyRevealedKey()}
              className="h-9 px-3 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer shrink-0"
            >
              {copiedKey ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedKey ? 'Disalin' : 'Salin'}</span>
            </button>
          </div>
          <p className="text-[11px] text-emerald-800/80 dark:text-emerald-300/80">
            Gunakan di header HTTP <code className="font-mono">Authorization: Bearer &lt;PLTC_KEY&gt;</code> pada endpoint <code className="font-mono">/api/client/servers</code> atau <code className="font-mono">/api/servers/*</code>.
          </p>
        </div>
      )}

      {/* Create API Key Form */}
      <form
        onSubmit={handleCreateApiKey}
        className="bg-zinc-50 dark:bg-zinc-900/45 border border-zinc-200 dark:border-zinc-800 rounded-lg p-4 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-zinc-200 dark:border-zinc-800">
          <div className="flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-cyan-500 shrink-0" />
            <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-800 dark:text-zinc-200">
              Buat PLTC Client API Key (pltc_)
            </h2>
          </div>
          <span className="text-[11px] font-mono text-zinc-500">
            Prefix standar: pltc_
          </span>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
          <input
            type="text"
            required
            minLength={2}
            maxLength={50}
            aria-label="Label API key"
            value={keyName}
            onChange={(e) => setKeyName(e.target.value)}
            placeholder="Contoh: CI/CD Deploy Key atau Skrip Backup"
            className="flex-1 h-9 px-3 rounded-md bg-white dark:bg-[#09090B] border border-zinc-300 dark:border-zinc-700 text-xs text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-cyan-600"
          />
          <button
            type="submit"
            disabled={creatingKey || scopes.length === 0}
            className="h-9 px-4 rounded-md bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950 hover:opacity-90 disabled:opacity-45 text-xs font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{creatingKey ? 'Membuat...' : 'Generate API Key'}</span>
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {API_KEY_SCOPES.map((sc) => {
            const active = scopes.includes(sc.id);
            return (
              <button
                key={sc.id}
                type="button"
                onClick={() => toggleScope(sc.id)}
                className="text-left flex items-start gap-2.5 p-2.5 rounded-md bg-white dark:bg-[#09090B] border border-zinc-200 dark:border-zinc-800 hover:border-zinc-400 dark:hover:border-zinc-600 cursor-pointer transition-colors"
              >
                {active ? (
                  <CheckSquare className="w-3.5 h-3.5 text-cyan-600 dark:text-cyan-400 shrink-0 mt-0.5" />
                ) : (
                  <Square className="w-3.5 h-3.5 text-zinc-400 shrink-0 mt-0.5" />
                )}
                <div className="min-w-0">
                  <div className="text-xs font-medium text-zinc-900 dark:text-zinc-100">
                    {sc.label}{' '}
                    <span className="font-mono text-[10px] text-zinc-500">({sc.id})</span>
                  </div>
                  <div className="text-[11px] text-zinc-500 mt-0.5">{sc.description}</div>
                </div>
              </button>
            );
          })}
        </div>
      </form>

      {/* Active API Keys List */}
      <div className="border border-zinc-200 dark:border-zinc-800 rounded-lg overflow-hidden bg-white dark:bg-[#0C0C0E]">
        <div className="px-4 py-2.5 bg-zinc-50 dark:bg-zinc-900/60 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
          <span className="text-xs font-semibold text-zinc-800 dark:text-zinc-200">
            Daftar API Key Aktif
          </span>
          <button
            type="button"
            onClick={() => void loadSecurity()}
            disabled={loading}
            className="h-7 px-2.5 rounded border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-[11px] font-medium text-zinc-600 dark:text-zinc-300 inline-flex items-center gap-1 cursor-pointer"
          >
            <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>

        {loading && !data ? (
          <div className="p-4 space-y-3">
            {[0, 1].map((i) => (
              <ShimmerBlock key={i} className="h-10 w-full rounded" />
            ))}
          </div>
        ) : !data || data.apiKeys.length === 0 ? (
          <div className="py-10 px-4 text-center text-xs text-zinc-500">
            Belum ada PLTC Client API Key. Buat key <code className="font-mono">pltc_</code> di atas untuk mengakses Client API panel secara terprogram.
          </div>
        ) : (
          <div className="divide-y divide-zinc-100 dark:divide-zinc-800/70">
            {data.apiKeys.map((k) => (
              <div
                key={k.id}
                className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                      {k.name}
                    </span>
                    <span className="text-[10px] font-mono font-semibold uppercase text-cyan-600 dark:text-cyan-400">
                      {k.keyType === 'cmnty' ? 'cmnty_' : 'pltc_'}
                    </span>
                    <code className="text-[11px] font-mono text-zinc-500">
                      {k.prefix}••••••••
                    </code>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] font-mono text-zinc-500">
                    <span>Scope: {k.scopes.join(', ')}</span>
                    <span>·</span>
                    <span>Dibuat {formatRel(k.createdAt)}</span>
                    <span>·</span>
                    <span>Dipakai: {k.lastUsedAt ? formatRel(k.lastUsedAt) : 'Belum pernah'}</span>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={busyKeyId === k.id}
                  onClick={() => void handleRevokeApiKey(k)}
                  className="h-8 px-2.5 rounded border border-red-500/30 text-red-600 dark:text-red-400 hover:bg-red-500/10 text-xs font-medium inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Cabut</span>
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* PLTC Client API Reference & Snippets */}
      <div className="border border-zinc-200 dark:border-zinc-800 rounded-lg overflow-hidden bg-white dark:bg-[#0C0C0E]">
        <div className="px-4 py-2.5 bg-zinc-50 dark:bg-zinc-900/60 border-b border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Terminal className="w-3.5 h-3.5 text-cyan-500" />
            <span className="text-xs font-semibold text-zinc-800 dark:text-zinc-200">
              Dokumentasi &amp; Contoh PLTC Client API
            </span>
          </div>
          <div className="flex items-center gap-1 p-0.5 rounded bg-zinc-200/70 dark:bg-zinc-800/90">
            {(
              [
                { id: 'curl', label: 'cURL' },
                { id: 'nodejs', label: 'Node.js' },
                { id: 'python', label: 'Python' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setDocLang(tab.id)}
                className={`h-6 px-2.5 rounded text-[11px] font-medium cursor-pointer transition-colors ${
                  docLang === tab.id
                    ? 'bg-white dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 shadow-xs'
                    : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        <div className="p-4 space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[11px] font-mono text-zinc-600 dark:text-zinc-400">
            <div className="px-2.5 py-1.5 rounded bg-zinc-50 dark:bg-zinc-900/60 border border-zinc-200/80 dark:border-zinc-800/80 truncate">
              <span className="text-emerald-600 dark:text-emerald-400 font-semibold">GET</span> /api/client/servers
            </div>
            <div className="px-2.5 py-1.5 rounded bg-zinc-50 dark:bg-zinc-900/60 border border-zinc-200/80 dark:border-zinc-800/80 truncate">
              <span className="text-emerald-600 dark:text-emerald-400 font-semibold">GET</span> /api/client/servers/:id/resources
            </div>
            <div className="px-2.5 py-1.5 rounded bg-zinc-50 dark:bg-zinc-900/60 border border-zinc-200/80 dark:border-zinc-800/80 truncate">
              <span className="text-cyan-600 dark:text-cyan-400 font-semibold">POST</span> /api/client/servers/:id/power
            </div>
            <div className="px-2.5 py-1.5 rounded bg-zinc-50 dark:bg-zinc-900/60 border border-zinc-200/80 dark:border-zinc-800/80 truncate">
              <span className="text-cyan-600 dark:text-cyan-400 font-semibold">POST</span> /api/client/servers/:id/command
            </div>
            <div className="px-2.5 py-1.5 rounded bg-zinc-50 dark:bg-zinc-900/60 border border-zinc-200/80 dark:border-zinc-800/80 truncate md:col-span-2">
              <span className="text-amber-600 dark:text-amber-400 font-semibold">GET/POST</span> /api/servers/:id/databases
            </div>
          </div>

          <div className="relative">
            <pre className="p-3 pr-20 rounded-md bg-zinc-950 text-zinc-100 border border-zinc-800 font-mono text-[11px] leading-relaxed overflow-x-auto">
              <code>
                {docLang === 'curl'
                  ? `# Daftar server & status (scope: servers:read)\ncurl -sS -H "Authorization: Bearer pltc_YOUR_KEY" \\\n  "https://panel.domain.com/api/client/servers"\n\n# Kirim sinyal power: start | stop | restart | kill (scope: servers:write)\ncurl -sS -X POST -H "Authorization: Bearer pltc_YOUR_KEY" \\\n  -H "Content-Type: application/json" -d '{"signal":"restart"}' \\\n  "https://panel.domain.com/api/client/servers/SERVER_ID/power"`
                  : docLang === 'nodejs'
                  ? `const headers = { Authorization: 'Bearer pltc_YOUR_KEY', 'Content-Type': 'application/json' };\n\nconst res = await fetch('https://panel.domain.com/api/client/servers/SERVER_ID/resources', { headers });\nconst { attributes } = await res.json();\nconsole.log(attributes.current_state, attributes.resources);\n\nawait fetch('https://panel.domain.com/api/client/servers/SERVER_ID/command', {\n  method: 'POST', headers, body: JSON.stringify({ command: 'status' })\n});`
                  : `import requests\n\nheaders = {"Authorization": "Bearer pltc_YOUR_KEY"}\nr = requests.get("https://panel.domain.com/api/client/servers", headers=headers)\nprint(r.json())\n\nrequests.post(\n    "https://panel.domain.com/api/client/servers/SERVER_ID/power",\n    headers=headers,\n    json={"signal": "start"},\n)`}
              </code>
            </pre>
            <button
              type="button"
              onClick={() => {
                const snippet =
                  docLang === 'curl'
                    ? `curl -sS -H "Authorization: Bearer pltc_YOUR_KEY" "https://panel.domain.com/api/client/servers"`
                    : docLang === 'nodejs'
                    ? `const res = await fetch('https://panel.domain.com/api/client/servers', { headers: { Authorization: 'Bearer pltc_YOUR_KEY' } });`
                    : `import requests\nr = requests.get("https://panel.domain.com/api/client/servers", headers={"Authorization": "Bearer pltc_YOUR_KEY"})`;
                if (typeof navigator !== 'undefined' && navigator.clipboard) {
                  void navigator.clipboard.writeText(snippet);
                  setCopiedSnippet(true);
                  void showSuccessToast('Contoh kode disalin');
                  setTimeout(() => setCopiedSnippet(false), 1600);
                }
              }}
              className="absolute top-2.5 right-2.5 h-7 px-2 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-[11px] inline-flex items-center gap-1 cursor-pointer"
            >
              {copiedSnippet ? <Check className="w-3 h-3 text-emerald-400" /> : <Code2 className="w-3 h-3" />}
              <span>{copiedSnippet ? 'Disalin' : 'Salin'}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Personal Security & Activity Log */}
      <div className="border border-zinc-200 dark:border-zinc-800 rounded-lg overflow-hidden bg-white dark:bg-[#0C0C0E]">
        <div className="px-4 py-2.5 bg-zinc-50 dark:bg-zinc-900/60 border-b border-zinc-200 dark:border-zinc-800">
          <span className="text-xs font-semibold text-zinc-800 dark:text-zinc-200">
            Riwayat Aktivitas Akun Terbaru
          </span>
        </div>
        {loading && !data ? (
          <div className="p-4 space-y-2">
            <ShimmerBlock className="h-8 w-full" />
            <ShimmerBlock className="h-8 w-full" />
          </div>
        ) : !data || data.logs.length === 0 ? (
          <div className="py-10 px-4 text-center text-xs text-zinc-500">
            Belum ada catatan aktivitas untuk akun ini.
          </div>
        ) : (
          <div className="divide-y divide-zinc-100 dark:divide-zinc-800/70 max-h-96 overflow-y-auto">
            {data.logs.map((log) => (
              <div
                key={log.id}
                className="px-4 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 text-xs"
              >
                <div className="min-w-0">
                  <div className="text-zinc-800 dark:text-zinc-200 font-medium break-words">
                    {log.detail}
                  </div>
                  <div className="text-[11px] font-mono text-zinc-500">
                    {log.action}
                    {log.serverName ? ` · ${log.serverName}` : ''} · IP {log.ip}
                  </div>
                </div>
                <div className="text-[11px] font-mono text-zinc-500 whitespace-nowrap shrink-0">
                  {formatRel(log.timestamp)}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
