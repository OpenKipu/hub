import { bytesToHex, getSessionSecret, hexToBytes, randomId, timingSafeEqualStrings } from "./crypto.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function base64UrlEncodeBytes(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function base64UrlEncodeJson(obj: unknown): string {
  return base64UrlEncodeBytes(encoder.encode(JSON.stringify(obj)));
}

async function deriveWrapKey(env: Env): Promise<CryptoKey> {
  const secret = getSessionSecret(env);
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(`${secret}:oidc-wrap-v1`));
  return crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
}

async function encryptPrivateJwk(env: Env, jwkJson: string): Promise<string> {
  const key = await deriveWrapKey(env);
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const cipher = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    encoder.encode(jwkJson),
  );
  return `${bytesToHex(iv)}:${bytesToHex(new Uint8Array(cipher))}`;
}

async function decryptPrivateJwk(env: Env, packed: string): Promise<JsonWebKey | null> {
  const idx = packed.indexOf(":");
  if (idx <= 0) return null;
  const iv = hexToBytes(packed.slice(0, idx));
  const data = hexToBytes(packed.slice(idx + 1));
  if (!iv || !data) return null;
  try {
    const key = await deriveWrapKey(env);
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: iv as BufferSource },
      key,
      data as BufferSource,
    );
    return JSON.parse(decoder.decode(plain)) as JsonWebKey;
  } catch {
    return null;
  }
}

export interface SigningKeyRecord {
  kid: string;
  privateKey: CryptoKey;
  publicJwk: JsonWebKey & { kid: string; use: string; alg: string };
}

export async function getOrCreateSigningKey(env: Env): Promise<SigningKeyRecord> {
  const existing = await env.DB.prepare(
    `SELECT kid, public_jwk, encrypted_private_jwk
     FROM oauth_signing_keys
     WHERE active = 1
     ORDER BY created_at DESC
     LIMIT 1`,
  ).first<{
    kid: string;
    public_jwk: string;
    encrypted_private_jwk: string;
  }>();

  if (existing) {
    const privateJwk = await decryptPrivateJwk(env, existing.encrypted_private_jwk);
    if (privateJwk) {
      const privateKey = await crypto.subtle.importKey(
        "jwk",
        privateJwk,
        { name: "ECDSA", namedCurve: "P-256" },
        false,
        ["sign"],
      );
      const publicJwk = JSON.parse(existing.public_jwk) as JsonWebKey & {
        kid: string;
        use: string;
        alg: string;
      };
      return { kid: existing.kid, privateKey, publicJwk };
    }
    console.log(
      JSON.stringify({
        level: "warn",
        message: "Failed to decrypt active OIDC signing key; deactivating and rotating to a new ES256 key",
        kid: existing.kid,
      }),
    );
    await env.DB.prepare(`UPDATE oauth_signing_keys SET active = 0 WHERE kid = ?`)
      .bind(existing.kid)
      .run();
  }

  const pair = (await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;

  const kid = randomId("kid", 6);
  const exportedPub = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey;
  const exportedPriv = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey;

  const publicJwk: JsonWebKey & { kid: string; use: string; alg: string } = {
    kty: exportedPub.kty,
    crv: exportedPub.crv,
    x: exportedPub.x,
    y: exportedPub.y,
    kid,
    use: "sig",
    alg: "ES256",
  };

  const encryptedPriv = await encryptPrivateJwk(env, JSON.stringify(exportedPriv));
  const nowSec = Math.floor(Date.now() / 1000);

  await env.DB.prepare(
    `INSERT INTO oauth_signing_keys (kid, public_jwk, encrypted_private_jwk, active, created_at)
     VALUES (?, ?, ?, 1, ?)`,
  )
    .bind(kid, JSON.stringify(publicJwk), encryptedPriv, nowSec)
    .run();

  return { kid, privateKey: pair.privateKey, publicJwk };
}

export async function listPublicJwks(
  env: Env,
): Promise<{ keys: Array<JsonWebKey & { kid: string; use: string; alg: string }> }> {
  await getOrCreateSigningKey(env);
  const rows = await env.DB.prepare(
    `SELECT public_jwk FROM oauth_signing_keys WHERE active = 1 ORDER BY created_at DESC`,
  ).all<{ public_jwk: string }>();

  const keys = (rows.results ?? [])
    .map((r) => {
      try {
        return JSON.parse(r.public_jwk) as JsonWebKey & {
          kid: string;
          use: string;
          alg: string;
        };
      } catch {
        return null;
      }
    })
    .filter((k): k is JsonWebKey & { kid: string; use: string; alg: string } => k !== null);

  return { keys };
}

export async function signIdToken(
  env: Env,
  claims: Record<string, unknown>,
): Promise<string> {
  const { kid, privateKey } = await getOrCreateSigningKey(env);
  const header = { alg: "ES256", typ: "JWT", kid };
  const signingInput = `${base64UrlEncodeJson(header)}.${base64UrlEncodeJson(claims)}`;
  const sigBuffer = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    privateKey,
    encoder.encode(signingInput),
  );
  const sigB64 = base64UrlEncodeBytes(new Uint8Array(sigBuffer));
  return `${signingInput}.${sigB64}`;
}

export async function verifyPkceS256(
  codeVerifier: string,
  codeChallenge: string,
): Promise<boolean> {
  if (codeVerifier.length < 43 || codeVerifier.length > 128) return false;
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(codeVerifier));
  const computed = base64UrlEncodeBytes(new Uint8Array(digest));
  return timingSafeEqualStrings(computed, codeChallenge);
}
