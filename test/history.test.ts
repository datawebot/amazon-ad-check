// Saved reports and lasting sign-in (src/history.ts): reports go to the visitor's Datawebot account with their own key,
// and the refresh token stays in an HttpOnly cookie the page's scripts can't read.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { serveStatic } from "@hono/bun";
import { createApp } from "../src/app.ts";
import { CLIENT_ID, COOKIE } from "../src/history.ts";
import { ROOT } from "../src/paths.ts";

const KEY = "dwb_visitorKEY9876543210abcdef";
const RUN = join(ROOT, "data", "runs-mvp", "B0B6KQMXHS", "20261203T063601_live");
const realFetch = globalThis.fetch;
type Call = { url: string; method: string; auth: string | null; body: string };
let calls: Call[] = [];
let stored: Record<string, any> = {};

/** api.datawebot.com (Amazon reads from the saved run, app reports in memory) and mcp.datawebot.com/token. */
function mockFetch(opts: { saveStatus?: number; tokenOk?: boolean } = {}) {
  calls = []; stored = {};
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const method = init?.method ?? "GET", auth = new Headers(init?.headers).get("authorization");
    const body = typeof init?.body === "string" ? init.body : init?.body instanceof URLSearchParams ? init.body.toString() : "";
    calls.push({ url, method, auth, body });
    if (url === "https://mcp.datawebot.com/token") {
      if (opts.tokenOk === false) return Response.json({ error: "invalid_grant" }, { status: 400 });
      return Response.json({ access_token: "dwb_" + "a".repeat(64), refresh_token: "dwr_" + "b".repeat(64), expires_in: 86400 });
    }
    const reports = /^https:\/\/api\.datawebot\.com\/v1\/app-reports(?:\/([a-f0-9-]{36})(\/delete)?)?(\?.*)?$/.exec(url);
    if (reports) {
      if (method === "POST" && !reports[1]) {
        if (opts.saveStatus) return Response.json({ error: { code: "x" } }, { status: opts.saveStatus });
        const b = JSON.parse(body), id = crypto.randomUUID();
        stored[id] = { id, ...b, created_at: "2027-01-02T03:04:05.000Z" };
        return Response.json({ id }, { status: 201 });
      }
      if (reports[2]) { delete stored[reports[1]!]; return Response.json({ deleted: true }); }
      if (reports[1]) return stored[reports[1]] ? Response.json(stored[reports[1]]) : Response.json({ error: {} }, { status: 404 });
      return Response.json({ reports: Object.values(stored).map(({ report: _r, ...rest }) => rest), next_cursor: null });
    }
    if (!url.startsWith("https://api.datawebot.com/")) return new Response("blocked in tests", { status: 599 });
    const req = JSON.parse(body || "{}");
    const file = req.capability === "product"
      ? join(RUN, `product_${/\/dp\/([A-Z0-9]{10})/.exec(req.url)![1]}.json`)
      : join(RUN, `search_${String(req.query).toLowerCase().trim().replace(/\s+/g, "-")}.json`);
    if (!existsSync(file)) return Response.json({ error: { code: "not_found", message: "no such page" } }, { status: 404 });
    return new Response(readFileSync(file, "utf8"), { status: 200 });
  }) as typeof fetch;
}

let hosted: string | undefined;
beforeEach(() => { hosted = process.env.HOSTED; process.env.HOSTED = "1"; });
afterEach(() => { if (hosted === undefined) delete process.env.HOSTED; else process.env.HOSTED = hosted; globalThis.fetch = realFetch; });

