# Majordomo

A personal AI chief-of-staff running on a Mac Mini M-series in Scotland. Telegram is the primary mobile interface. A web console handles what Telegram can't: document ingestion, vault browsing, entity workspaces, soul file editing, and system diagnostics.

Built on Anthropic's Claude API with a hierarchical multi-agent architecture. Six named agents with distinct characters, memory that forgets biologically, and a concierge that enforces policy so Sandy doesn't have to.

Not a demo. Not a chatbot. A system designed for daily use by one person with a lot going on.

---

## Architecture

```
Ingest channels
├── Telegram Bot              ← primary mobile interface (text, voice, photo, URL)
├── WhatsApp (Twilio)         ← secondary (when configured)
├── Web console (:3443 HTTPS) ← power console, Tailscale-accessible anywhere
└── Cron (07:30 daily)        ← morning brief push

Concierge (MD)
├── Hubermann  → health check-in (Whoop + Withings via SQLite)
├── Freud      → mind coach (Stoic framing, pattern-aware)
├── Linda      → work secretary (Calendar, Gmail, briefings)
├── Sean       → VC associate (deep research, document analysis)
└── Media      → news digest (RSS, AI-curated)

Memory
├── SQLite          → events, budget, preferences, health history, Ebbinghaus agent_memory
├── Obsidian vault  → entity notes, research memos, inbox captures, people graph
└── Soul files      → config/souls/*.md — agent character, model, token budget

Capture pipeline (Telegram)
├── Photo   → Claude Vision → Obsidian Inbox/
├── Voice   → Groq Whisper → concierge
└── URL     → fetch + extract → Obsidian Prompts/ or Inbox/
```

See `ARCHITECTURE.md` for the full system diagram and design rationale.

---

## Named Agents

| Name | Role | Model | Character |
|------|------|-------|-----------|
| **MD** (Concierge) | Orchestrator, policy enforcer | Sonnet | Terse, routes intent, holds the budget |
| **Hubermann** | Health coach | Sonnet | Evidence-based, rehab-aware, doesn't flatter |
| **Freud** | Mind coach | Opus | Socratic, pushes back, won't let you avoid the hard thing |
| **Linda** | Work secretary | Sonnet | Protects Sandy from idiots, makes Sandy shine |
| **Sean** | VC associate | Opus | Andreessen + Thiel + Graham in their early years, with humility |
| **Media** | News curator | Haiku | 5 AI-promoted stories + 1 AI-adjacent summary |

Agents are addressed by name on Telegram: "Freud: …", "brief me for the nPlan call", "what does Hubermann say about my sleep".

---

## Memory Architecture

Three tiers:

**Tier 1 — Identity** (every agent system prompt)
`config/sandy.json` + facts + preferences → `getSandyProfile()`

**Tier 2 — Working memory** (Ebbinghaus forgetting curve)
`agent_memory` table with `stability`, `access_count`, `last_accessed`. Memories fade with time; reinforcement on access grows stability. Below retention threshold → archived. Fading memories visible in System tab with one-click reinforce.

**Tier 3 — Knowledge graph**
Obsidian vault: entity notes (`Entities/`), people (`People/`), inbox captures, research memos. Same Ebbinghaus frontmatter (`touch_count`, `last_touched`, `stability`).

---

## Requirements

- macOS (tested Mac Mini M-series, macOS 15)
- Node.js v22+
- Tailscale (permanent tunnel for Telegram webhook + remote console access)
- Obsidian with Local REST API plugin (port 27123)
- Anthropic API key
- Groq API key (voice transcription via Whisper)
- Google Cloud project (Calendar + Gmail OAuth)
- Whoop account
- Withings account
- Telegram Bot (via BotFather)
- Twilio account (WhatsApp, optional)

---

## Environment Variables

Copy `.env.example` to `.env`:

```
ANTHROPIC_API_KEY=
GROQ_API_KEY=                      # Whisper voice transcription
OBSIDIAN_TOKEN=
OBSIDIAN_VAULT=your vault name
OBSIDIAN_URL=http://localhost:27123
SERVER_URL=https://your-machine.tailnet.ts.net
TELEGRAM_BOT_TOKEN=
TELEGRAM_CHAT_ID=your_telegram_chat_id
TWILIO_ACCOUNT_SID=                # Optional — WhatsApp
TWILIO_AUTH_TOKEN=                 # Optional
TWILIO_WHATSAPP_FROM=whatsapp:+14155238886
SANDY_WHATSAPP=whatsapp:+44YOURNUMBER
WHOOP_CLIENT_ID=
WHOOP_CLIENT_SECRET=
WITHINGS_CLIENT_ID=
WITHINGS_CLIENT_SECRET=
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
```

