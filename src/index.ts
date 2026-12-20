import { Hono } from "hono";
import { DISCOVERY_ENDPOINT, HOST, METABOB_API_KEY, PORT, VESSEL_ID } from "./config";
import { inspectTarget } from "./inspect";
import { probeTarget } from "./probe";
import { bindShape, boundShapes, executeBoundShape, observedTargets, registerWithDiscovery, replayBoundShapes, resolveDiscovery } from "./bind";
import { graduatedResolvers, loadGraduatedResolvers } from "./graduated/index";
import { lastObservedData, lastObservedDigests, runWatch } from "./watch";
import { expectTarget } from "./expect";
import { verifyServedCapabilities } from "./capabilities";

export const app = new Hono();

export function extractPointer(body: unknown): { shape: string; pointer: Record<string, unknown> } | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  const imp = b.impulse && typeof b.impulse === "object" && !Array.isArray(b.impulse)
    ? (b.impulse as Record<string, unknown>) : undefined;
  const raw = imp?.pointer ?? b.pointer ?? b;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const pointer = raw as Record<string, unknown>;
  const shape = typeof pointer.type === "string" && pointer.type
    ? pointer.type : typeof b.shape === "string" && b.shape ? b.shape : "";
  return shape ? { shape, pointer } : null;
}

app.get("/health", (c) => c.json({
  status: "healthy",
  service: "horizon-vessel",
  vessel_id: VESSEL_ID,
  bound_shapes: boundShapes.size,
  graduated_shapes: graduatedResolvers.size,
  timestamp: new Date().toISOString(),
}));

app.post("/resolve", async (c) => {
  const body = await c.req.json().catch(() => null);
  const env = extractPointer(body);
  if (!env) return c.json({ error: "Missing pointer.type" }, 400);
  const { shape, pointer } = env;

  if (shape === "target_inspect") {
    const out = await inspectTarget(pointer);
    if (out.status === 200 && !out.body.error && typeof pointer.target === "string") observedTargets.add(pointer.target.trim());
    return c.json(out.body, out.status as 200);
  }
  if (shape === "target_probe") {
    const out = await probeTarget(pointer);
    if (out.status === 200 && !out.body.error && typeof pointer.target === "string") observedTargets.add(pointer.target.trim());
    return c.json(out.body, out.status as 200);
  }
  if (shape === "shape_bind") {
    const out = await bindShape(pointer);
    return c.json(out.body, out.status as 200);
  }
  if (shape === "target_watch") {
    const out = await runWatch(pointer);
    return c.json(out.body, out.status as 200);
  }
  if (shape === "target_expect") {
    const out = expectTarget(pointer, lastObservedData, lastObservedDigests);
    return c.json(out.body, out.status as 200);
  }
  if (graduatedResolvers.has(shape)) {
    const grad = graduatedResolvers.get(shape)!;
    try {
      const out = await Promise.race([
        grad.run(pointer, { resolve: resolveDiscovery, executeBound: executeBoundShape }),
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error(`graduated resolver ${shape} timed out after 15s`)), 15_000)),
      ]);
      return c.json({ shape: grad.answer_shape, ok: true, ...out }, 200);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err), ok: false }, 500);
    }
  }
  if (boundShapes.has(shape)) {
    const out = await executeBoundShape(shape, pointer);
    return c.json(out.body, out.status as 200);
  }
  return c.json({ error: `Unsupported shape: ${shape}` }, 400);
});

async function start(): Promise<void> {
  await loadGraduatedResolvers();
  await replayBoundShapes();
  await registerWithDiscovery();
  void verifyServedCapabilities().catch(() => {});
  const hb = setInterval(async () => {
    const headers: Record<string, string> = Object.create(null);
    headers["Content-Type"] = "application/json";
    if (METABOB_API_KEY) headers["Authorization"] = `ApiKey ${METABOB_API_KEY}`;
    try {
      const r = await fetch(`${DISCOVERY_ENDPOINT}/heartbeat`, {
        method: "POST", headers, body: JSON.stringify({ vesselId: VESSEL_ID }), signal: AbortSignal.timeout(5000),
      });
      if (!r.ok) await registerWithDiscovery();
    } catch { await registerWithDiscovery(); }
  }, 30_000);
  const server = Bun.serve({ port: PORT, hostname: HOST, fetch: app.fetch });
  console.log(`[horizon-vessel] listening on ${HOST}:${server.port} (bound=${boundShapes.size})`);
  const stop = () => { clearInterval(hb); server.stop(true); process.exit(0); };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

if (import.meta.main) start();
