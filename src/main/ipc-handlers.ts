// IPC handlers — bridge between main and renderer processes
import { ipcMain, BrowserWindow, app, shell } from 'electron'
import { IPC_CHANNELS } from '../shared/ipc-channels'
import { getSetting, setSetting, getAllSettings, getConversations, saveConversation, deleteConversation, clearConversations, isValidSetting } from '../services/store'
import { streamCompletion, cancelStream, fetchAvailableModels, estimateCost, getCachedModels } from '../services/openrouter'
import { streamOpenAICompletion, cancelOpenAIStream } from '../services/openai-api'
import { ROUTING_PROMPT, streamRouted, type RouteCallbacks } from '../services/model-router'
import { toPrompt } from '../services/subscriptions'
import { buildDocuments, buildSystemPrompt, buildUserMessage, estimateTokens } from '../services/context-builder'
import { buildMessages, usageCost, type HistoryMessage, type ModelPrice, type PromptMessage, type Usage } from '../services/prompt-messages'
import { cancelSubscriptionAnswers, getSubscription, planModels, warmUpSubscription } from './subscriptions'
import { captureScreenText, captureScreenOnly, ocrInWorker } from './screen-capture'
import { transcribeAudio, getTranscript, checkWhisperConfig, clearTranscript } from './audio-capture'
import { createDashboardWindow } from './dashboard-window'
import { setOverlayOpacity } from './overlay-window'
import { reRegisterHotkeys } from './hotkey-manager'
import { APP_VERSION, DEFAULT_MODELS, DEFAULT_SETTINGS, INTERVIEW_LIMITS, MODEL_SETTINGS } from '../shared/constants'
import { isSubscription, pickModel, SUBSCRIPTIONS, type AiProvider, type SubscriptionModel } from '../shared/subscriptions'
import type { Playbook, Conversation } from '../shared/types'

// --- Auto-capture timer ---
let autoCaptureTimer: ReturnType<typeof setInterval> | null = null
let lastAutoScreenText = ''
let lastAutoScreenTextAt = 0
let lastSentAutoScreenText = ''
let autoCaptureOverlay: BrowserWindow | null = null

// Auto-captured text is only a fallback for queries when fresh (< 2 min old).
const AUTO_CAPTURE_FRESH_MS = 120_000

function stopAutoCapture(): void {
  if (autoCaptureTimer) {
    clearInterval(autoCaptureTimer)
    autoCaptureTimer = null
  }
  lastAutoScreenText = ''
  lastAutoScreenTextAt = 0
  lastSentAutoScreenText = ''
}

function startAutoCapture(intervalSec: number): void {
  stopAutoCapture()

  // Clamp to reasonable range: 5-300 seconds
  const clampedInterval = Math.max(5, Math.min(300, intervalSec))

  autoCaptureTimer = setInterval(async () => {
    if (!autoCaptureOverlay || autoCaptureOverlay.isDestroyed()) {
      stopAutoCapture()
      return
    }
    try {
      const capture = await captureScreenText()
      // Track freshness on every successful capture (not just changed text),
      // so a static screen still counts as fresh fallback context.
      if (capture.text) {
        lastAutoScreenText = capture.text
        lastAutoScreenTextAt = Date.now()
      }
      // Only send if text changed meaningfully (avoid spamming identical context)
      if (capture.text && capture.text !== lastSentAutoScreenText) {
        lastSentAutoScreenText = capture.text
        if (!autoCaptureOverlay.isDestroyed()) {
          autoCaptureOverlay.webContents.send(IPC_CHANNELS.AUTO_CAPTURE_UPDATE, {
            text: capture.text,
            timestamp: Date.now()
          })
        }
      }
    } catch (err: unknown) {
      console.warn('[Specter] Auto-capture failed:', err)
    }
  }, clampedInterval * 1000)
}

function syncAutoCapture(): void {
  const enabled = getSetting<boolean>('autoCapture')
  const interval = getSetting<number>('autoCaptureInterval') || DEFAULT_SETTINGS.autoCaptureInterval
  if (enabled) {
    startAutoCapture(interval)
  } else {
    stopAutoCapture()
  }
}

// --- Rate limiter ---
// Simple sliding-window rate limiter to prevent IPC abuse

interface RateLimitEntry {
  timestamps: number[]
  maxCalls: number
  windowMs: number
}

