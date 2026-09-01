#!/usr/bin/env node
// Daily outreach batch builder (manual-send mode).
// Selects the next N highest-scoring leads that have a published email and have
// not been contacted, personalizes a draft for each, and writes a markdown file
// you copy and paste into your own mail client, one at a time.
//
//   node scripts/daily-batch.mjs            # build today's batch (default 10)
//   node scripts/daily-batch.mjs --count 5  # smaller batch
//   node scripts/daily-batch.mjs --date 2026-08-20
//
// This script never sends mail. There is no sending capability in this repo.
// After you send, record it:  node scripts/mark-sent.mjs <key> [<key>...]
import { readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const LEADS_DIR = join(ROOT, "data", "leads");
const CFG = JSON.parse(readFileSync(join(ROOT, "config", "lead-scoring.json"), "utf8"));

const args = process.argv.slice(2);
const argVal = (flag, dflt) => { const i = args.indexOf(flag); return i >= 0 && args[i + 1] ? args[i + 1] : dflt; };
const COUNT = parseInt(argVal("--count", "10"), 10);
const DATE = argVal("--date", null);
if (!DATE) {
  console.error("Pass --date YYYY-MM-DD (this script does not read the clock, so batches stay reproducible).");
  process.exit(2);
}

/* ---- shared helpers (same parsing and keying rules as dashboard.mjs) ---- */
function parseCSV(text) {
  const rows = []; let row = [], field = "", inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) { if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else inQ = false; } else field += c; }
    else if (c === '"') inQ = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.some(v => v !== "")) rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== "" || row.length) { row.push(field); if (row.some(v => v !== "")) rows.push(row); }
  const header = rows.shift() || [];
  return rows.map(r => Object.fromEntries(header.map((h, i) => [h.trim(), (r[i] ?? "").trim()])));
}
function normalizeDomain(url) {
  if (!url) return "";
  const [hostAndPath] = url.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").split(/[?#]/);
  const parts = hostAndPath.split("/").filter(Boolean);
  const host = parts[0] || "";
  if ((CFG.shared_link_hosts || []).includes(host) && parts[1]) return host + "/" + parts[1];
  return host;
}

/* ---- load leads ---- */
const NON_LEAD = new Set(["verified-emails.csv", "emails-found.csv", "rank-data.csv", "cwv-data.csv"]);
const byKey = new Map();
for (const file of readdirSync(LEADS_DIR).filter(f => f.endsWith(".csv") && !NON_LEAD.has(f))) {
  const head = readFileSync(join(LEADS_DIR, file), "utf8").split("\n")[0];
  if (!head.includes("Name")) continue;
  for (const r of parseCSV(readFileSync(join(LEADS_DIR, file), "utf8"))) {
    const key = normalizeDomain(r.Website) || (r.Name + "-" + (r.Address || "")).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    if (byKey.has(key)) {
      const L = byKey.get(key);
      L.locations.push(r.Address);
      if (r.Rating) L.ratings.push(parseFloat(r.Rating));
      if (!L.phone && r.Phone) L.phone = r.Phone;
    } else {
      byKey.set(key, {
        key, name: r.Name, niche: (CFG.niche_by_file || {})[file] || "business",
        market: `${r.City}, ${r.State}`, ratings: r.Rating ? [parseFloat(r.Rating)] : [],
        phone: r.Phone || "", website: r.Website || "", domain: normalizeDomain(r.Website),
        locations: [r.Address],
      });
    }
  }
}
const leads = [...byKey.values()];

/* ---- score (mirrors dashboard.mjs so ordering matches the dashboard) ---- */
for (const L of leads) {
  L.rating = L.ratings.length ? Math.round((L.ratings.reduce((a, b) => a + b, 0) / L.ratings.length) * 10) / 10 : null;
  const W = CFG.weights;
  let s = 0;
  if (L.website) s += W.has_website.points;
  if (L.phone) s += W.has_phone.points;
  if (L.locations.length > 1) s += W.multi_location.points;
  if (L.rating != null) s += (W.rating_band.bands.find(b => L.rating <= b.max) || { points: 0 }).points;
  L.score = s;
}

/* ---- attach verified emails ---- */
const vPath = join(LEADS_DIR, "verified-emails.csv");
const verified = existsSync(vPath) ? parseCSV(readFileSync(vPath, "utf8")) : [];
const emailByKey = new Map();
for (const v of verified) if (!emailByKey.has(v.key)) emailByKey.set(v.key, v);

/* ---- exclude anyone already contacted or opted out ---- */
const sentPath = join(LEADS_DIR, "sent-log.json");
const sent = existsSync(sentPath) ? JSON.parse(readFileSync(sentPath, "utf8")) : { sent: [], suppressed: [] };
const already = new Set([...(sent.sent || []).map(s => s.key), ...(sent.suppressed || [])]);

const queue = leads
  .filter(l => emailByKey.has(l.key) && !already.has(l.key))
  .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
  .slice(0, COUNT);

/* ---- footer: CAN-SPAM requirements apply to manual sending too ---- */
const ocPath = join(ROOT, "config", "outreach.json");
const oc = existsSync(ocPath) ? JSON.parse(readFileSync(ocPath, "utf8")) : {};
const isPlaceholder = (v) => typeof v !== "string" || v.trim() === "" ||
  /replace[_ -]?me|example\.(com|org)|your[-_ ](domain|address)|<|>/i.test(v);
const missing = [];
if (isPlaceholder(oc.from_name)) missing.push("from_name (the name you sign with)");
if (isPlaceholder(oc.from_email)) missing.push("from_email (the address you will send from)");
if (isPlaceholder(oc.mailing_address)) missing.push("mailing_address (required in every commercial email by CAN-SPAM)");
if (isPlaceholder(oc.unsubscribe_instruction)) missing.push("unsubscribe_instruction (how someone opts out)");

