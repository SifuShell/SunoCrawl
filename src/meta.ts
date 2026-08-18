/**
 * Writes the archive itself: plain-text artifacts only.
 *
 * Per song:  <Title>_<id8>.json  full API response, verbatim (source of truth)
 *            <Title>_<id8>.txt   human-readable creation sheet
 * Per account: library.jsonl (one raw clip per line), library.csv (spreadsheet)
 *
 * The .json is written first and unmodified, so a future Suno field we never
 * anticipated is still preserved even if the .txt renderer ignores it.
 */
import fs from "node:fs";
import path from "node:path";
import { ACCOUNT_DIR, LIBRARY_CSV, LIBRARY_JSONL, OUT_DIR } from "./config.ts";
import { clipRelPath, absPath } from "./paths.ts";

export function ensureDir(p: string): void {
  fs.mkdirSync(p, { recursive: true });
}

const val = (v: unknown): string =>
  v === null || v === undefined || v === "" ? "-" : String(v);

/** Render the human-readable creation sheet. */
function renderTxt(c: any): string {
  const m = c.metadata ?? {};
  const L: string[] = [];
  const line = (k: string, v: unknown) => L.push(`${(k + ":").padEnd(20)} ${val(v)}`);

  L.push("=".repeat(72));
  L.push(val(c.title));
  L.push("=".repeat(72));
  L.push("");
  line("Clip ID", c.id);
  line("Created", c.created_at);
  line("Workspace", c.project?.name ?? "(unfiled)");
  line("Workspace ID", c.project?.id);
  line("Model", c.model_name ?? c.major_model_version);
  line("Duration (s)", m.duration);
  line("Type", m.type);
  line("Task", m.task);
  line("Liked", c.is_liked);
  line("Published", c.is_public);
  line("Plays / Likes", `${val(c.play_count)} / ${val(c.upvote_count)}`);
  L.push("");
  L.push("-- STYLE / PROMPT " + "-".repeat(54));
  line("Style tags", m.tags);
  line("Negative tags", m.negative_tags);
  line("Display tags", c.display_tags);
  line("Description", m.gpt_description_prompt);
  line("Instrumental", m.make_instrumental);
  line("Has vocal", m.has_vocal);
  line("BPM min/avg/max", `${val(m.min_bpm)} / ${val(m.avg_bpm)} / ${val(m.max_bpm)}`);
  if (m.control_sliders) line("Control sliders", JSON.stringify(m.control_sliders));
  L.push("");
  L.push("-- LINEAGE " + "-".repeat(61));
  line("Is remix", m.is_remix);
  line("Edited from", m.edited_clip_id);
  line("Cover of", m.cover_clip_id);
  line("Persona ID", m.persona_id ?? c.persona?.id);
  line("Mashup clips", Array.isArray(m.mashup_clip_ids) ? m.mashup_clip_ids.join(", ") : null);
  line("Playlist ID", m.playlist_id);
  line("Has stems", m.has_stem);
  L.push("");
  L.push("-- SOURCE URLS " + "-".repeat(57));
  line("Audio", c.audio_url);
  line("Image", c.image_large_url ?? c.image_url);
  line("Video", c.video_url);
  L.push("");
  L.push("-- LYRICS " + "-".repeat(62));
  L.push("");
  L.push(m.prompt ? String(m.prompt) : "(none recorded)");
  L.push("");
  return L.join("\n");
}

/**
 * Write both sidecars for one clip. Returns the relative path of the .json.
 * Overwrites on re-crawl so refreshed metadata wins.
 */
export function writeClipMeta(c: any, opts: { statusTags?: boolean } = {}): string {
  const relJson = clipRelPath(c, "json", opts);
  const relTxt = clipRelPath(c, "txt", opts);
  const abs = absPath(relJson);
  ensureDir(path.dirname(abs));
  fs.writeFileSync(abs, JSON.stringify(c, null, 2), "utf8");
  fs.writeFileSync(absPath(relTxt), renderTxt(c), "utf8");
  return relJson;
}

/** Append-only raw dump. Truncated at crawl start, so it mirrors one run. */
export function openJsonl(): { write: (c: any) => void; close: () => void } {
  ensureDir(OUT_DIR);
  const fd = fs.openSync(LIBRARY_JSONL, "w");
  return {
    write: (c: any) => fs.writeSync(fd, JSON.stringify(c) + "\n"),
    close: () => fs.closeSync(fd),
  };
}

const csvCell = (v: unknown): string => {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

const CSV_COLS = [
  "id", "title", "workspace", "created_at", "model", "duration_s",
  "style_tags", "negative_tags", "task", "type", "instrumental", "has_vocal",
  "avg_bpm", "is_remix", "edited_from", "cover_of", "persona_id",
  "plays", "likes", "liked", "is_public", "lyrics_chars", "audio_url", "mp3_file",
] as const;

export function writeCsv(clips: any[], opts: { statusTags?: boolean } = {}): void {
  ensureDir(OUT_DIR);
  const rows = [CSV_COLS.join(",")];
  for (const c of clips) {
    const m = c.metadata ?? {};
    rows.push([
      c.id, c.title, c.project?.name ?? "(unfiled)", c.created_at,
      c.model_name ?? c.major_model_version, m.duration,
      m.tags, m.negative_tags, m.task, m.type, m.make_instrumental, m.has_vocal,
      m.avg_bpm, m.is_remix, m.edited_clip_id, m.cover_clip_id,
      m.persona_id, c.play_count, c.upvote_count, c.is_liked, c.is_public,
      m.prompt ? String(m.prompt).length : 0,
      c.audio_url,
      clipRelPath(c, "mp3", opts),
    ].map(csvCell).join(","));
  }
  fs.writeFileSync(LIBRARY_CSV, rows.join("\r\n") + "\r\n", "utf8");
}

/** Account-level artifacts that are not attached to any clip. */
export function writeAccountFile(name: string, data: unknown): void {
  ensureDir(ACCOUNT_DIR);
  fs.writeFileSync(path.join(ACCOUNT_DIR, name), JSON.stringify(data, null, 2), "utf8");
}
