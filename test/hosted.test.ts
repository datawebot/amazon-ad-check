// Hosted mode (HOSTED=1): no server key is ever used, visitors bring their own, and a key never shows up in what comes back.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { serveStatic } from "@hono/bun";
import { createApp } from "../src/app.ts";
import { listenOn } from "../src/config.ts";
import { hasServerKey, serverKey } from "../src/datawebot.ts";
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
