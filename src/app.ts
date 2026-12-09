// The Hono app: the page, the saved checks and live checks against Datawebot.
// Runtime-neutral: server.ts runs it on Bun, node.ts on Node.js; each passes its own static-file middleware.
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { logger } from "hono/logger";
import { lastLive, runCheck } from "./check.ts";
import { DWError, KEY_FILE, hasKey } from "./datawebot.ts";
import { LiveFetcher, UnknownSaved, savedSet } from "./fetchers.ts";
import { ROOT } from "./paths.ts";
import { type Json, errText, round, strip } from "./py.ts";
import { render, whenWib } from "./render.ts";
import { InputError, parseTarget } from "./rules.ts";
import { suggestKeywords } from "./suggest.ts";

type Job = { status: "running" | "done" | "error"; steps: { msg: string; t: number }[]; phase: number; done?: number | null; total?: number;
  html?: string; credits?: number; seconds?: number; error?: string };
type ServeStatic = (o: { root: string }) => MiddlewareHandler;

export function createApp(serveStatic: ServeStatic) {
  const app = new Hono();
  const jobs = new Map<string, { job: Job; t0: number }>();
  let running = false;   // one live check at a time, so credits are spent once

  /** One live Day 1 check. Failures go to the page as text, never the key. */
  async function work(id: string, target: string, keywords: string[]) {
    const { job, t0 } = jobs.get(id)!;
    const step = (msg: string | null, o: { phase?: number; done?: number; total?: number } = {}) => {
      if (msg) job.steps.push({ msg, t: round((Date.now() - t0) / 1000) });
      if (o.phase) job.phase = o.phase;
      if (o.total !== undefined) [job.done, job.total] = [o.done ?? null, o.total];
    };
    try {
      const res = await runCheck(target, keywords, new LiveFetcher(), step);
      job.html = render(res);
      [job.credits, job.seconds] = [res.credits, res.seconds];
      step(`Done in ${res.seconds} s · ${res.credits} credits`, { phase: 3 });
      job.status = "done";
    } catch (ex) {
      [job.status, job.error] = ["error", errText(ex)];
    } finally {
      running = false;
    }
  }

  const missing = (e: unknown) => e instanceof DWError || (e as { code?: string })?.code === "ENOENT";

  app.use("/api/*", logger((m) => console.error(m)));

  app.get("/api/status", (c) => c.json({ key: hasKey(), key_file: KEY_FILE }));

  app.get("/api/mvp/job", (c) => {
    const j = jobs.get(c.req.query("id") ?? "");
    return j ? c.json(j.job) : c.json({ error: "unknown job" }, 404);
  });

  app.get("/api/mvp/suggest", async (c) => {
    const target = c.req.query("url") ?? "";
    try {
      parseTarget(target);
    } catch (ex) {
      return c.json({ error: errText(ex), field: "url" }, 400);
    }
    if (!hasKey()) return c.json({ error: "No Datawebot key on this computer, so keyword ideas are off." }, 400);
    try {
      return c.json(await suggestKeywords(target));
    } catch (ex) {
      return c.json({ error: `Couldn’t get keyword ideas just now (${errText(ex)}). Nothing is charged for a failed read.` }, 502);
    }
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
    const kws = (Array.isArray(body.keywords) ? body.keywords : []).filter((k: unknown) => typeof k === "string" && strip(k))
      .map((k: string) => strip(k)).slice(0, 3);
    try {
      parseTarget(target);
    } catch (ex) {
      return c.json({ error: errText(ex), field: "url" }, 400);
    }
    if (!kws.length) return c.json({ error: "Add at least one keyword.", field: "keywords" }, 400);
    if (!hasKey()) return c.json({ error: "No Datawebot key on this computer, so live checks are off." }, 400);
    if (running) return c.json({ error: "A check is already running. Wait for it to finish." }, 409);
    running = true;
    const id = randomUUID().replaceAll("-", "").slice(0, 12);
    jobs.set(id, { job: { status: "running", steps: [], phase: 1 }, t0: Date.now() });
    void work(id, target, kws);
    return c.json({ job: id });
  });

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

export const port = () => Number(process.argv[2] || process.env.PORT || 8766);
