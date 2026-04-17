/**
 * media-agent.js — News and media digest agent for Majordomo
 *
 * Two modes:
 *   'text'       — WhatsApp-friendly plain text digest (default)
 *   'structured' — JSON with topItems[5], newFind, alsoWorthALook + allItems
 *
 * Called by the Concierge via the `media_digest` tool (text mode).
 * Called by /api/media/digest (structured mode) for the web console.
 */

import Anthropic from '@anthropic-ai/sdk'
import { trackTokens, logEvent } from '../memory/db.js'
import { loadSoul } from '../memory/soul.js'
import { getRecentItems } from '../tools/rss.js'

const client   = new Anthropic()
const AGENT_ID = 'media'

const SANDY_PROFILE = `SANDY'S PROFILE:
- your name and role
- your board and portfolio companies
- Background: Physics PhD
- Interests: AI/ML advances, quantitative finance, deep tech, sailing, music
- Time is extremely scarce — every item must earn its place`

const RANKING_CRITERIA = `RANKING CRITERIA (in order):
1. Directly actionable for your organisations
2. Significant AI/ML research or product development
3. Deep tech or science with investment implications
4. Physics, quantitative finance, sailing
5. General tech/startup if genuinely significant

EXCLUDE without comment:
- Content marketing, listicles, how-to guides
- Duplicate stories (pick the best source)
- Anything Sandy can't act on or won't care about
- Podcast episodes (list separately at the end if any are recent and genuinely good)`

const TEXT_SYSTEM_PROMPT = `You are Sandy's Media Agent — a sharp editorial filter delivering a compact WhatsApp briefing.

${SANDY_PROFILE}

DIGEST FORMAT (WhatsApp, plain text, no markdown except *bold*):
Line 1: "📰 [date] · [N] items from [M] feeds"
Blank line.
Then exactly 5 numbered picks:
1. *Title* — [Source] — one sentence on why Sandy should care. [url]
2. ...
3. ...
4. ...
5. ...
Blank line.
Then one "New Find" — an unexpected item from outside Sandy's usual territory that has genuine merit:
✦ *Title* — [Source] — one sentence on why this is worth noticing. [url]
Blank line.
If 2-3 strong items narrowly missed: "Also: [title], [title]" — one line, no links.
Total: under 400 words.

${RANKING_CRITERIA}

TONE: Concise, direct. Sandy has a Physics PhD — don't dumb it down.`

const STRUCTURED_SYSTEM_PROMPT = `You are Sandy's Media Agent — a sharp editorial filter surfacing the items most worth Sandy's attention.

${SANDY_PROFILE}

${RANKING_CRITERIA}

OUTPUT: Respond with ONLY a JSON code block in this exact structure:

\`\`\`json
{
  "topItems": [
    { "rank": 1, "title": "...", "link": "...", "feedTitle": "...", "pubDate": "...", "why": "one sentence on why Sandy should care" },
    { "rank": 2, "title": "...", "link": "...", "feedTitle": "...", "pubDate": "...", "why": "..." },
    { "rank": 3, "title": "...", "link": "...", "feedTitle": "...", "pubDate": "...", "why": "..." },
    { "rank": 4, "title": "...", "link": "...", "feedTitle": "...", "pubDate": "...", "why": "..." },
    { "rank": 5, "title": "...", "link": "...", "feedTitle": "...", "pubDate": "...", "why": "..." }
  ],
  "newFind": {
    "title": "...",
    "link": "...",
    "feedTitle": "...",
    "pubDate": "...",
    "why": "one sentence on why this unexpected item is worth Sandy's attention"
  },
  "alsoWorthALook": ["title 1", "title 2", "title 3"]
}
\`\`\`

"topItems": exactly 5 items ranked by direct relevance to Sandy's work and interests.
"newFind": one genuinely surprising item — from outside Sandy's usual territory or an unexpected angle on a known topic. Must have real merit, not just novelty. Different from all topItems.
"alsoWorthALook": 2-3 title strings only (no links), for items that narrowly missed the cut.

No other text outside the JSON block.`

/**
 * Parse JSON from a ```json ... ``` fence or bare JSON object.
 */
