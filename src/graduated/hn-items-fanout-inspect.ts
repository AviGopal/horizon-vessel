import type { GraduatedResolver } from "./index";

// Graduated from open gap graduation:fanout:hz_https_hacker_news_firebaseio:hz_hn_item_inspect:
// credited episodes on world_changed(hz_https_hacker_news_firebaseio) repeatedly invoke
// hz_hn_item_inspect (up to 3x per episode across 2 recorded episodes: fbe4d14a... and 635619b5...);
// this module fixes that fanout deterministically in a single typed resolver, mirroring the
// already-landed hz_hn_item_inspect / hz_hn_observed_item_inspect / hz_hn_observed1_item_inspect.

const MAX_FANOUT = 3;

interface InspectOutcome {
  item_id: number;
  ok: boolean;
  status: number;
  body: unknown;
}

const resolver: GraduatedResolver = {
  shape_name: "hz_hn_items_fanout_inspect",
  answer_shape: "targetDescriptor",
  description:
    "Deterministically inspect up to 3 Hacker News item ids from a world_changed row on bound shape hz_https_hacker_news_firebaseio via https://hacker-news.firebaseio.com/v0/item/<id>.json each, graduating the repeated hz_hn_item_inspect fanout cited by gap graduation:fanout:hz_https_hacker_news_firebaseio:hz_hn_item_inspect.",
  input_schema: {
    type: "object",
    required: ["item_ids"],
    properties: {
      item_ids: {
        type: "array",
        maxItems: 3,
        items: {
          type: "integer",
          description:
            "Hacker News item ids (up to 3), e.g. the delta.added entries or leading observed entries of a world_changed row for bound shape hz_https_hacker_news_firebaseio",
        },
      },
    },
  },
  consumes: [{ shape: "world_changed", binds: { "delta.added": "item_ids" } }],
  mutates: false,
  async run(args, ctx) {
    const raw = (args as { item_ids?: unknown }).item_ids;
    if (!Array.isArray(raw) || raw.length === 0) {
      return {
        ok: false,
        status: 400,
        error: `hz_hn_items_fanout_inspect requires a non-empty array item_ids, got ${JSON.stringify(raw)}`,
      };
    }
    const ids = [...new Set(raw.map((v) => Number(v)))].filter(
      (id) => Number.isInteger(id) && id > 0,
    );
    if (ids.length === 0) {
      return {
        ok: false,
        status: 400,
        error: `hz_hn_items_fanout_inspect requires positive integer item ids, got ${JSON.stringify(raw)}`,
      };
    }
    const targets = ids.slice(0, MAX_FANOUT);
    const outs = await Promise.all(
      targets.map((id) =>
        ctx.resolve({
          type: "target_inspect",
          target: `https://hacker-news.firebaseio.com/v0/item/${id}.json`,
        }),
      ),
    );
    const results: InspectOutcome[] = targets.map((id, i) => ({
      item_id: id,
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
