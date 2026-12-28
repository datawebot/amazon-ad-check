// HTML for the product header, the view switcher and views A, B and C. Needs public/mvp.css; public/index.html wires the tabs.
import type { Json } from "./datawebot.ts";
import { comma, cut, esc as H, fixed, g, len, median, pyStr, title, truthy, wib } from "./py.ts";
import { ACT, type Act, ORDER, fmtUnits, rich, toWib } from "./rules.ts";

const ICONS: Record<string, string> = {
  go: '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>', hold: '<rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/>',
  test: '<path d="M9 3h6"/><path d="M10 3v6L4.5 18.5A2 2 0 0 0 6.3 21h11.4a2 2 0 0 0 1.8-2.5L14 9V3"/><path d="M7 15h10"/>',
  fix: '<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.4-.6-.6-2.4z"/>',
  skip: '<circle cx="12" cy="12" r="9"/><path d="M8 12h8"/>', notyet: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13"/><path d="M3 6h.01M3 12h.01M3 18h.01"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  scale: '<path d="M12 3v18"/><path d="M5 7h14"/><path d="m5 7-3 7a4 4 0 0 0 6 0z"/><path d="m19 7-3 7a4 4 0 0 0 6 0z"/>',
  img: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-5-5L5 21"/>',
  layers: '<path d="m12 2 10 5-10 5L2 7z"/><path d="m2 17 10 5 10-5"/><path d="m2 12 10 5 10-5"/>',
  star: '<path d="m12 2 3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21l1.2-6.8-5-4.9 6.9-1z"/>',
  bid: '<path d="M12 2v20"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  play: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m10 9 5 3-5 3z"/>', text: '<path d="M4 7V5h16v2"/><path d="M12 5v14"/><path d="M9 19h6"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>', arrow: '<path d="M7 17 17 7"/><path d="M7 7h10v10"/>',
  check: '<path d="M20 6 9 17l-5-5"/>', info: '<circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>',
};

