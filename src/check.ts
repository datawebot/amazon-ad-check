// One check: fetch -> analyse with the written rules -> a JSON result (rendered by render.ts).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { addAiDrafts } from "./ai.ts";
import { DWError, type Json, brandFromTitle, codeOf, dec, normProduct, num } from "./datawebot.ts";
import { type Fetcher, type Meta, type OnStep, PARALLEL_READS, SavedFetcher, confirmSearch, list, retry } from "./fetchers.ts";
import { ROOT, RUNS } from "./paths.ts";
import { WS, nowIsoUtc, round, settleAll, stampUtc, strip, toInt, truthy } from "./py.ts";
import {
  InputError, ORDER, TOP, bought, compare, decide, floorChecks, kindOf, parseTarget, position, richParts, rowBrand, slug, storeBrand,
  summary, titleTips, wordsFor,
} from "./rules.ts";

/** The share of a keyword's winner pages that must be read before a live check gives advice on it. */
const MIN_READ = 0.6;
const REFUSALS = new Set(["insufficient_credits", "unauthorized"]);
const SPACES = new RegExp(`[${WS}]+`, "g");
const WINNER_KEYS = ["asin", "brand", "title", "free", "rating", "reviews", "images", "videos", "aplus", "story", "bought",
  "story_imgs", "story_text", "aplus_imgs", "aplus_text"];

