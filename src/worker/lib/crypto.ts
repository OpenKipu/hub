import { API_KEY_PREFIX } from "../../shared/brand.ts";

const encoder = new TextEncoder();

export function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

export function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hex)) {
    return null;
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function uint8ArrayToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function base64UrlToUint8Array(input: string): Uint8Array {
  const padded = input
    .replace(/-/g, "+")
    .replace(/_/g, "/")
    .padEnd(Math.ceil(input.length / 4) * 4, "=");
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function randomId(prefix: string, byteLength = 6): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return `${prefix}_${bytesToHex(bytes)}`;
}

export function generateApiKey(): {
  plaintext: string;
  prefix: string;
} {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  const raw = `${API_KEY_PREFIX}${bytesToHex(bytes)}`;
  return {
    plaintext: raw,
    prefix: raw.slice(0, 14),
  };
}

export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(input));
  return bytesToHex(new Uint8Array(digest));
}

export async function timingSafeEqualStrings(a: string, b: string): Promise<boolean> {
  const [hashA, hashB] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(a)),
    crypto.subtle.digest("SHA-256", encoder.encode(b)),
  ]);
  const subtle = crypto.subtle as SubtleCrypto & {
    timingSafeEqual(a: BufferSource, b: BufferSource): boolean;
  };
  return subtle.timingSafeEqual(hashA, hashB);
}

function base64UrlEncode(input: string): string {
  const bytes = encoder.encode(input);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlDecode(input: string): string | null {
  try {
    const padded = input.replace(/-/g, "+").replace(/_/g, "/").padEnd(
      Math.ceil(input.length / 4) * 4,
      "=",
    );
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

async function hmacSha256Hex(message: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return bytesToHex(new Uint8Array(sig));
}

export interface SessionPayload {
  uid: string;
  handle: string;
  sid?: string;
  exp: number;
}

export async function signSession(payload: SessionPayload, secret: string): Promise<string> {
  const encoded = base64UrlEncode(JSON.stringify(payload));
  const sig = await hmacSha256Hex(encoded, secret);
  return `${encoded}.${sig}`;
}

export async function verifySession(
  token: string,
  secret: string,
): Promise<SessionPayload | null> {
  const dotIdx = token.indexOf(".");
  if (dotIdx <= 0 || dotIdx !== token.lastIndexOf(".")) {
    return null;
  }
  const encoded = token.slice(0, dotIdx);
  const providedSig = token.slice(dotIdx + 1);
  if (!encoded || !providedSig) return null;

  const expectedSig = await hmacSha256Hex(encoded, secret);
  const valid = await timingSafeEqualStrings(providedSig, expectedSig);
  if (!valid) return null;

  const decoded = base64UrlDecode(encoded);
  if (!decoded) return null;

  try {
    const parsed = JSON.parse(decoded) as Partial<SessionPayload>;
    if (
      typeof parsed.uid !== "string" ||
      typeof parsed.handle !== "string" ||
      typeof parsed.exp !== "number"
    ) {
      return null;
    }
    const nowSec = Math.floor(Date.now() / 1000);
    if (parsed.exp <= nowSec) {
      return null;
    }
    return {
      uid: parsed.uid,
      handle: parsed.handle,
      ...(typeof parsed.sid === "string" ? { sid: parsed.sid } : {}),
      exp: parsed.exp,
    };
  } catch {
    return null;
  }
}

export async function signOAuthState(secret: string): Promise<string> {
  const nonce = randomId("st", 12);
  const exp = Math.floor(Date.now() / 1000) + 600;
  return signSession({ uid: nonce, handle: "oauth", exp }, secret);
}

export async function hashPassword(password: string): Promise<string> {
  const iterations = 100_000;
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    encoder.encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const derived = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    keyMaterial,
    256,
  );
  return `pbkdf2_sha256$${iterations}$${bytesToHex(salt)}$${bytesToHex(new Uint8Array(derived))}`;
}

export async function verifyPassword(
  password: string,
  storedHash: string | null | undefined,
): Promise<boolean> {
  if (!storedHash || !storedHash.startsWith("pbkdf2_sha256$")) return false;
  const parts = storedHash.split("$");
  if (parts.length !== 4) return false;
  const iterations = Number(parts[1]);
  const salt = hexToBytes(parts[2]);
  const expectedHex = parts[3];
  if (!Number.isInteger(iterations) || iterations < 10_000 || iterations > 100_000 || !salt || !expectedHex) {
    return false;
  }
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    encoder.encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const derived = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations },
    keyMaterial,
    256,
  );
  return timingSafeEqualStrings(bytesToHex(new Uint8Array(derived)), expectedHex);
}

// Valid-format PBKDF2-SHA256 dummy hash (100k iterations) used to equalize
// login response timing when a handle does not exist or has no password.
export const DUMMY_PASSWORD_HASH =
  "pbkdf2_sha256$100000$00112233445566778899aabbccddeeff$0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

export function getSessionSecret(env: Env): string {
  const e = env as Env & {
    SESSION_SECRET?: string;
    DEV_LOGIN_ENABLED?: string;
    APP_URL?: string;
  };
  const configured = e.SESSION_SECRET;
  if (configured && configured.length >= 16) {
    return configured;
  }
  const isDevFlag = String(e.DEV_LOGIN_ENABLED) === "true";
  const isLocalAppUrl = (() => {
    if (!e.APP_URL) return false;
    try {
      const h = new URL(e.APP_URL).hostname;
      return h === "localhost" || h === "127.0.0.1";
    } catch {
      return false;
    }
  })();
  if (isDevFlag || isLocalAppUrl) {
    return "openkipu-local-dev-only-secret-change-in-production";
  }
  throw new Error("SESSION_SECRET must be configured (>= 16 chars) in production.");
}
