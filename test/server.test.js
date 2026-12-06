import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import os from "node:os";
import path from "node:path";
import { createApp } from "../server.js";

const secret = "local-test-secret";
const webhookSecret = "local-webhook-secret";
let app, server, base, directory;
const payments = new Map();
let sequence = 0;
const gateway = {
  async createOrder(amount) {
    return { id: `order_Test${++sequence}`, amount, currency: "INR" };
  },
  async fetchPayment(id) {
    return payments.get(id);
  },
};

async function post(route, data, headers = {}) {
  const response = await fetch(`${base}${route}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(data),
  });
  return { status: response.status, body: await response.json() };
}

function sign(key, value) {
  return createHmac("sha256", key).update(value).digest("hex");
}

async function webhook(data, signature = sign(webhookSecret, JSON.stringify(data))) {
  return post("/api/webhooks/razorpay", data, { "x-razorpay-signature": signature });
}

async function makeOrder(credits = 1) {
  const code = randomBytes(32).toString("base64url");
  const response = await post("/api/orders", { credits, code });
  assert.equal(response.status, 201);
  return { ...response.body, code };
}

function payment(order, suffix = "One") {
  return { id: `pay_Test${suffix}`, order_id: order.orderId, amount: order.amount, currency: "INR", status: "captured", captured: true };
}

before(async () => {
  directory = mkdtempSync(path.join(os.tmpdir(), "minecraft-site-test-"));
  app = createApp({
    databasePath: path.join(directory, "payments.sqlite"), keyId: "rzp_test_FakeKey",
    keySecret: secret, webhookSecret, gateway, logger: { error() {} },
  });
  server = createServer(app.handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  app.close();
  rmSync(directory, { recursive: true });
});

test("the campaign exposes the fixed USD goal and rejects real or incomplete credentials", async () => {
  const goal = await (await fetch(`${base}/api/goal`)).json();
  assert.deepEqual(goal, { goalUsdCents: 800_000, raisedPaise: 0, creditPricePaise: 10_000, checkoutAvailable: true, mode: "test" });
  assert.throws(() => createApp({ databasePath: ":memory:", keyId: "rzp_live_RealKey" }), /test-mode/);
  assert.throws(() => createApp({ databasePath: ":memory:", keyId: "rzp_test_FakeKey" }), /all three/);
});

test("checkout validates quantities server-side and never counts an order alone", async () => {
  for (const credits of [0, -1, 1.5, 101, "1"]) assert.equal((await post("/api/orders", { credits })).status, 400);
  assert.equal((await post("/api/orders", { credits: "x".repeat(32_769) })).status, 413);
  const order = await makeOrder(5);
  assert.equal(order.amount, 50_000);
  assert.equal((await (await fetch(`${base}/api/goal`)).json()).raisedPaise, 0);
});

test("only signed, captured, matching payments count; replay is idempotent", async () => {
  const order = await makeOrder(2);
  const item = payment(order);
  payments.set(item.id, { ...item, status: "authorized", captured: false });
  const body = { orderId: order.orderId, paymentId: item.id, signature: sign(secret, `${order.orderId}|${item.id}`) };
  assert.equal((await post("/api/verify", { ...body, signature: "0".repeat(64) })).status, 400);
  assert.equal((await post("/api/verify", body)).status, 409);
  payments.set(item.id, { ...item, amount: 1 });
  assert.equal((await post("/api/verify", body)).status, 400);
  payments.set(item.id, item);
  assert.equal((await post("/api/verify", body)).status, 200);
  assert.equal((await post("/api/verify", body)).status, 200);
  assert.equal((await webhook({ event: "payment.captured", payload: { payment: { entity: item } } })).status, 200);
  assert.equal((await (await fetch(`${base}/api/goal`)).json()).raisedPaise, 20_000);
});

test("signed refund events adjust captured totals once, even when received before capture", async () => {
  const order = await makeOrder(3);
  const item = payment(order, "Refund");
  const refund = { id: "rfnd_TestOne", payment_id: item.id, amount: 10_000, currency: "INR", status: "processed" };
  const event = { event: "refund.processed", payload: { payment: { entity: item }, refund: { entity: refund } } };
  assert.equal((await webhook(event, "0".repeat(64))).status, 400);
  assert.equal((await webhook(event)).status, 200);
  assert.equal((await webhook(event)).status, 200);
  assert.equal((await (await fetch(`${base}/api/goal`)).json()).raisedPaise, 20_000);
  assert.equal((await webhook({ event: "payment.captured", payload: { payment: { entity: item } } })).status, 200);
  assert.equal((await (await fetch(`${base}/api/goal`)).json()).raisedPaise, 40_000);
});

test("captured totals and refunds persist when the database is reopened", async () => {
  const reopened = createApp({
    databasePath: path.join(directory, "payments.sqlite"), keyId: "rzp_test_FakeKey",
    keySecret: secret, webhookSecret, gateway, logger: { error() {} },
  });
  const local = createServer(reopened.handler);
  await new Promise((resolve) => local.listen(0, "127.0.0.1", resolve));
  try {
    const url = `http://127.0.0.1:${local.address().port}`;
    assert.equal((await (await fetch(`${url}/api/goal`)).json()).raisedPaise, 40_000);
  } finally {
    await new Promise((resolve) => local.close(resolve));
    reopened.close();
  }
});

test("missing test credentials disable checkout rather than simulating payments", async () => {
  const blank = createApp({ databasePath: ":memory:" });
  const local = createServer(blank.handler);
  await new Promise((resolve) => local.listen(0, "127.0.0.1", resolve));
  try {
    const url = `http://127.0.0.1:${local.address().port}`;
    assert.equal((await (await fetch(`${url}/api/goal`)).json()).checkoutAvailable, false);
    assert.equal((await fetch(`${url}/api/orders`, { method: "POST", body: "{}" })).status, 503);
  } finally {
    await new Promise((resolve) => local.close(resolve));
    blank.close();
  }
});

test("private codes show pending, captured and refunded credit balances", async () => {
  const order = await makeOrder(3);
  const db = new DatabaseSync(path.join(directory, "payments.sqlite"), { readOnly: true });
  try {
    const stored = db.prepare("SELECT code_hash FROM credit_codes WHERE order_id = ?").get(order.orderId);
    assert.equal(stored.code_hash, createHash("sha256").update(order.code).digest("hex"));
    assert.notEqual(stored.code_hash, order.code);
    assert.equal(stored.code_hash.length, 64);
  } finally {
    db.close();
  }
  assert.deepEqual((await post("/api/credits", { code: order.code })).body,
    { status: "pending", credits: 0, redeemable: false });
  assert.equal((await post("/api/credits", { code: randomBytes(32).toString("base64url") })).status, 404);
  assert.equal((await post("/api/credits", { code: "short" })).status, 400);
  const item = payment(order, "Code");
  assert.equal((await webhook({ event: "payment.captured", payload: { payment: { entity: item } } })).status, 200);
  assert.deepEqual((await post("/api/credits", { code: order.code })).body,
    { status: "confirmed", credits: 3, redeemable: false });
  const refund = { id: "rfnd_Code", payment_id: item.id, amount: 10_000, currency: "INR", status: "processed" };
  assert.equal((await webhook({ event: "refund.processed", payload: { payment: { entity: item }, refund: { entity: refund } } })).status, 200);
  assert.deepEqual((await post("/api/credits", { code: order.code })).body,
    { status: "confirmed", credits: 2, redeemable: false });
});
