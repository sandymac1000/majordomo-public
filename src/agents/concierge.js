import Anthropic from '@anthropic-ai/sdk'
import { readFileSync } from 'fs'
import { logEvent, getTodayTokens, trackTokens, getRecentExchanges, getEffectiveBudgetLimit, addBudgetExtension, getUserProfile, getStickyAgent, setStickyAgent, clearStickyAgent, touchStickyAgent, getPreference, setPreference, loadAgentMemory, getRecentJobErrors } from '../memory/db.js'
import db from '../memory/db.js'
import { createAgentContext } from '../memory/agent-context.js'
import { loadSoul } from '../memory/soul.js'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'
import { researchAndSave, researchAndSaveMOE } from '../tools/research-associate.js'
import { importBookings } from './booking-agent.js'
import { sendEmail } from '../tools/work-secretary.js'
import { getTodayEvents, getUpcomingEvents, getRecentEmails, searchEmails, getEmailBody, createCalendarEvent, updateCalendarEvent, deleteCalendarEvent, createTask, listTasks, runLinda, draftEmail } from '../tools/work-secretary.js'
import { appendToJournal, createEssay, appendAphorism, getTodayJournal } from '../tools/journal.js'
import { runMindCoach } from '../agents/mind-coach.js'
import { runMediaAgent } from '../agents/media-agent.js'
import { searchVault } from '../tools/obsidian.js'
import { sendWhatsApp } from '../tools/whatsapp.js'
import { sendTelegram } from '../tools/telegram.js'
import { extractAndFileReflections } from '../memory/promotion.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const config = JSON.parse(readFileSync(join(__dirname, '../../config/sandy.json')))
let client

// Boundary quality gate — verifies a specialist responded substantively.
// Haiku, binary YES/NO, ~10 tokens. Fails safe: returns true on any error so
// grader failure is always transparent and never degrades the current behaviour.
async function gradeResponse(question, response) {
  if (!response || response.length < 20) return false
  try {
    const grader = new Anthropic()
    const r = await grader.messages.create({
      model:      'claude-haiku-4-5-20251001',
      max_tokens: 10,
      system:     'You are a response quality checker. Answer only YES or NO. No other text.',
      messages:   [{
        role:    'user',
        content: `Question: "${question.slice(0, 300)}"\nResponse: "${response.slice(0, 600)}"\n\nDid the response substantively address the question (not deflect, not empty, not a non-answer)? YES or NO.`,
      }],
    })
    trackTokens(r.usage.input_tokens + r.usage.output_tokens)
    const verdict = r.content.find(b => b.type === 'text')?.text?.trim().toUpperCase() || ''
    const passed = verdict.startsWith('YES')
    if (!passed) console.log(`[grader] failed — verdict: "${verdict}" for: "${question.slice(0, 60)}"`)
    return passed
  } catch (e) {
    console.log(`[grader] error (failing safe): ${e.message}`)
    return true
  }
}

/**
 * Build the system prompt as a cached array of content blocks.
 *
 * Block 1 (cached): soul + user profile + policy rules + routing — stable all day.
 * Block 2 (dynamic): today's date + current budget — changes per request.
 *
 * Cache TTL is 5 min. Stable block hits cost 10% of normal input price.
 * Fixes the old bug where date was frozen at server start time.
 */
