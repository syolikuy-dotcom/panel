import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import AdmZip from 'adm-zip';
import {
  MAX_SINGLE_FILE_BYTES,
  MAX_ZIP_ENTRIES,
  MAX_ZIP_UNCOMPRESSED_BYTES,
  scanContentForAbuse,
} from './abuse-guard';
import {
  createServerBackupRecord,
  deleteServerBackupRecord,
  getServerBackupById,
  getServerBackupDirectory,
  getServerById,
  listServerBackups,
} from './db';
import { emitDomainChanged, emitFilesChanged, emitWorkspaceChanged } from './events';
import { ensureServerDir, updateServerDotEnvPort } from './files';
import { stopServerProcess } from './processes';
import { resolveSafePath } from './security';
import type { ServerBackup } from './types';

const MAX_BACKUPS_PER_SERVER = 10;
const MAX_BACKUP_SOURCE_BYTES = 250 * 1024 * 1024;
const EXCLUDED_DIRS = new Set([
  'node_modules',
  '.venv',
  '.py_packages',
  '.git',
  '__pycache__',
  '.cmnty_db',
]);

interface CollectedFile {
  absPath: string;
  relPosixPath: string;
  size: number;
}

function collectWorkspaceFiles(baseDir: string, currentRel = ''): CollectedFile[] {
  const currentAbs = currentRel ? path.join(baseDir, currentRel) : baseDir;
  const entries = fs.readdirSync(currentAbs, { withFileTypes: true });
  const files: CollectedFile[] = [];

  for (const entry of entries) {
    if (EXCLUDED_DIRS.has(entry.name)) continue;
    if (entry.isSymbolicLink()) continue;

    const nextRel = currentRel ? `${currentRel}/${entry.name}` : entry.name;
    const nextAbs = path.join(baseDir, nextRel);

    if (entry.isDirectory()) {
      files.push(...collectWorkspaceFiles(baseDir, nextRel));
    } else if (entry.isFile()) {
      const stat = fs.statSync(nextAbs);
      files.push({
        absPath: nextAbs,
        relPosixPath: nextRel.replace(/\\/g, '/'),
        size: stat.size,
      });
    }
  }

  return files;
}

export async function createServerBackup(
  serverId: string,
  rawName: string,
  createdBy: string,
  options?: { autoPruneUnlocked?: boolean }
): Promise<ServerBackup> {
  let existing = listServerBackups(serverId);
  if (existing.length >= MAX_BACKUPS_PER_SERVER && options?.autoPruneUnlocked) {
    const unlockedOldestFirst = existing
      .filter((b) => !b.locked)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const preferredAuto = unlockedOldestFirst.find((b) => b.name.startsWith('Auto:'));
    const pruneTarget = preferredAuto || unlockedOldestFirst[0];
    if (pruneTarget) {
      await removeServerBackup(serverId, pruneTarget.id);
      existing = listServerBackups(serverId);
    }
  }

  if (existing.length >= MAX_BACKUPS_PER_SERVER) {
    throw new Error(
      `Batas maksimal ${MAX_BACKUPS_PER_SERVER} backup per server tercapai. Hapus backup lama yang tidak dikunci.`
    );
  }

  const serverDir = ensureServerDir(serverId);
  const files = collectWorkspaceFiles(serverDir);
  const totalSourceBytes = files.reduce((acc, f) => acc + f.size, 0);
  if (totalSourceBytes > MAX_BACKUP_SOURCE_BYTES) {
    throw new Error('Ukuran total file workspace melebihi batas backup 250 MB.');
  }

  const backupId = `bkp_${crypto.randomBytes(6).toString('hex')}`;
  const cleanName =
    rawName.trim().slice(0, 64) ||
    `Backup ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`;
  const slug =
    cleanName
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32) || backupId;
  const filename = `${slug}-${backupId.slice(-6)}.zip`;
  const backupDir = getServerBackupDirectory(serverId);
  const archivePath = resolveSafePath(backupDir, `${backupId}.zip`);

  const zip = new AdmZip();
  for (const file of files) {
    const zipFolder = path.posix.dirname(file.relPosixPath);
    zip.addLocalFile(file.absPath, zipFolder === '.' ? '' : zipFolder);
  }
  zip.writeZip(archivePath);

  const sizeBytes = fs.statSync(archivePath).size;
  const sha256 = await new Promise<string>((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const rs = fs.createReadStream(archivePath, { highWaterMark: 64 * 1024 });
    rs.on('data', (chunk) => hash.update(chunk));
    rs.on('error', reject);
    rs.on('end', () => resolve(hash.digest('hex')));
  });

  const record: ServerBackup = {
    id: backupId,
    serverId,
    name: cleanName,
    filename,
    sizeBytes,
    fileCount: files.length,
    sha256,
    locked: false,
    createdBy,
    createdAt: new Date().toISOString(),
  };

  await createServerBackupRecord(record);
  return record;
}

