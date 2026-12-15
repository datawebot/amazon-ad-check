// AI draft (optional). The rules decide the action. A language model only writes the fix as a draft, from the facts the rules found.
// It runs through OpenRouter with your own key (BYOK): OPENROUTER_API_KEY, or the file ~/.openrouter/preadcheck.key.
// Local use only: with HOSTED=1 the OpenRouter key is never read, so the hosted version has no AI draft.
// The key is sent only in the Authorization header to openrouter.ai and is never printed, saved or sent to the page.
// Default model: Claude Opus 5.5 at high reasoning effort. OPENROUTER_MODEL and OPENROUTER_EFFORT change them.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Json, Product } from "./datawebot.ts";
import { hosted } from "./config.ts";
import { type OnStep } from "./fetchers.ts";
import { cut, isDict, pyStr, settleAll, strip } from "./py.ts";
import { GAPNAME, type Gap, type Tip, rich } from "./rules.ts";

const OR_URL = "https://openrouter.ai/api/v1/chat/completions";
const OR_KEY_FILE = join(homedir(), ".openrouter", "preadcheck.key");
const AI_MODEL = strip(process.env.OPENROUTER_MODEL ?? "") || "anthropic/claude-opus-5.5";
const AI_EFFORT = strip(process.env.OPENROUTER_EFFORT ?? "") || "high";
const AI_TIMEOUT = 180;

function openrouterKey(): string {
  if (hosted()) return "";
  let k = strip(process.env.OPENROUTER_API_KEY ?? "");
  if (!k && existsSync(OR_KEY_FILE)) k = strip(readFileSync(OR_KEY_FILE, "utf8"));
  return k;
}

/** Checked on every run, so a key added while the server runs is picked up. */
export const aiOn = () => (process.env.PREADCHECK_AI ?? "1") !== "0" && Boolean(openrouterKey());

const AI_SCHEMA = {
  type: "object", additionalProperties: false,
  required: ["title", "highlights", "title_note", "aplus_modules", "photo_ideas"],
  properties: {
    title: { type: "string" }, highlights: { type: "string" }, title_note: { type: "string" },
    aplus_modules: { type: "array", items: { type: "string" } },
    photo_ideas: { type: "array", items: { type: "string" } },
  },
};
const AI_PROMPT = `You help an Amazon seller fix one product page before paying for ads on one search keyword.
Use ONLY the facts in the JSON below. Never invent product claims, ingredients, certifications, counts or numbers:
every claim in the new title must already appear in the product's own title or bullets. Write in plain English.
Reply with ONE JSON object and nothing else, with these keys:
"title": a new product title of AT MOST 75 characters including spaces. It MUST start with the product's official name
exactly as given in "official_name" (same words, order, spelling and capital letters; never shorten, rename or reorder it).
Only add words after the name, if there is room (Amazon has limited titles to 75 characters in most categories since 27 Jul 2026).
If there is no room, return the official name unchanged and put the extra facts in highlights;
"highlights": item highlights of AT MOST 125 characters with the next most useful facts;
"title_note": one sentence saying which words you used and which bullet they came from;
"aplus_modules": 3 short Brand Story or A+ module ideas (max 14 words each), modelled on what the winners' Brand Story and A+ text shows;
"photo_ideas": 3 short photo ideas (max 12 words each) to add to the image gallery.
FACTS:
`;

/** The product's own name: the current title up to the first comma, or the whole title if it has none. */
export function officialName(title: string | null | undefined): string {
  const t = strip(title || "");
  return t.includes(",") ? strip(t.split(",")[0]!) : t;
}

export type Draft = { title: string; highlights: string; title_note: string; aplus: string[]; photos: string[]; model: string; official_name: string };

