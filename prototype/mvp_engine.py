"""Pre-Ad Check MVP engine: the Day 1 audit.
One Amazon US product, 1 to 3 keywords, one live Datawebot read.
fetch -> analyse with written rules (no ML) -> a JSON result -> HTML for views A, B and C.
The same rules run for every product; nothing here is tuned to one brand."""
import html, json, math, os, re, statistics as st, sys, time, urllib.error, urllib.parse, urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone, timedelta
from pathlib import Path

import engine as E

H = html.escape
TOP = 10            # free winners compared per keyword
GAP_SHARE = 0.6     # a gap = 60% of the winners have it and you don't
WIB = timezone(timedelta(hours=7))
ROOT = Path(__file__).resolve().parent.parent
RUNS = ROOT / "data" / "runs-mvp"


# ================================================================ fetchers
def _retry(fn, *a):
    """Datawebot answers 'source_unavailable' now and then (nothing charged); try once more."""
    try:
        return fn(*a)
    except E.DWError as ex:
        if "unavailable" not in str(ex) and "too long" not in str(ex):
            raise
        time.sleep(8)
        return fn(*a)


_PCACHE = {}        # asin -> (answer, time read); lets "Suggest keywords" and the run share one product read
CACHE_SECONDS = 600


def read_product(asin):
    """Datawebot product read, reused for 10 minutes. Returns (answer, fresh)."""
    hit = _PCACHE.get(asin)
    if hit and time.time() - hit[1] < CACHE_SECONDS:
        return hit[0], False
    ans = E.dw({"capability": "product", "url": f"https://www.amazon.com/dp/{asin}", "format": "raw", "max_credits": 1})
    if not ans.get("raw"):
        raise E.DWError("The product page came back empty.")
    _PCACHE[asin] = (ans, time.time())
    return ans, True


def query_variant(kw, n):
    """The same search in another letter case, for re-read n (0 = as typed)."""
    if not n:
        return kw
    forms = []
    for f in (kw.lower(), kw.capitalize(), kw.title(), kw.upper(), kw.swapcase()):
        if f != kw and f not in forms:
            forms.append(f)
    return forms[(n - 1) % len(forms)] if forms else kw


class LiveFetcher:
    mode = "live"

    def __init__(self):
        self.raw = {}

    def product(self, asin):
        ans, fresh = read_product(asin)
        self.raw[f"product_{asin}"] = ans
        meta = dict(ans.get("meta") or {})
        if not fresh:
            meta["credits_used"] = 0   # already paid when it was first read
        return ans["raw"][0], meta

    def search(self, kw, fresh=0):
        # Datawebot gives back the same read for the same query asked again within a few minutes, whatever max_credits is
        # (checked 3 Dec 2026). A re-read changes only the letter case, which Amazon's search ignores, to get a new read.
        ans = E.dw({"capability": "search", "query": query_variant(kw, fresh), "site": "amazon.com", "country": "US", "format": "raw", "max_credits": 5})
        self.raw[f"search_{slug(kw)}" + (f"_reread{fresh}" if fresh else "")] = ans
        meta = dict(ans.get("meta") or {})
        meta["request_id"] = ans.get("request_id")
        return ans.get("raw") or [], meta


class SavedFetcher:
    """Replays saved Datawebot answers, so the app works without credits (demo fallback, tests)."""
    mode = "saved"

    def __init__(self, label, searches, products):
        self.label, self.searches, self.products = label, searches, products

    def product(self, asin):
        if asin not in self.products:
            raise E.DWError(f"{asin} is not in the saved data.")
        return self.products[asin]

    def search(self, kw):
        k = kw.lower().strip()
        if k not in self.searches:
            raise E.DWError(f"“{kw}” is not in the saved data.")
        return self.searches[k]


def saved_set(name):
    """Saved reads that ship with the prototype: 'hydromate' (2 Dec 2026) and 'cetaphil' (28 Nov to 1 Dec 2026)."""
    D = ROOT / "data"
    if name == "hydromate":
        S = D / "sample-hydromate" / "2026-12-02T16-22"
        searches, products = {}, {}
        for f in S.glob("search_*.json"):
            j = json.loads(f.read_text())
            searches[f.stem[7:].replace("-", " ")] = (j.get("raw") or [], j.get("meta") or {})
        for f in S.glob("product_*.json"):
            if f.stem.endswith("_reread"):
                continue
            j = json.loads(f.read_text())
            if j.get("raw"):
                products[f.stem[8:]] = (j["raw"][0], j.get("meta") or {})
        return SavedFetcher("HydroMATE · saved 2 Dec 2026", searches, products), "B0B6KQMXHS", ["electrolyte powder packets", "hydromate", "liquid iv"]
    if name == "cetaphil":
        me = json.loads((D / "amazon-us_product_B099N3NM61_2026-11-30.json").read_text())[0]
        g = json.loads((D / "amazon-us_gentle-face-wash_2026-12-01_mcp-raw.json").read_text())
        c = json.loads((D / "amazon-us_cetaphil_2026-11-28.json").read_text())
        w = json.loads((D / "amazon-us_winners_gentle-face-wash_2026-12-01.json").read_text())
        products = {"B099N3NM61": (me, {"as_of": "2026-11-30T00:00:00Z", "credits_used": 1})}
        for p in w["products"]:
            products[p["asin"]] = (p, {"credits_used": 1})
        searches = {"gentle face wash": (g["rows"], {"as_of": g["meta"]["as_of"], "credits_used": 5}),
                    "cetaphil": (c, {"as_of": "2026-11-28T00:00:00Z", "credits_used": 5})}
        return SavedFetcher("Cetaphil · saved 28 Nov to 1 Dec 2026", searches, products), "B099N3NM61", ["gentle face wash", "cetaphil"]
    raise KeyError(name)


# ================================================================ keyword ideas (no login)
SUGGEST_URL = "https://completion.amazon.com/api/2017/suggestions"
NOISE = {"variety", "bulk", "value", "original", "family", "travel", "mini", "premium", "best", "seller"}


