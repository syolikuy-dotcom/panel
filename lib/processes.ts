import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import {
  DATA_ROOT,
  getServerById,
  listAllServers,
  recordAuditLog,
  updateServerRecord,
} from './db';
import {
  type AbuseCategory,
  BLOCKED_CLOUD_METADATA_HOSTS,
  BURST_OUTBOUND_TX_BYTES_PER_SEC,
  FORBIDDEN_CHILD_BINARIES,
  MAX_CONCURRENT_OUTBOUND_SOCKETS,
  MAX_INSTALL_PROCESSES_PER_SERVER,
  MAX_OUTBOUND_TCP_CPS,
  MAX_OUTBOUND_TX_BYTES_PER_SEC,
  MAX_OUTBOUND_UDP_PPS,
  MAX_PROCESSES_PER_SERVER,
  MAX_SERVER_DISK_BYTES,
  getWorkspaceDiskUsageBytes,
  isLegitimateBuildOrPackageCommand,
  recordAbuseIncident,
  scanPackageJsonForAbuse,
  scanRequirementsForAbuse,
  scanServerWorkspaceForAbuse,
} from './abuse-guard';
import {
  createStreamPartialState,
  processStreamChunk,
  sealStreamPartial,
  type StreamPartialState,
} from './console-stream';
import {
  ensureServerDir,
  readServerDotEnv,
  verifyServerPythonModule,
  verifyServerScriptFile,
} from './files';
import {
  computePanelQuotaSummary,
  parseMeminfoSwapMb,
  parseOsPrettyName,
  parseProcStatCpuSnapshot,
  sampleHostCpuPercent,
  type HostCpuSamplerState,
  type ServerQuotaSample,
} from './host-stats';
import {
  createNetworkTrafficState,
  recordProcessNetworkSample,
  resetNetworkTrafficState,
  sampleNetworkRates,
  type NetworkTrafficState,
} from './network-stats';
import { parseSafeStartupCommand } from './security';
import { getPterodactylMemoryMb, isPterodactylEnvironment } from './env';
import { emitDomainChanged, emitWorkspaceChanged } from './events';
import type { ConsoleLine, HostInfo, ServerConfig, ServerRuntimeMetrics, ServerStatus } from './types';

interface ManagedProcess {
  serverId: string;
  status: ServerStatus;
  child: ChildProcessWithoutNullStreams | null;
  installChild: ChildProcessWithoutNullStreams | null;
  stdinActive: boolean;
  pid: number | null;
  startedAtMs: number | null;
  exitCode: number | null;
  manualStop: boolean;
  oomKilled: boolean;
  abuseKilled: boolean;
  cpuOverLimitMs: number;
  netFloodStreakMs: number;
  pidOverLimitTicks: number;
  lastDiskCheckAtMs: number;
  throttledPaused: boolean;
  throttleResumeTimer: ReturnType<typeof setTimeout> | null;
  abuseStrikeTimestamps: number[];
  oomTimestamps: number[];
  netSockServer: net.Server | null;
  netSockPath: string | null;
  logs: ConsoleLine[];
  partialStates: {
    stdout: StreamPartialState;
    stderr: StreamPartialState;
  };
  lastCpuJiffies?: number;
  lastSampleTimeMs?: number;
  cpuPercent: number;
  memoryMb: number;
  networkState: NetworkTrafficState;
}

const MAX_LOG_LINES = 400;

const globalForPm = globalThis as unknown as {
  __nodalProcesses?: Map<string, ManagedProcess>;
  __nodalEvents?: EventEmitter;
  __nodalWatchdogTimer?: ReturnType<typeof setInterval> | null;
  __nodalSystemVersions?: {
    osDistro: string;
    npmVersion: string | null;
    pythonVersion: string | null;
    pipVersion: string | null;
  };
  __nodalHostCpuSampler?: HostCpuSamplerState;
  __nodalProcTreeCache?: {
    atMs: number;
    childrenByParent: Map<number, number[]>;
    pgrpMembers: Map<number, number[]>;
  };
  __nodalDiskCache?: {
    atMs: number;
    value: { diskTotalGb: number; diskUsedGb: number; diskFreeGb: number };
  };
  __nodalSwapCache?: {
    atMs: number;
    value: { swapTotalMb: number; swapUsedMb: number; swapFreeMb: number };
  };
  __nodalCgroupCpuCache?: {
    atMs: number;
    value: number;
  };
};

function getProcessMap(): Map<string, ManagedProcess> {
  if (!globalForPm.__nodalProcesses) {
    globalForPm.__nodalProcesses = new Map();
  }
  return globalForPm.__nodalProcesses;
}

function getEmitter(): EventEmitter {
  if (!globalForPm.__nodalEvents) {
    const emitter = new EventEmitter();
    emitter.setMaxListeners(200);
    globalForPm.__nodalEvents = emitter;
  }
  return globalForPm.__nodalEvents;
}

function getOrCreateState(serverId: string): ManagedProcess {
  const map = getProcessMap();
  let state = map.get(serverId);
  if (!state) {
    state = {
      serverId,
      status: 'stopped',
      child: null,
      installChild: null,
      stdinActive: false,
      pid: null,
      startedAtMs: null,
      exitCode: null,
      manualStop: false,
      oomKilled: false,
      abuseKilled: false,
      cpuOverLimitMs: 0,
      netFloodStreakMs: 0,
      pidOverLimitTicks: 0,
      lastDiskCheckAtMs: 0,
      throttledPaused: false,
      throttleResumeTimer: null,
      abuseStrikeTimestamps: [],
      oomTimestamps: [],
      netSockServer: null,
      netSockPath: null,
      logs: [],
      partialStates: {
        stdout: createStreamPartialState(),
        stderr: createStreamPartialState(),
      },
      cpuPercent: 0,
      memoryMb: 0,
      networkState: createNetworkTrafficState(),
    };
    map.set(serverId, state);
  }
  return state;
}

const BLOCKED_METADATA_JSON = JSON.stringify(Array.from(BLOCKED_CLOUD_METADATA_HOSTS));
const FORBIDDEN_BINARIES_JSON = JSON.stringify(Array.from(FORBIDDEN_CHILD_BINARIES));

const NODE_NET_HOOK_SOURCE = `'use strict';
const net = require('net');
const path = require('path');

const sockPath = process.env.CMNTY_NET_SOCK;
const scriptPath = process.argv[1] || '';
const isInstallPhase =
  process.env.CMNTY_INSTALL_PHASE === '1' ||
  Boolean(process.env.npm_execpath || process.env.npm_lifecycle_event);
const isPackageRunner =
  isInstallPhase ||
  /(?:^|[\\/\\\\])(?:npm|npx|corepack)-cli\\.js$|(?:^|[\\/\\\\])(?:yarn|pnpm|esbuild|tsc|next|vite|webpack|rollup)\\.(?:c?js|mjs)$|(?:^|[\\/\\\\])(?:node_modules|prebuild-install|node-gyp)[\\/\\\\]/i.test(scriptPath);
const BLOCKED_METADATA = new Set(${BLOCKED_METADATA_JSON});
const FORBIDDEN_BINS = new Set(${FORBIDDEN_BINARIES_JSON});
const MAX_UDP_PPS = ${MAX_OUTBOUND_UDP_PPS};
const MAX_TCP_CPS = ${MAX_OUTBOUND_TCP_CPS};
const MAX_CONCURRENT_SOCKS = ${MAX_CONCURRENT_OUTBOUND_SOCKETS};

function normalizeHost(raw) {
  if (!raw || typeof raw !== 'string') return '';
  let h = raw.trim().toLowerCase();
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  if (h.startsWith('::ffff:')) h = h.slice(7);
  return h;
}

function isLoopbackHost(h) {
  return !h || h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '0.0.0.0';
}

if (sockPath) {
  try {
    const dgram = require('dgram');
    const cp = require('child_process');
    const trackedSockets = new Set();
    let closedRxBytes = 0;
    let closedTxBytes = 0;
    let udpRxBytes = 0;
    let udpTxBytes = 0;
    let lastSentRx = -1;
    let lastSentTx = -1;
    let netTimer = null;
    let netKickTimer = null;
    let udpWindowStart = Date.now();
    let udpPacketsInWindow = 0;
    let tcpWindowStart = Date.now();
    let tcpConnectsInWindow = 0;
    let spawnWindowStart = Date.now();
    let spawnsInWindow = 0;
    let lastAlertAt = 0;

    function sendHookPayload(payload) {
      try {
        const conn = net.createConnection(sockPath, () => {
          conn.end(JSON.stringify(payload) + '\\n');
        });
        conn._cmntyInternalHook = true;
        conn.on('error', () => {});
        conn.unref();
      } catch {}
    }

    function sendAbuseAlert(type, detail, severity) {
      const now = Date.now();
      if (severity !== 'critical' && now - lastAlertAt < 1000) return;
      lastAlertAt = now;
      sendHookPayload({
        pid: process.pid,
        abuseAlert: { type, detail: String(detail || '').slice(0, 220), severity: severity || 'critical' },
      });
    }

    function sendNetCounters(rx, tx) {
      if (rx === lastSentRx && tx === lastSentTx) return;
      lastSentRx = rx;
      lastSentTx = tx;
      sendHookPayload({ pid: process.pid, netRxBytes: rx, netTxBytes: tx });
    }

    if (!isPackageRunner) {
      try {
        const fsMod = require('fs');
        let lastSentStdinActive = false;
        let stdinOffTimer = null;
        let stdinResumed = false;
        let fd0Reads = 0;

        function hasStdinListeners() {
          try {
            return (
              process.stdin.listenerCount('data') > 0 ||
              process.stdin.listenerCount('readable') > 0 ||
              process.stdin.listenerCount('keypress') > 0
            );
          } catch {
            return false;
          }
        }

        function publishStdinState(active) {
          if (active) {
            if (stdinOffTimer) {
              clearTimeout(stdinOffTimer);
              stdinOffTimer = null;
            }
            if (!lastSentStdinActive) {
              lastSentStdinActive = true;
              sendHookPayload({ pid: process.pid, stdinActive: true });
            }
            return;
          }
          if (!lastSentStdinActive || stdinOffTimer) return;
          stdinOffTimer = setTimeout(() => {
            stdinOffTimer = null;
            const stillActive = hasStdinListeners() || stdinResumed || fd0Reads > 0;
            if (!stillActive && lastSentStdinActive) {
              lastSentStdinActive = false;
              sendHookPayload({ pid: process.pid, stdinActive: false });
            }
          }, 140);
          if (stdinOffTimer.unref) stdinOffTimer.unref();
        }

        function evaluateStdinState() {
          publishStdinState(hasStdinListeners() || stdinResumed || fd0Reads > 0);
        }

        process.stdin.on('newListener', (ev) => {
          if (ev === 'data' || ev === 'readable' || ev === 'keypress') {
            publishStdinState(true);
          }
        });

        process.stdin.on('removeListener', (ev) => {
          if (ev === 'data' || ev === 'readable' || ev === 'keypress') {
            evaluateStdinState();
          }
        });

        const origResume = process.stdin.resume;
        process.stdin.resume = function (...args) {
          stdinResumed = true;
          publishStdinState(true);
          return origResume.apply(this, args);
        };

        const origPause = process.stdin.pause;
        process.stdin.pause = function (...args) {
          stdinResumed = false;
          const res = origPause.apply(this, args);
          evaluateStdinState();
          return res;
        };

        const origReadSync = fsMod.readSync;
        fsMod.readSync = function (fd, ...rest) {
          if (fd === 0) {
            fd0Reads += 1;
            publishStdinState(true);
            try {
              return origReadSync.apply(this, [fd, ...rest]);
            } finally {
              fd0Reads = Math.max(0, fd0Reads - 1);
              evaluateStdinState();
            }
          }
          return origReadSync.apply(this, [fd, ...rest]);
        };

        const origRead = fsMod.read;
        fsMod.read = function (fd, ...rest) {
          if (fd === 0 && typeof rest[rest.length - 1] === 'function') {
            const origCb = rest[rest.length - 1];
            fd0Reads += 1;
            publishStdinState(true);
            rest[rest.length - 1] = function (...cbArgs) {
              fd0Reads = Math.max(0, fd0Reads - 1);
              evaluateStdinState();
              return origCb.apply(this, cbArgs);
            };
          }
          return origRead.apply(this, [fd, ...rest]);
        };
      } catch {}

      try {
        const LEGIT_SPAWN_RX = /(?:^|[\\/\\\\\\s])(?:npm|npx|pnpm|yarn|esbuild|swc|tsc|tsx|next|vite|webpack|rollup|node-gyp|prebuild-install|cmake|make|gcc|g\\+\\+|python3?|pip3?|git)(?:$|[\\.\\s])/i;
        function validateChildExec(cmd, argsList) {
          const rawCmd = typeof cmd === 'string' ? cmd : '';
          const binName = path.basename(rawCmd.trim().split(/\\s+/)[0] || '').toLowerCase();
          const joinedArgs = Array.isArray(argsList) ? argsList.join(' ') : '';
          const fullText = (rawCmd + ' ' + joinedArgs).trim();
          if (FORBIDDEN_BINS.has(binName)) {
            sendAbuseAlert('ddos_tool', 'Eksekusi binary terlarang diblokir: ' + binName, 'critical');
            throw new Error('Binary "' + binName + '" diblokir oleh kebijakan keamanan host.');
          }
          if (/(\\/dev\\/(?:tcp|udp)\\/|:\\(\\)\\s*\\{|\\b(?:curl|wget)\\b[^\\n|]{1,180}\\|\\s*(?:sh|bash)\\b|\\b(?:hping3|slowloris|xmrig|masscan|nmap)\\b)/i.test(fullText)) {
            sendAbuseAlert('reverse_shell', 'Perintah shell berbahaya terdeteksi saat spawn: ' + fullText.slice(0, 80), 'critical');
            throw new Error('Eksekusi perintah diblokir oleh kebijakan anti-abuse host.');
          }
          if (LEGIT_SPAWN_RX.test(fullText)) {
            return;
          }
          const now = Date.now();
          if (now - spawnWindowStart > 5000) {
            spawnWindowStart = now;
            spawnsInWindow = 0;
          }
          spawnsInWindow += 1;
          if (spawnsInWindow > 90) {
            sendAbuseAlert('fork_bomb', 'Terlalu banyak spawn child process dalam 5 detik (>90).', 'critical');
            throw new Error('Spawn rate limit exceeded (anti fork-bomb guard).');
          } else if (spawnsInWindow === 46) {
            sendAbuseAlert('fork_bomb', 'Peringatan spawn child process tinggi (' + spawnsInWindow + ' dalam 5 detik).', 'warning');
          }
        }

        for (const fnName of ['spawn', 'spawnSync', 'execFile', 'execFileSync']) {
          const orig = cp[fnName];
          if (typeof orig === 'function') {
            cp[fnName] = function (file, args, ...rest) {
              validateChildExec(file, Array.isArray(args) ? args : []);
              return orig.apply(this, [file, args, ...rest]);
            };
          }
        }
        for (const fnName of ['exec', 'execSync']) {
          const orig = cp[fnName];
          if (typeof orig === 'function') {
            cp[fnName] = function (command, ...rest) {
              validateChildExec(command, []);
              return orig.apply(this, [command, ...rest]);
            };
          }
        }
        const origFork = cp.fork;
        if (typeof origFork === 'function') {
          cp.fork = function (modulePath, args, ...rest) {
            validateChildExec(String(modulePath || 'node-fork'), Array.isArray(args) ? args : []);
            return origFork.apply(this, [modulePath, args, ...rest]);
          };
        }
        try {
          const cluster = require('cluster');
          if (cluster && typeof cluster.fork === 'function') {
            const origClusterFork = cluster.fork;
            cluster.fork = function (...args) {
              validateChildExec('cluster.fork', []);
              return origClusterFork.apply(this, args);
            };
          }
        } catch {}
      } catch {}
    }

    function flushNetSample() {
      let rx = closedRxBytes + udpRxBytes;
      let tx = closedTxBytes + udpTxBytes;
      for (const sock of trackedSockets) {
        try {
          rx += Math.max(0, Number(sock.bytesRead) || 0);
          tx += Math.max(0, Number(sock.bytesWritten) || 0);
        } catch {}
      }
      sendNetCounters(rx, tx);
    }

    function ensureNetTimer() {
      if (!netTimer) {
        netTimer = setInterval(flushNetSample, 400);
        if (netTimer.unref) netTimer.unref();
      }
      if (!netKickTimer) {
        netKickTimer = setTimeout(() => {
          netKickTimer = null;
          flushNetSample();
        }, 120);
        if (netKickTimer.unref) netKickTimer.unref();
      }
    }

    process.once('beforeExit', flushNetSample);

    function extractConnectTarget(args) {
      let cur = args[0];
      while (Array.isArray(cur)) {
        cur = cur[0];
      }
      return cur;
    }

    function parseHostAndPort(args) {
      const target = extractConnectTarget(args);
      if (target && typeof target === 'object') {
        const port = Number(target.port || 0);
        const host = normalizeHost(target.host || target.hostname || target.localAddress || '');
        return { host, port };
      }
      if (typeof target === 'number') {
        const host = typeof args[1] === 'string' ? normalizeHost(args[1]) : 'localhost';
        return { host, port: target };
      }
      return { host: '', port: 0 };
    }

    function isInternalOrPipeConnect(args) {
      const target = extractConnectTarget(args);
      if (typeof target === 'string') return true;
      if (target && typeof target === 'object') {
        if (target.path === sockPath) return true;
        if (typeof target.path === 'string' && !target.port && !target.host) return true;
        if (typeof target.fd === 'number') return true;
      }
      return false;
    }

    function trackTcpSocket(sock) {
      if (!sock || sock._cmntyNetTracked || sock._parent || sock._cmntyInternalHook) return;
      sock._cmntyNetTracked = true;
      trackedSockets.add(sock);
      ensureNetTimer();
      sock.once('close', () => {
        try {
          closedRxBytes += Math.max(0, Number(sock.bytesRead) || 0);
          closedTxBytes += Math.max(0, Number(sock.bytesWritten) || 0);
        } catch {}
        trackedSockets.delete(sock);
        flushNetSample();
      });
    }

    const origConnect = net.Socket.prototype.connect;
    net.Socket.prototype.connect = function (...args) {
      if (!this._cmntyInternalHook && !isInternalOrPipeConnect(args)) {
        const { host, port } = parseHostAndPort(args);
        if (host && BLOCKED_METADATA.has(host)) {
          sendAbuseAlert('metadata_ssrf', 'Upaya akses IP metadata cloud diblokir: ' + host, 'critical');
          throw new Error('Akses ke alamat metadata cloud internal diblokir oleh kebijakan keamanan host.');
        }
        if (port === 25 && !isLoopbackHost(host)) {
          sendAbuseAlert('network_flood', 'Koneksi SMTP outbound port 25 diblokir ke ' + host, 'warning');
          throw new Error('Koneksi keluar SMTP port 25 diblokir.');
        }
        if (!isLoopbackHost(host) && !isPackageRunner) {
          if (trackedSockets.size >= MAX_CONCURRENT_SOCKS) {
            sendAbuseAlert('network_flood', 'Melebihi batas socket outbound bersamaan (' + MAX_CONCURRENT_SOCKS + ').', 'critical');
            throw new Error('Batas koneksi socket keluar terlampaui.');
          }
          const now = Date.now();
          if (now - tcpWindowStart >= 1000) {
            tcpWindowStart = now;
            tcpConnectsInWindow = 0;
          }
          tcpConnectsInWindow += 1;
          if (tcpConnectsInWindow > MAX_TCP_CPS) {
            sendAbuseAlert('network_flood', 'TCP connection flood terdeteksi (' + tcpConnectsInWindow + ' conn/s).', 'critical');
            throw new Error('Batas laju koneksi TCP keluar terlampaui.');
          }
        }
        trackTcpSocket(this);
      }
      return origConnect.apply(this, args);
    };

    const origServerEmit = net.Server.prototype.emit;
    net.Server.prototype.emit = function (ev, ...args) {
      if (ev === 'connection' && args[0] && !this._pipeName) {
        trackTcpSocket(args[0]);
      }
      return origServerEmit.apply(this, [ev, ...args]);
    };

    const origSetBroadcast = dgram.Socket.prototype.setBroadcast;
    if (typeof origSetBroadcast === 'function') {
      dgram.Socket.prototype.setBroadcast = function (flag) {
        if (flag) {
          sendAbuseAlert('network_flood', 'UDP broadcast dinonaktifkan oleh kebijakan keamanan host.', 'warning');
          throw new Error('UDP broadcast tidak diizinkan pada server panel.');
        }
        return origSetBroadcast.apply(this, [flag]);
      };
    }

    const origDgramEmit = dgram.Socket.prototype.emit;
    dgram.Socket.prototype.emit = function (ev, ...args) {
      if (ev === 'message' && args[0] && typeof args[0].length === 'number') {
        udpRxBytes += args[0].length;
        ensureNetTimer();
      }
      return origDgramEmit.apply(this, [ev, ...args]);
    };

    const origDgramSend = dgram.Socket.prototype.send;
    dgram.Socket.prototype.send = function (msg, ...rest) {
      for (const arg of rest) {
        if (typeof arg === 'string') {
          const h = normalizeHost(arg);
          if (BLOCKED_METADATA.has(h) || h === '255.255.255.255') {
            sendAbuseAlert('metadata_ssrf', 'Pengiriman UDP ke host terlarang diblokir: ' + h, 'critical');
            throw new Error('Target UDP diblokir oleh kebijakan keamanan host.');
          }
        }
      }
      const now = Date.now();
      if (now - udpWindowStart >= 1000) {
        udpWindowStart = now;
        udpPacketsInWindow = 0;
      }
      udpPacketsInWindow += 1;
      if (udpPacketsInWindow > MAX_UDP_PPS) {
        sendAbuseAlert('network_flood', 'UDP packet flood terdeteksi (' + udpPacketsInWindow + ' pkt/s).', 'critical');
        throw new Error('Batas laju paket UDP keluar terlampaui (anti-DDoS guard).');
      }
      try {
        if (typeof msg === 'string' || Buffer.isBuffer(msg) || ArrayBuffer.isView(msg)) {
          const offset = typeof rest[0] === 'number' && typeof rest[1] === 'number' ? rest[1] : msg.byteLength ?? msg.length;
          udpTxBytes += Math.max(0, Number(offset) || 0);
          ensureNetTimer();
        } else if (Array.isArray(msg)) {
          let total = 0;
          for (const part of msg) {
            if (part && typeof part.length === 'number') total += part.length;
          }
          udpTxBytes += total;
          ensureNetTimer();
        }
      } catch {}
      return origDgramSend.apply(this, [msg, ...rest]);
    };
  } catch {}
}
`;

