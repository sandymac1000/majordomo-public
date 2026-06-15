/**
 * agent-context.js — Structured inter-agent communication context
 *
 * Replaces bare string passing between agents with a typed object that threads:
 *   - The original user intent
 *   - Budget remaining (live, checked before each agent call)
 *   - Prior agent results (builds up as the call chain executes)
 *   - Shared cross-agent state (signals from agent_memory)
 *
 * This is the foundation for the hierarchical agent pattern where agents
 * are aware of each other's outputs rather than running in isolation.
 *
 * Usage in concierge handleToolCall:
 *   const ctx = createAgentContext({ userIntent: userMessage, channel })
 *   const result = await runMindCoach(query, ctx)
 *   ctx.addResult('mind_coach', result)
 *   const researchResult = await runResearchAssociate(query, ctx)  // sees mind_coach result
 */

import { getTodayTokens, getEffectiveBudgetLimit, loadAgentMemory, logEvent } from './db.js'

/**
 * Create a new AgentContext for a user interaction turn.
 *
 * @param {object} params
 * @param {string} params.userIntent — the original user message
 * @param {string} params.channel   — 'whatsapp' | 'telegram' | 'web'
 * @returns {AgentContext}
 */
export function createAgentContext({ userIntent = '', channel = 'web' } = {}) {
  const priorResults = {}
  const startTokens  = getTodayTokens().total_used

  // Load cross-agent shared state (agents flag signals here for other agents to read)
  let sharedState = {}
  try {
    const shared = loadAgentMemory('shared')
    sharedState = Object.fromEntries(shared.map(m => [m.key, { value: m.value, retention: m.retention }]))
  } catch { /* non-fatal */ }

  return {
    userIntent,
    channel,
    sharedState,
    priorResults,

    /** Tokens remaining before hard stop */
    get budgetRemaining() {
      const used = getTodayTokens().total_used
      return Math.max(0, getEffectiveBudgetLimit() - used)
    },

    /** Tokens consumed so far in this turn */
    get tokensThisTurn() {
      return getTodayTokens().total_used - startTokens
    },

    /**
     * Record an agent result. Call after each agent completes.
     * @param {string} agentName — e.g. 'mind_coach', 'research_associate'
     * @param {string} result    — the agent's response text
     */
    addResult(agentName, result) {
      priorResults[agentName] = result
      logEvent(agentName, 'context_result', String(result).slice(0, 200), userIntent)
    },

    /**
     * Format prior results for injection into the next agent's prompt.
     * Only includes results that exist — no padding for missing agents.
     */
    formatPriorResults() {
      const entries = Object.entries(priorResults)
      if (!entries.length) return ''
      return '\n\n## Context from prior agents this turn\n' +
        entries.map(([name, result]) => `### ${name}\n${result}`).join('\n\n')
    },

    /**
     * Snapshot the context as a string — for logging and debugging.
     */
    snapshot() {
      return JSON.stringify({
        userIntent,
        channel,
        budgetRemaining: this.budgetRemaining,
        tokensThisTurn:  this.tokensThisTurn,
        agentsRun:       Object.keys(priorResults),
        sharedStateKeys: Object.keys(sharedState),
      }, null, 2)
    },
  }
}

/*
 * ─────────────────────────────────────────────────────────────────────────────
 * CALENDAR IMPORT PATTERN — architecture spec (not yet built)
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * The calendar import use case (Outlook screenshot/PDF → Google Calendar +
 * vault enrichment) demonstrates AgentContext threading at its clearest:
 *
 *   const ctx = createAgentContext({ userIntent: 'import calendar', channel: 'web' })
 *
 *   // Step 1: Vision agent extracts events from image/PDF
 *   const events = await runVisionExtract(imageBuffer, ctx)
 *   ctx.addResult('vision', JSON.stringify(events))
 *   // ctx.priorResults.vision = [{ title, date, startTime, endTime, attendees, location }]
 *
 *   // Step 2: Work Secretary creates Google Calendar events
 *   const created = await runWorkSecretary('bulk_create_events', ctx)
 *   ctx.addResult('work_secretary', created)
 *   // Work Secretary reads ctx.priorResults.vision for the event list
 *   // ctx.budgetRemaining checked before each event creation — aborts gracefully if low
 *
 *   // Step 3: Research Associate enriches with vault context
 *   const enriched = await runResearchAssociate('enrich_calendar_events', ctx)
 *   ctx.addResult('research_associate', enriched)
 *   // Research Associate reads ctx.priorResults.work_secretary for created event IDs
 *   // For each attendee/company: searches vault, updates event description
 *
 *   // Step 4: Concierge synthesises
 *   return `Imported ${events.length} events. Enriched ${enriched.count} with vault context.`
 *
 * Key properties demonstrated:
 *   1. Budget awareness: each agent checks ctx.budgetRemaining before starting
 *   2. Result threading: each agent sees prior agents' outputs
 *   3. Graceful degradation: if Research Associate budget runs out, calendar still created
 *   4. Shared state: if shared memory has a flag like "board call prep" set,
 *      Research Associate prioritises related vault context automatically
 *
 * Implementation notes:
 *   - runVisionExtract: new tool, uses Claude vision API (no OCR library needed)
 *     Pass image as base64, prompt: "Extract all calendar entries as JSON array"
 *   - bulk_create_events: extend work-secretary.js createCalendarEvent to batch
 *   - enrich_calendar_events: extend research-associate to accept event list + update descriptions
 * ─────────────────────────────────────────────────────────────────────────────
 */
