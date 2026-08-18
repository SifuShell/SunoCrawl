/**
 * Command line entry point.
 *
 *   login              open a browser once and sign in (session persists)
 *   crawl              harvest all metadata to text files (fast, do this first)
 *   fetch              download MP3s + cover art (resumable)
 *   status             show progress
 *   verify             re-check downloaded files, requeue anything broken
 *   tag                embed metadata + cover art into the MP3s (optional)
 */
import { DEFAULT_CONCURRENCY, DEFAULT_SCOPE, type Scope } from "./config.ts";
import { openSession } from "./auth.ts";
import { crawl } from "./crawl.ts";
import { download } from "./download.ts";
import { estimate } from "./estimate.ts";
import { renameArchive } from "./rename.ts";
import { status, verify } from "./report.ts";
import { tagAll } from "./tag.ts";

const argv = process.argv.slice(2);
const cmd = argv[0] ?? "help";
const has = (f: string) => argv.includes(f);
const num = (f: string, d: number) => {
  const i = argv.indexOf(f);
  return i >= 0 && argv[i + 1] ? Number(argv[i + 1]) : d;
};

/**
 * Scope resolution. Everything defaults to OFF (the library as the web UI shows
 * it); --include-* opts in, --exclude-* is explicit and always wins. The
 * explicit form exists so a command records its own intent.
 */
function scopeFromFlags(): Scope {
  const flag = (name: string, dflt: boolean): boolean => {
    if (has(`--exclude-${name}`)) return false;
    if (has(`--include-${name}`)) return true;
    return dflt;
  };
  return {
    includeTrashed: flag("trashed", DEFAULT_SCOPE.includeTrashed),
    includeDisliked: flag("disliked", DEFAULT_SCOPE.includeDisliked),
    includeStems: flag("stems", DEFAULT_SCOPE.includeStems),
  };
}

const HELP = `
song-archiver

  npm run login                    Sign in once (opens a real browser window)
  npm run crawl                    Harvest all metadata -> out/ as .json/.txt/.csv
  npm run cli -- estimate         Measure real file sizes, project total GB
  npm run fetch                    Download MP3s + covers (resumable)
  npm run status                   Progress report
  npm run verify                   Re-check files on disk, requeue broken ones
  npm run tag                      Embed ID3 tags + cover art into MP3s
  npm run cli -- rename           Re-apply the naming scheme to an existing
                                   archive (moves files, no re-download)

Flags:
  crawl  --include-trashed / --exclude-trashed     (default: exclude)
         --include-disliked / --exclude-disliked   (default: exclude)
         --include-stems    / --exclude-stems      (default: exclude)
         --show-browser
         Excluding all three keeps the archive to the library the web UI
         shows, which is much the smallest option on disk.
  rename --dry-run           preview without touching anything
         --no-status-tags    strip [L]/[P] markers back off
         --force             rename even with downloads pending (unsafe)

  Filenames carry status markers: [L] liked, [P] published, [LP] both.
  Disable with --no-status-tags on crawl or rename.

  fetch  --concurrency <n>   (default 12)
         --mp3-only | --covers-only
         --retry-failed      retry previously failed files
`;

async function main() {
  switch (cmd) {
    case "login": {
      const s = await openSession({ interactive: true, headless: false });
      console.log(`\nSigned in as: ${s.userInfo?.user?.handle ?? s.userId}`);
      console.log(`Internal user id: ${s.userId}`);
      console.log(`Total clips reported by Suno: ${s.userInfo?.user?.total_clips ?? "unknown"}`);
      console.log("\nSession saved. Next:  npm run crawl");
      await s.close();
      break;
    }
    case "crawl":
      await crawl({
        scope: scopeFromFlags(),
        headless: !has("--show-browser"),
        statusTags: !has("--no-status-tags"),
      });
      break;
    case "rename":
      renameArchive({
        statusTags: !has("--no-status-tags"),
        dryRun: has("--dry-run"),
        force: has("--force"),
      });
      break;
    case "fetch": {
      const kinds = has("--mp3-only") ? ["mp3"] : has("--covers-only") ? ["cover"] : undefined;
      await download({
        concurrency: num("--concurrency", DEFAULT_CONCURRENCY),
        kinds,
        retryFailed: has("--retry-failed"),
      });
      break;
    }
    case "estimate":
      await estimate({ sample: num("--sample", 200), kind: has("--covers") ? "cover" : "mp3" });
      break;
    case "status": status(); break;
    case "verify": verify(); break;
    case "tag": await tagAll(); break;
    default: console.log(HELP);
  }
}

main().catch((e) => {
  console.error(`\nERROR: ${e?.message ?? e}`);
  process.exit(1);
});
