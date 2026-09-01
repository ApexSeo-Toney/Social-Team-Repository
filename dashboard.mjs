#!/usr/bin/env node
// Apex SEO Command Center: generator.
// Reads real lead data from data/leads/, writes data/dashboard.html.
// Regenerate with: node dashboard.mjs   (never hand-edit the HTML output)
import { readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join, basename } from "node:path";

const ROOT = dirname(fileURLToPath(import.meta.url));
const LEADS_DIR = join(ROOT, "data", "leads");
const OUT = join(ROOT, "data", "dashboard.html");
const CFG = JSON.parse(readFileSync(join(ROOT, "config", "lead-scoring.json"), "utf8"));

/* ---------------- helpers ---------------- */
const esc = (s) => String(s ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");

function parseCSV(text) {
  const rows = []; let row = [], field = "", inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else inQ = false; }
      else field += c;
    } else if (c === '"') inQ = true;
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
  let u = url.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "");
  const [hostAndPath] = u.split(/[?#]/);
  const parts = hostAndPath.split("/").filter(Boolean);
  const host = parts[0] || "";
  if ((CFG.shared_link_hosts || []).includes(host) && parts[1]) return host + "/" + parts[1];
  return host;
}

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/* ---------------- load + dedupe ---------------- */
const NON_LEAD_CSVS = new Set(["verified-emails.csv", "emails-found.csv", "rank-data.csv", "cwv-data.csv"]);
const csvFiles = existsSync(LEADS_DIR)
  ? readdirSync(LEADS_DIR).filter(f => f.endsWith(".csv") && !NON_LEAD_CSVS.has(f)
      && readFileSync(join(LEADS_DIR, f), "utf8").split("\n")[0].includes("Name"))
  : [];

const sources = [];
const byKey = new Map();
for (const file of csvFiles) {
  const rows = parseCSV(readFileSync(join(LEADS_DIR, file), "utf8"));
  const niche = (CFG.niche_by_file || {})[file] || basename(file, ".csv");
  sources.push({ file, rows: rows.length, niche });
  for (const r of rows) {
    const domain = normalizeDomain(r.Website);
    const key = domain || slug(r.Name + "-" + (r.Address || ""));
    const loc = { address: r.Address, city: r.City, state: r.State, zip: r.Zip, label: r.Name };
    if (byKey.has(key)) {
      const L = byKey.get(key);
      L.locations.push(loc);
      if (!L.phone && r.Phone) L.phone = r.Phone;
      if (r.Rating) {
        const rt = parseFloat(r.Rating);
        L.ratings.push(rt);
      }
    } else {
      byKey.set(key, {
        key, name: r.Name.replace(/\s*\((Lavaca|W 12th|Oltorf|Brodie)\)\s*$/i, "").trim() || r.Name,
        niche, market: (r.City && r.State) ? `${r.City}, ${r.State}` : "Unknown",
        rating: r.Rating ? parseFloat(r.Rating) : null,
        ratings: r.Rating ? [parseFloat(r.Rating)] : [],
        phone: r.Phone || "", website: r.Website || "", domain,
        locations: [loc], sourceFile: file,
      });
    }
  }
}
const leads = [...byKey.values()];

/* ---------------- emails (found + verified, keyed to leads) ---------------- */
const emailsPath = join(LEADS_DIR, "emails-found.csv");
const emailRows = existsSync(emailsPath) ? parseCSV(readFileSync(emailsPath, "utf8")) : [];
const emailIndex = new Map();
for (const e of emailRows) {
  if (!emailIndex.has(e.key)) emailIndex.set(e.key, []);
  emailIndex.get(e.key).push({ email: e.email, source: e.source, confidence: e.confidence });
}

/* ---------------- keyword ranks (activate when rank-data.csv exists) ---------------- */
const ranksPath = join(LEADS_DIR, "rank-data.csv");
const rankRows = existsSync(ranksPath) ? parseCSV(readFileSync(ranksPath, "utf8")) : null;
const rankActive = rankRows !== null;
const rankIndex = new Map();
if (rankActive) for (const r of rankRows) {
  const d = normalizeDomain(r.domain);
  if (!rankIndex.has(d)) rankIndex.set(d, []);
  rankIndex.get(d).push({ keyword: r.keyword, position: parseInt(r.position, 10) });
}
const MAX_SCORE = CFG.max_score + (rankActive ? CFG.weights.rank_band.max_points : 0);

/* ---------------- score (reproducible) ---------------- */
for (const L of leads) {
  if (L.ratings.length > 1) L.rating = Math.round((L.ratings.reduce((a, b) => a + b, 0) / L.ratings.length) * 10) / 10;
  const parts = [];
  const W = CFG.weights;
  parts.push({ label: "Has a website", pts: L.website ? W.has_website.points : 0, max: W.has_website.points, note: L.website ? L.domain : "no website on file" });
  parts.push({ label: "Has a phone number", pts: L.phone ? W.has_phone.points : 0, max: W.has_phone.points, note: L.phone || "no phone on file" });
  parts.push({ label: "Multiple locations on one domain", pts: L.locations.length > 1 ? W.multi_location.points : 0, max: W.multi_location.points, note: `${L.locations.length} location(s)` });
  let band = { points: 0, label: "no rating on file" };
  if (L.rating != null) band = W.rating_band.bands.find(b => L.rating <= b.max) || { points: 0, label: "out of range" };
  parts.push({ label: "Google rating band", pts: band.points, max: 30, note: L.rating != null ? `${L.rating} (${band.label})` : "no rating on file" });
  L.ranks = rankActive ? (rankIndex.get(L.domain) || []) : [];
  if (rankActive) {
    const best = L.ranks.length ? Math.min(...L.ranks.map(r => r.position)) : null;
    let pts = 0, note = "no tracked keywords for this domain";
    if (best !== null) {
      const rband = CFG.weights.rank_band.bands.find(b => best >= b.min && best <= b.max);
      pts = rband ? rband.points : 0;
      note = `best position ${best} across ${L.ranks.length} tracked keyword(s)`;
    }
    parts.push({ label: "Keyword positions", pts, max: CFG.weights.rank_band.max_points, note });
  }
  L.scoreParts = parts;
  L.score = parts.reduce((a, p) => a + p.pts, 0);
  L.tier = L.score >= CFG.tiers.HOT ? "HOT" : L.score >= CFG.tiers.QUALIFIED ? "QUALIFIED" : "WATCH";
  L.status = "DISCOVERED";
  L.emails = emailIndex.get(L.key) || [];
  const hasVerifiedEmail = L.emails.some(e => e.confidence === "high");
  L.contactStatus = hasVerifiedEmail && L.phone ? "Phone + email"
    : hasVerifiedEmail ? "Email found"
    : L.emails.length ? "Email (unconfirmed)"
    : L.phone ? "Phone only" : "No verified contact";
}
leads.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));

