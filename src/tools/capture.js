/**
 * capture.js — Quick capture: photo/URL/voice → Obsidian note
 *
 * Handles three capture modes from Telegram:
 *   1. Photo    → Claude Vision → Inbox/
 *   2. URL      → fetch + extract → Prompts/ (prompts) or Inbox/ (articles)
 *   3. Voice    → Whisper → concierge (handled in webhook)
 *
 * URL capture detects x.com/twitter.com and handles gracefully when blocked.
 * Prompts go to Prompts/, everything else to Inbox/.
 */

import Anthropic             from '@anthropic-ai/sdk'
import { writeNote }         from './obsidian.js'
import { trackTokens }       from '../memory/db.js'
import { readFileSync }      from 'fs'
import { join, dirname }     from 'path'
import { fileURLToPath }     from 'url'

const __dirname = dirname(fileURLToPath(import.meta.url))

let client

function loadEntities() {
  try {
    const sandy = JSON.parse(readFileSync(join(__dirname, '../../config/sandy.json'), 'utf8'))
    const orgs   = (sandy.entities?.orgs   || []).map(e => e.name)
    const people = (sandy.entities?.people || []).map(e => e.name)
    return [...orgs, ...people]
  } catch { return [] }
}

/**
 * Detect entity mentions in caption text.
 * Returns array of matched entity names.
 */
function detectEntities(caption) {
  if (!caption) return []
  const entities = loadEntities()
  const lower = caption.toLowerCase()
  return entities.filter(e => lower.includes(e.toLowerCase()))
}

function slugify(text) {
  return text.toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .slice(0, 40)
}

function timestamp() {
  const now = new Date()
  const d = now.toISOString().slice(0, 10)
  const t = now.toTimeString().slice(0, 5).replace(':', '-')
  return { date: d, time: t, iso: now.toISOString() }
}

/**
 * Capture an image (buffer) into Obsidian Inbox.
 *
 * @param {Buffer} imageBuffer — raw image bytes
 * @param {string} mimeType    — 'image/jpeg' | 'image/png' | 'image/webp'
 * @param {string} caption     — Sandy's caption / intent note (may be empty)
 * @returns {{ path: string, title: string, entities: string[] }}
 */
