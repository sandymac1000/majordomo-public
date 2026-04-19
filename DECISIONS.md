# Majordomo — Design Decisions

A record of the key architectural choices made during development, and the reasoning behind them. Written for anyone wanting to fork, extend, or understand why things are the way they are.

---

## Telegram as primary interface (revised April 2026)

**Decision:** Telegram Bot API as primary mobile interface. WhatsApp via Twilio retained as secondary.

**Original decision (superseded):** WhatsApp via Twilio. Rejected Telegram because "the primary user lives in WhatsApp". That assumption proved wrong in practice — Majordomo gave the author a reason to use Telegram, and Telegram's Bot API is significantly more capable (native photo capture, voice notes with file IDs, URL detection, no Twilio dependency, no sandbox limitations).

**Why Telegram won:**
- Bot API is free, stable, no sandbox limitations
- Handles text, voice, photo, documents natively — the full capture surface
- Webhook setup is trivial (single `setWebhook` call)
- File download via `getFile` API — voice and photo capture built in one afternoon
- No rate limits for personal use

**Trade-off:** Users who exclusively use WhatsApp need Twilio configured. Both channels are supported in parallel — the architecture is channel-agnostic via `{ channel: 'telegram' | 'whatsapp' | 'web' | 'terminal' }`.

**Lesson:** Don't assume the interface. Let the capability drive the choice.

---

## Mac Mini as server, not cloud

**Decision:** Self-hosted on a Mac Mini M-series, not a VPS or cloud function.

**Why:** The Mac Mini is always on, silent, and low-power (~7W idle). It has direct access to local files (Obsidian vault), doesn't require API keys for local storage, and costs nothing to run. For a personal AI stack, it's the correct primitive.

**Trade-off:** Single point of failure. No geographic redundancy. Requires launchd for auto-start and Cloudflare tunnels for external access.

**Alternative considered:** Railway, Render, or Fly.io. Rejected because they add latency, cost, and complexity for a system that has no reason to be distributed.

---

## Tailscale for server access, Cloudflare for Obsidian only (revised April 2026)

**Decision:** Tailscale as the permanent tunnel for the main server (webhook + web console). Cloudflare retained for Obsidian REST API only.

**Original decision (superseded):** Cloudflare `cloudflared` for all tunnelling. Ephemeral URLs handled programmatically via `start.sh` auto-update.

**Why Tailscale:**
- Permanent, stable hostname (`*.tail*.ts.net`) — webhook URL never changes, no auto-update script needed
- Zero-config HTTPS via `tailscale cert` — proper TLS with a valid cert, not self-signed
- Remote console access: any device on the Tailnet hits `https://machine:3443` — no VPN setup, no port forwarding
- KeepAlive + launchd + Tailscale = server is always reachable from anywhere you have a device

**Trade-off:** Requires Tailscale installed on devices that need remote access. Not publicly accessible (by design). Cloudflare Funnel or a VPS would be needed for public exposure — not wanted for a personal system.

**Obsidian exception:** Obsidian REST API stays on Cloudflare ephemeral tunnel. Obsidian tunnel URL changes on restart, but the only consumer is the server itself — it reads `OBSIDIAN_URL` from `.env`, which is set locally. No external consumers.

---

## SQLite over PostgreSQL

**Decision:** SQLite via `better-sqlite3`, not PostgreSQL or a managed database.

**Why:** Single user, single machine, low write volume. SQLite is zero-infrastructure, zero-latency (no network hop), and the entire database is a single file that can be backed up with `cp`. The synchronous API of `better-sqlite3` simplifies the code considerably.

**Trade-off:** No concurrent writes from multiple processes. Not suitable for multi-user or multi-machine deployments. For those cases, migrate to PostgreSQL + pgvector.

---

## Obsidian as the knowledge store

**Decision:** Obsidian vault via Local REST API plugin, not a vector database.

**Why:** The vault already exists and contains years of notes. Obsidian's graph view, backlinks, and Dataview queries are genuinely useful for reviewing what Majordomo has written. Markdown files are portable and not locked to any vendor.

