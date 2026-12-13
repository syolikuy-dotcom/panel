import fs from 'node:fs';
import path from 'node:path';
import type { ServerRuntime } from './types';

export type AbuseCategory =
  | 'ddos_tool'
  | 'network_flood'
  | 'crypto_miner'
  | 'fork_bomb'
  | 'reverse_shell'
  | 'port_scanner'
  | 'metadata_ssrf'
  | 'cpu_abuse'
  | 'disk_abuse';

export interface AbuseScanResult {
  blocked: boolean;
  category?: AbuseCategory;
  ruleId?: string;
  reason?: string;
  file?: string;
}

export interface AbuseStrikeRecord {
  serverId: string;
  serverName: string;
  category: AbuseCategory;
  detail: string;
  timestamp: string;
  autoSuspended: boolean;
}

export const MAX_SERVER_DISK_BYTES = 1536 * 1024 * 1024; // 1.5 GiB workspace cap per server
export const MAX_SINGLE_FILE_BYTES = 50 * 1024 * 1024; // 50 MiB max single file
export const MAX_ZIP_ENTRIES = 2000;
export const MAX_ZIP_UNCOMPRESSED_BYTES = 150 * 1024 * 1024; // 150 MiB max extracted archive
export const MAX_PROCESSES_PER_SERVER = 48;
export const MAX_INSTALL_PROCESSES_PER_SERVER = 96;
export const MAX_OUTBOUND_UDP_PPS = 250;
export const MAX_OUTBOUND_TCP_CPS = 200;
export const MAX_CONCURRENT_OUTBOUND_SOCKETS = 600;
export const MAX_OUTBOUND_TX_BYTES_PER_SEC = 16 * 1024 * 1024; // 16 MiB/s sustained
export const BURST_OUTBOUND_TX_BYTES_PER_SEC = 35 * 1024 * 1024; // 35 MiB/s immediate kill

export const BLOCKED_CLOUD_METADATA_HOSTS = new Set([
  '169.254.169.254',
  '169.254.170.2',
  '100.100.100.200',
  'metadata.google.internal',
  'metadata.goog',
  'fd00:ec2::254',
]);

const BLOCKED_ABUSE_PACKAGES = new Set([
  // DDoS / packet flood / stress-testing tools
  'slowloris',
  'pyloris',
  'goldeneye',
  'hulk',
  'ufonet',
  'loic',
  'hoic',
  'ddos',
  'dos-attack',
  'autocannon',
  'bombardier',
  'artillery',
  'loadtest',
  'vegeta',
  'siege',
  'wrk',
  'locust',
  'boomer',
  'scapy',
  'raw-socket',
  'net-ping',
  'node-libpcap',
  'pcap',
  'impacket',
  'hping',
  'hping3',
  'xerxes',
  'torshammer',
  'synflood',
  'udpflood',
  'httpflood',
  // Port scanners / bruteforce / exploit kits
  'python-nmap',
  'nmap',
  'masscan',
  'zmap',
  'shodan',
  'sqlmap',
  'hydra',
  'pwntools',
  'metasploit',
  'dirsearch',
  'gobuster',
  'ffuf',
  'nuclei',
  'nikto',
  // Crypto-miners
  'xmrig',
  'minerd',
  'cpuminer',
  'ethminer',
  'coinhive',
  'coin-hive',
  'crypto-loot',
  'cryptonight',
  'randomx',
  'stratum',
  'monero-miner',
  'xmrig-proxy',
  // Unmanaged tunnels / anonymizers / relays
  'ngrok',
  'pyngrok',
  'localtunnel',
  'chisel',
  'frp',
  'bore',
  'cloudflared',
  'tor',
  'stem',
  '3proxy',
]);

export const SAFE_NPX_RUNNERS = new Set([
  'tsx',
  'ts-node',
  'nodemon',
  'tsc',
  'prisma',
  'drizzle-kit',
  'next',
  'vite',
  'vitest',
  'jest',
  'eslint',
  'prettier',
]);

