const XOR_KEY_LEN = 8;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    const buf = Buffer.from(b64, 'base64');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function toBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(token: string): Uint8Array {
  if (!token || !/^[A-Za-z0-9_-]+$/.test(token)) {
    throw new Error('Format payload transport tidak valid.');
  }
  const padLen = (4 - (token.length % 4)) % 4;
  const b64 = token.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(padLen);
  return base64ToBytes(b64);
}

function xorProtectBytes(plain: Uint8Array): string {
  const key = new Uint8Array(XOR_KEY_LEN);
  globalThis.crypto.getRandomValues(key);
  const out = new Uint8Array(XOR_KEY_LEN + plain.length);
  out.set(key, 0);
  for (let i = 0; i < plain.length; i += 1) {
    out[XOR_KEY_LEN + i] = plain[i] ^ key[i % XOR_KEY_LEN];
  }
  return toBase64Url(out);
}

function xorUnprotectBytes(token: string): Uint8Array {
  const combined = fromBase64Url(token);
  if (combined.length < XOR_KEY_LEN) {
    throw new Error('Payload transport terkorupsi.');
  }
  const key = combined.subarray(0, XOR_KEY_LEN);
  const cipher = combined.subarray(XOR_KEY_LEN);
  const plain = new Uint8Array(cipher.length);
  for (let i = 0; i < cipher.length; i += 1) {
    plain[i] = cipher[i] ^ key[i % XOR_KEY_LEN];
  }
  return plain;
}

export function encodeTransportPayload(data: unknown): string {
  const raw = textEncoder.encode(JSON.stringify(data));
  return xorProtectBytes(raw);
}

export function decodeTransportPayload<T = Record<string, unknown>>(token: string): T {
  const plain = xorUnprotectBytes(token);
  const text = textDecoder.decode(plain);
  return JSON.parse(text) as T;
}

export function encodeTransportParam(value: string): string {
  return xorProtectBytes(textEncoder.encode(value));
}

export function decodeTransportParam(token: string): string {
  return textDecoder.decode(xorUnprotectBytes(token));
}

export function wrapTransportBody(body: Record<string, unknown>): string {
  return JSON.stringify({ _t: encodeTransportPayload(body) });
}

export function unwrapTransportBody(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Payload tidak valid.');
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj._t === 'string' && Object.keys(obj).length === 1) {
    const decoded = decodeTransportPayload<unknown>(obj._t);
    if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) {
      throw new Error('Payload transport tidak valid.');
    }
    return decoded as Record<string, unknown>;
  }
  return obj;
}
