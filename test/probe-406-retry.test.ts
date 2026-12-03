import { expect, test } from "bun:test";
import { probeTarget } from "../src/probe";

test("[MUST-FAIL] target_probe retries a 406 missing_required_header response with the required header", async () => {
  const server = Bun.serve({
    port: 0,
    fetch(req) {
      if (req.headers.get("x-api-version") !== "2") {
        return new Response(
          JSON.stringify({
            error: "missing_required_header",
            required_header: "X-Api-Version: 2",
            detail: "Request omitted required HTTP header X-Api-Version: 2",
          }),
          { status: 406, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ ok: true, api_version: "2" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  });
  try {
    const res = await probeTarget({
      target: `http://127.0.0.1:${server.port}/`,
      driver_spec: { kind: "http", method: "GET", response_format: "json" },
    });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
  } finally {
    server.stop(true);
  }
});
