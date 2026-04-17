/**
 * work-secretary.js
 * Calendar reads + writes, Gmail, Google Tasks
 * + runLinda() — Linda as a proper agent with her own voice
 */

import { google }       from 'googleapis'
import { authorize }    from './google-auth.js'
import Anthropic        from '@anthropic-ai/sdk'
import { loadSoul }     from '../memory/soul.js'
import { getSandyProfile, trackTokens, logEvent } from '../memory/db.js'
import { formatPeopleContext } from './people.js'

let lindaClient

// --- Calendar reads (existing) ---

export async function getTodayEvents() {
  const auth = await authorize()
  const calendar = google.calendar({ version: 'v3', auth })
  const now = new Date()
  const endOfDay = new Date(now)
  endOfDay.setHours(23, 59, 59, 999)

  const res = await calendar.events.list({
    calendarId: 'primary',
    timeMin: now.toISOString(),
    timeMax: endOfDay.toISOString(),
    singleEvents: true,
    orderBy: 'startTime',
  })

  return (res.data.items || []).map(e => ({
    title: e.summary,
    start: e.start?.dateTime || e.start?.date,
    end: e.end?.dateTime || e.end?.date,
    location: e.location,
    description: e.description,
  }))
}

export async function getUpcomingEvents(days = 7) {
  const auth = await authorize()
  const calendar = google.calendar({ version: 'v3', auth })
  const now = new Date()
  const end = new Date(now)
  end.setDate(end.getDate() + days)

  const res = await calendar.events.list({
    calendarId: 'primary',
    timeMin: now.toISOString(),
    timeMax: end.toISOString(),
    singleEvents: true,
    orderBy: 'startTime',
    maxResults: 20,
  })

  return (res.data.items || []).map(e => ({
    title: e.summary,
    start: e.start?.dateTime || e.start?.date,
    end: e.end?.dateTime || e.end?.date,
    location: e.location,
  }))
}

// --- Calendar writes (new) ---

export async function createCalendarEvent({ title, date, startTime, endTime, location, description, durationMins = 60 }) {
  const auth = await authorize()
  const calendar = google.calendar({ version: 'v3', auth })

  // Parse date + time into ISO strings
  const start = new Date(`${date}T${startTime || '09:00'}:00`)
  const end = endTime
    ? new Date(`${date}T${endTime}:00`)
    : new Date(start.getTime() + durationMins * 60000)

  const event = {
    summary: title,
    location,
    description,
    start: { dateTime: start.toISOString(), timeZone: 'Europe/London' },
    end: { dateTime: end.toISOString(), timeZone: 'Europe/London' },
  }

  const res = await calendar.events.insert({ calendarId: 'primary', resource: event })
  return {
    id: res.data.id,
    title: res.data.summary,
    start: res.data.start.dateTime,
    link: res.data.htmlLink,
  }
}

export async function updateCalendarEvent({ searchTitle, date, newTitle, newDate, newStartTime, newEndTime, newLocation }) {
  const auth = await authorize()
  const calendar = google.calendar({ version: 'v3', auth })

  // Find the event by searching around the given date (±3 days)
  const around = new Date(date || new Date())
  const min = new Date(around); min.setDate(min.getDate() - 3)
  const max = new Date(around); max.setDate(max.getDate() + 3)

  const res = await calendar.events.list({
    calendarId: 'primary', timeMin: min.toISOString(), timeMax: max.toISOString(),
    singleEvents: true, q: searchTitle,
  })

  const match = (res.data.items || []).find(e =>
    e.summary?.toLowerCase().includes(searchTitle.toLowerCase())
  )
  if (!match) throw new Error(`No event found matching "${searchTitle}" near ${date}`)

  const patch = {}
  if (newTitle) patch.summary = newTitle
  if (newLocation) patch.location = newLocation
  if (newDate || newStartTime) {
    const d = newDate || (match.start.dateTime || match.start.date).slice(0, 10)
    const t = newStartTime || (match.start.dateTime || '').slice(11, 16) || '09:00'
    patch.start = { dateTime: new Date(`${d}T${t}:00`).toISOString(), timeZone: 'Europe/London' }
  }
  if (newDate || newEndTime) {
    const d = newDate || (match.end.dateTime || match.end.date).slice(0, 10)
    const t = newEndTime || (match.end.dateTime || '').slice(11, 16) || '10:00'
    patch.end = { dateTime: new Date(`${d}T${t}:00`).toISOString(), timeZone: 'Europe/London' }
  }

  const updated = await calendar.events.patch({ calendarId: 'primary', eventId: match.id, resource: patch })
  return { id: updated.data.id, title: updated.data.summary, start: updated.data.start.dateTime }
}

export async function deleteCalendarEvent({ searchTitle, date }) {
  const auth = await authorize()
  const calendar = google.calendar({ version: 'v3', auth })

  const around = new Date(date || new Date())
  const min = new Date(around); min.setDate(min.getDate() - 3)
  const max = new Date(around); max.setDate(max.getDate() + 3)

  const res = await calendar.events.list({
    calendarId: 'primary', timeMin: min.toISOString(), timeMax: max.toISOString(),
    singleEvents: true, q: searchTitle,
  })

  const match = (res.data.items || []).find(e =>
    e.summary?.toLowerCase().includes(searchTitle.toLowerCase())
  )
  if (!match) throw new Error(`No event found matching "${searchTitle}" near ${date}`)

  await calendar.events.delete({ calendarId: 'primary', eventId: match.id })
  return { deleted: true, title: match.summary, date: (match.start.dateTime || match.start.date).slice(0, 10) }
}

