const status = document.querySelector("#admin-status");
const metrics = document.querySelector("#admin-metrics");

async function load() {
  const response = await fetch("/api/admin/analytics");
  let data;
  try {
    data = await response.json();
  } catch {
    throw new Error("Analytics returned an invalid response.");
  }
  if (response.status === 401) {
    window.location.assign("/api/auth/google?return_to=%2Fadmin");
    return;
  }
  if (response.status === 403) {
    status.textContent = "This Google account is not authorized for private analytics.";
    return;
  }
  if (!response.ok) throw new Error(data.error || "Analytics are unavailable.");
  const analytics = data.analytics;
  document.querySelector("#metric-visits").textContent = String(analytics.total_visits ?? 0);
  document.querySelector("#metric-youtube").textContent = String(analytics.youtube_visits ?? 0);
  document.querySelector("#metric-energy").textContent = analytics.recorded_kwh === null
    ? "—" : `${analytics.recorded_kwh} kWh`;
  document.querySelector("#metric-energy-note").textContent = analytics.energy_month
    ? `${analytics.energy_month} · partial tracking` : "No recorded energy events yet";
  document.querySelector("#metric-live").textContent = analytics.live_video_id ? "Live" : "Offline";
  document.querySelector("#metric-live-note").textContent = analytics.live_video_id
    ? `Video ${analytics.live_video_id}` : "No current broadcast";
  document.querySelector("#metric-users").textContent = String(analytics.signed_in_users ?? 0);
  document.querySelector("#inbox-count").textContent = String(analytics.unread_contact_messages ?? 0);
  document.querySelector("#metric-admin").textContent = data.user.displayName || data.user.email;
  renderMessages(data.messages ?? []);
  metrics.hidden = false;
  status.textContent = "Private metrics loaded.";
}

document.querySelector("#admin-logout").addEventListener("click", async () => {
  await fetch("/api/auth/logout", { method: "POST" });
  window.location.assign("/");
});

function renderMessages(messages) {
  const target = document.querySelector("#contact-messages");
  const inbox = document.querySelector("#admin-inbox");
  target.replaceChildren();
  if (!messages.length) {
    const empty = document.createElement("p");
    empty.className = "admin-empty";
    empty.textContent = "No contact messages yet.";
    target.append(empty);
  }
  for (const message of messages) {
    const article = document.createElement("article");
    article.className = "admin-message";
    if (!message.reviewed_at) article.classList.add("unread");
    const head = document.createElement("div");
    const identity = document.createElement("strong");
    identity.textContent = `${message.name} · ${message.email}`;
    const date = document.createElement("time");
    date.textContent = new Date(message.created_at).toLocaleString();
    head.append(identity, date);
    const subject = document.createElement("h3");
    subject.textContent = message.subject;
    const body = document.createElement("p");
    body.textContent = message.message;
    article.append(head, subject, body);
    if (!message.reviewed_at) {
      const review = document.createElement("button");
      review.type = "button";
      review.textContent = "Mark reviewed";
      review.addEventListener("click", async () => {
        const response = await fetch("/api/admin/contact-reviewed", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ id: message.id }),
        });
        if (response.ok) await load();
      });
      article.append(review);
    }
    target.append(article);
  }
  inbox.hidden = false;
}

load().catch((error) => {
  status.textContent = error.message;
  status.classList.add("error");
});
