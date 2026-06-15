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

  const soul    = loadSoul('research-associate')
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
 * Used by Work tab document ingest (reports, briefs, etc.)
 * Budget is checked by the caller via AgentContext — Sean doesn't route through MD.
 *
 * @param {string} docText     — extracted document text (from ingest.js)
 * @param {string} intent      — what the user wants (summary, triage, etc.)
 * @param {string} entityName  — e.g. a company or project name — gives Sean context
 * @param {object} agentCtx    — AgentContext for budget tracking (optional)
 */
export async function analyzeDocument(docText, intent, entityName = '', agentCtx = null) {
  console.log(`\n🔍 Sean analysing document for ${entityName || 'entity'}...`)

  const soul    = loadSoul('research-associate')
  const profile = getUserProfile()

  const entityContext = entityName
    ? `\n\nEntity context: ${entityName}. Frame the analysis around what the user needs to know and act on regarding this entity.`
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
  const vaultContent = `---\ntitle: "${entityName} — ${intent}"\ndate: ${today()}\nagent: Sean\nentity: ${entityName}\ntags: [research, ${entitySlug}]\n---\n\n${text}\n`

  try {
    await writeNote(vaultPath, vaultContent)
    console.log(`✅ Saved to vault: ${vaultPath}`)
  } catch (e) {
    console.warn(`⚠️  Vault save failed (analysis still returned): ${e.message}`)
  }

  console.log(`✅ Sean analysis complete — ${tokens} tokens`)
  return { text, tokens, agent: 'Sean', vaultPath }
}

// --- MOE (Mixture of Experts) path ---
// Sean (Grok reasoning) leads the analysis; Claude oversees, reviews, formats.

const OVERSEER_SYSTEM = `You are the overseer in a two-stage research process.

Sean (a Grok reasoning model) has just completed a deep research brief on a query for the user. You will receive:
1. Sean's chain-of-thought reasoning (his working)
2. Sean's analytical conclusions

Your job:
- Review Sean's reasoning for logical gaps, unsupported claims, or overlooked angles
- Add anything material Sean missed — especially context the user already has on this topic (known entities, prior research, relationships)
- Correct any errors of fact or logic you can identify
- Produce the final formatted Obsidian note for the user's vault

Don't simplify. Be direct. If Sean's analysis is solid, say so briefly and don't pad. If there are gaps, fill them.`

const OVERSEER_OUTPUT_FORMAT = `Output ONLY valid markdown with this exact structure:

---
title: "<descriptive title>"
type: concept|comparison|entity
status: draft
agent: Sean+Claude MOE
created: ${today()}
updated: ${today()}
tags: [research, <2-5 relevant tags>]
entities: [<[[wikilinks]] to key companies/people/projects>]
topic: [[<primary topic or sector>]]
---

**TLDR:** <2-3 sentences. Thesis or pass, and why.>

## The Secret
<What does this company/technology believe that most people don't?>

## Load-Bearing Assumptions
<The 2-3 things that have to be true. Flag which are most uncertain.>

## Technology Assessment
<Does the technical claim hold up? Go deep.>

## Bear Case
<The strongest argument against. State it plainly.>

## Open Questions
<What would change the view before conviction.>

## X Signal
<What practitioners are saying on X — not journalists.>

## Overseer Note
<One short paragraph: where you agreed with Sean, where you corrected or added, overall confidence in the analysis.>

## Timeline
- ${today()}: Initial research (Sean + Claude MOE)`

const FALLBACK_RESEARCH_PROMPT = `Research the query and produce a structured analysis note in Obsidian markdown with YAML frontmatter. Cover: thesis, load-bearing assumptions, technical assessment, bear case, open questions. Cite sources inline.`

/**
 * MOE research: Sean (Grok reasoning + web+X search) → Claude overseer → vault note.
 * Falls back to Claude-only if Grok is unavailable or budget exhausted.
 */
export async function researchWithMOE(query, config) {
  console.log(`\n🧠 MOE research: ${query}`)
  logEvent('research-associate', 'moe_start', query)

  const extAgents = loadExternalAgents(config)

  let reasoning = ''
  let seanBrief = ''
  let moeActive = false

  if (extAgents['grok-sean']) {
    try {
      console.log('  Stage 1: Sean researching with Grok reasoning + web+X search...')
      ;({ reasoning, text: seanBrief } = await callExternalAgentRaw(
        extAgents, 'grok-sean', query, 'research-associate'
      ))
      moeActive = true
    } catch (err) {
      const isBudget = err.code === 'BUDGET_EXHAUSTED'
      logEvent('research-associate', 'moe_grok_fail', err.message)
      console.warn(`⚠️  Grok-Sean ${isBudget ? 'budget exhausted' : 'failed'} — falling back to Claude-only: ${err.message}`)
    }
  } else {
    console.warn('⚠️  grok-sean not loaded — falling back to Claude-only research')
  }

  if (!moeActive) {
    return research(query, { systemPrompt: FALLBACK_RESEARCH_PROMPT, folder: 'wiki/research' })
  }

  // Stage 2: Claude overseer reviews + formats
  console.log('  Stage 2: Claude overseer reviewing...')
  const profile = getUserProfile()
  client = client || new Anthropic()

  const overseerUserMsg =
    `Query: ${query}\n\n` +
    `--- SEAN'S CHAIN-OF-THOUGHT (reasoning trace) ---\n${reasoning || '(not available)'}\n\n` +
    `--- SEAN'S ANALYTICAL BRIEF ---\n${seanBrief}\n\n` +
    `--- YOUR TASK ---\n${OVERSEER_OUTPUT_FORMAT}`

  const response = await client.messages.create({
    model:      'claude-opus-4-6',
    max_tokens: 4000,
    system: [
      { type: 'text', text: `${OVERSEER_SYSTEM}\n\n---\n\n${profile}`, cache_control: { type: 'ephemeral' } },
      { type: 'text', text: `Today's date is ${today()}.` }
    ],
    messages: [{ role: 'user', content: overseerUserMsg }],
  })

  const tokens = response.usage.input_tokens + response.usage.output_tokens
  trackTokens(tokens)

  const raw     = response.content.find(b => b.type === 'text')?.text
  const content = raw?.replace(/^```markdown\n/i, '').replace(/```$/, '').trim()
  if (!content) throw new Error('MOE overseer returned no content')

  const titleMatch = content.match(/title:\s*"([^"]+)"/)
  const title = titleMatch?.[1] || query
  const path  = `wiki/research/${today()}-${slug(title)}.md`

  await writeNote(path, content)
  logEvent('research-associate', 'moe_done', `${tokens} tokens → ${path}`)
  console.log(`✅ MOE note saved to ${path}`)

  return { path, title, content, agent: 'Sean+Claude MOE' }
}

