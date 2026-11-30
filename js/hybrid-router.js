/**
 * Crypto Glance Agent Web — pure helpers for the hybrid AI market brief.
 *
 * Imports nothing, so it runs in Node tests without a browser. The actual
 * inference always goes through Firebase AI Logic (js/hybrid-ai.js); this
 * module only turns the live dashboard data into a prompt and labels where
 * a response ran, using the SDK's own `inferenceSource` value.
 *
 * Rule: the prompt only ever contains facts the dashboard actually fetched.
 * A failed source is listed as unavailable — numbers are never invented.
 */

/**
 * Labels for the SDK's `response.inferenceSource` values.
 *
 * CAUTION — the value the SDK actually returns is NOT the enum key you
 * see in the docs. In @firebase/ai 3.1.0 (Firebase JS SDK v13.4.0) the
 * InferenceSource enum is { ON_DEVICE: 'on_device', IN_CLOUD: 'in_cloud' }
 * (see packages/ai/src/types/enums.ts), so `response.inferenceSource` is
 * the lowercase snake_case string. Comparing against the uppercase keys
 * ('ON_DEVICE' / 'IN_CLOUD') never matches and the badge used to render
 * "Unknown source" for every real cloud brief. Both spellings are mapped
 * here so the badge survives an SDK that changes the casing back.
 */
export const INFERENCE_SOURCE_LABELS = {
  on_device: 'On-device · Gemini Nano',
  in_cloud: 'Cloud · Gemini',
  ON_DEVICE: 'On-device · Gemini Nano',
  IN_CLOUD: 'Cloud · Gemini',
};

/** Normalize any SDK spelling to 'on_device' | 'in_cloud', or null. */
export function normalizeInferenceSource(source) {
  if (source === 'on_device' || source === 'ON_DEVICE') return 'on_device';
  if (source === 'in_cloud' || source === 'IN_CLOUD') return 'in_cloud';
  return null;
}

/**
 * Label where a brief ran. `fallback` is the route the code itself took
 * (from js/hybrid-ai.js: 'on_device' when initializeDeviceModel()
 * succeeded, 'in_cloud' when it was skipped) and is only used when the
 * SDK reported no usable source — the badge never shows "Unknown source"
 * for a brief that actually ran.
 */
export function describeInferenceSource(source, fallback) {
  const normalized = normalizeInferenceSource(source) || normalizeInferenceSource(fallback);
  if (normalized === 'on_device') return 'On-device · Gemini Nano';
  if (normalized === 'in_cloud') return 'Cloud · Gemini';
  return 'Unknown source';
}

/**
 * Turn a `refreshAll()` result (js/data.js) into the compact facts the
 * brief prompt is built from. Never throws; a failed source becomes null
 * and is named in `unavailable`.
 *
 * @param {object} data — { prices, fearGreed, etfFlows, movers, updatedAt }
 * @returns {{ asOf: string, bitcoin: object|null, ethereum: object|null,
 *   fearGreed: object|null, etf: object|null, movers: object[]|null,
 *   unavailable: string[] }}
 */
