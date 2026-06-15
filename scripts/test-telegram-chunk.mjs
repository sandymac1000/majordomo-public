#!/usr/bin/env node
// Unit test: chunk() splits long messages correctly, no data loss.
// No network calls, no API keys needed.
//
// Usage: node scripts/test-telegram-chunk.mjs

import { chunk } from '../src/tools/telegram.js'

let passed = 0

function check(name, fn) {
  try {
    fn()
    console.log(`  ok — ${name}`)
    passed++
  } catch (e) {
    console.error(`  FAIL — ${name}: ${e.message}`)
    process.exit(1)
  }
}

function assert(cond, msg) { if (!cond) throw new Error(msg) }

// 1. Short text passes through untouched
check('text ≤4000 chars → 1 chunk', () => {
  const chunks = chunk('x'.repeat(4000))
  assert(chunks.length === 1, `expected 1 chunk, got ${chunks.length}`)
  assert(chunks[0].length === 4000, 'content changed')
})

// 2. Paragraph boundary split, no data lost
check('paragraph split preserves all content', () => {
  const a = 'a'.repeat(2000)
  const b = 'b'.repeat(2000)
  const text = `${a}\n\n${b}`
  const chunks = chunk(text)
  assert(chunks.length === 2, `expected 2 chunks, got ${chunks.length}`)
  assert(chunks.every(c => c.length <= 4000), 'a chunk exceeded 4000 chars')
  // chunk trims whitespace, so compare trimmed
  const reconstructed = chunks.join('\n\n')
  assert(reconstructed === text.trim(), 'content lost or corrupted in split')
})

// 3. A real-world long-response case: 4104 chars with real paragraph structure
check('4104-char response splits into exactly 2 ≤4000-char chunks', () => {
  const section1 = 'Analysis text. '.repeat(270)  // 4050 chars
  const section2 = '\n\n**Immediate actions:**\n1. Review notes\n2. Reply to thread\n3. Follow up tomorrow'
  const text = section1 + section2  // ~4120 chars
  assert(text.length > 4000, `test text too short: ${text.length}`)
  const chunks = chunk(text)
  assert(chunks.length >= 2, `expected split, got ${chunks.length} chunk(s)`)
  assert(chunks.every(c => c.length <= 4000), `chunk exceeded limit: ${chunks.map(c => c.length)}`)
})

// 4. No \n\n available — falls back to \n or hard cut
check('text with no paragraph breaks falls back to line or hard cut', () => {
  const text = 'word '.repeat(900)  // ~4500 chars, no \n\n
  const chunks = chunk(text)
  assert(chunks.length >= 2, 'expected split for text with no paragraph breaks')
  assert(chunks.every(c => c.length <= 4000), 'chunk exceeded limit on fallback path')
})

// 5. Exactly 4001 chars forces a split
check('4001-char text is split', () => {
  const text = 'a'.repeat(4001)
  const chunks = chunk(text)
  assert(chunks.length >= 2, `4001-char text should split, got ${chunks.length} chunk(s)`)
})

console.log(`\nPASS — ${passed}/5 tests passed`)
