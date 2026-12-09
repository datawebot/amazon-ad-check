"""Pre-Ad Check engine: fetch from Datawebot, apply written rules, render an HTML report.
No ML. Every rule is in this file; the same rules run for every product."""
import html, json, os, re, ssl, time, urllib.request, urllib.error
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path

API = "https://api.datawebot.com/v1/requests"
KEY_FILE = Path.home() / ".datawebot" / "preadcheck.key"

def _ssl_ctx():
    """Some macOS Python installs ship without root certificates; fall back to certifi or the system bundle."""
    try:
        import certifi
        return ssl.create_default_context(cafile=certifi.where())
    except Exception:
        pass
    if os.path.exists("/etc/ssl/cert.pem"):
        return ssl.create_default_context(cafile="/etc/ssl/cert.pem")
    return ssl.create_default_context()
SSL_CTX = _ssl_ctx()
e = html.escape


# ---------------------------------------------------------------- Datawebot
class DWError(Exception):
    pass

def api_key():
    k = os.environ.get("DATAWEBOT_API_KEY", "").strip()
    if not k and KEY_FILE.exists():
        k = KEY_FILE.read_text().strip()
    if not k:
        raise DWError(f"No Datawebot API key. Set DATAWEBOT_API_KEY or save it to {KEY_FILE}.")
    return k

def _http(method, url, body=None):
    req = urllib.request.Request(url, method=method, data=json.dumps(body).encode() if body is not None else None,
                                 headers={"Authorization": f"Bearer {api_key()}", "Content-Type": "application/json",
                                          "Accept": "application/json", "User-Agent": "pre-ad-check-prototype/0.1"})
    try:
        with urllib.request.urlopen(req, timeout=90, context=SSL_CTX) as r:
            return json.loads(r.read().decode())
    except urllib.error.HTTPError as ex:
        try:
            err = json.loads(ex.read().decode()).get("error", {})
        except Exception:
            err = {}
        raise DWError(f"Datawebot {ex.code} {err.get('code', '')}: {err.get('message', '')}".strip())

def dw(body, timeout=150):
    """POST a request and poll until it is done. Returns the answer JSON."""
    ans = _http("POST", API, body)
    t0 = time.time()
    while ans.get("status") == "working":
        if time.time() - t0 > timeout:
            raise DWError("Datawebot took too long; try again.")
        time.sleep(max(2, min(10, ans.get("check_after_seconds") or 3)))
        ans = _http("GET", f"{API}/{ans['request_id']}")
    if ans.get("status") == "failed":
        err = ans.get("error") or {}
        raise DWError(f"Datawebot failed: {err.get('code', '')} {err.get('message', '')}")
    return ans

def fetch_product(url):
    ans = dw({"capability": "product", "url": url, "format": "raw", "max_credits": 1})
    raw = ans.get("raw") or []
    if not raw:
        raise DWError("The product read returned no page data.")
    return raw[0], ans.get("meta", {})

def fetch_search(keyword, site="amazon.com", country="US"):
    ans = dw({"capability": "search", "query": keyword, "site": site, "country": country, "format": "raw", "limit": 20, "max_credits": 5})
    return ans.get("raw") or [], ans.get("meta", {})


# ---------------------------------------------------------------- normalise
def asin_of(url):
    m = re.search(r"/(?:dp|gp/product)/([A-Z0-9]{10})", url or "")
    return m.group(1) if m else None

def _int(v):
    if isinstance(v, int):
        return v
    d = re.sub(r"[^\d]", "", str(v or ""))
    return int(d) if d else None

def _float(v):
    if isinstance(v, (int, float)):
        return float(v)
    m = re.search(r"\d+(\.\d+)?", str(v or ""))
    return float(m.group(0)) if m else None