**Trade-off:** The Obsidian REST API is a community plugin — not officially supported. Search is keyword-based, not semantic. A future improvement is to index vault notes into a pgvector store for semantic search while keeping Obsidian as the human-readable layer.

---

## Tiered model routing via soul files (April 2026)

**Decision:** Each agent has its own model specified in its soul file frontmatter (`model:`, `max_tokens:`). No global model setting.

**Why:** Different tasks have genuinely different complexity requirements. Routing by task rather than by "start with best, optimise later" saves meaningful cost in production.

**Current routing:**
| Agent | Model | Rationale |
|-------|-------|-----------|
| MD (Concierge) | Sonnet | Intent classification, routing decisions |
| Hubermann | Sonnet | Evidence synthesis, health data — Sonnet sufficient |
| Freud | Opus | Requires full reasoning depth for psychological framing |
| Linda | Sonnet | Calendar, email, briefing — execution not deep reasoning |
| Sean | Opus | Deep document analysis, VC judgment — Opus justified |
| Media | Haiku | High-volume, low-complexity extraction |
| Photo capture | Haiku | Structured JSON from image — not a reasoning task |
| URL extraction | Haiku | Same |
| Voice | Groq Whisper | Audio-specific, not Claude |

**Rule:** Use Haiku for extraction (structured output from raw content). Use Sonnet for synthesis and execution. Use Opus only when the task requires genuine reasoning depth that Sonnet demonstrably fails at.

---

## dotenvx over dotenv

**Decision:** `dotenvx` for environment variable management.

**Why:** Supports encrypted `.env` files, multiple environment files, and better error messages. The encryption feature allows the `.env` to be committed to a private repo without exposing secrets.

**Trade-off:** The `dotenvx` tip messages in logs are mildly noisy. Suppressed with `{ quiet: true }` when needed.

---

## ESM over CommonJS

**Decision:** Native ES modules throughout (`type: "module"` in package.json).

**Why:** Node.js v22 has first-class ESM support. `import`/`export` syntax is cleaner than `require`. Avoids the `.cjs`/`.mjs` extension confusion.

**Trade-off:** Dynamic `import()` required for some conditional loading patterns. The `__dirname` equivalent requires `fileURLToPath(import.meta.url)` boilerplate — present in every file that needs it.

---

## Token refresh via cron, not event-driven

**Decision:** Refresh OAuth tokens on a 30-minute cron, not on-demand before each API call.

**Why:** Simpler. No need to handle refresh logic in every agent. Tokens are always fresh when needed. The 30-minute interval is conservative — all access tokens have at least 1 hour TTL.

**Trade-off:** If the cron fails silently (macOS cron requires Full Disk Access), tokens will eventually expire and agents will fail. Mitigated by the status board showing token TTLs and alerting when < 5 minutes remain.

---

## launchd over pm2

**Decision:** macOS launchd for process management, not pm2 or Docker.

**Why:** launchd is the native macOS init system. Zero additional dependencies. Survives reboots, handles crashes, integrates with system logging. pm2 is excellent but adds a Node.js-specific layer that's unnecessary when the host OS already has a process supervisor.

**Trade-off:** launchd plist syntax is verbose XML. Debugging requires `launchctl` commands rather than `pm2 logs`. For macOS-specific deployments, launchd is the correct primitive.

---

## Policy in JSON, not code

**Decision:** Agent routing rules, token budgets, and tool grants live in `config/user.json`, not hardcoded in `server.js`.

**Why:** Policy should be editable without a code deploy. The Policy tab in the web console allows live editing. This is the foundation for the Managed Agents pattern — Concierge as a policy-enforcing layer above stateless agents.

**Future direction:** The policy model will evolve toward a full Managed Agent loop where Concierge can spawn, supervise, and terminate agent tasks, inspect intermediate results, and enforce budget constraints in real time.

---

## Three-tier model routing: local → Grok → Claude

