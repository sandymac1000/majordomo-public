/**
 * registry.js — External agent loader
 *
 * Reads config.external_agents, instantiates one OpenAI-compatible client
 * per provider, and exposes callExternalAgent(). Grok (xAI) is the first
 * supported provider; adding another is a config-only change.
 *
 * Budget enforcement: max_calls_per_day is checked before every call.
 * Grok tokens are NOT added to the Anthropic daily budget — they are
 * tracked separately via trackExternalAgentCall / getExternalAgentCallCount.
 */

import OpenAI from 'openai'
import { readFileSync } from 'fs'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'
import { logEvent, trackExternalAgentCall, getExternalAgentCallCount } from '../memory/db.js'

const __dirname = dirname(fileURLToPath(import.meta.url))

const PROVIDER_BASES = {
  xai:      'https://api.x.ai/v1',
  openai:   'https://api.openai.com/v1',
  ollama:   'http://localhost:11434/v1',
  lm_studio:'http://localhost:1234/v1',
}

function stripFrontmatter(text) {
  const m = text.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n([\s\S]*)$/m)
  return m ? m[1].trim() : text.trim()
}

function loadSoulBody(soulPath) {
  try {
    const raw = readFileSync(join(__dirname, '../..', soulPath), 'utf8')
    return stripFrontmatter(raw)
  } catch {
    return ''
  }
}

/**
 * Build a map of agent-id → { client, def, soulBody }
 * from the external_agents block in config.
 */
export function loadExternalAgents(config) {
  const agents = {}
  const defs = config?.external_agents || {}

  for (const [id, def] of Object.entries(defs)) {
    if (!def.enabled) continue

    const apiKey = process.env[def.api_key_env]
    if (!apiKey) {
      console.warn(`[registry] ${id}: env var ${def.api_key_env} not set — skipping`)
      continue
    }

    const baseURL = PROVIDER_BASES[def.provider]
    if (!baseURL) {
      console.warn(`[registry] ${id}: unknown provider "${def.provider}" — skipping`)
      continue
    }

    const client   = new OpenAI({ apiKey, baseURL })
    const soulBody = def.soul ? loadSoulBody(def.soul) : ''

    agents[id] = { client, def, soulBody }
  }

  return agents
}

/**
 * Check daily call budget. Returns true if call is allowed, false if exhausted.
 */
function checkCallBudget(id, def) {
  const max = def.token_policy?.max_calls_per_day
  if (!max) return true
  const used = getExternalAgentCallCount(id)
  if (used >= max) {
    logEvent('registry', `budget_exceeded:${id}`, `${used}/${max} calls today`)
    return false
  }
  return true
}

/**
 * Extract text + reasoning from a Responses API output array.
 */
function extractResponsesOutput(outputItems) {
  const reasoning = outputItems
    .filter(item => item.type === 'reasoning')
    .flatMap(item => item.content || [])
    .map(c => c.text || c.summary || '')
    .join('\n')
    .trim()

  const text = outputItems
    .filter(item => item.type === 'message')
    .flatMap(item => item.content || [])
    .filter(c => c.type === 'output_text')
    .map(c => c.text)
    .join('\n')
    .trim()

  return { reasoning, text }
}

/**
 * Call a single external agent by id. Returns response text.
 *
 * Throws BudgetExhaustedError if max_calls_per_day is reached.
 */
export async function callExternalAgent(agents, id, prompt, agentId = 'external') {
  const entry = agents[id]
  if (!entry) throw new Error(`[registry] no agent loaded for id "${id}"`)

  const { client, def, soulBody } = entry

  if (!checkCallBudget(id, def)) {
    throw Object.assign(new Error(`[registry] ${id}: daily call budget exhausted`), { code: 'BUDGET_EXHAUSTED' })
  }

  const maxTokens = def.token_policy?.max_tokens_per_call || 1000
  logEvent(agentId, `external_call:${id}`, `model=${def.model}`)
  trackExternalAgentCall(id)

  // xAI: always use Responses API (supports reasoning traces, search tools)
  if (def.provider === 'xai') {
    const input = []
    if (soulBody) input.push({ role: 'system', content: soulBody })
    input.push({ role: 'user', content: prompt })

    const toolNames = def.live_search
      ? (Array.isArray(def.search_tools) ? def.search_tools : ['x_search'])
      : []
    const params = { model: def.model, input, max_output_tokens: maxTokens }
    if (toolNames.length) params.tools = toolNames.map(type => ({ type }))

    const response = await client.responses.create(params)
    const { text } = extractResponsesOutput(response.output || [])
    logEvent(agentId, `external_done:${id}`, `${text.length} chars`)
    return text
  }

  // Standard chat completions (non-xAI providers)
  const messages = []
  if (soulBody) messages.push({ role: 'system', content: soulBody })
  messages.push({ role: 'user', content: prompt })

  const response = await client.chat.completions.create({
    model: def.model, messages, max_tokens: maxTokens,
  })

  const text = response.choices?.[0]?.message?.content?.trim() || ''
  logEvent(agentId, `external_done:${id}`, `${text.length} chars`)
  return text
}

/**
 * Like callExternalAgent but returns { reasoning, text } from the Responses API.
 * Used by the MOE path so the Claude overseer can see Sean's chain-of-thought.
 *
 * @param {object}   agents      — from loadExternalAgents
 * @param {string}   id          — agent id
 * @param {string}   prompt      — user prompt
 * @param {string}   agentId     — caller name for logging
 * @param {object}   opts
 * @param {string[]} opts.tools  — override tool list ([] = reasoning only, no search)
 */
export async function callExternalAgentRaw(agents, id, prompt, agentId = 'external', { tools: toolOverride } = {}) {
  const entry = agents[id]
  if (!entry) throw new Error(`[registry] no agent loaded for id "${id}"`)

  if (entry.def.provider !== 'xai') {
    throw new Error(`[registry] callExternalAgentRaw only supports xAI agents`)
  }

  const { client, def, soulBody } = entry

  if (!checkCallBudget(id, def)) {
    throw Object.assign(new Error(`[registry] ${id}: daily call budget exhausted`), { code: 'BUDGET_EXHAUSTED' })
  }

  const maxTokens = def.token_policy?.max_tokens_per_call || 1000
  logEvent(agentId, `external_raw:${id}`, `model=${def.model}`)
  trackExternalAgentCall(id)

  const input = []
  if (soulBody) input.push({ role: 'system', content: soulBody })
  input.push({ role: 'user', content: prompt })

  // Determine tools: caller override → config search_tools if live_search → none
  const toolNames = toolOverride !== undefined
    ? toolOverride
    : def.live_search ? (Array.isArray(def.search_tools) ? def.search_tools : ['x_search']) : []

  const params = { model: def.model, input, max_output_tokens: maxTokens }
  if (toolNames.length) params.tools = toolNames.map(type => ({ type }))

  const response = await client.responses.create(params)
  const { reasoning, text } = extractResponsesOutput(response.output || [])

  logEvent(agentId, `external_raw_done:${id}`, `reasoning=${reasoning.length} text=${text.length}`)
  return { reasoning, text, usage: response.usage }
}