const rateLimiters: Record<string, RateLimitEntry> = {
  [IPC_CHANNELS.AI_QUERY]: { timestamps: [], maxCalls: 2, windowMs: 2000 },        // max 2 per 2s
  [IPC_CHANNELS.AUDIO_TRANSCRIBE]: { timestamps: [], maxCalls: 8, windowMs: 3000 }  // two speakers, cut at every pause, plus a manual ask
}

function checkRateLimit(channel: string): boolean {
  const limiter = rateLimiters[channel]
  if (!limiter) return true

  const now = Date.now()
  // Prune old entries
  limiter.timestamps = limiter.timestamps.filter(t => now - t < limiter.windowMs)

  if (limiter.timestamps.length >= limiter.maxCalls) {
    console.warn(`[Specter] Rate limit exceeded for ${channel}`)
    return false
  }

  limiter.timestamps.push(now)
  return true
}

// --- Input validation helpers ---

const CONVERSATION_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/

const OPENAI_MODEL_PRICING: Record<string, ModelPrice> = {
  'gpt-6.2-sol': { prompt: '0.000002', completion: '0.00001', cached: '0.0000001', cacheWrite: '0.0000025' },
  'gpt-5.5': { prompt: '0.000005', completion: '0.00003', cached: '0.0000005' },
  'gpt-5.5-pro': { prompt: '0.00003', completion: '0.00018' },
  'gpt-5.4': { prompt: '0.0000025', completion: '0.000015', cached: '0.00000025' },
  'gpt-5.4-mini': { prompt: '0.00000075', completion: '0.0000045', cached: '0.000000075' },
  'gpt-5.4-nano': { prompt: '0.0000002', completion: '0.00000125', cached: '0.00000002' },
  'chat-latest': { prompt: '0.000005', completion: '0.00003' }
}

function isValidQuery(query: unknown): query is string {
  return typeof query === 'string' && query.length > 0 && query.length <= 50000
}

function isValidConversationId(id: unknown): id is string {
  return typeof id === 'string' && CONVERSATION_ID_REGEX.test(id)
}

function isValidConversation(c: unknown): c is Conversation {
  if (typeof c !== 'object' || c === null) return false
  const conv = c as Record<string, unknown>
  return (
    typeof conv.id === 'string' && conv.id.length <= 128 &&
    typeof conv.title === 'string' && conv.title.length <= 500 &&
    Array.isArray(conv.messages) && conv.messages.length <= 1000 &&
    typeof conv.model === 'string' && conv.model.length <= 200 &&
    typeof conv.createdAt === 'number' &&
    typeof conv.updatedAt === 'number'
  )
}

function isValidMessageHistory(history: unknown): history is HistoryMessage[] {
  if (!Array.isArray(history)) return false
  if (history.length > 50) return false // cap history length
  return history.every(
    (msg) =>
      typeof msg === 'object' && msg !== null &&
      typeof msg.role === 'string' && ['user', 'assistant', 'system'].includes(msg.role) &&
      typeof msg.content === 'string' && msg.content.length <= 50000
  )
}

function isValidSettingsKey(key: unknown): key is string {
  return typeof key === 'string' && key.length <= 100
}

function modelSupportsVision(model: string): boolean {
  const id = model.toLowerCase()
  if (id.includes('deepseek') && !id.includes('vl')) return false
  if (id.includes('llama-3') || id.includes('llama3')) return false
  const visionHints = [
    'gemini', 'claude', 'gpt-4o', 'gpt-4.1', 'gpt-5', 'gpt-6', 'gpt-4-turbo',
    'llama-4', 'llama4', 'qwen-vl', 'qwen2.5-vl', 'pixtral', 'vision',
    'sonnet', 'opus', 'haiku', 'maverick', 'flash', 'grok'
  ]
  return visionHints.some((hint) => id.includes(hint))
}

