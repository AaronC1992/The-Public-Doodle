import { useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from './supabaseClient'
import {
  DEFAULT_ANIMATION_FPS,
  MAX_ANIMATION_FPS,
  MAX_ANIMATION_FRAMES,
  MIN_ANIMATION_FPS,
  clampFps,
  frameIndexAtTick,
  insertFrameAfter,
  normalizeAnimationFrames,
  prepareReleaseFrames,
  previewIntervalMs,
  removeFrameAt,
} from './animation'
import { findUnsyncedDrawings, isDraftWorthSaving, parsePendingDraft } from './draftRecovery'

type FactionId = 'pond'
type PondId = FactionId
type DuckState = 'idle' | 'swim' | 'forage' | 'rest' | 'socialize'
type WorldId = 'duck' | 'stickman' | 'animal' | 'random'
// Single public world — all drawings are shown together regardless of original world_id
const SINGLE_WORLD_ID: WorldId = 'duck'

type Point = {
  x: number
  y: number
}

type Stroke = {
  points: Point[]
  color: string
  size: number
  fill?: string
  closed?: boolean
}

type ToolMode = 'pencil' | 'fill' | 'eraser'

function isPoint(value: unknown): value is Point {
  if (!value || typeof value !== 'object') return false
  const candidate = value as { x?: unknown; y?: unknown }
  return typeof candidate.x === 'number' && typeof candidate.y === 'number'
}

function normalizeStroke(value: unknown): Stroke | null {
  if (!value) return null

  // Legacy format: Stroke was Point[]
  if (Array.isArray(value)) {
    const points = value.filter(isPoint)
    if (points.length === 0) return null
    return {
      points,
      color: '#15323f',
      size: 4,
    }
  }

  if (typeof value !== 'object') return null
  const candidate = value as {
    points?: unknown
    color?: unknown
    size?: unknown
    fill?: unknown
    closed?: unknown
  }

  const rawPoints = Array.isArray(candidate.points) ? candidate.points : []
  const points = rawPoints.filter(isPoint)
  if (points.length === 0) return null

  const color = typeof candidate.color === 'string' ? candidate.color : '#15323f'
  const size = typeof candidate.size === 'number' ? candidate.size : 4
  const fill = typeof candidate.fill === 'string' ? candidate.fill : undefined
  const closed = typeof candidate.closed === 'boolean' ? candidate.closed : undefined

  return {
    points,
    color,
    size,
    fill,
    closed,
  }
}

function normalizeArt(value: unknown): Stroke[] {
  if (!Array.isArray(value)) return []
  return value.map(normalizeStroke).filter((stroke): stroke is Stroke => Boolean(stroke))
}

function circlePoints(cx: number, cy: number, radius: number, steps = 36): Point[] {
  const points: Point[] = []
  for (let i = 0; i < steps; i += 1) {
    const theta = (Math.PI * 2 * i) / steps
    points.push({
      x: cx + Math.cos(theta) * radius,
      y: cy + Math.sin(theta) * radius,
    })
  }
  return points
}

function ellipsePoints(cx: number, cy: number, radiusX: number, radiusY: number, steps = 36): Point[] {
  const points: Point[] = []
  for (let i = 0; i < steps; i += 1) {
    const theta = (Math.PI * 2 * i) / steps
    points.push({
      x: cx + Math.cos(theta) * radiusX,
      y: cy + Math.sin(theta) * radiusY,
    })
  }
  return points
}

const STARTER_DUCK_ART: Stroke[] = [
  {
    color: '#f0c941',
    fill: '#ffdd5e',
    closed: true,
    size: 1.4,
    points: ellipsePoints(50, 62, 30, 24, 56),
  },
  {
    color: '#f0c941',
    fill: '#ffdd5e',
    closed: true,
    size: 1.4,
    points: circlePoints(50, 30, 16, 48),
  },
  {
    color: '#111111',
    fill: '#111111',
    closed: true,
    size: 1,
    points: circlePoints(56, 29, 2.4, 24),
  },
  {
    color: '#111111',
    fill: '#111111',
    closed: true,
    size: 1,
    points: [
      { x: 64, y: 33 },
      { x: 78, y: 36 },
      { x: 64, y: 39 },
    ],
  },
]


function renderStroke(stroke: Stroke, key: string, widthScale = 1) {
  const points = stroke.points.map((point) => `${point.x},${point.y}`).join(' ')
  const strokeWidth = Math.max(1, stroke.size * widthScale)

  if (stroke.closed || stroke.fill) {
    return (
      <polygon
        key={key}
        points={points}
        fill={stroke.fill ?? 'none'}
        stroke={stroke.color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    )
  }

  return (
    <polyline
      key={key}
      points={points}
      fill="none"
      stroke={stroke.color}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  )
}

function rainbowColorFromHue(hue: number) {
  return `hsl(${Math.floor(hue) % 360} 90% 55%)`
}

type SoundOption = 'default' | 'duck' | 'animal' | 'bear' | 'laughing'

const SOUND_LIST: { id: SoundOption; name: string; file: string }[] = [
  { id: 'default', name: 'Default for World', file: '' },
  { id: 'duck', name: 'Quacking Duck', file: '/sounds/duck.mp3' },
  { id: 'animal', name: 'Silly Animal', file: '/sounds/animal.mp3' },
  { id: 'bear', name: 'Bear Growl', file: '/sounds/bear.mp3' },
  { id: 'laughing', name: 'Man Laughing', file: '/sounds/laughing.mp3' },
]

function getDefaultSoundForWorld(worldId: WorldId): string {
  if (worldId === 'duck') return '/sounds/duck.mp3'
  if (worldId === 'animal') return '/sounds/animal.mp3'
  if (worldId === 'stickman') return '/sounds/laughing.mp3'
  // random world: pick a random sound from the available list
  const randomOptions = ['/sounds/duck.mp3', '/sounds/animal.mp3', '/sounds/bear.mp3', '/sounds/laughing.mp3']
  return pickOne(randomOptions)
}

function resolveSoundFile(soundOption: string | undefined, worldId: WorldId): string {
  if (!soundOption || soundOption === 'default') {
    return getDefaultSoundForWorld(worldId)
  }
  const match = SOUND_LIST.find((s) => s.id === soundOption)
  if (match && match.file) {
    return match.file
  }
  return getDefaultSoundForWorld(worldId)
}

type Duck = {
  id: string
  name: string
  createdAt: number
  factionId: FactionId
  mood: number
  energy: number
  hunger: number
  social: number
  speed: number
  state: DuckState
  x: number
  y: number
  facing: 'left' | 'right'
  clickCount: number
  art: Stroke[]
  animationFrames: Stroke[][]
  animationFps: number
  pondId: PondId
  sound?: SoundOption
}

type PondViewMode = 'popular' | 'newest' | 'random'

type TimelineEvent = {
  id: string
  duckId: string
  summary: string
  createdAt: number
  pondId: PondId
}

type Faction = {
  id: FactionId
  name: string
  color: string
}

type WorldConfig = {
  id: WorldId
  title: string
  pondName: string
  residentSingular: string
  residentPlural: string
  drawLabel: string
  galleryLabel: string
  accentColor: string
}

const SINGLE_POND: Faction = { id: 'pond', name: 'The Public Doodle', color: '#78bfd8' }

const WORLD_IDS: WorldId[] = ['duck', 'stickman', 'animal', 'random']

// All worlds consolidated into one "Public Doodle" experience
const PUBLIC_DOODLE_CONFIG: WorldConfig = {
  id: 'duck',
  title: 'Public Doodle',
  pondName: 'The Public Doodle',
  residentSingular: 'Doodle',
  residentPlural: 'Doodles',
  drawLabel: 'Draw a Doodle',
  galleryLabel: 'Doodle Gallery',
  accentColor: '#78bfd8',
}


const NAME_BANK = [
  'Milo',
  'Saffy',
  'Pebble',
  'Rolo',
  'Juniper',
  'Maple',
  'Clover',
  'Tango',
  'Puddle',
  'Aster',
  'Mango',
  'Luna',
  'Quincy',
  'Biscuit',
  'Nova',
  'Coral',
  'Sunny',
  'Drift',
  'River',
  'Pico',
]

const STORAGE_KEY = 'duck-pond-v2-state'
const PENDING_DRAFT_KEY = 'duck-pond-v2-pending-draft'
const MAX_DUCKS = 220
const DRAW_MIN = 0
const DRAW_MAX = 100

function safeSetStorageItem(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
    return true
  } catch (error) {
    if (error instanceof DOMException && error.name === 'QuotaExceededError') {
      console.warn(`localStorage quota exceeded for key "${key}"`)
    } else {
      console.warn(`Failed to persist localStorage key "${key}"`, error)
    }
    return false
  }
}

function safeRemoveStorageItem(key: string) {
  try {
    localStorage.removeItem(key)
  } catch (error) {
    console.warn(`Failed to remove localStorage key "${key}"`, error)
  }
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value))
}