export async function captureImage(imageBuffer, mimeType = 'image/jpeg', caption = '') {
  client = client || new Anthropic()

  const ts       = timestamp()
  const entities = detectEntities(caption)

  // --- Vision extraction ---
  const messages = [{
    role: 'user',
    content: [
      {
        type: 'image',
        source: { type: 'base64', media_type: mimeType, data: imageBuffer.toString('base64') },
      },
      {
        type: 'text',
        text: [
          'Extract the content from this image for a personal knowledge base.',
          'Return a JSON object with these fields:',
          '  title: short descriptive title (5-8 words)',
          '  summary: 2-3 sentence summary of the content',
          '  key_points: array of 3-6 bullet points (strings, no leading dash)',
          '  content_type: one of article | chart | table | photo | screenshot | document | whiteboard | other',
          '  source: publication or source name if visible, else null',
          caption ? `\nSandy's note: "${caption}" — use this to inform the title and context.` : '',
          'Output ONLY the JSON, no markdown wrapper.',
        ].filter(Boolean).join('\n'),
      },
    ],
  }]

  const response = await client.messages.create({
    model:      'claude-haiku-4-5-20251001',
    max_tokens: 600,
    messages,
  })

  const tokens = response.usage.input_tokens + response.usage.output_tokens
  trackTokens(tokens)

  let extracted = { title: 'Captured note', summary: '', key_points: [], content_type: 'other', source: null }
  try {
    const raw = response.content[0]?.text?.trim() || '{}'
    const json = raw.replace(/^```json?\s*/i, '').replace(/```\s*$/, '')
    extracted = { ...extracted, ...JSON.parse(json) }
  } catch (e) {
    console.warn('capture.js: Vision JSON parse failed, using raw text:', e.message)
    extracted.summary = response.content[0]?.text?.trim() || ''
  }

  // --- Build Obsidian note ---
  const titleSlug = slugify(extracted.title)
  const path      = `Inbox/${ts.date}-${ts.time}-${titleSlug}.md`

  const entityLinks = entities.map(e => `[[${e}]]`).join(', ')
  const keyPoints   = (extracted.key_points || []).map(p => `- ${p}`).join('\n')

  const note = `---
type: capture
source_type: ${extracted.content_type}
source: ${extracted.source || 'telegram'}
captured: ${ts.iso}
entities: [${entities.map(e => `"${e}"`).join(', ')}]
tags: [inbox, capture]
---

# ${extracted.title}

${caption ? `> **Sandy's note:** ${caption}\n` : ''}
## Summary
${extracted.summary}

## Key Points
${keyPoints || '_None extracted._'}

## Context
${entityLinks ? `**Related:** ${entityLinks}` : ''}
**Source:** ${extracted.source || 'unknown'}
**Captured:** ${ts.date} ${ts.time.replace('-', ':')}

---
_Captured via Telegram photo._
`

  await writeNote(path, note)

  return {
    path,
    title:     extracted.title,
    entities,
    summary:   extracted.summary,
    keyPoints: extracted.key_points || [],
  }
}

/**
 * Detect if a string is a bare URL (http/https).
 */
export function isUrl(text) {
  return /^https?:\/\/\S+$/.test(text.trim())
}

/**
 * Capture a URL into Obsidian.
 * - Prompts (x.com, twitter.com, or caption mentions 'prompt') → Prompts/
 * - Everything else → Inbox/
 *
 * For X/Twitter: attempts fetch; if blocked, saves URL + caption only.
 *
 * @param {string} url     — the URL to capture
 * @param {string} caption — Sandy's note / intent (may be empty)
 * @returns {{ path, title, summary, folder }}
 */
export async function captureUrl(url, caption = '') {
  client = client || new Anthropic()

  const ts       = timestamp()
  const entities = detectEntities(caption)
  const isTwitter = /^https?:\/\/(x\.com|twitter\.com|mobile\.x\.com)/.test(url)

  // Determine folder
  const isPrompt = isTwitter ||
    /prompt/i.test(caption) ||
    /x\.com|twitter\.com/i.test(url)
  const folder = isPrompt ? 'Prompts' : 'Inbox'

  // --- Fetch page content ---
  let rawHtml = ''
  let fetchedOk = false

  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml',
      },
      signal: AbortSignal.timeout(10000),
      redirect: 'follow',
    })
    if (res.ok) {
      rawHtml = await res.text()
      fetchedOk = true
    }
  } catch (e) {
    console.warn(`captureUrl: fetch failed for ${url}:`, e.message)
  }

  // Strip HTML to readable text (basic — good enough for Claude)
  function stripHtml(html) {
    return html
      .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
      .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s{3,}/g, '\n\n')
      .slice(0, 8000)  // cap for token budget
      .trim()
  }

  const pageText = fetchedOk ? stripHtml(rawHtml) : ''

  // --- Claude extraction ---
  let extracted = {
    title: caption || url,
    summary: '',
    prompt_text: '',
    content_type: isPrompt ? 'prompt' : 'article',
    tags: [],
  }

  if (pageText || caption) {
    const systemPrompt = isPrompt
      ? 'You extract AI prompts and prompt engineering insights from web content for a personal knowledge base.'
      : 'You extract key information from web articles for a personal knowledge base.'

    const userMsg = [
      `URL: ${url}`,
      caption ? `Sandy's note: "${caption}"` : '',
      pageText ? `\nPage content:\n${pageText}` : '\n(Page could not be fetched — use URL and note only)',
    ].filter(Boolean).join('\n')

    const instructions = isPrompt ? `
Return JSON:
  title: short descriptive title
  summary: 1-2 sentences on what this prompt/technique does
  prompt_text: the actual prompt text verbatim if extractable, else ""
  use_case: what it's good for
  tags: array of 2-4 relevant tags (e.g. "writing", "analysis", "system-prompt")
Output ONLY JSON.` : `
Return JSON:
  title: short descriptive title
  summary: 2-3 sentence summary
  key_points: array of 3-5 bullet strings
  content_type: article | tool | paper | video | other
  tags: array of 2-4 tags
Output ONLY JSON.`

    const response = await client.messages.create({
      model:      'claude-haiku-4-5-20251001',
      max_tokens: 500,
      messages: [{ role: 'user', content: `${systemMsg}\n\n${userMsg}\n\n${instructions}`.replace('${systemMsg}', systemPrompt) }],
    })

    const tokens = response.usage.input_tokens + response.usage.output_tokens
    trackTokens(tokens)

    try {
      const raw = response.content[0]?.text?.trim() || '{}'
      const json = raw.replace(/^```json?\s*/i, '').replace(/```\s*$/, '')
      extracted = { ...extracted, ...JSON.parse(json) }
    } catch { /* use defaults */ }
  }

  // --- Build note ---
  const titleSlug = slugify(extracted.title || 'capture')
  const path      = `${folder}/${ts.date}-${ts.time}-${titleSlug}.md`
  const entityLinks = entities.map(e => `[[${e}]]`).join(', ')
  const tagsYaml  = [...(extracted.tags || []), 'capture', folder.toLowerCase()].map(t => `"${t}"`).join(', ')

  const note = isPrompt ? `---
type: prompt
source: ${url}
captured: ${ts.iso}
entities: [${entities.map(e => `"${e}"`).join(', ')}]
tags: [${tagsYaml}]
fetched: ${fetchedOk}
---

# ${extracted.title}

${caption ? `> **Sandy's note:** ${caption}\n` : ''}
## Summary
${extracted.summary || '_No summary extracted._'}

