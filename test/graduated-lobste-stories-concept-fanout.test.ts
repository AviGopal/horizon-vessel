import { describe, expect, test } from "bun:test";
import { graduatedResolvers, loadGraduatedResolvers } from "../src/graduated/index";

describe("graduated resolver hz_lobste_rs_stories_concept_fanout", () => {
  test("[MUST-FAIL] loadGraduatedResolvers discovers hz_lobste_rs_stories_concept_fanout and runs the target_inspect + concept_write chain", async () => {
    await loadGraduatedResolvers();
    const grad = graduatedResolvers.get("hz_lobste_rs_stories_concept_fanout");
    expect(grad).toBeDefined();
    expect(grad?.shape_name).toBe("hz_lobste_rs_stories_concept_fanout");
    expect(grad?.answer_shape).toBe("conceptStored");

    const calledPointers: any[] = [];
    const res = await grad!.run(
      { short_ids: ["zxir67", "hsidpk"] },
      {
        resolve: async (p) => {
          calledPointers.push(p);
          if ((p as any).type === "target_inspect") {
            const target = (p as any).target as string;
            const shortId = target.replace("https://lobste.rs/s/", "").replace(".json", "");
            return {
              ok: true,
              status: 200,
              body: {
                shape: "targetDescriptor",
                body: JSON.stringify({
                  short_id: shortId,
                  title: `Title ${shortId}`,
                  submitter_user: "gmem",
                  score: 100,
                  url: `https://example.com/${shortId}`,
                }),
              },
            };
          }
          return { ok: true, status: 200, body: { shape: "conceptStored" } };
        },
        executeBound: async () => ({ status: 200, body: {} }),
      },
    );

    expect(calledPointers.filter((p) => p.type === "target_inspect")).toEqual([
      { type: "target_inspect", target: "https://lobste.rs/s/zxir67.json" },
      { type: "target_inspect", target: "https://lobste.rs/s/hsidpk.json" },
    ]);
    const writes = calledPointers.filter((p) => p.type === "concept_write");
    expect(writes).toHaveLength(2);
    expect(writes[0].content).toContain("Title zxir67");
    expect(writes[1].content).toContain("Title hsidpk");
    expect(res.ok).toBe(true);
    expect((res as any).fanout).toBe(2);
  });

  test("[MUST-FAIL] rejects a non-array or empty short_ids with 400", async () => {
    await loadGraduatedResolvers();
    const grad = graduatedResolvers.get("hz_lobste_rs_stories_concept_fanout");
    expect(grad).toBeDefined();

    const res = await grad!.run(
      { short_ids: [] },
      {
        resolve: async () => ({ ok: true, status: 200, body: {} }),
        executeBound: async () => ({ status: 200, body: {} }),
      },
    );

    expect(res.ok).toBe(false);
    expect(res.status).toBe(400);
  });

  test("[MUST-FAIL] returns 422 when a story body carries no title", async () => {
    await loadGraduatedResolvers();
    const grad = graduatedResolvers.get("hz_lobste_rs_stories_concept_fanout");
    expect(grad).toBeDefined();

    const res = await grad!.run(
      { short_ids: ["zxir67"] },
      {
        resolve: async (p) => {
          if ((p as any).type === "target_inspect") {
            return {
              ok: true,
              status: 200,
              body: { shape: "targetDescriptor", body: JSON.stringify({ short_id: "zxir67" }) },
            };
          }
          return { ok: true, status: 200, body: {} };
        },
        executeBound: async () => ({ status: 200, body: {} }),
      },
    );

    expect(res.ok).toBe(false);
    expect(res.status).toBe(422);
  });

  test("[MUST-FAIL] unwraps an extra JSON-encoding layer around the targetDescriptor body", async () => {
    await loadGraduatedResolvers();
    const grad = graduatedResolvers.get("hz_lobste_rs_stories_concept_fanout");
    expect(grad).toBeDefined();

    const res = await grad!.run(
      { short_ids: ["zxir67"] },
      {
        resolve: async (p) => {
          if ((p as any).type === "target_inspect") {
            return {
              ok: true,
              status: 200,
              body: JSON.stringify({
                shape: "targetDescriptor",
                body: JSON.stringify({ short_id: "zxir67", title: "Internet Friends" }),
              }),
            };
          }
          return { ok: true, status: 200, body: { shape: "conceptStored" } };
        },
        executeBound: async () => ({ status: 200, body: {} }),
      },
    );

    expect(res.ok).toBe(true);
    expect(res.status).toBe(200);
  });

});
