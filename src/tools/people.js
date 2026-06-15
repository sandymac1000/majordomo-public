/**
 * people.js — People graph: create and retrieve person entity notes in Obsidian
 *
 * People are entities of type "person" — same atomic primitive as organisations.
 * Vault: People/firstname-lastname.md with YAML frontmatter
 * Rule: capture relationship and role, not a CRM. No pipeline, no scoring.
 *
 * Auto-population hooks (to wire up later):
 *   - Calendar event with attendee name → findOrCreatePerson()
 *   - Email from unknown → findOrCreatePerson()
 *   - Board prep → getPeopleForEntity()
 */

import { readFileSync } from 'fs'
import { join, dirname }  from 'path'
import { fileURLToPath }  from 'url'
import { writeNote, readNote, searchVault, touchNote } from './obsidian.js'
import { getUserProfile }                   from '../memory/db.js'

const __dirname = dirname(fileURLToPath(import.meta.url))

function today() { return new Date().toISOString().slice(0, 10) }

function slug(name) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '')
}

/**
 * Person entity note frontmatter + body template.
 */
function personTemplate({ name, role, org, relationship, notes = '', source = 'manual' }) {
  return `---
name: "${name}"
type: person
role: "${role || ''}"
org: "${org || ''}"
relationship: "${relationship || 'contact'}"
touch_count: 1
last_touched: ${today()}
stability: 1.0
source: ${source}
created: ${today()}
---

# ${name}

## Context
${role ? `**Role:** ${role}` : ''}${org ? `  \n**Organisation:** [[${org}]]` : ''}
**Relationship to the user:** ${relationship || 'contact'}

## Notes
${notes || '_No notes yet._'}

## Timeline
- ${today()}: Entity created
`
}

/**
 * Create or update a person note in the vault.
 * Path: People/firstname-lastname.md
 *
 * @param {object} person
 * @param {string} person.name         — full name
 * @param {string} person.role         — job title
 * @param {string} person.org          — organisation (links to org entity)
 * @param {string} person.relationship — 'board colleague' | 'founder' | 'LP' | 'co-investor' | 'contact'
 * @param {string} person.notes        — initial context
 */
export async function addPerson({ name, role = '', org = '', relationship = 'contact', notes = '' }) {
  if (!name) throw new Error('Person name is required')

  const path    = `People/${slug(name)}.md`
  const content = personTemplate({ name, role, org, relationship, notes, source: 'manual' })

  await writeNote(path, content)
  return { path, name }
}

/**
 * Get a person note by name (fuzzy vault search).
 */
export async function getPerson(name) {
  const results = await searchVault(name).catch(() => [])
  const match = results.find(r => r.path?.startsWith('People/'))
  if (!match) return null
  const content = await readNote(match.path).catch(() => null)
  if (!content) return null
  // Reinforce the vault note — reading a person is an access event
  touchNote(match.path).catch(() => {})
  return { path: match.path, name: match.name, content }
}

/**
 * Get all people associated with an entity/organisation.
 * Searches vault for people notes mentioning the entity name.
 */
export async function getPeopleForEntity(entityName) {
  const results = await searchVault(entityName).catch(() => [])
  return results.filter(r => r.path?.startsWith('People/'))
}

/**
 * Auto-create person from a calendar event attendee — minimal record, enriched over time.
 * Used by calendar import when attendee names are found.
 */
export async function findOrCreateFromCalendar(attendeeName, eventTitle, eventDate) {
  const existing = await getPerson(attendeeName)
  if (existing) {
    // Touch the note (Ebbinghaus reinforcement happens on vault read)
    return { path: existing.path, created: false }
  }

  // Create minimal record — fill in details as relationship develops
  const path = await addPerson({
    name: attendeeName,
    notes: `First encountered: ${eventTitle} on ${eventDate}`,
    source: 'calendar',
  })
  return { path: path.path, created: true }
}

/**
 * Format all people for an entity as a briefing context block.
 * Used by Linda's pre-call briefing.
 */
export async function formatPeopleContext(entityName) {
  const people = await getPeopleForEntity(entityName)
  if (!people.length) return null

  // Read each note for full context and reinforce on access
  const details = await Promise.all(people.map(async p => {
    const content = await readNote(p.path).catch(() => null)
    if (content) touchNote(p.path).catch(() => {})
    // Extract role/relationship from frontmatter for the briefing line
    const roleMatch  = content?.match(/^role:\s*"?([^"\n]+)"?/m)
    const orgMatch   = content?.match(/^org:\s*"?([^"\n]+)"?/m)
    const relMatch   = content?.match(/^relationship:\s*"?([^"\n]+)"?/m)
    const role       = roleMatch?.[1]?.trim()
    const org        = orgMatch?.[1]?.trim()
    const rel        = relMatch?.[1]?.trim()
    const descriptor = [role, org ? `(${org})` : null, rel ? `— ${rel}` : null].filter(Boolean).join(' ')
    return `- ${p.name}${descriptor ? ': ' + descriptor : ''}`
  }))

  return `Known contacts at ${entityName}:\n${details.join('\n')}`
}
