import type { GraduatedResolver } from "./index";

// Graduated from compiled activity_template 4b8782b9938437c17cf57a35b420a401fbaf67f8bda5c285c0ec56139cff9fe2
// (n=27, mean=0.80): a world_changed row on bound shape hz_dev_to_api_articles credits a chain that
// (a) refreshes Hacker News topstories and stores resolved-title digests for its first five item ids
// (compiled sub-template d615d421, i.e. the hz_https_hacker_news_firebaseio +
// hz_hn_topstories_items_concept_fanout chain) and (b) fans hz_dev_to_articles_fanout_inspect out
// over the observed dev.to article paths. This module fixes that chain deterministically, mirroring
// the landed hz_dev_to_articles_fanout_inspect and hz_hn_topstories_items_concept_fanout resolvers.

const PATH_RE = /^[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+$/;

function unwrapBody(body: unknown): unknown {
  let cur = body;
  for (let i = 0; i < 3 && typeof cur === "string"; i++) {
    try {
      cur = JSON.parse(cur);
    } catch {
      return cur;
    }
  }
  return cur;
}

function titleFromHtml(html: unknown): string | null {
  if (typeof html !== "string") return null;
  const m = html.match(/<title[^>]*>([^<]+)<\/title>/i);
  return m ? m[1].trim() : null;
}

const resolver: GraduatedResolver = {
  shape_name: "hz_dev_to_articles_concept_fanout",
  answer_shape: "conceptStored",
  description:
    "Deterministically graduate compiled template 4b8782b9938437c1 (world_changed on hz_dev_to_api_articles): best-effort refresh the Hacker News topstories concept fanout over its first five item ids, and inspect up to 3 observed dev.to article paths via https://dev.to/<path> each, resolving each article title from the returned HTML and storing the resolved-title digest with concept_write.",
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
        error: `hz_dev_to_articles_concept_fanout requires a non-empty array paths, got ${JSON.stringify(raw)}`,
      };
    }
    const paths = [...new Set(raw.map(String))].filter((p) => PATH_RE.test(p)).slice(0, 3);
    if (paths.length === 0) {
      return {
        ok: false,
        status: 400,
        error: `hz_dev_to_articles_concept_fanout requires username/slug path strings, got ${JSON.stringify(raw)}`,
      };
    }

    // Half (a) of the credited chain, best-effort: HN topstories refresh + concept fanout
    // (compiled sub-template d615d421). Failure here does not fail the dev.to conceptStored contract.
    let hn: { status: number; fanout: number } = { status: 0, fanout: 0 };
    try {
      const top = await ctx.executeBound("hz_https_hacker_news_firebaseio", {});
      const body = top.body as Record<string, unknown> | undefined;
      const data = Array.isArray(body?.data) ? (body?.data as unknown[]) : [];
      const ids = data.map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 5);
      if (ids.length > 0) {
        await ctx.executeBound("hz_hn_topstories_items_concept_fanout", { item_ids: ids });
        hn = { status: top.status, fanout: ids.length };
      }
    } catch {
      // best-effort: keep going
    }

    // Half (b): dev.to article fanout inspect + resolved-title concept_write.
    const results: Array<{
      path: string;
      ok: boolean;
      status: number;
      title?: string;
      stored?: boolean;
    }> = [];
    for (const p of paths) {
      const out = await ctx.resolve({
        type: "target_inspect",
        target: `https://dev.to/${p}`,
      });
      const unwrapped = unwrapBody(out.body);
      const title = titleFromHtml(typeof unwrapped === "string" ? unwrapped : JSON.stringify(unwrapped));
      const row: { path: string; ok: boolean; status: number; title?: string; stored?: boolean } = {
        path: p,
        ok: Boolean(out.ok),
        status: Number(out.status ?? 0),
      };
      if (title) {
        const stored = await ctx.resolve({
          type: "concept_write",
          content: `dev.to article ${p}: ${title}`,
          summary: `dev.to article ${p}: ${title}`,
          shape: "external_target_schema",
          source_type: "memo",
        });
        row.title = title;
        row.stored = Boolean(stored.ok);
      }
      results.push(row);
    }

    const allOk = results.length > 0 && results.every((r) => r.ok);
    return {
      ok: allOk,
      status: allOk ? 200 : Number(results.find((r) => !r.ok)?.status ?? 500),
      hn,
      fanout: results.length,
      results,
    };
  },
};

export default resolver;
