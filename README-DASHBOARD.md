# Apex SEO Command Center

A single-file, self-refreshing HTML dashboard over the outbound lead data in `data/leads/`.
It is generated, never hand-edited.

## Regenerate

```bash
node dashboard.mjs
```

Output: `data/dashboard.html`. View it over HTTP (not `file://`):

```bash
cd data && python3 -m http.server 8123
# open http://localhost:8123/dashboard.html
```

## Data sources (all real, nothing seeded)

| File | What it is |
|---|---|
| `data/leads/*.csv` | Discovery output (Google Maps MCP runs). Columns: Name, Rating, Phone, Website, Address, City, State, Zip |
| `data/leads/discovery-runs.json` | Manifest of completed discovery runs (date, query, source, yield) |
| `data/leads/verified-emails.csv` | Verified recipient addresses only. Does not exist yet: 0 leads have a verified email. Pattern-guessed addresses are never used |
| `data/leads/rank-data.csv` | Keyword positions (domain, keyword, position). Does not exist yet: rank signals carry weight 0 until it does |
| `config/lead-scoring.json` | The scoring rubric, tier cutoffs, and lead goal |
| `config/outreach.json` | Sending domain, CAN-SPAM mailing address, unsubscribe URL. Does not exist yet: the send gate is BLOCKED |

## Scoring rubric (reproducible: same inputs, same score)

Measured signals (active today):

| Signal | Points | Basis |
|---|---|---|
| Has a website | +25 | Prerequisite for an SEO retainer pitch |
| Has a phone number | +15 | Contactable today without email enrichment |
| Multiple locations on one domain | +10 | Budget proxy |
| Rating 3.9 or lower | +30 | Visible reputation gap, strongest opening |
| Rating 4.0 to 4.5 | +20 | Established but improvable |
| Rating 4.6 to 5.0 | +10 | Strong reputation, softer opening |

Max score: 80. Tiers: **HOT** at 60+, **QUALIFIED** at 40+, **WATCH** below 40.

Unmeasured signals (weight 0 until their source exists, listed on the dashboard):
keyword positions page 2 to 5, review volume, Core Web Vitals, on-page audit
(title/meta/schema/sitemap), paid-ads-without-organic-rank. The rubric lives in
`config/lead-scoring.json`; changing weights there changes every score on regeneration.

Dedupe key: normalized domain (host, minus scheme and `www`; shared link hosts like
`linktr.ee` keep their first path segment). Businesses with no website key on
name + address. Multi-location businesses merge into one row with a locations list.

## Send gate (code-enforced)

```bash
node scripts/outreach-preflight.mjs   # exits non-zero while any precondition fails
```

Preconditions: a configured sending domain (never the primary agency domain), a
physical mailing address for the CAN-SPAM footer, a working unsubscribe path, at
least one verified recipient, and a human-approved draft queue. The dashboard
embeds this output verbatim. There is no auto-send path anywhere in this repo.

## Honesty rules baked into the generator

- Renders only fields that exist in the data. Anything missing gets an explicit
  empty state naming the missing input and the command that populates it.
- No demo rows, no fabricated numbers, no stars anywhere (ratings render as text).
- Auto-refresh every 45 seconds, paused while the dossier drawer is open or a
  search is active.
