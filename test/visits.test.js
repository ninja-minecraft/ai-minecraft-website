import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { recordVisit } from "../visits.js";
import { visitSource } from "../public/visits.js";
import worker from "../worker.js";

test("YouTube attribution uses the tagged link or an exact YouTube referrer", () => {
  assert.equal(visitSource("https://site.test/?utm_source=YouTube", ""), "youtube");
  assert.equal(visitSource("https://site.test/", "https://www.youtube.com/watch?v=abc"), "youtube");
  assert.equal(visitSource("https://site.test/", "https://youtu.be/abc"), "youtube");
  assert.equal(visitSource("https://site.test/", "https://notyoutube.com/"), "other");
  assert.equal(visitSource("https://site.test/?utm_source=other", "https://youtube.com/"), "other");
  assert.equal(visitSource("https://site.test/", ""), "other");
});

test("visits persist as private daily aggregates, including repeated page loads", async () => {
  const sqlite = new DatabaseSync(":memory:");
  try {
    sqlite.exec(readFileSync(new URL("../visits.sql", import.meta.url), "utf8"));
    const db = { prepare: (sql) => ({
      bind: (...args) => ({ run: async () => sqlite.prepare(sql).run(...args) }),
    }) };
    for (const source of ["youtube", "youtube", "other"]) {
      const response = await recordVisit(new Request(`https://site.test/api/visits?source=${source}`, {
        method: "POST", headers: { origin: "https://site.test" },
      }), db);
      assert.equal(response.status, 204);
    }
    const rows = sqlite.prepare("SELECT source, visits FROM visit_counts ORDER BY source").all();
    assert.deepEqual(rows.map((row) => ({ ...row })), [{ source: "other", visits: 1 }, { source: "youtube", visits: 2 }]);
    assert.equal(sqlite.prepare("SELECT COUNT(DISTINCT day) AS days FROM visit_counts").get().days, 1);
    for (const [url, options, status] of [
      ["https://site.test/api/visits?source=youtube", {}, 405],
      ["https://site.test/api/visits?source=youtube", { method: "POST", headers: { origin: "https://elsewhere.test" } }, 403],
      ["https://site.test/api/visits?source=secret", { method: "POST", headers: { origin: "https://site.test" } }, 400],
    ]) {
      assert.equal((await recordVisit(new Request(url, options), db)).status, status);
    }
    assert.equal(sqlite.prepare("SELECT SUM(visits) AS total FROM visit_counts").get().total, 3);
  } finally {
    sqlite.close();
  }
});

test("launch Worker records visits while payments stay blocked, and rate-limits recording", async () => {
  let writes = 0;
  const env = {
    CAMPAIGN_STATE: "launch",
    DB: { prepare: () => ({ bind: () => ({ run: async () => { writes++; } }) }) },
    VISIT_LIMITER: { limit: async () => ({ success: true }) },
  };
  const request = () => new Request("https://site.test/api/visits?source=youtube", {
    method: "POST", headers: { origin: "https://site.test", "cf-connecting-ip": "127.0.0.1" },
  });
  assert.equal((await worker.fetch(request(), env)).status, 204);
  assert.equal(writes, 1);
  env.VISIT_LIMITER.limit = async () => ({ success: false });
  assert.equal((await worker.fetch(request(), env)).status, 429);
  assert.equal(writes, 1);
  assert.equal((await worker.fetch(new Request("https://site.test/api/visits"), env)).status, 405);
  assert.equal((await worker.fetch(new Request("https://site.test/api/orders", { method: "POST" }), env)).status, 503);
});
