// Hosted mode (HOSTED=1): no server key is ever used, visitors bring their own, and a key never shows up in what comes back.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { serveStatic } from "@hono/bun";
import { createApp } from "../src/app.ts";
import { listenOn } from "../src/config.ts";
import { hasServerKey, serverKey } from "../src/datawebot.ts";
import { runCheck } from "../src/check.ts";
import { BUSY, LiveFetcher } from "../src/fetchers.ts";
import { ROOT, RUNS } from "../src/paths.ts";

const SERVER_KEY = "dwb_SERVERSIDEsecret0123456789";
const VISITOR_KEY = "dwb_visitorKEY9876543210abcdef";
const OR_KEY = "sk-or-SERVERSIDEopenrouter";
const RUN = join(ROOT, "data", "runs-mvp", "B0B6KQMXHS", "20261203T063601_live");

const ENV = ["HOSTED", "PORT", "HOST", "DATAWEBOT_API_KEY", "OPENROUTER_API_KEY", "CLIENT_IP_HEADER"] as const;
let saved: Record<string, string | undefined> = {};
const realFetch = globalThis.fetch;
type Call = { url: string; auth: string | null; body: string };
let calls: Call[] = [];

/** Stands in for api.datawebot.com, answering from the saved live run in the repo. Records every outgoing call. */
function mockFetch(answer?: (c: Call) => Response | undefined) {
  calls = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const auth = new Headers(init?.headers).get("authorization");
    const body = typeof init?.body === "string" ? init.body : "";
    const c = { url, auth, body };
    calls.push(c);
    const custom = answer?.(c);
    if (custom) return custom;
    if (!url.startsWith("https://api.datawebot.com/")) return new Response("blocked in tests", { status: 599 });
    const req = JSON.parse(body || "{}");
    const file = req.capability === "product"
      ? join(RUN, `product_${/\/dp\/([A-Z0-9]{10})/.exec(req.url)![1]}.json`)
      : join(RUN, `search_${String(req.query).toLowerCase().trim().replace(/\s+/g, "-")}.json`);
    if (!existsSync(file)) return Response.json({ error: { code: "not_found", message: "no such page" } }, { status: 404 });
    return new Response(readFileSync(file, "utf8"), { status: 200 });
  }) as typeof fetch;
}

const runDirs = () => (existsSync(join(RUNS, "B0B6KQMXHS")) ? readdirSync(join(RUNS, "B0B6KQMXHS")).sort() : []);

beforeEach(() => {
  saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
  for (const k of ENV) delete process.env[k];
});
afterEach(() => {
  for (const k of ENV) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
  globalThis.fetch = realFetch;
});

let ipN = 0;
const ip = () => `203.0.113.${++ipN}`;
const check = (app: ReturnType<typeof createApp>, opts: { key?: string; body?: unknown; ip?: string } = {}) =>
  app.request("/api/mvp/check", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Forwarded-For": `1.2.3.4, ${opts.ip ?? ip()}`,
      ...(opts.key ? { Authorization: `Bearer ${opts.key}` } : {}) },
    body: JSON.stringify(opts.body ?? { url: "https://www.amazon.com/dp/B0B6KQMXHS", keywords: ["hydromate", "liquid iv", "electrolyte powder packets"] }),
  });

async function waitJob(app: ReturnType<typeof createApp>, id: string) {
  for (let i = 0; i < 400; i++) {
    const r = await app.request(`/api/mvp/job?id=${id}`, { headers: { "X-Forwarded-For": "198.51.100.1" } });
    const txt = await r.text();
    const j = JSON.parse(txt);
    if (j.status !== "running") return { j, txt };
    await Bun.sleep(25);
  }
  throw new Error("job did not finish");
}

