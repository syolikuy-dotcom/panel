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
import {
  ZhIconActivity,
  ZhIconKey,
  ZhIconShield,
  ZhIconTerminal,
} from './zhaher-icons';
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
    <div className="space-y-6 pb-12 max-w-5xl zh-rise">
      {/* Header */}
      <div className="zh-card p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-start gap-3 min-w-0">
          <div className="zh-qi bg-[var(--sky)]">
            <ZhIconShield className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h1 className="text-lg sm:text-xl font-bold tracking-[-0.02em] text-[var(--text)]">
              Keamanan Akun &amp; PLTC Client API
            </h1>
            <p className="text-xs sm:text-[13px] text-[var(--dim)] mt-0.5 leading-relaxed">
              Kelola token PLTC Client API (<code className="font-mono font-bold">pltc_...</code>), validasi token sesi perangkat, dan audit riwayat akun Anda.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={openProfileModal}
          className="zh-btn sec sm whitespace-nowrap shrink-0"
        >
          <UserCog className="w-4 h-4" />
          <span>Ubah Nama / Password</span>
        </button>
      </div>

      {/* Security Posture Summary */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
        <div className="zh-card p-4 min-w-0">
          <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--dim)]">
            Versi Token Sesi
          </div>
          <div className="text-xl font-bold font-mono tabular-nums text-[var(--text)] mt-1">
            v{data?.tokenVersion ?? user.tokenVersion ?? 1}
          </div>
          <div className="text-[11px] font-medium text-[var(--dim)] mt-1">
            HMAC-SHA256 HttpOnly · {user.role === 'admin' ? 'Administrator' : 'User Standar'}
          </div>
        </div>

        <div className="zh-card p-4 min-w-0">
          <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--dim)]">
            PLTC Client API Keys
          </div>
          <div className="text-xl font-bold font-mono tabular-nums text-[var(--ok)] mt-1">
            {data ? data.apiKeys.length : '—'}
          </div>
          <div className="text-[11px] font-medium text-[var(--dim)] mt-1">
            Token <code className="font-mono font-bold">pltc_</code> ter-hash SHA-256 dengan scope granular
          </div>
        </div>

        <div className="zh-card p-4 min-w-0">
          <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--dim)]">
            Aktivitas Masuk Terakhir
          </div>
          <div className="text-sm font-bold text-[var(--text)] mt-1.5 truncate">
            {formatRel(data?.user?.lastLoginAt ?? user.lastLoginAt)}
          </div>
          <div className="text-[11px] font-mono text-[var(--dim)] mt-1 truncate">
            {user.email}
          </div>
        </div>
      </div>

      {/* Session Revocation */}
      <div className="zh-card p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2 text-sm font-bold text-[var(--text)]">
            <ShieldCheck className="w-4 h-4 text-[var(--ok)] shrink-0" />
            <span>Kontrol Sesi Multi-Perangkat</span>
          </div>
          <p className="text-xs text-[var(--dim)] max-w-2xl leading-relaxed">
            Jika Anda merasa akun sempat terbuka di perangkat publik atau mencurigai akses tidak sah, cabut seluruh token sesi lain secara instan.
          </p>
        </div>
        <button
          type="button"
          disabled={revokingSessions}
          onClick={() => void handleRevokeAllSessions()}
          className="zh-btn sec red sm whitespace-nowrap shrink-0"
        >
          <LogOut className="w-3.5 h-3.5" />
          <span>{revokingSessions ? 'Memproses...' : 'Cabut Semua Sesi Lain'}</span>
        </button>
      </div>

      {/* One-time Revealed API Key */}
      {revealedKey && (
        <div className="zh-card p-4 sm:p-5 space-y-3 bg-[rgb(var(--acc)/0.16)]">
          <div className="flex items-center justify-between gap-2">
            <span className="zh-tag acc">
              API Key Baru Siap Digunakan (Hanya Ditampilkan Sekali)
            </span>
            <button
              type="button"
              onClick={() => setRevealedKey(null)}
              className="zh-btn sec xs"
            >
              Tutup
            </button>
          </div>
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
            <code className="flex-1 px-3.5 py-2.5 rounded-[14px] bg-[var(--card)] border-[2.5px] border-[var(--ink)] font-mono text-xs text-[var(--text)] break-all">
              {revealedKey}
            </code>
            <button
              type="button"
              onClick={() => void copyRevealedKey()}
              className="zh-btn sm shrink-0"
            >
              {copiedKey ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
              <span>{copiedKey ? 'Disalin' : 'Salin'}</span>
            </button>
          </div>
          <p className="text-xs text-[var(--text)]">
            Gunakan di header HTTP <code className="font-mono font-bold">Authorization: Bearer &lt;PLTC_KEY&gt;</code> pada endpoint <code className="font-mono font-bold">/api/client/servers</code> atau <code className="font-mono font-bold">/api/servers/*</code>.
          </p>
        </div>
      )}

      {/* Create API Key Form */}
      <form onSubmit={handleCreateApiKey} className="zh-card p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b-2 border-dashed border-[rgb(var(--wpc)/0.16)]">
          <div className="flex items-center gap-2">
            <ZhIconKey className="w-4 h-4 shrink-0" />
            <h2 className="text-xs font-bold uppercase tracking-wider text-[var(--text)]">
              Buat PLTC Client API Key (pltc_)
            </h2>
          </div>
          <span className="zh-tag card2 font-mono">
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
            placeholder="Contoh: CI/CD Deploy Key atau Monitoring Bot"
            className="zh-inp flex-1"
          />
          <button
            type="submit"
            disabled={creatingKey || scopes.length === 0}
            className="zh-btn sm whitespace-nowrap shrink-0"
          >
            <Plus className="w-4 h-4" />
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
                className={`zh-card-sm text-left flex items-start gap-2.5 p-3 cursor-pointer transition-all ${
                  active ? 'bg-[rgb(var(--acc)/0.18)]' : 'bg-[var(--card2)] hover:bg-[var(--card)]'
                }`}
              >
                {active ? (
                  <CheckSquare className="w-4 h-4 text-[var(--ok)] shrink-0 mt-0.5" />
                ) : (
                  <Square className="w-4 h-4 text-[var(--mute)] shrink-0 mt-0.5" />
                )}
                <div className="min-w-0">
                  <div className="text-xs font-bold text-[var(--text)]">
                    {sc.label}{' '}
                    <span className="font-mono text-[10px] text-[var(--dim)]">({sc.id})</span>
                  </div>
                  <div className="text-[11px] text-[var(--dim)] mt-0.5 leading-snug">{sc.description}</div>
                </div>
              </button>
            );
          })}
        </div>
      </form>

      {/* Active API Keys List */}
      <div className="zh-card overflow-hidden">
        <div className="px-4 sm:px-5 py-3.5 bg-[var(--card2)] border-b-[2.5px] border-[var(--ink)] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-[var(--dim)]" />
            <span className="text-xs font-bold uppercase tracking-wider text-[var(--text)]">
              Daftar API Key Aktif
            </span>
          </div>
          <button
            type="button"
            onClick={() => void loadSecurity()}
            disabled={loading}
            className="zh-btn sec xs"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>

        {loading && !data ? (
          <div className="p-4 space-y-3">
            {[0, 1].map((i) => (
              <ShimmerBlock key={i} className="h-12 w-full rounded-[14px]" />
            ))}
          </div>
        ) : !data || data.apiKeys.length === 0 ? (
          <div className="py-10 px-4 text-center text-xs font-semibold text-[var(--dim)]">
            Belum ada PLTC Client API Key. Buat key <code className="font-mono font-bold">pltc_</code> di atas untuk mengakses Client API panel secara terprogram.
          </div>
        ) : (
          <div className="divide-y-2 divide-dashed divide-[rgb(var(--wpc)/0.14)]">
            {data.apiKeys.map((k) => (
              <div
                key={k.id}
                className="px-4 sm:px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-bold text-[var(--text)]">
                      {k.name}
                    </span>
                    <span className="zh-tag sky font-mono">
                      {k.keyType === 'cmnty' ? 'cmnty_' : 'pltc_'}
                    </span>
                    <code className="text-[11px] font-mono text-[var(--dim)]">
                      {k.prefix}••••••••
                    </code>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] font-mono text-[var(--dim)]">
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
                  className="zh-btn sec red xs whitespace-nowrap shrink-0"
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
      <div className="zh-card overflow-hidden">
        <div className="px-4 sm:px-5 py-3.5 bg-[var(--card2)] border-b-[2.5px] border-[var(--ink)] flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-2">
            <ZhIconTerminal className="w-4 h-4 shrink-0" />
            <span className="text-xs font-bold uppercase tracking-wider text-[var(--text)]">
              Dokumentasi &amp; Contoh PLTC Client API
            </span>
          </div>
          <div className="zh-seg">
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
                className={docLang === tab.id ? 'on' : ''}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        <div className="p-4 sm:p-5 space-y-3.5">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 text-[11px] font-mono">
            <div className="zh-card-sm bg-[var(--card2)] px-3 py-2 truncate">
              <span className="text-[var(--ok)] font-bold">GET</span> /api/client/servers
            </div>
            <div className="zh-card-sm bg-[var(--card2)] px-3 py-2 truncate">
              <span className="text-[var(--ok)] font-bold">GET</span> /api/client/servers/:id/resources
            </div>
            <div className="zh-card-sm bg-[var(--card2)] px-3 py-2 truncate">
              <span className="text-[var(--blue)] font-bold">POST</span> /api/client/servers/:id/power
            </div>
            <div className="zh-card-sm bg-[var(--card2)] px-3 py-2 truncate">
              <span className="text-[var(--blue)] font-bold">POST</span> /api/client/servers/:id/command
            </div>
          </div>

          <div className="relative">
            <pre className="p-4 pr-24 rounded-[16px] bg-[#0b1024] text-[#edf2ff] border-[2.5px] border-[var(--ink)] shadow-[var(--sh-s)] font-mono text-[11px] leading-relaxed overflow-x-auto">
              <code>
                {docLang === 'curl'
                  ? `# Daftar server & status (scope: servers:read)\ncurl -sS -H "Authorization: Bearer pltc_YOUR_KEY" \\\n  "https://panel.wanspace.biz.id/api/client/servers"\n\n# Kirim sinyal power: start | stop | restart | kill (scope: servers:write)\ncurl -sS -X POST -H "Authorization: Bearer pltc_YOUR_KEY" \\\n  -H "Content-Type: application/json" -d '{"signal":"restart"}' \\\n  "https://panel.wanspace.biz.id/api/client/servers/SERVER_ID/power"`
                  : docLang === 'nodejs'
                  ? `const headers = { Authorization: 'Bearer pltc_YOUR_KEY', 'Content-Type': 'application/json' };\n\nconst res = await fetch('https://panel.wanspace.biz.id/api/client/servers/SERVER_ID/resources', { headers });\nconst { attributes } = await res.json();\nconsole.log(attributes.current_state, attributes.resources);\n\nawait fetch('https://panel.wanspace.biz.id/api/client/servers/SERVER_ID/command', {\n  method: 'POST', headers, body: JSON.stringify({ command: 'status' })\n});`
                  : `import requests\n\nheaders = {"Authorization": "Bearer pltc_YOUR_KEY"}\nr = requests.get("https://panel.wanspace.biz.id/api/client/servers", headers=headers)\nprint(r.json())\n\nrequests.post(\n    "https://panel.wanspace.biz.id/api/client/servers/SERVER_ID/power",\n    headers=headers,\n    json={"signal": "start"},\n)`}
              </code>
            </pre>
            <button
              type="button"
              onClick={() => {
                const snippet =
                  docLang === 'curl'
                    ? `curl -sS -H "Authorization: Bearer pltc_YOUR_KEY" "https://panel.wanspace.biz.id/api/client/servers"`
                    : docLang === 'nodejs'
                    ? `const res = await fetch('https://panel.wanspace.biz.id/api/client/servers', { headers: { Authorization: 'Bearer pltc_YOUR_KEY' } });`
                    : `import requests\nr = requests.get("https://panel.wanspace.biz.id/api/client/servers", headers={"Authorization": "Bearer pltc_YOUR_KEY"})`;
                if (typeof navigator !== 'undefined' && navigator.clipboard) {
                  void navigator.clipboard.writeText(snippet);
                  setCopiedSnippet(true);
                  void showSuccessToast('Contoh kode disalin');
                  setTimeout(() => setCopiedSnippet(false), 1600);
                }
              }}
              className="zh-btn sec xs !absolute top-3 right-3"
            >
              {copiedSnippet ? <Check className="w-3.5 h-3.5 text-[var(--ok)]" /> : <Code2 className="w-3.5 h-3.5" />}
              <span>{copiedSnippet ? 'Disalin' : 'Salin'}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Personal Security & Activity Log */}
      <div className="zh-card overflow-hidden">
        <div className="px-4 sm:px-5 py-3.5 bg-[var(--card2)] border-b-[2.5px] border-[var(--ink)] flex items-center gap-2">
          <ZhIconActivity className="w-4 h-4 shrink-0" />
          <span className="text-xs font-bold uppercase tracking-wider text-[var(--text)]">
            Riwayat Aktivitas Akun Terbaru
          </span>
        </div>
        {loading && !data ? (
          <div className="p-4 space-y-2.5">
            <ShimmerBlock className="h-10 w-full rounded-[12px]" />
            <ShimmerBlock className="h-10 w-full rounded-[12px]" />
          </div>
        ) : !data || data.logs.length === 0 ? (
          <div className="py-10 px-4 text-center text-xs font-semibold text-[var(--dim)]">
            Belum ada catatan aktivitas untuk akun ini.
          </div>
        ) : (
          <div className="divide-y-2 divide-dashed divide-[rgb(var(--wpc)/0.14)] max-h-96 overflow-y-auto">
            {data.logs.map((log) => (
              <div
                key={log.id}
                className="px-4 sm:px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 text-xs hover:bg-[var(--card2)] transition-colors"
              >
                <div className="min-w-0">
                  <div className="text-[var(--text)] font-bold break-words">
                    {log.detail}
                  </div>
                  <div className="text-[11px] font-mono text-[var(--dim)] mt-0.5">
                    {log.action}
                    {log.serverName ? ` · ${log.serverName}` : ''} · IP {log.ip}
                  </div>
                </div>
                <div className="text-[11px] font-mono text-[var(--dim)] whitespace-nowrap shrink-0">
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