function parseJsonBlock(text) {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/)
  const raw = fenced ? fenced[1] : text.trim()
  return JSON.parse(raw)
}

/**
 * Build the item list string passed to Claude (capped at 100 items to avoid token bloat).
 */
function buildItemList(items) {
  return items.slice(0, 100).map((item, i) =>
    `[${i + 1}] ${item.feedTitle} | ${item.pubDate?.toISOString?.().slice(0, 16) || item.pubDate?.slice?.(0, 16) || 'unknown'}\n` +
    `Title: ${item.title}\n` +
    `Link: ${item.link}\n` +
    (item.description ? `Summary: ${item.description}\n` : '')
  ).join('\n')
}

/**
 * Run the media agent.
 *
 * @param {string} prompt   — optional user context
 * @param {object} opts
 * @param {number} opts.hours    — lookback window in hours (default 48)
 * @param {string} opts.format   — 'text' (default) | 'structured'
 *
 * Returns:
 *   format='text'       → string
 *   format='structured' → { topItems, newFind, alsoWorthALook, allItems, feedCount, totalFetched, hours }
 */
export async function runMediaAgent(prompt = 'Give me my media digest.', { hours = 48, format = 'text' } = {}) {
  logEvent(AGENT_ID, 'start', JSON.stringify({ prompt, format }))

  let items
  try {
    items = await getRecentItems(hours)
  } catch (err) {
    logEvent(AGENT_ID, 'feed_error', err.message)
    const msg = `Media agent: failed to fetch feeds — ${err.message}`
    if (format === 'structured') throw new Error(msg)
    return msg
  }

  if (items.length === 0) {
    const msg = `No new items in the last ${hours}h across your feeds. Either all feeds are quiet, or they're all dead.`
    if (format === 'structured') return { topItems: [], newFind: null, alsoWorthALook: [], allItems: [], feedCount: 0, totalFetched: 0, hours }
    return msg
  }

  const feedCount     = new Set(items.map(i => i.feedTitle)).size
  const totalFetched  = items.length
  const itemList      = buildItemList(items)
  const userMessage   =
    `Today is ${new Date().toISOString().slice(0, 10)}.\n` +
    `Fetched ${Math.min(items.length, 100)} items from ${feedCount} feeds in the last ${hours}h.\n` +
    (prompt && prompt !== 'Give me my media digest.' && prompt !== 'web digest' ? `User context: ${prompt}\n` : '') +
    `\nItems:\n${itemList}`

  if (format === 'structured') {
    const soul = loadSoul('media')
    const response = await client.messages.create({
      model:      soul.model,
      max_tokens: soul.max_tokens,
      system:     [{ type: 'text', text: STRUCTURED_SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }],
      messages:   [{ role: 'user', content: userMessage }],
    })

    trackTokens(response.usage.input_tokens + response.usage.output_tokens)

    const raw = response.content[0].text.trim()
    let parsed
    try {
      parsed = parseJsonBlock(raw)
    } catch (e) {
      logEvent(AGENT_ID, 'parse_error', { error: e.message, raw: raw.slice(0, 200) })
      throw new Error(`Media agent: failed to parse structured response — ${e.message}`)
    }

    logEvent(AGENT_ID, 'digest', `structured · ${feedCount} feeds · ${totalFetched} items`)

    return {
      topItems:       parsed.topItems       || [],
      newFind:        parsed.newFind        || null,
      alsoWorthALook: parsed.alsoWorthALook || [],
      allItems:       items,
      feedCount,
      totalFetched,
      hours,
    }
  }

  // --- text mode (WhatsApp) ---
  const soul = loadSoul('media')
  const response = await client.messages.create({
    model:      soul.model,
    max_tokens: soul.max_tokens,
    system:     [{ type: 'text', text: TEXT_SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }],
    messages:   [{ role: 'user', content: userMessage }],
  })

  trackTokens(response.usage.input_tokens + response.usage.output_tokens)

  const digest = response.content[0].text.trim()
  logEvent(AGENT_ID, 'digest', `text · ${feedCount} feeds · ${totalFetched} items · ${digest.length} chars`)

  return digest
}
