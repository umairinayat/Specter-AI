// Shared type definitions for Specter AI

import type { AiProvider } from './subscriptions'

export interface UserSettings {
  aiProvider: AiProvider
  openrouterApiKey: string
  selectedModel: string
  openaiApiKey: string
  openaiModel: string
  /** Models used with each subscription; empty means the plan's default. */
  codexModel: string
  antigravityModel: string
  grokModel: string
  // Smart routing between a fast model and the selected model
  smartRouting: boolean
  openrouterFastModel: string
  openaiFastModel: string
  overlayOpacity: number
  overlayPosition: { x: number; y: number }
  overlaySize: { width: number; height: number }
  hotkeys: {
    askAI: string
    toggleOverlay: string
    toggleAudio: string
    screenshotAsk: string
  }
  autoCapture: boolean
  autoCaptureInterval: number
  maxTranscriptLength: number
  systemPrompt: string
  language: string
  theme: 'dark' | 'light' | 'glass'
  listenTo: 'system' | 'mic' | 'both'
  // Whisper / audio transcription
  whisperProvider: 'groq' | 'openai' | 'custom'
  whisperApiKey: string
  whisperApiUrl: string
  whisperModel: string
  // UX
  autoHideDelay: number // seconds, 0 = disabled
  smartCrop: boolean    // capture active window only (vs full screen)
  // Onboarding
  onboardingComplete: boolean
  // Interview profile — JD + CV grounding (Parakeet-style)
  interviewCompany: string
  interviewRole: string
  jobDescription: string
  resumeText: string
  interviewInstructions: string
  interviewMode: boolean
  autoAnswer: boolean
  /** What triggers an automatic answer: a detected question, or any pause in the conversation. */
  autoAnswerOn: 'question' | 'pause'
}

export interface OpenRouterModel {
  id: string
  name: string
  pricing: {
    prompt: string
    completion: string
  }
  context_length: number
  description?: string
}

export interface Message {
  id: string
  role: 'user' | 'assistant' | 'system'
  content: string
  timestamp: number
  tokenCount?: number
  cost?: number
  /** Model that wrote this answer. */
  model?: string
}

export interface Conversation {
  id: string
  title: string
  messages: Message[]
  model: string
  createdAt: number
  updatedAt: number
}

export type QuestionSource = 'typed' | 'voice'

export interface ContextSnapshot {
  screenText: string
  transcript: string
  userQuery?: string
  /** 'voice' when the question was transcribed from speech rather than typed. */
  questionSource?: QuestionSource
  /** Speech surrounding a spoken question (context, not the question itself). */
  heardSegment?: string
  screenshot?: string // base64
  /**
   * Whether the screenshot bytes will actually be attached to the model request.
   * False for text-only models — the prompt then tells the model
   * to rely on OCR text instead of claiming an image is attached.
   */
  imageAttached?: boolean
  /** Interview answers are grounded in the documents sent before the question. */
  interviewMode?: boolean
  hasResume?: boolean
}

export interface AudioStatus {
  isRecording: boolean
  duration: number
  error?: string
}

export interface ScreenCaptureResult {
  text: string
  screenshot?: string // base64
  timestamp: number
}

export interface CostEstimate {
  promptTokens: number
  completionTokens: number
  totalTokens: number
  totalCost: number
  model: string
}

export interface Playbook {
  id: string
  name: string
  content: string
  isActive: boolean
  createdAt: number
}
