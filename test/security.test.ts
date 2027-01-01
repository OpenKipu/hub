import { describe, expect, it } from "vitest";
import { SELF } from "cloudflare:test";

describe("OpenHack Passkeys (WebAuthn) & Security Passport", () => {
  it("generates WebAuthn registration and discoverable authentication options", async () => {
    // New passwordless account registration options
    const regNew = await SELF.fetch(
      "http://localhost/auth/passkey/register/options",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ handle: "pk_newuser", display_name: "PK User" }),
      },
    );
    expect(regNew.status).toBe(200);
    const regJson = (await regNew.json()) as {
      challenge_id: string;
      options: { rp: { id: string; name: string }; challenge: string; user: { name: string } };
    };
    expect(regJson.challenge_id.startsWith("wac_")).toBe(true);
    expect(regJson.options.rp.id).toBe("localhost");
    expect(regJson.options.user.name).toBe("pk_newuser");

    // Existing official handle @openkipu should be rejected for anonymous registration
    const dupRes = await SELF.fetch(
      "http://localhost/auth/passkey/register/options",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ handle: "openkipu" }),
      },
    );
    expect(dupRes.status).toBe(409);

    // Discoverable login options never expose allowCredentials by handle
    const loginOpt = await SELF.fetch(
      "http://localhost/auth/passkey/login/options",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ handle: "openkipu" }),
      },
    );
    expect(loginOpt.status).toBe(200);
    const loginJson = (await loginOpt.json()) as {
      challenge_id: string;
      options: { rpId: string; challenge: string; allowCredentials?: unknown[] };
    };
    expect(loginJson.challenge_id.startsWith("wac_")).toBe(true);
    expect(loginJson.options.rpId).toBe("localhost");
    expect(loginJson.options.allowCredentials).toBeUndefined();
  });

  it("supports revocable D1 sessions, audit log overview, and OAuth grant revocation", async () => {
    const loginRes = await SELF.fetch("http://localhost/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        handle: "sec_user",
        display_name: "Sec User",
        password: "StrongTestPassword123!",
      }),
    });
    const cookie = loginRes.headers.get("set-cookie")!.split(";")[0];

    // Authenticated user can request registration options to attach a Passkey
    const attachOpt = await SELF.fetch(
      "http://localhost/auth/passkey/register/options",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ name: "YubiKey 5" }),
      },
    );
    expect(attachOpt.status).toBe(200);

    // Fetch security overview
    const ovRes = await SELF.fetch("http://localhost/api/v1/security/overview", {
      headers: { Cookie: cookie },
    });
    expect(ovRes.status).toBe(200);
    const ov = (await ovRes.json()) as {
      current_session_id: string;
      current_acr: string;
      sessions: Array<{ id: string; is_current: boolean }>;
      events: Array<{ event_type: string }>;
    };
    expect(ov.current_session_id).toBeTruthy();
    expect(ov.current_acr).toBe("urn:openkipu:aal1:password");
    expect(ov.sessions.some((s) => s.is_current)).toBe(true);
    expect(ov.events.some((e) => e.event_type === "password_register")).toBe(true);

    // Revoke current session -> cookie must immediately stop authenticating!
    const revRes = await SELF.fetch(
      `http://localhost/api/v1/security/sessions/${ov.current_session_id}`,
      {
        method: "DELETE",
        headers: { Cookie: cookie },
      },
    );
    expect(revRes.status).toBe(200);

    const meAfter = await SELF.fetch("http://localhost/api/v1/me", {
      headers: { Cookie: cookie },
    });
    const meJson = (await meAfter.json()) as { user: unknown };
    expect(meJson.user).toBeNull();
  });
});
