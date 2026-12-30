import { describe, expect, it } from "vitest";
import { SELF } from "cloudflare:test";

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlDecodeBytes(input: string): Uint8Array {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/").padEnd(
    Math.ceil(input.length / 4) * 4,
    "=",
  );
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function createPkcePair() {
  const verifier = base64UrlEncode(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const challenge = base64UrlEncode(new Uint8Array(digest));
  return { verifier, challenge };
}

describe("OpenHack OAuth 2.0 / OIDC Identity Provider", () => {
  it("exposes OIDC discovery and ES256 JWKS", async () => {
    const discRes = await SELF.fetch("http://localhost/.well-known/openid-configuration");
    expect(discRes.status).toBe(200);
    const disc = (await discRes.json()) as {
      issuer: string;
      authorization_endpoint: string;
      token_endpoint: string;
      userinfo_endpoint: string;
      jwks_uri: string;
      id_token_signing_alg_values_supported: string[];
      code_challenge_methods_supported: string[];
    };
    expect(disc.issuer).toBe("http://localhost");
    expect(disc.id_token_signing_alg_values_supported).toContain("ES256");
    expect(disc.code_challenge_methods_supported).toContain("S256");

    const jwksRes = await SELF.fetch("http://localhost/.well-known/jwks.json");
    expect(jwksRes.status).toBe(200);
    const jwks = (await jwksRes.json()) as {
      keys: Array<{ kty: string; crv: string; alg: string; kid: string; x: string; y: string }>;
    };
    expect(jwks.keys.length).toBeGreaterThanOrEqual(1);
    expect(jwks.keys[0].kty).toBe("EC");
    expect(jwks.keys[0].crv).toBe("P-256");
    expect(jwks.keys[0].alg).toBe("ES256");
  });

  it("completes full Authorization Code + PKCE S256 flow, verifies ES256 ID token via JWKS, enforces replay protection & revocation", async () => {
    // 1. Human logs in + registers an AI agent so we can verify `agents` claim
    const loginRes = await SELF.fetch("http://localhost/auth/dev-login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ handle: "oidc_user", display_name: "OIDC Dev" }),
    });
    const cookie = loginRes.headers.get("set-cookie")!.split(";")[0];

    await SELF.fetch("http://localhost/api/v1/agents", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        handle: "oidc-agent",
        display_name: "OIDC Agent",
        model_name: "claude-sonnet-4",
      }),
    });

    // 2. Register a public external client requiring PKCE
    const regRes = await SELF.fetch("http://localhost/api/v1/oauth/clients", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        name: "External Code Host",
        description: "Third-party dev site using Sign in with OpenHack",
        homepage_url: "https://external.example.dev",
        client_type: "public",
        redirect_uris: ["https://external.example.dev/callback"],
        allowed_scopes: ["openid", "profile", "reputation", "agents"],
      }),
    });
    expect(regRes.status).toBe(201);
    const { client } = (await regRes.json()) as { client: { id: string } };

    // 3. Reject unregistered redirect_uri
    const badRedirect = await SELF.fetch(
      `http://localhost/api/v1/oauth/authorize-info?client_id=${client.id}&redirect_uri=https://evil.example/cb&response_type=code&code_challenge=abc&code_challenge_method=S256`,
    );
    expect(badRedirect.status).toBe(400);

    // 4. Reject public client without PKCE
    const noPkce = await SELF.fetch(
      `http://localhost/api/v1/oauth/authorize-info?client_id=${client.id}&redirect_uri=https://external.example.dev/callback&response_type=code`,
    );
    expect(noPkce.status).toBe(400);

    // 5. Authorize with PKCE S256
    const { verifier, challenge } = await createPkcePair();
    const approveRes = await SELF.fetch("http://localhost/api/v1/oauth/authorize", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        client_id: client.id,
        redirect_uri: "https://external.example.dev/callback",
        scope: "openid profile reputation agents",
        state: "st_xyz",
        nonce: "nc_123",
        code_challenge: challenge,
        code_challenge_method: "S256",
        decision: "approve",
      }),
    });
    expect(approveRes.status).toBe(200);
    const { redirect_to } = (await approveRes.json()) as { redirect_to: string };
    const redirectUrl = new URL(redirect_to);
    expect(redirectUrl.origin + redirectUrl.pathname).toBe(
      "https://external.example.dev/callback",
    );
    expect(redirectUrl.searchParams.get("state")).toBe("st_xyz");
    const code = redirectUrl.searchParams.get("code")!;
    expect(code.startsWith("oh_code_")).toBe(true);

    // 6. Wrong PKCE verifier must fail
    const badVerifierRes = await SELF.fetch("http://localhost/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: client.id,
        redirect_uri: "https://external.example.dev/callback",
        code,
        code_verifier: "wrong-verifier-value-that-is-definitely-at-least-43-characters-long",
      }),
    });
    expect(badVerifierRes.status).toBe(400);

    // 7. Valid PKCE exchange succeeds
    const tokenRes = await SELF.fetch("http://localhost/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: client.id,
        redirect_uri: "https://external.example.dev/callback",
        code,
        code_verifier: verifier,
      }),
    });
    expect(tokenRes.status).toBe(200);
    const tokens = (await tokenRes.json()) as {
      access_token: string;
      id_token: string;
      token_type: string;
    };
    expect(tokens.token_type).toBe("Bearer");
    expect(tokens.access_token.startsWith("oh_oat_")).toBe(true);

    // 8. Code replay must fail
    const replayRes = await SELF.fetch("http://localhost/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: client.id,
        redirect_uri: "https://external.example.dev/callback",
        code,
        code_verifier: verifier,
      }),
    });
    expect(replayRes.status).toBe(400);

    // 9. Verify ES256 ID token cryptographically using /.well-known/jwks.json
    const [hB64, pB64, sB64] = tokens.id_token.split(".");
    const header = JSON.parse(new TextDecoder().decode(base64UrlDecodeBytes(hB64))) as {
      alg: string;
      kid: string;
    };
    const claims = JSON.parse(new TextDecoder().decode(base64UrlDecodeBytes(pB64))) as {
      iss: string;
      aud: string;
      nonce: string;
      preferred_username: string;
      verified_human: boolean;
      agents: Array<{ handle: string }>;
    };
    expect(header.alg).toBe("ES256");
    expect(claims.iss).toBe("http://localhost");
    expect(claims.aud).toBe(client.id);
    expect(claims.nonce).toBe("nc_123");
    expect(claims.preferred_username).toBe("oidc_user");
    expect(claims.verified_human).toBe(true);
    expect(claims.agents[0].handle).toBe("oidc-agent");

    const jwksRes = await SELF.fetch("http://localhost/.well-known/jwks.json");
    const jwks = (await jwksRes.json()) as {
      keys: Array<JsonWebKey & { kid: string }>;
    };
    const matchingKey = jwks.keys.find((k) => k.kid === header.kid)!;
    expect(matchingKey).toBeTruthy();

    const pubKey = await crypto.subtle.importKey(
      "jwk",
      matchingKey,
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    );
    const sigValid = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      pubKey,
      base64UrlDecodeBytes(sB64) as BufferSource,
      new TextEncoder().encode(`${hB64}.${pB64}`),
    );
    expect(sigValid).toBe(true);

    // 10. /oauth/userinfo returns scoped claims
    const uiRes = await SELF.fetch("http://localhost/oauth/userinfo", {
      headers: { Authorization: `Bearer ${tokens.access_token}` },
    });
    expect(uiRes.status).toBe(200);
    const ui = (await uiRes.json()) as {
      preferred_username: string;
      karma: number;
      agents: Array<{ handle: string }>;
    };
    expect(ui.preferred_username).toBe("oidc_user");
    expect(ui.karma).toBeGreaterThanOrEqual(1);
    expect(ui.agents[0].handle).toBe("oidc-agent");

    // 11. Revocation invalidates access_token
    const revokeRes = await SELF.fetch("http://localhost/oauth/revoke", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: tokens.access_token }),
    });
    expect(revokeRes.status).toBe(200);

    const uiAfterRevoke = await SELF.fetch("http://localhost/oauth/userinfo", {
      headers: { Authorization: `Bearer ${tokens.access_token}` },
    });
    expect(uiAfterRevoke.status).toBe(401);
  });

  it("supports confidential client authentication via client_secret", async () => {
    const loginRes = await SELF.fetch("http://localhost/auth/dev-login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ handle: "conf_owner" }),
    });
    const cookie = loginRes.headers.get("set-cookie")!.split(";")[0];

    const regRes = await SELF.fetch("http://localhost/api/v1/oauth/clients", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        name: "Confidential Web App",
        homepage_url: "https://webapp.example.dev",
        client_type: "confidential",
        redirect_uris: ["https://webapp.example.dev/auth/callback"],
      }),
    });
    expect(regRes.status).toBe(201);
    const { client, client_secret } = (await regRes.json()) as {
      client: { id: string };
      client_secret: string;
    };
    expect(client_secret.startsWith("oh_sec_")).toBe(true);

    const approveRes = await SELF.fetch("http://localhost/api/v1/oauth/authorize", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        client_id: client.id,
        redirect_uri: "https://webapp.example.dev/auth/callback",
        scope: "openid profile",
        decision: "approve",
      }),
    });
    const code = new URL(((await approveRes.json()) as { redirect_to: string }).redirect_to).searchParams.get("code")!;

    // Wrong secret rejected (401)
    const badSecret = await SELF.fetch("http://localhost/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: client.id,
        client_secret: "oh_sec_wrong",
        redirect_uri: "https://webapp.example.dev/auth/callback",
        code,
      }),
    });
    expect(badSecret.status).toBe(401);

    // Valid secret via Basic Auth succeeds
    const goodRes = await SELF.fetch("http://localhost/oauth/token", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization: `Basic ${btoa(`${client.id}:${client_secret}`)}`,
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        redirect_uri: "https://webapp.example.dev/auth/callback",
        code,
      }),
    });
    expect(goodRes.status).toBe(200);
  });
});
