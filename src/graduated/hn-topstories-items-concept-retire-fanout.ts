import type { GraduatedResolver } from "./index";

// Graduated from open gap graduation:fanout:hz_https_hacker_news_firebaseio:hz_hn_topstories_item_concept_:
// credited episodes on world_changed(hz_https_hacker_news_firebaseio) repeatedly invoke
// hz_hn_topstories_item_concept_retire (up to 4x per episode across 2 recorded episodes);
// this module fixes that fanout deterministically in a single typed resolver, mirroring the
// already-landed hz_hn_topstories_item_concept_retire single-item retire resolver and the
// hz_hn_topstories_items_concept_fanout concept-write fanout resolver.

const MAX_FANOUT = 4;

interface HnItem {
  id?: number;
  title?: string;
  by?: string;
  score?: number;
  url?: string;
}

interface RetirePair {
  item_id: number;
  concept_id: string;
}

interface RetireOutcome {
  item_id: number;
  concept_id: string;
  ok: boolean;
  status: number;
  body: unknown;
}

const resolver: GraduatedResolver = {
  shape_name: "hz_hn_topstories_items_concept_retire_fanout",
  answer_shape: "conceptRetired",
  description:
    "Deterministically resolve the authoritative titles of up to 4 Hacker News item ids from a world_changed row on bound shape hz_https_hacker_news_firebaseio via https://hacker-news.firebaseio.com/v0/item/<id>.json each and retire the fabricated or mismatched concepts that contradict them with concept_retire_write, graduating the repeated hz_hn_topstories_item_concept_retire fanout cited by gap graduation:fanout:hz_https_hacker_news_firebaseio:hz_hn_topstories_item_concept_.",
  input_schema: {
    type: "object",
    required: ["items"],
    properties: {
      items: {
        type: "array",
        maxItems: 4,
        items: {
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
      },
    },
  },
  consumes: [{ shape: "world_changed", binds: { "observed": "items.item_id" } }],
  mutates: true,
  async run(args, ctx) {
    const raw = (args as { items?: unknown }).items;
    if (!Array.isArray(raw) || raw.length === 0) {
      return {
        ok: false,
        status: 400,
        error: `hz_hn_topstories_items_concept_retire_fanout requires a non-empty array items of {item_id, concept_id} pairs, got ${JSON.stringify(raw)}`,
      };
    }
    const seen = new Set<string>();
    const pairs: RetirePair[] = [];
    for (const entry of raw) {
      const e = entry as { item_id?: unknown; concept_id?: unknown };
      const id = Number(e.item_id);
      const conceptId = e.concept_id;
      if (!Number.isInteger(id) || id <= 0 || typeof conceptId !== "string" || conceptId.length === 0) {
        return {
          ok: false,
          status: 400,
          error: `hz_hn_topstories_items_concept_retire_fanout requires positive integer item_id and non-empty concept_id pairs, got ${JSON.stringify(entry)}`,
        };
      }
      const key = `${id}:${conceptId}`;
      if (!seen.has(key)) {
        seen.add(key);
        pairs.push({ item_id: id, concept_id: conceptId });
      }
    }
    if (pairs.length === 0) {
      return {
        ok: false,
        status: 400,
        error: `hz_hn_topstories_items_concept_retire_fanout requires at least one distinct {item_id, concept_id} pair, got ${JSON.stringify(raw)}`,
      };
    }
    const targets = pairs.slice(0, MAX_FANOUT);
    const results: RetireOutcome[] = [];
    for (const pair of targets) {
      const out = await ctx.resolve({
        type: "target_inspect",
        target: `https://hacker-news.firebaseio.com/v0/item/${pair.item_id}.json`,
      });
      if (!out.ok) {
        results.push({ item_id: pair.item_id, concept_id: pair.concept_id, ok: false, status: out.status, body: out.body });
        continue;
      }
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
        results.push({
          item_id: pair.item_id,
          concept_id: pair.concept_id,
          ok: false,
          status: 422,
          body: { error: `hz_hn_topstories_items_concept_retire_fanout could not resolve a title for item ${pair.item_id}` },
        });
        continue;
      }
      const reason =
        `Fabricated or mismatched concept contradicting the authoritative deterministic re-resolution of item ${pair.item_id} via its own URL (${pair.item_id}.json): ` +
        `item ${pair.item_id} resolved to "${title}", so the concept is retired to keep the landing digest from interpolating a wrong title.`;
      const retired = await ctx.resolve({
        type: "concept_retire_write",
        concept_id: pair.concept_id,
        reason,
      });
      results.push({ item_id: pair.item_id, concept_id: pair.concept_id, ok: retired.ok, status: retired.status, body: retired.body });
    }
    const ok = results.length > 0 && results.every((r) => r.ok);
    return {
      ok,
      status: ok ? 200 : results[0]?.status ?? 500,
      fanout: results.length,
      results,
    };
  },
};

export default resolver;
