// Overlay App — main overlay UI component for Specter AI
import { useState, useEffect, useRef, useCallback } from 'react'
import ResponseCard from './ResponseCard'
import TranscriptBar from './TranscriptBar'
import MeetingRecorder from './MeetingRecorder'
import UpdateToast from './UpdateToast'
import { Send, Mic, MicOff, Monitor, Settings, GripVertical, Minimize2, Maximize2, X, ScanSearch, Paperclip, Trash2, Clock, ChevronLeft, MessageSquare, Power, Zap } from 'lucide-react'
import type { StreamDoneData } from '../../preload/index'
import type { Message, Conversation, UserSettings } from '../../shared/types'
import { detectSpokenQuestion, extractLastQuestion } from '../../services/context-builder'
import { recentHistory } from '../../services/prompt-messages'
import { addToTranscript, type Speaker } from '../../services/transcript'
import { openConversation } from './audio-source'
import { SpeechListener } from './speech-listener'

declare global {
  interface Window {
    specterAPI: import('../../preload/index').SpecterAPI
  }
}

// Preferred MIME type for MediaRecorder (webm/opus is widely supported and Whisper accepts it)
function getPreferredMimeType(): string {
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/ogg;codecs=opus',
    'audio/mp4'
  ]
  for (const mime of candidates) {
    if (MediaRecorder.isTypeSupported(mime)) return mime
  }
  return '' // fallback — let MediaRecorder pick
}

const LEVEL_INTERVAL_MS = 100 // how often loudness is checked to find the end of speech
const FLUSH_TIMEOUT_MS = 8_000 // longest wait for the current audio when the user asks mid-chunk
const MY_PAUSE_MS = 1_500 // the user's own speech is only context, so it is sent in fewer, longer pieces
const MIN_REPLY_WORDS = 3 // shorter remarks ("Okay, great.") need no suggested reply

const ANALYZE_SCREEN_LABEL = '🖥️ Analyze my screen'
const ANALYZE_SCREEN_PROMPT = [
  'Look at my screen, find the main question or task on it, and answer it.',
  'Read every option, label, number and line of the task before answering.',
  'Give the answer itself in the format for that kind of question. Do not describe the screen.',
  'If there are several questions, answer the one that is open or in focus.',
  'If there is no question or task, say in one or two sentences what matters most on the screen.'
].join(' ')

/** One-click requests about the conversation being heard. */
const CONVERSATION_ACTIONS = [
  {
    label: 'Questions to ask',
    prompt: 'Suggest three good questions I can ask the other side now, based on what was just discussed. Write them exactly as I would say them. Do not ask anything that was already answered.'
  },
  {
    label: 'Recap',
    prompt: 'Recap the conversation so far in at most five short bullets: main points, decisions, and anything I still have to answer or do.'
  }
]

/** Unique ID per AI request — lets the UI ignore stale stream events. */
function newRequestId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID()
    }
  } catch {
    // Fall through to the timestamp fallback below.
  }
  return `req-${Date.now()}-${Math.floor(Math.random() * 1e9)}`
}

