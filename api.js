import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { Buffer } from "node:buffer";

export const GOAL_USD_CENTS = 800_000;
export const CREDIT_PRICE = 10_000;
const MAX_BODY = 32_768;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function signatureMatches(secret, body, signature) {
  if (typeof signature !== "string" || !/^[a-f0-9]{64}$/i.test(signature)) return false;
  const expected = createHmac("sha256", secret).update(body).digest();
  return timingSafeEqual(expected, Buffer.from(signature, "hex"));
}

function isId(value, prefix) {
  return typeof value === "string" && new RegExp(`^${prefix}_[A-Za-z0-9]+$`).test(value);
}

function codeHash(code) {
  if (typeof code !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(code)) {
    throw new HttpError(400, "Invalid private code.");
  }
  return createHash("sha256").update(code).digest("hex");
}

function jsonResponse(status, body) {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

async function readBody(request) {
  if (!request.body) return Buffer.alloc(0);
  const reader = request.body.getReader();
  const parts = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_BODY) {
        await reader.cancel();
        throw new HttpError(413, "Request is too large.");
      }
      parts.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(parts);
}

function parseJson(body) {
  try {
    const data = JSON.parse(body.toString("utf8"));
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Expected an object");
    return data;
  } catch {
    throw new HttpError(400, "Invalid JSON request.");
  }
}