function ic(n: string, s = 18): string {
  const p = ICONS[n];
  if (p === undefined) throw new Error(`no icon ${n}`);
  return `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
}

const pill = (a: Act, big = false) =>
  `<span class="act ${a}${big ? " big" : ""}">${ic(a, big ? 16 : 13)}<b>${ACT[a][0]}</b>${big ? `<small>${ACT[a][1]}</small>` : ""}</span>`;

function strip(k: Json, mini = false): string {
  const byp = new Map<number, Json>();
  for (const r of k.rows) byp.set(r.position, r);
  const top = byp.size ? Math.max(...byp.keys()) : 12;
  const n = Math.min(48, Math.max(12, Math.ceil(top / 12) * 12));
  const out: string[] = [];
  for (let pos = 1; pos <= n; pos++) {
    const r = byp.get(pos);
    if (!r) {
      out.push(`<li class="s e" title="Slot ${pos}: not captured">${mini ? "" : `<b>${pos}</b>`}</li>`);
      continue;
    }
    const cls = r.me ? "me" : r.ad && r.own ? "oa" : r.ad ? "ad" : r.own ? "oo" : "og";
    const tip = `Slot ${pos} · ${r.ad ? "Ad" : "Free #" + pyStr(r.free)} · ${r.brand}`;
    out.push(`<li class="s ${cls}" title="${H(tip)}">` + (mini ? "" : `<b>${pos}</b>${r.me ? "<i>YOU</i>" : ""}${r.ad ? "<em>AD</em>" : ""}`) + "</li>");
  }
  return `<ol class="strip${mini ? " mini" : ""}" aria-label="Page 1, slots 1 to ${n}">` + out.join("") + "</ol>";
}

function aiPanel(k: Json): string {
  const a = k.ai;
  if (!truthy(a)) return "";
  const lst = (xs: string[]) => xs.map((x) => `<li>${H(x)}</li>`).join("");
  return `<section class="panel aip"><div class="ph"><h3>${ic("text", 16)} AI draft</h3>`
    + `<span class="mut">Written by ${H(a.model || "an AI model")} from this check’s facts. It only reuses claims already on your page; check before you paste.</span></div>`
    + `<div class="aig"><div><div class="ail">New title · ${len(a.title)} of 75 characters · starts with your product name</div><p class="ait">${H(a.title)}</p>`
    + (a.highlights ? `<div class="ail">Item highlights · ${len(a.highlights)} of 125</div><p class="ait">${H(a.highlights)}</p>` : "")
    + `<p class="ain">${H(a.title_note)}</p></div>`
    + `<div><div class="ail">A+ modules to add</div><ol>${lst(a.aplus)}</ol></div>`
    + `<div><div class="ail">Photos to add</div><ol>${lst(a.photos)}</ol></div></div></section>`;
}

function marketLine(k: Json): string {
  const shown = (k.winners || []).map((w: Json) => w.bought).filter(truthy) as number[];
  if (!shown.length) return "";
  return `<p class="where"><b>Market:</b> the top ${k.winners.length} free listings sold ${fmtUnits(shown.reduce((a, b) => a + b, 0))} units last month `
    + '<span class="mut">(Amazon badges, not search volume)</span></p>';
}

function rereadNote(k: Json): string {
  const r = k.reads || {};
  return truthy(r.notes) ? `<p class="rr">${ic("refresh", 14)}<span>${H(r.notes.join(" "))}</span></p>` : "";
}

const legend = (brand: string) =>
  `<div class="leg"><span><i class="k me"></i>This pack</span><span><i class="k oa"></i>${H(brand)} ad</span><span><i class="k oo"></i>${H(brand)} free</span>`
  + '<span><i class="k ad"></i>Other brand ad</span><span><i class="k og"></i>Other free</span><span><i class="k e"></i>Not captured</span></div>';

type Tag = [string, string];

function dotrow(label: string, mine: number, vals: number[], lo: number, hi: number, fmt: (v: number) => string, tag: Tag, log = false, todo = ""): string {
  const f = log
    ? (v: number) => (Math.log10(Math.max(v, 1)) - Math.log10(lo)) / ((Math.log10(hi) - Math.log10(lo)) || 1)
    : (v: number) => (v - lo) / ((hi - lo) || 1);
  const c = (x: number) => Math.max(0, Math.min(1, x));
  const dots = vals.map((v) => `<i class="w" style="left:${fixed(c(f(v)) * 100, 1)}%"></i>`).join("");
  return `<div class="drow"><div class="dm">${label}</div><div class="track">${dots}<i class="you" style="left:${fixed(c(f(mine)) * 100, 1)}%"><span>${H(fmt(mine))}</span></i></div>`
    + `<div class="dtag ${tag[0]}">${H(tag[1])}</div><div class="ddo${tag[0] === "gap" && !todo.startsWith("Not a page fix") ? " act" : ""}">${H(todo)}</div></div>`;
}

function tagFor(gp: string, t: number, thr: number, n: number, ahead: number): Tag {
  if (t >= thr)
    return ["gap", ({ images: `${t} of ${n} have more`, rating: `${t} of ${n} rate higher`, reviews: `${t} of ${n} have more`, video: `${t} of ${n} have one` } as Record<string, string>)[gp]!];
  if (ahead >= thr) return ["ahead", gp !== "video" ? `ahead of ${ahead} of ${n}` : `${ahead} of ${n} have none`];
  return ["ok", "on par"];
}

const kfmt = (v: number) => (v >= 1000 ? `${fixed(v / 1000, 1)}k`.replace(".0k", "k") : comma(v));
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const pow10 = (e: number) => {
  let p = 1;
  for (let i = 0; i < e; i++) p *= 10;
  return p;
};

/** One row per criterion: you, the top 3 free listings, all the free winners, the verdict, and whether a page edit can fix it. */
function criteria(k: Json, P: Json): string {
  const cmp = k.cmp, ws: Json[] = k.winners;
  const n: number = cmp.n, t = cmp.t, thr: number = cmp.thr, gaps: string[] = cmp.gaps;
  const top = ws.slice(0, 3);
  const mi = P.images || 0, mr = P.rating || 0, mv = P.reviews || 0, mvid = P.videos || 0;
  const med = (xs: number[]) => (xs.length ? median(xs) : 0);
  const verdict = (gp: string, _beatYou: number, youBeat: number): Tag =>
    gaps.includes(gp) ? ["gap", "Gap"] : youBeat >= thr ? ["ahead", "You’re ahead"] : ["ok", "On par"];
  const imgs = ws.map((w) => w.images || 0), rts = ws.filter((w) => w.rating).map((w) => w.rating as number), rvs = ws.map((w) => w.reviews || 0);
  const rows: [string, string, string, string, Tag, string][] = [];
  rows.push(["A+ or Brand Story", rich(P) ? "Yes" : "None", `${top.filter(rich).length} of ${top.length} have one`,
    `${t.rich} of ${n} have one`, verdict("rich", t.rich, rich(P) ? n - t.rich : 0), "Yes, with Brand Registry"]);
  rows.push(["Images", pyStr(mi), top.map((w) => pyStr(w.images || 0)).join(" · "),
    (Math.min(...imgs) === Math.max(...imgs) ? `all have ${Math.min(...imgs)}` : `median ${g(med(imgs))} (${Math.min(...imgs)}–${Math.max(...imgs)})`) + ` · ${t.images} have more`,
    verdict("images", t.images, imgs.filter((v) => v < mi).length), "Yes"]);
  rows.push(["Video", pyStr(mvid), `${top.filter((w) => (w.videos || 0) > 0).length} of ${top.length} have one`,
    `${t.video} of ${n} have one`, verdict("video", t.video, mvid ? n - t.video : 0), "Yes"]);
  const tips: Json[] = cmp.tips || [];
  rows.push(["Title words", "–", "", tips.slice(0, 2).map(([w, c]) => `“${w}” in ${c} of ${n} titles`).join("; ") || "No word most winners share that you’re missing",
    tips.length ? ["gap", "Add"] : ["ok", "On par"], "Yes"]);
  rows.push(["Reviews", comma(mv), top.map((w) => kfmt(w.reviews || 0)).join(" · "),
    `median ${kfmt(Math.trunc(med(rvs)))} · ${t.reviews} have more`, verdict("reviews", t.reviews, rvs.filter((v) => v < mv).length), "No, grows with sales"]);
  rows.push(["Star rating", fixed(mr, 1), top.map((w) => fixed(w.rating || 0, 1)).join(" · "),
    rts.length ? `median ${fixed(med(rts), 1)} (${fixed(Math.min(...rts), 1)}–${fixed(Math.max(...rts), 1)}) · ${t.rating} rate higher` : "–",
    verdict("rating", t.rating, rts.filter((v) => v < mr).length), "No, comes from buyers"]);
  const shown = ws.map((w) => w.bought).filter(truthy) as number[];
  if (shown.length)
    rows.unshift(["Demand: sold in past month", fmtUnits(P.bought), top.map((w) => fmtUnits(w.bought)).join(" · "),
      `${fmtUnits(sum(shown))} in total · ${shown.length} of ${n} show it`, ["ctx", "Context"], "Not a page fix; not search volume"]);
  const trs = rows.map(([c, y, t3, t10, v, fx]) => `<tr class="${fx.startsWith("Yes") ? "fixable" : "slowrow"}"><td><b>${H(c)}</b></td><td class="num">${H(y)}</td><td class="num">${H(t3) || "–"}</td>`
    + `<td>${H(t10)}</td><td><span class="vd ${v[0]}">${H(v[1])}</span></td><td class="fx">${H(fx)}</td></tr>`).join("");
  return `<section class="panel"><div class="ph"><h3>By criterion: you vs the top 3 and the top ${n} free listings</h3>`
    + `<p class="src">Top ${n} = the first ${n} free (not ad) listings on page 1 of “${H(k.kw)}”, read from each product page in this check.</p>`
    + `<span class="mut">Gap = ${thr} of ${n} winners have it and you don’t · Demand = Amazon’s “bought in past month” badges, rounded down, all sales sources</span></div>`
    + `<div class="tscroll"><table class="wt crit"><thead><tr><th>Criterion</th><th>You</th><th>Top 3</th><th>Top ${n}</th><th>Verdict</th><th>Fix on the page?</th></tr></thead>`
    + `<tbody>${trs}</tbody></table></div></section>`;
}

function evidence(k: Json, P: Json, brand: string): [string, string] {
  const cmp = k.cmp, ws: Json[] = k.winners;
  if (!cmp) return ["", ""];
  const n: number = cmp.n, t = cmp.t, thr: number = cmp.thr;
  const imgs = ws.map((w) => w.images || 0), rts = ws.filter((w) => w.rating).map((w) => w.rating as number);
  const rvs = ws.map((w) => w.reviews || 0), vds = ws.map((w) => w.videos || 0);
  const mi = P.images || 0, mr = P.rating || 0, mv = P.reviews || 0, mvid = P.videos || 0;
  const rlo = Math.floor((Math.min(...rts, mr || 5) - 0.1) * 2) / 2;
  const vlo = pow10(Math.floor(Math.log10(Math.max(1, Math.min(...rvs, mv || 1)))));
  const vhi = pow10(Math.ceil(Math.log10(Math.max(10, Math.max(...rvs, mv)))));
  const medI = imgs.length ? median(imgs) : 0;
  const tImg = tagFor("images", t.images, thr, n, imgs.filter((v) => v < mi).length), tRt = tagFor("rating", t.rating, thr, n, rts.filter((v) => v < mr).length);
  const tRv = tagFor("reviews", t.reviews, thr, n, rvs.filter((v) => v < mv).length);
  const tVd: Tag = cmp.gaps.includes("video") ? ["gap", `${t.video} of ${n} have one`]
    : mvid && n - t.video >= thr ? ["ahead", `${n - t.video} of ${n} have none`] : ["ok", "on par"];
  const nothing = "Nothing to do";
  const rows = [
    dotrow("Images", mi, imgs, 0, Math.max(...imgs, mi) + 1, pyStr, tImg, false, tImg[0] === "gap" ? `Add images: winners have ${g(medI)} (median)` : nothing),
    dotrow("Rating", mr, rts, rlo, 5.0, (v) => fixed(v, 1), tRt, false, tRt[0] === "gap" ? "Not a page fix: comes from buyers" : nothing),
    dotrow("Reviews", mv, rvs, vlo, vhi, comma, tRv, true, tRv[0] === "gap" ? "Not a page fix: grows with sales" : nothing),
    dotrow("Videos", mvid, vds, 0, Math.max(...vds, mvid, 1) + 1, pyStr, tVd, false, tVd[0] === "gap" ? "Add a product video" : nothing),
  ];
  const youRich = rich(P);
  const richRow = `<div class="rich"><b>A+ or Brand Story</b><span class="rdots">${ws.map((w) => (rich(w) ? "<i class=on></i>" : "<i></i>")).join("")}</span>`
    + `<span>${t.rich} of ${n} winners · ${youRich ? "<b class=yes>you have one</b>" : "<b class=no>you have none</b>"}</span>`
    + `${cmp.gaps.includes("rich") ? "<span class=ddo-act>→ Add A+ content or a Brand Story (needs Brand Registry)</span>" : ""}</div>`;
  const short = (s: string) => H(cut(s, 64)) + (len(s) > 64 ? "…" : "");
  const trs = ws.map((w) => `<tr><td class="num">#${w.free}</td><td><b>${H(w.brand)}</b><span>${short(w.title)}</span></td>`
    + `<td class="num">${fixed(w.rating || 0, 1)}</td><td class="num">${comma(w.reviews || 0)}</td><td class="num${(w.images || 0) > mi ? " hi" : ""}">${pyStr(w.images || 0)}</td>`
    + `<td class="num">${pyStr(w.videos || 0)}</td><td class="c">${rich(w) ? ic("check", 14) : "–"}</td></tr>`).join("");
  const meFree = k.pos.free ? `#${k.pos.free}` : "–";
  const meTr = `<tr class="me"><td class="num">${meFree}</td><td><b>You · ${H(brand)}</b><span>${short(P.title)}</span></td><td class="num">${fixed(mr, 1)}</td>`
    + `<td class="num">${comma(mv)}</td><td class="num">${pyStr(mi)}</td><td class="num">${pyStr(mvid)}</td><td class="c">${youRich ? ic("check", 14) : "–"}</td></tr>`;
  return [criteria(k, P), `<details class="morew"><summary>${ic("arrow", 14)} Show every winner: the ${n} free listings, one by one</summary>`
    + `<section class="panel"><div class="ph"><h3>You vs the ${n} free winners</h3>`
    + `<p class="src">Each grey dot is one of the top ${n} free listings for “${H(k.kw)}” on Amazon US; orange is your product. `
    + `Images, videos, rating, reviews and A+ come from each listing’s product page, read in this check.</p><span class="mut">A gap = 60% of winners have it and you don’t (${thr} of ${n})</span></div>`
    + rows.join("") + richRow + '<div class="leg"><span><i class="k you"></i>This pack</span><span><i class="k win"></i>A winner</span><span>Reviews on a log scale</span></div></section>'
    + `<section class="panel"><div class="ph"><h3>The winners, one by one</h3><span class="mut">Images above yours are in red</span></div>`
    + `<div class="tscroll"><table class="wt"><thead><tr><th>Free</th><th>Listing</th><th>Rating</th><th>Reviews</th><th>Images</th><th>Videos</th><th>A+ / Story</th></tr></thead>`
    + `<tbody>${meTr}${trs}</tbody></table></div></section></details>`];
}

