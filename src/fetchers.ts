// Where the reads come from: Datawebot live, or saved Datawebot answers (no credits).
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DWError, type Json, dw, keyId } from "./datawebot.ts";
import { ROOT } from "./paths.ts";
import { capitalize, sleep, strip, swapcase, title, toInt, truthy } from "./py.ts";
import { TOP, slug } from "./rules.ts";

export type Meta = Record<string, Json>;
export type Read<T> = [T, Meta];
export type OnStep = (msg: string | null, o?: { phase?: number; done?: number; total?: number }) => void;

export interface Fetcher {
  mode: "live" | "saved";
  label?: string;
  raw?: Record<string, Json>;
  product(asin: string): Promise<Read<Json>>;
  search(kw: string, fresh?: number): Promise<Read<Json[]>>;
}

/** Product pages read at once. A free Datawebot account may run 5 Jobs at a time; one is left for the account's other work. */
export const PARALLEL_READS = 4;
/** Waits between tries when the account's Job limit refuses a read. Nothing ran and nothing is charged. */
export const BUSY = { waitMs: 5000, tries: 12 };
const busy = (ex: unknown) => ex instanceof DWError && /\b(job_limit|wallet_busy)\b/.test(ex.message);

/** Waits for a free Job slot when the account is at its limit, so a refused read is never dropped from the comparison. */
async function whenFree<T>(fn: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (ex) {
      if (!busy(ex) || i >= BUSY.tries) throw ex;
      await sleep(BUSY.waitMs);
    }
  }
}

/** Datawebot answers 'source_unavailable' now and then (nothing charged); try once more. */
export async function retry<T>(read: () => Promise<T>): Promise<T> {
  const fn = () => whenFree(read);
  try {
    return await fn();
  } catch (ex) {
    if (!(ex instanceof DWError) || (!ex.message.includes("unavailable") && !ex.message.includes("too long"))) throw ex;
    await sleep(8000);
    return fn();
  }
}

// (key id, asin) -> (answer, time read): "Suggest keywords" and the run share one product read.
// Per key, so one visitor never gets a read another visitor paid for.
const PCACHE = new Map<string, [Json, number]>();
const CACHE_SECONDS = 600;

/** Datawebot product read with this key, reused for 10 minutes. Returns [answer, fresh]. */
export async function readProduct(asin: string, key: string): Promise<[Json, boolean]> {
  const ck = `${keyId(key)}:${asin}`;
  const now = Date.now();
  const hit = PCACHE.get(ck);
  if (hit && (now - hit[1]) / 1000 < CACHE_SECONDS) return [hit[0], false];
  const ans = await dw({ capability: "product", url: `https://www.amazon.com/dp/${asin}`, format: "raw", max_credits: 1 }, key);
  if (!truthy(ans.raw)) throw new DWError("The product page came back empty.");
  for (const [k, v] of PCACHE) if ((now - v[1]) / 1000 >= CACHE_SECONDS) PCACHE.delete(k);
  PCACHE.set(ck, [ans, now]);
  return [ans, true];
}

/** The same search in another letter case, for re-read n (0 = as typed). */
export function queryVariant(kw: string, n: number): string {
  if (!n) return kw;
  const forms: string[] = [];
  for (const f of [kw.toLowerCase(), capitalize(kw), title(kw), kw.toUpperCase(), swapcase(kw)])
    if (f !== kw && !forms.includes(f)) forms.push(f);
  return forms.length ? forms[(n - 1) % forms.length]! : kw;
}

export class LiveFetcher implements Fetcher {
  mode = "live" as const;
  raw: Record<string, Json> = {};
  readonly #key: string;   // private field: not enumerable, so it can't end up in JSON or logs of this object

  constructor(key: string) {
    this.#key = key;
  }

