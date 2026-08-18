# song-archiver

Archive **your own** Suno account to plain files on disk: every MP3, every cover
image, and the complete generation metadata behind each song — style prompt,
lyrics, negative tags, model, control sliders, BPM and remix/cover lineage.

Built for large libraries: thousands of songs crawl in minutes, and the audio
download afterwards is limited by your own bandwidth rather than by the crawl.

---

## ⚠️ USE AT YOUR OWN RISK

**This software is provided "as is", without warranty of any kind. You use it
entirely at your own risk.**

- It talks to a **private, undocumented API** that Suno can change, restrict, or
  disable **at any time and without notice**. It may simply stop working.
- It is **not affiliated with, endorsed by, or supported by Suno** in any way.
- Automated access may conflict with Suno's Terms of Service. **You are solely
  responsible** for how you use it, and for any consequence — including rate
  limiting, suspension, or termination of your account.
- Only ever use it on **an account you own**, to retrieve **content you created**.
- No guarantee is made that an archive is complete, correct, or usable. **Verify
  your archive before relying on it**, and never treat it as your only backup of
  anything you care about.

If any of that is unacceptable to you, do not use this tool.

### Scope: your own account, enforced in code

This tool retrieves **only the songs of the account you sign in as**. The
account id is read from your authenticated session and is never accepted as
input, so there is no way to point it at somebody else's library. Collecting
other people's content is an explicit non-goal — see
[CONTRIBUTING.md](CONTRIBUTING.md#non-goals).

### Your downloads carry your plan's licence

What you may *do* with the files depends on your subscription, not on this tool.
Paid tiers and free tiers grant different rights in generated output — free
tiers are typically limited to personal, non-commercial use with attribution.
**Check your own plan's terms before using anything commercially.** Archiving a
copy does not change the licence attached to it.

---

## What it actually saves

Everything is a plain file. There is no database needed to read the archive, and
no proprietary format:

```
out/
  library.jsonl                every clip as raw JSON, one per line
  library.csv                  spreadsheet view, one row per song
  _account/
    session.json               account + plan info
    projects.json              all workspaces
    prompts.json               your saved prompts
    lyrics-projects.json       your saved lyric drafts
    crawl-scope.json           exactly what this archive does and doesn't include
  My Workspace/
    Song Title_a1b2c3d4 [L].mp3    audio
    Song Title_a1b2c3d4 [L].json   complete API response, verbatim
    Song Title_a1b2c3d4 [L].txt    readable creation sheet
    Song Title_a1b2c3d4 [L].jpg    cover art
    Other Song_e5f6a7b8.mp3        no marker: neither liked nor published
  _unfiled/                        songs that belong to no workspace
```

### Filename status markers

Liked and published songs are recognisable at a glance, without opening
anything:

| Marker | Meaning |
| --- | --- |
| `[L]` | liked |
| `[P]` | published (public on your Suno profile) |
| `[LP]` | both |
| *(none)* | neither |

Markers sit after the id, so title sorting is unaffected, and they're easy to
filter on — `ls *\[L\]*` or a `*[L]*` search in your file manager. Turn them off
with `--no-status-tags`.

Changed your mind after downloading? `npm run rename` re-applies the scheme to
an existing archive by **moving files, never re-downloading** — all four files
per song move together and the bookkeeping follows. Preview it first with
`npm run rename -- --dry-run`.

The per-song `.json` is stored **verbatim**, not filtered through a field
mapping. Suno returns different fields for different eras and generation modes,
so a hand-written mapping silently drops whatever it wasn't written for. The
`.txt` renders the same data readably; the `.json` is the source of truth.

`.state/archive.sqlite` is internal bookkeeping for resume and progress only.
Deleting it loses no archived content.

---

## Requirements

- **Node.js >= 22.5** (uses the built-in `node:sqlite`; Node 24 also works)
- A Suno account, and disk space for your library (~4.9 MB per song)

## Quick start

```bash
git clone https://github.com/SifuShell/SunoCrawl.git
cd SunoCrawl
npm install
npm run setup          # downloads the Chromium build Playwright needs

npm run login          # opens a browser window - you log in yourself
npm run crawl          # metadata first: fast, small, and irreplaceable
npm run estimate       # measures real file sizes, projects total GB vs free space
npm run fetch          # the bulk audio download - resumable
```

Then optionally:

```bash
npm run status         # progress and counts
npm run verify         # re-check files on disk, requeue anything broken
npm run tag            # embed metadata + cover art into the MP3s
```

`login` is interactive by design: **the tool never handles your password.** You
sign in yourself in a real browser window, and the session persists in a local
profile for later runs.

---

## Commands

| Command | What it does |
| --- | --- |
| `npm run login` | One-time interactive sign-in; session is reused afterwards |
| `npm run crawl` | Harvest all metadata to `out/` as `.json` / `.txt` / `.csv` |
| `npm run estimate` | Sample real CDN file sizes, project total size, check free space |
| `npm run fetch` | Download MP3s + cover art, resumable |
| `npm run status` | Counts, bytes, average size, what's left |
| `npm run verify` | Re-check every downloaded file; requeue missing or short ones |
| `npm run tag` | Embed ID3 tags + cover art into the MP3s |
| `npm run rename` | Re-apply the naming scheme to an existing archive (moves files, no re-download) |

### Useful flags

```bash
npm run fetch -- --concurrency 16    # default 12
npm run fetch -- --mp3-only          # or --covers-only
npm run fetch -- --retry-failed      # retry previously failed files
npm run estimate -- --sample 400     # bigger sample, tighter projection
npm run crawl -- --show-browser      # watch the crawl happen
npm run rename -- --dry-run          # preview a rename, change nothing
npm run crawl -- --no-status-tags    # filenames without [L]/[P] markers
```

Write the archive somewhere else with the `ARCHIVE_OUT` environment variable.

### Scope

By default the crawl captures the library as the web UI shows it — **trashed,
disliked and stem tracks are excluded**. Widen it explicitly:

```bash
npm run crawl -- --include-disliked
npm run crawl -- --include-trashed --include-stems
npm run crawl -- --exclude-stems     # explicit form of the default
```

Widening is safe to run later: passes are merged by clip id, and `fetch` only
downloads what is new.

> **Note:** a workspace's `clip_count` in Suno's UI *includes* disliked songs,
> so a default crawl legitimately returns fewer clips than those counters sum
> to. `_account/crawl-scope.json` records the exact numbers for every run.

---

## How it works, and why

**It drives Suno's own API rather than scraping the UI.** With thousands of
songs, clicking through a virtualised React list is slow and fragile. One
cursor-paginated crawl at 100 clips per request captures an entire library in
minutes, with each song already labelled with its workspace.

**One user-wide pass, not one pass per workspace.** Every clip carries its own
`project` object, so a single crawl labels everything — and it also catches
songs filed in *no* workspace, which per-workspace crawling misses entirely.
This can be a substantial fraction of a library.

**Metadata is committed to disk before any audio is fetched.** Metadata is small
and irreplaceable; audio is large and re-fetchable. If a run is interrupted, the
part that matters is already safe.

**Audio downloads need no browser and no token.** Suno's CDN serves MP3s
unauthenticated and honours HTTP `Range`, so `fetch` runs as plain concurrent
HTTP. Only `crawl` requires a login.

Reverse-engineering notes, including several non-obvious API behaviours, are in
[`docs/INTEROP_NOTES.md`](docs/INTEROP_NOTES.md).

### Interruptions and integrity

`fetch` is safe to interrupt and re-run. Bytes land in a `.part` file and are
renamed into place only once the length matches what the server declared;
partial files resume via `Range`. Each download's SHA-256 is recorded **before**
any tagging, so tagging never invalidates the record of the original bytes.

### Rate limiting

Audio downloads are normally limited by your own bandwidth rather than by the
service, so there is little to gain from raising concurrency far above the
default — and good reason not to.

The downloader defends itself regardless. On `429`/`503` it pauses every worker,
honours `Retry-After`, halves the active worker count, and recovers one slot per
quiet minute. A 120-second socket timeout stops a stalled connection parking a
worker. Any throttling is reported in the progress line and the final summary,
so you are never guessing. If a large share of requests return `403`, it warns
about probable blocking instead of marking your files permanently gone.

Please be a good citizen: keep concurrency reasonable, and do not run this in a
loop.

---

## Security

**`.auth/` contains a live logged-in browser profile — real session cookies.**
It is gitignored, and it must never be committed, shared, or copied to another
machine. Treat it exactly like a password. To revoke it, log out of Suno or
delete the directory.

`out/_account/session.json` contains your account email and plan details.

---

## Troubleshooting

**`Executable doesn't exist ... chromium-XXXX`** — run `npm run setup`.

**`Not signed in. Run: npm run login`** — the saved session expired. Log in again.

**`node:sqlite` errors, or "needs Node >= 22.5"** — upgrade Node. The launcher
probes your binary and applies `--experimental-sqlite` only where it is required.

**Some files show as `gone`** — those assets are genuinely absent from Suno's
CDN (it answers `403` for cover art it never stored). In practice this affects a
small number of covers, and rarely any audio. `crawl` also reports songs with no
`audio_url` at all, which are usually failed or still-generating clips.

**Downloads look slow** — try `--concurrency 16`. If throughput does not
improve, you are bandwidth-bound.

---

## Legal and responsible use

This project is an independent tool, **not affiliated with Suno**. "Suno" is a
trademark of its respective owner.

It exists so people can keep a personal backup of work they made themselves. Use
it only on your own account and your own content. Respect Suno's Terms of
Service, other people's rights in their work, and the fact that generated music
may carry licence terms tied to your subscription. Do not use it to bulk-collect
other users' content.

## Non-goals

Permanently out of scope, by design: proxy or IP rotation, user-agent spoofing,
CAPTCHA solving, rate-limit evasion, bulk collection of other users' content,
circumventing any access control, and publishing capacity research about the
service. Backing off politely is in scope; working around a limit is not.

Full rationale in [CONTRIBUTING.md](CONTRIBUTING.md#non-goals).

## Contact and takedown requests

If you are a rights holder or service operator with a concern about this
repository, please **open an issue** on the GitHub repository and it will be
looked at promptly. Good-faith requests will get a prompt, non-adversarial
response.

If you are a user of this tool: it is your responsibility to comply with the
terms of the service you are archiving from. See the risk notice above.

## License

MIT — see [LICENSE](LICENSE).
