/**
 * Crypto Glance Agent Web — UI wiring.
 *
 * Loads the published manifest + network, renders the live dashboard,
 * runs visitor questions through the browser runtime, wires the peer
 * loader (with the consent dialog), the LLM settings panel, the
 * conformance checks, and the artifact viewer.
 */
import { refreshAll, fmtPrice, fmtChange, fmtFlow, fmtTime } from './data.js';
import { buildBriefFacts, describeInferenceSource, normalizeInferenceSource } from './hybrid-router.js';
import { generateBrief, getBriefSetupStatus, HybridError } from './hybrid-ai.js';
import {
  loadManifest,
  loadNetworkByName,
  validateNetwork,
  runQuestion,
  callPeer,
  runConformanceChecks,
  setConsentHandler,
  loadSettings,
  saveSettings,
  deleteSettings,
  DEFAULT_ROUTER_BASE_URL,
  traceLog,
} from './runtime.js';

const $ = (id) => document.getElementById(id);

const SITE_BASE = new URL('./', window.location.href).href;
let manifest = null;
let network = null;
let links = null;
let settings = loadSettings();
let running = false;
let lastData = null;
let briefRunning = false;

// ---------------------------------------------------------------- helpers

function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function mdLite(text) {
  return esc(text)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\n/g, '<br>');
}

function addTrace(kind, html, isError = false) {
  const li = document.createElement('li');
  if (isError) li.classList.add('error');
  li.innerHTML = `<b>${esc(kind)}</b> — ${html}`;
  $('trace-list').appendChild(li);
}

function renderTraceFromLog() {
  const list = $('trace-list');
  list.innerHTML = '';
  for (const e of traceLog.slice(-40)) {
    const label = e.kind || 'event';
    const detail = e.agent ? `${esc(e.agent)} → ${esc(e.action || '')}`
      : e.action ? `${esc(e.action)} (${esc(e.effect || '')})`
      : e.origin ? `${esc(e.origin)} — ${esc(e.decision || '')}`
      : e.error ? esc(e.error)
      : e.question ? esc(e.question)
      : e.steps ? esc(Array.isArray(e.steps) ? e.steps.join(' | ') : e.steps)
      : e.peer ? `${esc(e.peer)} — ${esc(e.error || e.front || '')}`
      : '';
    addTrace(label, detail || esc(JSON.stringify(e).slice(0, 200)), e.kind === 'peer-error');
  }
}

// ---------------------------------------------------------------- dashboard

async function refreshDashboard() {
  $('data-pill').textContent = 'Data: refreshing…';
  const data = await refreshAll();
  lastData = data;
  const { prices, fearGreed, etfFlows, movers } = data;

  if (prices.ok && prices.bitcoin) {
    $('btc-price').textContent = fmtPrice(prices.bitcoin.usd);
    const el = $('btc-change');
    el.textContent = fmtChange(prices.bitcoin.usd_24h_change);
    el.className = 'sub ' + (prices.bitcoin.usd_24h_change >= 0 ? 'up' : 'down');
  } else {
    $('btc-price').textContent = '--';
    $('btc-change').innerHTML = `<span class="error">Unavailable — ${esc(prices.error || 'source failed')}</span>`;
  }
  if (prices.ok && prices.ethereum) {
    $('eth-price').textContent = fmtPrice(prices.ethereum.usd);
    const el = $('eth-change');
    el.textContent = fmtChange(prices.ethereum.usd_24h_change);
    el.className = 'sub ' + (prices.ethereum.usd_24h_change >= 0 ? 'up' : 'down');
  } else {
    $('eth-price').textContent = '--';
    $('eth-change').innerHTML = `<span class="error">Unavailable — ${esc(prices.error || 'source failed')}</span>`;
  }

  if (fearGreed.ok) {
    $('fng-value').textContent = `${fearGreed.value} / 100`;
    $('fng-label').textContent = fearGreed.label || '';
  } else {
    $('fng-value').textContent = '--';
    $('fng-label').innerHTML = `<span class="error">Unavailable — ${esc(fearGreed.error || 'source failed')}</span>`;
  }

  if (etfFlows.ok) {
    const parts = [];
    if (etfFlows.btc) parts.push(`BTC ${fmtFlow(etfFlows.btc.totalUsdM)}`);
    if (etfFlows.eth) parts.push(`ETH ${fmtFlow(etfFlows.eth.totalUsdM)}`);
    $('etf-flow').textContent = parts.join('  ·  ') || '--';
    const date = (etfFlows.btc && etfFlows.btc.date) || (etfFlows.eth && etfFlows.eth.date);
    $('etf-date').textContent = date ? `Latest trading day: ${date}` : '';
  } else {
    $('etf-flow').textContent = '--';
    $('etf-date').innerHTML = `<span class="error">Unavailable — ${esc(etfFlows.error || 'source failed')}</span>`;
  }

  const list = $('movers-list');
  list.innerHTML = '';
  if (movers.ok && movers.movers.length > 0) {
    for (const m of movers.movers) {
      const li = document.createElement('li');
      li.innerHTML = `<strong>${esc(m.symbol)}</strong> — <span class="${m.change24h >= 0 ? 'up' : 'down'}">${esc(fmtChange(m.change24h))}</span>`;
      list.appendChild(li);
    }
  } else {
    const li = document.createElement('li');
    li.innerHTML = `<span class="error">Unavailable — ${esc(movers.error || 'no rows returned')}</span>`;
    list.appendChild(li);
  }

  $('updated-at').textContent = `Updated ${fmtTime(data.updatedAt)}`;
  const failed = [prices, fearGreed, etfFlows, movers].filter((r) => !r.ok).length;
  $('data-pill').textContent = failed === 0 ? 'Data: all 4 sources live' : `Data: ${4 - failed}/4 sources live`;
}

