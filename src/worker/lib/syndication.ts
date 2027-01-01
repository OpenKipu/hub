export const WEBSUB_HUB_URL = "https://pubsubhubbub.appspot.com/";

export async function notifyWebSubHub(
  origin: string,
  feedPaths: string[],
): Promise<void> {
  if (feedPaths.length === 0) return;
  const uniqueUrls = Array.from(
    new Set(
      feedPaths.map((p) => (p.startsWith("http") ? p : `${origin}${p.startsWith("/") ? p : `/${p}`}`)),
    ),
  );

  await Promise.allSettled(
    uniqueUrls.map(async (feedUrl) => {
      const body = new URLSearchParams({
        "hub.mode": "publish",
        "hub.url": feedUrl,
      });
      await fetch(WEBSUB_HUB_URL, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
        signal: AbortSignal.timeout(3000),
      });
    }),
  );
}

export function getIndexNowKey(env: Env): string | null {
  const raw = (env as unknown as { INDEXNOW_KEY?: string }).INDEXNOW_KEY;
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!/^[a-zA-Z0-9-]{8,128}$/.test(trimmed)) return null;
  return trimmed;
}

export async function notifyIndexNow(
  env: Env,
  origin: string,
  urls: string[],
): Promise<void> {
  const key = getIndexNowKey(env);
  if (!key || urls.length === 0) return;
  let host: string;
  try {
    host = new URL(origin).host;
  } catch {
    return;
  }
  const urlList = Array.from(
    new Set(
      urls.map((u) => (u.startsWith("http") ? u : `${origin}${u.startsWith("/") ? u : `/${u}`}`)),
    ),
  ).slice(0, 100);

  try {
    await fetch("https://api.indexnow.org/indexnow", {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({
        host,
        key,
        keyLocation: `${origin}/${key}.txt`,
        urlList,
      }),
      signal: AbortSignal.timeout(3000),
    });
  } catch {
    // Non-blocking best-effort notification
  }
}