function pickOne<T>(items: T[]) {
  return items[Math.floor(Math.random() * items.length)]
}

function randomId() {
  return Math.random().toString(36).slice(2, 11)
}

function cloneArt(strokes: Stroke[]) {
  return strokes.map((stroke) => ({
    color: stroke.color,
    size: stroke.size,
    fill: stroke.fill,
    closed: stroke.closed,
    points: stroke.points.map((point) => ({ ...point })),
  }))
}

function factionMoodDelta(duck: Duck) {
  return duck.pondId === duck.factionId ? 4 : 4
}

function getStateWeights(duck: Duck, nearCount: number): Record<DuckState, number> {
  return {
    idle: 10,
    swim: 20 + (duck.energy > 60 ? 8 : 0),
    forage: 12 + (duck.hunger < 45 ? 24 : 0),
    rest: 8 + (duck.energy < 42 ? 30 : 0),
    socialize: 10 + nearCount * 8 + (duck.social < 45 ? 12 : 0),
  }
}

function weightedState(weights: Record<DuckState, number>): DuckState {
  const entries = Object.entries(weights) as [DuckState, number][]
  const total = entries.reduce((sum, [, weight]) => sum + weight, 0)
  const roll = Math.random() * total
  let sum = 0
  for (const [state, weight] of entries) {
    sum += weight
    if (roll <= sum) {
      return state
    }
  }
  return 'idle'
}

function createDuck(input?: Partial<Duck>): Duck {
  const factionId = SINGLE_POND.id
  const normalizedArt = normalizeArt(input?.art)
  const normalizedFrames = normalizeAnimationFrames(input?.animationFrames, normalizeArt)
  const animationFrames =
    normalizedFrames.length > 0 ? normalizedFrames : normalizedArt.length > 0 ? [normalizedArt] : []
  const art =
    normalizedArt.length > 0 ? normalizedArt : animationFrames.find((frame) => frame.length > 0) ?? []

  return {
    id: input?.id ?? randomId(),
    name: input?.name ?? `${pickOne(NAME_BANK)} ${Math.floor(Math.random() * 90 + 10)}`,
    createdAt: input?.createdAt ?? Date.now(),
    factionId,
    mood: input?.mood ?? Math.floor(Math.random() * 30 + 55),
    energy: input?.energy ?? Math.floor(Math.random() * 30 + 55),
    hunger: input?.hunger ?? Math.floor(Math.random() * 30 + 55),
    social: input?.social ?? Math.floor(Math.random() * 30 + 55),
    speed: input?.speed ?? Number((Math.random() * 1.2 + 0.8).toFixed(2)),
    state: input?.state ?? 'idle',
    x: clamp(input?.x ?? Math.random() * 80 + 10, 6, 94),
    y: clamp(input?.y ?? Math.random() * 80 + 10, 6, 94),
    facing: input?.facing ?? 'right',
    clickCount: input?.clickCount ?? 0,
    art,
    animationFrames,
    animationFps: clampFps(input?.animationFps),
    pondId: SINGLE_POND.id,
    sound: input?.sound ?? 'default',
  }
}

type PendingDraft = {
  worldId: WorldId
  name: string
  art: Stroke[][]
  animationFps: number
  sound: SoundOption
}

function getStarterDraftFrames(worldId: WorldId) {
  return [getStarterArtForWorld(worldId)]
}

function readPendingDraft(): PendingDraft | null {
  let raw: string | null = null
  try {
    raw = localStorage.getItem(PENDING_DRAFT_KEY)
  } catch {
    return null
  }

  const recovered = parsePendingDraft<Stroke>(raw, {
    normalizeFrame: normalizeArt,
    isWorldId: (value) => WORLD_IDS.includes(value as WorldId),
    isSound: (value) => SOUND_LIST.some((sound) => sound.id === value),
  })
  if (!recovered) return null

  return {
    worldId: recovered.worldId as WorldId,
    name: recovered.name,
    art: recovered.frames,
    animationFps: recovered.animationFps,
    sound: recovered.sound as SoundOption,
  }
}

function writePendingDraft(draft: PendingDraft) {
  safeSetStorageItem(PENDING_DRAFT_KEY, JSON.stringify(draft))
}

function clearPendingDraft() {
  safeRemoveStorageItem(PENDING_DRAFT_KEY)
}

type PersistedState = {
  ducks: Duck[]
  timeline: TimelineEvent[]
  selectedDuckId: string | null
  tickCount: number
}

type PersistedStore = {
  selectedWorldId: WorldId
  worlds: Record<WorldId, PersistedState>
}

type ScreenMode = 'pond' | 'gallery' | 'draw'

function createEmptyWorldState(): PersistedState {
  return {
    ducks: [],
    timeline: [],
    selectedDuckId: null,
    tickCount: 0,
  }
}

function normalizeWorldState(rawState: unknown): PersistedState {
  if (!rawState || typeof rawState !== 'object') {
    return createEmptyWorldState()
  }

  const candidate = rawState as {
    ducks?: unknown
    timeline?: unknown
    selectedDuckId?: unknown
    tickCount?: unknown
  }

  const ducks = Array.isArray(candidate.ducks)
    ? candidate.ducks
        .map((duck) => createDuck(duck as Partial<Duck>))
        .filter((duck) => duck.art.length > 0)
    : []

  const timeline = Array.isArray(candidate.timeline)
    ? candidate.timeline.slice(0, 100).map((event) => {
        const typedEvent = event as Partial<TimelineEvent>
        if (!typedEvent || typeof typedEvent !== 'object') {
          return {
            id: randomId(),
            duckId: '',
            summary: '',
            createdAt: Date.now(),
            pondId: SINGLE_POND.id,
          }
        }

        const sourceDuck = ducks.find((duck) => duck.id === typedEvent.duckId)
        return {
          id: typeof typedEvent.id === 'string' ? typedEvent.id : randomId(),
          duckId: typeof typedEvent.duckId === 'string' ? typedEvent.duckId : '',
          summary: typeof typedEvent.summary === 'string' ? typedEvent.summary : '',
          createdAt: typeof typedEvent.createdAt === 'number' ? typedEvent.createdAt : Date.now(),
          pondId: (typedEvent.pondId ?? sourceDuck?.pondId ?? sourceDuck?.factionId ?? SINGLE_POND.id) as PondId,
        }
      })
    : []

  const selectedDuckId = typeof candidate.selectedDuckId === 'string' ? candidate.selectedDuckId : null
  const tickCount = typeof candidate.tickCount === 'number' ? candidate.tickCount : 0

  return {
    ducks,
    timeline: timeline.filter((entry) => entry.duckId.length > 0 && entry.summary.length > 0),
    selectedDuckId,
    tickCount,
  }
}

function readPersistedStore(): PersistedStore {
  const emptyWorlds: Record<WorldId, PersistedState> = {
    duck: createEmptyWorldState(),
    stickman: createEmptyWorldState(),
    animal: createEmptyWorldState(),
    random: createEmptyWorldState(),
  }

  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) {
      return {
        selectedWorldId: 'duck',
        worlds: emptyWorlds,
      }
    }

    const parsed = JSON.parse(raw) as
      | (Partial<PersistedStore> & Partial<PersistedState>)
      | Partial<PersistedState>

    if (parsed && typeof parsed === 'object' && 'worlds' in parsed && parsed.worlds) {
      const worldsInput = parsed.worlds as Partial<Record<WorldId, unknown>>
      const selectedWorldId = WORLD_IDS.includes(parsed.selectedWorldId as WorldId)
        ? (parsed.selectedWorldId as WorldId)
        : 'duck'

      return {
        selectedWorldId,
        worlds: {
          duck: normalizeWorldState(worldsInput.duck),
          stickman: normalizeWorldState(worldsInput.stickman),
          animal: normalizeWorldState(worldsInput.animal),
          random: normalizeWorldState(worldsInput.random),
        },
      }
    }

    return {
      selectedWorldId: 'duck',
      worlds: {
        ...emptyWorlds,
        duck: normalizeWorldState(parsed),
      },
    }
  } catch {
    return {
      selectedWorldId: 'duck',
      worlds: emptyWorlds,
    }
  }
}