/* ---------------- runs + preflight ---------------- */
const runsPath = join(LEADS_DIR, "discovery-runs.json");
const runs = existsSync(runsPath) ? JSON.parse(readFileSync(runsPath, "utf8")) : [];
const pf = spawnSync(process.execPath, [join(ROOT, "scripts", "outreach-preflight.mjs")], { encoding: "utf8" });
const preflight = { output: (pf.stdout || "") + (pf.stderr || ""), blocked: pf.status !== 0 };
const preflightFails = (preflight.output.match(/^\[FAIL\]/gm) || []).length;

/* ---------------- KPIs (all recomputable from source) ---------------- */
const kpi = {
  total: leads.length,
  hot: leads.filter(l => l.tier === "HOT").length,
  qualified: leads.filter(l => l.tier === "QUALIFIED").length,
  watch: leads.filter(l => l.tier === "WATCH").length,
  markets: new Set(leads.map(l => l.market)).size,
  niches: new Set(leads.map(l => l.niche)).size,
  avgScore: leads.length ? Math.round(leads.reduce((a, l) => a + l.score, 0) / leads.length) : 0,
  phoneContactable: leads.filter(l => l.phone).length,
  withSite: leads.filter(l => l.website).length,
  emailVerified: leads.filter(l => l.emails.some(e => e.confidence === "high")).length,
};
const goal = CFG.goal_qualified_leads || 100;
const goalPct = Math.min(100, Math.round(((kpi.hot + kpi.qualified) / goal) * 100));
const lastRun = runs[runs.length - 1] || null;

const agents = {
  discovery: runs.length ? "IDLE" : "NEVER RUN",   // no scheduler exists; runs are manual
  outreach: preflight.blocked ? "BLOCKED" : "READY",
};

/* console lines from real run records */
const consoleLines = [];
for (const r of runs) {
  consoleLines.push({ t: "cmd", text: `discovery run ${r.date} via ${r.source}` });
  consoleLines.push({ t: "ok", text: `query: ${r.query}` });
  consoleLines.push({ t: "ok", text: `${r.results} results written to ${r.file}` });
  for (const n of (r.notes || [])) consoleLines.push({ t: n.toLowerCase().includes("block") ? "err" : "info", text: n });
}
consoleLines.push({ t: "cmd", text: "outreach preflight" });
consoleLines.push({ t: preflight.blocked ? "err" : "ok", text: preflight.blocked ? `send gate BLOCKED (${preflightFails} failing precondition(s))` : "send gate OPEN" });
if (!runs.length) consoleLines.push({ t: "info", text: "No discovery runs recorded yet. Run a Maps discovery and log it to data/leads/discovery-runs.json." });

/* ---------------- bars ---------------- */
const countBy = (fn) => { const m = new Map(); for (const l of leads) m.set(fn(l), (m.get(fn(l)) || 0) + 1); return [...m.entries()].sort((a, b) => b[1] - a[1]); };
const byMarket = countBy(l => l.market);
const byNiche = countBy(l => l.niche);
const byBucket = [["60 to 80 (HOT)", leads.filter(l => l.score >= 60).length], ["40 to 59 (QUALIFIED)", leads.filter(l => l.score >= 40 && l.score < 60).length], ["0 to 39 (WATCH)", leads.filter(l => l.score < 40).length]];

/* ---------------- cluster geometry (server-side) ---------------- */
const nicheList = [...new Set(leads.map(l => l.niche))];
const clusterNodes = [];
const hubs = nicheList.map((n, i) => {
  const cx = nicheList.length === 1 ? 500 : 260 + i * (480 / Math.max(1, nicheList.length - 1)) * (nicheList.length > 2 ? 1 : 1.0) + (nicheList.length === 2 ? i * 0 : 0);
  return { niche: n, cx: nicheList.length === 2 ? (i === 0 ? 270 : 730) : cx, cy: 260 };
});
for (const hub of hubs) {
  const members = leads.filter(l => l.niche === hub.niche);
  members.forEach((l, i) => {
    const ring = i < 8 ? 95 : 160;
    const idxInRing = i < 8 ? i : i - 8;
    const ringCount = i < 8 ? Math.min(8, members.length) : members.length - 8;
    const angle = (idxInRing / Math.max(1, ringCount)) * Math.PI * 2 + (ring === 160 ? 0.35 : 0);
    clusterNodes.push({
      key: l.key, name: l.name, niche: l.niche,
      x: Math.round(hub.cx + Math.cos(angle) * ring),
      y: Math.round(hub.cy + Math.sin(angle) * ring * 0.82),
      r: Math.round(5 + (l.score / MAX_SCORE) * 9),
      cls: l.website ? "n-site" : "n-nosite",
    });
  });
}

/* ---------------- blockers (Next actions) ---------------- */
const blockers = [
  {
    sev: "blocked", name: "Email enrichment blocked by network egress",
    missing: "Outbound requests to business websites return EGRESS_BLOCKED, so 0 emails could be verified.",
    unblock: "In the Claude Code environment settings, set Network access to allow outbound web, then rerun enrichment against the " + kpi.withSite + " domains on file.",
  },
  {
    sev: "blocked", name: "Send gate failing (" + preflightFails + " preconditions)",
    missing: "See the verbatim preflight output in the Outbound section.",
    unblock: "node scripts/outreach-preflight.mjs (fix each FAIL line; create config/outreach.json)",
  },
  {
    sev: "warn", name: kpi.emailVerified ? "Email coverage partial (" + kpi.emailVerified + " of " + kpi.total + ")" : "No verified recipient addresses",
    missing: kpi.emailVerified + " of " + kpi.total + " leads have a published email (found via search index, recorded with source in data/leads/emails-found.csv). Pattern-guessed addresses are never used.",
    unblock: "Grow coverage: allow outbound web in environment network settings and rerun enrichment, or add a verified lead-tool export to data/leads/emails-found.csv.",
  },
  ...(rankActive ? [] : [{
    sev: "warn", name: "Keyword rank signals inactive (weight 0)",
    missing: "No rank data source exists, so the highest-value SEO signal cannot be scored.",
    unblock: "Add data/leads/rank-data.csv with columns domain,keyword,position from a rank API export.",
  }]),
  {
    sev: "info", name: "No scheduler",
    missing: "Discovery runs are manual. Next scheduled run: none.",
    unblock: "Schedule a recurring discovery run, then regenerate: node dashboard.mjs",
  },
];

