import { describe, beforeEach, expect, test } from "bun:test";
import { graduatedResolvers, loadGraduatedResolvers } from "../src/graduated/index";

// [MUST-FAIL] This test targets the graduated resolver added by the change that fixes open gap
// graduation:fanout:hz_https_hacker_news_firebaseio:hz_hn_topstories_item_concept_; it fails on the
// base (where hz_hn_topstories_items_concept_retire_fanout does not exist) and passes on the change.

describe("graduated resolver hz_hn_topstories_items_concept_retire_fanout", () => {
  beforeEach(async () => {
    await loadGraduatedResolvers();
  });

  test("[MUST-FAIL] loadGraduatedResolvers discovers hz_hn_topstories_items_concept_retire_fanout and runs the target_inspect + concept_retire_write fanout chain", async () => {
    const resolver = graduatedResolvers.get("hz_hn_topstories_items_concept_retire_fanout");
    expect(resolver).toBeDefined();
    expect(resolver?.shape_name).toBe("hz_hn_topstories_items_concept_retire_fanout");
    expect(resolver?.answer_shape).toBe("conceptRetired");
    expect(resolver?.mutates).toBe(true);

    const inspected: string[] = [];
    const retired: Array<{ concept_id: string; reason: string }> = [];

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
              body: JSON.stringify({
                id,
                title: `Title ${id}`,
                by: "author",
                score: 10,
                url: `https://news.ycombinator.com/item?id=${id}`,
              }),
            },
          };
        }
        if (type === "concept_retire_write") {
          retired.push({
            concept_id: String(pointer.concept_id),
            reason: String(pointer.reason),
          });
          return {
            ok: true,
            status: 200,
            body: { concept_id: pointer.concept_id, retired: true },
          };
        }
        return { ok: false, status: 400, body: { error: `unexpected pointer ${type}` } };
      },
      executeBound: async () => ({ status: 200, body: {} }),
    };

    const inputItems = [
      { item_id: 50924202, concept_id: "concept_ZRoc-8bXNELj" },
      { item_id: 50925154, concept_id: "concept_123456789abc" },
      { item_id: 50925298, concept_id: "concept_def456789012" },
      { item_id: 50924548, concept_id: "concept_ghi789012345" },
    ];

    const out = (await resolver!.run({ items: inputItems }, ctx)) as {
      ok: boolean;
      status: number;
      fanout: number;
      results: Array<{ item_id: number; concept_id: string; ok: boolean; status: number }>;
    };

    expect(out.ok).toBe(true);
    expect(out.status).toBe(200);
    expect(out.fanout).toBe(4);
    expect(out.results.map((r) => r.item_id)).toEqual([50924202, 50925154, 50925298, 50924548]);
    expect(inspected).toEqual([
      "https://hacker-news.firebaseio.com/v0/item/50924202.json",
      "https://hacker-news.firebaseio.com/v0/item/50925154.json",
      "https://hacker-news.firebaseio.com/v0/item/50925298.json",
      "https://hacker-news.firebaseio.com/v0/item/50924548.json",
    ]);
    expect(retired.length).toBe(4);
    expect(retired[0].concept_id).toBe("concept_ZRoc-8bXNELj");
    expect(retired[0].reason).toContain('Title 50924202');
  });

  test("[MUST-FAIL] rejects invalid or empty items with 400", async () => {
    const resolver = graduatedResolvers.get("hz_hn_topstories_items_concept_retire_fanout");
    expect(resolver).toBeDefined();
    const ctx = {
      resolve: async () => ({ ok: true, status: 200, body: {} }),
      executeBound: async () => ({ status: 200, body: {} }),
    };
    const bad = (await resolver!.run({ items: "bad" }, ctx)) as { ok: boolean; status: number };
    expect(bad.ok).toBe(false);
    expect(bad.status).toBe(400);

    const empty = (await resolver!.run({ items: [] }, ctx)) as { ok: boolean; status: number };
    expect(empty.ok).toBe(false);
    expect(empty.status).toBe(400);

    const invalidEntry = (await resolver!.run({ items: [{ item_id: 0, concept_id: "" }] }, ctx)) as {
      ok: boolean;
      status: number;
    };
    expect(invalidEntry.ok).toBe(false);
    expect(invalidEntry.status).toBe(400);
  });
});
