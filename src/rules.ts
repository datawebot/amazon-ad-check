// The written rules: no ML. The same rules run for every product; nothing here is tuned to one brand.
import { type Json, type Product, STOP, asinOf, brandFromTitle, words } from "./datawebot.ts";
import { WS, comma, cut, fixed, g, isDict, len, lenOf, parseIso, pyStr, round, split, strip, toInt, truthy } from "./py.ts";

export const TOP = 10;          // free winners compared per keyword
export const GAP_SHARE = 0.6;   // a gap = 60% of the winners have it and you don't

/** A problem with what was typed (shown next to the field). */
export class InputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InputError";
  }
}

// ---------------------------------------------------------------- helpers
export const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "kw";
export const key = (s: string | null | undefined) => (s || "").toLowerCase().replace(/[^a-z0-9]/g, "");

/** Accepts an amazon.com product link or a bare ASIN. Returns the ASIN or throws with a message for the page. */
export function parseTarget(text: unknown): string {
  const t = strip(typeof text === "string" ? text : "");
  if (/^[A-Z0-9]{10}$/.test(t.toUpperCase()) && !/^[0-9]+$/.test(t)) return t.toUpperCase();
  if (/amazon\.(?!com\b)[a-z.]+\//.test(t)) throw new InputError("This MVP reads Amazon US only. Paste an amazon.com product link.");
  const a = asinOf(t);
  if (!a) throw new InputError("Paste an amazon.com product link (…/dp/ASIN) or the 10-character ASIN.");
  return a;
}

const STORE = new RegExp(`^(?:Visit the[${WS}]+)?(.+?)(?:[${WS}]+Store)?$`);
const BRAND_LABEL = new RegExp(`^Brand:[${WS}]*`);
export function storeBrand(raw: Json): string {
  let b = strip(raw.brand || "");
  const m = STORE.exec(b);
  b = m ? strip(m[1]!) : b;
  b = b.replace(BRAND_LABEL, "");
  return b || brandFromTitle(raw.title || "");
}

export const rowBrand = (r: Json): string => strip(r.brand || "") || brandFromTitle(r.title || "");

export function stem(w: string): string {
  const n = len(w), cps = Array.from(w);
  if (n > 4 && w.endsWith("ies")) return cps.slice(0, -3).join("") + "y";
  if (n > 4 && ["ches", "shes", "xes", "sses"].some((x) => w.endsWith(x))) return cps.slice(0, -2).join("");
  if (n > 3 && w.endsWith("s") && !["ss", "us", "is"].some((x) => w.endsWith(x))) return cps.slice(0, -1).join("");
  return w;
}

export const stems = (text: unknown) => new Set(Array.from(words(text), stem));

export function fmtPos(lst: number[]): string {
  const s = [...lst].sort((a, b) => a - b);
  if (s.length > 2 && s[s.length - 1]! - s[0]! === s.length - 1) return `${s[0]}–${s[s.length - 1]}`;
  return s.join(", ");
}

/** Amazon's '30K+ bought in past month' badge as a number (30000), or null. Rounded down by Amazon. */
export function bought(text: unknown): number | null {
  const m = /([\d.,]+)\s*([KkMm]?)\+?\s*bought/.exec(truthy(text) ? String(text) : "");
  if (!m) return null;
  const s = m[1]!.replace(/,/g, "");
  const v = s === "" || s === "." ? Number.NaN : Number(s);
  if (Number.isNaN(v)) return null;
  const mult = ({ k: 1000, m: 1000000 } as Record<string, number>)[m[2]!.toLowerCase()] ?? 1;
  return Math.trunc(v * mult);
}

export const fmtUnits = (v: number | null | undefined) =>
  v === null || v === undefined ? "–" : v >= 1000 ? `${g(v / 1000)}K+` : `${pyStr(v)}+`;

export type Rich = { story_imgs: number; story_text: string; aplus_imgs: number; aplus_text: string };

/** What a page's Brand Story ("From the brand") and A+ ("Product description" modules) hold: image count and text. */
export function richParts(raw: Json): Rich {
  const fb = isDict(raw.from_the_brand) ? raw.from_the_brand : {}, fm = isDict(raw.from_the_manufacturer) ? raw.from_the_manufacturer : {};
  return {
    story_imgs: lenOf(fb.images || []), story_text: cut(String(fb.text || ""), 600),
    aplus_imgs: lenOf(fm.images || []), aplus_text: cut(String(fm.text || ""), 600),
  };
}

const RICH_THEMES: [string, (t: string) => boolean][] = [
  ["links to their collections or store", (t) => t.includes("visit the store") || t.includes("shop ")],
  ["questions and answers (FAQ)", (t) => (t.match(/\?/g) || []).length >= 2],
  ["the brand’s mission or why they exist", (t) => ["mission", "founded", "why ", "we're", "we are", "our story"].some((w) => t.includes(w))],
  ["a comparison with other products", (t) => ["compare", " vs", "versus", "comparison"].some((w) => t.includes(w))],
];

/** How the winners use Brand Story and A+, and what they put in it. Null when no winner page has the parts. */
export function richBreakdown(ws: Json[]) {
  if (!ws.length || !ws.some((w) => "story_imgs" in w)) return null;
  const st = ws.filter((w) => truthy(w.story_imgs));
  const ap = ws.filter((w) => truthy(w.aplus_imgs) || truthy(w.aplus_text));
  const themes: [string, number][] = [];
  for (const [label, test] of RICH_THEMES) {
    const hit = ws.filter((w) => test(((w.story_text || "") + " " + (w.aplus_text || "")).toLowerCase()));
    if (hit.length) themes.push([label, hit.length]);
  }
  const imgs = st.map((w) => w.story_imgs as number).sort((a, b) => a - b);
  return {
    n: ws.length, story: st.length, aplus: ap.length, themes: themes.sort((a, b) => b[1] - a[1]),
    story_imgs: imgs.length ? imgs[Math.floor(imgs.length / 2)]! : 0, examples: st.map((w) => w.brand).slice(0, 3),
  };
}

export const rich = (p: Json) => (p.aplus || 0) + (p.story || 0) > 0;

export const toWib = (iso: unknown) => parseIso(typeof iso === "string" ? iso.replaceAll("Z", "+00:00") : null);

// ---------------------------------------------------------------- rules
export type Act = "notyet" | "hold" | "fix" | "go" | "test" | "skip";
export const ACT: Record<Act, [string, string]> = {
  notyet: ["NOT YET", "Meet Amazon’s basics first"], hold: ["HOLD", "Improve the page before running ads"],
  fix: ["FIX", "Improve the page; ads can wait"], go: ["GO", "Run ads here"], test: ["TEST", "Lower the bid, watch sales"],
  skip: ["SKIP", "No ad needed for now"],
};
export const ORDER: Act[] = ["notyet", "hold", "fix", "go", "test", "skip"];
const KIND: Record<string, string> = { own: "Your brand name", rival: "Rival’s brand name", generic: "Generic search" };
const QUALIFIERS = new Set(["for", "with", "without", "free", "no", "kids", "women", "men", "adults", "unflavored", "bulk"]);

/** Long-tail = a specific search: 4+ words, or a qualifier such as 'for', 'with', 'sugar free'. */
export function isLongtail(term: string): boolean {
  const w = split(term.toLowerCase());
  return w.length >= 4 || w.some((x) => QUALIFIERS.has(x));
}

export type Task = [string, string, string] | [string, string, string, string];

/** Amazon's own basics. Failing any of them = NOT YET on every keyword. A+ is not part of the floor. */
export function floorChecks(me: Product): Task[] {
  const out: Task[] = [];
  if ((me.reviews || 0) < 5)
    out.push(["star", "Get to at least 5 reviews", `You have ${me.reviews || 0}. Amazon’s Vine and ‘Request a Review’ help here`]);
  if (me.rating !== null && me.reviews && me.reviews >= 5 && me.rating < 3.5)
    out.push(["star", "Lift the star rating to 3.5 or more", `You are at ${fixed(me.rating, 1)}. Read the low reviews for the cause first`]);
  if ((me.images || 0) < 4) out.push(["img", "Add images: at least 4", `You have ${me.images || 0}`]);
  if (me.bullets.length < 3) out.push(["text", "Write at least 3 bullet points", `You have ${me.bullets.length}`]);
  const av = (me.availability || "").toLowerCase();
  if (av && (av.includes("unavailable") || av.includes("out of stock"))) out.push(["info", "Get back in stock", `The page says: ${me.availability}`]);
  return out;
}

const freeRank = (r: Json) => toInt(r.organic_position);
const isFree = (r: Json) => !truthy(r.sponsored) && truthy(r.organic_position);

export function kindOf(kw: string, brand: string, rows: Json[]): ["own" | "rival" | "generic", string | null] {
  const k = key(kw), kwWords = new Set(split(kw).map(key)), bk = key(brand);
  if (bk.length >= 3 && (k.includes(bk) || bk.includes(k))) return ["own", null];
  const org = rows.filter((r) => isFree(r) && key(rowBrand(r)) !== bk).sort((a, b) => freeRank(a) - freeRank(b)).slice(0, TOP);
  const counts = new Map<string, [string, number]>();
  for (const r of org) {
    const rb = rowBrand(r), c = counts.get(key(rb)) ?? [rb, 0];
    c[1] += 1;
    counts.set(key(rb), c);
  }
  for (const [rk, [rb, n]] of [...counts].sort((a, b) => b[1][1] - a[1][1])) {
    const first = split(rb).length ? key(split(rb)[0]) : "";
    if (n >= 2 && rk.length >= 4 && (k.includes(rk) || (first.length >= 4 && kwWords.has(first)))) return ["rival", rb];
  }
  return ["generic", null];
}

export type Pos = {
  free: number | null; ads: number[]; hidden_free: number[]; own_free: number[]; own_ads: number[];
  n_free: number; n_ads: number; free_once?: number | null;
};

export function position(rows: Json[], asin: string, brand: string): [Pos, (r: Json) => boolean] {
  const bk = key(brand);
  const own = (r: Json) => key(rowBrand(r)) === bk || (r.title || "").toLowerCase().startsWith(brand.toLowerCase());
  const meFree = rows.filter((r) => r.asin === asin && isFree(r)).map(freeRank);
  const meAds = rows.filter((r) => r.asin === asin && truthy(r.sponsored)).map((r) => toInt(r.position));
  // A listing shows once per page: when it runs as an ad, its free slot isn't shown and the free numbers skip
  // (seen in every ad read of "hydromate", 2-3 Dec 2026). So if this product is an ad and free numbers in the top 10
  // are missing, it likely also ranks free, behind its own ad. Which of the missing numbers is its can't be told from one read.
  const shown = new Set(rows.filter(isFree).map(freeRank));
  const hidden: number[] = [];
  if (meAds.length && !meFree.length) {
    const upto = Math.min(TOP, shown.size ? Math.max(...shown) : 0);
    for (let i = 1; i <= upto; i++) if (!shown.has(i)) hidden.push(i);
  }
  const asc = (a: number, b: number) => a - b;
  return [{
    free: meFree.length ? Math.min(...meFree) : null, ads: meAds.sort(asc), hidden_free: hidden,
    own_free: rows.filter((r) => own(r) && r.asin !== asin && isFree(r)).map(freeRank).sort(asc),
    own_ads: rows.filter((r) => own(r) && r.asin !== asin && truthy(r.sponsored)).map((r) => toInt(r.position)).sort(asc),
    n_free: rows.filter((r) => !truthy(r.sponsored)).length, n_ads: rows.filter((r) => truthy(r.sponsored)).length,
  }, own];
}

export type Gap = "rich" | "images" | "video" | "reviews" | "rating";
const GAPS: Gap[] = ["rich", "images", "video", "reviews", "rating"];

export function compare(me: Json, ws: Json[]): [Record<Gap, number>, number, Gap[]] {
  const thr = Math.ceil(GAP_SHARE * ws.length);
  const cnt = (f: (w: Json) => boolean) => ws.filter(f).length;
  const t: Record<Gap, number> = {
    rich: cnt(rich), images: cnt((w) => (w.images || 0) > (me.images || 0)), video: cnt((w) => (w.videos || 0) > 0),
    reviews: cnt((w) => (w.reviews || 0) > (me.reviews || 0)), rating: cnt((w) => (w.rating || 0) > (me.rating || 0)),
  };
  const have: Partial<Record<Gap, boolean>> = { rich: rich(me), video: (me.videos || 0) > 0 };
  return [t, thr, GAPS.filter((x) => t[x] >= thr && !(have[x] ?? false))];
}

export type Tip = [string, number, string[]];

/** Words most winners put in the title that are true for you (already in your bullets or buyers' praise) but missing from your title. */
export function titleTips(me: Product, ws: Json[], thr: number, brand: string): Tip[] {
  const banned = new Set([...stems(brand), ...ws.flatMap((w) => [...stems(w.brand || brandFromTitle(w.title))]), ...Array.from(STOP, stem)]);
  const mineTitle = stems(me.title);
  const inBullets = stems(me.bullets.join(" ")), inPraise = stems(me.summary);
  const count = new Map<string, number>(), form = new Map<string, string>();
  for (const w of ws) {
    for (const word of words(w.title)) {
      const s = stem(word);
      if (!form.has(s)) form.set(s, word);
    }
    for (const s of stems(w.title)) count.set(s, (count.get(s) ?? 0) + 1);
  }
  const out: Tip[] = [];
  for (const [s, k] of [...count].sort((a, b) => b[1] - a[1])) {
    if (k < thr || banned.has(s) || mineTitle.has(s) || len(s) < 4) continue;
    const where = ([["your bullets", inBullets], ["buyers’ praise", inPraise]] as const).filter(([, src]) => src.has(s)).map(([x]) => x);
    if (where.length) out.push([form.get(s)!, k, where]);
  }
  return out.slice(0, 2);
}

export function decide(kind: string, pos: Pos, ready: boolean, floorFail: boolean, brandAds: boolean): Act {
  if (floorFail) return "notyet";
  const free = pos.free !== null, paying = pos.ads.length > 0;
  if (!free && truthy(pos.hidden_free)) {
    // likely free behind your own ad: never GO. With a weaker page stay on HOLD: on non-brand keywords the guess is often wrong
    // (overnight test: HydroMATE ads on "liquid iv" left gaps, yet it was never free there)
    return kind === "own" || ready ? "test" : "hold";
  }
  if (kind === "own") return free ? (brandAds ? "test" : "skip") : "go";
  if (ready) return free ? (paying ? "test" : "skip") : "go";
  return free ? "fix" : "hold";
}

// ---------------------------------------------------------------- words
export const AMAZON_APLUS_URL = "https://sell.amazon.com/tools/a-content";   // Amazon's public A+ page (checked earlier in research)
export const GAPNAME: Record<Gap, string> = { rich: "A+ or Brand Story", images: "images", video: "video", reviews: "reviews", rating: "star rating" };
const TASK: Record<Gap, [string, string]> = {
  rich: ["layers", "Add A+ content or a Brand Story"], images: ["img", "Add product images"], video: ["play", "Add a product video"],
  reviews: ["star", "Grow reviews"], rating: ["star", "Watch the star rating"],
};
const s_ = (n: number) => (n > 1 ? "s" : "");
const isAre = (n: number) => (n === 1 ? "is" : "are");

/** Headline, position line, to-do list and note for one keyword, from the facts only. */
export function wordsFor(k: Json, me: Product, brand: string, floor: Task[]) {
  const pos: Pos = k.pos, cmp = k.cmp, act: Act = k.act, kind: string = k.kind;
  const o = pos.free;
  // where you stand
  let where: string;
  if (o && pos.ads.length) where = `Free #${o} · also your ad #${fmtPos(pos.ads)}`;
  else if (o) where = `Free #${o} · no ad of this pack`;
  else if (pos.ads.length && truthy(pos.hidden_free)) {
    const h = pos.hidden_free;
    where = `Ad #${fmtPos(pos.ads)} · free #${fmtPos(h)} ${isAre(h.length)} missing from the page: `
      + `${h.length === 1 ? "likely yours" : "yours is likely one of them"}, hidden behind your ad`;
  } else if (pos.ads.length) where = `Ad #${fmtPos(pos.ads)} only · not in the ${pos.n_free} free results`;
  else where = `Not on page 1 · no ad, not in the ${pos.n_free} free results`;
  if (pos.free_once) where += ` (free #${pos.free_once} in one read only)`;
  if (pos.own_ads.length) where += ` · ${brand} also buys ad${s_(pos.own_ads.length)} #${fmtPos(pos.own_ads)} for other packs`;
  else if (pos.own_free.length && kind === "own") where += ` · ${brand} holds ${pos.own_free.length} more free slot${s_(pos.own_free.length)}`;
  // headline
  const payingHere = pos.ads.length > 0 || pos.own_ads.length > 0;
  const hid = pos.hidden_free || [];
  const freeTxt = o ? `free #${o}` : hid.length ? `likely free too, behind your own ad (free #${fmtPos(hid)} ${isAre(hid.length)} missing)` : "";
  // one plain sentence on the situation, one on what to do
  let head: string;
  if (act === "notyet") head = "Your page is below Amazon’s basics. Fix those before running any ads.";
  else if (kind === "own") {
    if (act === "test")
      head = hid.length && !o
        ? "People searching your brand likely already see this pack for free; its free spot is hidden behind your own ad. Lower your brand bid a little and see if sales hold."
        : "People searching your brand already see this pack for free. Lower your brand bid a little and see if sales hold.";
    else if (act === "skip") head = "People searching your brand already see this pack for free, and you run no ad on it. No ad needed for now.";
    else head = "People search your brand, but this pack isn’t in the free results. Run a brand ad so they find it.";
  } else if (act === "go") head = "Your page is as strong as the winners, but you’re not in the free results. Run ads to get in.";
  else if (act === "test")
    head = o ? `You’re already free at #${o} and also paying for an ad. Lower the bid a little and see if sales hold.`
      : "You’re likely already free here, hidden behind your own ad. Lower the bid a little and see if sales hold.";
  else if (act === "skip") head = `You’re already free at #${o} and your page is as strong as the winners. No ad needed for now.`;
  else if (act === "fix")
    head = o ? `You’re free at #${o}, but the winners’ pages are stronger. Improve your page to keep that spot; ads can wait.`
      : "You’re likely free here, but the winners’ pages are stronger. Improve your page first; ads can wait.";
  else if (kind === "rival")
    head = payingHere ? "You pay for ads on a rival’s name, but your page is weaker than theirs. Fix the page before spending more here."
      : "This is a rival’s name and your page is weaker than theirs. Fix the page before running ads here.";
  else
    head = pos.ads.length ? "You only show up here through ads, and your page is weaker than the winners. Fix the page before spending more."
      : "You’re not on page 1, and your page is weaker than the winners. Fix the page before running ads.";
  // to-do: only what the seller can change on the page or in the ad account.
  // Reviews and star rating can't be fixed with a page edit, so they are shown as a reason, not a task.
  let todo: Task[] = [];
  const slow: string[] = [];
  if (act === "notyet") todo = [...floor.map((x) => [...x] as Task), ["bid", "Hold paid ads for now", "Paid clicks would land on a page below Amazon’s basics"]];
  else if (kind === "own") {
    if (act === "test") {
      const more = pos.own_free.length ? `, and ${brand} holds ${pos.own_free.length} more free slot${s_(pos.own_free.length)}` : "";
      todo = [["test", "Lower brand bids a little for 7 days", `This pack is ${freeTxt}${more}`],
        ["eye", "Then run the check again", "If this pack drops out of the top 3 free results, raise the bids back"]];
    } else if (act === "skip") todo = [["eye", "No brand ad needed now", `This pack is free #${o} on your own name`]];
    else todo = [["go", "Run a brand ad for this pack", `Shoppers search ${brand}, but this pack isn’t in the ${pos.n_free} free results`]];
  } else {
    if (cmp) {
      const t = cmp.t, n = cmp.n, ws: Json[] = k.winners;
      for (const gp of cmp.gaps as Gap[]) {
        if (gp === "rich") {
          const rb = richBreakdown(ws);
          const what = rb ? rb.themes.slice(0, 3).map(([lab, c]) => `${lab} (${c})`).join(", ") : "";
          if (rb && rb.story >= rb.aplus)
            todo.push(["layers", `Add a Brand Story (${rb.story} of ${n} winners have one, A+ only ${rb.aplus})`,
              `What they put in it: ${what || "brand images"}. Typical size: about ${rb.story_imgs} images. `
              + "Build it in Seller Central → Advertising → A+ Content Manager (needs Brand Registry).", AMAZON_APLUS_URL]);
          else if (rb)
            todo.push(["layers", `Add A+ content (${rb.aplus} of ${n} winners have it, Brand Story ${rb.story})`,
              `What they put in it: ${what || "product images"}. Build it in Seller Central → Advertising → A+ Content Manager (needs Brand Registry).`, AMAZON_APLUS_URL]);
          else todo.push(["layers", "Add A+ content or a Brand Story", `${t.rich} of ${n} winners have one; your page has neither`, AMAZON_APLUS_URL]);
        } else if (gp === "images")
          todo.push(["img", `Add images (you have ${pyStr(me.images)})`, `${t.images} of ${n} winners have more, up to ${Math.max(...ws.map((w) => w.images || 0))}`]);
        else if (gp === "video") todo.push(["play", "Add a product video", `${t.video} of ${n} winners have one`]);
        else if (gp === "reviews") slow.push(`${t.reviews} of ${n} winners have more reviews than your ${comma(me.reviews || 0)}`);
        else if (gp === "rating") {
          const hi = ws.filter((w) => (w.rating || 0) > (me.rating || 0)).map((w) => w.rating as number);
          slow.push(`${t.rating} of ${n} winners rate higher (${fixed(Math.min(...hi), 1)}–${fixed(Math.max(...hi), 1)} vs your ${fixed(me.rating || 0, 1)})`);
        }
      }
      for (const [word, c, w_] of cmp.tips as Tip[])
        todo.push(["text", `Consider “${word}” in your title`, `${c} of ${n} winners use it, and it is already in ${w_.join(" and ")}`]);
    }
    if (act === "hold") {
      if (kind === "rival") {
        const top = Math.max(0, ...(k.winners as Json[]).map((w) => w.reviews || 0));
        todo.push(["bid", "Hold the bid on this name", `Their top listing has ${comma(top)} reviews; win generic searches first`]);
      } else todo.push(["bid", pos.ads.length ? "Don’t raise the bid yet" : "Don’t start ads here yet", "Paid clicks would land on a page weaker than the winners"]);
    } else if (act === "fix") todo.push(["eye", "Ads can wait here", `You are ${freeTxt}. Improving the page helps you keep that spot`]);
    else if (act === "go") todo.unshift(["go", "Run ads here", "Your page holds up against the winners, and you don’t show up for free"]);
    else if (act === "test") todo.unshift(["test", "Lower the bid a little for 7 days", `You are ${freeTxt}. If sales hold, the ad wasn’t adding much`]);
    else if (act === "skip") todo.unshift(["eye", "No ad needed now", `You show up free at #${o}. Run the check again after changes to confirm`]);
  }
  // note
  const notes: string[] = [];
  if (kind === "own") notes.push("No listing comparison on your own brand name: the winners are your own products.");
  else if (cmp) {
    notes.push(`Compared with ${cmp.n} free winners`
      + (cmp.asked > cmp.n ? ` (${cmp.asked - cmp.n} of the top ${cmp.asked} pages ${cmp.missing ?? "couldn’t be read"})` : "") + ".");
    const same = new Set(cmp.gaps5), all = new Set(cmp.gaps);
    notes.push(same.size === all.size && [...same].every((x) => all.has(x)) ? "Top 5 shows the same gaps."
      : `Against the top 5 only, the gaps would be: ${(cmp.gaps5 as Gap[]).map((x) => GAPNAME[x]).join(", ") || "none"}.`);
  } else notes.push("Fewer than 3 winner pages could be read, so the listing comparison is skipped for this keyword.");
  if (pos.n_ads === 0) notes.push("No ads appeared on this page in this read.");
  if (hid.length) notes.push("A listing shows once per page: when it runs as an ad, its free slot isn’t shown, so the free numbers skip.");
  const label = kind === "generic" ? (isLongtail(k.kw) ? "Long-tail search" : "Broad search") : KIND[kind] + (k.rival ? ` · ${k.rival}` : "");
  const slowTxt = slow.length ? "Not a page fix: " + slow.join("; ") + ". These change slowly, with time and sales"
    + (act === "hold" ? ", and are part of why this keyword is on hold." : ".") : "";
  const a = pos.ads.length ? fmtPos(pos.ads) : "";
  const spot = o && a ? `Free #${o} and ad #${a}` : o ? `Free #${o}` : a && hid.length ? `Ad #${a}, likely free too behind it` : a ? `Ad #${a} only` : "Not on page 1";
  return { where, head, todo, slow: slowTxt, note: notes.join(" "), kind_label: label, spot };
}

// ---------------------------------------------------------------- summary
const market = (k: Json) => (k.winners || []).reduce((s: number, w: Json) => s + (w.bought || 0), 0);
const rivalAds = (k: Json) => Math.max(0, k.pos.n_ads - k.pos.ads.length - k.pos.own_ads.length);

/** With 2+ keywords worth bidding on (GO), which to try first: the bigger market (the winners' 'bought in past month'
 * badges), then fewer rival ads on page 1. Null with fewer than two. */
export function goFirst(ks: Json[]): string | null {
  const gos = ks.filter((k) => k.act === "go");
  if (gos.length < 2) return null;
  gos.sort((x, y) => market(y) - market(x) || rivalAds(x) - rivalAds(y));
  const [a, b] = gos as [Json, Json];
  const why: string[] = [];
  if (market(a) && market(a) > market(b))
    why.push(`a bigger market (the top free listings sold ${fmtUnits(market(a))} last month, vs ${fmtUnits(market(b))} on “${b.kw}”)`);
  if (rivalAds(a) < rivalAds(b)) why.push(`fewer rival ads on page 1 (${rivalAds(a)} vs ${rivalAds(b)})`);
  return `Two or more keywords are worth bidding on. Try “${a.kw}” first` + (why.length ? ": " + why.join(" and ") : "") + ". Start small, then add the next one.";
}

const PAGE_FIX = ["layers", "img", "play", "text"];

export function summary(res: Json) {
  const ks: Json[] = res.keywords;
  const cnt = Object.fromEntries((Object.keys(ACT) as Act[]).map((a) => [a, ks.filter((k) => k.act === a).length])) as Record<Act, number>;
  const verb: Record<Act, string> = { notyet: "Not yet on", hold: "hold on", fix: "fix the page on", go: "go on", test: "test on", skip: "skip ads on" };
  const parts = ORDER.filter((a) => cnt[a]).map((a) => `${verb[a]} ${cnt[a]}`);
  const firstN = cnt[ORDER.find((a) => cnt[a])!];
  parts[0] += firstN === 1 ? " keyword" : " keywords";
  let s1 = (parts.length > 1 ? parts.slice(0, -1).join(", ") + " and " + parts[parts.length - 1] : parts[0]) + ".";
  s1 = s1[0]!.toUpperCase() + s1.slice(1);
  const first = (a: Act) => ks.find((k) => k.act === a)!.kw;
  let s2: string;
  if (cnt.notyet) s2 = "Meet Amazon’s basics before running any ads.";
  else if (cnt.hold) {
    const hk = ks.find((k) => k.act === "hold")!;
    const pageFix = Boolean(hk.cmp && ((hk.cmp.gaps as string[]).some((x) => x !== "reviews" && x !== "rating") || hk.cmp.tips.length));
    s2 = pageFix ? `Fix the page before running ads on “${first("hold")}”.`
      : `Winners on “${first("hold")}” have more reviews or better ratings; hold extra spend there.`;
  } else if (cnt.go) s2 = `Your page is ready; ads can bring you onto “${first("go")}”.`;
  else if (cnt.fix) s2 = `Fix the page to keep your free slot on “${first("fix")}”.`;
  else if (cnt.test) s2 = "You already show up free; test a smaller bid before spending more.";
  else s2 = "You already show up free; no ad needed right now.";
  // to-do across keywords
  const tasks: Task[] = [], slow: string[] = [];
  const range = (xs: number[]) => `${Math.min(...xs)}%${Math.max(...xs) !== Math.min(...xs) ? "–" + Math.max(...xs) + "%" : ""}`;
  const kwN = `${ks.length} keyword${s_(ks.length)}`;
  if (truthy(res.floor)) tasks.push(...(res.floor as Task[]).map(([i, a, b]) => [i, a, b] as Task));
  else {
    for (const gp of GAPS) {
      const on = ks.filter((k) => k.cmp && k.cmp.gaps.includes(gp));
      if (!on.length) continue;
      const shares = on.map((k) => round(100 * k.cmp.t[gp] / k.cmp.n));
      if (gp === "reviews" || gp === "rating")
        slow.push(`${range(shares)} of winners ` + (gp === "reviews" ? "have more reviews" : "rate higher") + ` on ${on.length} of ${kwN}`);
      else {
        const what = { rich: "have one", images: "have more images", video: "have a video" }[gp];
        let [i, a] = TASK[gp];
        if (gp === "images") a = `Add product images (you have ${pyStr(res.product.images)})`;
        tasks.push([i, a, `Helps on ${on.length} of ${kwN} · ${range(shares)} of winners ${what}`]);
      }
    }
    const tips = new Map<string, string[]>();
    for (const k of ks) for (const [word] of ((k.cmp || {}).tips || []) as Tip[]) tips.set(word, [...(tips.get(word) ?? []), k.kw]);
    for (const [word, on] of [...tips].slice(0, 2))
      tasks.push(["text", `Consider “${word}” in your title`, "Most winners on " + on.map((x) => `“${x}”`).join(" and ") + " use it"]);
  }
  const quote = (lst: string[]) => lst.length <= 2 ? lst.map((x) => `“${x}”`).join(" and ")
    : lst.slice(0, -1).map((x) => `“${x}”`).join(", ") + ` and “${lst[lst.length - 1]}”`;
  const by = (a: Act) => ks.filter((k) => k.act === a).map((k) => k.kw as string);
  if (by("hold").length) {
    const fixesAbove = tasks.some((t) => PAGE_FIX.includes(t[0]));
    tasks.push(["bid", `Hold bids on ${quote(by("hold"))}`, fixesAbove ? "Until the fixes above are live"
      : "Their winners have more reviews or better ratings; spend where you can win first"]);
  }
  if (by("go").length) tasks.push(["go", `Run ads on ${quote(by("go"))}`, "The ad is what brings you onto page 1 there"]);
  if (by("test").length) {
    const hid = ks.some((k) => k.act === "test" && truthy(k.pos.hidden_free));
    tasks.push(["test", `Lower bids a little for 7 days on ${quote(by("test"))}`,
      hid ? "You likely show up free there too, behind your own ad" : "You already show up free there"]);
  }
  if (by("fix").length) tasks.push(["eye", `Ads can wait on ${quote(by("fix"))}`, "You already show up free there; the page fixes help you keep that spot"]);
  if (by("skip").length) tasks.push(["eye", `No ad needed on ${quote(by("skip"))}`, "You show up free there"]);
  const slowTxt = slow.length ? "Not on this list: " + slow.join("; ") + ". Reviews and star rating aren’t a page fix; they change with time and sales, "
    + "and they are part of why some keywords are on hold." : "";
  const lines: [Act, string][] = [];
  const gf = goFirst(ks);
  if (gf) lines.push(["go", gf]);
  for (const a of ["test", "go", "hold", "fix", "skip", "notyet"] as Act[])
    for (const k of ks)
      if (k.act === a) {
        const start = (k.todo as Task[]).find((t) => PAGE_FIX.includes(t[0]))?.[1] ?? null;
        lines.push([a, `“${k.kw}”: ${k.head}` + (start ? ` Start with: ${start[0]!.toLowerCase() + start.slice(1)}.` : "")]);
      }
  return { counts: cnt, sentence: `${s1} ${s2}`, headline: s1, lines: lines.slice(0, 4), tasks, slow: slowTxt };
}