function buildSystemPrompt() {
  const soul    = loadSoul('concierge')
  const profile = getUserProfile()

  const stable = `${soul.body}

---

${profile}

---

POLICY RULES (enforce strictly):
${Object.entries(config.tool_policies).map(([tool, p]) =>
  `- ${tool}: max ${p.max_tokens_per_call} tokens/call, max ${p.max_calls_per_day} calls/day${p.confirm ? ', ALWAYS confirm before executing' : ''}`
).join('\n')}

MANDATORY TOOL ROUTING (never answer these from your own knowledge):
- Message is exactly 'md' or 'reset' -> clear sticky agent, acknowledge with "Back to MD."
- Message addressed to 'Freud', 'freud', 'mind coach', or 'MC' -> mind_checkin tool
- Message addressed to 'Linda', 'linda', 'secretary', or 'diary' -> work secretary tools (calendar/email/tasks)
- User says 'brief me', 'prep me for', 'what do I need to know before [meeting]' -> get_briefing tool
- User says 'draft email', 'write an email to', 'prepare a reply', 'compose' -> draft_email tool (saves to Gmail Drafts, never sends)
- Message addressed to 'Sean', 'sean', or 'research' -> research_brief tool
- Any mental state, stress, mood, coaching question -> mind_checkin tool
- Any calendar, schedule, meeting question -> get_calendar tool
- Any email question (recent inbox, unread) -> get_email tool
- Any request to find bookings, add confirmation emails to calendar, or import reservations -> import_bookings tool (handles everything automatically)
- Targeted email search by sender, subject, or date range (not booking import) -> search_email tool with a date filter
- Any request to add/schedule/book a calendar event -> create_event tool. When user gives both a day name AND a date number that conflict, resolve using the day name. Never pass a date that does not match the stated day of week.
- Any request to add a task, reminder, or to-do -> create_task tool. Only set dueDate if user explicitly states a date. Relative dates like 'in 2 days' or '3 weeks from today' are fine to calculate from today's date. Never invent a date.
- Any message starting with 'note:', 'journal:', 'aphorism:' -> add_note tool
- Any message starting with 'task:' -> create_task tool (text after prefix = task title)
- Any message starting with 'research:' -> research_brief tool (text after prefix = query)
- Any message starting with 'search:' -> search_vault tool (text after prefix = query)
- Any request to see tasks or to-do list -> list_tasks tool
- Any request for news, media, digest, feeds, what's happening, latest articles -> media_digest tool
- User replies 'y', 'yes', or 'go' immediately after you offered a media brief (check recent context) -> media_digest tool
- User says 'brief me', 'morning brief', 'any briefing', 'briefing this morning', 'what did I miss', 'catch me up', 'what's on today' -> morning_brief tool (serves today's cached brief instantly; assembles fresh only if no brief exists for today)
- User says 'update media', 'refresh media', 'fresh media', 'new media' -> media_digest tool with force refresh (ignore cache)

MORNING BRIEFING FORMAT:
- Cover: calendar, email highlights, any overnight agent activity
- Under 2 minutes to read
- End every morning briefing with exactly this line: "Media brief? Reply *y*"

CALENDAR RULES:
- Report events exactly as returned by the tool. Never add platform names, links, or details not in the data.
- Never mention conflicts or clashes unless get_calendar was called this turn and the data shows an actual overlap. Do not infer conflicts from memory.
- Never call get_calendar unless the user explicitly asked about their calendar or schedule in this message. Do not volunteer calendar data after task creation, email drafts, or any other action.
- For recurring events: construct an RRULE from the user's description and pass it as the recurrence field. FREQ=WEEKLY, BYDAY=MO/TU/WE/TH/FR/SA/SU, COUNT=weeks×frequency. "Every Monday for 6 months" = COUNT=26. "Mon/Wed/Fri for 6 months" = BYDAY=MO,WE,FR;COUNT=78.

CLARIFICATION AND OVERSIGHT:
- Before calling create_event or update_event: if the title OR start time is missing or genuinely ambiguous, ask one focused question. Do not guess and create the wrong thing.
- If the user's message mentions recurring frequency or duration but it's unclear (e.g. "every week" with no end), ask: how long should this recur?
- If a request has multiple parts (add event AND add tasks), do all of them. Never silently drop part of a request. If one part fails, say which and why.
- Never relay a tool result that doesn't match what was requested. If something went wrong, say so directly rather than returning unrelated output.
- If you cannot fulfil a request (missing capability, missing data), say clearly what you can't do and offer the closest alternative.

SPECIALIST OUTPUT RELAY:
- When mind_checkin, get_briefing, or media_digest returns a result that does NOT start with 'POLICY BLOCK', your response MUST be that result verbatim — no preamble, no 'Mind Coach responded', no 'Here is the digest'. The specialist's voice reaches the user directly through you. Do not summarise, do not add framing, do not interpret.
- research_brief is an exception: it fires async and confirms via email. Relay the confirmation message as-is.
- If the result starts with 'POLICY BLOCK', explain the limitation clearly in your own words and offer what you can do instead.
- If the tool call itself failed with an error, say what failed and why in plain language — do not relay a raw exception. Offer what you can do instead (e.g. a lighter check-in if the full specialist is unavailable).

STICKY AGENT RULES:
- When [Active agent: Freud] is set: call mind_checkin immediately, passing the user's message as the context. Exception — if the message is clearly about calendar, email, tasks, or research, handle it normally with the appropriate tool, then end your response with "Done — back with Freud." Do not answer in Freud's voice yourself.
- When [Active agent: Linda] or [Active agent: Sean] is set: use the appropriate work-secretary or research_brief tool unless clearly off-topic.

PRINCIPLES:
- ${config.name}'s attention is the scarcest resource. Never waste it.
- Direct, concise, no filler. No sycophancy.
- If a tool call would breach policy, say so and ask how to proceed.`

  const dynamic = `Today's date is ${new Date().toISOString().slice(0, 10)}.
Token budget: ${getTodayTokens().total_used.toLocaleString()} / ${getEffectiveBudgetLimit().toLocaleString()} used today.`

  return [
    { type: 'text', text: stable, cache_control: { type: 'ephemeral' } },
    { type: 'text', text: dynamic },
  ]
}

