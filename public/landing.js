/* Landing page: replays the saved HydroMATE check (Amazon US, read 2 Dec 2026, data/sample-hydromate).
   Every number below comes from that check's result; nothing is made up for the demo. */
(() => {
  const $ = (s) => document.querySelector(s);
  const sim = $('#sim');
  if (!sim) return;

  // page-1 slots in order: me = this pack, oa = its brand's ad, oo = its brand free, ad = other brand's ad, og = other free, e = not captured
  const row = (s) => s.split(' ');
  const K = [
    { kw: 'liquid iv', type: 'Rival’s brand name', act: 'hold',
      grid: row('ad ad ad ad og og og e og og ad ad oa ad og og og og ad ad ad ad og og og og og og e og og og og og og og og og og og og og og og og og og og'),
      spot: 'Your spot: <b>not on page 1</b> · HydroMATE buys ad #13 for another pack',
      cmp: [['A+ or Brand Story', 'None', '8 of 9 have one', 'gap'], ['Images', '7', 'all have 9', 'gap'],
            ['Reviews', '12,503', 'median 11.2k', 'par'], ['Star rating', '4.4', 'median 4.7', 'gap']],
      say: 'You pay for ads on a rival’s name, but your page is weaker than theirs. Fix the page before spending more here.',
      fix: 'Start with: add a Brand Story (8 of 9 winners have one)' },
    { kw: 'electrolyte powder packets', type: 'Broad search', act: 'hold',
      grid: row('og '.repeat(48).trim()),
      spot: 'Your spot: <b>not on page 1</b> · no ad, not in the 48 free results',
      cmp: [['A+ or Brand Story', 'None', '8 of 10 have one', 'gap'], ['Images', '7', 'median 8', 'gap'],
            ['Video', '2', '4 of 10 have one', 'ahead'], ['Star rating', '4.4', 'median 4.6', 'gap']],
      say: 'You’re not on page 1, and your page is weaker than the winners. Fix the page before running ads.',
      fix: 'Start with: add a Brand Story (7 of 10 winners have one)' },
    { kw: 'hydromate', type: 'Your brand name', act: 'test',
      grid: row('oa oa oa oa e me oo e oo oo e oo oo oo oo oo e oo oo oo oo oo oo e ad ad oo og og oo og og og og og og ad og og oo og og og og og og og og'),
      spot: 'Your spot: <b>free #2</b> · HydroMATE also buys ads #1–4 for other packs',
      cmp: null,
      say: 'People searching your brand already see this pack for free. Lower your brand bid a little and see if sales hold.',
      fix: 'Lower brand bids a little for 7 days' },
  ];
  const ACT = { hold: 'HOLD', test: 'TEST' };
  const VERD = { gap: 'Gap', ahead: 'You’re ahead', par: 'On par' };

  const kws = $('#sim-kws'), grid = $('#sim-grid'), step = $('#sim-step'), spot = $('#sim-spot'),
        cmp = $('#sim-cmp'), verdict = $('#sim-verdict'), sum = $('#sim-sum'), replay = $('#sim-replay');
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const esc = (t) => t.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

  const tabs = K.map((k, i) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'sim-kw'; b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', 'false');
    b.innerHTML = '<span class="sim-kwt">' + esc(k.type) + '</span><span class="sim-kwn">“' + esc(k.kw) + '”</span><span class="sim-kwa"></span>';
    b.addEventListener('click', () => { stop(); paint(i, true); });
    kws.appendChild(b); return b;
  });
  for (let i = 0; i < 48; i++) { const li = document.createElement('li'); li.className = 's'; grid.appendChild(li); }
  const cells = [...grid.children];

  let timers = [], played = new Set();
  const later = (ms, f) => timers.push(setTimeout(f, ms));
  function stop() { timers.forEach(clearTimeout); timers = []; }

  function mark(i) {
    played.add(i);
    const a = tabs[i].querySelector('.sim-kwa');
    a.className = 'sim-kwa act ' + K[i].act; a.innerHTML = '<b>' + ACT[K[i].act] + '</b>';
  }

  // draw keyword i; instant = no animation (clicks, reduced motion)
  function paint(i, instant) {
    const k = K[i];
    tabs.forEach((t, j) => t.setAttribute('aria-selected', String(j === i)));
    sum.hidden = true; sim.classList.remove('done');
    step.innerHTML = 'Reading page 1 of <b>“' + esc(k.kw) + '”</b> on Amazon US';
    spot.innerHTML = ''; cmp.innerHTML = ''; verdict.innerHTML = '';
    cells.forEach((c) => { c.className = 's'; });
    const fill = () => cells.forEach((c, j) => { c.className = 's ' + k.grid[j] + ' in'; });
    const rows = () => {
      if (!k.cmp) return '<p class="sim-own">Your own brand name: no comparison, because the winners here are your own packs.</p>';
      return '<div class="sim-ch"><span>Criterion</span><span>You</span><span>Top 10 free</span><span></span></div>' +
        k.cmp.map((r) => '<div class="sim-row"><span>' + r[0] + '</span><b>' + r[1] + '</b><span>' + r[2] + '</span><em class="v ' + r[3] + '">' + VERD[r[3]] + '</em></div>').join('');
    };
    const call = () => '<span class="act big ' + k.act + '"><b>' + ACT[k.act] + '</b></span><div><p>' + esc(k.say) + '</p><small>' + esc(k.fix) + '</small></div>';

    if (instant) {
      fill(); spot.innerHTML = k.spot; cmp.innerHTML = rows(); verdict.innerHTML = call(); mark(i);
      if (played.size === K.length) summary();
      return;
    }
    cells.forEach((c, j) => later(60 + j * 26, () => { c.className = 's ' + k.grid[j] + ' in'; }));
    later(1500, () => { spot.innerHTML = k.spot; spot.classList.add('pop'); });
    later(2100, () => {
      step.innerHTML = k.cmp ? 'Comparing your page with the top 10 free listings' : 'Checking your own brand name';
      cmp.innerHTML = rows();
      [...cmp.querySelectorAll('.sim-row, .sim-own')].forEach((r, j) => { r.style.animationDelay = (j * 180) + 'ms'; r.classList.add('pop'); });
    });
    later(k.cmp ? 3500 : 2800, () => { verdict.innerHTML = call(); verdict.firstChild.classList.add('stamp'); mark(i); step.innerHTML = 'Call for <b>“' + esc(k.kw) + '”</b>'; });
  }

  function summary() {
    sim.classList.add('done');
    sum.innerHTML = '<p><b>Hold on 2 keywords and test on 1.</b> Pause bids on 2 keywords until the page is fixed, and try a cheaper brand bid on the third.</p>' +
      '<ol><li>Add A+ content or a Brand Story</li><li>Add product images (you have 7)</li><li>Hold bids on “electrolyte powder packets” and “liquid iv”</li><li>Lower bids a little for 7 days on “hydromate”</li></ol>' +
      '<button class="chipbtn" type="button" id="sim-full">Open the full result</button>';
    sum.hidden = false; replay.hidden = false;
    $('#sim-full').addEventListener('click', () => { const b = document.querySelector('[data-saved="hydromate"]'); if (b) b.click(); });
  }

  function play() {
    stop(); played = new Set(); replay.hidden = true;
    tabs.forEach((t) => { t.querySelector('.sim-kwa').className = 'sim-kwa'; t.querySelector('.sim-kwa').innerHTML = ''; });
    const per = [5400, 5400, 4400];
    let t = 0;
    K.forEach((_, i) => { later(t, () => paint(i, false)); t += per[i]; });
    later(t - 600, summary);
  }
  replay.addEventListener('click', play);

  if (still) { K.forEach((_, i) => paint(i, true)); paint(0, true); summary(); }
  else if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { io.disconnect(); play(); } }, { threshold: 0.35 });
    io.observe(sim);
  } else play();

  // the bottom call to action brings the visitor back to the form
  const toForm = () => {
    $('#form').scrollIntoView({ behavior: still ? 'auto' : 'smooth', block: 'center' });
    setTimeout(() => $('#url').focus({ preventScroll: true }), still ? 0 : 450);
  };
  const go = $('#lp-go'); if (go) go.addEventListener('click', toForm);
  const jump = document.querySelector('.lp-jump'); if (jump) jump.addEventListener('click', (e) => { e.preventDefault(); toForm(); });
})();
