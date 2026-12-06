import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import {
  finishGoogleLogin, getAdminAnalytics, getCurrentUser, logout, startGoogleLogin,
} from "../auth.js";

const config = {
  clientId: "web-client-id",
  clientSecret: "web-client-secret",
  redirectUri: "https://site.test/api/auth/google/callback",
};

function database() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(readFileSync(new URL("../auth.sql", import.meta.url), "utf8"));
  sqlite.exec(readFileSync(new URL("../visits.sql", import.meta.url), "utf8"));
  sqlite.exec(readFileSync(new URL("../energy.sql", import.meta.url), "utf8"));
  sqlite.exec(readFileSync(new URL("../live.sql", import.meta.url), "utf8"));
  sqlite.exec(readFileSync(new URL("../contact.sql", import.meta.url), "utf8"));
  const db = {
    prepare(sql) {
      const statement = sqlite.prepare(sql);
      return {
        first: async () => statement.get(),
        all: async () => ({ results: statement.all() }),
        bind: (...args) => ({
          first: async () => statement.get(...args) ?? null,
          run: async () => ({ meta: { changes: Number(statement.run(...args).changes) } }),
        }),
      };
    },
  };
  return { sqlite, db };
}

function sessionCookie(response) {
  const cookies = typeof response.headers.getSetCookie === "function"
    ? response.headers.getSetCookie()
    : [response.headers.get("set-cookie") ?? ""];
  const session = cookies.find((value) => value.startsWith("boop_session="));
  assert.ok(session);
  return session.split(";")[0];
}

test("Google login creates PKCE state and does not start when unconfigured", async () => {
  const request = new Request("https://site.test/api/auth/google");
  const response = await startGoogleLogin(request, config);
  assert.equal(response.status, 302);
  const url = new URL(response.headers.get("location"));
  assert.equal(url.hostname, "accounts.google.com");
  assert.equal(url.searchParams.get("client_id"), config.clientId);
  assert.equal(url.searchParams.get("response_type"), "code");
  assert.ok(url.searchParams.get("state"));
  assert.ok(url.searchParams.get("code_challenge"));
  assert.match(response.headers.get("set-cookie"), /^boop_oauth_state=/);
  assert.match(response.headers.get("set-cookie"), /HttpOnly/);
  assert.match(response.headers.get("set-cookie"), /Secure/);
  assert.equal((await startGoogleLogin(request, {})).status, 503);
});

test("callback creates a private session and supports logout", async (t) => {
  const { sqlite, db } = database();
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; sqlite.close(); });
  try {
    globalThis.fetch = async (url) => {
      if (String(url).startsWith("https://oauth2.googleapis.com/token")) {
        return Response.json({ access_token: "short-lived-private-token", token_type: "Bearer" });
      }
      if (String(url) === "https://openidconnect.googleapis.com/v1/userinfo") {
        return Response.json({
          sub: "google-user-123", email: "Supporter@Example.com", email_verified: true,
          name: "Example Supporter", picture: "https://example.test/avatar.png",
        });
      }
      throw new Error("Unexpected external request");
    };
    const start = await startGoogleLogin(new Request("https://site.test/api/auth/google"), config);
    const startUrl = new URL(start.headers.get("location"));
    const stateCookie = start.headers.get("set-cookie").split(";")[0];
    const callback = await finishGoogleLogin(new Request(
      `${config.redirectUri}?code=private-auth-code&state=${startUrl.searchParams.get("state")}`,
      { headers: { cookie: stateCookie } },
    ), db, config);
    assert.equal(callback.status, 302);
    assert.equal(callback.headers.get("location"), "https://site.test/?signed_in=1");
    const cookie = sessionCookie(callback);
    const sessionCount = sqlite.prepare("SELECT COUNT(*) AS count FROM sessions").get().count;
    assert.equal(sessionCount, 1);
    const stored = sqlite.prepare("SELECT token_hash FROM sessions").get();
    assert.notEqual(stored.token_hash, cookie.split("=")[1]);
    assert.equal(stored.token_hash.length, 64);
    const me = await getCurrentUser(new Request("https://site.test/api/auth/me", {
      headers: { cookie },
    }), db);
    assert.deepEqual(await me.json(), {
      authenticated: true,
      signInAvailable: true,
      isAdmin: false,
      user: {
        googleSub: "google-user-123", email: "supporter@example.com",
        displayName: "Example Supporter", pictureUrl: "https://example.test/avatar.png",
      },
    });
    assert.equal((await logout(new Request("https://site.test/api/auth/logout", {
      method: "POST", headers: { cookie },
    }), db)).status, 204);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM sessions").get().count, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("callback rejects mismatched state without creating a user or session", async () => {
  const { sqlite, db } = database();
  try {
    const response = await finishGoogleLogin(new Request(
      `${config.redirectUri}?code=private-auth-code&state=wrong`,
      { headers: { cookie: "boop_oauth_state=bad" } },
    ), db, config);
    assert.equal(response.status, 400);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM users").get().count, 0);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM sessions").get().count, 0);
  } finally {
    sqlite.close();
  }
});

