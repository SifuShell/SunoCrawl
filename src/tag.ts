/**
 * Optional ID3 tagging, so the MP3s carry their metadata inside music players.
 *
 * Run only after `fetch`. Downloads are stored pristine and their sha256 is
 * recorded before this step, so tagging never invalidates the integrity record
 * of the original bytes - it is a deliberate, tracked mutation.
 */
import fs from "node:fs";
import NodeID3 from "node-id3";
import { absPath } from "./paths.ts";
import { openDb } from "./db.ts";

type Row = { clip_id: string; rel_path: string; meta_path: string | null };

export async function tagAll(): Promise<void> {
  const db = openDb();
  const rows = db.prepare(`
    SELECT a.clip_id, a.rel_path, c.meta_path
    FROM assets a JOIN clips c ON c.id = a.clip_id
    WHERE a.kind='mp3' AND a.status='done' AND a.tagged=0
  `).all() as unknown as Row[];

  if (!rows.length) { console.log("No untagged MP3s."); db.close(); return; }
  console.log(`\nTagging ${rows.length} MP3s...\n`);

  let ok = 0, skipped = 0;
  for (const r of rows) {
    const mp3 = absPath(r.rel_path);
    if (!fs.existsSync(mp3) || !r.meta_path) { skipped++; continue; }
    const metaAbs = absPath(r.meta_path);
    if (!fs.existsSync(metaAbs)) { skipped++; continue; }

    const c = JSON.parse(fs.readFileSync(metaAbs, "utf8"));
    const m = c.metadata ?? {};
    const cover = absPath(r.rel_path.replace(/\.mp3$/, ".jpg"));

    const tags: NodeID3.Tags = {
      title: c.title ?? "Untitled",
      artist: c.display_name ?? c.handle ?? "Suno",
      album: c.project?.name ?? "Suno (unfiled)",
      genre: m.tags ? String(m.tags).slice(0, 250) : undefined,
      year: c.created_at ? String(c.created_at).slice(0, 4) : undefined,
      length: m.duration ? String(Math.round(m.duration * 1000)) : undefined,
      unsynchronisedLyrics: m.prompt
        ? { language: "eng", text: String(m.prompt) }
        : undefined,
      userDefinedText: [
        { description: "SUNO_CLIP_ID", value: c.id ?? "" },
        { description: "SUNO_MODEL", value: c.model_name ?? c.major_model_version ?? "" },
        { description: "SUNO_STYLE_TAGS", value: m.tags ?? "" },
        { description: "SUNO_NEGATIVE_TAGS", value: m.negative_tags ?? "" },
        { description: "SUNO_CREATED_AT", value: c.created_at ?? "" },
        { description: "SUNO_WORKSPACE", value: c.project?.name ?? "" },
        { description: "SUNO_TASK", value: m.task ?? "" },
      ].filter((t) => t.value !== ""),
      image: fs.existsSync(cover)
        ? { mime: "image/jpeg", type: { id: 3, name: "front cover" }, description: "cover", imageBuffer: fs.readFileSync(cover) }
        : undefined,
    };

    const res = NodeID3.update(tags, mp3);
    if (res === true) {
      db.prepare("UPDATE assets SET tagged=1 WHERE clip_id=? AND kind='mp3'").run(r.clip_id);
      ok++;
    } else { skipped++; }
    if ((ok + skipped) % 200 === 0) {
      process.stdout.write(`\r  tagged ${ok}, skipped ${skipped}   `);
    }
  }
  console.log(`\n\nTagged ${ok}, skipped ${skipped}.`);
  db.close();
}
