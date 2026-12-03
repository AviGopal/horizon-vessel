import { expect, test } from "bun:test";
import { probeTarget } from "../src/probe";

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
