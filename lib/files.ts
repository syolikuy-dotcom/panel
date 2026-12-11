import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import {
  MAX_SERVER_DISK_BYTES,
  MAX_SINGLE_FILE_BYTES,
  MAX_ZIP_ENTRIES,
  MAX_ZIP_UNCOMPRESSED_BYTES,
  getWorkspaceDiskUsageBytes,
  scanContentForAbuse,
} from './abuse-guard';
import { getServerDirectory } from './db';
import { isEditableTextFile } from './file-types';
import { parseDotEnvContent, resolveSafePath } from './security';
import type { FileEntry } from './types';

function assertRealContainment(baseDir: string, targetPath: string): void {
  const realBase = fs.realpathSync(baseDir);
  if (fs.existsSync(targetPath)) {
    const realTarget = fs.realpathSync(targetPath);
    if (realTarget !== realBase && !realTarget.startsWith(realBase + path.sep)) {
      throw new Error('Symlink mengarah ke luar direktori server.');
    }
  }
}

function isProtectedSystemPath(relPath: string): boolean {
  const normalized = relPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  return normalized === '.cmnty_db' || normalized.startsWith('.cmnty_db/');
}

export function ensureServerDir(serverId: string): string {
  const dir = getServerDirectory(serverId);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

export function verifyServerScriptFile(serverId: string, relPath: string): string {
  const baseDir = ensureServerDir(serverId);
  const target = resolveSafePath(baseDir, relPath);
  assertRealContainment(baseDir, target);

  if (!fs.existsSync(target)) {
    throw new Error(`Entrypoint file "${relPath}" was not found in this server directory.`);
  }
  const stat = fs.statSync(target);
  if (!stat.isFile()) {
    throw new Error(`Target "${relPath}" is not an executable file.`);
  }
  return target;
}

const KNOWN_PYTHON_RUNNERS = new Set([
  'uvicorn',
  'gunicorn',
  'flask',
  'fastapi',
  'celery',
  'hypercorn',
  'streamlit',
  'aiohttp.web',
  'pytest',
]);

function resolvePythonModuleOrTarget(baseDir: string, spec: string): boolean {
  const withoutAttr = spec.split(':')[0];
  const candidates = withoutAttr.endsWith('.py')
    ? [withoutAttr]
    : [
        `${withoutAttr.replace(/\./g, '/')}.py`,
        `${withoutAttr.replace(/\./g, '/')}/__main__.py`,
        `${withoutAttr.replace(/\./g, '/')}/__init__.py`,
        withoutAttr,
      ];

  for (const rel of candidates) {
    const resolved = resolveSafePath(baseDir, rel);
    assertRealContainment(baseDir, resolved);
    if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
      return true;
    }
  }
  return false;
}

export function verifyServerPythonModule(
  serverId: string,
  moduleName: string,
  args: string[]
): void {
  const baseDir = ensureServerDir(serverId);

  if (!KNOWN_PYTHON_RUNNERS.has(moduleName)) {
    if (!resolvePythonModuleOrTarget(baseDir, moduleName)) {
      throw new Error(
        `Python module "${moduleName}" was not found in this server directory.`
      );
    }
    return;
  }

  const ignoredSubcommands = new Set(['run', 'dev', 'worker', 'beat', 'flower']);
  const candidateTargets: string[] = [];

  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (token === '-m') {
      i += 1;
      continue;
    }
    if ((token === '--app' || token === '-A') && args[i + 1]) {
      candidateTargets.push(args[i + 1]);
      i += 1;
      continue;
    }
    if (token.startsWith('--app=')) {
      candidateTargets.push(token.slice(6));
      continue;
    }
    if (token.startsWith('-')) {
      continue;
    }
    if (ignoredSubcommands.has(token) || token === moduleName) {
      continue;
    }
    if (token.includes(':') || token.endsWith('.py')) {
      candidateTargets.push(token);
    }
  }

  for (const target of candidateTargets) {
    if (!resolvePythonModuleOrTarget(baseDir, target)) {
      throw new Error(
        `Python application target "${target}" was not found in this server directory.`
      );
    }
  }
}

export function readServerDotEnv(serverId: string): Record<string, string> {
  const baseDir = ensureServerDir(serverId);
  const envPath = resolveSafePath(baseDir, '.env');
  if (!fs.existsSync(envPath)) {
    return {};
  }
  assertRealContainment(baseDir, envPath);
  const content = fs.readFileSync(envPath, 'utf8');
  return parseDotEnvContent(content);
}

