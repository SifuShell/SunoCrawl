/**
 * Resumable, concurrent asset downloader.
 *
 * The Suno CDN needs no auth and honours Range requests, so this runs as plain
 * HTTP with no browser and no token. Safety properties:
 *   - bytes land in <file>.part and are renamed only after the length matches
 *   - a partial .part resumes via Range; the hash is seeded from existing bytes
 *   - sha256 is recorded for the pristine download, before any tagging
 *   - an already-complete file is adopted without re-downloading
 */
import fs from "node:fs";
import path from "node:path";
import { createHash, type Hash } from "node:crypto";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { DEFAULT_CONCURRENCY } from "./config.ts";
import { absPath } from "./paths.ts";
import { openDb, type Db } from "./db.ts";

type Asset = {
  clip_id: string; kind: string; url: string; rel_path: string;
  status: string; bytes_expected: number | null; attempts: number;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Adaptive rate-limit guard.
 *
 * This rarely engages, because audio transfer is normally bound by local
 * bandwidth rather than by the server. It exists because a short run cannot
 * prove a multi-thousand-file one is safe - per-hour quotas and bot heuristics
 * only show up under sustained load. On a 429/503 it pauses every worker, honours
 * Retry-After, and halves the active worker count, recovering slowly.
 */
class Throttle {
  hits = 0;
  private pauseUntil = 0;
  private cap: number;
  private lastHit = 0;
  constructor(private readonly max: number) { this.cap = max; }

  /** Called by every worker before each request. */
  async gate(workerIndex: number): Promise<void> {
    for (;;) {
      const wait = this.pauseUntil - Date.now();
      if (wait > 0) { await sleep(Math.min(wait, 500)); continue; }
      if (workerIndex >= this.cap) { await sleep(400); this.maybeRecover(); continue; }
      return;
    }
  }

  penalize(retryAfter: string | null): number {
    this.hits++;
    this.lastHit = Date.now();
    const ra = retryAfter ? Number(retryAfter) : NaN;
    const waitMs = Number.isFinite(ra) && ra > 0
      ? Math.min(ra * 1000, 300_000)
      : Math.min(60_000, 2_000 * 2 ** Math.min(this.hits, 5));
    this.pauseUntil = Math.max(this.pauseUntil, Date.now() + waitMs);
    this.cap = Math.max(2, Math.floor(this.cap / 2));
    return waitMs;
  }

  /** Regain one worker slot per quiet minute. */
  private maybeRecover(): void {
    if (this.cap < this.max && Date.now() - this.lastHit > 60_000) {
      this.cap++;
      this.lastHit = Date.now();
    }
  }

  get activeCap(): number { return this.cap; }
}

const RATE_LIMIT_CODES = new Set([429, 503]);

/** A stalled socket must not park a worker indefinitely. */
const REQUEST_TIMEOUT_MS = 120_000;

/**
 * Alternate URLs to try when the primary 403/404s. Suno serves some clips
 * without a large cover, and cdn2 answers those with 403 rather than 404.
 */
function fallbacks(url: string): string[] {
  const alt: string[] = [];
  if (url.includes("image_large_")) alt.push(url.replace("image_large_", "image_"));
  return alt;
}

/** Human-readable byte size that stays useful from KB to hundreds of GB. */
function fmtBytes(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)} GB`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)} MB`;
  return `${(n / 1e3).toFixed(0)} KB`;
}

/** Probe total size with a 1-byte ranged GET (HEAD is not always allowed). */
async function probeSize(url: string): Promise<number | null> {
  const r = await fetch(url, { headers: { Range: "bytes=0-0" } });
  const cr = r.headers.get("content-range");
  if (cr) {
    const m = /\/(\d+)$/.exec(cr);
    if (m) return Number(m[1]);
  }
  const cl = r.headers.get("content-length");
  return cl && r.status === 200 ? Number(cl) : null;
}

async function seedHash(file: string, hash: Hash): Promise<void> {
  await pipeline(fs.createReadStream(file), async function* (src) {
    for await (const chunk of src) hash.update(chunk as Buffer);
    yield* [];
  });
}

type Result = { bytes: number; sha256: string; total: number };

