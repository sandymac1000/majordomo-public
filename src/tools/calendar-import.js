/**
 * calendar-import.js — Calendar PDF/image → Google Calendar
 *
 * Flow:
 *   1. Claude Vision reads the calendar document (PDF or image)
 *      and extracts entries as structured JSON
 *   2. For each entry with a named entity/person: vault search
 *   3. Linda filters vault context to one sentence max — or nothing
 *   4. Create Google Calendar events (clean or with minimal context)
 *
 * Sandy's rule: high-order inference only. No data dumps in descriptions.
 * If Linda can't say something genuinely useful in one sentence, leave it blank.
 */

import Anthropic           from '@anthropic-ai/sdk'
import { loadSoul }        from '../memory/soul.js'
import { getSandyProfile, trackTokens, logEvent } from '../memory/db.js'
import { searchVault }     from './obsidian.js'
import { createCalendarEvent, runLinda } from './work-secretary.js'
import { findOrCreateFromCalendar } from './people.js'

const client = new Anthropic()

const EXTRACT_PROMPT = `Extract all calendar entries from this document. Today is ${new Date().toISOString().slice(0,10)}.

Return ONLY a valid JSON array, no other text. Every entry MUST have a valid title and date:
[
  {
    "title": "Meeting title",
    "date": "YYYY-MM-DD",
    "startTime": "HH:MM",
    "endTime": "HH:MM",
    "location": "location or null",
    "attendees": ["Name1", "Name2"],
    "entities": ["CompanyName", "PersonName"]
  }
]

CRITICAL RULES:
- title must be a real meeting name — never null, never undefined, never empty
- date MUST be in YYYY-MM-DD format — if document shows "Mon 28 Apr" use "2026-04-28"
- If document shows day names or short dates like "28 Apr", calculate the full year based on context
- If the document is for a specific week, all dates should be in that week
- startTime/endTime: HH:MM 24h format, or null if all-day event
- entities: company names and people mentioned
- SKIP entries that are blank, headers, or not actual meetings
- NEVER include an entry if you cannot determine both title AND date`

/**
 * Ask Linda whether vault context is worth a one-liner for a calendar entry.
 * Returns a single sentence or null — never a dump.
 */
async function filterContextWithLinda(eventTitle, vaultNotes) {
  if (!vaultNotes?.length) return null

  const notesSummary = vaultNotes.slice(0, 3).map(n => `- ${n.name}: ${n.excerpt || '(no excerpt)'}`).join('\n')

  const result = await runLinda(
    `For the calendar entry "${eventTitle}", I found these vault notes:\n\n${notesSummary}\n\nWrite ONE sentence of genuinely useful context to add to this event — something Sandy would want to know walking in. If there's nothing material worth saying, reply with exactly: NOTHING`,
    {}
  ).catch(() => null)

  if (!result || result.trim() === 'NOTHING' || result.trim().toUpperCase().includes('NOTHING')) return null
  return result.trim()
}

/**
 * Phase 1: Extract calendar entries from PDF/image — no Google Calendar writes.
 * Returns entries for Sandy to review before committing.
 */
export async function extractCalendarEntries(buffer, mimeType = 'application/pdf') {
  logEvent('linda', 'calendar_extract_start', `Extracting ${mimeType}`)

  const extractResponse = await client.messages.create({
    model:      'claude-sonnet-4-6',
    max_tokens: 2000,
    messages: [{
      role: 'user',
      content: [
        { type: 'document', source: { type: 'base64', media_type: mimeType, data: buffer.toString('base64') } },
        { type: 'text', text: EXTRACT_PROMPT },
      ],
    }],
  })

  trackTokens(extractResponse.usage.input_tokens + extractResponse.usage.output_tokens)

  const raw = extractResponse.content[0]?.text?.trim()
  let entries = []
  try {
    const jsonMatch = raw.match(/\[[\s\S]*\]/)
    entries = JSON.parse(jsonMatch?.[0] || raw)
  } catch (e) {
    throw new Error(`Could not parse calendar entries: ${e.message}`)
  }

  // Validate entries — filter out bad ones but return both valid and rejected
  const valid = [], rejected = []
  for (const e of entries) {
    if (!e.title || e.title === 'undefined' || e.title === 'null') { rejected.push({ ...e, reason: 'no title' }); continue }
    if (!e.date?.match(/^\d{4}-\d{2}-\d{2}$/)) { rejected.push({ ...e, reason: `invalid date: ${e.date}` }); continue }
    const yr = new Date(e.date).getFullYear()
    if (yr < 2020 || yr > 2030) { rejected.push({ ...e, reason: `implausible year: ${yr}` }); continue }
    valid.push(e)
  }

  logEvent('linda', 'calendar_extract_done', `${valid.length} valid, ${rejected.length} rejected`)
  return { entries: valid, rejected }
}

/**
 * Phase 2: Confirm and create events in Google Calendar.
 * Takes reviewed entries (possibly edited by Sandy) and creates them.
 */
