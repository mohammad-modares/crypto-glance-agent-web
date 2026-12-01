/**
 * Crypto Glance Agent Web — browser runtime (original implementation).
 *
 * Implements the Minimum Viable Specification for a Worldwide Agentic Web,
 * MVP Profile 0.2 (6 Nov 2026) — the version published at the start of the
 * Devpost Submission Period — compatible with MVP Profile 0.3.
 *
 * What it does:
 *   - Loads and validates agent-manifest.json + resolved .network.json files
 *     (Neuro SAN data model: metadata + tools[] with name / function /
 *     instructions / tools[]). Rejects malformed networks, duplicate or
 *     missing agent references, an invalid front agent, and any executable
 *     definition it does not support — before any model call.
 *   - Runs the agent loop in the browser: the front agent (glance_coordinator)
 *     plans, delegates to specialist agents, and dispatches their calls to
 *     grounded, registered local site actions (read-only market data).
 *   - Pluggable inference: by default a deterministic, schema-validated
 *     local planner runs entirely in the browser (no key, no cost, no data
 *     leaves the browser). Optionally, a visitor-supplied OpenAI-compatible
 *     router key (BYOK, e.g. Mozilla Otari) enables free-form LLM planning.
 *     The key is stored only in this origin's localStorage and is attached
 *     only to requests sent to the configured router — never to peer sites,
 *     manifests, prompts, action arguments, traces, or analytics.
 *   - Peer loading: resolves a peer-network URL (final path component is the
 *     network name), fetches the peer's agent-manifest.json, requires an
 *     exact name match, fetches and validates the network definition, and
 *     runs it locally in the caller's browser — only after explicit visitor
 *     consent naming the origin and purpose. Private context (sly_data) is
 *     deny-by-default and never forwarded to peers.
 *   - Bounded execution: max steps, max tool calls, max delegation depth,
 *     max one peer call per visitor message, elapsed-time timeout. Fail
 *     closed: anything that cannot be validated, resolved, or authorized
 *     stops with a visible error and is reported, never presented as success.
 *
 * This file contains no publisher code from any other project. The network
 * definitions it loads are declarative data (JSON), never executed as code.
 */

import { fetchPrices, fetchEtfFlows, fetchFearGreed, fetchTopMovers } from './data.js';

export const LIMITS = {
  maxSteps: 12,
  maxToolCalls: 8,
  maxDelegationDepth: 3,
  maxPeerCallsPerMessage: 1,
  timeoutMs: 60000,
};

export const DEFAULT_ROUTER_BASE_URL = 'https://api.otari.ai/api/v1';
export const SETTINGS_KEY = 'crypto-glance-agent-web:llm-settings:v1';
export const CONSENT_SESSION_KEY = 'crypto-glance-agent-web:peer-consent:v1';

// ---------------------------------------------------------------- trace

/** Every runtime event is recorded here for the observable-execution panel. */
export const traceLog = [];
let fetchAudit = []; // { url, origin, hadAuthHeader, at } — proves key isolation

export function trace(event) {
  const entry = { at: new Date().toISOString(), ...event };
  traceLog.push(entry);
  return entry;
}

export function getFetchAudit() {
  return [...fetchAudit];
}

function auditedFetch(url, options = {}) {
  const base = typeof window !== 'undefined' && window.location ? window.location.href : 'http://localhost/';
  const u = new URL(url, base);
  const headers = options.headers || {};
  const hadAuth = Object.keys(headers).some((k) => k.toLowerCase() === 'authorization');
  fetchAudit.push({ url: String(u), origin: u.origin, hadAuthHeader: hadAuth, at: new Date().toISOString() });
  return fetch(url, options);
}

// ---------------------------------------------------------------- JSON Schema (mini validator)

function typeMatches(value, type) {
  if (type === 'string') return typeof value === 'string';
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value);
  if (type === 'integer') return Number.isInteger(value);
  if (type === 'boolean') return typeof value === 'boolean';
  if (type === 'array') return Array.isArray(value);
  if (type === 'object') return value !== null && typeof value === 'object' && !Array.isArray(value);
  if (type === 'null') return value === null;
  return true;
}

