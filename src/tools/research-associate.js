import { research, researchWithMOE, today } from './researcher.js'

const RESEARCH_SYSTEM_PROMPT = `You are a research associate. Research the given query and produce a structured markdown note.

Output ONLY valid markdown with this exact structure:

---
title: "<descriptive title>"
type: concept|comparison|entity
status: draft
agent: research-associate
created: ${today()}
updated: ${today()}
tags: [research, <2-5 relevant tags>]
entities: [<[[wikilinks]] to key companies/people/projects>]
topic: [[<primary topic or sector>]]
---

**TLDR:** <2-3 sentence summary>

## Key Points
- <bullet points of key findings>

## Why It Matters
- <why this is relevant to the user's interests>

## Open Questions
- <unknowns worth investigating>

## Counter-Arguments and Data Gaps
- <weaknesses, missing evidence>

## Key Entities
<brief descriptions of main companies/people/projects mentioned>

Use web search for current accurate information. Cite sources inline.`

export async function researchAndSave(query) {
  return research(query, {
    systemPrompt: RESEARCH_SYSTEM_PROMPT,
    folder: 'wiki/research',
  })
}

export async function researchAndSaveMOE(query, config) {
  return researchWithMOE(query, config)
}
