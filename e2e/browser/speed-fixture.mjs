import { execFile, spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { once } from "node:events";

const run = promisify(execFile);
const models = {
  "grok-4.7": 500000,
  "grok-4.6": 256000,
  "composer-2.5": 200000,
};

// This receiver is the only inference endpoint configured in the isolated profile.
function receiver(rows) {
  return createServer(async (req, res) => {
    if (req.url === "/v1/models") {
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          data: Object.keys(models).map((id) => ({ id, object: "model" })),
        }),
      );
      return;
    }
    if (req.url !== "/v1/responses") return res.writeHead(404).end();
    const parts = [];
    for await (const part of req) parts.push(part);
    const body = JSON.parse(Buffer.concat(parts));
    const last = body.input?.filter?.((i) => i.role === "user").at(-1);
    const tag = JSON.stringify(last ?? "")
      .match(/SPEEDTEST_[A-Z0-9]+/g)
      ?.at(-1);
    const session = req.headers["x-grok-conv-id"];
    if (tag && /^[0-9a-f-]{36}$/i.test(session ?? "")) {
      rows.push({
        tag,
        session,
        model: body.model,
        tier: body.service_tier,
        effort: body.reasoning?.effort,
      });
    }
    const id = "resp_" + randomUUID();
    const text = "ACK_" + (tag ?? "AUX");
    const item = {
      id: "msg_" + randomUUID(),
      type: "message",
      role: "assistant",
      status: "completed",
      content: [{ type: "output_text", text, annotations: [] }],
    };
    const response = {
      id,
      model: body.model,
      object: "response",
      created_at: Math.floor(Date.now() / 1000),
      status: "in_progress",
      output: [],
    };
    const frames = [
      ["response.created", { response }],
      [
        "response.output_item.added",
        {
          output_index: 0,
          item: { ...item, status: "in_progress", content: [] },
        },
      ],
      [
        "response.output_text.delta",
        { output_index: 0, content_index: 0, item_id: item.id, delta: text },
      ],
      ["response.output_item.done", { output_index: 0, item }],
      [
        "response.completed",
        {
          response: {
            ...response,
            status: "completed",
            output: [item],
            usage: {
              input_tokens: 10,
              output_tokens: 1,
              total_tokens: 11,
              input_tokens_details: { cached_tokens: 0 },
              output_tokens_details: { reasoning_tokens: 0 },
            },
          },
        },
      ],
    ];
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "x-request-id": randomUUID(),
    });
    res.end(
      frames
        .map(
          ([type, data], sequence_number) =>
            `event: ${type}\ndata: ${JSON.stringify({ type, sequence_number, ...data })}\n\n`,
        )
        .join(""),
    );
  });
}

export async function speedFixture(use) {
  if (!process.env.MAACS_WEB_DIST)
    throw new Error("Set MAACS_WEB_DIST to the built web directory");
  const root = await mkdtemp(join(tmpdir(), "grok-speed-browser-"));
  const rows = [];
  const backend = receiver(rows);
  let child, exited;
  try {
    backend.listen(0, "127.0.0.1");
    await once(backend, "listening");
    const url = `http://127.0.0.1:${backend.address().port}/v1`;
    const source = join(root, "source");
    await mkdir(source);
    const config = [
      "[cli]",
      "auto_update=false",
      "[models]",
      'default="grok-4.7"',
      'disabled_models=["grok-4.5"]',
      "[endpoints]",
      `models_list_url="${url}/models"`,
    ];
    for (const [id, window] of Object.entries(models)) {
      config.push(
        `[model."${id}"]`,
        `name="${id}"`,
        `model="${id}"`,
        `context_window=${window}`,
        'api_backend="responses"',
        'api_key="local-test"',
        `base_url="${url}"`,
      );
      if (id.startsWith("grok-"))
        config.push(
          'reasoning_efforts=[{value="low"},{value="medium"},{value="high",default=true},{value="xhigh"}]',
        );
    }
    await writeFile(join(source, "config.toml"), config.join("\n") + "\n", {
      mode: 0o600,
    });
    const env = {
      PATH: process.env.PATH,
      HOME: root,
      TMPDIR: root,
      GROK_HOME: source,
      LANG: "C.UTF-8",
      HTTP_PROXY: "http://127.0.0.1:9",
      HTTPS_PROXY: "http://127.0.0.1:9",
      ALL_PROXY: "http://127.0.0.1:9",
      NO_PROXY: "127.0.0.1,localhost",
    };
    const launcher = fileURLToPath(
      new URL("../../scripts/start-speed-preview.py", import.meta.url),
    );
    child = spawn(
      "python3",
      [
        launcher,
        "--web-dist",
        process.env.MAACS_WEB_DIST,
        "--receipt",
        join(root, "receipts"),
      ],
      { env, stdio: ["ignore", "pipe", "inherit"] },
    );
    exited = once(child, "close");
    const log = createInterface({ input: child.stdout });
    let origin;
    for await (const line of log) {
      origin = line.match(/^MAACS preview (http:\/\/127\.0\.0\.1:\d+) /)?.[1];
      if (origin) break;
    }
    if (!origin) throw new Error("Isolated web daemon failed to start");
    const preview = join(
      root,
      (await readdir(root)).find((n) => n.startsWith("grok-speed-preview-")),
    );
    async function cli(args) {
      const result = await run(
        "paseo",
        [...args, "--host", new URL(origin).host, "--json"],
        { env, timeout: 45000 },
      );
      return JSON.parse(result.stdout);
    }
    async function session(title, model, tag) {
      await cli([
        "run",
        "--cwd",
        join(preview, "workspace"),
        "--title",
        title,
        "--provider",
        "grok-build/" + model,
        "--wait-timeout",
        "30s",
        tag,
      ]);
      const agent = (await cli(["ls", "--global"])).find(
        (a) => a.name === title,
      );
      if (agent.status === "error")
        throw new Error(
          (
            await run(
              "paseo",
              ["logs", agent.id, "--host", new URL(origin).host],
              { env },
            )
          ).stdout.slice(-1200),
        );
    }
    await use({ origin, rows, session });
  } finally {
    if (child) {
      child.kill("SIGTERM");
      await exited;
    }
    backend.closeAllConnections();
    if (backend.listening)
      await new Promise((resolve) => backend.close(resolve));
    await rm(root, { recursive: true, force: true });
  }
}