export async function runCheck(target: string, keywords: string[], fetcher: Fetcher, onStep: OnStep = () => {}, save = true): Promise<Json> {
  const t0 = Date.now();
  const asin = parseTarget(target);
  let kws: string[] = [];
  for (let k of keywords) {
    k = strip(k || "").replace(SPACES, " ");
    if (k && !kws.some((x) => x.toLowerCase() === k.toLowerCase())) kws.push(k);
  }
  kws = kws.slice(0, 3);
  if (!kws.length) throw new InputError("Add at least one keyword.");
  let credits = 0;
  const metas: Meta[] = [];
  const got = (meta: Meta) => {
    credits += toInt(meta.credits_used || 0);
    metas.push(meta);
  };

  onStep(`Reading your product page and searching Amazon US for ${kws.length} keyword${kws.length > 1 ? "s" : ""}`, { phase: 1 });
  // the product page and every search start together; a failed product read still waits for the searches, as they are already paid
  const fp = retry(() => fetcher.product(asin));
  const fs = new Map(kws.map((k) => [k, confirmSearch(fetcher, k, asin, onStep)]));
  fp.catch(() => {});
  for (const f of fs.values()) f.catch(() => {});
  let meRaw: Json;
  try {
    const [raw, meta] = await fp;
    meRaw = raw;
    got(meta);
  } catch (err) {
    await Promise.allSettled(fs.values());
    if (err instanceof DWError)
      throw new DWError(`Couldn’t read the product page just now (${err.message}). Nothing is charged for a failed read; try again in a minute.`);
    throw err;
  }
  const searches = new Map<string, Json[]>(), failed: string[] = [], thin: string[] = [], reread: Record<string, Json> = {}, freeOnce: Record<string, number | null> = {};
  // A refusal that will repeat for every read (no credits left, key no longer valid): shown as the reason if nothing could be advised.
  let refused: DWError | null = null;
  const note = (err: DWError) => { if (REFUSALS.has(codeOf(err.message))) refused ??= err; };
  for (const [k, f] of fs) {
    try {
      const [rows, ms, notes, once] = await f;
      for (const meta of ms) got(meta);
      searches.set(k, rows);
      reread[k] = { n: ms.length, notes };
      freeOnce[k] = once;
      onStep(`Searched “${k}”: ${rows.length} results on page 1, ${rows.filter((r) => truthy(r.sponsored)).length} of them ads`, { phase: 1 });
    } catch (err) {
      if (!(err instanceof DWError)) {
        await Promise.allSettled(fs.values());
        throw err;
      }
      failed.push(k);
      note(err);
      onStep(`Couldn’t search “${k}” just now; skipped (${err.message})`, { phase: 1 });
    }
  }
  if (!searches.size && refused) throw refused;
  if (!searches.size) throw new DWError("None of the searches could be read just now. Nothing is charged for a failed read; try again in a minute.");
  const me = normProduct(meRaw);
  me.asin = asin;
  const brand = storeBrand(meRaw);

  // which keywords need a listing comparison, and with whom
  const plan = new Map<string, Json>();
  for (const [k, rows] of searches) {
    const [kind, rival] = kindOf(k, brand, rows);
    const [pos, own] = position(rows, asin, brand);
    if (freeOnce[k]) [pos.free_once, pos.free] = [pos.free, null];
    let winRows: Json[] = [];
    if (kind !== "own") {
      const org = rows.filter((r) => !truthy(r.sponsored) && truthy(r.organic_position) && r.asin !== asin && !own(r))
        .sort((a, b) => toInt(a.organic_position) - toInt(b.organic_position));
      const seen = new Set();
      for (const r of org)
        if (!seen.has(r.asin)) {
          seen.add(r.asin);
          winRows.push(r);
        }
      winRows = winRows.slice(0, TOP);
    }
    plan.set(k, { kind, rival, pos, own, winRows });
  }
  const todo = [...new Set([...plan.values()].flatMap((p) => p.winRows.map((r: Json) => r.asin as string)))].sort();
  const pages: Record<string, Json> = {};
  if (todo.length) {
    onStep(`Reading ${todo.length} winner pages (the top free listings of each non-brand keyword)`, { phase: 2, done: 0, total: todo.length });
    let done = 0;
    const res = await settleAll(todo, PARALLEL_READS, async (a) => {
      try {
        const [raw, meta] = await retry(() => fetcher.product(a));
        got(meta);
        pages[a] = raw;
      } catch (err) {
        if (!(err instanceof DWError)) throw err;
        note(err);
      }
      done += 1;
      onStep(null, { phase: 2, done, total: todo.length });
    });
    const bad = res.find((r) => r.status === "rejected");
    if (bad) throw (bad as PromiseRejectedResult).reason;
    onStep(`Read ${Object.keys(pages).length} of ${todo.length} winner pages`, { phase: 2, done: todo.length, total: todo.length });
  }
  onStep("Comparing your page with the winners and reading your position", { phase: 3 });

  const floor = floorChecks(me);
  const results: Json[] = [];
  for (const k of kws) {
    if (!plan.has(k)) continue;
    const p = plan.get(k)!;
    const rows = searches.get(k)!, pos = p.pos, own = p.own;
    const ws: Json[] = [];
    for (const r of p.winRows) {
      if (!(r.asin in pages)) continue;
      const page = pages[r.asin];
      const w: Json = normProduct(page);
      Object.assign(w, {
        asin: r.asin, brand: truthy(r.brand) ? rowBrand(r) : brandFromTitle(w.title || r.title || ""),
        free: toInt(r.organic_position), bought: bought(page.bought_past_month), ...richParts(page),
      });
      if (!w.title) w.title = r.title || "";
      if (w.rating === null) w.rating = dec(r.rating);
      if (w.reviews === null) w.reviews = num(r.reviews);
      ws.push(w);
    }
    // Too few winner pages is not "no gap": without this, a keyword with 0 to 2 pages read counted as ready for ads.
    if (fetcher.mode === "live" && p.kind !== "own" && p.winRows.length >= 3 && ws.length < Math.ceil(p.winRows.length * MIN_READ)) {
      thin.push(k);
      onStep(`“${k}”: only ${ws.length} of ${p.winRows.length} winner pages could be read, too few for advice`, { phase: 3 });
      continue;
    }
    let cmp: Json = null;
    if (p.kind !== "own" && ws.length >= 3) {
      const [t, thr, gaps] = compare(me, ws);
      const [, , gaps5] = compare(me, ws.slice(0, 5));
      const tips = titleTips(me, ws, thr, brand);
      cmp = { t, thr, gaps, gaps5, tips, n: ws.length, asked: p.winRows.length, missing: fetcher.mode === "live" ? "couldn’t be read" : "aren’t in the saved data" };
    }
    const ready = !(cmp && cmp.gaps.length);
    const brandAds = pos.ads.length > 0 || pos.own_ads.length > 0;
    const act = decide(p.kind, pos, ready, floor.length > 0, brandAds);
    const kwr: Json = {
      id: slug(k), kw: k, kind: p.kind, rival: p.rival, act, ready, pos, cmp, reads: reread[k],
      rows: rows.filter((r) => truthy(r.position)).map((r) => ({
        position: toInt(r.position), free: truthy(r.organic_position) ? toInt(r.organic_position) : null, ad: truthy(r.sponsored),
        asin: r.asin ?? null, brand: rowBrand(r), me: r.asin === asin, own: Boolean(own(r)),
      })),
      winners: ws.map((w) => Object.fromEntries(WINNER_KEYS.map((x) => [x, w[x] ?? null]))),
    };
    Object.assign(kwr, wordsFor(kwr, me, brand, floor));
    results.push(kwr);
  }
  if (!results.length && refused) throw refused;
  if (!results.length)
    throw new DWError(`Too few of the winners’ pages could be read to give advice. The pages that were read used ${credits} credits; try again in a few minutes.`);
  if (fetcher.mode === "live") await addAiDrafts(results, me, brand, onStep);
  const asOfs = metas.map((m) => m.as_of).filter(truthy) as string[];
  const asOf = asOfs.length ? asOfs.reduce((a, b) => (b < a ? b : a)) : null;
  const res: Json = {
    version: 1, mode: fetcher.mode, label: fetcher.label ?? "Live check", asin, brand, url: `https://www.amazon.com/dp/${asin}`,
    product: {
      title: me.title, image_url: meRaw.image_url ?? null, rating: me.rating, reviews: me.reviews, images: me.images, videos: me.videos,
      aplus: me.aplus, story: me.story, bullets: me.bullets.length, availability: me.availability, price: me.price,
      location: (meRaw.delivery_location || {}).text ?? "", bought: bought(meRaw.bought_past_month),
    },
    as_of: asOf, ran_at: nowIsoUtc(), seconds: round((Date.now() - t0) / 1000), credits,
    credits_left: [...metas].reverse().find((m) => m.credits_left !== null && m.credits_left !== undefined)?.credits_left ?? null,
    keywords_failed: failed, keywords_thin: thin, floor, keywords: [...results].sort((a, b) => ORDER.indexOf(a.act) - ORDER.indexOf(b.act)),
  };
  Object.assign(res, summary(res));
  if (save) res.saved_to = saveRun(res, fetcher.raw ?? {});
  return res;
}

