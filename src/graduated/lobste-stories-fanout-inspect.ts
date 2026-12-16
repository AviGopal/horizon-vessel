import type { GraduatedResolver } from "./index";

// Graduated from open gap provider-utility:horizon-vessel:hz_lobste_rs_hottest:
// episodes consuming world_changed(hz_lobste_rs_hottest) settled at r=0 with
// no_novel_external_evidence / uncited_or_unprobed_external_state because they only relayed
// digest churn without probing the observed story URLs; this module fixes that fanout
// deterministically in a single typed resolver, mirroring the already-landed
// hz_hn_items_fanout_inspect pattern for lobste.rs per-story JSON.

const MAX_FANOUT = 3;

interface InspectOutcome {
  short_id: string;
  ok: boolean;
  status: number;
  body: unknown;
}

const SHORT_ID_RE = /^[A-Za-z0-9]{1,16}$/;

const resolver: GraduatedResolver = {
  shape_name: "hz_lobste_rs_stories_fanout_inspect",
  answer_shape: "targetDescriptor",
  description:
    "Deterministically inspect up to 3 lobste.rs story short_ids from a world_changed row on bound shape hz_lobste_rs_hottest via https://lobste.rs/s/<short_id>.json each, graduating the provider-utility gap on hz_lobste_rs_hottest where episodes only relayed digest churn without probing observed stories.",
  input_schema: {
    type: "object",
    required: ["short_ids"],
    properties: {
      short_ids: {
        type: "array",
        maxItems: 3,
        items: {
          type: "string",
          description:
            "lobste.rs story short_ids (up to 3), e.g. the observed story short_id entries of a world_changed row for bound shape hz_lobste_rs_hottest",
        },
      },
    },
  },
  consumes: [{ shape: "world_changed", binds: { "delta.added": "short_ids" } }],
  mutates: false,
  async run(args, ctx) {
    const raw = (args as { short_ids?: unknown }).short_ids;
    if (!Array.isArray(raw) || raw.length === 0) {
      return {
        ok: false,
        status: 400,
        error: `hz_lobste_rs_stories_fanout_inspect requires a non-empty array short_ids, got ${JSON.stringify(raw)}`,
      };
    }
    const ids = [...new Set(raw.map((v) => String(v)))].filter((id) =>
      SHORT_ID_RE.test(id),
    );
    if (ids.length === 0) {
      return {
        ok: false,
        status: 400,
        error: `hz_lobste_rs_stories_fanout_inspect requires non-empty short_id strings, got ${JSON.stringify(raw)}`,
      };
    }
    const targets = ids.slice(0, MAX_FANOUT);
    const outs = await Promise.all(
      targets.map((id) =>
        ctx.resolve({
          type: "target_inspect",
          target: `https://lobste.rs/s/${id}.json`,
        }),
      ),
    );
    const results: InspectOutcome[] = targets.map((id, i) => ({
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
