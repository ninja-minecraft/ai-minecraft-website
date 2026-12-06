export function visitSource(url, referrer) {
  const tag = new URL(url).searchParams.get("utm_source");
  if (tag) return tag.toLowerCase() === "youtube" ? "youtube" : "other";
  if (!referrer) return "other";
  const host = new URL(referrer).hostname.toLowerCase();
  return host === "youtu.be" || host === "youtube.com" || host.endsWith(".youtube.com") ? "youtube" : "other";
}

export async function trackVisit() {
  const source = visitSource(location.href, document.referrer);
  const response = await fetch(`/api/visits?source=${source}`, { method: "POST", keepalive: true });
  if (!response.ok) throw new Error(`Visit recording failed (HTTP ${response.status}).`);
}