const PYTHON_SITECUSTOMIZE_SOURCE = `import json
import os
import sys as _cmnty_sys
import time as _cmnty_time

_sock_path = os.environ.get("CMNTY_NET_SOCK")
_argv0 = str((_cmnty_sys.argv[0] if getattr(_cmnty_sys, "argv", None) else "") or "").lower()
_is_pkg_runner = (
    os.environ.get("CMNTY_INSTALL_PHASE") == "1"
    or any(k.startswith("PIP_") for k in os.environ)
    or any(tok in _argv0 for tok in ("pip", "venv", "ensurepip", "wheel", "setuptools", "uvicorn", "gunicorn"))
)
_BLOCKED_METADATA = set(${BLOCKED_METADATA_JSON})
_FORBIDDEN_BINS = set(${FORBIDDEN_BINARIES_JSON})
_MAX_UDP_PPS = ${MAX_OUTBOUND_UDP_PPS}
_MAX_TCP_CPS = ${MAX_OUTBOUND_TCP_CPS}

if _sock_path:
    try:
        import threading
        import _socket
        import socket as _stdlib_socket

        _orig_c_socket = _socket.socket
        _orig_stdlib_socket = _stdlib_socket.socket
        _net_lock = threading.Lock()
        _net_rx = 0
        _net_tx = 0
        _net_started = False
        _udp_win_start = _cmnty_time.time()
        _udp_win_count = 0
        _tcp_win_start = _cmnty_time.time()
        _tcp_win_count = 0
        _spawn_win_start = _cmnty_time.time()
        _spawn_win_count = 0
        _inet_families = tuple(
            getattr(_socket, name) for name in ("AF_INET", "AF_INET6") if hasattr(_socket, name)
        )

        def _norm_host(h):
            if not h or not isinstance(h, str):
                return ""
            s = h.strip().lower()
            if s.startswith("[") and s.endswith("]"):
                s = s[1:-1]
            if s.startswith("::ffff:"):
                s = s[7:]
            return s

        def _is_loopback(h):
            return not h or h in ("localhost", "127.0.0.1", "::1", "0.0.0.0")

        def _send_abuse_alert(kind, detail, severity="critical"):
            try:
                c = _orig_c_socket(_socket.AF_UNIX, _socket.SOCK_STREAM)
                c.connect(_sock_path)
                payload = {"pid": os.getpid(), "abuseAlert": {"type": kind, "detail": str(detail)[:220], "severity": severity}}
                c.sendall((json.dumps(payload) + "\\n").encode("utf-8"))
                c.close()
            except Exception:
                pass

        def _net_reporter():
            import time
            last_rx = -1
            last_tx = -1
            while True:
                time.sleep(0.4)
                with _net_lock:
                    rx = _net_rx
                    tx = _net_tx
                if rx != last_rx or tx != last_tx:
                    last_rx = rx
                    last_tx = tx
                    try:
                        c = _orig_c_socket(_socket.AF_UNIX, _socket.SOCK_STREAM)
                        c.connect(_sock_path)
                        c.sendall((json.dumps({"pid": os.getpid(), "netRxBytes": rx, "netTxBytes": tx}) + "\\n").encode("utf-8"))
                        c.close()
                    except Exception:
                        pass

        def _ensure_net_thread():
            global _net_started
            if _net_started:
                return
            _net_started = True
            t = threading.Thread(target=_net_reporter, daemon=True)
            t.start()

        def _add_rx(n):
            global _net_rx
            if n and n > 0:
                with _net_lock:
                    _net_rx += int(n)
                _ensure_net_thread()

        def _add_tx(n):
            global _net_tx
            if n and n > 0:
                with _net_lock:
                    _net_tx += int(n)
                _ensure_net_thread()

        def _check_target_addr(addr, is_udp=False):
            global _udp_win_start, _udp_win_count, _tcp_win_start, _tcp_win_count
            host = ""
            port = 0
            if isinstance(addr, tuple) and len(addr) >= 2:
                host = _norm_host(str(addr[0]))
                try:
                    port = int(addr[1])
                except Exception:
                    port = 0
            if host in _BLOCKED_METADATA or host == "255.255.255.255":
                _send_abuse_alert("metadata_ssrf", f"Akses ke metadata/broadcast host diblokir: {host}", "critical")
                raise PermissionError("Akses ke host metadata/broadcast diblokir oleh kebijakan keamanan.")
            if port == 25 and not _is_loopback(host):
                _send_abuse_alert("network_flood", f"Koneksi SMTP port 25 diblokir ke {host}", "warning")
                raise PermissionError("Koneksi SMTP port 25 diblokir.")
            now = _cmnty_time.time()
            with _net_lock:
                if is_udp:
                    if now - _udp_win_start >= 1.0:
                        _udp_win_start = now
                        _udp_win_count = 0
                    _udp_win_count += 1
                    if _udp_win_count > _MAX_UDP_PPS:
                        _send_abuse_alert("network_flood", f"UDP flood terdeteksi ({_udp_win_count} pkt/s).", "critical")
                        raise PermissionError("Batas paket UDP keluar terlampaui (anti-DDoS guard).")
                elif not _is_loopback(host) and not _is_pkg_runner:
                    if now - _tcp_win_start >= 1.0:
                        _tcp_win_start = now
                        _tcp_win_count = 0
                    _tcp_win_count += 1
                    if _tcp_win_count > _MAX_TCP_CPS:
                        _send_abuse_alert("network_flood", f"TCP flood terdeteksi ({_tcp_win_count} conn/s).", "critical")
                        raise PermissionError("Batas koneksi TCP keluar terlampaui.")

        class _CmntyTrackedSocket(_orig_stdlib_socket):
            def __init__(self, family=-1, type=-1, proto=-1, fileno=None):
                af_packet = getattr(_socket, "AF_PACKET", -999)
                sock_raw = getattr(_socket, "SOCK_RAW", -999)
                if family == af_packet or (isinstance(type, int) and (type & 0xF) == sock_raw):
                    _send_abuse_alert("ddos_tool", "Pembuatan raw socket (SOCK_RAW / AF_PACKET) diblokir.", "critical")
                    raise PermissionError("Raw socket diblokir oleh kebijakan keamanan host.")
                super().__init__(family, type, proto, fileno)

            def _is_inet(self):
                try:
                    return self.family in _inet_families
                except Exception:
                    return False

            def setsockopt(self, level, optname, value, *args):
                if level == getattr(_socket, "SOL_SOCKET", -1) and optname == getattr(_socket, "SO_BROADCAST", -1) and value:
                    _send_abuse_alert("network_flood", "SO_BROADCAST diblokir oleh kebijakan keamanan.", "warning")
                    raise PermissionError("UDP broadcast diblokir oleh kebijakan keamanan host.")
                return super().setsockopt(level, optname, value, *args)

            def connect(self, address):
                if self._is_inet():
                    _check_target_addr(address, is_udp=(self.type & 0xF) == getattr(_socket, "SOCK_DGRAM", 2))
                return super().connect(address)

            def connect_ex(self, address):
                if self._is_inet():
                    _check_target_addr(address, is_udp=(self.type & 0xF) == getattr(_socket, "SOCK_DGRAM", 2))
                return super().connect_ex(address)

            def recv(self, bufsize, flags=0):
                data = super().recv(bufsize, flags)
                if self._is_inet():
                    _add_rx(len(data))
                return data

            def recv_into(self, buffer, nbytes=0, flags=0):
                n = super().recv_into(buffer, nbytes, flags)
                if self._is_inet():
                    _add_rx(n)
                return n

            def recvfrom(self, bufsize, flags=0):
                data, addr = super().recvfrom(bufsize, flags)
                if self._is_inet():
                    _add_rx(len(data))
                return data, addr

            def recvfrom_into(self, buffer, nbytes=0, flags=0):
                n, addr = super().recvfrom_into(buffer, nbytes, flags)
                if self._is_inet():
                    _add_rx(n)
                return n, addr

            def send(self, data, flags=0):
                if self._is_inet() and (self.type & 0xF) == getattr(_socket, "SOCK_DGRAM", 2):
                    _check_target_addr(None, is_udp=True)
                n = super().send(data, flags)
                if self._is_inet():
                    _add_tx(n)
                return n

            def sendall(self, data, flags=0):
                res = super().sendall(data, flags)
                if self._is_inet():
                    try:
                        _add_tx(len(data))
                    except Exception:
                        pass
                return res

            def sendto(self, data, *args):
                if self._is_inet():
                    addr = args[-1] if args else None
                    _check_target_addr(addr, is_udp=True)
                n = super().sendto(data, *args)
                if self._is_inet():
                    _add_tx(n)
                return n

        _stdlib_socket.socket = _CmntyTrackedSocket

        try:
            import subprocess as _subprocess

            def _guard_py_exec(cmd_text, cmd_args=None):
                global _spawn_win_start, _spawn_win_count
                cmd_str = " ".join([str(x) for x in cmd_args]) if isinstance(cmd_args, (list, tuple)) else str(cmd_text or "")
                first = (cmd_args[0] if isinstance(cmd_args, (list, tuple)) and cmd_args else cmd_str.split(" ")[0] if cmd_str else "")
                bin_name = os.path.basename(str(first)).lower()
                if bin_name in _FORBIDDEN_BINS:
                    _send_abuse_alert("ddos_tool", f"Binary terlarang diblokir: {bin_name}", "critical")
                    raise PermissionError(f"Binary {bin_name} diblokir oleh kebijakan keamanan host.")
                low = cmd_str.lower()
                if "/dev/tcp/" in low or "/dev/udp/" in low or ":(){" in low or ("curl" in low and "| sh" in low) or ("curl" in low and "| bash" in low):
                    _send_abuse_alert("reverse_shell", "Pola shell berbahaya diblokir di subprocess.", "critical")
                    raise PermissionError("Perintah diblokir oleh kebijakan keamanan host.")
                if _is_pkg_runner or bin_name in ("pip", "pip3", "python", "python3", "npm", "npx", "node", "esbuild", "gcc", "g++", "cc", "make", "cmake", "git", "rustc", "cargo"):
                    return
                now = _cmnty_time.time()
                with _net_lock:
                    if now - _spawn_win_start > 5.0:
                        _spawn_win_start = now
                        _spawn_win_count = 0
                    _spawn_win_count += 1
                    if _spawn_win_count > 90:
                        _send_abuse_alert("fork_bomb", "Spawn subprocess Python berlebihan (>90/5s).", "critical")
                        raise PermissionError("Batas spawn subprocess terlampaui.")
                    elif _spawn_win_count == 46:
                        _send_abuse_alert("fork_bomb", "Peringatan spawn subprocess Python tinggi (>45/5s).", "warning")

            _orig_popen_init = _subprocess.Popen.__init__
            def _cmnty_popen_init(self, args, *pargs, **kwargs):
                _guard_py_exec(args, args if isinstance(args, (list, tuple)) else None)
                return _orig_popen_init(self, args, *pargs, **kwargs)
            _subprocess.Popen.__init__ = _cmnty_popen_init

            _orig_os_system = os.system
            def _cmnty_os_system(cmd):
                _guard_py_exec(cmd)
                return _orig_os_system(cmd)
            os.system = _cmnty_os_system

            if hasattr(os, "popen"):
                _orig_os_popen = os.popen
                def _cmnty_os_popen(cmd, *pargs, **kwargs):
                    _guard_py_exec(cmd)
                    return _orig_os_popen(cmd, *pargs, **kwargs)
                os.popen = _cmnty_os_popen

            if hasattr(os, "fork"):
                _orig_os_fork = os.fork
                def _cmnty_os_fork():
                    _guard_py_exec("os.fork")
                    return _orig_os_fork()
                os.fork = _cmnty_os_fork
        except Exception:
            pass

        try:
            import ssl as _ssl

            _orig_ssl_read = _ssl.SSLSocket.read
            _orig_ssl_write = _ssl.SSLSocket.write
            _orig_ssl_send = _ssl.SSLSocket.send

            def _cmnty_ssl_read(self, *args, **kwargs):
                res = _orig_ssl_read(self, *args, **kwargs)
                if getattr(self, "_sslobj", None) is not None:
                    n = res if isinstance(res, int) else (len(res) if res else 0)
                    if n > 0:
                        _add_rx(n)
                return res

            def _cmnty_ssl_write(self, data):
                n = _orig_ssl_write(self, data)
                if getattr(self, "_sslobj", None) is not None and n and n > 0:
                    _add_tx(n)
                return n

            def _cmnty_ssl_send(self, data, flags=0):
                n = _orig_ssl_send(self, data, flags)
                if getattr(self, "_sslobj", None) is not None and n and n > 0:
                    _add_tx(n)
                return n

            _ssl.SSLSocket.read = _cmnty_ssl_read
            _ssl.SSLSocket.write = _cmnty_ssl_write
            _ssl.SSLSocket.send = _cmnty_ssl_send
        except Exception:
            pass

        try:
            import builtins as _builtins
            import sys as _sys

            _stdin_lock = threading.Lock()
            _stdin_depth = 0
            _stdin_active = False
            _stdin_off_timer = None

            def _send_stdin_active(val):
                try:
                    c = _orig_c_socket(_socket.AF_UNIX, _socket.SOCK_STREAM)
                    c.connect(_sock_path)
                    c.sendall((json.dumps({"pid": os.getpid(), "stdinActive": bool(val)}) + "\\n").encode("utf-8"))
                    c.close()
                except Exception:
                    pass

            def _stdin_off_check():
                global _stdin_active, _stdin_off_timer
                with _stdin_lock:
                    _stdin_off_timer = None
                    if _stdin_depth == 0 and _stdin_active:
                        _stdin_active = False
                        _send_stdin_active(False)

            def _stdin_enter():
                global _stdin_depth, _stdin_active, _stdin_off_timer
                should_send = False
                with _stdin_lock:
                    _stdin_depth += 1
                    if _stdin_off_timer is not None:
                        _stdin_off_timer.cancel()
                        _stdin_off_timer = None
                    if not _stdin_active:
                        _stdin_active = True
                        should_send = True
                if should_send:
                    _send_stdin_active(True)

            def _stdin_exit():
                global _stdin_depth, _stdin_off_timer
                with _stdin_lock:
                    _stdin_depth = max(0, _stdin_depth - 1)
                    if _stdin_depth == 0 and _stdin_active and _stdin_off_timer is None:
                        t = threading.Timer(0.15, _stdin_off_check)
                        t.daemon = True
                        t.start()
                        _stdin_off_timer = t

            _orig_input = _builtins.input
            def _cmnty_input(*args, **kwargs):
                _stdin_enter()
                try:
                    return _orig_input(*args, **kwargs)
                finally:
                    _stdin_exit()
            _builtins.input = _cmnty_input

            _orig_os_read = os.read
            def _cmnty_os_read(fd, n):
                if fd == 0:
                    _stdin_enter()
                    try:
                        return _orig_os_read(fd, n)
                    finally:
                        _stdin_exit()
                return _orig_os_read(fd, n)
            os.read = _cmnty_os_read

            _orig_stdin = _sys.stdin
            if _orig_stdin is not None:
                class _CmntyStdinProxy:
                    def __init__(self, inner):
                        self._inner = inner
                    def read(self, *args, **kwargs):
                        _stdin_enter()
                        try:
                            return self._inner.read(*args, **kwargs)
                        finally:
                            _stdin_exit()
                    def readline(self, *args, **kwargs):
                        _stdin_enter()
                        try:
                            return self._inner.readline(*args, **kwargs)
                        finally:
                            _stdin_exit()
                    def readlines(self, *args, **kwargs):
                        _stdin_enter()
                        try:
                            return self._inner.readlines(*args, **kwargs)
                        finally:
                            _stdin_exit()
                    def __iter__(self):
                        return self
                    def __next__(self):
                        _stdin_enter()
                        try:
                            line = self._inner.readline()
                            if line == "":
                                raise StopIteration
                            return line
                        finally:
                            _stdin_exit()
                    def __getattr__(self, name):
                        return getattr(self._inner, name)
                _sys.stdin = _CmntyStdinProxy(_orig_stdin)
        except Exception:
            pass
    except Exception:
        pass
`;