test("private admin analytics require a current allowlisted account", async () => {
  const { sqlite, db } = database();
  try {
    const now = new Date().toISOString();
    const raw = "a".repeat(64);
    const { createHash } = await import("node:crypto");
    sqlite.prepare("INSERT INTO users VALUES (?, ?, ?, ?, ?, ?)").run(
      "google-admin", "admin@example.com", "Admin", null, now, now,
    );
    sqlite.prepare("INSERT INTO sessions VALUES (?, ?, ?, ?)").run(
      createHash("sha256").update(raw).digest("hex"), "google-admin",
      new Date(Date.now() + 60_000).toISOString(), now,
    );
    const request = (emailList) => new Request("https://site.test/api/admin/analytics", {
      headers: { cookie: `boop_session=${raw}` },
    });
    assert.equal((await getAdminAnalytics(request(), db, "")).status, 403);
    const allowed = await getAdminAnalytics(request(), db, " ADMIN@example.com ");
    assert.equal(allowed.status, 200);
    const body = await allowed.json();
    assert.equal(body.user.email, "admin@example.com");
    assert.equal(body.analytics.total_visits, 0);
  } finally {
    sqlite.close();
  }
});

test("current user exposes admin navigation only for the allowlisted email", async () => {
  const { sqlite, db } = database();
  try {
    const now = new Date().toISOString();
    const raw = "b".repeat(64);
    const { createHash } = await import("node:crypto");
    sqlite.prepare("INSERT INTO users VALUES (?, ?, ?, ?, ?, ?)").run(
      "google-admin-nav", "admin@example.com", "Admin", null, now, now,
    );
    sqlite.prepare("INSERT INTO sessions VALUES (?, ?, ?, ?)").run(
      createHash("sha256").update(raw).digest("hex"), "google-admin-nav",
      new Date(Date.now() + 60_000).toISOString(), now,
    );
    const request = new Request("https://site.test/api/auth/me", {
      headers: { cookie: `boop_session=${raw}` },
    });
    assert.equal((await (await getCurrentUser(request, db, true, "other@example.com")).json()).isAdmin, false);
    assert.equal((await (await getCurrentUser(request, db, true, " ADMIN@example.com ")).json()).isAdmin, true);
  } finally {
    sqlite.close();
  }
});

test("OAuth return path stays local and worker exposes the private admin page asset", async () => {
  const start = await startGoogleLogin(new Request(
    "https://site.test/api/auth/google?return_to=%2Fadmin",
  ), config);
  assert.equal(new URL(start.headers.get("location")).searchParams.get("state").length > 0, true);
  const encoded = start.headers.get("set-cookie").split("boop_oauth_state=")[1].split(";")[0];
  const padded = encoded.replaceAll("-", "+").replaceAll("_", "/");
  const state = JSON.parse(Buffer.from(padded, "base64").toString());
  assert.equal(state.returnTo, "/admin");

  const { default: worker } = await import("../worker.js");
  let path;
  const env = {
    DB: {},
    ASSETS: { fetch: async (request) => {
      path = new URL(request.url).pathname;
      return new Response("admin");
    } },
  };
  const response = await worker.fetch(new Request("https://site.test/admin"), env);
  assert.equal(await response.text(), "admin");
  assert.equal(path, "/admin.html");
});