function getStarterArtForWorld(_worldId: WorldId): Stroke[] {
  // Always use the duck as the starting template for all worlds
  return cloneArt(STARTER_DUCK_ART)
}

function mergeDuckList(current: Duck[], incoming: Duck[]) {
  const map = new Map(
    current
      .filter((duck) => duck.art.length > 0)
      .map((duck) => [duck.id, { ...duck, x: clamp(duck.x, 6, 94), y: clamp(duck.y, 6, 94) }]),
  )

  for (const next of incoming) {
    if (next.art.length === 0) continue
    const existing = map.get(next.id)
    if (!existing) {
      map.set(next.id, {
        ...next,
        x: clamp(next.x, 6, 94),
        y: clamp(next.y, 6, 94),
      })
      continue
    }
    map.set(next.id, {
      ...next,
      ...existing,
      clickCount: Math.max(existing.clickCount, next.clickCount),
      art: next.art.length > 0 ? next.art : existing.art,
      animationFrames: next.animationFrames.length > 0 ? next.animationFrames : existing.animationFrames,
      x: clamp(existing.x, 6, 94),
      y: clamp(existing.y, 6, 94),
    })
  }

  return [...map.values()].filter((d) => d.art.length > 0).sort((a, b) => b.createdAt - a.createdAt)
}

const INITIAL_PERSISTED_STORE = readPersistedStore()

// Anonymous user key persisted in localStorage so one user gets one like per drawing
function getOrCreateUserKey(): string {
  try {
    const stored = localStorage.getItem('tpd-user-key')
    if (stored) return stored
  } catch (error) {
    console.warn('Failed to read localStorage user key', error)
  }

  const key = randomId() + randomId()
  safeSetStorageItem('tpd-user-key', key)
  return key
}

const USER_KEY = getOrCreateUserKey()

type DrawingRow = {
  id: string
  world_id: WorldId
  name: string
  art: unknown
  animation_frames: unknown
  animation_fps: number
  likes_count: number
  created_at: string
  sound?: string
}

function rowToDuck(row: DrawingRow): Duck {
  return createDuck({
    id: row.id,
    name: row.name,
    createdAt: new Date(row.created_at).getTime(),
    art: normalizeArt(row.art),
    animationFrames: normalizeAnimationFrames(row.animation_frames, normalizeArt),
    animationFps: row.animation_fps,
    clickCount: row.likes_count,
    sound: (row.sound as SoundOption) ?? 'default',
  })
}