/* ---------------- brand tokens ---------------- */
/* Palette derived from the Apex SEO build-brief PDF stylesheet (accent #12595a family). Confirm or replace in one place: these tokens. */
const css = `
:root{
  --brand:#12595a; --brand-2:#0d3f40; --dark:#0b2f30; --darker:#071f20;
  --page:#f2f5f5; --card:#ffffff; --rule:#d7dee1; --ink:#14181b; --body:#2b3238; --dim:#6d7981;
  --good:#1e7d4f; --warn:#b07c1c; --blocked:#b3382e; --info:#2d5f8a;
  --wash:#e8efef; --code:#0e2728; --code-ink:#cfe6e0;
  --display:"Avenir Next",Futura,"Segoe UI","Helvetica Neue",Arial,sans-serif;
  --ui:system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;
  --radius:12px;
}
*{box-sizing:border-box}
html,body{margin:0;padding:0}
body{background:var(--page);color:var(--body);font:15px/1.55 var(--ui)}
a{color:var(--brand)}
.wrap{max-width:1240px;margin:0 auto;padding:0 20px}
.eyebrow{display:flex;align-items:center;gap:12px;font:700 11px/1 var(--ui);letter-spacing:2.2px;text-transform:uppercase;color:var(--dim);margin:38px 0 14px}
.eyebrow::after{content:"";flex:1;height:1px;background:linear-gradient(to right,var(--rule),transparent)}
/* header */
header.site{background:linear-gradient(135deg,var(--darker),var(--dark) 55%,var(--brand-2));color:#fff;padding:34px 0 26px}
header.site .row{display:flex;align-items:center;gap:16px}
.logo{width:46px;height:46px;flex:none}
h1{font:600 26px/1.15 var(--display);letter-spacing:-.4px;margin:0}
.tagline{margin:3px 0 0;color:#cfe0dd;font-size:13.5px}
.goalbar{margin-top:18px}
.goalbar .lbl{display:flex;justify-content:space-between;font:600 10.5px/1 var(--ui);letter-spacing:1.6px;text-transform:uppercase;color:#9fc0bc;margin-bottom:6px}
.goalbar .track{height:5px;background:rgba(255,255,255,.14);border-radius:3px;overflow:hidden}
.goalbar .fill{height:100%;background:linear-gradient(to right,#3ba793,#7fd6c2);border-radius:3px}
/* subnav */
nav.sub{position:sticky;top:0;z-index:60;background:color-mix(in srgb,var(--page) 78%,transparent);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);border-bottom:1px solid var(--rule);padding:9px 0}
nav.sub .wrap{display:flex;gap:8px;flex-wrap:wrap}
nav.sub a{font:600 12px/1 var(--ui);text-decoration:none;color:var(--body);border:1px solid var(--rule);background:var(--card);padding:7px 13px;border-radius:999px}
nav.sub a:hover{border-color:var(--brand);color:var(--brand)}
/* cockpit */
.cockpit{background:linear-gradient(160deg,var(--dark),var(--darker));border-radius:16px;padding:22px;color:#e8f1ef;margin-top:26px}
.cockpit .head{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;margin-bottom:16px}
.cockpit h2{font:600 17px/1 var(--display);margin:0;color:#fff}
.chips{display:flex;gap:8px;flex-wrap:wrap}
.chip{font:700 10.5px/1 var(--ui);letter-spacing:1.2px;padding:6px 11px;border-radius:999px;border:1px solid}
.chip.live{color:#8be0b8;border-color:#2e6b4d}.chip.blocked{color:#f2a49b;border-color:#7a3a33}.chip.idle{color:#e7c98a;border-color:#75632f}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px}
.ccard{background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.09);border-top:3px solid var(--info);border-radius:10px;padding:14px 15px}
.ccard.good{border-top-color:var(--good)}.ccard.warn{border-top-color:var(--warn)}.ccard.blocked{border-top-color:var(--blocked)}
.ccard .n{font:600 30px/1 var(--display);font-variant-numeric:tabular-nums;color:#fff}
.ccard .cap{font:700 10.5px/1.3 var(--ui);letter-spacing:1.4px;text-transform:uppercase;color:#9fc0bc;margin-top:6px}
.ccard .do{font-size:12.5px;color:#c4d6d2;margin-top:7px;line-height:1.45}
/* readiness */
.grid2{display:grid;grid-template-columns:1fr 1fr;gap:16px}
.panel{background:var(--card);border:1px solid var(--rule);border-radius:var(--radius);padding:18px}
.panel h3{margin:0 0 12px;font:600 15px/1 var(--display);color:var(--ink)}
.srccard{display:flex;justify-content:space-between;gap:10px;border:1px solid var(--rule);border-radius:9px;padding:10px 12px;margin-bottom:8px;font-size:13px}
.srccard code{background:var(--wash);padding:1px 6px;border-radius:5px;font-size:12px}
.blocker{border-left:3px solid var(--info);background:var(--page);border-radius:0 9px 9px 0;padding:10px 13px;margin-bottom:9px}
.blocker.blocked{border-left-color:var(--blocked)}.blocker.warn{border-left-color:var(--warn)}
.blocker .bn{font-weight:700;color:var(--ink);font-size:13.5px}
.blocker .bm{font-size:12.5px;color:var(--dim);margin:3px 0}
.blocker .bu{font-size:12.5px}.blocker .bu code{background:var(--wash);padding:1px 6px;border-radius:5px;font-size:11.5px}
.gatehead{display:flex;align-items:center;gap:10px;padding:10px 14px;border-radius:9px;font-weight:700;margin-bottom:12px}
.gatehead.blocked{background:color-mix(in srgb,var(--blocked) 12%,white);color:var(--blocked);border:1px solid color-mix(in srgb,var(--blocked) 35%,white)}
.gatehead.open{background:color-mix(in srgb,var(--good) 12%,white);color:var(--good);border:1px solid color-mix(in srgb,var(--good) 35%,white)}
/* KPIs */
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px}
.kpi{background:var(--card);border:1px solid var(--rule);border-radius:var(--radius);padding:16px;transition:transform .15s,box-shadow .15s}
.kpi:hover{transform:translateY(-2px);box-shadow:0 8px 22px rgba(11,47,48,.10)}
.kpi .n{font:600 32px/1 var(--display);font-variant-numeric:tabular-nums;color:var(--ink)}
.kpi .cap{font:700 10.5px/1.35 var(--ui);letter-spacing:1.4px;text-transform:uppercase;color:var(--dim);margin-top:7px}
.kpi.empty .n{font-size:13px;line-height:1.4;color:var(--dim);font-family:var(--ui);font-weight:500}
/* bars */
.bars .row{display:grid;grid-template-columns:170px 1fr 36px;align-items:center;gap:10px;margin-bottom:8px;font-size:13px}
.bars .track{height:9px;background:var(--wash);border-radius:5px;overflow:hidden}
.bars .fill{height:100%;background:linear-gradient(to right,var(--brand),color-mix(in srgb,var(--brand) 55%,white));border-radius:5px}
.bars .val{font-variant-numeric:tabular-nums;text-align:right;color:var(--ink);font-weight:600}
.feed{border-top:1px dashed var(--rule);margin-top:14px;padding-top:12px}
.feed .fr{display:flex;gap:10px;font-size:12.5px;margin-bottom:7px}
.feed .ft{color:var(--dim);white-space:nowrap;font-variant-numeric:tabular-nums}
/* table */
.tablewrap{background:var(--card);border:1px solid var(--rule);border-radius:var(--radius);overflow:hidden}
.tscroll{max-height:520px;overflow:auto}
table{border-collapse:collapse;width:100%;font-size:13px;min-width:1020px}
thead th{position:sticky;top:0;background:var(--dark);color:#dcebe8;font:700 10.5px/1.3 var(--ui);letter-spacing:1px;text-transform:uppercase;text-align:left;padding:10px 12px;cursor:pointer;user-select:none;white-space:nowrap;z-index:5}
thead th .dir{opacity:.7;font-size:9px;margin-left:4px}
tbody td{padding:9px 12px;border-top:1px solid var(--rule);vertical-align:top}
tbody tr{cursor:pointer}
tbody tr:nth-child(even){background:var(--page)}
tbody tr:hover{background:var(--wash)}
.pill{display:inline-block;font:700 10px/1 var(--ui);letter-spacing:.8px;padding:5px 9px;border-radius:999px}
.pill.HOT{background:color-mix(in srgb,var(--blocked) 14%,white);color:var(--blocked)}
.pill.QUALIFIED{background:color-mix(in srgb,var(--brand) 14%,white);color:var(--brand-2)}
.pill.WATCH{background:var(--wash);color:var(--dim)}
.scoren{font:600 17px/1 var(--display);font-variant-numeric:tabular-nums;color:var(--ink)}
.mut{color:var(--dim);font-size:11.5px}
.btn{font:600 11.5px/1 var(--ui);border:1px solid var(--rule);background:var(--card);border-radius:7px;padding:6px 10px;cursor:pointer;color:var(--brand-2)}
.btn:hover{border-color:var(--brand)}
/* rubric */
details.rubric{background:var(--card);border:1px solid var(--rule);border-radius:var(--radius);padding:14px 18px;margin-top:12px}
details.rubric summary{font-weight:700;color:var(--ink);cursor:pointer}
.rubric table{min-width:0;font-size:12.5px;margin-top:10px}
.rubric td,.rubric th{padding:6px 10px;border-top:1px solid var(--rule);text-align:left}
/* console */
.console{background:var(--code);border-radius:12px;overflow:hidden;color:var(--code-ink);font:12.5px/1.7 "SF Mono",Menlo,Consolas,monospace}
.console .bar{display:flex;align-items:center;gap:8px;background:rgba(255,255,255,.06);padding:9px 14px}
.dot{width:10px;height:10px;border-radius:50%}
.dot1{background:#e0655a}.dot2{background:#e0b25a}.dot3{background:#5ac08a}
.console .title{flex:1;text-align:center;font:600 11px/1 var(--ui);letter-spacing:1.2px;color:#9ec4bd}
.console .stat{font:700 10px/1 var(--ui);letter-spacing:1.2px;padding:4px 9px;border-radius:999px;border:1px solid}
.console .stat.paused{color:#e7c98a;border-color:#75632f}
.console .body{padding:14px 16px;min-height:170px}
.cl{white-space:pre-wrap}
.cl.cmd{color:#8fd8c5}.cl.cmd::before{content:"$ "}
.cl.ok::before{content:"  \\2713 ";color:#7bd0a0}
.cl.err{color:#f0a79e}.cl.err::before{content:"  \\2717 "}
.cl.info{color:#9fb8c9}.cl.info::before{content:"  \\00B7 "}
.caret{display:inline-block;width:7px;height:13px;background:#8fd8c5;vertical-align:-2px;animation:blink 1s steps(1) infinite}
@keyframes blink{50%{opacity:0}}
/* cluster */
.clusterpanel{background:var(--card);border:1px solid var(--rule);border-radius:var(--radius);padding:18px}
.searchrow{display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin-bottom:10px;position:relative}
#clsearch{flex:1;min-width:220px;font:14px var(--ui);padding:10px 13px;border:1px solid var(--rule);border-radius:9px;background:var(--page)}
#clsearch:focus{outline:2px solid color-mix(in srgb,var(--brand) 45%,white)}
.legend{display:flex;gap:14px;font-size:12px;color:var(--dim);flex-wrap:wrap}
.lg{display:flex;align-items:center;gap:6px}
.sw{width:11px;height:11px;border-radius:50%}
.dropdown{position:absolute;top:46px;left:0;right:0;max-width:430px;background:var(--card);border:1px solid var(--rule);border-radius:10px;box-shadow:0 14px 34px rgba(11,47,48,.16);z-index:40;display:none;overflow:hidden}
.dropdown.on{display:block}
.dd{display:flex;justify-content:space-between;gap:10px;padding:9px 13px;font-size:13px;cursor:pointer}
.dd:hover{background:var(--wash)}
.dd .m{color:var(--dim);font-size:11.5px}
svg.cluster{width:100%;height:auto;display:block}
.hubcore{fill:var(--dark)}
.hublbl{fill:var(--dim);font:700 11px var(--ui);letter-spacing:1.4px;text-transform:uppercase}
.hubn{fill:#fff;font:600 13px var(--display)}
.edge{stroke:var(--rule);stroke-width:1}
circle.node{cursor:pointer;stroke:#fff;stroke-width:1.4;transition:opacity .15s}
.n-site{fill:var(--brand)}
.n-nosite{fill:var(--warn)}
svg.cluster.searching circle.node{opacity:.14}
svg.cluster.searching circle.node.hit{opacity:1;stroke:var(--ink)}
.nodelbl{fill:var(--body);font:10.5px var(--ui);pointer-events:none}
/* funnel */
.funnel .frow{display:grid;grid-template-columns:190px 1fr 46px;gap:10px;align-items:center;margin-bottom:8px;font-size:13px}
.funnel .track{height:20px;background:var(--wash);border-radius:5px;overflow:hidden}
.funnel .fill{height:100%;background:linear-gradient(to right,var(--brand-2),var(--brand));border-radius:5px}
.emptycard{border:1px dashed var(--rule);border-radius:10px;padding:16px;color:var(--dim);font-size:13.5px;background:var(--page)}
.emptycard b{color:var(--ink)}
pre.gate{background:var(--code);color:var(--code-ink);border-radius:10px;padding:14px 16px;font:12px/1.65 "SF Mono",Menlo,Consolas,monospace;overflow-x:auto;white-space:pre-wrap}
/* drawer */
#scrim{position:fixed;inset:0;background:rgba(7,31,32,.55);z-index:90;display:none}
#scrim.on{display:block}
#drawer{position:fixed;top:0;right:-560px;width:min(540px,94vw);height:100%;z-index:95;background:color-mix(in srgb,var(--darker) 92%,black);color:#dfeceb;transition:right .22s ease;overflow-y:auto;border-left:1px solid rgba(255,255,255,.12);backdrop-filter:blur(6px)}
#drawer.on{right:0}
#drawer .inner{padding:26px}
#drawer h3{font:600 21px/1.2 var(--display);color:#fff;margin:4px 0 2px}
#drawer .close{position:absolute;top:14px;right:14px;background:rgba(255,255,255,.08);border:0;color:#fff;font:700 13px var(--ui);border-radius:8px;padding:8px 11px;cursor:pointer}
#drawer .sec{font:700 10.5px/1 var(--ui);letter-spacing:1.6px;text-transform:uppercase;color:#8fb5af;margin:22px 0 9px;border-top:1px solid rgba(255,255,255,.1);padding-top:14px}
#drawer table{min-width:0;width:100%;font-size:12.5px}
#drawer td{padding:5px 8px;border-top:1px solid rgba(255,255,255,.08);color:#cfe0dd}
#drawer .big{font:600 40px/1 var(--display);font-variant-numeric:tabular-nums;color:#fff}
#drawer a{color:#8fd8c5}
#drawer ul{margin:6px 0;padding-left:18px;font-size:13px;color:#cfe0dd}
footer{margin:44px 0 30px;color:var(--dim);font-size:12px}
@media (max-width:900px){.grid2{grid-template-columns:1fr}.bars .row{grid-template-columns:120px 1fr 32px}}
`;

