import { describe, expect, test } from "bun:test";
import { graduatedResolvers, loadGraduatedResolvers } from "../src/graduated/index";

describe("graduated resolver hz_gap_surface_unrepresented_shape_check", () => {
  test("[MUST-FAIL] loadGraduatedResolvers discovers hz_gap_surface_unrepresented_shape_check and executes the deterministic uiViewState + unrepresented_shape grep chain", async () => {
    await loadGraduatedResolvers();
    const grad = graduatedResolvers.get("hz_gap_surface_unrepresented_shape_check");
    expect(grad).toBeDefined();
    expect(grad?.shape_name).toBe("hz_gap_surface_unrepresented_shape_check");
    expect(grad?.answer_shape).toBe("boundedShellResult");

    const calledPointers: any[] = [];
    const res = await grad!.run(
      {},
      {
        resolve: async (p) => {
          calledPointers.push(p);
          if ((p as any).type === "uiViewState") {
            return { ok: true, status: 200, body: { region: "landing", revision: 49 } };
          }
          return {
            ok: true,
            status: 200,
            body: { stdout: "unrepresented_shape:boundShape(1)" },
          };
        },
        executeBound: async () => ({ status: 200, body: {} }),
      },
    );

    expect(calledPointers).toEqual([
      { type: "uiViewState", region: "landing" },
      {
        type: "bounded_shell",
        command: 'grep -rn "unrepresented_shape" /vessels/human-surface-vessel',
      },
    ]);
    expect(res.ok).toBe(true);
    expect(res.status).toBe(200);
    expect((res as any).view?.body?.region).toBe("landing");
    expect((res as any).body?.stdout).toContain("unrepresented_shape");
  });
});
