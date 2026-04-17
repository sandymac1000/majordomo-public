/**
 * morning-brief.mjs — Team-composed morning briefing
 *
 * Orchestrates the team directly rather than routing through the concierge's
 * LLM tool loop. Each specialist contributes their section, MD assembles.
 *
 * Flow:
 *   1. Parallel data fetch  — calendar + email (no Claude, fast)
 *   2. Hubermann            — health paragraph (Sonnet, ~15s)
 *   3. Media cache check    — top 3 items if warm, skip if stale
 *   4. MD synthesises       — assembles brief, adds Stoic framing (Sonnet, ~10s)
 *   5. Broadcast            — WhatsApp + Telegram
 *
 * Two Claude calls total vs 4-5 tool calls in the old single-agent approach.
 * Faster, cheaper, more coherent — each specialist speaks in their own voice.
 */

import './load-env.js'
import { createAgentContext }           from './src/memory/agent-context.js'
import { runHealthAgent }               from './src/agents/health-agent.js'
import { getTodayEvents, getRecentEmails } from './src/tools/work-secretary.js'
import { sendWhatsApp }                 from './src/tools/whatsapp.js'
import { sendTelegram }                 from './src/tools/telegram.js'
import { getTodayTokens, getEffectiveBudgetLimit } from './src/memory/db.js'
import db                               from './src/memory/db.js'
import Anthropic                        from '@anthropic-ai/sdk'
import { trackTokens, logEvent }        from './src/memory/db.js'
import { loadSoul }                     from './src/memory/soul.js'
import { getSandyProfile }              from './src/memory/db.js'

const client = new Anthropic()

function today() {
  return new Date().toLocaleDateString('en-GB', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric'
  })
}

async function broadcast(text) {
  await Promise.allSettled([
    sendWhatsApp(text),
    sendTelegram(text),
  ])
}

async function getMediaSummary() {
  try {
    const row = db.prepare(`SELECT value, created_at FROM agent_memory WHERE agent_id='system' AND key='media_digest_cache'`).get()
    if (!row) return null
    const ageH = (Date.now() - new Date(row.created_at).getTime()) / 3600000
    if (ageH > 4) return null  // stale — skip
    const d = JSON.parse(row.value)
    if (!d.topItems?.length) return null
    // Top 3 items as a compact list
    return d.topItems.slice(0, 3).map((item, i) =>
      `${i + 1}. ${item.title} — ${item.feedTitle}`
    ).join('\n')
  } catch { return null }
}

async function run() {
  console.log('\n📋 Morning brief — team assembly starting...')

  // --- Budget check ---
  const budget = getTodayTokens()
  if (budget.total_used >= getEffectiveBudgetLimit()) {
    console.log('Budget exhausted — skipping morning brief')
    return
  }

  // --- Step 1: Parallel data fetch (no Claude) ---
  console.log('📅 Linda fetching calendar + email...')
  const [events, emails, mediaSummary] = await Promise.all([
    getTodayEvents().catch(() => []),
    getRecentEmails(5).catch(() => []),
    getMediaSummary(),
  ])

  const calendarText = events.length
    ? events.map(e => `- ${e.start?.dateTime || e.start?.date}: ${e.summary}`).join('\n')
    : 'Clear day — nothing scheduled.'

  const emailText = emails.length
    ? emails.slice(0, 3).map(e => `- ${e.from}: ${e.subject}`).join('\n')
    : 'Inbox clear.'

  // --- Step 2: Hubermann health paragraph ---
  console.log('🏃 Hubermann checking overnight data...')
  const healthCtx = createAgentContext({ userIntent: 'morning brief health check', channel: 'broadcast' })
  const healthBrief = await runHealthAgent(
    'Morning brief. Load memory first. Give me one tight paragraph: key overnight numbers, what they mean for today, one specific action. Hubermann-direct — mechanism and number, no padding.',
    healthCtx
  ).catch(e => `Health data unavailable (${e.message})`)

  healthCtx.addResult('health', healthBrief)

  // --- Step 3: MD assembles ---
  console.log('🧠 MD assembling brief...')

  const profile = getSandyProfile()
  const soul    = loadSoul('concierge')

  const assemblyPrompt = `You are MD, Sandy's chief of staff. Compose today's morning brief from the team's inputs.

Today: ${today()}

HUBERMANN (health):
${healthBrief}

LINDA (calendar):
${calendarText}

LINDA (email — top 3):
${emailText}
${mediaSummary ? `\nSEAN (media — top 3 from cache):\n${mediaSummary}` : ''}

BRIEF FORMAT:
- Date line
- Health: Hubermann's paragraph, intact — don't paraphrase him
- Day: calendar highlights, email highlights (Linda's voice — direct, anticipatory)
- If media items: "In the feeds:" + the 3 items
- One-line bottom line: what matters most today
- Final line exactly: "Media brief? Reply *y*"

Keep it under 2 minutes to read. No padding. Team voices should be distinct.`

  const response = await client.messages.create({
    model:     soul.model,
    max_tokens: 1024,
    system: [
      { type: 'text', text: `${soul.body}\n\n---\n\n${profile}`, cache_control: { type: 'ephemeral' } },
      { type: 'text', text: `Today's date is ${new Date().toISOString().slice(0, 10)}.` },
    ],
    messages: [{ role: 'user', content: assemblyPrompt }],
  })

  const tokens = response.usage.input_tokens + response.usage.output_tokens
  trackTokens(tokens)

  const brief = response.content[0]?.text?.trim()
  if (!brief) throw new Error('MD returned empty brief')

  logEvent('concierge', 'morning_brief', brief.slice(0, 200))
  console.log('\n--- BRIEF ---\n' + brief + '\n-------------')

  // --- Step 4: Broadcast ---
  await broadcast(brief)
  console.log(`✅ Brief sent. Tokens used: ${getTodayTokens().total_used.toLocaleString()}`)
}

run().catch(async e => {
  console.error('Morning brief failed:', e.message)
  await broadcast(`⚠️ Morning brief failed: ${e.message}`).catch(() => {})
  process.exit(1)
})
