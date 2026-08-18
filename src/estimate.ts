/**
 * Pre-flight size estimate.
 *
 * Downloading tens of thousands of files onto a nearly-full disk is a bad way
 * to discover the total. This samples real Content-Length values from the CDN
 * with 1-byte ranged GETs (a few hundred KB of traffic) and extrapolates, so
 * the go/no-go decision rests on measurement rather than a guessed average.
 */
import fs from "node:fs";
import { OUT_DIR } from "./config.ts";
import { openDb } from "./db.ts";

type Row = { clip_id: string; kind: string; url: string };

async function probe(url: string): Promise<number | null> {
  try {
    const r = await fetch(url, { headers: { Range: "bytes=0-0" } });
    const cr = r.headers.get("content-range");
    const m = cr ? /\/(\d+)$/.exec(cr) : null;
    if (m) return Number(m[1]);
    const cl = r.headers.get("content-length");
    return cl && r.status === 200 ? Number(cl) : null;
  } catch { return null; }
}

/** Deterministic shuffle so repeat runs sample the same set. */
function shuffle<T>(arr: T[], seed = 12345): T[] {
  const a = [...arr];
  let s = seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const fmtGb = (n: number) => `${(n / 1e9).toFixed(1)} GB`;

export async function estimate(opts: { sample?: number; kind?: string } = {}): Promise<void> {
  const n = opts.sample ?? 200;
  const kind = opts.kind ?? "mp3";
  const db = openDb();

  const rows = db.prepare(
    "SELECT clip_id,kind,url FROM assets WHERE kind=? AND status!='gone'",
  ).all(kind) as unknown as Row[];

  if (!rows.length) {
    console.log(`No '${kind}' assets queued. Run \`npm run crawl\` first.`);
    db.close();
    return;
  }

  const pick = shuffle(rows).slice(0, Math.min(n, rows.length));
  console.log(`\nSampling ${pick.length} of ${rows.length} ${kind} files...`);

  const sizes: number[] = [];
  let idx = 0, failed = 0;
  const worker = async () => {
    for (;;) {
      const i = idx++;
      if (i >= pick.length) return;
      const s = await probe(pick[i].url);
      if (s && s > 0) {
        sizes.push(s);
        db.prepare("UPDATE assets SET bytes_expected=? WHERE clip_id=? AND kind=?")
          .run(s, pick[i].clip_id, pick[i].kind);
      } else failed++;
      if (sizes.length % 25 === 0) process.stdout.write(`\r  probed ${sizes.length}   `);
    }
  };
  await Promise.all(Array.from({ length: 12 }, worker));
  process.stdout.write("\n");

  if (!sizes.length) { console.log("All probes failed - check connectivity."); db.close(); return; }

  sizes.sort((a, b) => a - b);
  const mean = sizes.reduce((a, b) => a + b, 0) / sizes.length;
  const median = sizes[Math.floor(sizes.length / 2)];
  const sd = Math.sqrt(sizes.reduce((a, b) => a + (b - mean) ** 2, 0) / sizes.length);
  const stderr = sd / Math.sqrt(sizes.length);
  const projected = mean * rows.length;
  const halfWidth = 1.96 * stderr * rows.length;

  console.log(`\n  sampled        : ${sizes.length}${failed ? ` (${failed} probe failures)` : ""}`);
  console.log(`  mean / median  : ${(mean / 1e6).toFixed(2)} MB / ${(median / 1e6).toFixed(2)} MB`);
  console.log(`  min / max      : ${(sizes[0] / 1e6).toFixed(2)} MB / ${(sizes[sizes.length - 1] / 1e6).toFixed(2)} MB`);
  console.log(`  std deviation  : ${(sd / 1e6).toFixed(2)} MB`);
  console.log(`\n  ${rows.length} ${kind} files projected: ${fmtGb(projected)}`);
  console.log(`  95% confidence : ${fmtGb(Math.max(0, projected - halfWidth))} - ${fmtGb(projected + halfWidth)}`);

  try {
    const st = fs.statfsSync(OUT_DIR);
    const free = st.bavail * st.bsize;
    console.log(`\n  free on target : ${fmtGb(free)}`);
    const worst = projected + halfWidth;
    if (worst > free) {
      console.log(`  VERDICT: WILL NOT FIT. Short by up to ${fmtGb(worst - free)} in the worst case.`);
    } else if (worst > free * 0.85) {
      console.log(`  VERDICT: tight - would leave under 15% headroom. Consider another drive.`);
    } else {
      console.log(`  VERDICT: fits, leaving ~${fmtGb(free - projected)} free.`);
    }
  } catch { /* statfs unavailable */ }

  db.close();
}
