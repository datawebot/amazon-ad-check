// Saved reports and lasting sign-in, both kept by Datawebot rather than by this app, so the app stays stateless.
//
// Reports. A live check run with the visitor's own key is saved to their Datawebot account (POST /v1/app-reports).
// The key decides whose account it is; a key from this app's sign-in can only see this app's reports. Saving and
// reading cost no credits. Datawebot keeps a report 90 days.
//
// Sign-in. The sign-in returns a short access key (24 hours) and a refresh token (30 days, renewed on each use).
// The refresh token goes into an HttpOnly cookie for /api/auth only, so the page's scripts never see it; the page
// keeps just the access key in its tab, as before. On the next visit the page asks /api/auth/refresh for a new key.
import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { type Json, strip } from "./py.ts";

export const APP_SLUG = "amazon-ad-check";
export const REPORTS = "https://api.datawebot.com/v1/app-reports";
export const AUTH = "https://mcp.datawebot.com";
export const APP_URL = "https://amazonadcheck.datawebot.dev";
export const CLIENT_ID = `${APP_URL}/oauth-client.json`;
export const RETURN_URL = `${APP_URL}/`;
export const COOKIE = "aac_session";
const COOKIE_DAYS = 30;

const headers = (key: string) => ({ Authorization: `Bearer ${key}`, "Content-Type": "application/json", Accept: "application/json",
  "User-Agent": "amazon-ad-check/1.0" });

/** What the list shows without opening the report. */
export function listing(res: Json) {
  const ks: Json[] = Array.isArray(res.keywords) ? res.keywords : [];
  const title = strip(String(res.product?.title ?? res.asin ?? "Amazon product")).slice(0, 200) || "Amazon product";
  return {
    app: APP_SLUG,
    title,
    subtitle: ks.map((k) => `“${k.kw}”`).join(" · ").slice(0, 300) || undefined,
    summary: { asin: res.asin ?? null, image: res.product?.image_url ?? null, headline: res.headline ?? null, counts: res.counts ?? {},
      keywords: ks.map((k) => ({ kw: k.kw, act: k.act })), credits: res.credits ?? null, ran_at: res.ran_at ?? null },
  };
}

/** Saves a finished check to the key's Datawebot account. Returns the report id, or null if it couldn't be saved. */
export async function saveReport(key: string, res: Json): Promise<string | null> {
  const { saved_to: _drop, ...report } = res;
  try {
    const r = await fetch(REPORTS, { method: "POST", headers: headers(key), body: JSON.stringify({ ...listing(res), report }),
      signal: AbortSignal.timeout(15_000) });
    if (r.status !== 201) return null;
    const j = (await r.json()) as Json;
    return typeof j.id === "string" ? j.id : null;
  } catch {
    return null;
  }
}

/** A call to the reports API with the visitor's key: its status and JSON, or 502 when Datawebot doesn't answer. */
export async function reportsCall(key: string, path: string, method: "GET" | "POST" = "GET"): Promise<{ status: number; body: Json }> {
  try {
    const r = await fetch(REPORTS + path, { method, headers: headers(key), body: method === "POST" ? "{}" : undefined,
      signal: AbortSignal.timeout(15_000) });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  } catch {
    return { status: 502, body: {} };
  }
}

/** Datawebot's token endpoint. Only the fields we use come back; a refresh token never leaves the server. */
async function token(form: Record<string, string>): Promise<{ access: string; refresh: string; expires: number } | null> {
  try {
    const r = await fetch(`${AUTH}/token`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({ client_id: CLIENT_ID, ...form }), signal: AbortSignal.timeout(15_000) });
    const j = (await r.json().catch(() => ({}))) as Json;
    if (!r.ok || !/^dwb_/.test(j.access_token ?? "") || !/^dwr_/.test(j.refresh_token ?? "")) return null;
    return { access: j.access_token, refresh: j.refresh_token, expires: Number(j.expires_in) || 86400 };
  } catch {
    return null;
  }
}

function keep(c: Context, refresh: string) {
  setCookie(c, COOKIE, refresh, { path: "/api/auth", httpOnly: true, secure: true, sameSite: "Lax", maxAge: COOKIE_DAYS * 86400 });
}

/** POST /api/auth/token {code, verifier}: finishes the sign-in the page started. */
export async function finishSignIn(c: Context) {
  const b = (await c.req.json().catch(() => null)) as Json;
  const code = typeof b?.code === "string" ? b.code : "", verifier = typeof b?.verifier === "string" ? b.verifier : "";
  if (!/^[\w.~-]{10,200}$/.test(code) || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return c.json({ error: "bad sign-in" }, 400);
  const t = await token({ grant_type: "authorization_code", code, redirect_uri: RETURN_URL, code_verifier: verifier });
  if (!t) return c.json({ error: "Sign-in didn’t finish. Please try again." }, 401);
  keep(c, t.refresh);
  return c.json({ access_token: t.access, expires_in: t.expires });
}

/** POST /api/auth/refresh: a new access key from the cookie's refresh token, which is swapped for a new one. */
export async function refreshSignIn(c: Context) {
  const refresh = getCookie(c, COOKIE) ?? "";
  if (!/^dwr_[a-f0-9]{64}$/.test(refresh)) return c.json({ error: "not signed in" }, 401);
  const t = await token({ grant_type: "refresh_token", refresh_token: refresh });
  if (!t) {
    deleteCookie(c, COOKIE, { path: "/api/auth", secure: true });
    return c.json({ error: "Your sign-in has ended. Sign in again." }, 401);
  }
  keep(c, t.refresh);
  return c.json({ access_token: t.access, expires_in: t.expires });
}

/** POST /api/auth/signout: forgets the refresh token on this browser. */
export function signOut(c: Context) {
  deleteCookie(c, COOKIE, { path: "/api/auth", secure: true });
  return c.body(null, 204);
}
