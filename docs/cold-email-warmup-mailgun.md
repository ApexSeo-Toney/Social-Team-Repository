# Cold Email Warmup on Mailgun — working plan

Status: **Steps 1-3 and 5 are blocked on values only you have.** Everything that
does not depend on those values is filled in below and ready to work through.

Nothing in this plan sends email. There is no send capability in this repo.

---

## 0. Setup values I still need

| Value | Status |
|---|---|
| Main site domain | **NEEDED** |
| Sending domains | Decided together in Step 1, after I know the main domain |
| Mailgun plan / dedicated IP | **NEEDED** (see Step 5 for the decision rule) |
| Volume goal per day, within 6 weeks | **NEEDED** |
| Who you are targeting | **NEEDED** |
| Budget ceiling per month | **NEEDED** |
| The offer | **NEEDED** — this file says "website-building service", but the
lead engine in this repo is Apex SEO local SEO. Copy differs completely. |

---

## Three conflicts to resolve before Step 1

**1. This plan and your personal-Gmail plan cannot both run.**
You asked to send 10/day from your personal email starting now. This file says
never send cold mail from your main identity, and Step 4 gates the first cold
email behind a 4-6 week ramp. Those are opposite instructions. Pick one:

- *This file's way:* buy lookalike domains, warm 4-6 weeks, first cold email in
  roughly mid-to-late September. Safest. Slowest.
- *Personal Gmail, 10/day, manual:* starts today, no warmup needed at that
  volume because it is genuinely manual sending, not bulk. Risk lands on the
  account you use for everything.
- *Both, sequenced:* start manual 10/day from Gmail today for pipeline, and warm
  the Mailgun domains in parallel for scale in six weeks. This is what I would
  do, and the two do not interfere.

**2. The file contradicts itself on open rate.**
Step 5 says turn off open tracking. Step 4 asks for an open-rate gate. With
tracking off you cannot measure open rate at all. Resolution used below: gates
are **reply rate + Google Postmaster Tools spam rate**, which are the numbers
that actually predict deliverability anyway. Keep tracking off.

**3. Mailgun is a transactional ESP, not a cold-outbound tool.**
It will work. But at 100/day, real mailboxes driven by a sequencer generally
inbox better than an ESP, because ESP IP ranges are widely filtered for cold.
Flagging once; the plan below assumes Mailgun as you specified.

---

## Step 1 — Domain strategy

### Why the main domain stays out, in plain words

Every domain carries a reputation score with Google and Microsoft. Cold email
generates complaints even when done well. Complaints drive that score down. If
the score on your main domain goes down, the mail that goes down with it is your
client mail, your invoices, your password resets. You cannot separate them later.
A burned lookalike domain costs 12 dollars to replace. A burned main domain costs
you the business.

### Picking 2-3 lookalike domains

Rules that keep a name from reading as spammy:

- Same brand root, different TLD or a natural suffix. `getbrand.com`,
  `brandhq.com`, `trybrand.com`, `brand.co`.
- Avoid hyphens, numbers, and unusual TLDs. `.xyz`, `.info`, `.top` are filtered
  hard before a human ever sees them.
- `.com` first. `.co` and `.io` are acceptable. Nothing else.
- Must be pronounceable out loud without spelling it.

### Registrar steps

1. Buy at Cloudflare Registrar (at cost, no upsells) or Namecheap.
2. Set nameservers to Cloudflare. Free plan is fine and you need the DNS panel.
3. Add a 301 redirect from each sending domain to your main site. In Cloudflare:
   Rules → Redirect Rules → `*yourdomain.com/*` → 301 → `https://mainsite.com/$2`.
   The redirect matters because a recipient who pastes the domain into a browser
   must land on a real business, not a parked page.
4. Wait for the redirect to resolve before Step 2.

**Cost:** roughly 12-15 dollars per domain per year. Three domains, about 40
dollars per year total.

**GATE: do not proceed to Step 2 until each domain resolves and 301s to your
main site.** Test by opening each in a private browser window.

---

## Step 2 — DNS and authentication

Add each sending domain in Mailgun first: **Sending → Domains → Add New Domain**.
Mailgun then shows you the exact records for that domain. Use Mailgun's values,
not mine, wherever a value is generated.

### The four records, per sending domain

