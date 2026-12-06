export async function recordVisit(request, db) {
  const url = new URL(request.url);
  const headers = { "cache-control": "no-store" };
  if (request.method !== "POST") {
    return Response.json({ error: "Method not allowed." }, { status: 405, headers: { ...headers, allow: "POST" } });
  }
  if (request.headers.get("origin") !== url.origin) {
    return Response.json({ error: "Visits must be recorded by this website." }, { status: 403, headers });
  }
  const source = url.searchParams.get("source");
  if (!["youtube", "other"].includes(source)) {
    return Response.json({ error: "Invalid visit source." }, { status: 400, headers });
  }
  await db.prepare(`
    INSERT INTO visit_counts (day, source, visits) VALUES (?, ?, 1)
    ON CONFLICT (day, source) DO UPDATE SET visits = visits + 1
  `).bind(new Date().toISOString().slice(0, 10), source).run();
  return new Response(null, { status: 204, headers });
}
