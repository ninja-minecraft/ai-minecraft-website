const SESSION_COOKIE = "boop_session";
const STATE_COOKIE = "boop_oauth_state";
const SESSION_DAYS = 30;
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const USERINFO_ENDPOINT = "https://openidconnect.googleapis.com/v1/userinfo";
const SCOPE = "openid email profile";
const NO_STORE = { "cache-control": "no-store" };

function cookieValue(request, name) {
  const values = (request.headers.get("cookie") ?? "").split(";").map((value) => value.trim());
  const prefix = `${name}=`;
  const item = values.find((value) => value.startsWith(prefix));
  return item?.slice(prefix.length);
}

function cookie(name, value, request, maxAge) {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  const attributes = `; Path=/; HttpOnly; SameSite=Lax${secure}`;
  return value
    ? `${name}=${value}${attributes}; Max-Age=${maxAge}`
    : `${name}=;${attributes}; Max-Age=0`;
}

function randomHex(bytes) {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function sha256(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function base64UrlEncode(value) {
  return btoa(JSON.stringify(value)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function base64UrlDecode(value) {
  try {
    const normalized = value.replaceAll("-", "+").replaceAll("_", "/");
    return JSON.parse(atob(normalized));
  } catch {
    return null;
  }
}

function oauthConfigured(config) {
  return Boolean(config?.clientId && config?.clientSecret && config?.redirectUri);
}

async function googleJson(url, init, safeLabel) {
  const response = await fetch(url, init);
  if (!response.ok) throw new Error(`${safeLabel} failed.`);
  const data = await response.json();
  if (!data || typeof data !== "object") throw new Error(`${safeLabel} returned invalid data.`);
  return data;
}

export function normalizeAdminEmails(value) {
  if (typeof value !== "string" || !value.trim()) return new Set();
  return new Set(value.split(",").map((email) => email.trim().toLowerCase()).filter(Boolean));
}

export async function currentUser(request, db) {
  const token = cookieValue(request, SESSION_COOKIE);
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
  const tokenHash = await sha256(token);
  const now = new Date().toISOString();
  const user = await db.prepare(`
    SELECT users.google_sub, users.email, users.display_name, users.picture_url
    FROM sessions JOIN users ON users.google_sub = sessions.google_sub
    WHERE sessions.token_hash = ? AND sessions.expires_at > ?
  `).bind(tokenHash, now).first();
  return user ? {
    googleSub: user.google_sub,
    email: user.email,
    displayName: user.display_name,
    pictureUrl: user.picture_url,
  } : null;
}

function error(status, message, headers = {}) {
  return Response.json({ error: message }, { status, headers: { ...NO_STORE, ...headers } });
}

export async function getCurrentUser(request, db, signInAvailable = true, allowedAdminEmails = "") {
  if (request.method !== "GET") return error(405, "Method not allowed.", { allow: "GET" });
  const user = await currentUser(request, db);
  const isAdmin = Boolean(user && normalizeAdminEmails(allowedAdminEmails).has(user.email));
  return Response.json({
    authenticated: Boolean(user), signInAvailable: Boolean(signInAvailable), isAdmin, user,
  }, { headers: NO_STORE });
}

export async function startGoogleLogin(request, config) {
  if (request.method !== "GET") return error(405, "Method not allowed.", { allow: "GET" });
  if (!oauthConfigured(config)) return error(503, "Google sign-in is not configured.");
  const state = randomHex(24);
  const verifier = randomHex(48);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
  const requestedPath = new URL(request.url).searchParams.get("return_to");
  const returnTo = requestedPath && /^\/[A-Za-z0-9/_-]*$/.test(requestedPath) ? requestedPath : "/";
  const stateValue = base64UrlEncode({ state, verifier, returnTo });
  const redirect = new URL(AUTH_ENDPOINT);
  for (const [key, value] of Object.entries({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: "code",
    scope: SCOPE,
    access_type: "offline",
    prompt: "select_account",
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  })) redirect.searchParams.set(key, value);
  return new Response(null, {
    status: 302,
    headers: {
      ...NO_STORE,
      location: redirect.toString(),
      "set-cookie": cookie(STATE_COOKIE, stateValue, request, 600),
    },
  });
}

export async function finishGoogleLogin(request, db, config) {
  if (request.method !== "GET") return error(405, "Method not allowed.", { allow: "GET" });
  if (!oauthConfigured(config)) return error(503, "Google sign-in is not configured.");
  const url = new URL(request.url);
  const stateCookie = base64UrlDecode(cookieValue(request, STATE_COOKIE) ?? "");
  const clearState = cookie(STATE_COOKIE, "", request, 0);
  if (!stateCookie || typeof stateCookie.state !== "string" || typeof stateCookie.verifier !== "string"
    || url.searchParams.get("state") !== stateCookie.state || url.searchParams.get("error")) {
    return error(400, "Google authorization was not completed.", { "set-cookie": clearState });
  }
  const code = url.searchParams.get("code");
  if (!code || code.length > 2048) return error(400, "Invalid Google authorization code.", { "set-cookie": clearState });
  const token = await googleJson(TOKEN_ENDPOINT, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      code,
      grant_type: "authorization_code",
      redirect_uri: config.redirectUri,
      code_verifier: stateCookie.verifier,
    }),
  }, "Google token exchange");
  if (!token.access_token) return error(502, "Google did not return an access token.", { "set-cookie": clearState });
  const profile = await googleJson(USERINFO_ENDPOINT, {
    headers: { authorization: `Bearer ${token.access_token}` },
  }, "Google profile lookup");
  if (!profile.sub || !profile.email || profile.email_verified !== true) {
    return error(403, "A verified Google email is required.", { "set-cookie": clearState });
  }
  const email = String(profile.email).trim().toLowerCase();
  const displayName = String(profile.name ?? email.split("@")[0]).trim().slice(0, 120);
  const picture = typeof profile.picture === "string" && /^https:\/\//.test(profile.picture)
    ? profile.picture.slice(0, 1024) : null;
  const now = new Date().toISOString();
  await db.prepare(`
    INSERT INTO users (google_sub, email, display_name, picture_url, created_at, last_login_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(google_sub) DO UPDATE SET
      email=excluded.email, display_name=excluded.display_name,
      picture_url=excluded.picture_url, last_login_at=excluded.last_login_at
  `).bind(String(profile.sub).slice(0, 255), email, displayName, picture, now, now).run();
  const session = randomHex(32);
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 86400_000).toISOString();
  await db.prepare("INSERT INTO sessions (token_hash, google_sub, expires_at, created_at) VALUES (?, ?, ?, ?)")
    .bind(await sha256(session), profile.sub, expiresAt, now).run();
  const headers = new Headers({
    ...NO_STORE,
    location: `${new URL(request.url).origin}${stateCookie.returnTo ?? "/"}${stateCookie.returnTo?.includes("?") ? "&" : "?"}signed_in=1`,
  });
  headers.append("set-cookie", clearState);
  headers.append("set-cookie", cookie(SESSION_COOKIE, session, request, SESSION_DAYS * 86400));
  return new Response(null, { status: 302, headers });
}