**SPF** — TXT record at the root.
```
Type: TXT
Name: @
Value: v=spf1 include:mailgun.org ~all
```
If the domain already has an SPF record, merge them. Never publish two SPF
records on one domain; that is an automatic fail.

**DKIM** — Mailgun generates this. Find it at
**Sending → Domains → [your domain] → DNS records**. It looks like:
```
Type: TXT
Name: <selector>._domainkey        (Mailgun shows the selector; copy exactly)
Value: k=rsa; p=MIGfMA0GCSqGSIb3DQ...
```
Copy the value verbatim. A single altered character fails it silently.

**DMARC** — start permissive, tighten later.
```
Type: TXT
Name: _dmarc
Value: v=DMARC1; p=none; rua=mailto:dmarc@yoursendingdomain.com; pct=100
```
Start at `p=none`. **Tighten to `p=quarantine` at the start of week 5**, once
the ramp is stable and reports show no failures. Do not tighten earlier; you
will quarantine your own mail while the config is still settling.

**Tracking CNAME** — Mailgun shows this as `email.yourdomain.com → mailgun.org`.
Note: Step 5 turns tracking off for cold outbound, so this record is optional for
cold domains. Add it only if you also send transactional mail from that domain,
which you should not be doing.

### The tests that actually prove it

Run each from your own machine, not from here. Expected output stated.

```bash
# SPF — expect exactly one line containing include:mailgun.org
dig TXT yoursendingdomain.com +short | grep spf1

# DKIM — expect a long string starting k=rsa; p=MIG...
dig TXT <selector>._domainkey.yoursendingdomain.com +short

# DMARC — expect v=DMARC1; p=none; rua=...
dig TXT _dmarc.yoursendingdomain.com +short
```

End-to-end proof, which is the one that counts:

1. Go to **mail-tester.com**, copy the address it gives you.
2. Send one plain-text email to it through Mailgun from that domain.
3. **Expected: 10/10.** Anything under 9 means a record is wrong. The report
   names which one.

Second confirmation: send to a Gmail address you own, open it, click the three
dots → **Show original**. Expected literally:
```
SPF:     PASS
DKIM:    PASS
DMARC:   PASS
```

**GATE: all records green in the Mailgun dashboard AND 10/10 on mail-tester
before Step 3.** Not "looks right." Green and 10/10.

---

## Step 3 — Real mailboxes

Warmup with no inbox is theater. Replies must arrive somewhere a human reads.

### Cheapest options that work alongside Mailgun

| Option | Cost per mailbox | Notes |
|---|---|---|
| **Zoho Mail** | ~$1/mo | Cheapest that genuinely works. Good IMAP/SMTP. |
| **Google Workspace** | ~$7.20/mo | Best Gmail deliverability. Worth it if targets are Gmail-heavy. |
| **Microsoft 365** | ~$6/mo | Best if targets are Outlook-heavy business addresses. |

Recommendation: **Zoho for the first two domains** while you prove the ramp,
because at 1 dollar a mailbox a mistake is cheap. Move to Google Workspace only
if inbox placement tests show you landing in Promotions or Spam on Gmail.

### How many mailboxes per 100 emails per day

Safe sustained ceiling is **40 cold emails per mailbox per day**, and that is a
ceiling, not a target. So:

- 100/day → **3 mailboxes** (33/day each, leaves headroom)
- 200/day → **5-6 mailboxes**
- Never exceed 50/day/mailbox regardless of how good the numbers look.

Spread across your 2-3 domains, not stacked on one.

### Connecting a mailbox to Mailgun SMTP

Mailgun handles outbound; the mailbox handles inbound. Two pieces:

1. **Outbound:** in your sequencer or client, set SMTP to
   `smtp.mailgun.org`, port `587`, username `postmaster@yoursendingdomain.com`,
   password = the SMTP password from **Sending → Domains → [domain] → SMTP
   credentials**.
2. **Inbound:** point the domain's MX records at Zoho (or Workspace) so replies
   land in the real mailbox. Mailgun does not need to receive.

Critical: the `From:` address on your sends must be the same mailbox that
receives. A reply that bounces is worse than no reply.

**Cost:** 3 mailboxes on Zoho, about 3 dollars a month.

---

## Step 4 — The warmup ramp

This is the step that decides whether any of the rest matters.

### Week-by-week volume, per mailbox