export function registerIpcHandlers(overlayWindow: BrowserWindow): void {
  // Store overlay reference for auto-capture
  autoCaptureOverlay = overlayWindow
  // Kept in memory only, so a follow-up question can refer to the last screenshot of the chat
  let lastScreen: { id: string; image: string } | null = null
  // Counts cancels, so a cancelled request is never handed on to the stronger model
  let cancelCount = 0
  // AI Query — streaming with cost tracking
  ipcMain.on(IPC_CHANNELS.AI_QUERY, async (event, args: { query: string; includeScreen: boolean; includeAudio: boolean; messageHistory?: HistoryMessage[]; requestId?: string; screenshot?: string; questionSource?: 'typed' | 'voice'; heardSegment?: string }) => {
    const requestId = typeof args?.requestId === 'string' ? args.requestId.slice(0, 128) : ''

    const sendChunk = (chunk: string) => {
      if (!event.sender.isDestroyed()) {
        event.sender.send(IPC_CHANNELS.AI_STREAM_CHUNK, { requestId, chunk })
      }
    }
    interface StreamDonePayload {
      promptTokens: number
      completionTokens: number
      totalTokens: number
      totalCost: number
      model: string
    }
    const sendDone = (data: StreamDonePayload) => {
      if (!event.sender.isDestroyed()) {
        event.sender.send(IPC_CHANNELS.AI_STREAM_DONE, { ...data, requestId })
      }
    }
    const sendError = (error: string, readable = false) => {
      if (!event.sender.isDestroyed()) {
        event.sender.send(IPC_CHANNELS.AI_STREAM_ERROR, { requestId, error, readable })
      }
    }

    // Rate limit
    if (!checkRateLimit(IPC_CHANNELS.AI_QUERY)) {
      sendError('Too many requests. Please wait a moment.')
      return
    }

    // Validate inputs
    if (!isValidQuery(args?.query)) {
      sendError('Invalid query.')
      return
    }

    if (args.messageHistory && !isValidMessageHistory(args.messageHistory)) {
      sendError('Invalid message history.')
      return
    }

    // Validate an attached screenshot (base64 image from the overlay preview).
    // Cap at ~8MB of base64 so a malicious renderer cannot blow up memory.
    const MAX_ATTACHED_SCREENSHOT_CHARS = 8_000_000
    let attachedScreenshot: string | undefined
    if (typeof args.screenshot === 'string' && args.screenshot.length > 0) {
      if (args.screenshot.length > MAX_ATTACHED_SCREENSHOT_CHARS || !/^[A-Za-z0-9+/=\s]+$/.test(args.screenshot)) {
        sendError('Attached screenshot is invalid.')
        return
      }
      attachedScreenshot = args.screenshot.replace(/\s+/g, '')
    }

    const cancelsBefore = cancelCount
    const aiProvider = getSetting<AiProvider>('aiProvider') || DEFAULT_SETTINGS.aiProvider
    const openrouterApiKey = getSetting<string>('openrouterApiKey')
    const openaiApiKey = getSetting<string>('openaiApiKey')
    if (aiProvider === 'openrouter' && !openrouterApiKey) {
      sendError('No API key configured. Open Settings to add your OpenRouter API key.')
      return
    }
    if (aiProvider === 'openai' && !openaiApiKey) {
      sendError('No OpenAI API key configured. Open Settings to add your OpenAI API key.')
      return
    }

    let model = getSetting<string>(MODEL_SETTINGS[aiProvider]) || DEFAULT_SETTINGS[MODEL_SETTINGS[aiProvider]]
    let planModel: SubscriptionModel | undefined
    if (isSubscription(aiProvider)) {
      try {
        planModel = pickModel(await planModels(aiProvider), model)
      } catch (err: unknown) {
        sendError(err instanceof Error ? err.message : String(err), true)
        return
      }
      if (!planModel) {
        sendError(`${SUBSCRIPTIONS[aiProvider].label} offers no models for this account.`, true)
        return
      }
      model = planModel.id
    }
    // Models that see the screenshot itself do not need its text read first, which takes seconds.
    const seesImages = planModel ? planModel.images : aiProvider === 'openai' || modelSupportsVision(model)
    const systemPrompt = getSetting<string>('systemPrompt')

    let screenText = ''
    let screenshot: string | undefined
    let transcript = ''

    // An explicitly attached screenshot is used as-is — never silently recaptured.
    // Text-only models get its text, read best-effort.
    if (attachedScreenshot) {
      screenshot = attachedScreenshot
      if (!seesImages) {
        try {
          screenText = await ocrInWorker(Buffer.from(attachedScreenshot, 'base64'))
        } catch (err: unknown) {
          console.warn('[Specter] OCR of attached screenshot failed:', err instanceof Error ? err.message : err)
        }
      }
    } else if (args.includeScreen) {
      // Capture screen if requested — surface failures so the overlay can show them
      try {
        const smartCrop = getSetting<boolean>('smartCrop') || false
        const capture = await captureScreenText(smartCrop, !seesImages)
        screenText = capture.text
        screenshot = capture.screenshot
        if (!screenText && !screenshot) {
          // Fresh capture came back empty — fall back to recent auto-capture text.
          if (lastAutoScreenText && Date.now() - lastAutoScreenTextAt < AUTO_CAPTURE_FRESH_MS) {
            screenText = lastAutoScreenText
            if (!event.sender.isDestroyed()) {
              event.sender.send(IPC_CHANNELS.SCREEN_CAPTURE_ERROR, 'Live capture was empty — using the most recent auto-captured screen text instead.')
            }
          } else if (!event.sender.isDestroyed()) {
            event.sender.send(IPC_CHANNELS.SCREEN_CAPTURE_ERROR, 'Screen capture returned no content.')
          }
        }
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : 'Screen capture failed'
        console.warn('[Specter] Screen capture failed:', message)
        // Fall back to recent auto-capture text before giving up on screen context.
        if (lastAutoScreenText && Date.now() - lastAutoScreenTextAt < AUTO_CAPTURE_FRESH_MS) {
          screenText = lastAutoScreenText
          if (!event.sender.isDestroyed()) {
            event.sender.send(IPC_CHANNELS.SCREEN_CAPTURE_ERROR, `Live capture failed (${message}) — using the most recent auto-captured screen text instead.`)
          }
        } else if (!event.sender.isDestroyed()) {
          event.sender.send(IPC_CHANNELS.SCREEN_CAPTURE_ERROR, message)
        }
      }
    }

    // Get audio transcript if requested
    if (args.includeAudio) {
      transcript = getTranscript()
    }

    // Get active playbooks and inject as context
    const playbooks = getSetting<Playbook[]>('playbooks') || []
    const activePlaybooks = playbooks.filter(p => p.isActive)
    // Interview grounding — JD + CV (only when interviewMode is on)
    const interviewMode = getSetting<boolean>('interviewMode') || false
    const interviewCompany = (getSetting<string>('interviewCompany') || '').slice(0, 500)
    const interviewRole = (getSetting<string>('interviewRole') || '').slice(0, 500)
    const jobDescription = (getSetting<string>('jobDescription') || '').slice(0, INTERVIEW_LIMITS.jobDescription)
    const resumeText = (getSetting<string>('resumeText') || '').slice(0, INTERVIEW_LIMITS.resumeText)
    const interviewInstructions = (getSetting<string>('interviewInstructions') || '').slice(0, INTERVIEW_LIMITS.interviewInstructions)
    const hasInterviewProfile = interviewMode && !!(interviewCompany || interviewRole || jobDescription || resumeText || interviewInstructions)

    // For a model that cannot see images, the prompt builder says to rely on the screen's text.
    const imageAttached = !!screenshot && seesImages

    const userMessage = buildUserMessage({
      screenText,
      transcript,
      userQuery: args.query,
      questionSource: args.questionSource === 'voice' ? 'voice' : 'typed',
      heardSegment: typeof args.heardSegment === 'string' ? args.heardSegment : undefined,
      screenshot,
      imageAttached,
      interviewMode: hasInterviewProfile,
      hasResume: !!resumeText
    })

    // Rules, documents and the chat go with every request; see prompt-messages.ts for the order.
    const profile = {
      company: interviewCompany,
      role: interviewRole,
      jobDescription,
      resumeText,
      instructions: interviewInstructions,
      interviewMode: hasInterviewProfile
    }
    const messages = buildMessages({
      system: buildSystemPrompt(systemPrompt, profile),
      documents: buildDocuments(profile, activePlaybooks),
      history: args.messageHistory || [],
      question: userMessage,
      image: imageAttached ? screenshot : undefined,
      lastScreen: seesImages ? lastScreen : null
    })
    if (imageAttached && screenshot) lastScreen = { id: requestId, image: screenshot }

    // Estimate prompt tokens for cost tracking
    const promptTokens = estimateTokens(messages.map((m) => m.content).join(' '))
    let completionContent = ''
    // Models that received this request — two when a hard question was handed over.
    const usedModels: string[] = []
    const reported = new Map<string, Usage>()
    const priceOf = (id: string): ModelPrice | undefined =>
      aiProvider === 'openrouter'
        ? (DEFAULT_MODELS.find(m => m.id === id) || getCachedModels().find(m => m.id === id))?.pricing
        : aiProvider === 'openai'
          ? OPENAI_MODEL_PRICING[id]
          : undefined

    const streamCallbacks = {
      onChunk: (content: string) => {
        completionContent += content
        sendChunk(content)
      },
      onDone: () => {
        const answeredBy = usedModels[usedModels.length - 1] || model
        const modelLabel = aiProvider === 'openrouter' ? answeredBy : `${aiProvider}/${answeredBy}`
        const usage = reported.get(answeredBy)
        const sentTokens = usage?.promptTokens ?? promptTokens
        const completionTokens = usage?.completionTokens ?? estimateTokens(completionContent)
        // Every model used read the prompt; only the last one wrote the answer.
        const totalCost = usedModels.reduce((sum, id) => {
          const used = reported.get(id)
          if (used) return sum + usageCost(used, priceOf(id))
          return sum + estimateCost(
            promptTokens,
            id === answeredBy ? completionTokens : 0,
            priceOf(id)?.prompt || '0',
            priceOf(id)?.completion || '0'
          )
        }, 0)
        sendDone({
          promptTokens: sentTokens,
          completionTokens,
          totalTokens: sentTokens + completionTokens,
          totalCost,
          model: modelLabel
        })
      },
      onError: (error: string) => {
        sendError(error)
      }
    }

    const runModel = async (id: string, isFast: boolean, callbacks: RouteCallbacks): Promise<void> => {
      // The system prompt is always the first message.
      const forModel: PromptMessage[] = isFast
        ? messages.map((m, i) => i === 0 ? { ...m, content: `${m.content}\n\n${ROUTING_PROMPT}` } : m)
        : messages
      const withUsage = { ...callbacks, onUsage: (usage: Usage) => { reported.set(id, usage) } }
      if (isSubscription(aiProvider) && planModel) {
        try {
          const result = await getSubscription(aiProvider).answer({
            model: planModel,
            ...toPrompt(messages),
            onChunk: callbacks.onChunk
          })
          if (result === 'cancelled') return
          if (!completionContent.trim()) throw new Error('The model returned an empty answer. Try again.')
          callbacks.onDone()
        } catch (err: unknown) {
          sendError(err instanceof Error ? err.message : String(err), true)
        }
      } else if (aiProvider === 'openai') {
        await streamOpenAICompletion(forModel, id, openaiApiKey, withUsage)
      } else {
        await streamCompletion(forModel, id, openrouterApiKey, withUsage)
      }
    }

    const fastModel = aiProvider === 'openai'
      ? getSetting<string>('openaiFastModel') || DEFAULT_SETTINGS.openaiFastModel
      : getSetting<string>('openrouterFastModel') || DEFAULT_SETTINGS.openrouterFastModel
    const useRouting = getSetting<boolean>('smartRouting') &&
      !planModel &&
      fastModel !== model &&
      (!messages.some((m) => m.image) || modelSupportsVision(fastModel))

    // Cancelled while the screen was being captured.
    if (cancelCount !== cancelsBefore) return

    if (useRouting) {
      await streamRouted({
        question: args.query,
        fastModel,
        strongModel: model,
        run: runModel,
        onModel: (id) => usedModels.push(id),
        isCancelled: () => cancelCount !== cancelsBefore,
        callbacks: streamCallbacks
      })
    } else {
      usedModels.push(model)
      await runModel(model, false, streamCallbacks)
    }
  })

  // Cancel AI stream
  ipcMain.on(IPC_CHANNELS.AI_CANCEL, () => {
    cancelCount++
    cancelStream()
    cancelOpenAIStream()
    cancelSubscriptionAnswers()
  })

  // Screen capture (with OCR)
  ipcMain.handle(IPC_CHANNELS.SCREEN_CAPTURE, async () => {
    try {
      return await captureScreenText()
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Screen capture failed'
      throw new Error(message)
    }
  })

  // Screen capture preview (no OCR, just screenshot)
  ipcMain.handle(IPC_CHANNELS.SCREEN_CAPTURE_PREVIEW, async () => {
    try {
      return await captureScreenOnly()
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Screen capture failed'
      throw new Error(message)
    }
  })

  // Audio config check — called before starting recording to give immediate feedback
  ipcMain.handle(IPC_CHANNELS.AUDIO_CHECK_CONFIG, () => {
    return checkWhisperConfig()
  })

  // Clear the rolling transcript buffer — called when a new chat or a new
  // recording session starts so stale speech never leaks into later answers.
  ipcMain.on(IPC_CHANNELS.TRANSCRIPT_CLEAR, () => {
    clearTranscript()
  })

  // Audio transcription — receives audio buffer from renderer's MediaRecorder
  // Electron IPC can deliver ArrayBuffer as Buffer, Uint8Array, or ArrayBuffer depending on version
  ipcMain.handle(IPC_CHANNELS.AUDIO_TRANSCRIBE, async (_event, audioData: unknown, mimeType: string, speaker?: unknown) => {
    // Rate limit
    if (!checkRateLimit(IPC_CHANNELS.AUDIO_TRANSCRIBE)) {
      throw new Error('Transcription rate limit exceeded. Please wait.')
    }

    // Validate mimeType is a string
    if (typeof mimeType !== 'string' || mimeType.length > 100) {
      throw new Error('Invalid MIME type')
    }

    try {
      let buffer: Buffer
      if (Buffer.isBuffer(audioData)) {
        buffer = audioData
      } else if (audioData instanceof ArrayBuffer) {
        buffer = Buffer.from(audioData)
      } else if (ArrayBuffer.isView(audioData)) {
        buffer = Buffer.from(audioData.buffer, audioData.byteOffset, audioData.byteLength)
      } else {
        buffer = Buffer.from(audioData as ArrayBuffer)
      }
      const text = await transcribeAudio(
        buffer,
        mimeType || 'audio/webm;codecs=opus',
        speaker === 'interviewer' || speaker === 'me' ? speaker : undefined
      )
      return text
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Transcription failed'
      throw new Error(message)
    }
  })

  // Settings — with allowlist validation
  ipcMain.handle(IPC_CHANNELS.SETTINGS_GET, (_event, key: string) => {
    if (!isValidSettingsKey(key)) {
      throw new Error('Invalid settings key')
    }
    return getSetting(key)
  })

  ipcMain.handle(IPC_CHANNELS.SETTINGS_SET, (_event, key: string, value: unknown) => {
    if (!isValidSettingsKey(key)) {
      throw new Error('Invalid settings key')
    }
    if (!isValidSetting(key, value)) {
      throw new Error(`Invalid value for setting: ${key}`)
    }
    setSetting(key, value)
    // Live-update overlay opacity when changed
    if (key === 'overlayOpacity' && typeof value === 'number') {
      setOverlayOpacity(value)
    }
    // Re-sync auto-capture when its settings change
    if (key === 'autoCapture' || key === 'autoCaptureInterval') {
      syncAutoCapture()
    }
    if (key === 'aiProvider') warmUpSubscription()
    // Re-register hotkeys when hotkey settings change
    if (key === 'hotkeys') {
      reRegisterHotkeys()
    }
  })

  ipcMain.handle(IPC_CHANNELS.SETTINGS_GET_ALL, () => {
    return getAllSettings()
  })

  // Models
  ipcMain.handle(IPC_CHANNELS.MODELS_FETCH, async () => {
    const apiKey = getSetting<string>('openrouterApiKey')
    if (!apiKey) {
      throw new Error('No API key configured')
    }
    return fetchAvailableModels(apiKey)
  })

  // Dashboard
  ipcMain.on(IPC_CHANNELS.OPEN_DASHBOARD, () => {
    createDashboardWindow()
  })

  // Conversations — with input validation
  ipcMain.handle(IPC_CHANNELS.CONVERSATIONS_LIST, () => {
    return getConversations()
  })

  ipcMain.handle(IPC_CHANNELS.CONVERSATIONS_SAVE, (_event, conversation: unknown) => {
    if (!isValidConversation(conversation)) {
      throw new Error('Invalid conversation data')
    }
    saveConversation(conversation as Conversation)
  })

  ipcMain.on(IPC_CHANNELS.CONVERSATIONS_DELETE, (_event, id: unknown) => {
    if (!isValidConversationId(id)) {
      console.warn('[Specter] Invalid conversation ID for delete:', id)
      return
    }
    deleteConversation(id)
  })

  ipcMain.on(IPC_CHANNELS.CONVERSATIONS_CLEAR, () => {
    clearConversations()
  })

  // App
  ipcMain.handle(IPC_CHANNELS.APP_VERSION, () => {
    return APP_VERSION
  })

  ipcMain.on(IPC_CHANNELS.APP_QUIT, () => {
    stopAutoCapture()
    app.quit()
  })

  // Shell — open URLs in external browser (validated in preload)
  ipcMain.on('shell:open-external', (_event, url: unknown) => {
    if (typeof url !== 'string') return
    try {
      const parsed = new URL(url)
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        shell.openExternal(url)
      }
    } catch {
      // Invalid URL — ignore
    }
  })

  // Initialize auto-capture if enabled
  syncAutoCapture()
}
