'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { AnimatePresence, motion } from 'motion/react';
import {
  Activity,
  ArrowRightLeft,
  Ban,
  Check,
  Copy,
  Download,
  KeyRound,
  LogOut,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCw,
  Search,
  Server,
  ShieldAlert,
  ShieldCheck,
  Skull,
  Square,
  Terminal,
  Trash2,
  Unlock,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { apiFetch, buildAuthHeaders } from '@/lib/api';
import { wrapTransportBody } from '@/lib/transport';
import CreateServerModal from './create-server-modal';
import { AdminTableSkeleton, ShimmerBlock } from './skeletons';
import { connectSseStream } from '@/lib/sse';
import { APPLICATION_API_RESOURCES } from '@/lib/permissions';
import {
  computeAdminOverview,
  filterAdminServers,
  filterAdminUsers,
  getAdminUserDeleteBlockReason,
  isBusyServerStatus,
  type AdminStatusFilter,
} from '@/lib/admin';
import {
  showConfirmDialog,
  showErrorAlert,
  showErrorToast,
  showInfoToast,
  showSuccessToast,
} from '@/lib/alerts';
import type {
  AdminServerSummary,
  AdminUserSummary,
  ApplicationApiAccessLevel,
  ApplicationApiKeySummary,
  ApplicationApiPermissions,
  ApplicationApiResource,
  AuditLogCategory,
  AuditLogEntry,
  HostInfo,
  PublicUser,
  UserRole,
} from '@/lib/types';

interface RateLimitBlockItem {
  key: string;
  blockedUntil: number;
  remainingSeconds: number;
  attempts: number;
}

interface AbuseGuardIncident {
  serverId: string;
  serverName: string;
  category: string;
  detail: string;
  timestamp: string;
  autoSuspended: boolean;
}

interface AbuseGuardOverview {
  blockedViolationsTotal: number;
  recentIncidents: AbuseGuardIncident[];
  limits: {
    maxProcessesPerServer: number;
    maxServerDiskMb: number;
    maxOutboundUdpPps: number;
    maxOutboundTcpCps: number;
    maxOutboundTxMbps: number;
  };
}

interface AdminSecurityOverview {
  rateLimits: {
    activeEntries: number;
    activeBlocks: number;
    totalBlockedAttempts: number;
  };
  activeBlocks?: RateLimitBlockItem[];
  totalApiKeys: number;
  totalApplicationApiKeys?: number;
  totalUsers: number;
  totalServers: number;
  recentSystemLogs: AuditLogEntry[];
  abuseGuard?: AbuseGuardOverview;
}

interface AdminPanelTabProps {
  section: 'users' | 'servers' | 'api';
  currentUser: PublicUser;
  onOpenServer: (serverId: string) => void;
  onWorkspaceRefresh: () => void;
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

function escapeCsvCell(val: unknown): string {
  const str = String(val ?? '');
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function downloadCsv(filename: string, headers: string[], rows: unknown[][]) {
  const lines = [
    headers.map(escapeCsvCell).join(','),
    ...rows.map((row) => row.map(escapeCsvCell).join(',')),
  ];
  const blob = new Blob([lines.join('\n') + '\n'], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export default function AdminPanelTab({
  section,
  currentUser,
  onOpenServer,
  onWorkspaceRefresh,
}: AdminPanelTabProps) {
  const [users, setUsers] = useState<AdminUserSummary[]>([]);
  const [servers, setServers] = useState<AdminServerSummary[]>([]);
  const [hostInfo, setHostInfo] = useState<HostInfo | null>(null);
  const [loading, setLoading] = useState(true);

  const [userSearch, setUserSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<'all' | UserRole>('all');

  const [serverSearch, setServerSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<AdminStatusFilter>('all');

  const [createUserOpen, setCreateUserOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState<UserRole>('user');
  const [savingUser, setSavingUser] = useState(false);

  const [editingUser, setEditingUser] = useState<AdminUserSummary | null>(null);
  const [editName, setEditName] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [editRole, setEditRole] = useState<UserRole>('user');
  const [editPassword, setEditPassword] = useState('');
  const [editSuspended, setEditSuspended] = useState(false);
  const [editSuspendedReason, setEditSuspendedReason] = useState('');
  const [busyUserId, setBusyUserId] = useState<string | null>(null);

  const [createServerOpen, setCreateServerOpen] = useState(false);

  const [transferServer, setTransferServer] = useState<AdminServerSummary | null>(null);
  const [transferOwnerId, setTransferOwnerId] = useState('');
  const [transferring, setTransferring] = useState(false);

  const [suspendServerModal, setSuspendServerModal] = useState<AdminServerSummary | null>(null);
  const [suspendReason, setSuspendReason] = useState('');
  const [suspendingServer, setSuspendingServer] = useState(false);

  const [busyServerId, setBusyServerId] = useState<string | null>(null);
  const [bulkActionBusy, setBulkActionBusy] = useState<'start' | 'stop' | null>(null);
  const [securityOverview, setSecurityOverview] = useState<AdminSecurityOverview | null>(null);
  const [loadingSecurity, setLoadingSecurity] = useState(true);
  const [auditSearch, setAuditSearch] = useState('');
  const [auditCategory, setAuditCategory] = useState<'all' | AuditLogCategory>('all');

  // Application API (plta_) & rate limit controls
  const [appKeys, setAppKeys] = useState<ApplicationApiKeySummary[]>([]);
  const [loadingAppKeys, setLoadingAppKeys] = useState(false);
  const [appKeyMemo, setAppKeyMemo] = useState('');
  const [appKeyPerms, setAppKeyPerms] = useState<ApplicationApiPermissions>({
    users: 'read',
    servers: 'read',
    nodes: 'read',
    allocations: 'read',
  });
  const [creatingAppKey, setCreatingAppKey] = useState(false);
  const [revealedAppKey, setRevealedAppKey] = useState<string | null>(null);
  const [copiedAppKey, setCopiedAppKey] = useState(false);
  const [busyAppKeyId, setBusyAppKeyId] = useState<string | null>(null);
  const [unblockingKey, setUnblockingKey] = useState<string | null>(null);
  const [clearingRateLimits, setClearingRateLimits] = useState(false);

  const hasSnapshotRef = useRef(false);
  const onWorkspaceRefreshRef = useRef(onWorkspaceRefresh);
  const sectionRef = useRef(section);
  const loadSecurityOverviewRef = useRef<(silent?: boolean) => Promise<void>>(async () => {});
  const loadApplicationApiKeysRef = useRef<(silent?: boolean) => Promise<void>>(async () => {});

  useEffect(() => {
    onWorkspaceRefreshRef.current = onWorkspaceRefresh;
  }, [onWorkspaceRefresh]);

  useEffect(() => {
    sectionRef.current = section;
  }, [section]);

  useEffect(() => {
    let active = true;

    const disconnect = connectSseStream({
      url: '/api/stream?scope=admin',
      getHeaders: buildAuthHeaders,
      onEvent: (eventName, payload) => {
        if (!active) return;
        if (eventName === 'auth-error') {
          setLoading(false);
          onWorkspaceRefreshRef.current();
          return;
        }
        if (eventName === 'domain-changed' && payload && typeof payload === 'object') {
          const { domain } = payload as { domain?: string };
          if (
            domain === 'app_keys' ||
            domain === 'logs' ||
            domain === 'rate_limits' ||
            domain === 'abuse'
          ) {
            void loadSecurityOverviewRef.current(true);
            if (domain === 'app_keys' && sectionRef.current === 'api') {
              void loadApplicationApiKeysRef.current(true);
            }
          }
          return;
        }
        if (eventName === 'snapshot' && payload && typeof payload === 'object') {
          const data = payload as {
            users?: AdminUserSummary[];
            servers?: AdminServerSummary[];
            host?: HostInfo;
          };
          if (Array.isArray(data.users)) {
            setUsers(data.users);
          }
          if (Array.isArray(data.servers)) {
            setServers(data.servers);
          }
          if (data.host) {
            setHostInfo(data.host);
          }
          hasSnapshotRef.current = true;
          setLoading(false);
        }
      },
      onHttpError: (status) => {
        if (!active) return;
        setLoading(false);
        if (status === 401 || status === 403) {
          onWorkspaceRefreshRef.current();
        } else if (!hasSnapshotRef.current) {
          void showErrorToast(
            'Gagal Memuat Data Admin',
            'Terjadi kesalahan saat menghubungkan stream data admin.'
          );
        }
      },
    });

    return () => {
      active = false;
      disconnect();
    };
  }, []);

  useEffect(() => {
    const hasOpenModal =
      createUserOpen ||
      Boolean(editingUser) ||
      Boolean(transferServer) ||
      Boolean(suspendServerModal);
    if (!hasOpenModal) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (createUserOpen && !savingUser) setCreateUserOpen(false);
      if (editingUser && !savingUser) setEditingUser(null);
      if (transferServer && !transferring) setTransferServer(null);
      if (suspendServerModal && !suspendingServer) setSuspendServerModal(null);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [
    createUserOpen,
    editingUser,
    transferServer,
    suspendServerModal,
    savingUser,
    transferring,
    suspendingServer,
  ]);

  const loadSecurityOverview = useCallback(async (silent = false) => {
    if (!silent) setLoadingSecurity(true);
    try {
      const res = await apiFetch<{ adminOverview?: AdminSecurityOverview | null }>('/api/security');
      if (res.adminOverview) {
        setSecurityOverview(res.adminOverview);
      }
    } catch {
    } finally {
      setLoadingSecurity(false);
    }
  }, []);

  const loadApplicationApiKeys = useCallback(async (silent = false) => {
    if (!silent) setLoadingAppKeys(true);
    try {
      const res = await apiFetch<{
        applicationKeys: ApplicationApiKeySummary[];
        rateLimits?: AdminSecurityOverview['rateLimits'];
        activeBlocks?: RateLimitBlockItem[];
      }>('/api/admin/api-keys');
      setAppKeys(res.applicationKeys || []);
      if (res.rateLimits || res.activeBlocks) {
        setSecurityOverview((prev) =>
          prev
            ? {
                ...prev,
                ...(res.rateLimits ? { rateLimits: res.rateLimits } : {}),
                ...(res.activeBlocks ? { activeBlocks: res.activeBlocks } : {}),
                totalApplicationApiKeys: (res.applicationKeys || []).length,
              }
            : prev
        );
      }
    } catch (err) {
      if (!silent) {
        void showErrorToast(
          'Gagal Memuat Application API Keys',
          err instanceof Error ? err.message : 'Tidak dapat memuat daftar kunci plta_.'
        );
      }
    } finally {
      setLoadingAppKeys(false);
    }
  }, []);

  useEffect(() => {
    loadSecurityOverviewRef.current = loadSecurityOverview;
  }, [loadSecurityOverview]);

  useEffect(() => {
    loadApplicationApiKeysRef.current = loadApplicationApiKeys;
  }, [loadApplicationApiKeys]);

  useEffect(() => {
    let active = true;
    async function initSecurity() {
      try {
        const res = await apiFetch<{ adminOverview?: AdminSecurityOverview | null }>('/api/security');
        if (active && res.adminOverview) {
          setSecurityOverview(res.adminOverview);
        }
      } catch {
      } finally {
        if (active) setLoadingSecurity(false);
      }
    }
    void initSecurity();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (section !== 'api') return;
    let active = true;
    (async () => {
      setLoadingAppKeys(true);
      try {
        const res = await apiFetch<{
          applicationKeys: ApplicationApiKeySummary[];
        }>('/api/admin/api-keys');
        if (active) {
          setAppKeys(res.applicationKeys || []);
        }
      } catch (err) {
        if (active) {
          void showErrorToast(
            'Gagal Memuat Application API Keys',
            err instanceof Error ? err.message : 'Tidak dapat memuat daftar kunci plta_.'
          );
        }
      } finally {
        if (active) setLoadingAppKeys(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [section]);

  const filteredSystemLogs = useMemo(() => {
    const logs = securityOverview?.recentSystemLogs ?? [];
    const q = auditSearch.trim().toLowerCase();
    return logs.filter((item) => {
      if (auditCategory !== 'all' && item.category !== auditCategory) return false;
      if (q) {
        return (
          item.detail.toLowerCase().includes(q) ||
          item.action.toLowerCase().includes(q) ||
          item.actorName.toLowerCase().includes(q) ||
          item.actorEmail.toLowerCase().includes(q) ||
          (item.serverName && item.serverName.toLowerCase().includes(q)) ||
          item.ip.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [securityOverview, auditSearch, auditCategory]);

  const filteredUsers = useMemo(
    () => filterAdminUsers(users, { search: userSearch, roleFilter }),
    [users, roleFilter, userSearch]
  );

  const filteredServers = useMemo(
    () => filterAdminServers(servers, { search: serverSearch, statusFilter }),
    [servers, statusFilter, serverSearch]
  );

  const stats = useMemo(
    () => computeAdminOverview(users, servers),
    [users, servers]
  );

  const stoppedServers = useMemo(
    () =>
      servers.filter(
        (s) => !s.suspended && (s.metrics.status === 'stopped' || s.metrics.status === 'error')
      ),
    [servers]
  );

  const runningServers = useMemo(
    () => servers.filter((s) => s.metrics.status === 'running' || s.metrics.status === 'starting'),
    [servers]
  );

  function openCreateUserModal() {
    setNewName('');
    setNewEmail('');
    setNewPassword('');
    setNewRole('user');
    setCreateUserOpen(true);
  }

  async function handleCreateUser(e: React.FormEvent) {
    e.preventDefault();
    setSavingUser(true);
    try {
      const res = await apiFetch<{ user: AdminUserSummary }>('/api/admin/users', {
        method: 'POST',
        body: wrapTransportBody({
          name: newName,
          email: newEmail,
          password: newPassword,
          role: newRole,
        }),
      });
      setUsers((prev) =>
        prev.some((u) => u.id === res.user.id)
          ? prev.map((u) => (u.id === res.user.id ? res.user : u))
          : [...prev, res.user]
      );
      setCreateUserOpen(false);
      setNewName('');
      setNewEmail('');
      setNewPassword('');
      setNewRole('user');
      void showSuccessToast('User ditambahkan', res.user.email);
    } catch (err) {
      await showErrorAlert(
        'Gagal Menambah User',
        err instanceof Error ? err.message : 'Gagal membuat akun user.'
      );
    } finally {
      setSavingUser(false);
    }
  }

  function openEditUser(user: AdminUserSummary) {
    setEditingUser(user);
    setEditName(user.name);
    setEditEmail(user.email);
    setEditRole(user.role);
    setEditPassword('');
    setEditSuspended(Boolean(user.suspended));
    setEditSuspendedReason(user.suspendedReason || '');
  }

  async function handleUpdateUser(e: React.FormEvent) {
    e.preventDefault();
    if (!editingUser) return;
    setSavingUser(true);
    try {
      const isSelf = editingUser.id === currentUser.id;
      const res = await apiFetch<{ user: AdminUserSummary }>(
        `/api/admin/users/${editingUser.id}`,
        {
          method: 'PATCH',
          body: wrapTransportBody({
            name: editName,
            email: editEmail,
            role: editRole,
            ...(!isSelf
              ? {
                  suspended: editSuspended,
                  suspendedReason: editSuspended
                    ? editSuspendedReason.trim() || 'Disuspend oleh administrator'
                    : null,
                }
              : {}),
            ...(editPassword.trim() ? { password: editPassword } : {}),
          }),
        }
      );
      setUsers((prev) => prev.map((u) => (u.id === res.user.id ? res.user : u)));
      setEditingUser(null);
      void showSuccessToast('User diperbarui', res.user.email);
      if (isSelf) {
        onWorkspaceRefresh();
      }
    } catch (err) {
      await showErrorAlert(
        'Gagal Memperbarui User',
        err instanceof Error ? err.message : 'Gagal menyimpan perubahan user.'
      );
    } finally {
      setSavingUser(false);
    }
  }

  async function handleQuickSuspendUser(user: AdminUserSummary) {
    if (user.id === currentUser.id) return;
    const nextSuspend = !Boolean(user.suspended);
    const confirmed = await showConfirmDialog({
      title: nextSuspend ? `Suspend akun "${user.name}"?` : `Aktifkan kembali akun "${user.name}"?`,
      text: nextSuspend
        ? `Akun ${user.email} akan langsung keluar dari semua sesi aktif dan tidak dapat login atau memakai API key hingga diaktifkan kembali.`
        : `Akun ${user.email} akan kembali diizinkan masuk dan menggunakan panel.`,
      confirmText: nextSuspend ? 'Ya, Suspend Akun' : 'Ya, Aktifkan Akun',
      cancelText: 'Batal',
      destructive: nextSuspend,
    });
    if (!confirmed) return;

    setBusyUserId(user.id);
    try {
      const res = await apiFetch<{ user: AdminUserSummary }>(`/api/admin/users/${user.id}`, {
        method: 'PATCH',
        body: wrapTransportBody({
          suspended: nextSuspend,
          suspendedReason: nextSuspend ? 'Disuspend oleh administrator' : null,
        }),
      });
      setUsers((prev) => prev.map((u) => (u.id === res.user.id ? res.user : u)));
      void showSuccessToast(
        nextSuspend ? 'Akun user disuspend' : 'Akun user diaktifkan kembali',
        res.user.email
      );
    } catch (err) {
      await showErrorAlert(
        'Gagal Memperbarui Status User',
        err instanceof Error ? err.message : 'Gagal memperbarui status suspend user.'
      );
    } finally {
      setBusyUserId(null);
    }
  }

  async function handleRevokeUserSessions(user: AdminUserSummary) {
    const confirmed = await showConfirmDialog({
      title: `Cabut seluruh sesi "${user.name}"?`,
      text: `Versi token sesi ${user.email} akan dinaikkan sehingga semua sesi browser/SSE aktif user tersebut langsung terputus.`,
      confirmText: 'Ya, Cabut Sesi',
      cancelText: 'Batal',
      destructive: true,
    });
    if (!confirmed) return;

    setBusyUserId(user.id);
    try {
      const res = await apiFetch<{ user: AdminUserSummary }>(`/api/admin/users/${user.id}`, {
        method: 'PATCH',
        body: wrapTransportBody({ action: 'revoke_sessions' }),
      });
      setUsers((prev) => prev.map((u) => (u.id === res.user.id ? res.user : u)));
      void showSuccessToast(
        'Sesi user dicabut',
        `${res.user.email} (v${res.user.tokenVersion ?? 1})`
      );
      if (user.id === currentUser.id) {
        onWorkspaceRefresh();
      }
    } catch (err) {
      await showErrorAlert(
        'Gagal Mencabut Sesi',
        err instanceof Error ? err.message : 'Gagal mencabut sesi aktif user.'
      );
    } finally {
      setBusyUserId(null);
    }
  }

  async function handleDeleteUser(user: AdminUserSummary) {
    const blockReason = getAdminUserDeleteBlockReason(
      user,
      currentUser.id,
      stats.adminCount
    );
    if (blockReason) {
      await showErrorAlert('Tidak Dapat Menghapus User', blockReason);
      return;
    }

    const confirmed = await showConfirmDialog({
      title: `Hapus user "${user.name}"?`,
      text:
        user.serverCount > 0
          ? `Akun "${user.email}" memiliki ${user.serverCount} server. Seluruh server milik user ini akan dihentikan dan dihapus permanen.`
          : `Akun "${user.email}" akan dihapus secara permanen.`,
      confirmText: 'Ya, Hapus User',
      cancelText: 'Batal',
      destructive: true,
    });
    if (!confirmed) return;

    try {
      await apiFetch(`/api/admin/users/${user.id}`, {
        method: 'POST',
        body: wrapTransportBody({ action: 'delete' }),
      });
      setUsers((prev) => prev.filter((u) => u.id !== user.id));
      void showSuccessToast('User dihapus', user.email);
    } catch (err) {
      await showErrorAlert(
        'Gagal Menghapus User',
        err instanceof Error ? err.message : 'Gagal menghapus user.'
      );
    }
  }

  async function handlePowerAction(
    serverId: string,
    action: 'start' | 'restart' | 'stop' | 'kill'
  ) {
    setBusyServerId(serverId);
    try {
      await apiFetch(`/api/servers/${serverId}/power`, {
        method: 'POST',
        body: wrapTransportBody({ action }),
      });
      const toastText =
        action === 'start'
          ? 'Server dijalankan'
          : action === 'restart'
          ? 'Server di-restart'
          : action === 'stop'
          ? 'Server dihentikan'
          : 'Proses dihentikan paksa';
      if (action === 'start' || action === 'restart') {
        void showSuccessToast(toastText);
      } else {
        void showInfoToast(toastText);
      }
    } catch (err) {
      void showErrorToast(
        'Gagal Menjalankan Aksi',
        err instanceof Error ? err.message : 'Terjadi kesalahan pada proses server.'
      );
    } finally {
      setBusyServerId(null);
    }
  }

  async function handleBulkPower(action: 'start' | 'stop') {
    const targets = action === 'start' ? stoppedServers : runningServers;
    if (targets.length === 0) return;

    const confirmed = await showConfirmDialog({
      title:
        action === 'start'
          ? `Jalankan ${targets.length} server yang berhenti?`
          : `Hentikan ${targets.length} server yang aktif?`,
      text:
        action === 'start'
          ? 'Seluruh server yang berstatus stopped/error akan dijalankan.'
          : 'Seluruh server yang sedang berjalan akan dihentikan.',
      confirmText: action === 'start' ? 'Ya, Jalankan Semua' : 'Ya, Hentikan Semua',
      cancelText: 'Batal',
      destructive: action === 'stop',
    });
    if (!confirmed) return;

    setBulkActionBusy(action);
    let okCount = 0;
    let failCount = 0;
    for (const srv of targets) {
      try {
        await apiFetch(`/api/servers/${srv.id}/power`, {
          method: 'POST',
          body: wrapTransportBody({ action }),
        });
        okCount += 1;
      } catch {
        failCount += 1;
      }
    }
    setBulkActionBusy(null);
    if (okCount > 0) {
      void showSuccessToast(
        action === 'start' ? 'Aksi Start massal selesai' : 'Aksi Stop massal selesai',
        `${okCount} berhasil${failCount > 0 ? `, ${failCount} gagal` : ''}`
      );
    } else if (failCount > 0) {
      void showErrorToast('Aksi massal gagal', `${failCount} server gagal diproses.`);
    }
  }

  function handleExportUsersCsv() {
    downloadCsv(
      'cmnty-users.csv',
      ['ID', 'Nama', 'Email', 'Role', 'Status', 'Alasan Suspend', 'Jumlah Server', 'Terdaftar'],
      filteredUsers.map((u) => [
        u.id,
        u.name,
        u.email,
        u.role,
        u.suspended ? 'Suspended' : 'Aktif',
        u.suspendedReason || '',
        u.serverCount,
        u.createdAt,
      ])
    );
    void showSuccessToast('CSV User diekspor', `${filteredUsers.length} baris`);
  }

  function handleExportServersCsv() {
    downloadCsv(
      'cmnty-servers.csv',
      ['ID', 'Nama', 'Runtime', 'Port', 'Startup Command', 'Pemilik', 'Email Pemilik', 'Status', 'CPU %', 'RAM MB', 'Batas RAM MB'],
      filteredServers.map((s) => [
        s.id,
        s.name,
        s.runtime,
        s.port,
        s.startupCommand,
        s.ownerName,
        s.ownerEmail,
        s.metrics.status,
        Number.isFinite(s.metrics.cpuPercent) ? s.metrics.cpuPercent.toFixed(2) : '0',
        Number.isFinite(s.metrics.memoryMb) ? s.metrics.memoryMb.toFixed(1) : '0',
        s.memoryLimitMb,
      ])
    );
    void showSuccessToast('CSV Server diekspor', `${filteredServers.length} baris`);
  }

  async function handleDeleteServer(srv: AdminServerSummary) {
    const confirmed = await showConfirmDialog({
      title: `Hapus server "${srv.name}"?`,
      text: `Server milik ${srv.ownerName} (${srv.ownerEmail}) akan dihentikan dan seluruh filenya dihapus permanen.`,
      confirmText: 'Ya, Hapus Server',
      cancelText: 'Batal',
      destructive: true,
    });
    if (!confirmed) return;

    setBusyServerId(srv.id);
    try {
      await apiFetch(`/api/servers/${srv.id}`, {
        method: 'POST',
        body: wrapTransportBody({ action: 'delete' }),
      });
      setServers((prev) => prev.filter((item) => item.id !== srv.id));
      void showSuccessToast('Server dihapus', srv.name);
    } catch (err) {
      await showErrorAlert(
        'Gagal Menghapus Server',
        err instanceof Error ? err.message : 'Gagal menghapus server.'
      );
    } finally {
      setBusyServerId(null);
    }
  }

  async function handleTransferServer(e: React.FormEvent) {
    e.preventDefault();
    if (!transferServer || !transferOwnerId || transferOwnerId === transferServer.ownerId) {
      return;
    }
    setTransferring(true);
    try {
      await apiFetch(`/api/servers/${transferServer.id}`, {
        method: 'PATCH',
        body: wrapTransportBody({ ownerId: transferOwnerId }),
      });
      setTransferServer(null);
      void showSuccessToast('Kepemilikan dipindahkan');
    } catch (err) {
      await showErrorAlert(
        'Gagal Memindahkan Server',
        err instanceof Error ? err.message : 'Gagal memindahkan kepemilikan server.'
      );
    } finally {
      setTransferring(false);
    }
  }

  async function handleConfirmSuspendServer(e: React.FormEvent) {
    e.preventDefault();
    if (!suspendServerModal) return;
    setSuspendingServer(true);
    try {
      const res = await apiFetch<{ server: AdminServerSummary }>(`/api/servers/${suspendServerModal.id}`, {
        method: 'PATCH',
        body: wrapTransportBody({
          action: 'suspend',
          ...(suspendReason.trim() ? { reason: suspendReason.trim() } : {}),
        }),
      });
      setServers((prev) =>
        prev.map((s) =>
          s.id === suspendServerModal.id
            ? { ...s, ...res.server, ownerEmail: s.ownerEmail, ownerName: s.ownerName }
            : s
        )
      );
      setSuspendServerModal(null);
      setSuspendReason('');
      void showSuccessToast('Server disuspend', res.server.name);
    } catch (err) {
      await showErrorAlert(
        'Gagal Men-suspend Server',
        err instanceof Error ? err.message : 'Terjadi kesalahan saat men-suspend server.'
      );
    } finally {
      setSuspendingServer(false);
    }
  }

  async function handleUnsuspendServer(srv: AdminServerSummary) {
    const confirmed = await showConfirmDialog({
      title: `Cabut suspend "${srv.name}"?`,
      text: `Server milik ${srv.ownerName} akan kembali diizinkan untuk dijalankan, dikelola filenya, dan diakses lewat API.`,
      confirmText: 'Ya, Cabut Suspend',
      cancelText: 'Batal',
    });
    if (!confirmed) return;

    setBusyServerId(srv.id);
    try {
      const res = await apiFetch<{ server: AdminServerSummary }>(`/api/servers/${srv.id}`, {
        method: 'PATCH',
        body: wrapTransportBody({ action: 'unsuspend' }),
      });
      setServers((prev) =>
        prev.map((s) =>
          s.id === srv.id
            ? { ...s, ...res.server, abuseStrikes: 0, ownerEmail: s.ownerEmail, ownerName: s.ownerName }
            : s
        )
      );
      void showSuccessToast('Suspend server dicabut', srv.name);
    } catch (err) {
      await showErrorAlert(
        'Gagal Mencabut Suspend',
        err instanceof Error ? err.message : 'Terjadi kesalahan saat mengaktifkan kembali server.'
      );
    } finally {
      setBusyServerId(null);
    }
  }

  async function handleClearAbuseStrikes(srv: AdminServerSummary) {
    setBusyServerId(srv.id);
    try {
      await apiFetch('/api/admin/servers', {
        method: 'POST',
        body: wrapTransportBody({
          action: 'clear_abuse_strikes',
          serverId: srv.id,
        }),
      });
      setServers((prev) =>
        prev.map((s) => (s.id === srv.id ? { ...s, abuseStrikes: 0 } : s))
      );
      void showSuccessToast('Strike anti-abuse direset', srv.name);
      void loadSecurityOverviewRef.current(true);
    } catch (err) {
      void showErrorToast(
        'Gagal Mereset Strike',
        err instanceof Error ? err.message : 'Tidak dapat mereset strike server.'
      );
    } finally {
      setBusyServerId(null);
    }
  }

  async function handleCreateAppKey(e: React.FormEvent) {
    e.preventDefault();
    if (appKeyMemo.trim().length < 2) {
      await showErrorAlert('Memo Wajib', 'Masukkan deskripsi/memo key minimal 2 karakter.');
      return;
    }
    const hasAnyPerm = Object.values(appKeyPerms).some((v) => v !== 'none');
    if (!hasAnyPerm) {
      await showErrorAlert('Pilih Izin', 'Minimal satu resource harus memiliki izin Read atau Write.');
      return;
    }

    setCreatingAppKey(true);
    try {
      const res = await apiFetch<{ applicationKey: ApplicationApiKeySummary; rawKey: string }>(
        '/api/admin/api-keys',
        {
          method: 'POST',
          body: wrapTransportBody({
            action: 'create_application_key',
            memo: appKeyMemo.trim(),
            permissions: appKeyPerms,
          }),
        }
      );
      setAppKeys((prev) => [res.applicationKey, ...prev]);
      setRevealedAppKey(res.rawKey);
      setCopiedAppKey(false);
      setAppKeyMemo('');
      setSecurityOverview((prev) =>
        prev
          ? { ...prev, totalApplicationApiKeys: (prev.totalApplicationApiKeys ?? 0) + 1 }
          : prev
      );
      void showSuccessToast('Application API Key dibuat', 'Salin token plta_ sekarang.');
    } catch (err) {
      await showErrorAlert(
        'Gagal Membuat Application API Key',
        err instanceof Error ? err.message : 'Terjadi kesalahan saat membuat token plta_.'
      );
    } finally {
      setCreatingAppKey(false);
    }
  }

  async function handleRevokeAppKey(key: ApplicationApiKeySummary) {
    const confirmed = await showConfirmDialog({
      title: `Cabut Application API key "${key.memo}"?`,
      text: `Integrasi eksternal yang menggunakan token ${key.prefix}... akan langsung kehilangan akses PLTA.`,
      confirmText: 'Ya, Cabut Key',
      cancelText: 'Batal',
      destructive: true,
    });
    if (!confirmed) return;

    setBusyAppKeyId(key.id);
    try {
      await apiFetch('/api/admin/api-keys', {
        method: 'POST',
        body: wrapTransportBody({
          action: 'delete_application_key',
          keyId: key.id,
        }),
      });
      setAppKeys((prev) => prev.filter((item) => item.id !== key.id));
      setSecurityOverview((prev) =>
        prev
          ? {
              ...prev,
              totalApplicationApiKeys: Math.max(0, (prev.totalApplicationApiKeys ?? 1) - 1),
            }
          : prev
      );
      void showSuccessToast('Application API key dicabut', key.memo);
    } catch (err) {
      void showErrorToast(
        'Gagal Mencabut Key',
        err instanceof Error ? err.message : 'Terjadi kesalahan.'
      );
    } finally {
      setBusyAppKeyId(null);
    }
  }

  async function handleUnblockRateLimit(key: string) {
    setUnblockingKey(key);
    try {
      const res = await apiFetch<{
        ok: boolean;
        rateLimits: AdminSecurityOverview['rateLimits'];
        activeBlocks: RateLimitBlockItem[];
      }>('/api/admin/api-keys', {
        method: 'POST',
        body: wrapTransportBody({ action: 'unblock_rate_limit', key }),
      });
      setSecurityOverview((prev) =>
        prev
          ? {
              ...prev,
              rateLimits: res.rateLimits,
              activeBlocks: res.activeBlocks,
            }
          : prev
      );
      void showSuccessToast('Blokir dibuka', key);
    } catch (err) {
      void showErrorToast(
        'Gagal Membuka Blokir',
        err instanceof Error ? err.message : 'Terjadi kesalahan.'
      );
    } finally {
      setUnblockingKey(null);
    }
  }

  async function handleClearAllRateLimits() {
    const confirmed = await showConfirmDialog({
      title: 'Bersihkan seluruh blokir rate-limit?',
      text: 'Semua IP dan akun yang sedang terkena blokir sementara HTTP 429 akan langsung direset.',
      confirmText: 'Ya, Bersihkan Semua',
      cancelText: 'Batal',
    });
    if (!confirmed) return;

    setClearingRateLimits(true);
    try {
      const res = await apiFetch<{
        ok: boolean;
        clearedCount: number;
        rateLimits: AdminSecurityOverview['rateLimits'];
        activeBlocks: RateLimitBlockItem[];
      }>('/api/admin/api-keys', {
        method: 'POST',
        body: wrapTransportBody({ action: 'clear_all_rate_limits' }),
      });
      setSecurityOverview((prev) =>
        prev
          ? {
              ...prev,
              rateLimits: res.rateLimits,
              activeBlocks: res.activeBlocks,
            }
          : prev
      );
      void showSuccessToast('Blokir dibersihkan', `${res.clearedCount} entri direset`);
    } catch (err) {
      void showErrorToast(
        'Gagal Membersihkan Blokir',
        err instanceof Error ? err.message : 'Terjadi kesalahan.'
      );
    } finally {
      setClearingRateLimits(false);
    }
  }

  return (
    <div className="space-y-6 pb-12">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-4 border-b border-zinc-200 dark:border-zinc-800">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-zinc-900 dark:text-zinc-100">
            {section === 'users'
              ? 'Kelola User'
              : section === 'servers'
              ? 'Kelola Server'
              : 'Application API (plta_)'}
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
          <div
            className="flex-1 sm:flex-initial flex items-center gap-1 p-1 rounded bg-zinc-100 dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-800 overflow-x-auto"
            role="tablist"
            aria-label="Bagian Manajemen"
          >
            <Link
              href="/admin/user"
              role="tab"
              aria-selected={section === 'users'}
              className={`flex-1 sm:flex-initial justify-center h-8 px-2.5 sm:px-3 rounded text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                section === 'users'
                  ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xs'
                  : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
              }`}
            >
              <Users className="w-3.5 h-3.5 shrink-0" />
              <span className="tabular-nums">User ({stats.totalUsers})</span>
            </Link>
            <Link
              href="/admin/server"
              role="tab"
              aria-selected={section === 'servers'}
              className={`flex-1 sm:flex-initial justify-center h-8 px-2.5 sm:px-3 rounded text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                section === 'servers'
                  ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xs'
                  : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
              }`}
            >
              <Server className="w-3.5 h-3.5 shrink-0" />
              <span className="tabular-nums">Server ({stats.totalServers})</span>
            </Link>
            <Link
              href="/admin/api"
              role="tab"
              aria-selected={section === 'api'}
              className={`flex-1 sm:flex-initial justify-center h-8 px-2.5 sm:px-3 rounded text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                section === 'api'
                  ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xs'
                  : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
              }`}
            >
              <KeyRound className="w-3.5 h-3.5 shrink-0" />
              <span className="tabular-nums">
                API ({securityOverview?.totalApplicationApiKeys ?? appKeys.length})
              </span>
            </Link>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3">
        <div className="bg-zinc-50 dark:bg-zinc-900/55 border border-zinc-200 dark:border-zinc-800 rounded-lg p-3 sm:p-3.5 min-w-0">
          <div className="text-[11px] text-zinc-500 truncate">Total Akun</div>
          {loading ? (
            <div className="space-y-1.5 mt-1.5">
              <ShimmerBlock className="h-6 w-12" />
              <ShimmerBlock className="h-3 w-28" />
            </div>
          ) : (
            <>
              <div className="text-lg font-bold font-mono tabular-nums mt-0.5 text-zinc-900 dark:text-zinc-100 truncate">
                {stats.totalUsers}
              </div>
              <div className="text-[11px] text-zinc-500 mt-0.5 truncate tabular-nums">
                {stats.adminCount} Admin · {stats.regularUserCount} User
                {stats.suspendedUsersCount > 0 ? ` · ${stats.suspendedUsersCount} Suspend` : ''}
              </div>
            </>
          )}
        </div>

        <div className="bg-zinc-50 dark:bg-zinc-900/55 border border-zinc-200 dark:border-zinc-800 rounded-lg p-3 sm:p-3.5 min-w-0">
          <div className="text-[11px] text-zinc-500 truncate">Total Server</div>
          {loading ? (
            <div className="space-y-1.5 mt-1.5">
              <ShimmerBlock className="h-6 w-12" />
              <ShimmerBlock className="h-3 w-24" />
            </div>
          ) : (
            <>
              <div className="text-lg font-bold font-mono tabular-nums mt-0.5 text-zinc-900 dark:text-zinc-100 truncate">
                {stats.totalServers}
              </div>
              <div className="text-[11px] text-zinc-500 mt-0.5 truncate tabular-nums">
                {stats.runningCount} Berjalan
                {stats.errorCount > 0 ? ` · ${stats.errorCount} Error` : ''}
                {stats.suspendedCount > 0 ? ` · ${stats.suspendedCount} Suspend` : ''}
              </div>
            </>
          )}
        </div>

        <div className="bg-zinc-50 dark:bg-zinc-900/55 border border-zinc-200 dark:border-zinc-800 rounded-lg p-3 sm:p-3.5 min-w-0">
          <div className="text-[11px] text-zinc-500 truncate">Alokasi Memori Aktif</div>
          {loading && !hostInfo ? (
            <div className="space-y-1.5 mt-1.5">
              <ShimmerBlock className="h-6 w-20" />
              <ShimmerBlock className="h-3 w-28" />
            </div>
          ) : (
            <>
              <div className="text-lg font-bold font-mono tabular-nums mt-0.5 text-zinc-900 dark:text-zinc-100 truncate">
                {hostInfo ? `${hostInfo.allocatedMemoryMb} MB` : '—'}
              </div>
              <div className="text-[11px] text-zinc-500 mt-0.5 truncate tabular-nums">
                {hostInfo ? `Tersedia ${hostInfo.availableMemoryMb} MB` : '—'}
              </div>
            </>
          )}
        </div>

        <div className="bg-zinc-50 dark:bg-zinc-900/55 border border-zinc-200 dark:border-zinc-800 rounded-lg p-3 sm:p-3.5 min-w-0">
          <div className="text-[11px] text-zinc-500 truncate">Alokasi CPU Aktif</div>
          {loading && !hostInfo ? (
            <div className="space-y-1.5 mt-1.5">
              <ShimmerBlock className="h-6 w-16" />
              <ShimmerBlock className="h-3 w-24" />
            </div>
          ) : (
            <>
              <div className="text-lg font-bold font-mono tabular-nums mt-0.5 text-zinc-900 dark:text-zinc-100 truncate">
                {hostInfo ? `${hostInfo.allocatedCpuPercent}%` : '—'}
              </div>
              <div className="text-[11px] text-zinc-500 mt-0.5 truncate tabular-nums">
                {hostInfo ? `Tersedia ${hostInfo.availableCpuPercent}%` : '—'}
              </div>
            </>
          )}
        </div>
      </div>

      {section === 'users' ? (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex flex-col sm:flex-row sm:items-center gap-2 flex-1 min-w-0">
              <div className="relative w-full sm:flex-1 sm:min-w-[200px] sm:max-w-sm">
                <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  aria-label="Cari user"
                  value={userSearch}
                  onChange={(e) => setUserSearch(e.target.value)}
                  placeholder="Cari nama atau email user..."
                  className="w-full h-9 pl-8 pr-3 rounded bg-white dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-700 text-xs text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-zinc-500"
                />
              </div>

              <div className="w-full sm:w-auto flex items-center gap-1 p-1 bg-zinc-100 dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-700 rounded">
                {(['all', 'admin', 'user'] as const).map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setRoleFilter(r)}
                    className={`flex-1 sm:flex-initial h-7 px-2.5 text-xs font-medium rounded transition-colors cursor-pointer text-center whitespace-nowrap ${
                      roleFilter === r
                        ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xs'
                        : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                    }`}
                  >
                    {r === 'all' ? 'Semua' : r === 'admin' ? 'Admin' : 'User'}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={filteredUsers.length === 0}
                onClick={handleExportUsersCsv}
                className="h-9 px-3 rounded border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-40 text-xs font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Ekspor CSV</span>
              </button>
              <button
                type="button"
                onClick={openCreateUserModal}
                className="flex-1 sm:flex-initial h-9 px-3.5 rounded bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 hover:opacity-90 text-xs font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <UserPlus className="w-3.5 h-3.5" />
                <span>Tambah User</span>
              </button>
            </div>
          </div>

          <div className="border border-zinc-200 dark:border-zinc-800 rounded-lg overflow-hidden bg-white dark:bg-[#0C0C0E]">
            {loading ? (
              <AdminTableSkeleton section="users" />
            ) : filteredUsers.length === 0 ? (
              <div className="p-10 text-center text-xs text-zinc-500">
                Tidak ada user yang cocok dengan filter.
              </div>
            ) : (
              <>
                <div className="md:hidden divide-y divide-zinc-100 dark:divide-zinc-800/70">
                  {filteredUsers.map((u) => {
                    const isSelf = u.id === currentUser.id;
                    const userBusy = busyUserId === u.id;
                    const deleteBlockReason = getAdminUserDeleteBlockReason(
                      u,
                      currentUser.id,
                      stats.adminCount
                    );
                    return (
                      <div key={u.id} className="p-3.5 space-y-3">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="font-semibold text-xs text-zinc-900 dark:text-zinc-100 flex flex-wrap items-center gap-1.5 min-w-0">
                              <span className="truncate">{u.name}</span>
                              {isSelf && (
                                <span className="text-[10px] font-mono text-cyan-600 dark:text-cyan-400 shrink-0">
                                  · Anda
                                </span>
                              )}
                              {u.suspended && (
                                <span className="text-[10px] font-mono font-semibold uppercase text-red-600 dark:text-red-400 shrink-0">
                                  · SUSPENDED
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] font-mono text-zinc-500 truncate mt-0.5">
                              {u.email}
                            </div>
                            {u.suspended && u.suspendedReason && (
                              <div className="text-[11px] text-red-600 dark:text-red-400 truncate mt-0.5">
                                {u.suspendedReason}
                              </div>
                            )}
                          </div>
                          <span
                            className={`text-[10px] font-mono font-semibold uppercase shrink-0 ${
                              u.role === 'admin'
                                ? 'text-amber-600 dark:text-amber-400'
                                : 'text-zinc-500 dark:text-zinc-400'
                            }`}
                          >
                            {u.role}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-zinc-100 dark:border-zinc-800/70 text-[11px] text-zinc-500">
                          <div className="font-mono tabular-nums">
                            {u.serverCount} server · v{u.tokenVersion ?? 1} · {formatDate(u.createdAt)}
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              disabled={isSelf || userBusy}
                              onClick={() => void handleQuickSuspendUser(u)}
                              title={
                                isSelf
                                  ? 'Tidak dapat men-suspend akun sendiri'
                                  : u.suspended
                                  ? 'Aktifkan kembali akun'
                                  : 'Suspend akun'
                              }
                              aria-label={u.suspended ? `Aktifkan ${u.name}` : `Suspend ${u.name}`}
                              className={`h-7 px-2 rounded border text-xs inline-flex items-center gap-1 cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed ${
                                u.suspended
                                  ? 'border-emerald-500/30 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/10'
                                  : 'border-amber-500/30 text-amber-600 dark:text-amber-400 hover:bg-amber-500/10'
                              }`}
                            >
                              {u.suspended ? <ShieldCheck className="w-3 h-3" /> : <Ban className="w-3 h-3" />}
                              <span>{u.suspended ? 'Aktifkan' : 'Suspend'}</span>
                            </button>
                            <button
                              type="button"
                              disabled={userBusy}
                              onClick={() => void handleRevokeUserSessions(u)}
                              title="Cabut semua sesi aktif"
                              aria-label={`Cabut sesi ${u.name}`}
                              className="w-7 h-7 rounded border border-zinc-200 dark:border-zinc-800 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-600 dark:text-zinc-300 inline-flex items-center justify-center cursor-pointer disabled:opacity-40"
                            >
                              <LogOut className="w-3 h-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() => openEditUser(u)}
                              aria-label={`Edit ${u.name}`}
                              className="h-7 px-2.5 rounded border border-zinc-200 dark:border-zinc-800 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-600 dark:text-zinc-300 text-xs inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Pencil className="w-3 h-3" />
                              <span>Edit</span>
                            </button>
                            <button
                              type="button"
                              disabled={Boolean(deleteBlockReason)}
                              onClick={() => handleDeleteUser(u)}
                              title={deleteBlockReason || 'Hapus user beserta server miliknya'}
                              aria-label={`Hapus ${u.name}`}
                              className="h-7 px-2.5 rounded border border-red-500/30 text-red-600 dark:text-red-400 hover:bg-red-500/10 disabled:opacity-35 disabled:cursor-not-allowed text-xs inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Trash2 className="w-3 h-3" />
                              <span>Hapus</span>
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/60 text-[11px] uppercase tracking-wider text-zinc-500">
                        <th className="py-2.5 px-4 font-semibold">User</th>
                        <th className="py-2.5 px-4 font-semibold">Role &amp; Status</th>
                        <th className="py-2.5 px-4 font-semibold">Server</th>
                        <th className="py-2.5 px-4 font-semibold">Terdaftar</th>
                        <th className="py-2.5 px-4 font-semibold text-right">Aksi</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/70">
                      {filteredUsers.map((u) => {
                        const isSelf = u.id === currentUser.id;
                        const userBusy = busyUserId === u.id;
                        const deleteBlockReason = getAdminUserDeleteBlockReason(
                          u,
                          currentUser.id,
                          stats.adminCount
                        );
                        return (
                          <tr
                            key={u.id}
                            className="hover:bg-zinc-50/80 dark:hover:bg-zinc-900/40 transition-colors"
                          >
                            <td className="py-3 px-4">
                              <div className="font-semibold text-zinc-900 dark:text-zinc-100 flex items-center gap-1.5">
                                <span>{u.name}</span>
                                {isSelf && (
                                  <span className="text-[10px] font-mono text-cyan-600 dark:text-cyan-400">
                                    · Anda
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] font-mono text-zinc-500">{u.email}</div>
                              {u.suspended && u.suspendedReason && (
                                <div className="text-[11px] text-red-600 dark:text-red-400 truncate max-w-xs mt-0.5">
                                  {u.suspendedReason}
                                </div>
                              )}
                            </td>
                            <td className="py-3 px-4 whitespace-nowrap">
                              <div className="flex items-center gap-1.5">
                                <span
                                  className={`text-[11px] font-mono font-semibold uppercase ${
                                    u.role === 'admin'
                                      ? 'text-amber-600 dark:text-amber-400'
                                      : 'text-zinc-500 dark:text-zinc-400'
                                  }`}
                                >
                                  {u.role}
                                </span>
                                {u.suspended ? (
                                  <span className="text-[10px] font-mono font-semibold uppercase text-red-600 dark:text-red-400">
                                    · SUSPENDED
                                  </span>
                                ) : (
                                  <span className="text-[10px] font-mono text-emerald-600 dark:text-emerald-400">
                                    · v{u.tokenVersion ?? 1}
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="py-3 px-4 font-mono tabular-nums text-zinc-700 dark:text-zinc-300">
                              {u.serverCount}
                            </td>
                            <td className="py-3 px-4 text-zinc-500 whitespace-nowrap">
                              {formatDate(u.createdAt)}
                            </td>
                            <td className="py-3 px-4">
                              <div className="flex items-center justify-end gap-1">
                                <button
                                  type="button"
                                  disabled={isSelf || userBusy}
                                  onClick={() => void handleQuickSuspendUser(u)}
                                  title={
                                    isSelf
                                      ? 'Tidak dapat men-suspend akun sendiri'
                                      : u.suspended
                                      ? 'Aktifkan kembali akun'
                                      : 'Suspend akun'
                                  }
                                  aria-label={u.suspended ? `Aktifkan ${u.name}` : `Suspend ${u.name}`}
                                  className={`h-7 px-2 rounded border inline-flex items-center gap-1 cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed ${
                                    u.suspended
                                      ? 'border-emerald-500/30 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/10'
                                      : 'border-amber-500/30 text-amber-600 dark:text-amber-400 hover:bg-amber-500/10'
                                  }`}
                                >
                                  {u.suspended ? <ShieldCheck className="w-3 h-3" /> : <Ban className="w-3 h-3" />}
                                  <span>{u.suspended ? 'Aktifkan' : 'Suspend'}</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={userBusy}
                                  onClick={() => void handleRevokeUserSessions(u)}
                                  title="Cabut seluruh sesi aktif user"
                                  aria-label={`Cabut sesi ${u.name}`}
                                  className="w-7 h-7 rounded border border-zinc-200 dark:border-zinc-800 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-600 dark:text-zinc-300 inline-flex items-center justify-center cursor-pointer disabled:opacity-40"
                                >
                                  <LogOut className="w-3 h-3" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openEditUser(u)}
                                  title="Edit user"
                                  aria-label={`Edit ${u.name}`}
                                  className="h-7 px-2.5 rounded border border-zinc-200 dark:border-zinc-800 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-600 dark:text-zinc-300 inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <Pencil className="w-3 h-3" />
                                  <span>Edit</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={Boolean(deleteBlockReason)}
                                  onClick={() => handleDeleteUser(u)}
                                  title={deleteBlockReason || 'Hapus user beserta server miliknya'}
                                  aria-label={`Hapus ${u.name}`}
                                  className="h-7 px-2.5 rounded border border-red-500/30 text-red-600 dark:text-red-400 hover:bg-red-500/10 disabled:opacity-35 disabled:cursor-not-allowed inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <Trash2 className="w-3 h-3" />
                                  <span>Hapus</span>
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        </div>
      ) : section === 'servers' ? (
        <div className="space-y-4">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex flex-col sm:flex-row sm:items-center gap-2 flex-1 min-w-0">
              <div className="relative w-full sm:flex-1 sm:max-w-sm">
                <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  aria-label="Cari semua server"
                  value={serverSearch}
                  onChange={(e) => setServerSearch(e.target.value)}
                  placeholder="Cari server, pemilik, atau port..."
                  className="w-full h-9 pl-8 pr-3 rounded bg-white dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-700 text-xs text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-zinc-500"
                />
              </div>

              <div className="w-full sm:w-auto flex flex-wrap items-center gap-1 p-1 bg-zinc-100 dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-700 rounded">
                {(
                  [
                    { id: 'all', label: 'Semua' },
                    { id: 'running', label: 'Running' },
                    { id: 'busy', label: 'Starting' },
                    { id: 'stopped', label: 'Stopped' },
                    { id: 'error', label: 'Error' },
                    { id: 'suspended', label: 'Suspended' },
                  ] as const
                ).map((st) => (
                  <button
                    key={st.id}
                    type="button"
                    onClick={() => setStatusFilter(st.id)}
                    className={`flex-1 sm:flex-initial h-7 px-2.5 text-xs font-medium rounded transition-colors cursor-pointer text-center whitespace-nowrap ${
                      statusFilter === st.id
                        ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xs'
                        : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                    }`}
                  >
                    {st.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={stoppedServers.length === 0 || bulkActionBusy !== null}
                onClick={() => void handleBulkPower('start')}
                title="Jalankan semua server yang berhenti"
                className="h-9 px-2.5 rounded border border-emerald-500/30 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/10 disabled:opacity-40 text-xs font-medium inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                <Play className="w-3 h-3" />
                <span>{bulkActionBusy === 'start' ? 'Starting...' : `Start All (${stoppedServers.length})`}</span>
              </button>

              <button
                type="button"
                disabled={runningServers.length === 0 || bulkActionBusy !== null}
                onClick={() => void handleBulkPower('stop')}
                title="Hentikan semua server yang aktif"
                className="h-9 px-2.5 rounded border border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-40 text-xs font-medium inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                <Square className="w-3 h-3" />
                <span>{bulkActionBusy === 'stop' ? 'Stopping...' : `Stop All (${runningServers.length})`}</span>
              </button>

              <button
                type="button"
                disabled={filteredServers.length === 0}
                onClick={handleExportServersCsv}
                className="h-9 px-2.5 rounded border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-40 text-xs font-medium inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">CSV</span>
              </button>

              <button
                type="button"
                onClick={() => setCreateServerOpen(true)}
                className="h-9 px-3.5 rounded bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 hover:opacity-90 text-xs font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Buat Server</span>
              </button>
            </div>
          </div>

          <div className="border border-zinc-200 dark:border-zinc-800 rounded-lg overflow-hidden bg-white dark:bg-[#0C0C0E]">
            {loading ? (
              <AdminTableSkeleton section="servers" />
            ) : filteredServers.length === 0 ? (
              <div className="p-10 text-center text-xs text-zinc-500">
                Tidak ada server yang ditemukan.
              </div>
            ) : (
              <>
                <div className="md:hidden divide-y divide-zinc-100 dark:divide-zinc-800/70">
                  {filteredServers.map((srv) => {
                    const isSuspended = Boolean(srv.suspended);
                    const isRunning = srv.metrics.status === 'running';
                    const isBusy = isBusyServerStatus(srv.metrics.status);
                    const rowBusy = busyServerId === srv.id;
                    const serverHref = `/server/${encodeURIComponent(srv.id)}`;

                    return (
                      <div key={srv.id} className="p-3.5 space-y-3">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <Link
                              href={serverHref}
                              onClick={() => onOpenServer(srv.id)}
                              className="font-semibold text-xs text-zinc-900 dark:text-zinc-100 hover:underline text-left cursor-pointer truncate block max-w-full"
                            >
                              {srv.name}
                            </Link>
                            <div className="text-[11px] font-mono text-zinc-500 truncate mt-0.5">
                              {srv.runtime} · :{srv.port} · {srv.startupCommand}
                            </div>
                            {isSuspended && srv.suspendedReason && (
                              <div className="text-[11px] text-red-600 dark:text-red-400 truncate mt-0.5">
                                {srv.suspendedReason}
                              </div>
                            )}
                          </div>
                          <div className="flex flex-col items-end gap-1 shrink-0">
                            <span
                              className={`text-[10px] font-mono font-semibold uppercase ${
                                isSuspended
                                  ? 'text-red-600 dark:text-red-400'
                                  : isRunning
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : srv.metrics.status === 'error'
                                  ? 'text-red-600 dark:text-red-400'
                                  : isBusy
                                  ? 'text-amber-600 dark:text-amber-400'
                                  : 'text-zinc-500 dark:text-zinc-400'
                              }`}
                            >
                              {isSuspended ? 'SUSPENDED' : srv.metrics.status}
                            </span>
                            {(srv.abuseStrikes ?? 0) > 0 && (
                              <button
                                type="button"
                                disabled={rowBusy}
                                onClick={() => void handleClearAbuseStrikes(srv)}
                                title="Reset strike pelanggaran anti-abuse"
                                className="text-[10px] font-mono text-amber-600 dark:text-amber-400 hover:underline cursor-pointer disabled:opacity-40"
                              >
                                {srv.abuseStrikes}/3 strike · Reset
                              </button>
                            )}
                          </div>
                        </div>

                        <div className="grid grid-cols-2 gap-2 text-[11px] bg-zinc-50 dark:bg-zinc-900/50 border border-zinc-200/80 dark:border-zinc-800/80 rounded p-2">
                          <div className="min-w-0">
                            <div className="text-zinc-500">Pemilik</div>
                            <div className="font-medium text-zinc-800 dark:text-zinc-200 truncate">
                              {srv.ownerName}
                            </div>
                            <div className="font-mono text-zinc-500 truncate">{srv.ownerEmail}</div>
                          </div>
                          <div className="min-w-0 font-mono text-zinc-600 dark:text-zinc-400 tabular-nums">
                            <div className="font-sans text-zinc-500">Resource</div>
                            <div className="truncate">
                              {(Number.isFinite(srv.metrics.memoryMb) ? srv.metrics.memoryMb : 0).toFixed(0)} / {srv.memoryLimitMb} MB
                            </div>
                            <div className="truncate">
                              CPU {(Number.isFinite(srv.metrics.cpuPercent) ? srv.metrics.cpuPercent : 0).toFixed(1)}% / {srv.cpuLimitPercent}%
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center justify-end gap-1.5">
                          {isSuspended ? (
                            <button
                              type="button"
                              disabled={rowBusy}
                              onClick={() => void handleUnsuspendServer(srv)}
                              className="h-7 px-2.5 rounded border border-emerald-500/35 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/10 disabled:opacity-40 text-xs inline-flex items-center gap-1 cursor-pointer"
                            >
                              <ShieldCheck className="w-3 h-3" />
                              <span>Cabut Suspend</span>
                            </button>
                          ) : !isRunning && !isBusy ? (
                            <button
                              type="button"
                              disabled={rowBusy}
                              onClick={() => handlePowerAction(srv.id, 'start')}
                              title="Start server"
                              aria-label={`Start ${srv.name}`}
                              className="h-7 px-2.5 rounded border border-emerald-500/30 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/10 disabled:opacity-40 text-xs inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Play className="w-3 h-3" />
                              <span>Start</span>
                            </button>
                          ) : (
                            <>
                              <button
                                type="button"
                                disabled={rowBusy || isBusy}
                                onClick={() => handlePowerAction(srv.id, 'restart')}
                                title="Restart server"
                                aria-label={`Restart ${srv.name}`}
                                className="w-7 h-7 rounded border border-cyan-500/30 text-cyan-600 dark:text-cyan-400 hover:bg-cyan-500/10 disabled:opacity-40 flex items-center justify-center cursor-pointer"
                              >
                                <RotateCw className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                disabled={rowBusy || srv.metrics.status === 'stopping'}
                                onClick={() => handlePowerAction(srv.id, 'stop')}
                                title="Stop server"
                                aria-label={`Stop ${srv.name}`}
                                className="h-7 px-2.5 rounded border border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-40 text-xs inline-flex items-center gap-1 cursor-pointer"
                              >
                                <Square className="w-3 h-3" />
                                <span>Stop</span>
                              </button>
                              <button
                                type="button"
                                disabled={rowBusy}
                                onClick={() => handlePowerAction(srv.id, 'kill')}
                                title="Kill paksa"
                                aria-label={`Kill ${srv.name}`}
                                className="w-7 h-7 rounded border border-amber-500/30 text-amber-600 dark:text-amber-400 hover:bg-amber-500/10 disabled:opacity-40 flex items-center justify-center cursor-pointer"
                              >
                                <Skull className="w-3 h-3" />
                              </button>
                            </>
                          )}
                          {!isSuspended && (
                            <button
                              type="button"
                              disabled={rowBusy}
                              onClick={() => {
                                setSuspendServerModal(srv);
                                setSuspendReason('');
                              }}
                              title="Suspend server"
                              aria-label={`Suspend ${srv.name}`}
                              className="w-7 h-7 rounded border border-amber-500/30 text-amber-600 dark:text-amber-400 hover:bg-amber-500/10 disabled:opacity-40 flex items-center justify-center cursor-pointer"
                            >
                              <Ban className="w-3 h-3" />
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={rowBusy}
                            onClick={() => {
                              setTransferServer(srv);
                              setTransferOwnerId(srv.ownerId);
                            }}
                            title="Pindah pemilik"
                            aria-label={`Pindah pemilik ${srv.name}`}
                            className="w-7 h-7 rounded border border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-40 flex items-center justify-center cursor-pointer"
                          >
                            <ArrowRightLeft className="w-3 h-3" />
                          </button>
                          <Link
                            href={serverHref}
                            onClick={() => onOpenServer(srv.id)}
                            className="h-7 px-2.5 rounded border border-zinc-200 dark:border-zinc-800 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-700 dark:text-zinc-200 text-xs font-medium inline-flex items-center"
                          >
                            Kelola
                          </Link>
                          <button
                            type="button"
                            disabled={rowBusy}
                            onClick={() => handleDeleteServer(srv)}
                            title="Hapus server"
                            aria-label={`Hapus ${srv.name}`}
                            className="w-7 h-7 rounded border border-red-500/30 text-red-600 dark:text-red-400 hover:bg-red-500/10 disabled:opacity-40 flex items-center justify-center cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/60 text-[11px] uppercase tracking-wider text-zinc-500">
                        <th className="py-2.5 px-4 font-semibold">Server</th>
                        <th className="py-2.5 px-4 font-semibold">Pemilik</th>
                        <th className="py-2.5 px-4 font-semibold">Resource</th>
                        <th className="py-2.5 px-4 font-semibold">Status</th>
                        <th className="py-2.5 px-4 font-semibold text-right">Aksi</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/70">
                      {filteredServers.map((srv) => {
                        const isSuspended = Boolean(srv.suspended);
                        const isRunning = srv.metrics.status === 'running';
                        const isBusy = isBusyServerStatus(srv.metrics.status);
                        const rowBusy = busyServerId === srv.id;
                        const serverHref = `/server/${encodeURIComponent(srv.id)}`;

                        return (
                          <tr
                            key={srv.id}
                            className="hover:bg-zinc-50/80 dark:hover:bg-zinc-900/40 transition-colors"
                          >
                            <td className="py-3 px-4">
                              <Link
                                href={serverHref}
                                onClick={() => onOpenServer(srv.id)}
                                className="font-semibold text-zinc-900 dark:text-zinc-100 hover:underline text-left cursor-pointer"
                              >
                                {srv.name}
                              </Link>
                              <div className="text-[11px] font-mono text-zinc-500 max-w-[240px] lg:max-w-sm truncate">
                                {srv.runtime} · :{srv.port} · {srv.startupCommand}
                              </div>
                              {isSuspended && srv.suspendedReason && (
                                <div className="text-[11px] text-red-600 dark:text-red-400 truncate max-w-xs mt-0.5">
                                  {srv.suspendedReason}
                                </div>
                              )}
                            </td>
                            <td className="py-3 px-4">
                              <div className="font-medium text-zinc-800 dark:text-zinc-200">
                                {srv.ownerName}
                              </div>
                              <div className="text-[11px] font-mono text-zinc-500">
                                {srv.ownerEmail}
                              </div>
                            </td>
                            <td className="py-3 px-4 font-mono text-[11px] text-zinc-600 dark:text-zinc-400 whitespace-nowrap tabular-nums">
                              <div>
                                {(Number.isFinite(srv.metrics.memoryMb) ? srv.metrics.memoryMb : 0).toFixed(0)} / {srv.memoryLimitMb} MB
                              </div>
                              <div>
                                CPU {(Number.isFinite(srv.metrics.cpuPercent) ? srv.metrics.cpuPercent : 0).toFixed(1)}% / {srv.cpuLimitPercent}%
                              </div>
                            </td>
                            <td className="py-3 px-4">
                              <div className="space-y-1">
                                <span
                                  className={`text-[11px] font-mono font-semibold uppercase block ${
                                    isSuspended
                                      ? 'text-red-600 dark:text-red-400'
                                      : isRunning
                                      ? 'text-emerald-600 dark:text-emerald-400'
                                      : srv.metrics.status === 'error'
                                      ? 'text-red-600 dark:text-red-400'
                                      : isBusy
                                      ? 'text-amber-600 dark:text-amber-400'
                                      : 'text-zinc-500 dark:text-zinc-400'
                                  }`}
                                >
                                  {isSuspended ? 'SUSPENDED' : srv.metrics.status}
                                </span>
                                {(srv.abuseStrikes ?? 0) > 0 && (
                                  <button
                                    type="button"
                                    disabled={rowBusy}
                                    onClick={() => void handleClearAbuseStrikes(srv)}
                                    title="Reset strike pelanggaran anti-abuse"
                                    className="text-[10px] font-mono text-amber-600 dark:text-amber-400 hover:underline cursor-pointer disabled:opacity-40 block"
                                  >
                                    {srv.abuseStrikes}/3 strike · Reset
                                  </button>
                                )}
                              </div>
                            </td>
                            <td className="py-3 px-4">
                              <div className="flex items-center justify-end gap-1">
                                {isSuspended ? (
                                  <button
                                    type="button"
                                    disabled={rowBusy}
                                    onClick={() => void handleUnsuspendServer(srv)}
                                    title="Cabut suspend server"
                                    className="h-7 px-2 rounded border border-emerald-500/35 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/10 disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                                  >
                                    <ShieldCheck className="w-3 h-3" />
                                    <span>Unsuspend</span>
                                  </button>
                                ) : !isRunning && !isBusy ? (
                                  <button
                                    type="button"
                                    disabled={rowBusy}
                                    onClick={() => handlePowerAction(srv.id, 'start')}
                                    title="Start server"
                                    aria-label={`Start ${srv.name}`}
                                    className="w-7 h-7 rounded border border-emerald-500/30 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/10 disabled:opacity-40 flex items-center justify-center cursor-pointer"
                                  >
                                    <Play className="w-3 h-3" />
                                  </button>
                                ) : (
                                  <>
                                    <button
                                      type="button"
                                      disabled={rowBusy || isBusy}
                                      onClick={() => handlePowerAction(srv.id, 'restart')}
                                      title="Restart server"
                                      aria-label={`Restart ${srv.name}`}
                                      className="w-7 h-7 rounded border border-cyan-500/30 text-cyan-600 dark:text-cyan-400 hover:bg-cyan-500/10 disabled:opacity-40 flex items-center justify-center cursor-pointer"
                                    >
                                      <RotateCw className="w-3 h-3" />
                                    </button>
                                    <button
                                      type="button"
                                      disabled={rowBusy || srv.metrics.status === 'stopping'}
                                      onClick={() => handlePowerAction(srv.id, 'stop')}
                                      title="Stop server"
                                      aria-label={`Stop ${srv.name}`}
                                      className="w-7 h-7 rounded border border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-40 flex items-center justify-center cursor-pointer"
                                    >
                                      <Square className="w-3 h-3" />
                                    </button>
                                    <button
                                      type="button"
                                      disabled={rowBusy}
                                      onClick={() => handlePowerAction(srv.id, 'kill')}
                                      title="Kill paksa"
                                      aria-label={`Kill ${srv.name}`}
                                      className="w-7 h-7 rounded border border-amber-500/30 text-amber-600 dark:text-amber-400 hover:bg-amber-500/10 disabled:opacity-40 flex items-center justify-center cursor-pointer"
                                    >
                                      <Skull className="w-3 h-3" />
                                    </button>
                                  </>
                                )}
                                {!isSuspended && (
                                  <button
                                    type="button"
                                    disabled={rowBusy}
                                    onClick={() => {
                                      setSuspendServerModal(srv);
                                      setSuspendReason('');
                                    }}
                                    title="Suspend server"
                                    aria-label={`Suspend ${srv.name}`}
                                    className="w-7 h-7 rounded border border-amber-500/30 text-amber-600 dark:text-amber-400 hover:bg-amber-500/10 disabled:opacity-40 flex items-center justify-center cursor-pointer"
                                  >
                                    <Ban className="w-3 h-3" />
                                  </button>
                                )}
                                <button
                                  type="button"
                                  disabled={rowBusy}
                                  onClick={() => {
                                    setTransferServer(srv);
                                    setTransferOwnerId(srv.ownerId);
                                  }}
                                  title="Pindah pemilik"
                                  aria-label={`Pindah pemilik ${srv.name}`}
                                  className="w-7 h-7 rounded border border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-40 flex items-center justify-center cursor-pointer"
                                >
                                  <ArrowRightLeft className="w-3 h-3" />
                                </button>
                                <Link
                                  href={serverHref}
                                  onClick={() => onOpenServer(srv.id)}
                                  className="h-7 px-2.5 rounded border border-zinc-200 dark:border-zinc-800 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-700 dark:text-zinc-200 font-medium inline-flex items-center"
                                >
                                  Kelola
                                </Link>
                                <button
                                  type="button"
                                  disabled={rowBusy}
                                  onClick={() => handleDeleteServer(srv)}
                                  title="Hapus server"
                                  aria-label={`Hapus ${srv.name}`}
                                  className="w-7 h-7 rounded border border-red-500/30 text-red-600 dark:text-red-400 hover:bg-red-500/10 disabled:opacity-40 flex items-center justify-center cursor-pointer"
                                >
                                  <Trash2 className="w-3 h-3" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        </div>
      ) : (
        /* Application API (plta_) Admin Management */
        <div className="space-y-4">
          {revealedAppKey && (
            <div className="bg-emerald-500/10 border border-emerald-500/35 rounded-lg p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                  Application API Key (plta_) Baru Dibuat — Hanya Ditampilkan Sekali
                </span>
                <button
                  type="button"
                  onClick={() => setRevealedAppKey(null)}
                  className="text-[11px] text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 cursor-pointer"
                >
                  Tutup
                </button>
              </div>
              <div className="flex items-center gap-2">
                <code className="flex-1 px-3 py-2 rounded bg-white dark:bg-[#09090B] border border-emerald-500/30 font-mono text-xs text-zinc-900 dark:text-zinc-100 break-all">
                  {revealedAppKey}
                </code>
                <button
                  type="button"
                  onClick={() => {
                    if (typeof navigator !== 'undefined' && navigator.clipboard) {
                      void navigator.clipboard.writeText(revealedAppKey);
                      setCopiedAppKey(true);
                      void showSuccessToast('Token plta_ disalin');
                    }
                  }}
                  className="h-9 px-3 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer shrink-0"
                >
                  {copiedAppKey ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedAppKey ? 'Disalin' : 'Salin'}</span>
                </button>
              </div>
              <p className="text-[11px] text-emerald-800/80 dark:text-emerald-300/80">
                Gunakan token ini khusus untuk endpoint administratif <code className="font-mono">/api/application/*</code>. Token ini tidak berlaku untuk user non-admin.
              </p>
            </div>
          )}

          {/* Create PLTA Key Form */}
          <form
            onSubmit={handleCreateAppKey}
            className="bg-zinc-50 dark:bg-zinc-900/45 border border-zinc-200 dark:border-zinc-800 rounded-lg p-4 space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-zinc-200 dark:border-zinc-800">
              <div className="flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-amber-500 shrink-0" />
                <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-800 dark:text-zinc-200">
                  Buat Application API Key (plta_ — Khusus Admin)
                </h2>
              </div>
              <span className="text-[11px] font-mono text-zinc-500">
                Prefix: plta_ · Matriks izin per resource
              </span>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
              <input
                type="text"
                required
                minLength={2}
                maxLength={80}
                aria-label="Memo Application API key"
                value={appKeyMemo}
                onChange={(e) => setAppKeyMemo(e.target.value)}
                placeholder="Deskripsi/memo, misal: WHMCS Billing Provisioner"
                className="flex-1 h-9 px-3 rounded-md bg-white dark:bg-[#09090B] border border-zinc-300 dark:border-zinc-700 text-xs text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-cyan-600"
              />
              <button
                type="submit"
                disabled={creatingAppKey}
                className="h-9 px-4 rounded-md bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950 hover:opacity-90 disabled:opacity-45 text-xs font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{creatingAppKey ? 'Membuat...' : 'Generate Key plta_'}</span>
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              {APPLICATION_API_RESOURCES.map((resItem) => {
                const currentLevel = appKeyPerms[resItem.id as ApplicationApiResource];
                return (
                  <div
                    key={resItem.id}
                    className="p-3 rounded-md bg-white dark:bg-[#09090B] border border-zinc-200 dark:border-zinc-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                        {resItem.label}
                      </div>
                      <div className="text-[11px] text-zinc-500 leading-snug mt-0.5">
                        {resItem.description}
                      </div>
                    </div>
                    <div
                      className="flex items-center gap-1 p-0.5 rounded bg-zinc-100 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 shrink-0"
                      role="group"
                      aria-label={`Izin ${resItem.label}`}
                    >
                      {(['none', 'read', 'write'] as ApplicationApiAccessLevel[]).map((lvl) => (
                        <button
                          key={lvl}
                          type="button"
                          onClick={() =>
                            setAppKeyPerms((prev) => ({ ...prev, [resItem.id]: lvl }))
                          }
                          className={`h-7 px-2.5 rounded text-[11px] font-mono uppercase cursor-pointer transition-colors ${
                            currentLevel === lvl
                              ? lvl === 'write'
                                ? 'bg-amber-600 text-white font-semibold'
                                : lvl === 'read'
                                ? 'bg-cyan-600 text-white font-semibold'
                                : 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xs'
                              : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200'
                          }`}
                        >
                          {lvl === 'none' ? 'None' : lvl === 'read' ? 'Read' : 'Write'}
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </form>

          {/* Active PLTA Keys List */}
          <div className="border border-zinc-200 dark:border-zinc-800 rounded-lg overflow-hidden bg-white dark:bg-[#0C0C0E]">
            <div className="px-4 py-2.5 bg-zinc-50 dark:bg-zinc-900/60 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-zinc-800 dark:text-zinc-200">
                Application API Keys Aktif ({appKeys.length})
              </span>
              <button
                type="button"
                disabled={loadingAppKeys}
                onClick={() => void loadApplicationApiKeys(false)}
                className="h-7 px-2.5 rounded border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-[11px] font-medium text-zinc-600 dark:text-zinc-300 inline-flex items-center gap-1 cursor-pointer"
              >
                <RefreshCw className={`w-3 h-3 ${loadingAppKeys ? 'animate-spin' : ''}`} />
                <span>Refresh</span>
              </button>
            </div>

            {loadingAppKeys && appKeys.length === 0 ? (
              <div className="p-4 space-y-2.5">
                <ShimmerBlock className="h-10 w-full rounded" />
                <ShimmerBlock className="h-10 w-full rounded" />
              </div>
            ) : appKeys.length === 0 ? (
              <div className="py-10 px-4 text-center text-xs text-zinc-500">
                Belum ada Application API Key (<code className="font-mono">plta_</code>). Buat key di atas untuk otomasi billing atau orchestrator eksternal.
              </div>
            ) : (
              <div className="divide-y divide-zinc-100 dark:divide-zinc-800/70">
                {appKeys.map((k) => (
                  <div
                    key={k.id}
                    className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                          {k.memo}
                        </span>
                        <span className="text-[10px] font-mono font-semibold uppercase text-amber-600 dark:text-amber-400">
                          plta_
                        </span>
                        <code className="text-[11px] font-mono text-zinc-500">
                          {k.prefix}••••••••
                        </code>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] font-mono text-zinc-500">
                        <span>
                          users:{k.permissions.users} · servers:{k.permissions.servers} · nodes:{k.permissions.nodes} · allocations:{k.permissions.allocations}
                        </span>
                        <span>·</span>
                        <span>Dibuat {formatDate(k.createdAt)}</span>
                        <span>·</span>
                        <span>Dipakai: {k.lastUsedAt ? formatDate(k.lastUsedAt) : 'Belum pernah'}</span>
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={busyAppKeyId === k.id}
                      onClick={() => void handleRevokeAppKey(k)}
                      className="h-8 px-2.5 rounded border border-red-500/30 text-red-600 dark:text-red-400 hover:bg-red-500/10 text-xs font-medium inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-45"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Cabut</span>
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* PLTA Endpoint Reference */}
          <div className="border border-zinc-200 dark:border-zinc-800 rounded-lg overflow-hidden bg-white dark:bg-[#0C0C0E]">
            <div className="px-4 py-2.5 bg-zinc-50 dark:bg-zinc-900/60 border-b border-zinc-200 dark:border-zinc-800 flex items-center gap-2">
              <Terminal className="w-3.5 h-3.5 text-amber-500" />
              <span className="text-xs font-semibold text-zinc-800 dark:text-zinc-200">
                Referensi Endpoint PLTA Application API (Khusus Admin)
              </span>
            </div>
            <div className="p-4 space-y-3">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[11px] font-mono text-zinc-600 dark:text-zinc-400">
                <div className="px-2.5 py-1.5 rounded bg-zinc-50 dark:bg-zinc-900/60 border border-zinc-200/80 dark:border-zinc-800/80 truncate">
                  <span className="text-emerald-600 dark:text-emerald-400 font-semibold">GET/POST</span> /api/application/users
                </div>
                <div className="px-2.5 py-1.5 rounded bg-zinc-50 dark:bg-zinc-900/60 border border-zinc-200/80 dark:border-zinc-800/80 truncate">
                  <span className="text-amber-600 dark:text-amber-400 font-semibold">PATCH/DEL</span> /api/application/users/:id
                </div>
                <div className="px-2.5 py-1.5 rounded bg-zinc-50 dark:bg-zinc-900/60 border border-zinc-200/80 dark:border-zinc-800/80 truncate">
                  <span className="text-emerald-600 dark:text-emerald-400 font-semibold">GET/POST</span> /api/application/servers
                </div>
                <div className="px-2.5 py-1.5 rounded bg-zinc-50 dark:bg-zinc-900/60 border border-zinc-200/80 dark:border-zinc-800/80 truncate">
                  <span className="text-amber-600 dark:text-amber-400 font-semibold">PATCH/DEL</span> /api/application/servers/:id
                </div>
                <div className="px-2.5 py-1.5 rounded bg-zinc-50 dark:bg-zinc-900/60 border border-zinc-200/80 dark:border-zinc-800/80 truncate md:col-span-2">
                  <span className="text-cyan-600 dark:text-cyan-400 font-semibold">GET</span> /api/application/nodes (spesifikasi node &amp; alokasi port aktif)
                </div>
              </div>
              <pre className="p-3 rounded-md bg-zinc-950 text-zinc-100 border border-zinc-800 font-mono text-[11px] leading-relaxed overflow-x-auto">
                <code>{`# Suspend / Unsuspend server via PLTA Application API\ncurl -sS -X PATCH -H "Authorization: Bearer plta_YOUR_ADMIN_KEY" \\\n  -H "Content-Type: application/json" \\\n  -d '{"action":"suspend","reason":"Overdue invoice"}' \\\n  "https://panel.domain.com/api/application/servers/SERVER_ID"`}</code>
              </pre>
            </div>
          </div>
        </div>
      )}

      {/* Global Security & Audit Overview */}
      <section className="space-y-4 pt-2 border-t border-zinc-200 dark:border-zinc-800">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-cyan-600 dark:text-cyan-400" />
            <div>
              <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                Keamanan Sistem &amp; Jejak Audit Global
              </h2>
              <p className="text-[11px] text-zinc-500">
                Proteksi brute-force rate-limit, kunci API aktif, dan audit aksi seluruh node panel.
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={loadingSecurity}
            onClick={() => void loadSecurityOverview(false)}
            className="h-8 px-3 rounded border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingSecurity ? 'animate-spin' : ''}`} />
            <span>Segarkan Audit</span>
          </button>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3">
          <div className="bg-zinc-50 dark:bg-zinc-900/55 border border-zinc-200 dark:border-zinc-800 rounded-lg p-3 sm:p-3.5 min-w-0">
            <div className="text-[11px] text-zinc-500 flex items-center gap-1.5">
              <Activity className="w-3 h-3 text-zinc-400" />
              <span className="truncate">Entri Rate-Limit</span>
            </div>
            <div className="text-lg font-bold font-mono tabular-nums mt-0.5 text-zinc-900 dark:text-zinc-100">
              {securityOverview ? securityOverview.rateLimits.activeEntries : '—'}
            </div>
            <div className="text-[11px] text-zinc-500 truncate">Bucket pelacakan aktif</div>
          </div>

          <div className="bg-zinc-50 dark:bg-zinc-900/55 border border-zinc-200 dark:border-zinc-800 rounded-lg p-3 sm:p-3.5 min-w-0">
            <div className="text-[11px] text-zinc-500 flex items-center gap-1.5">
              <ShieldAlert className="w-3 h-3 text-amber-500" />
              <span className="truncate">Blokir Sementara</span>
            </div>
            <div className="text-lg font-bold font-mono tabular-nums mt-0.5 text-zinc-900 dark:text-zinc-100">
              {securityOverview ? securityOverview.rateLimits.activeBlocks : '—'}
            </div>
            <div className="text-[11px] text-zinc-500 truncate">IP/Akun terkunci sementara</div>
          </div>

          <div className="bg-zinc-50 dark:bg-zinc-900/55 border border-zinc-200 dark:border-zinc-800 rounded-lg p-3 sm:p-3.5 min-w-0">
            <div className="text-[11px] text-zinc-500 truncate">Percobaan Diblokir</div>
            <div className="text-lg font-bold font-mono tabular-nums mt-0.5 text-zinc-900 dark:text-zinc-100">
              {securityOverview ? securityOverview.rateLimits.totalBlockedAttempts : '—'}
            </div>
            <div className="text-[11px] text-zinc-500 truncate">Total hit HTTP 429</div>
          </div>

          <div className="bg-zinc-50 dark:bg-zinc-900/55 border border-zinc-200 dark:border-zinc-800 rounded-lg p-3 sm:p-3.5 min-w-0">
            <div className="text-[11px] text-zinc-500 flex items-center gap-1.5">
              <KeyRound className="w-3 h-3 text-cyan-500" />
              <span className="truncate">Kunci API Aktif</span>
            </div>
            <div className="text-lg font-bold font-mono tabular-nums mt-0.5 text-zinc-900 dark:text-zinc-100">
              {securityOverview
                ? securityOverview.totalApiKeys +
                  (securityOverview.totalApplicationApiKeys ?? appKeys.length)
                : '—'}
            </div>
            <div className="text-[11px] text-zinc-500 truncate font-mono tabular-nums">
              {securityOverview
                ? `${securityOverview.totalApiKeys} PLTC · ${
                    securityOverview.totalApplicationApiKeys ?? appKeys.length
                  } PLTA`
                : 'PLTC & PLTA'}
            </div>
          </div>
        </div>

        {/* Proteksi Host & Anti-Abuse Overview */}
        {securityOverview?.abuseGuard && (
          <div className="border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/45 rounded-lg overflow-hidden">
            <div className="px-3.5 py-2.5 border-b border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                <ShieldCheck className="w-4 h-4 text-emerald-500 shrink-0" />
                <span>Proteksi Host VPS &amp; Anti-Abuse Sandbox</span>
              </div>
              <span className="text-[11px] font-mono tabular-nums text-zinc-600 dark:text-zinc-400">
                {securityOverview.abuseGuard.blockedViolationsTotal} pelanggaran diblokir
              </span>
            </div>
            <div className="px-3.5 py-2.5 grid grid-cols-2 lg:grid-cols-4 gap-2 text-[11px] border-b border-zinc-200/70 dark:border-zinc-800/70">
              <div className="min-w-0">
                <div className="text-zinc-500 truncate">Batas Proses / Server</div>
                <div className="font-mono font-semibold text-zinc-900 dark:text-zinc-100 tabular-nums">
                  Max {securityOverview.abuseGuard.limits.maxProcessesPerServer} PID
                </div>
              </div>
              <div className="min-w-0">
                <div className="text-zinc-500 truncate">Kuota Disk Workspace</div>
                <div className="font-mono font-semibold text-zinc-900 dark:text-zinc-100 tabular-nums">
                  {securityOverview.abuseGuard.limits.maxServerDiskMb} MiB
                </div>
              </div>
              <div className="min-w-0">
                <div className="text-zinc-500 truncate">Rate Outbound L4</div>
                <div className="font-mono font-semibold text-zinc-900 dark:text-zinc-100 tabular-nums">
                  {securityOverview.abuseGuard.limits.maxOutboundUdpPps} UDP/s ·{' '}
                  {securityOverview.abuseGuard.limits.maxOutboundTcpCps} TCP/s
                </div>
              </div>
              <div className="min-w-0">
                <div className="text-zinc-500 truncate">Batas Egress &amp; CPU</div>
                <div className="font-mono font-semibold text-zinc-900 dark:text-zinc-100 tabular-nums">
                  {securityOverview.abuseGuard.limits.maxOutboundTxMbps} MiB/s · CPU Throttle
                </div>
              </div>
            </div>
            {securityOverview.abuseGuard.recentIncidents.length > 0 ? (
              <div className="divide-y divide-zinc-200/70 dark:divide-zinc-800/70 max-h-44 overflow-y-auto">
                {securityOverview.abuseGuard.recentIncidents.slice(0, 8).map((inc, idx) => (
                  <div
                    key={`${inc.serverId}-${inc.timestamp}-${idx}`}
                    className="px-3.5 py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-1 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span className="font-mono text-[11px] font-semibold uppercase text-red-600 dark:text-red-400">
                          {inc.category}
                        </span>
                        <Link
                          href={`/server/${encodeURIComponent(inc.serverId)}`}
                          onClick={() => onOpenServer(inc.serverId)}
                          className="font-medium text-zinc-900 dark:text-zinc-100 hover:text-cyan-600 dark:hover:text-cyan-400 hover:underline truncate"
                        >
                          {inc.serverName}
                        </Link>
                        {inc.autoSuspended && (
                          <span className="font-mono text-[11px] font-semibold text-amber-600 dark:text-amber-400">
                            · Auto-Suspended
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-zinc-500 truncate">{inc.detail}</div>
                    </div>
                    <span className="text-[11px] font-mono text-zinc-400 whitespace-nowrap tabular-nums shrink-0">
                      {new Date(inc.timestamp).toLocaleString('id-ID', {
                        dateStyle: 'short',
                        timeStyle: 'medium',
                      })}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="px-3.5 py-2.5 text-[11px] text-zinc-500">
                Belum ada insiden DDoS, crypto-miner, fork bomb, atau abuse CPU/network yang tercatat pada sesi host saat ini.
              </div>
            )}
          </div>
        )}

        {/* Active Rate-Limit Blocks Panel */}
        {securityOverview?.activeBlocks && securityOverview.activeBlocks.length > 0 && (
          <div className="border border-amber-500/30 bg-amber-500/5 rounded-lg overflow-hidden">
            <div className="px-3.5 py-2.5 border-b border-amber-500/20 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-amber-700 dark:text-amber-300">
                <ShieldAlert className="w-4 h-4 text-amber-500" />
                <span>Blokir Rate-Limit Aktif ({securityOverview.activeBlocks.length})</span>
              </div>
              <button
                type="button"
                disabled={clearingRateLimits}
                onClick={() => void handleClearAllRateLimits()}
                className="h-7 px-2.5 rounded border border-amber-500/40 bg-white dark:bg-zinc-900 hover:bg-amber-500/10 text-[11px] font-medium text-amber-700 dark:text-amber-300 inline-flex items-center gap-1 cursor-pointer disabled:opacity-45"
              >
                <Unlock className="w-3 h-3" />
                <span>{clearingRateLimits ? 'Membersihkan...' : 'Bersihkan Semua'}</span>
              </button>
            </div>
            <div className="divide-y divide-amber-500/15">
              {securityOverview.activeBlocks.map((blk) => (
                <div
                  key={blk.key}
                  className="px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-xs"
                >
                  <div className="min-w-0 font-mono text-[11px] text-zinc-800 dark:text-zinc-200 truncate">
                    {blk.key}{' '}
                    <span className="text-zinc-500">
                      · {blk.attempts} percobaan · sisa {blk.remainingSeconds}s
                    </span>
                  </div>
                  <button
                    type="button"
                    disabled={unblockingKey === blk.key}
                    onClick={() => void handleUnblockRateLimit(blk.key)}
                    className="h-7 px-2.5 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer disabled:opacity-45 shrink-0"
                  >
                    <Unlock className="w-3 h-3" />
                    <span>Buka Blokir</span>
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="border border-zinc-200 dark:border-zinc-800 rounded-lg overflow-hidden bg-white dark:bg-[#0C0C0E]">
          <div className="px-3.5 py-2.5 bg-zinc-50 dark:bg-zinc-900/60 border-b border-zinc-200 dark:border-zinc-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="relative flex-1 sm:max-w-xs min-w-0">
              <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                aria-label="Cari audit sistem"
                value={auditSearch}
                onChange={(e) => setAuditSearch(e.target.value)}
                placeholder="Cari aktor, IP, atau aksi..."
                className="w-full h-8 pl-8 pr-3 rounded bg-white dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-700 text-xs focus:outline-none focus:border-zinc-500"
              />
            </div>

            <div className="flex items-center gap-1 overflow-x-auto">
              {(
                [
                  { id: 'all', label: 'Semua' },
                  { id: 'auth', label: 'Auth' },
                  { id: 'security', label: 'Keamanan' },
                  { id: 'admin', label: 'Admin' },
                  { id: 'api', label: 'API' },
                  { id: 'database', label: 'Database' },
                  { id: 'power', label: 'Power' },
                  { id: 'files', label: 'Files' },
                  { id: 'backup', label: 'Backup' },
                ] as const
              ).map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setAuditCategory(cat.id)}
                  className={`h-7 px-2.5 rounded text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    auditCategory === cat.id
                      ? 'bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950'
                      : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-200/70 dark:hover:bg-zinc-800'
                  }`}
                >
                  {cat.label}
                </button>
              ))}
            </div>
          </div>

          {loadingSecurity && !securityOverview ? (
            <div className="p-4 space-y-2.5">
              {[0, 1, 2, 3].map((idx) => (
                <ShimmerBlock key={idx} className="h-9 w-full rounded" />
              ))}
            </div>
          ) : filteredSystemLogs.length === 0 ? (
            <div className="p-8 text-center text-xs text-zinc-500">
              Belum ada aktivitas audit yang cocok dengan filter.
            </div>
          ) : (
            <div className="divide-y divide-zinc-100 dark:divide-zinc-800/70 max-h-80 overflow-y-auto">
              {filteredSystemLogs.slice(0, 40).map((entry) => (
                <div
                  key={entry.id}
                  className="px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 text-xs hover:bg-zinc-50/70 dark:hover:bg-zinc-900/40"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="font-mono text-[11px] uppercase font-semibold text-cyan-600 dark:text-cyan-400">
                        {entry.category}
                      </span>
                      <span className="font-medium text-zinc-900 dark:text-zinc-100">
                        {entry.detail}
                      </span>
                    </div>
                    <div className="text-[11px] font-mono text-zinc-500 truncate">
                      {entry.actorName} ({entry.actorEmail})
                      {entry.serverName ? ` · Server: ${entry.serverName}` : ''}
                    </div>
                  </div>
                  <div className="text-[11px] font-mono text-zinc-400 whitespace-nowrap tabular-nums shrink-0 sm:text-right">
                    <div>{entry.ip}</div>
                    <div>
                      {new Date(entry.timestamp).toLocaleString('id-ID', {
                        dateStyle: 'short',
                        timeStyle: 'medium',
                      })}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      <CreateServerModal
        open={createServerOpen}
        hostInfo={hostInfo}
        isAdmin
        currentUserId={currentUser.id}
        users={users}
        onClose={() => setCreateServerOpen(false)}
        onCreated={() => {
          setCreateServerOpen(false);
        }}
      />

      <AnimatePresence>
        {createUserOpen && (
          <motion.div
            key="create-user-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.14 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-[2px] p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="admin-create-user-title"
            onClick={(e) => {
              if (e.target === e.currentTarget && !savingUser) setCreateUserOpen(false);
            }}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.97, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.97, y: 6 }}
              transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
              className="w-full max-w-md bg-white dark:bg-[#111113] border border-zinc-200 dark:border-zinc-800 rounded-xl overflow-hidden max-h-[92vh] flex flex-col shadow-2xl"
            >
              <div className="px-4 sm:px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between gap-2 shrink-0">
                <h2 id="admin-create-user-title" className="text-sm font-semibold truncate">
                  Tambah User Baru
                </h2>
                <button
                  type="button"
                  disabled={savingUser}
                  onClick={() => setCreateUserOpen(false)}
                  aria-label="Tutup modal tambah user"
                  className="w-8 h-8 rounded-md flex items-center justify-center text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer shrink-0 disabled:opacity-50"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <form onSubmit={handleCreateUser} className="p-4 sm:p-5 space-y-4 overflow-y-auto">
                <div className="space-y-1.5">
                  <label htmlFor="adm-new-name" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Nama Lengkap
                  </label>
                  <input
                    id="adm-new-name"
                    type="text"
                    required
                    minLength={2}
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    className="w-full h-9 px-3 rounded-md bg-transparent border border-zinc-300 dark:border-zinc-800 text-sm focus:outline-none focus:border-zinc-500"
                  />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="adm-new-email" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Email
                  </label>
                  <input
                    id="adm-new-email"
                    type="email"
                    required
                    value={newEmail}
                    onChange={(e) => setNewEmail(e.target.value)}
                    className="w-full h-9 px-3 rounded-md bg-transparent border border-zinc-300 dark:border-zinc-800 text-sm focus:outline-none focus:border-zinc-500"
                  />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="adm-new-pass" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Password
                  </label>
                  <input
                    id="adm-new-pass"
                    type="password"
                    required
                    minLength={6}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Minimal 6 karakter"
                    className="w-full h-9 px-3 rounded-md bg-transparent border border-zinc-300 dark:border-zinc-800 text-sm focus:outline-none focus:border-zinc-500"
                  />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="adm-new-role" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Role
                  </label>
                  <select
                    id="adm-new-role"
                    value={newRole}
                    onChange={(e) => setNewRole(e.target.value as UserRole)}
                    className="w-full h-9 px-3 rounded-md bg-white dark:bg-[#09090B] border border-zinc-300 dark:border-zinc-800 text-xs focus:outline-none focus:border-zinc-500"
                  >
                    <option value="user">User</option>
                    <option value="admin">Admin</option>
                  </select>
                </div>
                <div className="pt-2 flex justify-end gap-2 border-t border-zinc-200 dark:border-zinc-800">
                  <button
                    type="button"
                    disabled={savingUser}
                    onClick={() => setCreateUserOpen(false)}
                    className="h-9 px-3.5 rounded-md border border-zinc-200 dark:border-zinc-800 text-xs font-medium cursor-pointer disabled:opacity-50"
                  >
                    Batal
                  </button>
                  <button
                    type="submit"
                    disabled={savingUser}
                    className="h-9 px-4 rounded-md bg-zinc-950 dark:bg-zinc-100 text-white dark:text-zinc-950 text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{savingUser ? 'Menyimpan...' : 'Simpan User'}</span>
                  </button>
                </div>
              </form>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {editingUser && (
          <motion.div
            key="edit-user-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.14 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-[2px] p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="admin-edit-user-title"
            onClick={(e) => {
              if (e.target === e.currentTarget && !savingUser) setEditingUser(null);
            }}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.97, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.97, y: 6 }}
              transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
              className="w-full max-w-md bg-white dark:bg-[#111113] border border-zinc-200 dark:border-zinc-800 rounded-xl overflow-hidden max-h-[92vh] flex flex-col shadow-2xl"
            >
              <div className="px-4 sm:px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between gap-2 shrink-0">
                <h2 id="admin-edit-user-title" className="text-sm font-semibold truncate">
                  Edit User: {editingUser.name}
                </h2>
                <button
                  type="button"
                  disabled={savingUser}
                  onClick={() => setEditingUser(null)}
                  aria-label="Tutup modal edit user"
                  className="w-8 h-8 rounded-md flex items-center justify-center text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer shrink-0 disabled:opacity-50"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <form onSubmit={handleUpdateUser} className="p-4 sm:p-5 space-y-4 overflow-y-auto">
                <div className="space-y-1.5">
                  <label htmlFor="adm-edit-name" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Nama Lengkap
                  </label>
                  <input
                    id="adm-edit-name"
                    type="text"
                    required
                    minLength={2}
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    className="w-full h-9 px-3 rounded-md bg-transparent border border-zinc-300 dark:border-zinc-800 text-sm focus:outline-none focus:border-zinc-500"
                  />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="adm-edit-email" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Email
                  </label>
                  <input
                    id="adm-edit-email"
                    type="email"
                    required
                    value={editEmail}
                    onChange={(e) => setEditEmail(e.target.value)}
                    className="w-full h-9 px-3 rounded-md bg-transparent border border-zinc-300 dark:border-zinc-800 text-sm focus:outline-none focus:border-zinc-500"
                  />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="adm-edit-role" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Role
                  </label>
                  <select
                    id="adm-edit-role"
                    value={editRole}
                    disabled={editingUser.id === currentUser.id}
                    onChange={(e) => setEditRole(e.target.value as UserRole)}
                    className="w-full h-9 px-3 rounded-md bg-white dark:bg-[#09090B] border border-zinc-300 dark:border-zinc-800 text-xs focus:outline-none focus:border-zinc-500 disabled:opacity-50"
                  >
                    <option value="user">User</option>
                    <option value="admin">Admin</option>
                  </select>
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="adm-edit-pass" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Reset Password (Opsional)
                  </label>
                  <input
                    id="adm-edit-pass"
                    type="password"
                    minLength={6}
                    value={editPassword}
                    onChange={(e) => setEditPassword(e.target.value)}
                    placeholder="Kosongkan jika tidak diubah"
                    className="w-full h-9 px-3 rounded-md bg-transparent border border-zinc-300 dark:border-zinc-800 text-sm focus:outline-none focus:border-zinc-500"
                  />
                </div>
                <div className="p-3 rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/50 space-y-2.5">
                  <label className="flex items-center gap-2 text-xs font-medium text-zinc-800 dark:text-zinc-200 cursor-pointer">
                    <input
                      type="checkbox"
                      disabled={editingUser.id === currentUser.id}
                      checked={editSuspended}
                      onChange={(e) => setEditSuspended(e.target.checked)}
                      className="w-4 h-4 rounded accent-red-600 disabled:opacity-45"
                    />
                    <span>Suspend akun ini (cabut sesi &amp; blokir login)</span>
                  </label>
                  {editSuspended && (
                    <input
                      type="text"
                      disabled={editingUser.id === currentUser.id}
                      value={editSuspendedReason}
                      onChange={(e) => setEditSuspendedReason(e.target.value)}
                      placeholder="Alasan suspend (opsional)"
                      maxLength={200}
                      className="w-full h-8 px-2.5 rounded bg-white dark:bg-[#09090B] border border-zinc-300 dark:border-zinc-700 text-xs focus:outline-none focus:border-red-500 disabled:opacity-45"
                    />
                  )}
                </div>
                <div className="pt-2 flex justify-end gap-2 border-t border-zinc-200 dark:border-zinc-800">
                  <button
                    type="button"
                    disabled={savingUser}
                    onClick={() => setEditingUser(null)}
                    className="h-9 px-3.5 rounded-md border border-zinc-200 dark:border-zinc-800 text-xs font-medium cursor-pointer disabled:opacity-50"
                  >
                    Batal
                  </button>
                  <button
                    type="submit"
                    disabled={savingUser}
                    className="h-9 px-4 rounded-md bg-zinc-950 dark:bg-zinc-100 text-white dark:text-zinc-950 text-xs font-medium disabled:opacity-50 cursor-pointer"
                  >
                    {savingUser ? 'Menyimpan...' : 'Simpan Perubahan'}
                  </button>
                </div>
              </form>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {transferServer && (
          <motion.div
            key="transfer-server-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.14 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-[2px] p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="admin-transfer-title"
            onClick={(e) => {
              if (e.target === e.currentTarget && !transferring) setTransferServer(null);
            }}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.97, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.97, y: 6 }}
              transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
              className="w-full max-w-md bg-white dark:bg-[#111113] border border-zinc-200 dark:border-zinc-800 rounded-xl overflow-hidden max-h-[92vh] flex flex-col shadow-2xl"
            >
              <div className="px-4 sm:px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between gap-2 shrink-0">
                <h2 id="admin-transfer-title" className="text-sm font-semibold truncate">
                  Pindahkan Pemilik: {transferServer.name}
                </h2>
                <button
                  type="button"
                  disabled={transferring}
                  onClick={() => setTransferServer(null)}
                  aria-label="Tutup modal pindah pemilik"
                  className="w-8 h-8 rounded-md flex items-center justify-center text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer shrink-0 disabled:opacity-50"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <form onSubmit={handleTransferServer} className="p-4 sm:p-5 space-y-4 overflow-y-auto">
                <div className="text-xs text-zinc-500">
                  Pemilik saat ini:{' '}
                  <span className="font-medium text-zinc-800 dark:text-zinc-200">
                    {transferServer.ownerName} ({transferServer.ownerEmail})
                  </span>
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="adm-transfer-owner" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Pemilik Baru
                  </label>
                  <select
                    id="adm-transfer-owner"
                    value={transferOwnerId}
                    onChange={(e) => setTransferOwnerId(e.target.value)}
                    className="w-full h-9 px-3 rounded-md bg-white dark:bg-[#09090B] border border-zinc-300 dark:border-zinc-800 text-xs focus:outline-none focus:border-zinc-500"
                  >
                    {users.map((u) => (
                      <option key={u.id} value={u.id} disabled={Boolean(u.suspended)}>
                        {u.name} ({u.email}) — {u.role}
                        {u.suspended ? ' [SUSPENDED]' : ''}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="pt-2 flex justify-end gap-2 border-t border-zinc-200 dark:border-zinc-800">
                  <button
                    type="button"
                    disabled={transferring}
                    onClick={() => setTransferServer(null)}
                    className="h-9 px-3.5 rounded-md border border-zinc-200 dark:border-zinc-800 text-xs font-medium cursor-pointer disabled:opacity-50"
                  >
                    Batal
                  </button>
                  <button
                    type="submit"
                    disabled={
                      transferring ||
                      !transferOwnerId ||
                      transferOwnerId === transferServer.ownerId
                    }
                    className="h-9 px-4 rounded-md bg-zinc-950 dark:bg-zinc-100 text-white dark:text-zinc-950 text-xs font-medium disabled:opacity-50 cursor-pointer"
                  >
                    {transferring ? 'Memindahkan...' : 'Pindahkan'}
                  </button>
                </div>
              </form>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {suspendServerModal && (
          <motion.div
            key="suspend-server-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.14 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-[2px] p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="admin-suspend-title"
            onClick={(e) => {
              if (e.target === e.currentTarget && !suspendingServer) setSuspendServerModal(null);
            }}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.97, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.97, y: 6 }}
              transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
              className="w-full max-w-md bg-white dark:bg-[#111113] border border-zinc-200 dark:border-zinc-800 rounded-xl overflow-hidden max-h-[92vh] flex flex-col shadow-2xl"
            >
              <div className="px-4 sm:px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between gap-2 shrink-0">
                <h2 id="admin-suspend-title" className="text-sm font-semibold truncate">
                  Suspend Server: {suspendServerModal.name}
                </h2>
                <button
                  type="button"
                  disabled={suspendingServer}
                  onClick={() => setSuspendServerModal(null)}
                  aria-label="Tutup modal suspend server"
                  className="w-8 h-8 rounded-md flex items-center justify-center text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer shrink-0 disabled:opacity-50"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <form onSubmit={handleConfirmSuspendServer} className="p-4 sm:p-5 space-y-4 overflow-y-auto">
                <p className="text-xs text-zinc-600 dark:text-zinc-400">
                  Proses server milik{' '}
                  <span className="font-medium text-zinc-900 dark:text-zinc-100">
                    {suspendServerModal.ownerName}
                  </span>{' '}
                  akan dihentikan seketika dan seluruh akses start, file, database, backup, dan jadwal akan dikunci.
                </p>
                <div className="space-y-1.5">
                  <label htmlFor="adm-suspend-reason" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Alasan Suspend (Opsional)
                  </label>
                  <input
                    id="adm-suspend-reason"
                    type="text"
                    maxLength={200}
                    value={suspendReason}
                    onChange={(e) => setSuspendReason(e.target.value)}
                    placeholder="Contoh: Tagihan tertunggak atau melebihi batas kuota"
                    className="w-full h-9 px-3 rounded-md bg-transparent border border-zinc-300 dark:border-zinc-800 text-xs focus:outline-none focus:border-red-500"
                  />
                </div>
                <div className="pt-2 flex justify-end gap-2 border-t border-zinc-200 dark:border-zinc-800">
                  <button
                    type="button"
                    disabled={suspendingServer}
                    onClick={() => setSuspendServerModal(null)}
                    className="h-9 px-3.5 rounded-md border border-zinc-200 dark:border-zinc-800 text-xs font-medium cursor-pointer disabled:opacity-50"
                  >
                    Batal
                  </button>
                  <button
                    type="submit"
                    disabled={suspendingServer}
                    className="h-9 px-4 rounded-md bg-red-600 hover:bg-red-700 text-white text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                  >
                    <Ban className="w-3.5 h-3.5" />
                    <span>{suspendingServer ? 'Men-suspend...' : 'Konfirmasi Suspend'}</span>
                  </button>
                </div>
              </form>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
