import { ApiError } from "@google/genai";
import { afterEach, describe, expect, it } from "vitest";
import type { AskResponse } from "@papertrail/shared";
import { loadConfig, parseKeys } from "../src/config.ts";
import { type GeminiClient, GeminiModel } from "../src/llm/gemini.ts";
import { KeyPool } from "../src/llm/pool.ts";
import { selectModel } from "../src/llm/select.ts";
import { setLogSink } from "../src/log.ts";
import { travelPolicy } from "../scripts/samples.ts";
import { makeTestApp, signUp, uploadAndWait } from "./helpers.ts";

type Reply = Awaited<ReturnType<GeminiClient["models"]["generateContent"]>>;
const json = (v: unknown): Reply => ({ text: JSON.stringify(v), candidates: [{ finishReason: "STOP" }] });
const DAILY = 'quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier" retryDelay: "40000s"';
const NOT_STATED = json({ status: "insufficient_evidence", answer: "Not stated.", citations: [] });

/** A fake client per key: counts calls, replies with the scripted behaviour. */
function key(behaviour: () => Reply) {
  const counter = { calls: 0 };
  const client: GeminiClient = {
    models: {
      async generateContent(params) {
        counter.calls++;
        if (JSON.stringify(params.config.responseJsonSchema).includes("keywords")) return json({ query: "q", keywords: [] });
        return behaviour();
      },
    },
  };
  return { client, counter };
}
const model = (c: GeminiClient, i: number, n: number) => new GeminiModel(`secret-key-${i}`, "m", "m", c, undefined, null, `${i}/${n}`);

let restore: ReturnType<typeof setLogSink> | null = null;
afterEach(() => {
  if (restore) setLogSink(restore);
  restore = null;
});

describe("API key pool", () => {
  it("reads several keys from one variable", () => {
    expect(parseKeys(" k1, k2\nk3 ;k2,, ")).toEqual(["k1", "k2", "k3"]);
    expect(parseKeys(undefined)).toEqual([]);
  });

  it("uses the next key when one runs out of quota, and stops trying the spent one", async () => {
    const a = key(() => {
      throw new ApiError({ status: 429, message: DAILY });
    });
    const b = key(() => NOT_STATED);
    const pool = new KeyPool([model(a.client, 1, 2), model(b.client, 2, 2)]);
    expect((await pool.answer("q", [])).answer).toBe("Not stated.");
    const spent = a.counter.calls;
    await pool.answer("q", []);
    expect(a.counter.calls).toBe(spent); // key 1 is skipped now
    expect(b.counter.calls).toBe(2);
  });

  it("fails over on a rejected key and on a per-minute rate limit", async () => {
    for (const err of [new ApiError({ status: 403, message: "API key not valid" }), new ApiError({ status: 429, message: "Resource exhausted" })]) {
      const a = key(() => {
        throw err;
      });
      const b = key(() => NOT_STATED);
      const pool = new KeyPool([model(a.client, 1, 2), model(b.client, 2, 2)]);
      expect((await pool.answer("q", [])).answer).toBe("Not stated.");
    }
  });

  it("doesn't switch keys for problems another key wouldn't fix", async () => {
    const a = key(() => ({ text: "", candidates: [{ finishReason: "SAFETY" }] }));
    const b = key(() => NOT_STATED);
    const pool = new KeyPool([model(a.client, 1, 2), model(b.client, 2, 2)]);
    await expect(pool.answer("q", [])).rejects.toMatchObject({ status: 422 });
    expect(b.counter.calls).toBe(0);
  });

  it("when every key is spent, the question still gets the offline fallback through the API", async () => {
    const spent = () => {
      throw new ApiError({ status: 429, message: DAILY });
    };
    const pool = new KeyPool([model(key(spent).client, 1, 2), model(key(spent).client, 2, 2)]);
    const ctx = makeTestApp(pool);
    try {
      const { agent } = await signUp(ctx.app);
      await uploadAndWait(ctx, agent, await travelPolicy(1), "policy.pdf");
      const res = (await agent.post("/api/chat/ask").send({ question: "What is the hotel cap per night in London?" })).body as AskResponse;
      expect(res.fallback).toMatch(/daily limit/);
      expect(res.citations.length).toBeGreaterThan(0);
    } finally {
      ctx.cleanup();
    }
  });

  it("logs which key failed by position, never the key", async () => {
    const lines: string[] = [];
    restore = setLogSink((l) => lines.push(l));
    const a = key(() => {
      throw new ApiError({ status: 429, message: DAILY });
    });
    const pool = new KeyPool([model(a.client, 1, 2), model(key(() => NOT_STATED).client, 2, 2)]);
    await pool.answer("q", []);
    const log = lines.join("\n");
    expect(log).toMatch(/llm-failover phase=answer from=1\/2 to=2\/2/);
    expect(log).toMatch(/llm provider=gemini key=2\/2 .*outcome=ok/);
    expect(log).not.toMatch(/secret-key/);
  });

  it("is used when more than one Gemini key is configured", () => {
    const base = { dataDir: "/tmp/x", anthropicApiKey: null, groqApiKey: null, providers: ["gemini" as const] };
    const one = selectModel(loadConfig({ ...base, geminiApiKeys: ["k1"] }));
    const two = selectModel(loadConfig({ ...base, geminiApiKeys: ["k1", "k2"] }));
    expect(one.model).toBeInstanceOf(GeminiModel);
    expect(two.model).toBeInstanceOf(KeyPool);
    expect(two.label).toMatch(/2 keys with failover/);
    expect(two.label).not.toMatch(/k1|k2/);
  });
});