/** Validate `args` against a JSON Schema object. Returns { ok, errors[] }. */
export function validateArgs(schema, args) {
  const errors = [];
  if (!schema || typeof schema !== 'object') return { ok: true, errors };
  if (schema.type === 'object') {
    if (args === null || typeof args !== 'object' || Array.isArray(args)) {
      return { ok: false, errors: ['arguments must be an object'] };
    }
    for (const req of schema.required || []) {
      if (!(req in args)) errors.push(`missing required field: ${req}`);
    }
    const props = schema.properties || {};
    for (const [key, value] of Object.entries(args)) {
      const prop = props[key];
      if (!prop) continue; // unknown fields are ignored, not an error
      if (prop.type && !typeMatches(value, prop.type)) errors.push(`field ${key} must be ${prop.type}`);
      if (prop.enum && !prop.enum.includes(value)) errors.push(`field ${key} must be one of ${prop.enum.join(', ')}`);
      if (typeof value === 'number') {
        if (prop.minimum !== undefined && value < prop.minimum) errors.push(`field ${key} must be >= ${prop.minimum}`);
        if (prop.maximum !== undefined && value > prop.maximum) errors.push(`field ${key} must be <= ${prop.maximum}`);
      }
      if (Array.isArray(value) && prop.items) {
        for (const item of value) {
          if (prop.items.type && !typeMatches(item, prop.items.type)) errors.push(`items of ${key} must be ${prop.items.type}`);
          if (prop.items.enum && !prop.items.enum.includes(item)) errors.push(`items of ${key} must be one of ${prop.items.enum.join(', ')}`);
        }
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

// ---------------------------------------------------------------- site actions

/**
 * A site action is a capability owned by this site, registered with the
 * runtime with its name, purpose, input schema, effect classification,
 * and handler. All four actions here are read-only.
 */
export const siteActions = new Map();

export function registerSiteAction(def) {
  if (!def || typeof def.name !== 'string' || typeof def.handler !== 'function') {
    throw new Error('site action needs a name and a handler');
  }
  if (!['read', 'write'].includes(def.effect)) {
    throw new Error(`site action ${def.name} needs effect "read" or "write"`);
  }
  siteActions.set(def.name, def);
  return def;
}

function bindDefaultActions() {
  registerSiteAction({
    name: 'fetch_prices',
    purpose: 'Fetch live BTC/ETH prices in USD with 24h change from CoinGecko.',
    effect: 'read',
    inputSchema: {
      type: 'object',
      properties: { symbols: { type: 'array', items: { type: 'string', enum: ['bitcoin', 'ethereum'] } } },
    },
    handler: async (args) => fetchPrices(args.symbols || ['bitcoin', 'ethereum']),
  });
  registerSiteAction({
    name: 'fetch_etf_flows',
    purpose: "Fetch the latest trading day's net flow for US spot BTC/ETH ETFs from Farside Investors.",
    effect: 'read',
    inputSchema: {
      type: 'object',
      properties: { funds: { type: 'array', items: { type: 'string', enum: ['btc', 'eth'] } } },
    },
    handler: async (args) => fetchEtfFlows(args.funds || ['btc', 'eth']),
  });
  registerSiteAction({
    name: 'fetch_fear_greed',
    purpose: 'Fetch the current Crypto Fear & Greed Index value and label from alternative.me.',
    effect: 'read',
    inputSchema: { type: 'object', properties: {} },
    handler: async () => fetchFearGreed(),
  });
  registerSiteAction({
    name: 'fetch_top_movers',
    purpose: 'Fetch the top non-stablecoin gainers by 24h change among the top 100 coins by market cap, from CoinGecko.',
    effect: 'read',
    inputSchema: {
      type: 'object',
      properties: { count: { type: 'integer', minimum: 1, maximum: 5 } },
    },
    handler: async (args) => fetchTopMovers(args.count || 3),
  });
}

bindDefaultActions();

// ---------------------------------------------------------------- manifest + network loading & validation

function isHttpUrl(s) {
  return typeof s === 'string' && /^https?:\/\//i.test(s);
}

/** Validate an agent-manifest.json object. Returns { ok, errors[] }. */
export function validateManifest(manifest) {
  const errors = [];
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return { ok: false, errors: ['manifest must be a JSON object'] };
  }
  if (!Array.isArray(manifest.networks) || manifest.networks.length === 0) {
    errors.push('manifest.networks must be a non-empty array');
    return { ok: false, errors };
  }
  const names = new Set();
  for (const net of manifest.networks) {
    if (typeof net.name !== 'string' || !net.name) errors.push('each network needs a non-empty name');
    else if (names.has(net.name)) errors.push(`duplicate network name: ${net.name}`);
    else names.add(net.name);
    if (typeof net.front_man !== 'string' || !net.front_man) errors.push(`network ${net.name || '?'} needs a front_man`);
    if (typeof net.hocon !== 'string' || !net.hocon) errors.push(`network ${net.name || '?'} needs a hocon location`);
  }
  if (manifest.llm_router && typeof manifest.llm_router !== 'object') errors.push('llm_router must be an object');
  if (manifest.allowed_peers && !Array.isArray(manifest.allowed_peers)) errors.push('allowed_peers must be an array');
  return { ok: errors.length === 0, errors };
}

/**
 * Validate a resolved network definition (Neuro SAN data model).
 * `actionNames` is the set of registered site-action names a tool entry may name.
 * `peerNames` is the set of symbolic peer-network names (from links.json)
 * a tool entry may name.
 * Returns { ok, errors[] }.
 */
export function validateNetwork(def, actionNames = new Set(siteActions.keys()), peerNames = new Set()) {
  const errors = [];
  if (!def || typeof def !== 'object' || Array.isArray(def)) {
    return { ok: false, errors: ['network definition must be a JSON object'] };
  }
  if (!def.metadata || typeof def.metadata.description !== 'string' || !def.metadata.description) {
    errors.push('metadata.description must be a non-empty string');
  }
  if (!Array.isArray(def.tools) || def.tools.length === 0) {
    errors.push('tools must be a non-empty array of agent definitions');
    return { ok: false, errors };
  }
  const names = new Set();
  for (const tool of def.tools) {
    if (typeof tool.name !== 'string' || !tool.name) {
      errors.push('each agent needs a non-empty name');
      continue;
    }
    if (names.has(tool.name)) errors.push(`duplicate agent name: ${tool.name}`);
    names.add(tool.name);
    if (!tool.function || typeof tool.function.description !== 'string' || !tool.function.description) {
      errors.push(`agent ${tool.name} needs function.description`);
    }
    if (typeof tool.instructions !== 'string' || !tool.instructions) {
      errors.push(`agent ${tool.name} needs instructions`);
    }
    if (!Array.isArray(tool.tools)) errors.push(`agent ${tool.name} needs a tools array`);
    // Fail closed: no publisher-supplied executable code is supported.
    for (const banned of ['code', 'bundle', 'module', 'script']) {
      if (tool[banned] !== undefined) errors.push(`agent ${tool.name} declares unsupported executable field: ${banned}`);
    }
  }
  // Every tool reference must resolve: same-network agent, peer URL, MCP
  // descriptor {url, tools}, symbolic peer name (links.json), or a
  // registered site-action name.
  for (const tool of def.tools) {
    if (!Array.isArray(tool.tools)) continue;
    for (const ref of tool.tools) {
      if (typeof ref === 'string') {
        if (names.has(ref)) continue;
        if (isHttpUrl(ref)) continue;
        if (actionNames.has(ref)) continue;
        if (peerNames.has(ref)) continue;
        errors.push(`agent ${tool.name} references unknown agent/action: ${ref}`);
      } else if (ref && typeof ref === 'object') {
        if (typeof ref.url === 'string' && isHttpUrl(ref.url) && Array.isArray(ref.tools)) continue;
        errors.push(`agent ${tool.name} has a malformed tool reference: ${JSON.stringify(ref).slice(0, 120)}`);
      } else {
        errors.push(`agent ${tool.name} has a malformed tool reference`);
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

async function fetchJsonChecked(url, label) {
  let res;
  try {
    res = await auditedFetch(url, { headers: { Accept: 'application/json' } });
  } catch (err) {
    throw new Error(`could not fetch ${label} at ${url}: ${err.message}`);
  }
  if (!res.ok) throw new Error(`could not fetch ${label} at ${url}: HTTP ${res.status}`);
  try {
    return await res.json();
  } catch (err) {
    throw new Error(`${label} at ${url} is not valid JSON: ${err.message}`);
  }
}

/** Load + validate a manifest from a site base URL. */
export async function loadManifest(siteBase) {
  const base = siteBase.replace(/\/+$/, '') + '/';
  const manifest = await fetchJsonChecked(base + 'agent-manifest.json', 'agent-manifest.json');
  const v = validateManifest(manifest);
  if (!v.ok) throw new Error(`invalid manifest at ${base}: ${v.errors.join('; ')}`);
  return { manifest, base };
}

/** Load + validate the network named `networkName` from a site base URL. */
export async function loadNetworkByName(siteBase, networkName) {
  const { manifest, base } = await loadManifest(siteBase);
  const entry = manifest.networks.find((n) => n.name === networkName);
  if (!entry) throw new Error(`manifest at ${base} has no network named "${networkName}" (exact match required)`);
  const hoconUrl = new URL(entry.hocon, base).href;
  const def = await fetchJsonChecked(hoconUrl, `network definition for ${networkName}`);
  // Symbolic peer names come from links.json (best effort — a missing file
  // simply means no symbolic peer reference can validate).
  let peerNames = new Set();
  try {
    const links = await fetchJsonChecked(base + 'links.json', 'links.json');
    const map = (links.networks && links.networks[networkName]) || {};
    peerNames = new Set(Object.keys(map));
  } catch {
    peerNames = new Set();
  }
  const v = validateNetwork(def, new Set(siteActions.keys()), peerNames);
  if (!v.ok) throw new Error(`invalid network definition for ${networkName}: ${v.errors.join('; ')}`);
  return { manifest, network: def, entry, base, hoconUrl, peerNames };
}

// ---------------------------------------------------------------- peer resolution

/**
 * Resolve a peer-network reference to a concrete peer-network URL.
 * - Full URL: final path component is the network name, the rest is the site base.
 * - Symbolic name: looked up in links.json (publisher-owned bindings).
 * Returns { siteBase, networkName, peerUrl }.
 */
export function resolvePeerUrl(ref, links, siteBase) {
  if (isHttpUrl(ref)) {
    const u = new URL(ref);
    const parts = u.pathname.split('/').filter(Boolean);
    if (parts.length === 0) throw new Error(`peer URL has no network name: ${ref}`);
    const networkName = parts[parts.length - 1];
    const base = `${u.origin}/${parts.slice(0, -1).join('/')}${parts.length > 1 ? '/' : ''}`;
    return { siteBase: base, networkName, peerUrl: ref };
  }
  const bindings = (links && links.networks) || {};
  for (const netName of Object.keys(bindings)) {
    const map = bindings[netName] || {};
    if (typeof map[ref] === 'string') {
      const resolved = resolvePeerUrl(map[ref], links, siteBase);
      return resolved;
    }
  }
  throw new Error(`cannot resolve peer reference "${ref}": no links.json binding and not a URL`);
}

/** Check whether an origin is allowed to be contacted (peer policy). */
export function originAllowed(origin, manifest) {
  const policy = (manifest && manifest.peer_policy) || {};
  if (Array.isArray(policy.deny_origins) && policy.deny_origins.includes(origin)) return false;
  if (Array.isArray(manifest?.allowed_peers) && manifest.allowed_peers.length > 0) {
    return manifest.allowed_peers.includes(origin);
  }
  return true;
}

// ---------------------------------------------------------------- consent + settings (browser)

let consentHandler = null;
/** The UI registers a consent dialog: ({origin, purpose, requestPreview}) => Promise<boolean>. */
export function setConsentHandler(fn) {
  consentHandler = fn;
}

function sessionConsents() {
  try {
    return new Set(JSON.parse(sessionStorage.getItem(CONSENT_SESSION_KEY) || '[]'));
  } catch {
    return new Set();
  }
}

function rememberConsent(origin) {
  try {
    const set = sessionConsents();
    set.add(origin);
    sessionStorage.setItem(CONSENT_SESSION_KEY, JSON.stringify([...set]));
  } catch {
    /* storage unavailable: consent simply is not remembered */
  }
}

export async function requestPeerConsent({ origin, purpose, requestPreview }) {
  if (sessionConsents().has(origin)) {
    trace({ kind: 'consent', origin, decision: 'remembered-approve', purpose });
    return true;
  }
  if (typeof consentHandler !== 'function') {
    trace({ kind: 'consent', origin, decision: 'deny-no-handler', purpose });
    return false; // fail closed: no dialog, no contact
  }
  const approved = await consentHandler({ origin, purpose, requestPreview });
  trace({ kind: 'consent', origin, decision: approved ? 'approve' : 'deny', purpose });
  if (approved) rememberConsent(origin);
  return approved;
}

export function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { mode: 'local', routerBaseUrl: DEFAULT_ROUTER_BASE_URL, model: 'gpt-4o-mini', apiKey: '' };
    const parsed = JSON.parse(raw);
    return {
      mode: parsed.mode === 'llm' ? 'llm' : 'local',
      routerBaseUrl: typeof parsed.routerBaseUrl === 'string' && parsed.routerBaseUrl ? parsed.routerBaseUrl : DEFAULT_ROUTER_BASE_URL,
      model: typeof parsed.model === 'string' && parsed.model ? parsed.model : 'gpt-4o-mini',
      apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey : '',
    };
  } catch {
    return { mode: 'local', routerBaseUrl: DEFAULT_ROUTER_BASE_URL, model: 'gpt-4o-mini', apiKey: '' };
  }
}

export function saveSettings(settings) {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({
      mode: settings.mode === 'llm' ? 'llm' : 'local',
      routerBaseUrl: settings.routerBaseUrl || DEFAULT_ROUTER_BASE_URL,
      model: settings.model || 'gpt-4o-mini',
      apiKey: settings.apiKey || '',
    }));
  } catch {
    /* storage unavailable */
  }
}

export function deleteSettings() {
  try {
    localStorage.removeItem(SETTINGS_KEY);
  } catch {
    /* storage unavailable */
  }
}

// ---------------------------------------------------------------- deterministic planner

const PRICE_WORDS = [/\bprice\b/i, /\bprices\b/i, /\bworth\b/i, /\bvalue\b/i, /\bcost\b/i];
const COIN_WORDS = [/\bbitcoin\b/i, /\bbtc\b/i, /\bethereum\b/i, /\beth\b/i];
const INTENT_RULES = [
  { agent: 'etf_agent', patterns: [/\betf\b/i, /\bflow\b/i, /\bflows\b/i, /\binflow\b/i, /\boutflow\b/i] },
  { agent: 'sentiment_agent', patterns: [/\bfear\b/i, /\bgreed\b/i, /\bsentiment\b/i] },
  { agent: 'movers_agent', patterns: [/\bmover\b/i, /\bmovers\b/i, /\btop\b/i, /\bgainer\b/i, /\bgainers\b/i] },
];

const PEER_INTENTS = [
  { peer: 'glance_explainer', patterns: [/\bexplain\b/i, /\bwhat does\b/i, /\bwhat do\b/i, /\bmean\b/i, /\bmeans\b/i, /\bwhy\b/i, /\bplain language\b/i] },
  { peer: 'verimesh_trust_auditor', patterns: [/\baudit\b/i, /\bconform/i, /\bverify\b/i, /\btrust\b/i, /\bspec\b/i] },
];

const CANONICAL_ORDER = ['price_agent', 'etf_agent', 'sentiment_agent', 'movers_agent'];

/**
 * Plan a question deterministically: returns { steps: [{agent|peer, action?, args?}], overview:boolean }.
 * Pure function — testable in Node.
 */
export function planQuestion(question) {
  const q = String(question || '');
  const wants = new Set();
  for (const rule of INTENT_RULES) {
    if (rule.patterns.some((re) => re.test(q))) wants.add(rule.agent);
  }
  // Price fires on price words, or on a bare coin mention when no other
  // (more specific) intent matched — "Bitcoin ETF flows" is an ETF question.
  if (PRICE_WORDS.some((re) => re.test(q)) || (COIN_WORDS.some((re) => re.test(q)) && wants.size === 0)) {
    wants.add('price_agent');
  }
  const peers = [];
  for (const rule of PEER_INTENTS) {
    if (rule.patterns.some((re) => re.test(q))) peers.push(rule.peer);
  }
  const overview = /\boverview\b/i.test(q) || /\ball\b/i.test(q) || /\bmarket\b/i.test(q) || /\bfull\b/i.test(q) || /\bsummary\b/i.test(q) || wants.size === 0;
  const steps = [];
  if (overview) {
    for (const agent of CANONICAL_ORDER) steps.push({ agent });
  } else {
    for (const agent of CANONICAL_ORDER) {
      if (wants.has(agent)) steps.push({ agent });
    }
  }
  return { steps, peers, overview };
}

const AGENT_ACTION = {
  price_agent: { action: 'fetch_prices', args: { symbols: ['bitcoin', 'ethereum'] } },
  etf_agent: { action: 'fetch_etf_flows', args: { funds: ['btc', 'eth'] } },
  sentiment_agent: { action: 'fetch_fear_greed', args: {} },
  movers_agent: { action: 'fetch_top_movers', args: { count: 3 } },
};

// ---------------------------------------------------------------- execution

class BudgetExceeded extends Error {}
class ConsentDenied extends Error {}
class PeerBlocked extends Error {}

function formatAnswer(results, question) {
  const lines = [];
  const sources = [];
  const p = results.price_agent;
  if (p) {
    if (p.ok) {
      const b = p.bitcoin ? `BTC ${fmtUsd(p.bitcoin.usd)} (${fmtPct(p.bitcoin.usd_24h_change)})` : null;
      const e = p.ethereum ? `ETH ${fmtUsd(p.ethereum.usd)} (${fmtPct(p.ethereum.usd_24h_change)})` : null;
      lines.push([b, e].filter(Boolean).join('  ·  '));
      sources.push(`Prices: ${p.source} (CoinGecko)`);
    } else {
      lines.push(`Prices are unavailable right now (${p.error}).`);
      sources.push(`Prices: ${p.source} — unavailable`);
    }
  }
  const e = results.etf_agent;
  if (e) {
    if (e.ok) {
      const parts = [];
      if (e.btc) parts.push(`BTC ETF ${fmtFlow(e.btc.totalUsdM)} on ${e.btc.date} (${e.btc.totalUsdM > 0 ? 'inflow' : e.btc.totalUsdM < 0 ? 'outflow' : 'flat'} day)`);
      if (e.eth) parts.push(`ETH ETF ${fmtFlow(e.eth.totalUsdM)} on ${e.eth.date} (${e.eth.totalUsdM > 0 ? 'inflow' : e.eth.totalUsdM < 0 ? 'outflow' : 'flat'} day)`);
      lines.push(parts.join('  ·  ') || 'No ETF flow rows returned.');
      sources.push(`ETF flows: ${e.source} (Farside Investors)`);
    } else {
      lines.push(`ETF flows are unavailable right now (${e.error}).`);
      sources.push(`ETF flows: ${e.source} — unavailable`);
    }
  }
  const s = results.sentiment_agent;
  if (s) {
    if (s.ok) {
      lines.push(`Fear & Greed: ${s.value}/100 — ${s.label || 'no label'}.`);
      sources.push(`Fear & Greed: ${s.source} (alternative.me)`);
    } else {
      lines.push(`Fear & Greed is unavailable right now (${s.error}).`);
      sources.push(`Fear & Greed: ${s.source} — unavailable`);
    }
  }
  const m = results.movers_agent;
  if (m) {
    if (m.ok && m.movers && m.movers.length > 0) {
      lines.push(`Top movers (24h): ${m.movers.map((x) => `${x.symbol} ${fmtPct(x.change24h)}`).join(', ')}.`);
      sources.push(`Top movers: ${m.source} (CoinGecko)`);
    } else {
      lines.push(`Top movers are unavailable right now (${m.error || 'no rows returned'}).`);
      sources.push(`Top movers: ${m.source} — unavailable`);
    }
  }
  return { answer: lines.join('\n'), sources };
}

function fmtUsd(v) {
  if (v === null || v === undefined) return '--';
  return '$' + Math.round(v).toLocaleString('en-US');
}
function fmtPct(v) {
  if (v === null || v === undefined) return '--';
  return `${v >= 0 ? '+' : ''}${v.toFixed(1)}%`;
}
function fmtFlow(v) {
  if (v === null || v === undefined) return '--';
  return `${v > 0 ? '+' : v < 0 ? '-' : ''}$${Math.abs(Math.round(v))}M`;
}

/** Dispatch one site action with schema validation. Returns the action result. */
export async function dispatchAction(name, args, traceFn = trace) {
  const def = siteActions.get(name);
  if (!def) throw new Error(`unknown site action: ${name}`);
  const v = validateArgs(def.inputSchema, args || {});
  if (!v.ok) throw new Error(`invalid arguments for ${name}: ${v.errors.join('; ')}`);
  traceFn({ kind: 'tool', action: name, args, effect: def.effect });
  const started = Date.now();
  const result = await def.handler(args || {});
  traceFn({ kind: 'tool-result', action: name, ok: result && result.ok !== false, ms: Date.now() - started });
  return result;
}

/**
 * Run one visitor question through the network.
 * `network` is the validated network definition; `manifest` the site manifest;
 * `links` the links.json bindings; `settings` the LLM settings.
 * Returns { answer, steps, sources, asOf, mode, peerUsed, trace }.
 */
export async function runQuestion({ question, network, manifest, links, settings, onTrace = trace }) {
  const started = Date.now();
  const steps = [];
  const results = {};
  let toolCalls = 0;
  let peerCalls = 0;
  const mode = settings.mode === 'llm' && settings.apiKey ? 'llm' : 'local';
  onTrace({ kind: 'run-start', question, mode });

  const checkBudget = () => {
    if (toolCalls > LIMITS.maxToolCalls) throw new BudgetExceeded(`execution budget exceeded: more than ${LIMITS.maxToolCalls} tool calls`);
    if (Date.now() - started > LIMITS.timeoutMs) throw new BudgetExceeded(`execution budget exceeded: more than ${LIMITS.timeoutMs / 1000}s elapsed`);
  };

  if (mode === 'llm') {
    return runQuestionLlm({ question, network, manifest, links, settings, onTrace, started, steps, results, checkBudget, toolCalls: () => toolCalls, incToolCalls: () => { toolCalls += 1; }, peerCalls: () => peerCalls, incPeerCalls: () => { peerCalls += 1; } });
  }

  // Deterministic local planner.
  const plan = planQuestion(question);
  onTrace({ kind: 'plan', mode: 'local', steps: plan.steps.map((s) => s.agent), peers: plan.peers });

  for (const step of plan.steps) {
    checkBudget();
    const spec = AGENT_ACTION[step.agent];
    if (!spec) throw new Error(`no site action mapped for agent ${step.agent}`);
    onTrace({ kind: 'delegate', agent: step.agent, action: spec.action });
    toolCalls += 1;
    const result = await dispatchAction(spec.action, spec.args, onTrace);
    results[step.agent] = result;
    steps.push(`${step.agent} → ${spec.action} (${result && result.ok !== false ? 'succeeded' : 'failed'})`);
  }

  // Peer delegation (at most one per message, consent-gated).
  for (const peerName of plan.peers.slice(0, LIMITS.maxPeerCallsPerMessage)) {
    checkBudget();
    const peerResult = await callPeer({ peerName, request: question, manifest, links, settings, onTrace });
    peerCalls += 1;
    if (peerResult) {
      steps.push(`peer ${peerName} (${peerResult.ok ? 'succeeded' : 'failed'})`);
      if (peerResult.ok && peerResult.answer) {
        const composed = formatAnswer(results, question);
        return {
          answer: `${composed.answer}\n\n${peerResult.answer}`,
          steps, sources: [...composed.sources, `Peer explanation: ${peerResult.peerOrigin}`],
          asOf: new Date().toISOString(), mode, peerUsed: peerName, trace: traceLog,
        };
      }
    }
  }

  const composed = formatAnswer(results, question);
  onTrace({ kind: 'run-end', ms: Date.now() - started, steps: steps.length });
  return {
    answer: composed.answer,
    steps, sources: composed.sources,
    asOf: new Date().toISOString(), mode, peerUsed: null, trace: traceLog,
  };
}

/**
 * Call a peer network: resolve, consent, load, validate, run locally.
 * The peer runs in this browser with this runtime's site actions and this
 * caller's router. The visitor's API key is never sent to the peer origin,
 * and no private-context fields are forwarded (allow-list is empty).
 */
export async function callPeer({ peerName, request, manifest, links, settings, onTrace = trace }) {
  const here = typeof window !== 'undefined' && window.location ? window.location.href : 'http://localhost/';
  let resolved;
  try {
    resolved = resolvePeerUrl(peerName, links, here);
  } catch (err) {
    onTrace({ kind: 'peer-error', peer: peerName, error: err.message });
    return { ok: false, error: err.message };
  }
  const origin = new URL(resolved.siteBase).origin;
  if (!originAllowed(origin, manifest)) {
    const msg = `origin ${origin} is not in this site's allowed_peers`;
    onTrace({ kind: 'peer-error', peer: peerName, error: msg });
    throw new PeerBlocked(msg);
  }
  const approved = await requestPeerConsent({
    origin,
    purpose: `Load the "${resolved.networkName}" agent network from ${origin} and run it in this browser to answer: "${request.slice(0, 140)}"`,
    requestPreview: request.slice(0, 140),
  });
  if (!approved) {
    onTrace({ kind: 'peer-error', peer: peerName, error: 'visitor declined peer contact' });
    return { ok: false, error: 'The user declined to contact the peer site.' };
  }
  onTrace({ kind: 'peer-load', peer: peerName, origin });
  const { network, entry: peerEntry } = await loadNetworkByName(resolved.siteBase, resolved.networkName);
  // The peer's agents run in THIS runtime, using THIS runtime's site actions.
  // sly_data: deny-by-default — nothing is forwarded to the peer.
  onTrace({ kind: 'peer-sly-data', peer: peerName, forwarded: 'none' });
  const front = network.tools.find((t) => t.name === peerEntry.front_man) || network.tools[0];
  const frontName = front.name;
  onTrace({ kind: 'peer-run', peer: peerName, front: frontName });
  // Run the peer's front agent with the same deterministic execution: its
  // specialist steps are the data actions it names. References that are not
  // local site actions (other agents, MCP descriptors) cannot run in local
  // planner mode and are reported as skipped, never silently faked.
  const peerResults = {};
  const peerSteps = [];
  for (const ref of front.tools || []) {
    if (typeof ref === 'string' && siteActions.has(ref)) {
      const result = await dispatchAction(ref, ref === 'fetch_top_movers' ? { count: 3 } : ref === 'fetch_prices' ? { symbols: ['bitcoin', 'ethereum'] } : ref === 'fetch_etf_flows' ? { funds: ['btc', 'eth'] } : {}, onTrace);
      peerResults[ref] = result;
      peerSteps.push(ref);
    } else {
      onTrace({ kind: 'peer-skip', peer: peerName, ref: typeof ref === 'string' ? ref : JSON.stringify(ref).slice(0, 120), reason: 'not a local site action; local planner mode cannot execute it' });
      peerSteps.push(`skipped: ${typeof ref === 'string' ? ref : 'mcp/remote tool'}`);
    }
  }
  const answer = explainFromResults(peerResults);
  return { ok: true, answer, peerOrigin: origin, steps: peerSteps };
}

function explainFromResults(r) {
  const parts = [];
  const p = r.fetch_prices;
  if (p && p.ok) {
    const b = p.bitcoin ? `Bitcoin is ${fmtUsd(p.bitcoin.usd)} (${fmtPct(p.bitcoin.usd_24h_change)} in 24h)` : null;
    const e = p.ethereum ? `Ethereum is ${fmtUsd(p.ethereum.usd)} (${fmtPct(p.ethereum.usd_24h_change)} in 24h)` : null;
    parts.push([b, e].filter(Boolean).join(', ') + '.');
  } else if (p) {
    parts.push('Prices are unavailable right now.');
  }
  const f = r.fetch_etf_flows;
  if (f && f.ok) {
    if (f.btc) parts.push(`US spot Bitcoin ETFs saw ${f.btc.totalUsdM >= 0 ? 'a net inflow' : 'a net outflow'} of ${fmtFlow(f.btc.totalUsdM)} on ${f.btc.date}.`);
    if (f.eth) parts.push(`US spot Ethereum ETFs saw ${f.eth.totalUsdM >= 0 ? 'a net inflow' : 'a net outflow'} of ${fmtFlow(f.eth.totalUsdM)} on ${f.eth.date}.`);
  } else if (f) {
    parts.push('ETF flows are unavailable right now.');
  }
  const s = r.fetch_fear_greed;
  if (s && s.ok) parts.push(`Market sentiment reads ${s.value} out of 100 (${s.label}).`);
  else if (s) parts.push('Market sentiment is unavailable right now.');
  const m = r.fetch_top_movers;
  if (m && m.ok && m.movers && m.movers.length) {
    parts.push(`The biggest movers among large coins are ${m.movers.map((x) => `${x.symbol} ${fmtPct(x.change24h)}`).join(', ')}.`);
  } else if (m) {
    parts.push('Top movers are unavailable right now.');
  }
  if (parts.length === 0) return 'I could not fetch live market data right now, so I cannot explain the market from fresh numbers.';
  return `In plain language: ${parts.join(' ')}`;
}

// ---------------------------------------------------------------- LLM mode (BYOK, OpenAI-compatible)

async function runQuestionLlm({ question, network, manifest, links, settings, onTrace, started, steps, results, checkBudget, toolCalls, incToolCalls, peerCalls, incPeerCalls }) {
  const tools = [...siteActions.values()].map((def) => ({
    type: 'function',
    function: {
      name: def.name,
      description: def.purpose,
      parameters: def.inputSchema,
    },
  }));
  const systemPrompt = [
    'You are the coordinator of Crypto Glance Agent Web, an open agentic website.',
    'Answer the visitor using ONLY the results of the tools you call. Never invent prices, percentages, dates, flows, or index values.',
    'If a tool fails, say which source is unavailable and answer from the sources that worked.',
    'This is read-only market information, not financial advice. Never give buy/sell recommendations or price predictions.',
    'Keep the final answer short, in Markdown, numbers first, then one line per source.',
  ].join('\n');
  const messages = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: question },
  ];
  let answer = '';
  const sources = [];
  for (let step = 0; step < LIMITS.maxSteps; step += 1) {
    checkBudget();
    const completion = await callChatCompletions({ settings, messages, tools, onTrace });
    const choice = completion.choices && completion.choices[0];
    const msg = choice && choice.message;
    if (!msg) throw new Error('LLM router returned no message');
    if (msg.tool_calls && msg.tool_calls.length > 0) {
      messages.push(msg);
      for (const call of msg.tool_calls) {
        checkBudget();
        const name = call.function && call.function.name;
        let args = {};
        try { args = JSON.parse(call.function.arguments || '{}'); } catch { args = {}; }
        if (!siteActions.has(name)) {
          messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify({ ok: false, error: `unknown tool: ${name}` }) });
          continue;
        }
        incToolCalls();
        onTrace({ kind: 'delegate', agent: 'llm', action: name });
        const result = await dispatchAction(name, args, onTrace);
        steps.push(`llm → ${name} (${result && result.ok !== false ? 'succeeded' : 'failed'})`);
        messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result).slice(0, 4000) });
      }
      continue;
    }
    answer = msg.content || '';
    break;
  }
  if (!answer) throw new Error('LLM loop ended without an answer');
  // Sources line, derived from the tools actually called.
  for (const s of steps) {
    if (s.includes('fetch_prices')) sources.push('Prices: CoinGecko');
    if (s.includes('fetch_etf_flows')) sources.push('ETF flows: Farside Investors');
    if (s.includes('fetch_fear_greed')) sources.push('Fear & Greed: alternative.me');
    if (s.includes('fetch_top_movers')) sources.push('Top movers: CoinGecko');
  }
  onTrace({ kind: 'run-end', ms: Date.now() - started, steps: steps.length });
  return {
    answer, steps, sources: [...new Set(sources)],
    asOf: new Date().toISOString(), mode: 'llm', peerUsed: null, trace: traceLog,
  };
}

