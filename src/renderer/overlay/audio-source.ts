// Audio source — opens the computer's own sound (the other side of a call), the microphone, or both
import type { UserSettings } from '../../shared/types'

export type ListenSource = 'system' | 'mic'

export interface ListeningStream {
  stream: MediaStream
  /** What is really being captured — differs from the request after a fallback. */
  source: ListenSource
}

async function openSystemSound(): Promise<MediaStream> {
  // The main process answers this request without a picker and adds loopback audio.
  // Video has to be requested too, but is stopped at once and never used.
  const captured = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true })
  captured.getVideoTracks().forEach((track) => track.stop())
  const audio = captured.getAudioTracks()
  if (audio.length === 0) throw new Error('No computer sound available')
  return new MediaStream(audio)
}

/** Open the requested source. Falls back to the microphone where loopback is unsupported. */
export async function openListeningStream(requested: ListenSource): Promise<ListeningStream> {
  if (requested === 'system') {
    try {
      return { stream: await openSystemSound(), source: 'system' }
    } catch (err) {
      console.warn('[Specter] Computer sound unavailable, using the microphone:', err)
    }
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, sampleRate: 16000 }
  })
  return { stream, source: 'mic' }
}

export interface ConversationStreams {
  /** Where questions are heard. */
  questions: MediaStream
  /** The user's own voice, when it can be told apart from the other side. */
  me: MediaStream | null
  /** Set when something other than the chosen source is used. */
  notice: string | null
}

export async function openConversation(listenTo: UserSettings['listenTo']): Promise<ConversationStreams> {
  const { stream, source } = await openListeningStream(listenTo === 'mic' ? 'mic' : 'system')
  if (listenTo !== 'mic' && source === 'mic') {
    return {
      questions: stream,
      me: null,
      notice: 'Could not capture the computer sound, so the microphone is being used instead.'
    }
  }
  if (listenTo !== 'both') return { questions: stream, me: null, notice: null }
  try {
    return { questions: stream, me: (await openListeningStream('mic')).stream, notice: null }
  } catch (err) {
    console.warn('[Specter] Microphone unavailable:', err)
    return {
      questions: stream,
      me: null,
      notice: 'Could not open the microphone, so only the computer sound is heard.'
    }
  }
}

export interface LevelMeter {
  /** Current loudness as RMS, 0-1. */
  read: () => number
  close: () => void
}

export function createLevelMeter(stream: MediaStream): LevelMeter {
  const context = new AudioContext()
  const analyser = context.createAnalyser()
  analyser.fftSize = 4096 // ~85ms at 48kHz, so 100ms polling misses almost nothing
  context.createMediaStreamSource(stream).connect(analyser)
  const samples = new Float32Array(analyser.fftSize)
  return {
    read: () => {
      analyser.getFloatTimeDomainData(samples)
      let sum = 0
      for (const sample of samples) sum += sample * sample
      return Math.sqrt(sum / samples.length)
    },
    close: () => void context.close().catch(() => {})
  }
}
