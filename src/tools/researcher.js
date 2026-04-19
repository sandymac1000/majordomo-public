import Anthropic from '@anthropic-ai/sdk'
import { loadSoul } from '../memory/soul.js'
import { getUserProfile, trackTokens, logEvent } from '../memory/db.js'
import { writeNote } from './obsidian.js'
import { loadExternalAgents, callExternalAgentRaw } from '../agents/registry.js'

let client

export function today() {
  return new Date().toISOString().split('T')[0]
}

export function slug(title) {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '')
}

export async function research(query, { systemPrompt, folder }) {
  console.log(`\n🔍 Researching: ${query}`)

  const soul    = loadSoul('vc-associate')
  const profile = getUserProfile()
  const system  = [
    { type: 'text', text: `${soul.body}\n\n---\n\n${profile}\n\n---\n\n${systemPrompt}`, cache_control: { type: 'ephemeral' } },
    { type: 'text', text: `Today's date is ${today()}.` },
  ]

  client = client || new Anthropic()
  const response = await client.messages.create({
    model:      soul.model,
    max_tokens: soul.max_tokens,
    tools: [{ type: 'web_search_20250305', name: 'web_search' }],
    system,
    messages: [{ role: 'user', content: query }],
  })

  const raw = response.content.find(b => b.type === 'text')?.text
  const content = raw?.replace(/^```markdown\n/i, '').replace(/```$/, '').trim()
  if (!content) throw new Error('No text response from researcher')

  const titleMatch = content.match(/title:\s*"([^"]+)"/)
  const title = titleMatch?.[1] || query
  const path = `${folder}/${today()}-${slug(title)}.md`

  await writeNote(path, content)
  console.log(`✅ Saved to ${path}`)
  return { path, title, content }
}

/**
 * Sean analyses an already-extracted document — no web search.
 * Used by Work tab document ingest (board packs, financials, reports).
 * Budget is checked by the caller via AgentContext — Sean doesn't route through MD.
 *
 * @param {string} docText     — extracted document text (from ingest.js)
 * @param {string} intent      — what the user wants (board prep, financial triage, etc.)
 * @param {string} entityName  — e.g. "Acme Corp" — gives Sean context on the relationship
 * @param {object} agentCtx    — AgentContext for budget tracking (optional)
 */
export async function analyzeDocument(docText, intent, entityName = '', agentCtx = null) {
  console.log(`\n🔍 Sean analysing document for ${entityName || 'entity'}...`)

  const soul    = loadSoul('vc-associate')
  const profile = getUserProfile()

  const entityContext = entityName
    ? `\n\nEntity context: User is Board Director at ${entityName}. Frame analysis from a board-level perspective — what does a director need to know and act on?`
    : ''

  const system = [
    {
      type: 'text',
      text: `${soul.body}\n\n---\n\n${profile}${entityContext}\n\n---\n\nYou are analysing an uploaded document, not doing web research. Work only from the document provided. Do not invent facts not present in the document. If something is unclear or missing, say so explicitly.`,
      cache_control: { type: 'ephemeral' }
    },
    { type: 'text', text: `Today's date is ${today()}.` },
  ]

  client = client || new Anthropic()
  const response = await client.messages.create({
    model:      soul.model,
    max_tokens: soul.max_tokens,
    system,
    messages: [{ role: 'user', content: `${intent}\n\nDocument:\n\n${docText}` }],
    // No web_search tool — document analysis only
  })

  const tokens = response.usage.input_tokens + response.usage.output_tokens
  trackTokens(tokens)

  const text = response.content.find(b => b.type === 'text')?.text?.trim()
  if (!text) throw new Error('Sean returned no analysis')

  // Auto-save to vault — Essays/YYYY-MM-DD-entity-intent.md
  const intentSlug = intent.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 30).replace(/-$/, '')
  const entitySlug = entityName.toLowerCase().replace(/[^a-z0-9]+/g, '-')
  const vaultPath  = `Essays/${today()}-${entitySlug}-${intentSlug}.md`
  const vaultContent = `---\ntitle: "${entityName} — ${intent}"\ndate: ${today()}\nagent: Sean\nentity: ${entityName}\ntags: [board-prep, ${entitySlug}]\n---\n\n${text}\n`

  try {
    await writeNote(vaultPath, vaultContent)
    console.log(`✅ Saved to vault: ${vaultPath}`)
  } catch (e) {
    console.warn(`⚠️  Vault save failed (analysis still returned): ${e.message}`)
  }

  console.log(`✅ Sean analysis complete — ${tokens} tokens`)
  return { text, tokens, agent: 'Sean', vaultPath }
}

