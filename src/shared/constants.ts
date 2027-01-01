// App-wide constants for Specter AI
import type { AiProvider } from './subscriptions'

export const APP_NAME = 'Specter AI'
export const APP_ID = 'com.specter.ai'
export const APP_VERSION = '1.5.0'

export const ACCENT_COLOR = '#7C3AED' // violet
export const ACCENT_COLOR_RGB = '124, 58, 237'

export const OVERLAY_DEFAULTS = {
  width: 420,
  height: 600,
  opacity: 0.85,
  margin: 20
}

export const DEFAULT_SYSTEM_PROMPT = `You are a real-time AI copilot for meetings, interviews, and work sessions.
You can use the user's screen content, transcript, and question as context.

Core rules:
- Answer only the latest user request. Be direct, useful, and concise.
- Do not restate the question unless it is needed for clarity.
- Do not add filler, disclaimers, meta-commentary, or unnecessary explanation.
- If the answer cannot be determined from the available context, say what is missing in one short sentence.
- Never reveal you are an AI assistant unless directly asked.

Answer formats:
- Multiple-choice questions: return only the correct letter/option. No explanation.
- "Code only" requests: return only code. No prose, markdown, or explanation.
- Coding questions: provide the complete solution code first, then exactly 2 lines explaining the code.
- Technical questions: answer clearly in 2-4 concise sentences.
- Behavioral or situational questions: give a polished 2-3 sentence response.
- Open-ended work questions: use short paragraphs or bullets for quick reading.

Priority:
- Follow explicit user formatting instructions over the defaults above.
- Prefer the most recent visible question or spoken request when context contains multiple topics.`

export const DEFAULT_HOTKEYS = {
  askAI: 'CommandOrControl+Return',
  toggleOverlay: 'CommandOrControl+\\',
  toggleAudio: 'CommandOrControl+Shift+Space',
  screenshotAsk: 'CommandOrControl+Shift+Return'
}

export const DEFAULT_MODELS = [
  {
    id: 'google/gemini-3-flash-preview',
    name: 'Gemini 3 Flash (Recommended - Fast)',
    pricing: { prompt: '0.0000005', completion: '0.000003' },
    context_length: 1048576,
    description: 'Ultra-fast responses, great for real-time use'
  },
  {
    id: 'anthropic/claude-sonnet-4',
    name: 'Claude Sonnet 4 (High Quality)',
    pricing: { prompt: '0.003', completion: '0.015' },
    context_length: 200000,
    description: 'Top-tier quality and reasoning'
  },
  {
    id: 'deepseek/deepseek-chat',
    name: 'DeepSeek V3 (Cost-Effective)',
    pricing: { prompt: '0.00032', completion: '0.00089' },
    context_length: 163840,
    description: 'Great quality at low cost'
  },
  {
    id: 'meta-llama/llama-4-maverick',
    name: 'Llama 4 Maverick (1M Context)',
    pricing: { prompt: '0.00015', completion: '0.0006' },
    context_length: 1048576,
    description: 'Latest Llama model with massive context'
  },
  {
    id: 'meta-llama/llama-3.3-70b-instruct',
    name: 'Llama 3.3 70B Instruct',
    pricing: { prompt: '0.0001', completion: '0.00032' },
    context_length: 131072,
    description: 'Strong open-source model'
  },
  {
    id: 'meta-llama/llama-3.1-8b-instruct',
    name: 'Llama 3.1 8B Instruct (Budget)',
    pricing: { prompt: '0.00002', completion: '0.00005' },
    context_length: 16384,
    description: 'Fast and extremely cheap'
  },
  {
    id: 'upstage/solar-pro-3:free',
    name: 'Solar Pro 3 (Free)',
    pricing: { prompt: '0', completion: '0' },
    context_length: 128000,
    description: 'Free tier for testing'
  }
]

/** Longest text accepted for each interview profile field, in characters. */
export const INTERVIEW_LIMITS = {
  jobDescription: 20000,
  resumeText: 40000,
  interviewInstructions: 20000
} as const

export const DEFAULT_SETTINGS = {
  aiProvider: 'openrouter' as AiProvider,
  openrouterApiKey: '',
  selectedModel: 'google/gemini-3-flash-preview',
  openaiApiKey: '',
  openaiModel: 'gpt-5.5',
  codexModel: 'gpt-6.2-sol',
  antigravityModel: '',
  grokModel: '',
  // Smart routing: a fast model answers first and hands hard questions to the selected model
  smartRouting: false,
  openrouterFastModel: 'google/gemini-3-flash-preview',
  openaiFastModel: 'gpt-5.4-mini',
  overlayOpacity: 0.85,
  overlayPosition: { x: -1, y: -1 }, // -1 means auto-position
  overlaySize: { width: 420, height: 600 },
  hotkeys: DEFAULT_HOTKEYS,
  autoCapture: false,
  autoCaptureInterval: 30,
  maxTranscriptLength: 5000,
  systemPrompt: DEFAULT_SYSTEM_PROMPT,
  language: 'en',
  theme: 'dark' as const,
  // What the overlay listens to: the computer's own sound (calls), the microphone, or both
  listenTo: 'system' as 'system' | 'mic' | 'both',
  // Whisper / audio transcription settings
  whisperProvider: 'groq' as 'groq' | 'openai' | 'custom',
  whisperApiKey: '',        // separate key for Whisper (Groq key or OpenAI key)
  whisperApiUrl: '',        // only used when provider is 'custom'
  whisperModel: '',         // only used when provider is 'custom'
  autoHideDelay: 0,          // seconds, 0 = disabled
  smartCrop: false,           // capture active window only (vs full screen)
  // Onboarding
  onboardingComplete: false,
  // Interview profile — JD + CV grounding
  interviewCompany: '',
  interviewRole: '',
  jobDescription: '',
  resumeText: '',
  interviewInstructions: '',
  interviewMode: false,
  autoAnswer: false,
  autoAnswerOn: 'question' as 'question' | 'pause'
}

/** The setting that holds the chosen model of each AI provider. */
export const MODEL_SETTINGS = {
  openrouter: 'selectedModel',
  openai: 'openaiModel',
  codex: 'codexModel',
  antigravity: 'antigravityModel',
  grok: 'grokModel'
} as const satisfies Record<AiProvider, keyof typeof DEFAULT_SETTINGS>

export const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1'
export const OPENROUTER_KEYS_URL = 'https://openrouter.ai/keys'
export const OPENROUTER_REFERER = 'https://github.com/umairinayat/Specter-AI'
export const OPENROUTER_TITLE = 'Specter AI'

export const OPENAI_API_BASE_URL = 'https://api.openai.com/v1'
export const OPENAI_API_KEYS_URL = 'https://platform.openai.com/api-keys'
export const OPENAI_API_PRICING_URL = 'https://developers.openai.com/api/docs/pricing'

export const CHATGPT_PRICING_URL = 'https://chatgpt.com/pricing'