---

## Token Security

All OAuth tokens in `~/.majordomo/` with strict permissions — never in the project directory.

```
~/.majordomo/              (chmod 700)
├── whoop-token.json       (chmod 600)
├── withings-token.json    (chmod 600)
├── token.json             (chmod 600)  ← Google OAuth
└── credentials.json       (chmod 600)  ← Google OAuth app credentials
```

---

## Setup

### 1. Install dependencies

```bash
npm install
cd client && npm install && npm run build && cd ..
```

### 2. OAuth flows (one-time)

```bash
node scripts/setup-google.js
node scripts/setup-whoop.js
node scripts/setup-withings.js
```

### 3. Backfill historical health data (one-time)

```bash
node scripts/backfill-whoop.js
node scripts/backfill-withings.js
```

### 4. TLS certificate (Tailscale — one-time, renew every 90 days)

```bash
mkdir -p certs
tailscale cert --cert-file certs/majordomo.crt --key-file certs/majordomo.key your-machine.tailnet.ts.net
```

### 5. Start the server

```bash
node server.js
```

HTTPS on `:3443`, HTTP on `:3001` (local only). Telegram webhook registered automatically on start.

### 6. Auto-start on boot (launchd — already configured)

```bash
launchctl load ~/Library/LaunchAgents/com.majordomo.server.plist
launchctl unload ~/Library/LaunchAgents/com.majordomo.server.plist
tail -f /tmp/majordomo.log
```

`KeepAlive` is set — launchd restarts the server automatically on crash or explicit restart from the System tab.

---

## Cron Jobs

```bash
# Morning brief — 07:30 daily
30 7 * * * /path/to/majordomo/scripts/morning-brief.sh >> /tmp/majordomo-cron.log 2>&1

# Token refresh — every 30 minutes
*/30 * * * * /path/to/majordomo/scripts/refresh-tokens.sh

# Media cache warm — 08:00 daily
0 8 * * * /path/to/majordomo/scripts/warm-media-cache.sh

# Health sync — 13:00 daily
0 13 * * * /path/to/majordomo/scripts/sync-health.sh

# Daily maintenance (prune events, archive fading memories) — midnight
0 0 * * * /path/to/majordomo/scripts/daily-maintenance.sh
```

**macOS requirement:** Grant Full Disk Access to `/usr/sbin/cron`.

---

## Telegram Commands

Majordomo understands natural language. Common patterns:

| Pattern | Action |
|---------|--------|
| `Freud: …` | Routes directly to mind coach |
| `Hubermann: …` | Routes directly to health agent |
| `what's on my calendar for Monday` | Calendar query via Linda |
| `move the 10am to 4pm` | Update calendar event |
| `delete the Tuesday entry` | Delete calendar event |
| `draft an email to X about Y` | Linda writes draft → Gmail Drafts |
| `brief me for the nPlan call` | Linda pre-call briefing |
| `note: …` | Appends to today's journal |
| _(send a photo)_ | Claude Vision → Obsidian Inbox |
| _(send a voice note)_ | Groq Whisper → concierge |
| _(send a URL)_ | Extract → Obsidian Prompts/ or Inbox/ |
| `more` | Extends daily token budget by 50,000 tokens |
| `md` or `reset` | Clears sticky agent, back to concierge |

---

## Web Console

Access from any Tailnet device: `https://your-machine.tailnet.ts.net:3443`

| Tab | Purpose |
|-----|---------|
| Dashboard | System status, token budget, recent exchanges, live concierge |
| Media | AI-curated news digest (cached, stale-ok on mount) |
| Work | Entity-centred workspace — board prep, document analysis, calendar import |
| Write | Journal, Essay, Aphorism modes → Obsidian vault |
| Log | Full event history across all agents |
| System | Soul file editor, fading memory panel, restart button |

---

## Project Structure