// ---------------------------------------------------------------- AI market brief (hybrid inference)

function setBriefStatus() {
  const status = getBriefSetupStatus();
  $('brief-status').textContent = status.text;
  $('brief-source-pill').textContent = status.configured
    ? 'Hybrid AI: ready'
    : 'Hybrid AI: not configured';
  $('brief-btn').disabled = !status.configured;
}

async function generateMarketBrief() {
  if (briefRunning) return;
  briefRunning = true;
  const btn = $('brief-btn');
  btn.disabled = true;
  const progress = $('brief-progress');
  const output = $('brief-output');
  const meta = $('brief-meta');
  const errorBox = $('brief-error');
  output.hidden = true;
  meta.hidden = true;
  errorBox.hidden = true;
  progress.hidden = false;
  progress.textContent = 'Preparing the on-device model…';
  $('brief-status').textContent = 'Generating the brief…';
  try {
    // Fresh data first, so the brief is built from the numbers on screen.
    await refreshDashboard();
    const facts = buildBriefFacts(lastData);
    const result = await generateBrief(facts, {
      onDownloadProgress: (fraction) => {
        progress.textContent = `Downloading the on-device model: ${Math.round(fraction * 100)}%`;
      },
    });
    progress.hidden = true;
    output.hidden = false;
    output.textContent = result.text;
    const label = describeInferenceSource(result.inferenceSource, result.routeHint);
    $('brief-source-pill').textContent = `Ran: ${label}`;
    const source = normalizeInferenceSource(result.inferenceSource) || normalizeInferenceSource(result.routeHint);
    $('brief-source-pill').classList.toggle('badge-on-device', source === 'on_device');
    $('brief-source-pill').classList.toggle('badge-cloud', source === 'in_cloud');
    meta.hidden = false;
    meta.textContent = `Generated in ${(result.latencyMs / 1000).toFixed(1)}s · ${label} · Facts as of ${new Date(facts.asOf).toLocaleString('en-GB')} — only the sources the dashboard fetched.`;
    $('brief-status').textContent = 'Brief ready.';
  } catch (err) {
    progress.hidden = true;
    errorBox.hidden = false;
    const code = err instanceof HybridError ? err.code : 'ERROR';
    errorBox.textContent = `Could not generate the brief (${code}): ${err.message}`;
    $('brief-status').textContent = 'Brief failed — see the message below.';
    console.error('[crypto-glance-agent-web] brief failed:', err);
  } finally {
    briefRunning = false;
    btn.disabled = !getBriefSetupStatus().configured;
  }
}

// ---------------------------------------------------------------- consent dialog

