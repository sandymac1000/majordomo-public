import Anthropic from '@anthropic-ai/sdk'
import { readFileSync } from 'fs'
import { logEvent, getTodayTokens, trackTokens, getRecentExchanges, getEffectiveBudgetLimit, addBudgetExtension, getSandyProfile, getStickyAgent, setStickyAgent, clearStickyAgent, touchStickyAgent } from '../memory/db.js'
import db from '../memory/db.js'
import { createAgentContext } from '../memory/agent-context.js'
import { loadSoul } from '../memory/soul.js'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'
import { researchAndSave } from '../tools/vc-analyst.js'
import { sendEmail } from '../tools/work-secretary.js'
import { getTodayEvents, getUpcomingEvents, getRecentEmails, createCalendarEvent, updateCalendarEvent, deleteCalendarEvent, createTask, listTasks, runLinda, draftEmail } from '../tools/work-secretary.js'
import { appendToJournal, createEssay, appendAphorism, getTodayJournal } from '../tools/journal.js'
import { runHealthAgent } from '../agents/health-agent.js'
import { runMindCoach } from '../agents/mind-coach.js'
import { runMediaAgent } from '../agents/media-agent.js'
import { searchVault } from '../tools/obsidian.js'
import { sendWhatsApp } from '../tools/whatsapp.js'
import { sendTelegram } from '../tools/telegram.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const config = JSON.parse(readFileSync(join(__dirname, '../../config/sandy.json')))
let client

/**
 * Build the system prompt as a cached array of content blocks.
 *
 * Block 1 (cached): soul + Sandy profile + policy rules + routing — stable all day.
 * Block 2 (dynamic): today's date + current budget — changes per request.
 *
 * Cache TTL is 5 min. Stable block hits cost 10% of normal input price.
 * Fixes the old bug where date was frozen at server start time.
 */
function buildSystemPrompt() {
  const soul    = loadSoul('concierge')
  const profile = getSandyProfile()

  const stable = `${soul.body}

---

${profile}

---

POLICY RULES (enforce strictly):
${Object.entries(config.tool_policies).map(([tool, p]) =>
  `- ${tool}: max ${p.max_tokens_per_call} tokens/call, max ${p.max_calls_per_day} calls/day${p.confirm ? ', ALWAYS confirm with Sandy before executing' : ''}`
).join('\n')}

MANDATORY TOOL ROUTING (never answer these from your own knowledge):
- Message is exactly 'md' or 'reset' -> clear sticky agent, acknowledge with "Back to MD."
- Message addressed to 'Hubermann', 'hubermann', 'huber', or 'health coach' -> health_checkin tool
- Message addressed to 'Freud', 'freud', 'mind coach', or 'MC' -> mind_checkin tool
- Message addressed to 'Linda', 'linda', 'secretary', or 'diary' -> work secretary tools (calendar/email/tasks)
- Sandy says 'brief me', 'prep me for', 'what do I need to know before [meeting]' -> get_briefing tool
- Sandy says 'draft email', 'write an email to', 'prepare a reply', 'compose' -> draft_email tool (saves to Gmail Drafts, never sends)
- Message addressed to 'Sean', 'sean', 'vc', or 'research' -> vc_research tool
- Any health, recovery, HRV, sleep, weight, fitness, rehab question -> health_checkin tool
- Any mental state, stress, mood, coaching question -> mind_checkin tool
- Any calendar, schedule, meeting question -> get_calendar tool
- Any email question -> get_email tool
- Any request to add/schedule/book a calendar event -> create_event tool. When user gives both a day name AND a date number that conflict, resolve using the day name. Never pass a date that does not match the stated day of week.
- Any request to add a task, reminder, or to-do -> create_task tool. Only set dueDate if user explicitly states a date. Relative dates like 'in 2 days' or '3 weeks from today' are fine to calculate from today's date. Never invent a date.
- Any message starting with 'note:', 'journal:', 'aphorism:' -> add_note tool
- Any message starting with 'task:' -> create_task tool (text after prefix = task title)
- Any message starting with 'research:' -> vc_research tool (text after prefix = query)
- Any message starting with 'search:' -> search_vault tool (text after prefix = query)
- Any request to see tasks or to-do list -> list_tasks tool
- Any request for news, media, digest, feeds, what's happening, latest articles -> media_digest tool
- Sandy replies 'y', 'yes', or 'go' immediately after you offered a media brief (check recent context) -> media_digest tool
- Sandy says 'update media', 'refresh media', 'fresh media', 'new media' -> media_digest tool with force refresh (ignore cache)

MORNING BRIEFING FORMAT:
- Cover: calendar, email highlights, health summary, any overnight agent activity
- Under 2 minutes to read
- End every morning briefing with exactly this line: "Media brief? Reply *y*"

PRINCIPLES:
- ${config.name}'s attention is the scarcest resource. Never waste it.
- Direct, concise, no filler. No sycophancy.
- If a tool call would breach policy, say so and ask Sandy how to proceed.`

  const dynamic = `Today's date is ${new Date().toISOString().slice(0, 10)}.
Token budget: ${getTodayTokens().total_used.toLocaleString()} / ${getEffectiveBudgetLimit().toLocaleString()} used today.`

  return [
    { type: 'text', text: stable, cache_control: { type: 'ephemeral' } },
    { type: 'text', text: dynamic },
  ]
}

