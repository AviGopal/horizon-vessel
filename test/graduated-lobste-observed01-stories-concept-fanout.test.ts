import { describe, expect, test } from "bun:test";
import { graduatedResolvers, loadGraduatedResolvers } from "../src/graduated/index";

describe("graduated resolver hz_lobste_rs_observed01_stories_concept_fanout", () => {
  test("[MUST-FAIL] unwraps the targetDescriptor envelope and stores resolved-title digests from observed entries 0 and 1", async () => {
    await loadGraduatedResolvers();
    const grad = graduatedResolvers.get("hz_lobste_rs_observed01_stories_concept_fanout");
    expect(grad).toBeDefined();
    expect(grad?.shape_name).toBe("hz_lobste_rs_observed01_stories_concept_fanout");
    expect(grad?.answer_shape).toBe("conceptStored");

    const calledPointers: any[] = [];
    const res = await grad!.run(
      { observed: ["zxir67", "hsidpk"] },
      {
        resolve: async (p) => {
          calledPointers.push(p);
          if ((p as any).type === "target_inspect") {
            const target = (p as any).target as string;
            const shortId = target.replace("https://lobste.rs/s/", "").replace(".json", "");
            if (!shortId || target.includes("example.com")) {
              return { ok: true, status: 200, body: {} };
            }
            return {
              ok: true,
              status: 200,
              body: {
                shape: "targetDescriptor",
                body: JSON.stringify({
                  short_id: shortId,
                  title: `Title ${shortId}`,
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
});
