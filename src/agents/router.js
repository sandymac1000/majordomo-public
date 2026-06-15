/**
 * router.js — Intent classification for the job queue
 *
 * Two-layer routing (each layer is a fallback for the one above):
 *   1. Local-linda (qwen2.5:7b) — zero API tokens, ~300ms, flexible phrasing
 *   2. Regex rules — deterministic fallback if Ollama is down or times out
 *
 * Sticky agent context (channel_state table) is passed to concierge as a hint,
 * not used as a router bypass — concierge decides whether to follow the sticky
 * or switch topic based on message content.
 */

import { readFileSync } from 'fs'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'
import { getAgentReliability, recordOutcome } from '../memory/db.js'

const __dirname  = dirname(fileURLToPath(import.meta.url))
const configPath = join(__dirname, '../../config/sandy.json')

export const VALID_JOB_TYPES = [
  'morning_brief', 'research', 'calendar',
  'email', 'media', 'note', 'task', 'concierge',
]

const STICKY_ROUTES = {
  Linda: 'calendar',
  Sean:  'research',
  // Freud stays as concierge — mind coach needs MD judgement
}

const CLASSIFY_PROMPT = `Classify the message below into exactly one job type.
Reply with ONLY the job type name — no punctuation, no explanation.

Job types:
- morning_brief : briefing, what's on, catch me up, any briefing, what did I miss
- research      : starts with "research:", Sean, due diligence, company analysis, deep research
- media         : news, feeds, digest, what's happening, media brief
- note          : starts with "note:", "journal:", "aphorism:"
- task          : starts with "task:", remind me, to do, don't forget
- concierge     : everything else — calendar (read or write), email, scheduling, ambiguous, multi-intent

Examples:
"Any briefing this morning?" → morning_brief
"primary source of mental friction" → concierge
"how am I doing mentally?" → concierge
"research: quantum computing startups" → research
"news" → media
"note: good meeting with the team" → note
"task: follow up with Alex" → task
"what's on tomorrow?" → concierge
"add a meeting tomorrow at 2pm for customer call" → concierge
"reschedule the Monday meeting to Wednesday" → concierge
"any emails from the team?" → concierge
"what do you think about that?" → concierge

Message: `

/**
 * Sanitise raw local model output → valid job type or null.
 * Handles: extra whitespace, capitalisation, partial matches, explanations.
 */
export function parseJobType(raw) {
  if (!raw || typeof raw !== 'string') return null
  const cleaned = raw.toLowerCase().trim().replace(/[^a-z_\s]/g, '')
  // Exact match
  if (VALID_JOB_TYPES.includes(cleaned)) return cleaned
  // First word match (model sometimes adds a period or explanation)
  const firstWord = cleaned.split(/\s+/)[0]
  if (VALID_JOB_TYPES.includes(firstWord)) return firstWord
  // Substring scan — e.g. "I think morning_brief is correct"
  return VALID_JOB_TYPES.find(t => cleaned.includes(t)) ?? null
}

/**
 * Deterministic regex fallback — no model required.
 */
export function fallbackRules(text) {
  const t = text.toLowerCase()
  if (/brief|briefing|what.?s on today|catch me up|what did i miss|any briefing/.test(t)) return 'morning_brief'
  if (/^research:|sean[\s,]|due dili|deep research/.test(t)) return 'research'
  if (/^note:|^journal:|^aphorism:/.test(t)) return 'note'
  if (/^task:|remind me|\badd (a )?to[\s-]do\b|^to[\s-]do\b|don.?t (let me )?forget/.test(t)) return 'task'
  if (/\bnews\b|media|digest|feeds|what.?s happening/.test(t)) return 'media'
  // Calendar and email go through concierge — Claude uses get_calendar/get_email tools
  // and can ask clarifying questions, handle writes, and validate output
  return 'concierge'
}

/**
 * Classify a message to a job type.
 *
 * @param {string} text - the user message
 * @param {object} opts
 * @param {string}  opts.stickyAgent - active sticky agent name (Linda, Sean, etc.)
 * @param {object}  opts.config      - sandy.json config object
 * @returns {Promise<string>} job type
 */
export async function classifyIntent(text, { stickyAgent, config } = {}) {
  if (!text?.trim()) return 'concierge'

  // Load config if not provided
  const cfg = config ?? (() => {
    try { return JSON.parse(readFileSync(configPath, 'utf8')) } catch { return {} }
  })()

  // Layer 2: local-linda classification with 1.5s timeout
  if (cfg?.external_agents?.['local-linda']?.enabled) {
    // Skip if reliability is below threshold and we have enough data to judge
    const reliability = getAgentReliability('local-linda')
    const reliabilityTag = reliability === null ? 'cold' : `${(reliability * 100).toFixed(0)}%`
    console.log(`[router] local-linda reliability=${reliabilityTag}`)
    if (reliability !== null && reliability < 0.30) {
      console.log(`[router] local-linda below threshold — skipping, using rules`)
    } else {
      try {
        const { loadExternalAgents, callExternalAgent } = await import('./registry.js')
        const agents = loadExternalAgents(cfg)
        if (agents['local-linda']) {
          const prompt = CLASSIFY_PROMPT + `"${text.slice(0, 200)}"`
          const raw = await Promise.race([
            callExternalAgent(agents, 'local-linda', prompt, 'router'),
            new Promise((_, rej) => setTimeout(() => rej(new Error('router timeout')), 1500)),
          ])
          const jobType = parseJobType(raw)
          if (jobType) {
            console.log(`[router] local-linda: "${text.slice(0, 40)}" → ${jobType}`)
            recordOutcome('local-linda', 'classification', true)
            return jobType
          }
          console.log(`[router] local-linda returned unparseable: "${raw}" — falling back to rules`)
          recordOutcome('local-linda', 'classification', false)
        }
      } catch (e) {
        console.log(`[router] local-linda unavailable (${e.message}) — using rules`)
        recordOutcome('local-linda', 'classification', false)
      }
    }
  }

  // Layer 3: rules fallback
  const type = fallbackRules(text)
  console.log(`[router] rules: "${text.slice(0, 40)}" → ${type}`)
  return type
}