def norm_product(p):
    """Accepts a raw Datawebot product record or a saved summary record."""
    imgs = lambda k: len(((p.get(k) or {}).get("images")) or []) if isinstance(p.get(k), dict) else 0
    bullets = p.get("bullets") or []
    return {
        "asin": p.get("asin"),
        "title": p.get("title") or "",
        "bullets": bullets,
        "images": p.get("images_count") if "images_count" in p else len(p.get("image_urls") or []),
        "videos": p.get("videos_count") if "videos_count" in p else len(p.get("videos") or []),
        "aplus": p.get("aplus_images") if "aplus_images" in p else imgs("from_the_manufacturer"),
        "story": p.get("brand_story_images") if "brand_story_images" in p else imgs("from_the_brand"),
        "overview": p.get("product_overview") or [],
        "summary": p.get("review_summary") or "",
        "rating": _float(p.get("rating")),
        "reviews": _int(p.get("review_count")),
        "availability": p.get("availability") or "",
        "prime": bool(p.get("prime")),
        "fba": bool(p.get("fulfilled_by_amazon")),
        "price": p.get("price"),
        "image_url": p.get("image_url"),
        "bsr": p.get("best_sellers_rank") or p.get("bsr") or [],
    }

TWO = {"la", "the", "amazon", "paula's", "youth", "good", "honest", "beauty", "round", "glow", "make", "9x"}
def brand_from_title(t):
    w = (t or "").replace(" - ", " ").split()
    if not w:
        return "no brand"
    return " ".join(w[:2]) if w[0].lower() in TWO and len(w) > 1 else w[0]


# ---------------------------------------------------------------- rules
STOP = set("""a an and the for with of to in on by from your you all any this that is are be as or at it its
new pack count ct oz fl ml g kg lb lbs inch inches set size day daily ounce ounces fluid pump bottle""".split())
SYN = {"facial": "face"}

def words(t):
    t = re.sub(r"free (of|from) fragrances?", "fragrance-free", (t or "").lower()).replace("fragrance free", "fragrance-free")
    return set(w.strip("-") for w in re.findall(r"[a-z][a-z\-]{2,}", t))

def checklist(me):
    title_len = len(me["title"])
    return [
        ("Reviews", f'{me["reviews"]:,}' if me["reviews"] is not None else "–", "5+", (me["reviews"] or 0) >= 5),
        ("Star rating", f'{me["rating"]}' if me["rating"] else "–", "3.5+", (me["rating"] or 0) >= 3.5),
        ("Images", str(me["images"]), "4+", me["images"] >= 4),
        ("Bullets", str(len(me["bullets"])), "3+", len(me["bullets"]) >= 3),
        ("A+ content", "Yes" + (" + Brand Story" if me["story"] else "") if me["aplus"] else "No", "has A+", me["aplus"] > 0),
        ("In stock", me["availability"] or "–", "in stock", me["availability"].lower().startswith("in stock")),
        ("Prime / FBA", "Yes" if me["prime"] or me["fba"] else "No", "Prime", me["prime"] or me["fba"]),
        ("Title length", f"{title_len} characters", "about 60", None),
    ]

def data_checks(me):
    out = []
    dims = next((o["value"] for o in me["overview"] if o.get("name", "").lower().startswith("item dimensions")), None)
    wt = next((o["value"] for o in me["overview"] if o.get("name", "").lower().startswith("item weight")), None)
    if dims and wt:
        nums = [float(x) for x in re.findall(r"\d+(?:\.\d+)?", dims)]
        w = _float(wt)
        if nums and "inch" in dims.lower() and max(nums) > 24 and w is not None and "pound" in wt.lower() and w < 5:
            out.append((f"Check the dimensions: {dims} for a {wt} item", "Looks unusual for the weight. Check and correct it."))
    return out

