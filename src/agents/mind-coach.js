import Anthropic from '@anthropic-ai/sdk'
import { trackTokens, logEvent, getPreference, setPreference, getUserProfile, loadAgentMemory } from '../memory/db.js'
import { loadSoul } from '../memory/soul.js'
import { loadExternalAgents, callExternalAgent } from './registry.js'

const AGENT_ID = 'mind_coach'

// Topics where Grok research enrichment adds value — mechanistic/physiological questions.
// Privacy boundary: only the topic keyword reaches the external model, never personal content.
const RESEARCH_KEYWORDS = [
  'hrv', 'heart rate variability', 'sleep', 'recovery', 'breathwork', 'breathing',
  'stress', 'cortisol', 'training load', 'fatigue', 'inflammation', 'supplement',
  'caffeine', 'alcohol', 'exercise', 'nervous system', 'parasympathetic', 'autonomic',
  'circadian', 'cold', 'sauna', 'meditation', 'focus', 'flow state'
]

function isResearchableQuery(query) {
  const q = query.toLowerCase()
  return RESEARCH_KEYWORDS.some(kw => q.includes(kw))
}

async function fetchResearchContext(topic, config) {
  try {
    const extAgents = loadExternalAgents(config)
    const agentId   = extAgents['grok-sean'] ? 'grok-sean' : extAgents['grok-media'] ? 'grok-media' : null
    if (!agentId) return ''

    const result = await callExternalAgent(extAgents, agentId,
      `Latest evidence and practitioner discussion on: "${topic}"\n\n` +
      `Focus on: mechanisms, protocols, what practitioners are saying right now. ` +
      `Two paragraphs max. Flag anything published in the last 6 months. No personal context.`,
      AGENT_ID
    )
    logEvent(AGENT_ID, 'grok_enrichment', `${result.length} chars for: ${topic}`)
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

const client = new Anthropic()

const TOOLS = [
  {
    name: 'load_memory',
    description: 'Load all stored mind coach memory — frames that worked, recurring themes, current pressures',
    input_schema: { type: 'object', properties: {} }
  },
  {
    name: 'save_memory',
    description: 'Save an observation or learned pattern about the user to persistent memory',
    input_schema: {
      type: 'object',
      properties: {
        key: {
          type: 'string',
          description: 'e.g. recurring_themes, effective_frames, current_pressures, session_notes'
        },
        value: {
          type: 'string',
          description: 'Value to store'
        }
      },
      required: ['key', 'value']
    }
  },
  {
    name: 'get_health_context',
    description: 'Get a brief summary of recent health data to inform the coaching context',
    input_schema: { type: 'object', properties: {} }
  }
]

async function handleTool(name, input) {
  switch (name) {
    case 'load_memory': {
      // Load with Ebbinghaus retention scores — fading memories flagged
      const memories = loadAgentMemory(AGENT_ID)
      const shared   = loadAgentMemory('shared')
      const healthMem = loadAgentMemory('health')

      const active  = memories.filter(m => !m.fading)
      const fading  = memories.filter(m => m.fading)

      // Safe parse — values may be plain text strings or JSON objects
      const safeParse = v => { try { return JSON.parse(v) } catch { return v } }

      const mem = {}
      for (const m of active) mem[m.key] = safeParse(m.value)

      // Cross-agent: health rehab phase + shared signals
      for (const m of [...healthMem, ...shared]) {
        if (!mem[m.key]) mem[`context_${m.key}`] = safeParse(m.value)
      }

      let result = Object.keys(mem).length
        ? JSON.stringify(mem)
        : 'No memory stored yet. First session — observe and learn.'

      if (fading.length) {
        result += `\n\n[Fading memories (low retention): ${fading.map(m => m.key).join(', ')}]`
      }
      return result
    }

    case 'save_memory': {
      setPreference(AGENT_ID, input.key, input.value)
      return `Saved: ${input.key}`
    }

    case 'get_health_context': {
      // Pull recent Whoop data as context without importing the full health agent
      try {
        const { getLatestWhoop, getWhoopStats } = await import('../tools/health-queries.js')
        const latest = getLatestWhoop()
        const stats7 = getWhoopStats(7)
        return JSON.stringify({ latest, last_7_day_avg: stats7 })
      } catch {
        return 'Health data unavailable'
      }
    }

    default: return 'Unknown tool'
  }
}

export async function runMindCoach(query, context = {}, config = null) {
  console.log('\n🧠 Mind Coach initialising...')

  // Stage 1: Grok research enrichment for physiological/mechanistic topics
  let researchContext = ''
  if (config && isResearchableQuery(query)) {
    const topic = RESEARCH_KEYWORDS.find(kw => query.toLowerCase().includes(kw)) || query.split(' ').slice(0, 4).join(' ')
    console.log(`  🔍 Fetching research context for: "${topic}"`)
    researchContext = await fetchResearchContext(topic, config)
  }

  // Support both legacy { fromConcierge } and new AgentContext
  const priorContext = context.formatPriorResults?.() ?? ''
  const conciergeNote = context.fromConcierge ? `\n\nContext from Concierge: ${context.fromConcierge}` : ''
  const contextNote = priorContext || conciergeNote

  const researchNote = researchContext ? `\n\n[Research context — current evidence]:\n${researchContext}` : ''
  const messages = [{ role: 'user', content: researchNote + query + contextNote }]

  while (true) {
    const response = await client.messages.create({
      model: loadSoul('mind-coach').model,
      max_tokens: loadSoul('mind-coach').max_tokens,
      system: buildSystemPrompt(),
      tools: TOOLS,
      messages,
    })

    const tokens = response.usage.input_tokens + response.usage.output_tokens
    trackTokens(tokens)

    if (response.stop_reason === 'end_turn') {
      const text = response.content.find(b => b.type === 'text')?.text || ''
      logEvent(AGENT_ID, 'chat', text.slice(0, 200))
      console.log('\n🧠 Mind Coach done.')
      return text
    }

    if (response.stop_reason === 'tool_use') {
      const toolBlocks = response.content.filter(b => b.type === 'tool_use')
      const results = await Promise.all(toolBlocks.map(async b => {
        console.log(`  ⚙️  mind:${b.name}(${JSON.stringify(b.input)})`)
        const result = await handleTool(b.name, b.input)
        return { type: 'tool_result', tool_use_id: b.id, content: result }
      }))
      messages.push({ role: 'assistant', content: response.content })
      messages.push({ role: 'user', content: results })
      continue
    }

    break
  }
}

// Legacy shim for concierge compatibility
export async function mindCheckin(context) {
  return { summary: await runMindCoach(context || 'Brief check-in. Load memory first. How am I doing?') }
}
