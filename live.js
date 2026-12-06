const HEADERS = { "cache-control": "no-store" };
const ID = /^[A-Za-z0-9_-]{11}$/;

function tokenMatches(expected, supplied) {
  if (typeof expected !== "string" || expected.length < 32 || typeof supplied !== "string") return false;
  const left = new TextEncoder().encode(expected);
  const right = new TextEncoder().encode(supplied);
  let difference = left.length ^ right.length;
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    difference |= (left[index] ?? 0) ^ (right[index] ?? 0);
  }
  return difference === 0;
}

export async function updateLiveBroadcast(request, db, secret) {
  if (request.method !== "POST") return Response.json({ error: "Method not allowed." }, {
    status: 405, headers: { ...HEADERS, allow: "POST" },
  });
  const authorization = request.headers.get("authorization") ?? "";
  if (!tokenMatches(secret, authorization.startsWith("Bearer ") ? authorization.slice(7) : "")) {
    return Response.json({ error: "Unauthorized." }, { status: 401, headers: HEADERS });
  }
  try {
    const payload = await request.json();
    if (!ID.test(payload.videoId) || !ID.test(payload.broadcastId)
      || !["created", "ready", "testing", "live", "testStarting", "testingStarting"].includes(payload.lifecycleStatus)
      || !/^\d{4}-\d{2}-\d{2}T.+(?:Z|[+-]\d{2}:\d{2})$/.test(payload.updatedAt)) {
      return Response.json({ error: "Invalid broadcast state." }, { status: 400, headers: HEADERS });
    }
    await db.prepare(`
      INSERT INTO live_broadcast (id, video_id, broadcast_id, lifecycle_status, updated_at)
      VALUES (1, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        video_id=excluded.video_id,
        broadcast_id=excluded.broadcast_id,
        lifecycle_status=excluded.lifecycle_status,
        updated_at=excluded.updated_at
      WHERE excluded.updated_at > live_broadcast.updated_at
    `).bind(payload.videoId, payload.broadcastId, payload.lifecycleStatus, payload.updatedAt).run();
    return new Response(null, { status: 204, headers: HEADERS });
  } catch {
    return Response.json({ error: "Invalid broadcast update." }, { status: 400, headers: HEADERS });
  }
}

export async function redirectToLive(request, db) {
  if (request.method !== "GET") return new Response(null, {
    status: 405, headers: { ...HEADERS, allow: "GET" },
  });
  const row = await db.prepare(
    "SELECT video_id FROM live_broadcast WHERE id = 1 AND lifecycle_status = 'live'",
  ).first();
  if (!row?.video_id || !ID.test(row.video_id)) {
    return new Response("Boop is not currently live.", {
      status: 503, headers: { ...HEADERS, "content-type": "text/plain; charset=utf-8" },
    });
  }
  return Response.redirect(`https://www.youtube.com/watch?v=${row.video_id}`, 302);
}
