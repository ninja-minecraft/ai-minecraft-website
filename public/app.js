import { fetchUsdInrRate, paiseToUsd } from "./exchange.js";
import { trackVisit } from "./visits.js";

trackVisit().catch((error) => console.error("Could not record website visit:", error));

const $ = (selector) => document.querySelector(selector);
const credits = $("#credits");
const button = $("#checkout");
const message = $("#message");
const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const inr = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" });
let available = false;
let rate = null;
let creditPricePaise = null;
let pendingCode = null;
let checkoutInProgress = false;
let campaignMode = "launch";
const accountButton = $("#account-button");
const adminLink = $("#admin-link");
let account = null;

$("#contact-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const status = $("#contact-status");
  const submit = form.querySelector("button[type='submit']");
  submit.disabled = true;
  status.textContent = "Sending…";
  try {
    const response = await fetch("/api/contact", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(Object.fromEntries(new FormData(form))),
    });
    const result = response.status === 204 ? {} : await response.json();
    if (!response.ok) throw new Error(result.error || "Could not send the message.");
    form.reset();
    status.textContent = "Message sent privately to the project dashboard.";
  } catch (error) {
    status.textContent = error.message;
    status.classList.add("error");
  } finally {
    submit.disabled = false;
  }
});

function renderAccount() {
  if (!accountButton) return;
  accountButton.hidden = false;
  accountButton.textContent = account ? `${account.displayName} · Sign out` : "Sign in with Google";
  accountButton.dataset.state = account ? "signed-in" : "signed-out";
  accountButton.setAttribute("aria-label", account
    ? `Signed in as ${account.displayName}. Sign out`
    : "Sign in with Google");
}

async function refreshAccount() {
  try {
    const data = await request("/api/auth/me");
    account = data.authenticated ? data.user : null;
    accountButton.hidden = !data.signInAvailable && !account;
    adminLink.hidden = !data.isAdmin;
  } catch (error) {
    console.warn("Google sign-in is unavailable:", error.message);
    account = null;
  }
  renderAccount();
}

function showMessage(text, error = false) {
  message.textContent = text;
  message.classList.toggle("error", error);
}

async function request(url, options) {
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "The request failed.");
  return data;
}

function renderAmount() {
  const value = Number(credits.value);
  const valid = Number.isInteger(value) && value >= 1 && value <= 100;
  const amountPaise = valid && creditPricePaise !== null ? value * creditPricePaise : null;
  $("#amount").textContent = amountPaise !== null && rate ? `≈${usd.format(paiseToUsd(amountPaise, rate.rate))}` : "—";
  $("#payment-currency").textContent = campaignMode === "launch"
    ? "Payments are not enabled yet."
    : amountPaise !== null
      ? `Razorpay test checkout charges ${inr.format(amountPaise / 100)} in INR.`
      : "Razorpay test checkout charges in INR.";
  $("#credit-price").textContent = creditPricePaise !== null && rate
    ? `≈${usd.format(paiseToUsd(creditPricePaise, rate.rate))} / credit`
    : "USD estimate unavailable";
  button.disabled = !available || !valid || creditPricePaise === null || checkoutInProgress
    || (pendingCode !== null && !$("#saved-code").checked);
  button.innerHTML = !available ? `${campaignMode === "launch" ? "Razorpay unavailable" : "Test checkout unavailable"} <span>↗</span>`
    : pendingCode ? "Continue to test checkout <span>↗</span>" : "Create private code <span>↗</span>";
  return valid;
}

function renderGoal(goal) {
  if (!["test", "launch"].includes(goal.mode) || !Number.isSafeInteger(goal.goalUsdCents) || goal.goalUsdCents <= 0
      || (goal.mode === "test" && (!Number.isSafeInteger(goal.raisedPaise) || goal.raisedPaise < 0))
      || !Number.isSafeInteger(goal.creditPricePaise) || goal.creditPricePaise <= 0) {
    throw new Error("Invalid campaign data.");
  }
  campaignMode = goal.mode;
  creditPricePaise = goal.creditPricePaise;
  $("#target").textContent = usd.format(goal.goalUsdCents / 100);
  $("#raised-label").textContent = campaignMode === "test" ? "TEST AMOUNT RAISED" : "AMOUNT RAISED";
  $("#credit-description").textContent = campaignMode === "test"
    ? "Choose how many future task credits to preview. Each test credit costs ₹100; USD prices are estimates."
    : "Future task credits are planned at ₹100 each. USD prices are estimates.";
  $("#amount-label").textContent = campaignMode === "test" ? "Estimated test amount" : "Estimated amount";
  $("#notice-title").textContent = campaignMode === "test" ? "TEST MODE ONLY" : "PAYPAL CONTRIBUTIONS AVAILABLE";
  $("#notice-detail").textContent = campaignMode === "test"
    ? "No real money or usable credits. YouTube linking and task redemption are not available yet."
    : "You can contribute through PayPal. Razorpay credits and YouTube task submissions are not available yet.";
  $("#credit-lookup").hidden = campaignMode !== "test";
  if (rate && campaignMode === "test") {
    const raised = paiseToUsd(goal.raisedPaise, rate.rate);
    const percent = Math.max(0, Math.min(100, raised / (goal.goalUsdCents / 100) * 100));
    $("#raised").textContent = `≈${usd.format(raised)}`;
    $("#progress").setAttribute("aria-valuenow", String(Math.round(percent)));
    $("#progress-fill").style.width = `${percent}%`;
    $("#percent").textContent = `${percent.toFixed(1)}% of target · test payments only`;
    $("#exchange-rate").textContent = `$1 ≈ ${inr.format(rate.rate)} · ${rate.date}`;
  } else {
    $("#raised").textContent = "—";
    $("#progress").removeAttribute("aria-valuenow");
    $("#progress-fill").style.width = "0%";
    $("#percent").textContent = campaignMode === "launch" ? "Payments not yet available" : "USD progress unavailable";
  }
  $("#exchange-rate").textContent = rate ? `$1 ≈ ${inr.format(rate.rate)} · ${rate.date}` : "Exchange rate unavailable";
  available = campaignMode === "test" && goal.checkoutAvailable;
  showMessage(campaignMode === "test" && !available ? "Razorpay test checkout has not been configured." : "");
  renderAmount();
}

