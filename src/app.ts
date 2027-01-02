// The Hono app: the page, the saved checks and live checks against Datawebot.
// Runtime-neutral: server.ts runs it on Bun, node.ts on Node.js; each passes its own static-file middleware.
//
// Keys. A live check uses the visitor's own Datawebot key, sent by the page in the Authorization header of that one request.
// It is used only for that check's calls to api.datawebot.com, then dropped: never logged, saved, or put in a result.
// Locally, without a visitor key, the server key (DATAWEBOT_API_KEY or the key file) is used as before.
// With HOSTED=1 there is no server key at all, and a live request without a visitor key gets a clear "add your key" error.
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { logger } from "hono/logger";
import { secureHeaders } from "hono/secure-headers";
import { aiOn } from "./ai.ts";
import { lastLive, runCheck } from "./check.ts";
import { hosted } from "./config.ts";
import { DWError, KEY_FILE, KEY_RE, codeOf, creditsLeft, hasServerKey, keyId, scrub, serverKey } from "./datawebot.ts";
import { LiveFetcher, UnknownSaved, savedSet } from "./fetchers.ts";
import { ROOT } from "./paths.ts";
import { type Json, errText, round, strip } from "./py.ts";
import { render, whenWib } from "./render.ts";
import { InputError, parseTarget } from "./rules.ts";
import { suggestKeywords } from "./suggest.ts";
import { APP_SLUG, finishSignIn, refreshSignIn, reportsCall, saveReport, signOut } from "./history.ts";

type Job = { status: "running" | "done" | "error"; steps: { msg: string; t: number }[]; phase: number; done?: number | null; total?: number;
  html?: string; credits?: number; seconds?: number; error?: string; buy_url?: string; field?: string; report_id?: string | null };
type ServeStatic = (o: { root: string }) => MiddlewareHandler;

export const GET_KEY = "https://www.datawebot.com";
export const BUY_CREDITS = "https://www.datawebot.com/dashboard?view=billing";
const OUT_OF_CREDITS = "Your Datawebot account doesn’t have enough credits for this check. Add credits, then run it again.";
const KEY_ENDED = "Datawebot didn’t accept this key. It may have expired: sign in again, or paste a current key.";
export const NEED_KEY = `Add your own Datawebot key (it starts with dwb_), or sign in with your email, to run a live check. Get a key at ${GET_KEY}. The example checks below are free.`;

/** The steps we count. One log line each: the step and the campaign tag, never an email, key, product, keyword or IP. */
const EVENTS = new Set(["opened", "example_opened", "signin_started", "signed_in", "signin_failed", "report_opened"]);
const tag = (v: unknown) => (typeof v === "string" && /^[\w.-]{1,60}$/.test(v) ? v : undefined);
const logEvent = (event: string, more: Json = {}) => { if (hosted()) console.log(JSON.stringify({ app: "amazon-ad-check", event, ...more })); };

// Limits for a public endpoint. Bodies and inputs are always capped; rate and concurrency limits are per visitor IP.
export const LIMITS = {
  bodyBytes: 4 * 1024,          // a check request is a URL and 3 keywords
  urlChars: 500,
  keywordChars: 80,
  keywords: 3,
  liveConcurrent: 4,             // live checks at once on one server (hosted); 1 locally, as before
  liveMax: 6, liveWindowMs: 10 * 60_000,     // live checks + keyword ideas per IP per 10 minutes (hosted)
  apiMax: 240, apiWindowMs: 60_000,          // all /api calls per IP per minute (hosted); the page polls a job every 1.5 s
  jobTtlMs: 60 * 60_000,         // finished jobs are kept for an hour, then dropped
};

/** The visitor's IP. Cloud Run appends the real client address to X-Forwarded-For, so take the last entry.
 * Behind another proxy (Cloudflare, say), set CLIENT_IP_HEADER to the header it sets, e.g. cf-connecting-ip. */