Warmup traffic means mailbox-to-mailbox conversation, not prospects. Cold
prospects start only where marked.

| Week | Warmup/day/mailbox | Cold prospects/day/mailbox | Notes |
|---|---|---|---|
| 1 | 5 → 10 | **0** | Pure warmup. Domain is brand new; Google is watching. |
| 2 | 15 → 20 | **0** | Still zero cold. This is the week people cheat and lose the domain. |
| 3 | 25 → 30 | **5** | First real cold email. Hand-picked, best-fit prospects only. |
| 4 | 30 | **10 → 15** | Watch reply rate closely. |
| 5 | 30 | **20 → 25** | Tighten DMARC to `p=quarantine` at the start of this week. |
| 6 | 25 | **30 → 40** | Full volume. Keep warmup running permanently at ~25/day. |

Never stop warmup traffic. It is not a phase, it is the floor that holds
reputation up once cold volume starts generating complaints.

At 3 mailboxes, week 6 lands you at roughly **90-120 cold emails per day**.

### Warmup networks that work over Mailgun/SMTP

| Tool | Rough price | Notes |
|---|---|---|
| **Instantly** | ~$37/mo | Unlimited warmup included with sending seats. Large network. |
| **Smartlead** | ~$39/mo | Unlimited mailboxes on warmup. Strong SMTP/IMAP support. |
| **Mailreach** | ~$25/mailbox/mo | Warmup only, no sequencer. Cleanest reporting. |

**My recommendation: Smartlead.** Reason: unlimited mailbox warmup at a flat
price, so adding mailboxes in week 4 does not change your bill, and it doubles
as the sequencer so you are not paying for two tools. Instantly is equally good
and the choice between them is preference, not quality.

Honest caveat: warmup networks are less powerful than vendors claim. Google has
gotten better at spotting synthetic reply loops. They help. They do not rescue
bad copy or a bad list.

**Cost:** about 40 dollars a month.

### The numbers you must hit before increasing volume

Because tracking is off (Step 5), these are the real gates:

- **Reply rate ≥ 3%** on cold sends. Under 1% means the copy or the list is
  wrong, and more volume just burns the domain faster.
- **Bounce rate < 2%.** Over 3%, stop and clean the list.
- **Spam complaint rate < 0.1%** in Google Postmaster Tools.
- **Domain reputation "Medium" or "High"** in Postmaster Tools.

All four must hold for a full week before you move to the next row of the table.

### Stop signals, and the recovery move for each

| Signal | What it means | Recovery |
|---|---|---|
| Bounce rate > 5% | List is dirty | Stop sending. Run the list through a verifier (NeverBounce, ZeroBounce). Resume at 50% volume. |
| Spam complaints > 0.3% | Google's danger line | Stop immediately. Two-week pause. Rewrite copy and re-check targeting before resuming at week-2 volume. |
| Postmaster reputation drops to "Low" or "Bad" | Domain is being filtered | Pause cold entirely 2-4 weeks. Keep warmup running. Resume at 20% of prior volume. |
| Blocklist hit (Spamhaus, Barracuda, SURBL) | Serious | Stop. File delisting requests. 30-day pause. If it recurs, retire the domain. |
| Reply rate collapses toward zero while volume is flat | You are in spam folders and cannot see it | Run an inbox placement test. If Spam, pause and drop to week-2 volume. |

### First cold email date

Week 3, day 1 of the ramp. Concretely: **if you buy domains and set DNS this
week, week 3 begins roughly 14 days after the first warmup email sends** — so
first cold send lands in early September, and full volume in late September.

**GATE: no cold email before week 3 of the table above. None.**

---

## Step 5 — Mailgun configuration

### Dedicated IP or shared

The decision rule: a dedicated IP needs **sustained volume of roughly 50,000
emails per month** to build and hold its own reputation. Below that, the IP never
accumulates enough signal and you land worse than on a well-maintained shared
pool.

At 100/day you are at about **3,000 per month**. That is 6% of what a dedicated
IP needs.

**Verdict: shared IP.** Revisit only above about 1,500 sends per day.

A dedicated IP on Mailgun runs about 59 dollars a month, so this also saves you
roughly 700 dollars a year.

### Turn off open and click tracking

