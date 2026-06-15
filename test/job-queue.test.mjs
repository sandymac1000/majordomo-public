/**
 * test/job-queue.test.mjs — Job queue unit tests
 *
 * Uses an in-memory SQLite database — never touches production data.
 * Run: node --test test/job-queue.test.mjs
 */

import { test } from 'node:test'
import assert   from 'node:assert/strict'
import Database from 'better-sqlite3'
import { createJobQueue } from '../src/memory/job-queue.js'

function makeDb() {
  return createJobQueue(new Database(':memory:'))
}

test('enqueue returns a positive integer id', () => {
  const q = makeDb()
  const id = q.enqueue('research', { message: 'research request' }, 'telegram')
  assert.ok(typeof id === 'bigint' || typeof id === 'number')
  assert.ok(Number(id) > 0)
})

test('claim returns the enqueued job and marks it running', () => {
  const q = makeDb()
  q.enqueue('research', { message: 'test' }, 'telegram')
  const job = q.claim()
  assert.equal(job.type, 'research')
  assert.equal(job.status, 'running')
  assert.equal(JSON.parse(job.input_json).message, 'test')
})

test('claim returns null when queue is empty', () => {
  const q = makeDb()
  assert.equal(q.claim(), null)
})

test('claim is atomic — second claim gets null while first job is running', () => {
  const q = makeDb()
  q.enqueue('research', {}, 'telegram')
  const j1 = q.claim()
  const j2 = q.claim()
  assert.ok(j1 !== null)
  assert.equal(j2, null)
})

test('complete marks job done with result', () => {
  const q   = makeDb()
  const id  = q.enqueue('calendar', {}, 'telegram')
  q.claim()
  q.complete(id, 'result text')
  assert.equal(q.pendingCount(), 0)
  assert.equal(q.runningCount(), 0)
})

test('fail re-queues job when retries < max_retries', () => {
  const q  = makeDb()
  const id = q.enqueue('research', {}, 'telegram')
  q.claim()
  q.fail(id, 'timeout')
  // Should be re-queued
  assert.equal(q.pendingCount(), 1)
  const job = q.claim()
  assert.equal(job.retries, 1)
})

test('fail marks job failed after max_retries exhausted', () => {
  const q  = makeDb()
  const id = q.enqueue('research', {}, 'telegram')
  // Exhaust all retries
  for (let i = 0; i <= 2; i++) {
    q.claim()
    q.fail(id, 'repeated failure')
  }
  assert.equal(q.pendingCount(), 0)
  assert.equal(q.runningCount(), 0)
})

test('recoverStalled resets jobs stuck in running', () => {
  const q = makeDb()
  // Manually insert a stale running job
  const db = new Database(':memory:')
  const q2 = createJobQueue(db)
  q2.enqueue('research', {}, 'telegram')
  const job = q2.claim()
  // Backdate started_at by 10 minutes
  db.prepare(`UPDATE jobs SET started_at=datetime('now','-10 minutes') WHERE id=?`).run(job.id)
  const recovered = q2.recoverStalled(5)
  assert.equal(recovered, 1)
  assert.equal(q2.pendingCount(), 1)
})

test('recoverStalled does not touch recent running jobs', () => {
  const q  = makeDb()
  q.enqueue('research', {}, 'telegram')
  q.claim()  // started just now
  const recovered = q.recoverStalled(5)
  assert.equal(recovered, 0)
  assert.equal(q.runningCount(), 1)
})

test('priority ordering — lower number is claimed first', () => {
  const q = makeDb()
  q.enqueue('media',   {}, 'telegram', 9)   // low priority
  q.enqueue('research',  {}, 'telegram', 1)   // high priority
  q.enqueue('calendar',{}, 'telegram', 5)   // normal
  const j1 = q.claim()
  const j2 = q.claim()
  const j3 = q.claim()
  assert.equal(j1.type, 'research')
  assert.equal(j2.type, 'calendar')
  assert.equal(j3.type, 'media')
})

test('purgeOld removes completed jobs older than threshold', () => {
  const db = new Database(':memory:')
  const q  = createJobQueue(db)
  const id = q.enqueue('note', {}, 'telegram')
  q.claim()
  q.complete(id, 'done')
  // Backdate done_at
  db.prepare(`UPDATE jobs SET done_at=datetime('now','-2 days') WHERE id=?`).run(id)
  const removed = q.purgeOld(1)
  assert.equal(removed, 1)
})

test('pendingCount and runningCount are accurate', () => {
  const q = makeDb()
  q.enqueue('research', {}, 'telegram')
  q.enqueue('media',  {}, 'telegram')
  assert.equal(q.pendingCount(), 2)
  q.claim()
  assert.equal(q.pendingCount(), 1)
  assert.equal(q.runningCount(), 1)
})
