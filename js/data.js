/**
 * Crypto Glance Agent Web — live data layer.
 *
 * Adapted from Crypto Glance (Heads Up hackathon, github.com/mohammad-modares/crypto-glance):
 * same free public APIs, same rule — if a source fails, the result says so.
 * Nothing is ever invented. All fetches are read-only, no keys.
 *
 * Sources:
 *   - Prices + top movers: CoinGecko public API (CORS: *)
 *   - Fear & Greed: alternative.me public API (CORS: *)
 *   - US spot BTC/ETH ETF daily net flow: Farside Investors HTML tables
 *     (farside.co.uk/btc/ and /eth/). Farside does not publish CORS headers,
 *     so a browser fetch may be refused; in that case the result is
 *     { ok: false, error } and the UI/agent say ETF flows are unavailable.
 */

const EXCLUDED_SYMBOLS = new Set([
  'usdt', 'usdc', 'dai', 'usde', 'usds', 'fdusd', 'tusd', 'pyusd', 'usdp',
  'wbtc', 'weth', 'steth', 'weeth', 'cbeth', 'reth', 'wsteth',
]);

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export const SOURCES = {
  prices: { name: 'CoinGecko', url: 'https://www.coingecko.com/en/coins/bitcoin' },
  fearGreed: { name: 'alternative.me Fear & Greed', url: 'https://alternative.me/crypto/fear-and-greed-index/' },
  etfFlow: { name: 'Farside Investors', url: 'https://farside.co.uk/btc/' },
  movers: { name: 'CoinGecko', url: 'https://www.coingecko.com/en/coins/bitcoin' },
};