async function fetchToFile(url: string, abs: string): Promise<Result> {
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const part = `${abs}.part`;
  let hash = createHash("sha256");
  let start = 0;

  if (fs.existsSync(part)) {
    const size = fs.statSync(part).size;
    if (size > 0) { await seedHash(part, hash); start = size; }
  }

  const headers: Record<string, string> = {};
  if (start > 0) headers.Range = `bytes=${start}-`;
  const timeout = () => AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  let res = await fetch(url, { headers, signal: timeout() });

  // Server ignored our Range - discard the partial and start clean.
  if (start > 0 && res.status === 200) {
    fs.rmSync(part, { force: true });
    hash = createHash("sha256");
    start = 0;
  }
  if (res.status === 416) {           // partial already complete
    fs.rmSync(part, { force: true });
    res = await fetch(url, { signal: timeout() });
    hash = createHash("sha256");
    start = 0;
  }
  if (!res.ok && res.status !== 206) {
    throw Object.assign(new Error(`HTTP ${res.status}`), {
      status: res.status,
      retryAfter: res.headers.get("retry-after"),
    });
  }
  if (!res.body) throw new Error("empty response body");

  const cr = res.headers.get("content-range");
  const total = cr
    ? Number(/\/(\d+)$/.exec(cr)?.[1] ?? 0)
    : Number(res.headers.get("content-length") ?? 0) + start;

  const out = fs.createWriteStream(part, { flags: start > 0 ? "a" : "w" });
  await pipeline(
    Readable.fromWeb(res.body as any),
    async function* (src) {
      for await (const chunk of src) { hash.update(chunk as Buffer); yield chunk; }
    },
    out,
  );

  const got = fs.statSync(part).size;
  if (total && got !== total) {
    throw new Error(`size mismatch: got ${got} expected ${total}`);
  }
  fs.rmSync(abs, { force: true });
  fs.renameSync(part, abs);
  return { bytes: got, sha256: hash.digest("hex"), total: total || got };
}

function markDone(db: Db, a: Asset, r: { bytes: number; sha256: string | null }): void {
  db.prepare(`UPDATE assets SET status='done', bytes_got=?, bytes_expected=COALESCE(bytes_expected,?),
              sha256=?, error=NULL, updated_at=? WHERE clip_id=? AND kind=?`)
    .run(r.bytes, r.bytes, r.sha256, new Date().toISOString(), a.clip_id, a.kind);
}

function markFail(db: Db, a: Asset, status: string, err: string): void {
  db.prepare(`UPDATE assets SET status=?, attempts=attempts+1, error=?, updated_at=?
              WHERE clip_id=? AND kind=?`)
    .run(status, err.slice(0, 400), new Date().toISOString(), a.clip_id, a.kind);
}

async function handle(
  db: Db, a: Asset, throttle: Throttle, workerIndex: number,
): Promise<number> {
  const abs = absPath(a.rel_path);

  // Adopt a file that is already fully present (e.g. state db was deleted).
  if (fs.existsSync(abs)) {
    const size = fs.statSync(abs).size;
    const expect = a.bytes_expected ?? (await probeSize(a.url));
    if (size > 0 && expect && size === expect) {
      markDone(db, a, { bytes: size, sha256: null });
      return 0;
    }
  }

  const candidates = [a.url, ...fallbacks(a.url)];
  let lastErr = "unknown";

  for (let ci = 0; ci < candidates.length; ci++) {
    const url = candidates[ci];
    const isLast = ci === candidates.length - 1;
    // 403 is usually a genuinely absent asset on this CDN, so spend few
    // attempts on it; transient faults get the full budget.
    const MAX_ATTEMPTS = 8;
    let softAttempts = 0;

    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      await throttle.gate(workerIndex);
      try {
        const r = await fetchToFile(url, abs);
        if (ci > 0) {
          db.prepare("UPDATE assets SET url=? WHERE clip_id=? AND kind=?")
            .run(url, a.clip_id, a.kind);
        }
        markDone(db, a, r);
        return r.bytes;
      } catch (e: any) {
        const status = e?.status as number | undefined;
        lastErr = String(e?.message ?? e);

        // Only a definitive absence is permanent.
        if (status === 404 || status === 410) break;

        if (status === 403) {
          if (++softAttempts >= 2) break;   // try the fallback URL instead
          await sleep(500);
          continue;
        }
        if (status !== undefined && RATE_LIMIT_CODES.has(status)) {
          const waited = throttle.penalize(e?.retryAfter ?? null);
          process.stdout.write(
            `
  rate limited (HTTP ${status}) - pausing ${(waited / 1000).toFixed(0)}s, ` +
            `workers -> ${throttle.activeCap}
`,
          );
          continue;
        }
        if (attempt === MAX_ATTEMPTS - 1) break;
        await sleep(Math.min(20_000, 700 * 2 ** attempt));
      }
    }
    if (!isLast) continue;
    markFail(db, a, /404|410/.test(lastErr) ? "gone" : "failed", lastErr);
  }
  return 0;
}