def amazon_suggestions(prefix):
    """Amazon's public search-box suggestions for a prefix (what shoppers type), Amazon US. No login, no credits, up to 10."""
    q = urllib.parse.urlencode({"mid": "ATVPDKIKX0DER", "alias": "aps", "prefix": prefix, "limit": 11})
    req = urllib.request.Request(f"{SUGGEST_URL}?{q}", headers={"User-Agent": "Mozilla/5.0", "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=10, context=E.SSL_CTX) as r:
        j = json.loads(r.read().decode())
    return [x["value"].strip().lower() for x in j.get("suggestions", []) if x.get("value")]


def type_prefixes(title, brand):
    """Two short product-type phrases from the title, after the brand: 'electrolytes powder', 'hydration packets'."""
    t = (title or "").strip()
    if brand and t.lower().startswith(brand.lower()):
        t = t[len(brand):]
    out, first_words = [], []
    for ph in re.split(r"\s[-–—|]\s|[,(\[|:]", t):
        ws = [w for w in (x.lower() for x in re.findall(r"[A-Za-z][A-Za-z'&]*", ph)) if w not in E.STOP and w not in NOISE and len(w) > 1]
        if not ws:
            continue
        if not first_words:
            first_words = ws
        p = " ".join(ws if len(ws) <= 3 else ws[:2])
        if p not in out and key(p) != key(brand):
            out.append(p)
        if len(out) == 2:
            break
    if len(out) == 1 and len(first_words) >= 4:
        out.append(" ".join(first_words[2:4]))
    return out


TERM_ORDER = ["own", "root", "longtail", "rival"]
TERM_LABEL = {"own": "Your brand", "root": "Broad terms", "longtail": "Long-tail terms", "rival": "Other brands and variants"}
QUALIFIERS = {"for", "with", "without", "free", "no", "kids", "women", "men", "adults", "unflavored", "bulk"}


def is_longtail(term):
    """Long-tail = a specific search: 4+ words, or a qualifier such as 'for', 'with', 'sugar free'."""
    w = term.lower().split()
    return len(w) >= 4 or any(x in QUALIFIERS for x in w)


def term_type(term, brand, prefix=None):
    """own: has your brand. rival: Amazon put a word in front of the product type (usually another brand, sometimes a variant).
    Otherwise broad (root) or long-tail."""
    bk = key(brand)
    if len(bk) >= 3 and bk in key(term):
        return "own"
    if prefix:
        first = stem(prefix.split()[0])
        ws = term.split()
        idx = next((i for i, w in enumerate(ws) if stem(w) == first), None)
        if idx:
            return "rival"
    return "longtail" if is_longtail(term) else "root"


def suggest_keywords(target):
    """Keyword ideas for one product without the seller's login: read the product page once (1 credit, reused by the run),
    then ask Amazon's search box what shoppers type for the brand and the product type."""
    asin = parse_target(target)
    ans, fresh = read_product(asin)
    raw = ans["raw"][0]
    brand = store_brand(raw)
    prefixes = [("brand", brand.lower())] + [("type", p) for p in type_prefixes(raw.get("title"), brand)]

    def one(p):
        try:
            return p, amazon_suggestions(p[1])
        except Exception:
            return p, []
    with ThreadPoolExecutor(4) as ex:
        res = list(ex.map(one, prefixes))
    seen, items = set(), []
    for (kind, pre), found in res:
        for x in found:
            if x not in seen:
                seen.add(x)
                items.append((x, term_type(x, brand, pre if kind == "type" else None)))
    if not items:
        raise E.DWError("Amazon’s search suggestions didn’t answer just now. Type the keywords yourself, or try again.")
    groups = [{"type": t, "label": TERM_LABEL[t], "items": [x for x, tt in items if tt == t]} for t in TERM_ORDER]
    groups = [g for g in groups if g["items"]]
    by = {g["type"]: g["items"] for g in groups}
    own = by.get("own", [])
    mix = [brand.lower() if brand.lower() in own else (own[0] if own else None),
           (by.get("root") or by.get("longtail") or [None])[0],
           min(by.get("rival") or by.get("longtail") or [None], key=lambda x: len((x or "").split()))]
    mix = [m for i, m in enumerate(mix) if m and m not in mix[:i]]
    return {"asin": asin, "brand": brand, "title": raw.get("title") or "", "groups": groups, "mix": mix, "credits": 1 if fresh else 0}


# ================================================================ helpers
def slug(s):
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")[:40] or "kw"

def key(s):
    return re.sub(r"[^a-z0-9]", "", (s or "").lower())

def parse_target(text):
    """Accepts an amazon.com product link or a bare ASIN. Returns the ASIN or raises with a message for the page."""
    t = (text or "").strip()
    if re.fullmatch(r"[A-Z0-9]{10}", t.upper()) and not t.isdigit():
        return t.upper()
    if re.search(r"amazon\.(?!com\b)[a-z.]+/", t):
        raise ValueError("This MVP reads Amazon US only. Paste an amazon.com product link.")
    a = E.asin_of(t)
    if not a:
        raise ValueError("Paste an amazon.com product link (…/dp/ASIN) or the 10-character ASIN.")
    return a

def store_brand(raw):
    b = (raw.get("brand") or "").strip()
    m = re.match(r"(?:Visit the\s+)?(.+?)(?:\s+Store)?$", b)
    b = m.group(1).strip() if m else b
    b = re.sub(r"^Brand:\s*", "", b)
    return b or E.brand_from_title(raw.get("title") or "")

def row_brand(r):
    return (r.get("brand") or "").strip() or E.brand_from_title(r.get("title") or "")

def stem(w):
    if len(w) > 4 and w.endswith("ies"):
        return w[:-3] + "y"
    if len(w) > 4 and w.endswith(("ches", "shes", "xes", "sses")):
        return w[:-2]
    if len(w) > 3 and w.endswith("s") and not w.endswith(("ss", "us", "is")):
        return w[:-1]
    return w

def stems(text):
    return {stem(w) for w in E.words(text)}

def fmt_pos(lst):
    lst = sorted(lst)
    if len(lst) > 2 and lst[-1] - lst[0] == len(lst) - 1:
        return f"{lst[0]}–{lst[-1]}"
    return ", ".join(map(str, lst))

def bought(text):
    """Amazon's '30K+ bought in past month' badge as a number (30000), or None. Rounded down by Amazon."""
    m = re.search(r"([\d.,]+)\s*([KkMm]?)\+?\s*bought", text or "")
    if not m:
        return None
    v = float(m.group(1).replace(",", ""))
    return int(v * {"k": 1000, "m": 1000000}.get(m.group(2).lower(), 1))


def fmt_units(v):
    return "–" if v is None else (f"{v / 1000:g}K+" if v >= 1000 else f"{v}+")


def rich_parts(raw):
    """What a page's Brand Story ("From the brand") and A+ ("Product description" modules) hold: image count and text."""
    fb, fm = raw.get("from_the_brand") or {}, raw.get("from_the_manufacturer") or {}
    fb, fm = (fb if isinstance(fb, dict) else {}), (fm if isinstance(fm, dict) else {})
    return dict(story_imgs=len(fb.get("images") or []), story_text=(fb.get("text") or "")[:600],
                aplus_imgs=len(fm.get("images") or []), aplus_text=(fm.get("text") or "")[:600])


RICH_THEMES = [("links to their collections or store", lambda t: "visit the store" in t or "shop " in t),
               ("questions and answers (FAQ)", lambda t: t.count("?") >= 2),
               ("the brand’s mission or why they exist", lambda t: any(w in t for w in ("mission", "founded", "why ", "we're", "we are", "our story"))),
               ("a comparison with other products", lambda t: any(w in t for w in ("compare", " vs", "versus", "comparison")))]


def rich_breakdown(ws):
    """How the winners use Brand Story and A+, and what they put in it. None when no winner page has the parts."""
    if not ws or not any("story_imgs" in w for w in ws):
        return None
    st_ = [w for w in ws if w.get("story_imgs")]
    ap = [w for w in ws if w.get("aplus_imgs") or w.get("aplus_text")]
    themes = []
    for label, test in RICH_THEMES:
        hit = [w for w in ws if test(((w.get("story_text") or "") + " " + (w.get("aplus_text") or "")).lower())]
        if hit:
            themes.append((label, len(hit)))
    imgs = sorted(w["story_imgs"] for w in st_)
    return dict(n=len(ws), story=len(st_), aplus=len(ap), themes=sorted(themes, key=lambda x: -x[1]),
                story_imgs=(imgs[len(imgs) // 2] if imgs else 0), examples=[w["brand"] for w in st_][:3])


def rich(p):
    return (p.get("aplus") or 0) + (p.get("story") or 0) > 0

def to_wib(iso):
    try:
        return datetime.fromisoformat(iso.replace("Z", "+00:00")).astimezone(WIB)
    except Exception:
        return None


# ================================================================ rules
ACT = {"notyet": ("NOT YET", "Meet Amazon’s basics first"), "hold": ("HOLD", "Improve the page before running ads"), "fix": ("FIX", "Improve the page; ads can wait"),
       "go": ("GO", "Run ads here"), "test": ("TEST", "Lower the bid, watch sales"), "skip": ("SKIP", "No ad needed for now")}
ORDER = ["notyet", "hold", "fix", "go", "test", "skip"]
KIND = {"own": "Your brand name", "rival": "Rival’s brand name", "generic": "Generic search"}


def floor_checks(me):
    """Amazon's own basics. Failing any of them = NOT YET on every keyword. A+ is not part of the floor."""
    out = []
    if (me["reviews"] or 0) < 5:
        out.append(("star", "Get to at least 5 reviews", f"You have {me['reviews'] or 0}. Amazon’s Vine and ‘Request a Review’ help here"))
    if me["rating"] is not None and me["reviews"] and me["reviews"] >= 5 and me["rating"] < 3.5:
        out.append(("star", "Lift the star rating to 3.5 or more", f"You are at {me['rating']:.1f}. Read the low reviews for the cause first"))
    if (me["images"] or 0) < 4:
        out.append(("img", "Add images: at least 4", f"You have {me['images'] or 0}"))
    if len(me["bullets"]) < 3:
        out.append(("text", "Write at least 3 bullet points", f"You have {len(me['bullets'])}"))
    av = (me["availability"] or "").lower()
    if av and ("unavailable" in av or "out of stock" in av):
        out.append(("info", "Get back in stock", f"The page says: {me['availability']}"))
    return out


def kind_of(kw, brand, rows):
    k = key(kw)
    kw_words = {key(w) for w in kw.split()}
    bk = key(brand)
    if len(bk) >= 3 and (bk in k or k in bk):
        return "own", None
    org = sorted([r for r in rows if not r.get("sponsored") and r.get("organic_position") and key(row_brand(r)) != bk],
                 key=lambda r: int(r["organic_position"]))[:TOP]
    counts = {}
    for r in org:
        rb = row_brand(r)
        counts.setdefault(key(rb), [rb, 0])[1] += 1
    for rk, (rb, n) in sorted(counts.items(), key=lambda x: -x[1][1]):
        first = key(rb.split()[0]) if rb.split() else ""
        if n >= 2 and len(rk) >= 4 and (rk in k or (len(first) >= 4 and first in kw_words)):
            return "rival", rb
    return "generic", None


def position(rows, asin, brand):
    bk = key(brand)
    own = lambda r: key(row_brand(r)) == bk or (r.get("title") or "").lower().startswith(brand.lower())
    me_free = [int(r["organic_position"]) for r in rows if r.get("asin") == asin and not r.get("sponsored") and r.get("organic_position")]
    me_ads = [int(r["position"]) for r in rows if r.get("asin") == asin and r.get("sponsored")]
    # A listing shows once per page: when it runs as an ad, its free slot isn't shown and the free numbers skip
    # (seen in every ad read of "hydromate", 2-3 Dec 2026). So if this product is an ad and free numbers in the top 10
    # are missing, it likely also ranks free, behind its own ad. Which of the missing numbers is its can't be told from one read.
    shown = {int(r["organic_position"]) for r in rows if not r.get("sponsored") and r.get("organic_position")}
    hidden = [i for i in range(1, min(TOP, max(shown, default=0)) + 1) if i not in shown] if me_ads and not me_free else []
    return {"free": min(me_free) if me_free else None, "ads": sorted(me_ads), "hidden_free": hidden,
            "own_free": sorted(int(r["organic_position"]) for r in rows if own(r) and r.get("asin") != asin and not r.get("sponsored") and r.get("organic_position")),
            "own_ads": sorted(int(r["position"]) for r in rows if own(r) and r.get("asin") != asin and r.get("sponsored")),
            "n_free": sum(1 for r in rows if not r.get("sponsored")), "n_ads": sum(1 for r in rows if r.get("sponsored"))}, own


def compare(me, ws):
    n = len(ws)
    thr = math.ceil(GAP_SHARE * n)
    cnt = lambda f: sum(1 for w in ws if f(w))
    t = {"rich": cnt(rich), "images": cnt(lambda w: (w["images"] or 0) > (me["images"] or 0)),
         "video": cnt(lambda w: (w["videos"] or 0) > 0),
         "reviews": cnt(lambda w: (w["reviews"] or 0) > (me["reviews"] or 0)),
         "rating": cnt(lambda w: (w["rating"] or 0) > (me["rating"] or 0))}
    have = {"rich": rich(me), "video": (me["videos"] or 0) > 0}
    gaps = [g for g in ("rich", "images", "video", "reviews", "rating") if t[g] >= thr and not have.get(g, False)]
    return t, thr, gaps


def title_tips(me, ws, thr, brand):
    """Words most winners put in the title that are true for you (already in your bullets or buyers' praise) but missing from your title."""
    banned = stems(brand) | {s for w in ws for s in stems(w.get("brand") or E.brand_from_title(w["title"]))} | {stem(x) for x in E.STOP}
    mine_title = stems(me["title"])
    in_bullets, in_praise = stems(" ".join(me["bullets"])), stems(me["summary"])
    count, form = {}, {}
    for w in ws:
        for word in E.words(w["title"]):
            s = stem(word)
            form.setdefault(s, word)
        for s in stems(w["title"]):
            count[s] = count.get(s, 0) + 1
    out = []
    for s, k in sorted(count.items(), key=lambda x: -x[1]):
        if k < thr or s in banned or s in mine_title or len(s) < 4:
            continue
        where = [x for x, src in (("your bullets", in_bullets), ("buyers’ praise", in_praise)) if s in src]
        if where:
            out.append((form[s], k, where))
    return out[:2]


def decide(kind, pos, ready, floor_fail, brand_ads):
    if floor_fail:
        return "notyet"
    free, paying = pos["free"] is not None, bool(pos["ads"])
    if not free and pos.get("hidden_free"):
        # likely free behind your own ad: never GO. With a weaker page stay on HOLD: on non-brand keywords the guess is often wrong
        # (overnight test: HydroMATE ads on "liquid iv" left gaps, yet it was never free there)
        return "test" if (kind == "own" or ready) else "hold"
    if kind == "own":
        return ("test" if brand_ads else "skip") if free else "go"
    if ready:
        return ("test" if paying else "skip") if free else "go"
    return "fix" if free else "hold"


# ================================================================ re-reads
REREADS = 2   # extra reads of one search, at most (5 credits each)


def _free_of(rows, asin):
    f = [int(r["organic_position"]) for r in rows if r.get("asin") == asin and not r.get("sponsored") and r.get("organic_position")]
    return min(f) if f else None


def confirm_search(fetcher, kw, asin, on_step=lambda *a, **k: None):
    """One search read, plus a re-read only where the overnight test (122 reads, 3 Dec 2026) showed one read can mislead:
    1. No sponsored rows at all while this product shows up free. The whole ad block was missing in 25 of 122 reads and
       came back on the next read, so read again (up to 2 times) before choosing SKIP over TEST; use the first read that has ads.
    2. This product free only below the top 10. A single free #25 never showed up again in 3 re-reads,
       so a low free slot counts only if a second read shows it too.
    Returns (rows, metas, notes, free_once): free_once is the low free slot that was not confirmed, else None."""
    rows, meta = _retry(fetcher.search, kw)
    metas, notes, reads = [meta], [], [rows]
    if getattr(fetcher, "mode", "live") != "live":
        return rows, metas, notes, None
    has_ads = lambda rs: any(r.get("sponsored") for r in rs)

    def again(why):
        on_step(f"“{kw}”: {why}; reading the search again to make sure", phase=1)
        r, m = _retry(fetcher.search, kw, len(reads))
        if m.get("request_id") and m["request_id"] in {x.get("request_id") for x in metas}:
            m = dict(m, credits_used=0)   # Datawebot handed back a read we already have; it isn't charged again
        metas.append(m); reads.append(r)
        return r
    # rule 1: an empty ad block. Ads only change the action where this product is already free (TEST or SKIP),
    # so elsewhere we say so instead of paying for a re-read.
    if not has_ads(rows) and _free_of(rows, asin) is None:
        notes.append("This read came back with no ads (about 1 in 5 reads do). Not re-read: the action here doesn’t depend on ads.")
    elif not has_ads(rows):
        while len(reads) <= REREADS:
            r = again("no ads on page 1")
            if has_ads(r):
                rows = r
                break
        n = len(reads) - 1
        first = "read 1" if n == 1 else f"reads 1–{n}"
        notes.append(f"Read {n + 1} times: no ads in {first}, ads in read {n + 1}." if has_ads(rows)
                     else f"No ads in {n + 1} reads, so no one is paying here right now.")
    # rule 2: a low free slot seen once
    free_once, f = None, _free_of(rows, asin)
    if f is not None and f > TOP:
        others = [r for r in reads if r is not rows]
        conf = others[-1] if others else (again(f"you show up free only at #{f}") if len(reads) <= REREADS else None)
        if conf is not None and _free_of(conf, asin) is not None:
            notes.append(f"Free #{f} confirmed by a second read.")
        elif conf is not None:
            free_once = f
            notes.append(f"Free #{f} showed up in one read but not the next, so it isn’t counted as free.")
    return rows, metas, notes, free_once


# ================================================================ AI draft (optional)
# The rules decide the action. A language model only writes the fix as a draft, from the facts the rules found.
# It runs through OpenRouter with your own key (BYOK): OPENROUTER_API_KEY, or the file ~/.openrouter/preadcheck.key.
# The key is sent only in the Authorization header to openrouter.ai and is never printed, saved or sent to the page.
# Default model: Claude Opus 5.5 at high reasoning effort. OPENROUTER_MODEL and OPENROUTER_EFFORT change them.
OR_URL = "https://openrouter.ai/api/v1/chat/completions"
OR_KEY_FILE = Path.home() / ".openrouter" / "preadcheck.key"
AI_MODEL = os.environ.get("OPENROUTER_MODEL", "").strip() or "anthropic/claude-opus-5.5"
AI_EFFORT = os.environ.get("OPENROUTER_EFFORT", "").strip() or "high"
AI_TIMEOUT = 180


def openrouter_key():
    k = os.environ.get("OPENROUTER_API_KEY", "").strip()
    if not k and OR_KEY_FILE.exists():
        k = OR_KEY_FILE.read_text().strip()
    return k


def ai_on():
    """Checked on every run, so a key added while the server runs is picked up."""
    return os.environ.get("PREADCHECK_AI", "1") != "0" and bool(openrouter_key())


AI_SCHEMA = {"type": "object", "additionalProperties": False,
             "required": ["title", "highlights", "title_note", "aplus_modules", "photo_ideas"],
             "properties": {"title": {"type": "string"}, "highlights": {"type": "string"}, "title_note": {"type": "string"},
                            "aplus_modules": {"type": "array", "items": {"type": "string"}},
                            "photo_ideas": {"type": "array", "items": {"type": "string"}}}}
AI_PROMPT = """You help an Amazon seller fix one product page before paying for ads on one search keyword.
Use ONLY the facts in the JSON below. Never invent product claims, ingredients, certifications, counts or numbers:
every claim in the new title must already appear in the product's own title or bullets. Write in plain English.
Reply with ONE JSON object and nothing else, with these keys:
"title": a new product title of AT MOST 75 characters including spaces. It MUST start with the product's official name
exactly as given in "official_name" (same words, order, spelling and capital letters; never shorten, rename or reorder it).
Only add words after the name, if there is room (Amazon has limited titles to 75 characters in most categories since 27 Jul 2026).
If there is no room, return the official name unchanged and put the extra facts in highlights;
"highlights": item highlights of AT MOST 125 characters with the next most useful facts;
"title_note": one sentence saying which words you used and which bullet they came from;
"aplus_modules": 3 short Brand Story or A+ module ideas (max 14 words each), modelled on what the winners' Brand Story and A+ text shows;
"photo_ideas": 3 short photo ideas (max 12 words each) to add to the image gallery.
FACTS:
"""


def official_name(title):
    """The product's own name: the current title up to the first comma, or the whole title if it has none."""
    t = (title or "").strip()
    return t.split(",")[0].strip() if "," in t else t


def ai_draft(k, me, brand):
    """A draft fix written by Claude for one keyword, or None if Claude isn't available or doesn't answer in time."""
    if not k.get("cmp"):
        return None
    key = openrouter_key()
    if not key or os.environ.get("PREADCHECK_AI", "1") == "0":
        return None
    name = official_name(me["title"])
    facts = {"official_name": name, "keyword": k["kw"], "action": k["act"], "gaps_vs_winners": [GAPNAME[g] for g in k["cmp"]["gaps"]],
             "title_words_most_winners_use": [w for w, _, _ in k["cmp"].get("tips", [])],
             "product": {"brand": brand, "title": me["title"], "bullets": [b[:220] for b in me["bullets"][:6]], "images": me["images"],
                         "has_aplus_or_brand_story": bool(rich(me))},
             "winners_brand_story_and_aplus_text": [{"brand": w["brand"], "brand_story_images": w.get("story_imgs"), "aplus_images": w.get("aplus_imgs"),
                                                    "text": ((w.get("story_text") or "") + " " + (w.get("aplus_text") or "")).strip()[:300]} for w in k["winners"][:6]],
             "top_free_winners": [{"rank": w["free"], "brand": w["brand"], "title": w["title"][:160], "images": w["images"],
                                   "has_aplus_or_brand_story": bool(rich(w))} for w in k["winners"][:5]]}
    body = {"model": AI_MODEL, "max_tokens": 16000, "reasoning": {"effort": AI_EFFORT},
            "messages": [{"role": "user", "content": AI_PROMPT + json.dumps(facts, ensure_ascii=False)}],
            "response_format": {"type": "json_schema", "json_schema": {"name": "listing_fix", "strict": True, "schema": AI_SCHEMA}},
            "provider": {"require_parameters": True}}   # only providers that honour the JSON schema
    req = urllib.request.Request(OR_URL, data=json.dumps(body).encode(), method="POST",
                                 headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json", "X-Title": "Pre-Ad Check"})
    try:
        with urllib.request.urlopen(req, timeout=AI_TIMEOUT, context=E.SSL_CTX) as r:
            d = json.loads(r.read().decode())
    except urllib.error.HTTPError as ex:
        try:
            msg = (json.loads(ex.read().decode()).get("error") or {}).get("message", "")
        except Exception:
            msg = ""
        print(f"AI draft skipped for “{k['kw']}”: OpenRouter {ex.code} {msg}".strip(), file=sys.stderr)
        return None
    except Exception as ex:
        print(f"AI draft skipped for “{k['kw']}”: {type(ex).__name__}", file=sys.stderr)
        return None
    try:
        text = d["choices"][0]["message"]["content"] or ""
        m = re.search(r"\{.*\}", text, re.S)
        out = json.loads(m.group(0))
        a = dict(title=str(out["title"])[:90], highlights=str(out.get("highlights", ""))[:150], title_note=str(out.get("title_note", ""))[:300],
                 aplus=[str(x)[:140] for x in out.get("aplus_modules", [])][:3], photos=[str(x)[:120] for x in out.get("photo_ideas", [])][:3],
                 model=str(d.get("model") or AI_MODEL))
        if not a["title"].startswith(name):   # never let the draft rename the product
            a["title"] = name
            a["title_note"] = "Kept your official product name as it is; the extra facts go into item highlights."
        a["official_name"] = name
        return a if a["title"] else None
    except Exception:
        return None


def add_ai_drafts(results, me, brand, on_step=lambda *a, **k: None):
    todo = [k for k in results if k.get("cmp") and k["act"] in ("hold", "fix", "go", "test", "skip")]
    if not (ai_on() and todo):
        return
    on_step(f"Writing a draft fix for {len(todo)} keyword{'s' if len(todo) > 1 else ''}", phase=3)
    with ThreadPoolExecutor(3) as ex:
        for k, a in zip(todo, ex.map(lambda k: ai_draft(k, me, brand), todo)):
            if a:
                k["ai"] = a


# ================================================================ run
def run_check(target, keywords, fetcher, on_step=lambda *a, **k: None, save=True):
    t0 = time.time()
    asin = parse_target(target)
    kws = []
    for k in keywords:
        k = re.sub(r"\s+", " ", (k or "").strip())
        if k and k.lower() not in [x.lower() for x in kws]:
            kws.append(k)
    kws = kws[:3]
    if not kws:
        raise ValueError("Add at least one keyword.")
    credits = [0]
    metas = []

    def got(meta):
        credits[0] += int(meta.get("credits_used") or 0)
        metas.append(meta)

    on_step(f"Reading your product page and searching Amazon US for {len(kws)} keyword{'s' if len(kws) > 1 else ''}", phase=1)
    with ThreadPoolExecutor(4) as ex:
        fp = ex.submit(_retry, fetcher.product, asin)
        fs = {k: ex.submit(confirm_search, fetcher, k, asin, on_step) for k in kws}
        try:
            me_raw, meta = fp.result()
        except E.DWError as err:
            raise E.DWError(f"Couldn’t read the product page just now ({err}). Nothing is charged for a failed read; try again in a minute.")
        got(meta)
        searches, failed, reread, free_once = {}, [], {}, {}
        for k, f in fs.items():
            try:
                rows, ms, notes, once = f.result()
                for meta in ms:
                    got(meta)
                searches[k], reread[k], free_once[k] = rows, dict(n=len(ms), notes=notes), once
                on_step(f"Searched “{k}”: {len(rows)} results on page 1, {sum(1 for r in rows if r.get('sponsored'))} of them ads", phase=1)
            except E.DWError as err:
                failed.append(k)
                on_step(f"Couldn’t search “{k}” just now; skipped ({err})", phase=1)
    if not searches:
        raise E.DWError("None of the searches could be read just now. Nothing is charged for a failed read; try again in a minute.")
    me = E.norm_product(me_raw)
    me["asin"] = asin
    brand = store_brand(me_raw)

    # which keywords need a listing comparison, and with whom
    plan = {}
    for k, rows in searches.items():
        kind, rival = kind_of(k, brand, rows)
        pos, own = position(rows, asin, brand)
        if free_once.get(k):
            pos["free_once"], pos["free"] = pos["free"], None
        win_rows = []
        if kind != "own":
            org = sorted([r for r in rows if not r.get("sponsored") and r.get("organic_position") and r.get("asin") != asin and not own(r)],
                         key=lambda r: int(r["organic_position"]))
            seen = set()
            for r in org:
                if r["asin"] not in seen:
                    seen.add(r["asin"]); win_rows.append(r)
            win_rows = win_rows[:TOP]
        plan[k] = dict(kind=kind, rival=rival, pos=pos, own=own, win_rows=win_rows)
    todo = sorted({r["asin"] for p in plan.values() for r in p["win_rows"]})
    pages = {}
    if todo:
        on_step(f"Reading {len(todo)} winner pages (the top free listings of each non-brand keyword)", phase=2, done=0, total=len(todo))
        done = [0]

        def one(a):
            try:
                raw, meta = _retry(fetcher.product, a)
                got(meta)
                pages[a] = raw
            except E.DWError:
                pass
            done[0] += 1
            on_step(None, phase=2, done=done[0], total=len(todo))
        with ThreadPoolExecutor(8) as ex:
            list(ex.map(one, todo))
        on_step(f"Read {len(pages)} of {len(todo)} winner pages", phase=2, done=len(todo), total=len(todo))
    on_step("Comparing your page with the winners and reading your position", phase=3)

    floor = floor_checks(me)
    results = []
    for k in kws:
        if k not in plan:
            continue
        p = plan[k]
        rows, pos, own = searches[k], p["pos"], p["own"]
        ws = []
        for r in p["win_rows"]:
            if r["asin"] in pages:
                w = E.norm_product(pages[r["asin"]])
                w.update(asin=r["asin"], brand=row_brand(r) if r.get("brand") else E.brand_from_title(w["title"] or r.get("title") or ""),
                         free=int(r["organic_position"]), bought=bought(pages[r["asin"]].get("bought_past_month")), **rich_parts(pages[r["asin"]]))
                if not w["title"]:
                    w["title"] = r.get("title") or ""
                if w["rating"] is None:
                    w["rating"] = E._float(r.get("rating"))
                if w["reviews"] is None:
                    w["reviews"] = E._int(r.get("reviews"))
                ws.append(w)
        cmp = None
        if p["kind"] != "own" and len(ws) >= 3:
            t, thr, gaps = compare(me, ws)
            _, _, gaps5 = compare(me, ws[:5])
            tips = title_tips(me, ws, thr, brand)
            cmp = dict(t=t, thr=thr, gaps=gaps, gaps5=gaps5, tips=tips, n=len(ws), asked=len(p["win_rows"]),
                       missing="couldn’t be read" if getattr(fetcher, "mode", "live") == "live" else "aren’t in the saved data")
        ready = not (cmp and cmp["gaps"])
        brand_ads = bool(pos["ads"] or pos["own_ads"])
        act = decide(p["kind"], pos, ready, bool(floor), brand_ads)
        kwr = dict(id=slug(k), kw=k, kind=p["kind"], rival=p["rival"], act=act, ready=ready, pos=pos, cmp=cmp, reads=reread[k],
                   rows=[dict(position=int(r["position"]), free=int(r["organic_position"]) if r.get("organic_position") else None,
                              ad=bool(r.get("sponsored")), asin=r.get("asin"), brand=row_brand(r), me=r.get("asin") == asin, own=bool(own(r)))
                         for r in rows if r.get("position")],
                   winners=[{x: w.get(x) for x in ("asin", "brand", "title", "free", "rating", "reviews", "images", "videos", "aplus", "story", "bought",
                                                    "story_imgs", "story_text", "aplus_imgs", "aplus_text")} for w in ws])
        kwr.update(words_for(kwr, me, brand, floor))
        results.append(kwr)
    if getattr(fetcher, "mode", "live") == "live":
        add_ai_drafts(results, me, brand, on_step)
    as_of = min((m.get("as_of") for m in metas if m.get("as_of")), default=None)
    res = dict(version=1, mode=getattr(fetcher, "mode", "live"), label=getattr(fetcher, "label", "Live check"),
               asin=asin, brand=brand, url=f"https://www.amazon.com/dp/{asin}",
               product=dict(title=me["title"], image_url=me_raw.get("image_url"), rating=me["rating"], reviews=me["reviews"], images=me["images"],
                            videos=me["videos"], aplus=me["aplus"], story=me["story"], bullets=len(me["bullets"]), availability=me["availability"],
                            price=me["price"], location=(me_raw.get("delivery_location") or {}).get("text", ""), bought=bought(me_raw.get("bought_past_month"))),
               as_of=as_of, ran_at=datetime.now(timezone.utc).isoformat(), seconds=round(time.time() - t0), credits=credits[0],
               credits_left=next((m.get("credits_left") for m in reversed(metas) if m.get("credits_left") is not None), None),
               keywords_failed=failed, floor=floor, keywords=sorted(results, key=lambda r: ORDER.index(r["act"])))
    res.update(summary(res))
    if save:
        res["saved_to"] = save_run(res, getattr(fetcher, "raw", {}))
    return res


# ================================================================ words
def words_for(k, me, brand, floor):
    """Headline, position line, to-do list and note for one keyword, from the facts only."""
    pos, cmp, act, kind = k["pos"], k["cmp"], k["act"], k["kind"]
    o = pos["free"]
    # where you stand
    if o and pos["ads"]:
        where = f"Free #{o} · also your ad #{fmt_pos(pos['ads'])}"
    elif o:
        where = f"Free #{o} · no ad of this pack"
    elif pos["ads"] and pos.get("hidden_free"):
        h = pos["hidden_free"]
        where = (f"Ad #{fmt_pos(pos['ads'])} · free #{fmt_pos(h)} {'is' if len(h) == 1 else 'are'} missing from the page: "
                 f"{'likely yours' if len(h) == 1 else 'yours is likely one of them'}, hidden behind your ad")
    elif pos["ads"]:
        where = f"Ad #{fmt_pos(pos['ads'])} only · not in the {pos['n_free']} free results"
    else:
        where = f"Not on page 1 · no ad, not in the {pos['n_free']} free results"
    if pos.get("free_once"):
        where += f" (free #{pos['free_once']} in one read only)"
    if pos["own_ads"]:
        where += f" · {brand} also buys ad{'s' if len(pos['own_ads']) > 1 else ''} #{fmt_pos(pos['own_ads'])} for other packs"
    elif pos["own_free"] and kind == "own":
        where += f" · {brand} holds {len(pos['own_free'])} more free slot{'s' if len(pos['own_free']) > 1 else ''}"
    # headline
    paying_here = bool(pos["ads"] or pos["own_ads"])
    hid = pos.get("hidden_free") or []
    free_txt = f"free #{o}" if o else (f"likely free too, behind your own ad (free #{fmt_pos(hid)} {'is' if len(hid) == 1 else 'are'} missing)" if hid else "")
    # one plain sentence on the situation, one on what to do
    if act == "notyet":
        head = "Your page is below Amazon’s basics. Fix those before running any ads."
    elif kind == "own":
        if act == "test":
            head = ("People searching your brand likely already see this pack for free; its free spot is hidden behind your own ad. "
                    "Lower your brand bid a little and see if sales hold." if hid and not o else
                    "People searching your brand already see this pack for free. Lower your brand bid a little and see if sales hold.")
        elif act == "skip":
            head = "People searching your brand already see this pack for free, and you run no ad on it. No ad needed for now."
        else:
            head = "People search your brand, but this pack isn’t in the free results. Run a brand ad so they find it."
    elif act == "go":
        head = "Your page is as strong as the winners, but you’re not in the free results. Run ads to get in."
    elif act == "test":
        head = (f"You’re already free at #{o} and also paying for an ad. Lower the bid a little and see if sales hold." if o else
                "You’re likely already free here, hidden behind your own ad. Lower the bid a little and see if sales hold.")
    elif act == "skip":
        head = f"You’re already free at #{o} and your page is as strong as the winners. No ad needed for now."
    elif act == "fix":
        head = (f"You’re free at #{o}, but the winners’ pages are stronger. Improve your page to keep that spot; ads can wait." if o else
                "You’re likely free here, but the winners’ pages are stronger. Improve your page first; ads can wait.")
    elif kind == "rival":
        head = ("You pay for ads on a rival’s name, but your page is weaker than theirs. Fix the page before spending more here." if paying_here
                else "This is a rival’s name and your page is weaker than theirs. Fix the page before running ads here.")
    else:
        head = ("You only show up here through ads, and your page is weaker than the winners. Fix the page before spending more." if pos["ads"]
                else "You’re not on page 1, and your page is weaker than the winners. Fix the page before running ads.")
    # to-do: only what the seller can change on the page or in the ad account.
    # Reviews and star rating can't be fixed with a page edit, so they are shown as a reason, not a task.
    todo, slow = [], []
    if act == "notyet":
        todo = [list(x) for x in floor] + [["bid", "Hold paid ads for now", "Paid clicks would land on a page below Amazon’s basics"]]
    elif kind == "own":
        if act == "test":
            more = f", and {brand} holds {len(pos['own_free'])} more free slot{'s' if len(pos['own_free']) > 1 else ''}" if pos["own_free"] else ""
            todo = [["test", "Lower brand bids a little for 7 days", f"This pack is {free_txt}{more}"],
                    ["eye", "Then run the check again", "If this pack drops out of the top 3 free results, raise the bids back"]]
        elif act == "skip":
            todo = [["eye", "No brand ad needed now", f"This pack is free #{o} on your own name"]]
        else:
            todo = [["go", "Run a brand ad for this pack", f"Shoppers search {brand}, but this pack isn’t in the {pos['n_free']} free results"]]
    else:
        if cmp:
            t, n, ws = cmp["t"], cmp["n"], k["winners"]
            for g in cmp["gaps"]:
                if g == "rich":
                    rb = rich_breakdown(ws)
                    if rb and rb["story"] >= rb["aplus"]:
                        what = ", ".join(f"{lab} ({c})" for lab, c in rb["themes"][:3])
                        todo.append(["layers", f"Add a Brand Story ({rb['story']} of {n} winners have one, A+ only {rb['aplus']})",
                                     f"What they put in it: {what or 'brand images'}. Typical size: about {rb['story_imgs']} images. "
                                     f"Build it in Seller Central → Advertising → A+ Content Manager (needs Brand Registry).", AMAZON_APLUS_URL])
                    elif rb:
                        what = ", ".join(f"{lab} ({c})" for lab, c in rb["themes"][:3])
                        todo.append(["layers", f"Add A+ content ({rb['aplus']} of {n} winners have it, Brand Story {rb['story']})",
                                     f"What they put in it: {what or 'product images'}. Build it in Seller Central → Advertising → A+ Content Manager (needs Brand Registry).", AMAZON_APLUS_URL])
                    else:
                        todo.append(["layers", "Add A+ content or a Brand Story", f"{t['rich']} of {n} winners have one; your page has neither", AMAZON_APLUS_URL])
                elif g == "images":
                    todo.append(["img", f"Add images (you have {me['images']})", f"{t['images']} of {n} winners have more, up to {max(w['images'] or 0 for w in ws)}"])
                elif g == "video":
                    todo.append(["play", "Add a product video", f"{t['video']} of {n} winners have one"])
                elif g == "reviews":
                    slow.append(f"{t['reviews']} of {n} winners have more reviews than your {me['reviews'] or 0:,}")
                elif g == "rating":
                    hi = [w["rating"] for w in ws if (w["rating"] or 0) > (me["rating"] or 0)]
                    slow.append(f"{t['rating']} of {n} winners rate higher ({min(hi):.1f}–{max(hi):.1f} vs your {me['rating'] or 0:.1f})")
            for word, c, where_ in cmp["tips"]:
                todo.append(["text", f"Consider “{word}” in your title", f"{c} of {n} winners use it, and it is already in {' and '.join(where_)}"])
        if act == "hold":
            if kind == "rival":
                top = max((w["reviews"] or 0 for w in k["winners"]), default=0)
                todo.append(["bid", "Hold the bid on this name", f"Their top listing has {top:,} reviews; win generic searches first"])
            else:
                todo.append(["bid", "Don’t raise the bid yet" if pos["ads"] else "Don’t start ads here yet", "Paid clicks would land on a page weaker than the winners"])
        elif act == "fix":
            todo.append(["eye", "Ads can wait here", f"You are {free_txt}. Improving the page helps you keep that spot"])
        elif act == "go":
            todo.insert(0, ["go", "Run ads here", "Your page holds up against the winners, and you don’t show up for free"])
        elif act == "test":
            todo.insert(0, ["test", "Lower the bid a little for 7 days", f"You are {free_txt}. If sales hold, the ad wasn’t adding much"])
        elif act == "skip":
            todo.insert(0, ["eye", "No ad needed now", f"You show up free at #{o}. Run the check again after changes to confirm"])
    # note
    notes = []
    if kind == "own":
        notes.append("No listing comparison on your own brand name: the winners are your own products.")
    elif cmp:
        notes.append(f"Compared with {cmp['n']} free winners" + (f" ({cmp['asked'] - cmp['n']} of the top {cmp['asked']} pages {cmp.get('missing', 'couldn’t be read')})" if cmp["asked"] > cmp["n"] else "") + ".")
        notes.append("Top 5 shows the same gaps." if set(cmp["gaps5"]) == set(cmp["gaps"]) else
                     f"Against the top 5 only, the gaps would be: {', '.join(GAPNAME[g] for g in cmp['gaps5']) or 'none'}.")
    else:
        notes.append("Fewer than 3 winner pages could be read, so the listing comparison is skipped for this keyword.")
    if pos["n_ads"] == 0:
        notes.append("No ads appeared on this page in this read.")
    if hid:
        notes.append("A listing shows once per page: when it runs as an ad, its free slot isn’t shown, so the free numbers skip.")
    label = ("Long-tail search" if is_longtail(k["kw"]) else "Broad search") if kind == "generic" else KIND[kind] + (f" · {k['rival']}" if k.get("rival") else "")
    slow_txt = ("Not a page fix: " + "; ".join(slow) + ". These change slowly, with time and sales"
                + (", and are part of why this keyword is on hold." if act == "hold" else ".")) if slow else ""
    a = fmt_pos(pos["ads"]) if pos["ads"] else ""
    spot = (f"Free #{o} and ad #{a}" if o and a else f"Free #{o}" if o else
            f"Ad #{a}, likely free too behind it" if a and hid else f"Ad #{a} only" if a else "Not on page 1")
    return dict(where=where, head=head, todo=todo, slow=slow_txt, note=" ".join(notes), kind_label=label, spot=spot)


AMAZON_APLUS_URL = "https://sell.amazon.com/tools/a-content"   # Amazon's public A+ page (checked earlier in research)
GAPNAME = {"rich": "A+ or Brand Story", "images": "images", "video": "video", "reviews": "reviews", "rating": "star rating"}
TASK = {"rich": ("layers", "Add A+ content or a Brand Story"), "images": ("img", "Add product images"), "video": ("play", "Add a product video"),
        "reviews": ("star", "Grow reviews"), "rating": ("star", "Watch the star rating")}


def market(k):
    return sum(w.get("bought") or 0 for w in k.get("winners") or [])


def rival_ads(k):
    p_ = k["pos"]
    return max(0, p_["n_ads"] - len(p_["ads"]) - len(p_["own_ads"]))


def go_first(ks):
    """With 2+ keywords worth bidding on (GO), which to try first: the bigger market (the winners' 'bought in past month'
    badges), then fewer rival ads on page 1. None with fewer than two."""
    gos = [k for k in ks if k["act"] == "go"]
    if len(gos) < 2:
        return None
    gos.sort(key=lambda k: (-market(k), rival_ads(k)))
    a, b = gos[0], gos[1]
    why = []
    if market(a) and market(a) > market(b):
        why.append(f"a bigger market (the top free listings sold {fmt_units(market(a))} last month, vs {fmt_units(market(b))} on “{b['kw']}”)")
    if rival_ads(a) < rival_ads(b):
        why.append(f"fewer rival ads on page 1 ({rival_ads(a)} vs {rival_ads(b)})")
    return (f"Two or more keywords are worth bidding on. Try “{a['kw']}” first" + (": " + " and ".join(why) if why else "") +
            ". Start small, then add the next one.")


def summary(res):
    ks = res["keywords"]
    cnt = {a: sum(k["act"] == a for k in ks) for a in ACT}
    verb = {"notyet": "Not yet on", "hold": "hold on", "fix": "fix the page on", "go": "go on", "test": "test on", "skip": "skip ads on"}
    parts = [f"{verb[a]} {cnt[a]}" for a in ORDER if cnt[a]]
    first_n = next(cnt[a] for a in ORDER if cnt[a])
    parts[0] += " keyword" if first_n == 1 else " keywords"
    s1 = (", ".join(parts[:-1]) + " and " + parts[-1] if len(parts) > 1 else parts[0]) + "."
    s1 = s1[0].upper() + s1[1:]
    first = lambda a: next(k["kw"] for k in ks if k["act"] == a)
    if cnt["notyet"]:
        s2 = "Meet Amazon’s basics before running any ads."
    elif cnt["hold"]:
        hk = next(k for k in ks if k["act"] == "hold")
        page_fix = bool(hk["cmp"] and (set(hk["cmp"]["gaps"]) - {"reviews", "rating"} or hk["cmp"]["tips"]))
        s2 = (f"Fix the page before running ads on “{first('hold')}”." if page_fix else
              f"Winners on “{first('hold')}” have more reviews or better ratings; hold extra spend there.")
    elif cnt["go"]:
        s2 = f"Your page is ready; ads can bring you onto “{first('go')}”."
    elif cnt["fix"]:
        s2 = f"Fix the page to keep your free slot on “{first('fix')}”."
    elif cnt["test"]:
        s2 = "You already show up free; test a smaller bid before spending more."
    else:
        s2 = "You already show up free; no ad needed right now."
    # to-do across keywords
    tasks, slow = [], []
    if res["floor"]:
        tasks += [[i, a, b] for i, a, b in res["floor"]]
    else:
        for g in ("rich", "images", "video", "reviews", "rating"):
            on = [k for k in ks if k["cmp"] and g in k["cmp"]["gaps"]]
            if on and g in ("reviews", "rating"):
                shares = [round(100 * k["cmp"]["t"][g] / k["cmp"]["n"]) for k in on]
                slow.append(f"{min(shares)}%{'–' + str(max(shares)) + '%' if max(shares) != min(shares) else ''} of winners "
                            + ("have more reviews" if g == "reviews" else "rate higher") + f" on {len(on)} of {len(ks)} keyword{'s' if len(ks) > 1 else ''}")
            elif on:
                shares = [round(100 * k["cmp"]["t"][g] / k["cmp"]["n"]) for k in on]
                what = {"rich": "have one", "images": "have more images", "video": "have a video", "reviews": "have more reviews", "rating": "rate higher"}[g]
                i, a = TASK[g]
                if g == "images":
                    a = f"Add product images (you have {res['product']['images']})"
                tasks.append([i, a, f"Helps on {len(on)} of {len(ks)} keyword{'s' if len(ks) > 1 else ''} · {min(shares)}%{'–' + str(max(shares)) + '%' if max(shares) != min(shares) else ''} of winners {what}"])
        tips = {}
        for k in ks:
            for word, c, _ in (k["cmp"] or {}).get("tips", []):
                tips.setdefault(word, []).append(k["kw"])
        for word, on in list(tips.items())[:2]:
            tasks.append(["text", f"Consider “{word}” in your title", "Most winners on " + " and ".join(f"“{x}”" for x in on) + " use it"])
    quote = lambda lst: " and ".join(f"“{x}”" for x in lst) if len(lst) <= 2 else ", ".join(f"“{x}”" for x in lst[:-1]) + f" and “{lst[-1]}”"
    by = lambda a: [k["kw"] for k in ks if k["act"] == a]
    if by("hold"):
        fixes_above = any(t[0] in ("layers", "img", "play", "text") for t in tasks)
        tasks.append(["bid", f"Hold bids on {quote(by('hold'))}", "Until the fixes above are live" if fixes_above
                      else "Their winners have more reviews or better ratings; spend where you can win first"])
    if by("go"):
        tasks.append(["go", f"Run ads on {quote(by('go'))}", "The ad is what brings you onto page 1 there"])
    if by("test"):
        hid = any(k["act"] == "test" and k["pos"].get("hidden_free") for k in ks)
        tasks.append(["test", f"Lower bids a little for 7 days on {quote(by('test'))}",
                      "You likely show up free there too, behind your own ad" if hid else "You already show up free there"])
    if by("fix"):
        tasks.append(["eye", f"Ads can wait on {quote(by('fix'))}", "You already show up free there; the page fixes help you keep that spot"])
    if by("skip"):
        tasks.append(["eye", f"No ad needed on {quote(by('skip'))}", "You show up free there"])
    slow_txt = ("Not on this list: " + "; ".join(slow) + ". Reviews and star rating aren’t a page fix; they change with time and sales, "
                "and they are part of why some keywords are on hold.") if slow else ""
    lines = []
    first = go_first(ks)
    if first:
        lines.append(("go", first))
    for a in ("test", "go", "hold", "fix", "skip", "notyet"):
        for k in ks:
            if k["act"] == a:
                start = next((t[1] for t in k["todo"] if t[0] in ("layers", "img", "play", "text")), None)
                lines.append((a, f"“{k['kw']}”: {k['head']}" + (f" Start with: {start[0].lower() + start[1:]}." if start else "")))
    return dict(counts=cnt, sentence=f"{s1} {s2}", headline=s1, lines=lines[:4], tasks=tasks, slow=slow_txt)


def save_run(res, raw):
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S")
    d = RUNS / res["asin"] / f"{stamp}_{res['mode']}"
    d.mkdir(parents=True, exist_ok=True)
    (d / "result.json").write_text(json.dumps(res, ensure_ascii=False, indent=1))
    for name, ans in raw.items():
        (d / f"{name}.json").write_text(json.dumps(ans, ensure_ascii=False))
    return str(d.relative_to(ROOT))


def last_live():
    """The latest live check, re-run through today's rules from its saved Datawebot reads (no credits),
    so the fallback always matches the engine. Falls back to the saved result if the reads can't be replayed."""
    runs = sorted(RUNS.glob("*/*_live/result.json"), key=lambda p: p.parent.name.split("_")[0], reverse=True)
    if not runs:
        return None
    old = json.loads(runs[0].read_text())
    d = runs[0].parent
    try:
        by_slug = {slug(k["kw"]): k["kw"] for k in old["keywords"]}
        searches, products = {}, {}
        for name, kw in by_slug.items():
            # the live check used the first read that had ads (re-read rule 1); replay the same read
            reads = [json.loads(f.read_text()) for f in [d / f"search_{name}.json"] + sorted(d.glob(f"search_{name}_reread*.json")) if f.exists()]
            if reads:
                ans = next((a for a in reads if any(r.get("sponsored") for r in a.get("raw") or [])), reads[0])
                searches[kw.lower()] = (ans.get("raw") or [], dict(ans.get("meta") or {}, credits_used=0))
        for f in d.glob("product_*.json"):
            ans = json.loads(f.read_text())
            if ans.get("raw"):
                products[f.stem[len("product_"):]] = (ans["raw"][0], dict(ans.get("meta") or {}, credits_used=0))
        res = run_check(old["asin"], [k["kw"] for k in old["keywords"]], SavedFetcher("Last live check", searches, products), save=False)
    except Exception:
        return old
    reads = {k["kw"]: k.get("reads") for k in old["keywords"]}
    ai = {k["kw"]: k.get("ai") for k in old["keywords"]}
    for k in res["keywords"]:
        k["reads"] = reads.get(k["kw"]) or k.get("reads")
        if ai.get(k["kw"]):
            k["ai"] = ai[k["kw"]]
    res.update({x: old[x] for x in ("ran_at", "as_of", "seconds", "credits", "credits_left") if x in old}, mode="live", label="Last live check")
    return res


# ================================================================ render
def ic(n, s=18):
    p = {"go": '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>', "hold": '<rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/>',
         "test": '<path d="M9 3h6"/><path d="M10 3v6L4.5 18.5A2 2 0 0 0 6.3 21h11.4a2 2 0 0 0 1.8-2.5L14 9V3"/><path d="M7 15h10"/>',
         "fix": '<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.4-.6-.6-2.4z"/>',
         "skip": '<circle cx="12" cy="12" r="9"/><path d="M8 12h8"/>', "notyet": '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
         "list": '<path d="M8 6h13M8 12h13M8 18h13"/><path d="M3 6h.01M3 12h.01M3 18h.01"/>',
         "grid": '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
         "scale": '<path d="M12 3v18"/><path d="M5 7h14"/><path d="m5 7-3 7a4 4 0 0 0 6 0z"/><path d="m19 7-3 7a4 4 0 0 0 6 0z"/>',
         "img": '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-5-5L5 21"/>',
         "layers": '<path d="m12 2 10 5-10 5L2 7z"/><path d="m2 17 10 5 10-5"/><path d="m2 12 10 5 10-5"/>',
         "star": '<path d="m12 2 3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21l1.2-6.8-5-4.9 6.9-1z"/>',
         "bid": '<path d="M12 2v20"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/>',
         "eye": '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
         "play": '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m10 9 5 3-5 3z"/>', "text": '<path d="M4 7V5h16v2"/><path d="M12 5v14"/><path d="M9 19h6"/>',
         "search": '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>', "arrow": '<path d="M7 17 17 7"/><path d="M7 7h10v10"/>',
         "check": '<path d="M20 6 9 17l-5-5"/>', "info": '<circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/>',
         "refresh": '<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>'}[n]
    return f'<svg width="{s}" height="{s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{p}</svg>'


def pill(a, big=False):
    return f'<span class="act {a}{" big" if big else ""}">{ic(a, 16 if big else 13)}<b>{ACT[a][0]}</b>{f"<small>{ACT[a][1]}</small>" if big else ""}</span>'


def strip(k, mini=False):
    byp = {r["position"]: r for r in k["rows"]}
    top = max(byp) if byp else 12
    n = min(48, max(12, math.ceil(top / 12) * 12))
    out = []
    for pos in range(1, n + 1):
        r = byp.get(pos)
        if not r:
            out.append(f'<li class="s e" title="Slot {pos}: not captured">{"" if mini else f"<b>{pos}</b>"}</li>')
            continue
        cls = "me" if r["me"] else ("oa" if r["ad"] and r["own"] else "ad" if r["ad"] else "oo" if r["own"] else "og")
        tip = f'Slot {pos} · {"Ad" if r["ad"] else "Free #" + str(r["free"])} · {r["brand"]}'
        out.append(f'<li class="s {cls}" title="{H(tip)}">' + ("" if mini else f'<b>{pos}</b>{"<i>YOU</i>" if r["me"] else ""}{"<em>AD</em>" if r["ad"] else ""}') + "</li>")
    return f'<ol class="strip{" mini" if mini else ""}" aria-label="Page 1, slots 1 to {n}">' + "".join(out) + "</ol>"


def ai_panel(k):
    a = k.get("ai")
    if not a:
        return ""
    lst = lambda xs: "".join(f"<li>{H(x)}</li>" for x in xs)
    return (f'<section class="panel aip"><div class="ph"><h3>{ic("text", 16)} AI draft</h3>'
            f'<span class="mut">Written by {H(a.get("model") or "an AI model")} from this check’s facts. It only reuses claims already on your page; check before you paste.</span></div>'
            f'<div class="aig"><div><div class="ail">New title · {len(a["title"])} of 75 characters · starts with your product name</div><p class="ait">{H(a["title"])}</p>'
            + (f'<div class="ail">Item highlights · {len(a["highlights"])} of 125</div><p class="ait">{H(a["highlights"])}</p>' if a.get("highlights") else "")
            + f'<p class="ain">{H(a["title_note"])}</p></div>'
            f'<div><div class="ail">A+ modules to add</div><ol>{lst(a["aplus"])}</ol></div>'
            f'<div><div class="ail">Photos to add</div><ol>{lst(a["photos"])}</ol></div></div></section>')


def market_line(k):
    shown = [w.get("bought") for w in k.get("winners") or [] if w.get("bought")]
    if not shown:
        return ""
    return (f'<p class="where"><b>Market:</b> the top {len(k["winners"])} free listings sold {fmt_units(sum(shown))} units last month '
            f'<span class="mut">(Amazon badges, not search volume)</span></p>')


def reread_note(k):
    r = k.get("reads") or {}
    return f'<p class="rr">{ic("refresh", 14)}<span>{H(" ".join(r["notes"]))}</span></p>' if r.get("notes") else ""


def legend(brand):
    return (f'<div class="leg"><span><i class="k me"></i>This pack</span><span><i class="k oa"></i>{H(brand)} ad</span><span><i class="k oo"></i>{H(brand)} free</span>'
            '<span><i class="k ad"></i>Other brand ad</span><span><i class="k og"></i>Other free</span><span><i class="k e"></i>Not captured</span></div>')


def dotrow(label, mine, vals, lo, hi, fmt, tag, log=False, do=""):
    if log:
        f = lambda v: (math.log10(max(v, 1)) - math.log10(lo)) / ((math.log10(hi) - math.log10(lo)) or 1)
    else:
        f = lambda v: (v - lo) / ((hi - lo) or 1)
    c = lambda x: max(0.0, min(1.0, x))
    dots = "".join(f'<i class="w" style="left:{c(f(v)) * 100:.1f}%"></i>' for v in vals)
    return (f'<div class="drow"><div class="dm">{label}</div><div class="track">{dots}<i class="you" style="left:{c(f(mine)) * 100:.1f}%"><span>{H(fmt(mine))}</span></i></div>'
            f'<div class="dtag {tag[0]}">{H(tag[1])}</div><div class="ddo{" act" if tag[0] == "gap" and not do.startswith("Not a page fix") else ""}">{H(do)}</div></div>')


def tag_for(g, t, thr, n, ahead):
    if t >= thr:
        return ("gap", {"images": f"{t} of {n} have more", "rating": f"{t} of {n} rate higher", "reviews": f"{t} of {n} have more", "video": f"{t} of {n} have one"}[g])
    if ahead >= thr:
        return ("ahead", f"ahead of {ahead} of {n}" if g != "video" else f"{ahead} of {n} have none")
    return ("ok", "on par")


def _k(v):
    return f"{v / 1000:.1f}k".replace(".0k", "k") if v >= 1000 else f"{v:,}"


def criteria(k, P):
    """One row per criterion: you, the top 3 free listings, all the free winners, the verdict, and whether a page edit can fix it."""
    cmp, ws = k["cmp"], k["winners"]
    n, t, thr, gaps = cmp["n"], cmp["t"], cmp["thr"], cmp["gaps"]
    top = ws[:3]
    mi, mr, mv, mvid = P["images"] or 0, P["rating"] or 0, P["reviews"] or 0, P["videos"] or 0
    med = lambda xs: st.median(xs) if xs else 0

    def verdict(g, beat_you, you_beat, have=None):
        if g in gaps:
            return "gap", "Gap"
        if have is False:
            return "ok", "On par"
        return ("ahead", "You’re ahead") if you_beat >= thr else ("ok", "On par")
    imgs, rts, rvs = [w["images"] or 0 for w in ws], [w["rating"] for w in ws if w["rating"]], [w["reviews"] or 0 for w in ws]
    rows = []
    has_rich = lambda w: bool(rich(w))
    rows.append(("A+ or Brand Story", "Yes" if rich(P) else "None", f"{sum(map(has_rich, top))} of {len(top)} have one",
                 f"{t['rich']} of {n} have one", verdict("rich", t["rich"], n - t["rich"] if rich(P) else 0), "Yes, with Brand Registry"))
    rows.append(("Images", str(mi), " · ".join(str(w["images"] or 0) for w in top),
                 (f"all have {min(imgs)}" if min(imgs) == max(imgs) else f"median {med(imgs):g} ({min(imgs)}–{max(imgs)})") + f" · {t['images']} have more", verdict("images", t["images"], sum(1 for v in imgs if v < mi)), "Yes"))
    rows.append(("Video", str(mvid), f"{sum(1 for w in top if (w['videos'] or 0) > 0)} of {len(top)} have one",
                 f"{t['video']} of {n} have one", verdict("video", t["video"], n - t["video"] if mvid else 0), "Yes"))
    tips = cmp.get("tips") or []
    rows.append(("Title words", "–", "", "; ".join(f"“{w}” in {c} of {n} titles" for w, c, _ in tips[:2]) or "No word most winners share that you’re missing",
                 ("gap", "Add") if tips else ("ok", "On par"), "Yes"))
    rows.append(("Reviews", f"{mv:,}", " · ".join(_k(w["reviews"] or 0) for w in top),
                 f"median {_k(int(med(rvs)))} · {t['reviews']} have more", verdict("reviews", t["reviews"], sum(1 for v in rvs if v < mv)), "No, grows with sales"))
    rows.append(("Star rating", f"{mr:.1f}", " · ".join(f"{w['rating'] or 0:.1f}" for w in top),
                 f"median {med(rts):.1f} ({min(rts):.1f}–{max(rts):.1f}) · {t['rating']} rate higher" if rts else "–",
                 verdict("rating", t["rating"], sum(1 for v in rts if v < mr)), "No, comes from buyers"))
    bs = [w.get("bought") for w in ws]
    shown = [b for b in bs if b]
    if shown:
        rows.insert(0, ("Demand: sold in past month", fmt_units(P.get("bought")), " · ".join(fmt_units(w.get("bought")) for w in top),
                        f"{fmt_units(sum(shown))} in total · {len(shown)} of {n} show it", ("ctx", "Context"), "Not a page fix; not search volume"))
    trs = "".join(f'<tr class="{"fixable" if fx.startswith("Yes") else "slowrow"}"><td><b>{H(c)}</b></td><td class="num">{H(y)}</td><td class="num">{H(t3) or "–"}</td>'
                  f'<td>{H(t10)}</td><td><span class="vd {v[0]}">{H(v[1])}</span></td><td class="fx">{H(fx)}</td></tr>' for c, y, t3, t10, v, fx in rows)
    return (f'<section class="panel"><div class="ph"><h3>By criterion: you vs the top 3 and the top {n} free listings</h3>'
            f'<p class="src">Top {n} = the first {n} free (not ad) listings on page 1 of “{H(k["kw"])}”, read from each product page in this check.</p>'
            f'<span class="mut">Gap = {thr} of {n} winners have it and you don’t · Demand = Amazon’s “bought in past month” badges, rounded down, all sales sources</span></div>'
            f'<div class="tscroll"><table class="wt crit"><thead><tr><th>Criterion</th><th>You</th><th>Top 3</th><th>Top {n}</th><th>Verdict</th><th>Fix on the page?</th></tr></thead>'
            f'<tbody>{trs}</tbody></table></div></section>')


def evidence(k, P, brand):
    cmp, ws = k["cmp"], k["winners"]
    if not cmp:
        return "", ""
    n, t, thr = cmp["n"], cmp["t"], cmp["thr"]
    imgs = [w["images"] or 0 for w in ws]
    rts = [w["rating"] for w in ws if w["rating"]]
    rvs = [w["reviews"] or 0 for w in ws]
    vds = [w["videos"] or 0 for w in ws]
    mi, mr, mv, mvid = P["images"] or 0, P["rating"] or 0, P["reviews"] or 0, P["videos"] or 0
    rlo = math.floor((min(rts + [mr or 5]) - 0.1) * 2) / 2
    vlo = 10 ** math.floor(math.log10(max(1, min(rvs + [mv or 1]))))
    vhi = 10 ** math.ceil(math.log10(max(10, max(rvs + [mv]))))
    med_i = st.median(imgs) if imgs else 0
    t_img, t_rt = tag_for("images", t["images"], thr, n, sum(1 for v in imgs if v < mi)), tag_for("rating", t["rating"], thr, n, sum(1 for v in rts if v < mr))
    t_rv = tag_for("reviews", t["reviews"], thr, n, sum(1 for v in rvs if v < mv))
    t_vd = ("gap", f"{t['video']} of {n} have one") if "video" in cmp["gaps"] else (("ahead", f"{n - t['video']} of {n} have none") if mvid and n - t["video"] >= thr else ("ok", "on par"))
    nothing = "Nothing to do"
    rows = [dotrow("Images", mi, imgs, 0, max(imgs + [mi]) + 1, str, t_img, do=f"Add images: winners have {med_i:g} (median)" if t_img[0] == "gap" else nothing),
            dotrow("Rating", mr, rts, rlo, 5.0, lambda v: f"{v:.1f}", t_rt, do="Not a page fix: comes from buyers" if t_rt[0] == "gap" else nothing),
            dotrow("Reviews", mv, rvs, vlo, vhi, lambda v: f"{v:,}", t_rv, log=True, do="Not a page fix: grows with sales" if t_rv[0] == "gap" else nothing),
            dotrow("Videos", mvid, vds, 0, max(vds + [mvid, 1]) + 1, str, t_vd, do="Add a product video" if t_vd[0] == "gap" else nothing)]
    you_rich = rich(P)
    rich_row = (f'<div class="rich"><b>A+ or Brand Story</b><span class="rdots">{"".join("<i class=on></i>" if rich(w) else "<i></i>" for w in ws)}</span>'
                f'<span>{t["rich"]} of {n} winners · {"<b class=yes>you have one</b>" if you_rich else "<b class=no>you have none</b>"}</span>'
                f'{"<span class=ddo-act>→ Add A+ content or a Brand Story (needs Brand Registry)</span>" if "rich" in cmp["gaps"] else ""}</div>')
    trs = "".join(f'<tr><td class="num">#{w["free"]}</td><td><b>{H(w["brand"])}</b><span>{H(w["title"][:64])}{"…" if len(w["title"]) > 64 else ""}</span></td>'
                  f'<td class="num">{w["rating"] or 0:.1f}</td><td class="num">{w["reviews"] or 0:,}</td><td class="num{" hi" if (w["images"] or 0) > mi else ""}">{w["images"] or 0}</td>'
                  f'<td class="num">{w["videos"] or 0}</td><td class="c">{ic("check", 14) if rich(w) else "–"}</td></tr>' for w in ws)
    me_free = f'#{k["pos"]["free"]}' if k["pos"]["free"] else "–"
    me_tr = (f'<tr class="me"><td class="num">{me_free}</td><td><b>You · {H(brand)}</b><span>{H(P["title"][:64])}{"…" if len(P["title"]) > 64 else ""}</span></td><td class="num">{mr:.1f}</td>'
             f'<td class="num">{mv:,}</td><td class="num">{mi}</td><td class="num">{mvid}</td><td class="c">{ic("check", 14) if you_rich else "–"}</td></tr>')
    return criteria(k, P), (f'<details class="morew"><summary>{ic("arrow", 14)} Show every winner: the {n} free listings, one by one</summary>'
            f'<section class="panel"><div class="ph"><h3>You vs the {n} free winners</h3>'
            f'<p class="src">Each grey dot is one of the top {n} free listings for “{H(k["kw"])}” on Amazon US; orange is your product. '
            f'Images, videos, rating, reviews and A+ come from each listing’s product page, read in this check.</p><span class="mut">A gap = 60% of winners have it and you don’t ({thr} of {n})</span></div>'
            + "".join(rows) + rich_row + '<div class="leg"><span><i class="k you"></i>This pack</span><span><i class="k win"></i>A winner</span><span>Reviews on a log scale</span></div></section>'
            f'<section class="panel"><div class="ph"><h3>The winners, one by one</h3><span class="mut">Images above yours are in red</span></div>'
            f'<div class="tscroll"><table class="wt"><thead><tr><th>Free</th><th>Listing</th><th>Rating</th><th>Reviews</th><th>Images</th><th>Videos</th><th>A+ / Story</th></tr></thead>'
            f'<tbody>{me_tr}{trs}</tbody></table></div></section></details>')


def render(res):
    """HTML for the product header, the view switcher and views A, B and C. Needs mvp.css; app-live.html wires the tabs."""
    P, ks, brand, S = res["product"], res["keywords"], res["brand"], res
    cnt = S["counts"]
    when = to_wib(res["as_of"]) if res.get("as_of") else None
    when_s = when.strftime("%-d %b %Y · %H:%M WIB") if when else "–"
    facts = [f'<span>{res["asin"]}</span>', f'<span>{(P["rating"] or 0):.1f}★ · {(P["reviews"] or 0):,} reviews</span>',
             f'<span>{P["images"]} images</span>', f'<span>{P["videos"]} videos</span>',
             '<span class="good">Has A+ or Brand Story</span>' if rich(P) else '<span class="bad">No A+ or Brand Story</span>']
    if P.get("availability") and not P["availability"].lower().startswith("in stock"):
        facts.append(f'<span class="bad">{H(P["availability"][:40])}</span>')
    img = P.get("image_url") or ""
    mode = "Live read" if res["mode"] == "live" else H(res.get("label") or "Saved data")
    img_html = f'<img src="{H(img)}" alt="Product photo">' if img else "<span></span>"
    head = (f'<div class="prod">{img_html}<div><div class="eyebrow">Your product · {H(brand)}</div>'
            f'<h1>{H(P["title"])}</h1><div class="facts">{"".join(facts)}</div></div>'
            f'<div class="runmeta"><span class="mode {res["mode"]}">{mode}</span><br>Amazon US · read <b>{when_s}</b><br>'
            f'{("Delivery to " + H(P["location"]) + "<br>") if P.get("location") else ""}{len(ks)} keyword{"s" if len(ks) > 1 else ""} · {res["credits"]} credits'
            f'{(" · " + str(res["seconds"]) + " s") if res["mode"] == "live" else ""}</div></div>'
            f'<p class="trust">{ic("check", 15)} One read of each page. In our overnight test (122 reads of 3 searches, 2–3 Dec 2026) '
            f'the to-do list stayed the same in every read; winners in slots 6–10 change from read to read.</p>')
    if res.get("keywords_failed"):
        head += f'<p class="warn">{ic("info", 15)} Couldn’t read {", ".join("“" + H(x) + "”" for x in res["keywords_failed"])} this time; run again to include it.</p>'
    nav = ('<nav class="views" role="tablist" aria-label="Views">'
           f'<button class="vtab" type="button" role="tab" data-v="a"><span class="l">A</span>{ic("list", 16)}<span class="full">Action plan</span><span class="short">Plan</span></button>'
           f'<button class="vtab" type="button" role="tab" data-v="b"><span class="l">B</span>{ic("grid", 16)}<span class="full">Decision board</span><span class="short">Board</span></button>'
           f'<button class="vtab" type="button" role="tab" data-v="c"><span class="l">C</span>{ic("scale", 16)}<span class="full">You vs winners</span><span class="short">Winners</span></button></nav>')

    # ---- A
    tally = "".join(f'<span class="t {a}{" zero" if not cnt[a] else ""}">{ic(a, 16)}<b>{cnt[a]}</b>{ACT[a][0].title()}</span>'
                    for a in ORDER if cnt[a] or a in ("hold", "go", "test"))
    tasks = "".join(f'<li><label class="task"><input type="checkbox" data-task="{res["asin"]}-{i}"><span class="tbox">{ic("check", 14)}</span>{ic(t[0], 18)}'
                    f'<span><b>{H(t[1])}</b><small>{H(t[2])}</small></span></label></li>' for i, t in enumerate(S["tasks"]))

    def a_card(k):
        first = k["todo"][0] if k["todo"] else ["info", "Nothing to change", ""]
        return (f'<article class="kcard {k["act"]}"><div class="kc-top">{pill(k["act"])}<span class="kty">{H(k["kind_label"])}</span></div>'
                f'<h3>{H(k["kw"])}</h3><p class="why1">{H(k["head"])}</p><p class="where"><b>Your spot:</b> {H(k["spot"])}</p>{market_line(k)}{strip(k, mini=True)}{reread_note(k)}'
                f'<p class="fix1">{ic(first[0], 16)}<span><b>{H(first[1])}</b></span></p>'
                f'<a class="link" href="#c-{k["id"]}">See the evidence {ic("arrow", 14)}</a></article>')
    blines = "".join(f'<li>{pill(a)}<span>{H(t)}</span></li>' for a, t in S["lines"])
    view_a = (f'<div class="banner"><div><div class="eyebrow light">Your Day 1 check</div><h2>{H(S["headline"])}</h2><ul class="blines">{blines}</ul></div><div class="tally">{tally}</div></div>'
              f'<div class="agrid"><section class="panel tasks"><div class="ph"><h3>Your to-do</h3><span class="mut taskcount">0 of {len(S["tasks"])} done</span></div>'
              f'<ol class="tasklist">{tasks}</ol>{"<p class=slow>" + ic("info", 14) + "<span>" + H(S["slow"]) + "</span></p>" if S.get("slow") else ""}<p class="next">{ic("refresh", 15)} Run the check again after your fixes to see what changed</p></section>'
              f'<section class="kcol"><div class="ph"><h3>Keywords</h3><span class="mut">most urgent first · boxes = page 1, in order</span></div>{legend(res["brand"])}{"".join(a_card(k) for k in ks)}</section></div>')

    # ---- B
    def chips(qs):
        sel = [k for k in ks if k["act"] in qs]
        return "".join(f'<a class="bchip {k["act"]}" href="#c-{k["id"]}">{ic(k["act"], 14)}<span>{H(k["kw"])}</span>{ic("arrow", 12)}</a>' for k in sel) \
            or '<span class="empty">No keyword here</span>'
    ny = [k for k in ks if k["act"] == "notyet"]
    ny_html = (f'<div class="notyet has">{ic("notyet", 15)}<div><b>Not yet</b>: below Amazon’s basics ({H(", ".join(x[1].lower() for x in res["floor"]))}). '
               f'<div class="nychips">{chips(["notyet"])}</div></div></div>' if ny else
               f'<div class="notyet">{ic("info", 15)} <span><b>Not yet</b> goes below the board: under 5 reviews, a rating under 3.5, fewer than 4 images or 3 bullets, or out of stock. No keyword is there.</span></div>')
    has = lambda qs: " has" if any(k["act"] in qs for k in ks) else " none"
    view_b = f'''<div class="board"><div class="axis-y"><span>Your page vs the winners</span></div><div class="bwrap">
<div class="bhead"><span></span><span>Not showing up for free</span><span>Already showing up for free</span></div>
<div class="brow"><span class="rlab">Page ready</span><div class="qd go{has(["go"])}"><div class="qh">{pill("go")}<p>Run ads</p></div>{chips(["go"])}</div>
<div class="qd test{has(["test", "skip"])}"><div class="qh"><span class="pills">{pill("test")}{pill("skip")}</span><p>Test a lower bid, or no ad needed</p></div>{chips(["test", "skip"])}</div></div>
<div class="brow"><span class="rlab">Page weaker</span><div class="qd hold{has(["hold"])}"><div class="qh">{pill("hold")}<p>Fix the page, then run ads</p></div>{chips(["hold"])}</div>
<div class="qd fix{has(["fix"])}"><div class="qh">{pill("fix")}<p>Fix the page, ads can wait</p></div>{chips(["fix"])}</div></div>{ny_html}</div></div>
<p class="bnote">Page ready = no gap against the keyword’s top 10 free listings. Free = in the free (organic) results on page 1, or likely hidden behind your own ad.</p>'''

    # ---- C
    def c_panel(k):
        todo = "".join(f'<li>{ic(t[0], 18)}<div><b>{H(t[1])}</b><span>{H(t[2])}</span>'
                       + (f'<a class="tlink" href="{H(t[3])}" target="_blank" rel="noopener">Amazon’s A+ guide ↗</a>' if len(t) > 3 else "") + '</div></li>'
                       for t in k["todo"])
        do = (f'<section class="panel do"><div class="ph"><h3>Do this</h3></div><ol class="todo">{todo}</ol>'
              f'{"<p class=slow>" + ic("info", 14) + "<span>" + H(k["slow"]) + "</span></p>" if k.get("slow") else ""}</section>')
        page1 = (f'<section class="panel"><div class="ph"><h3>Page 1 right now</h3><span class="mut">{H(k["where"])}</span></div>'
                 f'{strip(k)}{legend(brand)}{reread_note(k)}</section>')
        ai, (crit, more) = ai_panel(k), evidence(k, P, brand)
        top = f'<div class="cgrid">{do}{ai}</div>{crit}{page1}' if ai else f'<div class="cgrid">{do}{page1}</div>{crit}'
        return (f'<div class="cpanel" data-k="{k["id"]}" hidden><div class="chead">{pill(k["act"], True)}<div><div class="eyebrow">{H(k["kind_label"])} · {H(k["kw"])}</div>'
                f'<h2>{H(k["head"])}</h2></div></div>{top}{more}<p class="cnote">{ic("info", 15)} {H(k["note"])}</p></div>')
    kwtabs = "".join(f'<a class="kwtab" href="#c-{k["id"]}" data-k="{k["id"]}">{ic(k["act"], 13)}{H(k["kw"])}</a>' for k in ks)
    view_c = f'<div class="kwtabs" role="tablist" aria-label="Keyword">{kwtabs}</div>{"".join(c_panel(k) for k in ks)}'
    foot = (f'<p class="foot">From {"a live" if res["mode"] == "live" else "saved"} Datawebot read of Amazon US: the search page for each keyword and the product pages of '
            f'this listing and the free winners. A snapshot: results can change by time and delivery address. A missing A+ or Brand Story counts as a gap against the winners, '
            f'not a failed Amazon requirement. Where you already show up for free we suggest a small test, never “stop paying”.</p>')
    return (head + nav + f'<section class="view" id="view-a">{view_a}</section><section class="view" id="view-b" hidden>{view_b}</section>'
            f'<section class="view" id="view-c" hidden>{view_c}</section>' + foot)
