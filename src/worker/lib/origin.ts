import { HOST_SESSION_COOKIE_NAME, SESSION_COOKIE_NAME } from "../../shared/brand.ts";

export function isLocalHostUrl(urlStr: string): boolean {
  try {
    const u = new URL(urlStr);
    return u.hostname === "localhost" || u.hostname === "127.0.0.1";
  } catch {
    return false;
  }
}

export function isLocalDevEnv(reqUrl: string, env: Env): boolean {
  const devFlag = String((env as Env & { DEV_LOGIN_ENABLED?: string }).DEV_LOGIN_ENABLED);
  if (devFlag === "true") return true;
  if (isLocalHostUrl(reqUrl)) return true;
  return false;
}

export function getCanonicalOrigin(reqUrl: string, env: Env): string {
  if (isLocalHostUrl(reqUrl)) {
    return new URL(reqUrl).origin;
  }
  const appUrl = (env as Env & { APP_URL?: string }).APP_URL;
  if (appUrl) {
    try {
      return new URL(appUrl).origin;
    } catch {
      // fall through to request origin
    }
  }
  return new URL(reqUrl).origin;
}

export function getSessionCookieName(reqUrl: string): string {
  return reqUrl.startsWith("https://") ? HOST_SESSION_COOKIE_NAME : SESSION_COOKIE_NAME;
}

export function isTrustedBrowserOrigin(
  origin: string,
  reqUrl: string,
  env: Env,
): boolean {
  const reqOrigin = new URL(reqUrl).origin;
  const appOrigin = getCanonicalOrigin(reqUrl, env);
  if (origin === reqOrigin || origin === appOrigin) return true;
  const isLocalOrigin = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);
  if (isLocalOrigin && isLocalDevEnv(reqUrl, env)) return true;
  return false;
}