function wireConsent() {
  setConsentHandler(({ origin, purpose, requestPreview }) => {
    $('consent-origin').textContent = origin;
    $('consent-purpose').textContent = purpose;
    const dialog = $('consent-dialog');
    dialog.showModal();
    return new Promise((resolve) => {
      const close = (approved) => {
        dialog.removeEventListener('close', onClose);
        resolve(approved);
      };
      const onClose = () => close(dialog.returnValue === 'approve');
      dialog.addEventListener('close', onClose);
    });
  });
}

// ---------------------------------------------------------------- chat

async function askQuestion(question) {
  if (running) return;
  if (!network) {
    $('answer').hidden = false;
    $('answer').textContent = 'The agent network has not loaded yet. Check that agent-manifest.json and crypto-glance.network.json are reachable, then reload the page.';
    return;
  }
  running = true;
  $('ask-btn').disabled = true;
  $('trace-list').innerHTML = '';
  $('answer').hidden = false;
  $('answer').textContent = 'The coordinator is planning…';
  $('answer-sources').hidden = true;
  try {
    const result = await runQuestion({
      question,
      network,
      manifest,
      links,
      settings,
      onTrace: () => renderTraceFromLog(),
    });
    renderTraceFromLog();
    $('answer').innerHTML = mdLite(result.answer);
    const src = $('answer-sources');
    src.hidden = false;
    src.textContent = `Sources: ${result.sources.join(' · ')} — answered in ${result.mode === 'llm' ? 'LLM' : 'local planner'} mode. Steps: ${result.steps.join(' | ')}`;
  } catch (err) {
    $('answer').textContent = `The network could not answer: ${err.message}`;
    addTrace('error', esc(err.message), true);
  } finally {
    running = false;
    $('ask-btn').disabled = false;
  }
}

// ---------------------------------------------------------------- peers

async function loadPeerByName(peerName, request) {
  const box = $('peer-result');
  box.hidden = false;
  box.textContent = `Loading peer network "${peerName}"… (you will be asked to approve the contact)`;
  try {
    const result = await callPeer({ peerName, request, manifest, links, settings, onTrace: () => renderTraceFromLog() });
    renderTraceFromLog();
    if (result.ok) {
      box.innerHTML = `<strong>Peer answer (${esc(result.peerOrigin)}):</strong><br>${mdLite(result.answer)}`;
    } else {
      box.textContent = `Peer call did not return an answer: ${result.error}`;
    }
  } catch (err) {
    box.textContent = `Peer call failed: ${err.message}`;
    addTrace('error', esc(err.message), true);
  }
}

async function loadPeerByUrl(url) {
  const box = $('peer-result');
  box.hidden = false;
  box.textContent = `Loading peer network at ${url}…`;
  try {
    const parsed = new URL(url);
    const parts = parsed.pathname.split('/').filter(Boolean);
    const networkName = parts[parts.length - 1];
    const siteBase = `${parsed.origin}/${parts.slice(0, -1).join('/')}${parts.length > 1 ? '/' : ''}`;
    const loaded = await loadNetworkByName(siteBase, networkName);
    // Re-validate with the same peer context the loader used: a peer
    // network may itself reference symbolic peers bound in its own
    // links.json, and validating without them would wrongly reject it.
    const v = validateNetwork(loaded.network, undefined, loaded.peerNames);
    if (!v.ok) throw new Error(`peer network failed validation: ${v.errors.join('; ')}`);
    box.textContent = `Peer network "${networkName}" loaded from ${parsed.origin}. Ask it a question via the chat (e.g. "Explain what today's market means") or use the named peer buttons.`;
  } catch (err) {
    box.textContent = `Could not load that peer network: ${err.message}`;
  }
}

// ---------------------------------------------------------------- settings

function applySettingsToForm() {
  $('mode-select').value = settings.mode;
  $('router-url').value = settings.routerBaseUrl || DEFAULT_ROUTER_BASE_URL;
  $('model-input').value = settings.model || 'gpt-4o-mini';
  $('api-key').value = settings.apiKey || '';
  $('settings-status').textContent = settings.apiKey
    ? 'A key is saved in this browser (this origin only). It is sent only to your configured router, never to peer sites.'
    : 'No key saved. The local planner is active.';
  $('mode-pill').textContent = settings.mode === 'llm' && settings.apiKey
    ? 'Mode: LLM (BYOK)'
    : 'Mode: local planner (no key needed)';
}

