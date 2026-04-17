/**
 * rss.js — RSS/Atom feed fetcher for Majordomo media agent
 *
 * Parses the OPML feed list, fetches all feeds in parallel (with timeout),
 * and returns recent items suitable for Claude to digest.
 *
 * No external XML library — RSS/Atom is predictable enough for regex extraction.
 */

import { readFileSync } from 'fs'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const OPML_PATH = join(__dirname, '../../config/opml-feeds.xml')

const FETCH_TIMEOUT_MS = 6000
const MAX_CONCURRENT   = 15
const USER_AGENT       = 'Majordomo/1.0 (personal RSS reader; +https://github.com/)'

// --- OPML parser ---

export function parseOpml(xml) {
  const feeds = []
  // Match <outline type="rss" ...> elements
  const re = /<outline[^>]+type=["']rss["'][^>]*>/gi
  let m
  while ((m = re.exec(xml)) !== null) {
    const tag = m[0]
    const title  = attr(tag, 'title') || attr(tag, 'text') || 'Unknown'
    const xmlUrl = attr(tag, 'xmlUrl')
    if (xmlUrl) feeds.push({ title, url: xmlUrl })
  }
  return feeds
}

function attr(tag, name) {
  const re = new RegExp(`${name}=["']([^"']+)["']`, 'i')
  const m = tag.match(re)
  return m ? decode(m[1]) : null
}

function decode(s) {
  return s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
}

// --- RSS/Atom item parser ---

function extractAll(xml, tag) {
  const results = []
  const open  = new RegExp(`<${tag}[\\s>]`, 'gi')
  const close = new RegExp(`</${tag}>`, 'gi')
  let start
  while ((start = open.exec(xml)) !== null) {
    close.lastIndex = start.index
    const end = close.exec(xml)
    if (end) results.push(xml.slice(start.index, end.index + end[0].length))
  }
  return results
}

function firstTag(xml, ...tags) {
  for (const tag of tags) {
    // CDATA
    const cdata = xml.match(new RegExp(`<${tag}[^>]*><!\\[CDATA\\[([\\s\\S]*?)\\]\\]>`, 'i'))
    if (cdata) return cdata[1].trim()
    // Plain
    const plain = xml.match(new RegExp(`<${tag}[^>]*>([^<]+)`, 'i'))
    if (plain) return plain[1].trim()
    // Self-closing href attr (Atom <link href="..."/>)
    const href = xml.match(new RegExp(`<${tag}[^>]+href=["']([^"']+)["']`, 'i'))
    if (href) return href[1].trim()
  }
  return ''
}

function parseDate(str) {
  if (!str) return null
  const d = new Date(str)
  return isNaN(d.getTime()) ? null : d
}

function stripHtml(html) {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300)
}

function parseItems(xml, feedTitle, feedUrl) {
  // RSS uses <item>, Atom uses <entry>
  const itemBlocks = extractAll(xml, 'item')
  const entryBlocks = extractAll(xml, 'entry')
  const blocks = itemBlocks.length ? itemBlocks : entryBlocks

  return blocks.map(block => {
    const title = decode(firstTag(block, 'title')) || '(no title)'
    // RSS: <link> as text, Atom: <link href="..."/>
    const link  = firstTag(block, 'link') || feedUrl
    const pubDateStr = firstTag(block, 'pubDate', 'published', 'updated', 'dc:date')
    const pubDate = parseDate(pubDateStr)
    const rawDesc = firstTag(block, 'description', 'summary', 'content:encoded', 'content')
    const description = rawDesc ? stripHtml(decode(rawDesc)) : ''

    return { feedTitle, feedUrl, title, link, pubDate, description }
  }).filter(item => item.title)
}

// --- Fetch a single feed ---

async function fetchFeed(feed) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
  try {
    const res = await fetch(feed.url, {
      signal: controller.signal,
      headers: { 'User-Agent': USER_AGENT, 'Accept': 'application/rss+xml, application/atom+xml, application/xml, text/xml' }
    })
    clearTimeout(timer)
    if (!res.ok) return []
    const xml = await res.text()
    return parseItems(xml, feed.title, feed.url)
  } catch {
    clearTimeout(timer)
    return []  // Dead feed — skip silently
  }
}

// --- Batch fetch with concurrency limit ---

async function batchFetch(feeds, concurrency = MAX_CONCURRENT) {
  const results = []
  for (let i = 0; i < feeds.length; i += concurrency) {
    const chunk = feeds.slice(i, i + concurrency)
    const settled = await Promise.allSettled(chunk.map(f => fetchFeed(f)))
    for (const r of settled) {
      if (r.status === 'fulfilled') results.push(...r.value)
    }
  }
  return results
}

// --- Public API ---

/**
 * Load OPML and fetch all feeds. Returns items from the last `hours` hours,
 * sorted newest-first. Podcasts are included but flagged.
 */
export async function getRecentItems(hours = 48) {
  const opmlXml = readFileSync(OPML_PATH, 'utf8')
  const feeds   = parseOpml(opmlXml)

  const cutoff  = new Date(Date.now() - hours * 60 * 60 * 1000)
  const all     = await batchFetch(feeds)

  // Filter to recent items, deduplicate by link
  const seen = new Set()
  const recent = all
    .filter(item => {
      if (!item.pubDate || item.pubDate < cutoff) return false
      if (seen.has(item.link)) return false
      seen.add(item.link)
      return true
    })
    .sort((a, b) => b.pubDate - a.pubDate)

  return recent
}

/**
 * Return a summary of feed health: total feeds, how many returned items,
 * total recent items. Useful for debugging.
 */
export async function getFeedStatus() {
  const opmlXml = readFileSync(OPML_PATH, 'utf8')
  const feeds   = parseOpml(opmlXml)
  const cutoff  = new Date(Date.now() - 48 * 60 * 60 * 1000)

  let liveCount = 0
  const allItems = await batchFetch(feeds)
  const feedsSeen = new Set(allItems.map(i => i.feedUrl))
  liveCount = feedsSeen.size

  const recent = allItems.filter(i => i.pubDate && i.pubDate >= cutoff)

  return {
    totalFeeds:   feeds.length,
    liveFeeds:    liveCount,
    recentItems:  recent.length,
    oldestRecent: recent.length ? recent[recent.length - 1].pubDate?.toISOString() : null,
    newestRecent: recent.length ? recent[0].pubDate?.toISOString() : null,
  }
}