describe("listen address", () => {
  test("local default is 127.0.0.1:8766", () => expect(listenOn(["bun", "server.ts"], {})).toEqual({ hostname: "127.0.0.1", port: 8766 }));
  test("CLI port still works locally", () => expect(listenOn(["bun", "server.ts", "8770"], {})).toEqual({ hostname: "127.0.0.1", port: 8770 }));
  test("PORT (Cloud Run) binds 0.0.0.0", () => expect(listenOn(["bun", "server.ts"], { PORT: "8080" })).toEqual({ hostname: "0.0.0.0", port: 8080 }));
  test("HOSTED=1 binds 0.0.0.0", () => expect(listenOn(["bun", "server.ts"], { HOSTED: "1" })).toEqual({ hostname: "0.0.0.0", port: 8766 }));
  test("HOST overrides", () => expect(listenOn(["bun", "server.ts"], { PORT: "8080", HOST: "127.0.0.1" }).hostname).toBe("127.0.0.1"));
  test("bad port fails loudly", () => expect(() => listenOn(["bun", "server.ts", "nope"], {})).toThrow());
});

describe("server key", () => {
  test("used locally without HOSTED", () => {
    process.env.DATAWEBOT_API_KEY = SERVER_KEY;
    expect(serverKey()).toBe(SERVER_KEY);
    expect(hasServerKey()).toBe(true);
  });

  test("ignored with HOSTED=1", async () => {
    process.env.HOSTED = "1";
    process.env.DATAWEBOT_API_KEY = SERVER_KEY;
    expect(serverKey()).toBe("");
    expect(hasServerKey()).toBe(false);
    const app = createApp(serveStatic);
    const st = await app.request("/api/status");
    const txt = await st.text();
    expect(JSON.parse(txt)).toMatchObject({ hosted: true, key: false, ai: false });
    expect(txt).not.toContain(SERVER_KEY);
  });

  test("hosted live request without a key: clear 'add your key' error, no outgoing call", async () => {
    process.env.HOSTED = "1";
    process.env.DATAWEBOT_API_KEY = SERVER_KEY;
    mockFetch();
    const app = createApp(serveStatic);
    const r = await check(app);
    expect(r.status).toBe(401);
    const j = (await r.json()) as { field: string; error: string };
    expect(j.field).toBe("key");
    expect(j.error).toContain("Add your own Datawebot key");
    expect(j.error).toContain("https://www.datawebot.com");
    const s = await app.request("/api/mvp/suggest?url=B0B6KQMXHS", { headers: { "X-Forwarded-For": ip() } });
    expect(s.status).toBe(401);
    expect(calls).toHaveLength(0);
  });

  test("malformed visitor key is refused before any call", async () => {
    process.env.HOSTED = "1";
    mockFetch();
    const r = await check(createApp(serveStatic), { key: "not-a-key" });
    expect(r.status).toBe(401);
    expect(((await r.json()) as { field: string }).field).toBe("key");
    expect(calls).toHaveLength(0);
  });
});

describe("bring your own key (hosted)", () => {
  test("visitor key is used only for that check and never appears in the result", async () => {
    process.env.HOSTED = "1";
    process.env.DATAWEBOT_API_KEY = SERVER_KEY;
    process.env.OPENROUTER_API_KEY = OR_KEY;
    mockFetch();
    const before = runDirs();
    const app = createApp(serveStatic);
    const r = await check(app, { key: VISITOR_KEY });
    expect(r.status).toBe(200);
    const { job } = (await r.json()) as { job: string };
    const { j, txt } = await waitJob(app, job);
    expect(j.status).toBe("done");
    expect(j.html).toContain("HydroMATE");
    for (const k of [VISITOR_KEY, SERVER_KEY, OR_KEY]) expect(txt).not.toContain(k);
    expect(calls.length).toBeGreaterThan(3);
    for (const c of calls) {
      expect(c.url.startsWith("https://api.datawebot.com/")).toBe(true);   // no OpenRouter call in hosted mode
      expect(c.auth).toBe(`Bearer ${VISITOR_KEY}`);
      expect(c.body).not.toContain(VISITOR_KEY);
    }
    expect(runDirs()).toEqual(before);   // hosted checks are not saved to disk
  });

  test("a key echoed back in an error is scrubbed", async () => {
    process.env.HOSTED = "1";
    mockFetch(() => Response.json({ error: { code: "invalid_key", message: `bad key ${VISITOR_KEY}` } }, { status: 401 }));
    const app = createApp(serveStatic);
    const r = await check(app, { key: VISITOR_KEY, body: { url: "B0B6KQMXHS", keywords: ["hydromate"] } });
    const { job } = (await r.json()) as { job: string };
    const { j, txt } = await waitJob(app, job);
    expect(j.status).toBe("error");
    expect(txt).not.toContain(VISITOR_KEY);
  });
});

