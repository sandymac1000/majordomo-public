import Anthropic from '@anthropic-ai/sdk'
import { trackTokens, logEvent, getPreference, setPreference, getUserProfile, loadAgentMemory, getHealthSyncAge, getLatestHealthSyncTime } from '../memory/db.js'
import { loadSoul } from '../memory/soul.js'
import { syncHealth } from '../tools/health-sync.js'
import {
  getLatestWhoop, getWhoopTrend, getWhoopStats,
  getLatestOura, getOuraTrend, getHarmonisedHRV,
  getLatestWeight, getWeightTrend, getWeightStats
} from '../tools/health-queries.js'

const AGENT_ID = 'health'

function buildSystemPrompt() {
  const soul    = loadSoul('health')
  const profile = getUserProfile()
  return [
    { type: 'text', text: `${soul.body}\n\n---\n\n${profile}`, cache_control: { type: 'ephemeral' } },
    { type: 'text', text: `Today's date is ${new Date().toISOString().slice(0, 10)}.` },
  ]
}

const client = new Anthropic()

const TOOLS = [
  {
    name: 'get_latest_whoop',
    description: 'Get the most recent Whoop recovery, HRV, RHR, strain, SpO2 and sleep data. Includes synced_at timestamp — always report data age to the user.',
    input_schema: { type: 'object', properties: {} }
  },
  {
    name: 'get_latest_oura',
    description: 'Get the most recent Oura ring readiness, HRV, sleep score, SpO2 and breathing data',
    input_schema: { type: 'object', properties: {} }
  },
  {
    name: 'get_oura_trend',
    description: 'Get day-by-day Oura metrics for the last N days',
    input_schema: { type: 'object', properties: { days: { type: 'number', description: 'Number of days (default 7)' } } }
  },
  {
    name: 'get_harmonised_hrv',
    description: 'Get HRV from both Whoop and Oura side-by-side. Use when both devices have data — flags divergence >10ms.',
    input_schema: { type: 'object', properties: { days: { type: 'number', description: 'Number of days (default 7)' } } }
  },
  {
    name: 'get_whoop_trend',
    description: 'Get day-by-day Whoop metrics for the last N days',
    input_schema: {
      type: 'object',
      properties: {
        days: { type: 'number', description: 'Number of days (default 7)' }
      }
    }
  },
  {
    name: 'get_whoop_stats',
    description: 'Get aggregated Whoop statistics over the last N days',
    input_schema: {
      type: 'object',
      properties: {
        days: { type: 'number', description: 'Number of days (default 30)' }
      }
    }
  },
  {
    name: 'get_latest_weight',
    description: 'Get the most recent Withings weight and body composition measurement',
    input_schema: { type: 'object', properties: {} }
  },
  {
    name: 'get_weight_trend',
    description: 'Get day-by-day weight measurements for the last N days',
    input_schema: {
      type: 'object',
      properties: {
        days: { type: 'number', description: 'Number of days (default 30)' }
      }
    }
  },
  {
    name: 'get_weight_stats',
    description: 'Get aggregated weight and body composition stats over the last N days',
    input_schema: {
      type: 'object',
      properties: {
        days: { type: 'number', description: 'Number of days (default 30)' }
      }
    }
  },
  {
    name: 'load_memory',
    description: 'Load all stored health agent memory — baselines, rehab phase, learned insights',
    input_schema: { type: 'object', properties: {} }
  },
  {
    name: 'save_memory',
    description: 'Save something learned about the user to persistent memory',
    input_schema: {
      type: 'object',
      properties: {
        key: {
          type: 'string',
          description: 'Memory key e.g. baseline_hrv, rehab_phase, learned_insights, personal_notes'
        },
        value: {
          type: 'string',
          description: 'Value to store — use JSON string for structured data'
        }
      },
      required: ['key', 'value']
    }
  }
]

async function handleTool(name, input) {
  switch (name) {
    case 'get_latest_whoop':   return JSON.stringify(getLatestWhoop())
    case 'get_whoop_trend':    return JSON.stringify(getWhoopTrend(input.days || 7))
    case 'get_latest_oura':    return JSON.stringify(getLatestOura())
    case 'get_oura_trend':     return JSON.stringify(getOuraTrend(input.days || 7))
    case 'get_harmonised_hrv': return JSON.stringify(getHarmonisedHRV(input.days || 7))
    case 'get_whoop_stats':   return JSON.stringify(getWhoopStats(input.days || 30))
    case 'get_latest_weight': return JSON.stringify(getLatestWeight())
    case 'get_weight_trend':  return JSON.stringify(getWeightTrend(input.days || 30))
    case 'get_weight_stats':  return JSON.stringify(getWeightStats(input.days || 30))

    case 'load_memory': {
      const keys = ['baseline_hrv', 'rehab_phase', 'learned_insights', 'personal_notes', 'weight_target']
      const mem = {}
      for (const k of keys) {
        const val = getPreference(AGENT_ID, k)
        if (val) mem[k] = val
      }
      return Object.keys(mem).length
        ? JSON.stringify(mem)
        : 'No memory stored yet. This appears to be an early session.'
    }

    case 'save_memory': {
      setPreference(AGENT_ID, input.key, input.value)
      return `Saved: ${input.key}`
    }

    default: return 'Unknown tool'
  }
}

export async function runHealthAgent(query, context = {}) {
  console.log('\n🏃 Health Agent initialising...')

  // Auto-sync if data is >60 minutes old — ensures fresh data without manual intervention
  const ageMin = getHealthSyncAge()
  if (ageMin > 60) {
    console.log(`  ↻ Health data ${Math.round(ageMin)}m old — syncing before query...`)
    await syncHealth().catch(e => console.warn('  ⚠️  Sync failed:', e.message))
  }

  // Inject data-age context so the agent always cites how fresh the numbers are
  const syncedAt = getLatestHealthSyncTime()
  const dataAgeNote = syncedAt
    ? `\n\n[Data freshness: last synced at ${new Date(syncedAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}. Always state the data age when citing numbers.]`
    : ''

  // Support both legacy { fromConcierge } and new AgentContext
  const priorContext = context.formatPriorResults?.() ?? ''
  const conciergeNote = context.fromConcierge ? `\n\nContext from Concierge: ${context.fromConcierge}` : ''
  const contextNote = priorContext || conciergeNote

  const messages = [{ role: 'user', content: query + dataAgeNote + contextNote }]

  while (true) {
    const response = await client.messages.create({
      model: loadSoul('health').model,
      max_tokens: loadSoul('health').max_tokens,
      system: buildSystemPrompt(),
      tools: TOOLS,
      messages,
    })

    const tokens = response.usage.input_tokens + response.usage.output_tokens
    trackTokens(tokens)

    if (response.stop_reason === 'end_turn') {
      const text = response.content.find(b => b.type === 'text')?.text || ''
      logEvent(AGENT_ID, 'chat', text.slice(0, 200))
      console.log('\n🏃 Health Agent done.')
      return text
    }

    if (response.stop_reason === 'tool_use') {
      const toolBlocks = response.content.filter(b => b.type === 'tool_use')
      const results = await Promise.all(toolBlocks.map(async b => {
        console.log(`  ⚙️  health:${b.name}(${JSON.stringify(b.input)})`)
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
export async function healthCheckin() {
  return { summary: await runHealthAgent('Give me a brief health summary — load your memory first.') }
}