export async function confirmCalendarImport(entries, agentCtx = null) {
  logEvent('linda', 'calendar_import_start', `Creating ${entries.length} events`)

  const results = []
  let created = 0, skipped = 0

  for (const entry of entries) {
    try {
      let description = null
      const entitiesToSearch = [...(entry.entities || []), ...(entry.attendees || [])]
        .filter(Boolean).filter(e => e.length > 2).slice(0, 3)

      if (entitiesToSearch.length) {
        for (const entity of entitiesToSearch) {
          const notes = await searchVault(entity).catch(() => [])
          if (notes?.length) {
            description = await filterContextWithLinda(entry.title, notes)
            if (description) break
          }
        }
      }

      const event = await createCalendarEvent({
        title: entry.title, date: entry.date,
        startTime: entry.startTime, endTime: entry.endTime,
        location: entry.location, description: description || undefined,
      })

      // People graph — auto-create person notes for named attendees
      const people = [...(entry.entities || []), ...(entry.attendees || [])]
        .filter(Boolean).filter(e => e.length > 2)
      for (const name of people) {
        findOrCreateFromCalendar(name, entry.title, entry.date).catch(() => {})
      }

      results.push({ entry, description, calendarId: event.id })
      created++
    } catch (e) {
      console.warn(`Skipped "${entry.title}": ${e.message}`)
      skipped++
    }
  }

  logEvent('linda', 'calendar_import_done', `Created ${created}, skipped ${skipped}`)
  return { created, skipped, events: results, summary: formatSummary(results, skipped) }
}

/**
 * Import a calendar PDF or image into Google Calendar (one-shot, legacy).
 * Prefer extractCalendarEntries + confirmCalendarImport for preview flow.
 */
export async function importCalendar(buffer, mimeType = 'application/pdf', agentCtx = null) {
  logEvent('linda', 'calendar_import_start', `Importing ${mimeType}`)

  // Step 1: Vision extraction
  console.log('📅 Extracting calendar entries via Claude Vision...')

  const extractResponse = await client.messages.create({
    model:      'claude-sonnet-4-6',
    max_tokens: 2000,
    messages: [{
      role: 'user',
      content: [
        {
          type:   'document',
          source: {
            type:       'base64',
            media_type: mimeType,
            data:       buffer.toString('base64'),
          },
        },
        { type: 'text', text: EXTRACT_PROMPT },
      ],
    }],
  })

  trackTokens(extractResponse.usage.input_tokens + extractResponse.usage.output_tokens)

  const raw = extractResponse.content[0]?.text?.trim()
  let entries = []
  try {
    const jsonMatch = raw.match(/\[[\s\S]*\]/)
    entries = JSON.parse(jsonMatch?.[0] || raw)
  } catch (e) {
    throw new Error(`Calendar extraction failed — could not parse entries: ${e.message}`)
  }

  if (!entries.length) return { created: 0, skipped: 0, events: [] }
  console.log(`📅 Extracted ${entries.length} entries`)

  // Step 2-4: Enrich and create
  const results = []
  let created = 0, skipped = 0

  for (const entry of entries) {
    try {
      // Strict validation — skip anything with missing/invalid title or date
      if (!entry.title || entry.title === 'undefined' || entry.title === 'null') {
        console.warn(`Skipping entry with no title`)
        skipped++; continue
      }
      if (!entry.date || !entry.date.match(/^\d{4}-\d{2}-\d{2}$/)) {
        console.warn(`Skipping "${entry.title}" — invalid date: ${entry.date}`)
        skipped++; continue
      }
      const dateCheck = new Date(entry.date)
      if (isNaN(dateCheck.getTime()) || dateCheck.getFullYear() < 2020 || dateCheck.getFullYear() > 2030) {
        console.warn(`Skipping "${entry.title}" — implausible date: ${entry.date}`)
        skipped++; continue
      }

      // Vault search for named entities
      let description = null
      const entitiesToSearch = [...(entry.entities || []), ...(entry.attendees || [])]
        .filter(Boolean)
        .filter(e => e.length > 2)
        .slice(0, 3) // cap at 3 to avoid token bloat

      if (entitiesToSearch.length) {
        // Search for first entity that has vault notes
        for (const entity of entitiesToSearch) {
          const notes = await searchVault(entity).catch(() => [])
          if (notes?.length) {
            description = await filterContextWithLinda(entry.title, notes)
            if (description) break // stop at first useful context
          }
        }
      }

      // Create the calendar event
      const event = await createCalendarEvent({
        title:       entry.title,
        date:        entry.date,
        startTime:   entry.startTime,
        endTime:     entry.endTime,
        location:    entry.location,
        description: description || undefined,  // undefined = no description field
      })

      results.push({ entry, description, calendarId: event.id })
      created++
      console.log(`✅ Created: ${entry.title} on ${entry.date}${description ? ' (+ context)' : ''}`)

    } catch (e) {
      console.warn(`⚠️  Skipped "${entry.title}": ${e.message}`)
      skipped++
    }
  }

  logEvent('linda', 'calendar_import_done', `Created ${created}, skipped ${skipped}`)

  return {
    created,
    skipped,
    events: results,
    summary: formatSummary(results, skipped),
  }
}

function formatSummary(results, skipped) {
  const withContext = results.filter(r => r.description).length
  const lines = [
    `📅 Linda imported ${results.length} events to Google Calendar${skipped ? ` (${skipped} skipped)` : ''}:\n`,
  ]
  // Always list all events
  results.forEach(r => {
    const time = r.entry.startTime ? ` ${r.entry.startTime}${r.entry.endTime ? '–' + r.entry.endTime : ''}` : ''
    const ctx  = r.description ? `\n   ↳ ${r.description}` : ''
    lines.push(`• ${r.entry.date}${time} — ${r.entry.title}${ctx}`)
  })
  if (withContext === 0) lines.push('\nNo vault context added — events are clean.')
  return lines.join('\n')
}
