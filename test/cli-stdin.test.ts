import { expect, test } from "bun:test";
import { probeTarget } from "../src/probe";
import { runSandboxedCli } from "../src/ssrf";

test("[MUST-FAIL] target_probe pipes send_template to child stdin for cli driver", async () => {
  const res = await probeTarget({
    target: "/usr/bin/cat",
    driver_spec: {
      kind: "cli",
      send_template: "hello from stdin\n",
      argv_template: [],
      response_format: "text",
    },
  });
  expect(res.status).toBe(200);
  expect(res.body.ok).toBe(true);
  expect(res.body.sample_output).toBe("hello from stdin\n");
});

test("[MUST-FAIL] runSandboxedCli enforces hard timeout even when child inherits stdout/stderr pipes", async () => {
  const t0 = Date.now();
  const res = await runSandboxedCli("/bin/sh", ["-c", "/bin/sleep 20 & /bin/sleep 20"], undefined, 150);
  const elapsed = Date.now() - t0;
  expect(elapsed).toBeLessThan(1500);
  expect(res.ok).toBe(false);
  expect(res.exit_code).toBe(124);
  expect(res.stderr).toContain("CLI timed out after 150ms");
});