describe("abuse limits", () => {
  test("body size is capped", async () => {
    process.env.HOSTED = "1";
    const r = await check(createApp(serveStatic), { body: { url: "B0B6KQMXHS", keywords: ["x".repeat(8000)] } });
    expect(r.status).toBe(413);
  });

  test("1 to 3 short keywords", async () => {
    const app = createApp(serveStatic);
    expect((await check(app, { body: { url: "B0B6KQMXHS", keywords: ["a", "b", "c", "d"] } })).status).toBe(400);
    expect((await check(app, { body: { url: "B0B6KQMXHS", keywords: ["x".repeat(81)] } })).status).toBe(400);
    expect((await check(app, { body: { url: "B0B6KQMXHS", keywords: [] } })).status).toBe(400);
  });

  test("live requests are rate limited per IP", async () => {
    process.env.HOSTED = "1";
    const app = createApp(serveStatic);
    const who = ip();
    const codes: number[] = [];
    for (let i = 0; i < 8; i++) codes.push((await check(app, { ip: who })).status);
    expect(codes.slice(0, 6).every((c) => c === 401)).toBe(true);
    expect(codes[6]).toBe(429);
    expect((await check(app)).status).toBe(401);   // another visitor is not affected
  });
});

describe("demo mode (no key)", () => {
  test("page and example checks load in hosted mode", async () => {
    process.env.HOSTED = "1";
    const app = createApp(serveStatic);
    const page = await app.request("/");
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('id="dwkey"');
    const s = await app.request("/api/mvp/saved?name=hydromate");
    expect(s.status).toBe(200);
    expect(((await s.json()) as { html: string }).html).toContain("HydroMATE");
    const last = await app.request("/api/mvp/last");
    expect(last.status).toBe(200);
  });
});

describe("free account Job limit", () => {
  const LIMIT = 5;
  /** Stands in for an account that may run LIMIT Jobs at once; `down` product pages always fail. */
  function limited(down: (asin: string) => boolean = () => false) {
    let active = 0, peak = 0, refused = 0, others = 0;
    mockFetch();
    const base = globalThis.fetch;
    globalThis.fetch = (async (u: string, init?: RequestInit) => {
      const asin = /\/dp\/([A-Z0-9]{10})/.exec(String(init?.body))?.[1] ?? "";
      if (active + others >= LIMIT) {
        refused++;
        return Response.json({ error: { code: "job_limit", message: "Too many concurrent Jobs: 5 of 5 are still running; wait for one to finish." } }, { status: 429 });
      }
      peak = Math.max(peak, ++active);
      await Bun.sleep(15);
      active--;
      return asin && down(asin) ? Response.json({ error: { code: "not_found", message: "gone" } }, { status: 404 }) : base(u, init);
    }) as typeof fetch;
    return { peak: () => peak, refused: () => refused, busy: (n: number) => { others = n; } };
  }
  const KWS = ["hydromate", "liquid iv", "electrolyte powder packets"];
  const wait = BUSY.waitMs;
  afterEach(() => { BUSY.waitMs = wait; });

  test("every winner page is read, with no refusals", async () => {
    const acc = limited();
    const res = await runCheck("B0B6KQMXHS", KWS, new LiveFetcher(VISITOR_KEY + "a"), undefined, false);
    expect(acc.peak()).toBeLessThanOrEqual(LIMIT);
    expect(acc.refused()).toBe(0);
    for (const k of (res.keywords as any[]).filter((x) => x.kind !== "own")) expect(k.cmp.n).toBe(k.cmp.asked);
  });

  test("a read refused while other Jobs run is retried, not dropped", async () => {
    BUSY.waitMs = 10;
    const acc = limited();
    acc.busy(3);
    const res = await runCheck("B0B6KQMXHS", KWS, new LiveFetcher(VISITOR_KEY + "b"), undefined, false);
    expect(acc.refused()).toBeGreaterThan(0);
    for (const k of (res.keywords as any[]).filter((x) => x.kind !== "own")) expect(k.cmp.n).toBe(k.cmp.asked);
  });

  test("too few winner pages gives no advice instead of 'ready'", async () => {
    limited((a) => a !== "B0B6KQMXHS");
    const res = await runCheck("B0B6KQMXHS", KWS, new LiveFetcher(VISITOR_KEY + "c"), undefined, false);
    expect(res.keywords_thin).toEqual(["liquid iv", "electrolyte powder packets"]);
    expect((res.keywords as any[]).map((k) => k.kw)).toEqual(["hydromate"]);
    limited((a) => a !== "B0B6KQMXHS");
    await expect(runCheck("B0B6KQMXHS", ["liquid iv"], new LiveFetcher(VISITOR_KEY + "d"), undefined, false)).rejects.toThrow("Too few");
  });
});

