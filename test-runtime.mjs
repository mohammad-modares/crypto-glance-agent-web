// Node verification for js/runtime.js — no build step, no dependencies.
// Serves this repo over local HTTP (http://127.0.0.1:8000, an origin the
// manifest lists in allowed_peers) and runs:
//   (a) the real in-browser conformance checks (runConformanceChecks) with
//       consent auto-approved — in the browser the visitor approves the
//       peer-contact consent card instead;
//   (b) focused unit checks on the pure validators / planner / peer resolver.
// Usage: node test-runtime.mjs   (exit code 0 = every check passed)
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  validateManifest,
  validateNetwork,
  validateArgs,
  planQuestion,
  resolvePeerUrl,
  loadNetworkByName,
  runConformanceChecks,
  setConsentHandler,
} from './js/runtime.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = 8000;
const BASE = `http://127.0.0.1:${PORT}/`;

const MIME = { '.json': 'application/json', '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.svg': 'image/svg+xml' };

function serve() {
  return new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      try {
        const urlPath = decodeURIComponent(new URL(req.url, BASE).pathname);
        const file = path.join(ROOT, urlPath === '/' ? 'index.html' : urlPath);
        if (!file.startsWith(ROOT)) throw new Error('outside root');
        const data = await readFile(file);
        res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
        res.end(data);
      } catch {
        res.writeHead(404);
        res.end('not found');
      }
    });
    server.listen(PORT, '127.0.0.1', () => resolve(server));
  });
}

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

const manifest = JSON.parse(await readFile(path.join(ROOT, 'agent-manifest.json'), 'utf8'));
const network = JSON.parse(await readFile(path.join(ROOT, 'crypto-glance.network.json'), 'utf8'));
const peerNetwork = JSON.parse(await readFile(path.join(ROOT, 'crypto-glance-peer.network.json'), 'utf8'));
const links = JSON.parse(await readFile(path.join(ROOT, 'links.json'), 'utf8'));
const peerNames = new Set(Object.keys((links.networks && links.networks.crypto_glance) || {}));

// --- manifest ---
check('manifest validates', validateManifest(manifest).ok);
check('manifest rejects empty networks', !validateManifest({ networks: [] }).ok);

// --- network validation: the peer-reference rules ---
const withPeers = validateNetwork(network, undefined, peerNames);
check('network validates with links.json peer names', withPeers.ok, withPeers.errors.join('; '));
const withoutPeers = validateNetwork(network);
check(
  'network WITHOUT peer names is still rejected (validator not weakened)',
  !withoutPeers.ok
    && withoutPeers.errors.some((e) => e.includes('glance_explainer'))
    && withoutPeers.errors.some((e) => e.includes('verimesh_trust_auditor')),
  withoutPeers.errors.join('; '),
);
check('peer network validates (site actions only)', validateNetwork(peerNetwork).ok);
const bad = { metadata: { description: 'broken' }, tools: [{ name: 'a', function: { description: 'x' }, instructions: 'y', tools: ['no_such_agent'] }] };
check('invalid network (unknown agent) is rejected', !validateNetwork(bad).ok);

// --- load path over local HTTP ---
const server = await serve();
try {
  const loaded = await loadNetworkByName(BASE, 'crypto_glance');
  check('loadNetworkByName loads + validates over HTTP', !!loaded.network);
  check(
    'loadNetworkByName returns the links.json peer names',
    loaded.peerNames && loaded.peerNames.has('glance_explainer') && loaded.peerNames.has('verimesh_trust_auditor'),
    [...(loaded.peerNames || [])].join(', '),
  );
  check(
    'loaded network re-validates with its own peer names (conformance check #2 logic)',
    validateNetwork(loaded.network, undefined, loaded.peerNames).ok,
  );

  // --- args validation ---
  const schema = { type: 'object', required: ['symbols'], properties: { symbols: { type: 'array', items: { type: 'string', enum: ['bitcoin', 'ethereum'] } } } };
  check('validateArgs rejects missing required field', !validateArgs(schema, {}).ok);
  check('validateArgs rejects enum violation', !validateArgs(schema, { symbols: ['dogecoin'] }).ok);
  check('validateArgs accepts valid args', validateArgs(schema, { symbols: ['bitcoin'] }).ok);

  // --- deterministic planner ---
  check('planner routes price question to price_agent', planQuestion('What is the price of Bitcoin?').steps.some((s) => s.agent === 'price_agent'));
  check('planner routes explanation to the glance_explainer peer', planQuestion("Explain what today's market means in plain language.").peers.includes('glance_explainer'));
  check('planner runs all four specialists for an overview', planQuestion('Give me the full crypto market overview.').steps.length === 4);

  // --- peer resolution ---
  check(
    'resolvePeerUrl maps glance_explainer to the live peer URL',
    resolvePeerUrl('glance_explainer', links, BASE).peerUrl === 'https://mohammad-modares.github.io/crypto-glance-agent-web/crypto_glance_peer',
  );
  let threw = false;
  try { resolvePeerUrl('no_such_peer', links, BASE); } catch { threw = true; }
  check('resolvePeerUrl throws for an unknown peer', threw);

  // --- full conformance run (live data via Node fetch; consent auto-approved) ---
  setConsentHandler(() => Promise.resolve(true));
  const checks = await runConformanceChecks({ manifest, links, siteBase: BASE });
  const failed = checks.filter((c) => !c.ok);
  for (const c of checks) check(`conformance: ${c.name}`, c.ok, c.detail);
  check('conformance total is 10 checks', checks.length === 10, `${checks.length} checks`);
  if (failed.length > 0) console.log('FAILED CHECKS:', failed.map((c) => `${c.name}: ${c.detail}`).join(' | '));
} finally {
  server.close();
}

const failedCount = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failedCount}/${results.length} checks passed`);
process.exit(failedCount === 0 ? 0 : 1);