export async function download(opts: {
  concurrency?: number; kinds?: string[]; retryFailed?: boolean;
} = {}): Promise<void> {
  const db = openDb();
  const conc = opts.concurrency ?? DEFAULT_CONCURRENCY;
  const kinds = opts.kinds ?? ["mp3", "cover"];
  const statuses = opts.retryFailed ? ["pending", "failed"] : ["pending"];

  const q = `SELECT clip_id,kind,url,rel_path,status,bytes_expected,attempts
             FROM assets WHERE status IN (${statuses.map(() => "?").join(",")})
             AND kind IN (${kinds.map(() => "?").join(",")})
             ORDER BY kind DESC, clip_id`;
  const queue = db.prepare(q).all(...statuses, ...kinds) as unknown as Asset[];

  if (!queue.length) {
    console.log("Nothing pending. Run `npm run crawl` first, or use --retry-failed.");
    db.close();
    return;
  }

  console.log(`\nDownloading ${queue.length} files with concurrency ${conc}...\n`);
  const t0 = Date.now();
  let done = 0, bytes = 0, idx = 0;
  const throttle = new Throttle(conc);

  const tick = setInterval(() => {
    const secs = (Date.now() - t0) / 1000;
    const mb = bytes / 1e6;
    const rate = mb / secs;
    const eta = done > 0 ? ((queue.length - done) * (secs / done)) : 0;
    process.stdout.write(
      `\r  ${done}/${queue.length}  ${fmtBytes(bytes)}  ` +
      `${rate.toFixed(1)} MB/s  ETA ${(eta / 60).toFixed(1)} min` +
      (throttle.hits ? `  [throttled x${throttle.hits}, cap ${throttle.activeCap}]` : "") +
      `      `,
    );
  }, 1000);

  const worker = async (workerIndex: number) => {
    for (;;) {
      const i = idx++;
      if (i >= queue.length) return;
      // Must not be `bytes += await ...`: that reads bytes, awaits, then writes
      // back, so concurrent workers clobber each other's increments.
      const got = await handle(db, queue[i], throttle, workerIndex);
      bytes += got;
      done++;
    }
  };
  await Promise.all(Array.from({ length: conc }, (_, i) => worker(i)));

  clearInterval(tick);
  process.stdout.write("\n");
  const secs = (Date.now() - t0) / 1000;
  console.log(`\nFinished in ${(secs / 60).toFixed(1)} min, ${fmtBytes(bytes)} (${(bytes / 1e6 / Math.max(secs, 0.001)).toFixed(1)} MB/s avg)`);

  // A handful of 403s means those specific assets are absent from the CDN (Suno
  // returns 403, not 404, for a cover it never stored). A *large* share of 403s
  // means we are being blocked - a completely different situation, and one we
  // must not bury by marking thousands of files permanently gone.
  const only403 = db.prepare(
    "SELECT COUNT(*) n FROM assets WHERE status='failed' AND error LIKE '%HTTP 403%'",
  ).get() as any;
  if (only403.n > 0) {
    // Denominator must be every asset we have ever attempted of these kinds -
    // not this run's queue, which on a --retry-failed run contains nothing but
    // known failures and would always read as 100%.
    const population = (db.prepare(
      `SELECT COUNT(*) n FROM assets WHERE status IN ('done','failed','gone')
       AND kind IN (${kinds.map(() => "?").join(",")})`,
    ).get(...kinds) as any).n || queue.length;
    const share = only403.n / population;
    if (share < 0.05) {
      db.prepare(
        "UPDATE assets SET status='gone', error='HTTP 403 on all candidate URLs " +
        "- asset absent from CDN' WHERE status='failed' AND error LIKE '%HTTP 403%'",
      ).run();
      console.log(
        `  ${only403.n} asset(s) absent from the CDN (403 on every URL) -> marked 'gone'`,
      );
    } else {
      console.log(
        `  WARNING: ${only403.n} of ${population} attempted assets returned 403 ` +
        `(${(share * 100).toFixed(0)}%). That rate suggests blocking rather than ` +
        `missing files - left as 'failed' for retry. Consider pausing and ` +
        `re-running later with a lower --concurrency.`,
      );
    }
  }

  if (throttle.hits > 0) {
    console.log(
      `  rate limited ${throttle.hits} time(s); worker cap ended at ${throttle.activeCap}/${conc}`,
    );
  } else {
    console.log(`  no rate limiting encountered at concurrency ${conc}`);
  }

  const bad = db.prepare(
    "SELECT status, COUNT(*) n FROM assets WHERE status IN ('failed','gone') GROUP BY status",
  ).all() as any[];
  for (const r of bad) console.log(`  ${r.status}: ${r.n}`);
  if (bad.length) console.log("  (re-run with --retry-failed to retry)");
  db.close();
}