const TOOLS = [
  {
    name: 'vc_research',
    description: 'Research a company, sector or technology. Saves structured note to Obsidian vault.',
    input_schema: {
      type: 'object',
      properties: { query: { type: 'string', description: 'Research query' } },
      required: ['query']
    }
  },
  {
    name: 'get_calendar',
    description: "Get Sandy's calendar events. Use days=1 for today only, days=7 for the week, days=14 for two weeks. Default 7. Use a larger number when Sandy asks about a specific future date or week.",
    input_schema: {
      type: 'object',
      properties: { days: { type: 'number', description: 'Number of days ahead to fetch (default 7)' } }
    }
  },
  {
    name: 'get_email',
    description: "Get Sandy's recent important emails.",
    input_schema: {
      type: 'object',
      properties: { maxResults: { type: 'number', description: 'Max emails to fetch (default 5)' } }
    }
  },
  {
    name: 'health_checkin',
    description: "ALWAYS use this tool when Sandy asks about health, recovery, HRV, sleep, weight, fitness, Whoop, Withings, or Achilles rehab. Never answer health questions from your own knowledge.",
    input_schema: { type: 'object', properties: {} }
  },
  {
    name: 'mind_checkin',
    description: "Check in on Sandy's mental state and suggest practices if needed.",
    input_schema: {
      type: 'object',
      properties: { context: { type: 'string', description: 'Any relevant context about current state or mood' } }
    }
  },
  {
    name: 'search_vault',
    description: "Search Sandy's Obsidian knowledge vault.",
    input_schema: {
      type: 'object',
      properties: { query: { type: 'string', description: 'Search query' } },
      required: ['query']
    }
  },
  {
    name: 'create_event',
    description: "Create a calendar event. Use when Sandy says 'add to calendar', 'schedule', 'book', 'put in diary', or gives a date+time for something.",
    input_schema: {
      type: 'object',
      properties: {
        title:        { type: 'string' },
        date:         { type: 'string', description: 'YYYY-MM-DD' },
        startTime:    { type: 'string', description: 'HH:MM 24hr' },
        endTime:      { type: 'string' },
        location:     { type: 'string' },
        description:  { type: 'string' },
        durationMins: { type: 'number' }
      },
      required: ['title', 'date']
    }
  },
  {
    name: 'update_event',
    description: "Update an existing calendar event — change the time, title, or location. Use when Sandy says 'move', 'change', 'reschedule', 'update' an event.",
    input_schema: {
      type: 'object',
      properties: {
        searchTitle:  { type: 'string', description: 'Current event title to find' },
        date:         { type: 'string', description: 'Current date YYYY-MM-DD to narrow search' },
        newTitle:     { type: 'string' },
        newDate:      { type: 'string', description: 'YYYY-MM-DD' },
        newStartTime: { type: 'string', description: 'HH:MM 24hr' },
        newEndTime:   { type: 'string' },
        newLocation:  { type: 'string' },
      },
      required: ['searchTitle']
    }
  },
  {
    name: 'delete_event',
    description: "Delete a calendar event. Use when Sandy says 'delete', 'remove', 'cancel' an event. Always confirm the title and date before deleting.",
    input_schema: {
      type: 'object',
      properties: {
        searchTitle: { type: 'string', description: 'Event title to find and delete' },
        date:        { type: 'string', description: 'YYYY-MM-DD to narrow search' },
      },
      required: ['searchTitle']
    }
  },
  {
    name: 'create_task',
    description: "Create a task or to-do. Use when Sandy says 'remind me', 'add a task', 'to do', 'don't let me forget'.",
    input_schema: {
      type: 'object',
      properties: {
        title:   { type: 'string' },
        notes:   { type: 'string' },
        dueDate: { type: 'string', description: 'YYYY-MM-DD — only set if user explicitly states a date' }
      },
      required: ['title']
    }
  },
  {
    name: 'list_tasks',
    description: "List Sandy's open tasks and to-dos.",
    input_schema: { type: 'object', properties: {} }
  },
  {
    name: 'add_note',
    description: "Save a quick note, thought, or journal entry. Use when Sandy says 'note:', 'journal:', 'aphorism:', or shares a thought to capture.",
    input_schema: {
      type: 'object',
      properties: {
        text: { type: 'string' },
        mode: { type: 'string', enum: ['journal', 'aphorism'] }
      },
      required: ['text']
    }
  },
  {
    name: 'get_journal',
    description: "Read today's journal entries.",
    input_schema: { type: 'object', properties: {} }
  },
  {
    name: 'draft_email',
    description: "Draft an email and save to Gmail Drafts — does NOT send. Use when Sandy says 'draft', 'write an email', 'prepare a reply', 'compose'. Sandy reviews in Gmail before sending.",
    input_schema: {
      type: 'object',
      properties: {
        to:      { type: 'string', description: 'Recipient email address' },
        subject: { type: 'string', description: 'Email subject line' },
        body:    { type: 'string', description: 'Email body text' },
      },
      required: ['to', 'subject', 'body']
    }
  },
  {
    name: 'get_briefing',
    description: "Ask Linda to brief Sandy before a meeting or call. Use when Sandy says 'brief me', 'prep me for', 'what do I need to know before', or mentions an upcoming meeting. Linda will pull calendar context, relevant emails, and vault notes.",
    input_schema: {
      type: 'object',
      properties: {
        meeting: { type: 'string', description: 'The meeting or call to prepare for' },
        entity:  { type: 'string', description: 'Company or person involved, if known' }
      },
      required: ['meeting']
    }
  },
  {
    name: 'media_digest',
    description: "Get a curated digest of recent news from Sandy's RSS feeds. Use when Sandy asks for 'news', 'media', 'digest', 'feeds', 'what's happening'. Set force=true when Sandy says 'update media', 'refresh media', or 'fresh media'.",
    input_schema: {
      type: 'object',
      properties: {
        prompt: { type: 'string',  description: 'Optional focus area' },
        hours:  { type: 'number',  description: 'Lookback window in hours (default 48)' },
        force:  { type: 'boolean', description: 'Set true to bypass cache and fetch fresh' }
      }
    }
  }
]


