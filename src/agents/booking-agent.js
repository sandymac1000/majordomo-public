/**
 * booking-agent.js
 *
 * Dedicated pipeline for importing booking confirmation emails into Google Calendar.
 *
 * Flow:
 *   1. Two parallel Gmail metadata searches
 *   2. Deduplicate by message ID
 *   3. For booking.com emails only: fetch body SEQUENTIALLY (not parallel) — one at a time,
 *      4s timeout each, fall back to snippet on failure. Sequential avoids connection pressure.
 *   4. Single Sonnet call extracts structured booking data from enriched content
 *   5. Programmatic calendar event + task creation
 *   6. Return summary string for Linda to relay
 */

import Anthropic from '@anthropic-ai/sdk'
import { searchEmails, getEmailBody, createCalendarEvent, createTask } from '../tools/work-secretary.js'
import { trackTokens } from '../memory/db.js'

// Providers whose email snippets omit booking dates — need body fetch
const NEEDS_BODY = ['booking.com']
const needsBody = email => NEEDS_BODY.some(d => email.from.toLowerCase().includes(d))

export async function importBookings(dateFrom) {
  const yesterday = dateFrom
    || new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10).replace(/-/g, '/')

  // 1. Two parallel Gmail metadata searches
  console.log(`[booking-agent] searching from ${yesterday}`)
  const [phraseResults, bookingComResults] = await Promise.all([
    searchEmails(`"booking confirmation" OR "reservation confirmation" after:${yesterday}`, 15),
    searchEmails(`from:booking.com after:${yesterday}`, 15),
  ])

  // 2. Deduplicate by message ID
  const seen = new Set()
  const allEmails = [...phraseResults, ...bookingComResults].filter(e => {
    if (seen.has(e.id)) return false
    seen.add(e.id)
    return true
  })

  console.log(`[booking-agent] ${allEmails.length} unique emails found`)
  if (!allEmails.length) return 'No booking confirmations found in the last 24 hours.'

  // 3. Sequential body fetch for providers where snippet lacks dates
  const enriched = []
  for (const email of allEmails) {
    if (needsBody(email)) {
      console.log(`[booking-agent] fetching body: ${email.subject}`)
      try {
        const result = await Promise.race([
          getEmailBody(email.id),
          new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 4000)),
        ])
        const content = result?.body || email.snippet
        enriched.push({ ...email, content })
      } catch {
        console.log(`[booking-agent] body fetch timed out, using snippet`)
        enriched.push({ ...email, content: email.snippet })
      }
    } else {
      enriched.push({ ...email, content: email.snippet })
    }
  }

  // 4. Single Sonnet extraction — all emails in one shot
  const today = new Date().toISOString().slice(0, 10)
  const emailSummaries = enriched.map((e, i) =>
    `[${i + 1}] From: ${e.from}\nSubject: ${e.subject}\nContent: ${e.content}`
  ).join('\n\n---\n\n')

  console.log(`[booking-agent] sending ${enriched.length} emails to Sonnet for extraction`)

  const client = new Anthropic()
  const extraction = await client.messages.create({
    model: 'claude-sonnet-4-6',
    max_tokens: 2048,
    system: `You extract booking data from email content and return JSON only. Today is ${today}.

Rules:
- Hotel bookings: create TWO items — "hotel_checkin" and "hotel_checkout" with their respective dates
- hotel_checkin default time: "15:00". hotel_checkout default time: "11:00"
- Skip marketing emails, newsletters, account notifications — only genuine dated bookings
- Emails may be in English or French — handle both
- Only include items where you can determine a clear date

Return ONLY a valid JSON array, no other text:
[{
  "type": "hotel_checkin" | "hotel_checkout" | "restaurant" | "transfer" | "other",
  "name": "property or service name",
  "date": "YYYY-MM-DD",
  "time": "HH:MM",
  "guests": <number or null>,
  "confirmationNumber": "<string or null>",
  "cancellationDeadline": "<YYYY-MM-DD or null>",
  "notes": "<any other key detail or null>"
}]`,
    messages: [{ role: 'user', content: `Extract all bookings:\n\n${emailSummaries}` }],
  })

  trackTokens(extraction.usage.input_tokens + extraction.usage.output_tokens)

  const raw = extraction.content[0]?.text?.trim() || '[]'
  const jsonStr = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim()
  console.log(`[booking-agent] Sonnet extracted: ${jsonStr.slice(0, 200)}`)

  let bookings = []
  try {
    bookings = JSON.parse(jsonStr)
  } catch {
    console.log(`[booking-agent] JSON parse failed: ${jsonStr.slice(0, 300)}`)
    return 'Could not parse booking data from emails — check Gmail directly.'
  }

  console.log(`[booking-agent] extracted ${bookings.length} bookings`)
  if (!bookings.length) return 'No dated bookings found in recent confirmation emails.'

  // 5. Create calendar events
  const created = []
  const failed  = []

  for (const b of bookings) {
    try {
      const title = b.type === 'hotel_checkin'  ? `${b.name} — Check-in`
        : b.type === 'hotel_checkout' ? `${b.name} — Check-out`
        : b.name

      const descParts = [
        b.confirmationNumber ? `Conf: ${b.confirmationNumber}` : null,
        b.guests             ? `${b.guests} guests`            : null,
        b.notes              || null,
        'See confirmation email for address and cancellation policy.',
      ].filter(Boolean)

      const durationMins = b.type === 'restaurant' ? 120
        : b.type === 'transfer'    ?  60
        : 30

      await createCalendarEvent({
        title,
        date:        b.date,
        startTime:   b.time || '09:00',
        durationMins,
        description: descParts.join(' | '),
      })

      const fmtDate = b.date.slice(5).replace('-', ' ')
      created.push(`${fmtDate}: ${title}${b.time ? ` (${b.time})` : ''}`)
    } catch (e) {
      failed.push(`${b.name}: ${e.message}`)
    }
  }

  // 6. Tasks for cancellation deadlines
  const tasks = []
  for (const b of bookings) {
    if (b.cancellationDeadline && b.type === 'hotel_checkin') {
      try {
        await createTask({
          title:   `Cancel ${b.name} free by ${b.cancellationDeadline}`,
          dueDate: b.cancellationDeadline,
        })
        tasks.push(b.name)
      } catch { /* non-fatal */ }
    }
  }

  // 7. Summary
  const lines = [`Added ${created.length} booking${created.length !== 1 ? 's' : ''} to calendar:`]
  created.forEach(c => lines.push(`- ${c}`))
  if (tasks.length) lines.push(`\nCancellation reminders set for: ${tasks.join(', ')}`)
  if (failed.length) lines.push(`\nFailed to add: ${failed.join('; ')}`)
  lines.push('\nAddresses and cancellation policy in the original emails.')
  return lines.join('\n')
}