async function refreshGoal() {
  renderGoal(await request("/api/goal"));
}

function loadCheckout() {
  if (window.Razorpay) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://checkout.razorpay.com/v1/checkout.js";
    script.onload = resolve;
    script.onerror = () => reject(new Error("Razorpay Checkout could not be loaded."));
    document.head.append(script);
  });
}

$("#minus").addEventListener("click", () => { credits.value = Math.max(1, (Number(credits.value) || 1) - 1); renderAmount(); });
$("#plus").addEventListener("click", () => { credits.value = Math.min(100, (Number(credits.value) || 0) + 1); renderAmount(); });
credits.addEventListener("input", renderAmount);
accountButton?.addEventListener("click", async () => {
  if (account) {
    try {
      await fetch("/api/auth/logout", { method: "POST" });
      account = null;
      adminLink.hidden = true;
      renderAccount();
      showMessage("Signed out of your account.");
    } catch {
      showMessage("Could not sign out. Please try again.", true);
    }
    return;
  }
  window.location.assign("/api/auth/google");
});
$("#saved-code").addEventListener("change", renderAmount);
$("#cancel-code").addEventListener("click", () => {
  pendingCode = null;
  $("#new-code").textContent = "";
  $("#code-panel").hidden = true;
  renderAmount();
});

$("#credit-lookup").addEventListener("submit", async (event) => {
  event.preventDefault();
  const result = $("#credit-result");
  result.textContent = "Checking test credits…";
  try {
    const data = await request("/api/credits", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: $("#private-code").value.trim() }),
    });
    result.textContent = data.status === "confirmed"
      ? `${data.credits} test credits recorded. They cannot be redeemed yet.`
      : "This test payment has not been confirmed yet.";
  } catch (error) {
    result.textContent = `Could not check credits: ${error.message}`;
  }
});

button.addEventListener("click", async () => {
  if (!available || !renderAmount()) return;
  if (!pendingCode) {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    pendingCode = btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
    $("#new-code").textContent = pendingCode;
    $("#saved-code").checked = false;
    $("#code-panel").hidden = false;
    showMessage("Save your private code before continuing.");
    renderAmount();
    return;
  }
  if (!$("#saved-code").checked) return;
  checkoutInProgress = true;
  renderAmount();
  showMessage("Preparing test checkout…");
  try {
    const order = await request("/api/orders", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ credits: Number(credits.value), code: pendingCode }),
    });
    pendingCode = null;
    $("#new-code").textContent = "";
    $("#code-panel").hidden = true;
    await loadCheckout();
    const checkout = new window.Razorpay({
      key: order.keyId, amount: order.amount, currency: order.currency, order_id: order.orderId,
      name: "AI Minecraft World", description: "Test participation credits — no real purchase",
      theme: { color: "#b6ed87" },
      handler: async (result) => {
        showMessage("Checking the test payment…");
        try {
          await request("/api/verify", {
            method: "POST", headers: { "content-type": "application/json" },
            body: JSON.stringify({
              orderId: result.razorpay_order_id, paymentId: result.razorpay_payment_id,
              signature: result.razorpay_signature,
            }),
          });
          await refreshGoal();
          showMessage("Test payment confirmed. No real money was charged and no credits were issued.");
        } catch (error) {
          showMessage(`Test payment not confirmed: ${error.message}`, true);
        } finally {
          checkoutInProgress = false;
          renderAmount();
        }
      },
      modal: { ondismiss: () => { checkoutInProgress = false; showMessage("Test checkout closed."); renderAmount(); } },
    });
    checkout.on("payment.failed", () => showMessage("Test payment failed. No payment was recorded.", true));
    checkout.open();
  } catch (error) {
    pendingCode = null;
    $("#new-code").textContent = "";
    $("#code-panel").hidden = true;
    checkoutInProgress = false;
    showMessage(`${error.message} Create a new code to try again.`, true);
    renderAmount();
  }
});

Promise.all([
  request("/api/goal"),
  fetchUsdInrRate().catch((error) => {
    console.error("Could not load exchange rate:", error);
    return null;
  }),
  refreshAccount(),
]).then(([goal, exchangeRate]) => {
  rate = exchangeRate;
  renderGoal(goal);
}).catch((error) => {
  button.textContent = "Campaign unavailable";
  showMessage(`Could not load campaign: ${error.message}`, true);
});
