/**
 * Session handling. A persistent Chrome profile holds the Clerk login; bearer
 * tokens are minted by the page's own Clerk SDK rather than by reimplementing
 * Clerk's token protocol, so this keeps working when Suno upgrades Clerk.
 *
 * Tokens live ~3600s. We refresh proactively and on any 401.
 */
import fs from "node:fs";
import { chromium, type BrowserContext, type Page } from "playwright";
import { API, APP_URL, AUTH_DIR } from "./config.ts";

export type Session = {
  token: () => Promise<string>;
  refresh: () => Promise<string>;
  userId: string;
  userInfo: any;
  close: () => Promise<void>;
};

declare global {
  interface Window { Clerk?: any }
}

const SKEW_MS = 5 * 60_000; // refresh this long before expiry

function expiryOf(jwt: string): number {
  try {
    const p = JSON.parse(Buffer.from(jwt.split(".")[1], "base64").toString("utf8"));
    return (p.exp ?? 0) * 1000;
  } catch { return 0; }
}

async function mint(page: Page): Promise<string> {
  const t = await page.evaluate(async () => {
    if (!window.Clerk?.session) return null;
    return await window.Clerk.session.getToken();
  });
  if (!t) throw new Error("no active Clerk session");
  return t;
}

/**
 * Open a session. `interactive` keeps a visible window open and waits for the
 * user to complete login; otherwise a missing login is a hard error.
 */
export async function openSession(opts: {
  headless?: boolean;
  interactive?: boolean;
  loginTimeoutMs?: number;
} = {}): Promise<Session> {
  fs.mkdirSync(AUTH_DIR, { recursive: true });
  const interactive = opts.interactive ?? false;
  const ctx: BrowserContext = await chromium.launchPersistentContext(AUTH_DIR, {
    headless: opts.headless ?? !interactive,
    viewport: { width: 1400, height: 900 },
    args: ["--disable-blink-features=AutomationControlled"],
  });

  const page = ctx.pages()[0] ?? (await ctx.newPage());
  await page.goto(APP_URL, { waitUntil: "domcontentloaded", timeout: 90_000 });
  await page.waitForFunction(() => !!window.Clerk?.loaded, undefined, { timeout: 90_000 });

  let signedIn = await page.evaluate(() => !!window.Clerk?.session);
  if (!signedIn) {
    if (!interactive) {
      await ctx.close();
      throw new Error("Not signed in. Run:  npm run login");
    }
    console.log("\n  A browser window is open. Please log in to Suno there.");
    console.log("  Waiting for the session to appear (up to 10 minutes)...\n");
    await page.waitForFunction(() => !!window.Clerk?.session, undefined, {
      timeout: opts.loginTimeoutMs ?? 600_000,
    });
    signedIn = true;
  }

  let cached = await mint(page);
  let exp = expiryOf(cached);

  const refresh = async (): Promise<string> => {
    cached = await mint(page);
    exp = expiryOf(cached);
    return cached;
  };
  const token = async (): Promise<string> => {
    if (!cached || Date.now() > exp - SKEW_MS) return refresh();
    return cached;
  };

  // Authoritative internal user id (distinct from the Clerk user id).
  const res = await fetch(`${API}/api/session/`, {
    headers: { Authorization: `Bearer ${cached}` },
  });
  if (!res.ok) {
    await ctx.close();
    throw new Error(`/api/session/ failed: ${res.status}`);
  }
  const info = await res.json();
  const userId: string | undefined = info?.user?.id;
  if (!userId) {
    await ctx.close();
    throw new Error("could not resolve internal user id from /api/session/");
  }

  return { token, refresh, userId, userInfo: info, close: () => ctx.close() };
}
