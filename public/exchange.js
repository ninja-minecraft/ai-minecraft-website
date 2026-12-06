const RATE_URLS = [
  "https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.min.json",
  "https://latest.currency-api.pages.dev/v1/currencies/usd.min.json",
];

export async function fetchUsdInrRate(fetcher = fetch) {
  const errors = [];
  for (const url of RATE_URLS) {
    try {
      const response = await fetcher(url, { cache: "no-store", signal: AbortSignal.timeout(5_000) });
      if (!response.ok) throw new Error(`Exchange-rate service returned HTTP ${response.status}`);
      const data = await response.json();
      const date = data?.date;
      const rate = data?.usd?.inr;
      const parsedDate = typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date)
        ? new Date(`${date}T00:00:00Z`) : new Date(NaN);
      if (!Number.isFinite(rate) || rate <= 0 || !Number.isFinite(parsedDate.getTime())
          || parsedDate.toISOString().slice(0, 10) !== date) {
        throw new Error("Exchange-rate service returned invalid data.");
      }
      return { rate, date };
    } catch (error) {
      errors.push(error);
    }
  }
  throw new AggregateError(errors, "Both exchange-rate services failed.");
}

export function paiseToUsd(paise, inrPerUsd) {
  return paise / 100 / inrPerUsd;
}
