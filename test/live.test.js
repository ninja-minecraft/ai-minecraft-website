import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { redirectToLive, updateLiveBroadcast } from "../live.js";
import worker from "../worker.js";

const TOKEN = "private-youtube-live-token-with-32-characters";
const valid = {
  videoId: "abcdefghijk",
  broadcastId: "abcdefghijk",
  lifecycleStatus: "live",
  updatedAt: "2026-12-06T06:50:00Z",
};

function database() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(readFileSync(new URL("../live.sql", import.meta.url), "utf8"));
  const db = {
    prepare: (sql) => {
      const statement = sqlite.prepare(sql);
      return {
        first: async () => statement.get(),
        bind: (...args) => ({ run: async () => statement.run(...args) }),
      };
    },
  };
  return { sqlite, db };
}

function update(payload = valid, token = TOKEN) {
  return new Request("https://site.test/api/private/live", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
}

test("private live update is authenticated and /live redirects to the current video", async () => {
  const { sqlite, db } = database();
  try {
    assert.equal((await updateLiveBroadcast(update(), db, TOKEN)).status, 204);
    const response = await redirectToLive(new Request("https://site.test/live"), db);
    assert.equal(response.status, 302);
    assert.equal(response.headers.get("location"), "https://www.youtube.com/watch?v=abcdefghijk");
    assert.equal(sqlite.prepare("SELECT video_id FROM live_broadcast").get().video_id, "abcdefghijk");
  } finally {
    sqlite.close();
  }
});

test("live route remains unavailable until a valid live broadcast exists", async () => {
  const { sqlite, db } = database();
  try {
    assert.equal((await redirectToLive(new Request("https://site.test/live"), db)).status, 503);
    assert.equal((await updateLiveBroadcast(update(), db, "wrong-secret-with-32-characters-minimum")).status, 401);
    assert.equal((await updateLiveBroadcast(update({ videoId: "bad!" }), db, TOKEN)).status, 400);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM live_broadcast").get().count, 0);
  } finally {
    sqlite.close();
  }
});

test("stale private broadcasts cannot replace the latest redirect", async () => {
  const { sqlite, db } = database();
  try {
    await updateLiveBroadcast(update(), db, TOKEN);
    await updateLiveBroadcast(update({
      videoId: "lmnopqrstuv",
      broadcastId: "lmnopqrstuv",
      updatedAt: "2026-12-06T06:49:00Z",
    }), db, TOKEN);
    const row = sqlite.prepare("SELECT video_id FROM live_broadcast").get();
    assert.equal(row.video_id, "abcdefghijk");
  } finally {
    sqlite.close();
  }
});

test("Worker routes /live before public assets and protects the private update", async () => {
  let assetsCalled = false;
  const { sqlite, db } = database();
  try {
    await updateLiveBroadcast(update(), db, TOKEN);
    const env = { DB: db, ASSETS: { fetch: async () => { assetsCalled = true; return new Response("asset"); } },
      YOUTUBE_LIVE_PUBLISH_TOKEN: TOKEN,
    };
    const redirect = await worker.fetch(new Request("https://site.test/live"), env);
    assert.equal(redirect.status, 302);
    assert.equal(assetsCalled, false);
    const unauthorized = await worker.fetch(new Request("https://site.test/api/private/live", {
      method: "POST", body: "{}", headers: { "content-type": "application/json" },
    }), env);
    assert.equal(unauthorized.status, 401);
  } finally {
    sqlite.close();
  }
});
