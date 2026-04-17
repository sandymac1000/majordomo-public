/**
 * ingest.js — Document text extraction for Majordomo
 *
 * Extracts clean text from PDF, DOCX, XLSX, PPTX, and plain text files.
 * Returns { text, metadata } suitable for passing to an agent.
 *
 * Dependencies (all installed):
 *   pdf-parse  — PDF text extraction
 *   mammoth    — DOCX → clean markdown/text
 *   xlsx       — Excel (XLS/XLSX/CSV) to text
 *
 * PPTX is handled via ZIP+XML extraction (no extra library needed —
 * PPTX is just a ZIP containing slide XML files).
 *
 * Usage:
 *   import { extractText } from './ingest.js'
 *   const { text, metadata } = await extractText(buffer, 'board-pack.pdf')
 */

import { createRequire } from 'module'
import { createUnzip }   from 'zlib'
import { Writable }      from 'stream'

const require = createRequire(import.meta.url)

// --- Helpers ---

function ext(filename) {
  return filename.split('.').pop().toLowerCase()
}

function truncate(text, maxChars = 120000) {
  if (text.length <= maxChars) return text
  return text.slice(0, maxChars) + `\n\n[Truncated — ${text.length - maxChars} chars omitted]`
}

function clean(text) {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\n{4,}/g, '\n\n\n')  // collapse excessive blank lines
    .replace(/[ \t]+$/gm, '')       // trailing whitespace per line
    .trim()
}

// --- PDF ---

async function extractPdf(buffer) {
  const pdfParse = require('pdf-parse')
  const result   = await pdfParse(buffer)
  return {
    text:     clean(result.text),
    metadata: {
      pages:   result.numpages,
      info:    result.info,
      format:  'pdf',
    }
  }
}

// --- DOCX ---

async function extractDocx(buffer) {
  const mammoth = require('mammoth')
  const result  = await mammoth.extractRawText({ buffer })
  return {
    text:     clean(result.value),
    metadata: {
      warnings: result.messages?.filter(m => m.type === 'warning').map(m => m.message),
      format:   'docx',
    }
  }
}

// --- XLSX / XLS / CSV ---

async function extractXlsx(buffer) {
  const XLSX = require('xlsx')
  const wb   = XLSX.read(buffer, { type: 'buffer' })

  const sheets = wb.SheetNames.map(name => {
    const ws   = wb.Sheets[name]
    const rows = XLSX.utils.sheet_to_csv(ws, { blankrows: false })
    return `### Sheet: ${name}\n\n${rows}`
  })

  return {
    text:     clean(sheets.join('\n\n')),
    metadata: {
      sheets:  wb.SheetNames,
      format:  'xlsx',
    }
  }
}

// --- PPTX — ZIP + XML extraction ---

async function extractPptx(buffer) {
  // PPTX is a ZIP. Slides live in ppt/slides/slide*.xml
  // We extract text nodes from the XML — no library needed.

  const unzipper = (await import('unzipper')).default || (await import('unzipper'))
  const zip      = await unzipper.Open.buffer(buffer)

  const slideFiles = zip.files
    .filter(f => /^ppt\/slides\/slide\d+\.xml$/.test(f.path))
    .sort((a, b) => {
      const na = parseInt(a.path.match(/\d+/)[0])
      const nb = parseInt(b.path.match(/\d+/)[0])
      return na - nb
    })

  const slideTexts = await Promise.all(slideFiles.map(async (f, i) => {
    const content = await f.buffer()
    const xml     = content.toString('utf8')
    // Extract text from <a:t> nodes (DrawingML text runs)
    const texts   = []
    const re      = /<a:t[^>]*>([\s\S]*?)<\/a:t>/g
    let m
    while ((m = re.exec(xml)) !== null) {
      const t = m[1].trim()
      if (t) texts.push(t)
    }
    return `### Slide ${i + 1}\n\n${texts.join(' ')}`
  }))

  return {
    text:     clean(slideTexts.join('\n\n')),
    metadata: {
      slides: slideFiles.length,
      format: 'pptx',
    }
  }
}

// --- Plain text / Markdown ---

async function extractText_(buffer) {
  return {
    text:     clean(buffer.toString('utf8')),
    metadata: { format: 'text' }
  }
}

// --- Public API ---

const SUPPORTED = ['pdf', 'docx', 'xlsx', 'xls', 'csv', 'pptx', 'txt', 'md']

/**
 * Extract text from a document buffer.
 *
 * @param {Buffer} buffer   — file contents
 * @param {string} filename — used to determine file type
 * @param {object} opts
 * @param {number} opts.maxChars — max chars to return (default 120k)
 *
 * @returns {{ text: string, metadata: object, filename: string, wordCount: number }}
 */
export async function extractText(buffer, filename, { maxChars = 120000 } = {}) {
  const type = ext(filename)

  if (!SUPPORTED.includes(type)) {
    throw new Error(`Unsupported file type: .${type}. Supported: ${SUPPORTED.join(', ')}`)
  }

  let result
  switch (type) {
    case 'pdf':            result = await extractPdf(buffer);   break
    case 'docx':           result = await extractDocx(buffer);  break
    case 'xlsx':
    case 'xls':
    case 'csv':            result = await extractXlsx(buffer);  break
    case 'pptx':           result = await extractPptx(buffer);  break
    case 'txt':
    case 'md':             result = await extractText_(buffer);  break
    default: throw new Error(`Unhandled type: ${type}`)
  }

  const text = truncate(result.text, maxChars)
  return {
    text,
    metadata:  result.metadata,
    filename,
    wordCount: text.split(/\s+/).filter(Boolean).length,
    charCount: text.length,
  }
}

/**
 * Format extracted document for passing to an agent.
 * Wraps text with filename + metadata header.
 */
export function formatForAgent(extracted) {
  const { text, filename, metadata, wordCount } = extracted
  return `## Document: ${filename}
Format: ${metadata.format} | Words: ~${wordCount.toLocaleString()}
${metadata.pages  ? `Pages: ${metadata.pages}` : ''}
${metadata.slides ? `Slides: ${metadata.slides}` : ''}
${metadata.sheets ? `Sheets: ${metadata.sheets.join(', ')}` : ''}

---

${text}`
}

export const SUPPORTED_EXTENSIONS = SUPPORTED