export const FORBIDDEN_CHILD_BINARIES = new Set([
  'hping',
  'hping2',
  'hping3',
  'nmap',
  'masscan',
  'zmap',
  'xmrig',
  'minerd',
  'cpuminer',
  'ethminer',
  'hydra',
  'medusa',
  'sqlmap',
  'nikto',
  'nuclei',
  'gobuster',
  'ffuf',
  'aircrack-ng',
  'ettercap',
  'tcpdump',
  'tshark',
  'socat',
  'ncat',
  'nc',
  'netcat',
  'iptables',
  'ip6tables',
  'nft',
  'ufw',
  'sysctl',
  'insmod',
  'modprobe',
  'rmmod',
  'mount',
  'umount',
  'chroot',
  'slowloris',
  'goldeneye',
  'ufonet',
  'torshammer',
  'xerxes',
  'stress',
  'stress-ng',
  'wrk',
  'siege',
  'vegeta',
  'bombardier',
  'ab',
  'ngrok',
  'cloudflared',
  'chisel',
  'frpc',
  'frps',
  '3proxy',
  'tor',
]);

const LEGIT_BUILD_OR_PACKAGE_PATTERN =
  /(?:^|[\s/\\])(?:npm|npx|pnpm|yarn|corepack|pip|pip3|uv|poetry|node-gyp|prebuild-install|cmake|make|gcc|g\+\+|cc|clang|esbuild|swc|tsc|next|vite|webpack|rollup|parcel|tsx|ts-node|tailwindcss|postcss|cargo|rustc|virtualenv|ensurepip|python3?\s+-m\s+(?:pip|venv|ensurepip|build))(?:$|[\s.])/;