/** A draft fix for one keyword, or null if the model isn't available or doesn't answer in time. */
export async function aiDraft(k: Json, me: Product, brand: string): Promise<Draft | null> {
  if (!k.cmp) return null;
  const apiKey = openrouterKey();
  if (!apiKey || process.env.PREADCHECK_AI === "0") return null;
  const name = officialName(me.title);
  const facts = {
    official_name: name, keyword: k.kw, action: k.act, gaps_vs_winners: (k.cmp.gaps as Gap[]).map((x) => GAPNAME[x]),
    title_words_most_winners_use: ((k.cmp.tips || []) as Tip[]).map(([w]) => w),
    product: {
      brand, title: me.title, bullets: me.bullets.slice(0, 6).map((b) => cut(b, 220)), images: me.images,
      has_aplus_or_brand_story: rich(me),
    },
    winners_brand_story_and_aplus_text: (k.winners as Json[]).slice(0, 6).map((w) => ({
      brand: w.brand, brand_story_images: w.story_imgs ?? null, aplus_images: w.aplus_imgs ?? null,
      text: cut(strip((w.story_text || "") + " " + (w.aplus_text || "")), 300),
    })),
    top_free_winners: (k.winners as Json[]).slice(0, 5).map((w) => ({
      rank: w.free, brand: w.brand, title: cut(w.title, 160), images: w.images, has_aplus_or_brand_story: rich(w),
    })),
  };
  const body = {
    model: AI_MODEL, max_tokens: 16000, reasoning: { effort: AI_EFFORT },
    messages: [{ role: "user", content: AI_PROMPT + JSON.stringify(facts) }],
    response_format: { type: "json_schema", json_schema: { name: "listing_fix", strict: true, schema: AI_SCHEMA } },
    provider: { require_parameters: true },   // only providers that honour the JSON schema
  };
  let d: Json;
  try {
    const res = await fetch(OR_URL, {
      method: "POST", body: JSON.stringify(body), signal: AbortSignal.timeout(AI_TIMEOUT * 1000),
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", "X-Title": "Amazon Ad Check" },
    });
    const text = await res.text();
    if (!res.ok) {
      let msg = "";
      try {
        const e = JSON.parse(text).error;
        msg = isDict(e) && "message" in e ? pyStr(e.message) : "";
      } catch {}
      console.error(strip(`AI draft skipped for “${k.kw}”: OpenRouter ${res.status} ${msg}`));
      return null;
    }
    d = JSON.parse(text);
  } catch (ex) {
    console.error(`AI draft skipped for “${k.kw}”: ${ex instanceof Error ? ex.name : typeof ex}`);
    return null;
  }
  try {
    const text: string = d.choices[0].message.content || "";
    const out = JSON.parse(/\{[\s\S]*\}/.exec(text)![0]);
    if (!("title" in out)) return null;
    const list = (v: Json, n: number) => (Array.isArray(v) ? v : []).map((x) => cut(pyStr(x), n)).slice(0, 3);
    const a: Draft = {
      title: cut(pyStr(out.title), 90), highlights: cut(pyStr(out.highlights ?? ""), 150), title_note: cut(pyStr(out.title_note ?? ""), 300),
      aplus: list(out.aplus_modules, 140), photos: list(out.photo_ideas, 120), model: pyStr(d.model || AI_MODEL), official_name: name,
    };
    if (!a.title.startsWith(name)) {   // never let the draft rename the product
      a.title = name;
      a.title_note = "Kept your official product name as it is; the extra facts go into item highlights.";
    }
    return a.title ? a : null;
  } catch {
    return null;
  }
}

export async function addAiDrafts(results: Json[], me: Product, brand: string, onStep: OnStep = () => {}) {
  const todo = results.filter((k) => k.cmp && ["hold", "fix", "go", "test", "skip"].includes(k.act));
  if (!(aiOn() && todo.length)) return;
  onStep(`Writing a draft fix for ${todo.length} keyword${todo.length > 1 ? "s" : ""}`, { phase: 3 });
  const drafts = await settleAll(todo, 3, (k) => aiDraft(k, me, brand));
  drafts.forEach((r, i) => {
    if (r.status === "fulfilled" && r.value) todo[i]!.ai = r.value;
  });
}