def compare(me, winners):
    """Gap rule: a gap only when 3+ of the 5 winners have it and you don't."""
    n = len(winners)
    def count(pred):
        return sum(1 for w in winners if pred(w))
    gaps = []
    tests = [
        ("have a video", count(lambda w: (w["videos"] or 0) > 0), me["videos"] > 0),
        ("have A+ content", count(lambda w: (w["aplus"] or 0) > 0), me["aplus"] > 0),
        ("have a Brand Story", count(lambda w: (w["story"] or 0) > 0), me["story"] > 0),
        ("show more attribute rows than you", count(lambda w: len(w["overview"]) > len(me["overview"])), False),
        ("have more images than you", count(lambda w: (w["images"] or 0) > me["images"]), False),
        ("have more bullets than you", count(lambda w: len(w["bullets"]) > len(me["bullets"])) if all("bullets" in w for w in winners) else 0, False),
        ("have more reviews than you", count(lambda w: (w["reviews"] or 0) > (me["reviews"] or 0)), False),
        ("have a higher star rating", count(lambda w: (w["rating"] or 0) > (me["rating"] or 0)), False),
    ]
    for what, k, have in tests:
        if k >= 3 and not have:
            gaps.append(f"{k} of {n} winners {what}.")
    # title words: used by winners, true for you (in your bullets or buyers' praise), missing from your title
    mine_title = words(me["title"])
    mine_true = words(" ".join(me["bullets"])) | words(me["summary"])
    brands = set(w for wn in winners for w in words(brand_from_title(wn["title"])))
    counts = {}
    for wn in winners:
        for w in words(wn["title"]) - brands:
            counts[w] = counts.get(w, 0) + 1
    words_out = []
    for w, k in sorted(counts.items(), key=lambda x: -x[1]):
        if w in STOP or w in mine_title or SYN.get(w) in mine_title:
            continue
        if w in mine_true:
            where = []
            if w in words(" ".join(me["bullets"])): where.append("your bullets")
            if w in words(me["summary"]): where.append("buyers’ praise")
            words_out.append((w, k, where))
    return gaps, words_out[:4]

def ad_label(rows, asin):
    org = [r for r in rows if r.get("asin") == asin and not r.get("sponsored")]
    ad = [r for r in rows if r.get("asin") == asin and r.get("sponsored")]
    n_org = sum(1 for r in rows if not r.get("sponsored"))
    if org and not ad:
        return "g", "You’d show up anyway", f"Free (organic) #{org[0].get('organic_position')} and no ad of yours. If you add budget, test a small amount first; the weekly run watches this slot."
    if ad and not org:
        return "r", "You only show up because you pay", f"Ad slot #{ad[0].get('position')}, and not in the {n_org} free results on page 1. Stop the ad and you disappear here."
    if ad and org:
        return "a", "You show up both ways", f"Ad slot #{ad[0].get('position')} and free #{org[0].get('organic_position')}. Test a small budget cut; the weekly run watches the free slot."
    return "r", "You don’t show up at all", f"No ad and no free slot in the {n_org} free results on page 1."

def verdict(check, gaps, fixes):
    if any(ok is False for *_, ok in check):
        return "r", "Not yet", "Below Amazon’s checklist. Fix that before paying for ads."
    if gaps or fixes:
        return "a", "Fix first", "Meets Amazon’s checklist, but the winners show gaps or fixes."
    return "g", "Ready", "Meets Amazon’s checklist and matches what most winners show."


# ---------------------------------------------------------------- run
def run(url, keywords, on_step=lambda msg: None, runs_dir=None):
    asin = asin_of(url)
    if not asin:
        raise DWError("Paste an Amazon product URL with /dp/ and a 10-character ASIN.")
    keywords = [k.strip() for k in keywords if k.strip()][:3]
    if not keywords:
        raise DWError("Add at least one keyword.")
    t0 = time.time(); credits = 0
    on_step(f"Reading your product page ({asin})")
    raw_me, meta = fetch_product(url); credits += meta.get("credits_used") or 1
    me = norm_product(raw_me)
    kw_out = []
    for kw in keywords:
        on_step(f"Searching “{kw}”")
        rows, m = fetch_search(kw); credits += m.get("credits_used") or 5
        rows = sorted(rows, key=lambda r: r.get("position") or 0)
        organic = [r for r in rows if not r.get("sponsored")]
        top = [r for r in sorted(organic, key=lambda r: r.get("organic_position") or 999) if r.get("asin") != asin][:5]
        on_step(f"Reading the top {len(top)} free listings on “{kw}”")
        def read(r):
            try:
                p, mm = fetch_product(f"https://www.amazon.com/dp/{r['asin']}")
                return norm_product(p), mm.get("credits_used") or 1
            except DWError:
                return None, 0
        with ThreadPoolExecutor(max_workers=5) as ex:
            got = list(ex.map(read, top))
        winners = []
        for r, (p, c) in zip(top, got):
            credits += c
            if p:
                p["organic_position"] = r.get("organic_position")
                winners.append(p)
        kw_out.append({"keyword": kw, "rows": rows, "winners": winners})
    result = {"asin": asin, "url": url, "me": me, "keywords": kw_out, "credits": credits,
              "seconds": round(time.time() - t0), "as_of": datetime.now(timezone.utc).isoformat(timespec="seconds")}
    prev = None
    if runs_dir:
        d = Path(runs_dir) / asin
        d.mkdir(parents=True, exist_ok=True)
        old = sorted(d.glob("*.json"))
        if old:
            prev = json.loads(old[-1].read_text())
        (d / (result["as_of"].replace(":", "-") + ".json")).write_text(json.dumps(result))
    return result, prev