function saveRun(res: Json, raw: Record<string, Json>): string {
  const d = join(RUNS, res.asin, `${stampUtc()}_${res.mode}`);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, "result.json"), JSON.stringify(res, null, 1));
  for (const [name, ans] of Object.entries(raw)) writeFileSync(join(d, `${name}.json`), JSON.stringify(ans));
  return relative(ROOT, d);
}

const readJson = (f: string): Json => JSON.parse(readFileSync(f, "utf8"));

/** The latest live check, re-run through today's rules from its saved Datawebot reads (no credits),
 * so the fallback always matches the engine. Falls back to the saved result if the reads can't be replayed. */
export async function lastLive(): Promise<Json | null> {
  const runs = list(RUNS, /.*/).flatMap((a) => list(join(RUNS, a), /_live$/).map((r) => join(RUNS, a, r)))
    .filter((d) => existsSync(join(d, "result.json")))
    .sort((x, y) => {
      const sx = basename(x).split("_")[0]!, sy = basename(y).split("_")[0]!;
      return sx < sy ? 1 : sx > sy ? -1 : 0;
    });
  if (!runs.length) return null;
  const d = runs[0]!;
  const old = readJson(join(d, "result.json"));
  let res: Json;
  try {
    const bySlug = new Map<string, string>((old.keywords as Json[]).map((k) => [slug(k.kw), k.kw]));
    const searches: Record<string, [Json[], Meta]> = {}, products: Record<string, [Json, Meta]> = {};
    for (const [name, kw] of bySlug) {
      // the live check used the first read that had ads (re-read rule 1); replay the same read
      const files = [`search_${name}.json`, ...list(d, new RegExp(`^search_${name}_reread.*\\.json$`)).sort()];
      const reads = files.filter((f) => existsSync(join(d, f))).map((f) => readJson(join(d, f)));
      if (reads.length) {
        const ans = reads.find((a) => (a.raw || []).some((r: Json) => truthy(r.sponsored))) ?? reads[0];
        searches[kw.toLowerCase()] = [ans.raw || [], { ...(ans.meta || {}), credits_used: 0 }];
      }
    }
    for (const f of list(d, /^product_.*\.json$/)) {
      const ans = readJson(join(d, f));
      if (truthy(ans.raw)) products[f.slice("product_".length, -5)] = [ans.raw[0], { ...(ans.meta || {}), credits_used: 0 }];
    }
    res = await runCheck(old.asin, (old.keywords as Json[]).map((k) => k.kw), new SavedFetcher("Last live check", searches, products), undefined, false);
  } catch {
    return old;
  }
  const reads = new Map((old.keywords as Json[]).map((k) => [k.kw, k.reads]));
  const ai = new Map((old.keywords as Json[]).map((k) => [k.kw, k.ai]));
  for (const k of res.keywords) {
    k.reads = reads.get(k.kw) || k.reads;
    if (ai.get(k.kw)) k.ai = ai.get(k.kw);
  }
  for (const x of ["ran_at", "as_of", "seconds", "credits", "credits_left"]) if (x in old) res[x] = old[x];
  Object.assign(res, { mode: "live", label: "Last live check" });
  return res;
}
