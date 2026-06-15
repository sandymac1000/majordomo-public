/**
 * mind-coach.js — Freud (Mind Coach) with optional Grok research enrichment
 *
 * MOE pattern:
 *   1. If query is topic-specific (sleep, stress, focus, recovery, etc.)
 *      → Grok fetches latest practitioner research from web+X
 *   2. Freud (Claude Opus) synthesises: therapy + evidence + personal context
 *
 * Privacy boundary: Grok only receives the topic keyword, never personal/emotional content.
 */

import Anthropic from '@anthropic-ai/sdk'
import { trackTokens, logEvent, getPreference, setPreference } from '../memory/db.js'
import { loadSoul } from '../memory/soul.js'
import { getUserProfile } from '../memory/db.js'
import { loadExternalAgents, callExternalAgent } from '../agents/registry.js'

const AGENT_ID = 'mind-coach'
const client   = new Anthropic()

// Topics that warrant a Grok research fetch — mechanistic/physiological questions
const RESEARCH_KEYWORDS = [
  'hrv', 'heart rate variability', 'sleep', 'recovery', 'breathwork',
  'breathing', 'stress', 'cortisol', 'cold', 'sauna', 'training load', 'fatigue',
  'inflammation', 'supplement', 'caffeine', 'alcohol', 'exercise',
  'nervous system', 'parasympathetic', 'autonomic', 'circadian', 'melatonin'
]

function isResearchableQuery(query) {
  const q = query.toLowerCase()
  return RESEARCH_KEYWORDS.some(kw => q.includes(kw))
}

async function fetchResearchContext(topic, config) {
  try {
    const extAgents = loadExternalAgents(config)
    if (!extAgents['grok-media'] && !extAgents['grok-sean']) return ''

    const agentId = extAgents['grok-sean'] ? 'grok-sean' : 'grok-media'
    // Only pass the topic — no personal data to Grok
    const prompt =
      `Latest evidence and practitioner discussion on: "${topic}"\n\n` +
      `Focus on: mechanisms, protocols, what practitioners on X are saying right now. ` +
      `Two paragraphs max. Flag anything published in the last 6 months. No personal context.`

    const result = await callExternalAgent(extAgents, agentId, prompt, AGENT_ID)
    logEvent(AGENT_ID, 'grok_enrichment', `${result.length} chars for topic: ${topic}`)
    return result
  } catch (err) {
    logEvent(AGENT_ID, 'grok_enrichment_fail', err.message)
    return ''
  }
}

function buildSystemPrompt() {
  const soul    = loadSoul('mind-coach')
  const profile = getUserProfile()
  return [
    { type: 'text', text: `${soul.body}\n\n---\n\n${profile}`, cache_control: { type: 'ephemeral' } },
    { type: 'text', text: `Today's date is ${new Date().toISOString().slice(0, 10)}.` },
  ]
}

const MEMORY_KEYS = ['current_stressors', 'sleep_pattern_notes', 'breathwork_protocol', 'physical_load_notes', 'decision_load']

function loadMemory() {
  const mem = {}
  for (const k of MEMORY_KEYS) {
    const v = getPreference(AGENT_ID, k)
    if (v) mem[k] = v
  }
  return Object.keys(mem).length ? JSON.stringify(mem) : null
}

export async function runMindCoach(query, context = {}, config = null) {
  console.log('\n🧠 Mind Coach (Freud) initialising...')
  logEvent(AGENT_ID, 'start', query.slice(0, 100))

  // Stage 1: Grok research enrichment (topic-specific queries only)
  let researchContext = ''
  if (config && isResearchableQuery(query)) {
    // Extract just the topic keyword — don't send personal content to Grok
    const matchedTopic = RESEARCH_KEYWORDS.find(kw => query.toLowerCase().includes(kw)) || query.split(' ').slice(0, 4).join(' ')
    console.log(`  🔍 Fetching research context for: "${matchedTopic}"`)
    researchContext = await fetchResearchContext(matchedTopic, config)
  }

  // Load memory
  const memory = loadMemory()

  // Stage 2: Freud synthesises
  const priorContext = context.formatPriorResults?.() ?? ''
  const conciergeNote = context.fromConcierge ? `\nContext from Concierge: ${context.fromConcierge}` : ''

  const userContent =
    (memory ? `[Memory from previous sessions]:\n${memory}\n\n` : '') +
    (researchContext ? `[Research context — from Grok, current evidence]:\n${researchContext}\n\n` : '') +
    query +
    priorContext +
    conciergeNote

  const soul = loadSoul('mind-coach')
  const response = await client.messages.create({
    model:      soul.model,
    max_tokens: soul.max_tokens,
    system:     buildSystemPrompt(),
    messages:   [{ role: 'user', content: userContent }],
  })

  const tokens = response.usage.input_tokens + response.usage.output_tokens
  trackTokens(tokens)

  const text = response.content.find(b => b.type === 'text')?.text?.trim() || ''

  // Extract and persist LEARN tags
  const learnMatch = text.match(/\[LEARN:\s*(.+?)\]/g)
  if (learnMatch) {
    const existing = getPreference(AGENT_ID, 'learned_patterns') || ''
    const newLearns = learnMatch.map(m => m.replace(/\[LEARN:\s*/, '').replace(/\]$/, '')).join(' | ')
    setPreference(AGENT_ID, 'learned_patterns', existing ? `${existing} | ${newLearns}` : newLearns)
  }

  logEvent(AGENT_ID, 'response', text.slice(0, 200))
  console.log('\n🧠 Freud done.')
  return text
}
