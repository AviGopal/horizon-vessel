import { describe, expect, test } from "bun:test";
import { graduatedResolvers, loadGraduatedResolvers } from "../src/graduated/index";

describe("graduated resolver hz_lobste_rs_observed01_stories_concept_fanout", () => {
  test("[MUST-FAIL] loadGraduatedResolvers discovers hz_lobste_rs_observed01_stories_concept_fanout and runs the best-effort unrepresented-shape check plus the observed01 inspect + concept_write + resolved-target chain", async () => {
    await loadGraduatedResolvers();
    const grad = graduatedResolvers.get("hz_lobste_rs_observed01_stories_concept_fanout");
    expect(grad).toBeDefined();
    expect(grad?.shape_name).toBe("hz_lobste_rs_observed01_stories_concept_fanout");
    expect(grad?.answer_shape).toBe("conceptStored");

    const calledPointers: any[] = [];
    const res = await grad!.run(
      { observed: [{ short_id: "zxir67" }, "hsidpk"] },
      {
        resolve: async (p) => {
          calledPointers.push(p);
          const type = (p as any).type;
          if (type === "target_inspect") {
            const target = (p as any).target as string;
            if (target.startsWith("https://lobste.rs/s/")) {
              const shortId = target.replace("https://lobste.rs/s/", "").replace(".json", "");
              return {
                ok: true,
                status: 200,
                body: {
                  short_id: shortId,
                  title: `Title ${shortId}`,
                  target: `https://example.com/${shortId}`,
                },
              };
            }
            return { ok: true, status: 200, body: {} };
          }
          if (type === "concept_write") {
            return { ok: true, status: 200, body: { shape: "conceptStored" } };
          }
          return { ok: true, status: 200, body: {} };
        },
        executeBound: async () => ({ status: 200, body: {} }),
      },
    );

    expect(calledPointers.filter((p) => p.type === "uiViewState")).toEqual([
      { type: "uiViewState", region: "landing" },
    ]);
    expect(calledPointers.filter((p) => p.type === "bounded_shell")).toEqual([
      { type: "bounded_shell", command: "grep -rn \"unrepresented_shape\" /vessels/human-surface-vessel" },
    ]);
    expect(calledPointers.filter((p) => p.type === "target_inspect")).toEqual([
      { type: "target_inspect", target: "https://lobste.rs/s/zxir67.json" },
      { type: "target_inspect", target: "https://example.com/zxir67" },
      { type: "target_inspect", target: "https://lobste.rs/s/hsidpk.json" },
      { type: "target_inspect", target: "https://example.com/hsidpk" },
    ]);
    const writes = calledPointers.filter((p) => p.type === "concept_write");
    expect(writes).toHaveLength(2);
    expect(writes[0].content).toContain("Title zxir67");
    expect(writes[1].content).toContain("Title hsidpk");
    expect(res.ok).toBe(true);
    expect(res.status).toBe(200);
    expect((res as any).unrepresented).toEqual({ status: 200 });
    expect((res as any).fanout).toBe(2);
    expect((res as any).results[0].stored).toBe(true);
    expect((res as any).results[0].target).toBe("https://example.com/zxir67");
    expect((res as any).results[0].target_status).toBe(200);
  });

  test("[MUST-FAIL] accepts numeric observed entries at 0 and 1 by coercing them to short_id strings", async () => {
    await loadGraduatedResolvers();
    const grad = graduatedResolvers.get("hz_lobste_rs_observed01_stories_concept_fanout");
    expect(grad).toBeDefined();

    const res = await grad!.run(
      { observed: [50955002, 50956530] },
      {
        resolve: async (p) => {
          const type = (p as any).type;
          if (type === "target_inspect") {
            const target = (p as any).target as string;
            if (target.startsWith("https://lobste.rs/s/")) {
              const shortId = target.replace("https://lobste.rs/s/", "").replace(".json", "");
              return {
                ok: true,
                status: 200,
                body: { short_id: shortId, title: `Title ${shortId}` },
              };
            }
            return { ok: true, status: 200, body: {} };
          }
          if (type === "concept_write") {
            return { ok: true, status: 200, body: { shape: "conceptStored" } };
          }
          return { ok: true, status: 200, body: {} };
        },
        executeBound: async () => ({ status: 200, body: {} }),
      },
    );

    expect(res.ok).toBe(true);
    expect(res.status).toBe(200);
    expect((res as any).fanout).toBe(2);
    expect((res as any).results.map((r: any) => r.short_id)).toEqual(["50955002", "50956530"]);
    expect((res as any).results.every((r: any) => r.stored)).toBe(true);
  });


  test("[MUST-FAIL] rejects a non-array, empty, or malformed observed with 400", async () => {
    await loadGraduatedResolvers();
    const grad = graduatedResolvers.get("hz_lobste_rs_observed01_stories_concept_fanout");
    expect(grad).toBeDefined();
    const ctx = {
      resolve: async () => ({ ok: true, status: 200, body: {} }),
      executeBound: async () => ({ status: 200, body: {} }),
    };
    for (const observed of ["not-an-array", [], [null, { no_short_id: true }]]) {
      const res = await grad!.run({ observed }, ctx as any);
      expect(res.ok).toBe(false);
      expect((res as any).status).toBe(400);
    }
  });

  test("[MUST-FAIL] keeps the conceptStored contract when the best-effort unrepresented-shape check throws", async () => {
    await loadGraduatedResolvers();
    const grad = graduatedResolvers.get("hz_lobste_rs_observed01_stories_concept_fanout");
    expect(grad).toBeDefined();

    const res = await grad!.run(
      { observed: ["zxir67"] },
      {
        resolve: async (p) => {
          const type = (p as any).type;
          if (type === "uiViewState") throw new Error("uiViewState unavailable");
          if (type === "target_inspect") {
            const target = (p as any).target as string;
            if (target.startsWith("https://lobste.rs/s/")) {
              return {
                ok: true,
                status: 200,
                body: { short_id: "zxir67", title: "Internet Friends" },
              };
            }
            return { ok: true, status: 200, body: {} };
          }
          return { ok: true, status: 200, body: { shape: "conceptStored" } };
        },
        executeBound: async () => ({ status: 200, body: {} }),
      },
    );

    expect(res.ok).toBe(true);
    expect(res.status).toBe(200);
    expect((res as any).unrepresented).toEqual({ status: 0 });
    expect((res as any).fanout).toBe(1);
    expect((res as any).results[0].title).toBe("Internet Friends");
    expect((res as any).results[0].stored).toBe(true);
  });

  test("[MUST-FAIL] unwraps targetDescriptor envelope and inspects resolved targets", async () => {
    await loadGraduatedResolvers();
    const grad = graduatedResolvers.get("hz_lobste_rs_observed01_stories_concept_fanout");
    expect(grad).toBeDefined();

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
                  target: `https://example.com/${shortId}`,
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
      { type: "target_inspect", target: "https://example.com/zxir67" },
      { type: "target_inspect", target: "https://lobste.rs/s/hsidpk.json" },
      { type: "target_inspect", target: "https://example.com/hsidpk" },
    ]);
    const writes = calledPointers.filter((p) => p.type === "concept_write");
    expect(writes).toHaveLength(2);
    expect(writes[0].content).toContain("Title zxir67");
    expect(writes[1].content).toContain("Title hsidpk");
    expect(res.ok).toBe(true);
    expect((res as any).fanout).toBe(2);
    expect((res as any).results[0].stored).toBe(true);
  });
});