## Prompt
${extracted.prompt_text ? `\`\`\`\n${extracted.prompt_text}\n\`\`\`` : `_See source: [${url}](${url})_`}

## Use Case
${extracted.use_case || ''}

## Source
[${url}](${url})
**Captured:** ${ts.date} ${ts.time.replace('-', ':')}
${entityLinks ? `**Related:** ${entityLinks}` : ''}
` : `---
type: article
source: ${url}
captured: ${ts.iso}
entities: [${entities.map(e => `"${e}"`).join(', ')}]
tags: [${tagsYaml}]
fetched: ${fetchedOk}
---

# ${extracted.title}

${caption ? `> **Sandy's note:** ${caption}\n` : ''}
## Summary
${extracted.summary || '_No summary extracted._'}

## Key Points
${(extracted.key_points || []).map(p => `- ${p}`).join('\n') || '_None extracted._'}

## Source
[${url}](${url})
**Captured:** ${ts.date} ${ts.time.replace('-', ':')}
${entityLinks ? `**Related:** ${entityLinks}` : ''}
`

  await writeNote(path, note)

  return {
    path,
    title:   extracted.title,
    folder,
    summary: extracted.summary,
    fetched: fetchedOk,
  }
}

/**
 * Download a Telegram file by file_id and return as Buffer.
 */
export async function downloadTelegramFile(fileId, botToken) {
  const pathRes  = await fetch(`https://api.telegram.org/bot${botToken}/getFile?file_id=${fileId}`)
  const pathData = await pathRes.json()
  if (!pathData.ok) throw new Error(`Telegram getFile failed: ${pathData.description}`)

  const filePath = pathData.result.file_path
  const ext      = filePath.split('.').pop()?.toLowerCase() || 'jpg'
  const mime     = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg'

  const fileRes  = await fetch(`https://api.telegram.org/file/bot${botToken}/${filePath}`)
  if (!fileRes.ok) throw new Error(`Telegram file download failed: ${fileRes.status}`)

  const buffer = Buffer.from(await fileRes.arrayBuffer())
  return { buffer, mime }
}