function clientIp(c: Context): string {
  const h = strip(process.env.CLIENT_IP_HEADER ?? "").toLowerCase();
  if (h) return strip(c.req.header(h) ?? "") || "unknown";
  const xff = (c.req.header("x-forwarded-for") ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  return xff[xff.length - 1] ?? "unknown";
}

/** A fixed-window counter per IP, in memory. Enough for one Cloud Run instance; not shared between instances. */
function rateLimiter(max: number, windowMs: number) {
  const hits = new Map<string, { n: number; reset: number }>();
  return (ip: string): number => {   // seconds to wait, or 0 if allowed
    const now = Date.now();
    if (hits.size > 10_000) for (const [k, v] of hits) if (v.reset <= now) hits.delete(k);
    let h = hits.get(ip);
    if (!h || h.reset <= now) hits.set(ip, (h = { n: 0, reset: now + windowMs }));
    if (++h.n > max) return Math.ceil((h.reset - now) / 1000);
    return 0;
  };
}

class KeyError extends Error {}

/** The Datawebot key for this one request: the visitor's (Authorization: Bearer dwb_...), else the server key locally.
 * With HOSTED=1 only the visitor's key counts. Returns "" when there is none. */
export function requestKey(c: Context): string {
  const auth = strip(c.req.header("authorization") ?? "");
  if (auth) {
    const m = /^Bearer\s+(\S+)$/i.exec(auth);
    const k = m ? m[1]! : "";
    if (!KEY_RE.test(k)) throw new KeyError("That doesn’t look like a Datawebot key. It starts with dwb_; copy it again from your Datawebot account.");
    return k;
  }
  return hosted() ? "" : serverKey();
}

export function createApp(serveStatic: ServeStatic) {
  const app = new Hono();
  const jobs = new Map<string, { job: Job; t0: number }>();
  const running = new Set<string>();   // key ids with a live check running: one per key, so credits are spent once
  const liveLimit = rateLimiter(LIMITS.liveMax, LIMITS.liveWindowMs);
  const apiLimit = rateLimiter(LIMITS.apiMax, LIMITS.apiWindowMs);

  /** One live Day 1 check. Failures go to the page as text, never the key. */
  async function work(id: string, target: string, keywords: string[], key: string, visitor: boolean) {
    const { job, t0 } = jobs.get(id)!;
    const step = (msg: string | null, o: { phase?: number; done?: number; total?: number } = {}) => {
      if (msg) job.steps.push({ msg: scrub(msg, key), t: round((Date.now() - t0) / 1000) });
      if (o.phase) job.phase = o.phase;
      if (o.total !== undefined) [job.done, job.total] = [o.done ?? null, o.total];
    };
    try {
      // hosted: nothing is saved to disk, so one visitor's check never shows up as another's "last live check"
      const res = await runCheck(target, keywords, new LiveFetcher(key), step, !hosted());
      job.html = render(res);
      [job.credits, job.seconds] = [res.credits, res.seconds];
      // the visitor's own key: keep the report in their Datawebot account. A failed save never fails the check.
      if (visitor) job.report_id = await saveReport(key, res);
      step(`Done in ${res.seconds} s · ${res.credits} credits`, { phase: 3 });
      job.status = "done";
      logEvent("check_finished", { keywords: keywords.length, advised: (res.keywords as Json[]).length, credits: res.credits, seconds: res.seconds });
    } catch (ex) {
      const msg = scrub(errText(ex), key), code = codeOf(msg);
      [job.status, job.error] = ["error", code === "insufficient_credits" ? OUT_OF_CREDITS : code === "unauthorized" ? KEY_ENDED : msg];
      if (code === "unauthorized") job.field = "key";
      if (code === "insufficient_credits") job.buy_url = BUY_CREDITS;
      logEvent(code === "insufficient_credits" ? "out_of_credits" : "check_failed", { code });
    } finally {
      running.delete(keyId(key));
    }
  }

  const missing = (e: unknown) => e instanceof DWError || (e as { code?: string })?.code === "ENOENT";

  const needKey = (c: Context) => c.json({ error: hosted() ? NEED_KEY
    : `No Datawebot key on this computer. Paste your key (dwb_...) in the page, set DATAWEBOT_API_KEY, or save it to ${KEY_FILE}. Get one at ${GET_KEY}.`,
    field: "key", get_key: GET_KEY }, 401);
  /** Runs fn with this request's key, or answers 401 with the reason. */
  const withKey = async (c: Context, fn: (key: string) => Promise<Response> | Response) => {
    let key: string;
    try {
      key = requestKey(c);
    } catch (ex) {
      if (ex instanceof KeyError) return c.json({ error: ex.message, field: "key", get_key: GET_KEY }, 401);
      throw ex;
    }
    return key ? fn(key) : needKey(c);
  };

  // the logger prints method, path and status only: never headers, so never a key
  app.use("/api/*", logger((m) => console.error(m)));
  app.use("/*", secureHeaders());
  app.use("/api/*", bodyLimit({ maxSize: LIMITS.bodyBytes, onError: (c) => c.json({ error: "Request too large." }, 413) }));
  app.use("/api/*", async (c, next) => {
    if (!hosted()) return next();
    const ip = clientIp(c);
    let wait = apiLimit(ip);
    const live = (c.req.method === "POST" && c.req.path === "/api/mvp/check") || c.req.path === "/api/mvp/suggest";
    if (!wait && live) wait = liveLimit(ip);
    if (wait) {
      c.header("Retry-After", String(wait));
      return c.json({ error: `Too many requests from your address. Try again in ${Math.ceil(wait / 60)} min.` }, 429);
    }
    return next();
  });

  app.get("/api/status", (c) => c.json(hosted()
    ? { hosted: true, key: false, ai: false, get_key: GET_KEY }
    : { hosted: false, key: hasServerKey(), ai: aiOn(), key_file: KEY_FILE, get_key: GET_KEY }));

  app.post("/api/event", async (c) => {
    const b: Json = await c.req.json().catch(() => null);
    if (!b || !EVENTS.has(b.event)) return c.json({ error: "unknown event" }, 400);
    logEvent(b.event, { source: tag(b.source), campaign: tag(b.campaign) });
    return c.body(null, 204);
  });

  app.get("/api/credits", (c) => withKey(c, async (key) => {
    try {
      return c.json({ credits: await creditsLeft(key) });
    } catch {
      return c.json({ credits: null }, 502);
    }
  }));

  app.get("/api/mvp/job", (c) => {
    const j = jobs.get(c.req.query("id") ?? "");
    return j ? c.json(j.job) : c.json({ error: "unknown job" }, 404);
  });

  app.get("/api/mvp/suggest", async (c) => {
    const target = (c.req.query("url") ?? "").slice(0, LIMITS.urlChars + 1);
    try {
      if (target.length > LIMITS.urlChars) throw new InputError("That link is too long. Paste the product link or just the ASIN.");
      parseTarget(target);
    } catch (ex) {
      return c.json({ error: errText(ex), field: "url" }, 400);
    }
    return withKey(c, async (key) => {
      try {
        return c.json(await suggestKeywords(target, key));
      } catch (ex) {
        return c.json({ error: `Couldn’t get keyword ideas just now (${scrub(errText(ex), key)}). Nothing is charged for a failed read.` }, 502);
      }
    });
  });

  app.get("/api/mvp/saved", async (c) => {
    let res: Json;
    try {
      const [f, asin, kws] = savedSet(c.req.query("name") ?? "");
      res = await runCheck(asin, kws, f, undefined, false);
    } catch (ex) {
      if (ex instanceof UnknownSaved) return c.json({ error: "unknown saved check" }, 404);
      if (missing(ex)) return c.json({ error: "Saved checks need sample data in data/, which this repo doesn't include. Run a live check instead." }, 404);
      throw ex;
    }
    return c.json({ html: render(res), label: res.label });
  });

  app.get("/api/mvp/last", async (c) => {
    const res = await lastLive();
    if (!res) return c.json({ error: "no live check yet" }, 404);
    return c.json({ html: render(res), when: whenWib(res.ran_at), url: res.url, keywords: (res.keywords as Json[]).map((k) => k.kw) });
  });

  app.post("/api/mvp/check", async (c: Context) => {
    let body: Json;
    try {
      const text = await c.req.text();
      body = text ? JSON.parse(text) : {};
      if (body === null || typeof body !== "object" || Array.isArray(body)) throw new Error();
    } catch {
      return c.json({ error: "bad JSON" }, 400);
    }
    const target = strip(typeof body.url === "string" ? body.url : "");
    const kws: string[] = (Array.isArray(body.keywords) ? body.keywords : []).filter((k: unknown) => typeof k === "string" && strip(k))
      .map((k: string) => strip(k));
    try {
      if (target.length > LIMITS.urlChars) throw new InputError("That link is too long. Paste the product link or just the ASIN.");
      parseTarget(target);
    } catch (ex) {
      return c.json({ error: errText(ex), field: "url" }, 400);
    }
    if (!kws.length) return c.json({ error: "Add at least one keyword.", field: "keywords" }, 400);
    if (kws.length > LIMITS.keywords) return c.json({ error: `Up to ${LIMITS.keywords} keywords.`, field: "keywords" }, 400);
    if (kws.some((k) => k.length > LIMITS.keywordChars))
      return c.json({ error: `Keep each keyword under ${LIMITS.keywordChars} characters.`, field: "keywords" }, 400);
    return withKey(c, (key) => {
      const kid = keyId(key);
      if (running.has(kid)) return c.json({ error: "A check is already running. Wait for it to finish." }, 409);
      if (running.size >= (hosted() ? LIMITS.liveConcurrent : 1))
        return c.json({ error: "The server is busy with other checks. Try again in a few minutes." }, 503);
      running.add(kid);
      const now = Date.now();
      for (const [jid, j] of jobs) if (j.job.status !== "running" && now - j.t0 > LIMITS.jobTtlMs) jobs.delete(jid);
      const id = randomUUID().replaceAll("-", "");
      jobs.set(id, { job: { status: "running", steps: [], phase: 1 }, t0: now });
      void work(id, target, kws, key, Boolean(c.req.header("authorization")));
      return c.json({ job: id });
    });
  });

  // Lasting sign-in (history.ts). The custom header keeps these to the page's own scripts: a form on another site can't set it.
  const fromPage = (c: Context) => c.req.header("x-requested-with") === "amazonadcheck";
  app.use("/api/auth/*", async (c, next) => (fromPage(c) ? next() : c.json({ error: "forbidden" }, 403)));
  app.post("/api/auth/token", finishSignIn);
  app.post("/api/auth/refresh", refreshSignIn);
  app.post("/api/auth/signout", signOut);

  // Saved reports in the visitor's Datawebot account (history.ts). Reading them costs no credits.
  const REPORT_ID = /^[a-f0-9-]{36}$/;
  const passError = (c: Context, r: { status: number; body: Json }) => c.json({ error: r.status === 401 ? KEY_ENDED
    : r.status === 404 ? "That report isn’t in your account any more." : r.status === 503 ? "Saved reports aren’t available yet."
    : "Couldn’t reach your saved reports just now.", ...(r.status === 401 ? { field: "key" } : {}) }, r.status === 401 || r.status === 404 ? r.status : 502);
  app.get("/api/reports", (c) => withKey(c, async (key) => {
    const cursor = c.req.query("cursor") ?? "";
    const q = new URLSearchParams({ app: APP_SLUG, page_size: "20", ...(/^[A-Za-z0-9+/]{1,200}$/.test(cursor) ? { cursor } : {}) });
    const r = await reportsCall(key, `?${q}`);
    if (r.status !== 200) return passError(c, r);
    return c.json({ reports: r.body.reports ?? [], next_cursor: r.body.next_cursor ?? null });
  }));
  app.get("/api/reports/:id", (c) => withKey(c, async (key) => {
    const id = c.req.param("id");
    if (!REPORT_ID.test(id)) return c.json({ error: "unknown report" }, 404);
    const r = await reportsCall(key, `/${id}`);
    if (r.status !== 200) return passError(c, r);
    const res = r.body.report as Json;
    return c.json({ html: render(res), title: r.body.title, created_at: r.body.created_at, url: res.url,
      keywords: ((res.keywords ?? []) as Json[]).map((k) => k.kw) });
  }));
  app.post("/api/reports/:id/delete", (c) => withKey(c, async (key) => {
    const id = c.req.param("id");
    if (!REPORT_ID.test(id)) return c.json({ error: "unknown report" }, 404);
    const r = await reportsCall(key, `/${id}/delete`, "POST");
    return r.status === 200 ? c.json({ deleted: true }) : passError(c, r);
  }));

  app.all("/api/*", (c) => c.json({ error: "not found" }, 404));
  app.onError((err, c) => {
    console.error(err);
    return c.json({ error: err instanceof InputError ? err.message : "Something went wrong on this computer’s server." }, err instanceof InputError ? 400 : 500);
  });

  // the page: public/index.html and its stylesheet; the old address still works
  app.get("/prototype/app-live.html", (c) => c.redirect("/", 301));
  app.use("/*", serveStatic({ root: join(ROOT, "public") }));
  return app;
}

