import { createServer, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { appendFile, mkdir, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { createHash } from "node:crypto";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import * as zlib from "node:zlib";

const models = new Set(["grok-4.6", "grok-4.7", "composer-2.5"]);
const nativeId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const bodyLimit = 50 * 1024 * 1024;
const decoders = {
  gzip: promisify(zlib.gunzip),
  deflate: promisify(zlib.inflate),
  ...(zlib.zstdDecompress ? { zstd: promisify(zlib.zstdDecompress) } : {}),
};

function headersForNextHop(headers) {
  const result = { ...headers };
  for (const key of [
    "connection",
    "keep-alive",
    "proxy-connection",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
    ...String(headers.connection ?? "")
      .toLowerCase()
      .split(",")
      .map((s) => s.trim()),
  ])
    delete result[key];
  return result;
}

async function selected(directory, id) {
  if (typeof id !== "string" || !nativeId.test(id)) return false;
  try {
    return (await stat(join(directory, id + ".fast"))).isFile();
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

/** The operator configures this loopback endpoint as the three models' Responses base URL. */
export async function startSpeedAdapter({
  directory,
  upstream,
  port,
  receipt,
}) {
  if (!isAbsolute(directory))
    throw new Error("A private absolute state directory is required");
  const base = new URL(upstream);
  if (
    !["http:", "https:"].includes(base.protocol) ||
    base.username ||
    base.password ||
    base.search ||
    base.hash
  )
    throw new Error("Invalid upstream API base URL");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const info = await stat(directory);
  if (info.uid !== process.getuid() || info.mode & 0o077)
    throw new Error("The state directory must be private to this user (0700)");
  const request = base.protocol === "https:" ? httpsRequest : httpRequest;
  const server = createServer(async (req, res) => {
    const abort = new AbortController();
    res.once("close", () => abort.abort());
    try {
      const url = new URL(req.url, "http://localhost");
      const inference =
        req.method === "POST" && url.pathname === "/v1/responses";
      if (
        !inference &&
        !(req.method === "GET" && url.pathname === "/v1/models")
      ) {
        res.writeHead(404).end();
        return;
      }
      const headers = headersForNextHop(req.headers);
      delete headers.host;
      let body;
      let record;
      if (inference) {
        const chunks = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > bodyLimit) {
            res.writeHead(413).end();
            return;
          }
          chunks.push(chunk);
        }
        body = Buffer.concat(chunks);
        const encoding = headers["content-encoding"];
        if (encoding && encoding !== "identity") {
          if (!Object.hasOwn(decoders, encoding)) {
            res.writeHead(415).end();
            return;
          }
          body = await decoders[encoding](body, { maxOutputLength: bodyLimit });
          delete headers["content-encoding"];
        }
        let data;
        try {
          data = JSON.parse(body);
        } catch {
          res.writeHead(400).end();
          return;
        }
        if (!models.has(data?.model)) {
          res.writeHead(400).end("Unsupported model");
          return;
        }
        const incomingTier = data.service_tier ?? null;
        const session = req.headers["x-grok-conv-id"];
        if (await selected(directory, session)) {
          data.service_tier = "priority";
          body = Buffer.from(JSON.stringify(data));
        }
        headers["content-length"] = String(body.length);
        if (receipt)
          record = {
            utc: new Date().toISOString(),
            model: data.model,
            session,
            effort: data.reasoning?.effort ?? null,
            cliTier: incomingTier,
            sentTier: data.service_tier ?? null,
          };
      }
      const target = new URL(base);
      target.pathname =
        base.pathname.replace(/\/$/, "") + url.pathname.slice(3);
      target.search = url.search;
      const response = await new Promise((resolve, reject) => {
        const outgoing = request(
          target,
          { method: req.method, headers, signal: abort.signal },
          resolve,
        );
        outgoing.on("error", reject);
        outgoing.end(body);
      });
      res.writeHead(response.statusCode, headersForNextHop(response.headers));
      if (record) {
        const digest = createHash("sha256");
        let opening = Buffer.alloc(0);
        const copy = new Transform({
          transform(chunk, _, done) {
            digest.update(chunk);
            if (opening.length < 32768)
              opening = Buffer.concat([
                opening,
                chunk.subarray(0, 32768 - opening.length),
              ]);
            done(null, chunk);
          },
        });
        await pipeline(response, copy, res);
        for (const line of opening.toString().split("\n")) {
          if (!line.startsWith("data:")) continue;
          try {
            const event = JSON.parse(line.slice(5));
            if (event.response?.id) {
              record.responseId = event.response.id;
              break;
            }
          } catch {
            /* Incomplete or non-JSON frame. The stream hash still identifies it. */
          }
        }
        await appendFile(
          receipt,
          JSON.stringify({
            ...record,
            status: response.statusCode,
            requestId: response.headers["x-request-id"] ?? null,
            responseSha256: digest.digest("hex"),
          }) + "\n",
          { mode: 0o600 },
        );
      } else await pipeline(response, res);
    } catch {
      if (!res.headersSent)
        res.writeHead(502).end("Responses adapter request failed");
      else res.destroy();
    }
  });
  await new Promise((resolve, reject) =>
    server.once("error", reject).listen(port, "127.0.0.1", resolve),
  );
  return server;
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const [directory, upstream, port, receipt] = process.argv.slice(2);
  const server = await startSpeedAdapter({
    directory,
    upstream,
    port: Number(port),
    receipt,
  });
  console.log(`Listening on http://127.0.0.1:${server.address().port}/v1`);
}
