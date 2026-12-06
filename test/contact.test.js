import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { submitContact } from "../contact.js";

function database() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(readFileSync(new URL("../contact.sql", import.meta.url), "utf8"));
  return {
    sqlite,
    db: {
      prepare: (sql) => ({
        bind: (...args) => ({ run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...args).changes) } }) }),
      }),
    },
  };
}

const valid = { name: "Viewer", email: "viewer@example.com", subject: "Short idea", message: "Boop could build a bridge." };
const request = (payload = valid) => new Request("https://site.test/api/contact", {
  method: "POST",
  headers: { "content-type": "application/json", "cf-connecting-ip": "127.0.0.1" },
  body: JSON.stringify(payload),
});

test("contact form stores one valid private message without returning it", async () => {
  const { sqlite, db } = database();
  try {
    const response = await submitContact(request(), db);
    assert.equal(response.status, 204);
    const row = sqlite.prepare("SELECT * FROM contact_messages").get();
    assert.equal(row.name, "Viewer");
    assert.equal(row.email, "viewer@example.com");
    assert.equal(row.message, "Boop could build a bridge.");
    assert.equal(row.reviewed_at, null);
    assert.equal(await response.text(), "");
  } finally {
    sqlite.close();
  }
});

test("contact form rejects invalid content and rate limits by requester", async () => {
  const { sqlite, db } = database();
  try {
    assert.equal((await submitContact(request({ ...valid, email: "invalid" }), db)).status, 400);
    assert.equal((await submitContact(request({ ...valid, message: "" }), db)).status, 400);
    const limited = { limit: async () => ({ success: false }) };
    assert.equal((await submitContact(request(), db, limited)).status, 429);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM contact_messages").get().count, 0);
  } finally {
    sqlite.close();
  }
});

test("honeypot submissions are accepted but never stored", async () => {
  const { sqlite, db } = database();
  try {
    assert.equal((await submitContact(request({ ...valid, website: "spam" }), db)).status, 204);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM contact_messages").get().count, 0);
  } finally {
    sqlite.close();
  }
});