async function fetchJson(url, timeoutMs = 12000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchText(url, timeoutMs = 15000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

/** @returns {Promise<{ok:boolean, bitcoin?:{usd:number,usd_24h_change:number}, ethereum?:{...}, source:string, fetchedAt:string, error?:string}>} */
export async function fetchPrices(symbols = ['bitcoin', 'ethereum']) {
  const source = SOURCES.prices.name;
  try {
    const ids = symbols.filter((s) => s === 'bitcoin' || s === 'ethereum');
    const json = await fetchJson(
      `https://api.coingecko.com/api/v3/simple/price?ids=${ids.join(',')}&vs_currencies=usd&include_24hr_change=true`,
    );
    const out = { ok: true, source, fetchedAt: new Date().toISOString() };
    for (const id of ids) {
      const row = json[id];
      if (row && typeof row.usd === 'number') {
        out[id] = { usd: row.usd, usd_24h_change: typeof row.usd_24h_change === 'number' ? row.usd_24h_change : null };
      }
    }
    if (!out.bitcoin && !out.ethereum) return { ok: false, source, error: 'CoinGecko returned no price rows' };
    return out;
  } catch (err) {
    return { ok: false, source, error: `CoinGecko prices fetch failed: ${err.message}` };
  }
}

/** @returns {Promise<{ok:boolean, value?:number, label?:string, source:string, fetchedAt:string, error?:string}>} */
export async function fetchFearGreed() {
  const source = SOURCES.fearGreed.name;
  try {
    const json = await fetchJson('https://api.alternative.me/fng/?limit=1');
    const row = json.data && json.data[0];
    if (!row || typeof row.value !== 'string') return { ok: false, source, error: 'Fear & Greed API returned no row' };
    const value = Number(row.value);
    if (!Number.isFinite(value)) return { ok: false, source, error: 'Fear & Greed value is not a number' };
    return { ok: true, value, label: typeof row.value_classification === 'string' ? row.value_classification : null, source, fetchedAt: new Date().toISOString() };
  } catch (err) {
    return { ok: false, source, error: `Fear & Greed fetch failed: ${err.message}` };
  }
}

/** @returns {Promise<{ok:boolean, movers?:{symbol:string,change24h:number}[], source:string, fetchedAt:string, error?:string}>} */
export async function fetchTopMovers(count = 3) {
  const source = SOURCES.movers.name;
  try {
    const json = await fetchJson(
      'https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=100&page=1&price_change_percentage=24h',
    );
    const ranked = json
      .filter(
        (c) =>
          c && typeof c.symbol === 'string' &&
          typeof c.price_change_percentage_24h === 'number' &&
          Number.isFinite(c.price_change_percentage_24h) &&
          !EXCLUDED_SYMBOLS.has(c.symbol.toLowerCase()),
      )
      .sort((a, b) => b.price_change_percentage_24h - a.price_change_percentage_24h)
      .slice(0, Math.max(1, Math.min(5, count)));
    return { ok: true, movers: ranked.map((c) => ({ symbol: c.symbol.toUpperCase(), change24h: c.price_change_percentage_24h })), source, fetchedAt: new Date().toISOString() };
  } catch (err) {
    return { ok: false, source, error: `CoinGecko movers fetch failed: ${err.message}` };
  }
}

// Farside publishes a plain HTML table. A row looks like:
//   <tr><td>25 Nov 2026</td><td>(329.7)</td>...<td>(453.0)</td></tr>
// Parentheses mean a negative (outflow). The LAST numeric cell is the
// daily total net flow in US$m. We take the most recent dated row.
function parseFarsideNumber(cell) {
  const t = cell.trim();
  if (!t) return null;
  const neg = t.startsWith('(') && t.endsWith(')');
  const num = Number(t.replace(/[(),]/g, ''));
  if (!Number.isFinite(num)) return null;
  return neg ? -num : num;
}

function parseFarside(html) {
  const rowRe = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
  let best = null;
  for (const m of html.matchAll(rowRe)) {
    const row = m[1];
    const dateMatch = row.match(/(\d{1,2})\s(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s(\d{4})/);
    if (!dateMatch) continue;
    const cells = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((c) =>
      c[1].replace(/<[^>]+>/g, '').trim(),
    );
    if (cells.length < 3) continue;
    const nums = cells.slice(1).map(parseFarsideNumber).filter((n) => n !== null);
    if (nums.length < 2) continue;
    const total = nums[nums.length - 1];
    const date = new Date(Number(dateMatch[3]), MONTHS.indexOf(dateMatch[2]), Number(dateMatch[1]));
    if (!best || date > best.date) {
      best = { date, dateStr: `${dateMatch[1]} ${dateMatch[2]} ${dateMatch[3]}`, totalUsdM: total };
    }
  }
  return best ? { date: best.dateStr, totalUsdM: best.totalUsdM } : null;
}

async function fetchFarsideTable(fund) {
  try {
    const html = await fetchText(`https://farside.co.uk/${fund}/`);
    const parsed = parseFarside(html);
    if (!parsed) return { ok: false, error: `no dated row found in Farside ${fund.toUpperCase()} table` };
    return { ok: true, date: parsed.date, totalUsdM: parsed.totalUsdM };
  } catch (err) {
    return { ok: false, error: `Farside ${fund.toUpperCase()} fetch failed: ${err.message}` };
  }
}

/** @returns {Promise<{ok:boolean, btc?:{date:string,totalUsdM:number}, eth?:{...}, source:string, fetchedAt:string, error?:string}>} */
export async function fetchEtfFlows(funds = ['btc', 'eth']) {
  const source = SOURCES.etfFlow.name;
  const wanted = funds.filter((f) => f === 'btc' || f === 'eth');
  const results = await Promise.all(wanted.map((f) => fetchFarsideTable(f)));
  const out = { ok: false, source, fetchedAt: new Date().toISOString() };
  const errors = [];
  wanted.forEach((fund, i) => {
    if (results[i].ok) {
      out[fund] = { date: results[i].date, totalUsdM: results[i].totalUsdM };
      out.ok = true;
    } else {
      errors.push(results[i].error);
    }
  });
  if (!out.ok) out.error = errors.join(' | ');
  return out;
}

/** Fetch all four sources in parallel. Never throws; each source reports ok/error. */
export async function refreshAll() {
  const [prices, fearGreed, etfFlows, movers] = await Promise.all([
    fetchPrices(),
    fetchFearGreed(),
    fetchEtfFlows(),
    fetchTopMovers(3),
  ]);
  return { prices, fearGreed, etfFlows, movers, updatedAt: new Date().toISOString() };
}

// ---------------------------------------------------------------- formatting

export function fmtPrice(v) {
  if (v === null || v === undefined) return '--';
  return '$' + Math.round(v).toLocaleString('en-US');
}

export function fmtChange(v) {
  if (v === null || v === undefined) return '--';
  const sign = v >= 0 ? '+' : '';
  return `${sign}${v.toFixed(1)}%`;
}

export function fmtFlow(v) {
  if (v === null || v === undefined) return '--';
  const sign = v > 0 ? '+' : v < 0 ? '-' : '';
  return `${sign}$${Math.abs(Math.round(v))}M`;
}

export function fmtTime(iso) {
  if (!iso) return '--:--';
  const d = new Date(iso);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}
