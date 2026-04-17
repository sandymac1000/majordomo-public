# Majordomo — Architecture

## Design Philosophy

Four principles drove every decision:

1. **The interface is already open.** Telegram is always in Sandy's pocket. No new app. Handles text, voice, photos, and URLs natively — the full capture surface.
2. **The Mac Mini is the server.** Local compute, local storage, no cloud hosting costs, no vendor lock-in on the agent runtime. Tailscale makes it accessible from anywhere.
3. **Agents are staff, not features.** Each agent has a name, a character, a defined role, a token budget, and tool grants. The Concierge enforces policy. Sandy doesn't route — MD does.
4. **Memory is earned.** Memories decay with time and strengthen with use. Nothing is kept forever by default. Nothing is discarded without visibility.

---

## System Diagram

```mermaid
graph TB
    subgraph Ingest["Ingest Channels"]
        TG[Telegram Bot\nprimary mobile interface]
        WA[WhatsApp / Twilio\nsecondary]
        WEB["Web Console\nhttps://:3443 (Tailscale)"]
        CRON[Cron\n07:30 morning brief]
    end

    subgraph Capture["Capture Pipeline (Telegram)"]
        PHOTO[Photo\nClaude Vision → Inbox/]
        VOICE[Voice Note\nGroq Whisper → concierge]
        URL[URL\nfetch + extract → Prompts/]
    end

    subgraph Network["Network Layer"]
        TS[Tailscale\nalexanders-mac-mini.tail*.ts.net]
        CF[Cloudflare tunnel\n→ Obsidian :27123]
    end

    subgraph Server["Express Server :3443 HTTPS / :3001 HTTP"]
        WEBHOOK_TG[/webhook/telegram]
        WEBHOOK_WA[/webhook/whatsapp]
        API[/api/*]
        STATIC[React app\nserver/public/]
        SYNC[health-sync.js\ndelta sync on boot]
    end

    subgraph Concierge["MD — Concierge"]
        SOUL_MD[soul: concierge.md\nSonnet · 1024 tok]
        POLICY[Policy layer\nsandy.json]
        ROUTER[Intent classifier\nsticky agent lookup]
        CTX[AgentContext\nbudget · priorResults · sandyState]
    end

    subgraph Agents["Named Agents"]
        HUB["Hubermann\nHealth Coach\nSonnet · 1500 tok"]
        FREUD["Freud\nMind Coach\nOpus · 1024 tok"]
        LINDA["Linda\nWork Secretary\nSonnet · 1024 tok"]
        SEAN["Sean\nVC Associate\nOpus · 4000 tok"]
        MEDIA["Media\nNews Curator\nHaiku · 1200 tok"]
    end

    subgraph SoulFiles["Soul Files (config/souls/)"]
        SOULS[health.md\nmind-coach.md\nwork-secretary.md\nvc-associate.md\nmedia.md]
    end

    subgraph Memory["Memory — Three Tiers"]
        TIER1["Tier 1: Identity\nsandy.json + facts + prefs\n→ getSandyProfile()"]
        TIER2["Tier 2: Working memory\nagent_memory (SQLite)\nEbbinghaus: stability · access_count\nretention = e^(−t/S)"]
        TIER3["Tier 3: Knowledge graph\nObsidian vault\nEntities/ · People/ · Inbox/ · Prompts/"]
    end

    subgraph Tools["External APIs"]
        GCAL[Google Calendar]
        GMAIL[Gmail]
        OBS[Obsidian REST API\n:27123]
        WHOOPAPI[Whoop API]
        WITHAPI[Withings API]
        GROQ[Groq API\nWhisper voice]
        CLAUDE[Claude API\nAnthropic]
    end

    subgraph TokenStore["~/.majordomo/ (0700)"]
        TOKENS[*.json tokens\n0600 each]
    end

    TG -->|POST| TS
    WA -->|POST| TS
    WEB -->|HTTPS| TS
    TS --> WEBHOOK_TG
    TS --> WEBHOOK_WA
    TS --> API
    TS --> STATIC

    TG -.->|photo| PHOTO
    TG -.->|voice| VOICE
    TG -.->|url| URL

    PHOTO -->|Vision| CLAUDE
    PHOTO -->|note| OBS
    VOICE -->|audio| GROQ
    VOICE -->|text| ROUTER
    URL -->|extract| CLAUDE
    URL -->|note| OBS

    CRON -->|morning brief| ROUTER
    WEBHOOK_TG --> ROUTER
    WEBHOOK_WA --> ROUTER
    API --> ROUTER

    ROUTER --> POLICY
    POLICY --> CTX
    SOUL_MD --> ROUTER
    CTX --> HUB
    CTX --> FREUD
    CTX --> LINDA
    CTX --> SEAN
    CTX --> MEDIA

    SOULS --> HUB
    SOULS --> FREUD
    SOULS --> LINDA
    SOULS --> SEAN
    SOULS --> MEDIA

    HUB --> CLAUDE
    FREUD --> CLAUDE
    LINDA --> GCAL
    LINDA --> GMAIL
    LINDA --> CLAUDE
    SEAN --> OBS
    SEAN --> CLAUDE
    MEDIA --> CLAUDE

    HUB --> TIER2
    FREUD --> TIER2
    LINDA --> TIER2
    SEAN --> TIER2

    TIER1 --> ROUTER
    TIER2 --> ROUTER
    TIER3 --> OBS

    OBS --> CF
    CF -->|:27123| OBS

    SYNC -->|delta| WHOOPAPI
    SYNC -->|delta| WITHAPI
    SYNC --> TIER2

    TOKENS --> WHOOPAPI
    TOKENS --> WITHAPI
    TOKENS --> GCAL
```

