/**
 * Metadata harvest. This is the irreplaceable half of the job, so it runs to
 * completion and writes to disk before any audio byte is fetched.
 *
 * One user-wide cursor crawl returns every clip already labelled with its
 * workspace, including clips filed in no workspace at all - which a
 * per-workspace crawl would silently miss.
 *
 * Scope widening (trashed / disliked) runs as extra passes rather than extra
 * filter values, because those API filters select exclusively rather than
 * inclusively. Results are merged by clip id.
 *
 * Scope is deliberately limited to the signed-in account: the user id comes
 * from the authenticated session (`/api/session/`) and is never accepted as
 * input. There is intentionally no way to point this at somebody else's
 * library - this tool exists for retrieving your own work, nothing else.
 */
import { DEFAULT_SCOPE, passesFor, type Scope } from "./config.ts";
import { allProjects, feedPage, getJson } from "./api.ts";
import { openSession, type Session } from "./auth.ts";
import { noteClip, openDb, queueAsset, kvSet, type Db } from "./db.ts";
import { openJsonl, writeAccountFile, writeClipMeta, writeCsv } from "./meta.ts";
import { clipRelPath } from "./paths.ts";

/** Best-effort account extras: creation data not attached to any clip. */
async function archiveExtras(s: Session): Promise<void> {
  writeAccountFile("session.json", s.userInfo);
  const extras: Array<[string, string]> = [
    ["prompts.json", "/api/prompts/v2?per_page=100"],
    ["lyrics-projects.json", "/api/lyrics-projects?limit=100&sort=updated_at"],
    ["personas.json", "/api/personas/me?page=1"],
    ["billing-info.json", "/api/billing/info/"],
  ];
  for (const [file, path] of extras) {
    try {
      writeAccountFile(file, await getJson(s, path));
      console.log(`  extras: ${file}`);
    } catch (e) {
      console.log(`  extras: ${file} skipped (${(e as Error).message.slice(0, 60)})`);
    }
  }
}

export async function crawl(
  opts: { scope?: Scope; headless?: boolean; statusTags?: boolean } = {},
): Promise<void> {
  const scope = opts.scope ?? DEFAULT_SCOPE;
  const tagOpts = { statusTags: opts.statusTags !== false };
  const db: Db = openDb();
  const s = await openSession({ headless: opts.headless ?? true });

  try {
    const passes = passesFor(s.userId, scope);
    console.log(`\nAccount: ${s.userInfo?.user?.handle ?? s.userId}`);
    console.log(`Reported total clips: ${s.userInfo?.user?.total_clips ?? "unknown"}`);
    console.log(
      `Scope: trashed=${scope.includeTrashed} disliked=${scope.includeDisliked} ` +
      `stems=${scope.includeStems}  ->  ${passes.length} pass(es): ` +
      passes.map((p) => p.label).join(", ") + "\n",
    );

    const projects = await allProjects(s);
    writeAccountFile("projects.json", projects);
    const wsSum = projects.reduce((a, p) => a + (p.clip_count ?? 0), 0);
    console.log(`Workspaces: ${projects.length} (sum of clip_count = ${wsSum})`);

    await archiveExtras(s);

    const jsonl = openJsonl();
    const all: any[] = [];
    const seen = new Set<string>();
    const perPass: Record<string, number> = {};
    const t0 = Date.now();

    for (const pass of passes) {
      let cursor: string | null = null;
      let page = 0;
      let added = 0;
      for (;;) {
        const p = await feedPage(s, cursor, pass.filters);
        page++;
        for (const c of p.clips) {
          if (!c?.id || seen.has(c.id)) continue;   // cursor overlap + cross-pass dedupe
          seen.add(c.id);
          added++;
          const metaRel = writeClipMeta(c, tagOpts);
          jsonl.write(c);
          all.push(c);
          noteClip(db, c, metaRel);
          if (c.audio_url) {
            queueAsset(db, c.id, "mp3", c.audio_url,
              clipRelPath(c, "mp3", tagOpts));
          }
          const img = c.image_large_url ?? c.image_url;
          if (img) {
            queueAsset(db, c.id, "cover", img,
              clipRelPath(c, "jpg", tagOpts));
          }
        }
        const rate = seen.size / ((Date.now() - t0) / 1000);
        process.stdout.write(
          `\r  [${pass.label}] page ${page}  total ${seen.size}  (${rate.toFixed(0)}/s)   `,
        );
        if (!p.has_more || !p.next_cursor) break;
        cursor = p.next_cursor;
      }
      perPass[pass.label] = added;
      process.stdout.write("\n");
    }
    jsonl.close();

    writeCsv(all, tagOpts);
    kvSet(db, "last_crawl_at", new Date().toISOString());
    kvSet(db, "last_crawl_count", String(seen.size));

    const noProject = all.filter((c) => !c.project).length;
    const withAudio = all.filter((c) => c.audio_url).length;

    writeAccountFile("crawl-scope.json", {
      crawled_at: new Date().toISOString(),
      scope,
      passes: passes.map((p) => ({ label: p.label, filters: p.filters })),
      clips_per_pass: perPass,
      clips_archived: seen.size,
      unfiled: noProject,
      workspaces: projects.length,
      workspace_clip_count_sum: wsSum,
      account_total_clips_reported: s.userInfo?.user?.total_clips ?? null,
      note:
        "workspace clip_count includes disliked clips; the default 'library' pass " +
        "excludes them. Widen with --include-disliked / --include-trashed.",
    });

    console.log(`\nCrawl complete in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    for (const [label, n] of Object.entries(perPass)) {
      console.log(`  pass ${label.padEnd(9)}: +${n} new`);
    }
    console.log(`  clips archived : ${seen.size}`);
    console.log(`  with audio_url : ${withAudio}`);
    console.log(`  unfiled        : ${noProject}`);
    if (seen.size - withAudio > 0) {
      console.log(`  missing audio  : ${seen.size - withAudio} (still generating or failed)`);
    }
  } finally {
    await s.close();
    db.close();
  }
}