describe("sign-in and step counts", () => {
  test("client document names itself and returns only to the app", async () => {
    const r = await createApp(serveStatic).request("/oauth-client.json");
    const d = (await r.json()) as { client_id: string; redirect_uris: string[] };
    expect(d.client_id).toBe("https://amazonadcheck.datawebot.dev/oauth-client.json");
    expect(d.redirect_uris).toEqual(["https://amazonadcheck.datawebot.dev/"]);
  });

  test("only known steps are logged, and only their tags", async () => {
    process.env.HOSTED = "1";
    const app = createApp(serveStatic), lines: string[] = [], log = console.log;
    const send = (b: unknown) => app.request("/api/event", { method: "POST", headers: { "Content-Type": "application/json", "X-Forwarded-For": ip() }, body: JSON.stringify(b) });
    console.log = (l: string) => { lines.push(l); };
    try {
      expect((await send({ event: "opened", source: "google", campaign: "a b<script>", email: "x@y.z" })).status).toBe(204);
      expect((await send({ event: "anything" })).status).toBe(400);
    } finally { console.log = log; }
    expect(lines.map((l) => JSON.parse(l))).toEqual([{ app: "amazon-ad-check", event: "opened", source: "google" }]);
  });

  test("an ended sign-in asks for a new one, and credits running out mid-check still links to the credit packs", async () => {
    process.env.HOSTED = "1";
    const app = createApp(serveStatic);
    const run = async (key: string, answer: (c: Call) => Response | undefined) => {
      mockFetch(answer);
      const { job } = (await (await check(app, { key, body: { url: "B0B6KQMXHS", keywords: ["liquid iv"] } })).json()) as { job: string };
      return (await waitJob(app, job)).j;
    };
    expect((await run(VISITOR_KEY + "e", () => Response.json({ error: { code: "unauthorized", message: "expired" } }, { status: 401 }))).field).toBe("key");
    const late = await run(VISITOR_KEY + "f", (c) => c.body.includes('"product"') && !c.body.includes("B0B6KQMXHS")
      ? Response.json({ error: { code: "insufficient_credits", message: "Out." } }, { status: 402 }) : undefined);
    expect(late.buy_url).toContain("view=billing");
  });

  test("running out of credits links to the credit packs", async () => {
    process.env.HOSTED = "1";
    mockFetch(() => Response.json({ error: { code: "insufficient_credits", message: "Not enough credits." } }, { status: 402 }));
    const app = createApp(serveStatic);
    const { job } = (await (await check(app, { key: VISITOR_KEY })).json()) as { job: string };
    expect((await waitJob(app, job)).j.buy_url).toBe("https://www.datawebot.com/dashboard?view=billing");
  });
});