// ---------------------------------------------------------------- conformance

async function runChecks() {
  const btn = $('checks-btn');
  btn.disabled = true;
  const list = $('checks-list');
  list.innerHTML = '<li>Running…</li>';
  try {
    const checks = await runConformanceChecks({ manifest, links, siteBase: SITE_BASE });
    list.innerHTML = '';
    for (const c of checks) {
      const li = document.createElement('li');
      li.className = c.ok ? 'pass' : 'fail';
      li.innerHTML = `${c.ok ? '✓' : '✗'} ${esc(c.name)}<span class="detail">${esc(c.detail || '')}</span>`;
      list.appendChild(li);
    }
    renderTraceFromLog();
  } catch (err) {
    list.innerHTML = `<li class="fail">✗ Checks failed to run: ${esc(err.message)}</li>`;
  } finally {
    btn.disabled = false;
  }
}

// ---------------------------------------------------------------- artifacts viewer

async function showArtifact(name) {
  const view = $('artifact-view');
  view.textContent = 'Loading…';
  try {
    const res = await fetch(`./${name}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    view.textContent = JSON.stringify(json, null, 2);
  } catch (err) {
    view.textContent = `Could not load ${name}: ${err.message}`;
  }
}

// ---------------------------------------------------------------- boot

async function boot() {
  wireConsent();
  applySettingsToForm();

  try {
    const loaded = await loadManifest(SITE_BASE);
    manifest = loaded.manifest;
    const net = await loadNetworkByName(SITE_BASE, 'crypto_glance');
    network = net.network;
    const linksRes = await fetch('./links.json');
    links = linksRes.ok ? await linksRes.json() : { version: 1, networks: {} };
    $('spec-pill').textContent = `Spec: ${manifest.spec_profile || 'worldwide-agentic-web-mvp/0.2'}`;
  } catch (err) {
    $('data-pill').textContent = 'Manifest/network failed to load — see console';
    console.error('[crypto-glance-agent-web] boot failed:', err);
  }

  await refreshDashboard();
  setInterval(() => { void refreshDashboard(); }, 120000);
  setBriefStatus();

  $('refresh-btn').addEventListener('click', () => { void refreshDashboard(); });
  $('brief-btn').addEventListener('click', () => { void generateMarketBrief(); });
  $('ask-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const q = $('ask-input').value.trim();
    if (q) void askQuestion(q);
  });
  $('example-chips').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-q]');
    if (!btn) return;
    $('ask-input').value = btn.dataset.q;
    void askQuestion(btn.dataset.q);
  });
  $('peer-load-btn').addEventListener('click', () => {
    const url = $('peer-url').value.trim();
    if (url) void loadPeerByUrl(url);
  });
  $('peer-explainer-btn').addEventListener('click', () => {
    void loadPeerByName('glance_explainer', "Explain what today's market means in plain language.");
  });
  $('peer-verimesh-btn').addEventListener('click', () => {
    void loadPeerByName('verimesh_trust_auditor', 'Audit this open agentic website against the MVP spec.');
  });
  $('settings-form').addEventListener('submit', (e) => {
    e.preventDefault();
    settings = {
      mode: $('mode-select').value,
      routerBaseUrl: $('router-url').value.trim() || DEFAULT_ROUTER_BASE_URL,
      model: $('model-input').value.trim() || 'gpt-4o-mini',
      apiKey: $('api-key').value.trim(),
    };
    saveSettings(settings);
    applySettingsToForm();
    $('settings-status').textContent = settings.mode === 'llm' && !settings.apiKey
      ? 'LLM mode selected but no key saved — the runtime will fail closed with a clear setup error. Save a key or switch back to the local planner.'
      : $('settings-status').textContent;
  });
  $('delete-settings-btn').addEventListener('click', () => {
    deleteSettings();
    settings = loadSettings();
    applySettingsToForm();
  });
  $('checks-btn').addEventListener('click', () => { void runChecks(); });
  document.querySelectorAll('.tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      void showArtifact(tab.dataset.artifact);
    });
  });
  await showArtifact('agent-manifest.json');
}

document.addEventListener('DOMContentLoaded', () => { void boot(); });
