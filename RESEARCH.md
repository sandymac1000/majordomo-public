# Majordomo — Research Directions

Two novel contributions emerging from this system. Both are arXiv candidates. Neither requires significant additional work beyond what is already running in production.

---

## Paper 1: Neuromorphic Memory for Personal AI Agents

**Working title:** *Neuromorphic Memory for Personal AI Agents: A Three-State Entity Model with Spaced Repetition Decay*

**Target:** Anthropic engineering blog or arXiv cs.AI
**Status:** Schema designed, dogfooded in production (Majordomo), needs formal evaluation to complete

### The problem

Current approaches to agent memory management have three failure modes:

| Approach | Failure mode |
|----------|-------------|
| Flat KV store | No temporal weight — a preference stored 18 months ago has the same weight as one stored yesterday |
| Sliding context window | Arbitrary cutoff — recency as the sole proxy for relevance, no reinforcement signal |
| RAG | Retrieval without decay — semantically similar but stale memories retrieved with equal confidence as fresh ones |

None of these model memory consolidation as biological memory actually works. All treat context budget as the operative constraint. The operative constraint is *relevance over time*, not size.

### The contribution

**Entity as the unit, not event.** Working memory is assembled from entity states, not reconstructed from raw logs.

Three memory states per entity:

| State | Token budget | Contents | Transition |
|-------|-------------|----------|------------|
| **WARM** | ~300 tokens | Full entity note: role, relationship, recent context, open items | Accessed in last N days |
| **COOL** | ~80 tokens | Compressed summary: who, relationship, last signal | Retention < 0.5 |
| **FROZEN** | ~30 tokens | Name + relationship + last-touched date only | Retention < 0.1 |

Compare to current approaches: raw event logs cost 3,000–10,000 tokens per entity in context. The three-state model delivers equivalent utility at 300 tokens for active entities — a 10–30× reduction.

**The forgetting curve governs state transitions:**

```
retention(t, S) = e^(−t/S)

where:
  t = elapsed time since last access (days)
  S = stability (entity-specific, grows with reinforcement)

reinforce(S, n) = S × (1 + α / √n)
  where α = 0.3 (empirically calibrated via Welford online algorithm)
        n = access count
```

Stability growth follows √n — diminishing returns on repeated access, mirroring biological consolidation.

**Theoretical grounding:**
- **Ebbinghaus (1885):** forgetting curve, spacing effect
- **Baddeley's working memory model:** phonological loop / visuospatial sketchpad / episodic buffer → maps to WARM/COOL/FROZEN state assembly
- **Hippocampal indexing theory:** the hippocampus does not store memories — it stores *indices* to distributed cortical representations. The FROZEN state is an index; the WARM state is the assembled working memory representation.

**Key properties:**
- Memories decay with disuse (biologically plausible)
- Reinforcement on access grows stability (spaced repetition)
- No arbitrary cutoff — decay is continuous and entity-specific
- Fidelity degrades gracefully: WARM → COOL → FROZEN, not PRESENT → ABSENT
- Working memory is assembled at query time, not stored as a snapshot
- Human-readable "fading memory" surfaced in UI (System tab, ↺ reinforce)

### Implementation (running in production)

```sql
CREATE TABLE agent_memory (
  agent_id TEXT,
  key TEXT,
  value TEXT,
  stability REAL DEFAULT 1.0,
  access_count INTEGER DEFAULT 0,
  last_accessed TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (agent_id, key)
)
```

Retention computed on-the-fly (not stored). Daily sweep archives below-threshold memories with full audit trail. Obsidian entity notes carry same frontmatter (`touch_count`, `last_touched`, `stability`) for the knowledge graph tier.

### Positioning vs. SOTA

- **MemGPT:** page-in/page-out based on context window pressure. No biological analogue, no stability model, no graceful degradation.
- **Reflexion:** stores reflections but doesn't model decay.
- **A-MEM:** retrieval networks without temporal decay of stored memories.
- **This work:** the only approach modelling *forgetting* as a first-class operation with graceful state degradation, token-economic framing, and biological grounding in three distinct memory science traditions.

### Paper structure (draft)

1. Introduction — why forgetting matters; token economics of memory
2. Three-state model — WARM/COOL/FROZEN, transition thresholds, token budgets
3. Forgetting curve — Ebbinghaus adaptation, stability growth, Welford calibration
4. Biological grounding — Ebbinghaus, Baddeley, hippocampal indexing
5. Implementation — SQLite schema, read-time reinforcement, two-tier (SQLite + vault)
6. Evaluation — retention curves over production run, token cost vs. raw log comparison
7. Discussion — limits (single-user), future (team fork, graph DB, cross-agent transfer)

**Reference implementation:** Majordomo (this repo)

---

## Paper 2: Typed Mentions as an Episodic Memory Primitive for Multi-Agent Systems

**Working title:** *The Mention Primitive: Structured Episodic Memory for Hierarchical Multi-Agent LLM Systems*

### The problem

Multi-agent systems accumulate information from heterogeneous sources: emails, meeting notes, voice memos, web captures, calendar events, health data. Current approaches store these as:

- Flat notes (Obsidian, Notion): no structured entity links, no source typing
- Event logs: append-only, no cross-reference, no entity aggregation
- Vector embeddings: retrieval without structured relationships

The result: "what do I know about Company X" requires either a full vault search or a pre-computed summary that goes stale. Neither is right.

### The contribution

Define the **mention** as the atomic unit of agent episodic memory:

