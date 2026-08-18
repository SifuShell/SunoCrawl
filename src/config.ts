/**
 * Central configuration: hosts, filesystem layout, and the feed filter that
 * defines "my library". Kept in one place so scope changes are one-line edits.
 *
 * Layout contract: everything under OUT_DIR is plain text or media (.mp3/.txt/
 * .json/.jpg). The SQLite file under STATE_DIR is internal bookkeeping only -
 * no archived metadata lives exclusively there.
 */
import path from "node:path";

export const API = "https://studio-api-prod.suno.com";
export const APP_URL = "https://suno.com/create";

export const ROOT = process.cwd();
export const OUT_DIR =
  process.env.ARCHIVE_OUT ?? process.env.SUNO_OUT ?? path.join(ROOT, "out");
export const STATE_DIR = path.join(ROOT, ".state");
export const AUTH_DIR = path.join(ROOT, ".auth", "chrome-profile");
export const DB_PATH = path.join(STATE_DIR, "archive.sqlite");

/** Account-wide text artifacts. */
export const LIBRARY_JSONL = path.join(OUT_DIR, "library.jsonl");
export const LIBRARY_CSV = path.join(OUT_DIR, "library.csv");
export const ACCOUNT_DIR = path.join(OUT_DIR, "_account");
export const UNFILED = "_unfiled";

/** Max clips per feed page. Server rejects anything above 100. */
export const PAGE_LIMIT = 100;

/** Concurrent asset downloads. CDN is generous; 8 is a safe default. */
export const DEFAULT_CONCURRENCY = 12;

/**
 * Scope of the crawl.
 *
 * IMPORTANT: the API's `trashed` and `disliked` filters are *exclusive
 * selectors*, not inclusive toggles - sending "True" returns ONLY trashed or
 * ONLY disliked clips. Verified empirically: a 6-clip workspace returns 6 with
 * trashed="False" and 2 with trashed="True". A union therefore requires one
 * pass per selector, merged by clip id.
 */
export type Scope = {
  includeTrashed: boolean;
  includeDisliked: boolean;
  includeStems: boolean;
};

export const DEFAULT_SCOPE: Scope = {
  includeTrashed: false,
  includeDisliked: false,
  includeStems: false,
};

export type Pass = { label: string; filters: Record<string, unknown> };

/** Expand a scope into the sequence of feed passes needed to cover it. */
export function passesFor(userId: string, scope: Scope): Pass[] {
  const mk = (label: string, over: Record<string, unknown>): Pass => {
    const filters: Record<string, unknown> = {
      disliked: "False",
      trashed: "False",
      fromStudioProject: { presence: "False" },
      user: { presence: "True", userId },
      ...over,
    };
    if (!scope.includeStems) {
      filters.stem = { presence: "False" };
      filters.stemComplement = "False";
    }
    return { label, filters };
  };

  const passes: Pass[] = [mk("library", {})];
  if (scope.includeDisliked) passes.push(mk("disliked", { disliked: "True" }));
  if (scope.includeTrashed) passes.push(mk("trashed", { trashed: "True" }));
  return passes;
}

/** Build one feed/v3 request body. */
export function feedBody(cursor: string | null, filters: Record<string, unknown>) {
  return { cursor, limit: PAGE_LIMIT, filters };
}