export function render(res: Json): string {
  const P = res.product, ks: Json[] = res.keywords, brand: string = res.brand, S = res;
  const cnt: Record<Act, number> = S.counts;
  const when = res.as_of ? toWib(res.as_of) : null;
  const whenS = when !== null ? wib(when) : "–";
  const facts = [`<span>${res.asin}</span>`, `<span>${fixed(P.rating || 0, 1)}★ · ${comma(P.reviews || 0)} reviews</span>`,
    `<span>${pyStr(P.images)} images</span>`, `<span>${pyStr(P.videos)} videos</span>`,
    rich(P) ? '<span class="good">Has A+ or Brand Story</span>' : '<span class="bad">No A+ or Brand Story</span>'];
  if (P.availability && !P.availability.toLowerCase().startsWith("in stock")) facts.push(`<span class="bad">${H(cut(P.availability, 40))}</span>`);
  const img = P.image_url || "";
  const mode = res.mode === "live" ? "Live read" : H(res.label || "Saved data");
  const imgHtml = img ? `<img src="${H(img)}" alt="Product photo">` : "<span></span>";
  let head = `<div class="prod">${imgHtml}<div><div class="eyebrow">Your product · ${H(brand)}</div>`
    + `<h1>${H(P.title)}</h1><div class="facts">${facts.join("")}</div></div>`
    + `<div class="runmeta"><span class="mode ${res.mode}">${mode}</span><br>Amazon US · read <b>${whenS}</b><br>`
    + `${P.location ? "Delivery to " + H(P.location) + "<br>" : ""}${ks.length} keyword${ks.length > 1 ? "s" : ""} · ${pyStr(res.credits)} credits`
    + `${res.mode === "live" ? " · " + pyStr(res.seconds) + " s" : ""}</div></div>`
    + `<p class="trust">${ic("check", 15)} One read of each page. In our overnight test (122 reads of 3 searches, 2–3 Dec 2026) `
    + "the to-do list stayed the same in every read; winners in slots 6–10 change from read to read.</p>";
  if (truthy(res.keywords_failed))
    head += `<p class="warn">${ic("info", 15)} Couldn’t read ${(res.keywords_failed as string[]).map((x) => "“" + H(x) + "”").join(", ")} this time; run again to include it.</p>`;
  if (truthy(res.keywords_thin))
    head += `<p class="warn">${ic("info", 15)} No advice for ${(res.keywords_thin as string[]).map((x) => "“" + H(x) + "”").join(", ")}: too few of the winners’ pages could be read. Run it again in a few minutes.</p>`;
  const nav = '<nav class="views" role="tablist" aria-label="Views">'
    + `<button class="vtab" type="button" role="tab" data-v="a"><span class="l">A</span>${ic("list", 16)}<span class="full">Action plan</span><span class="short">Plan</span></button>`
    + `<button class="vtab" type="button" role="tab" data-v="b"><span class="l">B</span>${ic("grid", 16)}<span class="full">Decision board</span><span class="short">Board</span></button>`
    + `<button class="vtab" type="button" role="tab" data-v="c"><span class="l">C</span>${ic("scale", 16)}<span class="full">You vs winners</span><span class="short">Winners</span></button></nav>`;

  // ---- A
  const tally = ORDER.filter((a) => cnt[a] || ["hold", "go", "test"].includes(a))
    .map((a) => `<span class="t ${a}${!cnt[a] ? " zero" : ""}">${ic(a, 16)}<b>${cnt[a]}</b>${title(ACT[a][0])}</span>`).join("");
  const tasks = (S.tasks as string[][]).map((t, i) => `<li><label class="task"><input type="checkbox" data-task="${res.asin}-${i}"><span class="tbox">${ic("check", 14)}</span>${ic(t[0]!, 18)}`
    + `<span><b>${H(t[1])}</b><small>${H(t[2])}</small></span></label></li>`).join("");
  const aCard = (k: Json) => {
    const first = k.todo.length ? k.todo[0] : ["info", "Nothing to change", ""];
    return `<article class="kcard ${k.act}"><div class="kc-top">${pill(k.act)}<span class="kty">${H(k.kind_label)}</span></div>`
      + `<h3>${H(k.kw)}</h3><p class="why1">${H(k.head)}</p><p class="where"><b>Your spot:</b> ${H(k.spot)}</p>${marketLine(k)}${strip(k, true)}${rereadNote(k)}`
      + `<p class="fix1">${ic(first[0], 16)}<span><b>${H(first[1])}</b></span></p>`
      + `<a class="link" href="#c-${k.id}">See the evidence ${ic("arrow", 14)}</a></article>`;
  };
  const blines = (S.lines as [Act, string][]).map(([a, t]) => `<li>${pill(a)}<span>${H(t)}</span></li>`).join("");
  const viewA = `<div class="banner"><div><div class="eyebrow light">Your Day 1 check</div><h2>${H(S.headline)}</h2><ul class="blines">${blines}</ul></div><div class="tally">${tally}</div></div>`
    + `<div class="agrid"><section class="panel tasks"><div class="ph"><h3>Your to-do</h3><span class="mut taskcount">0 of ${S.tasks.length} done</span></div>`
    + `<ol class="tasklist">${tasks}</ol>${S.slow ? "<p class=slow>" + ic("info", 14) + "<span>" + H(S.slow) + "</span></p>" : ""}<p class="next">${ic("refresh", 15)} Run the check again after your fixes to see what changed</p></section>`
    + `<section class="kcol"><div class="ph"><h3>Keywords</h3><span class="mut">most urgent first · boxes = page 1, in order</span></div>${legend(res.brand)}${ks.map(aCard).join("")}</section></div>`;

  // ---- B
  const chips = (qs: Act[]) => ks.filter((k) => qs.includes(k.act))
    .map((k) => `<a class="bchip ${k.act}" href="#c-${k.id}">${ic(k.act, 14)}<span>${H(k.kw)}</span>${ic("arrow", 12)}</a>`).join("")
    || '<span class="empty">No keyword here</span>';
  const ny = ks.filter((k) => k.act === "notyet");
  const nyHtml = ny.length
    ? `<div class="notyet has">${ic("notyet", 15)}<div><b>Not yet</b>: below Amazon’s basics (${H((res.floor as string[][]).map((x) => x[1]!.toLowerCase()).join(", "))}). `
      + `<div class="nychips">${chips(["notyet"])}</div></div></div>`
    : `<div class="notyet">${ic("info", 15)} <span><b>Not yet</b> goes below the board: under 5 reviews, a rating under 3.5, fewer than 4 images or 3 bullets, or out of stock. No keyword is there.</span></div>`;
  const has = (qs: Act[]) => (ks.some((k) => qs.includes(k.act)) ? " has" : " none");
  const viewB = `<div class="board"><div class="axis-y"><span>Your page vs the winners</span></div><div class="bwrap">
<div class="bhead"><span></span><span>Not showing up for free</span><span>Already showing up for free</span></div>
<div class="brow"><span class="rlab">Page ready</span><div class="qd go${has(["go"])}"><div class="qh">${pill("go")}<p>Run ads</p></div>${chips(["go"])}</div>
<div class="qd test${has(["test", "skip"])}"><div class="qh"><span class="pills">${pill("test")}${pill("skip")}</span><p>Test a lower bid, or no ad needed</p></div>${chips(["test", "skip"])}</div></div>
<div class="brow"><span class="rlab">Page weaker</span><div class="qd hold${has(["hold"])}"><div class="qh">${pill("hold")}<p>Fix the page, then run ads</p></div>${chips(["hold"])}</div>
<div class="qd fix${has(["fix"])}"><div class="qh">${pill("fix")}<p>Fix the page, ads can wait</p></div>${chips(["fix"])}</div></div>${nyHtml}</div></div>
<p class="bnote">Page ready = no gap against the keyword’s top 10 free listings. Free = in the free (organic) results on page 1, or likely hidden behind your own ad.</p>`;

  // ---- C
  const cPanel = (k: Json) => {
    const todo = (k.todo as string[][]).map((t) => `<li>${ic(t[0]!, 18)}<div><b>${H(t[1])}</b><span>${H(t[2])}</span>`
      + (t.length > 3 ? `<a class="tlink" href="${H(t[3])}" target="_blank" rel="noopener">Amazon’s A+ guide ↗</a>` : "") + "</div></li>").join("");
    const doPanel = `<section class="panel do"><div class="ph"><h3>Do this</h3></div><ol class="todo">${todo}</ol>`
      + `${k.slow ? "<p class=slow>" + ic("info", 14) + "<span>" + H(k.slow) + "</span></p>" : ""}</section>`;
    const page1 = `<section class="panel"><div class="ph"><h3>Page 1 right now</h3><span class="mut">${H(k.where)}</span></div>`
      + `${strip(k)}${legend(brand)}${rereadNote(k)}</section>`;
    const ai = aiPanel(k), [crit, more] = evidence(k, P, brand);
    const top = ai ? `<div class="cgrid">${doPanel}${ai}</div>${crit}${page1}` : `<div class="cgrid">${doPanel}${page1}</div>${crit}`;
    return `<div class="cpanel" data-k="${k.id}" hidden><div class="chead">${pill(k.act, true)}<div><div class="eyebrow">${H(k.kind_label)} · ${H(k.kw)}</div>`
      + `<h2>${H(k.head)}</h2></div></div>${top}${more}<p class="cnote">${ic("info", 15)} ${H(k.note)}</p></div>`;
  };
  const kwtabs = ks.map((k) => `<a class="kwtab" href="#c-${k.id}" data-k="${k.id}">${ic(k.act, 13)}${H(k.kw)}</a>`).join("");
  const viewC = `<div class="kwtabs" role="tablist" aria-label="Keyword">${kwtabs}</div>${ks.map(cPanel).join("")}`;
  const foot = `<p class="foot">From ${res.mode === "live" ? "a live" : "saved"} Datawebot read of Amazon US: the search page for each keyword and the product pages of `
    + "this listing and the free winners. A snapshot: results can change by time and delivery address. A missing A+ or Brand Story counts as a gap against the winners, "
    + "not a failed Amazon requirement. Where you already show up for free we suggest a small test, never “stop paying”.</p>";
  return head + nav + `<section class="view" id="view-a">${viewA}</section><section class="view" id="view-b" hidden>${viewB}</section>`
    + `<section class="view" id="view-c" hidden>${viewC}</section>` + foot;
}

/** "%-d %b, %H:%M WIB" for the Last live check button, or "" */
export function whenWib(iso: unknown): string {
  const ms = toWib(iso || "");
  return ms === null ? "" : wib(ms, false, ", ");
}