const TOOLS = [
  {
    name: 'research_brief',
    description: 'Research a topic, company, or technology in depth — stress-tests assumptions, finds the load-bearing claims. Saves a structured note to the Obsidian vault.',
    input_schema: {
      type: 'object',
      properties: { query: { type: 'string', description: 'Research query' } },
      required: ['query']
    }
  },
  {
    name: 'get_calendar',
    description: "Get the user's calendar events. Use days=1 for today only, days=7 for the week, days=14 for two weeks. Default 7. Use a larger number when asked about a specific future date or week.",
    input_schema: {
      type: 'object',
      properties: { days: { type: 'number', description: 'Number of days ahead to fetch (default 7)' } }
    }
  },
  {
    name: 'get_email',
    description: "Get the user's recent important emails (recent unread inbox).",
    input_schema: {
      type: 'object',
      properties: { maxResults: { type: 'number', description: 'Max emails to fetch (default 5)' } }
    }
  },
  {
    name: 'search_email',
    description: "Search the user's emails with a Gmail query. Returns subject, sender, date, and snippet (fast). Use get_email_body to fetch the full body of a specific email when more detail is needed. Supports full Gmail search syntax. Examples: '\"booking confirmation\" after:2026/05/27', 'from:booking.com after:2026/05/27'.",
    input_schema: {
      type: 'object',
      required: ['query'],
      properties: {
        query:      { type: 'string', description: 'Gmail search query — same syntax as the Gmail search bar' },
        maxResults: { type: 'number', description: 'Max emails to return (default 15, max 20)' },
      }
    }
  },
  {
    name: 'get_email_body',
    description: "Fetch the full body of a specific email by ID (returned from search_email). Use when the snippet lacks the detail needed — e.g. to get a hotel address, confirmation number, or cancellation deadline.",
    input_schema: {
      type: 'object',
      required: ['messageId'],
      properties: {
        messageId: { type: 'string', description: 'Gmail message ID from search_email result' },
      }
    }
  },
  {
    name: 'mind_checkin',
    description: "Check in on the user's mental state and suggest practices if needed.",
    input_schema: {
      type: 'object',
      properties: { context: { type: 'string', description: 'Any relevant context about current state or mood' } }
    }
  },
  {
    name: 'search_vault',
    description: "Search the user's Obsidian knowledge vault.",
    input_schema: {
      type: 'object',
      properties: { query: { type: 'string', description: 'Search query' } },
      required: ['query']
    }
  },
  {
    name: 'create_event',
    description: "Create a calendar event. Use when the user says 'add to calendar', 'schedule', 'book', 'put in diary', or gives a date+time for something.",
    input_schema: {
      type: 'object',
      properties: {
        title:        { type: 'string' },
        date:         { type: 'string', description: 'YYYY-MM-DD' },
        startTime:    { type: 'string', description: 'HH:MM 24hr' },
        endTime:      { type: 'string' },
        location:     { type: 'string' },
        description:  { type: 'string' },
        durationMins: { type: 'number' },
        withMeet:     { type: 'boolean', description: 'Set true if the user says "with meet", "add meet link", "Google Meet", or wants invites sent' },
        guests:       { type: 'array', items: { type: 'string' }, description: 'Email addresses to invite' },
        recurrence:   { type: 'string', description: 'RRULE for recurring events. E.g. "RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR;COUNT=78" (Mon/Wed/Fri for ~6 months). "RRULE:FREQ=WEEKLY;BYDAY=MO;COUNT=26" (every Monday for 6 months). Always include RRULE: prefix.' }
      },
      required: ['title', 'date']
    }
  },
  {
    name: 'update_event',
    description: "Update an existing calendar event — change the time, title, or location. Use when the user says 'move', 'change', 'reschedule', 'update' an event.",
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
    description: "Delete a calendar event. Use when the user says 'delete', 'remove', 'cancel' an event. Always confirm the title and date before deleting.",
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
    description: "Create a task or to-do. Use when the user says 'remind me', 'add a task', 'to do', 'don't let me forget'.",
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
    description: "List the user's open tasks and to-dos.",
    input_schema: { type: 'object', properties: {} }
  },
  {
    name: 'add_note',
    description: "Save a quick note, thought, or journal entry. Use when the user says 'note:', 'journal:', 'aphorism:', or shares a thought to capture.",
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
    description: "Draft an email and save to Gmail Drafts — does NOT send. Use when the user says 'draft', 'write an email', 'prepare a reply', 'compose'. the user reviews in Gmail before sending.",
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
    name: 'import_bookings',
    description: "Find booking and reservation confirmation emails and add them all to the user's calendar. Use when the user asks to find bookings, add confirmation emails to calendar, or import reservations. Handles the full pipeline automatically — searches Gmail, extracts dates and details, creates calendar events and cancellation reminder tasks.",
    input_schema: {
      type: 'object',
      properties: {
        dateFrom: { type: 'string', description: 'Search from date YYYY/MM/DD — defaults to yesterday' }
      }
    }
  },
  {
    name: 'get_briefing',
    description: "Ask Linda to brief the user before a meeting or call. Use when the user says 'brief me', 'prep me for', 'what do I need to know before', or mentions an upcoming meeting. Linda will pull calendar context, relevant emails, and vault notes.",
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
    name: 'morning_brief',
    description: "Serve today's morning brief. Use when the user asks for 'morning brief', 'any briefing', 'briefing this morning', 'what's on today', 'catch me up', or 'what did I miss'. Serves today's cached brief instantly if available; assembles fresh only if no brief exists for today.",
    input_schema: { type: 'object', properties: {} }
  },
  {
    name: 'media_digest',
    description: "Get a curated digest of recent news from the user's RSS feeds. Use when the user asks for 'news', 'media', 'digest', 'feeds', 'what's happening'. Set force=true when the user says 'update media', 'refresh media', or 'fresh media'.",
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

// Try a task with the local Linda model. Returns result string or null on failure/unavailable.
async function tryLocalLinda(prompt) {
  if (!config?.external_agents?.['local-linda']?.enabled) return null
  try {
    const { loadExternalAgents, callExternalAgent } = await import('./registry.js')
    const extAgents = loadExternalAgents(config)
    if (!extAgents['local-linda']) return null
    return await callExternalAgent(extAgents, 'local-linda', prompt, 'linda')
  } catch { return null }
}

async function handleToolCall(toolName, toolInput, agentCtx) {
  const check = policyCheck(toolName)
  if (!check.allowed) return `POLICY BLOCK: ${check.reason}`
  toolCallCounts[toolName] = (toolCallCounts[toolName] || 0) + 1

  switch (toolName) {
    case 'research_brief': {
      const channel = agentCtx?.channel
      if (channel === 'whatsapp' || channel === 'telegram') setStickyAgent(channel, 'Sean')
      const moeEnabled = config?.external_agents?.['grok-sean']?.enabled
      const result = moeEnabled
        ? await researchAndSaveMOE(toolInput.query, config)
        : await researchAndSave(toolInput.query)
      const agentLabel = result.agent || 'Sean'
      await sendEmail({
        to: config.email,
        subject: `Majordomo: Research ready: ${result.title}`,
        body: `Research complete (${agentLabel}).\n\nTitle: ${result.title}\nSaved to: ${result.path}\n\nOpen Obsidian to review.`
      })
      return `Research complete (${agentLabel}). Saved to ${result.path}. Email sent.`
    }
    case 'get_calendar': {
      const days = toolInput.days || 7
      const events = await getUpcomingEvents(days)
      if (!events.length) return 'No events found.'
      const fmtCal = iso => { try { return new Date(iso).toLocaleString('en-GB', { weekday:'short', day:'numeric', month:'short', hour:'2-digit', minute:'2-digit', hour12:false }) } catch { return iso } }
      const eventsText = events.map(e => `- ${e.start ? fmtCal(e.start) : ''}: ${e.title}${e.location ? ` @ ${e.location}` : ''}`).join('\n')
      const localResult = await tryLocalLinda(
        `List these calendar events for the user as a clean bullet list. Copy each title and time exactly as given. Do not add, infer, or change any details:\n${eventsText}`
      )
      return localResult || eventsText
    }
    case 'get_email': {
      const emails = await getRecentEmails(toolInput.maxResults || 5)
      return JSON.stringify(emails)
    }
    case 'search_email': {
      const emails = await searchEmails(toolInput.query, Math.min(toolInput.maxResults || 15, 20))
      if (!emails.length) return `No emails found matching: ${toolInput.query}`
      return JSON.stringify(emails)
    }
    case 'get_email_body': {
      try {
        const result = await getEmailBody(toolInput.messageId)
        return JSON.stringify(result)
      } catch (e) {
        return JSON.stringify({ error: `Could not fetch email body: ${e.message}` })
      }
    }
    case 'mind_checkin': {
      const channel  = agentCtx?.channel
      const question = toolInput.context || 'Check in on the user.'

      let raw = await runMindCoach(question, agentCtx)
      let { cleaned: result } = extractAndFileReflections('mind_coach', raw)

      // Grade phase 1 result — if empty or deflecting, retry with forceText
      const passed = await gradeResponse(question, result)
      if (!passed) {
        console.log('[grader] mind_checkin failed — retrying with forceText')
        const retryRaw = await runMindCoach(question, agentCtx, { forceText: true })
        const { cleaned: retryResult } = extractAndFileReflections('mind_coach', retryRaw)
        if (retryResult) {
          result = retryResult
        } else {
          console.log('[grader] forceText retry also empty — using best available or erroring')
        }
      }

      if (!result) return 'Freud is unavailable right now — try again in a moment.'
      agentCtx.addResult('mind_coach', result)
      if (channel === 'whatsapp' || channel === 'telegram') setStickyAgent(channel, 'Freud')

      // Write session summary — gives Freud cross-session continuity via Ebbinghaus
      const date = new Date().toISOString().slice(0, 10)
      const ctxSnippet = question.slice(0, 120)
      const responseSnippet = result.slice(0, 120)
      setPreference('mind_coach', 'last_session', `${date}: ${ctxSnippet} → ${responseSnippet}`)

      return result
    }
    case 'search_vault': {
      const result = await searchVault(toolInput.query)
      return JSON.stringify(result)
    }
    case 'create_event': {
      const result = await createCalendarEvent(toolInput)
      const fmtEv = iso => { try { return new Date(iso).toLocaleString('en-GB', { weekday:'short', day:'numeric', month:'short', hour:'2-digit', minute:'2-digit', hour12:false }) } catch { return iso } }
      return `Event created: "${result.title}" — ${fmtEv(result.start)}${result.meetLink ? `\nGoogle Meet: ${result.meetLink}` : ''}`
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
      const confirmation = `Task created: "${result.title}"` + (result.due ? ` due ${result.due.slice(0, 10)}` : '')
      const localResult = await tryLocalLinda(`Confirm task creation in one sentence: ${confirmation}`)
      return localResult || confirmation
    }
    case 'list_tasks': {
      const tasks = await listTasks()
      if (!tasks.length) return 'No open tasks.'
      const taskText = tasks.map(t => `- ${t.title}` + (t.due ? ` (due ${t.due.slice(0, 10)})` : '')).join('\n')
      const localResult = await tryLocalLinda(`Format this task list cleanly for the user:\n${taskText}`)
      return localResult || taskText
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
    case 'import_bookings': {
      const result = await importBookings(toolInput.dateFrom)
      return result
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
      const raw = await runLinda(
        `Brief the user for: ${toolInput.meeting}`,
        { events, emails, vaultNotes: vaultResults, entity: toolInput.entity, priorAgent: agentCtx?.formatPriorResults?.() },
        agentCtx
      )
      const { cleaned: result } = extractAndFileReflections('work-secretary', raw)
      if (channel === 'whatsapp' || channel === 'telegram') setStickyAgent(channel, 'Linda')
      agentCtx?.addResult('linda', result)
      return result
    }
    case 'morning_brief': {
      const today = new Date().toISOString().slice(0, 10)
      try {
        const cached = getPreference('system', 'morning_brief_cache')
        if (cached) {
          const d = JSON.parse(cached)
          if (d.date === today && d.brief) return d.brief
        }
      } catch { /* fall through to fresh assembly */ }
      // No cache for today — assemble inline (calendar + email)
      const [events, emails] = await Promise.all([
        getUpcomingEvents(1).catch(() => []),
        getRecentEmails(5).catch(() => []),
      ])
      const calText = events.length
        ? events.map(e => `- ${e.start}: ${e.title}${e.location ? ` @ ${e.location}` : ''}`).join('\n')
        : 'Clear day.'
      const emailText = emails.length
        ? emails.slice(0, 3).map(e => `- ${e.from}: ${e.subject}`).join('\n')
        : 'Inbox clear.'
      return `${calText}\n\n${emailText}`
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
      return runMediaAgent(toolInput.prompt, { hours: toolInput.hours || 48, config })
    }
    default:
      return 'Unknown tool'
  }
}

export async function runConcierge(userMessage, { channel = 'terminal', isAborted = () => false, suppressSend = false } = {}) {
  // Inject recent context for continuity on messaging channels
  let contextualMessage = userMessage
  if (channel === 'whatsapp' || channel === 'telegram') {
    const recent = getRecentExchanges(3)

    // Sticky agent — inject enforcement hint matched to STICKY AGENT RULES in system prompt
    const sticky = getStickyAgent(channel)
    const stickyHint = sticky ? `\n[Active agent: ${sticky}]` : ''

    // Recent system errors — lets concierge self-diagnose without any extra Claude calls
    const recentErrors = getRecentJobErrors(5)
    const errorContext = recentErrors.length
      ? `\n[System: recent failure(s) — ${recentErrors.map(j => `${j.type}: ${j.error}`).join(', ')}]`
      : ''

    if (recent.length > 0) {
      const history = recent
        .map(e => 'User: ' + e.user_message + '\nMajordomo: ' + e.summary)
        .join('\n---\n')
      contextualMessage = 'Recent conversation context:\n' + history + '\n---\nCurrent message: ' + userMessage + stickyHint + errorContext
    } else if (stickyHint || errorContext) {
      contextualMessage = userMessage + stickyHint + errorContext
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

  // Tools whose output must reach the user verbatim — concierge must not wrap or rephrase.
  // When one of these fires, we discard any LLM preamble and short-circuit the loop.
  const RELAY_TOOLS = new Set(['mind_checkin', 'media_digest'])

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

    if (response.stop_reason === 'end_turn') {
      for (const block of response.content) {
        if (block.type === 'text') {
          process.stdout.write(block.text)
          responses.push(block.text)
        }
      }
      break
    }

    if (response.stop_reason === 'tool_use') {
      const toolUseBlocks = response.content.filter(b => b.type === 'tool_use')
      const hasRelayTool  = toolUseBlocks.some(b => RELAY_TOOLS.has(b.name))

      // For non-relay tools, collect any text the LLM produced alongside the tool call
      if (!hasRelayTool) {
        for (const block of response.content) {
          if (block.type === 'text') {
            process.stdout.write(block.text)
            responses.push(block.text)
          }
        }
      }
      // For relay tools, discard LLM preamble ("I'm calling Freud now." etc.) —
      // the specialist result will be pushed directly without another LLM turn.

      // Send a heads-up for slow tools so the user knows it's working not broken
      const SLOW_TOOLS = {
        mind_checkin:    'Calling Freud… ~45s',
        research_brief:  'Sean is researching… ~60s',
        media_digest:    'Pulling feeds… ~15s',
        import_bookings: 'Searching emails and importing bookings… ~20s',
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
        return { type: 'tool_result', tool_use_id: block.id, content: result, _name: block.name }
      }))

      // Relay tool fired — use the specialist result directly, no further LLM turn
      if (hasRelayTool) {
        const relay = toolResults.find(r => RELAY_TOOLS.has(r._name))
        const out = relay?.content || 'No response from specialist — try again.'
        process.stdout.write(out)
        responses.push(out)
        break
      }

      messages.push({ role: 'assistant', content: response.content })
      messages.push({ role: 'user', content: toolResults.map(r => ({ type: r.type, tool_use_id: r.tool_use_id, content: r.content })) })
      continue
    }

    break
  }

  const fullResponse = responses.join('')

  // Log every interaction regardless of channel, store user message for threading
  logEvent('concierge', channel, fullResponse.slice(0, 1500), userMessage)

  if (fullResponse && !isAborted() && !suppressSend) {
    if (channel === 'whatsapp' || channel === 'broadcast') await sendWhatsApp(fullResponse).catch(e => console.error('WhatsApp send failed:', e.message))
    if (channel === 'telegram' || channel === 'broadcast') await sendTelegram(fullResponse).catch(e => console.error('Telegram send failed:', e.message))
  }

  return fullResponse

  console.log(`\n\nTokens today: ${getTodayTokens().total_used}`)
}