function createGateway(keyId, keySecret) {
  async function request(url, options = {}) {
    const response = await fetch(`https://api.razorpay.com/v1${url}`, {
      ...options,
      headers: {
        authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}`,
        "content-type": "application/json",
      },
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error(`Razorpay API returned HTTP ${response.status}`);
    return response.json();
  }
  return {
    createOrder: (amount) => request("/orders", {
      method: "POST",
      body: JSON.stringify({ amount, currency: "INR", receipt: randomUUID(), partial_payment: false }),
    }),
    fetchPayment: (id) => request(`/payments/${encodeURIComponent(id)}`),
  };
}

export function createApi({ db, keyId = "", keySecret = "", webhookSecret = "", gateway, logger = console }) {
  if (keyId && !/^rzp_test_[A-Za-z0-9]+$/.test(keyId)) {
    throw new Error("Only Razorpay test-mode key IDs are allowed.");
  }
  const configured = Boolean(keyId && keySecret && webhookSecret);
  if ([keyId, keySecret, webhookSecret].some(Boolean) && !configured) {
    throw new Error("Set all three Razorpay test credentials, or leave all three empty.");
  }
  const client = gateway ?? (configured ? createGateway(keyId, keySecret) : null);
  const findOrder = (id) => db.prepare("SELECT * FROM orders WHERE id = ?").bind(id).first();
  const total = async () => (await db.prepare(`
    SELECT COALESCE(SUM(amount - MIN(amount, COALESCE(
      (SELECT SUM(amount) FROM refunds WHERE payment_id = orders.payment_id), 0
    ))), 0) AS raised FROM orders WHERE captured = 1
  `).first()).raised;

  async function validatePayment(payment) {
    if (!payment || !isId(payment.id, "pay") || !isId(payment.order_id, "order")) {
      throw new HttpError(400, "Invalid payment details.");
    }
    const order = await findOrder(payment.order_id);
    if (!order) throw new HttpError(404, "Payment order not found.");
    if (payment.amount !== order.amount || payment.currency !== "INR") {
      throw new HttpError(400, "Payment amount or currency does not match the order.");
    }
    if (order.payment_id && order.payment_id !== payment.id) {
      throw new HttpError(409, "Order already has a different captured payment.");
    }
    return order;
  }

  async function recordCaptured(payment) {
    await validatePayment(payment);
    if (payment.status !== "captured" || payment.captured !== true) {
      throw new HttpError(409, "Payment has not been captured yet.");
    }
    const result = await db.prepare(
      "UPDATE orders SET payment_id = ?, captured = 1 WHERE id = ? AND (payment_id IS NULL OR payment_id = ?)"
    ).bind(payment.id, payment.order_id, payment.id).run();
    if (!result.meta.changes) throw new HttpError(409, "Order already has a different captured payment.");
  }

  return async function handleApi(request) {
    try {
      const { pathname } = new URL(request.url);
      if (request.method === "GET" && pathname === "/api/goal") {
        return jsonResponse(200, {
          goalUsdCents: GOAL_USD_CENTS, raisedPaise: await total(), creditPricePaise: CREDIT_PRICE,
          checkoutAvailable: configured, mode: "test",
        });
      }
      if (request.method === "POST" && pathname === "/api/orders") {
        if (!configured) throw new HttpError(503, "Test checkout is not configured yet.");
        const { credits, code } = parseJson(await readBody(request));
        if (!Number.isInteger(credits) || credits < 1 || credits > 100) {
          throw new HttpError(400, "Choose between 1 and 100 credits.");
        }
        const hash = codeHash(code);
        const amount = credits * CREDIT_PRICE;
        const order = await client.createOrder(amount);
        if (!isId(order.id, "order") || order.amount !== amount || order.currency !== "INR") {
          throw new Error("Razorpay returned an invalid order.");
        }
        await db.batch([
          db.prepare("INSERT INTO orders (id, amount, credits) VALUES (?, ?, ?)").bind(order.id, amount, credits),
          db.prepare("INSERT INTO credit_codes (code_hash, order_id) VALUES (?, ?)").bind(hash, order.id),
        ]);
        return jsonResponse(201, { orderId: order.id, amount, currency: "INR", keyId });
      }
      if (request.method === "POST" && pathname === "/api/credits") {
        const { code } = parseJson(await readBody(request));
        const order = await db.prepare(`
          SELECT orders.amount, orders.credits, orders.captured,
            COALESCE((SELECT SUM(amount) FROM refunds WHERE payment_id = orders.payment_id), 0) AS refunded
          FROM credit_codes JOIN orders ON orders.id = credit_codes.order_id
          WHERE credit_codes.code_hash = ?
        `).bind(codeHash(code)).first();
        if (!order) throw new HttpError(404, "Code not found.");
        const remaining = Math.max(0, order.amount - order.refunded);
        return jsonResponse(200, {
          status: order.captured ? "confirmed" : "pending",
          credits: order.captured ? Math.floor(remaining / (order.amount / order.credits)) : 0,
          redeemable: false,
        });
      }
      if (request.method === "POST" && pathname === "/api/verify") {
        if (!configured) throw new HttpError(503, "Test checkout is not configured yet.");
        const data = parseJson(await readBody(request));
        if (!isId(data.orderId, "order") || !isId(data.paymentId, "pay")) {
          throw new HttpError(400, "Invalid payment details.");
        }
        if (!await findOrder(data.orderId)) throw new HttpError(404, "Payment order not found.");
        if (!signatureMatches(keySecret, `${data.orderId}|${data.paymentId}`, data.signature)) {
          throw new HttpError(400, "Payment signature is invalid.");
        }
        const payment = await client.fetchPayment(data.paymentId);
        if (payment.id !== data.paymentId || payment.order_id !== data.orderId) {
          throw new HttpError(400, "Payment does not match the checkout.");
        }
        await recordCaptured(payment);
        return jsonResponse(200, { confirmed: true, raisedPaise: await total() });
      }
      if (request.method === "POST" && pathname === "/api/webhooks/razorpay") {
        if (!configured) throw new HttpError(503, "Test checkout is not configured yet.");
        const body = await readBody(request);
        if (!signatureMatches(webhookSecret, body, request.headers.get("x-razorpay-signature"))) {
          throw new HttpError(400, "Webhook signature is invalid.");
        }
        const event = parseJson(body);
        if (event.event === "payment.captured") {
          await recordCaptured(event.payload?.payment?.entity);
        } else if (event.event === "refund.processed") {
          const payment = event.payload?.payment?.entity;
          const refund = event.payload?.refund?.entity;
          const order = await validatePayment(payment);
          if (!isId(refund?.id, "rfnd") || refund.payment_id !== payment.id || refund.currency !== "INR"
              || !Number.isInteger(refund.amount) || refund.amount <= 0 || refund.amount > order.amount
              || refund.status !== "processed") {
            throw new HttpError(400, "Invalid refund details.");
          }
          await db.prepare("INSERT OR IGNORE INTO refunds (id, payment_id, amount) VALUES (?, ?, ?)")
            .bind(refund.id, payment.id, refund.amount).run();
        }
        return jsonResponse(200, { received: true });
      }
      throw new HttpError(404, "Not found.");
    } catch (error) {
      if (!(error instanceof HttpError)) logger.error("Request failed:", error);
      return jsonResponse(error instanceof HttpError ? error.status : 500,
        { error: error instanceof HttpError ? error.message : "The request failed. Please try again." });
    }
  };
}