# ---------------------------------------------------------------- render
def _pill(ok):
    return '<span class="pl a">Note</span>' if ok is None else ('<span class="pl g">Meets</span>' if ok else '<span class="pl r">Below</span>')

def _rows_table(rows, asin, ads=True, n=None):
    out = []
    sel = [r for r in rows if bool(r.get("sponsored")) == ads]
    if not ads:
        sel = sorted(sel, key=lambda r: r.get("organic_position") or 999)
    for r in sel[:n] if n else sel:
        own = r.get("asin") == asin
        who = "This SKU" if own else e(brand_from_title(r.get("title")))
        pos = r.get("position") if ads else f'#{r.get("organic_position")}'
        out.append(f'<tr class="{"own" if own else ""}"><td>{pos}</td><td><b>{who}</b></td><td><a href="https://www.amazon.com/dp/{e(r.get("asin") or "")}" target="_blank" rel="noopener">{e((r.get("title") or "")[:60])}</a></td><td>{e(str(_float(r.get("rating")) or ""))}</td><td>{format(r["reviews"], ",") if r.get("reviews") else ""}</td></tr>')
    head = "<th>Pos</th>" if ads else "<th>Free</th>"
    return f'<table class="t sm"><thead><tr>{head}<th>Who</th><th>Listing</th><th>Stars</th><th>Reviews</th></tr></thead><tbody>{"".join(out)}</tbody></table>'

