// Speech segmenter — decides from loudness alone when someone has finished talking

/** Pause after speech that ends a segment. */
export const END_SILENCE_MS = 700
/** Pause after which an unfinished sentence is treated as finished. */
export const QUIET_MS = 2000
/** Shorter sounds (clicks, coughs) are not speech. */
const MIN_SPEECH_MS = 250
/** Non-stop speech is cut here so transcription never falls far behind. */
const MAX_SEGMENT_MS = 15_000
/** Audio with no speech is dropped this often instead of being transcribed. */
const IDLE_SEGMENT_MS = 5_000

/** Lowest loudness (RMS, 0-1) that can count as speech, however quiet the room. */
const MIN_THRESHOLD = 0.003
const NOISE_MULTIPLIER = 3
/** Keeps a loud start from being mistaken for background noise. */
const MAX_NOISE_FLOOR = 0.02

export type SegmentEvent =
  /** Speech ended — transcribe this segment. */
  | 'cut'
  /** Only silence so far — drop this segment. */
  | 'discard'
  /** Nobody has spoken for a while — no more of the last sentence is coming. */
  | 'quiet'

export class SpeechSegmenter {
  private noiseFloor = 0.001
  private segmentStart: number | null = null
  private lastFrame = 0
  private lastSpeech: number | null = null
  private speechMs = 0
  private quietSent = true

  constructor(private readonly endSilenceMs = END_SILENCE_MS) {}

  /** True once the current segment contains real speech. */
  get heardSpeech(): boolean {
    return this.speechMs >= MIN_SPEECH_MS
  }

  /** Feed one loudness reading. Call about every 100ms. */
  push(level: number, now: number): SegmentEvent | null {
    if (this.segmentStart === null) {
      this.segmentStart = now
      this.lastFrame = now
    }
    const elapsed = now - this.lastFrame
    this.lastFrame = now

    const speaking = level > Math.max(MIN_THRESHOLD, this.noiseFloor * NOISE_MULTIPLIER)
    if (speaking) {
      this.speechMs += elapsed
      this.lastSpeech = now
      if (this.heardSpeech) this.quietSent = false
    }
    // Follow the background down quickly and up slowly, so speech barely moves it.
    this.noiseFloor += (level - this.noiseFloor) * (level < this.noiseFloor ? 0.3 : 0.005)
    this.noiseFloor = Math.min(this.noiseFloor, MAX_NOISE_FLOOR)

    const silence = this.lastSpeech === null ? Infinity : now - this.lastSpeech
    const length = now - this.segmentStart

    if (this.heardSpeech && (silence >= this.endSilenceMs || length >= MAX_SEGMENT_MS)) {
      this.startSegment(now)
      return 'cut'
    }
    if (!this.quietSent && silence >= QUIET_MS) {
      this.quietSent = true
      return 'quiet'
    }
    if (!this.heardSpeech && !speaking && length >= IDLE_SEGMENT_MS) {
      this.startSegment(now)
      return 'discard'
    }
    return null
  }

  /** Begin a new segment, for example after the user asked for an answer mid-sentence. */
  startSegment(now: number): void {
    this.segmentStart = now
    this.lastFrame = now
    this.speechMs = 0
  }
}