export default function App() {
  const [query, setQuery] = useState('')
  const [messages, setMessages] = useState<Message[]>([])
  const [isStreaming, setIsStreaming] = useState(false)
  const [streamingContent, setStreamingContent] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [isRecording, setIsRecording] = useState(false)
  const [transcript, setTranscript] = useState('')
  const [includeScreen, setIncludeScreen] = useState(false)
  const [isMinimized, setIsMinimized] = useState(false)
  const [audioError, setAudioError] = useState<string | null>(null)
  const [isCapturing, setIsCapturing] = useState(false)
  const [attachedScreenshot, setAttachedScreenshot] = useState<string | null>(null) // base64
  const [theme, setTheme] = useState<'dark' | 'light' | 'glass'>('dark')
  const [selectedModel, setSelectedModel] = useState<string>('')
  const [autoHideDelay, setAutoHideDelay] = useState<number>(0) // seconds, 0 = disabled
  const [showHistory, setShowHistory] = useState(false)
  const [historyList, setHistoryList] = useState<Conversation[]>([])
  const [historyLoading, setHistoryLoading] = useState(false)
  const [meetingActive, setMeetingActive] = useState(false) // MeetingRecorder session in progress
  const [autoAnswer, setAutoAnswer] = useState(false)
  const [interviewMode, setInterviewMode] = useState(false)
  const [interviewLabel, setInterviewLabel] = useState('')
  const [lastHeardQuestion, setLastHeardQuestion] = useState('')
  const [isCatchingUp, setIsCatchingUp] = useState(false) // transcribing speech for a manual ask

  const messagesEndRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)

  // Current conversation ID — generated when first message is sent
  const conversationIdRef = useRef<string>(`conv-${Date.now()}`)

  // Refs to avoid stale closures in IPC hotkey handlers
  const queryRef = useRef(query)
  const isStreamingRef = useRef(isStreaming)
  const isRecordingRef = useRef(isRecording)
  const includeScreenRef = useRef(includeScreen)
  const attachedScreenshotRef = useRef<string | null>(null)
  const messagesRef = useRef(messages)
  const selectedModelRef = useRef(selectedModel)
  const autoAnswerRef = useRef(autoAnswer)
  const interviewModeRef = useRef(interviewMode)
  const answerOnPauseRef = useRef(false)
  const lastAnsweredRef = useRef('')
  // Unfinished speech held until the next audio chunk completes the sentence.
  const speechCarryRef = useRef('')
  // Question heard while another answer was streaming — answered right after it.
  const pendingQuestionRef = useRef<{ question: string; heard: string; display?: string } | null>(null)
  // True while a manual "answer what was just said" is waiting for transcription.
  const manualAskRef = useRef(false)
  const transcriptRef = useRef('')
  // Recent speech that can contain a question — never the user's own voice when it is known.
  const questionSpeechRef = useRef('')
  // ID of the in-flight AI request — stale stream events are ignored.
  const activeRequestIdRef = useRef('')
  // Rolling transcript cap, loaded from settings when recording starts.
  const transcriptLimitRef = useRef(5000)

  // Keep refs in sync with state
  queryRef.current = query
  isStreamingRef.current = isStreaming
  isRecordingRef.current = isRecording
  includeScreenRef.current = includeScreen
  attachedScreenshotRef.current = attachedScreenshot
  messagesRef.current = messages
  selectedModelRef.current = selectedModel
  autoAnswerRef.current = autoAnswer
  interviewModeRef.current = interviewMode


  // Audio listeners — managed imperatively to avoid re-render issues
  const questionListenerRef = useRef<SpeechListener | null>(null)
  const myListenerRef = useRef<SpeechListener | null>(null)
  const listenTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const mimeTypeRef = useRef<string>('')

  // Auto-capture: latest screen text from main process timer
  const autoCaptureTextRef = useRef<string>('')

  // Auto-scroll to bottom when new messages arrive
  const scrollToBottom = useCallback(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [])

  // Interview profile — drives voice auto-answer and the grounding indicator
  const loadInterview = useCallback(async () => {
    const read = <T,>(key: string) => window.specterAPI?.getSetting<T>(key).catch(() => undefined)
    const [auto, answerOn, mode, role, company] = await Promise.all([
      read<boolean>('autoAnswer'),
      read<UserSettings['autoAnswerOn']>('autoAnswerOn'),
      read<boolean>('interviewMode'),
      read<string>('interviewRole'),
      read<string>('interviewCompany')
    ])
    setAutoAnswer(!!auto)
    answerOnPauseRef.current = answerOn === 'pause'
    setInterviewMode(!!mode)
    setInterviewLabel([role, company].filter(Boolean).join(' at '))
  }, [])

  // Load theme and selected model from settings
  useEffect(() => {
    window.specterAPI?.getSetting<'dark' | 'light' | 'glass'>('theme').then((t) => {
      const resolved = t || 'dark'
      setTheme(resolved)
      document.documentElement.setAttribute('data-theme', resolved)
    })
    window.specterAPI?.getSetting<string>('selectedModel').then((m) => {
      if (m) setSelectedModel(m)
    })
    window.specterAPI?.getSetting<number>('autoHideDelay').then((d) => {
      if (typeof d === 'number' && d >= 0) setAutoHideDelay(d)
    })
    void loadInterview()
    // Refresh when overlay regains focus (profile may have changed in dashboard)
    window.addEventListener('focus', loadInterview)
    return () => window.removeEventListener('focus', loadInterview)
  }, [loadInterview])

  // Keep data-theme in sync when theme changes
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme)
  }, [theme])

  // --- CSS-based opacity (replaces native win.setOpacity) ---
  // Native BrowserWindow opacity adds WS_EX_LAYERED on Windows, which causes
  // SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE) to be silently ignored.
  // Instead, the main process sends opacity values via IPC and we apply them via CSS.
  useEffect(() => {
    const api = window.specterAPI
    if (!api?.onOpacityChange) return

    const unsub = api.onOpacityChange((opacity) => {
      document.documentElement.style.opacity = String(opacity)
    })

    return unsub
  }, [])

  // --- Click-through is NOT needed ---
  // With transparent: true + frame: false, Electron natively passes clicks through
  // fully transparent regions. The previous setIgnoreMouseEvents approach was
  // actively breaking -webkit-app-region: drag (window dragging).

  // Auto-hide overlay after N seconds of inactivity
  const autoHideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    if (autoHideDelay <= 0 || isMinimized) return

    const resetTimer = () => {
      if (autoHideTimerRef.current) clearTimeout(autoHideTimerRef.current)
      autoHideTimerRef.current = setTimeout(() => {
        setIsMinimized(true)
      }, autoHideDelay * 1000)
    }

    // Reset timer on user activity
    const activityEvents = ['mousemove', 'mousedown', 'keydown', 'scroll', 'touchstart']
    activityEvents.forEach((evt) => window.addEventListener(evt, resetTimer, { passive: true }))

    // Start the timer initially
    resetTimer()

    return () => {
      if (autoHideTimerRef.current) clearTimeout(autoHideTimerRef.current)
      activityEvents.forEach((evt) => window.removeEventListener(evt, resetTimer))
    }
  }, [autoHideDelay, isMinimized])

  useEffect(() => {
    scrollToBottom()
  }, [messages, streamingContent, scrollToBottom])

  // Auto-save conversation when messages change (after assistant replies)
  useEffect(() => {
    if (messages.length < 2) return // need at least one exchange
    const lastMsg = messages[messages.length - 1]
    if (lastMsg.role !== 'assistant') return // only save after assistant replies

    const firstUserMsg = messages.find(m => m.role === 'user')
    const title = firstUserMsg?.content.slice(0, 80) || 'Untitled conversation'

    window.specterAPI?.saveConversation({
      id: conversationIdRef.current,
      title,
      messages: messages.map(m => ({
        id: m.id,
        role: m.role,
        content: m.content,
        timestamp: m.timestamp,
        tokenCount: m.tokenCount,
        cost: m.cost,
        model: m.model
      })),
      model: selectedModelRef.current || 'unknown', // use latest model from stream or settings
      createdAt: messages[0]?.timestamp || Date.now(),
      updatedAt: Date.now()
    })
  }, [messages])

  const autoSubmitRef = useRef<((question: string, heard: string, display?: string) => void) | null>(null)

  /**
   * Voice auto-answer: find a complete question in newly heard speech and answer it.
   * Pass an empty string when nothing more was said, so held speech is finalised.
   */
  const handleHeardSpeech = useCallback((text: string) => {
    if (!autoAnswerRef.current || manualAskRef.current) {
      speechCarryRef.current = ''
      return
    }
    const heard = `${speechCarryRef.current} ${text}`.trim()
    const { question, carry } = detectSpokenQuestion(speechCarryRef.current, text)
    speechCarryRef.current = carry
    if (!question) {
      if (!answerOnPauseRef.current) return
      if (text) {
        // A comment is only replied to once the speaker has really stopped.
        speechCarryRef.current = heard.slice(-2000)
      } else if (heard.split(/\s+/).length >= MIN_REPLY_WORDS) {
        const reply = {
          question: 'Give me a short reply to what was just said in [HEARD SEGMENT], although it is not a question. If it needs no reply, respond only with: "No reply needed."',
          heard,
          display: `🎙️ Heard: "${heard}"`
        }
        if (!isStreamingRef.current) autoSubmitRef.current?.(reply.question, reply.heard, reply.display)
        else pendingQuestionRef.current ??= reply // a waiting question matters more
      }
      return
    }

    const normalize = (q: string) => q.toLowerCase().replace(/\s+/g, ' ').trim()
    const current = normalize(question)
    const previous = normalize(lastAnsweredRef.current)
    if (previous && (current.includes(previous) || previous.includes(current))) return

    lastAnsweredRef.current = question
    setLastHeardQuestion(question)
    if (isStreamingRef.current) {
      pendingQuestionRef.current = { question, heard }
    } else {
      autoSubmitRef.current?.(question, heard)
    }
  }, [])

  /**
   * Send a complete audio Blob to the main process for Whisper transcription.
   * Each blob must be a self-contained valid media file (has proper headers).
   */
  const sendBlobForTranscription = useCallback(async (blob: Blob, speaker?: Speaker) => {
    // Skip very small blobs (< 1KB — likely silence/empty)
    if (blob.size < 1024) return

    try {
      const arrayBuffer = await blob.arrayBuffer()
      const text = await window.specterAPI?.sendAudioForTranscription(
        arrayBuffer,
        mimeTypeRef.current || 'audio/webm',
        speaker
      )
      if (text) {
        const limit = transcriptLimitRef.current > 0 ? transcriptLimitRef.current : 5000
        transcriptRef.current = addToTranscript(transcriptRef.current, text, speaker, limit)
        setTranscript(transcriptRef.current)
        if (speaker !== 'me') {
          questionSpeechRef.current = addToTranscript(questionSpeechRef.current, text, undefined, 600)
        }
        // Clear any previous audio error on success
        setAudioError(null)
      }

      if (speaker === 'me') return // the user's own words never trigger an answer

      try {
        handleHeardSpeech(text || '')
        // Recording stopped: no later chunk will finish a held sentence.
        if (!isRecordingRef.current && speechCarryRef.current) handleHeardSpeech('')
      } catch {
        // Auto-answer detection must never break transcription display
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Transcription failed'
      console.warn('[Specter] Transcription error:', msg)
      // Show ALL transcription errors to the user
      setAudioError(msg)
    }
  }, [handleHeardSpeech])

  /** The speaker has stopped: answer a held sentence even if it sounded unfinished. */
  const finishHeldSpeech = useCallback(async () => {
    const listener = questionListenerRef.current
    await listener?.settled()
    // Speaking again means the sentence is being continued after all.
    if (speechCarryRef.current && !listener?.heardSpeech) handleHeardSpeech('')
  }, [handleHeardSpeech])

  /** Forget everything heard so far. */
  const resetHeardSpeech = useCallback(() => {
    transcriptRef.current = ''
    questionSpeechRef.current = ''
    speechCarryRef.current = ''
    lastAnsweredRef.current = ''
    pendingQuestionRef.current = null
    setTranscript('')
    setLastHeardQuestion('')
  }, [])

  /** Stop listening. Speech that is not transcribed yet is still handed over. */
  const stopRecording = useCallback(() => {
    if (listenTimerRef.current) clearInterval(listenTimerRef.current)
    listenTimerRef.current = null

    const listener = questionListenerRef.current
    // Nothing new to transcribe, but an earlier sentence may still be held.
    if (listener && !listener.heardSpeech) void finishHeldSpeech()
    listener?.stop()
    myListenerRef.current?.stop()
    questionListenerRef.current = null
    myListenerRef.current = null

    setIsRecording(false)
  }, [finishHeldSpeech])

  /** Start listening to the source chosen in Settings. */
  const startRecording = useCallback(async () => {
    setAudioError(null)

    // A new recording session starts with a clean transcript — previous
    // sessions must never leak into new answers.
    resetHeardSpeech()
    window.specterAPI?.clearTranscript()
    window.specterAPI?.getSetting<number>('maxTranscriptLength').then((limit) => {
      if (typeof limit === 'number' && limit >= 100 && limit <= 100000) {
        transcriptLimitRef.current = Math.floor(limit)
      }
    }).catch(() => {})
    // Started by hotkey, the overlay never gets the focus that refreshes these.
    await loadInterview()

    // Check whisper config before starting — give immediate feedback
    try {
      const config = await window.specterAPI?.checkAudioConfig()
      if (config && !config.configured) {
        setAudioError(config.error || 'Audio transcription not configured. Add a Whisper API key in Settings.')
        return
      }
    } catch {
      // If the check fails, proceed anyway — transcription will fail with a clear error later
    }

    try {
      const listenTo = await window.specterAPI?.getSetting<UserSettings['listenTo']>('listenTo') || 'system'
      const { questions, me, notice } = await openConversation(listenTo)
      if (notice) setAudioError(notice)

      mimeTypeRef.current = getPreferredMimeType()
      questionListenerRef.current = new SpeechListener(
        questions,
        mimeTypeRef.current,
        (audio) => sendBlobForTranscription(audio, me ? 'interviewer' : undefined)
      )
      if (me) {
        myListenerRef.current = new SpeechListener(
          me,
          mimeTypeRef.current,
          (audio) => sendBlobForTranscription(audio, 'me'),
          MY_PAUSE_MS
        )
      }
      setIsRecording(true)

      // Transcribe as soon as the speaker pauses, rather than at fixed intervals.
      listenTimerRef.current = setInterval(() => {
        const listener = questionListenerRef.current
        if (!listener?.active) {
          setAudioError('Audio source disconnected. Recording stopped.')
          stopRecording()
          return
        }
        try {
          const now = performance.now()
          if (listener.tick(now) === 'quiet') void finishHeldSpeech()
          if (myListenerRef.current?.active) myListenerRef.current.tick(now)
        } catch (err) {
          console.error('[Specter] Failed to continue recording:', err)
          setAudioError('Recording error. Start recording again.')
          stopRecording()
        }
      }, LEVEL_INTERVAL_MS)
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to access microphone'
      console.error('[Specter] Audio access error:', msg)
      stopRecording()
      setAudioError(
        msg.includes('NotAllowed') || msg.includes('Permission')
          ? 'Microphone access denied. Allow microphone access in your system settings.'
          : `Microphone error: ${msg}`
      )
    }
  }, [loadInterview, resetHeardSpeech, sendBlobForTranscription, finishHeldSpeech, stopRecording])

  /**
   * Transcribe what has been said so far without waiting for a pause.
   * Otherwise a question asked a moment ago is missing from the transcript.
   */
  const flushRecording = useCallback(async () => {
    const listener = questionListenerRef.current
    const mine = myListenerRef.current
    // The other side is sent even if it seemed silent: the user says something was asked.
    await Promise.all([listener?.flush(true), mine?.flush(false)])
    await Promise.race([
      Promise.all([listener?.settled(), mine?.settled()]),
      new Promise((resolve) => setTimeout(resolve, FLUSH_TIMEOUT_MS))
    ])
  }, [])

  // Release the audio devices on unmount
  useEffect(() => {
    return () => {
      if (listenTimerRef.current) clearInterval(listenTimerRef.current)
      questionListenerRef.current?.stop()
      myListenerRef.current?.stop()
    }
  }, [])

  /**
   * Show a question in the chat and get everything ready for its answer.
   * The message carries the request's id, so main can tell which screenshot belongs to it.
   */
  const beginRequest = useCallback((content: string) => {
    const requestId = newRequestId()
    const history = recentHistory(messagesRef.current)
    activeRequestIdRef.current = requestId // stream events of older requests are ignored
    setMessages((prev) => [...prev, { id: requestId, role: 'user', content, timestamp: Date.now() }])
    setError(null)
    setIsStreaming(true)
    setStreamingContent('')
    return { requestId, history }
  }, [])

  /**
   * Manual ask with nothing typed while recording: answer what was just said.
   */
  const answerSpokenQuestion = useCallback(async () => {
    if (manualAskRef.current) return
    manualAskRef.current = true
    setIsCatchingUp(true)
    setError(null)
    try {
      await flushRecording()
      const recent = questionSpeechRef.current
      if (!recent.trim()) {
        setError('Nothing heard yet. Check what Specter listens to in Settings.')
        return
      }
      const question = extractLastQuestion(recent)
      if (question) {
        lastAnsweredRef.current = question
        setLastHeardQuestion(question)
        autoSubmitRef.current?.(question, recent)
      } else {
        autoSubmitRef.current?.(
          'Answer the most recent question or request in [HEARD SEGMENT].',
          recent,
          '🎙️ Answer what was just said'
        )
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not process the latest audio.')
    } finally {
      manualAskRef.current = false
      setIsCatchingUp(false)
    }
  }, [flushRecording])

  /**
   * Submit handler — uses refs for hotkey compatibility.
   * Sends conversation history so the AI has context of prior exchanges.
   */
  const doSubmit = useCallback((withScreen = false) => {
    const q = queryRef.current.trim()
    const useScreen = withScreen || includeScreenRef.current
    if (!q && !useScreen && !isRecordingRef.current) return
    if (isStreamingRef.current) return

    // Nothing typed while listening means "answer what was just asked" — unless
    // the user explicitly asked about the screen (hotkey or attached screenshot).
    if (!q && isRecordingRef.current && !withScreen && !attachedScreenshotRef.current) {
      void answerSpokenQuestion()
      return
    }

    const { requestId, history } = beginRequest(q || ANALYZE_SCREEN_LABEL)
    setQuery('')

    // Send the exact screenshot the user attached (main must not silently recapture a different frame).
    const screenshot = attachedScreenshotRef.current ?? undefined
    window.specterAPI?.queryAI(
      q || ANALYZE_SCREEN_PROMPT,
      useScreen,
      isRecordingRef.current,
      history,
      { requestId, screenshot }
    )

    // Clear attached screenshot after sending
    attachedScreenshotRef.current = null
    setAttachedScreenshot(null)
  }, [beginRequest, answerSpokenQuestion])

  /**
   * One-click "Analyze Screen" — captures screen + sends to AI automatically.
   * No text input needed. Just click and get AI analysis of what's on screen.
   */
  const analyzeScreen = useCallback(() => {
    if (isStreamingRef.current) return
    if (isCapturing) return

    setIsCapturing(true)

    const q = queryRef.current.trim()
    const { requestId, history } = beginRequest(q || ANALYZE_SCREEN_LABEL)
    setQuery('')
    window.specterAPI?.queryAI(
      q || ANALYZE_SCREEN_PROMPT,
      true, // always include screen
      isRecordingRef.current,
      history,
      { requestId }
    )

    setIsCapturing(false)
    attachedScreenshotRef.current = null
    setAttachedScreenshot(null)
  }, [isCapturing, beginRequest])

  /**
   * Submit meeting transcript to AI — called by MeetingRecorder after transcription.
   * Auto-includes screen context so AI can see what's on screen alongside the transcript.
   */
  const submitMeetingTranscript = useCallback((meetingTranscript: string) => {
    if (isStreamingRef.current) return
    if (!meetingTranscript.trim()) return

    const { requestId, history } = beginRequest(`[Meeting Audio Transcript]\n${meetingTranscript}`)

    // Send the question itself; the transcript travels separately as context.
    const question = extractLastQuestion(meetingTranscript)
    window.specterAPI?.queryAI(
      question || 'Answer the question in [HEARD SEGMENT]. If it contains none, answer the question on screen. If there is no question in either, respond only with: "No question detected."',
      true, // include screen — so AI sees what the interviewer is showing
      false, // audio transcript is already sent as the heard segment
      history,
      { requestId, questionSource: 'voice', heardSegment: meetingTranscript }
    )
  }, [beginRequest])

  /**
   * Voice auto-answer — called automatically when a question is heard while recording.
   * Grounded in JD + CV via main-process interview profile (see ipc-handlers).
   * The screen is sent only when the Screen toggle is on: unrelated windows pull
   * the answer away from the spoken question, and capture + OCR delays it.
   */
  const submitLiveQuestion = useCallback((question: string, heard: string, display?: string) => {
    if (isStreamingRef.current) return
    if (!question.trim()) return

    const { requestId, history } = beginRequest(display || `🎙️ Heard: "${question}"`)

    // Rules for answering live in the prompt builder; only the question goes here.
    window.specterAPI?.queryAI(
      question,
      includeScreenRef.current,
      true, // include rolling transcript for extra conversational context
      history,
      { requestId, questionSource: 'voice', heardSegment: heard }
    )
  }, [beginRequest])

  /** One-click request about the conversation so far. */
  const askAboutConversation = useCallback((label: string, prompt: string) => {
    if (isStreamingRef.current) return
    if (!transcriptRef.current.trim()) {
      setError('Nothing heard yet. Check what Specter listens to in Settings.')
      return
    }
    const { requestId, history } = beginRequest(label)
    window.specterAPI?.queryAI(prompt, false, true, history, { requestId })
  }, [beginRequest])

  // Keep auto-submit ref in sync so the transcription callback always calls the latest version
  useEffect(() => {
    autoSubmitRef.current = submitLiveQuestion
  }, [submitLiveQuestion])

  // Answer a question that was heard while the previous answer was streaming
  useEffect(() => {
    if (isStreaming || !pendingQuestionRef.current) return
    const { question, heard, display } = pendingQuestionRef.current
    pendingQuestionRef.current = null
    submitLiveQuestion(question, heard, display)
  }, [isStreaming, submitLiveQuestion])

  /**
   * Attach a screenshot to the next message (preview it first).
   */
  const attachScreenshot = useCallback(async () => {
    if (isCapturing) return
    setIsCapturing(true)
    try {
      const result = await window.specterAPI?.captureScreenPreview()
      if (result?.screenshot) {
        setAttachedScreenshot(result.screenshot)
        setIncludeScreen(true) // auto-enable screen context
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Screenshot failed'
      setError(`Screenshot failed: ${msg}`)
    } finally {
      setIsCapturing(false)
    }
  }, [isCapturing])

  const toggleRecording = useCallback(() => {
    if (isRecordingRef.current) {
      stopRecording()
    } else {
      startRecording()
    }
  }, [startRecording, stopRecording])

  const cancelStream = useCallback(() => {
    window.specterAPI?.cancelAI()
    pendingQuestionRef.current = null
    setIsStreaming(false)
    setStreamingContent('')
  }, [])

  const clearChat = useCallback(() => {
    setMessages([])
    setStreamingContent('')
    setError(null)
    setAudioError(null)
    resetHeardSpeech()
    // Drop the rolling transcript too — a new chat must not inherit old speech.
    window.specterAPI?.clearTranscript()
    conversationIdRef.current = `conv-${Date.now()}`
  }, [resetHeardSpeech])

  /**
   * Open the history drawer and load conversations from storage.
   */
  const openHistory = useCallback(async () => {
    setShowHistory(true)
    setHistoryLoading(true)
    try {
      const saved = await window.specterAPI?.listConversations()
      // Sort by most recent first
      const sorted = (saved || [])
        .sort((a: { updatedAt: number }, b: { updatedAt: number }) => b.updatedAt - a.updatedAt) as Conversation[]
      setHistoryList(sorted)
    } catch (err) {
      console.error('[Specter] Failed to load conversations:', err)
      setHistoryList([])
    } finally {
      setHistoryLoading(false)
    }
  }, [])

  /**
   * Load a conversation from history into the current chat.
   */
  const loadConversation = useCallback((conv: Conversation) => {
    // Set the current conversation to the selected one
    conversationIdRef.current = conv.id
    setMessages(conv.messages.map(m => ({
      id: m.id,
      role: m.role as 'user' | 'assistant',
      content: m.content,
      timestamp: m.timestamp,
      tokenCount: m.tokenCount,
      cost: m.cost,
      model: m.model
    })))
    if (conv.model) setSelectedModel(conv.model)
    setStreamingContent('')
    setError(null)
    setAudioError(null)
    setShowHistory(false)
  }, [])

  /**
   * Delete a conversation from history.
   */
  const deleteFromHistory = useCallback((id: string, e: React.MouseEvent) => {
    e.stopPropagation()
    window.specterAPI?.deleteConversation(id)
    setHistoryList(prev => prev.filter(c => c.id !== id))
  }, [])

  /**
   * Format a timestamp for display in the history list.
   */
  const formatHistoryDate = useCallback((ts: number): string => {
    const d = new Date(ts)
    const now = new Date()
    const diff = now.getTime() - d.getTime()
    const hours = Math.floor(diff / (1000 * 60 * 60))
    const days = Math.floor(hours / 24)

    if (hours < 1) return 'Just now'
    if (hours < 24) return `${hours}h ago`
    if (days < 7) return `${days}d ago`
    return d.toLocaleDateString()
  }, [])

  // Set up IPC listeners — stable callbacks via refs, no stale closures
  useEffect(() => {
    const api = window.specterAPI
    if (!api) return

    const unsubChunk = api.onStreamChunk((data) => {
      // Ignore chunks from a previous/cancelled request.
      if (data.requestId !== activeRequestIdRef.current) return
      setStreamingContent((prev) => prev + data.chunk)
    })

    const unsubDone = api.onStreamDone((data: StreamDoneData) => {
      // Ignore completion of a previous/cancelled request.
      if (data.requestId !== activeRequestIdRef.current) return
      // Update selectedModel from the response if available
      if (data.model) setSelectedModel(data.model)
      setStreamingContent((prev) => {
        if (prev) {
          setMessages((msgs) => [
            ...msgs,
            {
              id: `assistant-${Date.now()}`,
              role: 'assistant',
              content: prev,
              timestamp: Date.now(),
              tokenCount: data.totalTokens,
              cost: data.totalCost,
              model: data.model
            }
          ])
        }
        return ''
      })
      setIsStreaming(false)
    })

    const unsubError = api.onStreamError((data) => {
      // Ignore errors from a previous/cancelled request.
      if (data.requestId !== activeRequestIdRef.current) return
      const errMsg = data.error
      // Parse and show user-friendly error messages
      let displayError = errMsg
      if (data.readable) {
        displayError = errMsg
      } else if (errMsg.includes('No OpenAI API key configured')) {
        displayError = 'No OpenAI API key configured. Add your OpenAI API key in Settings.'
      } else if (errMsg.includes('Incorrect API key') || errMsg.includes('invalid_api_key')) {
        displayError = 'Invalid API key. Check the selected AI backend and API key in Settings.'
      } else if (errMsg.toLowerCase().includes('quota') || errMsg.toLowerCase().includes('billing')) {
        displayError = 'API credits or billing issue. Check credits for the selected AI backend.'
      } else if (errMsg.includes('401') || errMsg.includes('Unauthorized') || errMsg.includes('invalid_api_key')) {
        displayError = 'Invalid API key. Check the selected AI backend and API key in Settings.'
      } else if (errMsg.includes('402') || errMsg.includes('Payment') || errMsg.includes('insufficient')) {
        displayError = 'Insufficient credits. Add credits for the selected AI backend.'
      } else if (errMsg.includes('404') || errMsg.includes('not found') || errMsg.includes('does not exist')) {
        displayError = 'Model not found. The selected model may be unavailable. Try a different model in Settings.'
      } else if (errMsg.includes('429') || errMsg.includes('rate limit') || errMsg.includes('Rate limit')) {
        displayError = 'Rate limited. Too many requests — wait a moment and try again.'
      } else if (errMsg.includes('500') || errMsg.includes('502') || errMsg.includes('503')) {
        displayError = 'AI service temporarily unavailable. Try again in a few seconds.'
      } else if (errMsg.includes('ENOTFOUND') || errMsg.includes('ECONNREFUSED') || errMsg.includes('network') || errMsg.includes('fetch')) {
        displayError = 'Network error. Check your internet connection.'
      } else if (errMsg.includes('timeout') || errMsg.includes('Timeout')) {
        displayError = 'Request timed out. The AI took too long to respond — try again.'
      }
      setError(displayError)
      setIsStreaming(false)
      setStreamingContent('')
    })

    // Hotkey handlers use refs so they always see current state
    const unsubHotkeyAsk = api.onHotkeyAskAI(() => {
      doSubmit()
    })

    const unsubHotkeyScreenshot = api.onHotkeyScreenshot(() => {
      doSubmit(true)
    })

    const unsubHotkeyAudio = api.onHotkeyToggleAudio(() => {
      toggleRecording()
    })

    const unsubAutoCapture = api.onAutoCaptureUpdate((data) => {
      autoCaptureTextRef.current = data.text
    })

    const unsubCaptureError = api.onScreenCaptureError?.((errMsg) => {
      setError(`Screenshot failed: ${errMsg}`)
    })

    return () => {
      unsubChunk()
      unsubDone()
      unsubError()
      unsubHotkeyAsk()
      unsubHotkeyScreenshot()
      unsubHotkeyAudio()
      unsubAutoCapture()
      unsubCaptureError?.()
    }
  }, [doSubmit, toggleRecording])

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      doSubmit()
    }
  }

  if (isMinimized) {
    return (
      <div className="fixed bottom-4 right-4 z-50 flex items-center gap-2">
        <button
          onClick={() => setIsMinimized(false)}
          className="specter-pill group flex items-center gap-2 px-4 py-2 rounded-full
                     bg-specter-dark/90 border border-violet-500/30
                     hover:border-violet-500/60 transition-all duration-300"
        >
          <div className="w-2 h-2 rounded-full bg-violet-500 animate-pulse" />
          <span className="text-white/80 text-sm font-medium">Specter</span>
          <Maximize2 className="w-3 h-3 text-white/50 group-hover:text-white/80 transition-colors" />
        </button>
        <button
          onClick={() => window.specterAPI?.quit()}
          className="p-2 rounded-full bg-specter-dark/90 border border-white/10
                     hover:border-red-500/40 hover:bg-red-500/10 transition-all duration-300"
          title="Quit Specter"
        >
          <Power className="w-3.5 h-3.5 text-white/40 hover:text-red-400" />
        </button>
      </div>
    )
  }

  return (
    <div
      ref={containerRef}
      className="h-screen w-full flex flex-col rounded-2xl overflow-hidden"
      style={{
        WebkitAppRegion: 'no-drag',
        background: 'var(--specter-surface)',
        borderColor: 'var(--specter-border)',
        borderWidth: '1px',
        borderStyle: 'solid'
      } as React.CSSProperties}
    >
      <UpdateToast recording={isRecording || meetingActive} />

      {/* Title bar — draggable */}
      <div
        className="flex items-center justify-between px-4 py-2 cursor-move select-none"
        style={{ WebkitAppRegion: 'drag', borderBottom: '1px solid var(--specter-border)' } as React.CSSProperties}
      >
        <div className="flex items-center gap-2">
          <GripVertical className="w-3.5 h-3.5 text-white/30" />
          <div className="w-2 h-2 rounded-full bg-violet-500 animate-pulse" />
          <span className="text-white/60 text-xs font-medium tracking-wider uppercase">
            Specter AI
          </span>
        </div>
        <div className="flex items-center gap-1" style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
          <button
            onClick={openHistory}
            className="p-1.5 rounded-lg hover:bg-white/10 transition-colors"
            title="Conversation history"
          >
            <Clock className="w-3.5 h-3.5 text-white/40 hover:text-white/70" />
          </button>
          {messages.length > 0 && (
            <button
              onClick={clearChat}
              className="p-1.5 rounded-lg hover:bg-white/10 transition-colors"
              title="New conversation"
            >
              <Trash2 className="w-3.5 h-3.5 text-white/40 hover:text-white/70" />
            </button>
          )}
          <button
            onClick={() => window.specterAPI?.openDashboard()}
            className="p-1.5 rounded-lg hover:bg-white/10 transition-colors"
            title="Settings"
          >
            <Settings className="w-3.5 h-3.5 text-white/40 hover:text-white/70" />
          </button>
          <button
            onClick={() => setIsMinimized(true)}
            className="p-1.5 rounded-lg hover:bg-white/10 transition-colors"
            title="Minimize to pill"
          >
            <Minimize2 className="w-3.5 h-3.5 text-white/40 hover:text-white/70" />
          </button>
          <button
            onClick={() => window.specterAPI?.quit()}
            className="p-1.5 rounded-lg hover:bg-red-500/20 transition-colors"
            title="Quit Specter"
          >
            <Power className="w-3.5 h-3.5 text-white/40 hover:text-red-400" />
          </button>
        </div>
      </div>

      {/* Interview / auto-answer status bar */}
      {(interviewMode || autoAnswer || isRecording) && !showHistory && (
        <div className="flex items-center gap-2 px-4 py-1.5 border-b border-white/5 bg-white/[0.015]">
          {interviewMode && (
            <span className="flex items-center gap-1 text-[10px] font-medium text-violet-300 bg-violet-500/10 border border-violet-500/20 rounded-full px-2 py-0.5">
              <Zap className="w-2.5 h-2.5" />
              Interview{interviewLabel ? `: ${interviewLabel.slice(0, 40)}` : ''}
            </span>
          )}
          {isRecording && autoAnswer ? (
            <span className="flex items-center gap-1 text-[10px] text-emerald-300">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
              Listening for questions…
            </span>
          ) : isRecording ? (
            <span className="flex items-center gap-1 text-[10px] text-white/30">
              <span className="w-1.5 h-1.5 rounded-full bg-red-400 animate-pulse" />
              Recording — auto-answer off
            </span>
          ) : autoAnswer ? (
            <span className="text-[10px] text-white/30">Auto-answer on — start recording to listen</span>
          ) : null}
          {lastHeardQuestion && (
            <span className="text-[10px] text-white/20 truncate flex-1 text-right" title={lastHeardQuestion}>
              Last heard: {lastHeardQuestion.slice(0, 60)}
            </span>
          )}
          <button
            onClick={() => {
              const next = !autoAnswer
              setAutoAnswer(next)
              window.specterAPI?.setSetting('autoAnswer', next).catch(() => {})
            }}
            className="text-[10px] text-white/30 hover:text-white/60 underline underline-offset-2 shrink-0"
            title="Toggle voice auto-answer"
          >
            {autoAnswer ? 'Mute auto' : 'Auto'}
          </button>
        </div>
      )}

      {/* History drawer — slides over the messages area */}
      {showHistory && (
        <div className="flex-1 overflow-y-auto flex flex-col" style={{ background: 'var(--specter-surface)' }}>
          {/* History header */}
          <div className="flex items-center gap-2 px-4 py-2.5" style={{ borderBottom: '1px solid var(--specter-border)' }}>
            <button
              onClick={() => setShowHistory(false)}
              className="p-1 rounded-lg hover:bg-white/10 transition-colors"
              title="Back"
            >
              <ChevronLeft className="w-4 h-4 text-white/50" />
            </button>
            <span className="text-white/70 text-xs font-medium tracking-wider uppercase flex-1">
              History
            </span>
            <span className="text-white/20 text-[10px]">
              {historyList.length} conversations
            </span>
          </div>

          {/* History list */}
          <div className="flex-1 overflow-y-auto px-3 py-2 space-y-1 scrollbar-thin scrollbar-thumb-white/10">
            {historyLoading ? (
              <div className="flex items-center justify-center py-8">
                <div className="flex gap-1">
                  <div className="w-1.5 h-1.5 rounded-full bg-violet-400 animate-bounce" style={{ animationDelay: '0ms' }} />
                  <div className="w-1.5 h-1.5 rounded-full bg-violet-400 animate-bounce" style={{ animationDelay: '150ms' }} />
                  <div className="w-1.5 h-1.5 rounded-full bg-violet-400 animate-bounce" style={{ animationDelay: '300ms' }} />
                </div>
              </div>
            ) : historyList.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-8 text-center">
                <MessageSquare className="w-8 h-8 text-white/10 mb-2" />
                <p className="text-white/30 text-xs">No conversations yet</p>
              </div>
            ) : (
              historyList.map((conv) => {
                const lastMsg = conv.messages[conv.messages.length - 1]
                const msgCount = conv.messages.length
                const isCurrentConv = conv.id === conversationIdRef.current
                return (
                  <button
                    key={conv.id}
                    onClick={() => loadConversation(conv)}
                    className={`w-full text-left px-3 py-2.5 rounded-xl transition-all group
                      ${isCurrentConv
                        ? 'bg-violet-500/15 border border-violet-500/25'
                        : 'bg-white/[0.02] border border-transparent hover:bg-white/5 hover:border-white/10'
                      }`}
                  >
                    <div className="flex items-start gap-2">
                      <MessageSquare className={`w-3.5 h-3.5 mt-0.5 shrink-0 ${
                        isCurrentConv ? 'text-violet-400' : 'text-white/15 group-hover:text-white/30'
                      }`} />
                      <div className="flex-1 min-w-0">
                        <h4 className={`text-xs font-medium truncate ${
                          isCurrentConv ? 'text-violet-300' : 'text-white/60 group-hover:text-white/80'
                        }`}>
                          {conv.title}
                        </h4>
                        {lastMsg && (
                          <p className="text-[10px] text-white/20 mt-0.5 truncate">
                            {lastMsg.content.slice(0, 80)}
                          </p>
                        )}
                        <div className="flex items-center gap-2 mt-1 text-[10px] text-white/15">
                          <span>{formatHistoryDate(conv.updatedAt)}</span>
                          <span>&middot;</span>
                          <span>{msgCount} msgs</span>
                          {conv.model && (
                            <>
                              <span>&middot;</span>
                              <span className="font-mono truncate">{conv.model.split('/').pop()}</span>
                            </>
                          )}
                        </div>
                      </div>
                      <button
                        onClick={(e) => deleteFromHistory(conv.id, e)}
                        className="p-1 rounded-lg opacity-0 group-hover:opacity-100
                                   hover:bg-red-500/10 text-white/20 hover:text-red-400 transition-all shrink-0"
                        title="Delete"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  </button>
                )
              })
            )}
          </div>

          {/* New conversation button */}
          <div className="px-3 pb-3 pt-1" style={{ borderTop: '1px solid var(--specter-border)' }}>
            <button
              onClick={() => { clearChat(); setShowHistory(false) }}
              className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-xl
                         bg-violet-500/10 text-violet-400 border border-violet-500/20
                         hover:bg-violet-500/20 hover:border-violet-500/30
                         transition-all text-xs font-medium"
            >
              <Trash2 className="w-3 h-3" />
              New Conversation
            </button>
          </div>
        </div>
      )}

      {/* Messages area */}
      <div className={`flex-1 overflow-y-auto px-4 py-3 space-y-3 scrollbar-thin scrollbar-thumb-white/10 ${showHistory ? 'hidden' : ''}`}>
        {messages.length === 0 && !isStreaming && (
          <div className="flex flex-col items-center justify-center h-full text-center px-6">
            <div className="w-12 h-12 rounded-2xl bg-violet-500/20 flex items-center justify-center mb-4">
              <div className="w-5 h-5 rounded-full bg-violet-500/60 animate-pulse" />
            </div>
            <h3 className="text-white/70 text-sm font-medium mb-3">Ready to assist</h3>

            {/* Analyze Screen — primary action button */}
            <button
              onClick={analyzeScreen}
              disabled={isStreaming || isCapturing}
              className="flex items-center gap-2 px-5 py-2.5 rounded-xl
                         bg-violet-500/20 text-violet-300 border border-violet-500/30
                         hover:bg-violet-500/30 hover:border-violet-500/50
                         disabled:opacity-40 disabled:cursor-not-allowed
                         transition-all duration-200 mb-2 text-sm font-medium"
            >
              <ScanSearch className="w-4 h-4" />
              {isCapturing ? 'Capturing...' : 'Analyze Screen'}
            </button>

            {/* Record Meeting — same audio source as the live mic button */}
            <MeetingRecorder
              onTranscriptReady={submitMeetingTranscript}
              disabled={isStreaming}
              onRecordingChange={setMeetingActive}
            />

            <p className="text-white/30 text-xs leading-relaxed">
              Click above to analyze your screen, or type a question below.
              <br />
              <kbd className="px-1.5 py-0.5 rounded bg-white/10 text-white/50 text-[10px] font-mono">
                Ctrl+Shift+Enter
              </kbd>{' '}
              for screen + AI &nbsp;
              <kbd className="px-1.5 py-0.5 rounded bg-white/10 text-white/50 text-[10px] font-mono">
                Ctrl+Enter
              </kbd>{' '}
              to send
            </p>
          </div>
        )}

        {messages.map((msg) => (
          <ResponseCard key={msg.id} message={msg} />
        ))}

        {isStreaming && streamingContent && (
          <ResponseCard
            message={{
              id: 'streaming',
              role: 'assistant',
              content: streamingContent,
              timestamp: Date.now()
            }}
            isStreaming
          />
        )}

        {/* Loading indicator when streaming starts but no content yet */}
        {isStreaming && !streamingContent && (
          <div className="flex items-center gap-2 px-3 py-2">
            <div className="flex gap-1">
              <div className="w-1.5 h-1.5 rounded-full bg-violet-400 animate-bounce" style={{ animationDelay: '0ms' }} />
              <div className="w-1.5 h-1.5 rounded-full bg-violet-400 animate-bounce" style={{ animationDelay: '150ms' }} />
              <div className="w-1.5 h-1.5 rounded-full bg-violet-400 animate-bounce" style={{ animationDelay: '300ms' }} />
            </div>
            <span className="text-white/30 text-xs">
              {includeScreen || isCapturing ? 'Capturing screen & thinking...' : 'Thinking...'}
            </span>
          </div>
        )}

        {error && (
          <div className="px-3 py-2.5 rounded-xl bg-red-500/10 border border-red-500/20">
            <p className="text-red-400 text-xs font-medium mb-1">Error</p>
            <p className="text-red-400/80 text-xs">{error}</p>
            <button
              onClick={() => setError(null)}
              className="mt-1.5 text-[10px] text-red-400/50 hover:text-red-400/80 transition-colors"
            >
              Dismiss
            </button>
          </div>
        )}

        {audioError && (
          <div className="px-3 py-2 rounded-xl bg-amber-500/10 border border-amber-500/20">
            <p className="text-amber-400 text-xs">{audioError}</p>
            <button
              onClick={() => setAudioError(null)}
              className="mt-1 text-[10px] text-amber-400/50 hover:text-amber-400/80 transition-colors"
            >
              Dismiss
            </button>
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {/* Transcript bar */}
      {isRecording && !showHistory && <TranscriptBar transcript={transcript} isRecording={isRecording} />}

      {/* Attached screenshot preview — shows the exact frame that will be sent */}
      {attachedScreenshot && !showHistory && (
        <div className="px-3 py-1.5 border-t border-white/5">
          <div className="flex items-center gap-2 bg-violet-500/10 rounded-lg px-2.5 py-1.5 border border-violet-500/20">
            <img
              src={`data:image/jpeg;base64,${attachedScreenshot}`}
              alt="Attached screenshot preview"
              className="h-10 w-auto rounded border border-violet-500/30 object-cover shrink-0"
            />
            <span className="text-violet-300 text-[11px] flex-1 truncate">Screenshot attached</span>
            <button
              onClick={() => { attachedScreenshotRef.current = null; setAttachedScreenshot(null); setIncludeScreen(false) }}
              className="p-0.5 rounded hover:bg-white/10 transition-colors"
              title="Remove screenshot"
            >
              <X className="w-3 h-3 text-violet-400/60" />
            </button>
          </div>
        </div>
      )}

      {/* Input area */}
      {!showHistory && (
      <div className="px-3 pb-3 pt-1">
        {/* Quick actions row — visible when there are messages or a conversation to work with */}
        {(messages.length > 0 || isRecording) && !isStreaming && (
          <div className="flex flex-wrap items-center gap-1.5 mb-1.5">
            <button
              onClick={analyzeScreen}
              disabled={isStreaming || isCapturing}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px]
                         bg-violet-500/10 text-violet-400 border border-violet-500/20
                         hover:bg-violet-500/20 hover:border-violet-500/30
                         disabled:opacity-40 disabled:cursor-not-allowed
                         transition-all duration-200 font-medium"
            >
              <ScanSearch className="w-3 h-3" />
              Analyze Screen
            </button>
            <MeetingRecorder
              onTranscriptReady={submitMeetingTranscript}
              disabled={isStreaming}
              compact
              onRecordingChange={setMeetingActive}
            />
            {isRecording && CONVERSATION_ACTIONS.map(({ label, prompt }) => (
              <button
                key={label}
                onClick={() => askAboutConversation(label, prompt)}
                className="px-2.5 py-1 rounded-lg text-[11px] bg-violet-500/10 text-violet-400 border border-violet-500/20
                           hover:bg-violet-500/20 hover:border-violet-500/30 transition-all duration-200 font-medium"
              >
                {label}
              </button>
            ))}
          </div>
        )}

        <div className="flex items-end gap-2 bg-white/5 rounded-xl border border-white/10 px-3 py-2
                        focus-within:border-violet-500/40 transition-colors">
          {/* Context toggles */}
          <div className="flex items-center gap-1 pb-0.5">
            <button
              onClick={attachScreenshot}
              disabled={isCapturing}
              className={`p-1.5 rounded-lg transition-colors ${
                attachedScreenshot || includeScreen
                  ? 'bg-violet-500/20 text-violet-400'
                  : 'text-white/30 hover:text-white/50 hover:bg-white/5'
              }`}
              title={attachedScreenshot ? 'Screenshot attached (click to capture new)' : 'Attach screenshot'}
            >
              <Paperclip className="w-4 h-4" />
            </button>
            <button
              onClick={() => setIncludeScreen(!includeScreen)}
              className={`p-1.5 rounded-lg transition-colors ${
                includeScreen
                  ? 'bg-violet-500/20 text-violet-400'
                  : 'text-white/30 hover:text-white/50 hover:bg-white/5'
              }`}
              title={includeScreen ? 'Screen context ON (live capture on send)' : 'Include screen context'}
            >
              <Monitor className="w-4 h-4" />
            </button>
            <button
              onClick={toggleRecording}
              className={`p-1.5 rounded-lg transition-colors ${
                isRecording
                  ? 'bg-red-500/20 text-red-400 animate-pulse'
                  : 'text-white/30 hover:text-white/50 hover:bg-white/5'
              }`}
              title={isRecording ? 'Stop recording' : 'Start recording'}
            >
              {isRecording ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
            </button>
          </div>

          {/* Text input */}
          <textarea
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={
              isCatchingUp ? 'Transcribing the question...'
                : isRecording ? 'Type, or press Send to answer what was just said'
                  : includeScreen ? 'Ask about your screen...' : 'Ask Specter anything...'
            }
            rows={1}
            className="flex-1 bg-transparent text-white/90 text-sm placeholder-white/20
                       resize-none outline-none min-h-[28px] max-h-[120px] py-1
                       scrollbar-thin scrollbar-thumb-white/10"
            style={{ height: 'auto', overflow: 'hidden' }}
            onInput={(e) => {
              const target = e.target as HTMLTextAreaElement
              target.style.height = 'auto'
              target.style.height = Math.min(target.scrollHeight, 120) + 'px'
            }}
          />

          {/* Submit / Cancel */}
          {isStreaming ? (
            <button
              onClick={cancelStream}
              className="p-2 rounded-xl bg-red-500/20 text-red-400 hover:bg-red-500/30
                         transition-colors shrink-0"
              title="Cancel"
            >
              <X className="w-4 h-4" />
            </button>
          ) : (
            <button
              onClick={() => doSubmit()}
              disabled={isCatchingUp || (!query.trim() && !includeScreen && !attachedScreenshot && !isRecording)}
              className="p-2 rounded-xl bg-violet-500/20 text-violet-400 hover:bg-violet-500/30
                         disabled:opacity-30 disabled:cursor-not-allowed transition-colors shrink-0"
              title="Send (Enter)"
            >
              <Send className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>
      )}
    </div>
  )
}
