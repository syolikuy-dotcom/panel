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
import {
  ZhIconActivity,
  ZhIconCrown,
  ZhIconKey,
  ZhIconOwnerBadge,
  ZhIconServer,
  ZhIconShield,
  ZhIconTerminal,
  ZhIconUsers,
} from './zhaher-icons';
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
      'wanspace-users.csv',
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
      'wanspace-servers.csv',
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
    <div className="space-y-6 pb-12 zh-rise">
      {/* Owner Gold Header Card */}
      <section className="zh-ow-hero">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="zh-ow-crown">
              <ZhIconCrown className="w-6 h-6" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="text-xl sm:text-2xl font-bold tracking-[-0.02em] truncate">
                  {section === 'users'
                    ? 'Kelola User'
                    : section === 'servers'
                    ? 'Kelola Server'
                    : 'Application API (plta_)'}
                </h1>
                <ZhIconOwnerBadge className="w-4 h-4 shrink-0" />
              </div>
              <p className="text-xs sm:text-[13px] font-medium opacity-85 truncate">
                Konsol governance administrator untuk akun pengguna, seluruh instance node, dan kunci integrasi
              </p>
            </div>
          </div>

          <div
            className="zh-seg flex-wrap"
            role="tablist"
            aria-label="Bagian Manajemen"
          >
            <Link
              href="/admin/user"
              role="tab"
              aria-selected={section === 'users'}
              className={`inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1.5 rounded-[12px] text-xs font-bold whitespace-nowrap transition-all ${
                section === 'users'
                  ? 'bg-[rgb(var(--acc))] text-[var(--me-t)] shadow-[0_2px_0_var(--ink),inset_0_0_0_2px_var(--ink)]'
                  : 'text-[#5a4200] hover:text-[#241a00]'
              }`}
            >
              <ZhIconUsers className="w-3.5 h-3.5 shrink-0" />
              <span className="tabular-nums">User ({stats.totalUsers})</span>
            </Link>
            <Link
              href="/admin/server"
              role="tab"
              aria-selected={section === 'servers'}
              className={`inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1.5 rounded-[12px] text-xs font-bold whitespace-nowrap transition-all ${
                section === 'servers'
                  ? 'bg-[rgb(var(--acc))] text-[var(--me-t)] shadow-[0_2px_0_var(--ink),inset_0_0_0_2px_var(--ink)]'
                  : 'text-[#5a4200] hover:text-[#241a00]'
              }`}
            >
              <ZhIconServer className="w-3.5 h-3.5 shrink-0" />
              <span className="tabular-nums">Server ({stats.totalServers})</span>
            </Link>
            <Link
              href="/admin/api"
              role="tab"
              aria-selected={section === 'api'}
              className={`inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1.5 rounded-[12px] text-xs font-bold whitespace-nowrap transition-all ${
                section === 'api'
                  ? 'bg-[rgb(var(--acc))] text-[var(--me-t)] shadow-[0_2px_0_var(--ink),inset_0_0_0_2px_var(--ink)]'
                  : 'text-[#5a4200] hover:text-[#241a00]'
              }`}
            >
              <ZhIconKey className="w-3.5 h-3.5 shrink-0" />
              <span className="tabular-nums">
                API ({securityOverview?.totalApplicationApiKeys ?? appKeys.length})
              </span>
            </Link>
          </div>
        </div>
      </section>

      {/* Overview KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="zh-card p-3.5 sm:p-4 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--dim)] truncate">
              Total Akun
            </span>
            <span className="zh-qi !w-7 !h-7 !rounded-[9px] bg-[var(--sky)]">
              <Users className="w-3.5 h-3.5" />
            </span>
          </div>
          {loading ? (
            <div className="space-y-1.5 mt-2">
              <ShimmerBlock className="h-6 w-12 rounded-[8px]" />
              <ShimmerBlock className="h-3 w-28 rounded-[8px]" />
            </div>
          ) : (
            <>
              <div className="text-xl font-bold font-mono tabular-nums mt-1 text-[var(--text)] truncate">
                {stats.totalUsers}
              </div>
              <div className="text-[11px] font-medium text-[var(--dim)] mt-0.5 truncate tabular-nums">
                {stats.adminCount} Admin · {stats.regularUserCount} User
                {stats.suspendedUsersCount > 0 ? ` · ${stats.suspendedUsersCount} Suspend` : ''}
              </div>
            </>
          )}
        </div>

        <div className="zh-card p-3.5 sm:p-4 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--dim)] truncate">
              Total Server
            </span>
            <span className="zh-qi !w-7 !h-7 !rounded-[9px] bg-[rgb(var(--acc))]">
              <Server className="w-3.5 h-3.5" />
            </span>
          </div>
          {loading ? (
            <div className="space-y-1.5 mt-2">
              <ShimmerBlock className="h-6 w-12 rounded-[8px]" />
              <ShimmerBlock className="h-3 w-24 rounded-[8px]" />
            </div>
          ) : (
            <>
              <div className="text-xl font-bold font-mono tabular-nums mt-1 text-[var(--text)] truncate">
                {stats.totalServers}
              </div>
              <div className="text-[11px] font-medium text-[var(--dim)] mt-0.5 truncate tabular-nums">
                {stats.runningCount} Berjalan
                {stats.errorCount > 0 ? ` · ${stats.errorCount} Error` : ''}
                {stats.suspendedCount > 0 ? ` · ${stats.suspendedCount} Suspend` : ''}
              </div>
            </>
          )}
        </div>

        <div className="zh-card p-3.5 sm:p-4 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--dim)] truncate">
              Alokasi Memori
            </span>
            <span className="zh-qi !w-7 !h-7 !rounded-[9px] bg-[var(--yellow)]">
              <Activity className="w-3.5 h-3.5" />
            </span>
          </div>
          {loading && !hostInfo ? (
            <div className="space-y-1.5 mt-2">
              <ShimmerBlock className="h-6 w-20 rounded-[8px]" />
              <ShimmerBlock className="h-3 w-28 rounded-[8px]" />
            </div>
          ) : (
            <>
              <div className="text-xl font-bold font-mono tabular-nums mt-1 text-[var(--text)] truncate">
                {hostInfo ? `${hostInfo.allocatedMemoryMb} MB` : '—'}
              </div>
              <div className="text-[11px] font-medium text-[var(--dim)] mt-0.5 truncate tabular-nums">
                {hostInfo ? `Tersedia ${hostInfo.availableMemoryMb} MB` : '—'}
              </div>
            </>
          )}
        </div>

        <div className="zh-card p-3.5 sm:p-4 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--dim)] truncate">
              Alokasi CPU
            </span>
            <span className="zh-qi !w-7 !h-7 !rounded-[9px] bg-[var(--pink)]">
              <Activity className="w-3.5 h-3.5" />
            </span>
          </div>
          {loading && !hostInfo ? (
            <div className="space-y-1.5 mt-2">
              <ShimmerBlock className="h-6 w-16 rounded-[8px]" />
              <ShimmerBlock className="h-3 w-24 rounded-[8px]" />
            </div>
          ) : (
            <>
              <div className="text-xl font-bold font-mono tabular-nums mt-1 text-[var(--text)] truncate">
                {hostInfo ? `${hostInfo.allocatedCpuPercent}%` : '—'}
              </div>
              <div className="text-[11px] font-medium text-[var(--dim)] mt-0.5 truncate tabular-nums">
                {hostInfo ? `Tersedia ${hostInfo.availableCpuPercent}%` : '—'}
              </div>
            </>
          )}
        </div>
      </div>

      {section === 'users' ? (
        <div className="space-y-4">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 flex-1 min-w-0">
              <div className="zh-search w-full sm:flex-1 sm:min-w-[200px] sm:max-w-sm">
                <Search className="w-4 h-4 text-[var(--dim)] shrink-0" />
                <input
                  type="search"
                  aria-label="Cari user"
                  value={userSearch}
                  onChange={(e) => setUserSearch(e.target.value)}
                  placeholder="Cari nama atau email user..."
                />
              </div>

              <div className="zh-seg w-full sm:w-auto">
                {(['all', 'admin', 'user'] as const).map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setRoleFilter(r)}
                    className={`flex-1 sm:flex-initial ${roleFilter === r ? 'on' : ''}`}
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
                className="zh-btn sec sm whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Ekspor CSV</span>
              </button>
              <button
                type="button"
                onClick={openCreateUserModal}
                className="zh-btn sm flex-1 sm:flex-initial whitespace-nowrap"
              >
                <UserPlus className="w-3.5 h-3.5" />
                <span>Tambah User</span>
              </button>
            </div>
          </div>

          <div className="zh-card overflow-hidden">
            {loading ? (
              <AdminTableSkeleton section="users" />
            ) : filteredUsers.length === 0 ? (
              <div className="p-10 text-center text-xs font-semibold text-[var(--dim)]">
                Tidak ada user yang cocok dengan filter.
              </div>
            ) : (
              <>
                <div className="md:hidden divide-y-2 divide-dashed divide-[rgb(var(--wpc)/0.14)]">
                  {filteredUsers.map((u) => {
                    const isSelf = u.id === currentUser.id;
                    const userBusy = busyUserId === u.id;
                    const deleteBlockReason = getAdminUserDeleteBlockReason(
                      u,
                      currentUser.id,
                      stats.adminCount
                    );
                    return (
                      <div key={u.id} className="p-4 space-y-3">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="font-bold text-sm text-[var(--text)] flex flex-wrap items-center gap-1.5 min-w-0">
                              <span className="truncate">{u.name}</span>
                              {isSelf && (
                                <span className="zh-tag sky">Anda</span>
                              )}
                              {u.suspended && (
                                <span className="zh-tag red">SUSPENDED</span>
                              )}
                            </div>
                            <div className="text-[11px] font-mono text-[var(--dim)] truncate mt-0.5">
                              {u.email}
                            </div>
                            {u.suspended && u.suspendedReason && (
                              <div className="text-[11px] font-semibold text-[var(--red)] truncate mt-0.5">
                                {u.suspendedReason}
                              </div>
                            )}
                          </div>
                          <span
                            className={`zh-tag shrink-0 ${
                              u.role === 'admin' ? '' : 'card2'
                            }`}
                          >
                            {u.role}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t-2 border-dashed border-[rgb(var(--wpc)/0.14)] text-[11px] text-[var(--dim)]">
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
                              className={`zh-btn xs ${u.suspended ? '' : 'yellow'}`}
                            >
                              {u.suspended ? <ShieldCheck className="w-3.5 h-3.5" /> : <Ban className="w-3.5 h-3.5" />}
                              <span>{u.suspended ? 'Aktifkan' : 'Suspend'}</span>
                            </button>
                            <button
                              type="button"
                              disabled={userBusy}
                              onClick={() => void handleRevokeUserSessions(u)}
                              title="Cabut semua sesi aktif"
                              aria-label={`Cabut sesi ${u.name}`}
                              className="zh-ib !w-8 !h-8 !rounded-[10px]"
                            >
                              <LogOut className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => openEditUser(u)}
                              aria-label={`Edit ${u.name}`}
                              className="zh-btn sec xs"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                              <span>Edit</span>
                            </button>
                            <button
                              type="button"
                              disabled={Boolean(deleteBlockReason)}
                              onClick={() => handleDeleteUser(u)}
                              title={deleteBlockReason || 'Hapus user beserta server miliknya'}
                              aria-label={`Hapus ${u.name}`}
                              className="zh-btn sec red xs"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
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
                      <tr className="border-b-[2px] border-[var(--ink)] bg-[var(--card2)] text-[11px] uppercase tracking-wider text-[var(--dim)]">
                        <th className="py-3 px-4 font-bold">User</th>
                        <th className="py-3 px-4 font-bold">Role &amp; Status</th>
                        <th className="py-3 px-4 font-bold">Server</th>
                        <th className="py-3 px-4 font-bold">Terdaftar</th>
                        <th className="py-3 px-4 font-bold text-right">Aksi</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y-2 divide-dashed divide-[rgb(var(--wpc)/0.14)]">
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
                            className="hover:bg-[var(--card2)] transition-colors"
                          >
                            <td className="py-3 px-4">
                              <div className="font-bold text-sm text-[var(--text)] flex items-center gap-1.5">
                                <span>{u.name}</span>
                                {isSelf && <span className="zh-tag sky">Anda</span>}
                              </div>
                              <div className="text-[11px] font-mono text-[var(--dim)]">{u.email}</div>
                              {u.suspended && u.suspendedReason && (
                                <div className="text-[11px] font-semibold text-[var(--red)] truncate max-w-xs mt-0.5">
                                  {u.suspendedReason}
                                </div>
                              )}
                            </td>
                            <td className="py-3 px-4 whitespace-nowrap">
                              <div className="flex items-center gap-1.5">
                                <span
                                  className={`zh-tag ${
                                    u.role === 'admin' ? '' : 'card2'
                                  }`}
                                >
                                  {u.role}
                                </span>
                                {u.suspended ? (
                                  <span className="zh-tag red">SUSPENDED</span>
                                ) : (
                                  <span className="zh-tag acc font-mono">
                                    v{u.tokenVersion ?? 1}
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="py-3 px-4 font-mono font-bold tabular-nums text-[var(--text)]">
                              {u.serverCount}
                            </td>
                            <td className="py-3 px-4 text-[var(--dim)] font-medium whitespace-nowrap">
                              {formatDate(u.createdAt)}
                            </td>
                            <td className="py-3 px-4">
                              <div className="flex items-center justify-end gap-1.5">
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
                                  className={`zh-btn xs ${u.suspended ? '' : 'yellow'}`}
                                >
                                  {u.suspended ? <ShieldCheck className="w-3.5 h-3.5" /> : <Ban className="w-3.5 h-3.5" />}
                                  <span>{u.suspended ? 'Aktifkan' : 'Suspend'}</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={userBusy}
                                  onClick={() => void handleRevokeUserSessions(u)}
                                  title="Cabut seluruh sesi aktif user"
                                  aria-label={`Cabut sesi ${u.name}`}
                                  className="zh-ib !w-8 !h-8 !rounded-[10px]"
                                >
                                  <LogOut className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openEditUser(u)}
                                  title="Edit user"
                                  aria-label={`Edit ${u.name}`}
                                  className="zh-btn sec xs"
                                >
                                  <Pencil className="w-3.5 h-3.5" />
                                  <span>Edit</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={Boolean(deleteBlockReason)}
                                  onClick={() => handleDeleteUser(u)}
                                  title={deleteBlockReason || 'Hapus user beserta server miliknya'}
                                  aria-label={`Hapus ${u.name}`}
                                  className="zh-btn sec red xs"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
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
          <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
            <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 flex-1 min-w-0">
              <div className="zh-search w-full sm:flex-1 sm:max-w-sm">
                <Search className="w-4 h-4 text-[var(--dim)] shrink-0" />
                <input
                  type="search"
                  aria-label="Cari semua server"
                  value={serverSearch}
                  onChange={(e) => setServerSearch(e.target.value)}
                  placeholder="Cari server, pemilik, atau port..."
                />
              </div>

              <div className="zh-seg w-full sm:w-auto flex-wrap">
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
                    className={`flex-1 sm:flex-initial ${statusFilter === st.id ? 'on' : ''}`}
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
                className="zh-btn sm whitespace-nowrap"
              >
                <Play className="w-3.5 h-3.5" />
                <span>{bulkActionBusy === 'start' ? 'Starting...' : `Start All (${stoppedServers.length})`}</span>
              </button>

              <button
                type="button"
                disabled={runningServers.length === 0 || bulkActionBusy !== null}
                onClick={() => void handleBulkPower('stop')}
                title="Hentikan semua server yang aktif"
                className="zh-btn sec sm whitespace-nowrap"
              >
                <Square className="w-3.5 h-3.5" />
                <span>{bulkActionBusy === 'stop' ? 'Stopping...' : `Stop All (${runningServers.length})`}</span>
              </button>

              <button
                type="button"
                disabled={filteredServers.length === 0}
                onClick={handleExportServersCsv}
                className="zh-btn sec sm whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">CSV</span>
              </button>

              <button
                type="button"
                onClick={() => setCreateServerOpen(true)}
                className="zh-btn sm whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Buat Server</span>
              </button>
            </div>
          </div>

          <div className="zh-card overflow-hidden">
            {loading ? (
              <AdminTableSkeleton section="servers" />
            ) : filteredServers.length === 0 ? (
              <div className="p-10 text-center text-xs font-semibold text-[var(--dim)]">
                Tidak ada server yang ditemukan.
              </div>
            ) : (
              <>
                <div className="md:hidden divide-y-2 divide-dashed divide-[rgb(var(--wpc)/0.14)]">
                  {filteredServers.map((srv) => {
                    const isSuspended = Boolean(srv.suspended);
                    const isRunning = srv.metrics.status === 'running';
                    const isBusy = isBusyServerStatus(srv.metrics.status);
                    const rowBusy = busyServerId === srv.id;
                    const serverHref = `/server/${encodeURIComponent(srv.id)}`;

                    return (
                      <div key={srv.id} className="p-4 space-y-3">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <Link
                              href={serverHref}
                              onClick={() => onOpenServer(srv.id)}
                              className="font-bold text-sm text-[var(--text)] hover:underline text-left cursor-pointer truncate block max-w-full"
                            >
                              {srv.name}
                            </Link>
                            <div className="text-[11px] font-mono text-[var(--dim)] truncate mt-0.5">
                              {srv.runtime} · :{srv.port} · {srv.startupCommand}
                            </div>
                            {isSuspended && srv.suspendedReason && (
                              <div className="text-[11px] font-semibold text-[var(--red)] truncate mt-0.5">
                                {srv.suspendedReason}
                              </div>
                            )}
                          </div>
                          <div className="flex flex-col items-end gap-1 shrink-0">
                            <span
                              className={`zh-tag ${
                                isSuspended || srv.metrics.status === 'error'
                                  ? 'red'
                                  : isRunning
                                  ? 'acc'
                                  : isBusy
                                  ? ''
                                  : 'card2'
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
                                className="zh-tag font-mono cursor-pointer disabled:opacity-40"
                              >
                                {srv.abuseStrikes}/3 strike · Reset
                              </button>
                            )}
                          </div>
                        </div>

                        <div className="zh-card-sm bg-[var(--card2)] grid grid-cols-2 gap-2.5 text-[11px] p-2.5">
                          <div className="min-w-0">
                            <div className="text-[var(--dim)] font-bold uppercase text-[10px]">Pemilik</div>
                            <div className="font-bold text-[var(--text)] truncate mt-0.5">
                              {srv.ownerName}
                            </div>
                            <div className="font-mono text-[var(--dim)] truncate">{srv.ownerEmail}</div>
                          </div>
                          <div className="min-w-0 font-mono text-[var(--text)] tabular-nums">
                            <div className="font-sans text-[var(--dim)] font-bold uppercase text-[10px]">Resource</div>
                            <div className="truncate font-semibold mt-0.5">
                              {(Number.isFinite(srv.metrics.memoryMb) ? srv.metrics.memoryMb : 0).toFixed(0)} / {srv.memoryLimitMb} MB
                            </div>
                            <div className="truncate text-[var(--dim)]">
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
                              className="zh-btn xs"
                            >
                              <ShieldCheck className="w-3.5 h-3.5" />
                              <span>Cabut Suspend</span>
                            </button>
                          ) : !isRunning && !isBusy ? (
                            <button
                              type="button"
                              disabled={rowBusy}
                              onClick={() => handlePowerAction(srv.id, 'start')}
                              title="Start server"
                              aria-label={`Start ${srv.name}`}
                              className="zh-btn xs"
                            >
                              <Play className="w-3.5 h-3.5" />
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
                                className="zh-ib !w-8 !h-8 !rounded-[10px] !bg-[var(--yellow)] !text-[#241a00]"
                              >
                                <RotateCw className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={rowBusy || srv.metrics.status === 'stopping'}
                                onClick={() => handlePowerAction(srv.id, 'stop')}
                                title="Stop server"
                                aria-label={`Stop ${srv.name}`}
                                className="zh-btn sec xs"
                              >
                                <Square className="w-3.5 h-3.5" />
                                <span>Stop</span>
                              </button>
                              <button
                                type="button"
                                disabled={rowBusy}
                                onClick={() => handlePowerAction(srv.id, 'kill')}
                                title="Kill paksa"
                                aria-label={`Kill ${srv.name}`}
                                className="zh-ib !w-8 !h-8 !rounded-[10px] !bg-[var(--red)] !text-white"
                              >
                                <Skull className="w-3.5 h-3.5" />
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
                              className="zh-ib !w-8 !h-8 !rounded-[10px]"
                            >
                              <Ban className="w-3.5 h-3.5" />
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
                            className="zh-ib !w-8 !h-8 !rounded-[10px]"
                          >
                            <ArrowRightLeft className="w-3.5 h-3.5" />
                          </button>
                          <Link
                            href={serverHref}
                            onClick={() => onOpenServer(srv.id)}
                            className="zh-btn sec xs"
                          >
                            Kelola
                          </Link>
                          <button
                            type="button"
                            disabled={rowBusy}
                            onClick={() => handleDeleteServer(srv)}
                            title="Hapus server"
                            aria-label={`Hapus ${srv.name}`}
                            className="zh-ib !w-8 !h-8 !rounded-[10px] text-[var(--red)]"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b-[2px] border-[var(--ink)] bg-[var(--card2)] text-[11px] uppercase tracking-wider text-[var(--dim)]">
                        <th className="py-3 px-4 font-bold">Server</th>
                        <th className="py-3 px-4 font-bold">Pemilik</th>
                        <th className="py-3 px-4 font-bold">Resource</th>
                        <th className="py-3 px-4 font-bold">Status</th>
                        <th className="py-3 px-4 font-bold text-right">Aksi</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y-2 divide-dashed divide-[rgb(var(--wpc)/0.14)]">
                      {filteredServers.map((srv) => {
                        const isSuspended = Boolean(srv.suspended);
                        const isRunning = srv.metrics.status === 'running';
                        const isBusy = isBusyServerStatus(srv.metrics.status);
                        const rowBusy = busyServerId === srv.id;
                        const serverHref = `/server/${encodeURIComponent(srv.id)}`;

                        return (
                          <tr
                            key={srv.id}
                            className="hover:bg-[var(--card2)] transition-colors"
                          >
                            <td className="py-3 px-4">
                              <Link
                                href={serverHref}
                                onClick={() => onOpenServer(srv.id)}
                                className="font-bold text-sm text-[var(--text)] hover:underline text-left cursor-pointer"
                              >
                                {srv.name}
                              </Link>
                              <div className="text-[11px] font-mono text-[var(--dim)] max-w-[240px] lg:max-w-sm truncate">
                                {srv.runtime} · :{srv.port} · {srv.startupCommand}
                              </div>
                              {isSuspended && srv.suspendedReason && (
                                <div className="text-[11px] font-semibold text-[var(--red)] truncate max-w-xs mt-0.5">
                                  {srv.suspendedReason}
                                </div>
                              )}
                            </td>
                            <td className="py-3 px-4">
                              <div className="font-bold text-[var(--text)]">
                                {srv.ownerName}
                              </div>
                              <div className="text-[11px] font-mono text-[var(--dim)]">
                                {srv.ownerEmail}
                              </div>
                            </td>
                            <td className="py-3 px-4 font-mono text-[11px] text-[var(--text)] whitespace-nowrap tabular-nums">
                              <div className="font-semibold">
                                {(Number.isFinite(srv.metrics.memoryMb) ? srv.metrics.memoryMb : 0).toFixed(0)} / {srv.memoryLimitMb} MB
                              </div>
                              <div className="text-[var(--dim)]">
                                CPU {(Number.isFinite(srv.metrics.cpuPercent) ? srv.metrics.cpuPercent : 0).toFixed(1)}% / {srv.cpuLimitPercent}%
                              </div>
                            </td>
                            <td className="py-3 px-4">
                              <div className="space-y-1">
                                <span
                                  className={`zh-tag ${
                                    isSuspended || srv.metrics.status === 'error'
                                      ? 'red'
                                      : isRunning
                                      ? 'acc'
                                      : isBusy
                                      ? ''
                                      : 'card2'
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
                                    className="text-[10px] font-mono font-bold text-[var(--red)] hover:underline cursor-pointer disabled:opacity-40 block"
                                  >
                                    {srv.abuseStrikes}/3 strike · Reset
                                  </button>
                                )}
                              </div>
                            </td>
                            <td className="py-3 px-4">
                              <div className="flex items-center justify-end gap-1.5">
                                {isSuspended ? (
                                  <button
                                    type="button"
                                    disabled={rowBusy}
                                    onClick={() => void handleUnsuspendServer(srv)}
                                    title="Cabut suspend server"
                                    className="zh-btn xs whitespace-nowrap"
                                  >
                                    <ShieldCheck className="w-3.5 h-3.5" />
                                    <span>Unsuspend</span>
                                  </button>
                                ) : !isRunning && !isBusy ? (
                                  <button
                                    type="button"
                                    disabled={rowBusy}
                                    onClick={() => handlePowerAction(srv.id, 'start')}
                                    title="Start server"
                                    aria-label={`Start ${srv.name}`}
                                    className="zh-ib !w-8 !h-8 !rounded-[10px] !bg-[rgb(var(--acc))] !text-[var(--me-t)]"
                                  >
                                    <Play className="w-3.5 h-3.5" />
                                  </button>
                                ) : (
                                  <>
                                    <button
                                      type="button"
                                      disabled={rowBusy || isBusy}
                                      onClick={() => handlePowerAction(srv.id, 'restart')}
                                      title="Restart server"
                                      aria-label={`Restart ${srv.name}`}
                                      className="zh-ib !w-8 !h-8 !rounded-[10px] !bg-[var(--yellow)] !text-[#241a00]"
                                    >
                                      <RotateCw className="w-3.5 h-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      disabled={rowBusy || srv.metrics.status === 'stopping'}
                                      onClick={() => handlePowerAction(srv.id, 'stop')}
                                      title="Stop server"
                                      aria-label={`Stop ${srv.name}`}
                                      className="zh-ib !w-8 !h-8 !rounded-[10px]"
                                    >
                                      <Square className="w-3.5 h-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      disabled={rowBusy}
                                      onClick={() => handlePowerAction(srv.id, 'kill')}
                                      title="Kill paksa"
                                      aria-label={`Kill ${srv.name}`}
                                      className="zh-ib !w-8 !h-8 !rounded-[10px] !bg-[var(--red)] !text-white"
                                    >
                                      <Skull className="w-3.5 h-3.5" />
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
                                    className="zh-ib !w-8 !h-8 !rounded-[10px]"
                                  >
                                    <Ban className="w-3.5 h-3.5" />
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
                                  className="zh-ib !w-8 !h-8 !rounded-[10px]"
                                >
                                  <ArrowRightLeft className="w-3.5 h-3.5" />
                                </button>
                                <Link
                                  href={serverHref}
                                  onClick={() => onOpenServer(srv.id)}
                                  className="zh-btn sec xs"
                                >
                                  Kelola
                                </Link>
                                <button
                                  type="button"
                                  disabled={rowBusy}
                                  onClick={() => handleDeleteServer(srv)}
                                  title="Hapus server"
                                  aria-label={`Hapus ${srv.name}`}
                                  className="zh-ib !w-8 !h-8 !rounded-[10px] text-[var(--red)]"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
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
            <div className="zh-card p-4 sm:p-5 space-y-3 bg-[rgb(var(--acc)/0.16)]">
              <div className="flex items-center justify-between gap-2">
                <span className="zh-tag acc">
                  Application API Key (plta_) Baru Dibuat — Hanya Ditampilkan Sekali
                </span>
                <button
                  type="button"
                  onClick={() => setRevealedAppKey(null)}
                  className="zh-btn sec xs"
                >
                  Tutup
                </button>
              </div>
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
                <code className="flex-1 px-3.5 py-2.5 rounded-[14px] bg-[var(--card)] border-[2.5px] border-[var(--ink)] font-mono text-xs text-[var(--text)] break-all">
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
                  className="zh-btn sm shrink-0"
                >
                  {copiedAppKey ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                  <span>{copiedAppKey ? 'Disalin' : 'Salin'}</span>
                </button>
              </div>
              <p className="text-xs text-[var(--text)]">
                Gunakan token ini khusus untuk endpoint administratif <code className="font-mono font-bold">/api/application/*</code>. Token ini tidak berlaku untuk user non-admin.
              </p>
            </div>
          )}

          {/* Create PLTA Key Form */}
          <form onSubmit={handleCreateAppKey} className="zh-card p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b-2 border-dashed border-[rgb(var(--wpc)/0.16)]">
              <div className="flex items-center gap-2">
                <ZhIconKey className="w-4 h-4 shrink-0" />
                <h2 className="text-xs font-bold uppercase tracking-wider text-[var(--text)]">
                  Buat Application API Key (plta_ — Khusus Admin)
                </h2>
              </div>
              <span className="zh-tag font-mono">
                Prefix: plta_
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
                className="zh-inp flex-1"
              />
              <button
                type="submit"
                disabled={creatingAppKey}
                className="zh-btn sm whitespace-nowrap shrink-0"
              >
                <Plus className="w-4 h-4" />
                <span>{creatingAppKey ? 'Membuat...' : 'Generate Key plta_'}</span>
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {APPLICATION_API_RESOURCES.map((resItem) => {
                const currentLevel = appKeyPerms[resItem.id as ApplicationApiResource];
                return (
                  <div
                    key={resItem.id}
                    className="zh-card-sm bg-[var(--card2)] p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-[var(--text)]">
                        {resItem.label}
                      </div>
                      <div className="text-[11px] text-[var(--dim)] leading-snug mt-0.5">
                        {resItem.description}
                      </div>
                    </div>
                    <div
                      className="zh-seg shrink-0"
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
                          className={`font-mono uppercase !text-[11px] !px-2.5 !min-h-[30px] ${
                            currentLevel === lvl ? 'on' : ''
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
          <div className="zh-card overflow-hidden">
            <div className="px-4 sm:px-5 py-3.5 bg-[var(--card2)] border-b-[2.5px] border-[var(--ink)] flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-[var(--dim)]" />
                <span className="text-xs font-bold uppercase tracking-wider text-[var(--text)]">
                  Application API Keys Aktif ({appKeys.length})
                </span>
              </div>
              <button
                type="button"
                disabled={loadingAppKeys}
                onClick={() => void loadApplicationApiKeys(false)}
                className="zh-btn sec xs"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingAppKeys ? 'animate-spin' : ''}`} />
                <span>Refresh</span>
              </button>
            </div>

            {loadingAppKeys && appKeys.length === 0 ? (
              <div className="p-4 space-y-2.5">
                <ShimmerBlock className="h-12 w-full rounded-[12px]" />
                <ShimmerBlock className="h-12 w-full rounded-[12px]" />
              </div>
            ) : appKeys.length === 0 ? (
              <div className="py-10 px-4 text-center text-xs font-semibold text-[var(--dim)]">
                Belum ada Application API Key (<code className="font-mono font-bold">plta_</code>). Buat key di atas untuk otomasi billing atau orchestrator eksternal.
              </div>
            ) : (
              <div className="divide-y-2 divide-dashed divide-[rgb(var(--wpc)/0.14)]">
                {appKeys.map((k) => (
                  <div
                    key={k.id}
                    className="px-4 sm:px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-bold text-[var(--text)]">
                          {k.memo}
                        </span>
                        <span className="zh-tag font-mono">
                          plta_
                        </span>
                        <code className="text-[11px] font-mono text-[var(--dim)]">
                          {k.prefix}••••••••
                        </code>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] font-mono text-[var(--dim)]">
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

          {/* PLTA Endpoint Reference */}
          <div className="zh-card overflow-hidden">
            <div className="px-4 sm:px-5 py-3.5 bg-[var(--card2)] border-b-[2.5px] border-[var(--ink)] flex items-center gap-2">
              <ZhIconTerminal className="w-4 h-4 shrink-0" />
              <span className="text-xs font-bold uppercase tracking-wider text-[var(--text)]">
                Referensi Endpoint PLTA Application API (Khusus Admin)
              </span>
            </div>
            <div className="p-4 sm:p-5 space-y-3.5">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 text-[11px] font-mono">
                <div className="zh-card-sm bg-[var(--card2)] px-3 py-2 truncate">
                  <span className="text-[var(--ok)] font-bold">GET/POST</span> /api/application/users
                </div>
                <div className="zh-card-sm bg-[var(--card2)] px-3 py-2 truncate">
                  <span className="text-[var(--blue)] font-bold">PATCH/DEL</span> /api/application/users/:id
                </div>
                <div className="zh-card-sm bg-[var(--card2)] px-3 py-2 truncate">
                  <span className="text-[var(--ok)] font-bold">GET/POST</span> /api/application/servers
                </div>
                <div className="zh-card-sm bg-[var(--card2)] px-3 py-2 truncate">
                  <span className="text-[var(--blue)] font-bold">PATCH/DEL</span> /api/application/servers/:id
                </div>
                <div className="zh-card-sm bg-[var(--card2)] px-3 py-2 truncate md:col-span-2">
                  <span className="text-[var(--ok)] font-bold">GET</span> /api/application/nodes (spesifikasi node &amp; alokasi port aktif)
                </div>
              </div>
              <pre className="p-4 rounded-[16px] bg-[#0b1024] text-[#edf2ff] border-[2.5px] border-[var(--ink)] shadow-[var(--sh-s)] font-mono text-[11px] leading-relaxed overflow-x-auto">
                <code>{`# Suspend / Unsuspend server via PLTA Application API\ncurl -sS -X PATCH -H "Authorization: Bearer plta_YOUR_ADMIN_KEY" \\\n  -H "Content-Type: application/json" \\\n  -d '{"action":"suspend","reason":"Overdue invoice"}' \\\n  "https://panel.wanspace.biz.id/api/application/servers/SERVER_ID"`}</code>
              </pre>
            </div>
          </div>
        </div>
      )}

      {/* Global Security & Audit Overview */}
      <section className="space-y-4 pt-3 border-t-2 border-dashed border-[rgb(var(--wpc)/0.16)]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="zh-qi !w-9 !h-9 !rounded-[11px] bg-[var(--sky)]">
              <ZhIconShield className="w-4 h-4" />
            </span>
            <div>
              <h2 className="text-sm sm:text-base font-bold text-[var(--text)]">
                Keamanan Sistem &amp; Jejak Audit Global
              </h2>
              <p className="text-xs text-[var(--dim)]">
                Proteksi brute-force rate-limit, kunci API aktif, dan audit aksi seluruh node panel.
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={loadingSecurity}
            onClick={() => void loadSecurityOverview(false)}
            className="zh-btn sec sm"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingSecurity ? 'animate-spin' : ''}`} />
            <span>Segarkan Audit</span>
          </button>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="zh-card p-3.5 sm:p-4 min-w-0">
            <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--dim)] flex items-center gap-1.5">
              <Activity className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">Entri Rate-Limit</span>
            </div>
            <div className="text-xl font-bold font-mono tabular-nums mt-1 text-[var(--text)]">
              {securityOverview ? securityOverview.rateLimits.activeEntries : '—'}
            </div>
            <div className="text-[11px] text-[var(--dim)] truncate">Bucket pelacakan aktif</div>
          </div>

          <div className="zh-card p-3.5 sm:p-4 min-w-0">
            <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--dim)] flex items-center gap-1.5">
              <ShieldAlert className="w-3.5 h-3.5 text-[var(--red)] shrink-0" />
              <span className="truncate">Blokir Sementara</span>
            </div>
            <div className="text-xl font-bold font-mono tabular-nums mt-1 text-[var(--text)]">
              {securityOverview ? securityOverview.rateLimits.activeBlocks : '—'}
            </div>
            <div className="text-[11px] text-[var(--dim)] truncate">IP/Akun terkunci sementara</div>
          </div>

          <div className="zh-card p-3.5 sm:p-4 min-w-0">
            <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--dim)] truncate">
              Percobaan Diblokir
            </div>
            <div className="text-xl font-bold font-mono tabular-nums mt-1 text-[var(--text)]">
              {securityOverview ? securityOverview.rateLimits.totalBlockedAttempts : '—'}
            </div>
            <div className="text-[11px] text-[var(--dim)] truncate">Total hit HTTP 429</div>
          </div>

          <div className="zh-card p-3.5 sm:p-4 min-w-0">
            <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--dim)] flex items-center gap-1.5">
              <KeyRound className="w-3.5 h-3.5 text-[var(--ok)] shrink-0" />
              <span className="truncate">Kunci API Aktif</span>
            </div>
            <div className="text-xl font-bold font-mono tabular-nums mt-1 text-[var(--text)]">
              {securityOverview
                ? securityOverview.totalApiKeys +
                  (securityOverview.totalApplicationApiKeys ?? appKeys.length)
                : '—'}
            </div>
            <div className="text-[11px] text-[var(--dim)] truncate font-mono tabular-nums">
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
          <div className="zh-card overflow-hidden">
            <div className="px-4 sm:px-5 py-3.5 bg-[var(--card2)] border-b-[2.5px] border-[var(--ink)] flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[var(--text)]">
                <ShieldCheck className="w-4 h-4 text-[var(--ok)] shrink-0" />
                <span>Proteksi Host VPS &amp; Anti-Abuse Sandbox</span>
              </div>
              <span className="zh-tag card2 font-mono tabular-nums">
                {securityOverview.abuseGuard.blockedViolationsTotal} pelanggaran diblokir
              </span>
            </div>
            <div className="px-4 sm:px-5 py-3 grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs border-b-2 border-dashed border-[rgb(var(--wpc)/0.14)]">
              <div className="min-w-0">
                <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--dim)] truncate">
                  Batas Proses / Server
                </div>
                <div className="font-mono font-bold text-[var(--text)] tabular-nums mt-0.5">
                  Max {securityOverview.abuseGuard.limits.maxProcessesPerServer} PID
                </div>
              </div>
              <div className="min-w-0">
                <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--dim)] truncate">
                  Kuota Disk Workspace
                </div>
                <div className="font-mono font-bold text-[var(--text)] tabular-nums mt-0.5">
                  {securityOverview.abuseGuard.limits.maxServerDiskMb} MiB
                </div>
              </div>
              <div className="min-w-0">
                <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--dim)] truncate">
                  Rate Outbound L4
                </div>
                <div className="font-mono font-bold text-[var(--text)] tabular-nums mt-0.5">
                  {securityOverview.abuseGuard.limits.maxOutboundUdpPps} UDP/s ·{' '}
                  {securityOverview.abuseGuard.limits.maxOutboundTcpCps} TCP/s
                </div>
              </div>
              <div className="min-w-0">
                <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--dim)] truncate">
                  Batas Egress &amp; CPU
                </div>
                <div className="font-mono font-bold text-[var(--text)] tabular-nums mt-0.5">
                  {securityOverview.abuseGuard.limits.maxOutboundTxMbps} MiB/s · CPU Throttle
                </div>
              </div>
            </div>
            {securityOverview.abuseGuard.recentIncidents.length > 0 ? (
              <div className="divide-y-2 divide-dashed divide-[rgb(var(--wpc)/0.14)] max-h-48 overflow-y-auto">
                {securityOverview.abuseGuard.recentIncidents.slice(0, 8).map((inc, idx) => (
                  <div
                    key={`${inc.serverId}-${inc.timestamp}-${idx}`}
                    className="px-4 sm:px-5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="zh-tag red font-mono">
                          {inc.category}
                        </span>
                        <Link
                          href={`/server/${encodeURIComponent(inc.serverId)}`}
                          onClick={() => onOpenServer(inc.serverId)}
                          className="font-bold text-[var(--text)] hover:underline truncate"
                        >
                          {inc.serverName}
                        </Link>
                        {inc.autoSuspended && (
                          <span className="zh-tag font-mono">
                            Auto-Suspended
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-[var(--dim)] truncate mt-0.5">{inc.detail}</div>
                    </div>
                    <span className="text-[11px] font-mono text-[var(--dim)] whitespace-nowrap tabular-nums shrink-0">
                      {new Date(inc.timestamp).toLocaleString('id-ID', {
                        dateStyle: 'short',
                        timeStyle: 'medium',
                      })}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="px-4 sm:px-5 py-3 text-xs font-medium text-[var(--dim)]">
                Belum ada insiden DDoS, crypto-miner, fork bomb, atau abuse CPU/network yang tercatat pada sesi host saat ini.
              </div>
            )}
          </div>
        )}

        {/* Active Rate-Limit Blocks Panel */}
        {securityOverview?.activeBlocks && securityOverview.activeBlocks.length > 0 && (
          <div className="zh-card overflow-hidden">
            <div className="px-4 sm:px-5 py-3 bg-[#fff0c2] dark:bg-[#3d3418] border-b-[2.5px] border-[var(--ink)] flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-bold text-[#3d2c00] dark:text-[#ffe9a8]">
                <ShieldAlert className="w-4 h-4 shrink-0" />
                <span>Blokir Rate-Limit Aktif ({securityOverview.activeBlocks.length})</span>
              </div>
              <button
                type="button"
                disabled={clearingRateLimits}
                onClick={() => void handleClearAllRateLimits()}
                className="zh-btn sec xs"
              >
                <Unlock className="w-3.5 h-3.5" />
                <span>{clearingRateLimits ? 'Membersihkan...' : 'Bersihkan Semua'}</span>
              </button>
            </div>
            <div className="divide-y-2 divide-dashed divide-[rgb(var(--wpc)/0.14)]">
              {securityOverview.activeBlocks.map((blk) => (
                <div
                  key={blk.key}
                  className="px-4 sm:px-5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
                >
                  <div className="min-w-0 font-mono text-[11px] text-[var(--text)] truncate">
                    {blk.key}{' '}
                    <span className="text-[var(--dim)]">
                      · {blk.attempts} percobaan · sisa {blk.remainingSeconds}s
                    </span>
                  </div>
                  <button
                    type="button"
                    disabled={unblockingKey === blk.key}
                    onClick={() => void handleUnblockRateLimit(blk.key)}
                    className="zh-btn sec xs shrink-0"
                  >
                    <Unlock className="w-3.5 h-3.5" />
                    <span>Buka Blokir</span>
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="zh-card overflow-hidden">
          <div className="px-4 sm:px-5 py-3.5 bg-[var(--card2)] border-b-[2.5px] border-[var(--ink)] flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="zh-search flex-1 lg:max-w-xs min-w-0">
              <Search className="w-4 h-4 text-[var(--dim)] shrink-0" />
              <input
                type="search"
                aria-label="Cari audit sistem"
                value={auditSearch}
                onChange={(e) => setAuditSearch(e.target.value)}
                placeholder="Cari aktor, IP, atau aksi..."
              />
            </div>

            <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
              {(
                [
                  { id: 'all', label: 'Semua' },
                  { id: 'auth', label: 'Auth' },
                  { id: 'security', label: 'Keamanan' },
                  { id: 'admin', label: 'Admin' },
                  { id: 'api', label: 'API' },
                  { id: 'power', label: 'Power' },
                  { id: 'files', label: 'Files' },
                ] as const
              ).map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setAuditCategory(cat.id)}
                  className={`zh-chip ${auditCategory === cat.id ? 'on' : ''}`}
                >
                  {cat.label}
                </button>
              ))}
            </div>
          </div>

          {loadingSecurity && !securityOverview ? (
            <div className="p-4 space-y-2.5">
              {[0, 1, 2, 3].map((idx) => (
                <ShimmerBlock key={idx} className="h-10 w-full rounded-[12px]" />
              ))}
            </div>
          ) : filteredSystemLogs.length === 0 ? (
            <div className="p-8 text-center text-xs font-semibold text-[var(--dim)]">
              Belum ada aktivitas audit yang cocok dengan filter.
            </div>
          ) : (
            <div className="divide-y-2 divide-dashed divide-[rgb(var(--wpc)/0.14)] max-h-80 overflow-y-auto">
              {filteredSystemLogs.slice(0, 40).map((entry) => (
                <div
                  key={entry.id}
                  className="px-4 sm:px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs hover:bg-[var(--card2)] transition-colors"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="zh-tag sky font-mono">
                        {entry.category}
                      </span>
                      <span className="font-bold text-[var(--text)]">
                        {entry.detail}
                      </span>
                    </div>
                    <div className="text-[11px] font-mono text-[var(--dim)] truncate">
                      {entry.actorName} ({entry.actorEmail})
                      {entry.serverName ? ` · Server: ${entry.serverName}` : ''}
                    </div>
                  </div>
                  <div className="text-[11px] font-mono text-[var(--dim)] whitespace-nowrap tabular-nums shrink-0 sm:text-right">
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

      {/* Create User Modal */}
      <AnimatePresence>
        {createUserOpen && (
          <motion.div
            key="create-user-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.14 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-[3px] p-4"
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
              className="zh-card-lg w-full max-w-md bg-[var(--card)] overflow-hidden max-h-[92vh] flex flex-col"
            >
              <div className="px-5 py-4 border-b-[2.5px] border-[var(--ink)] bg-[var(--card2)] flex items-center justify-between gap-2 shrink-0">
                <h2 id="admin-create-user-title" className="text-base font-bold text-[var(--text)] truncate">
                  Tambah User Baru
                </h2>
                <button
                  type="button"
                  disabled={savingUser}
                  onClick={() => setCreateUserOpen(false)}
                  aria-label="Tutup modal tambah user"
                  className="zh-ib !w-9 !h-9 !rounded-[11px]"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <form onSubmit={handleCreateUser} className="p-5 space-y-4 overflow-y-auto">
                <div className="space-y-1.5">
                  <label htmlFor="adm-new-name" className="block text-xs font-bold uppercase tracking-wider text-[var(--dim)]">
                    Nama Lengkap
                  </label>
                  <input
                    id="adm-new-name"
                    type="text"
                    required
                    minLength={2}
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    className="zh-inp"
                  />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="adm-new-email" className="block text-xs font-bold uppercase tracking-wider text-[var(--dim)]">
                    Email
                  </label>
                  <input
                    id="adm-new-email"
                    type="email"
                    required
                    value={newEmail}
                    onChange={(e) => setNewEmail(e.target.value)}
                    className="zh-inp"
                  />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="adm-new-pass" className="block text-xs font-bold uppercase tracking-wider text-[var(--dim)]">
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
                    className="zh-inp"
                  />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="adm-new-role" className="block text-xs font-bold uppercase tracking-wider text-[var(--dim)]">
                    Role
                  </label>
                  <select
                    id="adm-new-role"
                    value={newRole}
                    onChange={(e) => setNewRole(e.target.value as UserRole)}
                    className="zh-inp text-xs font-bold"
                  >
                    <option value="user">User</option>
                    <option value="admin">Admin</option>
                  </select>
                </div>
                <div className="pt-3 flex justify-end gap-2.5 border-t-2 border-dashed border-[rgb(var(--wpc)/0.16)]">
                  <button
                    type="button"
                    disabled={savingUser}
                    onClick={() => setCreateUserOpen(false)}
                    className="zh-btn sec sm"
                  >
                    Batal
                  </button>
                  <button
                    type="submit"
                    disabled={savingUser}
                    className="zh-btn sm"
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

      {/* Edit User Modal */}
      <AnimatePresence>
        {editingUser && (
          <motion.div
            key="edit-user-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.14 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-[3px] p-4"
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
              className="zh-card-lg w-full max-w-md bg-[var(--card)] overflow-hidden max-h-[92vh] flex flex-col"
            >
              <div className="px-5 py-4 border-b-[2.5px] border-[var(--ink)] bg-[var(--card2)] flex items-center justify-between gap-2 shrink-0">
                <h2 id="admin-edit-user-title" className="text-base font-bold text-[var(--text)] truncate">
                  Edit User: {editingUser.name}
                </h2>
                <button
                  type="button"
                  disabled={savingUser}
                  onClick={() => setEditingUser(null)}
                  aria-label="Tutup modal edit user"
                  className="zh-ib !w-9 !h-9 !rounded-[11px]"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <form onSubmit={handleUpdateUser} className="p-5 space-y-4 overflow-y-auto">
                <div className="space-y-1.5">
                  <label htmlFor="adm-edit-name" className="block text-xs font-bold uppercase tracking-wider text-[var(--dim)]">
                    Nama Lengkap
                  </label>
                  <input
                    id="adm-edit-name"
                    type="text"
                    required
                    minLength={2}
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    className="zh-inp"
                  />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="adm-edit-email" className="block text-xs font-bold uppercase tracking-wider text-[var(--dim)]">
                    Email
                  </label>
                  <input
                    id="adm-edit-email"
                    type="email"
                    required
                    value={editEmail}
                    onChange={(e) => setEditEmail(e.target.value)}
                    className="zh-inp"
                  />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="adm-edit-role" className="block text-xs font-bold uppercase tracking-wider text-[var(--dim)]">
                    Role
                  </label>
                  <select
                    id="adm-edit-role"
                    value={editRole}
                    disabled={editingUser.id === currentUser.id}
                    onChange={(e) => setEditRole(e.target.value as UserRole)}
                    className="zh-inp text-xs font-bold disabled:opacity-50"
                  >
                    <option value="user">User</option>
                    <option value="admin">Admin</option>
                  </select>
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="adm-edit-pass" className="block text-xs font-bold uppercase tracking-wider text-[var(--dim)]">
                    Reset Password (Opsional)
                  </label>
                  <input
                    id="adm-edit-pass"
                    type="password"
                    minLength={6}
                    value={editPassword}
                    onChange={(e) => setEditPassword(e.target.value)}
                    placeholder="Kosongkan jika tidak diubah"
                    className="zh-inp"
                  />
                </div>
                <div className="zh-card-sm bg-[var(--card2)] p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-xs font-bold text-[var(--text)]">
                      Suspend akun ini (cabut sesi &amp; blokir login)
                    </span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={editSuspended}
                      aria-label="Suspend akun"
                      disabled={editingUser.id === currentUser.id}
                      onClick={() => setEditSuspended((v) => !v)}
                      className={`zh-sw ${editSuspended ? 'on' : ''} disabled:opacity-45`}
                    />
                  </div>
                  {editSuspended && (
                    <input
                      type="text"
                      disabled={editingUser.id === currentUser.id}
                      value={editSuspendedReason}
                      onChange={(e) => setEditSuspendedReason(e.target.value)}
                      placeholder="Alasan suspend (opsional)"
                      maxLength={200}
                      className="zh-inp !min-h-[38px] text-xs disabled:opacity-45"
                    />
                  )}
                </div>
                <div className="pt-3 flex justify-end gap-2.5 border-t-2 border-dashed border-[rgb(var(--wpc)/0.16)]">
                  <button
                    type="button"
                    disabled={savingUser}
                    onClick={() => setEditingUser(null)}
                    className="zh-btn sec sm"
                  >
                    Batal
                  </button>
                  <button
                    type="submit"
                    disabled={savingUser}
                    className="zh-btn sm"
                  >
                    {savingUser ? 'Menyimpan...' : 'Simpan Perubahan'}
                  </button>
                </div>
              </form>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Transfer Server Owner Modal */}
      <AnimatePresence>
        {transferServer && (
          <motion.div
            key="transfer-server-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.14 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-[3px] p-4"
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
              className="zh-card-lg w-full max-w-md bg-[var(--card)] overflow-hidden max-h-[92vh] flex flex-col"
            >
              <div className="px-5 py-4 border-b-[2.5px] border-[var(--ink)] bg-[var(--card2)] flex items-center justify-between gap-2 shrink-0">
                <h2 id="admin-transfer-title" className="text-base font-bold text-[var(--text)] truncate">
                  Pindahkan Pemilik: {transferServer.name}
                </h2>
                <button
                  type="button"
                  disabled={transferring}
                  onClick={() => setTransferServer(null)}
                  aria-label="Tutup modal pindah pemilik"
                  className="zh-ib !w-9 !h-9 !rounded-[11px]"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <form onSubmit={handleTransferServer} className="p-5 space-y-4 overflow-y-auto">
                <div className="zh-card-sm bg-[var(--card2)] p-3 text-xs text-[var(--dim)]">
                  Pemilik saat ini:{' '}
                  <span className="font-bold text-[var(--text)]">
                    {transferServer.ownerName} ({transferServer.ownerEmail})
                  </span>
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="adm-transfer-owner" className="block text-xs font-bold uppercase tracking-wider text-[var(--dim)]">
                    Pemilik Baru
                  </label>
                  <select
                    id="adm-transfer-owner"
                    value={transferOwnerId}
                    onChange={(e) => setTransferOwnerId(e.target.value)}
                    className="zh-inp text-xs font-medium"
                  >
                    {users.map((u) => (
                      <option key={u.id} value={u.id} disabled={Boolean(u.suspended)}>
                        {u.name} ({u.email}) — {u.role}
                        {u.suspended ? ' [SUSPENDED]' : ''}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="pt-3 flex justify-end gap-2.5 border-t-2 border-dashed border-[rgb(var(--wpc)/0.16)]">
                  <button
                    type="button"
                    disabled={transferring}
                    onClick={() => setTransferServer(null)}
                    className="zh-btn sec sm"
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
                    className="zh-btn sm"
                  >
                    {transferring ? 'Memindahkan...' : 'Pindahkan'}
                  </button>
                </div>
              </form>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Suspend Server Modal */}
      <AnimatePresence>
        {suspendServerModal && (
          <motion.div
            key="suspend-server-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.14 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-[3px] p-4"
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
              className="zh-card-lg w-full max-w-md bg-[var(--card)] overflow-hidden max-h-[92vh] flex flex-col"
            >
              <div className="px-5 py-4 border-b-[2.5px] border-[var(--ink)] bg-[var(--card2)] flex items-center justify-between gap-2 shrink-0">
                <h2 id="admin-suspend-title" className="text-base font-bold text-[var(--text)] truncate">
                  Suspend Server: {suspendServerModal.name}
                </h2>
                <button
                  type="button"
                  disabled={suspendingServer}
                  onClick={() => setSuspendServerModal(null)}
                  aria-label="Tutup modal suspend server"
                  className="zh-ib !w-9 !h-9 !rounded-[11px]"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <form onSubmit={handleConfirmSuspendServer} className="p-5 space-y-4 overflow-y-auto">
                <p className="text-xs text-[var(--dim)] leading-relaxed">
                  Proses server milik{' '}
                  <span className="font-bold text-[var(--text)]">
                    {suspendServerModal.ownerName}
                  </span>{' '}
                  akan dihentikan seketika dan seluruh akses start, file, dan jadwal akan dikunci.
                </p>
                <div className="space-y-1.5">
                  <label htmlFor="adm-suspend-reason" className="block text-xs font-bold uppercase tracking-wider text-[var(--dim)]">
                    Alasan Suspend (Opsional)
                  </label>
                  <input
                    id="adm-suspend-reason"
                    type="text"
                    maxLength={200}
                    value={suspendReason}
                    onChange={(e) => setSuspendReason(e.target.value)}
                    placeholder="Contoh: Tagihan tertunggak atau melebihi batas kuota"
                    className="zh-inp"
                  />
                </div>
                <div className="pt-3 flex justify-end gap-2.5 border-t-2 border-dashed border-[rgb(var(--wpc)/0.16)]">
                  <button
                    type="button"
                    disabled={suspendingServer}
                    onClick={() => setSuspendServerModal(null)}
                    className="zh-btn sec sm"
                  >
                    Batal
                  </button>
                  <button
                    type="submit"
                    disabled={suspendingServer}
                    className="zh-btn red sm"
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