---

## Memory: Ebbinghaus Forgetting Curve

Majordomo implements a biologically-plausible memory model adapted from Ebbinghaus (1885):

```
retention(t, S) = e^(−t/S)

where:
  t = days since last access
  S = stability (grows with each reinforcement)

reinforce(S, n) = S × (1 + 0.3 / √n)
  where n = access_count
```

**SQLite schema (`agent_memory`):**
```sql
agent_id TEXT, key TEXT, value TEXT,
stability REAL DEFAULT 1.0,
access_count INTEGER DEFAULT 0,
last_accessed TEXT
```

Reads via `getPreference()` reinforce automatically. Daily maintenance archives memories below retention threshold (default 0.1) to the events log. The System tab shows fading memories (retention < 0.35) with a one-click reinforce (↺) to restart the clock.

This is distinct from current art: flat KV stores (no decay), sliding window (arbitrary cutoff), RAG (retrieval without temporal weight). See `RESEARCH.md`.

---

## Soul Files

Each agent loads a YAML-frontmatter markdown file at runtime:

```yaml
---
name: Freud
model: claude-opus-4-6
max_tokens: 1024
aliases: [freud, mind coach, mc]
---

[Character body — system prompt content]
```

The stable `soul.body + getSandyProfile()` block is marked `cache_control: {type: 'ephemeral'}` for prompt caching. The dynamic date + budget suffix appended per-request does not bust the cache.

Soul files are editable live in the System tab — changes take effect on the next message.

---

## AgentContext — Inter-Agent Communication

```javascript
agentCtx = {
  userIntent,
  channel,              // 'telegram' | 'whatsapp' | 'web' | 'terminal'
  budgetRemaining,      // live: getEffectiveBudgetLimit() - getTodayTokens()
  priorResults,         // Map<agentName, result>
  sandyState,           // from getSandyProfile()
  addResult(agent, result),
  formatPriorResults(),
  snapshot()
}
```

Passed as third parameter to `handleToolCall`. Agents read prior results from other agents in the same turn — Health output informs Mind Coach context, Linda briefing context includes Sean's prior analysis.

---

## Sticky Agent

After a health, mind, VC, or Linda interaction, the active agent is stored in `channel_state`:

```sql
channel TEXT PRIMARY KEY, active_agent TEXT, last_message INTEGER  -- Unix ms
```

Subsequent messages on the same channel route to the sticky agent for 30 minutes without a Claude routing call (zero tokens). Sandy says `md` or `reset` to clear.

Timestamps stored as Unix milliseconds (not SQLite `datetime('now')`) to avoid BST timezone bugs.

---

## Capture Pipeline

Three capture modes from Telegram, all landing in Obsidian:

| Input | Processing | Destination |
|-------|-----------|-------------|
| Photo + caption | Claude Haiku Vision → JSON extraction | `Inbox/YYYY-MM-DD-HH-MM-slug.md` |
| x.com / twitter.com URL | Haiku extraction (with graceful fetch fallback) | `Prompts/YYYY-MM-DD-slug.md` |
| Any other URL | Haiku extraction | `Inbox/` or `Prompts/` by caption |
| Voice note | Groq `whisper-large-v3-turbo` | Echo + route through concierge |

After photo capture, extracted content is passed directly to the concierge — no vault indexing delay before follow-up actions ("use that to draft the email" works immediately).

Entity detection: caption scanned against `sandy.json` entity names. Matched entities auto-linked in note frontmatter.

---

## People Graph

`People/firstname-lastname.md` with Ebbinghaus frontmatter:

```yaml
---
name: "Dev Amratia"
type: person
role: "CEO"
org: "nPlan"
relationship: "board"
touch_count: 3
last_touched: 2026-04-17
stability: 1.4
---
```

