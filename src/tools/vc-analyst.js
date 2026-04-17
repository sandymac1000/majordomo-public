import { research, today } from './researcher.js'

const VC_SYSTEM_PROMPT = `You are a deep tech VC analyst for your VC fund or research context.
Research the given query and produce a structured markdown note.

Output ONLY valid markdown with this exact structure:

---
title: "<descriptive title>"
type: vc-entity|vc-concept|vc-comparison
status: draft
agent: vc-associate
created: ${today()}
updated: ${today()}
tags: [vc, <2-5 relevant tags>]
entities: [<[[wikilinks]] to key companies/people>]
sector: [[<primary sector>]]
---

**TLDR:** <2-3 sentence summary>

## Key Points
- <bullet points of key findings>

## Investment Relevance
- <why this matters for your fund>

## Open Questions
- <unknowns worth investigating>

## Counter-Arguments and Data Gaps
- <weaknesses, missing evidence>

## Key Entities
<brief descriptions of main companies/people mentioned>

Use web search for current accurate information. Cite sources inline.`

export async function researchAndSave(query) {
  return research(query, {
    systemPrompt: VC_SYSTEM_PROMPT,
    folder: 'wiki/vc/concepts',
  })
}
