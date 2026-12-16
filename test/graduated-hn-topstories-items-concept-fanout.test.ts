import { describe, beforeEach, expect, test } from "bun:test";
import { graduatedResolvers, loadGraduatedResolvers } from "../src/graduated/index";

// [MUST-FAIL] This test targets the graduated resolver added by the change that fixes open gap
// graduation:fanout:hz_https_hacker_news_firebaseio:hz_hn_topstories_item_concept; it fails on the
// base (where hz_hn_topstories_items_concept_fanout does not exist) and passes on the change.

describe("graduated resolver hz_hn_topstories_items_concept_fanout", () => {
  beforeEach(async () => {
    await loadGraduatedResolvers();
  });

  test("[MUST-FAIL] loadGraduatedResolvers discovers hz_hn_topstories_items_concept_fanout and runs the target_inspect + concept_write fanout chain", async () => {
    const resolver = graduatedResolvers.get("hz_hn_topstories_items_concept_fanout");
    expect(resolver).toBeDefined();
    expect(resolver?.shape_name).toBe("hz_hn_topstories_items_concept_fanout");
    expect(resolver?.answer_shape).toBe("conceptStored");
    expect(resolver?.mutates).toBe(true);
    const inspected: string[] = [];
    const written: string[] = [];
    const ctx = {
      resolve: async (pointer: Record<string, unknown>) => {
        const type = pointer.type;
        if (type === "target_inspect") {
          inspected.push(String(pointer.target));
          const id = Number(String(pointer.target).match(/item\/(\d+)\.json/)?.[1]);
          return {
            ok: true,
            status: 200,
            body: {
              shape: "targetDescriptor",
              body: JSON.stringify({ id, title: `Title ${id}`, by: "author", score: 10, url: "https://example.com" }),
            },
          };
        }
        if (type === "concept_write") {
          written.push(String(pointer.content));
          return { ok: true, status: 200, body: { shape: "conceptStored", concept_id: `c_${written.length}` } };
        }
        return { ok: false, status: 400, body: { error: `unexpected pointer ${type}` } };
      },
      executeBound: async () => ({ status: 200, body: {} }),
    };
    const out = (await resolver!.run({ item_ids: [50894458, 50894458, 50925154] }, ctx)) as {
      ok: boolean;
      status: number;
      fanout: number;
      results: Array<{ item_id: number; ok: boolean; status: number }>;
    };
    expect(out.ok).toBe(true);
    expect(out.status).toBe(200);
    expect(out.fanout).toBe(2);
    expect(out.results.map((r) => r.item_id)).toEqual([50894458, 50925154]);
    expect(inspected).toEqual([
      "https://hacker-news.firebaseio.com/v0/item/50894458.json",
      "https://hacker-news.firebaseio.com/v0/item/50925154.json",
    ]);
    expect(written.length).toBe(2);
    expect(written[0]).toContain('title "Title 50894458"');
  });

  test("[MUST-FAIL] rejects a non-array or empty item_ids with 400", async () => {
    const resolver = graduatedResolvers.get("hz_hn_topstories_items_concept_fanout");
    expect(resolver).toBeDefined();
    const ctx = {
      resolve: async () => ({ ok: true, status: 200, body: {} }),
      executeBound: async () => ({ status: 200, body: {} }),
    };
    const bad = (await resolver!.run({ item_ids: "50894458" }, ctx)) as { ok: boolean; status: number };
    expect(bad.ok).toBe(false);
    expect(bad.status).toBe(400);
    const empty = (await resolver!.run({ item_ids: [] }, ctx)) as { ok: boolean; status: number };
    expect(empty.ok).toBe(false);
    expect(empty.status).toBe(400);
  });
});