const RUNTIME_HOOK_DIR = path.join(os.tmpdir(), 'cmnty-panel-runtime-hooks');
const PYTHON_HOOK_DIR = path.join(RUNTIME_HOOK_DIR, 'py');
const NODE_NET_HOOK_PATH = path.join(RUNTIME_HOOK_DIR, 'cmnty-net-hook.cjs');
const PYTHON_SITECUSTOMIZE_PATH = path.join(PYTHON_HOOK_DIR, 'sitecustomize.py');

function ensureRuntimeHooks(): void {
  if (!fs.existsSync(PYTHON_HOOK_DIR)) {
    fs.mkdirSync(PYTHON_HOOK_DIR, { recursive: true });
  }
  if (!fs.existsSync(NODE_NET_HOOK_PATH) || fs.readFileSync(NODE_NET_HOOK_PATH, 'utf8') !== NODE_NET_HOOK_SOURCE) {
    fs.writeFileSync(NODE_NET_HOOK_PATH, NODE_NET_HOOK_SOURCE, 'utf8');
  }
  if (!fs.existsSync(PYTHON_SITECUSTOMIZE_PATH) || fs.readFileSync(PYTHON_SITECUSTOMIZE_PATH, 'utf8') !== PYTHON_SITECUSTOMIZE_SOURCE) {
    fs.writeFileSync(PYTHON_SITECUSTOMIZE_PATH, PYTHON_SITECUSTOMIZE_SOURCE, 'utf8');
  }
}

function clearThrottleTimerAndResume(state: ManagedProcess): void {
  if (state.throttleResumeTimer) {
    clearTimeout(state.throttleResumeTimer);
    state.throttleResumeTimer = null;
  }
  if (state.throttledPaused) {
    state.throttledPaused = false;
    if (state.pid && process.platform !== 'win32') {
      try {
        process.kill(-state.pid, 'SIGCONT');
      } catch {
        try {
          process.kill(state.pid, 'SIGCONT');
        } catch {
        }
      }
    }
  }
}

function normalizeAbuseCategory(raw?: string): AbuseCategory {
  switch (raw) {
    case 'ddos_tool':
    case 'network_flood':
    case 'crypto_miner':
    case 'fork_bomb':
    case 'reverse_shell':
    case 'port_scanner':
    case 'metadata_ssrf':
    case 'cpu_abuse':
    case 'disk_abuse':
      return raw;
    default:
      return 'ddos_tool';
  }
}

export function clearServerAbuseStrikes(serverId: string): void {
  const state = getProcessMap().get(serverId);
  if (!state) return;
  state.abuseStrikeTimestamps = [];
  state.abuseKilled = false;
  state.cpuOverLimitMs = 0;
  state.netFloodStreakMs = 0;
  state.pidOverLimitTicks = 0;
}

export function getServerAbuseStrikeCount(serverId: string): number {
  const state = getProcessMap().get(serverId);
  if (!state) return 0;
  const now = Date.now();
  const recent = state.abuseStrikeTimestamps.filter((ts) => now - ts < 15 * 60_000);
  state.abuseStrikeTimestamps = recent;
  return recent.length;
}

async function handleAbuseViolation(
  serverId: string,
  category: AbuseCategory,
  detail: string,
  options: { killImmediately?: boolean; autoSuspend?: boolean } = {}
): Promise<void> {
  const state = getOrCreateState(serverId);
  const now = Date.now();
  const server = getServerById(serverId);
  const serverName = server?.name || serverId;

  const recentStrikes = state.abuseStrikeTimestamps.filter((ts) => now - ts < 15 * 60_000);
  recentStrikes.push(now);
  state.abuseStrikeTimestamps = recentStrikes;

  const shouldAutoSuspend =
    Boolean(options.autoSuspend) || recentStrikes.length >= 3;

  appendLog(
    serverId,
    'system',
    `[Anti-Abuse Guard] Pelanggaran "${category}" terdeteksi: ${detail}`
  );

  recordAbuseIncident({
    serverId,
    serverName,
    category,
    detail,
    timestamp: new Date(now).toISOString(),
    autoSuspended: shouldAutoSuspend,
  });

  if ((options.killImmediately || shouldAutoSuspend) && !state.abuseKilled) {
    state.abuseKilled = true;
    state.status = 'stopping';
    clearThrottleTimerAndResume(state);
    emitStatus(serverId);
    if (state.installChild) {
      killProcessTree(state.installChild, 'SIGKILL');
    }
    if (state.child) {
      killProcessTree(state.child, 'SIGKILL');
    }
  }

  if (shouldAutoSuspend && server && !server.suspended) {
    const reason = `Auto-suspend Anti-Abuse (${category}): ${detail}`.slice(0, 220);
    try {
      await updateServerRecord(serverId, {
        suspended: true,
        suspendedReason: reason,
        suspendedAt: new Date(now).toISOString(),
      });
      appendLog(
        serverId,
        'system',
        `Server disuspend otomatis oleh proteksi host: ${reason}`
      );
    } catch {
    }
  }

  try {
    await recordAuditLog({
      serverId,
      serverName,
      actorId: null,
      actorEmail: 'system@cmnty.guard',
      actorName: 'cmnty Anti-Abuse',
      category: 'security',
      action: `abuse.${category}`,
      detail: `${detail}${shouldAutoSuspend ? ' [Auto-Suspended]' : ''}`,
      ip: '127.0.0.1',
    });
  } catch {
  }

  emitDomainChanged({ scope: 'admin', domain: 'abuse' });
  emitWorkspaceChanged(`abuse:${serverId}`);
}

