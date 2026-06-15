# Majordomo — Simon's Setup Guide

This is a working personal-AI-assistant stack, not a demo. The interesting part isn't
any single integration — it's the memory model (Ebbinghaus forgetting curve applied to
agent memory) and the multi-agent orchestration patterns (relay short-circuit, two-phase
agents, boundary grading). See `ARCHITECTURE.md` and `DECISIONS.md` for the design
detail once you're up and running. This file is just: how do I get it running on my
own machine, with my own accounts.

---

## What you're getting

- **Telegram bot** as the primary interface — text, voice notes, photos, URLs.
- **A web console** (React app served by the same Express server) for document upload,
  vault browsing, and a live "soul file" editor for each agent's character.
- **Named agents**, each with its own model, token budget, and character file
  (`config/souls/*.md`):
  - **MD (Concierge)** — routes everything, enforces the token budget, never answers
    what a specialist should.
  - **Freud (Mind Coach)** — Stoic-framed coaching, two-phase response/memory-save.
  - **Linda (Work Secretary)** — Calendar + Gmail: briefings, drafts, bookings.
  - **Sean (Research Associate)** — deep research and document analysis, saves
    structured notes to your Obsidian vault, optional Grok (xAI) reasoning tier.
  - **Media** — AI-curated news digest from your RSS/OPML feeds.
- **Ebbinghaus memory** — `agent_memory` table with stability/decay. Memories fade
  unless reinforced; the System tab shows fading memories with a one-click reinforce.
- **Capture pipeline** — send Telegram a photo/voice note/URL and it lands in your
  Obsidian vault, structured.

## What's *not* here

This fork has the health-tracking stack (Whoop/Withings/Oura) removed entirely — it
was specific to the original author's hardware and isn't needed for the patterns
you're interested in. If you want to add your own adjacent integration (a fitness API,
a finance API, whatever), `src/tools/research-associate.js` and
`src/agents/booking-agent.js` are good reference points for "external API → agent tool
→ vault note" shape.

---

## Bootstrapping — from zero to running

### 1. Requirements

- **Node.js v22+**
- An **Anthropic API key** (required — every agent runs on Claude)
- A **Groq API key** (free tier) — only needed for voice note transcription
- **Obsidian** with the **Local REST API** community plugin installed and enabled
  (Settings → Community plugins → Local REST API → copy the API key, note the port —
  default `27123`)
