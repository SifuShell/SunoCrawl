# Contributing

Bug reports and fixes are welcome. Please read the non-goals first — they define
what this project is, and pull requests that cross those lines will be declined
regardless of quality.

## What this project is

A personal data-portability tool. It retrieves **the signed-in account's own
songs** and the metadata behind them, so that work you created is not lost if an
account, a plan, or a service goes away.

That scope is enforced in code, not just documented: the account id comes from
the authenticated session and is never accepted as input. There is intentionally
no way to point this at another person's library.

## Non-goals

These are permanently out of scope. This is not a matter of implementation
effort, and PRs adding them will be rejected:

- **Proxy or IP rotation**, residential proxy support, or anything else intended
  to distribute requests across addresses.
- **User-agent spoofing**, browser fingerprint evasion, or CAPTCHA solving.
- **Rate-limit evasion.** Backing off politely is in scope; working around a
  limit that has been applied to you is not.
- **Bulk collection of other users' content**, including public profiles,
  explore/discover feeds, charts, or trending listings.
- **Circumventing access controls** of any kind — paywalls, entitlement checks,
  DRM, or region blocks.
- **Redistributing downloaded content**, or any feature oriented toward sharing
  an archive with people other than its owner.
- **Publishing capacity research**: how many requests per second a service will
  tolerate, where its limits sit, or how to stay under them undetected.

The reasoning is simple. A tool that retrieves your own work from a service you
have an account with is a backup tool. Add any of the above and it becomes
something else — both in what it enables and in how it is judged.

## Good contributions

- Correctness fixes, especially anything that prevents **silent** data loss.
  Missing songs with no error shown is the worst failure mode here.
- Resilience: better resume behaviour, clearer failure reporting, integrity
  checks.
- Portability: macOS and Linux testing, path handling, Node version support.
- Documentation, particularly the non-obvious behaviours in
  [`docs/INTEROP_NOTES.md`](docs/INTEROP_NOTES.md).

## Before opening a PR

```bash
npm install
npm run typecheck
node bin/archiver.mjs help
```

CI runs the typecheck on Node 22 and 24.

Please keep changes focused, match the surrounding style, and explain **why** a
change is needed rather than only what it does — the awkward parts of this
codebase are mostly load-bearing, and the comments say so where that is true.

## Reporting a problem with this project

If you are a rights holder or service operator with a concern about this
repository, please open an issue and it will be looked at promptly. See the
contact section in the [README](README.md#contact-and-takedown-requests).