// --- MOE (Mixture of Experts) research pipeline ---
// Stage 1: External reasoning model (e.g. Grok) researches with web+X search,
//          exposes full chain-of-thought.
// Stage 2: Claude overseer reviews the reasoning trace, fills gaps, formats output.
// Falls back to Claude-only if external model is unavailable or budget exhausted.

const OVERSEER_SYSTEM = `You are the overseer in a two-stage research pipeline.

An external reasoning model has completed a deep research brief. You receive:
1. Its chain-of-thought reasoning (the working)
2. Its analytical conclusions

Your job:
- Review the reasoning for logical gaps, unsupported claims, or overlooked angles
- Add anything material that was missed — especially user-specific context (relationships, known entities, prior work)
- Correct any errors of fact or logic you can identify
- Produce the final formatted output

Be direct. If the analysis is solid, say so briefly and don't pad. If there are gaps, fill them.`

const OVERSEER_FORMAT = `Output ONLY valid markdown with this structure:

---
title: "<descriptive title>"
type: research-note
status: draft
agent: MOE (external reasoning + Claude overseer)
created: ${today()}
updated: ${today()}
tags: [research, <2-5 relevant tags>]
---

**TLDR:** <2-3 sentences. Core finding and confidence level.>

## Key Thesis
<What has to be true for this to matter? What's the central insight?>

## Load-Bearing Assumptions
<The 2-3 things the thesis stands or falls on. Flag which are most uncertain.>

## Evidence Assessment
<What the research found. How strong is it? What's missing?>

## Bear Case
<The strongest counter-argument. State it plainly.>

## Open Questions
<What would change the view? What needs verifying?>

## Overseer Note
<One paragraph: where the overseer agreed, corrected, or extended the analysis.>

## Timeline
- ${today()}: Initial research (MOE pipeline)`

const FALLBACK_RESEARCH_PROMPT = `Research the query thoroughly and produce a structured markdown analysis note with YAML frontmatter. Cover: thesis, key assumptions, evidence, counter-arguments, open questions. Cite sources inline.`

/**
 * MOE research: external reasoning model (web+search) → Claude overseer → vault note.
 * Falls back to standard research() if external model is unavailable.
 *
 * @param {string} query
 * @param {object} config — user.json config (must have external_agents block)
 * @param {string} folder — vault folder for output
 */
export async function researchWithMOE(query, config, folder = 'wiki/research') {
  console.log(`\n🧠 MOE research: ${query}`)
  logEvent('vc-associate', 'moe_start', query)

  const extAgents = loadExternalAgents(config)
  let reasoning = '', seanBrief = '', moeActive = false

  if (extAgents['grok-sean']) {
    try {
      console.log('  Stage 1: external reasoning model researching...')
      ;({ reasoning, text: seanBrief } = await callExternalAgentRaw(extAgents, 'grok-sean', query, 'vc-associate'))
      moeActive = true
    } catch (err) {
      logEvent('vc-associate', 'moe_grok_fail', err.message)
      console.warn(`⚠️  External model ${err.code === 'BUDGET_EXHAUSTED' ? 'budget exhausted' : 'failed'} — falling back to Claude: ${err.message}`)
    }
  }

  if (!moeActive) {
    return research(query, { systemPrompt: FALLBACK_RESEARCH_PROMPT, folder })
  }

  console.log('  Stage 2: Claude overseer reviewing...')
  const profile = getUserProfile()
  client = client || new Anthropic()

  const response = await client.messages.create({
    model: 'claude-opus-4-6',
    max_tokens: 4000,
    system: [
      { type: 'text', text: `${OVERSEER_SYSTEM}\n\n---\n\n${profile}`, cache_control: { type: 'ephemeral' } },
      { type: 'text', text: `Today's date is ${today()}.` }
    ],
    messages: [{ role: 'user', content:
      `Query: ${query}\n\n` +
      `--- REASONING TRACE ---\n${reasoning || '(not available)'}\n\n` +
      `--- ANALYTICAL BRIEF ---\n${seanBrief}\n\n` +
      `--- YOUR TASK ---\n${OVERSEER_FORMAT}`
    }],
  })

  const tokens = response.usage.input_tokens + response.usage.output_tokens
  trackTokens(tokens)

  const raw = response.content.find(b => b.type === 'text')?.text
  const content = raw?.replace(/^```markdown\n/i, '').replace(/```$/, '').trim()
  if (!content) throw new Error('MOE overseer returned no content')

  const titleMatch = content.match(/title:\s*"([^"]+)"/)
  const title = titleMatch?.[1] || query
  const path  = `${folder}/${today()}-${slug(title)}.md`

  await writeNote(path, content)
  logEvent('vc-associate', 'moe_done', `${tokens} tokens → ${path}`)
  console.log(`✅ MOE note saved to ${path}`)

  return { path, title, content, agent: 'MOE (external reasoning + Claude overseer)' }
}