  async product(asin: string): Promise<Read<Json>> {
    const [ans, fresh] = await readProduct(asin, this.#key);
    this.raw[`product_${asin}`] = ans;
    const meta: Meta = { ...(ans.meta || {}) };
    if (!fresh) meta.credits_used = 0;   // already paid when it was first read
    return [ans.raw[0], meta];
  }

  async search(kw: string, fresh = 0): Promise<Read<Json[]>> {
    // Datawebot gives back the same read for the same query asked again within a few minutes, whatever max_credits is
    // (checked 3 Dec 2026). A re-read changes only the letter case, which Amazon's search ignores, to get a new read.
    const ans = await dw({ capability: "search", query: queryVariant(kw, fresh), site: "amazon.com", country: "US", format: "raw", max_credits: 5 }, this.#key);
    this.raw[`search_${slug(kw)}` + (fresh ? `_reread${fresh}` : "")] = ans;
    const meta: Meta = { ...(ans.meta || {}) };
    meta.request_id = ans.request_id ?? null;
    return [ans.raw || [], meta];
  }
}

/** Replays saved Datawebot answers, so the app works without credits (demo fallback, tests). */
export class SavedFetcher implements Fetcher {
  mode = "saved" as const;
  label: string;
  private searches: Record<string, Read<Json[]>>;
  private products: Record<string, Read<Json>>;

  constructor(label: string, searches: Record<string, Read<Json[]>>, products: Record<string, Read<Json>>) {
    this.label = label;
    this.searches = searches;
    this.products = products;
  }

  async product(asin: string) {
    if (!(asin in this.products)) throw new DWError(`${asin} is not in the saved data.`);
    return this.products[asin]!;
  }

  async search(kw: string) {
    const k = strip(kw.toLowerCase());
    if (!(k in this.searches)) throw new DWError(`“${kw}” is not in the saved data.`);
    return this.searches[k]!;
  }
}

export class UnknownSaved extends Error {}

const readJson = (f: string): Json => JSON.parse(readFileSync(f, "utf8"));
/** Files in a folder matching a pattern; none if the folder is missing. Dot files are skipped, as a glob does. */
export function list(dir: string, re: RegExp): string[] {
  try {
    return readdirSync(dir).filter((f) => !f.startsWith(".") && re.test(f));
  } catch {
    return [];
  }
}

/** Saved reads that ship with the repo: 'hydromate' (2 Dec 2026) and 'cetaphil' (28 Nov to 1 Dec 2026). */
export function savedSet(name: string): [SavedFetcher, string, string[]] {
  const D = join(ROOT, "data");
  if (name === "hydromate") {
    const S = join(D, "sample-hydromate", "2026-12-02T16-22");
    const searches: Record<string, Read<Json[]>> = {}, products: Record<string, Read<Json>> = {};
    for (const f of list(S, /^search_.*\.json$/)) {
      const j = readJson(join(S, f));
      searches[f.slice(7, -5).replaceAll("-", " ")] = [j.raw || [], j.meta || {}];
    }
    for (const f of list(S, /^product_.*\.json$/)) {
      if (f.slice(0, -5).endsWith("_reread")) continue;
      const j = readJson(join(S, f));
      if (truthy(j.raw)) products[f.slice(8, -5)] = [j.raw[0], j.meta || {}];
    }
    return [new SavedFetcher("HydroMATE · saved 2 Dec 2026", searches, products), "B0B6KQMXHS", ["electrolyte powder packets", "hydromate", "liquid iv"]];
  }
  if (name === "cetaphil") {
    const me = readJson(join(D, "amazon-us_product_B099N3NM61_2026-11-30.json"))[0];
    const gw = readJson(join(D, "amazon-us_gentle-face-wash_2026-12-01_mcp-raw.json"));
    const c = readJson(join(D, "amazon-us_cetaphil_2026-11-28.json"));
    const w = readJson(join(D, "amazon-us_winners_gentle-face-wash_2026-12-01.json"));
    const products: Record<string, Read<Json>> = { B099N3NM61: [me, { as_of: "2026-11-30T00:00:00Z", credits_used: 1 }] };
    for (const p of w.products) products[p.asin] = [p, { credits_used: 1 }];
    const searches: Record<string, Read<Json[]>> = {
      "gentle face wash": [gw.rows, { as_of: gw.meta.as_of, credits_used: 5 }],
      cetaphil: [c, { as_of: "2026-11-28T00:00:00Z", credits_used: 5 }],
    };
    return [new SavedFetcher("Cetaphil · saved 28 Nov to 1 Dec 2026", searches, products), "B099N3NM61", ["gentle face wash", "cetaphil"]];
  }
  throw new UnknownSaved(name);
}

// ---------------------------------------------------------------- re-reads
const REREADS = 2;   // extra reads of one search, at most (5 credits each)

function freeOf(rows: Json[], asin: string): number | null {
  const f = rows.filter((r) => r.asin === asin && !truthy(r.sponsored) && truthy(r.organic_position)).map((r) => toInt(r.organic_position));
  return f.length ? Math.min(...f) : null;
}

/** One search read, plus a re-read only where the overnight test (122 reads, 3 Dec 2026) showed one read can mislead:
 * 1. No sponsored rows at all while this product shows up free. The whole ad block was missing in 25 of 122 reads and
 *    came back on the next read, so read again (up to 2 times) before choosing SKIP over TEST; use the first read that has ads.
 * 2. This product free only below the top 10. A single free #25 never showed up again in 3 re-reads,
 *    so a low free slot counts only if a second read shows it too.
 * Returns [rows, metas, notes, freeOnce]: freeOnce is the low free slot that was not confirmed, else null. */
export async function confirmSearch(fetcher: Fetcher, kw: string, asin: string, onStep: OnStep = () => {}):
  Promise<[Json[], Meta[], string[], number | null]> {
  let [rows, meta] = await retry(() => fetcher.search(kw));
  const metas = [meta], notes: string[] = [], reads = [rows];
  if (fetcher.mode !== "live") return [rows, metas, notes, null];
  const hasAds = (rs: Json[]) => rs.some((r) => truthy(r.sponsored));

  const again = async (why: string) => {
    onStep(`“${kw}”: ${why}; reading the search again to make sure`, { phase: 1 });
    let [r, m] = await retry(() => fetcher.search(kw, reads.length));
    if (m.request_id && metas.some((x) => x.request_id === m.request_id)) m = { ...m, credits_used: 0 };   // Datawebot handed back a read we already have; it isn't charged again
    metas.push(m);
    reads.push(r);
    return r;
  };
  // rule 1: an empty ad block. Ads only change the action where this product is already free (TEST or SKIP),
  // so elsewhere we say so instead of paying for a re-read.
  if (!hasAds(rows) && freeOf(rows, asin) === null)
    notes.push("This read came back with no ads (about 1 in 5 reads do). Not re-read: the action here doesn’t depend on ads.");
  else if (!hasAds(rows)) {
    while (reads.length <= REREADS) {
      const r = await again("no ads on page 1");
      if (hasAds(r)) {
        rows = r;
        break;
      }
    }
    const n = reads.length - 1;
    const first = n === 1 ? "read 1" : `reads 1–${n}`;
    notes.push(hasAds(rows) ? `Read ${n + 1} times: no ads in ${first}, ads in read ${n + 1}.` : `No ads in ${n + 1} reads, so no one is paying here right now.`);
  }
  // rule 2: a low free slot seen once
  let freeOnce: number | null = null;
  const f = freeOf(rows, asin);
  if (f !== null && f > TOP) {
    const others = reads.filter((r) => r !== rows);
    const conf = others.length ? others[others.length - 1]! : reads.length <= REREADS ? await again(`you show up free only at #${f}`) : null;
    if (conf !== null && freeOf(conf, asin) !== null) notes.push(`Free #${f} confirmed by a second read.`);
    else if (conf !== null) {
      freeOnce = f;
      notes.push(`Free #${f} showed up in one read but not the next, so it isn’t counted as free.`);
    }
  }
  return [rows, metas, notes, freeOnce];
}
