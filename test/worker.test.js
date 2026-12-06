import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.js";

test("Worker serves assets and routes campaign requests to D1", async () => {
  const env = {
    ASSETS: { fetch: async () => new Response("static asset") },
    DB: { prepare: () => ({ first: async () => ({ raised: 12_300 }) }) },
  };
  const asset = await worker.fetch(new Request("https://example.test/"), env);
  assert.equal(await asset.text(), "static asset");
  const response = await worker.fetch(new Request("https://example.test/api/goal"), env);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), {
    goalUsdCents: 800_000, raisedPaise: 12_300, creditPricePaise: 10_000,
    checkoutAvailable: false, mode: "test",
  });
});

test("Worker rejects oversized requests before calling Razorpay", async () => {
  const env = {
    DB: {},
    CHECKOUT_LIMITER: { limit: async () => ({ success: true }) },
    RAZORPAY_KEY_ID: "rzp_test_FakeKey",
    RAZORPAY_KEY_SECRET: "test-secret",
    RAZORPAY_WEBHOOK_SECRET: "test-webhook-secret",
  };
  const request = new Request("https://example.test/api/orders", {
    method: "POST",
    headers: { "cf-connecting-ip": "127.0.0.1" },
    body: "x".repeat(32_769),
  });
  const response = await worker.fetch(request, env);
  assert.equal(response.status, 413);
});

test("Worker rate-limits private-code lookups", async () => {
  const env = { CHECKOUT_LIMITER: { limit: async () => ({ success: false }) } };
  const request = new Request("https://example.test/api/credits", {
    method: "POST", headers: { "cf-connecting-ip": "127.0.0.1" }, body: "{}",
  });
  const response = await worker.fetch(request, env);
  assert.equal(response.status, 429);
});

test("public launch shows no test totals and blocks payment endpoints", async () => {
  const env = { CAMPAIGN_STATE: "launch" };
  const response = await worker.fetch(new Request("https://example.test/api/goal"), env);
  assert.deepEqual(await response.json(), {
    goalUsdCents: 800_000, raisedPaise: null, creditPricePaise: 10_000,
    checkoutAvailable: false, mode: "launch",
  });
  const payment = await worker.fetch(new Request("https://example.test/api/orders", {
    method: "POST", body: "{}",
  }), env);
  assert.equal(payment.status, 503);
});

test("Worker exposes the privacy policy as a public static page", async () => {
  let requestedPath;
  const env = {
    ASSETS: { fetch: async (request) => {
      requestedPath = new URL(request.url).pathname;
      return new Response("privacy policy");
    } },
  };
  const response = await worker.fetch(new Request("https://site.test/privacy"), env);
  assert.equal(await response.text(), "privacy policy");
  assert.equal(requestedPath, "/privacy.html");
});
