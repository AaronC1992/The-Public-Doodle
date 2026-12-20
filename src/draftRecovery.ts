// Pure helpers for unsaved-draft recovery and for retrying already-released
// drawings. Kept framework-free so they can be unit tested with `node --test`.
//
// Two distinct concepts live here on purpose:
//  - A *pending draft* is unreleased work-in-progress. Recovery restores it into
//    the editor and must never publish it.
//  - An *unsynced drawing* is one the user already released (it exists in the
//    local pond state) but which is missing on the server. Those may be retried.

import { MAX_ANIMATION_FRAMES, clampFps } from './animation.ts'

export type RecoveredDraft<S> = {
  worldId: string
  name: string
  frames: S[][]
  animationFps: number
  sound: string
}

type ParseOptions<S> = {
  normalizeFrame: (value: unknown) => S[]
  isWorldId: (value: unknown) => boolean
  isSound: (value: unknown) => boolean
}

// Parses the raw localStorage payload for a pending draft. Every stored frame is
// kept — including intentionally blank ones and an all-blank draft (someone who
// cleared the starter to begin from scratch). Only Release requires drawn art.
export function parsePendingDraft<S>(raw: string | null, options: ParseOptions<S>): RecoveredDraft<S> | null {
  if (!raw) return null

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null) return null

  const candidate = parsed as Record<string, unknown>
  if (!options.isWorldId(candidate.worldId)) return null
  if (!Array.isArray(candidate.art) || candidate.art.length === 0) return null

  const frames = candidate.art
    .slice(0, MAX_ANIMATION_FRAMES)
    .map((frame) => (Array.isArray(frame) ? options.normalizeFrame(frame) : []))

  return {
    worldId: candidate.worldId as string,
    name: typeof candidate.name === 'string' ? candidate.name : '',
    frames,
    animationFps: clampFps(candidate.animationFps),
    sound: options.isSound(candidate.sound) ? (candidate.sound as string) : 'default',
  }
}

export type DraftMetadata = {
  name: string
  animationFps: number
  sound: string
}

// A draft is worth autosaving as soon as anything differs from the untouched
// starter: frames (even if every stroke was cleared), name, speed or sound.
export function isDraftWorthSaving<S>(
  draft: DraftMetadata & { frames: S[][] },
  starterFrames: S[][],
  defaults: Omit<DraftMetadata, 'name'>,
): boolean {
  if (draft.name.trim().length > 0) return true
  if (draft.animationFps !== defaults.animationFps) return true
  if (draft.sound !== defaults.sound) return true
  return JSON.stringify(draft.frames) !== JSON.stringify(starterFrames)
}

type DrawingLike = { id: string; art: unknown[] }

// Picks released drawings from local pond state that the server does not know
// about. Pending drafts are not part of pond state, so they can never be selected.
export function findUnsyncedDrawings<D extends DrawingLike>(
  localByWorld: Record<string, D[]>,
  serverIds: Set<string>,
  limit = 30,
): { worldId: string; drawing: D }[] {
  const missing: { worldId: string; drawing: D }[] = []

  for (const [worldId, drawings] of Object.entries(localByWorld)) {
    for (const drawing of drawings) {
      if (drawing.art.length === 0) continue
      if (serverIds.has(drawing.id)) continue
      missing.push({ worldId, drawing })
    }
  }

  // Avoid hammering inserts on each poll; recover a small batch per sync.
  return missing.slice(0, limit)
}
