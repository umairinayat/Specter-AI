// Speech listener — records one audio source and hands over each finished piece of speech
import { SpeechSegmenter, type SegmentEvent } from '../../services/speech-segmenter'
import { createLevelMeter, type LevelMeter } from './audio-source'

export class SpeechListener {
  private readonly segmenter: SpeechSegmenter
  private readonly meter: LevelMeter
  private recorder: MediaRecorder
  private readonly jobs = new Set<Promise<void>>()

  /**
   * @param onSpeech Receives each segment as a complete audio file.
   * @param endSilenceMs Pause that ends a segment.
   */
  constructor(
    private readonly stream: MediaStream,
    private readonly mimeType: string,
    private readonly onSpeech: (audio: Blob) => Promise<void>,
    endSilenceMs?: number
  ) {
    this.segmenter = new SpeechSegmenter(endSilenceMs)
    this.recorder = this.startRecorder()
    this.meter = createLevelMeter(stream)
  }

  /** False once the audio device is gone. */
  get active(): boolean {
    return this.stream.active
  }

  /** True while the current segment contains speech. */
  get heardSpeech(): boolean {
    return this.segmenter.heardSpeech
  }

  /** Check the loudness and end the segment if the speaker paused. Call about every 100ms. */
  tick(now: number): SegmentEvent | null {
    const event = this.segmenter.push(this.meter.read(), now)
    if (event === 'cut' || event === 'discard') void this.nextSegment(event === 'discard')
    return event
  }

  /** End the current segment without waiting for a pause. */
  async flush(evenIfSilent: boolean): Promise<void> {
    const discard = !evenIfSilent && !this.heardSpeech
    this.segmenter.startSegment(performance.now())
    await this.nextSegment(discard)
  }

  /** Resolves when everything handed over so far has been processed. */
  async settled(): Promise<void> {
    await Promise.allSettled([...this.jobs])
  }

  stop(): void {
    if (this.recorder.state !== 'inactive') {
      if (!this.heardSpeech) this.recorder.ondataavailable = null
      this.recorder.stop()
    }
    this.stream.getTracks().forEach((track) => track.stop())
    this.meter.close()
  }

  private startRecorder(): MediaRecorder {
    const recorder = new MediaRecorder(this.stream, this.mimeType ? { mimeType: this.mimeType } : {})
    recorder.ondataavailable = (event) => {
      if (event.data.size === 0) return
      const job = this.onSpeech(event.data)
      this.jobs.add(job)
      void job.finally(() => this.jobs.delete(job))
    }
    recorder.onerror = (event) => {
      console.error('[Specter] MediaRecorder error:', event)
      if (recorder !== this.recorder || !this.stream.active) return
      try {
        this.recorder = this.startRecorder()
      } catch {
        // Ending the stream makes `active` false, so the overlay stops and reports it.
        this.stream.getTracks().forEach((track) => track.stop())
      }
    }
    recorder.start()
    return recorder
  }

  /** Resolves once the ended segment has been handed over (or dropped). */
  private nextSegment(discard: boolean): Promise<void> {
    const current = this.recorder
    if (current.state !== 'recording' || !this.stream.active) return Promise.resolve()
    // 'stop' fires after the final 'dataavailable', so the job is registered by then.
    const stopped = new Promise<void>((resolve) => {
      current.addEventListener('stop', () => resolve(), { once: true })
    })
    if (discard) current.ondataavailable = null
    current.stop()
    this.recorder = this.startRecorder()
    return stopped
  }
}