function ensureResourceWatchdog(): void {
  if (globalForPm.__nodalWatchdogTimer) return;
  const timer = setInterval(() => {
    const map = getProcessMap();
    if (map.size === 0) return;
    for (const state of map.values()) {
      const isActive =
        state.status === 'running' ||
        state.status === 'starting' ||
        state.status === 'installing' ||
        state.status === 'stopping';
      if (isActive && state.pid) {
        readLinuxProcStats(state);
      }
    }
  }, 750);
  if (timer.unref) timer.unref();
  globalForPm.__nodalWatchdogTimer = timer;
}

function cleanupNetMonitor(state: ManagedProcess): void {
  if (state.netSockServer) {
    try {
      state.netSockServer.close();
    } catch {

    }
    state.netSockServer = null;
  }
  if (state.netSockPath) {
    try {
      fs.rmSync(state.netSockPath, { force: true });
    } catch {

    }
    state.netSockPath = null;
  }
}

async function setupNetMonitor(serverId: string, state: ManagedProcess): Promise<{
  sockPath: string;
}> {
  cleanupNetMonitor(state);
  ensureRuntimeHooks();
  ensureResourceWatchdog();

  const token = crypto.randomBytes(5).toString('hex');
  const sockPath = path.join(os.tmpdir(), `cmnty-net-${serverId}-${token}.sock`);

  const server = net.createServer((conn) => {
    let buf = '';
    conn.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let nl = buf.indexOf('\n');
      while (nl !== -1) {
        const rawLine = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (rawLine) {
          try {
            const msg = JSON.parse(rawLine) as {
              pid?: number;
              netRxBytes?: number;
              netTxBytes?: number;
              stdinActive?: boolean;
              abuseAlert?: {
                type?: string;
                detail?: string;
                severity?: 'warning' | 'critical';
              };
            };
            if (msg.abuseAlert && typeof msg.abuseAlert === 'object') {
              const category = normalizeAbuseCategory(msg.abuseAlert.type);
              const detail = msg.abuseAlert.detail || 'Aktivitas terlarang diblokir oleh sandbox runtime.';
              const isCritical = msg.abuseAlert.severity === 'critical';
              void handleAbuseViolation(serverId, category, detail, {
                killImmediately: isCritical,
                autoSuspend: isCritical,
              });
            }
            if (typeof msg.stdinActive === 'boolean' && state.stdinActive !== msg.stdinActive) {
              state.stdinActive = msg.stdinActive;
              emitStatus(serverId);
            }
            if (
              typeof msg.netRxBytes === 'number' ||
              typeof msg.netTxBytes === 'number'
            ) {
              const samplePid = Number(msg.pid || state.pid || 1);
              recordProcessNetworkSample(
                state.networkState,
                samplePid,
                Number(msg.netRxBytes || 0),
                Number(msg.netTxBytes || 0),
                Date.now()
              );
            }
          } catch {
          }
        }
        nl = buf.indexOf('\n');
      }
    });
    conn.on('error', () => {
    });
  });

  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    server.once('listening', finish);
    server.on('error', () => {

      finish();
    });
    server.listen(sockPath);
  });

  state.netSockServer = server;
  state.netSockPath = sockPath;

  return { sockPath };
}

function pushConsoleLine(
  serverId: string,
  stream: ConsoleLine['stream'],
  text: string
): void {
  const state = getOrCreateState(serverId);
  sealStreamPartial(state.partialStates.stdout);
  sealStreamPartial(state.partialStates.stderr);
  const entry: ConsoleLine = {
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    stream,
    text,
  };
  state.logs.push(entry);
  if (state.logs.length > MAX_LOG_LINES) {
    state.logs.shift();
  }
  getEmitter().emit(`log:${serverId}`, entry);
}

function flushStreamBuffer(
  serverId: string,
  stream: 'stdout' | 'stderr'
): void {
  const state = getOrCreateState(serverId);
  sealStreamPartial(state.partialStates[stream]);
}

function appendStreamChunk(
  serverId: string,
  stream: 'stdout' | 'stderr',
  rawText: string
): void {
  const state = getOrCreateState(serverId);
  const emitted = processStreamChunk({
    logs: state.logs,
    partial: state.partialStates[stream],
    stream,
    rawText,
    maxLines: MAX_LOG_LINES,
    createId: () => crypto.randomUUID(),
    timestamp: new Date().toISOString(),
  });
  const emitter = getEmitter();
  for (const entry of emitted) {
    emitter.emit(`log:${serverId}`, entry);
  }
}

function appendLog(
  serverId: string,
  stream: ConsoleLine['stream'],
  rawText: string
): void {
  if (stream === 'stdout' || stream === 'stderr') {
    appendStreamChunk(serverId, stream, rawText);
    return;
  }
  const lines = rawText.replace(/\r\n/g, '\n').split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (i === lines.length - 1 && line === '') continue;
    pushConsoleLine(serverId, stream, line);
  }
}

function emitStatus(serverId: string): void {
  getEmitter().emit(`status:${serverId}`, getServerMetrics(serverId));
  emitWorkspaceChanged(`status:${serverId}`);
}

function getProcTreeSnapshot(): {
  childrenByParent: Map<number, number[]>;
  pgrpMembers: Map<number, number[]>;
} {
  const now = Date.now();
  const cached = globalForPm.__nodalProcTreeCache;
  if (cached && now - cached.atMs < 350) {
    return cached;
  }

  const childrenByParent = new Map<number, number[]>();
  const pgrpMembers = new Map<number, number[]>();

  try {
    const procEntries = fs.readdirSync('/proc');
    for (const entry of procEntries) {
      if (!/^\d+$/.test(entry)) continue;
      const pid = Number(entry);
      try {
        const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
        const closeParen = stat.lastIndexOf(')');
        if (closeParen === -1) continue;
        const fields = stat.slice(closeParen + 2).split(' ');
        const ppid = Number(fields[1] || 0);
        const pgrp = Number(fields[2] || 0);
        if (ppid > 0) {
          const list = childrenByParent.get(ppid);
          if (list) list.push(pid);
          else childrenByParent.set(ppid, [pid]);
        }
        if (pgrp > 0) {
          const grp = pgrpMembers.get(pgrp);
          if (grp) grp.push(pid);
          else pgrpMembers.set(pgrp, [pid]);
        }
      } catch {
      }
    }
  } catch {
  }

  globalForPm.__nodalProcTreeCache = {
    atMs: now,
    childrenByParent,
    pgrpMembers,
  };
  return { childrenByParent, pgrpMembers };
}

function collectProcessGroupPids(rootPid: number): number[] {
  const pids = new Set<number>([rootPid]);
  try {
    const { childrenByParent, pgrpMembers } = getProcTreeSnapshot();
    const queue: number[] = [rootPid];
    while (queue.length > 0) {
      const current = queue.shift()!;
      const directChildren = childrenByParent.get(current);
      if (directChildren) {
        for (const childPid of directChildren) {
          if (!pids.has(childPid)) {
            pids.add(childPid);
            queue.push(childPid);
          }
        }
      }
      const sameGroup = pgrpMembers.get(current);
      if (sameGroup) {
        for (const grpPid of sameGroup) {
          if (!pids.has(grpPid)) {
            pids.add(grpPid);
            queue.push(grpPid);
          }
        }
      }
    }
  } catch {
  }
  return Array.from(pids);
}

function readLinuxProcStats(state: ManagedProcess): { cpuPercent: number; memoryMb: number } {
  const isActiveState =
    state.status === 'running' ||
    state.status === 'starting' ||
    state.status === 'installing' ||
    state.status === 'stopping';
  if (!state.pid || !isActiveState) {
    return { cpuPercent: 0, memoryMb: 0 };
  }

  try {
    process.kill(state.pid, 0);
  } catch {
    if (state.status === 'running') {
      cleanupNetMonitor(state);
      state.status = 'stopped';
      state.pid = null;
      state.child = null;
      state.startedAtMs = null;
      state.cpuPercent = 0;
      state.memoryMb = 0;
    } else if (!state.child) {
      state.pid = null;
    }
    return { cpuPercent: 0, memoryMb: 0 };
  }

  const now = Date.now();
  const prevSampleTimeMs = state.lastSampleTimeMs ?? now;
  if (state.lastSampleTimeMs !== undefined && now - state.lastSampleTimeMs < 420) {
    return { cpuPercent: state.cpuPercent, memoryMb: state.memoryMb };
  }
  const elapsedMs = Math.max(420, now - prevSampleTimeMs);

  try {
    const pids = collectProcessGroupPids(state.pid);
    const detectInstallOrBuild = (): boolean => {
      if (state.status === 'installing' || Boolean(state.installChild)) {
        return true;
      }
      for (const pid of pids) {
        try {
          const cmdRaw = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8');
          if (isLegitimateBuildOrPackageCommand(cmdRaw)) {
            return true;
          }
        } catch {
        }
      }
      return false;
    };
    const isInstallingOrBuilding = detectInstallOrBuild();
    const maxPids = isInstallingOrBuilding
      ? MAX_INSTALL_PROCESSES_PER_SERVER
      : MAX_PROCESSES_PER_SERVER;
    if (pids.length > maxPids && !state.abuseKilled && !state.manualStop) {
      state.pidOverLimitTicks += 1;
      if (pids.length > maxPids * 1.5 || state.pidOverLimitTicks >= 3) {
        void handleAbuseViolation(
          state.serverId,
          'fork_bomb',
          `Jumlah proses melebihi batas aman (${pids.length}/${maxPids} PID).`,
          { killImmediately: true, autoSuspend: true }
        );
        return { cpuPercent: state.cpuPercent, memoryMb: state.memoryMb };
      }
    } else {
      state.pidOverLimitTicks = 0;
    }

    let totalRssKb = 0;
    let hasRssSample = false;
    let totalJiffies = 0;
    let hasStatSample = false;

    for (const pid of pids) {
      try {
        const content = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
        const match = /VmRSS:\s+(\d+)\s+kB/.exec(content);
        if (match) {
          totalRssKb += Number(match[1]);
          hasRssSample = true;
        }
      } catch {
      }

      try {
        const statContent = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
        const closeParen = statContent.lastIndexOf(')');
        if (closeParen !== -1) {
          const fields = statContent.slice(closeParen + 2).split(' ');
          const utime = Number(fields[11] || 0);
          const stime = Number(fields[12] || 0);
          totalJiffies += utime + stime;
          hasStatSample = true;
        }
      } catch {
      }
    }

    const memoryMb = hasRssSample
      ? Number((totalRssKb / 1024).toFixed(1))
      : state.memoryMb;

    let cpuPercent = state.cpuPercent;
    if (hasStatSample) {
      if (state.lastCpuJiffies !== undefined && state.lastSampleTimeMs !== undefined) {
        const deltaMs = Math.max(100, now - state.lastSampleTimeMs);
        const deltaJiffies = Math.max(0, totalJiffies - state.lastCpuJiffies);
        const effectiveCores = detectEffectiveCpuCores(os.cpus().length);
        cpuPercent = Number(
          Math.min(100 * effectiveCores, ((deltaJiffies * 10) / deltaMs) * 100).toFixed(2)
        );
      }
      state.lastCpuJiffies = totalJiffies;
      state.lastSampleTimeMs = now;
    }

    state.cpuPercent = cpuPercent;
    state.memoryMb = memoryMb;

    const server = getServerById(state.serverId);
    const effectiveMemLimitMb = server
      ? isInstallingOrBuilding
        ? Math.round(server.memoryLimitMb * 1.25)
        : server.memoryLimitMb
      : 0;
    if (server && effectiveMemLimitMb > 0 && memoryMb > effectiveMemLimitMb && state.child && !state.oomKilled) {
      state.oomKilled = true;
      state.status = 'stopping';
      clearThrottleTimerAndResume(state);
      appendLog(
        state.serverId,
        'system',
        `Process exceeded allocated memory limit (${memoryMb} MiB / ${server.memoryLimitMb} MiB). Terminating...`
      );
      emitStatus(state.serverId);
      killProcessTree(state.child, 'SIGKILL');
      return { cpuPercent, memoryMb };
    }

    // Outbound network bandwidth flood guard (exempt package downloads during install)
    if (!state.abuseKilled && !state.manualStop && !isInstallingOrBuilding) {
      const netRates = sampleNetworkRates(state.networkState, now);
      if (netRates.txBytesPerSec >= BURST_OUTBOUND_TX_BYTES_PER_SEC) {
        const mbps = (netRates.txBytesPerSec / (1024 * 1024)).toFixed(1);
        void handleAbuseViolation(
          state.serverId,
          'network_flood',
          `Lonjakan bandwidth outbound ekstrem (${mbps} MiB/s) terdeteksi.`,
          { killImmediately: true, autoSuspend: true }
        );
        return { cpuPercent, memoryMb };
      }
      if (netRates.txBytesPerSec >= MAX_OUTBOUND_TX_BYTES_PER_SEC) {
        state.netFloodStreakMs += elapsedMs;
        if (state.netFloodStreakMs >= 5000) {
          const mbps = (netRates.txBytesPerSec / (1024 * 1024)).toFixed(1);
          void handleAbuseViolation(
            state.serverId,
            'network_flood',
            `Trafik outbound melebihi batas aman secara terus-menerus (${mbps} MiB/s).`,
            { killImmediately: true, autoSuspend: true }
          );
          return { cpuPercent, memoryMb };
        }
      } else {
        state.netFloodStreakMs = Math.max(0, state.netFloodStreakMs - elapsedMs);
      }
    }

    // Smart CPU quota duty-cycle throttling + sustained CPU abuse protection
    // Never throttle or strike during dependency installation, build compilation, or 20s startup warmup
    const inStartupGrace = state.startedAtMs !== null && now - state.startedAtMs < 20_000;
    if (
      server &&
      server.cpuLimitPercent > 0 &&
      state.status === 'running' &&
      !isInstallingOrBuilding &&
      !inStartupGrace &&
      state.child &&
      state.pid &&
      !state.abuseKilled &&
      !state.manualStop
    ) {
      if (cpuPercent > server.cpuLimitPercent * 1.25 && !state.throttledPaused && process.platform !== 'win32') {
        const pauseRatio = Math.min(0.65, Math.max(0.18, 1 - server.cpuLimitPercent / Math.max(1, cpuPercent)));
        const pauseMs = Math.round(pauseRatio * 400);
        try {
          process.kill(-state.pid, 'SIGSTOP');
          state.throttledPaused = true;
          const targetPid = state.pid;
          state.throttleResumeTimer = setTimeout(() => {
            state.throttleResumeTimer = null;
            if (state.throttledPaused) {
              state.throttledPaused = false;
              try {
                process.kill(-targetPid, 'SIGCONT');
              } catch {
                try {
                  process.kill(targetPid, 'SIGCONT');
                } catch {
                }
              }
            }
          }, pauseMs);
          if (state.throttleResumeTimer.unref) state.throttleResumeTimer.unref();
        } catch {
        }
      }

      const sustainedCpuThreshold = Math.max(70, server.cpuLimitPercent * 2);
      const extremeCpuThreshold = Math.max(140, server.cpuLimitPercent * 4);
      if (cpuPercent > sustainedCpuThreshold) {
        state.cpuOverLimitMs += elapsedMs;
        const extremeCpu = cpuPercent > extremeCpuThreshold && state.cpuOverLimitMs >= 20_000;
        if (extremeCpu || state.cpuOverLimitMs >= 45_000) {
          const recentCount = state.abuseStrikeTimestamps.filter((ts) => now - ts < 15 * 60_000).length;
          void handleAbuseViolation(
            state.serverId,
            'cpu_abuse',
            `Pemakaian CPU berkelanjutan melebihi kuota (${cpuPercent.toFixed(1)}% / batas ${server.cpuLimitPercent}%).`,
            { killImmediately: true, autoSuspend: recentCount + 1 >= 3 }
          );
          return { cpuPercent, memoryMb };
        }
      } else if (cpuPercent <= server.cpuLimitPercent * 1.15) {
        state.cpuOverLimitMs = Math.max(0, state.cpuOverLimitMs - elapsedMs * 2);
      }
    } else if (isInstallingOrBuilding || inStartupGrace) {
      clearThrottleTimerAndResume(state);
      state.cpuOverLimitMs = 0;
    }

    // Periodic disk quota check (every 30s)
    if (!state.abuseKilled && !state.manualStop && now - state.lastDiskCheckAtMs >= 30_000) {
      state.lastDiskCheckAtMs = now;
      try {
        const diskBytes = getWorkspaceDiskUsageBytes(ensureServerDir(state.serverId));
        if (diskBytes > MAX_SERVER_DISK_BYTES) {
          const mb = Math.round(diskBytes / (1024 * 1024));
          const maxMb = Math.round(MAX_SERVER_DISK_BYTES / (1024 * 1024));
          void handleAbuseViolation(
            state.serverId,
            'disk_abuse',
            `Ukuran direktori workspace melebihi batas (${mb} MiB / ${maxMb} MiB).`,
            { killImmediately: true, autoSuspend: false }
          );
        }
      } catch {
      }
    }

    return { cpuPercent, memoryMb };
  } catch {
    return { cpuPercent: state.cpuPercent, memoryMb: state.memoryMb };
  }
}

