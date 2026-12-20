import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_ANIMATION_FRAMES,
  frameIndexAtTick,
  insertFrameAfter,
  normalizeAnimationFrames,
  prepareReleaseFrames,
  previewIntervalMs,
  removeFrameAt,
} from '../src/animation.ts'

type Stroke = { id: string }
const s = (id: string): Stroke => ({ id })

// Narrow nullable results explicitly so the tests do not rely on assertion-function narrowing.
function must<T>(value: T | null | undefined, label = 'value'): T {
  if (value === null || value === undefined) throw new Error(`expected ${label} to be present`)
  return value
}

test('insertFrameAfter places the new frame right after the active one and selects it', () => {
  const frames = [[s('a')], [s('b')], [s('c')]]
  const result = must(insertFrameAfter(frames, 0, [s('a-copy')]))
  assert.deepEqual(
    result.frames.map((f) => f[0]?.id),
    ['a', 'a-copy', 'b', 'c'],
  )
  assert.equal(result.activeIndex, 1)
  assert.deepEqual(frames.length, 3, 'input is not mutated')
})

test('insertFrameAfter supports blank frames and refuses past the max', () => {
  const blank = must(insertFrameAfter([[s('a')]], 0, []))
  assert.deepEqual(blank.frames, [[s('a')], []])

  const full: Stroke[][] = Array.from({ length: MAX_ANIMATION_FRAMES }, () => [s('x')])
  assert.equal(insertFrameAfter(full, 2, [s('y')]), null)
})

test('removeFrameAt keeps the slot position active and never removes the last frame', () => {
  const frames = [[s('a')], [s('b')], [s('c')]]
  const middle = must(removeFrameAt(frames, 1))
  assert.deepEqual(middle.frames, [[s('a')], [s('c')]])
  assert.equal(middle.activeIndex, 1, 'frame c slides into slot 1 and stays selected')

  const last = must(removeFrameAt(frames, 2))
  assert.equal(last.activeIndex, 1)

  assert.equal(removeFrameAt([[s('only')]], 0), null)
  assert.equal(removeFrameAt(frames, 7), null)
})

test('frameIndexAtTick loops through all frames, including blanks', () => {
  assert.deepEqual(
    [0, 1, 2, 3, 4, 5].map((tick) => frameIndexAtTick(tick, 3)),
    [0, 1, 2, 0, 1, 2],
  )
  assert.equal(frameIndexAtTick(5, 0), 0)
})

test('previewIntervalMs advances exactly one frame per fps period', () => {
  assert.equal(previewIntervalMs(1), 1000)
  assert.equal(previewIntervalMs(6), 167)
  assert.equal(previewIntervalMs(12), 83)
  assert.equal(previewIntervalMs(40), 83, 'clamped to max fps')
  assert.equal(previewIntervalMs(Number.NaN), 167, 'falls back to default fps')
})

test('normalizeAnimationFrames preserves intentionally blank frames', () => {
  const normalize = (value: unknown): Stroke[] =>
    (value as unknown[]).filter((v): v is Stroke => typeof v === 'object' && v !== null && 'id' in v)

  const frames = normalizeAnimationFrames([[s('a')], [], [s('b')]], normalize)
  assert.deepEqual(frames, [[s('a')], [], [s('b')]])
})

test('normalizeAnimationFrames drops garbage frames and all-blank sets', () => {
  const normalize = (value: unknown): Stroke[] =>
    (value as unknown[]).filter((v): v is Stroke => typeof v === 'object' && v !== null && 'id' in v)

  // A non-empty frame whose strokes are all invalid is garbage, not a blink.
  assert.deepEqual(normalizeAnimationFrames([[s('a')], ['junk', 42]], normalize), [[s('a')]])
  // Non-array entries are ignored.
  assert.deepEqual(normalizeAnimationFrames([[s('a')], null, 'nope'], normalize), [[s('a')]])
  // Nothing drawn at all -> caller falls back to still art.
  assert.deepEqual(normalizeAnimationFrames([[], []], normalize), [])
  assert.deepEqual(normalizeAnimationFrames('not-an-array', normalize), [])
})

test('prepareReleaseFrames keeps blank frames and uses the first drawn frame as still art', () => {
  const frames = [[], [s('a')], [], [s('b')]]
  const release = prepareReleaseFrames(frames)
  assert.deepEqual(release.frames, frames)
  assert.deepEqual(release.art, [s('a')])

  assert.deepEqual(prepareReleaseFrames([[], []]), { frames: [], art: [] })
})