/* ---- personalization drawn only from measured fields ---- */
const plural = (niche) => {
  const n = niche.toLowerCase();
  return /(s|sh|ch|x|z)$/.test(n) ? n + "es" : n + "s";
};

// Each angle returns a noun phrase that reads correctly after "I was looking at ...".
function angle(l) {
  const city = l.market.split(",")[0];
  if (!l.website) return {
    hook: `your Google listing`,
    line: `I could not find a website for ${l.name}. Right now anyone searching for a ${l.niche.toLowerCase()} in ${city} finds your competitors' sites first, because there is no site of yours for Google to show.`,
  };
  if (l.locations.length > 1) return {
    hook: `your ${l.locations.length} ${city} area locations`,
    line: `Multi-location businesses usually leak search traffic because the locations compete with each other for the same keywords instead of each one ranking for its own neighborhood.`,
  };
  if (l.rating != null && l.rating <= 3.9) return {
    hook: `your Google listing`,
    line: `Your ${l.rating} rating shows up right next to your name in search results, and it is usually the single biggest thing pushing clicks toward the shop down the street.`,
  };
  if (l.rating != null && l.rating >= 4.6) return {
    hook: `your ${l.rating} star Google rating`,
    line: `A ${l.rating} is better than almost everyone you compete with, so the reputation is already there. The gap is that people searching in ${city} are not finding you before they find someone rated lower.`,
  };
  return {
    hook: `where you show up in local search`,
    line: `You are sitting in the middle of the pack for the searches that bring in ${l.niche.toLowerCase()} customers, which is the range where small changes tend to move the most revenue.`,
  };
}

const drafts = queue.map((l, i) => {
  const a = angle(l);
  const e = emailByKey.get(l.key);
  const subject = l.website ? `Quick question about ${l.name}` : `${l.name} and Google search`;
  const body = [
    `Hi there,`,
    ``,
    `I am ${isPlaceholder(oc.from_name) ? "[FROM_NAME MISSING]" : oc.from_name} with Apex SEO here in the Austin area. I was looking at ${a.hook} for ${l.name} and wanted to reach out.`,
    ``,
    a.line,
    ``,
    `I help local ${plural(l.niche)} get found by people searching nearby. If it is useful, I am happy to send over a short breakdown of where ${l.name} currently shows up and the two or three things I would fix first. No cost and no obligation.`,
    ``,
    `Worth a look?`,
    ``,
    isPlaceholder(oc.from_name) ? "[FROM_NAME MISSING]" : oc.from_name,
    `Apex SEO`,
    ``,
    `---`,
    isPlaceholder(oc.mailing_address) ? "[MAILING_ADDRESS MISSING: required by CAN-SPAM in every commercial email]" : oc.mailing_address,
    isPlaceholder(oc.unsubscribe_instruction) ? "[UNSUBSCRIBE_INSTRUCTION MISSING: required by CAN-SPAM]" : oc.unsubscribe_instruction,
  ].join("\n");
  return { n: i + 1, lead: l, email: e.email, emailSource: e.source, subject, body };
});

/* ---- write the batch ---- */
const out = [];
out.push(`# Outreach batch: ${DATE}`);
out.push(``);
out.push(`${drafts.length} draft(s), selected by opportunity score from leads with a published email address and no prior contact.`);
out.push(``);
if (missing.length) {
  out.push(`> **NOT READY TO SEND.** These required values are missing from config/outreach.json:`);
  out.push(`>`);
  for (const m of missing) out.push(`> - ${m}`);
  out.push(`>`);
  out.push(`> The drafts below show exactly where each one lands. Fill them in and rerun this command.`);
  out.push(``);
}
out.push(`After sending, record it so nobody is contacted twice:`);
out.push(``);
out.push("```");
out.push(`node scripts/mark-sent.mjs --date ${DATE} ${drafts.map(d => d.lead.key).join(" ")}`);
out.push("```");
out.push(``);
for (const d of drafts) {
  out.push(`---`);
  out.push(``);
  out.push(`## ${d.n}. ${d.lead.name}`);
  out.push(``);
  out.push(`- **To:** ${d.email}`);
  out.push(`- **Score:** ${d.lead.score} | **Niche:** ${d.lead.niche} | **Market:** ${d.lead.market}`);
  out.push(`- **Rating:** ${d.lead.rating != null ? d.lead.rating : "none on file"} | **Locations:** ${d.lead.locations.length}`);
  out.push(`- **Email source:** ${d.emailSource}`);
  out.push(`- **Phone (if you would rather call):** ${d.lead.phone || "none on file"}`);
  out.push(``);
  out.push(`**Subject:** ${d.subject}`);
  out.push(``);
  out.push("```");
  out.push(d.body);
  out.push("```");
  out.push(``);
}
const outPath = join(LEADS_DIR, `outreach-batch-${DATE}.md`);
writeFileSync(outPath, out.join("\n"));

console.log(`wrote ${outPath}`);
console.log(`${drafts.length} draft(s) for ${DATE}: ${drafts.map(d => d.lead.name).join(", ")}`);
console.log(`remaining leads with a published email and no prior contact: ${leads.filter(l => emailByKey.has(l.key) && !already.has(l.key)).length - drafts.length}`);
if (missing.length) {
  console.log(`\nNOT READY TO SEND. Missing from config/outreach.json:`);
  for (const m of missing) console.log(`  - ${m}`);
  process.exit(1);
}
console.log(`\nReady to send. Copy each draft into your mail client, one at a time.`);
