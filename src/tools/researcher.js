import Anthropic from '@anthropic-ai/sdk'
import { loadSoul } from '../memory/soul.js'
import { getSandyProfile, trackTokens } from '../memory/db.js'
import { writeNote } from './obsidian.js'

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
  const profile = getSandyProfile()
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
 * @param {string} intent      — what Sandy wants (board prep, financial triage, etc.)
 * @param {string} entityName  — e.g. "Acme Corp" — gives Sean context on the relationship
 * @param {object} agentCtx    — AgentContext for budget tracking (optional)
 */
export async function analyzeDocument(docText, intent, entityName = '', agentCtx = null) {
  console.log(`\n🔍 Sean analysing document for ${entityName || 'entity'}...`)

  const soul    = loadSoul('vc-associate')
  const profile = getSandyProfile()

  const entityContext = entityName
    ? `\n\nEntity context: Sandy is Board Director at ${entityName}. Frame analysis from a board-level perspective — what does a director need to know and act on?`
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
