import type { GraduatedResolver } from "./index";

// Graduates the provider-utility gap on bound shape hz_https_hacker_news_firebaseio
// (provider-utility:horizon-vessel:hz_https_hacker_news_firebaseio): the bound shape
// returned 200 OK but settled at r=0 in 3/3 recent episodes because its answer was the
// raw topstories id array, which downstream episodes could only relay without resolving
// any story title. This resolver keeps the raw id list in data for existing consumers and
// additionally resolves the first five item ids through the bound
// hz_hacker_news_firebase_v0_item shape so each answer carries the story's title, url,
// score, submitter and comment count directly, mirroring the landed dev.to and lobste.rs
// enrichment resolvers.

const resolver: GraduatedResolver = {
  shape_name: "hz_https_hacker_news_firebaseio",
  answer_shape: "hz_https_hacker_news_firebaseioOut",
  description:
    "Serves the Hacker News topstories list enriched: fetches the bound topstories id list, then resolves its first five item ids via the bound hz_hacker_news_firebase_v0_item shape, returning the raw ids in data plus each resolved story's id, title, url, score, submitter and comment count in stories.",
  input_schema: { type: "object", properties: {} },
  mutates: false,
  async run(_args, ctx) {
    const top = await ctx.executeBound("hz_https_hacker_news_firebaseio", {});
    if (top.status !== 200) {
      const err = (top.body as Record<string, unknown>).error;
      return { ok: false, status: top.status, error: String(err ?? "topstories fetch failed") };
    }
    const body = top.body as Record<string, unknown>;
    const data = Array.isArray(body.data) ? (body.data as unknown[]) : [];
    const ids = data.map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 5);
    const stories: Array<Record<string, unknown>> = [];
    for (const id of ids) {
      try {
        const item = await ctx.executeBound("hz_hacker_news_firebase_v0_item", { id });
        if (item.status !== 200) continue;
        const d = (item.body as Record<string, unknown>).data as Record<string, unknown> | undefined;
        if (!d) continue;
        const story: Record<string, unknown> = { id };
        if (typeof d.title === "string") story.title = d.title;
        if (typeof d.url === "string") story.url = d.url;
        if (typeof d.score === "number") story.score = d.score;
        if (typeof d.by === "string") story.by = d.by;
        if (typeof d.descendants === "number") story.comments = d.descendants;
        stories.push(story);
      } catch {
        // best-effort per item: keep resolving the rest
      }
    }
    return { ok: true, status: 200, data, count: data.length, stories, resolved: stories.length };
  },
};

export default resolver;