**Decision:** Route agent tasks across three model tiers based on task type, not just capability. Local (Ollama) for mechanical tasks, Grok (xAI) for real-time signal and deep reasoning, Claude (Anthropic) for judgment and synthesis.

**The tiers:**

| Tier | Role | Cost | Latency | Examples |
|------|------|------|---------|---------|
| **Local (Ollama)** | Read, sort, format, first drafts | Free | ~500ms | Calendar summaries, task parsing, email structure, RSS pre-filtering |
| **Grok (xAI)** | Real-time web+X signal, chain-of-thought research | $0.002–$2/call | 3–8s | VC research with live search, X pulse for media digest, mind coach evidence enrichment |
| **Claude (Anthropic)** | Judgment, synthesis, oversight, final word | API rate | 2–5s | Research overseer, briefings, all high-stakes output |

**Why three tiers and not just "best available":**

Routing everything to the most capable model is wrong for two reasons: cost and trust surface. A calendar summary doesn't need Opus. A VC research brief shouldn't skip oversight just because the external model is capable. The tiers enforce discipline: local earns its place by being free and fast, Grok earns its place by having live search and reasoning traces, Claude earns its place by being the quality gate.

**The MOE (Mixture of Experts) research pattern:**

For high-stakes research and document analysis, the system runs a two-stage pipeline:
1. **External reasoning model (Grok):** researches with web+X search, exposes full chain-of-thought
2. **Claude overseer:** receives the reasoning trace + conclusions, reviews for gaps, applies user context, formats final output

The overseer sees *how* the reasoning model thought, not just what it concluded. This means Claude can catch confident-sounding errors that only become visible in the chain of thought. The pattern degrades gracefully — if Grok is unavailable or budget-exhausted, the system falls back to Claude-only.

**The pre-filter pattern:**

For high-volume signal processing (e.g. 100 RSS items), the local model runs a cheap ranking pass before the expensive model sees anything. The local model scores relevance against the user profile and returns the top 20 indices. Claude only sees the filtered set — ~80% input token reduction with negligible quality loss, because the dropped items were genuinely low-signal.

**Why not just use function calling to route?**

The concierge (MD) already classifies intent at the tool level. The three-tier model is a layer below that — it's not about *which tool* to call, but *which model* handles the work within a given tool. Separating these concerns keeps the routing logic clean.

**The external agents registry (`src/agents/registry.js`):**

All external agents (Ollama, xAI, OpenAI-compatible) are declared in `config/user.json → external_agents`. Adding a new model provider requires zero code changes — just a config entry. The registry:
- Instantiates an OpenAI-compatible client per provider
- Enforces `max_calls_per_day` before each call
- Tracks calls in the events table (separate from Anthropic token budget)
- Exposes `callExternalAgentRaw()` for pipelines that need the reasoning trace

**Trade-offs:**

- Ollama requires a local machine with sufficient RAM (16GB+ for 7B models). Not viable for cloud deployments.
- Grok has its own billing separate from Anthropic — two cost streams to monitor. The UI call counter makes this visible.
- The fallback chain adds code complexity (try/catch at each tier boundary). This is deliberate — the system should degrade gracefully, not fail hard.
- Race condition on cold boot: Ollama may not be ready when the server starts. First local call fails → Claude handles it → no user-visible impact.

**For team systems (VC firm, agency, etc.):**

This architecture scales to multi-user team systems by moving the Ollama tier to a shared inference server (e.g. a GPU box running Ollama or vLLM) and the config to a shared `team.json`. Each user profile gets its own external_agents block. The registry is provider-agnostic — swapping Ollama for a hosted open-source endpoint is a baseURL change.

---

## React + Vite for the web console, not a framework

**Decision:** Vanilla React with inline styles, no Tailwind, no component library, no Next.js.

**Why:** The web console is a single-page power tool for one user. Framework overhead (routing, SSR, build complexity) is unnecessary. Inline styles keep the component and its appearance co-located — no separate CSS files to hunt through. The design system is a single `C` object at the top of `App.jsx`.

**Trade-off:** Not suitable for a team or a product. For a personal tool used by one person on one machine, simplicity wins.