/* ---------------- fragments ---------------- */
const favicon = "data:image/svg+xml," + encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#12595a"/><path d="M16 6 L26 26 H21.5 L16 14.5 L10.5 26 H6 Z" fill="#fff"/></svg>`);

const logoSVG = `<svg class="logo" viewBox="0 0 46 46" role="img" aria-label="Apex SEO"><rect width="46" height="46" rx="10" fill="#ffffff" opacity="0.10"/><path d="M23 8 L37 38 H30.6 L23 21.5 L15.4 38 H9 Z" fill="#7fd6c2"/></svg>`;

const chip = (label, state) => {
  const cls = state === "BLOCKED" ? "blocked" : state === "LIVE" ? "live" : "idle";
  return `<span class="chip ${cls}">${esc(label)}: ${esc(state)}</span>`;
};

const bar = (label, val, max) =>
  `<div class="row"><span>${esc(label)}</span><div class="track"><div class="fill" style="width:${max ? Math.round((val / max) * 100) : 0}%"></div></div><span class="val">${val}</span></div>`;

const tableRows = leads.map(l => `
<tr data-key="${esc(l.key)}">
  <td><span class="scoren">${l.score}</span><span class="mut"> /${MAX_SCORE}</span></td>
  <td><span class="pill ${l.tier}">${l.tier}</span></td>
  <td><b>${esc(l.name)}</b>${l.locations.length > 1 ? `<div class="mut">${l.locations.length} locations</div>` : ""}</td>
  <td>${esc(l.niche)}</td>
  <td>${esc(l.market)}</td>
  <td data-v="${l.rating ?? -1}">${l.rating != null ? esc(l.rating.toFixed(1)) : '<span class="mut">none</span>'}</td>
  <td>${l.domain ? `<a href="${esc(l.website)}" target="_blank" rel="noopener" onclick="event.stopPropagation()">${esc(l.domain)}</a>` : '<span class="mut">no site</span>'}</td>
  <td>${l.emails.length ? `<a href="mailto:${esc(l.emails[0].email)}" onclick="event.stopPropagation()">${esc(l.emails[0].email)}</a>${l.emails.length > 1 ? `<div class="mut">+${l.emails.length - 1} more in dossier</div>` : ""}` : '<span class="mut">none found</span>'}</td>
  <td>${l.phone ? `<a href="tel:${esc(l.phone.replace(/[^+\d]/g, ""))}" onclick="event.stopPropagation()">${esc(l.phone)}</a>` : '<span class="mut">no phone</span>'}</td>
  <td><span class="mut">${esc(l.contactStatus)}</span></td>
  <td><button class="btn" data-open="${esc(l.key)}">Dossier</button></td>
</tr>`).join("");

