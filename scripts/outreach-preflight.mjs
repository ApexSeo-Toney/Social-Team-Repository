#!/usr/bin/env node
// Outreach send-gate preflight. Exits non-zero if ANY precondition is missing.
// The dashboard embeds this output verbatim. Sending must never proceed while this fails.
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const checks = [];

function check(name, ok, detail, unblock) {
  checks.push({ name, ok, detail, unblock });
}

// 1. Outreach config: sending domain, physical mailing address, unsubscribe path
const outreachCfgPath = join(ROOT, "config", "outreach.json");
if (!existsSync(outreachCfgPath)) {
  check("Sending domain configured", false,
    "config/outreach.json does not exist.",
    "Create config/outreach.json with sending_domain (never the primary agency domain), mailing_address, unsubscribe_url.");
  check("CAN-SPAM mailing address", false,
    "No physical mailing address on file for the email footer.",
    "Set mailing_address in config/outreach.json.");
  check("Unsubscribe path", false,
    "No working unsubscribe path configured.",
    "Set unsubscribe_url in config/outreach.json.");
} else {
  let cfg = {};
  try { cfg = JSON.parse(readFileSync(outreachCfgPath, "utf8")); } catch { cfg = {}; }
  check("Sending domain configured", Boolean(cfg.sending_domain),
    cfg.sending_domain ? `sending_domain: ${cfg.sending_domain}` : "sending_domain missing in config/outreach.json.",
    "Set sending_domain (never the primary agency domain).");
  check("CAN-SPAM mailing address", Boolean(cfg.mailing_address),
    cfg.mailing_address ? "mailing_address present." : "mailing_address missing in config/outreach.json.",
    "Set mailing_address.");
  check("Unsubscribe path", Boolean(cfg.unsubscribe_url),
    cfg.unsubscribe_url ? `unsubscribe_url: ${cfg.unsubscribe_url}` : "unsubscribe_url missing in config/outreach.json.",
    "Set unsubscribe_url.");
}

// 2. Verified recipient addresses. Pattern-guessed addresses never count.
const verifiedPath = join(ROOT, "data", "leads", "verified-emails.csv");
let verifiedCount = 0;
if (existsSync(verifiedPath)) {
  const lines = readFileSync(verifiedPath, "utf8").trim().split("\n");
  verifiedCount = Math.max(0, lines.length - 1);
}
check("At least one verified recipient", verifiedCount > 0,
  `${verifiedCount} verified email(s) in data/leads/verified-emails.csv.` +
  (verifiedCount === 0 ? " Enrichment against business websites is currently blocked by the network egress policy." : ""),
  "Verify addresses against a real source (site scrape once egress allows, or a verified lead-tool export). Never construct addresses from patterns.");

// 3. Human approval step
const approvalsPath = join(ROOT, "data", "leads", "approved-drafts.json");
check("Human-approved draft queue", existsSync(approvalsPath),
  existsSync(approvalsPath) ? "approved-drafts.json present." : "No approved drafts. Every send requires explicit human approval first.",
  "Approve drafts into data/leads/approved-drafts.json. There is no auto-send path.");

// Report
let pass = 0, fail = 0;
for (const c of checks) {
  const mark = c.ok ? "PASS" : "FAIL";
  c.ok ? pass++ : fail++;
  console.log(`[${mark}] ${c.name}: ${c.detail}`);
  if (!c.ok) console.log(`       unblock: ${c.unblock}`);
}
console.log(`\nSEND GATE: ${fail === 0 ? "OPEN" : "BLOCKED"} (${pass} pass, ${fail} fail)`);
process.exit(fail === 0 ? 0 : 1);
