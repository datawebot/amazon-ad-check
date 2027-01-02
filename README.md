# Amazon Ad Check

**Before you pay for Amazon ads, check where you stand.**

Paste one Amazon US product link and up to 3 keywords. For each keyword, Amazon Ad Check reads the live search page and the top free listings through [Datawebot](https://github.com/datawebot), then gives you one action.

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

## Hosted version

**<https://amazonadcheck.datawebot.dev>**

- **Demo, free.** Without a key, the page opens the example checks: real saved Datawebot reads, run through today's rules at 0 credits. Each example says so at the top.
- **Sign in with your email, live results.** On amazonadcheck.datawebot.dev, **Continue with email** signs you in with Datawebot (OAuth with PKCE) and runs checks on your own credits. The key it gets lasts a day and stays in the browser tab, like a pasted one. The sign-in itself lasts 30 days: the server keeps Datawebot's refresh token in an `HttpOnly` cookie for `/api/auth` only (the page's scripts never see it) and swaps it for a fresh key on the next visit (`src/history.ts`). **Sign out** forgets it. Copies on another address use a pasted key.
- **Your reports.** Every live check run with your own key or sign-in is saved to your Datawebot account (`/v1/app-reports`), listed under **Your reports**, and can be reopened free or deleted. Datawebot keeps a report 90 days. A sign-in from this app can only see this app's reports. If the save fails, the check still shows.
- **Your own key, live results.** Paste your own Datawebot key (`dwb_...`, get one at [datawebot.com](https://www.datawebot.com)) to check your own product on your own credits.
  - The page sends the key only with your own live requests, in the `Authorization` header, over HTTPS.
  - The server uses it only for that check's calls to `api.datawebot.com`. It never logs it, stores it, or puts it in a result.
  - The page keeps it in this browser tab only (`sessionStorage`) if you leave "Remember" ticked. **Forget key** clears it.
- **No AI draft.** The hosted version never reads an OpenRouter key, so the AI draft is off. Run it locally with your own OpenRouter key to get drafts.
- **Step counts.** The hosted server logs one line per main step (opened, example opened, sign-in, check finished or failed, out of credits) with only the campaign tag, credits and time. No email, key, product, keyword or IP is in those lines.
- **Small accounts.** Product pages are read 4 at a time and a read refused by the account's Job limit waits and tries again. If fewer than 60% of a keyword's winner pages can be read, that keyword gets no advice.
- **Limits.** Per visitor IP: 6 live checks or keyword-idea requests per 10 minutes, 240 API calls per minute. At most 4 live checks at once on one server, one per key. Request bodies are capped at 4 KB, links at 500 characters, keywords at 3 of up to 80 characters each.

### `HOSTED=1`

`HOSTED=1` is the public mode. The Docker image sets it.
- The server never reads `DATAWEBOT_API_KEY`, `~/.datawebot/preadcheck.key`, `OPENROUTER_API_KEY` or `~/.openrouter/preadcheck.key`, even when they are set.
- A live request without a visitor key gets `401` and "Add your own Datawebot key".
- Live checks aren't saved to disk, so one visitor's check never shows up as another's "last live check". The **Example live check** button replays the sample run in the repo.
- The per-IP rate limits above are on. Without `HOSTED`, the server behaves as before: one check at a time, no rate limits, and the server key still works.

| Env var | Needed | What it does |
|---|---|---|
| `HOSTED` | set to `1` by the image | Public mode, as above |
| `PORT` | set by Cloud Run (8080) | Port to listen on; when set, the server listens on `0.0.0.0` |
| `HOST` | no | Overrides the listen address |
| `CLIENT_IP_HEADER` | no | Header with the visitor's IP for rate limits, if a proxy sits in front, e.g. `cf-connecting-ip` behind Cloudflare. Default: the last `X-Forwarded-For` entry, which Cloud Run sets. Only set it if that proxy always overwrites the header. |

No secret is needed.

### Run the container

```bash
docker build -t amazon-ad-check .
docker run --rm -p 8080:8080 amazon-ad-check
```

Open <http://localhost:8080/>. The image runs as the non-root `bun` user, listens on port 8080, and holds no key. `.dockerignore` keeps `.env`, `*.key`, `.git`, `node_modules`, tests and your own saved checks out of it.

**Cloud Run notes.** Live checks run in the background while the page polls `/api/mvp/job`, and jobs live in the instance's memory. So:
- use instance-based billing (`--no-cpu-throttling`) so the check keeps CPU between polls,
- keep one instance (`--max-instances=1`) or turn on session affinity (`--session-affinity`), so each poll reaches the instance running its check.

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

The server listens on `127.0.0.1` only, unless `PORT` or `HOSTED=1` is set (then `0.0.0.0`). If there's no server key, the page asks for your own key instead, as in the hosted version. Each key is sent only in the `Authorization` header to its own service: the Datawebot key to `api.datawebot.com`, the optional OpenRouter key to `openrouter.ai`. Keys are never printed, never written into results, and never sent to the page. `.gitignore` blocks `.env` and `*.key` files.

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
| `src/app.ts` | [Hono](https://hono.dev) app: serves the page, the saved checks and live checks; per-request keys and limits |
| `src/config.ts` | `HOSTED` mode, and where the server listens (`PORT`, `HOST`) |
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
| `src/history.ts` | Saved reports in the visitor's Datawebot account, and the 30-day sign-in (refresh token in an HttpOnly cookie) |
| `public/landing.css`, `public/landing.js` | The landing page around the form, and the replay of the saved HydroMATE check in its hero |
| `test/` | `bun test`: the saved checks still render exactly as the Python version did; hosted mode, keys and limits |
| `Dockerfile` | The hosted image (`HOSTED=1`, port 8080, non-root) |

## Limits

- Amazon US only, read from a US delivery address. Results can change with the time of day and the address.
- One read per page. In an overnight test (122 reads of 3 searches, 2–3 Dec 2026) the action for each keyword stayed the same in every read, while winners in slots 6–10 changed from read to read.
- "Sold in past month" figures come from Amazon's public badges. They are not search volume.
- This is a hackathon MVP. The hosted version at <https://amazonadcheck.datawebot.dev> runs on your own Datawebot key, with free example checks for everyone else. It has no accounts and keeps nothing between visits.