export async function restoreServerBackup(serverId: string, backupId: string): Promise<ServerBackup> {
  const backup = getServerBackupById(serverId, backupId);
  if (!backup) {
    throw new Error('Arsip backup tidak ditemukan.');
  }

  const backupDir = getServerBackupDirectory(serverId);
  const archivePath = resolveSafePath(backupDir, `${backup.id}.zip`);
  if (!fs.existsSync(archivePath)) {
    throw new Error('File arsip backup tidak ditemukan di penyimpanan.');
  }

  const zip = new AdmZip(archivePath);
  const serverDir = ensureServerDir(serverId);
  const realServerDir = fs.realpathSync(serverDir);
  const entries = zip.getEntries();

  if (entries.length > MAX_ZIP_ENTRIES) {
    throw new Error(`Arsip backup memiliki terlalu banyak entri (maksimal ${MAX_ZIP_ENTRIES}).`);
  }

  const validatedEntries: { destPath: string; isDirectory: boolean; data?: Buffer }[] = [];
  let totalUncompressed = 0;

  for (const entry of entries) {
    const normalizedName = entry.entryName.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!normalizedName || normalizedName === '.' || normalizedName === './') continue;
    if (
      normalizedName === '..' ||
      normalizedName.startsWith('../') ||
      normalizedName.includes('/../')
    ) {
      throw new Error(`Arsip backup tidak valid (terdeteksi path traversal: ${normalizedName}).`);
    }

    const segments = normalizedName.split('/').filter(Boolean);
    if (segments.some((seg) => EXCLUDED_DIRS.has(seg))) {
      continue;
    }

    const unixMode = (entry.header.attr >>> 16) & 0o170000;
    if (unixMode === 0o120000) {
      throw new Error(`Arsip backup berisi symlink yang ditolak demi keamanan (${normalizedName}).`);
    }

    const destPath = resolveSafePath(realServerDir, normalizedName);
    if (entry.isDirectory) {
      validatedEntries.push({
        destPath,
        isDirectory: true,
      });
      continue;
    }

    if (entry.header.size > MAX_SINGLE_FILE_BYTES) {
      throw new Error(`File "${normalizedName}" di dalam backup melebihi batas ukuran 25 MB.`);
    }

    const data = entry.getData();
    if (data.length > MAX_SINGLE_FILE_BYTES) {
      throw new Error(`File "${normalizedName}" di dalam backup melebihi batas ukuran 25 MB.`);
    }
    totalUncompressed += data.length;
    if (totalUncompressed > MAX_ZIP_UNCOMPRESSED_BYTES) {
      throw new Error('Total ukuran ekstraksi arsip backup melebihi batas 512 MB (indikasi zip bomb).');
    }

    const textForScan = data.subarray(0, 512 * 1024).toString('utf8');
    const abuseVerdict = scanContentForAbuse(normalizedName, textForScan);
    if (abuseVerdict.blocked) {
      throw new Error(
        `Pemulihan diblokir Anti-Abuse Guard pada file "${normalizedName}": ${
          abuseVerdict.reason || 'Konten dilarang oleh Anti-Abuse Guard.'
        }`
      );
    }

    validatedEntries.push({
      destPath,
      isDirectory: false,
      data,
    });
  }

  await stopServerProcess(serverId, true);

  for (const existing of fs.readdirSync(realServerDir, { withFileTypes: true })) {
    if (EXCLUDED_DIRS.has(existing.name)) continue;
    fs.rmSync(path.join(realServerDir, existing.name), { recursive: true, force: true });
  }

  for (const item of validatedEntries) {
    if (item.isDirectory) {
      if (!fs.existsSync(item.destPath)) {
        fs.mkdirSync(item.destPath, { recursive: true });
      }
      continue;
    }
    const parent = path.dirname(item.destPath);
    if (!fs.existsSync(parent)) {
      fs.mkdirSync(parent, { recursive: true });
    }
    const realParent = fs.realpathSync(parent);
    if (realParent !== realServerDir && !realParent.startsWith(realServerDir + path.sep)) {
      throw new Error('Target pemulihan keluar dari direktori workspace server.');
    }
    fs.writeFileSync(item.destPath, item.data ?? Buffer.alloc(0));
  }

  const latestServer = getServerById(serverId);
  if (latestServer) {
    updateServerDotEnvPort(serverId, latestServer.port);
  }
  emitFilesChanged(serverId);
  emitDomainChanged({ scope: 'server', serverId, domain: 'files' });
  emitWorkspaceChanged('backup:restore');
  return backup;
}

