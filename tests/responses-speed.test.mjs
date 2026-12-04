import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { startSpeedAdapter } from "../server/responses-speed.mjs";

test("the Responses backend receives priority for only the selected native session", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "grok-speed-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const received = [];
  const upstream = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    received.push(JSON.parse(Buffer.concat(chunks)));
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end("data: OK\n\n");
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  t.after(() => upstream.close());
  const adapter = await startSpeedAdapter({
    directory: dir,
    upstream: `http://127.0.0.1:${upstream.address().port}/v1`,
    port: 0,
  });
  t.after(() => adapter.close());
  const a = randomUUID(),
    b = randomUUID();
  const send = async (id, model) => {
    const response = await fetch(
      `http://127.0.0.1:${adapter.address().port}/v1/responses`,
      {
        method: "POST",
        headers: { "x-grok-conv-id": id, "content-type": "application/json" },
        body: JSON.stringify({
          model,
          input: "hello",
          reasoning: { effort: "xhigh" },
        }),
      },
    );
    assert.equal(await response.text(), "data: OK\n\n");
  };
  await writeFile(join(dir, a + ".fast"), "");
  await Promise.all([send(a, "grok-4.7"), send(b, "grok-4.6")]);
  assert.equal(
    received.find((r) => r.model === "grok-4.7").service_tier,
    "priority",
  );
  assert.equal(
    received.find((r) => r.model === "grok-4.7").reasoning.effort,
    "xhigh",
  );
  assert.equal(
    received.find((r) => r.model === "grok-4.6").service_tier,
    undefined,
  );
  await rm(join(dir, a + ".fast"));
  await send(a, "composer-2.5");
  assert.equal(received.at(-1).service_tier, undefined);
});