export function getServerMetrics(serverId: string): ServerRuntimeMetrics {
  const state = getOrCreateState(serverId);
  const { cpuPercent, memoryMb } = readLinuxProcStats(state);
  const isActive =
    state.status === 'running' ||
    state.status === 'starting' ||
    state.status === 'installing' ||
    state.status === 'stopping';
  const uptimeSeconds =
    isActive && state.startedAtMs
      ? Math.max(0, Math.floor((Date.now() - state.startedAtMs) / 1000))
      : 0;
  const netRates = isActive
    ? sampleNetworkRates(state.networkState, Date.now())
    : { rxBytesPerSec: 0, txBytesPerSec: 0 };

  return {
    status: state.status,
    pid: state.pid,
    cpuPercent,
    memoryMb,
    networkRxBytesPerSec: netRates.rxBytesPerSec,
    networkTxBytesPerSec: netRates.txBytesPerSec,
    uptimeSeconds,
    exitCode: state.exitCode,
    startedAt: state.startedAtMs ? new Date(state.startedAtMs).toISOString() : null,
    awaitingInput:
      (state.status === 'running' || state.status === 'starting' || state.status === 'installing') &&
      state.stdinActive,
  };
}

export function getConsoleHistory(serverId: string): ConsoleLine[] {
  return [...getOrCreateState(serverId).logs];
}

export function clearConsoleHistory(serverId: string): void {
  const state = getOrCreateState(serverId);
  sealStreamPartial(state.partialStates.stdout);
  sealStreamPartial(state.partialStates.stderr);
  state.logs = [];
  getEmitter().emit(`clear:${serverId}`);
}

export function subscribeConsole(
  serverId: string,
  onLog: (line: ConsoleLine) => void,
  onStatus: (metrics: ServerRuntimeMetrics) => void,
  onClear?: () => void
): () => void {
  const emitter = getEmitter();
  emitter.on(`log:${serverId}`, onLog);
  emitter.on(`status:${serverId}`, onStatus);
  if (onClear) emitter.on(`clear:${serverId}`, onClear);
  return () => {
    emitter.off(`log:${serverId}`, onLog);
    emitter.off(`status:${serverId}`, onStatus);
    if (onClear) emitter.off(`clear:${serverId}`, onClear);
  };
}

function buildSafeEnv(
  serverId: string,
  netMonitor?: { sockPath: string },
  options?: { isInstall?: boolean }
): NodeJS.ProcessEnv {
  const server = getServerById(serverId);
  if (!server) {
    throw new Error('Server tidak ditemukan.');
  }

  const cwd = ensureServerDir(serverId);
  const diskEnv = readServerDotEnv(serverId);
  const existingNodeOpts = diskEnv.NODE_OPTIONS ? `${diskEnv.NODE_OPTIONS} ` : '';
  const safeV8HeapMb = options?.isInstall
    ? Math.min(768, Math.max(384, server.memoryLimitMb))
    : Math.max(128, Math.floor(server.memoryLimitMb * 0.72));
  let nodeOptions =
    server.runtime === 'nodejs' && !existingNodeOpts.includes('--max-old-space-size')
      ? `${existingNodeOpts}--max-old-space-size=${safeV8HeapMb}`.trim()
      : diskEnv.NODE_OPTIONS;

  const cpuCoresShare = Math.max(1, Math.min(4, Math.ceil((server.cpuLimitPercent || 100) / 100)));
  const uvThreadPoolSize = String(Math.max(2, Math.min(4, cpuCoresShare * 2)));

  const pyPackagesDir = path.join(cwd, '.py_packages');
  const pythonPaths: string[] = [];
  if (server.runtime === 'python') {
    if (netMonitor) {
      pythonPaths.push(PYTHON_HOOK_DIR);
    }
    if (fs.existsSync(pyPackagesDir)) {
      pythonPaths.push(pyPackagesDir);
    }
  }
  if (diskEnv.PYTHONPATH) {
    pythonPaths.push(diskEnv.PYTHONPATH);
  }
  const pythonPath = pythonPaths.length > 0 ? pythonPaths.join(path.delimiter) : undefined;

  if (server.runtime === 'nodejs' && netMonitor) {
    const requireFlag = NODE_NET_HOOK_PATH.includes(' ')
      ? `--require "${NODE_NET_HOOK_PATH}"`
      : `--require ${NODE_NET_HOOK_PATH}`;
    nodeOptions = nodeOptions ? `${nodeOptions} ${requireFlag}`.trim() : requireFlag;
  }

  const basePath =
    process.env.PATH || '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';
  const extraBinDirs: string[] = [];
  if (server.runtime === 'nodejs') {
    const nodeBin = path.join(cwd, 'node_modules', '.bin');
    if (fs.existsSync(nodeBin)) extraBinDirs.push(nodeBin);
  } else if (server.runtime === 'python') {
    const venvBin = path.join(cwd, '.venv', 'bin');
    if (fs.existsSync(venvBin)) extraBinDirs.push(venvBin);
  }
  const combinedPath = extraBinDirs.length
    ? `${extraBinDirs.join(path.delimiter)}${path.delimiter}${basePath}`
    : basePath;

  return {
    PATH: combinedPath,
    HOME: cwd,
    LANG: process.env.LANG || 'C.UTF-8',
    LC_ALL: process.env.LC_ALL || 'C.UTF-8',
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
    FORCE_COLOR: '1',
    CLICOLOR: '1',
    CLICOLOR_FORCE: '1',
    NPM_CONFIG_COLOR: 'always',
    npm_config_color: 'always',
    NPM_CONFIG_PROGRESS: 'false',
    npm_config_progress: 'false',
    npm_config_update_notifier: 'false',
    PY_COLORS: '1',
    PYTHONUNBUFFERED: '1',
    PYTHONIOENCODING: 'utf-8',
    PIP_PROGRESS_BAR: 'off',
    NODE_ENV: diskEnv.NODE_ENV || 'production',
    ...diskEnv,
    PORT: String(server.port),
    CMNTY_DB_DIR: path.join(cwd, '.cmnty_db'),
    UV_THREADPOOL_SIZE: uvThreadPoolSize,
    OMP_NUM_THREADS: '1',
    OPENBLAS_NUM_THREADS: '1',
    MKL_NUM_THREADS: '1',
    GOMAXPROCS: String(cpuCoresShare),
    ...(options?.isInstall ? { CMNTY_INSTALL_PHASE: '1' } : {}),
    ...(nodeOptions ? { NODE_OPTIONS: nodeOptions } : {}),
    ...(pythonPath ? { PYTHONPATH: pythonPath } : {}),
    ...(netMonitor
      ? {
          CMNTY_NET_SOCK: netMonitor.sockPath,
        }
      : {}),
  } as unknown as NodeJS.ProcessEnv;
}

function killProcessTree(
  child: ChildProcessWithoutNullStreams,
  signal: NodeJS.Signals
): void {
  const pid = child.pid;
  if (pid && process.platform !== 'win32') {
    if (signal !== 'SIGSTOP' && signal !== 'SIGCONT') {
      try {
        process.kill(-pid, 'SIGCONT');
      } catch {
      }
    }
    try {
      process.kill(-pid, signal);
      return;
    } catch {
    }
  }
  try {
    child.kill(signal);
  } catch {
  }
}

function runProcessCommand(
  serverId: string,
  cwd: string,
  executable: string,
  args: string[],
  netMonitor?: { sockPath: string }
): Promise<void> {
  const state = getOrCreateState(serverId);
  return new Promise<void>((resolve, reject) => {
    const child = spawn(executable, args, {
      cwd,
      env: buildSafeEnv(serverId, netMonitor, { isInstall: true }),
      shell: false,
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    try {
      if (child.pid) os.setPriority(child.pid, 10);
    } catch {
    }
    state.installChild = child;
    state.pid = child.pid ?? null;
    emitStatus(serverId);
    child.stdin.on('error', () => {
    });

    const stdoutDecoder = new StringDecoder('utf8');
    const stderrDecoder = new StringDecoder('utf8');

    child.stdout.on('data', (chunk: Buffer) => {
      const text = stdoutDecoder.write(chunk);
      if (text) appendLog(serverId, 'stdout', text);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      const text = stderrDecoder.write(chunk);
      if (text) appendLog(serverId, 'stderr', text);
    });
    child.on('error', (err) => {
      const remOut = stdoutDecoder.end();
      if (remOut) appendLog(serverId, 'stdout', remOut);
      const remErr = stderrDecoder.end();
      if (remErr) appendLog(serverId, 'stderr', remErr);
      flushStreamBuffer(serverId, 'stdout');
      flushStreamBuffer(serverId, 'stderr');
      if (state.installChild === child) {
        state.installChild = null;
        if (!state.child) state.pid = null;
      }
      reject(new Error(`Failed to execute ${executable}: ${err.message}`));
    });
    child.on('close', (code) => {
      const remOut = stdoutDecoder.end();
      if (remOut) appendLog(serverId, 'stdout', remOut);
      const remErr = stderrDecoder.end();
      if (remErr) appendLog(serverId, 'stderr', remErr);
      flushStreamBuffer(serverId, 'stdout');
      flushStreamBuffer(serverId, 'stderr');
      if (state.installChild === child) {
        state.installChild = null;
        if (!state.child) state.pid = null;
      }
      if (state.manualStop) {
        reject(new Error('Installation aborted by user.'));
        return;
      }
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`Process ${executable} exited with status code ${code ?? 'null'}.`));
      }
    });
  });
}

function hasCommandOnSystem(cmd: string, args: string[]): boolean {
  try {
    const res = spawnSync(cmd, args, { stdio: 'ignore', shell: false });
    return res.status === 0;
  } catch {
    return false;
  }
}

function needsDependencyInstall(server: ServerConfig, cwd: string): boolean {
  if (server.runtime === 'nodejs') {
    const pkgPath = path.join(cwd, 'package.json');
    if (!fs.existsSync(pkgPath)) return false;
    try {
      const pkgJson = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      return (
        Object.keys(pkgJson.dependencies || {}).length +
          Object.keys(pkgJson.devDependencies || {}).length >
        0
      );
    } catch {
      return true;
    }
  }

  const reqPath = path.join(cwd, 'requirements.txt');
  if (!fs.existsSync(reqPath)) return false;
  const reqLines = fs
    .readFileSync(reqPath, 'utf8')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));
  return reqLines.length > 0;
}

