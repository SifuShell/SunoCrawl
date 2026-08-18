/**
 * Filesystem-safe naming. Windows is the strictest target: reserved characters,
 * reserved device names, trailing dots/spaces, and a 260-char path ceiling.
 */
import path from "node:path";
import { OUT_DIR, UNFILED } from "./config.ts";

const ILLEGAL = /[<>:"/\|?*\x00-\x1f]/g;
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/** Sanitize one path segment, capped at `max` characters. */
export function safeSegment(raw: string, max = 80): string {
  let s = (raw ?? "").replace(ILLEGAL, " ").replace(/\s+/g, " ").trim();
  s = s.replace(/[.\s]+$/, ""); // Windows drops trailing dots/spaces
  if (!s) s = "Untitled";
  if (RESERVED.test(s)) s = `_${s}`;
  if (s.length > max) s = s.slice(0, max).trim().replace(/[.\s]+$/, "");
  return s || "Untitled";
}

/**
 * Stable per-clip basename: `<Title>_<first 8 of id>`.
 * The id suffix is load-bearing — Suno emits two same-titled variants per
 * generation, so titles alone collide constantly.
 */
export function clipBasename(title: string, id: string): string {
  return `${safeSegment(title, 80)}_${id.slice(0, 8)}`;
}

export function workspaceDirName(projectName: string | null): string {
  return projectName ? safeSegment(projectName, 60) : UNFILED;
}

/** Minimum shape needed to place a clip on disk. */
export type ClipLike = {
  id: string;
  title?: string | null;
  project?: { name?: string | null } | null;
  is_liked?: boolean | null;
  is_public?: boolean | null;
};

/**
 * Compact status markers appended to the filename so liked and published
 * songs are recognisable at a glance and greppable:
 *   [L]  liked        [P]  published        [LP] both
 * Placed after the id so title sorting is unaffected.
 */
export function statusMarkers(c: ClipLike): string {
  let m = "";
  if (c.is_liked) m += "L";
  if (c.is_public) m += "P";
  return m ? ` [${m}]` : "";
}

/** Relative path (POSIX-style in the DB) for one clip asset. */
export function clipRelPath(
  c: ClipLike, ext: string, opts: { statusTags?: boolean } = {},
): string {
  const dir = workspaceDirName(c.project?.name ?? null);
  const base = clipBasename(c.title ?? "", c.id);
  const marks = opts.statusTags === false ? "" : statusMarkers(c);
  return `${dir}/${base}${marks}.${ext}`;
}

export function absPath(rel: string): string {
  return path.join(OUT_DIR, ...rel.split("/"));
}
