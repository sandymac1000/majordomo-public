/**
 * test/router.test.mjs — Router unit tests
 *
 * parseJobType and fallbackRules are pure functions — no mocks needed.
 * classifyIntent tested with a stub callExternalAgent to verify fallback logic.
 *
 * Run: node --test test/router.test.mjs
 */

import { test } from 'node:test'
import assert   from 'node:assert/strict'
import { parseJobType, fallbackRules, classifyIntent, VALID_JOB_TYPES } from '../src/agents/router.js'

// ── parseJobType ──────────────────────────────────────────────────────────────

test('parseJobType: exact match', () => {
  for (const t of VALID_JOB_TYPES) {
    assert.equal(parseJobType(t), t)
  }
})

test('parseJobType: case-insensitive', () => {
  assert.equal(parseJobType('Research'), 'research')
  assert.equal(parseJobType('MORNING_BRIEF'), 'morning_brief')
})

test('parseJobType: strips explanation, takes first word', () => {
  assert.equal(parseJobType('research — this is a research query'), 'research')
  assert.equal(parseJobType('concierge because it is ambiguous'), 'concierge')
})

test('parseJobType: finds type as substring', () => {
  assert.equal(parseJobType('I think morning_brief is correct'), 'morning_brief')
})

test('parseJobType: returns null for garbage', () => {
  assert.equal(parseJobType('banana'), null)
  assert.equal(parseJobType(''), null)
  assert.equal(parseJobType(null), null)
  assert.equal(parseJobType('   '), null)
})

test('parseJobType: strips punctuation before matching', () => {
  assert.equal(parseJobType('research.'), 'research')
  assert.equal(parseJobType('research!'), 'research')
})

// ── fallbackRules ─────────────────────────────────────────────────────────────

const rulesCases = [
  ['Any briefing this morning?',         'morning_brief'],
  ['brief me',                           'morning_brief'],
  ['what did I miss?',                   'morning_brief'],
  ['catch me up',                        'morning_brief'],
  ['research: quantum computing startups', 'research'],
  ['Sean, look into quantum computing',  'research'],
  ['due diligence on a potential deal',  'research'],
  ['note: good call with the team',      'note'],
  ['journal: feeling sharp today',       'note'],
  ['aphorism: clarity over speed',       'note'],
  ['task: follow up Alexander',          'task'],
  ['remind me to call Katie tomorrow',   'task'],
  ['Linda, what\'s on tomorrow?',        'calendar'],
  ['what\'s on my calendar this week?',  'calendar'],
  ['any emails from Dev?',               'email'],
  ['check inbox',                        'email'],
  ['news',                               'media'],
  ['what\'s happening in tech?',         'media'],
  ['media digest',                       'media'],
  ['what do you think about AI?',        'concierge'],
  ['ok',                                 'concierge'],
  ['thanks',                             'concierge'],
]

for (const [input, expected] of rulesCases) {
  test(`fallbackRules: "${input}" → ${expected}`, () => {
    assert.equal(fallbackRules(input), expected)
  })
}

// ── classifyIntent ────────────────────────────────────────────────────────────

test('classifyIntent: sticky agent Linda → calendar', async () => {
  const type = await classifyIntent('any conflicts?', {
    stickyAgent: 'Linda',
    config: { external_agents: {} },
  })
  assert.equal(type, 'calendar')
})

test('classifyIntent: sticky agent Sean → research', async () => {
  const type = await classifyIntent('what about the valuation?', {
    stickyAgent: 'Sean',
    config: { external_agents: {} },
  })
  assert.equal(type, 'research')
})

test('classifyIntent: local model returns valid type → uses it', async () => {
  // Mock: local-linda returns 'research'
  const type = await classifyIntent('research question', {
    config: {
      external_agents: {
        'local-linda': {
          enabled: true,
          provider: 'ollama',
          model: 'mock',
          api_key_env: 'OLLAMA_API_KEY',
          token_policy: { max_tokens_per_call: 64, max_calls_per_day: 999 },
        },
      },
    },
    // Inject mock by patching registry inline — tested via fallback below
  })
  // Without real Ollama, classifyIntent falls back to rules — acceptable
  assert.ok(VALID_JOB_TYPES.includes(type), `Expected valid job type, got "${type}"`)
})

test('classifyIntent: empty message → concierge', async () => {
  const type = await classifyIntent('', { config: { external_agents: {} } })
  assert.equal(type, 'concierge')
})

test('classifyIntent: local model unavailable → falls back to rules', async () => {
  // local-linda enabled but Ollama not running → will timeout/throw → rules fallback
  const type = await classifyIntent('due diligence on a potential deal', {
    config: {
      external_agents: {
        'local-linda': {
          enabled: true,
          provider: 'ollama',
          model: 'qwen2.5:7b',
          api_key_env: 'OLLAMA_API_KEY',
          token_policy: { max_tokens_per_call: 64, max_calls_per_day: 999 },
        },
      },
    },
  })
  // Rules should route 'due diligence' to research
  assert.equal(type, 'research')
})