def render(result, prev=None):
    me, asin = result["me"], result["asin"]
    check = checklist(me)
    fixes_data = data_checks(me)
    blocks, verdicts = [], []
    for k in result["keywords"]:
        gaps, wds = compare(me, k["winners"]) if k["winners"] else ([], [])
        fixes = [(f"Consider “{w}” in your title", f"{c} of {len(k['winners'])} winners use it in their titles, and it is true for you: it is in {' and '.join(where)}.") for w, c, where in wds] + fixes_data
        vc, vt, vs = verdict(check, gaps, fixes)
        lc, lt, ld = ad_label(k["rows"], asin)
        verdicts.append((k["keyword"], vc, vt, lc, lt))
        wrows = "".join(
            f'<tr class="{"own" if i == 0 else ""}"><td><b>{lab}</b></td><td>{len(p["title"])}</td><td>{len(p["bullets"]) if p["bullets"] else "–"}</td><td>{p["images"]}</td><td>{p["videos"]}</td><td>{"Yes" if p["aplus"] else "No"}</td><td>{"Yes" if p["story"] else "No"}</td><td>{len(p["overview"])}</td><td>{p["rating"] or ""}</td><td>{format(p["reviews"], ",") if p["reviews"] else ""}</td></tr>'
            for i, (lab, p) in enumerate([("You", me)] + [(f'#{w["organic_position"]} {e(brand_from_title(w["title"]))}', w) for w in k["winners"]]))
        blocks.append(f'''<section class="card">
  <div class="kwh"><div><span class="kwn">“{e(k["keyword"])}”</span></div><div class="lb {lc}"><b><span class="dot {lc}"></span>{lt}</b></div></div>
  <p class="kwd">{e(ld)}</p>
  <div class="verdict v{vc}"><div class="vk">VERDICT FOR THIS KEYWORD</div><div class="vv"><span class="dot {vc}"></span>{vt}</div><div class="vs">{vs}</div></div>
  <div class="k" style="margin-top:16px">YOU VS THE TOP {len(k["winners"])} FREE LISTINGS</div>
  <table class="t sm cmp"><thead><tr><th></th><th>Title chars</th><th>Bullets</th><th>Images</th><th>Videos</th><th>A+</th><th>Brand Story</th><th>Attribute rows</th><th>Stars</th><th>Reviews</th></tr></thead><tbody>{wrows}</tbody></table>
  <div class="cols" style="margin-top:12px">
    <div><div class="k">GAPS (3+ OF 5 WINNERS)</div><ul class="gl">{"".join(f"<li>{g}</li>" for g in gaps) or "<li>None: you match most winners on these counts.</li>"}</ul></div>
    <div><div class="k">WHAT TO FIX FIRST</div><ol class="fix">{"".join(f"<li><b>{a}</b><span>{b}</span></li>" for a, b in fixes) or "<li><b>Nothing urgent</b><span>No title words or data errors found.</span></li>"}</ol></div>
  </div>
  <div class="cols" style="margin-top:14px">
    <div><div class="k">ADS ON PAGE 1 · {sum(1 for r in k["rows"] if r.get("sponsored"))}</div>{_rows_table(k["rows"], asin, True)}</div>
    <div><div class="k">TOP 5 FREE LISTINGS</div>{_rows_table(k["rows"], asin, False, 5)}</div>
  </div>
</section>''')
    changes = ""
    if prev:
        items = []
        if prev["me"]["title"] != me["title"]:
            items.append(f'<li><b>Your title changed:</b> “{e(prev["me"]["title"])}” → “{e(me["title"])}”.</li>')
        if prev["me"].get("reviews") != me.get("reviews"):
            items.append(f'<li><b>Reviews:</b> {prev["me"].get("reviews") or 0:,} → {me.get("reviews") or 0:,}.</li>')
        pk = {k["keyword"]: k for k in prev["keywords"]}
        for k in result["keywords"]:
            if k["keyword"] in pk:
                a = ad_label(pk[k["keyword"]]["rows"], asin)[1]; b = ad_label(k["rows"], asin)[1]
                old_ads = {r["asin"] for r in pk[k["keyword"]]["rows"] if r.get("sponsored")}
                new_ads = [r for r in k["rows"] if r.get("sponsored") and r["asin"] not in old_ads and r["asin"] != asin]
                items.append(f'<li><b>“{e(k["keyword"])}”:</b> {e(a)} → {e(b)}. New ads: {", ".join(e(brand_from_title(r["title"])) for r in new_ads) or "none"}.</li>')
        changes = f'<section class="card"><div class="k">WHAT CHANGED SINCE {e(prev["as_of"][:16].replace("T", " "))} UTC</div><ul class="chg">{"".join(items) or "<li>Nothing changed.</li>"}</ul></section>'
    else:
        changes = '<section class="card"><div class="k">WHAT CHANGED</div><p class="kwd">First run for this product. Run it again next week to see a before/after.</p></section>'
    check_rows = "".join(f'<tr><td>{a}</td><td><b>{e(b)}</b></td><td class="mut">{c}</td><td>{_pill(d)}</td></tr>' for a, b, c, d in check)
    head = f'''<section class="rp-head card">
  {f'<img src="{e(me["image_url"])}" alt="">' if me.get("image_url") else "<div></div>"}
  <div><div class="k">YOUR PRODUCT · {asin} · LIVE RUN {e(result["as_of"][:16].replace("T", " "))} UTC</div><h2>{e(me["title"])}</h2>
    <div class="facts"><span>{me["rating"]} stars · {format(me["reviews"] or 0, ",")} reviews</span><span>{e(str(me["price"] or ""))}</span><span>{result["credits"]} credits · {result["seconds"]} s</span></div></div>
  <div class="vlist">{"".join(f'<div><span class="dot {vc}"></span><b>{vt}</b> · “{e(kw)}”<br><span class="mut">{lt}</span></div>' for kw, vc, vt, lc, lt in verdicts)}</div>
</section>
<section class="card"><div class="k">A · AMAZON ADS’ CHECKLIST</div><table class="t"><thead><tr><th>Item</th><th>Yours</th><th>Bar</th><th></th></tr></thead><tbody>{check_rows}</tbody></table></section>'''
    return head + "".join(blocks) + changes + '<div class="madewith">made with <b>Pre-Ad Check</b> · data from Datawebot</div>'