function App() {
  const [worldStates, setWorldStates] = useState<Record<WorldId, PersistedState>>(
    () => INITIAL_PERSISTED_STORE.worlds,
  )
  // Single world — always use SINGLE_WORLD_ID
  const selectedWorldId: WorldId = SINGLE_WORLD_ID

  const currentWorldState = worldStates[selectedWorldId]
  const ducks = currentWorldState.ducks
  const selectedDuckId = currentWorldState.selectedDuckId
  const [serverConnected, setServerConnected] = useState(false)

  // Read the unsaved draft exactly once, during the first render, before any
  // effect gets a chance to overwrite or clear it.
  const [recoveredDraft] = useState(() => readPendingDraft())

  const [newName, setNewName] = useState(() => recoveredDraft?.name ?? '')
  const [screen, setScreen] = useState<ScreenMode>('pond')
  const [galleryViewMode, setGalleryViewMode] = useState<PondViewMode>('newest')
  const [pondViewMode, setPondViewMode] = useState<PondViewMode>('popular')
  const [maxDucksInView, setMaxDucksInView] = useState(48)
  const [duckSizePx, setDuckSizePx] = useState(56)
  const [randomSeed, setRandomSeed] = useState(() => Math.random())
  const [galleryRandomSeed, setGalleryRandomSeed] = useState(() => Math.random())
  const [draftFrames, setDraftFrames] = useState<Stroke[][]>(
    () => recoveredDraft?.art ?? [getStarterArtForWorld(selectedWorldId)],
  )
  const [activeFrameIndex, setActiveFrameIndex] = useState(0)
  const [draftAnimationFps, setDraftAnimationFps] = useState(
    () => recoveredDraft?.animationFps ?? DEFAULT_ANIMATION_FPS,
  )
  const [previewPlaying, setPreviewPlaying] = useState(false)
  const [previewClock, setPreviewClock] = useState(0)
  const [pondAnimationClock, setPondAnimationClock] = useState(0)
  const [redoArt, setRedoArt] = useState<Stroke[]>([])
  const [isDrawing, setIsDrawing] = useState(false)
  const [drawError, setDrawError] = useState('')
  const [draftRecoveredNotice, setDraftRecoveredNotice] = useState(() => recoveredDraft !== null)
  const [selectedSound, setSelectedSound] = useState<SoundOption>(() => recoveredDraft?.sound ?? 'default')
  const [tool, setTool] = useState<ToolMode>('pencil')
  const [brushColor, setBrushColor] = useState('#15323f')
  const [brushSize, setBrushSize] = useState(5)
  const [rainbowPencil, setRainbowPencil] = useState(false)
  const [onionSkinEnabled, setOnionSkinEnabled] = useState(true)
  const drawSurfaceRef = useRef<SVGSVGElement | null>(null)
  const activePointerIdRef = useRef<number | null>(null)
  const rainbowHueRef = useRef<number>(Math.random() * 360)
  const rainbowLastPointRef = useRef<Point | null>(null)

  const updateWorldState = (worldId: WorldId, updater: (state: PersistedState) => PersistedState) => {
    setWorldStates((current) => ({
      ...current,
      [worldId]: updater(current[worldId]),
    }))
  }

  const updateCurrentWorldState = (updater: (state: PersistedState) => PersistedState) => {
    updateWorldState(selectedWorldId, updater)
  }

  const setDucks = (next: React.SetStateAction<Duck[]>) => {
    updateCurrentWorldState((state) => ({
      ...state,
      ducks: typeof next === 'function' ? (next as (value: Duck[]) => Duck[])(state.ducks) : next,
    }))
  }

  const setTimeline = (next: React.SetStateAction<TimelineEvent[]>) => {
    updateCurrentWorldState((state) => ({
      ...state,
      timeline:
        typeof next === 'function'
          ? (next as (value: TimelineEvent[]) => TimelineEvent[])(state.timeline)
          : next,
    }))
  }

  const setSelectedDuckId = (next: React.SetStateAction<string | null>) => {
    updateCurrentWorldState((state) => ({
      ...state,
      selectedDuckId:
        typeof next === 'function'
          ? (next as (value: string | null) => string | null)(state.selectedDuckId)
          : next,
    }))
  }

  const draftArt = draftFrames[activeFrameIndex] ?? []
  const starterDraftFrames = useMemo(() => getStarterDraftFrames(selectedWorldId), [selectedWorldId])
  const hasPendingDraft = isDraftWorthSaving(
    { frames: draftFrames, name: newName, animationFps: draftAnimationFps, sound: selectedSound },
    starterDraftFrames,
    { animationFps: DEFAULT_ANIMATION_FPS, sound: 'default' },
  )

  const setActiveFrameArt = (updater: (current: Stroke[]) => Stroke[]) => {
    setDraftFrames((current) =>
      current.map((frame, index) => {
        if (index !== activeFrameIndex) return frame
        return updater(frame)
      }),
    )
  }

  useEffect(() => {
    const timer = window.setInterval(() => {
      setWorldStates((currentWorldStates) => {
        const now = Date.now()
        const nextWorldStates = { ...currentWorldStates }

        for (const worldId of WORLD_IDS) {
          const worldState = currentWorldStates[worldId]
          const currentDucks = worldState.ducks
          if (currentDucks.length === 0) continue

          const updates: TimelineEvent[] = []
          const next = currentDucks.map((duck) => ({ ...duck }))

          for (let i = 0; i < next.length; i += 1) {
            const duck = next[i]

            const nearby = next.filter(
              (other, idx) =>
                idx !== i && Math.abs(other.x - duck.x) < 12 && Math.abs(other.y - duck.y) < 12,
            )

            const weights = getStateWeights(duck, nearby.length)
            const nextState = weightedState(weights)
            duck.state = nextState

            const directionX = (Math.random() - 0.5) * (3 + duck.speed)
            const directionY = (Math.random() - 0.5) * (3 + duck.speed)
            duck.x = clamp(duck.x + directionX, 6, 94)
            duck.y = clamp(duck.y + directionY, 6, 94)
            if (Math.abs(directionX) > 0.05) {
              duck.facing = directionX < 0 ? 'left' : 'right'
            }

            duck.mood = clamp(duck.mood + factionMoodDelta(duck) * 0.07, 0, 100)
            duck.hunger = clamp(duck.hunger - 0.4, 0, 100)
            duck.energy = clamp(duck.energy - 0.25, 0, 100)
            duck.social = clamp(duck.social - 0.18, 0, 100)

            if (nextState === 'forage') {
              duck.hunger = clamp(duck.hunger + 10, 0, 100)
              duck.energy = clamp(duck.energy - 2, 0, 100)
            }
            if (nextState === 'rest') {
              duck.energy = clamp(duck.energy + 12, 0, 100)
              duck.mood = clamp(duck.mood + 4, 0, 100)
            }
            if (nextState === 'socialize') {
              duck.social = clamp(duck.social + 11, 0, 100)
              duck.mood = clamp(duck.mood + 5, 0, 100)
            }
            if (nextState === 'swim') {
              duck.energy = clamp(duck.energy - 1, 0, 100)
              duck.mood = clamp(duck.mood + 2, 0, 100)
            }
            if (nextState === 'idle') {
              duck.energy = clamp(duck.energy + 2, 0, 100)
            }

            if (nearby.length > 0 && Math.random() < 0.1) {
              const partner = pickOne(nearby)
              updates.unshift({
                id: randomId(),
                duckId: duck.id,
                summary: `${duck.name} shared a splash chat with ${partner.name}`,
                createdAt: now,
                pondId: duck.pondId,
              })
            }

            if (Math.random() < 0.04) {
              const action =
                nextState === 'forage'
                  ? 'found a perfect crumb trail'
                  : nextState === 'rest'
                    ? 'claimed a sunny lily nap spot'
                    : nextState === 'socialize'
                      ? 'hosted a tiny duck parade'
                      : nextState === 'swim'
                        ? 'cut a clean arc through the water'
                        : 'watched ripples and planned the next move'

              updates.unshift({
                id: randomId(),
                duckId: duck.id,
                summary: `${duck.name} ${action}`,
                createdAt: now,
                pondId: duck.pondId,
              })
            }
          }

          nextWorldStates[worldId] = {
            ...worldState,
            tickCount: worldState.tickCount + 1,
            ducks: next,
            timeline:
              updates.length > 0
                ? [...updates, ...worldState.timeline].slice(0, 120)
                : worldState.timeline,
          }
        }

        return nextWorldStates
      })
    }, 1000)

    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    const timer = window.setInterval(() => {
      setPondAnimationClock((value) => value + 1)
    }, 120)

    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    if (!previewPlaying) return

    const timer = window.setInterval(() => {
      setPreviewClock((value) => value + 1)
    }, previewIntervalMs(draftAnimationFps))

    return () => window.clearInterval(timer)
  }, [previewPlaying, draftAnimationFps])

  useEffect(() => {
    const snapshot: PersistedStore = {
      selectedWorldId: SINGLE_WORLD_ID,
      worlds: worldStates,
    }
    if (!safeSetStorageItem(STORAGE_KEY, JSON.stringify(snapshot))) {
      safeRemoveStorageItem(STORAGE_KEY)
    }
  }, [worldStates])

  // No need to reset draft when world changes — single world only

  useEffect(() => {
    if (!hasPendingDraft) {
      clearPendingDraft()
      return
    }

    writePendingDraft({
      worldId: selectedWorldId,
      name: newName,
      art: draftFrames.map((frame) => cloneArt(frame)),
      animationFps: draftAnimationFps,
      sound: selectedSound,
    })
  }, [draftAnimationFps, draftFrames, hasPendingDraft, newName, selectedSound, selectedWorldId])

  const activeWorld = PUBLIC_DOODLE_CONFIG

  const activePond: Faction = {
    id: SINGLE_POND.id,
    name: activeWorld.pondName,
    color: activeWorld.accentColor,
  }

  const pondThemeClass = 'pond-single'

  const pondDucks = ducks

  const visiblePondDucks = useMemo(() => {
    const withPopularity = pondDucks.map((duck) => ({ duck, popularity: duck.clickCount }))

    if (pondViewMode === 'newest') {
      return withPopularity
        .sort((a, b) => b.duck.createdAt - a.duck.createdAt)
        .slice(0, maxDucksInView)
        .map((entry) => entry.duck)
    }

    if (pondViewMode === 'random') {
      const scored = withPopularity
        .map((entry) => ({
          ...entry,
          score: Math.sin(entry.duck.createdAt * 0.001 + randomSeed * 1000 + entry.duck.id.length),
        }))
        .sort((a, b) => b.score - a.score)

      return scored.slice(0, maxDucksInView).map((entry) => entry.duck)
    }

    return withPopularity
      .sort((a, b) => b.popularity - a.popularity || b.duck.createdAt - a.duck.createdAt)
      .slice(0, maxDucksInView)
      .map((entry) => entry.duck)
  }, [ducks, pondViewMode, maxDucksInView, randomSeed])

  const selectedDuck = useMemo(() => {
    const duck = ducks.find((entry) => entry.id === selectedDuckId) ?? null
    if (!duck) return null
    return duck
  }, [ducks, selectedDuckId])

  const galleryDucks = useMemo(() => {
    const entries = ducks.map((duck) => ({ worldId: SINGLE_WORLD_ID as WorldId, duck }))

    if (galleryViewMode === 'newest') {
      return entries.sort((a, b) => b.duck.createdAt - a.duck.createdAt)
    }

    if (galleryViewMode === 'random') {
      return entries
        .map((entry) => ({
          entry,
          score: Math.sin(entry.duck.createdAt * 0.001 + galleryRandomSeed * 1000 + entry.duck.id.length),
        }))
        .sort((a, b) => b.score - a.score)
        .map((entry) => entry.entry)
    }

    return entries.sort(
      (a, b) => b.duck.clickCount - a.duck.clickCount || b.duck.createdAt - a.duck.createdAt,
    )
  }, [ducks, galleryViewMode, galleryRandomSeed])

  useEffect(() => {
    let cancelled = false

    const uploadMissingLocalDrawings = async (serverRows: DrawingRow[]) => {
      const serverIds = new Set(serverRows.map((row) => row.id))
      const localStore = readPersistedStore()
      const localByWorld: Record<WorldId, Duck[]> = {
        duck: localStore.worlds.duck.ducks,
        stickman: localStore.worlds.stickman.ducks,
        animal: localStore.worlds.animal.ducks,
        random: localStore.worlds.random.ducks,
      }

      // Only drawings the user already released (present in pond state) are retried.
      const batch = findUnsyncedDrawings(localByWorld, serverIds)

      for (const { worldId, drawing: duck } of batch) {
        const fullPayload = {
          id: duck.id,
          world_id: worldId,
          name: duck.name,
          art: duck.art,
          animation_frames: duck.animationFrames,
          animation_fps: duck.animationFps,
          likes_count: duck.clickCount,
          sound: duck.sound,
        }

        const { error } = await supabase.from('drawings').insert(fullPayload)

        if (!error) continue

        const { sound: _unused, ...fallbackPayload } = fullPayload
        const { error: fallbackError } = await supabase.from('drawings').insert(fallbackPayload)

        if (fallbackError) {
          const duplicate = fallbackError.code === '23505'
          if (!duplicate) {
            console.error('Recovery upload error:', fallbackError)
          }
        }
      }
    }

    const fetchDrawings = async () => {
      const { data, error } = await supabase
        .from('drawings')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(500)

      if (cancelled) return

      if (error) {
        console.error('Supabase fetch error:', error)
        setServerConnected(false)
        return
      }

      if (!data) return

      setServerConnected(true)
      const rows = data as DrawingRow[]

      await uploadMissingLocalDrawings(rows)

      const byWorld: Record<WorldId, Duck[]> = {
        duck: [],
        stickman: [],
        animal: [],
        random: [],
      }

      for (const row of rows) {
        if (WORLD_IDS.includes(row.world_id)) {
          const duck = rowToDuck(row)
          if (duck.art.length > 0) {
            byWorld[row.world_id].push(duck)
          }
        }
      }

      // Merge all world drawings into the single public doodle world
      const allDucks = WORLD_IDS.flatMap((worldId) => byWorld[worldId])
      setWorldStates((current) => ({
        ...current,
        [SINGLE_WORLD_ID]: {
          ...current[SINGLE_WORLD_ID],
          ducks: mergeDuckList(current[SINGLE_WORLD_ID].ducks, allDucks),
        },
      }))
    }

    void fetchDrawings()

    const pollInterval = window.setInterval(() => {
      void fetchDrawings()
    }, 15000)

    const onFocus = () => {
      void fetchDrawings()
    }
    window.addEventListener('focus', onFocus)

    const channel = supabase
      .channel('drawings-global')
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'drawings' },
        (payload) => {
          const row = payload.new as DrawingRow
          const duck = rowToDuck(row)
          if (WORLD_IDS.includes(row.world_id) && duck.art.length > 0) {
            setServerConnected(true)
            setWorldStates((current) => ({
              ...current,
              [SINGLE_WORLD_ID]: {
                ...current[SINGLE_WORLD_ID],
                ducks: mergeDuckList(current[SINGLE_WORLD_ID].ducks, [duck]),
              },
            }))
          }
        },
      )
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'drawings' },
        (payload) => {
          const row = payload.new as DrawingRow
          const duck = rowToDuck(row)
          if (WORLD_IDS.includes(row.world_id) && duck.art.length > 0) {
            setServerConnected(true)
            setWorldStates((current) => ({
              ...current,
              [SINGLE_WORLD_ID]: {
                ...current[SINGLE_WORLD_ID],
                ducks: mergeDuckList(current[SINGLE_WORLD_ID].ducks, [duck]),
              },
            }))
          }
        },
      )
      .subscribe()

    return () => {
      cancelled = true
      window.clearInterval(pollInterval)
      window.removeEventListener('focus', onFocus)
      void supabase.removeChannel(channel)
    }
  }, [])

  const playDuckSound = (duck?: Duck, worldId: WorldId = selectedWorldId) => {
    const soundFile = resolveSoundFile(duck?.sound, worldId)
    const audio = new Audio(soundFile)
    audio.currentTime = 0
    audio.play().catch((error) => {
      console.error('Error playing sound:', error)
    })
  }

  const registerDuckClick = (duckId: string, worldId: WorldId = selectedWorldId) => {
    const clickedDuck = worldStates[worldId].ducks.find((d) => d.id === duckId)
    playDuckSound(clickedDuck, worldId)

    if (worldId === selectedWorldId) {
      setSelectedDuckId(duckId)
    }

    updateWorldState(worldId, (state) => ({
      ...state,
      ducks: state.ducks.map((entry) =>
        entry.id === duckId
          ? { ...entry, clickCount: entry.clickCount + 1 }
          : entry,
      ),
    }))

    void supabase
      .from('likes')
      .insert({ drawing_id: duckId, user_key: USER_KEY })
      .then(({ error }) => {
        if (error) {
          console.error('Like insert error:', error)
        }
      })
  }

  const previewFrameIndex = useMemo(() => {
    if (draftFrames.length === 0) return 0
    if (!previewPlaying) return activeFrameIndex
    return frameIndexAtTick(previewClock, draftFrames.length)
  }, [draftFrames, activeFrameIndex, previewPlaying, previewClock])

  const previewFrameArt = draftFrames[previewFrameIndex] ?? draftArt
  // While previewing, the main canvas plays the animation instead of the editable frame.
  const canvasArt = previewPlaying ? previewFrameArt : draftArt
  const atFrameLimit = draftFrames.length >= MAX_ANIMATION_FRAMES
  const hasMultipleFrames = draftFrames.length > 1

  const previousFrameArt = useMemo(() => {
    if (activeFrameIndex <= 0) return []
    return draftFrames[activeFrameIndex - 1] ?? []
  }, [activeFrameIndex, draftFrames])

  const totalDrawPoints = draftFrames.reduce(
    (sum, frame) => sum + frame.reduce((frameSum, stroke) => frameSum + stroke.points.length, 0),
    0,
  )

  const fillAtPoint = (point: Point) => {
    const radius = Math.max(3.5, brushSize)
    const radiusSquared = radius * radius
    const fillColor = brushColor

    setActiveFrameArt((current) => {
      let targetIndex = -1

      for (let i = current.length - 1; i >= 0; i -= 1) {
        const stroke = current[i]
        const touches = stroke.points.some((entry) => {
          const dx = entry.x - point.x
          const dy = entry.y - point.y
          return dx * dx + dy * dy <= radiusSquared
        })

        if (touches) {
          targetIndex = i
          break
        }
      }

      if (targetIndex < 0) return current

      return current.map((stroke, idx) => {
        if (idx !== targetIndex) return stroke
        if (stroke.points.length >= 3) {
          return {
            ...stroke,
            closed: true,
            fill: fillColor,
            color: stroke.color,
          }
        }
        return {
          ...stroke,
          color: fillColor,
        }
      })
    })
  }

  const eraseAtPoint = (point: Point) => {
    const radius = Math.max(3, brushSize * 1.1)
    const radiusSquared = radius * radius

    setActiveFrameArt((current) => {
      const next: Stroke[] = []

      for (const stroke of current) {
        const isClosed = Boolean(stroke.closed || stroke.fill)

        if (isClosed) {
          const touched = stroke.points.some((entry) => {
            const dx = entry.x - point.x
            const dy = entry.y - point.y
            return dx * dx + dy * dy <= radiusSquared
          })

          if (!touched) {
            next.push(stroke)
          }
          continue
        }

        const segments: Point[][] = []
        let activeSegment: Point[] = []

        for (const entry of stroke.points) {
          const dx = entry.x - point.x
          const dy = entry.y - point.y
          const touched = dx * dx + dy * dy <= radiusSquared

          if (touched) {
            if (activeSegment.length >= 2) {
              segments.push(activeSegment)
            }
            activeSegment = []
          } else {
            activeSegment.push(entry)
          }
        }

        if (activeSegment.length >= 2) {
          segments.push(activeSegment)
        }

        if (segments.length === 0) continue

        for (const segment of segments) {
          next.push({
            ...stroke,
            points: segment,
          })
        }
      }

      return next
    })
  }

  const interpolatePoints = (from: Point, to: Point) => {
    const dx = to.x - from.x
    const dy = to.y - from.y
    const distance = Math.hypot(dx, dy)
    if (distance <= 0.5) return [to]
    const step = 1.2
    const count = Math.max(1, Math.floor(distance / step))
    const points: Point[] = []
    for (let i = 1; i <= count; i += 1) {
      const t = i / count
      points.push({
        x: from.x + dx * t,
        y: from.y + dy * t,
      })
    }
    return points
  }

  const getDrawPoint = (event: React.PointerEvent<SVGSVGElement>): Point | null => {
    const surface = drawSurfaceRef.current
    if (!surface) return null

    const svgPoint = surface.createSVGPoint()
    svgPoint.x = event.clientX
    svgPoint.y = event.clientY

    const ctm = surface.getScreenCTM()
    if (!ctm) return null
    const local = svgPoint.matrixTransform(ctm.inverse())

    if (local.x < DRAW_MIN || local.x > DRAW_MAX || local.y < DRAW_MIN || local.y > DRAW_MAX) {
      return null
    }

    const x = clamp(local.x, DRAW_MIN, DRAW_MAX)
    const y = clamp(local.y, DRAW_MIN, DRAW_MAX)
    return { x, y }
  }

  const startStroke = (event: React.PointerEvent<SVGSVGElement>) => {
    event.preventDefault()

    // Tapping the canvas during preview just stops playback so the user can keep editing.
    if (previewPlaying) {
      setPreviewPlaying(false)
      return
    }

    event.currentTarget.setPointerCapture(event.pointerId)
    activePointerIdRef.current = event.pointerId

    const point = getDrawPoint(event)
    if (!point) return
    setDrawError('')

    if (tool === 'fill') {
      fillAtPoint(point)
      setRedoArt([])
      rainbowLastPointRef.current = null
      return
    }

    if (tool === 'eraser') {
      setIsDrawing(true)
      eraseAtPoint(point)
      setRedoArt([])
      rainbowLastPointRef.current = null
      return
    }

    setIsDrawing(true)
    if (rainbowPencil) {
      rainbowLastPointRef.current = point
    }
    const activeColor = rainbowPencil ? rainbowColorFromHue(rainbowHueRef.current) : brushColor
    setActiveFrameArt((current) => [...current, { points: [point], color: activeColor, size: brushSize }])
    setRedoArt([])
  }

  const extendStroke = (event: React.PointerEvent<SVGSVGElement>) => {
    if (!isDrawing || activePointerIdRef.current !== event.pointerId) return
    const point = getDrawPoint(event)
    if (!point) {
      stopStroke(event)
      return
    }

    if (tool === 'eraser') {
      eraseAtPoint(point)
      return
    }

    if (rainbowPencil) {
      setActiveFrameArt((current) => {
        const from = rainbowLastPointRef.current
        if (!from) {
          rainbowLastPointRef.current = point
          return current
        }

        const interpolated = interpolatePoints(from, point)
        if (interpolated.length === 0) return current

        const segments: Stroke[] = []
        let previous = from
        let hue = rainbowHueRef.current

        for (const nextPoint of interpolated) {
          hue = (hue + 4) % 360
          segments.push({
            points: [previous, nextPoint],
            color: rainbowColorFromHue(hue),
            size: brushSize,
          })
          previous = nextPoint
        }

        rainbowHueRef.current = hue
        rainbowLastPointRef.current = point
        return [...current, ...segments]
      })
      return
    }

    setActiveFrameArt((current) => {
      if (current.length === 0) return current
      const next = [...current]
      const lastStroke = next[next.length - 1]
      const lastPoint = lastStroke.points[lastStroke.points.length - 1]
      const fill = lastPoint ? interpolatePoints(lastPoint, point) : [point]
      next[next.length - 1] = {
        ...lastStroke,
        points: [...lastStroke.points, ...fill],
      }
      return next
    })
  }

  const stopStroke = (event?: React.PointerEvent<SVGSVGElement>) => {
    if (event && activePointerIdRef.current === event.pointerId) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    activePointerIdRef.current = null
    rainbowLastPointRef.current = null
    setIsDrawing(false)
  }

  const undoStroke = () => {
    setActiveFrameArt((current) => {
      if (current.length === 0) return current
      const next = [...current]
      const removed = next.pop()
      if (removed) {
        setRedoArt((redo) => [...redo, removed])
      }
      return next
    })
  }

  const redoStroke = () => {
    setRedoArt((currentRedo) => {
      if (currentRedo.length === 0) return currentRedo
      const nextRedo = [...currentRedo]
      const restored = nextRedo.pop()
      if (restored) {
        setActiveFrameArt((current) => [...current, restored])
      }
      return nextRedo
    })
  }

  const selectFrame = (index: number) => {
    setActiveFrameIndex(index)
    setRedoArt([])
    setPreviewPlaying(false)
  }

  const applyFrameEdit = (edit: { frames: Stroke[][]; activeIndex: number } | null) => {
    if (!edit) return
    setDraftFrames(edit.frames)
    setActiveFrameIndex(edit.activeIndex)
    setRedoArt([])
    setPreviewPlaying(false)
    setDrawError('')
  }

  const addFrame = () => {
    applyFrameEdit(insertFrameAfter(draftFrames, activeFrameIndex, []))
  }

  const duplicateFrame = () => {
    applyFrameEdit(insertFrameAfter(draftFrames, activeFrameIndex, cloneArt(draftArt)))
  }

  const removeActiveFrame = () => {
    applyFrameEdit(removeFrameAt(draftFrames, activeFrameIndex))
  }

  const togglePreview = () => {
    if (previewPlaying) {
      setPreviewPlaying(false)
      return
    }
    if (!hasMultipleFrames) return
    setPreviewClock(0)
    setPreviewPlaying(true)
  }

  const animationHint = (() => {
    const frameNumber = activeFrameIndex + 1
    const total = draftFrames.length
    if (previewPlaying) {
      return `Previewing ${total} frames at ${draftAnimationFps} fps. Tap the canvas or Pause to keep editing.`
    }
    if (total === 1) {
      return draftArt.length === 0
        ? 'Draw something first. Then tap Duplicate to copy it into Frame 2 and make it move.'
        : 'Want it to move? Tap Duplicate to copy this drawing into Frame 2, then nudge a few lines.'
    }
    const onion =
      activeFrameIndex > 0 && onionSkinEnabled
        ? ` Faded lines are Frame ${activeFrameIndex} (onion skin).`
        : ''
    const blank = draftArt.length === 0 ? ' This frame is blank — leave it empty for a blink, or draw on it.' : ''
    const limit = atFrameLimit ? ` ${MAX_ANIMATION_FRAMES} frames is the max.` : ''
    return `Editing Frame ${frameNumber} of ${total}.${onion}${blank} Press Play to preview.${limit}`
  })()

  const addDuck = () => {
    if (ducks.length >= MAX_DUCKS) return
    if (totalDrawPoints < 8) {
      setDrawError('Draw your doodle first, add a few strokes to release it.')
      return
    }

    const clean = newName.trim()
    const release = prepareReleaseFrames(draftFrames.map((frame) => cloneArt(frame)))

    const duck = createDuck({
      name: clean.length > 0 ? clean : `${pickOne(NAME_BANK)} ${Math.floor(Math.random() * 90 + 10)}`,
      x: Math.random() * 80 + 10,
      y: Math.random() * 80 + 10,
      art: cloneArt(release.art),
      animationFrames: release.frames,
      animationFps: draftAnimationFps,
      sound: selectedSound,
    })
    setDucks((current) => [duck, ...current])

    const saveDrawingToSupabase = async () => {
      const fullPayload = {
        id: duck.id,
        world_id: SINGLE_WORLD_ID,
        name: duck.name,
        art: duck.art,
        animation_frames: duck.animationFrames,
        animation_fps: duck.animationFps,
        likes_count: 0,
        sound: duck.sound,
      }

      const { error } = await supabase.from('drawings').insert(fullPayload)

      if (error) {
        console.warn('Initial insert with sound failed, retrying without sound column:', error)
        const { sound: _unused, ...fallbackPayload } = fullPayload
        const { error: fallbackError } = await supabase.from('drawings').insert(fallbackPayload)
        if (fallbackError) {
          console.error('Supabase insert error (fallback):', fallbackError)
        } else {
          setServerConnected(true)
        }
      } else {
        setServerConnected(true)
      }
    }

    void saveDrawingToSupabase()
    clearPendingDraft()

    setTimeline((current) => [
      {
        id: randomId(),
        duckId: duck.id,
        summary: `${duck.name} arrived in ${activePond.name}`,
        createdAt: Date.now(),
        pondId: duck.pondId,
      },
      ...current,
    ])
    setNewName('')
    setSelectedSound('default')
    setDraftFrames([getStarterArtForWorld(selectedWorldId)])
    setActiveFrameIndex(0)
    setDraftAnimationFps(DEFAULT_ANIMATION_FPS)
    setPreviewPlaying(false)
    setPreviewClock(0)
    setRedoArt([])
    setDrawError('')
    setDraftRecoveredNotice(false)
    setScreen('pond')
  }

  const startOverSketch = () => {
    setDraftFrames([getStarterArtForWorld(selectedWorldId)])
    setActiveFrameIndex(0)
    setPreviewPlaying(false)
    setPreviewClock(0)
    setRedoArt([])
    setDrawError('')
    setDraftRecoveredNotice(false)
  }

  const clearSketch = () => {
    setActiveFrameArt(() => [])
    setRedoArt([])
    setDrawError('')
  }

  const isPondScreen = screen === 'pond'

  return (
    <div className="app-shell">
      {/* ── Persistent top nav ── */}
      <header className="app-topnav card">
        <div className="app-topnav-left">
          <span className="app-logo">🎨 Public Doodle</span>
          <span className="app-status">{serverConnected ? '🟢 Live' : '⏳ Loading...'}</span>
        </div>
        <nav className="app-nav">
          <button
            type="button"
            className={isPondScreen ? 'active' : ''}
            onClick={() => setScreen('pond')}
          >
            🌊 Pond
          </button>
          <button
            type="button"
            className={screen === 'draw' ? 'active' : ''}
            onClick={() => setScreen('draw')}
          >
            ✏️ Draw
          </button>
          <button
            type="button"
            className={screen === 'gallery' ? 'active' : ''}
            onClick={() => setScreen('gallery')}
          >
            🖼️ Gallery
          </button>
        </nav>
        <div className="app-topnav-right">
          <span className="app-count">{ducks.length} {activeWorld.residentPlural}</span>
        </div>
      </header>

      {/* ── Pond screen ── */}
      {isPondScreen ? (
        <>
          <section className="pond-unified-toolbar card">
            <div className="pond-toolbar-main">
              <div className="pond-toolbar-left">
                <div className="pond-unified-controls">
                  <div>
                    <div className="view-modes pond-toolbar-modes">
                      <button
                        type="button"
                        className={pondViewMode === 'popular' ? 'active' : ''}
                        onClick={() => setPondViewMode('popular')}
                      >
                        Most Popular
                      </button>
                      <button
                        type="button"
                        className={pondViewMode === 'newest' ? 'active' : ''}
                        onClick={() => setPondViewMode('newest')}
                      >
                        Newest
                      </button>
                      <button
                        type="button"
                        className={pondViewMode === 'random' ? 'active' : ''}
                        onClick={() => {
                          setPondViewMode('random')
                          setRandomSeed(Math.random())
                        }}
                      >
                        Random
                      </button>
                    </div>
                  </div>

                  <label>
                    In View: {maxDucksInView}
                    <input
                      type="range"
                      min={6}
                      max={160}
                      step={1}
                      value={maxDucksInView}
                      onChange={(event) => setMaxDucksInView(Number(event.target.value))}
                    />
                  </label>

                  <label>
                    Size: {duckSizePx}px
                    <input
                      type="range"
                      min={34}
                      max={120}
                      step={1}
                      value={duckSizePx}
                      onChange={(event) => setDuckSizePx(Number(event.target.value))}
                    />
                  </label>
                </div>
              </div>

              <div className="pond-donate">
                <a
                  className="donation-banner"
                  href="https://buy.stripe.com/14AcN6bWU9YY0Nw1vH3sI00"
                  target="_blank"
                  rel="noreferrer"
                >
                  <img src="/support-banner.png" alt="Support Aaron's creative projects" />
                </a>
                <a
                  className="donation-link"
                  href="https://buy.stripe.com/14AcN6bWU9YY0Nw1vH3sI00"
                  target="_blank"
                  rel="noreferrer"
                >
                  Buy me a coffee
                </a>
              </div>
            </div>
          </section>

          <main className="pond-main">
            <section className={`pond card ${pondThemeClass} pond-main-focus`}>
              <div className="pond-title">
                <h3>{activePond.name}</h3>
                <span>{pondDucks.length} doodles here</span>
              </div>
              <div className="pond-grid" />

              {visiblePondDucks.map((duck) => {
                const visualHalf = duckSizePx / 2
                const duckFrames = duck.animationFrames.length > 0 ? duck.animationFrames : [duck.art]
                const animationSecond = pondAnimationClock * 0.12
                const animatedFrameIndex =
                  duckFrames.length > 1
                    ? Math.floor(animationSecond * clamp(duck.animationFps, 1, 12)) % duckFrames.length
                    : 0
                const animatedArt = duckFrames[animatedFrameIndex] ?? duck.art
                return (
                  <button
                    key={duck.id}
                    type="button"
                    className={`duck ${selectedDuckId === duck.id ? 'active' : ''}`}
                    style={{
                      left: `${duck.x}%`,
                      top: `${duck.y}%`,
                      borderColor: SINGLE_POND.color,
                      width: `${duckSizePx}px`,
                      height: `${duckSizePx}px`,
                      marginLeft: `-${visualHalf}px`,
                      marginTop: `-${visualHalf}px`,
                    }}
                    onClick={() => registerDuckClick(duck.id)}
                    title={duck.name}
                  >
                    <svg
                      className="duck-art"
                      viewBox="0 0 100 100"
                      aria-hidden="true"
                      style={{ transform: duck.facing === 'left' ? 'scaleX(-1)' : 'scaleX(1)' }}
                    >
                      {animatedArt.map((stroke, index) =>
                        renderStroke(stroke, `${duck.id}-${index}`, 0.95),
                      )}
                    </svg>
                  </button>
                )
              })}
            </section>
          </main>

          {selectedDuck ? (
            <div className="duck-modal-backdrop" onClick={() => setSelectedDuckId(null)}>
              <section className="duck-modal card" onClick={(event) => event.stopPropagation()}>
                <div className="duck-modal-head">
                  <h2>Doodle Profile</h2>
                  <button type="button" className="duck-modal-close" onClick={() => setSelectedDuckId(null)}>
                    Close
                  </button>
                </div>
                <p className="duck-name">{selectedDuck.name}</p>
                <p className="meta">Clicks: {selectedDuck.clickCount}</p>
              </section>
            </div>
          ) : null}
        </>

      /* ── Gallery screen ── */
      ) : screen === 'gallery' ? (
        <main className="gallery-layout card">
          <section className="gallery-toolbar">
            <div>
              <h2>🖼️ Doodle Gallery</h2>
              <p className="meta">Every doodle submitted to the public pond.</p>
            </div>
            <div className="view-modes gallery-modes">
              <button
                type="button"
                className={galleryViewMode === 'newest' ? 'active' : ''}
                onClick={() => setGalleryViewMode('newest')}
              >
                Newest
              </button>
              <button
                type="button"
                className={galleryViewMode === 'popular' ? 'active' : ''}
                onClick={() => setGalleryViewMode('popular')}
              >
                Popular
              </button>
              <button
                type="button"
                className={galleryViewMode === 'random' ? 'active' : ''}
                onClick={() => {
                  setGalleryViewMode('random')
                  setGalleryRandomSeed(Math.random())
                }}
              >
                Random
              </button>
            </div>
          </section>

          <section className="gallery-grid">
            {galleryDucks.map(({ duck }) => (
              <button
                key={duck.id}
                type="button"
                className="gallery-card"
                onClick={() => registerDuckClick(duck.id, SINGLE_WORLD_ID)}
                title={`${duck.name} | clicks ${duck.clickCount}`}
              >
                <div className="gallery-art-wrap" style={{ borderColor: SINGLE_POND.color }}>
                  <svg className="duck-art" viewBox="0 0 100 100" aria-hidden="true">
                    {duck.art.map((stroke, index) => renderStroke(stroke, `${duck.id}-gallery-${index}`, 0.95))}
                  </svg>
                </div>
                <p className="duck-name">{duck.name}</p>
                <p className="meta">Clicks: {duck.clickCount}</p>
              </button>
            ))}
          </section>
        </main>

      /* ── Draw screen (redesigned) ── */
      ) : (
        <main className="draw-layout card">
          <section className="draw-main">
            {/* Canvas column */}
            <div className="draw-board-panel">
              <div className={`draw-canvas-wrap ${previewPlaying ? 'previewing' : ''}`}>
                <svg
                  ref={drawSurfaceRef}
                  className="draw-surface full"
                  viewBox="0 0 100 100"
                  onPointerDown={startStroke}
                  onPointerMove={extendStroke}
                  onPointerUp={stopStroke}
                  onPointerLeave={stopStroke}
                >
                  {!previewPlaying && onionSkinEnabled && previousFrameArt.length > 0 ? (
                    <g className="onion-skin-layer">
                      {previousFrameArt.map((stroke, index) =>
                        renderStroke(stroke, `onion-${index}`, 1),
                      )}
                    </g>
                  ) : null}
                  {canvasArt.map((stroke, index) => renderStroke(stroke, `draft-${index}`, 1))}
                </svg>
                {previewPlaying ? (
                  <div className="anim-playing-badge" aria-hidden="true">
                    ▶ Frame {previewFrameIndex + 1}/{draftFrames.length} · tap to stop
                  </div>
                ) : null}
              </div>

              {/* Animation bar: frames + playback live right under the canvas */}
              <div className="anim-bar" aria-label="Animation frames and preview">
                <div className="anim-bar-row">
                  <div className="frame-strip" role="group" aria-label="Animation frames">
                    {draftFrames.map((frame, index) => (
                      <button
                        key={`frame-${index}`}
                        type="button"
                        className={`frame-thumb ${index === activeFrameIndex ? 'active' : ''} ${
                          previewPlaying && index === previewFrameIndex ? 'playing' : ''
                        }`}
                        onClick={() => selectFrame(index)}
                        aria-pressed={index === activeFrameIndex}
                        aria-label={`Frame ${index + 1}${frame.length === 0 ? ' (blank)' : ''}`}
                        title={`Frame ${index + 1}${frame.length === 0 ? ' (blank)' : ''}`}
                      >
                        <span>F{index + 1}</span>
                        <svg viewBox="0 0 100 100" aria-hidden="true">
                          {frame.map((stroke, strokeIndex) =>
                            renderStroke(stroke, `thumb-${index}-${strokeIndex}`, 0.9),
                          )}
                        </svg>
                      </button>
                    ))}
                  </div>

                  <div className="anim-frame-actions">
                    <button
                      type="button"
                      className="anim-btn primary"
                      onClick={duplicateFrame}
                      disabled={atFrameLimit}
                      title="Copy this frame into a new frame right after it"
                    >
                      ⧉ Duplicate → Frame {Math.min(activeFrameIndex + 2, MAX_ANIMATION_FRAMES)}
                    </button>
                    <button
                      type="button"
                      className="anim-btn"
                      onClick={addFrame}
                      disabled={atFrameLimit}
                      title="Add an empty frame after this one (great for a blink)"
                    >
                      + Blank
                    </button>
                    {hasMultipleFrames ? (
                      <button
                        type="button"
                        className="anim-btn ghost"
                        onClick={removeActiveFrame}
                        title={`Delete Frame ${activeFrameIndex + 1}`}
                      >
                        ✕ Delete
                      </button>
                    ) : null}
                  </div>

                  <div className="anim-playback">
                    <button
                      type="button"
                      className={`anim-btn play ${previewPlaying ? 'active' : ''}`}
                      onClick={togglePreview}
                      disabled={!hasMultipleFrames}
                      aria-pressed={previewPlaying}
                      title={hasMultipleFrames ? 'Play the animation on the canvas' : 'Add a second frame to preview'}
                    >
                      {previewPlaying ? '⏸ Pause' : '▶ Play'}
                    </button>
                    <label className="anim-speed">
                      <span>Speed {draftAnimationFps} fps</span>
                      <input
                        type="range"
                        min={MIN_ANIMATION_FPS}
                        max={MAX_ANIMATION_FPS}
                        step={1}
                        value={draftAnimationFps}
                        onChange={(event) => setDraftAnimationFps(Number(event.target.value))}
                        aria-label="Animation speed in frames per second"
                      />
                    </label>
                    <label className="draw-toggle anim-onion" title="Show the previous frame faded behind the one you're editing">
                      <input
                        type="checkbox"
                        checked={onionSkinEnabled}
                        onChange={(event) => setOnionSkinEnabled(event.target.checked)}
                        disabled={!hasMultipleFrames}
                      />
                      👻 Onion skin
                    </label>
                  </div>
                </div>
                <p className="anim-hint" aria-live="polite">
                  {animationHint}
                </p>
              </div>
            </div>

            {/* Controls column */}
            <section className="draw-controls">

              {draftRecoveredNotice ? (
                <div className="draw-section draw-recovered" role="status">
                  <span>💾 Restored your unsaved doodle. It hasn’t been released yet.</span>
                  <button type="button" className="anim-btn" onClick={() => setDraftRecoveredNotice(false)}>
                    OK
                  </button>
                </div>
              ) : null}

              {/* Tools */}
              <div className="draw-section">
                <p className="draw-section-label">🖊 Tools</p>
                <div className="draw-tool-buttons">
                  <button
                    type="button"
                    className={`draw-tool-btn ${tool === 'pencil' ? 'active' : ''}`}
                    onClick={() => setTool('pencil')}
                    title="Pencil"
                  >
                    ✏️ Pencil
                  </button>
                  <button
                    type="button"
                    className={`draw-tool-btn ${tool === 'fill' ? 'active' : ''}`}
                    onClick={() => setTool('fill')}
                    title="Fill Bucket"
                  >
                    🪣 Fill
                  </button>
                  <button
                    type="button"
                    className={`draw-tool-btn ${tool === 'eraser' ? 'active' : ''}`}
                    onClick={() => setTool('eraser')}
                    title="Eraser"
                  >
                    🧹 Eraser
                  </button>
                </div>
              </div>

              {/* Color */}
              <div className="draw-section">
                <p className="draw-section-label">🎨 Color</p>
                <div className="draw-color-row">
                  <input
                    type="color"
                    className="draw-color-picker"
                    value={brushColor}
                    onChange={(event) => setBrushColor(event.target.value)}
                    title="Pick a color"
                  />
                  <div className="draw-palette">
                    {['#000000','#ffffff','#ff3b68','#ff8c42','#ffd84d','#4caf50','#00c8e6','#2979ff','#9c27b0','#795548','#607d8b','#f06292'].map((color) => (
                      <button
                        key={color}
                        type="button"
                        className={`palette-swatch ${brushColor === color ? 'active' : ''}`}
                        style={{ background: color }}
                        onClick={() => setBrushColor(color)}
                        title={color}
                      />
                    ))}
                  </div>
                </div>
              </div>

              {/* Brush size */}
              <div className="draw-section">
                <p className="draw-section-label">📏 {tool === 'eraser' ? 'Eraser Size' : 'Brush Size'}: {brushSize}</p>
                <div className="draw-size-row">
                  <input
                    type="range"
                    min={1}
                    max={24}
                    step={1}
                    value={brushSize}
                    onChange={(event) => setBrushSize(Number(event.target.value))}
                  />
                  <span
                    className="brush-preview"
                    style={{
                      width: `${Math.max(4, brushSize * 1.8)}px`,
                      height: `${Math.max(4, brushSize * 1.8)}px`,
                      background: rainbowPencil ? 'conic-gradient(red, orange, yellow, green, blue, violet, red)' : brushColor,
                    }}
                  />
                </div>
              </div>

              {/* Special options */}
              <div className="draw-section draw-section-row">
                <label className="draw-toggle">
                  <input
                    type="checkbox"
                    checked={rainbowPencil}
                    onChange={(event) => setRainbowPencil(event.target.checked)}
                    disabled={tool !== 'pencil'}
                  />
                  🌈 Rainbow
                </label>
              </div>

              {/* History actions */}
              <div className="draw-section">
                <p className="draw-section-label">↩ History</p>
                <div className="draw-history-buttons">
                  <button type="button" className="draw-hist-btn" onClick={undoStroke} disabled={draftArt.length === 0}>
                    ↩ Undo
                  </button>
                  <button type="button" className="draw-hist-btn" onClick={redoStroke} disabled={redoArt.length === 0}>
                    ↪ Redo
                  </button>
                  <button type="button" className="draw-hist-btn ghost" onClick={clearSketch}>
                    🗑 Clear
                  </button>
                  <button type="button" className="draw-hist-btn ghost" onClick={startOverSketch}>
                    🔄 Reset
                  </button>
                </div>
              </div>

              {/* Submit */}
              <div className="draw-section draw-submit-section">
                <label>
                  Name your doodle
                  <input
                    value={newName}
                    onChange={(event) => setNewName(event.target.value)}
                    placeholder="e.g. Puddle the Duck"
                  />
                </label>
                <label>
                  Click Sound
                  <select
                    value={selectedSound}
                    onChange={(event) => {
                      const val = event.target.value as SoundOption
                      setSelectedSound(val)
                      const soundFile = resolveSoundFile(val, selectedWorldId)
                      const audio = new Audio(soundFile)
                      audio.currentTime = 0
                      audio.play().catch(() => {})
                    }}
                  >
                    {SOUND_LIST.map((sound) => (
                      <option key={sound.id} value={sound.id}>
                        {sound.name}{sound.id === 'default' ? ` (${SOUND_LIST.find(s => s.file === getDefaultSoundForWorld(selectedWorldId))?.name ?? 'Default'})` : ''}
                      </option>
                    ))}
                  </select>
                </label>
                <button type="button" className="draw-release-btn" onClick={addDuck}>
                  🎉 Release Doodle!
                </button>
                {drawError ? <p className="draw-error">{drawError}</p> : null}
                <p className="meta">Capacity {ducks.length}/{MAX_DUCKS}</p>
              </div>

            </section>
          </section>
        </main>
      )}
    </div>
  )
}

export default App
