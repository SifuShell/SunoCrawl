#!/usr/bin/env node
/**
 * Launcher.
 *
 * `node:sqlite` needs --experimental-sqlite on Node 22.5-23.x but is unflagged
 * from Node 24 on, where passing an unknown flag would be fatal. Rather than
 * hardcode a version table that ages badly, probe the running binary once and
 * re-spawn with whatever it actually needs.
 */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 5)) {
  console.error(
    `\nsong-archiver needs Node >= 22.5 (found ${process.versions.node}).\n` +
    `It relies on the built-in node:sqlite module.\n`,
  );
  process.exit(1);
}

// Definitive capability check, version-agnostic.
const needsFlag =
  spawnSync(process.execPath, ["-e", "require('node:sqlite')"], { stdio: "ignore" })
    .status !== 0;

const entry = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
const args = [
  ...(needsFlag ? ["--experimental-sqlite"] : []),
  "--no-warnings",
  "--import", "tsx",
  entry,
  ...process.argv.slice(2),
];

const res = spawnSync(process.execPath, args, { stdio: "inherit" });
if (res.error) {
  console.error(`\nFailed to launch: ${res.error.message}\n`);
  process.exit(1);
}
process.exit(res.status ?? 1);
