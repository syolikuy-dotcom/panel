import type { ServerPermission } from './types';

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


export function hasServerPermission(
  permissions: ServerPermission[] | undefined,
  required: ServerPermission
): boolean {
  if (!permissions) return true;
  return permissions.includes(required);
}
