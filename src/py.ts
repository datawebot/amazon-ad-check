// Small helpers that format numbers and text the way the first (Python) version did,
// so the report reads the same: half-even rounding, "1,234", ":g" numbers, code-point slicing, WIB dates.

export type Json = any;

/** Python's whitespace (str.isspace), for split(), strip() and \s in the rules. */
export const WS = "\\t\\n\\v\\f\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const WS_RUN = new RegExp(`[${WS}]+`);
const WS_EDGES = new RegExp(`^[${WS}]+|[${WS}]+$`, "g");

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Python truthiness: None, False, 0, "", [] and {} are false. */
export function truthy(v: unknown): boolean {
  if (Array.isArray(v)) return v.length > 0;
  if (v instanceof Set || v instanceof Map) return v.size > 0;
  if (v !== null && typeof v === "object") return Object.keys(v).length > 0;
  return Boolean(v);
}

export function isDict(v: unknown): v is Record<string, Json> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/** str(v): None, True and False print as Python does. */
export function pyStr(v: unknown): string {
  if (v === null || v === undefined) return "None";
  if (v === true) return "True";
  if (v === false) return "False";
  if (typeof v === "number") {
    if (Number.isNaN(v)) return "nan";
    if (!Number.isFinite(v)) return v > 0 ? "inf" : "-inf";
    return String(v).replace(/e([+-])(\d)$/, "e$10$2");
  }
  return String(v);
}

export const strip = (s: string) => s.replace(WS_EDGES, "");
export const split = (s: string) => s.split(WS_RUN).filter(Boolean);
/** len() and [:n] count code points, not UTF-16 units. */
export const len = (s: string) => Array.from(s).length;
export const cut = (s: string, n: number) => Array.from(s).slice(0, n).join("");
/** len() of whatever a page record holds (list, text or object). */
export function lenOf(v: unknown): number {
  if (v === null || v === undefined || v === false) return 0;
  if (Array.isArray(v)) return v.length;
  if (typeof v === "string") return len(v);
  if (isDict(v)) return Object.keys(v).length;
  return 0;
}

/** round(x): halves go to the even number. */
export function round(x: number): number {
  const f = Math.floor(x), d = x - f;
  if (d > 0.5) return f + 1;
  if (d < 0.5) return f;
  return f % 2 === 0 ? f : f + 1;
}

/** int(x): drops the fraction; text must be a whole number. */
export function toInt(v: unknown): number {
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new Error(`cannot convert ${pyStr(v)} to integer`);
    return Math.trunc(v);
  }
  const s = typeof v === "string" ? strip(v) : "";
  if (!/^[+-]?\d+(?:_\d+)*$/.test(s)) throw new Error(`invalid literal for int() with base 10: '${pyStr(v)}'`);
  return Number.parseInt(s.replace(/_/g, ""), 10);
}

/** Digits of |x| rounded to `frac` decimals, halves to even, on the exact binary value. */
function roundedDigits(ax: number, frac: number): { int: string; frac: string } {
  const exact = ax.toFixed(100);
  const [ip, fp] = exact.split(".") as [string, string];
  const keep = fp.slice(0, frac), rest = fp.slice(frac);
  const all = ip + keep;
  let up = false;
  if (rest[0]! > "5") up = true;
  else if (rest[0] === "5") up = /[1-9]/.test(rest.slice(1)) || Number(all[all.length - 1]) % 2 === 1;
  let digits = up ? (BigInt(all) + 1n).toString() : BigInt(all).toString();
  digits = digits.padStart(frac + 1, "0");
  return { int: digits.slice(0, digits.length - frac), frac: digits.slice(digits.length - frac) };
}

/** f"{x:.{d}f}" */
export function fixed(x: number, d: number): string {
  if (!Number.isFinite(x)) return pyStr(x);
  const neg = x < 0 || Object.is(x, -0);
  if (Math.abs(x) >= 1e21) return (neg ? "-" : "") + BigInt(Math.round(Math.abs(x))).toString() + (d ? "." + "0".repeat(d) : "");
  const r = roundedDigits(Math.abs(x), d);
  return (neg ? "-" : "") + r.int + (d ? "." + r.frac : "");
}

/** f"{x:g}" (6 significant digits, no trailing zeros). */
export function g(x: number): string {
  if (!Number.isFinite(x)) return pyStr(x);
  if (x === 0) return Object.is(x, -0) ? "-0" : "0";
  const P = 6, ax = Math.abs(x), sign = x < 0 ? "-" : "";
  let e: number;
  if (ax >= 1e21) e = Math.floor(Math.log10(ax));
  else {
    const [ip, fp] = ax.toFixed(100).split(".") as [string, string];
    e = ip !== "0" ? ip.length - 1 : -(fp.search(/[1-9]/) + 1);
  }
  if (e < P) {
    // rounding to P significant digits can carry into a new digit (9.999996 -> 10.0000)
    const r = roundedDigits(ax, P - 1 - e);
    if (Number(`${r.int}.${r.frac || "0"}`) >= Number(`1e${e + 1}`)) e += 1;
  }
  if (e < -4 || e >= P) {
    let [m, ex] = x.toExponential(P - 1).split("e") as [string, string];
    if (m.includes(".")) m = m.replace(/\.?0+$/, "");
    const en = Number(ex);
    return `${m}e${en < 0 ? "-" : "+"}${String(Math.abs(en)).padStart(2, "0")}`;
  }
  let s = fixed(ax, Math.max(0, P - 1 - e));
  if (s.includes(".")) s = s.replace(/\.?0+$/, "");
  return sign + s;
}

