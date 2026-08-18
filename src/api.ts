/**
 * Typed-ish Suno API client. Every call re-reads the token (cheap, cached) and
 * retries once on 401 with a forced refresh, which is the only auth failure
 * mode we've observed.
 */
import { API, PAGE_LIMIT, feedBody } from "./config.ts";
import type { Session } from "./auth.ts";

export type FeedPage = { clips: any[]; next_cursor: string | null; has_more: boolean };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function call(
  s: Session, path: string, init: RequestInit = {}, attempt = 0,
): Promise<Response> {
  const tok = await s.token();
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      Authorization: `Bearer ${tok}`,
      ...(init.headers ?? {}),
    },
  });

  if (res.status === 401 && attempt === 0) {
    await s.refresh();
    return call(s, path, init, attempt + 1);
  }
  // Back off on rate limiting / transient server errors.
  if ((res.status === 429 || res.status >= 500) && attempt < 5) {
    const wait = Math.min(30_000, 800 * 2 ** attempt);
    await sleep(wait);
    return call(s, path, init, attempt + 1);
  }
  return res;
}

export async function getJson<T = any>(s: Session, path: string): Promise<T> {
  const res = await call(s, path);
  if (!res.ok) throw new Error(`GET ${path} -> ${res.status} ${await res.text()}`);
  return res.json() as Promise<T>;
}

/** One page of a feed pass. */
export async function feedPage(
  s: Session, cursor: string | null, filters: Record<string, unknown>,
): Promise<FeedPage> {
  const res = await call(s, "/api/feed/v3", {
    method: "POST",
    body: JSON.stringify(feedBody(cursor, filters)),
  });
  if (!res.ok) throw new Error(`feed/v3 -> ${res.status} ${await res.text()}`);
  const j = (await res.json()) as FeedPage;
  if (!Array.isArray(j.clips)) throw new Error("feed/v3: unexpected shape");
  return j;
}

/** All workspaces, following pagination to completion. */
export async function allProjects(s: Session): Promise<any[]> {
  const out: any[] = [];
  let page = 1;
  for (;;) {
    const j = await getJson(
      s,
      `/api/project/me?page=${page}&sort=max_created_at_last_updated_clip` +
        `&show_trashed=false&exclude_shared=false`,
    );
    const batch: any[] = j.projects ?? [];
    out.push(...batch);
    const total: number = j.num_total_results ?? out.length;
    if (!batch.length || out.length >= total || page > 200) break;
    page++;
  }
  return out;
}

export { PAGE_LIMIT };
