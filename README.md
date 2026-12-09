# Amazon Ad Check (Pre-Ad Check)

**Before you pay for Amazon ads, check where you stand.**

Paste one Amazon US product link and up to 3 keywords. For each keyword, Pre-Ad Check reads the live search page and the top free listings through [Datawebot](https://github.com/datawebot), then gives you one action.

It answers two questions per keyword:

1. **Do you already show up for free?** It looks at where the product sits on page 1: a free (organic) slot, an ad, or a free slot likely hidden behind its own ad.
2. **Is your page as strong as the listings that win?** It compares the product page with the keyword's top 10 free listings, one criterion at a time.

| Action | Meaning |
|---|---|
| **GO** | Run ads here |
| **TEST** | Lower the bid, watch sales |
| **SKIP** | No ad needed for now |
| **HOLD** | Improve the page before running ads |
| **FIX** | Improve the page; ads can wait |
| **NOT YET** | Meet Amazon's basics first |

## What you get

- **A · Action plan.** One line per keyword, a merged to-do list, and each keyword's spot on page 1.
- **B · Decision board.** Every keyword placed on two axes: page ready vs weaker, and free vs not free.
- **C · You vs winners.** Per keyword:
  - the fixes, written out
  - an optional AI draft of a title, highlights, A+ modules and photos
  - a criterion-by-criterion table against the top 3 and top 10 free listings
  - a map of every ad and free slot on page 1

## How it decides

Every product goes through the same written rules, in `src/rules.ts`. There is no machine learning, and nothing is tuned to one brand.

**Winners**
- The 10 first free listings on page 1.
- Your own product and brand are left out.

**Gap**
- A gap means at least 6 of the 10 winners have something your page doesn't.
- The checks cover A+ / Brand Story, images, video, reviews and star rating.
- Any gap marks the page as weaker for that keyword.
- Reviews and star rating stay off the to-do list, because they aren't a page fix.

**Floor**
- If the product fails Amazon's basics, every keyword gets **NOT YET**.
- The basics: at least 5 reviews, a rating of 3.5 or higher, at least 4 images, at least 3 bullets, and in stock.

**Your own brand name**
- There's no listing comparison on your own brand name, because the winners there are your own products.
- If the product already shows up for free there, the advice is **TEST** (a small bid cut), never "stop".

**Hidden free slot**
- Amazon shows a listing once per page, so when your ad takes the slot, your free slot isn't shown.
- If free positions in the top 10 are missing while you run an ad, the product is likely free behind that ad.

**Re-reads**
- A search can come back without its ad block. When that happens and the product shows up for free, the page is read again, up to 2 times, before choosing **SKIP** over **TEST**.
- A free position below #10 is counted only if a second read confirms it.

## Run it locally

You need [Bun](https://bun.sh) 1.4.5 or newer. The same server also runs on Node.js 26.14 (the current LTS) or newer.

1. Install the packages:
   ```bash
   bun install
   ```
2. Give it your Datawebot API key, using **one** of these:
   - an environment variable:
     ```bash
     export DATAWEBOT_API_KEY=...
     ```
   - a key file outside the repo, readable only by you:
     ```bash
     mkdir -p ~/.datawebot && pbpaste > ~/.datawebot/preadcheck.key && chmod 600 ~/.datawebot/preadcheck.key
     ```
3. Start the local server:
   ```bash
   bun start
   ```
   It uses port 8766. For another port, run `bun src/server.ts 8770`. On Node.js, run `npm install` once, then `node src/node.ts 8766`.
4. Open <http://localhost:8766/>, paste a product link or ASIN, add 1 to 3 keywords, and click **Run check**.

The server listens on `127.0.0.1` only. Each key is sent only in the `Authorization` header to its own service: the Datawebot key to `api.datawebot.com`, the optional OpenRouter key to `openrouter.ai`. Keys are never printed, never written into results, and never sent to the page. `.gitignore` blocks `.env` and `*.key` files.

**Credits.** A check costs:
- 1 credit for your product page,
- 5 per keyword search,
- up to 10 more per non-brand keyword (the winners' pages).

Failed reads are free. The 3-keyword HydroMATE check in the demo used 34 credits and took about 5 minutes.

**Saved runs.** Each live check saves its Datawebot reads to `data/runs-mvp/`. The page's **Last live check** button replays the latest one for free. Your own runs are git-ignored; only the sample data below is in the repo.

## Sample data (no key, no credits)

The repo ships real Datawebot reads, so you can open full results before you have any key. Start the server and open the page as above, then click one of the buttons under the form:

| Button | Product | Keywords | Read on |
|---|---|---|---|
| **HydroMATE · 2 Dec** | HydroMATE Electrolytes (B0B6KQMXHS) | electrolyte powder packets, hydromate, liquid iv | 2 Dec 2026 |
| **Cetaphil · 1 Dec** | Cetaphil Gentle Face Wash (B099N3NM61) | gentle face wash, cetaphil | 28 Nov – 1 Dec 2026 |
| **Last live check · 3 Dec, 13:36 WIB** | HydroMATE Electrolytes (B0B6KQMXHS) | electrolyte powder packets, hydromate, liquid iv | 3 Dec 2026, the check shown in the demo video, with its AI draft |

Each one runs today's rules on the saved reads, so it costs nothing and never calls Datawebot or OpenRouter. Account details such as the credit balance were removed from the files. Your first live check replaces the third button with your own latest check.

| Path | What it holds |
|---|---|
| `data/sample-hydromate/` | Product page, 3 searches and the winners' pages |
| `data/amazon-us_*.json` | Cetaphil product page, 2 searches and the winners' pages |
| `data/runs-mvp/B0B6KQMXHS/20261203T063601_live/` | One full live check: every read plus `result.json` |

## AI draft (optional, bring your own OpenRouter key)

With your own [OpenRouter](https://openrouter.ai) key, each check also writes a draft fix for every keyword that has a listing comparison (all keywords except your own brand name). The draft has:
- a new title,
- item highlights,
- 3 A+ module ideas,
- 3 photo ideas.

The rules still decide the action. The model only writes the draft, from the facts the check found. It may reuse only claims already on your page, and the title always keeps your product's official name.

1. Give it your OpenRouter key, using **one** of these:
   ```bash
   export OPENROUTER_API_KEY=...
   ```
   ```bash
   mkdir -p ~/.openrouter && pbpaste > ~/.openrouter/preadcheck.key && chmod 600 ~/.openrouter/preadcheck.key
   ```
2. Run a live check as usual. The draft shows under each keyword in view C.

**Quality settings.**
- Default model: `anthropic/claude-opus-5.5` at `high` reasoning effort.
- The answer must follow a strict JSON schema. Requests go only to providers that support that schema (`require_parameters`).
- To change them:
  - `OPENROUTER_MODEL` takes any OpenRouter model id, for example `anthropic/claude-fable-5.2` for the strongest model, at about twice the price.
  - `OPENROUTER_EFFORT` takes `low`, `medium`, `high`, `xhigh` or `max`.

**Without a key**, the check runs as normal and leaves the draft out. Drafts are billed to your OpenRouter account. To turn them off even with a key:
```bash
PREADCHECK_AI=0 bun start
```

## Files

| Path | What it is |
|---|---|
| `src/app.ts` | [Hono](https://hono.dev) app: serves the page, the saved checks and live checks |
| `src/server.ts` | Starts the app on Bun (`bun start`) |
| `src/node.ts` | Starts the same app on Node.js |
| `src/check.ts` | One check: fetch, rules, result; the last live check replay |
| `src/rules.ts` | The written rules, the decision and the words on the page |
| `src/fetchers.ts` | Live and saved Datawebot reads, and the re-read rules |
| `src/datawebot.ts` | Datawebot API client and key loading |
| `src/suggest.ts` | Keyword ideas from Amazon's public search box |
| `src/ai.ts` | The optional OpenRouter AI draft |
| `src/render.ts` | HTML for views A, B, C |
| `src/py.ts` | Number and date formatting, kept identical to the first (Python) version |
| `public/index.html` | The app page: form, progress, results |
| `public/mvp.css` | Styles |
| `test/` | `bun test`: the saved checks still render exactly as the Python version did |

## Limits

- Amazon US only, read from a US delivery address. Results can change with the time of day and the address.
- One read per page. In an overnight test (122 reads of 3 searches, 2–3 Dec 2026) the action for each keyword stayed the same in every read, while winners in slots 6–10 changed from read to read.
- "Sold in past month" figures come from Amazon's public badges. They are not search volume.
- This is a hackathon MVP. It isn't a hosted service.