async function ensureServerDependencies(server: ServerConfig, cwd: string): Promise<void> {
  const state = getOrCreateState(server.id);

  const diskBytes = getWorkspaceDiskUsageBytes(cwd);
  if (diskBytes >= MAX_SERVER_DISK_BYTES) {
    const maxDiskMb = Math.round(MAX_SERVER_DISK_BYTES / (1024 * 1024));
    throw new Error(`Kuota penyimpanan workspace server (${maxDiskMb} MiB) telah penuh. Hapus file lama sebelum memasang dependensi.`);
  }

  if (server.runtime === 'nodejs') {
    const pkgPath = path.join(cwd, 'package.json');
    if (!fs.existsSync(pkgPath)) {
      return;
    }

    let rawPkg = '';
    let pkgJson: { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    try {
      rawPkg = fs.readFileSync(pkgPath, 'utf8');
      pkgJson = JSON.parse(rawPkg);
    } catch {
      state.status = 'error';
      state.startedAtMs = null;
      emitStatus(server.id);
      const msg = 'Invalid package.json file (malformed JSON syntax).';
      appendLog(server.id, 'system', msg);
      throw new Error(msg);
    }

    const pkgScan = scanPackageJsonForAbuse(rawPkg);
    if (pkgScan.blocked) {
      await handleAbuseViolation(server.id, pkgScan.category || 'ddos_tool', pkgScan.reason || 'Paket terlarang pada package.json.', {
        killImmediately: false,
        autoSuspend: false,
      });
      state.status = 'error';
      state.startedAtMs = null;
      emitStatus(server.id);
      throw new Error(pkgScan.reason || 'package.json mengandung paket atau skrip berbahaya.');
    }

    const depCount =
      Object.keys(pkgJson.dependencies || {}).length +
      Object.keys(pkgJson.devDependencies || {}).length;
    if (depCount === 0) {
      return;
    }

    state.status = 'installing';
    emitStatus(server.id);
    appendLog(server.id, 'system', 'Installing dependencies from package.json...');

    const netMonitor = await setupNetMonitor(server.id, state);
    try {
      await runProcessCommand(
        server.id,
        cwd,
        'npm',
        ['install', '--no-audit', '--no-fund', '--foreground-scripts'],
        netMonitor
      );
      appendLog(server.id, 'system', 'Dependencies from package.json installed successfully.');
    } catch (err) {
      cleanupNetMonitor(state);
      if (state.manualStop) {
        state.status = 'stopped';
        state.pid = null;
        state.startedAtMs = null;
        state.cpuPercent = 0;
        state.memoryMb = 0;
        emitStatus(server.id);
        throw err;
      }
      state.status = 'error';
      state.pid = null;
      state.startedAtMs = null;
      state.cpuPercent = 0;
      state.memoryMb = 0;
      emitStatus(server.id);
      const msg = err instanceof Error ? err.message : 'Failed to install dependencies from package.json.';
      appendLog(server.id, 'system', msg);
      throw new Error(msg);
    }
    return;
  }

  const reqPath = path.join(cwd, 'requirements.txt');
  if (!fs.existsSync(reqPath)) {
    return;
  }

  const rawReq = fs.readFileSync(reqPath, 'utf8');
  const reqScan = scanRequirementsForAbuse(rawReq);
  if (reqScan.blocked) {
    await handleAbuseViolation(server.id, reqScan.category || 'ddos_tool', reqScan.reason || 'Paket terlarang pada requirements.txt.', {
      killImmediately: false,
      autoSuspend: false,
    });
    state.status = 'error';
    state.startedAtMs = null;
    emitStatus(server.id);
    throw new Error(reqScan.reason || 'requirements.txt mengandung paket berbahaya.');
  }

  const reqLines = rawReq
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));

  if (reqLines.length === 0) {
    return;
  }

  state.status = 'installing';
  emitStatus(server.id);
  appendLog(server.id, 'system', 'Installing dependencies from requirements.txt...');

  const netMonitor = await setupNetMonitor(server.id, state);
  const venvPip = path.join(cwd, '.venv', 'bin', 'pip');
  try {
    if (!fs.existsSync(venvPip)) {
      try {
        await runProcessCommand(server.id, cwd, 'python3', ['-m', 'venv', '.venv'], netMonitor);
      } catch (venvErr) {
        if (state.manualStop) throw venvErr;
        if (fs.existsSync(path.join(cwd, '.venv'))) {
          fs.rmSync(path.join(cwd, '.venv'), { recursive: true, force: true });
        }
      }
    }

    if (state.manualStop) {
      throw new Error('Installation aborted by user.');
    }

    if (fs.existsSync(venvPip)) {
      await runProcessCommand(
        server.id,
        cwd,
        venvPip,
        ['install', '--no-cache-dir', '--progress-bar=off', '-r', 'requirements.txt'],
        netMonitor
      );
      appendLog(server.id, 'system', 'Dependencies from requirements.txt installed into .venv.');
      return;
    }

    if (hasCommandOnSystem('pip3', ['--version'])) {
      try {
        await runProcessCommand(
          server.id,
          cwd,
          'pip3',
          ['install', '--no-cache-dir', '--progress-bar=off', '--target', '.py_packages', '-r', 'requirements.txt'],
          netMonitor
        );
      } catch (pipErr) {
        if (state.manualStop) throw pipErr;
        await runProcessCommand(
          server.id,
          cwd,
          'pip3',
          ['install', '--break-system-packages', '--no-cache-dir', '--progress-bar=off', '--target', '.py_packages', '-r', 'requirements.txt'],
          netMonitor
        );
      }
      appendLog(server.id, 'system', 'Dependencies from requirements.txt installed successfully.');
      return;
    }

    if (hasCommandOnSystem('python3', ['-m', 'pip', '--version'])) {
      try {
        await runProcessCommand(
          server.id,
          cwd,
          'python3',
          ['-m', 'pip', 'install', '--no-cache-dir', '--progress-bar=off', '--target', '.py_packages', '-r', 'requirements.txt'],
          netMonitor
        );
      } catch (pipErr) {
        if (state.manualStop) throw pipErr;
        await runProcessCommand(
          server.id,
          cwd,
          'python3',
          ['-m', 'pip', 'install', '--break-system-packages', '--no-cache-dir', '--progress-bar=off', '--target', '.py_packages', '-r', 'requirements.txt'],
          netMonitor
        );
      }
      appendLog(server.id, 'system', 'Dependencies from requirements.txt installed successfully.');
      return;
    }

    throw new Error(
      'Found requirements.txt, but neither pip3 nor python3-venv is available on the host system.'
    );
  } catch (err) {
    cleanupNetMonitor(state);
    if (state.manualStop) {
      state.status = 'stopped';
      state.pid = null;
      state.startedAtMs = null;
      state.cpuPercent = 0;
      state.memoryMb = 0;
      emitStatus(server.id);
      throw err;
    }
    state.status = 'error';
    state.pid = null;
    state.startedAtMs = null;
    state.cpuPercent = 0;
    state.memoryMb = 0;
    emitStatus(server.id);
    const msg = err instanceof Error ? err.message : 'Failed to install dependencies from requirements.txt.';
    appendLog(server.id, 'system', msg);
    throw new Error(msg);
  }
}

function resolvePythonExecutable(cwd: string, requestedExecutable: string): string {
  const venvBin = path.join(cwd, '.venv', 'bin', requestedExecutable);
  if (fs.existsSync(venvBin)) {
    return venvBin;
  }
  const venvPy3 = path.join(cwd, '.venv', 'bin', 'python3');
  if (fs.existsSync(venvPy3) && (requestedExecutable === 'python' || requestedExecutable === 'python3')) {
    return venvPy3;
  }
  if (requestedExecutable === 'python' && !hasCommandOnSystem('python', ['--version'])) {
    if (hasCommandOnSystem('python3', ['--version'])) {
      return 'python3';
    }
  }
  return requestedExecutable;
}

function resolveNodeExecutable(cwd: string, requestedExecutable: string): string {
  if (requestedExecutable !== 'node' && requestedExecutable !== 'npm' && requestedExecutable !== 'npx') {
    const localBin = path.join(cwd, 'node_modules', '.bin', requestedExecutable);
    if (fs.existsSync(localBin)) {
      return localBin;
    }
  }
  return requestedExecutable;
}

function waitStartupStep(ms: number, state: ManagedProcess): Promise<boolean> {
  if (state.manualStop) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    setTimeout(() => {
      resolve(!state.manualStop);
    }, ms);
  });
}

function abortStartupBeforeSpawn(serverId: string, state: ManagedProcess): void {
  cleanupNetMonitor(state);
  state.status = 'stopped';
  state.pid = null;
  state.startedAtMs = null;
  state.cpuPercent = 0;
  state.memoryMb = 0;
  appendLog(serverId, 'system', 'Server marked as offline...');
  emitStatus(serverId);
}

