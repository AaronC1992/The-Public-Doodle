// Pure, framework-free helpers for the frame-by-frame animation workflow.
// Kept separate from App.tsx so they can be unit tested with `node --test`.

export const MAX_ANIMATION_FRAMES = 5
export const MIN_ANIMATION_FPS = 1
export const MAX_ANIMATION_FPS = 12
export const DEFAULT_ANIMATION_FPS = 6

export type FrameEdit<S> = {
  frames: S[][]
  activeIndex: number
}

export function clampFps(fps: unknown): number {
  const value = typeof fps === 'number' && Number.isFinite(fps) ? fps : DEFAULT_ANIMATION_FPS
  return Math.min(MAX_ANIMATION_FPS, Math.max(MIN_ANIMATION_FPS, Math.round(value)))
}

export function previewIntervalMs(fps: number): number {
  return Math.round(1000 / clampFps(fps))
}

// Maps a monotonically increasing tick counter onto a looping frame index.
export function frameIndexAtTick(tick: number, frameCount: number): number {
  if (frameCount <= 0) return 0
  return ((tick % frameCount) + frameCount) % frameCount
}

// Inserts `frame` directly after the active frame (not at the end) and selects it.
export function insertFrameAfter<S>(
  frames: S[][],
  activeIndex: number,
  frame: S[],
  max = MAX_ANIMATION_FRAMES,
): FrameEdit<S> | null {
  if (frames.length >= max) return null
  const insertAt = Math.min(Math.max(activeIndex, -1), frames.length - 1) + 1
  return {
    frames: [...frames.slice(0, insertAt), frame, ...frames.slice(insertAt)],
    activeIndex: insertAt,
  }
}

// Removes the frame at `index`; the frame that slides into its slot becomes active.
export function removeFrameAt<S>(frames: S[][], index: number): FrameEdit<S> | null {
  if (frames.length <= 1 || index < 0 || index >= frames.length) return null
  const next = frames.filter((_, i) => i !== index)
  return { frames: next, activeIndex: Math.min(index, next.length - 1) }
}

// Normalizes stored frames. Intentionally blank frames (empty arrays) are kept so
// they still produce a "blink"; frames whose strokes are all invalid are dropped as
// before. Returns [] when nothing has content so callers fall back to the still art.
export function normalizeAnimationFrames<S>(
  raw: unknown,
  normalizeFrame: (value: unknown) => S[],
): S[][] {
  if (!Array.isArray(raw)) return []

  const frames: S[][] = []
  for (const entry of raw) {
    if (!Array.isArray(entry)) continue
    if (entry.length === 0) {
      frames.push([])
      continue
    }
    const normalized = normalizeFrame(entry)
    if (normalized.length > 0) frames.push(normalized)
  }

  return frames.some((frame) => frame.length > 0) ? frames : []
}

// Prepares draft frames for release: keeps every frame (including blanks) and
// picks the first drawn frame as the still thumbnail. Empty result = nothing drawn.
export function prepareReleaseFrames<S>(frames: S[][]): { frames: S[][]; art: S[] } {
  const firstDrawn = frames.find((frame) => frame.length > 0)
  if (!firstDrawn) return { frames: [], art: [] }
  return { frames, art: firstDrawn }
}
