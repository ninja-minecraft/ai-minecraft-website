import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { recordEnergy } from "../energy.js";
import worker from "../worker.js";

const TOKEN = "test-energy-token-with-at-least-32-characters";
const reading = (overrides = {}) => ({
  source: "tuya_energy_events",
  month: "2026-12",
  timezone: "Asia/Kolkata",
  tracking_started_at: "2026-12-06T02:00:00+05:30",
  updated_at: "2026-12-06T04:00:00+05:30",
  first_energy_event_at: "2026-12-06T03:00:00Z",
  last_energy_event_at: "2026-12-06T03:40:00Z",
  last_message_received_at: "2026-12-06T03:40:01Z",
  connection_state: "connected",
  received_energy_events: 2,
  reported_kwh: "0.250",
  coverage: "received_events_only",
  full_month_total: false,
  ...overrides,
});

function database() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(readFileSync(new URL("../energy.sql", import.meta.url), "utf8"));
  const db = { prepare: (sql) => ({
    bind: (...args) => ({
      run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...args).changes) } }),
    }),
  }) };
  return { sqlite, db };
}

function request(body = reading(), token = TOKEN) {
  return new Request("https://site.test/api/private/energy", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

test("private monthly energy is authenticated, validated and upserted", async () => {
  const { sqlite, db } = database();
  try {
    assert.equal((await recordEnergy(request(), db, TOKEN)).status, 200);
    const row = sqlite.prepare("SELECT * FROM energy_metrics").get();
    assert.equal(row.month, "2026-12");
    assert.equal(row.reported_kwh, "0.250");
    assert.equal(row.received_energy_events, 2);
    assert.equal(row.full_month_total, 0);
    assert.equal(row.coverage, "received_events_only");
    const newer = await recordEnergy(request(reading({
      updated_at: "2026-12-06T04:01:00+05:30", received_energy_events: 3, reported_kwh: "0.350",
    })), db, TOKEN);
    assert.deepEqual(await newer.json(), { stored: true, month: "2026-12", fullMonthTotal: false });
    assert.equal(sqlite.prepare("SELECT reported_kwh FROM energy_metrics").get().reported_kwh, "0.350");
  } finally {
    sqlite.close();
  }
});

test("private energy rejects unauthenticated, malformed, public-total and oversized requests", async () => {
  const { sqlite, db } = database();
  try {
    for (const [incoming, token, status] of [
      [request(), "wrong-secret-with-32-characters-minimum", 401],
      [request(reading({ full_month_total: true })), TOKEN, 400],
      [request(reading({ coverage: "complete_month" })), TOKEN, 400],
      [request(reading({ reported_kwh: "-1" })), TOKEN, 400],
      [request(reading({ received_energy_events: -1 })), TOKEN, 400],
      [request("x".repeat(4097)), TOKEN, 400],
    ]) assert.equal((await recordEnergy(incoming, db, token)).status, status);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM energy_metrics").get().count, 0);
  } finally {
    sqlite.close();
  }
});

test("stale and lower-event monthly readings cannot overwrite newer aggregates", async () => {
  const { sqlite, db } = database();
  try {
    await recordEnergy(request(), db, TOKEN);
    const stale = await recordEnergy(request(reading({
      updated_at: "2026-12-06T03:59:00+05:30", received_energy_events: 3, reported_kwh: "99",
    })), db, TOKEN);
    const lowerCount = await recordEnergy(request(reading({
      updated_at: "2026-12-06T04:02:00+05:30", received_energy_events: 1, reported_kwh: "99",
    })), db, TOKEN);
    assert.deepEqual(await stale.json(), { stored: false, month: "2026-12", fullMonthTotal: false });
    assert.deepEqual(await lowerCount.json(), { stored: false, month: "2026-12", fullMonthTotal: false });
    const row = sqlite.prepare("SELECT reported_kwh, received_energy_events FROM energy_metrics").get();
    assert.deepEqual({ ...row }, { reported_kwh: "0.250", received_energy_events: 2 });
  } finally {
    sqlite.close();
  }
});

test("launch Worker routes private energy only with the configured secret", async () => {
  const env = { CAMPAIGN_STATE: "launch", DB: {}, ENERGY_ANALYTICS_TOKEN: TOKEN };
  const missing = await worker.fetch(new Request("https://site.test/api/private/energy", {
    method: "POST", body: "{}", headers: { "content-type": "application/json" },
  }), env);
  assert.equal(missing.status, 401);
});
