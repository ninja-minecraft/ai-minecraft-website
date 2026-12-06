const NO_STORE = { "cache-control": "no-store" };
const MAX_BODY = 12_000;

function text(value, max) {
  return typeof value === "string" ? value.trim() : "";
}

export async function submitContact(request, db, limiter) {
  if (request.method !== "POST") return Response.json({ error: "Method not allowed." }, {
    status: 405, headers: { ...NO_STORE, allow: "POST" },
  });
  if ((request.headers.get("content-type") ?? "").split(";")[0] !== "application/json") {
    return Response.json({ error: "Content-Type must be application/json." }, { status: 415, headers: NO_STORE });
  }
  const ip = request.headers.get("cf-connecting-ip");
  if (!ip) return Response.json({ error: "Could not identify requester." }, { status: 400, headers: NO_STORE });
  if (limiter) {
    const { success } = await limiter.limit({ key: `contact:${ip}` });
    if (!success) return Response.json({ error: "Too many messages. Wait one minute and try again." }, {
      status: 429, headers: NO_STORE,
    });
  }
  let payload;
  try {
    const body = await request.text();
    if (new TextEncoder().encode(body).length > MAX_BODY) throw new Error("Too large");
    payload = JSON.parse(body);
  } catch {
    return Response.json({ error: "Invalid message." }, { status: 400, headers: NO_STORE });
  }
  if (payload?.website) return new Response(null, { status: 204, headers: NO_STORE });
  const name = text(payload?.name, 100);
  const email = text(payload?.email, 254).toLowerCase();
  const subject = text(payload?.subject, 160);
  const message = text(payload?.message, 5000);
  if (!name || name.length > 100 || !email || email.length > 254
      || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
      || !subject || subject.length > 160 || !message || message.length > 5000) {
    return Response.json({ error: "Enter a valid name, email, subject, and message." }, {
      status: 400, headers: NO_STORE,
    });
  }
  const userAgent = (request.headers.get("user-agent") ?? "").slice(0, 500) || null;
  await db.prepare(`
    INSERT INTO contact_messages (created_at, name, email, subject, message, user_agent)
    VALUES (?, ?, ?, ?, ?, ?)
  `).bind(new Date().toISOString(), name, email, subject, message, userAgent).run();
  return new Response(null, { status: 204, headers: NO_STORE });
}