const rubricRows = [
  ["Has a website", CFG.weights.has_website.points, CFG.weights.has_website.why],
  ["Has a phone number", CFG.weights.has_phone.points, CFG.weights.has_phone.why],
  ["Multiple locations, one domain", CFG.weights.multi_location.points, CFG.weights.multi_location.why],
  ...CFG.weights.rating_band.bands.map(b => ["Rating " + b.label.split(":")[0], b.points, b.label.split(": ")[1] || ""]),
  ...CFG.weights.rank_band.bands.map(b => ["Keyword " + b.label.split(":")[0], b.points, (b.label.split(": ")[1] || "") + (rankActive ? " (active)" : " (inactive until data/leads/rank-data.csv exists)")]),
].map(([a, b, c]) => `<tr><td>${esc(a)}</td><td>+${b}</td><td>${esc(c)}</td></tr>`).join("");

const unmeasuredRows = CFG.unmeasured_signals.map(u =>
  `<tr><td>${esc(u.signal)}</td><td>0 (inactive)</td><td>Activates when: ${esc(u.activates_when)}</td></tr>`).join("");

const clusterSVG = `
<svg class="cluster" id="clustersvg" viewBox="0 0 1000 520" preserveAspectRatio="xMidYMid meet">
  ${clusterNodes.map(n => { const hub = hubs.find(h => h.niche === n.niche); return `<line class="edge" x1="${hub.cx}" y1="${hub.cy}" x2="${n.x}" y2="${n.y}"/>`; }).join("")}
  ${hubs.map(h => `<g><circle class="hubcore" cx="${h.cx}" cy="${h.cy}" r="34"/><text class="hubn" x="${h.cx}" y="${h.cy + 4}" text-anchor="middle">${esc(String(leads.filter(l => l.niche === h.niche).length))}</text><text class="hublbl" x="${h.cx}" y="${h.cy - 46}" text-anchor="middle">${esc(h.niche)}</text></g>`).join("")}
  ${clusterNodes.map(n => `<circle class="node ${n.cls}" data-key="${esc(n.key)}" cx="${n.x}" cy="${n.y}" r="${n.r}"><title>${esc(n.name)}</title></circle>`).join("")}
</svg>`;

const funnelStages = [
  ["Discovered", kpi.total], ["Contactable by phone", kpi.phoneContactable],
  ["Email verified", kpi.emailVerified], ["Drafted", 0], ["Human approved", 0], ["Sent", 0], ["Replied", 0],
];