export function buildBriefFacts(data) {
  const unavailable = [];
  const facts = {
    asOf: data && data.updatedAt ? new Date(data.updatedAt).toISOString() : new Date().toISOString(),
    bitcoin: null,
    ethereum: null,
    fearGreed: null,
    etf: null,
    movers: null,
    unavailable,
  };
  if (!data) {
    facts.unavailable.push('prices', 'Fear & Greed', 'ETF flows', 'top movers');
    return facts;
  }
  if (data.prices && data.prices.ok) {
    if (data.prices.bitcoin) facts.bitcoin = { usd: data.prices.bitcoin.usd, change24h: data.prices.bitcoin.usd_24h_change };
    if (data.prices.ethereum) facts.ethereum = { usd: data.prices.ethereum.usd, change24h: data.prices.ethereum.usd_24h_change };
    if (!facts.bitcoin && !facts.ethereum) unavailable.push('prices');
  } else {
    unavailable.push('prices');
  }
  if (data.fearGreed && data.fearGreed.ok) {
    facts.fearGreed = { value: data.fearGreed.value, label: data.fearGreed.label || null };
  } else {
    unavailable.push('Fear & Greed');
  }
  if (data.etfFlows && data.etfFlows.ok) {
    const etf = {};
    if (data.etfFlows.btc) etf.btc = { date: data.etfFlows.btc.date, totalUsdM: data.etfFlows.btc.totalUsdM };
    if (data.etfFlows.eth) etf.eth = { date: data.etfFlows.eth.date, totalUsdM: data.etfFlows.eth.totalUsdM };
    if (etf.btc || etf.eth) facts.etf = etf;
    else unavailable.push('ETF flows');
  } else {
    unavailable.push('ETF flows');
  }
  if (data.movers && data.movers.ok && Array.isArray(data.movers.movers) && data.movers.movers.length > 0) {
    facts.movers = data.movers.movers.map((m) => ({ symbol: m.symbol, change24h: m.change24h }));
  } else {
    unavailable.push('top movers');
  }
  return facts;
}

function fmtUsd(v) {
  if (v === null || v === undefined || !Number.isFinite(v)) return null;
  return '$' + Math.round(v).toLocaleString('en-US');
}

function fmtPct(v) {
  if (v === null || v === undefined || !Number.isFinite(v)) return null;
  const sign = v >= 0 ? '+' : '';
  return `${sign}${v.toFixed(1)}%`;
}

function fmtFlowM(v) {
  if (v === null || v === undefined || !Number.isFinite(v)) return null;
  const sign = v > 0 ? '+' : v < 0 ? '-' : '';
  return `${sign}$${Math.abs(Math.round(v))}M`;
}

/**
 * Build the single-turn prompt for the brief. Short on purpose (well under
 * Gemini Nano's context window): the facts are a few hundred characters.
 */
export function buildBriefPrompt(facts) {
  const lines = [];
  lines.push(`Market facts as of ${facts.asOf}. Only these facts are true — do not invent numbers.`);
  if (facts.bitcoin) {
    const price = fmtUsd(facts.bitcoin.usd);
    const change = fmtPct(facts.bitcoin.change24h);
    lines.push(`- Bitcoin: ${price}${change ? ` (24h ${change})` : ''}`);
  }
  if (facts.ethereum) {
    const price = fmtUsd(facts.ethereum.usd);
    const change = fmtPct(facts.ethereum.change24h);
    lines.push(`- Ethereum: ${price}${change ? ` (24h ${change})` : ''}`);
  }
  if (facts.fearGreed) {
    lines.push(`- Fear & Greed index: ${facts.fearGreed.value}/100${facts.fearGreed.label ? ` (${facts.fearGreed.label})` : ''}`);
  }
  if (facts.etf) {
    const parts = [];
    if (facts.etf.btc) parts.push(`BTC ${fmtFlowM(facts.etf.btc.totalUsdM)} on ${facts.etf.btc.date}`);
    if (facts.etf.eth) parts.push(`ETH ${fmtFlowM(facts.etf.eth.totalUsdM)} on ${facts.etf.eth.date}`);
    if (parts.length > 0) lines.push(`- US spot ETF net flow, latest trading day: ${parts.join('; ')}`);
  }
  if (facts.movers && facts.movers.length > 0) {
    const top = facts.movers
      .map((m) => `${m.symbol} ${fmtPct(m.change24h)}`)
      .filter(Boolean)
      .join(', ');
    if (top) lines.push(`- Top movers in the last 24h: ${top}`);
  }
  if (facts.unavailable && facts.unavailable.length > 0) {
    lines.push(`- Unavailable right now (do not guess these): ${facts.unavailable.join(', ')}`);
  }
  lines.push('');
  lines.push('Write a 3-5 sentence plain-English market brief for a general reader, using only the facts above. If a fact is listed as unavailable, say that it is unavailable instead of guessing. Do not give financial advice. End with one neutral sentence about what to watch next.');
  return lines.join('\n');
}
