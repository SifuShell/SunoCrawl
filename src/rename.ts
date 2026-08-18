/**
 * Rename an existing archive in place to match the current naming scheme.
 *
 * Exists so a naming change never costs a re-download: filenames are derived
 * from each song's on-disk .json (the verbatim API response), and every related
 * file - .mp3, .jpg, .json, .txt - moves together with the bookkeeping rows
 * that point at them.
 *
 * Refuses to run while a download is still pending, because renaming a file
 * that an in-flight worker is writing would corrupt it.
 */
import fs from "node:fs";
import path from "node:path";
import { OUT_DIR } from "./config.ts";
import { openDb } from "./db.ts";
import { absPath, clipRelPath } from "./paths.ts";
import { writeCsv } from "./meta.ts";

type ClipRow = { id: string; meta_path: string | null };
type AssetRow = { kind: string; rel_path: string };

const EXT_FOR_KIND: Record<string, string> = { mp3: "mp3", cover: "jpg" };

/** Move one file, replacing any existing target. Returns false if absent. */
function moveFile(oldRel: string, newRel: string): boolean {
  const from = absPath(oldRel);
  const to = absPath(newRel);
  if (!fs.existsSync(from)) return false;
  fs.mkdirSync(path.dirname(to), { recursive: true });
  if (from !== to && fs.existsSync(to)) fs.rmSync(to, { force: true });
  fs.renameSync(from, to);
  return true;
}

export function renameArchive(opts: {
  statusTags?: boolean;
  dryRun?: boolean;
  force?: boolean;
} = {}): void {
  const db = openDb();
  const tagOpts = { statusTags: opts.statusTags !== false };
  const dry = opts.dryRun === true;

  const pending = (db.prepare(
    "SELECT COUNT(*) n FROM assets WHERE status='pending'",
  ).get() as any).n;
  if (pending > 0 && !opts.force && !dry) {
    console.log(
      `\n${pending} download(s) still pending. Renaming now could corrupt a file\n` +
      `being written. Finish \`npm run fetch\` first, or pass --force if you are\n` +
      `certain nothing is running.\n`,
    );
    db.close();
    return;
  }

  const clips = db.prepare("SELECT id, meta_path FROM clips").all() as unknown as ClipRow[];
  console.log(`\n${dry ? "Previewing" : "Renaming"} ${clips.length} songs...\n`);

  const selAssets = db.prepare("SELECT kind, rel_path FROM assets WHERE clip_id=?");
  const updAsset = db.prepare("UPDATE assets SET rel_path=? WHERE clip_id=? AND kind=?");
  const updClip = db.prepare("UPDATE clips SET meta_path=? WHERE id=?");

  let renamed = 0, unchanged = 0, movedFiles = 0, missingMeta = 0;
  const examples: string[] = [];

  for (const row of clips) {
    if (!row.meta_path) { missingMeta++; continue; }
    const metaAbs = absPath(row.meta_path);
    if (!fs.existsSync(metaAbs)) { missingMeta++; continue; }

    let clip: any;
    try { clip = JSON.parse(fs.readFileSync(metaAbs, "utf8")); }
    catch { missingMeta++; continue; }

    const newJson = clipRelPath(clip, "json", tagOpts);
    const oldStem = row.meta_path.replace(/\.json$/, "");
    const newStem = newJson.replace(/\.json$/, "");
    if (oldStem === newStem) { unchanged++; continue; }

    if (examples.length < 3) {
      examples.push(`${path.basename(oldStem)}  ->  ${path.basename(newStem)}`);
    }

    if (!dry) {
      // Sidecars follow the stem directly.
      for (const ext of ["json", "txt"]) {
        if (moveFile(`${oldStem}.${ext}`, `${newStem}.${ext}`)) movedFiles++;
      }
      // Media move by their recorded path, which is authoritative.
      for (const a of selAssets.all(row.id) as unknown as AssetRow[]) {
        const ext = EXT_FOR_KIND[a.kind] ?? a.kind;
        const newRel = `${newStem}.${ext}`;
        if (moveFile(a.rel_path, newRel)) movedFiles++;
        updAsset.run(newRel, row.id, a.kind);
      }
      updClip.run(newJson, row.id);
    }
    renamed++;
    if (renamed % 500 === 0) process.stdout.write(`\r  ${renamed} renamed   `);
  }

  process.stdout.write("\r");
  console.log(`  songs renamed  : ${renamed}`);
  console.log(`  already correct: ${unchanged}`);
  console.log(`  files moved    : ${movedFiles}`);
  if (missingMeta) console.log(`  metadata missing: ${missingMeta} (skipped)`);
  if (examples.length) {
    console.log("\n  examples:");
    for (const e of examples) console.log(`    ${e}`);
  }

  // library.csv records file paths, so it goes stale on a rename.
  if (!dry && renamed > 0) {
    const jsonl = path.join(OUT_DIR, "library.jsonl");
    if (fs.existsSync(jsonl)) {
      const all = fs.readFileSync(jsonl, "utf8").split("\n")
        .filter(Boolean).map((l) => JSON.parse(l));
      writeCsv(all, tagOpts);
      console.log("\n  library.csv regenerated with new paths");
    }
  }
  if (dry) console.log("\n  (dry run - nothing was changed)");
  db.close();
}