async function launchServerProcess(
  server: ServerConfig,
  cwd: string,
  parsed: ReturnType<typeof parseSafeStartupCommand>,
  skipInstallCheck: boolean
): Promise<void> {
  const serverId = server.id;
  const state = getOrCreateState(serverId);

  if (!(await waitStartupStep(140, state))) {
    abortStartupBeforeSpawn(serverId, state);
    return;
  }
  appendLog(serverId, 'system', 'Checking server disk space usage, this could take a few seconds...');
  try {
    fs.statfsSync(cwd);
  } catch {
  }

  if (!(await waitStartupStep(160, state))) {
    abortStartupBeforeSpawn(serverId, state);
    return;
  }
  appendLog(serverId, 'system', 'Updating process configuration files...');
  try {
    readServerDotEnv(serverId);
  } catch {
  }

  if (!(await waitStartupStep(160, state))) {
    abortStartupBeforeSpawn(serverId, state);
    return;
  }
  appendLog(serverId, 'system', 'Ensuring file permissions are set correctly, this could take a few seconds...');
  try {
    fs.accessSync(cwd, fs.constants.R_OK | fs.constants.W_OK);
  } catch {
  }

  if (!(await waitStartupStep(140, state))) {
    abortStartupBeforeSpawn(serverId, state);
    return;
  }

  if (!skipInstallCheck) {
    try {
      await ensureServerDependencies(server, cwd);
    } catch {
      return;
    }
    if (!(await waitStartupStep(140, state))) {
      abortStartupBeforeSpawn(serverId, state);
      return;
    }
  }

  if (state.manualStop) {
    abortStartupBeforeSpawn(serverId, state);
    return;
  }

  const launchExecutable =
    server.runtime === 'python'
      ? resolvePythonExecutable(cwd, parsed.executable)
      : resolveNodeExecutable(cwd, parsed.executable);

  state.status = 'starting';
  emitStatus(serverId);

  const netMonitor = await setupNetMonitor(serverId, state);

  if (state.manualStop) {
    abortStartupBeforeSpawn(serverId, state);
    return;
  }

  appendLog(serverId, 'system', `container@cmnty~ ${server.startupCommand}`);

  if (!(await waitStartupStep(120, state))) {
    abortStartupBeforeSpawn(serverId, state);
    return;
  }

  const child = spawn(launchExecutable, parsed.args, {
    cwd,
    env: buildSafeEnv(serverId, netMonitor),
    shell: false,
    detached: process.platform !== 'win32',
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  try {
    if (child.pid) os.setPriority(child.pid, 10);
  } catch {
  }

  state.child = child;
  state.stdinActive = false;
  state.pid = child.pid ?? null;
  state.startedAtMs = state.startedAtMs ?? Date.now();
  state.status = 'running';
  readLinuxProcStats(state);
  appendLog(serverId, 'system', 'Server marked as running...');
  emitStatus(serverId);
  setTimeout(() => {
    if (state.pid && state.status === 'running') {
      emitStatus(serverId);
    }
  }, 250);
  setTimeout(() => {
    if (state.pid && state.status === 'running') {
      emitStatus(serverId);
    }
  }, 600);

  child.stdin.on('error', () => {
  });

  const stdoutDecoder = new StringDecoder('utf8');
  const stderrDecoder = new StringDecoder('utf8');

  child.stdout.on('data', (chunk: Buffer) => {
    const text = stdoutDecoder.write(chunk);
    if (text) appendLog(serverId, 'stdout', text);
  });

  child.stderr.on('data', (chunk: Buffer) => {
    const text = stderrDecoder.write(chunk);
    if (text) appendLog(serverId, 'stderr', text);
  });

  child.on('error', (err) => {
    clearThrottleTimerAndResume(state);
    const remOut = stdoutDecoder.end();
    if (remOut) appendLog(serverId, 'stdout', remOut);
    const remErr = stderrDecoder.end();
    if (remErr) appendLog(serverId, 'stderr', remErr);
    flushStreamBuffer(serverId, 'stdout');
    flushStreamBuffer(serverId, 'stderr');
    cleanupNetMonitor(state);
    appendLog(serverId, 'system', `Failed to start container process: ${err.message}`);
    state.status = 'error';
    state.child = null;
    state.stdinActive = false;
    state.pid = null;
    state.startedAtMs = null;
    state.cpuPercent = 0;
    state.memoryMb = 0;
    resetNetworkTrafficState(state.networkState);
    appendLog(serverId, 'system', 'Server marked as offline...');
    emitStatus(serverId);
  });

  child.on('close', (code) => {
    clearThrottleTimerAndResume(state);
    const remOut = stdoutDecoder.end();
    if (remOut) appendLog(serverId, 'stdout', remOut);
    const remErr = stderrDecoder.end();
    if (remErr) appendLog(serverId, 'stderr', remErr);
    flushStreamBuffer(serverId, 'stdout');
    flushStreamBuffer(serverId, 'stderr');
    cleanupNetMonitor(state);
    state.child = null;
    state.stdinActive = false;
    state.pid = null;
    state.exitCode = code;
    state.cpuPercent = 0;
    state.memoryMb = 0;
    state.cpuOverLimitMs = 0;
    state.netFloodStreakMs = 0;
    resetNetworkTrafficState(state.networkState);
    const wasManual = state.manualStop;
    const wasOom = state.oomKilled;
    const wasAbuse = state.abuseKilled;
    state.oomKilled = false;
    state.abuseKilled = false;
    state.status = (code === 0 || wasManual) && !wasOom && !wasAbuse ? 'stopped' : 'error';
    state.startedAtMs = null;

    if (wasOom) {
      const nowMs = Date.now();
      state.oomTimestamps = state.oomTimestamps.filter((ts) => nowMs - ts < 5 * 60_000);
      state.oomTimestamps.push(nowMs);
    }

    if (wasAbuse) {
      appendLog(serverId, 'system', 'Process terminated by Anti-Abuse Guard. Auto-restart disabled for this stop.');
    } else if (wasOom || (!wasManual && code !== 0)) {
      appendLog(serverId, 'system', '---------- Detected server process in a crashed state! ----------');
      appendLog(serverId, 'system', `Exit code: ${code ?? 'null'}`);
      appendLog(serverId, 'system', `Out of memory: ${wasOom ? 'true' : 'false'}`);
    }
    appendLog(serverId, 'system', 'Server marked as offline...');
    emitStatus(serverId);

    const oomLoopBlocked = wasOom && state.oomTimestamps.length >= 4;
    if (oomLoopBlocked) {
      appendLog(serverId, 'system', 'Auto-restart halted: excessive out-of-memory crashes detected in the last 5 minutes.');
    }

    const latestConfig = getServerById(serverId);
    if (
      !wasManual &&
      !wasAbuse &&
      !oomLoopBlocked &&
      latestConfig?.autoRestart &&
      !latestConfig?.suspended &&
      (code !== 0 || wasOom)
    ) {
      appendLog(serverId, 'system', 'Auto-restart enabled: rebooting server in 2 seconds...');
      setTimeout(() => {
        const refreshedConfig = getServerById(serverId);
        if (!refreshedConfig || refreshedConfig.suspended || !refreshedConfig.autoRestart) {
          return;
        }
        const current = getOrCreateState(serverId);
        if (current.status === 'error' || current.status === 'stopped') {
          startServerProcess(serverId).catch((err) => {
            appendLog(serverId, 'system', `Auto-restart failed: ${err.message}`);
          });
        }
      }, 2000);
    }
  });
}

export async function startServerProcess(serverId: string): Promise<ServerRuntimeMetrics> {
  const server = getServerById(serverId);
  if (!server) {
    throw new Error('Server tidak ditemukan.');
  }
  if (server.suspended) {
    throw new Error(
      `Server sedang disuspend oleh administrator${server.suspendedReason ? `: ${server.suspendedReason}` : '.'}`
    );
  }

  const state = getOrCreateState(serverId);
  if (
    state.status === 'running' ||
    state.status === 'starting' ||
    state.status === 'installing' ||
    state.status === 'stopping'
  ) {
    throw new Error(`Server sedang dalam status "${state.status}".`);
  }

  state.status = 'starting';
  state.startedAtMs = Date.now();
  state.manualStop = false;
  state.oomKilled = false;
  state.abuseKilled = false;
  state.cpuOverLimitMs = 0;
  state.netFloodStreakMs = 0;
  state.pidOverLimitTicks = 0;
  state.lastDiskCheckAtMs = 0;
  clearThrottleTimerAndResume(state);
  state.exitCode = null;
  state.lastCpuJiffies = undefined;
  state.lastSampleTimeMs = undefined;
  resetNetworkTrafficState(state.networkState);
  emitStatus(serverId);
  ensureResourceWatchdog();

  appendLog(serverId, 'system', 'Server marked as starting...');

  let cwd: string;
  let parsed: ReturnType<typeof parseSafeStartupCommand>;
  try {
    if (server.runtime === 'python') {
      const hasPython =
        hasCommandOnSystem('python3', ['--version']) ||
        hasCommandOnSystem('python', ['--version']);
      if (!hasPython) {
        throw new Error(
          'Runtime Python (python3) tidak tersedia di container host ini. Gunakan server Node.js atau jalankan panel pada environment yang mendukung Python.'
        );
      }
    } else if (!hasCommandOnSystem('node', ['--version'])) {
      throw new Error('Runtime Node.js (node) tidak ditemukan pada PATH sistem host.');
    }

    cwd = ensureServerDir(serverId);

    const diskUsage = getWorkspaceDiskUsageBytes(cwd);
    if (diskUsage > MAX_SERVER_DISK_BYTES) {
      const maxDiskMb = Math.round(MAX_SERVER_DISK_BYTES / (1024 * 1024));
      throw new Error(
        `Kuota penyimpanan server (${maxDiskMb} MiB) terlampaui (${Math.round(diskUsage / (1024 * 1024))} MiB). Hapus file besar terlebih dahulu.`
      );
    }

    const scanResult = scanServerWorkspaceForAbuse(cwd);
    if (scanResult.blocked) {
      await handleAbuseViolation(
        serverId,
        scanResult.category || 'ddos_tool',
        `${scanResult.reason || 'Konten berbahaya terdeteksi'}${scanResult.file ? ` (${scanResult.file})` : ''}`,
        { killImmediately: false, autoSuspend: false }
      );
      throw new Error(
        `${scanResult.reason || 'Skrip berbahaya diblokir.'}${scanResult.file ? ` [File: ${scanResult.file}]` : ''}`
      );
    }

    parsed = parseSafeStartupCommand(server.startupCommand, server.runtime);

    if (parsed.npmScriptName) {
      const pkgPath = path.join(cwd, 'package.json');
      if (!fs.existsSync(pkgPath)) {
        throw new Error(
          `Entrypoint file "package.json" was not found in this server directory.`
        );
      }
      let pkgJson: { scripts?: Record<string, string> };
      try {
        pkgJson = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      } catch {
        throw new Error('Invalid package.json file.');
      }
      const scriptCmd = pkgJson.scripts?.[parsed.npmScriptName];
      if (!scriptCmd) {
        throw new Error(`Script "${parsed.npmScriptName}" was not found in package.json.`);
      }
      const innerParsed = parseSafeStartupCommand(scriptCmd, 'nodejs');
      if (innerParsed.scriptArg) {
        verifyServerScriptFile(serverId, innerParsed.scriptArg);
      }
    } else if (parsed.pythonModule) {
      verifyServerPythonModule(serverId, parsed.pythonModule, parsed.args);
    } else if (parsed.scriptArg) {
      verifyServerScriptFile(serverId, parsed.scriptArg);
    }
  } catch (err) {
    state.status = 'error';
    state.pid = null;
    state.startedAtMs = null;
    state.cpuPercent = 0;
    state.memoryMb = 0;
    const msg = err instanceof Error ? err.message : 'Invalid startup script configuration.';
    appendLog(serverId, 'system', `Failed to start server: ${msg}`);
    appendLog(serverId, 'system', 'Server marked as offline...');
    emitStatus(serverId);
    throw err;
  }

  const requiresInstall = needsDependencyInstall(server, cwd);
  state.status = requiresInstall ? 'installing' : 'starting';
  emitStatus(serverId);

  if (isPterodactylEnvironment()) {
    appendLog(serverId, 'system', `Container host mode aktif · Port internal server: ${server.port}`);
  }

  void launchServerProcess(server, cwd, parsed, !requiresInstall);
  return getServerMetrics(serverId);
}

export async function stopServerProcess(serverId: string, forceKill = false): Promise<ServerRuntimeMetrics> {
  const state = getOrCreateState(serverId);
  clearThrottleTimerAndResume(state);

  if (state.installChild) {
    state.manualStop = true;
    state.status = 'stopping';
    emitStatus(serverId);
    const installChild = state.installChild;

    if (forceKill) {
      appendLog(serverId, 'system', 'Server marked as killing (SIGKILL)...');
      killProcessTree(installChild, 'SIGKILL');
    } else {
      appendLog(serverId, 'system', 'Server marked as stopping...');
      killProcessTree(installChild, 'SIGTERM');
    }

    await new Promise<void>((resolve) => {
      if (!state.installChild) {
        resolve();
        return;
      }
      let settled = false;
      let killGraceTimer: ReturnType<typeof setTimeout> | null = null;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (killGraceTimer) clearTimeout(killGraceTimer);
        resolve();
      };
      const timer = setTimeout(() => {
        if (state.installChild) {
          appendLog(serverId, 'system', 'Installer did not respond to stop signal; sending SIGKILL...');
          killProcessTree(state.installChild, 'SIGKILL');
          killGraceTimer = setTimeout(done, 1200);
        } else {
          done();
        }
      }, forceKill ? 1200 : 3500);

      installChild.once('close', done);
    });

    state.installChild = null;
    state.pid = null;
    state.startedAtMs = null;
    state.cpuPercent = 0;
    state.memoryMb = 0;
    state.status = 'stopped';
    resetNetworkTrafficState(state.networkState);
    appendLog(serverId, 'system', 'Server marked as offline...');
    emitStatus(serverId);
    return getServerMetrics(serverId);
  }

  if (!state.child || !state.pid) {
    state.manualStop = true;
    state.stdinActive = false;
    state.status = 'stopped';
    state.pid = null;
    state.startedAtMs = null;
    state.cpuPercent = 0;
    state.memoryMb = 0;
    resetNetworkTrafficState(state.networkState);
    emitStatus(serverId);
    return getServerMetrics(serverId);
  }

  state.manualStop = true;
  state.status = 'stopping';
  emitStatus(serverId);
  const child = state.child;

  if (forceKill) {
    appendLog(serverId, 'system', 'Server marked as killing (SIGKILL)...');
    killProcessTree(child, 'SIGKILL');
  } else {
    appendLog(serverId, 'system', 'Server marked as stopping...');
    killProcessTree(child, 'SIGTERM');
  }

  await new Promise<void>((resolve) => {
    if (!state.child) {
      resolve();
      return;
    }
    let settled = false;
    let killGraceTimer: ReturnType<typeof setTimeout> | null = null;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killGraceTimer) clearTimeout(killGraceTimer);
      resolve();
    };
    const timer = setTimeout(() => {
      if (state.child) {
        appendLog(serverId, 'system', 'Server did not respond to stop signal; sending SIGKILL...');
        killProcessTree(state.child, 'SIGKILL');
        killGraceTimer = setTimeout(done, 1200);
      } else {
        done();
      }
    }, forceKill ? 1200 : 3500);

    child.once('close', done);
  });

  cleanupNetMonitor(state);
  if (state.child === child || state.status === 'stopping') {
    state.child = null;
    state.stdinActive = false;
    state.pid = null;
    state.startedAtMs = null;
    state.cpuPercent = 0;
    state.memoryMb = 0;
    state.status = 'stopped';
    resetNetworkTrafficState(state.networkState);
    appendLog(serverId, 'system', 'Server marked as offline...');
    emitStatus(serverId);
  }
  return getServerMetrics(serverId);
}

export function cleanupDeletedServerProcess(serverId: string): void {
  const map = getProcessMap();
  const state = map.get(serverId);
  if (state) {
    state.manualStop = true;
    clearThrottleTimerAndResume(state);
    cleanupNetMonitor(state);
    if (state.installChild) {
      killProcessTree(state.installChild, 'SIGKILL');
      state.installChild = null;
    }
    if (state.child) {
      killProcessTree(state.child, 'SIGKILL');
      state.child = null;
    }
    map.delete(serverId);
  }
  const emitter = getEmitter();
  emitter.removeAllListeners(`log:${serverId}`);
  emitter.removeAllListeners(`status:${serverId}`);
  emitter.removeAllListeners(`clear:${serverId}`);
}

export async function restartServerProcess(serverId: string): Promise<ServerRuntimeMetrics> {
  const state = getOrCreateState(serverId);
  if (state.child || state.installChild) {
    await stopServerProcess(serverId, false);
  }
  return startServerProcess(serverId);
}

export async function sendCommandToServer(
  serverId: string,
  input: string
): Promise<{ routed: 'stdin' }> {
  const server = getServerById(serverId);
  if (!server) {
    throw new Error('Server tidak ditemukan.');
  }
  if (server.suspended) {
    throw new Error('Server sedang disuspend oleh administrator.');
  }

  const state = getOrCreateState(serverId);
  const isActive =
    state.status === 'running' ||
    state.status === 'starting' ||
    state.status === 'installing';

  if (!isActive) {
    throw new Error('Server sedang tidak berjalan.');
  }

  if (!state.stdinActive) {
    throw new Error('Terminal saat ini tidak sedang meminta input.');
  }

  const targetChild = state.status === 'installing' ? state.installChild : state.child;
  if (
    !targetChild ||
    !targetChild.stdin ||
    targetChild.stdin.destroyed ||
    !targetChild.stdin.writable
  ) {
    throw new Error('Proses tidak dapat menerima input saat ini.');
  }

  appendLog(serverId, 'stdin', `> ${input}`);
  targetChild.stdin.write(`${input}\n`);
  return { routed: 'stdin' };
}

export async function sendStdinToServer(serverId: string, input: string): Promise<void> {
  await sendCommandToServer(serverId, input);
}

function getSystemVersions(): {
  osDistro: string;
  npmVersion: string | null;
  pythonVersion: string | null;
  pipVersion: string | null;
} {
  if (!globalForPm.__nodalSystemVersions) {
    let osDistro = `${os.type()} ${os.release()}`;
    try {
      if (fs.existsSync('/etc/os-release')) {
        const content = fs.readFileSync('/etc/os-release', 'utf8');
        osDistro = parseOsPrettyName(content, osDistro);
      }
    } catch {
    }

    let npmVersion: string | null = null;
    try {
      const npm = spawnSync('npm', ['--version'], { encoding: 'utf8', shell: false });
      if (npm.status === 0) {
        npmVersion = (npm.stdout || '').trim() || null;
      }
    } catch {
      npmVersion = null;
    }

    let pythonVersion: string | null = null;
    try {
      const py = spawnSync('python3', ['--version'], { encoding: 'utf8', shell: false });
      if (py.status === 0) {
        pythonVersion = (py.stdout || py.stderr || '').trim().replace(/^Python\s+/i, '') || null;
      }
    } catch {
      pythonVersion = null;
    }

    let pipVersion: string | null = null;
    try {
      const pip = spawnSync('pip3', ['--version'], { encoding: 'utf8', shell: false });
      if (pip.status === 0) {
        const match = /pip\s+([^\s]+)/i.exec(pip.stdout || pip.stderr || '');
        pipVersion = match ? match[1] : null;
      } else {
        const pyPip = spawnSync('python3', ['-m', 'pip', '--version'], {
          encoding: 'utf8',
          shell: false,
        });
        if (pyPip.status === 0) {
          const match = /pip\s+([^\s]+)/i.exec(pyPip.stdout || pyPip.stderr || '');
          pipVersion = match ? match[1] : null;
        }
      }
    } catch {
      pipVersion = null;
    }

    globalForPm.__nodalSystemVersions = {
      osDistro,
      npmVersion,
      pythonVersion,
      pipVersion,
    };
  }
  return globalForPm.__nodalSystemVersions;
}

function getPrimaryIpv4Address(): string | null {
  try {
    const nets = os.networkInterfaces();
    const candidates: Array<{ name: string; address: string; priority: number }> = [];
    for (const [name, ifaceList] of Object.entries(nets)) {
      if (!ifaceList) continue;
      for (const iface of ifaceList) {
        if (iface.family !== 'IPv4' || iface.internal || !iface.address) continue;
        const lower = name.toLowerCase();
        const isVirtual =
          /^(docker|br-|veth|virbr|tun|tap|wg|tailscale|cni|flannel|kube)/.test(lower);
        const isPrimaryPhysical = /^(enp|ens|eno|eth)/.test(lower);
        const priority = isVirtual ? 3 : isPrimaryPhysical ? 1 : 2;
        candidates.push({ name, address: iface.address, priority });
      }
    }
    candidates.sort((a, b) => a.priority - b.priority);
    if (candidates.length > 0) {
      return candidates[0].address;
    }
  } catch {
  }
  return null;
}

