import type { GraduatedResolver } from "./index";

// Graduated from compiled activity_template 7c4bb9aa29650e48b84cf7a3f5a6b0b743570fc975cdbbf6cd42c81638d34bcf
// (n=12, mean=0.81): a world_changed row on bound shape hz_dev_to_api_articles credits a chain that
// (a) refreshes Hacker News topstories and inspects its first item id (compiled sub-template
// 6ec9c25ffd -> 2f678d23 hz_https_hacker_news_firebaseio + hz_hn_item_inspect of data.0) and (b)
// fans the already-landed hz_dev_to_articles_concept_fanout (graduated sub-template 4b8782b99)
// out over the observed dev.to article paths, storing resolved-title digests with concept_write.
// This module fixes that chain deterministically, mirroring the landed hz_dev_to_articles_concept_fanout.

const PATH_RE = /^[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+$/;

const resolver: GraduatedResolver = {
  shape_name: "hz_dev_to_articles_hn_first_item_fanout",
  answer_shape: "conceptStored",
  description:
    "Deterministically graduate compiled template 7c4bb9aa29650e48 (world_changed on hz_dev_to_api_articles): best-effort refresh the Hacker News topstories and inspect its first item id via <target>, then run the landed hz_dev_to_articles_concept_fanout over up to 3 observed dev.to article paths, resolving each article title and storing the resolved-title digest with concept_write.",
  input_schema: {
    type: "object",
    required: ["paths"],
    properties: {
      paths: {
        type: "array",
        maxItems: 3,
        items: { type: "string" },
        description:
          "dev.to article paths (username/slug, up to 3), e.g. the observed entries of a world_changed row for bound shape hz_dev_to_api_articles",
      },
    },
  },
  consumes: [{ shape: "world_changed", binds: { observed: "paths" } }],
  mutates: true,
  async run(args, ctx) {
    const raw = (args as { paths?: unknown }).paths;
    if (!Array.isArray(raw) || raw.length === 0) {
      return {
        ok: false,
        status: 400,
        error: `hz_dev_to_articles_hn_first_item_fanout requires a non-empty array paths, got ${JSON.stringify(raw)}`,
      };
    }
    const paths = [...new Set(raw.map(String))].filter((p) => PATH_RE.test(p)).slice(0, 3);
    if (paths.length === 0) {
      return {
        ok: false,
        status: 400,
        error: `hz_dev_to_articles_hn_first_item_fanout requires username/slug path strings, got ${JSON.stringify(raw)}`,
      };
    }

    // Half (a) of the credited chain, best-effort: HN topstories refresh + first-item inspect
    // (compiled sub-template 6ec9c25ffd -> 2f678d23 + hz_hn_item_inspect).
    // Failure here does not fail the dev.to conceptStored contract.
    let hn: { status: number; first_item: number | null; inspected: boolean } = {
      status: 0,
      first_item: null,
      inspected: false,
    };
    try {
      const top = await ctx.executeBound("hz_https_hacker_news_firebaseio", {});
      const body = top.body as Record<string, unknown> | undefined;
      const data = Array.isArray(body?.data) ? (body?.data as unknown[]) : [];
      const first = data.map(Number).find((n) => Number.isInteger(n) && n > 0) ?? null;
      hn = { status: top.status, first_item: first, inspected: false };
      if (first !== null) {
        const out = await ctx.resolve({
          type: "target_inspect",
          target: `https://hacker-news.firebaseio.com/v0/item/${first}.json`,
        });
        hn.inspected = Boolean(out.ok);
      }
    } catch {
      // best-effort: keep going
    }

    // Half (b): the landed dev.to concept fanout (graduated template 4b8782b99).
    const fanout = await ctx.executeBound("hz_dev_to_articles_concept_fanout", { paths });
    const body = fanout.body as Record<string, unknown> | undefined;
    const ok = Boolean(body?.ok);
    return {
      ok,
      status: ok ? 200 : Number(body?.status ?? fanout.status ?? 500),
      hn,
      fanout: body ?? fanout,
    };
  },
};

export default resolver;
