# Interoperability notes

Behaviour this tool has to accommodate in order to retrieve an account's own
songs **correctly and completely**.

This document exists for maintainers. Every entry below is here because getting
it wrong causes silent data loss — songs missing from an archive with no error
to show for it. It is not a guide to accessing anything you are not entitled to,
and it deliberately omits anything that would only be useful for that.

All of it was observed from an ordinary signed-in browser session on an account
belonging to the observer. There is no public API contract, and any of it can change
without notice.

## Authentication

The web client authenticates with a bearer token rather than cookies; sending
session cookies alone is rejected.

This tool does not reimplement that scheme. It keeps a real browser session open
— one you log into yourself — and asks the page's own client library for a token
the same way the site does. That means no credential handling here, and it keeps
working when the auth provider changes.

`GET /api/session/` returns the signed-in account, including the **internal user
id** the feed filters expect. That id is read from the authenticated session and
never accepted as input, which is what confines this tool to your own library.

## Listing songs

Songs come from a cursor-paginated feed endpoint. Three properties matter:

- **Page size is capped server-side at 100.** Larger values are rejected.
- **The response carries `next_cursor` and `has_more`.** Follow them to
  completion; do not assume a page count.
- **Filters are stringly-typed** (`"True"` / `"False"`, not booleans).

### Trashed and disliked are exclusive selectors

The single most dangerous detail, and the reason this is written down.

These filters do **not** mean "include these as well". Setting one to `"True"`
returns **only** trashed, or **only** disliked, songs.

Setting `trashed: "False"` returns a workspace's live songs; setting it to
`"True"` returns only its trashed ones. The two sets are disjoint, and the
second is not a superset of the first.

So a naive "include trashed" option **replaces** the library with the trash. A
union needs one pass per selector, merged by song id — which is what
`passesFor()` in `src/config.ts` does.

### Workspace counts include more than the default view

A workspace's `clip_count` includes disliked songs, while the default feed pass
excludes them. Confirmed arithmetically on one workspace:

```
(default pass) + (disliked pass) = clip_count
```

A default crawl therefore legitimately returns fewer songs than the workspace
counters sum to, and the account-level total is higher still because it counts
trashed items and stems. Reporting these as "missing" would be wrong, so
`_account/crawl-scope.json` records all three numbers for every run.

### One pass, not one per workspace

Every song carries its own `project` object, so a single account-wide pass
labels everything with its workspace.

This also matters for completeness: some songs belong to **no** workspace at all
and are invisible to per-workspace listing, which can be a substantial fraction
of a library.

## Song metadata

Creation data lives under a `metadata` object: style prompt, lyrics, negative
tags, generation task, control sliders, tempo, and lineage fields linking edits,
covers, personas and mashups back to their sources.

**Older songs carry fields newer ones do not**, because generation modes have
changed over time. A fixed field mapping silently drops whatever it was not
written for, which is unrecoverable once the source is gone. This is why the
archiver writes each song's response **verbatim** and treats its own extracted
columns as a convenience layer only.

## Media files

Audio and cover art are served from a CDN that requires no authentication and
supports HTTP `Range`. That is what makes downloads resumable, and it is why
`fetch` needs no browser and no token — it is ordinary HTTP for files the
account already has access to.

Practical notes:

- **`403` does not mean "gone".** Cover art that was never stored answers `403`
  rather than `404` — but so would a block. Treating `403` as permanent on its
  own would silently discard recoverable files, so this tool only treats it as
  permanent when it affects a small share of all attempts, and warns about
  probable blocking when it affects many.
- **Missing audio is normal in small numbers.** Songs that failed to generate,
  or are still generating, have no audio URL. `crawl` reports the count rather
  than failing.

## Deliberate omissions

This document does not record request-rate ceilings, concurrency limits, or any
other measurement of how hard the service can be pushed. That information is not
needed to retrieve your own library, and publishing it would serve a purpose
this project does not support.

The downloader ships with conservative defaults and backs off on `429`/`503`,
honouring `Retry-After`. See the non-goals in
[`CONTRIBUTING.md`](../CONTRIBUTING.md).