/**
 * MOE document analysis: Sean (Grok reasoning, no web search) → Claude overseer → vault note.
 * Falls back to Claude-only if Grok is unavailable or budget exhausted.
 */
export async function analyzeDocumentWithMOE(docText, intent, entityName = '', config = null, agentCtx = null) {
  console.log(`\n🧠 MOE document analysis for ${entityName || 'entity'}...`)
  logEvent('research-associate', 'moe_doc_start', entityName)

  const extAgents = config ? loadExternalAgents(config) : {}
  let reasoning = ''
  let seanBrief = ''
  let moeActive = false

  if (extAgents['grok-sean']) {
    try {
      const entityContext = entityName
        ? `\nEntity context: ${entityName}. Analyse from the perspective of what the user needs to know and act on.`
        : ''
      const docPrompt =
        `${intent}${entityContext}\n\n` +
        `You are analysing an uploaded document — no web search needed. Work only from the document. State clearly when something is missing or unclear.\n\nDocument:\n\n${docText}`

      console.log('  Stage 1: Sean analysing document with Grok reasoning (no search)...')
      ;({ reasoning, text: seanBrief } = await callExternalAgentRaw(
        extAgents, 'grok-sean', docPrompt, 'research-associate', { tools: [] }
      ))
      moeActive = true
    } catch (err) {
      const isBudget = err.code === 'BUDGET_EXHAUSTED'
      logEvent('research-associate', 'moe_doc_grok_fail', err.message)
      console.warn(`⚠️  Grok-Sean ${isBudget ? 'budget exhausted' : 'failed'} — falling back to Claude-only: ${err.message}`)
    }
  } else {
    console.warn('⚠️  grok-sean not available — falling back to Claude-only document analysis')
  }

  if (!moeActive) {
    return analyzeDocument(docText, intent, entityName, agentCtx)
  }

  // Stage 2: Claude overseer
  console.log('  Stage 2: Claude overseer reviewing document analysis...')
  const profile = getUserProfile()
  const entityContext = entityName
    ? `Entity context: ${entityName}. Frame the final output around what the user needs to know and act on.`
    : ''

  client = client || new Anthropic()
  const response = await client.messages.create({
    model:      'claude-opus-4-6',
    max_tokens: 4000,
    system: [
      { type: 'text', text: `${OVERSEER_SYSTEM}\n\n---\n\n${profile}\n\n${entityContext}`, cache_control: { type: 'ephemeral' } },
      { type: 'text', text: `Today's date is ${today()}.` }
    ],
    messages: [{
      role: 'user',
      content:
        `Intent: ${intent}\n` +
        (entityName ? `Entity: ${entityName}\n` : '') +
        `\n--- SEAN'S REASONING ---\n${reasoning || '(not available)'}\n\n` +
        `--- SEAN'S ANALYSIS ---\n${seanBrief}\n\n` +
        `Produce a concise note:\n\n` +
        `**TLDR:** 2-3 sentences.\n\n## Key Findings\n\n## Recommended Actions\n\n## Risks and Open Questions\n\n## Overseer Note\n<Where you corrected or extended Sean's analysis.>`
    }],
  })

  const tokens = response.usage.input_tokens + response.usage.output_tokens
  trackTokens(tokens)

  const text = response.content.find(b => b.type === 'text')?.text?.trim()
  if (!text) throw new Error('MOE overseer returned no document analysis')

  const intentSlug = intent.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 30).replace(/-$/, '')
  const entitySlug = (entityName || 'entity').toLowerCase().replace(/[^a-z0-9]+/g, '-')
  const vaultPath  = `Essays/${today()}-${entitySlug}-${intentSlug}-moe.md`
  const vaultContent = `---\ntitle: "${entityName} — ${intent}"\ndate: ${today()}\nagent: Sean+Claude MOE\nentity: ${entityName}\ntags: [research, ${entitySlug}]\n---\n\n${text}\n`

  try {
    await writeNote(vaultPath, vaultContent)
    console.log(`✅ MOE analysis saved to vault: ${vaultPath}`)
  } catch (e) {
    console.warn(`⚠️  Vault save failed: ${e.message}`)
  }

  logEvent('research-associate', 'moe_doc_done', `${tokens} tokens → ${vaultPath}`)
  return { text, tokens, agent: 'Sean+Claude MOE', vaultPath }
}
