import { createApi, CREDIT_PRICE, GOAL_USD_CENTS } from "./api.js";
import { recordVisit } from "./visits.js";
import { recordEnergy } from "./energy.js";
import { redirectToLive, updateLiveBroadcast } from "./live.js";
import { submitContact } from "./contact.js";
import {
  finishGoogleLogin, getAdminAnalytics, getCurrentUser, logout, markContactReviewed, startGoogleLogin,
} from "./auth.js";

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === "/admin" || pathname === "/admin/") {
      return env.ASSETS.fetch(new Request(new URL("/admin.html", request.url), request));
    }
    if (pathname === "/privacy") {
      return env.ASSETS.fetch(new Request(new URL("/privacy.html", request.url), request));
    }
    if (pathname === "/live") {
      try {
        return await redirectToLive(request, env.DB);
      } catch (error) {
        console.error("Live redirect failed:", error);
        return new Response("The livestream is temporarily unavailable.", {
          status: 503, headers: { "cache-control": "no-store" },
        });
      }
    }
    if (!pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
    try {
      if (pathname === "/api/visits") {
        if (request.method === "POST") {
          const ip = request.headers.get("cf-connecting-ip");
          if (!ip) return Response.json({ error: "Could not identify the requester." }, { status: 400 });
          const { success } = await env.VISIT_LIMITER.limit({ key: ip });
          if (!success) return Response.json({ error: "Too many visit requests." }, {
            status: 429, headers: { "cache-control": "no-store" },
          });
        }
        return await recordVisit(request, env.DB);
      }
      if (pathname === "/api/private/energy") {
        return await recordEnergy(request, env.DB, env.ENERGY_ANALYTICS_TOKEN);
      }
      if (pathname === "/api/private/live") {
        return await updateLiveBroadcast(request, env.DB, env.YOUTUBE_LIVE_PUBLISH_TOKEN);
      }
      if (pathname === "/api/contact") {
        return await submitContact(request, env.DB, env.CONTACT_LIMITER);
      }
      const authConfig = {
        clientId: env.GOOGLE_CLIENT_ID,
        clientSecret: env.GOOGLE_CLIENT_SECRET,
        redirectUri: env.GOOGLE_REDIRECT_URI,
      };
      if (pathname === "/api/auth/google") return await startGoogleLogin(request, authConfig);
      if (pathname === "/api/auth/google/callback") return await finishGoogleLogin(request, env.DB, authConfig);
      if (pathname === "/api/auth/me") return await getCurrentUser(
        request, env.DB, Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.GOOGLE_REDIRECT_URI),
        env.ADMIN_EMAILS,
      );
      if (pathname === "/api/auth/logout") return await logout(request, env.DB);
      if (pathname === "/api/admin/analytics") return await getAdminAnalytics(request, env.DB, env.ADMIN_EMAILS);
      if (pathname === "/api/admin/contact-reviewed") return await markContactReviewed(request, env.DB, env.ADMIN_EMAILS);
      if (env.CAMPAIGN_STATE === "launch") {
        if (request.method === "GET" && pathname === "/api/goal") {
          return Response.json({
            goalUsdCents: GOAL_USD_CENTS, raisedPaise: null, creditPricePaise: CREDIT_PRICE,
            checkoutAvailable: false, mode: "launch",
          }, { headers: { "cache-control": "no-store" } });
        }
        return Response.json({ error: "Payments are not available yet." }, {
          status: 503, headers: { "cache-control": "no-store" },
        });
      }
      if (request.method === "POST" && ["/api/orders", "/api/credits", "/api/verify"].includes(pathname)) {
        const ip = request.headers.get("cf-connecting-ip");
        if (!ip) return Response.json({ error: "Could not identify the requester." }, {
          status: 400, headers: { "cache-control": "no-store" },
        });
        const { success } = await env.CHECKOUT_LIMITER.limit({ key: `${pathname}:${ip}` });
        if (!success) return Response.json({ error: "Too many requests. Please try again later." }, {
          status: 429, headers: { "cache-control": "no-store" },
        });
      }
      return await createApi({
        db: env.DB,
        keyId: env.RAZORPAY_KEY_ID,
        keySecret: env.RAZORPAY_KEY_SECRET,
        webhookSecret: env.RAZORPAY_WEBHOOK_SECRET,
      })(request);
    } catch (error) {
      console.error("Worker configuration error:", error);
      return Response.json({ error: "The service is not configured correctly." }, {
        status: 500, headers: { "cache-control": "no-store" },
      });
    }
  },
};