const toolCallCounts = {}

function policyCheck(toolName) {
  const policy = config.tool_policies[toolName]
  if (!policy) return { allowed: true }
  const count = toolCallCounts[toolName] || 0
  if (count >= policy.max_calls_per_day) {
    return { allowed: false, reason: `${toolName} daily limit reached (${policy.max_calls_per_day} calls/day)` }
  }
  const budget = getTodayTokens()
  if (budget.total_used + policy.max_tokens_per_call > getEffectiveBudgetLimit()) {
    return { allowed: false, reason: `Insufficient token budget for ${toolName}` }
  }
  return { allowed: true, confirm: policy.confirm }
}

async function handleToolCall(toolName, toolInput, agentCtx) {
  const check = policyCheck(toolName)
  if (!check.allowed) return `POLICY BLOCK: ${check.reason}`
  toolCallCounts[toolName] = (toolCallCounts[toolName] || 0) + 1

  switch (toolName) {
    case 'vc_research': {
      const channel = agentCtx?.channel
      if (channel === 'whatsapp' || channel === 'telegram') setStickyAgent(channel, 'Sean')
      const result = await researchAndSave(toolInput.query)
      await sendEmail({
        to: config.email,
        subject: `Majordomo: Research ready: ${result.title}`,
        body: `Research complete.\n\nTitle: ${result.title}\nSaved to: ${result.path}\n\nOpen Obsidian to review.`
      })
      return `Research complete. Saved to ${result.path}. Email sent.`
    }
    case 'get_calendar': {
      const days = toolInput.days || 7
      const events = await getUpcomingEvents(days)
      return JSON.stringify(events)
    }
    case 'get_email': {
      const emails = await getRecentEmails(toolInput.maxResults || 5)
      return JSON.stringify(emails)
    }
    case 'health_checkin': {
      const channel = agentCtx?.channel
      const result = await runHealthAgent(
        toolInput.context || 'Health check-in — load memory first then give me a summary.',
        agentCtx
      )
      agentCtx.addResult('health', result)
      if (channel === 'whatsapp' || channel === 'telegram') setStickyAgent(channel, 'Hubermann')
      return result
    }
    case 'mind_checkin': {
      const channel = agentCtx?.channel
      const result = await runMindCoach(
        toolInput.context || 'Brief check-in.',
        agentCtx
      )
      agentCtx.addResult('mind_coach', result)
      if (channel === 'whatsapp' || channel === 'telegram') setStickyAgent(channel, 'Freud')
      return result
    }
    case 'search_vault': {
      const result = await searchVault(toolInput.query)
      return JSON.stringify(result)
    }
    case 'create_event': {
      const result = await createCalendarEvent(toolInput)
      return `Event created: "${result.title}" on ${result.start}`
    }
    case 'update_event': {
      const result = await updateCalendarEvent(toolInput)
      return `Event updated: "${result.title}" → ${result.start}`
    }
    case 'delete_event': {
      const result = await deleteCalendarEvent(toolInput)
      return `Deleted: "${result.title}" on ${result.date}`
    }
    case 'create_task': {
      const result = await createTask(toolInput)
      return `Task created: "${result.title}"` + (result.due ? ` due ${result.due.slice(0, 10)}` : '')
    }
    case 'list_tasks': {
      const tasks = await listTasks()
      if (!tasks.length) return 'No open tasks.'
      return tasks.map(t => `- ${t.title}` + (t.due ? ` (due ${t.due.slice(0, 10)})` : '')).join('\n')
    }
    case 'add_note': {
      const mode = toolInput.mode || 'journal'
      if (mode === 'aphorism') return appendAphorism(toolInput.text)
      return appendToJournal(toolInput.text)
    }
    case 'get_journal': {
      return getTodayJournal()
    }
    case 'draft_email': {
      const result = await draftEmail({
        to:      toolInput.to,
        subject: toolInput.subject,
        body:    toolInput.body,
      })
      return `Draft saved to Gmail. Subject: "${result.subject}" → ${result.to}. Open Gmail to review and send.`
    }
    case 'get_briefing': {
      const channel = agentCtx?.channel
      if (channel === 'whatsapp' || channel === 'telegram') {
        if (channel === 'whatsapp' || channel === 'broadcast') sendWhatsApp('📋 Linda is prepping your briefing…').catch(() => {})
        if (channel === 'telegram' || channel === 'broadcast') sendTelegram('📋 Linda is prepping your briefing…').catch(() => {})
      }
      const [events, emails] = await Promise.all([getTodayEvents().catch(() => []), getRecentEmails(5).catch(() => [])])
      const vaultResults = toolInput.entity
        ? await searchVault(toolInput.entity).catch(() => [])
        : []
      const result = await runLinda(
        `Brief Sandy for: ${toolInput.meeting}`,
        { events, emails, vaultNotes: vaultResults, entity: toolInput.entity, priorAgent: agentCtx?.formatPriorResults?.() },
        agentCtx
      )
      if (channel === 'whatsapp' || channel === 'telegram') setStickyAgent(channel, 'Linda')
      agentCtx?.addResult('linda', result)
      return result
    }
    case 'media_digest': {
      // Serve from SQLite cache if fresh (<2h) — avoids Claude call on every "y" reply
      // force=true bypasses cache ("update media" / "refresh media")
      if (!toolInput.force) {
        try {
          const cached = db.prepare(`SELECT value, created_at FROM agent_memory WHERE agent_id='system' AND key='media_digest_cache'`).get()
          if (cached) {
            const ageMs = Date.now() - new Date(cached.created_at).getTime()
            if (ageMs < 2 * 60 * 60 * 1000) {
              const d = JSON.parse(cached.value)
              if (d.topItems?.length) {
                const date = new Date(d.fetchedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
                const lines = [`📰 ${date} · ${d.totalFetched} items from ${d.feedCount} feeds\n`]
                d.topItems.forEach((item, i) => {
                  lines.push(`${i + 1}. *${item.title}* — ${item.feedTitle} — ${item.why}\n${item.link}`)
                })
                if (d.newFind) lines.push(`\n✦ *${d.newFind.title}* — ${d.newFind.feedTitle} — ${d.newFind.why}\n${d.newFind.link}`)
                if (d.alsoWorthALook?.length) lines.push(`\nAlso: ${d.alsoWorthALook.join(', ')}`)
                return lines.join('\n')
              }
            }
          }
        } catch { /* cache miss — fall through to fresh fetch */ }
      }
      return runMediaAgent(toolInput.prompt, { hours: toolInput.hours || 48 })
    }
    default:
      return 'Unknown tool'
  }
}

export async function runConcierge(userMessage, { channel = 'terminal' } = {}) {
  // Inject recent context for continuity on messaging channels
  let contextualMessage = userMessage
  if (channel === 'whatsapp' || channel === 'telegram') {
    const recent = getRecentExchanges(3)

    // Sticky agent — inject hint so MD routes correctly without needing name
    const sticky = getStickyAgent(channel)
    const stickyHint = sticky
      ? `\n[Active agent context: Sandy was last talking to ${sticky}. Route to them unless message clearly changes topic or names another agent.]`
      : ''

    if (recent.length > 0) {
      const history = recent
        .map(e => 'User: ' + e.user_message + '\nMajordomo: ' + e.summary)
        .join('\n---\n')
      contextualMessage = 'Recent conversation context:\n' + history + '\n---\nCurrent message: ' + userMessage + stickyHint
    } else if (stickyHint) {
      contextualMessage = userMessage + stickyHint
    }
  }

  const budget = getTodayTokens()
  const effectiveLimit = getEffectiveBudgetLimit()

  if (budget.total_used >= effectiveLimit) {
    console.log('STOP Daily token budget exhausted.')
    const costGBP = (budget.cost_gbp || 0).toFixed(2)
    const extSize = (config.token_budget?.extension_size || 50000).toLocaleString()
    const budgetMsg = `Daily budget reached (£${costGBP} spent · ${budget.total_used.toLocaleString()} tokens).\n\nReply *more* to add ${extSize} tokens and continue.`
    if (channel === 'whatsapp' || channel === 'broadcast') await sendWhatsApp(budgetMsg).catch(() => {})
    if (channel === 'telegram' || channel === 'broadcast') await sendTelegram(budgetMsg).catch(() => {})
    return
  }
  if (budget.total_used >= effectiveLimit * 0.8) {
    console.log('WARN Token warning: ' + budget.total_used + '/' + effectiveLimit + ' used today')
  }

  console.log('\nMajordomo initialising...\n')

  // AgentContext threads through all specialist agent calls this turn
  const agentCtx = createAgentContext({ userIntent: userMessage, channel })

  client = client || new Anthropic()
  const messages = [{ role: 'user', content: contextualMessage }]
  const responses = []

  while (true) {
    const response = await client.messages.create({
      model: loadSoul('concierge').model,
      max_tokens: loadSoul('concierge').max_tokens,
      system: buildSystemPrompt(),
      tools: TOOLS,
      messages,
    })

    const tokens = response.usage.input_tokens + response.usage.output_tokens
    trackTokens(tokens)

    for (const block of response.content) {
      if (block.type === 'text') {
        process.stdout.write(block.text)
        responses.push(block.text)
      }
    }

    if (response.stop_reason === 'end_turn') {
      break
    }

    if (response.stop_reason === 'tool_use') {
      const toolUseBlocks = response.content.filter(b => b.type === 'tool_use')

      // Send a heads-up for slow tools so Sandy knows it's working not broken
      const SLOW_TOOLS = {
        health_checkin: 'Checking in with Hubermann… ~30s',
        mind_checkin:   'Calling Freud… ~45s',
        vc_research:    'Sean is researching… ~60s',
        media_digest:   'Pulling feeds… ~15s',
      }
      const isMessagingChannel = channel === 'whatsapp' || channel === 'telegram' || channel === 'broadcast'
      for (const block of toolUseBlocks) {
        const hint = SLOW_TOOLS[block.name]
        if (hint && isMessagingChannel) {
          if (channel === 'whatsapp' || channel === 'broadcast') sendWhatsApp(hint).catch(() => {})
          if (channel === 'telegram' || channel === 'broadcast') sendTelegram(hint).catch(() => {})
        }
      }

      const toolResults = await Promise.all(toolUseBlocks.map(async block => {
        console.log(`\n\n⚙️  ${block.name}(${JSON.stringify(block.input)})`)
        const result = await handleToolCall(block.name, block.input, agentCtx)
        return { type: 'tool_result', tool_use_id: block.id, content: result }
      }))
      messages.push({ role: 'assistant', content: response.content })
      messages.push({ role: 'user', content: toolResults })
      continue
    }

    break
  }

  const fullResponse = responses.join('')

  // Log every interaction regardless of channel, store user message for threading
  logEvent('concierge', channel, fullResponse.slice(0, 200), userMessage)

  if (fullResponse) {
    if (channel === 'whatsapp' || channel === 'broadcast') await sendWhatsApp(fullResponse).catch(e => console.error('WhatsApp send failed:', e.message))
    if (channel === 'telegram' || channel === 'broadcast') await sendTelegram(fullResponse).catch(e => console.error('Telegram send failed:', e.message))
  }

  console.log(`\n\nTokens today: ${getTodayTokens().total_used}`)
}
