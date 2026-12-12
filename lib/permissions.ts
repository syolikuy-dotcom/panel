import type {
  ApiKeyScope,
  ApplicationApiAccessLevel,
  ApplicationApiResource,
  ServerPermission,
} from './types';

export const ALL_SERVER_PERMISSIONS: ServerPermission[] = [
  'console.read',
  'console.write',
  'power.control',
  'files.read',
  'files.write',
  'schedules.manage',
  'settings.manage',
  'activity.read',
];

export interface PermissionMeta {
  id: ServerPermission;
  group: 'Console & Power' | 'File Manager' | 'Otomasi & Pengaturan';
  label: string;
  description: string;
}

export const SERVER_PERMISSION_META: PermissionMeta[] = [
  {
    id: 'console.read',
    group: 'Console & Power',
    label: 'Lihat Console & Metrik',
    description: 'Membaca stream log terminal, statistik CPU/RAM, dan status instance.',
  },
  {
    id: 'console.write',
    group: 'Console & Power',
    label: 'Kirim Perintah Console',
    description: 'Mengirim perintah stdin dan membersihkan riwayat log terminal.',
  },
  {
    id: 'power.control',
    group: 'Console & Power',
    label: 'Kontrol Power Server',
    description: 'Menjalankan Start, Restart, Stop, maupun Kill paksa pada proses.',
  },
  {
    id: 'files.read',
    group: 'File Manager',
    label: 'Baca & Unduh File',
    description: 'Melihat direktori file, membuka file di editor, dan mengunduh file.',
  },
  {
    id: 'files.write',
    group: 'File Manager',
    label: 'Ubah & Hapus File',
    description: 'Membuat, mengunggah, menyunting, menggandakan, mengarsipkan, atau menghapus file.',
  },
  {
    id: 'schedules.manage',
    group: 'Otomasi & Pengaturan',
    label: 'Kelola Jadwal Otomatis',
    description: 'Membuat, mengubah, menjeda, menjalankan manual, atau menghapus jadwal tugas.',
  },
  {
    id: 'settings.manage',
    group: 'Otomasi & Pengaturan',
    label: 'Ubah Pengaturan Server',
    description: 'Mengubah startup command, alokasi resource, .env, atau nama server.',
  },
  {
    id: 'activity.read',
    group: 'Otomasi & Pengaturan',
    label: 'Lihat Audit Aktivitas',
    description: 'Memeriksa log jejak audit power, perubahan file, jadwal, dan konfigurasi.',
  },
];

export const API_KEY_SCOPES: { id: ApiKeyScope; label: string; description: string }[] = [
  {
    id: 'servers:read',
    label: 'Baca Server & Metrik (PLTC)',
    description: 'Mengakses daftar server, status, log aktivitas, dan metrik runtime via Client API.',
  },
  {
    id: 'servers:write',
    label: 'Kontrol Power & Pengaturan (PLTC)',
    description: 'Menjalankan start/stop/restart, perintah console, dan konfigurasi server.',
  },
  {
    id: 'files:write',
    label: 'Manajemen File (PLTC)',
    description: 'Membaca, menulis, mengunggah, atau menghapus file server.',
  },
  {
    id: 'schedules:write',
    label: 'Otomasi Jadwal (PLTC)',
    description: 'Membuat, menyunting, menjalankan, atau menghapus jadwal otomatis.',
  },
];

export const APPLICATION_API_RESOURCES: {
  id: ApplicationApiResource;
  label: string;
  description: string;
}[] = [
  {
    id: 'users',
    label: 'Users',
    description: 'Kelola daftar akun, buat akun baru, edit peran, suspend user, dan hapus user.',
  },
  {
    id: 'servers',
    label: 'Servers',
    description: 'Inspeksi semua server, deploy server baru, suspend/unsuspend, transfer pemilik, dan hapus.',
  },
  {
    id: 'nodes',
    label: 'Nodes & Host',
    description: 'Membaca spesifikasi hardware node host, CPU, RAM, swap, disk, dan runtime.',
  },
  {
    id: 'allocations',
    label: 'Allocations & Port',
    description: 'Membaca pemetaan port jaringan aktif setiap instance dan kapasitas slot.',
  },
];

export function satisfiesApplicationAccess(
  granted: ApplicationApiAccessLevel | undefined,
  required: 'read' | 'write'
): boolean {
  if (!granted || granted === 'none') return false;
  if (required === 'read') return granted === 'read' || granted === 'write';
  return granted === 'write';
}

export function hasServerPermission(
  permissions: ServerPermission[] | undefined,
  required: ServerPermission
): boolean {
  if (!permissions) return true;
  return permissions.includes(required);
}