const DANGEROUS_CMDLINE_PATTERN =
  /(?:\b(?:hping3?|xmrig|cpuminer|minerd|ethminer|masscan|nmap|zmap|hydra|sqlmap|slowloris|goldeneye|ufonet|torshammer|xerxes|stress-ng?)\b|\/dev\/(?:tcp|udp)\/|:\(\)\s*\{|\b(?:curl|wget)\b[^\n|]{1,180}\|\s*(?:sh|bash)\b)/i;

export function isLegitimateBuildOrPackageCommand(cmdLine: string): boolean {
  const clean = (cmdLine || '').replace(/\0/g, ' ').trim();
  if (!clean) return false;
  if (DANGEROUS_CMDLINE_PATTERN.test(clean)) return false;
  return LEGIT_BUILD_OR_PACKAGE_PATTERN.test(clean);
}

interface ContentRule {
  id: string;
  category: AbuseCategory;
  pattern: RegExp;
  reason: string;
}

const CODE_ABUSE_RULES: ContentRule[] = [
  {
    id: 'miner-stratum',
    category: 'crypto_miner',
    pattern: /\bstratum\+(?:tcp|ssl|http|https):\/\//i,
    reason: 'Terdeteksi protokol mining Stratum (crypto-miner dilarang di host VPS).',
  },
  {
    id: 'miner-binary',
    category: 'crypto_miner',
    pattern: /\b(?:xmrig|cpuminer|minerd|ethminer|coinhive|crypto-loot|moneroocean|supportxmr|hashvault)\b/i,
    reason: 'Terdeteksi referensi software/pool crypto-mining yang melanggar kebijakan host.',
  },
  {
    id: 'ddos-raw-socket',
    category: 'ddos_tool',
    pattern: /\b(?:SOCK_RAW|AF_PACKET|IPPROTO_RAW|IP_HDRINCL|raw-socket)\b/,
    reason: 'Penggunaan raw socket (SOCK_RAW / AF_PACKET) diblokir untuk mencegah packet spoofing/SYN flood.',
  },
  {
    id: 'ddos-tooling-ref',
    category: 'ddos_tool',
    pattern: /\b(?:hping3|hping2|slowloris|pyloris|goldeneye|ufonet|torshammer|xerxes|synflood|udpflood|httpflood|ping\s+-f)\b/i,
    reason: 'Terdeteksi tool/skrip DDoS atau packet flooding yang dapat menyebabkan suspend VPS.',
  },
  {
    id: 'ddos-udp-flood-loop',
    category: 'network_flood',
    pattern: /(?:while\s*(?:\(\s*true\s*\)|True\s*:)|for\s*\(\s*;\s*;\s*\))[\s\S]{0,400}(?:\.sendto\s*\(|\bSOCK_DGRAM\b|\bdgram\.createSocket\b[\s\S]{0,200}\.send\s*\()/,
    reason: 'Terdeteksi loop pengiriman paket UDP tanpa jeda (potensi UDP flood).',
  },
  {
    id: 'scanner-binary',
    category: 'port_scanner',
    pattern: /(?:spawn|exec|execFile|system|popen|Popen|run)\s*\(\s*(?:\[?\s*['"`](?:nmap|masscan|zmap|hydra|sqlmap|nikto|nuclei|gobuster|ffuf)['"`]|\s*['"`][^'"`\n]*\b(?:nmap|masscan|zmap|hydra|sqlmap|nikto)\b)/i,
    reason: 'Eksekusi port scanner atau alat eksploitasi jaringan eksternal dilarang.',
  },
  {
    id: 'fork-bomb-shell',
    category: 'fork_bomb',
    pattern: /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/,
    reason: 'Terdeteksi pola fork bomb shell yang dapat melumpuhkan host.',
  },
  {
    id: 'fork-bomb-loop',
    category: 'fork_bomb',
    pattern: /(?:while\s*(?:\(\s*true\s*\)|True\s*:)|for\s*\(\s*;\s*;\s*\))[\s\S]{0,180}(?:\bos\.fork\s*\(\s*\)|\bcluster\.fork\s*\(\s*\))/,
    reason: 'Terdeteksi loop pembuatan proses (fork bomb) tanpa batas.',
  },
  {
    id: 'reverse-shell',
    category: 'reverse_shell',
    pattern: /(?:\/dev\/(?:tcp|udp)\/|\bbash\s+-i\s+>&|\b(?:nc|ncat|netcat)\s+(?:-[a-zA-Z]*e|-c)\b|\bmkfifo\s+\/tmp\/)/i,
    reason: 'Terdeteksi pola reverse shell / pipe shell berbahaya.',
  },
  {
    id: 'pipe-to-shell-dropper',
    category: 'reverse_shell',
    pattern: /\b(?:curl|wget)\b[^\n|]{1,220}\|\s*(?:sh|bash|zsh|dash)\b/i,
    reason: 'Mengunduh dan mengeksekusi skrip langsung ke shell (curl/wget | sh) diblokir.',
  },
  {
    id: 'metadata-ssrf',
    category: 'metadata_ssrf',
    pattern: /\b(?:169\.254\.169\.254|169\.254\.170\.2|100\.100\.100\.200|metadata\.google\.internal)\b/i,
    reason: 'Akses ke alamat metadata cloud internal (169.254.169.254 / metadata.google.internal) diblokir.',
  },
];

const SCANNABLE_EXTENSIONS = new Set([
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.mts',
  '.cts',
  '.jsx',
  '.tsx',
  '.py',
  '.sh',
  '.bash',
]);

const IGNORED_SCAN_DIRS = new Set([
  'node_modules',
  '.venv',
  '.py_packages',
  '.git',
  '__pycache__',
  '.cmnty_db',
]);

const globalForAbuse = globalThis as unknown as {
  __cmntyAbuseIncidents?: AbuseStrikeRecord[];
  __cmntyAbuseBlockedCount?: number;
};

export function normalizePackageBaseName(packageSpec: string): string {
  let clean = (packageSpec || '').trim().toLowerCase();
  if (!clean) return '';
  if (clean.startsWith('@')) {
    const slashIdx = clean.indexOf('/');
    const atVersionIdx = clean.indexOf('@', slashIdx + 1);
    if (atVersionIdx !== -1) {
      clean = clean.slice(0, atVersionIdx);
    }
    return clean;
  }
  const splitMatch = /^([a-z0-9._-]+)/i.exec(clean);
  return splitMatch ? splitMatch[1].toLowerCase() : clean;
}

export function checkBlockedPackageName(
  packageSpec: string,
  _runtime?: ServerRuntime
): { blocked: boolean; packageName: string; reason?: string } {
  const pkgName = normalizePackageBaseName(packageSpec);
  if (!pkgName) return { blocked: false, packageName: pkgName };

  if (BLOCKED_ABUSE_PACKAGES.has(pkgName)) {
    return {
      blocked: true,
      packageName: pkgName,
      reason: `Paket "${pkgName}" diblokir karena termasuk kategori DDoS/flood, scanner, crypto-miner, atau tunnel proxy yang berisiko menyebabkan suspend VPS.`,
    };
  }
  return { blocked: false, packageName: pkgName };
}

export function scanPackageJsonForAbuse(rawContent: string): AbuseScanResult {
  let parsed: {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
    optionalDependencies?: Record<string, string>;
    scripts?: Record<string, string>;
  };
  try {
    parsed = JSON.parse(rawContent) as typeof parsed;
  } catch {
    return { blocked: false };
  }
  if (!parsed || typeof parsed !== 'object') {
    return { blocked: false };
  }

  const depMaps = [
    parsed.dependencies,
    parsed.devDependencies,
    parsed.optionalDependencies,
  ];
  for (const depMap of depMaps) {
    if (!depMap || typeof depMap !== 'object') continue;
    for (const depName of Object.keys(depMap)) {
      const check = checkBlockedPackageName(depName, 'nodejs');
      if (check.blocked) {
        return {
          blocked: true,
          category: 'ddos_tool',
          ruleId: 'blocked-npm-package',
          reason: check.reason,
          file: 'package.json',
        };
      }
    }
  }

  if (parsed.scripts && typeof parsed.scripts === 'object') {
    for (const [scriptName, cmd] of Object.entries(parsed.scripts)) {
      if (typeof cmd !== 'string') continue;
      for (const rule of CODE_ABUSE_RULES) {
        if (rule.pattern.test(cmd)) {
          return {
            blocked: true,
            category: rule.category,
            ruleId: `package-script:${scriptName}:${rule.id}`,
            reason: `Script "${scriptName}" pada package.json diblokir: ${rule.reason}`,
            file: 'package.json',
          };
        }
      }
    }
  }

  return { blocked: false };
}

export function scanRequirementsForAbuse(rawContent: string): AbuseScanResult {
  const lines = (rawContent || '').replace(/\r\n/g, '\n').split('\n');
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('-')) continue;
    const check = checkBlockedPackageName(trimmed, 'python');
    if (check.blocked) {
      return {
        blocked: true,
        category: 'ddos_tool',
        ruleId: 'blocked-pip-package',
        reason: check.reason,
        file: 'requirements.txt',
      };
    }
  }
  return { blocked: false };
}

export function scanContentForAbuse(relPath: string, content: string): AbuseScanResult {
  const normalized = (relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  const baseName = path.posix.basename(normalized).toLowerCase();

  if (baseName === 'package.json') {
    return scanPackageJsonForAbuse(content);
  }
  if (baseName === 'requirements.txt') {
    return scanRequirementsForAbuse(content);
  }

  const ext = path.posix.extname(baseName);
  if (!SCANNABLE_EXTENSIONS.has(ext)) {
    return { blocked: false };
  }

  const sample = content.length > 512 * 1024 ? content.slice(0, 512 * 1024) : content;
  for (const rule of CODE_ABUSE_RULES) {
    if (rule.pattern.test(sample)) {
      return {
        blocked: true,
        category: rule.category,
        ruleId: rule.id,
        reason: rule.reason,
        file: normalized,
      };
    }
  }

  return { blocked: false };
}

export function scanServerWorkspaceForAbuse(baseDir: string): AbuseScanResult {
  let scannedFiles = 0;
  const maxFiles = 400;

  function walk(dir: string, relPrefix: string): AbuseScanResult | null {
    if (scannedFiles >= maxFiles) return null;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return null;
    }

    for (const entry of entries) {
      if (scannedFiles >= maxFiles) break;
      if (IGNORED_SCAN_DIRS.has(entry.name) || entry.isSymbolicLink()) continue;

      const fullPath = path.join(dir, entry.name);
      const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;

      if (entry.isDirectory()) {
        const sub = walk(fullPath, relPath);
        if (sub?.blocked) return sub;
        continue;
      }

      if (!entry.isFile()) continue;
      const lowerName = entry.name.toLowerCase();
      const ext = path.posix.extname(lowerName);
      if (
        lowerName !== 'package.json' &&
        lowerName !== 'requirements.txt' &&
        !SCANNABLE_EXTENSIONS.has(ext)
      ) {
        continue;
      }

      try {
        const stat = fs.statSync(fullPath);
        if (stat.size > 512 * 1024) continue;
        scannedFiles += 1;
        const content = fs.readFileSync(fullPath, 'utf8');
        const res = scanContentForAbuse(relPath, content);
        if (res.blocked) return res;
      } catch {
      }
    }
    return null;
  }

  return walk(baseDir, '') ?? { blocked: false };
}

export function getWorkspaceDiskUsageBytes(baseDir: string): number {
  let total = 0;
  let visited = 0;
  const maxNodes = 40_000;

  function walk(dir: string) {
    if (visited >= maxNodes) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (visited >= maxNodes) break;
      if (entry.isSymbolicLink() || entry.name === '.cmnty_db') continue;
      visited += 1;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        try {
          total += fs.statSync(fullPath).size;
        } catch {
        }
      }
    }
  }

  walk(baseDir);
  return total;
}

export function recordAbuseIncident(incident: AbuseStrikeRecord): void {
  if (!globalForAbuse.__cmntyAbuseIncidents) {
    globalForAbuse.__cmntyAbuseIncidents = [];
  }
  globalForAbuse.__cmntyAbuseIncidents.unshift(incident);
  if (globalForAbuse.__cmntyAbuseIncidents.length > 100) {
    globalForAbuse.__cmntyAbuseIncidents = globalForAbuse.__cmntyAbuseIncidents.slice(0, 100);
  }
  globalForAbuse.__cmntyAbuseBlockedCount = (globalForAbuse.__cmntyAbuseBlockedCount || 0) + 1;
}

export function getAbuseGuardSummary(): {
  blockedViolationsTotal: number;
  recentIncidents: AbuseStrikeRecord[];
  limits: {
    maxProcessesPerServer: number;
    maxServerDiskMb: number;
    maxOutboundUdpPps: number;
    maxOutboundTcpCps: number;
    maxOutboundTxMbps: number;
  };
} {
  return {
    blockedViolationsTotal: globalForAbuse.__cmntyAbuseBlockedCount || 0,
    recentIncidents: [...(globalForAbuse.__cmntyAbuseIncidents || [])].slice(0, 20),
    limits: {
      maxProcessesPerServer: MAX_PROCESSES_PER_SERVER,
      maxServerDiskMb: Math.round(MAX_SERVER_DISK_BYTES / (1024 * 1024)),
      maxOutboundUdpPps: MAX_OUTBOUND_UDP_PPS,
      maxOutboundTcpCps: MAX_OUTBOUND_TCP_CPS,
      maxOutboundTxMbps: Math.round(MAX_OUTBOUND_TX_BYTES_PER_SEC / (1024 * 1024)),
    },
  };
}