In Mailgun: **Sending → Domains → [domain] → Settings → Tracking.** Set open
tracking **off** and click tracking **off**.

Why: both work by rewriting your links to route through a Mailgun tracking
domain, and by embedding a 1-pixel image. Spam filters treat redirect-wrapped
links and tracking pixels as strong spam signals, especially from a young domain.
A cold email with a wrapped link is materially more likely to be filtered than
the identical email with a plain link. You give up open-rate data. That data was
unreliable anyway since Apple Mail Privacy Protection started auto-opening
everything.

### Suppression lists

Mailgun maintains bounces, unsubscribes, and complaints per domain automatically.
Two rules:

1. Never remove an address from suppression to "try again." That is how
   complaint rates spiral.
2. Export suppressions weekly and merge them into your own list source, so a
   second tool cannot re-add someone Mailgun already suppressed.

### Bounce and complaint webhooks

**Sending → Webhooks.** Add endpoints for at minimum: `permanent_fail`,
`complained`, `unsubscribed`. Route them somewhere you actually see. A complaint
you do not notice for a week is the difference between a pause and a dead domain.

### Keep transactional mail separate

Transactional mail (invoices, receipts, password resets) must live on a
**different domain and a different Mailgun sending domain** from cold outbound.
If cold burns the reputation, transactional must be untouched. This is the whole
reason Step 1 exists; do not undo it here.

---

## Step 6 — Copy rules

Non-negotiable for a young domain:

1. **Plain text only.** No HTML template, no formatting, no signature image.
2. **No images at all**, including a logo in the signature.
3. **No tracking links.** No link shorteners ever; they are near-automatic spam.
4. **At most one link**, and only if genuinely needed. Zero is better in week 3.
5. **One soft CTA.** A question, not a demand. "Worth a look?" beats "Book a call."
6. **Under 120 words.** Long cold emails do not get read and do not get replies.
7. **No spam-trigger phrasing:** free, guarantee, act now, limited time, ALL CAPS,
   multiple exclamation marks.
8. **Real personalization in line one**, drawn from something you actually looked
   up. Merge-tag personalization that reads generic is worse than none.
9. **A real signature:** your name, the business, and a physical mailing address.
   Required by CAN-SPAM in every commercial email.
10. **A plain-language opt-out.** "Reply STOP and I'll leave you alone" satisfies
    the requirement without a tracked unsubscribe link.

### Example cold email

**Blocked.** This file describes a website-building service; the lead engine in
this repo is Apex SEO local SEO. The example email is the one deliverable here
that is worthless if I write it against the wrong offer. Tell me which, and I
will write it to obey all ten rules above.

For reference, working drafts for the Apex SEO offer already exist at
`data/leads/outreach-batch-2026-08-19.md`.

---

## Step 7 — Weekly monitoring

Check every Monday. Fifteen minutes.

| Tool | The number you are looking at | Healthy | Pause everything at |
|---|---|---|---|
| **Google Postmaster Tools** | Spam rate | < 0.1% | **≥ 0.3%** |
| **Google Postmaster Tools** | Domain reputation | High / Medium | **Low or Bad** |
| **Mailgun logs** (Analytics) | Bounce rate | < 2% | **≥ 5%** |
| **Mailgun logs** | Complaint rate | < 0.1% | **≥ 0.3%** |
| **MXToolbox blocklist check** | Listings | 0 | **any listing** |
| **Inbox placement test** (mail-tester or GlockApps) | Placement | Inbox | **Spam or Promotions** |

Set up Postmaster Tools at postmaster.google.com — add each sending domain and
verify with the TXT record it gives you. Do this in Step 2 so data has time to
accumulate before it matters.

### The single number that means stop everything

**Google Postmaster spam rate at or above 0.3%.** That is Google's own published
danger threshold. At that level you are one bad week from the domain being
filtered by default, and no amount of copy tuning outruns it. Stop, pause two
weeks, keep warmup running, and resume at week-2 volume.

---

## Running cost summary

| Item | Monthly |
|---|---|
| 3 domains | ~$3.50 (about $40/yr) |
| Mailgun (shared IP, Basic tier) | ~$15 |
| 3 Zoho mailboxes | ~$3 |
| Smartlead (warmup + sequencer) | ~$39 |
| **Total** | **~$60/month** |

Dedicated IP would add about $59/month and is not justified at your volume.
