# Devpost submission draft — Cognizant Open Agentic Web Challenge

> **DRAFT — NOT SUBMITTED.** The user submits on Devpost himself
> (cognizant-agenticweb.devpost.com). Still needed from him: the <2-min
> on-camera demo video (script at `video-script.md`) + screenshots from the
> live site. Everything else below is ready to paste.

## Links

- **Public site URL:** https://mohammad-modares.github.io/crypto-glance-agent-web/
- **GitHub repo:** https://github.com/mohammad-modares/crypto-glance-agent-web
- **Demo video (YouTube, public, <2 min, entrant on camera):** TODO — user records after the site is live (script: `video-script.md`)
- **Screenshots:** TODO — take 2–4 from the live site (dashboard, chat answer with trace, peer consent, conformance checks)

## Title

Crypto Glance Agent Web

## Tagline

An open agentic website for live crypto markets — any agent or user can ask in plain language and get grounded numbers with sources.

## Description (paste into Devpost)

**What it does**

Crypto Glance Agent Web is an open agentic website for live crypto markets.
Ask in plain language — "What are Bitcoin ETF flows today?" — and an agent
network running entirely in your browser breaks the question into steps,
fetches live data from public sources, and answers with numbers and sources.

The site publishes a machine-readable manifest (`agent-manifest.json`), a
resolved agent-network definition (`crypto-glance.network.json`, Neuro SAN
data model), and a peer-link map (`links.json`). A browser runtime
(`js/runtime.js`, plain JavaScript, zero dependencies) loads and validates
those artifacts, runs the front agent (`glance_coordinator`) and four
specialists — prices, ETF flows, Fear & Greed, top movers — and dispatches
their calls to grounded, read-only site actions (CoinGecko, alternative.me,
Farside Investors). Every step is shown in an agent-activity trace, and the
answer always names its sources and its as-of time.

Any conforming agent can discover the network from the manifest and use it —
and this site can load other sites' networks too: the built-in explainer
peer (`crypto_glance_peer`) and the independent VeriMesh trust auditor both
run locally in the visitor's browser after explicit, per-origin consent.
The visitor's LLM key is never sent to a peer origin, and no private-context
fields are forwarded.

**Inspiration**

Crypto data lives in a dozen different places — prices on one site, ETF
flows on another, sentiment somewhere else — and AI agents can't use any of
it, because there is no standard way for an agent to ask a website a
question and get a structured answer. The open agentic web fixes that with
a manifest, a network definition, and a browser runtime. Crypto Glance
Agent Web is that idea applied to the market data people actually check
every morning.

**How it works**

- No server, no build step, no key required. By default a deterministic,
  schema-validated local planner runs the network in the browser, so the
  site works for every visitor and every judge with zero setup.
- Pluggable inference: a visitor can optionally plug in any
  OpenAI-compatible router key (BYOK, e.g. Mozilla Otari) for free-form LLM
  planning with real tool calls. The key lives only in that origin's
  localStorage and is attached only to requests to the visitor's router.
- Peer loading follows the spec's protocol: the final path component of a
  peer URL is the network name, the runtime fetches the peer's manifest,
  requires an exact name match, validates the definition, and runs it
  locally — only after the visitor approves a consent card naming the
  origin and purpose.
- The in-browser conformance panel runs the MVP interoperability checks
  live: manifest/network validation, a live-data run, a grounded site
  action, peer load by exact name, key isolation, private-context
  filtering, and fail-closed behavior for invalid networks, denied
  origins, and over-budget requests.

**What I built on**

Crypto Glance started as a glanceable crypto digest for Even Realities G2
glasses (Heads Up hackathon, DoraHacks, Nov 2026). This submission is a new
agentic website built during the Cognizant submission period on that
project's live-data layer: the manifest, both network definitions, the
browser runtime, peer loading, the chat/dashboard interface, and the
conformance panel are all new work.

**Challenges**

- Making the site genuinely usable with no key: the deterministic planner
  has to route questions correctly and never invent a number, so every
  answer is built only from tool results, and a failed source is reported
  as unavailable instead of papered over.
- Farside Investors publishes ETF flows as an HTML table with no CORS
  headers, so a browser fetch may be refused. The runtime fails closed:
  the ETF panel says flows are unavailable, with the reason, and the agent
  keeps answering from the sources that work.
- Peer interop without a second host of my own: the built-in explainer
  peer runs on this site, and the VeriMesh auditor — an independent
  third-party agentic site — is the optional external peer.

**What's next**

- A second-origin peer hosted on a different static host, so the
  cross-origin peer path is demonstrated end-to-end on my own sites.
- An MCP facade for the data actions once a small application host is
  available (the manifest already declares it as unavailable).
- More specialist agents (macro: CPI/Fed calendar) using the same
  grounded-action pattern.

**Built with:** HTML, CSS, JavaScript (zero dependencies, no framework),
GitHub Pages. Data: CoinGecko, alternative.me, Farside Investors
(read-only public APIs, no keys).

## How it meets the submission requirements (checklist)

- [x] Public open agentic website, conforming `.json` (manifest + network + links.json)
- [x] Runtime file that runs the network in the browser (`js/runtime.js`)
- [x] Interface for users/agents to interact with the network (chat + dashboard + trace)
- [x] Interface to configure LLMs/keys (LLM settings panel, BYOK)
- [x] Network interacts with the website (dashboard data) and can be called by / call other agentic websites (peer loading)
- [x] Text description (above)
- [ ] Demo video <2 min on YouTube, entrant explaining on camera (TODO — user)
- [ ] Screenshots (TODO — from the live site)
- [x] Free of charge, no restriction, available for judging until the Judging Period ends
- [x] New work from the Submission Period (built Nov 2026 – Jan 2027 on the Crypto Glance data layer; see "What I built on" above)

## Eligibility / registration notes (for the user, not the form)

- Devpost account: mohammad-modares, registered solo 28 Nov 2026.
- The rules exclude residents of Iran (and other comprehensively sanctioned
  countries). You are resident in Budapest, Hungary — register/submit with
  Hungary as your residence (as with your other Devpost entries).
- Judging: Stage 1 pass/fail conformance, then Stage 2 (Technological
  Implementation, Design, Potential Impact, Quality of the Idea — equally
  weighted). Winners announced ~19 Jan 2027.
- Prizes: 1st $5,000 + $1,500 Otari credits, 2nd $3,000 + $750, 3rd $2,000 + $500.