```
majordomo/
├── server.js                  # Express + HTTPS + API routes + boot
├── load-env.js                # dotenvx env loader (resolves relative to file)
├── SOUL.md                    # System identity and operating principles
├── ARCHITECTURE.md            # Full system diagram + design rationale
├── DECISIONS.md               # Architectural decision record
├── RESEARCH.md                # Novel research directions (Ebbinghaus + mentions)
├── config/
│   ├── sandy.json             # Concierge policy, entities, tool grants
│   ├── opml-feeds.xml         # 76 RSS feeds for media agent
│   └── souls/                 # Agent soul files (character + model config)
│       ├── concierge.md
│       ├── health.md
│       ├── mind-coach.md
│       ├── work-secretary.md
│       ├── vc-associate.md
│       └── media.md
├── src/
│   ├── agents/
│   │   ├── concierge.js       # Orchestrator, intent classifier, policy enforcer
│   │   ├── health-agent.js    # Hubermann — Whoop + Withings + SQLite
│   │   ├── mind-coach.js      # Freud — Stoic coaching
│   │   ├── media-agent.js     # RSS digest, SQLite cache
│   │   └── (vc-associate via researcher.js)
│   ├── tools/
│   │   ├── telegram-webhook.js
│   │   ├── whatsapp-webhook.js
│   │   ├── work-secretary.js  # Linda — Calendar, Gmail, briefings, draftEmail
│   │   ├── researcher.js      # Sean — document analysis, vault auto-save
│   │   ├── capture.js         # Photo/URL → Obsidian (Claude Vision + Haiku)
│   │   ├── voice.js           # Groq Whisper transcription
│   │   ├── calendar-import.js # Two-phase PDF/image → Google Calendar
│   │   ├── people.js          # People graph — vault CRUD + Ebbinghaus
│   │   ├── obsidian.js        # Vault read/write/search
│   │   ├── health-sync.js     # Incremental Whoop + Withings delta sync
│   │   ├── health-queries.js  # SQLite read layer
│   │   ├── rss.js             # RSS/Atom parser, OPML loader
│   │   ├── ingest.js          # PDF/DOCX/XLSX/PPTX text extraction
│   │   ├── telegram.js        # sendTelegram, setupWebhook
│   │   ├── whoop.js
│   │   ├── withings.js
│   │   └── google-auth.js
│   └── memory/
│       ├── db.js              # SQLite — events, budget, Ebbinghaus, channel_state
│       ├── soul.js            # Soul file loader (YAML frontmatter + body)
│       ├── ebbinghaus.js      # Forgetting curve: retention, reinforce, partition
│       └── agent-context.js   # Inter-agent structured communication object
├── scripts/
│   ├── morning-brief.sh
│   ├── refresh-tokens.sh
│   ├── warm-media-cache.sh
│   ├── sync-health.sh
│   ├── daily-maintenance.sh
│   ├── setup-google.js
│   ├── setup-whoop.js
│   ├── setup-withings.js
│   ├── backfill-whoop.js
│   └── backfill-withings.js
└── client/                    # React + Vite web console
    └── src/
        ├── App.jsx
        ├── WorkTab.jsx
        └── WriteTab.jsx
```

---

## Research

See `RESEARCH.md` for two novel contributions emerging from this system:

1. **Naive Ebbinghaus for LLM agent memory** — biologically-plausible forgetting applied to agent context management. arXiv candidate.
2. **Typed mentions as episodic memory primitive** — a structured alternative to flat KV stores, sliding windows, and RAG for multi-agent systems.

---

## Acknowledgements

**Andrej Karpathy** — the LLM OS framing (*Software 2.0*, 2017; LLM OS talks, 2023): LLMs as the programmable reasoning layer, context window as RAM, tools as system calls, agents as processes. Majordomo is a direct implementation of this model for personal life management.

**Garry Tan / [gbrain](https://github.com/garrytan/gbrain)** (MIT licence) — `~/.majordomo/` config directory with strict file permissions; "thin code, fat skills" philosophy (agent identity externalised to soul files, not hardcoded); incremental sync pattern (delta fetch from last stored record).

**Union Square Ventures (USV)** — named agents as team members with distinct characters rather than generic tool-use wrappers; the agentic stack pattern for knowledge-work workflows; agent email addresses as team interface primitive (referenced in `RESEARCH.md`).
