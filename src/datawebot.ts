// Datawebot client and the page-record helpers the rules read.
// Every call takes the key it should use. Locally that is the visitor's own key (sent by the page) or the server key from
// DATAWEBOT_API_KEY or ~/.datawebot/preadcheck.key. With HOSTED=1 the server key is never read: only the visitor's key.
// A key is sent only in the Authorization header to api.datawebot.com and is never printed, saved or sent to the page.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { hosted } from "./config.ts";
import { type Json, isDict, lenOf, pyStr, sleep, split, strip, truthy } from "./py.ts";

export type { Json };

export const API = "https://api.datawebot.com/v1/requests";
const ACCOUNT = "https://api.datawebot.com/v1/account";
export const KEY_FILE = join(homedir(), ".datawebot", "preadcheck.key");

export class DWError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DWError";
  }
}

/** The server's own key, for local use only. Always "" with HOSTED=1: the env var and key file are not even read. */
export function serverKey(): string {
  if (hosted()) return "";
  let k = strip(process.env.DATAWEBOT_API_KEY ?? "");
  if (!k && existsSync(KEY_FILE)) k = strip(readFileSync(KEY_FILE, "utf8"));
  return k;
}

export const hasServerKey = () => Boolean(serverKey());

/** A visitor's key, as typed in the page. Datawebot keys start with dwb_. */
export const KEY_RE = /^dwb_[A-Za-z0-9_\-]{8,200}$/;

/** A short, one-way id for a key: for per-key limits and caches, so the key itself is never kept as a map key. */
export const keyId = (key: string) => createHash("sha256").update(key).digest("hex").slice(0, 16);

/** Removes a key from text that may be shown or logged (an error message, say), just in case it was echoed back. */
export function scrub(text: string, key: string | null | undefined): string {
  return key ? text.split(key).join("dwb_…") : text;
}

/** Datawebot's error code from a DWError message, e.g. insufficient_credits, or "other". */
export const codeOf = (msg: string) => /Datawebot (?:\d{3}|failed:) ([a-z_]+)/.exec(msg)?.[1] ?? "other";

/** err.get(name, "") as Python printed it */
const field = (o: Json, name: string) => (isDict(o) && name in o ? pyStr(o[name]) : "");

async function http(method: string, url: string, key: string, body?: unknown): Promise<Json> {
  if (!key) throw new DWError("No Datawebot key for this request.");
  const res = await fetch(url, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: {
      Authorization: `Bearer ${key}`, "Content-Type": "application/json",
      Accept: "application/json", "User-Agent": "pre-ad-check-prototype/0.1",
    },
    signal: AbortSignal.timeout(90_000),
  });
  const text = await res.text();
  if (!res.ok) {
    let err: Json = {};
    try {
      const j = JSON.parse(text);
      err = isDict(j) && isDict(j.error) ? j.error : {};
    } catch {}
    throw new DWError(scrub(strip(`Datawebot ${res.status} ${field(err, "code")}: ${field(err, "message")}`), key));
  }
  return JSON.parse(text);
}

/** Credits left on the key's account. Free. The page can't ask itself: the API refuses other sites' browser preflights. */
export async function creditsLeft(key: string): Promise<number | null> {
  const c = (await http("GET", ACCOUNT, key)).credits;
  return typeof c === "number" ? c : null;
}

/** POST a request and poll until it is done. Returns the answer JSON. */
export async function dw(body: Json, key: string, timeout = 150): Promise<Json> {
  let ans = await http("POST", API, key, body);
  const t0 = Date.now();
  while (ans?.status === "working") {
    if ((Date.now() - t0) / 1000 > timeout) throw new DWError("Datawebot took too long; try again.");
    await sleep(1000 * Math.max(2, Math.min(10, ans.check_after_seconds || 3)));
    ans = await http("GET", `${API}/${ans.request_id}`, key);
  }
  if (ans?.status === "failed") {
    const err = ans.error || {};
    throw new DWError(scrub(`Datawebot failed: ${field(err, "code")} ${field(err, "message")}`, key));
  }
  return ans;
}

// ---------------------------------------------------------------- page records
export function asinOf(url: string | null | undefined): string | null {
  const m = /\/(?:dp|gp\/product)\/([A-Z0-9]{10})/.exec(url || "");
  return m ? m[1]! : null;
}

/** A count from a number or text such as "1,234 ratings". */
export function num(v: unknown): number | null {
  if (typeof v === "number" && Number.isInteger(v)) return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  const d = (truthy(v) ? pyStr(v) : "").replace(/[^\d]/g, "");
  return d ? Number.parseInt(d, 10) : null;
}

/** A rating from a number or text such as "4.5 out of 5". */
export function dec(v: unknown): number | null {
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  const m = /\d+(\.\d+)?/.exec(truthy(v) ? pyStr(v) : "");
  return m ? Number(m[0]) : null;
}

export type Product = {
  asin: string | null; title: string; bullets: string[]; images: number | null; videos: number | null;
  aplus: number | null; story: number | null; overview: Json[]; summary: string; rating: number | null;
  reviews: number | null; availability: string; prime: boolean; fba: boolean; price: Json; image_url: Json; bsr: Json;
  [extra: string]: Json;
};

/** Accepts a raw Datawebot product record or a saved summary record. */
export function normProduct(p: Json): Product {
  const imgs = (k: string) => (isDict(p[k]) ? lenOf(p[k].images || []) : 0);
  const or = (...vs: Json[]) => vs.find(truthy) ?? vs[vs.length - 1];
  return {
    asin: p.asin ?? null,
    title: p.title || "",
    bullets: p.bullets || [],
    images: "images_count" in p ? p.images_count : lenOf(p.image_urls || []),
    videos: "videos_count" in p ? p.videos_count : lenOf(p.videos || []),
    aplus: "aplus_images" in p ? p.aplus_images : imgs("from_the_manufacturer"),
    story: "brand_story_images" in p ? p.brand_story_images : imgs("from_the_brand"),
    overview: or(p.product_overview, []),
    summary: p.review_summary || "",
    rating: dec(p.rating),
    reviews: num(p.review_count),
    availability: p.availability || "",
    prime: truthy(p.prime),
    fba: truthy(p.fulfilled_by_amazon),
    price: p.price ?? null,
    image_url: p.image_url ?? null,
    bsr: or(p.best_sellers_rank, p.bsr, []),
  };
}

const TWO = new Set(["la", "the", "amazon", "paula's", "youth", "good", "honest", "beauty", "round", "glow", "make", "9x"]);
export function brandFromTitle(t: string | null | undefined): string {
  const w = split((t || "").replaceAll(" - ", " "));
  if (!w.length) return "no brand";
  return TWO.has(w[0]!.toLowerCase()) && w.length > 1 ? w.slice(0, 2).join(" ") : w[0]!;
}

export const STOP = new Set(`a an and the for with of to in on by from your you all any this that is are be as or at it its
new pack count ct oz fl ml g kg lb lbs inch inches set size day daily ounce ounces fluid pump bottle`.split(/\s+/));

export function words(t: unknown): Set<string> {
  const s = (truthy(t) ? String(t) : "").toLowerCase()
    .replace(/free (of|from) fragrances?/g, "fragrance-free").replaceAll("fragrance free", "fragrance-free");
  return new Set(Array.from(s.matchAll(/[a-z][a-z\-]{2,}/g), (m) => m[0].replace(/^-+|-+$/g, "")));
}