```typescript
type Mention = {
  id: string
  timestamp: ISO8601
  source: 'email' | 'voice' | 'meeting' | 'article' | 'capture' | 'calendar'
  content: string            // raw text
  entities: EntityRef[]      // [{name, type: 'company'|'person'|'theme', id}]
  agent: string              // which agent filed it
  confidence: 0 | 1          // binary for now; continuous in future
  retention: float           // Ebbinghaus retention at query time
}
```

An entity page is not stored — it is **computed** as the aggregated view of all mentions referencing that entity, filtered by retention. This eliminates stale summaries: the entity view is always current because it is always derived.

**What this enables:**

- "What do I know about nPlan?" → `SELECT * FROM mentions WHERE entities CONTAINS 'nPlan' ORDER BY retention DESC`
- Cross-entity graph: "who else is mentioned alongside Dev Amratia?" → entity co-mention graph
- Temporal view: entity timeline from first mention to latest
- Source-typed filtering: "only meetings, not news articles"
- Agent attribution: "what has Sean filed about Lifebit vs. what Linda has filed"

### Relationship to Paper 1

Papers 1 and 2 are complementary:
- Paper 1 defines how individual memories decay (retention function)
- Paper 2 defines the structure of what is remembered (mention schema)

Together: a mention-based episodic memory with Ebbinghaus decay is a complete memory architecture for long-running multi-agent systems. Each mention has its own stability (reinforced when entities are queried); entity pages are computed views over retained mentions.

### Agent email addresses — a practical instantiation

A team deployment of this architecture makes agent email addresses natural:
- `sean@fund.vc` receives a forwarded deal deck → files a mention with entities extracted
- `md@fund.vc` receives a BCC on any email → silent mention filing, no reply
- Morning digest from named agents = aggregated mention view over 24 hours

Each email creates one or more mentions. The entity graph builds from email traffic without additional tooling. This is the USV agentic stack pattern generalised to a typed memory model.

### Positioning vs. SOTA

- **Knowledge graphs (Neo4j etc.):** structured but require manual schema design; no temporal decay; no agent attribution
- **Event sourcing:** append-only, strong audit trail, but no entity aggregation or decay
- **RAG over notes:** retrieval without structure; summaries go stale; no agent attribution
- **This work:** structured + temporal + agent-attributed + derived entity views. The mention is the minimal information unit that preserves all four properties.

### Paper structure (draft)

1. Introduction — the entity staleness problem in multi-agent systems
2. The mention primitive — formal definition, typing system, entity refs
3. Derived entity views — aggregation semantics, retention-weighted retrieval
4. Implementation — SQLite schema (extends Paper 1), agent attribution, source typing
5. Team deployment — agent email addresses, shared mention store, role-based access
6. Evaluation — entity view accuracy vs. manually curated summaries over 90 days
7. Future work — graph DB backend (Kuzu), cross-organisation mention federation

---

## Notes on Extending SOTA

The second paper (mentions) is the stronger SOTA extension claim. The specific contribution:

Current multi-agent memory literature either:
(a) treats memory as agent-private KV (no cross-agent entity aggregation)
(b) treats memory as a shared vector index (no structure, no agent attribution, no decay)

The mention primitive is the first formulation that is simultaneously:
- **Structured** (typed entities, typed sources)
- **Temporal** (Ebbinghaus decay per mention)
- **Multi-agent** (agent attribution, role-filtered retrieval)
- **Derived** (entity pages computed, never stored — no staleness)

This combination does not exist in the current literature. It is directly implementable (running in partial form in Majordomo today) and scales from single-user to team deployments via the shared mention store pattern.

---

## Open Source: Majordomo as Publishable Pattern

**Target:** GitHub public release + blog post (HN-worthy)
**Status:** Code exists, needs de-personalisation pass

### What to strip

Majordomo is built for one person. The publishable version strips the person and keeps the pattern:

| Remove | Replace with |
|--------|-------------|
| `config/sandy.json` entities | Generic `config/user.json` with example entities |
| Soul file character bodies | Generic templates with clear customisation instructions |
| Sandy-specific health thresholds | Configurable defaults |
| `youruser` hardcoded paths | `$HOME` / `process.env.HOME` throughout |
| Scottish directness references | "User's preferred communication style" |

### What to keep

The primitives are genuinely reusable:
- `src/memory/ebbinghaus.js` — standalone, no Majordomo-specific code
- `src/memory/soul.js` — YAML frontmatter loader, generic
- `src/memory/agent-context.js` — structured inter-agent communication
- `src/tools/obsidian.js` — vault read/write/search
- `src/tools/capture.js` — photo/URL/voice capture pipeline
- `src/tools/people.js` — people graph with Ebbinghaus frontmatter
- `ARCHITECTURE.md` / `DECISIONS.md` / `RESEARCH.md` — already written as general documents

### Blog post angle

*"I built a personal AI chief-of-staff that runs on a £700 Mac Mini, costs £1/day to run, and has been my daily driver for 6 months."*

Sections:
1. The architecture (Karpathy's LLM OS, implemented)
2. Why forgetting matters (Paper 1 teaser)
3. Named agents vs. generic tool use (the USV insight)
4. What actually works in production vs. what demos well
5. The team fork: from personal OS to VC fund operating system

### HN positioning

The angle that lands on HN: not "I built an AI assistant" (done to death) but "here's what a production personal AI system actually looks like after 6 months of daily use, with a novel memory architecture and two paper drafts that emerged from dogfooding it."

The three-state token economics (300/80/30 vs 3,000–10,000) is the hook. Engineers understand token costs.

---

*All three outputs (Paper 1, Paper 2, open source) share a reference implementation: this repo.*
