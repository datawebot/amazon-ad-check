// Keyword ideas without the seller's login: one product read (1 credit, reused by the run),
// then Amazon's public search-box suggestions for the brand and the product type.
import { DWError, type Json, STOP } from "./datawebot.ts";
import { readProduct } from "./fetchers.ts";
import { settleAll, split, strip } from "./py.ts";
import { isLongtail, key, parseTarget, stem, storeBrand } from "./rules.ts";

const SUGGEST_URL = "https://completion.amazon.com/api/2017/suggestions";
const NOISE = new Set(["variety", "bulk", "value", "original", "family", "travel", "mini", "premium", "best", "seller"]);

/** Amazon's public search-box suggestions for a prefix (what shoppers type), Amazon US. No login, no credits, up to 10. */
async function amazonSuggestions(prefix: string): Promise<string[]> {
  const q = new URLSearchParams({ mid: "ATVPDKIKX0DER", alias: "aps", prefix, limit: "11" });
  const res = await fetch(`${SUGGEST_URL}?${q}`, {
    headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json" }, signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const j: Json = await res.json();
  return (j.suggestions || []).filter((x: Json) => x.value).map((x: Json) => strip(String(x.value)).toLowerCase());
}

/** Two short product-type phrases from the title, after the brand: 'electrolytes powder', 'hydration packets'. */
function typePrefixes(title: string | null | undefined, brand: string): string[] {
  let t = strip(title || "");
  if (brand && t.toLowerCase().startsWith(brand.toLowerCase())) t = t.slice(brand.length);
  const out: string[] = [];
  let firstWords: string[] = [];
  for (const ph of t.split(/\s[-–—|]\s|[,(\[|:]/)) {
    const ws = Array.from(ph.matchAll(/[A-Za-z][A-Za-z'&]*/g), (m) => m[0].toLowerCase()).filter((w) => !STOP.has(w) && !NOISE.has(w) && w.length > 1);
    if (!ws.length) continue;
    if (!firstWords.length) firstWords = ws;
    const p = (ws.length <= 3 ? ws : ws.slice(0, 2)).join(" ");
    if (!out.includes(p) && key(p) !== key(brand)) out.push(p);
    if (out.length === 2) break;
  }
  if (out.length === 1 && firstWords.length >= 4) out.push(firstWords.slice(2, 4).join(" "));
  return out;
}

const TERM_ORDER = ["own", "root", "longtail", "rival"] as const;
const TERM_LABEL = { own: "Your brand", root: "Broad terms", longtail: "Long-tail terms", rival: "Other brands and variants" };
type Term = (typeof TERM_ORDER)[number];

/** own: has your brand. rival: Amazon put a word in front of the product type (usually another brand, sometimes a variant).
 * Otherwise broad (root) or long-tail. */
function termType(term: string, brand: string, prefix: string | null): Term {
  const bk = key(brand);
  if (bk.length >= 3 && key(term).includes(bk)) return "own";
  if (prefix) {
    const first = stem(split(prefix)[0] ?? "");
    const idx = split(term).findIndex((w) => stem(w) === first);
    if (idx > 0) return "rival";
  }
  return isLongtail(term) ? "longtail" : "root";
}

export async function suggestKeywords(target: string, key: string) {
  const asin = parseTarget(target);
  const [ans, fresh] = await readProduct(asin, key);
  const raw = ans.raw[0];
  const brand = storeBrand(raw);
  const prefixes: [string, string][] = [["brand", brand.toLowerCase()], ...typePrefixes(raw.title, brand).map((p): [string, string] => ["type", p])];
  const res = await settleAll(prefixes, 4, (p) => amazonSuggestions(p[1]));
  const seen = new Set<string>(), items: [string, Term][] = [];
  res.forEach((r, i) => {
    const [kind, pre] = prefixes[i]!;
    for (const x of r.status === "fulfilled" ? r.value : [])
      if (!seen.has(x)) {
        seen.add(x);
        items.push([x, termType(x, brand, kind === "type" ? pre : null)]);
      }
  });
  if (!items.length) throw new DWError("Amazon’s search suggestions didn’t answer just now. Type the keywords yourself, or try again.");
  const groups = TERM_ORDER.map((t) => ({ type: t, label: TERM_LABEL[t], items: items.filter(([, tt]) => tt === t).map(([x]) => x) }))
    .filter((gr) => gr.items.length);
  const by = Object.fromEntries(groups.map((gr) => [gr.type, gr.items])) as Partial<Record<Term, string[]>>;
  const own = by.own ?? [];
  const short = (xs: (string | null)[]) => xs.reduce((a, b) => (split(b || "").length < split(a || "").length ? b : a));
  const firstOf = (...lists: (string[] | undefined)[]) => (lists.find((l) => l && l.length) ?? [null])[0] ?? null;
  let mix: (string | null)[] = [
    own.includes(brand.toLowerCase()) ? brand.toLowerCase() : own[0] ?? null,
    firstOf(by.root, by.longtail),
    short(by.rival?.length ? by.rival : by.longtail?.length ? by.longtail : [null]),
  ];
  mix = mix.filter((m, i) => m && !mix.slice(0, i).includes(m));
  return { asin, brand, title: raw.title || "", groups, mix, credits: fresh ? 1 : 0 };
}