const dataBlob = JSON.stringify({
  leads: leads.map(l => ({ key: l.key, name: l.name, niche: l.niche, market: l.market, rating: l.rating, phone: l.phone, website: l.website, domain: l.domain, locations: l.locations, score: l.score, tier: l.tier, parts: l.scoreParts, contactStatus: l.contactStatus, emails: l.emails, ranks: l.ranks })),
  unmeasured: CFG.unmeasured_signals, max: MAX_SCORE, rankActive,
  consoleLines,
}).replace(/</g, "\\u003c");

/* ---------------- page ---------------- */
const html = `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Apex SEO Command Center</title>
<link rel="icon" href="${favicon}">
<style>${css}</style>
</head><body>

<header class="site"><div class="wrap">
  <div class="row">${logoSVG}<div>
    <h1>Apex SEO Command Center</h1>
    <p class="tagline">Outbound lead engine for local SEO: what the agent found, what is blocked, who to touch today.</p>
  </div></div>
  <div class="goalbar"><div class="lbl"><span>Qualified-lead goal</span><span>${kpi.hot + kpi.qualified} of ${goal} (${goalPct}%)</span></div>
  <div class="track"><div class="fill" style="width:${goalPct}%"></div></div></div>
</div></header>

<nav class="sub"><div class="wrap">
  <a href="#today">Today</a><a href="#readiness">Readiness</a><a href="#kpis">KPIs</a><a href="#pipeline">Pipeline</a>
  <a href="#opps">Opportunities</a><a href="#console">Console</a><a href="#cluster">Memory Cluster</a><a href="#outbound">Outbound</a>
</div></nav>

<main class="wrap">

<section id="today">
  <div class="cockpit">
    <div class="head"><h2>Today</h2><div class="chips">${chip("DISCOVERY", agents.discovery)}${chip("OUTREACH", agents.outreach)}</div></div>
    <div class="cards">
      <div class="ccard good"><div class="n">${lastRun ? lastRun.results : 0}</div><div class="cap">New opportunities, last run</div><div class="do">${lastRun ? esc(lastRun.date + ": " + lastRun.niche + ". Review the ranked table below.") : "No runs recorded yet."}</div></div>
      <div class="ccard warn"><div class="n">0</div><div class="cap">Awaiting approval</div><div class="do">Drafting has not started: the send gate is blocked.</div></div>
      <div class="ccard info"><div class="n">0</div><div class="cap">Replies waiting</div><div class="do">No inbox is connected, so replies cannot be tracked yet.</div></div>
      <div class="ccard blocked"><div class="n">${blockers.filter(b => b.sev !== "info").length}</div><div class="cap">Blocked items</div><div class="do">Open Command Readiness for the exact unblock steps.</div></div>
      <div class="ccard info"><div class="n">none</div><div class="cap">Next scheduled run</div><div class="do">Discovery is manual today. Schedule one to automate mornings.</div></div>
      <div class="ccard good"><div class="n">${kpi.hot}</div><div class="cap">Hot accounts to touch</div><div class="do">Highest scores first: call the phone numbers in the table.</div></div>
    </div>
  </div>
</section>

<section id="readiness">
  <p class="eyebrow">Command readiness</p>
  <div class="grid2">
    <div class="panel"><h3>System state</h3>
      ${sources.length ? sources.map(s => `<div class="srccard"><span><code>${esc("data/leads/" + s.file)}</code> ${esc(s.niche)}</span><b>${s.rows} rows</b></div>`).join("") : `<div class="emptycard"><b>No lead CSVs found.</b> Run a discovery query and save results into data/leads/.</div>`}
      <div class="srccard"><span><code>data/leads/discovery-runs.json</code> run manifest</span><b>${runs.length} runs</b></div>
      <div class="srccard"><span><code>data/leads/verified-emails.csv</code> verified contacts</span><b>${kpi.emailVerified} rows</b></div>
      <div class="srccard"><span><code>data/leads/rank-data.csv</code> keyword ranks</span><b>${rankActive ? rankRows.length + " rows" : "missing"}</b></div>
    </div>
    <div class="panel"><h3>Next actions</h3>
      ${blockers.map(b => `<div class="blocker ${b.sev}"><div class="bn">${esc(b.name)}</div><div class="bm">${esc(b.missing)}</div><div class="bu">Unblock: <code>${esc(b.unblock)}</code></div></div>`).join("")}
    </div>
  </div>
</section>

<section id="kpis">
  <p class="eyebrow">Overview</p>
  <div class="kpis">
    <div class="kpi"><div class="n">${kpi.total}</div><div class="cap">Unique businesses</div></div>
    <div class="kpi"><div class="n">${kpi.hot}</div><div class="cap">Hot</div></div>
    <div class="kpi"><div class="n">${kpi.qualified}</div><div class="cap">Qualified</div></div>
    <div class="kpi"><div class="n">${kpi.markets}</div><div class="cap">Markets covered</div></div>
    <div class="kpi"><div class="n">${kpi.niches}</div><div class="cap">Niches covered</div></div>
    <div class="kpi"><div class="n">${kpi.avgScore}</div><div class="cap">Avg opportunity score</div></div>
    <div class="kpi empty"><div class="n">Review counts are not captured in the discovery CSVs yet, so total reviews reached has no source.</div><div class="cap">Reviews reached</div></div>
  </div>
</section>

<section id="pipeline">
  <p class="eyebrow">Pipeline breakdown</p>
  <div class="grid2">
    <div class="panel bars"><h3>By niche and market</h3>
      ${byNiche.map(([k, v]) => bar(k, v, kpi.total)).join("")}
      <div style="height:10px"></div>
      ${byMarket.map(([k, v]) => bar(k, v, kpi.total)).join("")}
    </div>
    <div class="panel bars"><h3>By score bucket</h3>
      ${byBucket.map(([k, v]) => bar(k, v, kpi.total)).join("")}
      <div class="feed"><h3 style="font-size:13px">Discovery activity</h3>
      ${runs.length ? runs.slice().reverse().map(r => `<div class="fr"><span class="ft">${esc(r.date)}</span><span>${esc(r.query)}: <b>${r.results} results</b> from ${esc(r.source)}</span></div>`).join("") : `<div class="emptycard">No completed runs recorded.</div>`}
      </div>
    </div>
  </div>
</section>

<section id="opps">
  <p class="eyebrow">Ranked opportunities</p>
  ${leads.length ? `
  <div class="tablewrap"><div class="tscroll"><table id="oppstable">
    <thead><tr>
      <th data-type="num">Score<span class="dir"></span></th><th data-type="text">Tier<span class="dir"></span></th>
      <th data-type="text">Business<span class="dir"></span></th><th data-type="text">Niche<span class="dir"></span></th>
      <th data-type="text">Market<span class="dir"></span></th><th data-type="num">Rating<span class="dir"></span></th>
      <th data-type="text">Domain<span class="dir"></span></th><th data-type="text">Email<span class="dir"></span></th><th data-type="text">Phone<span class="dir"></span></th>
      <th data-type="text">Status<span class="dir"></span></th><th>Actions</th>
    </tr></thead>
    <tbody>${tableRows}</tbody>
  </table></div></div>` : `<div class="emptycard"><b>Zero opportunities.</b> No CSVs exist in data/leads/. Run a Maps discovery, save the CSV there, then regenerate with node dashboard.mjs.</div>`}
  <details class="rubric"><summary>Scoring rubric (auditable, tiers: HOT at ${CFG.tiers.HOT}+, QUALIFIED at ${CFG.tiers.QUALIFIED}+, WATCH below ${CFG.tiers.QUALIFIED}; max ${MAX_SCORE})</summary>
    <table><thead><tr><th>Signal</th><th>Points</th><th>Basis</th></tr></thead>
    <tbody>${rubricRows}${unmeasuredRows}</tbody></table>
  </details>
</section>

<section id="console">
  <p class="eyebrow">Live operations</p>
  <div class="console">
    <div class="bar"><span class="dot dot1"></span><span class="dot dot2"></span><span class="dot dot3"></span>
      <span class="title">agent://discovery / live console</span>
      <span class="stat paused">${runs.length ? "PAUSED" : "NEVER RUN"}</span></div>
    <div class="body" id="consolebody"></div>
  </div>
</section>

<section id="cluster">
  <p class="eyebrow">Agent memory cluster</p>
  <div class="clusterpanel">
    <div class="searchrow">
      <input id="clsearch" type="search" placeholder="Search name, market, niche, or domain" autocomplete="off">
      <div class="legend">
        <span class="lg"><span class="sw" style="background:var(--brand)"></span>Has website (${kpi.withSite})</span>
        <span class="lg"><span class="sw" style="background:var(--warn)"></span>No website (${kpi.total - kpi.withSite})</span>
        <span class="lg">Node size = opportunity score</span>
      </div>
      <div class="dropdown" id="dropdown"></div>
    </div>
    ${leads.length ? clusterSVG : `<div class="emptycard"><b>No businesses to map.</b> The cluster populates from data/leads/ CSVs.</div>`}
  </div>
</section>

<section id="outbound">
  <p class="eyebrow">Outbound</p>
  <div class="gatehead ${preflight.blocked ? "blocked" : "open"}">
    SEND GATE: ${preflight.blocked ? "BLOCKED. Nothing sends until every preflight check passes and a human approves each draft." : "OPEN"}
  </div>
  <div class="grid2">
    <div class="panel funnel"><h3>Pipeline funnel</h3>
      ${funnelStages.map(([k, v]) => `<div class="frow"><span>${esc(k)}</span><div class="track"><div class="fill" style="width:${kpi.total ? Math.round((v / kpi.total) * 100) : 0}%"></div></div><span class="val" style="font-variant-numeric:tabular-nums;text-align:right;font-weight:600">${v}</span></div>`).join("")}
    </div>
    <div class="panel"><h3>Draft queue</h3>
      <div class="emptycard"><b>No drafts exist.</b> Drafting is intentionally held: there are ${kpi.emailVerified} verified recipient addresses and the send gate is failing. Fix the blockers in Command Readiness first.</div>
      <h3 style="margin-top:16px">Preflight output (verbatim)</h3>
      <pre class="gate">${esc(preflight.output.trim())}</pre>
    </div>
  </div>
</section>

<footer class="wrap">Generated ${esc(new Date().toISOString())} by dashboard.mjs. Regenerate: <code>node dashboard.mjs</code>. Data window: ${sources.length} CSV file(s), ${runs.length} recorded run(s). Auto-refresh every 45s, paused while the dossier is open or a search is active.</footer>
</main>

<div id="scrim"></div>
<aside id="drawer" aria-hidden="true"><div class="inner" id="drawerinner"></div></aside>

<script>
var DATA = ${dataBlob};
var byKey = {}; DATA.leads.forEach(function(l){ byKey[l.key] = l; });

/* ---- drawer ---- */
var scrim = document.getElementById("scrim"), drawer = document.getElementById("drawer"), dinner = document.getElementById("drawerinner");
function escH(s){ return String(s==null?"":s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;"); }
function openDrawer(key){
  var l = byKey[key]; if(!l) return;
  var h = '<button class="close" id="dclose">Close</button>';
  h += '<div class="sec" style="border:0;padding-top:0;margin-top:0">' + escH(l.niche) + ' \\u00B7 ' + escH(l.market) + '</div>';
  h += '<h3>' + escH(l.name) + '</h3>';
  h += '<span class="pill ' + escH(l.tier) + '">' + escH(l.tier) + '</span>';
  h += '<div class="big" style="margin-top:14px">' + l.score + '<span style="font-size:16px;color:#8fb5af"> / ' + DATA.max + '</span></div>';
  h += '<div class="sec">Score math</div><table>';
  l.parts.forEach(function(p){ h += '<tr><td>' + escH(p.label) + '</td><td style="text-align:right;font-variant-numeric:tabular-nums">+' + p.pts + ' / ' + p.max + '</td><td>' + escH(p.note) + '</td></tr>'; });
  h += '<tr><td><b style="color:#fff">Total</b></td><td style="text-align:right"><b style="color:#fff">' + l.score + '</b></td><td></td></tr></table>';
  h += '<div class="sec">Contact</div><table>';
  h += '<tr><td>Phone</td><td>' + (l.phone ? '<a href="tel:' + escH(l.phone.replace(/[^+\\d]/g,"")) + '">' + escH(l.phone) + '</a>' : 'none on file') + '</td></tr>';
  h += '<tr><td>Website</td><td>' + (l.website ? '<a href="' + escH(l.website) + '" target="_blank" rel="noopener">' + escH(l.domain) + '</a>' : 'none on file') + '</td></tr>';
  h += '<tr><td>Email</td><td>' + (l.emails && l.emails.length
    ? l.emails.map(function(e){ return escH(e.email) + '<br><span style="color:#8fb5af;font-size:11px">' + escH(e.confidence) + ' confidence: ' + escH(e.source) + '</span>'; }).join('<br>')
    : 'No published address found. Pattern guesses are never used.') + '</td></tr>';
  h += '<tr><td>Status</td><td>' + escH(l.contactStatus) + '</td></tr></table>';
  h += '<div class="sec">Locations (' + l.locations.length + ')</div><ul>';
  l.locations.forEach(function(x){ h += '<li>' + escH(x.address) + ', ' + escH(x.city) + ', ' + escH(x.state) + ' ' + escH(x.zip) + '</li>'; });
  h += '</ul>';
  h += '<div class="sec">Keyword positions</div>';
  if (DATA.rankActive && l.ranks && l.ranks.length) {
    h += '<table><tr><td><b style="color:#fff">Keyword</b></td><td style="text-align:right"><b style="color:#fff">Position</b></td></tr>';
    l.ranks.slice().sort(function(a,b){ return a.position - b.position; }).forEach(function(r){ h += '<tr><td>' + escH(r.keyword) + '</td><td style="text-align:right;font-variant-numeric:tabular-nums">' + r.position + '</td></tr>'; });
    h += '</table>';
  } else if (DATA.rankActive) {
    h += '<p style="font-size:13px;color:#cfe0dd">Rank data is connected, but no tracked keywords exist for this domain yet.</p>';
  } else {
    h += '<p style="font-size:13px;color:#cfe0dd">No rank data source connected yet. Add data/leads/rank-data.csv to populate this and activate rank scoring.</p>';
  }
  h += '<div class="sec">SEO signals awaiting a source</div><ul>';
  DATA.unmeasured.forEach(function(u){ h += '<li>' + escH(u.signal) + '</li>'; });
  h += '</ul>';
  h += '<div class="sec">Outreach history</div><p style="font-size:13px;color:#cfe0dd">None. The send gate is blocked and no drafts exist for this account.</p>';
  h += '<div class="sec">Drafted email</div><p style="font-size:13px;color:#cfe0dd">No draft exists.</p>';
  dinner.innerHTML = h;
  drawer.classList.add("on"); scrim.classList.add("on"); drawer.setAttribute("aria-hidden","false");
  document.getElementById("dclose").addEventListener("click", closeDrawer);
}
function closeDrawer(){ drawer.classList.remove("on"); scrim.classList.remove("on"); drawer.setAttribute("aria-hidden","true"); }
scrim.addEventListener("click", closeDrawer);
document.addEventListener("keydown", function(e){ if(e.key === "Escape") closeDrawer(); });
document.querySelectorAll("#oppstable tbody tr").forEach(function(tr){ tr.addEventListener("click", function(){ openDrawer(tr.dataset.key); }); });
document.querySelectorAll("[data-open]").forEach(function(b){ b.addEventListener("click", function(e){ e.stopPropagation(); openDrawer(b.dataset.open); }); });
document.querySelectorAll("circle.node").forEach(function(c){ c.addEventListener("click", function(){ openDrawer(c.dataset.key); }); });

/* ---- sorting ---- */
var table = document.getElementById("oppstable");
if (table) {
  var ths = table.querySelectorAll("thead th");
  ths.forEach(function(th, idx){
    if (!th.dataset.type) return;
    th.addEventListener("click", function(){
      var dir = th.dataset.dir === "asc" ? "desc" : "asc";
      ths.forEach(function(t){ t.dataset.dir = ""; var d = t.querySelector(".dir"); if(d) d.textContent = ""; });
      th.dataset.dir = dir; th.querySelector(".dir").textContent = dir === "asc" ? "\\u25B2" : "\\u25BC";
      var tbody = table.querySelector("tbody");
      var rows = Array.prototype.slice.call(tbody.querySelectorAll("tr"));
      rows.sort(function(a, b){
        var ca = a.children[idx], cb = b.children[idx];
        var va = ca.dataset.v !== undefined ? parseFloat(ca.dataset.v) : ca.textContent.trim();
        var vb = cb.dataset.v !== undefined ? parseFloat(cb.dataset.v) : cb.textContent.trim();
        if (th.dataset.type === "num") { va = parseFloat(String(va).replace(/[^\\d.\\-]/g,"")) || 0; vb = parseFloat(String(vb).replace(/[^\\d.\\-]/g,"")) || 0; return dir === "asc" ? va - vb : vb - va; }
        return dir === "asc" ? String(va).localeCompare(String(vb)) : String(vb).localeCompare(String(va));
      });
      rows.forEach(function(r){ tbody.appendChild(r); });
    });
  });
}

/* ---- search: table + cluster + dropdown ---- */
var search = document.getElementById("clsearch"), dropdown = document.getElementById("dropdown"), svg = document.getElementById("clustersvg");
function runSearch(){
  var q = search.value.trim().toLowerCase();
  var hits = [];
  DATA.leads.forEach(function(l){
    var hay = (l.name + " " + l.market + " " + l.niche + " " + l.domain).toLowerCase();
    if (q && hay.indexOf(q) !== -1) hits.push(l);
  });
  if (svg) {
    svg.classList.toggle("searching", Boolean(q));
    svg.querySelectorAll("circle.node").forEach(function(c){
      c.classList.toggle("hit", Boolean(q) && hits.some(function(h){ return h.key === c.dataset.key; }));
    });
  }
  if (table) {
    table.querySelectorAll("tbody tr").forEach(function(tr){
      tr.style.display = (!q || hits.some(function(h){ return h.key === tr.dataset.key; })) ? "" : "none";
    });
  }
  if (q && hits.length) {
    dropdown.innerHTML = hits.slice(0, 8).map(function(h){
      return '<div class="dd" data-key="' + escH(h.key) + '"><span>' + escH(h.name) + '</span><span class="m">' + escH(h.niche) + ' \\u00B7 score ' + h.score + '</span></div>';
    }).join("");
    dropdown.classList.add("on");
    dropdown.querySelectorAll(".dd").forEach(function(d){ d.addEventListener("click", function(){ openDrawer(d.dataset.key); dropdown.classList.remove("on"); }); });
  } else {
    dropdown.classList.remove("on");
    dropdown.innerHTML = "";
  }
}
if (search) search.addEventListener("input", runSearch);

/* ---- console typing (real log lines) ---- */
var cbody = document.getElementById("consolebody");
(function type(){
  var lines = DATA.consoleLines, i = 0;
  var caret = document.createElement("span"); caret.className = "caret";
  function next(){
    if (i >= lines.length) { cbody.appendChild(caret); return; }
    var L = lines[i++];
    var div = document.createElement("div"); div.className = "cl " + L.t; div.textContent = L.text;
    cbody.appendChild(div);
    setTimeout(next, L.t === "cmd" ? 420 : 170);
  }
  next();
})();

/* ---- guarded auto-refresh ---- */
window.__alive = true;
function maybeRefresh(){
  if (drawer.classList.contains("on")) return false;
  if (search && search.value.trim() !== "") return false;
  location.reload();
  return true;
}
window.maybeRefresh = maybeRefresh;
setInterval(maybeRefresh, 45000);
</script>
</body></html>`;

writeFileSync(OUT, html);
console.log(`wrote ${OUT} (${(html.length / 1024).toFixed(1)} KB)`);
console.log(`leads: ${kpi.total} unique (from ${sources.reduce((a, s) => a + s.rows, 0)} rows) | HOT ${kpi.hot} / QUALIFIED ${kpi.qualified} / WATCH ${kpi.watch} | avg ${kpi.avgScore}`);
console.log(`send gate: ${preflight.blocked ? "BLOCKED" : "OPEN"} (${preflightFails} failing checks)`);
