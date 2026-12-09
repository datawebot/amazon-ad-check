// The saved checks must render exactly what the first (Python) version rendered from the same reads.
// If you change a rule on purpose, check the new output by eye, then update the hash.
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { lastLive, runCheck } from "../src/check.ts";
import { savedSet } from "../src/fetchers.ts";
import { comma, fixed, g, round } from "../src/py.ts";
import { render } from "../src/render.ts";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const PYTHON = {
  hydromate: "2832917f03cc20ecf3f7f07e82c0c70aee36718966bfac6358fb2dda2483f250",
  cetaphil: "899a1779504004ab0d5dc53aa7e247cf145c17bd2d55faa68f7412fa583008f2",
  sample_live: "3134d2d724f1604bad2742d7db3ae932cf47999d673707f960060c98e15d9c41",   // data/runs-mvp/B0B6KQMXHS/20261203T063601_live, while it is the latest live check
};

describe("saved checks", () => {
  for (const name of ["hydromate", "cetaphil"] as const)
    test(`${name} renders as the Python version did`, async () => {
      const [f, asin, kws] = savedSet(name);
      const res = await runCheck(asin, kws, f, undefined, false);
      expect(res.credits).toBeGreaterThan(0);
      expect(sha(render(res))).toBe(PYTHON[name]);
    });

  test("last live check replays for free", async () => {
    const res = await lastLive();
    expect(res).not.toBeNull();
    if (res.ran_at.startsWith("2026-12-03T06:36")) expect(sha(render(res))).toBe(PYTHON.sample_live);
    expect(res.keywords.map((k: { act: string }) => k.act)).toBeArray();
  });
});

describe("Python-style formatting", () => {
  test("round halves to even", () => expect([0.5, 1.5, 2.5, 12.5].map(round)).toEqual([0, 2, 2, 12]));
  test(".1f on the exact binary value", () => expect([4.25, 4.35, 4.75, 37.5].map((x) => fixed(x, 1))).toEqual(["4.2", "4.3", "4.8", "37.5"]));
  test(":g", () => expect([30, 1.5, 2.0, 12345.25, 1234567].map(g)).toEqual(["30", "1.5", "2", "12345.2", "1.23457e+06"]));
  test(":,", () => expect([999, 1000, 1234567].map(comma)).toEqual(["999", "1,000", "1,234,567"]));
});