export function readServerBackupFile(
  serverId: string,
  backupId: string
): { buffer: Buffer; filename: string } {
  const backup = getServerBackupById(serverId, backupId);
  if (!backup) {
    throw new Error('Backup tidak ditemukan.');
  }
  const backupDir = getServerBackupDirectory(serverId);
  const archivePath = resolveSafePath(backupDir, `${backup.id}.zip`);
  if (!fs.existsSync(archivePath)) {
    throw new Error('File arsip backup tidak tersedia di disk.');
  }
  return {
    buffer: fs.readFileSync(archivePath),
    filename: backup.filename,
  };
}

export function openServerBackupStream(
  serverId: string,
  backupId: string
): { stream: ReadableStream<Uint8Array>; sizeBytes: number; filename: string } {
  const backup = getServerBackupById(serverId, backupId);
  if (!backup) {
    throw new Error('Backup tidak ditemukan.');
  }
  const backupDir = getServerBackupDirectory(serverId);
  const archivePath = resolveSafePath(backupDir, `${backup.id}.zip`);
  if (!fs.existsSync(archivePath)) {
    throw new Error('File arsip backup tidak tersedia di disk.');
  }
  const sizeBytes = fs.statSync(archivePath).size;
  const nodeStream = fs.createReadStream(archivePath, { highWaterMark: 64 * 1024 });
  const stream = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>;
  return {
    stream,
    sizeBytes,
    filename: backup.filename,
  };
}

export async function removeServerBackup(serverId: string, backupId: string): Promise<ServerBackup> {
  const existing = getServerBackupById(serverId, backupId);
  if (!existing) {
    throw new Error('Backup tidak ditemukan.');
  }
  if (existing.locked) {
    throw new Error('Backup ini dikunci. Buka kunci terlebih dahulu sebelum menghapus.');
  }

  const backupDir = getServerBackupDirectory(serverId);
  const archivePath = resolveSafePath(backupDir, `${existing.id}.zip`);
  if (fs.existsSync(archivePath)) {
    fs.rmSync(archivePath, { force: true });
  }

  await deleteServerBackupRecord(serverId, backupId);
  return existing;
}
