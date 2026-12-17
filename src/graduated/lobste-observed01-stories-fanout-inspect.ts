import type { GraduatedResolver } from "./index";

// Graduated from compiled activity_template cb8dafbef96a5c071a4b3cdd34082e87645cc1a175a4ff6c128e479c7ea83d65
// (n=31, mean=0.83): a world_changed row on bound shape hz_lobste_rs_hottest carries an observed
// array whose entries 0 and 1 are lobste.rs story short_ids; the credited chain fans out
// hz_lobste_rs_stories_fanout_inspect over those two short_ids; this module fixes that chain
// deterministically, mirroring the already-landed hz_lobste_rs_stories_fanout_inspect and
// hz_hn_observed13_items_fanout_inspect resolvers.

const PICKED_ENTRIES = [0, 1];

interface InspectOutcome {
  short_id: string;
  ok: boolean;
  status: number;
  body: unknown;
}

const SHORT_ID_RE = /^[A-Za-z0-9]{1,16}$/;

const resolver: GraduatedResolver = {
  shape_name: "hz_lobste_rs_observed01_stories_fanout_inspect",
  answer_shape: "targetDescriptor",
  description:
    "Deterministically inspect the lobste.rs story short_ids carried at observed entries 0 and 1 of a world_changed row on bound shape hz_lobste_rs_hottest via https://lobste.rs/s/<short_id>.json each, graduating compiled template cb8dafbef96a5c07 (world_changed on hz_lobste_rs_hottest -> fanout inspect of observed entries 0 and 1).",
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
  consumes: [{ shape: "world_changed", binds: { "observed": "observed" } }],
  mutates: false,
  async run(args, ctx) {
    const raw = (args as { observed?: unknown }).observed;
    if (!Array.isArray(raw)) {
      return {
        ok: false,
        status: 400,
        error: `hz_lobste_rs_observed01_stories_fanout_inspect requires an array observed, got ${JSON.stringify(raw)}`,
      };
    }
    const pickId = (v: unknown): string => {
      if (typeof v === "string") return v;
      if (v && typeof v === "object" && typeof (v as { short_id?: unknown }).short_id === "string") {
        return (v as { short_id: string }).short_id;
      }
      return "";
    };
    const ids = [...new Set(PICKED_ENTRIES.map((i) => pickId(raw[i])).filter((id) => SHORT_ID_RE.test(id)))];
    if (ids.length === 0) {
      return {
        ok: false,
        status: 400,
        error: `hz_lobste_rs_observed01_stories_fanout_inspect requires short_id strings at observed entries 0 and 1, got ${JSON.stringify(raw)}`,
      };
    }
    const outs = await Promise.all(
      ids.map((id) =>
        ctx.resolve({
          type: "target_inspect",
          target: `https://lobste.rs/s/${id}.json`,
        }),
      ),
    );
    const results: InspectOutcome[] = ids.map((id, i) => ({
      short_id: id,
      ok: Boolean(outs[i]?.ok),
      status: Number(outs[i]?.status ?? 0),
      body: outs[i]?.body,
    }));
    const allOk = results.length > 0 && results.every((r) => r.ok);
    return {
      ok: allOk,
      status: allOk ? 200 : Number(results.find((r) => !r.ok)?.status ?? 500),
      fanout: results.length,
      results,
    };
  },
};

export default resolver;