- A **Telegram bot** — message [@BotFather](https://t.me/BotFather), `/newbot`, copy
  the token
- A **Google Cloud project** with Calendar + Gmail APIs enabled, OAuth client
  credentials (Desktop app type) — only needed if you want Linda's calendar/email
  features

None of this is macOS-specific in principle, but `scripts/*.sh` and the launchd plist
referenced in `README.md` assume macOS. On Linux, swap launchd for systemd/pm2 and
cron stays the same.

### 2. Install

```bash
git clone <this repo>
cd majordomo
npm install
cd client && npm install && npm run build && cd ..
```

### 3. Config file — **read this carefully**

Copy the template and **name it `sandy.json`** (yes — this filename is hardcoded
throughout `src/`, it's a leftover from the original author's setup and not yet
parameterised; renaming the file will break the server):

```bash
cp config/user.template.json config/sandy.json
```

Edit `config/sandy.json`:
- `name`, `email`, `timezone`, `profile` — your details
- `entities.orgs` / `entities.people` — optional, used for entity-linking in captures
  and the Work tab. Leave the example entries or delete them.
- `external_agents` — leave `enabled: false` on `local-linda`, `grok-sean`,
  `grok-media` unless you're setting up Ollama or have an xAI key. The system runs
  fine on Claude alone.

### 4. Environment variables

```bash
cp .env.example .env
```

Fill in:
- `ANTHROPIC_API_KEY`
- `GROQ_API_KEY` (voice transcription — leave blank if you don't care about voice notes)
- `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` (send your bot a message, then check
  `https://api.telegram.org/bot<TOKEN>/getUpdates` for your chat ID)
- `OBSIDIAN_TOKEN`, `OBSIDIAN_VAULT`, `OBSIDIAN_URL`
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` (skip if not using Linda's
  calendar/email — `src/tools/work-secretary.js` calls will just fail gracefully when
  unconfigured... actually check this before relying on it; not heavily tested without
  Google configured)
- `SERVER_URL` — see step 6, this matters for the Telegram webhook
- Leave `TWILIO_*` / `YOUR_WHATSAPP` blank unless you want WhatsApp as a second channel

### 5. Google OAuth (skip if not using Linda's calendar/email)

1. Download your OAuth client credentials JSON from Google Cloud Console
2. Save it as `~/.majordomo/credentials.json` (create the directory first, `chmod 700`)
3. Run:
   ```bash
   node scripts/setup-google.js
   ```
   This opens a browser auth flow and writes `~/.majordomo/token.json`
   (`chmod 600` both files).

### 6. Running the server

```bash
node server.js
```

Without a TLS cert in `certs/`, it serves plain HTTP on `:3001`. **This is enough to
use the web console locally** (`http://localhost:3001`) and to test most agent
behaviour via the chat UI.

**For Telegram to work**, the bot needs to reach your server over HTTPS at a public
URL — Telegram webhooks don't support `http://` or `localhost`. Options:
- **Tailscale** (what the original author uses) — `tailscale cert` for a free
  cert, set `SERVER_URL` to your `*.ts.net` address, and the server picks up the cert
  automatically from `certs/majordomo.crt` / `certs/majordomo.key`.
- **ngrok** or **Cloudflare Tunnel** — point either at port 3001, set `SERVER_URL`
  to the tunnel's HTTPS URL. The cert files in `certs/` are only needed for the
  Tailscale path; with ngrok/Cloudflare, the tunnel terminates TLS for you and plain
  HTTP on 3001 is fine.

On boot, the server calls `setupTelegramWebhook(SERVER_URL)` — if `SERVER_URL` is
wrong or unreachable, Telegram messages won't arrive, but the web console still works.

### 7. Cron jobs (optional, do this once things work interactively)

```bash
# Morning brief cache warm — 07:25 daily
25 7 * * * /path/to/majordomo/scripts/warm-morning-brief.sh

# Token refresh — every 30 minutes (only matters if Google OAuth is configured)
*/30 * * * * /path/to/majordomo/scripts/refresh-tokens.sh

# Media cache warm — 08:00 daily
0 8 * * * /path/to/majordomo/scripts/warm-media-cache.sh

# Daily maintenance (prune events, archive fading memories) — midnight
0 0 * * * /path/to/majordomo/scripts/daily-maintenance.sh
```

Edit each script's `cd /path/to/majordomo` and `PATH` lines first — they're
placeholders.

### 8. First contact

Message your Telegram bot (or use the web console chat): try `md` to confirm the
concierge responds, then `Freud: how's it going` to test the mind coach, or `brief me`
for the morning brief. Watch the server's stdout — every tool call and token count is
logged there, which is the fastest way to see what's actually happening.

---

## Limitations and known rough edges

- **`config/sandy.json` filename is hardcoded.** Not `user.json`, not your name —
  `sandy.json`, regardless of who you are. See step 3.
- **Single user, single SQLite file.** No auth on the web console. If you expose it
  beyond localhost, put it behind Tailscale/VPN, not the open internet.
- **Telegram requires a public HTTPS endpoint.** There's no polling fallback — it's
  webhook-only.
- **Google Calendar/Gmail (Linda) is the least-tested path without the original
  author's account behind it.** If you don't need it, leave `GOOGLE_CLIENT_ID` blank
  and expect Linda's tools to error rather than degrade silently — check
  `src/tools/work-secretary.js` if you hit this.
- **External model tiers (Ollama/Grok) are optional and disabled by default.**
  Everything works on Claude alone; these are extension points, not requirements.
- **Obsidian REST API is a community plugin**, not officially supported — if it stops
  working after an Obsidian update, that's the first thing to check.
- **Test coverage is minimal** — `test/job-queue.test.mjs`, `test/router.test.mjs`,
  and `scripts/test-telegram-chunk.mjs` are the only automated tests. Most validation
  has been "run it and watch the logs."
- **macOS-oriented scripts.** `start.sh`, the cron scripts, and the launchd pattern in
  `README.md` assume macOS. The Node code itself is platform-agnostic.

---

## Where to go next

- `README.md` — architecture diagram, full project structure, web console tour
- `ARCHITECTURE.md` — system diagram, memory model, the four orchestration patterns
  (relay short-circuit, two-phase mind coach, `refl_*` stability gate, boundary
  quality grader)
- `DECISIONS.md` — why things are built the way they are, and the trade-offs
- `RESEARCH.md` — the Ebbinghaus memory model and typed-mentions ideas in more depth
- `config/souls/*.md` — every agent's character is just a markdown file. Edit one,
  restart the server (or use the System tab's live editor), and the agent's
  personality changes immediately.

If you build an adjacent integration (your own API → agent tool → vault note), that's
exactly the kind of extension this fork is meant to support — `research-associate.js`
and `booking-agent.js` are the cleanest templates for the shape of that pattern.
