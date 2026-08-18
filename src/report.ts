/**
 * status: what the archive currently holds, from bookkeeping + disk.
 * verify: re-check every completed file against its recorded size on disk.
 */
import fs from "node:fs";
import { absPath } from "./paths.ts";
import { kvGet, openDb } from "./db.ts";
import { LIBRARY_CSV, LIBRARY_JSONL, OUT_DIR } from "./config.ts";

const gb = (n: number) => (n / 1e9).toFixed(2) + " GB";

export function status(): void {
  const db = openDb();
  const clips = (db.prepare("SELECT COUNT(*) n FROM clips").get() as any).n;
  console.log(`\nArchive: ${OUT_DIR}`);
  console.log(`Last crawl: ${kvGet(db, "last_crawl_at") ?? "never"}  (${clips} clips indexed)`);

  const rows = db.prepare(`
    SELECT kind, status, COUNT(*) n, COALESCE(SUM(bytes_got),0) b
    FROM assets GROUP BY kind, status ORDER BY kind, status
  `).all() as any[];
  if (!rows.length) { console.log("\nNo assets queued yet - run `npm run crawl`."); db.close(); return; }

  console.log("\n  kind   status    count     bytes");
  console.log("  " + "-".repeat(40));
  for (const r of rows) {
    console.log(`  ${r.kind.padEnd(6)} ${r.status.padEnd(9)} ${String(r.n).padStart(6)}  ${gb(r.b).padStart(10)}`);
  }

  const pend = (db.prepare(
    "SELECT COUNT(*) n FROM assets WHERE status IN ('pending','failed')",
  ).get() as any).n;
  const doneMp3 = (db.prepare(
    "SELECT COUNT(*) n, COALESCE(SUM(bytes_got),0) b FROM assets WHERE kind='mp3' AND status='done'",
  ).get() as any);
  if (doneMp3.n > 0) {
    const avg = doneMp3.b / doneMp3.n;
    const remaining = (db.prepare(
      "SELECT COUNT(*) n FROM assets WHERE kind='mp3' AND status IN ('pending','failed')",
    ).get() as any).n;
    console.log(`\n  avg mp3 size: ${(avg / 1e6).toFixed(2)} MB`);
    if (remaining) console.log(`  projected remaining audio: ${gb(remaining * avg)}`);
  }
  console.log(`\n  ${pend} file(s) still to fetch.`);

  for (const [label, p] of [["library.jsonl", LIBRARY_JSONL], ["library.csv", LIBRARY_CSV]] as const) {
    console.log(`  ${label}: ${fs.existsSync(p) ? (fs.statSync(p).size / 1e6).toFixed(1) + " MB" : "missing"}`);
  }
  db.close();
}

export function verify(): void {
  const db = openDb();
  const rows = db.prepare(
    "SELECT clip_id,kind,rel_path,bytes_got FROM assets WHERE status='done'",
  ).all() as any[];
  console.log(`\nVerifying ${rows.length} files...\n`);

  let missing = 0, wrong = 0, ok = 0;
  for (const r of rows) {
    const abs = absPath(r.rel_path);
    if (!fs.existsSync(abs)) {
      missing++;
      db.prepare("UPDATE assets SET status='pending' WHERE clip_id=? AND kind=?").run(r.clip_id, r.kind);
      continue;
    }
    const size = fs.statSync(abs).size;
    // Tagged MP3s legitimately grow, so only a shortfall is corruption.
    if (r.bytes_got && size < r.bytes_got) {
      wrong++;
      db.prepare("UPDATE assets SET status='pending' WHERE clip_id=? AND kind=?").run(r.clip_id, r.kind);
    } else ok++;
  }
  console.log(`  ok: ${ok}\n  missing (requeued): ${missing}\n  short/corrupt (requeued): ${wrong}`);
  if (missing || wrong) console.log("\n  Run `npm run fetch` to repair.");
  db.close();
}
