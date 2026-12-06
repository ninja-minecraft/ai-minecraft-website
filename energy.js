const MAX_BODY_BYTES = 4096;
const HEADERS = { "cache-control": "no-store" };

function secureTokenMatches(expected, supplied) {
  if (typeof expected !== "string" || expected.length < 32 || typeof supplied !== "string") return false;
  const left = new TextEncoder().encode(expected);
  const right = new TextEncoder().encode(supplied);
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index++) difference |= left[index] ^ right[index];
  return difference === 0;
}

function text(value, field, { max = 128, nullable = false } = {}) {
  if (nullable && value === null) return null;
  if (typeof value !== "string" || !value || value.length > max) {
    throw new Error(`Invalid ${field}.`);
  }
  return value;
}

function timestamp(value, field, nullable = false) {
  const checked = text(value, field, { max: 40, nullable });
  if (checked !== null && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(checked)) {
    throw new Error(`Invalid ${field}.`);
  }
  return checked;
}

function validatedReading(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("Invalid request.");
  const month = text(payload.month, "month", { max: 7 });
  if (!/^\d{4}-(?:0[1-9]|1[0-2])$/.test(month)) throw new Error("Invalid month.");
  const kwh = text(payload.reported_kwh, "reported_kwh", { max: 64 });
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,12})?$/.test(kwh) || BigInt(kwh.split(".")[0]) > 1_000_000n) {
    throw new Error("Invalid reported_kwh.");
  }
  const count = payload.received_energy_events;
  if (!Number.isSafeInteger(count) || count < 0) throw new Error("Invalid received_energy_events.");
  if (payload.full_month_total !== false || payload.coverage !== "received_events_only") {
    throw new Error("Only partial event coverage is accepted.");
  }
  if (payload.source !== "tuya_energy_events" || payload.timezone !== "Asia/Kolkata") {
    throw new Error("Invalid energy source metadata.");
  }
  if (!["connecting", "connected", "disconnected", "failed"].includes(payload.connection_state)) {
    throw new Error("Invalid connection_state.");
  }
  return {
    month,
    source: payload.source,
    timezone: payload.timezone,
    trackingStartedAt: timestamp(payload.tracking_started_at, "tracking_started_at"),
    updatedAt: timestamp(payload.updated_at, "updated_at"),
    firstEventAt: timestamp(payload.first_energy_event_at, "first_energy_event_at", true),
    lastEventAt: timestamp(payload.last_energy_event_at, "last_energy_event_at", true),
    lastMessageAt: timestamp(payload.last_message_received_at, "last_message_received_at", true),
    connectionState: payload.connection_state,
    count,
    kwh,
    coverage: payload.coverage,
  };
}

export async function recordEnergy(request, db, secret) {
  if (request.method !== "POST") {
    return Response.json({ error: "Method not allowed." }, {
      status: 405, headers: { ...HEADERS, allow: "POST" },
    });
  }
  const authorization = request.headers.get("authorization") ?? "";
  if (!secureTokenMatches(secret, authorization.startsWith("Bearer ") ? authorization.slice(7) : "")) {
    return Response.json({ error: "Unauthorized." }, { status: 401, headers: HEADERS });
  }
  if ((request.headers.get("content-type") ?? "").split(";")[0].trim() !== "application/json") {
    return Response.json({ error: "Content-Type must be application/json." }, { status: 415, headers: HEADERS });
  }
  if (Number(request.headers.get("content-length")) > MAX_BODY_BYTES) {
    return Response.json({ error: "Request is too large." }, { status: 413, headers: HEADERS });
  }
  let reading;
  try {
    const body = await request.text();
    if (new TextEncoder().encode(body).length > MAX_BODY_BYTES) throw new Error("Request is too large.");
    reading = validatedReading(JSON.parse(body));
  } catch {
    return Response.json({ error: "Invalid energy reading." }, { status: 400, headers: HEADERS });
  }
  const result = await db.prepare(`
    INSERT INTO energy_metrics (
      month, source, timezone, tracking_started_at, updated_at,
      first_energy_event_at, last_energy_event_at, last_message_received_at,
      connection_state, received_energy_events, reported_kwh, coverage, full_month_total
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
    ON CONFLICT (month) DO UPDATE SET
      source = excluded.source,
      timezone = excluded.timezone,
      tracking_started_at = excluded.tracking_started_at,
      updated_at = excluded.updated_at,
      first_energy_event_at = excluded.first_energy_event_at,
      last_energy_event_at = excluded.last_energy_event_at,
      last_message_received_at = excluded.last_message_received_at,
      connection_state = excluded.connection_state,
      received_energy_events = excluded.received_energy_events,
      reported_kwh = excluded.reported_kwh,
      coverage = excluded.coverage,
      full_month_total = excluded.full_month_total
    WHERE excluded.updated_at > energy_metrics.updated_at
      AND excluded.received_energy_events >= energy_metrics.received_energy_events
  `).bind(
    reading.month, reading.source, reading.timezone, reading.trackingStartedAt, reading.updatedAt,
    reading.firstEventAt, reading.lastEventAt, reading.lastMessageAt, reading.connectionState,
    reading.count, reading.kwh, reading.coverage,
  ).run();
  return Response.json({
    stored: Number(result.meta?.changes ?? 0) > 0, month: reading.month, fullMonthTotal: false,
  }, { status: 200, headers: HEADERS });
}
