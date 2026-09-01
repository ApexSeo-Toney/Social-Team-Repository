#!/usr/bin/env node
// Record that you sent to one or more leads, so tomorrow's batch skips them.
//   node scripts/mark-sent.mjs --date 2026-08-19 washarooatx.com joscoffee.com
// Suppress someone who asked to be left alone (never contacted again):
//   node scripts/mark-sent.mjs --suppress cuveecoffee.com
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const LOG = join(ROOT, "data", "leads", "sent-log.json");

const args = process.argv.slice(2);
const dateIdx = args.indexOf("--date");
const date = dateIdx >= 0 ? args[dateIdx + 1] : null;
const suppressMode = args.includes("--suppress");
const keys = args.filter((a, i) => !a.startsWith("--") && i !== dateIdx + 1 || (dateIdx === -1 && !a.startsWith("--")));
const cleanKeys = args.filter(a => !a.startsWith("--") && a !== date);

if (!cleanKeys.length) {
  console.error("Pass at least one lead key. Example: node scripts/mark-sent.mjs --date 2026-08-19 washarooatx.com");
  process.exit(2);
}
if (!suppressMode && !date) {
  console.error("Pass --date YYYY-MM-DD so the log records when you sent.");
  process.exit(2);
}

const log = existsSync(LOG) ? JSON.parse(readFileSync(LOG, "utf8")) : { sent: [], suppressed: [] };
log.sent = log.sent || [];
log.suppressed = log.suppressed || [];

if (suppressMode) {
  for (const k of cleanKeys) if (!log.suppressed.includes(k)) log.suppressed.push(k);
  console.log(`suppressed ${cleanKeys.length}: ${cleanKeys.join(", ")}`);
} else {
  for (const k of cleanKeys) {
    if (log.sent.some(s => s.key === k)) { console.log(`already logged, skipping: ${k}`); continue; }
    log.sent.push({ key: k, date });
  }
  console.log(`recorded ${cleanKeys.length} send(s) on ${date}`);
}
writeFileSync(LOG, JSON.stringify(log, null, 2) + "\n");
console.log(`total sent: ${log.sent.length} | suppressed: ${log.suppressed.length}`);
