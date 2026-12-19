import { describe, expect, test } from "bun:test";
import { graduatedResolvers, loadGraduatedResolvers } from "../src/graduated/index";

// [MUST-FAIL] for the provider-utility gap provider-utility:horizon-vessel:hz_https_hacker_news_firebaseio:
// this suite fails on the base (no enriched resolver exists there) and passes on the change.

describe("graduated resolver hz_https_hacker_news_firebaseio", () => {
  const graduatedDir = new URL("../src/graduated/", import.meta.url).pathname;

  function makeCtx() {
    return {
      resolve: async () => ({ ok: true, status: 200, body: {} }),
      executeBound: async (shape: string, pointer: Record<string, unknown>) => {
        if (shape === "hz_https_hacker_news_firebaseio") {
          return { status: 200, body: { data: [39883502, 39883488, 39883401] } };
        }
        if (shape === "hz_hacker_news_firebase_v0_item") {
          const id = Number((pointer as { id?: unknown }).id);
          return {
            status: 200,
            body: {
              data: {
                id,
                title: `Story ${id}`,
                url: `https://example.com/${id}`,
                score: 42,
                by: "alice",
                descendants: 7,
              },
            },
          };
        }
        return { status: 404, body: { error: `unknown bound shape: ${shape}` } };
      },
    };
  }

  test("[MUST-FAIL] loadGraduatedResolvers discovers the enriched hz_https_hacker_news_firebaseio resolver", async () => {
    await loadGraduatedResolvers(graduatedDir);
    const r = graduatedResolvers.get("hz_https_hacker_news_firebaseio");
    expect(r).toBeDefined();
    expect(r?.mutates).toBe(false);
  });

  test("[MUST-FAIL] the resolver returns resolved story details (title, url, score) alongside the raw id list", async () => {
    await loadGraduatedResolvers(graduatedDir);
    const r = graduatedResolvers.get("hz_https_hacker_news_firebaseio");
    expect(r).toBeDefined();
    const out = (await r!.run({}, makeCtx())) as Record<string, unknown>;
    expect(out.ok).toBe(true);
    expect(out.status).toBe(200);
    const stories = out.stories as Array<Record<string, unknown>>;
    expect(Array.isArray(stories)).toBe(true);
    expect(stories).toHaveLength(3);
    expect(stories[0]?.id).toBe(39883502);
    expect(stories[0]?.title).toBe("Story 39883502");
    expect(stories[0]?.url).toBe("https://example.com/39883502");
    expect(stories[0]?.score).toBe(42);
    expect(out.resolved).toBe(3);
    expect(out.count).toBe(3);
  });

  test("[MUST-FAIL] the resolver propagates a non-200 topstories fetch as an error answer", async () => {
    await loadGraduatedResolvers(graduatedDir);
    const r = graduatedResolvers.get("hz_https_hacker_news_firebaseio");
    expect(r).toBeDefined();
    const ctx = {
      resolve: async () => ({ ok: true, status: 200, body: {} }),
      executeBound: async (_shape: string) => ({ status: 503, body: { error: "down" } }),
    };
    const out = (await r!.run({}, ctx)) as Record<string, unknown>;
    expect(out.ok).toBe(false);
    expect(out.status).toBe(503);
  });
});
