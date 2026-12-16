import type { GraduatedResolver } from "./index";

// Graduated from open gap graduation:fanout:hz_https_hacker_news_firebaseio:concept_retire_write:
// credited episodes on world_changed(hz_https_hacker_news_firebaseio) repeatedly retire
// fabricated or mismatched concepts (up to 3x per episode across 2 recorded episodes) that
// contradict the authoritative deterministic re-resolution of a topstories item via its own
// URL (https://hacker-news.firebaseio.com/v0/item/<id>.json); this module fixes that chain
// deterministically, mirroring the already-landed hz_hn_topstories_item_concept resolver.

interface HnItem {
  id?: number;
  title?: string;
  by?: string;
  score?: number;
  url?: string;
}

const resolver: GraduatedResolver = {
  shape_name: "hz_hn_topstories_item_concept_retire",
  answer_shape: "conceptRetired",
  description:
    "Deterministically resolve the authoritative title of a Hacker News item id carried on a world_changed row for bound shape hz_https_hacker_news_firebaseio via https://hacker-news.firebaseio.com/v0/item/<id>.json and retire the concept that contradicts it with concept_retire_write, graduating the repeated world_changed -> concept_retire_write fanout cited by gap graduation:fanout:hz_https_hacker_news_firebaseio:concept_retire_write.",
  input_schema: {
    type: "object",
    required: ["item_id", "concept_id"],
    properties: {
      item_id: {
        type: "integer",
        description:
          "Hacker News item id, e.g. an observed or delta.added entry of a world_changed row for bound shape hz_https_hacker_news_firebaseio",
      },
      concept_id: {
        type: "string",
        description: "Id of the fabricated or mismatched concept to retire",
      },
    },
  },
  consumes: [{ shape: "world_changed", binds: { "observed.0": "item_id" } }],
  mutates: true,
  async run(args, ctx) {
    const a = args as { item_id?: unknown; concept_id?: unknown };
    const id = Number(a.item_id);
    if (!Number.isInteger(id) || id <= 0) {
      return {
        ok: false,
        status: 400,
        error: `hz_hn_topstories_item_concept_retire requires a positive integer item_id, got ${JSON.stringify(a.item_id)}`,
      };
    }
    const conceptId = a.concept_id;
    if (typeof conceptId !== "string" || conceptId.length === 0) {
      return {
        ok: false,
        status: 400,
        error: `hz_hn_topstories_item_concept_retire requires a non-empty concept_id, got ${JSON.stringify(a.concept_id)}`,
      };
    }
    const out = await ctx.resolve({
      type: "target_inspect",
      target: `https://hacker-news.firebaseio.com/v0/item/${id}.json`,
    });
    if (!out.ok) return { ok: false, status: out.status, body: out.body };
    let rawBody: unknown = out.body;
    if (rawBody && typeof rawBody === "object" && (rawBody as { shape?: unknown }).shape === "targetDescriptor") {
      rawBody = (rawBody as { body?: unknown }).body;
    }
    let item: HnItem = {};
    try {
      item = typeof rawBody === "string" ? (JSON.parse(rawBody) as HnItem) : ((rawBody ?? {}) as HnItem);
    } catch {
      item = {};
    }
    const title = typeof item.title === "string" ? item.title : "";
    if (!title) {
      return {
        ok: false,
        status: 422,
        error: `hz_hn_topstories_item_concept_retire could not resolve a title for item ${id}`,
      };
    }
    const reason =
      `Fabricated or mismatched concept contradicting the authoritative deterministic re-resolution of item ${id} via its own URL (${id}.json): ` +
      `item ${id} resolved to "${title}", so the concept is retired to keep the landing digest from interpolating a wrong title.`;
    const retired = await ctx.resolve({
      type: "concept_retire_write",
      concept_id: conceptId,
      reason,
    });
    return { ok: retired.ok, status: retired.status, body: retired.body };
  },
};

export default resolver;