let n = 0;
const from = () => ({ "X-Forwarded-For": `192.0.2.${++n}` });
async function runCheck(app: ReturnType<typeof createApp>) {
  const r = await app.request("/api/mvp/check", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${KEY}`, ...from() },
    body: JSON.stringify({ url: "B0B6KQMXHS", keywords: ["hydromate", "liquid iv"] }) });
  const { job } = (await r.json()) as { job: string };
  for (let i = 0; i < 400; i++) {
    const j = (await (await app.request(`/api/mvp/job?id=${job}`, { headers: from() })).json()) as any;
    if (j.status !== "running") return j;
    await Bun.sleep(25);
  }
  throw new Error("job did not finish");
}

describe("saved reports", () => {
  test("a finished check is saved to the visitor's account, listed, reopened and deleted", async () => {
    mockFetch();
    const app = createApp(serveStatic);
    const j = await runCheck(app);
    expect(j.status).toBe("done");
    expect(j.report_id).toMatch(/^[a-f0-9-]{36}$/);
    const save = calls.find((c) => c.method === "POST" && c.url.endsWith("/v1/app-reports"))!;
    expect(save.auth).toBe(`Bearer ${KEY}`);
    const saved = JSON.parse(save.body);
    expect(saved.app).toBe("amazon-ad-check");
    expect(saved.title).toContain("HydroMATE");
    expect(saved.summary.keywords.map((k: any) => k.kw).sort()).toEqual(["hydromate", "liquid iv"]);
    expect(save.body).not.toContain(KEY);

    const list = (await (await app.request("/api/reports", { headers: { Authorization: `Bearer ${KEY}`, ...from() } })).json()) as any;
    expect(list.reports).toHaveLength(1);
    expect(list.reports[0].report).toBeUndefined();
    const open = await app.request(`/api/reports/${j.report_id}`, { headers: { Authorization: `Bearer ${KEY}`, ...from() } });
    const opened = (await open.json()) as any;
    expect(open.status).toBe(200);
    expect(opened.html).toContain("HydroMATE");
    expect(opened.keywords.sort()).toEqual(["hydromate", "liquid iv"]);
    const del = await app.request(`/api/reports/${j.report_id}/delete`, { method: "POST", headers: { Authorization: `Bearer ${KEY}`, ...from() } });
    expect(del.status).toBe(200);
    expect((await app.request(`/api/reports/${j.report_id}`, { headers: { Authorization: `Bearer ${KEY}`, ...from() } })).status).toBe(404);
  });

  test("a failed save never fails the check", async () => {
    mockFetch({ saveStatus: 503 });
    const j = await runCheck(createApp(serveStatic));
    expect(j.status).toBe("done");
    expect(j.report_id).toBeNull();
  });

  test("reports need the visitor's key", async () => {
    mockFetch();
    const r = await createApp(serveStatic).request("/api/reports", { headers: from() });
    expect(r.status).toBe(401);
  });
});

describe("lasting sign-in", () => {
  const page = { "Content-Type": "application/json", "X-Requested-With": "amazonadcheck" };
  const code = { code: "c".repeat(40), verifier: "v".repeat(43) };

  test("the refresh token goes only into an HttpOnly cookie for /api/auth", async () => {
    mockFetch();
    const r = await createApp(serveStatic).request("/api/auth/token", { method: "POST", headers: { ...page, ...from() }, body: JSON.stringify(code) });
    expect(r.status).toBe(200);
    const text = await r.text();
    expect(JSON.parse(text).access_token).toMatch(/^dwb_/);
    expect(text).not.toContain("dwr_");
    const cookie = r.headers.get("set-cookie")!;
    expect(cookie).toContain(`${COOKIE}=dwr_`);
    for (const part of ["HttpOnly", "Secure", "SameSite=Lax", "Path=/api/auth"]) expect(cookie).toContain(part);
    const sent = new URLSearchParams(calls.find((c) => c.url.endsWith("/token"))!.body);
    expect(sent.get("client_id")).toBe(CLIENT_ID);
    expect(sent.get("grant_type")).toBe("authorization_code");
  });

  test("refresh swaps the cookie for a new key; an ended sign-in clears it", async () => {
    mockFetch();
    const app = createApp(serveStatic);
    const cookie = `${COOKIE}=dwr_${"1".repeat(64)}`;
    const ok = await app.request("/api/auth/refresh", { method: "POST", headers: { ...page, Cookie: cookie, ...from() } });
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as any).access_token).toMatch(/^dwb_/);
    expect(ok.headers.get("set-cookie")).toContain(`${COOKIE}=dwr_${"b".repeat(64)}`);
    mockFetch({ tokenOk: false });
    const ended = await app.request("/api/auth/refresh", { method: "POST", headers: { ...page, Cookie: cookie, ...from() } });
    expect(ended.status).toBe(401);
    expect(ended.headers.get("set-cookie")).toMatch(new RegExp(`${COOKIE}=;.*Max-Age=0`));
  });

  test("auth routes refuse requests that don't come from the page's scripts", async () => {
    mockFetch();
    const r = await createApp(serveStatic).request("/api/auth/refresh", { method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: `${COOKIE}=dwr_${"1".repeat(64)}`, ...from() } });
    expect(r.status).toBe(403);
    expect(calls).toHaveLength(0);
  });
});