function detectDiskStatsGb(): { diskTotalGb: number; diskUsedGb: number; diskFreeGb: number } {
  const now = Date.now();
  const cached = globalForPm.__nodalDiskCache;
  if (cached && now - cached.atMs < 5000) {
    return cached.value;
  }
  try {
    const targetPath = fs.existsSync(DATA_ROOT) ? DATA_ROOT : process.cwd();
    const stats = fs.statfsSync(targetPath);
    const bsize = Number(stats.bsize || 0);
    const blocks = Number(stats.blocks || 0);
    const bfree = Number(stats.bfree || 0);
    const bavail = Number(stats.bavail || 0);
    const gbDiv = 1024 * 1024 * 1024;
    const totalGb = Number(((blocks * bsize) / gbDiv).toFixed(1));
    const freeGb = Number(((bavail * bsize) / gbDiv).toFixed(1));
    const usedGb = Number(Math.max(0, ((blocks - bfree) * bsize) / gbDiv).toFixed(1));
    const value = {
      diskTotalGb: totalGb,
      diskUsedGb: usedGb,
      diskFreeGb: freeGb,
    };
    globalForPm.__nodalDiskCache = { atMs: now, value };
    return value;
  } catch {
    return { diskTotalGb: 0, diskUsedGb: 0, diskFreeGb: 0 };
  }
}

function primeHostCpuBaseline(): void {
  if (globalForPm.__nodalHostCpuSampler?.lastSnapshot) return;
  try {
    const stat = fs.readFileSync('/proc/stat', 'utf8');
    const snap = parseProcStatCpuSnapshot(stat);
    if (snap) {
      globalForPm.__nodalHostCpuSampler = {
        lastSnapshot: snap,
        lastSampleAtMs: Date.now(),
        lastPercent: null,
      };
    }
  } catch {
  }
}

primeHostCpuBaseline();

function detectHostCpuPercent(load1m: number, cpuCores: number): number {
  const fallback = Number(Math.min(100, (load1m / Math.max(1, cpuCores)) * 100).toFixed(1));
  const currentSampler: HostCpuSamplerState = globalForPm.__nodalHostCpuSampler ?? {
    lastSnapshot: null,
    lastSampleAtMs: 0,
    lastPercent: null,
  };

  try {
    const stat = fs.readFileSync('/proc/stat', 'utf8');
    const current = parseProcStatCpuSnapshot(stat);
    const result = sampleHostCpuPercent(currentSampler, current, Date.now(), fallback, 900);
    globalForPm.__nodalHostCpuSampler = result.nextState;
    return result.percent;
  } catch {
  }
  return currentSampler.lastPercent ?? fallback;
}

function detectSwapMb(): { swapTotalMb: number; swapUsedMb: number; swapFreeMb: number } {
  const now = Date.now();
  const cached = globalForPm.__nodalSwapCache;
  if (cached && now - cached.atMs < 5000) {
    return cached.value;
  }
  try {
    const meminfo = fs.readFileSync('/proc/meminfo', 'utf8');
    const value = parseMeminfoSwapMb(meminfo);
    globalForPm.__nodalSwapCache = { atMs: now, value };
    return value;
  } catch {
  }
  return { swapTotalMb: 0, swapUsedMb: 0, swapFreeMb: 0 };
}

function readCgroupCurrentUsageMb(): number | null {
  try {
    if (fs.existsSync('/sys/fs/cgroup/memory.current')) {
      const rawCur = Number(fs.readFileSync('/sys/fs/cgroup/memory.current', 'utf8').trim());
      if (Number.isFinite(rawCur) && rawCur >= 0) {
        let inactiveFileBytes = 0;
        if (fs.existsSync('/sys/fs/cgroup/memory.stat')) {
          const memStat = fs.readFileSync('/sys/fs/cgroup/memory.stat', 'utf8');
          const inactiveMatch = /^inactive_file\s+(\d+)/m.exec(memStat);
          if (inactiveMatch) {
            inactiveFileBytes = Number(inactiveMatch[1]) || 0;
          }
        }
        return Math.max(0, Math.round((rawCur - inactiveFileBytes) / 1024 / 1024));
      }
    }

    if (fs.existsSync('/sys/fs/cgroup/memory/memory.usage_in_bytes')) {
      const rawCur = Number(
        fs.readFileSync('/sys/fs/cgroup/memory/memory.usage_in_bytes', 'utf8').trim()
      );
      if (Number.isFinite(rawCur) && rawCur >= 0) {
        let inactiveFileBytes = 0;
        if (fs.existsSync('/sys/fs/cgroup/memory/memory.stat')) {
          const memStat = fs.readFileSync('/sys/fs/cgroup/memory/memory.stat', 'utf8');
          const inactiveMatch = /^total_inactive_file\s+(\d+)/m.exec(memStat);
          if (inactiveMatch) {
            inactiveFileBytes = Number(inactiveMatch[1]) || 0;
          }
        }
        return Math.max(0, Math.round((rawCur - inactiveFileBytes) / 1024 / 1024));
      }
    }
  } catch {
  }
  return null;
}

function estimateContainerSelfUsedMb(): number {
  let usedMb = Math.round(process.memoryUsage().rss / 1024 / 1024);
  const map = globalForPm.__nodalProcesses;
  if (map) {
    for (const proc of map.values()) {
      if (Number.isFinite(proc.memoryMb) && proc.memoryMb > 0) {
        usedMb += Math.round(proc.memoryMb);
      }
    }
  }
  return Math.max(0, usedMb);
}

function detectEffectiveMemoryMb(): { totalMemMb: number; freeMemMb: number } {
  const osTotalMb = Math.round(os.totalmem() / 1024 / 1024);
  let osFreeMb = Math.round(os.freemem() / 1024 / 1024);
  const pteroMemMb = getPterodactylMemoryMb();

  try {
    if (fs.existsSync('/proc/meminfo')) {
      const meminfo = fs.readFileSync('/proc/meminfo', 'utf8');
      const availMatch = /^MemAvailable:\s+(\d+)\s+kB/m.exec(meminfo);
      if (availMatch) {
        osFreeMb = Math.round(Number(availMatch[1]) / 1024);
      }
    }
  } catch {
  }

  let detectedLimitMb: number | null = null;
  try {
    if (fs.existsSync('/sys/fs/cgroup/memory.max')) {
      const rawMax = fs.readFileSync('/sys/fs/cgroup/memory.max', 'utf8').trim();
      const parsedMax = Number(rawMax);
      if (Number.isFinite(parsedMax) && parsedMax > 0) {
        const limitMb = Math.round(parsedMax / 1024 / 1024);
        if (limitMb > 0 && limitMb < osTotalMb) {
          detectedLimitMb = limitMb;
        }
      }
    }

    if (detectedLimitMb === null && fs.existsSync('/sys/fs/cgroup/memory/memory.limit_in_bytes')) {
      const rawMax = Number(
        fs.readFileSync('/sys/fs/cgroup/memory/memory.limit_in_bytes', 'utf8').trim()
      );
      if (Number.isFinite(rawMax) && rawMax > 0) {
        const limitMb = Math.round(rawMax / 1024 / 1024);
        if (limitMb > 0 && limitMb < osTotalMb) {
          detectedLimitMb = limitMb;
        }
      }
    }
  } catch {
  }

  const effectiveLimitMb =
    pteroMemMb !== null
      ? detectedLimitMb !== null
        ? Math.min(detectedLimitMb, pteroMemMb)
        : pteroMemMb
      : detectedLimitMb;

  if (effectiveLimitMb !== null && effectiveLimitMb > 0) {
    const cgroupUsed = readCgroupCurrentUsageMb();
    const usedMb =
      cgroupUsed !== null
        ? Math.min(effectiveLimitMb, cgroupUsed)
        : Math.min(effectiveLimitMb, estimateContainerSelfUsedMb());
    return {
      totalMemMb: effectiveLimitMb,
      freeMemMb: Math.max(0, effectiveLimitMb - usedMb),
    };
  }

  return { totalMemMb: osTotalMb, freeMemMb: osFreeMb };
}

function detectEffectiveCpuCores(hostCpuCount: number): number {
  const now = Date.now();
  const cached = globalForPm.__nodalCgroupCpuCache;
  if (cached && now - cached.atMs < 5000) {
    return cached.value;
  }

  const baseCores = hostCpuCount || 1;
  let effective = baseCores;
  try {
    if (fs.existsSync('/sys/fs/cgroup/cpu.max')) {
      const parts = fs
        .readFileSync('/sys/fs/cgroup/cpu.max', 'utf8')
        .trim()
        .split(/\s+/);
      if (parts.length >= 2 && parts[0] !== 'max') {
        const quota = Number(parts[0]);
        const period = Number(parts[1]);
        if (Number.isFinite(quota) && Number.isFinite(period) && quota > 0 && period > 0) {
          effective = Math.max(1, Math.min(baseCores, Math.round(quota / period)));
          globalForPm.__nodalCgroupCpuCache = { atMs: now, value: effective };
          return effective;
        }
      }
    }
    if (
      fs.existsSync('/sys/fs/cgroup/cpu/cpu.cfs_quota_us') &&
      fs.existsSync('/sys/fs/cgroup/cpu/cpu.cfs_period_us')
    ) {
      const quota = Number(fs.readFileSync('/sys/fs/cgroup/cpu/cpu.cfs_quota_us', 'utf8').trim());
      const period = Number(fs.readFileSync('/sys/fs/cgroup/cpu/cpu.cfs_period_us', 'utf8').trim());
      if (Number.isFinite(quota) && Number.isFinite(period) && quota > 0 && period > 0) {
        effective = Math.max(1, Math.min(baseCores, Math.round(quota / period)));
      }
    }
  } catch {
  }
  globalForPm.__nodalCgroupCpuCache = { atMs: now, value: effective };
  return effective;
}

function resolveCpuModel(rawModel: string | undefined, arch: string): string {
  const cleaned = (rawModel || '').trim();
  if (cleaned && cleaned.toLowerCase() !== 'unknown') {
    return cleaned;
  }
  try {
    if (fs.existsSync('/proc/cpuinfo')) {
      const cpuinfo = fs.readFileSync('/proc/cpuinfo', 'utf8');
      const match = /^model name\s*:\s*(.+)$/m.exec(cpuinfo);
      const parsed = match?.[1]?.trim();
      if (parsed && parsed.toLowerCase() !== 'unknown') {
        return parsed;
      }
    }
  } catch {
  }
  return `Virtual CPU (${arch})`;
}

export function getHostInfo(): HostInfo {
  const { totalMemMb, freeMemMb } = detectEffectiveMemoryMb();
  const swap = detectSwapMb();
  const disk = detectDiskStatsGb();
  const cpus = os.cpus();
  const cpuCores = detectEffectiveCpuCores(cpus.length);
  const loadAvg = os.loadavg().map((n) => Number(n.toFixed(2))) as [number, number, number];
  const hostCpuPercent = detectHostCpuPercent(loadAvg[0], cpuCores);
  const versions = getSystemVersions();

  const processMap = getProcessMap();
  const allServers = listAllServers();
  const quotaSamples: ServerQuotaSample[] = allServers.map((srv) => {
    const proc = processMap.get(srv.id);
    const isActive = Boolean(
      proc &&
        (proc.status === 'running' ||
          proc.status === 'starting' ||
          proc.status === 'stopping' ||
          proc.status === 'installing')
    );
    const stats = isActive && proc ? readLinuxProcStats(proc) : { cpuPercent: 0, memoryMb: 0 };
    return {
      memoryLimitMb: srv.memoryLimitMb,
      cpuLimitPercent: srv.cpuLimitPercent,
      isActive,
      isRunning: isActive && proc?.status !== 'stopping',
      usedMemoryMb: stats.memoryMb,
      usedCpuPercent: stats.cpuPercent,
    };
  });

  const totalCpuPercent = Math.max(100, cpuCores * 100);
  const osReserveMb =
    totalMemMb >= 3072
      ? 512
      : totalMemMb >= 1536
      ? 384
      : swap.swapTotalMb === 0 && totalMemMb >= 1024
      ? 256
      : 0;
  const quotaSummary = computePanelQuotaSummary(
    quotaSamples,
    totalMemMb,
    freeMemMb,
    totalCpuPercent,
    osReserveMb
  );

  const arch = os.arch();

  return {
    hostname: os.hostname(),
    platform: `${os.type()} ${os.release()}`,
    osDistro: versions.osDistro,
    kernel: os.release(),
    arch,
    primaryIp: getPrimaryIpv4Address(),
    cpuModel: resolveCpuModel(cpus[0]?.model, arch),
    cpuCores,
    hostCpuPercent,
    loadAvg,
    totalMemoryMb: totalMemMb,
    freeMemoryMb: freeMemMb,
    usedMemoryMb: Math.max(0, totalMemMb - freeMemMb),
    swapTotalMb: swap.swapTotalMb,
    swapUsedMb: swap.swapUsedMb,
    swapFreeMb: swap.swapFreeMb,
    diskTotalGb: disk.diskTotalGb,
    diskUsedGb: disk.diskUsedGb,
    diskFreeGb: disk.diskFreeGb,
    allocatedMemoryMb: quotaSummary.allocatedMemoryMb,
    allocatedCpuPercent: quotaSummary.allocatedCpuPercent,
    totalAllocatedMemoryMb: quotaSummary.totalAllocatedMemoryMb,
    totalAllocatedCpuPercent: quotaSummary.totalAllocatedCpuPercent,
    panelMemoryUsedMb: quotaSummary.panelMemoryUsedMb,
    panelCpuPercent: quotaSummary.panelCpuPercent,
    availableMemoryMb: quotaSummary.availableMemoryMb,
    availableCpuPercent: quotaSummary.availableCpuPercent,
    uptimeSeconds: Math.floor(os.uptime()),
    nodeVersion: process.version,
    npmVersion: versions.npmVersion,
    pythonVersion: versions.pythonVersion,
    pipVersion: versions.pipVersion,
    activeServersCount: quotaSummary.activeServersCount,
    totalServersCount: quotaSummary.totalServersCount,
  };
}

const globalForShutdown = globalThis as unknown as {
  __nodalExitCleanupRegistered?: boolean;
  __cmntyGracefulShutdown?: (signal?: string) => void;
};

function terminateAllRunningProcesses(signal: NodeJS.Signals = 'SIGTERM'): void {
  if (globalForPm.__nodalWatchdogTimer) {
    clearInterval(globalForPm.__nodalWatchdogTimer);
    globalForPm.__nodalWatchdogTimer = null;
  }
  const map = globalForPm.__nodalProcesses;
  if (!map) return;
  for (const state of map.values()) {
    state.manualStop = true;
    clearThrottleTimerAndResume(state);
    if (state.installChild) {
      killProcessTree(state.installChild, signal);
    }
    if (state.child) {
      killProcessTree(state.child, signal);
    }
    cleanupNetMonitor(state);
  }
}

if (!globalForShutdown.__nodalExitCleanupRegistered && typeof process !== 'undefined') {
  globalForShutdown.__nodalExitCleanupRegistered = true;
  globalForShutdown.__cmntyGracefulShutdown = () => {
    terminateAllRunningProcesses('SIGTERM');
  };
  process.once('exit', () => {
    terminateAllRunningProcesses('SIGTERM');
  });
}
