import { test } from 'node:test'
import assert from 'node:assert/strict'
import { findUnsyncedDrawings, isDraftWorthSaving, parsePendingDraft } from '../src/draftRecovery.ts'

type Stroke = { id: string }
const s = (id: string): Stroke => ({ id })

const options = {
  normalizeFrame: (value: unknown): Stroke[] =>
    (value as unknown[]).filter((v): v is Stroke => typeof v === 'object' && v !== null && 'id' in v),
  isWorldId: (value: unknown) => value === 'duck',
  isSound: (value: unknown) => value === 'default' || value === 'bear',
}

function must<T>(value: T | null | undefined, label = 'value'): T {
  if (value === null || value === undefined) throw new Error(`expected ${label} to be present`)
  return value
}

const stored = (overrides: Record<string, unknown> = {}) =>
  JSON.stringify({ worldId: 'duck', name: '', art: [[s('a')]], animationFps: 6, sound: 'default', ...overrides })

test('parsePendingDraft restores a draft with an intentionally blank frame', () => {
  const draft = must(parsePendingDraft(stored({ art: [[s('a')], [s('a'), s('b')], []], name: 'Zed', animationFps: 9 }), options))
  assert.deepEqual(draft.frames, [[s('a')], [s('a'), s('b')], []])
  assert.equal(draft.name, 'Zed')
  assert.equal(draft.animationFps, 9)
  assert.equal(draft.worldId, 'duck')
})

test('parsePendingDraft restores an all-blank draft (cleared starter)', () => {
  const draft = must(parsePendingDraft(stored({ art: [[]] }), options))
  assert.deepEqual(draft.frames, [[]])
})

test('parsePendingDraft restores metadata-only edits on an untouched starter', () => {
  const draft = must(parsePendingDraft(stored({ sound: 'bear', animationFps: 3 }), options))
  assert.equal(draft.sound, 'bear')
  assert.equal(draft.animationFps, 3)
  assert.deepEqual(draft.frames, [[s('a')]])
})

test('parsePendingDraft sanitises bad input instead of restoring junk', () => {
  assert.equal(parsePendingDraft(null, options), null)
  assert.equal(parsePendingDraft('{not json', options), null)
  assert.equal(parsePendingDraft(stored({ worldId: 'mars' }), options), null)
  assert.equal(parsePendingDraft(stored({ art: [] }), options), null, 'no frames at all')
  assert.equal(parsePendingDraft(stored({ art: 'nope' }), options), null)

  const messy = must(parsePendingDraft(stored({ art: [[s('a')], 'junk', ['x', 1]], animationFps: 99, sound: 'kazoo' }), options))
  assert.deepEqual(messy.frames, [[s('a')], [], []], 'non-array or invalid frames become blanks, not dropped')
  assert.equal(messy.animationFps, 12, 'fps is clamped')
  assert.equal(messy.sound, 'default', 'unknown sound falls back')

  const tooMany = must(parsePendingDraft(stored({ art: [[], [], [], [], [], [], []] }), options))
  assert.equal(tooMany.frames.length, 5, 'frame count is capped')
})

test('isDraftWorthSaving fires for frame, name, speed or sound changes, but not for the pristine starter', () => {
  const starter = [[s('starter')]]
  const defaults = { animationFps: 6, sound: 'default' }
  const pristine = { frames: starter, name: '', animationFps: 6, sound: 'default' }

  assert.equal(isDraftWorthSaving(pristine, starter, defaults), false)
  assert.equal(isDraftWorthSaving({ ...pristine, name: '   ' }, starter, defaults), false, 'whitespace name is not an edit')
  assert.equal(isDraftWorthSaving({ ...pristine, frames: [[]] }, starter, defaults), true, 'cleared canvas counts')
  assert.equal(isDraftWorthSaving({ ...pristine, frames: [...starter, []] }, starter, defaults), true, 'added blank frame counts')
  assert.equal(isDraftWorthSaving({ ...pristine, name: 'Zed' }, starter, defaults), true)
  assert.equal(isDraftWorthSaving({ ...pristine, animationFps: 9 }, starter, defaults), true)
  assert.equal(isDraftWorthSaving({ ...pristine, sound: 'bear' }, starter, defaults), true)
})

test('findUnsyncedDrawings only retries released drawings the server is missing', () => {
  const local = {
    duck: [
      { id: 'on-server', art: [s('a')] },
      { id: 'missing', art: [s('b')] },
      { id: 'empty-art', art: [] },
    ],
    animal: [{ id: 'missing-too', art: [s('c')] }],
  }
  const result = findUnsyncedDrawings(local, new Set(['on-server']))
  assert.deepEqual(
    result.map((entry) => [entry.worldId, entry.drawing.id]),
    [
      ['duck', 'missing'],
      ['animal', 'missing-too'],
    ],
  )
  assert.equal(findUnsyncedDrawings(local, new Set(['on-server']), 1).length, 1, 'batch limit is honoured')
  assert.deepEqual(findUnsyncedDrawings({ duck: [] }, new Set()), [], 'nothing released means nothing to retry')
})

test('a recovered pending draft is never part of the retry set', () => {
  // The user has an unreleased draft saved, but has not released anything.
  const draft = must(parsePendingDraft(stored({ art: [[s('a')], []] }), options))
  const pondState = { duck: [] as { id: string; art: unknown[] }[] }

  assert.deepEqual(findUnsyncedDrawings(pondState, new Set()), [])
  assert.deepEqual(draft.frames, [[s('a')], []], 'the draft is still available for editing')
})
