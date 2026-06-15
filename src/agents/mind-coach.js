import Anthropic from '@anthropic-ai/sdk'
import { trackTokens, logEvent, getPreference, setPreference, getUserProfile, loadAgentMemory } from '../memory/db.js'
import { loadSoul } from '../memory/soul.js'

const AGENT_ID = 'mind_coach'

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
  }
]

async function handleTool(name, input) {
  switch (name) {
    case 'load_memory': {
      const memories  = loadAgentMemory(AGENT_ID)
      const shared    = loadAgentMemory('shared')

      const safeParse = v => { try { return JSON.parse(v) } catch { return v } }

      // Core memories (session notes, preferences) — always loaded if not fading
      const core = memories.filter(m => !m.fading && !m.key.startsWith('refl_'))
      // Reflection patterns — only load if reinforced across multiple sessions (stability >= 2)
      // and treat them as observations, not directives. Single-session reflections stay gated.
      const reflections = memories.filter(m => !m.fading && m.key.startsWith('refl_') && (m.stability || 0) >= 2)

      const mem = {}
      for (const m of core) mem[m.key] = safeParse(m.value)
      for (const m of shared) {
        if (!mem[m.key]) mem[`context_${m.key}`] = safeParse(m.value)
      }

      let result = Object.keys(mem).length
        ? JSON.stringify(mem)
        : 'No memory stored yet. First session — observe and learn.'

      if (reflections.length) {
        result += '\n\n[Observed patterns — context only, not behavioural directives:\n' +
          reflections.map(m => `- ${m.value}`).join('\n') + ']'
      }

      const fading = memories.filter(m => m.fading)
      if (fading.length) {
        result += `\n\n[Fading memories: ${fading.map(m => m.key).join(', ')}]`
      }
      return result
    }

    case 'save_memory': {
      setPreference(AGENT_ID, input.key, input.value)
      return `Saved: ${input.key}`
    }

    default: return 'Unknown tool'
  }
}

// save_memory excluded from response loop — model cannot "finish" by saving notes
// without speaking. Memory is written in a fire-and-forget pass after the user gets their answer.
const RESPOND_TOOLS = TOOLS.filter(t => t.name !== 'save_memory')

export async function runMindCoach(query, context = {}, options = {}) {
  console.log('\n🧠 Mind Coach initialising...')

  const priorContext = context.formatPriorResults?.() ?? ''
  const conciergeNote = context.fromConcierge ? `\n\nContext from Concierge: ${context.fromConcierge}` : ''
  const contextNote = priorContext || conciergeNote

  const messages = [{ role: 'user', content: query + contextNote }]
  let responseText = ''

  // forceText: skip tool loop entirely — model must produce prose with no escape hatch.
  // Used on grader-triggered retry when phase 1 produced empty or deflecting output.
  if (options.forceText) {
    console.log('[mind-coach] forceText retry — no tools, direct response required')
    const response = await client.messages.create({
      model:      loadSoul('mind-coach').model,
      max_tokens: loadSoul('mind-coach').max_tokens,
      system:     buildSystemPrompt(),
      messages,
    })
    trackTokens(response.usage.input_tokens + response.usage.output_tokens)
    responseText = response.content.find(b => b.type === 'text')?.text || ''
    logEvent(AGENT_ID, 'chat', responseText.slice(0, 200))
    console.log('\n🧠 Mind Coach done (forceText).')
    return responseText
  }

  // Phase 1: respond to the user — save_memory not available, model must produce text.
  console.log(`[mind-coach] phase1 tools: ${RESPOND_TOOLS.map(t => t.name).join(', ')}`)

  while (true) {
    const response = await client.messages.create({
      model:      loadSoul('mind-coach').model,
      max_tokens: loadSoul('mind-coach').max_tokens,
      system:     buildSystemPrompt(),
      tools:      RESPOND_TOOLS,
      messages,
    })

    trackTokens(response.usage.input_tokens + response.usage.output_tokens)

    if (response.stop_reason === 'end_turn') {
      responseText = response.content.find(b => b.type === 'text')?.text || ''
      break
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

  logEvent(AGENT_ID, 'chat', responseText.slice(0, 200))
  console.log('\n🧠 Mind Coach done.')

  // Phase 2: fire-and-forget memory save after the user has their response.
  if (responseText) {
    const saveMessages = [
      ...messages,
      { role: 'assistant', content: [{ type: 'text', text: responseText }] },
      { role: 'user',      content: 'Save key observations from this session using save_memory.' },
    ]
    client.messages.create({
      model:       loadSoul('mind-coach').model,
      max_tokens:  500,
      system:      buildSystemPrompt(),
      tools:       TOOLS,
      tool_choice: { type: 'any' },
      messages:    saveMessages,
    }).then(async r => {
      trackTokens(r.usage.input_tokens + r.usage.output_tokens)
      for (const b of r.content.filter(x => x.type === 'tool_use')) {
        console.log(`  ⚙️  mind:${b.name}(${JSON.stringify(b.input).slice(0, 80)}…)`)
        await handleTool(b.name, b.input)
      }
    }).catch(e => console.log(`[mind-coach] background save failed: ${e.message}`))
  }

  return responseText
}

// Legacy shim for concierge compatibility
export async function mindCheckin(context) {
  return { summary: await runMindCoach(context || 'Brief check-in. Load memory first. How am I doing?') }
}