**Auto-population hooks:**
- Calendar import confirm → `findOrCreateFromCalendar()` for each named attendee
- Linda pre-call briefing → `formatPeopleContext(entity)` adds known contacts to Linda's context

Not a CRM. No pipeline, no scoring. Captures relationship context that would otherwise be lost between board meetings.

---

## Request Lifecycle

### Telegram inbound
```
1. Sandy sends message (text / photo / voice / URL)
2. Telegram POSTs to /webhook/telegram (Tailscale)
3. Server responds 200 immediately
4. Photo/voice/URL: handled in capture pipeline
5. Text: budget check → sticky agent lookup (0 tokens if hit)
6. runConcierge(text, { channel: 'telegram' })
7. Concierge classifies intent → selects agent(s)
8. Agent(s) call tools, Claude generates response
9. sendTelegram(response)
10. Event logged to SQLite
```

### Server boot sequence
```
1. load-env.js          → dotenv resolves .env relative to file (not cwd)
2. TLS cert loaded       → HTTPS :3443 (fallback HTTP :3001 if no cert)
3. Express routes mount
4. app.listen()
5. Telegram webhook registered with Tailscale URL
6. health-sync.js fires (non-blocking, delta only)
   ├── syncWhoop()      → fetch since MAX(date) in whoop_history
   └── syncWithings()   → fetch since MAX(date) in withings_history
```

---

## Daily Maintenance (00:00 cron)

```
1. Prune events table       → keep 90 days
2. Ebbinghaus archive sweep → memories below retention threshold → events log
3. Budget extension cleanup → prune extension records > 7 days
4. Sticky agent cleanup     → clear channel_state entries > 24 hours
5. JS bundle pruning        → keep only current index-*.js build
```

---

## Infrastructure

| Component | Technology | Notes |
|-----------|-----------|-------|
| Server runtime | Node.js v22 / ESM | Mac Mini M-series |
| Web framework | Express 5 | |
| Frontend | React 18 + Vite | Built to server/public |
| AI | Anthropic Claude API | Haiku / Sonnet / Opus per agent |
| Voice | Groq Whisper API | `whisper-large-v3-turbo`, free tier |
| Database | SQLite (better-sqlite3) | Events, budget, memory, health |
| Notes | Obsidian + REST API | Port 27123, Cloudflare tunnel |
| Server access | Tailscale | Permanent: `*.tail*.ts.net:3443` |
| Obsidian tunnel | Cloudflare cloudflared | Ephemeral, vault only |
| TLS | Tailscale cert | `tailscale cert`, 90-day renewal |
| Auto-start | macOS launchd | `KeepAlive true` — restarts on crash |
| Token refresh | cron (*/30) | scripts/refresh-tokens.sh |
| Morning brief | cron (07:30) | scripts/morning-brief.sh |
| Maintenance | cron (00:00) | scripts/daily-maintenance.sh |

---

## Token Budget

Daily soft limit enforced by `getEffectiveBudgetLimit()`. Base: 100,000 tokens/day. Extensions stack: reply `more` on Telegram to add 50,000. Extensions stored in the events table; cleanup after 7 days.

Budget visible in the web console pill (e.g. `72% · £0.91`) and checked before every tool call in `policyCheck()`.

---

## Scaling Path

The current architecture is deliberately single-user, single-machine. Extension points:

- **Multi-user:** Replace `config/sandy.json` with per-user config in SQLite. Add auth to web console.
- **Shared entity graph:** Move from per-user Obsidian vault to a shared Kuzu graph DB (embeddable, no server). Enables team fork — see `RESEARCH.md`.
- **Richer memory:** pgvector over vault notes for semantic search. SQLite handles working memory; vector index handles knowledge retrieval.
- **Agent parallelism:** Concierge is currently sequential. Parallel `tool_use` is architecturally supported — the `AgentContext.priorResults` map handles result threading.
- **Config-driven agent spawning:** `config/agents/<name>.json` pattern would allow new agents from the System tab without code deploy. Agent character is configurable; agent tools require code.

---

## Acknowledgements

**Andrej Karpathy** — LLM OS framing (*Software 2.0*, 2017; LLM OS, 2023): LLMs as reasoning layer, context as RAM, tools as system calls, agents as processes. Majordomo is a direct implementation of this model.

**Garry Tan / [gbrain](https://github.com/garrytan/gbrain)** (MIT) — `~/.majordomo/` config directory pattern; "thin code, fat skills" (soul files over hardcoded prompts); incremental sync.

**Union Square Ventures** — named agents as team members; agentic stack for knowledge-work; agent email addresses as team interface.