/** f"{x:,}" */
export function comma(x: number): string {
  const s = pyStr(x);
  const m = /^(-?)(\d+)(.*)$/.exec(s);
  if (!m) return s;
  return m[1] + m[2]!.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + m[3];
}

/** statistics.median */
export function median(xs: number[]): number {
  const d = [...xs].sort((a, b) => a - b), n = d.length;
  if (!n) throw new Error("no median for empty data");
  return n % 2 ? d[(n - 1) / 2]! : (d[n / 2 - 1]! + d[n / 2]!) / 2;
}

/** str.title(): a letter after a letter is lower case, any other letter upper case. */
export function title(s: string): string {
  let out = "", prev = false;
  for (const c of s) {
    const cased = c.toLowerCase() !== c.toUpperCase();
    out += prev ? c.toLowerCase() : c.toUpperCase();
    prev = cased;
  }
  return out;
}
export const capitalize = (s: string) => {
  const [first = "", ...rest] = Array.from(s);
  return first.toUpperCase() + rest.join("").toLowerCase();
};
export function swapcase(s: string): string {
  let out = "";
  for (const c of s) {
    const lo = c.toLowerCase(), up = c.toUpperCase();
    out += c === up && c !== lo ? lo : c === lo && c !== up ? up : c;
  }
  return out;
}

/** html.escape(s, quote=True) */
export function esc(v: unknown): string {
  return (typeof v === "string" ? v : pyStr(v))
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#x27;");
}

// ---------------------------------------------------------------- dates
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WIB_MS = 7 * 3600_000;
const ISO = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2})(?::(\d{2})(?::(\d{2})(?:[.,](\d+))?)?)?)?(Z|[+-]\d{2}(?::?\d{2}(?::?\d{2})?)?)?$/i;

/** An ISO time as milliseconds, or null if it doesn't parse. No offset = this computer's time zone. */
export function parseIso(iso: unknown): number | null {
  const m = typeof iso === "string" ? ISO.exec(iso.trim()) : null;
  if (!m) return null;
  const [, y, mo, d, h = "0", mi = "0", s = "0", f = "", tz] = m;
  const ms = Number((f + "000").slice(0, 3));
  const parts = [Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s), ms] as const;
  if (parts[1] > 11 || parts[2] < 1 || parts[2] > 31 || parts[3] > 23 || parts[4] > 59 || parts[5] > 59) return null;
  if (!tz) return new Date(...parts).getTime();
  let t = Date.UTC(...parts);
  if (tz.toUpperCase() !== "Z") {
    const sg = tz[0] === "-" ? -1 : 1, digits = tz.slice(1).replace(/:/g, "");
    t -= sg * (Number(digits.slice(0, 2)) * 3600_000 + Number(digits.slice(2, 4) || 0) * 60_000 + Number(digits.slice(4, 6) || 0) * 1000);
  }
  return t;
}

const p2 = (n: number) => String(n).padStart(2, "0");

/** "%-d %b %Y · %H:%M WIB" and friends, in Western Indonesia Time (UTC+7). */
export function wib(ms: number, withYear = true, sep = " · "): string {
  const d = new Date(ms + WIB_MS);
  const day = `${d.getUTCDate()} ${MON[d.getUTCMonth()]}`;
  return `${day}${withYear ? ` ${d.getUTCFullYear()}` : ""}${sep}${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())} WIB`;
}

/** datetime.now(timezone.utc).isoformat() */
export function nowIsoUtc(ms = Date.now()): string {
  const d = new Date(ms);
  const base = `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}T${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}:${p2(d.getUTCSeconds())}`;
  const us = d.getUTCMilliseconds() * 1000;
  return `${base}${us ? "." + String(us).padStart(6, "0") : ""}+00:00`;
}

/** strftime("%Y%m%dT%H%M%S") in UTC */
export function stampUtc(ms = Date.now()): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}${p2(d.getUTCMonth() + 1)}${p2(d.getUTCDate())}T${p2(d.getUTCHours())}${p2(d.getUTCMinutes())}${p2(d.getUTCSeconds())}`;
}

/** Run fn over items with at most `limit` at a time; results keep the input order. Never rejects. */
export async function settleAll<T, R>(items: T[], limit: number, fn: (x: T) => Promise<R>): Promise<PromiseSettledResult<R>[]> {
  const out: PromiseSettledResult<R>[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      try {
        out[i] = { status: "fulfilled", value: await fn(items[i]!) };
      } catch (reason) {
        out[i] = { status: "rejected", reason };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/** str(exception) for the page */
export const errText = (e: unknown) => (e instanceof Error ? e.message : pyStr(e));
