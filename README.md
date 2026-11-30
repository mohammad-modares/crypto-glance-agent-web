# Crypto Glance Agent Web

An **open agentic website** for live crypto markets — an entry for the
[Cognizant Open Agentic Web Challenge](https://cognizant-agenticweb.devpost.com)
(Devpost, submission deadline **11 January 2027, 08:00 PT / 19:30 Tehran**).

**Live site:** https://mohammad-modares.github.io/crypto-glance-agent-web/

Ask in plain language — "What are Bitcoin ETF flows today?" — and an agent
network running entirely in your browser breaks the question into steps,
fetches live data from public sources, and answers with numbers and sources.
Any conforming agent can discover and use the same network: the site
publishes a manifest, a resolved network definition, and a peer-link map,
and runs everything through a browser runtime with no server and no key.

## What it does

- **Live dashboard** — BTC/ETH prices + 24h change, Fear & Greed index,
  US spot BTC/ETH ETF net flows, top movers (24h). Auto-refreshes every
  2 minutes. If a source fails, its panel says so — numbers are never invented.
- **Ask the agent network** — the `glance_coordinator` front agent plans the
  question and delegates to four specialists (`price_agent`, `etf_agent`,
  `sentiment_agent`, `movers_agent`), each calling a grounded, read-only
  site action. Every step is shown in the agent-activity trace.
- **Peer networks** — load another agentic website's network by URL (or the
  built-in `crypto_glance_peer` explainer, or the independent VeriMesh trust
  auditor) and run it locally in your browser, only after you approve a
  consent card naming the origin and purpose. Your LLM key is never sent to
  a peer origin, and no private-context fields are forwarded.
- **Pluggable inference** — works fully with **no key**: a deterministic,
  schema-validated local planner runs the network in the browser. Optionally
  plug in any OpenAI-compatible router key (BYOK, e.g. Mozilla Otari) in the
  LLM settings panel for free-form LLM planning. The key lives only in this
  origin's `localStorage` and is attached only to requests to your router.
- **Conformance checks** — the MVP interoperability checks (§6 of the spec)
  run live in the browser: manifest/network validation, live-data run,
  grounded site action, peer load by exact name, key isolation,
  private-context filtering, invalid-network / denied-origin / over-budget
  fail-closed behavior.

## AI market brief — hybrid inference (BuildHybridAI 2026)

One tap turns the live dashboard into a short plain-English market brief.
It uses **Firebase AI Logic hybrid inference** (`InferenceMode.PREFER_ON_DEVICE`):

- **On-device first** — when the visitor's Chrome (desktop, v139+) has the
  Gemini Nano model, the brief is generated on the device. Nothing is sent
  to the cloud on this path, it works offline, and it costs nothing.
- **Cloud fallback** — when no on-device model is available, the same call
  falls back to `gemini-3.5-flash-lite` in the cloud through the Gemini
  Developer API (free tier).
- **Proof, not a claim** — every brief shows a badge with the SDK's own
  `response.inferenceSource` value (`On-device · Gemini Nano` or
  `Cloud · Gemini`) plus latency. The SDK reports the lowercase strings
  `'on_device'` / `'in_cloud'` (not the enum keys); the app maps both
  spellings, and if the SDK ever reports no source the badge falls back
  to the route the code itself took (on-device model prepared or not) —
  it never shows "Unknown source" for a brief that ran. The brief only
  ever uses the facts the dashboard actually fetched; a failed source is
  reported as unavailable, never guessed.
- **Firebase App Check is enforced** (as the AI Logic setup requires). This
  demo build uses the App Check **debug provider** — debug tokens are
  accepted for hackathon submissions.

Implementation: `js/hybrid-router.js` (pure prompt/routing helpers, unit
tested in Node), `js/hybrid-ai.js` (lazy Firebase SDK loading, model
creation, `initializeDeviceModel()` on the button click, `generateContent()`),
`js/firebase-config.js` (project config — filled in from the Firebase console, see below).
The Firebase JS SDK v13.4.0 is loaded from the Google CDN via an import map
in `index.html`; the site still has no build step. All AI inference in this
app goes through Firebase AI Logic — the raw Chrome Prompt API is never
called for inference.

### Connecting a Firebase project (required for the brief)