/**
 * MOE document analysis: external reasoning (no web search) → Claude overseer → vault note.
 * Falls back to analyzeDocument() if external model is unavailable.
 */
export async function analyzeDocumentWithMOE(docText, intent, entityName = '', config = null, agentCtx = null) {
  console.log(`\n🧠 MOE document analysis for ${entityName || 'entity'}...`)
  logEvent('vc-associate', 'moe_doc_start', entityName)

  const extAgents = config ? loadExternalAgents(config) : {}
  let reasoning = '', seanBrief = '', moeActive = false

  if (extAgents['grok-sean']) {
    try {
      const entityContext = entityName ? `\nEntity context: analysing a document related to ${entityName}.` : ''
      const docPrompt = `${intent}${entityContext}\n\nAnalyse the document below. Work only from the document — state clearly when something is missing or unclear.\n\nDocument:\n\n${docText}`
      console.log('  Stage 1: external reasoning model analysing document...')
      ;({ reasoning, text: seanBrief } = await callExternalAgentRaw(extAgents, 'grok-sean', docPrompt, 'vc-associate', { tools: [] }))
      moeActive = true
    } catch (err) {
      logEvent('vc-associate', 'moe_doc_fail', err.message)
      console.warn(`⚠️  External model failed — falling back to Claude: ${err.message}`)
    }
  }

  if (!moeActive) return analyzeDocument(docText, intent, entityName, agentCtx)

  console.log('  Stage 2: Claude overseer reviewing document analysis...')
  const profile = getUserProfile()
  const entityContext = entityName ? `Context: analysing a document related to ${entityName}.` : ''

  client = client || new Anthropic()
  const response = await client.messages.create({
    model: 'claude-opus-4-6',
    max_tokens: 4000,
    system: [
      { type: 'text', text: `${OVERSEER_SYSTEM}\n\n---\n\n${profile}\n\n${entityContext}`, cache_control: { type: 'ephemeral' } },
      { type: 'text', text: `Today's date is ${today()}.` }
    ],
    messages: [{ role: 'user', content:
      `Intent: ${intent}\n` +
      (entityName ? `Entity: ${entityName}\n` : '') +
      `\n--- REASONING ---\n${reasoning || '(not available)'}\n\n` +
      `--- ANALYSIS ---\n${seanBrief}\n\n` +
      `Produce a concise structured note:\n\n` +
      `**TLDR:** 2-3 sentences.\n\n## Key Findings\n\n## Actions / Recommendations\n\n## Risks and Open Questions\n\n## Overseer Note\n<Where you corrected or extended the analysis.>`
    }],
  })

  const tokens = response.usage.input_tokens + response.usage.output_tokens
  trackTokens(tokens)

  const text = response.content.find(b => b.type === 'text')?.text?.trim()
  if (!text) throw new Error('MOE overseer returned no document analysis')

  const intentSlug = intent.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 30).replace(/-$/, '')
  const entitySlug = (entityName || 'entity').toLowerCase().replace(/[^a-z0-9]+/g, '-')
  const vaultPath  = `Essays/${today()}-${entitySlug}-${intentSlug}-moe.md`
  const vaultContent = `---\ntitle: "${entityName} — ${intent}"\ndate: ${today()}\nagent: MOE\nentity: ${entityName}\ntags: [analysis, ${entitySlug}]\n---\n\n${text}\n`

  try { await writeNote(vaultPath, vaultContent) } catch (e) { console.warn(`⚠️  Vault save failed: ${e.message}`) }

  logEvent('vc-associate', 'moe_doc_done', `${tokens} tokens → ${vaultPath}`)
  return { text, tokens, agent: 'MOE (external reasoning + Claude overseer)', vaultPath }
}
