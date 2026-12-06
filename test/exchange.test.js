import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchUsdInrRate, paiseToUsd } from "../public/exchange.js";

test("converts INR paise to USD using the quoted USD-to-INR rate", () => {
  assert.equal(paiseToUsd(10_000, 100), 1);
  assert.equal(paiseToUsd(72_000_000, 90), 8_000);
});

test("falls back when the primary rate is invalid", async () => {
  const urls = [];
  const rate = await fetchUsdInrRate(async (url) => {
    urls.push(url);
    return Response.json(urls.length === 1
      ? { date: "2026-12-01", usd: { inr: 0 } }
      : { date: "2026-12-02", usd: { inr: 90 } });
  });
  assert.equal(urls.length, 2);
  assert.deepEqual(rate, { date: "2026-12-02", rate: 90 });
});

test("reports failure when both rate services fail", async () => {
  await assert.rejects(
    fetchUsdInrRate(async () => new Response(null, { status: 503 })),
    /Both exchange-rate services failed/
  );
});