1. In the [Firebase console](https://console.firebase.google.com), create a
   project (no Google Analytics needed), then go to **AI Services → AI
   Logic → Get started** and choose the **Gemini Developer API** backend.
2. Register a **Web app** in Project settings and copy its config into
   `js/firebase-config.js` (the six fields; no secrets are involved).
3. The AI Logic setup enforces App Check. For this demo build the debug
   provider is used: open the site, open the browser console, copy the
   `AppCheck debug token` it prints, and register it in the console under
   **Security → App Check → Apps → Manage debug tokens**.
4. Deploy (GitHub Pages) and generate a brief once to confirm the badge
   shows the path that ran.

Until step 2 is done, the brief panel shows "not configured" and its button
stays disabled — the rest of the site works normally.

## Spec conformance

Built against the **Minimum Viable Specification for a Worldwide Agentic Web,
MVP Profile 0.2 (6 November 2026)** — the version published at the start of
the Devpost Submission Period — and compatible with MVP Profile 0.3
(18 November 2026). The public artifacts use the same field names in both.

| Artifact | Location | Contents |
| --- | --- | --- |
| Agent manifest | `agent-manifest.json` | networks (`name`, `front_man`, `hocon`), `llm_router`, `allowed_peers`, `peer_policy`, linking, actions |
| Network definition | `crypto-glance.network.json` | resolved Neuro SAN model: `metadata` + `tools[]` (`name`, `function` + JSON Schema, `instructions`, `tools[]`) |
| Peer network | `crypto-glance-peer.network.json` | `glance_explainer` — explains the market in plain language |
| Peer-link map | `links.json` | symbolic peer names → concrete peer-network URLs |
| Discovery metadata | `.well-known/nsdeploy.json` | `nsdeploy-link/v1` exports |
| Browser runtime | `js/runtime.js` | validation, planning, dispatch, consent, limits, peer loading, BYOK LLM client |
| Data layer | `js/data.js` | CoinGecko, alternative.me, Farside Investors (read-only, no keys) |
| Interface | `index.html` + `js/app.js` | dashboard, chat, trace, peers, LLM settings, conformance, artifact viewer |

The runtime is an **original implementation** written for this project
(plain JavaScript, zero dependencies, no build step). It loads the published
JSON artifacts; it does not copy or execute any other project's runtime.

## Run it locally

```sh
# any static server works; the site is pure HTML/CSS/JS
python3 -m http.server 8000
# open http://127.0.0.1:8000
```

Or open `index.html` directly — but `fetch()` of the JSON artifacts needs
HTTP, so use a local server.

## Try it

- "What is the price of Bitcoin and Ethereum right now?"
- "What are Bitcoin ETF flows today?"
- "What is the Fear and Greed index?"
- "Who are the top movers in the last 24 hours?"
- "Give me the full crypto market overview."
- "Explain what today's market means in plain language." (delegates to the
  explainer peer after your consent)

## Data sources (read-only, no keys)

| Data | Source |
| --- | --- |
| BTC/ETH prices, top movers | CoinGecko public API |
| Fear & Greed | alternative.me public API |
| US spot BTC/ETH ETF flows | Farside Investors (farside.co.uk) |

Farside publishes an HTML table and does not send CORS headers, so a
browser fetch may be refused depending on the visitor's browser — in that
case the ETF panel and the agent say flows are unavailable, with the reason,
and keep answering from the sources that work. This is deliberate
fail-closed behavior, not a bug.

## Project history

Crypto Glance started as a glanceable crypto digest for Even Realities G2
glasses (Heads Up hackathon, DoraHacks, Nov 2026 —
[github.com/mohammad-modares/crypto-glance](https://github.com/mohammad-modares/crypto-glance)).
This project is a **new agentic website** built on its live-data layer: the
manifest, network definitions, browser runtime, peer loading, and interface
are all new work from the Cognizant submission period (Nov 2026 – Jan 2027).

## Known limits (honest)

- **Deterministic planner by default.** Without a BYOK key the coordinator
  plans by intent matching, not by LLM reasoning. The network definitions
  still declare instructions and schemas per the spec, and the runtime uses
  a real OpenAI-compatible LLM with tool calls whenever a key is configured.
- **ETF flows depend on Farside in the browser.** See "Data sources" above.
- **Peer interop demo.** The built-in explainer peer runs on this site; the
  VeriMesh auditor is an independent third-party agentic site used as an
  optional external peer — if it changes or goes down, the runtime fails
  closed with a clear error.
- **No server, no background tasks.** Execution is tab-scoped, per the spec.
- **AI brief needs a Firebase project.** Until the config in
  `js/firebase-config.js` is filled in, the brief panel is disabled (see
  "AI market brief" above). On-device inference needs Chrome desktop v139+
  with the Gemini Nano model; the cloud fallback needs the App Check debug
  token registered in the Firebase console.

## License

MIT — see `LICENSE`. Built by Mohammad Modares (Budapest, Hungary).
