import type { GraduatedResolver } from "./index";

// Graduated from compiled activity_template bce1dec4d3d57cb922265d5a2d3cea62354b7ac9831ecc9564f4c0e80f3d5326
// (n=13, mean=0.85): an open graduation gap prompts a landing uiViewState read followed by a
// bounded_shell grep of the human-surface-vessel source for unrepresented_shape issues; this module
// fixes that two-step chain deterministically, mirroring the landed hz_gap_worktree resolver.

const resolver: GraduatedResolver = {
  shape_name: "hz_gap_surface_unrepresented_shape_check",
  answer_shape: "boundedShellResult",
  description:
    "Deterministically read the landing uiViewState and grep the human-surface-vessel source for unrepresented_shape issues, graduating compiled template bce1dec4d3d57cb9 (gap -> uiViewState + bounded_shell unrepresented_shape check).",
  input_schema: {
    type: "object",
    properties: {},
  },
  consumes: [{ shape: "gap", binds: {} }],
  mutates: false,
  async run(_args, ctx) {
    const view = await ctx.resolve({ type: "uiViewState", region: "landing" });
    const shell = await ctx.resolve({
      type: "bounded_shell",
      command: "grep -rn \"unrepresented_shape\" /vessels/human-surface-vessel",
    });
    return {
      ok: Boolean(shell.ok),
      status: Number(shell.status ?? 0),
      view,
      body: shell.body,
    };
  },
};

export default resolver;
