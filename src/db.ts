/**
 * Internal bookkeeping store (NOT the archive).
 *
 * Holds only what is needed to make crawling and downloading resumable and
 * reportable: which clips we have seen, and the per-file download queue with
 * byte counts and hashes. All archived metadata lives in the text files under
 * out/ - deleting this database loses no archive content, only progress.
 */
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import { DB_PATH, STATE_DIR } from "./config.ts";

export type Db = DatabaseSync;

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;

-- Index of seen clips, for resume + reporting. Metadata itself is on disk.
CREATE TABLE IF NOT EXISTS clips (
  id           TEXT PRIMARY KEY,
  title        TEXT,
  created_at   TEXT,
  project_id   TEXT,
  project_name TEXT,
  meta_path    TEXT,
  seen_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_clips_project ON clips(project_id);

-- One row per downloadable file. Drives the resumable download queue.
CREATE TABLE IF NOT EXISTS assets (
  clip_id        TEXT NOT NULL,
  kind           TEXT NOT NULL,                    -- 'mp3' | 'cover'
  url            TEXT NOT NULL,
  rel_path       TEXT NOT NULL,
  status         TEXT NOT NULL DEFAULT 'pending',  -- pending|done|failed|gone
  bytes_expected INTEGER,
  bytes_got      INTEGER,
  sha256         TEXT,
  attempts       INTEGER NOT NULL DEFAULT 0,
  error          TEXT,
  tagged         INTEGER NOT NULL DEFAULT 0,
  updated_at     TEXT,
  PRIMARY KEY (clip_id, kind)
);
CREATE INDEX IF NOT EXISTS idx_assets_status ON assets(status, kind);

CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);
`;

export function openDb(): Db {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  const db = new DatabaseSync(DB_PATH);
  db.exec(SCHEMA);
  return db;
}

export function kvSet(db: Db, k: string, v: string): void {
  db.prepare("INSERT INTO kv(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v")
    .run(k, v);
}

export function kvGet(db: Db, k: string): string | null {
  const row = db.prepare("SELECT v FROM kv WHERE k=?").get(k) as { v: string } | undefined;
  return row?.v ?? null;
}

export function noteClip(
  db: Db,
  c: { id: string; title?: string; created_at?: string; project?: { id?: string; name?: string } | null },
  metaPath: string,
): void {
  db.prepare(`
    INSERT INTO clips (id,title,created_at,project_id,project_name,meta_path,seen_at)
    VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET
      title=excluded.title, project_id=excluded.project_id,
      project_name=excluded.project_name, meta_path=excluded.meta_path,
      seen_at=excluded.seen_at
  `).run(
    c.id, c.title ?? null, c.created_at ?? null,
    c.project?.id ?? null, c.project?.name ?? null,
    metaPath, new Date().toISOString(),
  );
}

export function queueAsset(
  db: Db, clipId: string, kind: string, url: string, relPath: string,
): void {
  db.prepare(`
    INSERT INTO assets (clip_id,kind,url,rel_path,status,updated_at)
    VALUES (?,?,?,?, 'pending', ?)
    ON CONFLICT(clip_id,kind) DO UPDATE SET
      url=excluded.url, rel_path=excluded.rel_path
  `).run(clipId, kind, url, relPath, new Date().toISOString());
}