// --- Google Tasks (new) ---

export async function createTask({ title, notes, dueDate }) {
  const auth = await authorize()
  const tasks = google.tasks({ version: 'v1', auth })

  // Get or create default task list
  const listsRes = await tasks.tasklists.list()
  const taskListId = listsRes.data.items?.[0]?.id || '@default'

  const task = {
    title,
    notes,
    due: dueDate ? new Date(dueDate).toISOString() : undefined,
  }

  const res = await tasks.tasks.insert({ tasklist: taskListId, resource: task })
  return {
    id: res.data.id,
    title: res.data.title,
    due: res.data.due,
  }
}

export async function listTasks() {
  const auth = await authorize()
  const tasks = google.tasks({ version: 'v1', auth })

  const listsRes = await tasks.tasklists.list()
  const taskListId = listsRes.data.items?.[0]?.id || '@default'

  const res = await tasks.tasks.list({
    tasklist: taskListId,
    showCompleted: false,
    maxResults: 20,
  })

  return (res.data.items || []).map(t => ({
    id: t.id,
    title: t.title,
    notes: t.notes,
    due: t.due,
  }))
}

// --- Gmail (existing) ---

export async function getRecentEmails(maxResults = 5) {
  const auth = await authorize()
  const gmail = google.gmail({ version: 'v1', auth })

  const res = await gmail.users.messages.list({
    userId: 'me',
    maxResults,
    q: 'is:unread -category:promotions -category:social',
  })

  const messages = res.data.messages || []
  const details = await Promise.all(messages.map(async m => {
    const msg = await gmail.users.messages.get({ userId: 'me', id: m.id, format: 'metadata',
      metadataHeaders: ['From', 'Subject', 'Date'] })
    const headers = msg.data.payload.headers
    const get = name => headers.find(h => h.name === name)?.value || ''
    return { from: get('From'), subject: get('Subject'), date: get('Date'), snippet: msg.data.snippet }
  }))

  return details
}

/**
 * Save a draft email to Gmail Drafts (does not send).
 * Sandy reviews in Gmail before sending.
 * Use when Sandy says "draft", "write an email", "prepare a reply".
 */
export async function draftEmail({ to, subject, body }) {
  const auth  = await authorize()
  const gmail = google.gmail({ version: 'v1', auth })

  const raw = Buffer.from(
    `To: ${to}\r\nSubject: ${subject}\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${body}`
  ).toString('base64url')

  const res = await gmail.users.drafts.create({
    userId:   'me',
    resource: { message: { raw } },
  })
  return { drafted: true, to, subject, draftId: res.data.id }
}

export async function sendEmail({ to, subject, body }) {
  const auth = await authorize()
  const gmail = google.gmail({ version: 'v1', auth })

  const raw = Buffer.from(
    `To: ${to}\r\nSubject: ${subject}\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${body}`
  ).toString('base64url')

  await gmail.users.messages.send({ userId: 'me', resource: { raw } })
  return { sent: true, to, subject }
}

/**
 * runLinda — Linda as a proper agent with her own voice.
 *
 * Called when Sandy needs Linda's judgment, not just tool execution.
 * Examples: pre-call briefing, email triage summary, calendar prep.
 *
 * For bare tool calls (createCalendarEvent etc.) Linda's soul isn't needed —
 * those are pure execution. Linda's voice matters when she's synthesising,
 * filtering, or briefing.
 *
 * @param {string} task    — what the user needs ("brief me before the board call")
 * @param {object} context — data Linda should work from { events, emails, vaultNotes }
 * @param {object} agentCtx — AgentContext for budget tracking
 */
export async function runLinda(task, context = {}, agentCtx = null) {
  console.log('\n📋 Linda initialising...')

  const soul    = loadSoul('work-secretary')
  const profile = getSandyProfile()

  // Build context summary for Linda
  const contextParts = []
  if (context.events?.length)     contextParts.push(`CALENDAR:\n${context.events.map(e => `- ${e.start}: ${e.title}`).join('\n')}`)
  if (context.emails?.length)     contextParts.push(`INBOX:\n${context.emails.map(e => `- ${e.from}: ${e.subject}`).join('\n')}`)
  if (context.vaultNotes?.length) contextParts.push(`VAULT NOTES:\n${context.vaultNotes.map(n => `- ${n.name}`).join('\n')}`)
  if (context.priorAgent)         contextParts.push(`CONTEXT FROM TEAM:\n${context.priorAgent}`)

  // People graph — pull known contacts for entity if briefing for a meeting
  if (context.entity) {
    const people = await formatPeopleContext(context.entity).catch(() => null)
    if (people) contextParts.push(people)
  }

  const system = [
    { type: 'text', text: `${soul.body}\n\n---\n\n${profile}`, cache_control: { type: 'ephemeral' } },
    { type: 'text', text: `Today's date is ${new Date().toISOString().slice(0, 10)}.` },
  ]

  lindaClient = lindaClient || new Anthropic()
  const response = await lindaClient.messages.create({
    model:      soul.model,
    max_tokens: soul.max_tokens,
    system,
    messages:   [{
      role:    'user',
      content: contextParts.length
        ? `${task}\n\n---\n\n${contextParts.join('\n\n')}`
        : task,
    }],
  })

  const tokens = response.usage.input_tokens + response.usage.output_tokens
  trackTokens(tokens)

  const text = response.content[0]?.text?.trim() || ''
  logEvent('work_secretary', 'linda', text.slice(0, 200), task)
  console.log('\n📋 Linda done.')
  return text
}