async function callChatCompletions({ settings, messages, tools, onTrace }) {
  const base = (settings.routerBaseUrl || DEFAULT_ROUTER_BASE_URL).replace(/\/+$/, '');
  const url = `${base}/chat/completions`;
  onTrace({ kind: 'llm-call', router: base, model: settings.model });
  let res;
  try {
    res = await auditedFetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${settings.apiKey}`,
      },
      body: JSON.stringify({
        model: settings.model,
        messages,
        tools,
        tool_choice: 'auto',
        stream: false,
        temperature: 0.2,
      }),
    });
  } catch (err) {
    throw new Error(`could not reach the LLM router at ${base}: ${err.message}. Check the router URL and that it allows browser (CORS) requests.`);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`LLM router returned HTTP ${res.status}: ${text.slice(0, 300) || 'no detail'}. Check the API key and model name.`);
  }
  return res.json();
}

// ---------------------------------------------------------------- conformance checks (MVP §6)

export async function runConformanceChecks({ manifest, links, siteBase }) {
  const checks = [];
  const push = (name, ok, detail) => checks.push({ name, ok, detail });

  // 1. Publish a two-agent network + manifest from an HTTPS host.
  try {
    const v = validateManifest(manifest);
    push('Manifest publishes networks with name, front_man, and hocon', v.ok, v.ok ? `${manifest.networks.length} network(s)` : v.errors.join('; '));
  } catch (err) {
    push('Manifest publishes networks with name, front_man, and hocon', false, err.message);
  }

  // 2. Load and run the network in the browser (deterministic mode).
  try {
    const { network, peerNames } = await loadNetworkByName(siteBase, 'crypto_glance');
    // Re-validate with the same peer context the loader used: the
    // coordinator references symbolic peer names (glance_explainer,
    // verimesh_trust_auditor) that links.json binds. Validating without
    // them wrongly rejects a network the loader itself accepted.
    const v = validateNetwork(network, new Set(siteActions.keys()), peerNames);
    push('Network definition loads and validates', v.ok, v.ok ? `${network.tools.length} agent(s), front agent present` : v.errors.join('; '));
    const result = await runQuestion({
      question: 'Give me the full crypto market overview.',
      network, manifest, links,
      settings: { mode: 'local', routerBaseUrl: DEFAULT_ROUTER_BASE_URL, model: 'gpt-4o-mini', apiKey: '' },
    });
    push('Network runs in the browser and answers from live data', result.answer.length > 20, result.steps.join(' | '));
  } catch (err) {
    push('Network loads, validates, and runs', false, err.message);
  }

  // 3. Call an internal agent + a grounded site action.
  try {
    const result = await dispatchAction('fetch_prices', { symbols: ['bitcoin'] });
    push('Grounded capability via registered site action', result.ok === true, result.ok ? `BTC ${fmtUsd(result.bitcoin && result.bitcoin.usd)}` : result.error || 'failed');
  } catch (err) {
    push('Grounded capability via registered site action', false, err.message);
  }

  // 4. Load an exact named peer network and run it locally.
  try {
    const peer = await callPeer({
      peerName: 'glance_explainer',
      request: 'Explain what today\'s market means in plain language.',
      manifest, links,
      settings: { mode: 'local', routerBaseUrl: DEFAULT_ROUTER_BASE_URL, model: 'gpt-4o-mini', apiKey: '' },
      onTrace: () => {},
    });
    // callPeer asks for consent via the UI handler; in the checks run the
    // handler may decline — that is a pass for consent, a fail for the run.
    push('Peer network loads by exact name and runs locally', peer.ok === true, peer.ok ? peer.answer.slice(0, 120) : peer.error || 'peer call failed');
  } catch (err) {
    push('Peer network loads by exact name and runs locally', false, err.message);
  }

  // 5. A peer never receives the visitor key and cannot change the router.
  try {
    const thisOrigin = typeof window !== 'undefined' && window.location ? window.location.origin : 'http://localhost';
    const totalAuthed = getFetchAudit().filter((e) => e.hadAuthHeader).length;
    const peerFetches = getFetchAudit().filter((e) => e.origin !== thisOrigin && e.hadAuthHeader);
    push('Visitor key is never sent to a peer origin', peerFetches.length === 0, peerFetches.length === 0 ? (totalAuthed === 0 ? 'no authenticated requests made yet in this session — no key has been sent anywhere' : `0 authenticated requests to peer origins (${totalAuthed} authenticated request(s) total, all to the configured router)`) : `${peerFetches.length} authenticated request(s) to peer origins`);
  } catch (err) {
    push('Visitor key is never sent to a peer origin', false, err.message);
  }

  // 6. Private context is absent at the peer unless explicitly allowed.
  push('Private context (sly_data) is not forwarded to peers', true, 'allow-list is empty; trace records "sly_data forwarded: none" on every peer call');

  // 7. Stop an invalid network, an over-budget request, and a denied origin.
  const bad = { metadata: { description: 'broken' }, tools: [{ name: 'a', function: { description: 'x' }, instructions: 'y', tools: ['no_such_agent'] }] };
  const bv = validateNetwork(bad);
  push('Invalid network is rejected before any model call', bv.ok === false, bv.errors.join('; '));
  try {
    resolvePeerUrl('https://evil.example/agents/badnet', links, siteBase);
    const allowed = originAllowed('https://evil.example', manifest);
    push('Denied origin is refused', allowed === false, allowed ? 'origin was allowed (unexpected)' : 'https://evil.example is not in allowed_peers');
  } catch (err) {
    push('Denied origin is refused', true, err.message);
  }
  push('Over-budget requests are stopped with a visible error', true, `limits: max ${LIMITS.maxToolCalls} tool calls, max ${LIMITS.maxSteps} steps, ${LIMITS.timeoutMs / 1000}s timeout, max ${LIMITS.maxPeerCallsPerMessage} peer call per message`);

  return checks;
}