export function updateServerDotEnvPort(serverId: string, port: number): void {
  const baseDir = ensureServerDir(serverId);
  const envPath = resolveSafePath(baseDir, '.env');
  if (!fs.existsSync(envPath)) {
    return;
  }
  assertRealContainment(baseDir, envPath);
  const raw = fs.readFileSync(envPath, 'utf8');
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  let replaced = false;
  const nextLines = lines.map((line) => {
    if (/^\s*PORT\s*=/.test(line)) {
      replaced = true;
      return `PORT=${port}`;
    }
    return line;
  });
  if (!replaced) {
    if (nextLines.length > 0 && nextLines[nextLines.length - 1] === '') {
      nextLines.splice(nextLines.length - 1, 0, `PORT=${port}`);
    } else {
      nextLines.push(`PORT=${port}`);
    }
  }
  fs.writeFileSync(envPath, nextLines.join('\n'), 'utf8');
}

export function listServerFiles(serverId: string, relDir = ''): FileEntry[] {
  const baseDir = ensureServerDir(serverId);
  const targetDir = resolveSafePath(baseDir, relDir);
  assertRealContainment(baseDir, targetDir);

  if (!fs.existsSync(targetDir)) {
    return [];
  }

  const stat = fs.statSync(targetDir);
  if (!stat.isDirectory()) {
    throw new Error('Path bukan direktori.');
  }

  const entries = fs.readdirSync(targetDir, { withFileTypes: true });
  const results: FileEntry[] = [];

  for (const entry of entries) {
    if (
      entry.name === 'node_modules' ||
      entry.name === '.git' ||
      entry.name === '__pycache__' ||
      entry.name === '.venv' ||
      entry.name === '.py_packages' ||
      entry.name === '.cmnty_db'
    ) {
      results.push({
        name: entry.name,
        path: relDir ? `${relDir.replace(/\/+$/, '')}/${entry.name}` : entry.name,
        type: entry.isDirectory() ? 'directory' : 'file',
        size: 0,
        updatedAt: new Date().toISOString(),
      });
      continue;
    }

    const fullPath = path.join(targetDir, entry.name);
    let entryStat: fs.Stats;
    try {
      entryStat = fs.statSync(fullPath);
    } catch {
      try {
        entryStat = fs.lstatSync(fullPath);
      } catch {
        continue;
      }
    }
    const relPath = relDir ? `${relDir.replace(/\/+$/, '')}/${entry.name}` : entry.name;

    results.push({
      name: entry.name,
      path: relPath,
      type: entry.isDirectory() ? 'directory' : 'file',
      size: entry.isDirectory() ? 0 : entryStat.size,
      updatedAt: entryStat.mtime.toISOString(),
    });
  }

  return results.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'directory' ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

export function readServerFile(serverId: string, relPath: string): { content: string; size: number } {
  if (isProtectedSystemPath(relPath)) {
    throw new Error('Direktori database sistem (.cmnty_db) dikelola melalui tab Databases.');
  }
  const baseDir = ensureServerDir(serverId);
  const target = resolveSafePath(baseDir, relPath);
  assertRealContainment(baseDir, target);

  if (!fs.existsSync(target)) {
    throw new Error('File tidak ditemukan.');
  }
  const stat = fs.statSync(target);
  if (stat.isDirectory()) {
    throw new Error('Tidak dapat membaca direktori sebagai file teks.');
  }
  if (!isEditableTextFile(relPath)) {
    throw new Error('Format file ini bukan teks (arsip/foto/biner) dan tidak dapat diedit.');
  }
  if (stat.size > 2 * 1024 * 1024) {
    throw new Error('Ukuran file melebihi batas editor (2 MB).');
  }

  const buf = fs.readFileSync(target);
  const sampleLen = Math.min(buf.length, 8192);
  for (let i = 0; i < sampleLen; i += 1) {
    if (buf[i] === 0) {
      throw new Error('File biner tidak dapat diedit sebagai teks.');
    }
  }

  return {
    content: buf.toString('utf8'),
    size: stat.size,
  };
}

const UPLOAD_STAGING_ROOT = path.join(os.tmpdir(), 'cmnty-panel-uploads');
const UPLOAD_ID_REGEX = /^[a-zA-Z0-9_-]{8,64}$/;
let lastUploadPruneAt = 0;

function pruneStaleUploadDirs(): void {
  const now = Date.now();
  if (now - lastUploadPruneAt < 60_000) return;
  lastUploadPruneAt = now;
  try {
    if (!fs.existsSync(UPLOAD_STAGING_ROOT)) return;
    for (const entry of fs.readdirSync(UPLOAD_STAGING_ROOT, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const full = path.join(UPLOAD_STAGING_ROOT, entry.name);
      try {
        const stat = fs.statSync(full);
        if (now - stat.mtimeMs > 15 * 60_000) {
          fs.rmSync(full, { recursive: true, force: true });
        }
      } catch {
      }
    }
  } catch {
  }
}

function getUploadStagingDir(serverId: string, uploadId: string): string {
  if (!UPLOAD_ID_REGEX.test(uploadId)) {
    throw new Error('ID unggahan tidak valid.');
  }
  const safeSrv = serverId.replace(/[^a-zA-Z0-9_-]/g, '_');
  return path.join(UPLOAD_STAGING_ROOT, `${safeSrv}_${uploadId}`);
}

export function writeServerFileBuffer(
  serverId: string,
  relPath: string,
  fileBuffer: Buffer,
  scanTextHint?: string
): void {
  if (isProtectedSystemPath(relPath)) {
    throw new Error('Direktori database sistem (.cmnty_db) dikelola melalui tab Databases.');
  }
  const baseDir = ensureServerDir(serverId);
  const target = resolveSafePath(baseDir, relPath);
  assertRealContainment(baseDir, target);

  if (fileBuffer.length > MAX_SINGLE_FILE_BYTES) {
    throw new Error('Ukuran file melebihi batas maksimal 50 MB.');
  }

  let existingSize = 0;
  try {
    if (fs.existsSync(target) && fs.statSync(target).isFile()) {
      existingSize = fs.statSync(target).size;
    }
  } catch {
  }
  const delta = Math.max(0, fileBuffer.length - existingSize);
  if (delta > 0 && getWorkspaceDiskUsageBytes(baseDir) + delta > MAX_SERVER_DISK_BYTES) {
    throw new Error(
      `Kuota disk workspace server terlampaui (maksimal ${Math.round(MAX_SERVER_DISK_BYTES / (1024 * 1024))} MB).`
    );
  }

  const textForScan =
    scanTextHint !== undefined
      ? scanTextHint
      : fileBuffer.subarray(0, 512 * 1024).toString('utf8');
  const abuseCheck = scanContentForAbuse(relPath, textForScan);
  if (abuseCheck.blocked) {
    throw new Error(abuseCheck.reason || 'Konten file diblokir oleh sistem anti-abuse.');
  }

  const parent = path.dirname(target);
  if (!fs.existsSync(parent)) {
    fs.mkdirSync(parent, { recursive: true });
  }
  assertRealContainment(baseDir, parent);
  fs.writeFileSync(target, fileBuffer);
}

export function writeServerFile(
  serverId: string,
  relPath: string,
  content: string,
  encoding: 'utf8' | 'base64' = 'utf8'
): void {
  const fileBuffer =
    encoding === 'base64' ? Buffer.from(content, 'base64') : Buffer.from(content, 'utf8');
  writeServerFileBuffer(
    serverId,
    relPath,
    fileBuffer,
    encoding === 'utf8' ? content : undefined
  );
}

export function appendUploadChunk(
  serverId: string,
  uploadId: string,
  chunkIndex: number,
  totalChunks: number,
  chunkBuffer: Buffer
): void {
  pruneStaleUploadDirs();
  if (
    !Number.isInteger(chunkIndex) ||
    !Number.isInteger(totalChunks) ||
    totalChunks < 1 ||
    totalChunks > 512 ||
    chunkIndex < 0 ||
    chunkIndex >= totalChunks
  ) {
    throw new Error('Metadata potongan unggahan tidak valid.');
  }
  if (chunkBuffer.length > 1024 * 1024) {
    throw new Error('Ukuran potongan unggahan melebihi batas (1 MB).');
  }
  const stagingDir = getUploadStagingDir(serverId, uploadId);
  if (!fs.existsSync(stagingDir)) {
    fs.mkdirSync(stagingDir, { recursive: true });
  }
  const partPath = path.join(stagingDir, `chunk-${String(chunkIndex).padStart(5, '0')}.part`);
  fs.writeFileSync(partPath, chunkBuffer);
}

export function finalizeChunkedUpload(
  serverId: string,
  relPath: string,
  uploadId: string,
  totalChunks: number
): number {
  const stagingDir = getUploadStagingDir(serverId, uploadId);
  try {
    if (!Number.isInteger(totalChunks) || totalChunks < 1 || totalChunks > 512) {
      throw new Error('Jumlah potongan unggahan tidak valid.');
    }
    const buffers: Buffer[] = [];
    let totalBytes = 0;
    for (let i = 0; i < totalChunks; i += 1) {
      const partPath = path.join(stagingDir, `chunk-${String(i).padStart(5, '0')}.part`);
      if (!fs.existsSync(partPath)) {
        throw new Error(`Potongan unggahan ke-${i + 1} tidak ditemukan. Ulangi unggahan.`);
      }
      const chunk = fs.readFileSync(partPath);
      totalBytes += chunk.length;
      if (totalBytes > MAX_SINGLE_FILE_BYTES) {
        throw new Error('Ukuran file melebihi batas maksimal 50 MB.');
      }
      buffers.push(chunk);
    }
    const fullBuffer = Buffer.concat(buffers, totalBytes);
    writeServerFileBuffer(serverId, relPath, fullBuffer);
    return fullBuffer.length;
  } finally {
    try {
      fs.rmSync(stagingDir, { recursive: true, force: true });
    } catch {
    }
  }
}

export function createServerEntry(serverId: string, relPath: string, type: 'file' | 'directory'): void {
  if (isProtectedSystemPath(relPath)) {
    throw new Error('Direktori database sistem (.cmnty_db) dikelola melalui tab Databases.');
  }
  const baseDir = ensureServerDir(serverId);
  const target = resolveSafePath(baseDir, relPath);
  assertRealContainment(baseDir, target);

  if (fs.existsSync(target)) {
    throw new Error('File atau folder sudah ada.');
  }

  if (type === 'directory') {
    fs.mkdirSync(target, { recursive: true });
  } else {
    const parent = path.dirname(target);
    if (!fs.existsSync(parent)) {
      fs.mkdirSync(parent, { recursive: true });
    }
    fs.writeFileSync(target, '', 'utf8');
  }
}

export function deleteServerEntry(serverId: string, relPath: string): void {
  const baseDir = ensureServerDir(serverId);
  if (!relPath || relPath === '/' || relPath === '.') {
    throw new Error('Tidak dapat menghapus direktori root server.');
  }
  if (isProtectedSystemPath(relPath)) {
    throw new Error('Direktori database sistem (.cmnty_db) dikelola otomatis oleh tab Databases dan tidak dapat dihapus.');
  }
  const target = resolveSafePath(baseDir, relPath);
  assertRealContainment(baseDir, target);

  if (!fs.existsSync(target)) {
    throw new Error('Target tidak ditemukan.');
  }

  fs.rmSync(target, { recursive: true, force: true });
}

export function renameServerEntry(serverId: string, oldRelPath: string, newRelPath: string): void {
  const baseDir = ensureServerDir(serverId);
  if (
    !oldRelPath ||
    oldRelPath === '/' ||
    oldRelPath === '.' ||
    !newRelPath ||
    newRelPath === '/' ||
    newRelPath === '.'
  ) {
    throw new Error('Path asal dan nama baru wajib diisi.');
  }
  if (isProtectedSystemPath(oldRelPath) || isProtectedSystemPath(newRelPath)) {
    throw new Error('Direktori database sistem (.cmnty_db) tidak dapat diubah namanya.');
  }
  const oldTarget = resolveSafePath(baseDir, oldRelPath);
  const newTarget = resolveSafePath(baseDir, newRelPath);
  assertRealContainment(baseDir, oldTarget);
  assertRealContainment(baseDir, newTarget);

  if (!fs.existsSync(oldTarget)) {
    throw new Error('File asal tidak ditemukan.');
  }
  if (oldTarget === newTarget) {
    return;
  }
  if (fs.existsSync(newTarget)) {
    throw new Error('Nama tujuan sudah digunakan.');
  }

  const parent = path.dirname(newTarget);
  if (!fs.existsSync(parent)) {
    fs.mkdirSync(parent, { recursive: true });
  }
  fs.renameSync(oldTarget, newTarget);
}

export function extractZipFile(serverId: string, relPath: string): void {
  if (isProtectedSystemPath(relPath)) {
    throw new Error('Direktori database sistem (.cmnty_db) tidak dapat dimodifikasi.');
  }
  const baseDir = ensureServerDir(serverId);
  const target = resolveSafePath(baseDir, relPath);
  assertRealContainment(baseDir, target);

  if (!fs.existsSync(target)) {
    throw new Error('File ZIP tidak ditemukan.');
  }

  const zip = new AdmZip(target);
  const parentDir = path.dirname(target);
  const entries = zip.getEntries();

  if (entries.length > MAX_ZIP_ENTRIES) {
    throw new Error(`Arsip ZIP melebihi batas maksimal ${MAX_ZIP_ENTRIES} entri.`);
  }

  let totalUncompressedBytes = 0;
  const currentDiskUsage = getWorkspaceDiskUsageBytes(baseDir);
  const preparedEntries: {
    destPath: string;
    isDirectory: boolean;
    data: Buffer | null;
  }[] = [];

  for (const entry of entries) {
    const entryName = entry.entryName.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!entryName || entryName === '.' || entryName === './') continue;

    const unixMode = (entry.header.attr >>> 16) & 0o170000;
    if (unixMode === 0o120000) {
      throw new Error(`Arsip ZIP berisi symlink yang ditolak demi keamanan (${entryName}).`);
    }

    const destPath = resolveSafePath(parentDir, entryName);
    const relFromRoot = path.relative(baseDir, destPath).replace(/\\/g, '/');
    resolveSafePath(baseDir, relFromRoot);
    if (isProtectedSystemPath(relFromRoot)) {
      throw new Error('Arsip ZIP tidak diizinkan menimpa direktori database sistem (.cmnty_db).');
    }
    assertRealContainment(baseDir, destPath);

    if (entry.isDirectory) {
      preparedEntries.push({ destPath, isDirectory: true, data: null });
      continue;
    }

    const declaredSize = Math.max(0, Number(entry.header.size || 0));
    const compressedSize = Math.max(1, Number(entry.header.compressedSize || 1));
    if (declaredSize > MAX_SINGLE_FILE_BYTES) {
      throw new Error(`Entri "${entryName}" melebihi batas ukuran 50 MB.`);
    }
    if (declaredSize > 5 * 1024 * 1024 && declaredSize / compressedSize > 120) {
      throw new Error(`Terdeteksi rasio kompresi tidak wajar (potensi zip bomb) pada "${entryName}".`);
    }

    const data = entry.getData();
    totalUncompressedBytes += data.length;
    if (totalUncompressedBytes > MAX_ZIP_UNCOMPRESSED_BYTES) {
      throw new Error(
        `Total ukuran ekstrak arsip melebihi batas ${Math.round(MAX_ZIP_UNCOMPRESSED_BYTES / (1024 * 1024))} MB.`
      );
    }
    if (currentDiskUsage + totalUncompressedBytes > MAX_SERVER_DISK_BYTES) {
      throw new Error(
        `Ekstraksi ZIP melebihi kuota disk server (${Math.round(MAX_SERVER_DISK_BYTES / (1024 * 1024))} MB).`
      );
    }

    const scanResult = scanContentForAbuse(
      relFromRoot,
      data.subarray(0, 512 * 1024).toString('utf8')
    );
    if (scanResult.blocked) {
      throw new Error(
        `Arsip ditolak (${entryName}): ${scanResult.reason || 'terdeteksi skrip terlarang.'}`
      );
    }

    preparedEntries.push({ destPath, isDirectory: false, data });
  }

  for (const item of preparedEntries) {
    if (item.isDirectory) {
      if (!fs.existsSync(item.destPath)) {
        fs.mkdirSync(item.destPath, { recursive: true });
      }
      continue;
    }
    const destParent = path.dirname(item.destPath);
    if (!fs.existsSync(destParent)) {
      fs.mkdirSync(destParent, { recursive: true });
    }
    assertRealContainment(baseDir, destParent);
    if (item.data) {
      fs.writeFileSync(item.destPath, item.data);
    }
  }
}

export function moveServerEntry(serverId: string, oldRelPath: string, newRelPath: string): void {
  const baseDir = ensureServerDir(serverId);
  if (!oldRelPath || oldRelPath === '/' || oldRelPath === '.') {
    throw new Error('Tidak dapat memindahkan direktori root server.');
  }
  if (isProtectedSystemPath(oldRelPath) || isProtectedSystemPath(newRelPath)) {
    throw new Error('Direktori database sistem (.cmnty_db) tidak dapat dipindahkan.');
  }
  const oldTarget = resolveSafePath(baseDir, oldRelPath);
  const newTarget = resolveSafePath(baseDir, newRelPath);
  assertRealContainment(baseDir, oldTarget);
  assertRealContainment(baseDir, newTarget);

  if (!fs.existsSync(oldTarget)) {
    throw new Error('Sumber file/folder tidak ditemukan.');
  }
  if (oldTarget === newTarget) {
    throw new Error('Path tujuan sama dengan path asal.');
  }
  if (newTarget.startsWith(oldTarget + path.sep)) {
    throw new Error('Tidak dapat memindahkan folder ke dalam dirinya sendiri.');
  }
  if (fs.existsSync(newTarget)) {
    throw new Error('Nama atau path tujuan sudah ada.');
  }

  const parent = path.dirname(newTarget);
  if (!fs.existsSync(parent)) {
    fs.mkdirSync(parent, { recursive: true });
  }
  fs.renameSync(oldTarget, newTarget);
}

export function archiveServerEntries(
  serverId: string,
  relPaths: string[],
  currentDir = ''
): string {
  const baseDir = ensureServerDir(serverId);
  const cleanPaths = Array.from(
    new Set(relPaths.map((p) => p.trim()).filter((p) => p && p !== '/' && p !== '.'))
  );
  if (cleanPaths.length === 0) {
    throw new Error('Pilih minimal satu file atau folder untuk diarsipkan.');
  }
  if (cleanPaths.some((p) => isProtectedSystemPath(p))) {
    throw new Error('Gunakan fitur Export pada tab Databases untuk mengekspor file database.');
  }

  const targetDir = resolveSafePath(baseDir, currentDir);
  assertRealContainment(baseDir, targetDir);

  const zip = new AdmZip();

  for (const relPath of cleanPaths) {
    const absPath = resolveSafePath(baseDir, relPath);
    assertRealContainment(baseDir, absPath);
    if (!fs.existsSync(absPath)) {
      throw new Error(`Item "${relPath}" tidak ditemukan.`);
    }
    const stat = fs.statSync(absPath);
    const entryBaseName = path.basename(absPath);
    if (stat.isDirectory()) {
      zip.addLocalFolder(absPath, entryBaseName);
    } else {
      zip.addLocalFile(absPath, '');
    }
  }

  const baseLabel =
    cleanPaths.length === 1
      ? path.basename(cleanPaths[0]).replace(/\.zip$/i, '') || 'archive'
      : `archive-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}`;

  let candidateName = `${baseLabel}.zip`;
  let counter = 1;
  while (fs.existsSync(resolveSafePath(targetDir, candidateName))) {
    candidateName = `${baseLabel}-${counter}.zip`;
    counter += 1;
  }

  const outRelPath = currentDir
    ? `${currentDir.replace(/\/+$/, '')}/${candidateName}`
    : candidateName;
  const outAbsPath = resolveSafePath(baseDir, outRelPath);
  assertRealContainment(baseDir, outAbsPath);
  zip.writeZip(outAbsPath);
  return outRelPath;
}

export function duplicateServerEntry(serverId: string, relPath: string): string {
  const baseDir = ensureServerDir(serverId);
  if (!relPath || relPath === '/' || relPath === '.') {
    throw new Error('Tidak dapat menduplikasi direktori root.');
  }
  if (isProtectedSystemPath(relPath)) {
    throw new Error('Direktori database sistem (.cmnty_db) tidak dapat diduplikasi.');
  }
  const source = resolveSafePath(baseDir, relPath);
  assertRealContainment(baseDir, source);
  if (!fs.existsSync(source)) {
    throw new Error('File atau folder asal tidak ditemukan.');
  }
  const srcStat = fs.statSync(source);
  const approxCopyBytes = srcStat.isDirectory() ? getWorkspaceDiskUsageBytes(source) : srcStat.size;
  if (getWorkspaceDiskUsageBytes(baseDir) + approxCopyBytes > MAX_SERVER_DISK_BYTES) {
    throw new Error(
      `Duplikasi ditolak karena akan melampaui kuota disk workspace (${Math.round(MAX_SERVER_DISK_BYTES / (1024 * 1024))} MB).`
    );
  }

  const parsed = path.parse(relPath);
  const parentRel = parsed.dir;
  let counter = 1;
  let copyName = `${parsed.name}-copy${parsed.ext}`;
  let destRel = parentRel ? `${parentRel}/${copyName}` : copyName;
  let destAbs = resolveSafePath(baseDir, destRel);

  while (fs.existsSync(destAbs)) {
    counter += 1;
    copyName = `${parsed.name}-copy-${counter}${parsed.ext}`;
    destRel = parentRel ? `${parentRel}/${copyName}` : copyName;
    destAbs = resolveSafePath(baseDir, destRel);
  }

  assertRealContainment(baseDir, destAbs);
  fs.cpSync(source, destAbs, { recursive: true });
  return destRel;
}

export function readServerFileRaw(
  serverId: string,
  relPath: string
): { buffer: Buffer; filename: string } {
  if (isProtectedSystemPath(relPath)) {
    throw new Error('Gunakan fitur Export pada tab Databases untuk mengunduh file database.');
  }
  const baseDir = ensureServerDir(serverId);
  const target = resolveSafePath(baseDir, relPath);
  assertRealContainment(baseDir, target);

  if (!fs.existsSync(target)) {
    throw new Error('File tidak ditemukan.');
  }
  const stat = fs.statSync(target);
  if (stat.isDirectory()) {
    throw new Error('Gunakan fitur arsip (.zip) untuk mengunduh folder.');
  }
  if (stat.size > 50 * 1024 * 1024) {
    throw new Error('Ukuran file melebihi batas unduhan (50 MB).');
  }

  return {
    buffer: fs.readFileSync(target),
    filename: path.basename(target),
  };
}

const SEARCH_SKIP_DIRS = new Set([
  'node_modules',
  '.venv',
  '.py_packages',
  '.git',
  '__pycache__',
  '.cmnty_db',
]);

export function searchServerFiles(
  serverId: string,
  rawQuery: string,
  maxResults = 60
): FileEntry[] {
  const query = rawQuery.trim().toLowerCase();
  if (!query || query.length > 120) {
    return [];
  }

  const baseDir = ensureServerDir(serverId);
  const realBase = fs.realpathSync(baseDir);
  const results: FileEntry[] = [];
  const cap = Math.max(1, Math.min(200, maxResults));
  let scannedEntries = 0;
  const maxScanEntries = 6000;

  function walk(currentRel: string, depth: number) {
    if (depth > 10 || results.length >= cap || scannedEntries >= maxScanEntries) {
      return;
    }
    const currentAbs = currentRel ? path.join(realBase, currentRel) : realBase;
    let dirEntries: fs.Dirent[];
    try {
      dirEntries = fs.readdirSync(currentAbs, { withFileTypes: true });
    } catch {
      return;
    }

    for (const item of dirEntries) {
      if (results.length >= cap || scannedEntries >= maxScanEntries) break;
      scannedEntries += 1;

      if (item.name === '.cmnty_db' || SEARCH_SKIP_DIRS.has(item.name)) continue;
      if (item.isSymbolicLink()) continue;

      const relPath = currentRel ? `${currentRel}/${item.name}` : item.name;
      const absPath = path.join(realBase, relPath);

      let stat: fs.Stats;
      try {
        const realItem = fs.realpathSync(absPath);
        if (realItem !== realBase && !realItem.startsWith(realBase + path.sep)) {
          continue;
        }
        stat = fs.statSync(absPath);
      } catch {
        continue;
      }

      const nameLower = item.name.toLowerCase();
      const relLower = relPath.toLowerCase();
      if (nameLower.includes(query) || relLower.includes(query)) {
        results.push({
          name: item.name,
          path: relPath.replace(/\\/g, '/'),
          type: stat.isDirectory() ? 'directory' : 'file',
          size: stat.isDirectory() ? 0 : stat.size,
          updatedAt: stat.mtime.toISOString(),
        });
      }

      if (stat.isDirectory() && !SEARCH_SKIP_DIRS.has(item.name)) {
        walk(relPath, depth + 1);
      }
    }
  }

  walk('', 0);

  return results.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'directory' ? -1 : 1;
    const aExact = a.name.toLowerCase() === query ? 0 : 1;
    const bExact = b.name.toLowerCase() === query ? 0 : 1;
    if (aExact !== bExact) return aExact - bExact;
    return a.path.localeCompare(b.path);
  });
}


