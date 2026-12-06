import { createServer } from "node:http";
import { mkdirSync, readFileSync } from "node:fs";
import { Readable } from "node:stream";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createApi } from "./api.js";
import { recordVisit } from "./visits.js";
import { recordEnergy } from "./energy.js";
import { redirectToLive, updateLiveBroadcast } from "./live.js";

const ROOT = path.dirname(fileURLToPath(import.meta.url));

export function createApp({ databasePath, keyId = "", keySecret = "", webhookSecret = "", gateway, logger = console }) {
  if (databasePath !== ":memory:") mkdirSync(path.dirname(databasePath), { recursive: true, mode: 0o700 });
  const sqlite = new DatabaseSync(databasePath);
  sqlite.exec(readFileSync(path.join(ROOT, "schema.sql"), "utf8"));
  sqlite.exec(readFileSync(path.join(ROOT, "visits.sql"), "utf8"));
  sqlite.exec(readFileSync(path.join(ROOT, "energy.sql"), "utf8"));
  sqlite.exec(readFileSync(path.join(ROOT, "live.sql"), "utf8"));
  const db = {
    prepare(sql) {
      const statement = sqlite.prepare(sql);
      function bind(...params) {
        return {
          first: async () => statement.get(...params) ?? null,
          run: () => ({ meta: { changes: Number(statement.run(...params).changes) } }),
        };
      }
      return { bind, ...bind() };
    },
    batch(statements) {
      sqlite.exec("BEGIN");
      try {
        const results = statements.map((statement) => statement.run());
        sqlite.exec("COMMIT");
        return results;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  };
  let handleApi;
  try {
    handleApi = createApi({ db, keyId, keySecret, webhookSecret, gateway, logger });
  } catch (error) {
    sqlite.close();
    throw error;
  }

  async function handler(req, res) {
    try {
      const url = new URL(req.url, `http://${req.headers.host ?? "localhost"}`);
      if (url.pathname === "/live") {
        const response = await redirectToLive(new Request(url, { method: req.method }), db);
        res.writeHead(response.status, Object.fromEntries(response.headers));
        res.end(Buffer.from(await response.arrayBuffer()));
        return;
      }
      if (url.pathname.startsWith("/api/")) {
        const request = new Request(url, {
          method: req.method,
          headers: req.headers,
          ...(req.method === "GET" || req.method === "HEAD"
            ? {} : { body: Readable.toWeb(req), duplex: "half" }),
        });
        const response = url.pathname === "/api/visits" ? await recordVisit(request, db)
          : url.pathname === "/api/private/energy"
            ? await recordEnergy(request, db, process.env.ENERGY_ANALYTICS_TOKEN)
            : url.pathname === "/api/private/live"
              ? await updateLiveBroadcast(request, db, process.env.YOUTUBE_LIVE_PUBLISH_TOKEN)
            : await handleApi(request);
        res.writeHead(response.status, Object.fromEntries(response.headers));
        res.end(Buffer.from(await response.arrayBuffer()));
        return;
      }
      const assets = {
        "/": ["index.html", "text/html; charset=utf-8"],
        "/style.css": ["style.css", "text/css; charset=utf-8"],
        "/app.js": ["app.js", "text/javascript; charset=utf-8"],
        "/exchange.js": ["exchange.js", "text/javascript; charset=utf-8"],
        "/visits.js": ["visits.js", "text/javascript; charset=utf-8"],
      };
      if (req.method === "GET" && Object.hasOwn(assets, url.pathname)) {
        const [file, type] = assets[url.pathname];
        res.writeHead(200, {
          "content-type": type, "x-content-type-options": "nosniff", "referrer-policy": "strict-origin-when-cross-origin",
          "cache-control": "no-cache",
        });
        res.end(readFileSync(path.join(ROOT, "public", file)));
        return;
      }
      res.writeHead(404, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify({ error: "Not found." }));
    } catch (error) {
      logger.error("Request failed:", error);
      if (!res.headersSent) {
        res.writeHead(500, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
        res.end(JSON.stringify({ error: "The request failed. Please try again." }));
      } else res.destroy();
    }
  }

  return { handler, close: () => sqlite.close() };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("PORT must be between 1 and 65535.");
  const app = createApp({
    databasePath: path.join(ROOT, "data", "test-payments.sqlite"),
    keyId: process.env.RAZORPAY_KEY_ID,
    keySecret: process.env.RAZORPAY_KEY_SECRET,
    webhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET,
  });
  const server = createServer(app.handler);
  server.listen(port, "127.0.0.1", () => console.log(`Test website listening on http://127.0.0.1:${port}`));
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => server.close(() => app.close()));
}
