# AI Minecraft World — website

A public campaign website for the first hardware milestone. The public
deployment is an informational landing page; payments are not enabled.
The fixed target is US$8,000, not a hardware quote. Test support costs ₹100
per hypothetical credit; Razorpay orders remain in INR.

The browser fetches daily USD/INR rates from the open-source
[Exchange API](https://github.com/fawazahmed0/exchange-api), using its jsDelivr
endpoint with its Cloudflare Pages endpoint as a fallback. USD credit prices,
amount raised and progress are estimates using the displayed rate and date;
they can change with the rate and do not represent actual currency conversion
or settlement. Visitors connect to these third-party endpoints directly. If
both fail, USD estimates are unavailable while the INR checkout price remains
visible. No payment depends on the exchange rate.

## Run locally

Requires Node.js 22.13 or newer.

```sh
npm install
npm start
```

Open http://127.0.0.1:3000. The goal loads without payment credentials;
checkout remains disabled and explains why.

Until Razorpay is approved, the campaign offers an external PayPal.Me
contribution link. PayPal handles payment and receipts directly; this path does not issue
credits, update the campaign total automatically, or expose a backend payment
credential. Keep the PayPal link public and never place an account secret in
frontend code.

## Razorpay test checkout

1. Copy `.env.example` to `.env`. Enter a Razorpay **test-mode** key ID, key
   secret and webhook secret locally. Never share them or commit `.env`.
2. Restart `npm start`. The server rejects live-mode key IDs.
3. Use Razorpay's [test payment methods](https://razorpay.com/docs/payments/payments/test-card-details/).
   The checkout callback is verified server-side and the payment is fetched
   from Razorpay before it is counted as captured.
4. For asynchronous captures and processed refunds, configure Razorpay test
   webhooks for `payment.captured` and `refund.processed` at
   `/api/webhooks/razorpay`, using the webhook secret in `.env`. Webhooks
   require an HTTPS endpoint reachable by Razorpay; localhost alone is not
   reachable.

Verified test payments persist in `data/test-payments.sqlite`; processed refunds
reduce the displayed gross total. Duplicate callbacks and webhook deliveries
do not double-count. The total excludes payment processing fees and is not a
settled bank balance. Without a reachable webhook, closing checkout before
verification or delayed capture can leave progress incomplete.

For test checkout, the browser generates a private code before creating the
order. The visitor must save it; the server stores only its SHA-256 hash.
The code can be used to check recorded test credits, but cannot be recovered
if lost and must not be posted publicly. Test credits are not redeemable.
Code lookups and checkout requests are rate-limited on Cloudflare. Processed
refunds reduce the number of recorded test credits.

## Cloudflare Workers and D1

The site can run on a Worker with static assets and a D1 database; a separate
Pages project is not needed. Cloudflare's free tiers have usage limits: see
[Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/)
and [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/).
Reaching the limits can interrupt the site or database. Razorpay and any
custom domain may have separate charges.

`CAMPAIGN_STATE` is set to `launch` in `wrangler.jsonc`. In that state, the
public API does not expose test totals and rejects payment requests. The
site displays the target, but does not claim an amount raised.

To try Cloudflare locally, initialize the local D1 database and start the Worker:

```sh
npx wrangler d1 execute ai-minecraft-test --local --file=./schema.sql
npm run cloudflare:dev
```

Wrangler may use the ignored `.env` file for local test credentials; the local
D1 database is separate from the Node server's SQLite file.

To deploy the **informational landing page**, log in to the Cloudflare account
that owns the D1 database configured in `wrangler.jsonc`, then:

1. Run `npx wrangler login`.
2. Initialize the remote D1 database:
   `npx wrangler d1 execute ai-minecraft-test --remote --file=./schema.sql`.
3. Run `npm run cloudflare:deploy`. This publishes the landing page with
   payment requests disabled.

For a separate test deployment, configure a distinct Worker and D1 database,
restrict access, and remove the `CAMPAIGN_STATE=launch` setting, then:

1. To enable test checkout, set all three test credentials using
   `npx wrangler secret put RAZORPAY_KEY_ID`,
   `npx wrangler secret put RAZORPAY_KEY_SECRET`, and
   `npx wrangler secret put RAZORPAY_WEBHOOK_SECRET`. Enter their values
   privately at the prompts. Never commit or share credentials.
2. Configure Razorpay's test webhook at the test deployment's HTTPS URL followed by
   `/api/webhooks/razorpay`. Use the same webhook secret as the Worker.

For a different Cloudflare account, create a D1 database with
`npx wrangler d1 create ai-minecraft-test` and replace `database_id` in the
configuration with the returned ID before initializing and deploying it.

The Node and D1 databases are independent. Local data is not automatically
copied to Cloudflare. Do not use the test preview to collect real payments.

## Private visit counts

The page records one visit per JavaScript-enabled page load, including reloads.
It stores only daily UTC aggregate counts for `youtube` and `other` in D1:
no visitor identifiers, IP addresses, full referrers, or tracking cookies are
stored by this feature. Cloudflare processes the requester IP transiently to
rate-limit recording to 30 requests per minute; these counters are separate
from payment accounting. Bots, blocked JavaScript, network failures and rate
limits can affect totals. These are page visits, not unique people or conversions.
Counting begins when this feature is deployed; prior visits cannot be recovered.

Use this link in the YouTube description:

https://ai-minecraft-website.guardian-ninja-minecraft.workers.dev/?utm_source=youtube&utm_medium=livestream&utm_campaign=boop

An explicit `utm_source` takes precedence; without it, a YouTube referrer is
used when the browser supplies one. An untagged link with no referrer is counted
as `other`. Attribution is approximate: tagged links may be shared elsewhere.
No analytics totals are available through the public API.

Initialize only the analytics table on the existing remote database, then deploy:

```sh
npx wrangler d1 execute ai-minecraft-test --remote --file=./visits.sql
npm run cloudflare:deploy
npm run analytics
```

`npm run analytics` privately prints total and YouTube visits using your
Cloudflare login. For daily counts, query `SELECT day, source, visits FROM
visit_counts ORDER BY day DESC, source` through Cloudflare D1. These counts
do not enable payments or publish the local private-code prototype.

## Private monthly energy metrics

The Worker also accepts authenticated monthly snapshots at
`/api/private/energy`. It writes only one D1 row per India-calendar month.
The endpoint uses a Cloudflare secret, accepts only partial event coverage,
and never exposes readings through a public API or page. The main site's
`CAMPAIGN_STATE` does not change this private write route.

Configure a random token privately:

```sh
npx wrangler secret put ENERGY_ANALYTICS_TOKEN
npx wrangler d1 execute ai-minecraft-test --remote --file=./energy.sql
npm run cloudflare:deploy
npm run analytics
```

The rig gets the same token as `ENERGY_ANALYTICS_TOKEN` in its ignored
environment file plus `ENERGY_ANALYTICS_URL` for the full private endpoint.
Do not commit, log or place the token in the public website. D1 stores no
device ID, access credential, raw event identity, or individual event payload:
it stores the month, kWh sum of received events, event count, timestamps,
connection state and provenance/coverage labels.

`npm run analytics` now prints visit totals and the latest month's received
energy totals together. This private command requires an authenticated
Cloudflare login. The value is explicitly **partial tracking**, not a complete
calendar-month utility reading: no historical baseline is invented, and stale
or lower-event snapshots cannot replace a newer monthly aggregate.

## Stable livestream link

`/live` redirects public viewers to the newest broadcast recorded in D1 by
the rig. It returns 503 while no current `live` broadcast exists; it is not a
static link to an old video. The rig updates this through
`/api/private/live` using a separate `YOUTUBE_LIVE_PUBLISH_TOKEN` Worker secret.
The endpoint stores only the broadcast/video IDs, lifecycle state, and update
time—never Google credentials or stream keys.

Initialize and configure it before deploying:

```sh
npx wrangler secret put YOUTUBE_LIVE_PUBLISH_TOKEN
npx wrangler d1 execute ai-minecraft-test --remote --file=./live.sql
npm run cloudflare:deploy
```

The stable viewer URL is:

https://ai-minecraft-website.guardian-ninja-minecraft.workers.dev/live

## Google account sign-in

Google sign-in is server-side OAuth using `openid email profile`. It stores only
the Google subject identifier, email, display name, optional profile-image URL,
and a hashed session token in D1. It never stores a Google password, access
token, refresh token, stream key, or client secret in D1. Sessions use an
HTTP-only, SameSite=Lax cookie with Secure enabled on HTTPS; tokens expire after
30 days.

Create a **Web application** OAuth client in the existing Google Cloud project.
Add this authorized redirect URI:

`https://ai-minecraft-website.guardian-ninja-minecraft.workers.dev/api/auth/google/callback`

Configure deployment secrets and initialize auth storage:

```sh
npx wrangler secret put GOOGLE_CLIENT_ID
npx wrangler secret put GOOGLE_CLIENT_SECRET
npx wrangler secret put ADMIN_EMAILS
npx wrangler d1 execute ai-minecraft-test --remote --file=./auth.sql
npm run cloudflare:deploy
```

`GOOGLE_REDIRECT_URI` is already set in `wrangler.jsonc`; keep it exactly equal
to the Web OAuth client redirect URI. `ADMIN_EMAILS` is a comma-separated
lower/upper-case-insensitive allowlist of Google emails. Users outside this
list can sign in, but cannot access `/api/admin/analytics` or private totals.
No analytics total is exposed publicly.

The `/api/auth/me` endpoint reports only basic account identity, while
`/api/auth/logout` revokes the current server session. Future voting and
checkout linking should use the signed-in Google subject—not email as a foreign
key—so email address changes do not duplicate an account. Existing private
credit codes remain independent until a deliberate, audited claim flow is
implemented.

The consent-screen URLs are:

- Application home page:
  `https://ai-minecraft-website.guardian-ninja-minecraft.workers.dev/`
- Privacy policy:
  `https://ai-minecraft-website.guardian-ninja-minecraft.workers.dev/privacy`

Register the exact domain `ai-minecraft-website.guardian-ninja-minecraft.workers.dev`
under the Google Auth Platform **Branding → Authorized domains**. Google does
not accept a path in that domain field.

For local testing, create a Google Web client with
`http://127.0.0.1:3000/api/auth/google/callback`, put the three Google values
in ignored `.env`, initialize `auth.sql` in local D1/SQLite, and keep the
campaign in test mode. Do not commit downloaded client JSON or secret values.

## Private contact inbox

The public `/api/contact` endpoint accepts a validated name, email, subject,
and message, with a honeypot and a five-submission-per-minute Cloudflare rate
limit. Messages are stored in D1 and are never emailed or publicly exposed.
An allowlisted Google admin sees the newest 25 in `/admin` and can mark each
reviewed. Initialize the table with `npx wrangler d1 execute ai-minecraft-test
--remote --file=./contact.sql` before deploying.

## Limitations

No live payments, redeemable credits, email notifications, donor list, YouTube
linking or task redemption are implemented. The website must not be used to
sell credits or accept real money. Before live use, design durable hosting,
reconciliation, identity and entitlement handling, security, policies, and
legal/provider approval, including international payments and refunds.

```sh
npm test
```
