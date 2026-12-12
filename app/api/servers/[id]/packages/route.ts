import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import {
  MAX_SERVER_DISK_BYTES,
  checkBlockedPackageName,
  getWorkspaceDiskUsageBytes,
  recordAbuseIncident,
  scanPackageJsonForAbuse,
  scanRequirementsForAbuse,
} from '@/lib/abuse-guard';
import { recordAuditLog } from '@/lib/db';
import { emitDomainChanged, emitFilesChanged } from '@/lib/events';
import { ensureServerDir } from '@/lib/files';
import { requireServerAccess } from '@/lib/guards';
import {
  checkRateLimit,
  getClientIp,
  recordRateLimitAttempt,
} from '@/lib/rate-limit';
import { unwrapTransportBody } from '@/lib/transport';

const PACKAGE_SPEC_REGEX =
  /^(@[a-zA-Z0-9._-]+\/)?[a-zA-Z0-9._-]+(\[[a-zA-Z0-9.,_-]+\])?(@[a-zA-Z0-9._^~-]+|([=<>!~]=?|===)[a-zA-Z0-9._*+-]+(,[=<>!~]=?[a-zA-Z0-9._*+-]+)*)?$/;

const packageMutationSchema = z.object({
  action: z.enum(['install', 'uninstall']),
  packageName: z
    .string()
    .trim()
    .min(1, 'Nama paket wajib diisi.')
    .max(80, 'Nama paket terlalu panjang.')
    .refine(
      (val) => !/[;&|`$><\s\r\n\0]/.test(val) && PACKAGE_SPEC_REGEX.test(val),
      'Format nama paket tidak valid. Contoh: express, axios@^1.7.0, fastapi, requests==2.32.0.'
    ),
});

function summarizeWorkspace(baseDir: string): { fileCount: number; totalBytes: number } {
  const ignored = new Set([
    'node_modules',
    '.venv',
    '.py_packages',
    '.git',
    '__pycache__',
    '.cmnty_db',
  ]);
  let fileCount = 0;
  let totalBytes = 0;

  function walk(dir: string) {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (ignored.has(entry.name) || entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        fileCount += 1;
        try {
          totalBytes += fs.statSync(full).size;
        } catch {
        }
      }
    }
  }

  walk(baseDir);
  return { fileCount, totalBytes };
}

function runPackageCommand(
  cmd: string,
  args: string[],
  cwd: string
): Promise<{ code: number; output: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd,
      shell: false,
      env: {
        NODE_ENV: process.env.NODE_ENV ?? 'production',
        PATH: process.env.PATH || '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
        HOME: cwd,
        LANG: process.env.LANG || 'C.UTF-8',
        LC_ALL: process.env.LC_ALL || 'C.UTF-8',
        npm_config_update_notifier: 'false',
        npm_config_fund: 'false',
        npm_config_audit: 'false',
        PIP_DISABLE_PIP_VERSION_CHECK: '1',
        UV_THREADPOOL_SIZE: '2',
        OMP_NUM_THREADS: '1',
        OPENBLAS_NUM_THREADS: '1',
        TOKENIZERS_PARALLELISM: 'false',
      },
    });

    let combined = '';
    const timer = setTimeout(() => {
      try {
        child.kill('SIGTERM');
      } catch {
      }
      reject(new Error('Waktu instalasi paket melebihi batas (90 detik).'));
    }, 90_000);

    child.stdout.on('data', (chunk: Buffer) => {
      if (combined.length < 16_000) combined += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (combined.length < 16_000) combined += chunk.toString('utf8');
    });
    child.on('error', (err: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      if (err.code === 'ENOENT') {
        reject(new Error(`Binary "${cmd}" tidak ditemukan di host/container ini.`));
        return;
      }
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, output: combined.trim() });
    });
  });
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const access = requireServerAccess(req, id, 'console.read', 'servers:read');
  if (access.error) return access.error;

  const cwd = ensureServerDir(id);
  const stats = summarizeWorkspace(cwd);

  if (access.server.runtime === 'nodejs') {
    const pkgPath = path.join(cwd, 'package.json');
    let dependencies: Record<string, string> = {};
    let devDependencies: Record<string, string> = {};
    let scripts: Record<string, string> = {};
    let hasManifest = false;

    if (fs.existsSync(pkgPath)) {
      hasManifest = true;
      try {
        const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
          dependencies?: Record<string, string>;
          devDependencies?: Record<string, string>;
          scripts?: Record<string, string>;
        };
        dependencies = parsed.dependencies || {};
        devDependencies = parsed.devDependencies || {};
        scripts = parsed.scripts || {};
      } catch {
      }
    }

    return NextResponse.json({
      runtime: 'nodejs',
      hasManifest,
      hasNodeModules: fs.existsSync(path.join(cwd, 'node_modules')),
      dependencies,
      devDependencies,
      scripts,
      requirements: [],
      workspaceStats: stats,
    });
  }

  const reqPath = path.join(cwd, 'requirements.txt');
  let requirements: string[] = [];
  let hasManifest = false;
  if (fs.existsSync(reqPath)) {
    hasManifest = true;
    requirements = fs
      .readFileSync(reqPath, 'utf8')
      .replace(/\r\n/g, '\n')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith('#'));
  }

  return NextResponse.json({
    runtime: 'python',
    hasManifest,
    hasVenv: fs.existsSync(path.join(cwd, '.venv')) || fs.existsSync(path.join(cwd, '.py_packages')),
    dependencies: {},
    devDependencies: {},
    scripts: {},
    requirements,
    workspaceStats: stats,
  });
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const access = requireServerAccess(req, id, 'files.write', 'files:write', {
    allowWhenSuspended: false,
  });
  if (access.error) return access.error;

  try {
    const ip = getClientIp(req);
    const pkgLimitKey = `pkg:${access.user.id}:${id}`;
    const pkgLimit = checkRateLimit(pkgLimitKey, 15, 2 * 60 * 1000);
    if (!pkgLimit.allowed) {
      return NextResponse.json(
        {
          error: `Terlalu banyak operasi paket dalam waktu singkat. Coba lagi dalam ${pkgLimit.retryAfterSeconds} detik.`,
        },
        { status: 429, headers: { 'Retry-After': String(pkgLimit.retryAfterSeconds) } }
      );
    }
    recordRateLimitAttempt(pkgLimitKey, 'packages', 15, 2 * 60 * 1000, 2 * 60 * 1000);

    const raw = unwrapTransportBody(await req.json());
    const parsed = packageMutationSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Nama paket tidak valid.' },
        { status: 400 }
      );
    }

    const { action, packageName } = parsed.data;
    const cwd = ensureServerDir(id);

    if (action === 'install') {
      const pkgBlock = checkBlockedPackageName(packageName, access.server.runtime);
      if (pkgBlock.blocked) {
        recordAbuseIncident({
          serverId: id,
          serverName: access.server.name,
          category: 'ddos_tool',
          detail: `Percobaan instalasi paket terlarang "${packageName}"`,
          timestamp: new Date().toISOString(),
          autoSuspended: false,
        });
        emitDomainChanged({ scope: 'admin', domain: 'abuse' });
        await recordAuditLog({
          serverId: id,
          serverName: access.server.name,
          actorId: access.user.id,
          actorEmail: access.user.email,
          actorName: access.user.name,
          category: 'security',
          action: 'abuse.package_blocked',
          detail: `Memblokir instalasi paket terlarang "${packageName}"`,
          ip,
        });
        return NextResponse.json(
          { error: pkgBlock.reason || `Paket "${packageName}" diblokir oleh kebijakan keamanan.` },
          { status: 403 }
        );
      }

      if (getWorkspaceDiskUsageBytes(cwd) >= MAX_SERVER_DISK_BYTES) {
        return NextResponse.json(
          {
            error: `Kuota disk workspace (${Math.round(MAX_SERVER_DISK_BYTES / (1024 * 1024))} MB) sudah penuh.`,
          },
          { status: 400 }
        );
      }
    }

    if (access.server.runtime === 'nodejs') {
      const pkgPath = path.join(cwd, 'package.json');
      if (!fs.existsSync(pkgPath)) {
        fs.writeFileSync(
          pkgPath,
          JSON.stringify(
            {
              name: access.server.name.toLowerCase().replace(/[^a-z0-9-]+/g, '-') || 'cmnty-app',
              version: '1.0.0',
              private: true,
              dependencies: {},
            },
            null,
            2
          ) + '\n',
          'utf8'
        );
      } else if (action === 'install') {
        const manifestCheck = scanPackageJsonForAbuse(fs.readFileSync(pkgPath, 'utf8'));
        if (manifestCheck.blocked) {
          return NextResponse.json(
            { error: manifestCheck.reason || 'package.json mengandung konfigurasi terlarang.' },
            { status: 403 }
          );
        }
      }

      const args =
        action === 'install'
          ? ['install', '--no-audit', '--no-fund', packageName]
          : ['uninstall', packageName];
      const result = await runPackageCommand('npm', args, cwd);
      if (result.code !== 0) {
        return NextResponse.json(
          { error: result.output || `npm ${action} gagal dengan kode ${result.code}.` },
          { status: 400 }
        );
      }

      emitFilesChanged(id);
      emitDomainChanged({ scope: 'server', serverId: id, domain: 'packages' });
      await recordAuditLog({
        serverId: id,
        serverName: access.server.name,
        actorId: access.user.id,
        actorEmail: access.user.email,
        actorName: access.user.name,
        category: 'files',
        action: `package.${action}`,
        detail: `${action === 'install' ? 'Memasang' : 'Menghapus'} paket npm "${packageName}"`,
        ip: getClientIp(req),
      });

      return NextResponse.json({ ok: true, output: result.output });
    }

    // Python runtime: sync requirements.txt + pip install/uninstall
    const reqPath = path.join(cwd, 'requirements.txt');
    const existingLines = fs.existsSync(reqPath)
      ? fs
          .readFileSync(reqPath, 'utf8')
          .replace(/\r\n/g, '\n')
          .split('\n')
          .map((l) => l.trim())
          .filter((l) => l.length > 0)
      : [];

    if (action === 'install' && existingLines.length > 0) {
      const reqCheck = scanRequirementsForAbuse(existingLines.join('\n'));
      if (reqCheck.blocked) {
        return NextResponse.json(
          { error: reqCheck.reason || 'requirements.txt mengandung paket terlarang.' },
          { status: 403 }
        );
      }
    }

    const basePkg = packageName.split(/[=<>!~\[]/)[0].toLowerCase();
    const venvPip = path.join(cwd, '.venv', 'bin', 'pip');

    if (action === 'install') {
      if (!fs.existsSync(venvPip)) {
        const venvCreate = await runPackageCommand('python3', ['-m', 'venv', '.venv'], cwd);
        if (venvCreate.code !== 0 && fs.existsSync(path.join(cwd, '.venv'))) {
          fs.rmSync(path.join(cwd, '.venv'), { recursive: true, force: true });
        }
      }

      const useVenv = fs.existsSync(venvPip);
      const pipBin = useVenv ? venvPip : 'pip3';
      let installArgs = useVenv
        ? ['install', '--no-cache-dir', '--progress-bar=off', packageName]
        : ['install', '--no-cache-dir', '--progress-bar=off', '--target', '.py_packages', packageName];
      let result = await runPackageCommand(pipBin, installArgs, cwd);
      if (result.code !== 0 && !useVenv && /externally-managed-environment/i.test(result.output)) {
        installArgs = [
          'install',
          '--no-cache-dir',
          '--progress-bar=off',
          '--break-system-packages',
          '--target',
          '.py_packages',
          packageName,
        ];
        result = await runPackageCommand(pipBin, installArgs, cwd);
      }
      if (result.code !== 0) {
        return NextResponse.json(
          { error: result.output || `pip install gagal dengan kode ${result.code}.` },
          { status: 400 }
        );
      }

      const filtered = existingLines.filter(
        (line) => line.startsWith('#') || line.split(/[=<>!~\[]/)[0].toLowerCase() !== basePkg
      );
      filtered.push(packageName);
      fs.writeFileSync(reqPath, filtered.join('\n') + '\n', 'utf8');
    } else {
      const filtered = existingLines.filter(
        (line) => line.startsWith('#') || line.split(/[=<>!~\[]/)[0].toLowerCase() !== basePkg
      );
      fs.writeFileSync(reqPath, filtered.length > 0 ? filtered.join('\n') + '\n' : '', 'utf8');
      if (fs.existsSync(venvPip)) {
        await runPackageCommand(venvPip, ['uninstall', '-y', basePkg], cwd);
      }
    }

    emitFilesChanged(id);
    emitDomainChanged({ scope: 'server', serverId: id, domain: 'packages' });
    await recordAuditLog({
      serverId: id,
      serverName: access.server.name,
      actorId: access.user.id,
      actorEmail: access.user.email,
      actorName: access.user.name,
      category: 'files',
      action: `package.${action}`,
      detail: `${action === 'install' ? 'Memasang' : 'Menghapus'} paket Python "${packageName}"`,
      ip: getClientIp(req),
    });

    return NextResponse.json({ ok: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Gagal memproses paket.';
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
