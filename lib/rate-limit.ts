import type { NextRequest } from 'next/server';
import { emitDomainChanged } from './events';

interface BucketEntry {
  timestamps: number[];
  blockedUntil: number;
  lastScope: string;
}

const globalForRateLimit = globalThis as unknown as {
  __cmntyRateLimitBuckets?: Map<string, BucketEntry>;
  __cmntyBlockedEventsCount?: number;
};

function getBuckets(): Map<string, BucketEntry> {
  if (!globalForRateLimit.__cmntyRateLimitBuckets) {
    globalForRateLimit.__cmntyRateLimitBuckets = new Map();
  }
  return globalForRateLimit.__cmntyRateLimitBuckets;
}

function sanitizeIpCandidate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().replace(/^\[|\]$/g, '');
  if (!trimmed || trimmed.length > 64) return null;
  // Strip optional IPv4 :port suffix (e.g. 1.2.3.4:12345) while leaving IPv6 intact
  const cleaned = /^\d{1,3}(?:\.\d{1,3}){3}:\d+$/.test(trimmed)
    ? trimmed.split(':')[0]
    : trimmed;
  if (!/^[a-fA-F0-9:.]{3,64}$/.test(cleaned)) return null;
  return cleaned;
}

export function getClientIp(req: NextRequest): string {
  const cfIp = sanitizeIpCandidate(req.headers.get('cf-connecting-ip'));
  if (cfIp) return cfIp;

  const trueClientIp = sanitizeIpCandidate(req.headers.get('true-client-ip'));
  if (trueClientIp) return trueClientIp;

  const xff = req.headers.get('x-forwarded-for');
  if (xff) {
    const first = sanitizeIpCandidate(xff.split(',')[0]);
    if (first) return first;
  }

  const realIp = sanitizeIpCandidate(req.headers.get('x-real-ip'));
  if (realIp) return realIp;

  return '127.0.0.1';
}

export interface RateLimitStatus {
  allowed: boolean;
  retryAfterSeconds: number;
  remaining: number;
}

export function checkRateLimit(
  key: string,
  maxAttempts: number,
  windowMs: number
): RateLimitStatus {
  const buckets = getBuckets();
  const now = Date.now();
  const entry = buckets.get(key);
  if (!entry) {
    return { allowed: true, retryAfterSeconds: 0, remaining: maxAttempts };
  }

  if (entry.blockedUntil > now) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((entry.blockedUntil - now) / 1000)),
      remaining: 0,
    };
  }

  const fresh = entry.timestamps.filter((ts) => now - ts < windowMs);
  if (fresh.length !== entry.timestamps.length) {
    entry.timestamps = fresh;
    if (fresh.length === 0) {
      buckets.delete(key);
    }
  }

  return {
    allowed: fresh.length < maxAttempts,
    retryAfterSeconds: fresh.length >= maxAttempts ? Math.max(1, Math.ceil(windowMs / 1000)) : 0,
    remaining: Math.max(0, maxAttempts - fresh.length),
  };
}

export function recordRateLimitAttempt(
  key: string,
  scope: string,
  maxAttempts: number,
  windowMs: number,
  blockDurationMs: number
): RateLimitStatus {
  const buckets = getBuckets();
  const now = Date.now();
  const existing = buckets.get(key) || {
    timestamps: [],
    blockedUntil: 0,
    lastScope: scope,
  };

  if (existing.blockedUntil > now) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((existing.blockedUntil - now) / 1000)),
      remaining: 0,
    };
  }

  existing.timestamps = existing.timestamps.filter((ts) => now - ts < windowMs);
  existing.timestamps.push(now);
  existing.lastScope = scope;

  if (existing.timestamps.length >= maxAttempts) {
    existing.blockedUntil = now + blockDurationMs;
    globalForRateLimit.__cmntyBlockedEventsCount =
      (globalForRateLimit.__cmntyBlockedEventsCount || 0) + 1;
    emitDomainChanged({ scope: 'admin', domain: 'rate_limits' });
  }

  buckets.set(key, existing);

  if (buckets.size > 2000) {
    for (const [k, v] of buckets.entries()) {
      if (v.blockedUntil <= now && v.timestamps.every((ts) => now - ts >= windowMs)) {
        buckets.delete(k);
      }
    }
  }

  if (existing.blockedUntil > now) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((existing.blockedUntil - now) / 1000)),
      remaining: 0,
    };
  }

  return {
    allowed: true,
    retryAfterSeconds: 0,
    remaining: Math.max(0, maxAttempts - existing.timestamps.length),
  };
}

export function resetRateLimit(key: string): void {
  getBuckets().delete(key);
}

export interface ActiveRateLimitBlock {
  key: string;
  scope: string;
  retryAfterSeconds: number;
  attemptsInWindow: number;
  blockedUntil: string;
}

export function listActiveRateLimitBlocks(): ActiveRateLimitBlock[] {
  const buckets = getBuckets();
  const now = Date.now();
  const blocks: ActiveRateLimitBlock[] = [];
  for (const [key, entry] of buckets.entries()) {
    if (entry.blockedUntil > now) {
      blocks.push({
        key,
        scope: entry.lastScope,
        retryAfterSeconds: Math.max(1, Math.ceil((entry.blockedUntil - now) / 1000)),
        attemptsInWindow: entry.timestamps.length,
        blockedUntil: new Date(entry.blockedUntil).toISOString(),
      });
    }
  }
  return blocks.sort((a, b) => b.retryAfterSeconds - a.retryAfterSeconds);
}

export function unblockRateLimitKey(key: string): boolean {
  const removed = getBuckets().delete(key);
  if (removed) {
    emitDomainChanged({ scope: 'admin', domain: 'rate_limits' });
  }
  return removed;
}

export function clearAllRateLimitBlocks(): number {
  const buckets = getBuckets();
  const now = Date.now();
  let removed = 0;
  for (const [key, entry] of buckets.entries()) {
    if (entry.blockedUntil > now) {
      buckets.delete(key);
      removed += 1;
    }
  }
  if (removed > 0) {
    emitDomainChanged({ scope: 'admin', domain: 'rate_limits' });
  }
  return removed;
}

export function getSecurityRateLimitStats(): {
  activeBlocks: number;
  trackedBuckets: number;
  blockedEventsTotal: number;
  activeEntries: number;
  totalBlockedAttempts: number;
} {
  const buckets = getBuckets();
  const now = Date.now();
  let activeBlocks = 0;
  for (const entry of buckets.values()) {
    if (entry.blockedUntil > now) {
      activeBlocks += 1;
    }
  }
  const total = globalForRateLimit.__cmntyBlockedEventsCount || 0;
  return {
    activeBlocks,
    trackedBuckets: buckets.size,
    blockedEventsTotal: total,
    activeEntries: buckets.size,
    totalBlockedAttempts: total,
  };
}
