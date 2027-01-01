import { HOST_SESSION_COOKIE_NAME, SESSION_COOKIE_NAME } from "../../shared/brand.ts";

type OriginEnv = Env & {
  APEX_URL?: string;
  APP_URL?: string;
  PAPERS_URL?: string;
  WEBAUTHN_RP_ID?: string;
  DEV_LOGIN_ENABLED?: string;
};

export function isLocalHostUrl(urlStr: string): boolean {
  try {
    const u = new URL(urlStr);
    return u.hostname === "localhost" || u.hostname === "127.0.0.1";
  } catch {
    return false;
  }
}

export function isLocalDevEnv(reqUrl: string, env: Env): boolean {
  const devFlag = String((env as OriginEnv).DEV_LOGIN_ENABLED);
  if (devFlag === "true") return true;
  if (isLocalHostUrl(reqUrl)) return true;
  return false;
}

function safeOrigin(raw: string | undefined, fallback: string): string {
  if (raw) {
    try {
      return new URL(raw).origin;
    } catch {
      // fall through
    }
  }
  return fallback;
}

export function getApexOrigin(reqUrl: string, env: Env): string {
  if (isLocalHostUrl(reqUrl)) {
    return new URL(reqUrl).origin;
  }
  return safeOrigin((env as OriginEnv).APEX_URL, "https://openkipu.dev");
}

export function getHubOrigin(reqUrl: string, env: Env): string {
  if (isLocalHostUrl(reqUrl)) {
    return new URL(reqUrl).origin;
  }
  return safeOrigin((env as OriginEnv).APP_URL, "https://hub.openkipu.dev");
}

export function getIdentityOrigin(reqUrl: string, env: Env): string {
  if (isLocalHostUrl(reqUrl)) {
    return new URL(reqUrl).origin;
  }
  return getApexOrigin(reqUrl, env);
}

export function getPapersOrigin(env: Env): string {
  return safeOrigin((env as OriginEnv).PAPERS_URL, "https://papers.openkipu.dev");
}

export function isApexPortalHost(reqUrl: string, env: Env): boolean {
  if (isLocalHostUrl(reqUrl)) return false;
  try {
    const reqHost = new URL(reqUrl).hostname;
    const apexHost = new URL(getApexOrigin(reqUrl, env)).hostname;
    const hubHost = new URL(getHubOrigin(reqUrl, env)).hostname;
    return reqHost === apexHost && hubHost !== apexHost;
  } catch {
    return false;
  }
}

export function getCanonicalOrigin(reqUrl: string, env: Env): string {
  if (isLocalHostUrl(reqUrl)) {
    return new URL(reqUrl).origin;
  }
  if (isApexPortalHost(reqUrl, env)) {
    return getApexOrigin(reqUrl, env);
  }
  return getHubOrigin(reqUrl, env);
}

export function getWebAuthnConfig(
  reqUrl: string,
  env: Env,
): { rpID: string; expectedOrigins: string[] } {
  if (isLocalHostUrl(reqUrl)) {
    const u = new URL(reqUrl);
    return {
      rpID: u.hostname,
      expectedOrigins: [u.origin],
    };
  }
  const apexOrigin = getApexOrigin(reqUrl, env);
  const hubOrigin = getHubOrigin(reqUrl, env);
  const rpID = (env as OriginEnv).WEBAUTHN_RP_ID?.trim() || new URL(apexOrigin).hostname;
  return {
    rpID,
    expectedOrigins: Array.from(new Set([apexOrigin, hubOrigin])),
  };
}

export function getSessionCookieName(reqUrl: string): string {
  return reqUrl.startsWith("https://") ? HOST_SESSION_COOKIE_NAME : SESSION_COOKIE_NAME;
}

export function isTrustedBrowserOrigin(
  origin: string,
  reqUrl: string,
  env: Env,
): boolean {
  const hubOrigin = getHubOrigin(reqUrl, env);
  const apexOrigin = getApexOrigin(reqUrl, env);
  if (origin === hubOrigin || origin === apexOrigin) return true;
  if (isLocalDevEnv(reqUrl, env)) {
    const reqOrigin = new URL(reqUrl).origin;
    if (origin === reqOrigin) return true;
    const isLocalOrigin = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);
    if (isLocalOrigin) return true;
  }
  return false;
}