export async function logout(request, db) {
  if (request.method !== "POST") return error(405, "Method not allowed.", { allow: "POST" });
  const token = cookieValue(request, SESSION_COOKIE);
  if (token && /^[a-f0-9]{64}$/.test(token)) {
    await db.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256(token)).run();
  }
  return new Response(null, {
    status: 204, headers: { ...NO_STORE, "set-cookie": cookie(SESSION_COOKIE, "", request, 0) },
  });
}

export async function requireAdmin(request, db, allowedEmails) {
  const user = await currentUser(request, db);
  if (!user) return { response: error(401, "Sign in with Google first.") };
  if (!normalizeAdminEmails(allowedEmails).has(user.email)) {
    return { response: error(403, "This account is not an administrator.") };
  }
  return { user };
}

export async function getAdminAnalytics(request, db, allowedEmails) {
  if (request.method !== "GET") return error(405, "Method not allowed.", { allow: "GET" });
  const access = await requireAdmin(request, db, allowedEmails);
  if (access.response) return access.response;
  const row = await db.prepare(`
    SELECT
      (SELECT COALESCE(SUM(visits), 0) FROM visit_counts) AS total_visits,
      (SELECT COALESCE(SUM(CASE WHEN source='youtube' THEN visits ELSE 0 END), 0) FROM visit_counts) AS youtube_visits,
      (SELECT COUNT(*) FROM users) AS signed_in_users,
      (SELECT COUNT(*) FROM contact_messages) AS contact_messages,
      (SELECT COUNT(*) FROM contact_messages WHERE reviewed_at IS NULL) AS unread_contact_messages,
      (SELECT month FROM energy_metrics ORDER BY month DESC LIMIT 1) AS energy_month,
      (SELECT reported_kwh FROM energy_metrics ORDER BY month DESC LIMIT 1) AS recorded_kwh,
      (SELECT video_id FROM live_broadcast WHERE id=1) AS live_video_id
  `).first();
  const messageResult = await db.prepare(`
    SELECT id, created_at, name, email, subject, message, reviewed_at
    FROM contact_messages ORDER BY created_at DESC LIMIT 25
  `).all();
  const messages = messageResult.results ?? [];
  return Response.json({ user: access.user, analytics: row, messages }, { headers: NO_STORE });
}

export async function markContactReviewed(request, db, allowedEmails) {
  if (request.method !== "POST") return error(405, "Method not allowed.", { allow: "POST" });
  const access = await requireAdmin(request, db, allowedEmails);
  if (access.response) return access.response;
  let payload;
  try {
    payload = await request.json();
  } catch {
    return error(400, "Invalid request.");
  }
  const id = Number(payload.id);
  if (!Number.isSafeInteger(id) || id < 1) return error(400, "Invalid message ID.");
  await db.prepare("UPDATE contact_messages SET reviewed_at = ? WHERE id = ? AND reviewed_at IS NULL")
    .bind(new Date().toISOString(), id).run();
  return new Response(null, { status: 204, headers: NO_STORE });
}
