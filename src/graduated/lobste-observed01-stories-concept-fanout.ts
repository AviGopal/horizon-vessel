import type { GraduatedResolver } from "./index";

// Graduated from compiled activity_template a0f9ef3c8839a443db0c7f634b3986723c2b2f5f0dfd357efdf071263b6ec066
// (n=7, mean=0.81): a world_changed row on bound shape hz_lobste_rs_hottest credits a chain that
// (a) best-effort runs the surface unrepresented-shape check (landing uiViewState read + bounded_shell
// grep of the human-surface-vessel source, compiled sub-templates b5348594/614bec1e) and (b) fans the
// observed01 stories fanout inspect over observed entries 0 and 1, then runs the stories concept
// fanout over the first resolved short_id (storing resolved-title digests with concept_write) and
// target_inspects the resolved body.target (compiled sub-templates cb8dafbef/058681f9/87e904e).
// This module fixes that chain deterministically, mirroring the landed hz_dev_to_articles_concept_fanout,
// hz_gap_surface_unrepresented_shape_check and hz_lobste_rs_observed01_stories_fanout_inspect resolvers.

const SHORT_ID_RE = /^[A-Za-z0-9]{1,16}$/;

const resolver: GraduatedResolver = {
  shape_name: "hz_lobste_rs_observed01_stories_concept_fanout",
  answer_shape: "conceptStored",
  description:
    "Deterministically graduate compiled template a0f9ef3c8839a443 (world_changed on hz_lobste_rs_hottest): best-effort surface unrepresented-shape check, inspect the lobste.rs story short_ids carried at observed entries 0 and 1 via https://lobste.rs/s/<short_id>.json each, store the resolved-title digests with concept_write, and target_inspect the resolved body.target.",
  input_schema: {
    type: "object",
    required: ["observed"],
    properties: {
      observed: {
        type: "array",
        description:
          "The observed array of a world_changed row for bound shape hz_lobste_rs_hottest; entries 0 and 1 are lobste.rs story short_ids",
      },
    },
  },
  consumes: [{ shape: "world_changed", binds: { observed: "observed" } }],
  mutates: true,
  async run(args, ctx) {
    const raw = (args as { observed?: unknown }).observed;
    if (!Array.isArray(raw)) {
      return {
        ok: false,
        status: 400,
        error: `hz_lobste_rs_observed01_stories_concept_fanout requires an array observed, got ${JSON.stringify(raw)}`,
      };
    }
    const pickId = (v: unknown): string => {
      if (typeof v === "string") return v;
      if (typeof v === "number" && Number.isInteger(v)) return String(v);
      if (v && typeof v === "object") {
        const sid = (v as { short_id?: unknown }).short_id;
        if (typeof sid === "string") return sid;
        if (typeof sid === "number" && Number.isInteger(sid)) return String(sid);
      }
      return "";
    };
    const ids = [...new Set([0, 1].map((i) => pickId(raw[i])).filter((id) => SHORT_ID_RE.test(id)))];
    if (ids.length === 0) {
      return {
        ok: false,
        status: 400,
        error: `hz_lobste_rs_observed01_stories_concept_fanout requires short_id strings at observed entries 0 and 1, got ${JSON.stringify(raw)}`,
      };
    }

    // Half (a), best-effort: surface unrepresented-shape check (compiled sub-template 614bec1e,
    // i.e. the landed hz_gap_surface_unrepresented_shape_check chain). Failure here does not
    // fail the conceptStored contract.
    let unrepresented: { status: number } = { status: 0 };
    try {
      await ctx.resolve({ type: "uiViewState", region: "landing" });
      const shell = await ctx.resolve({
        type: "bounded_shell",
        command: "grep -rn \"unrepresented_shape\" /vessels/human-surface-vessel",
      });
      unrepresented = { status: Number(shell.status ?? 0) };
    } catch {
      // best-effort: keep going
    }

    // Half (b): observed01 fanout inspect + resolved-title concept_write over the resolved
    // short_ids, plus target_inspect of the resolved body.target (compiled sub-templates
    // cb8dafbef / 058681f9 / 87e904e).
    const results: Array<{
      short_id: string;
      ok: boolean;
      status: number;
      title?: string;
      stored?: boolean;
      target?: string;
      target_status?: number;
    }> = [];
    for (const id of ids) {
      const out = await ctx.resolve({
        type: "target_inspect",
        target: `https://lobste.rs/s/${id}.json`,
      });
      const row: {
        short_id: string;
        ok: boolean;
        status: number;
        title?: string;
        stored?: boolean;
        target?: string;
        target_status?: number;
      } = { short_id: id, ok: Boolean(out.ok), status: Number(out.status ?? 0) };
      let rawBody: unknown = out.body;
      for (let depth = 0; depth < 4; depth++) {
        if (typeof rawBody === "string") {
          try {
            rawBody = JSON.parse(rawBody);
          } catch {
            break;
          }
        }
        if (
          rawBody &&
          typeof rawBody === "object" &&
          (rawBody as { shape?: unknown }).shape === "targetDescriptor"
        ) {
          rawBody = (rawBody as { body?: unknown }).body;
          continue;
        }
        break;
      }
      const body = (rawBody ?? {}) as Record<string, unknown>;
      const title = typeof body.title === "string" ? body.title : "";
      if (title) {
        const stored = await ctx.resolve({
          type: "concept_write",
          content: `lobste.rs hottest story ${id} resolved via https://lobste.rs/s/${id}.json: ${title}`,
          summary: `lobste.rs hottest story ${id} resolved to title for readable landing digest`,
          shape: "external_target_schema",
          source_type: "memo",
        });
        row.title = title;
        row.stored = Boolean(stored.ok);
        const target =
          typeof body.target === "string" && body.target
            ? body.target
            : typeof body.url === "string"
              ? body.url
              : "";
        if (target) {
          const tgt = await ctx.resolve({ type: "target_inspect", target });
          row.target = target;
          row.target_status = Number(tgt.status ?? 0);
        }
      }
      results.push(row);
    }

    const allOk = results.length > 0 && results.every((r) => r.ok);
    return {
      ok: allOk,
      status: allOk ? 200 : Number(results.find((r) => !r.ok)?.status ?? 500),
      unrepresented,
      fanout: results.length,
      results,
    };
  },
};

export default resolver;
