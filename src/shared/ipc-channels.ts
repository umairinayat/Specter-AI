// IPC channel constants for main ↔ renderer communication
export const IPC_CHANNELS = {
  // Overlay
  TOGGLE_OVERLAY: 'overlay:toggle',
  SHOW_OVERLAY: 'overlay:show',
  HIDE_OVERLAY: 'overlay:hide',
  OVERLAY_READY: 'overlay:ready',
  OVERLAY_SET_OPACITY: 'overlay:set-opacity',

  // AI
  AI_QUERY: 'ai:query',
  AI_STREAM_CHUNK: 'ai:stream-chunk',
  AI_STREAM_DONE: 'ai:stream-done',
  AI_STREAM_ERROR: 'ai:stream-error',
  AI_CANCEL: 'ai:cancel',

  // Screen capture
  SCREEN_CAPTURE: 'screen:capture',
  SCREEN_CAPTURE_PREVIEW: 'screen:capture-preview',
  SCREEN_CAPTURE_RESULT: 'screen:capture-result',
  SCREEN_CAPTURE_ERROR: 'screen:capture-error',

  // Audio
  AUDIO_CHECK_CONFIG: 'audio:check-config',
  AUDIO_TRANSCRIBE: 'audio:transcribe',
  AUDIO_TRANSCRIPT: 'audio:transcript',
  AUDIO_STATUS: 'audio:status',
  TRANSCRIPT_CLEAR: 'transcript:clear',

  // Settings
  SETTINGS_GET: 'settings:get',
  SETTINGS_SET: 'settings:set',
  SETTINGS_GET_ALL: 'settings:get-all',

  // Models
  MODELS_FETCH: 'models:fetch',
  MODELS_LIST: 'models:list',

  // Subscriptions
  SUBSCRIPTION_STATUS: 'subscription:status',
  SUBSCRIPTION_LOGIN: 'subscription:login',
  SUBSCRIPTION_SIGN_IN_PAGE: 'subscription:sign-in-page',
  SUBSCRIPTION_CANCEL_LOGIN: 'subscription:cancel-login',
  SUBSCRIPTION_LOGOUT: 'subscription:logout',
  SUBSCRIPTION_MODELS: 'subscription:models',

  // Hotkeys
  HOTKEY_ASK_AI: 'hotkey:ask-ai',
  HOTKEY_ASK_WITH_SCREENSHOT: 'hotkey:ask-with-screenshot',
  HOTKEY_TOGGLE_AUDIO: 'hotkey:toggle-audio',
  HOTKEY_TOGGLE_OVERLAY: 'hotkey:toggle-overlay',
  HOTKEY_REREGISTER: 'hotkey:reregister',

  // Dashboard
  OPEN_DASHBOARD: 'dashboard:open',
  CLOSE_DASHBOARD: 'dashboard:close',

  // Context
  CONTEXT_GET: 'context:get',
  CONTEXT_SCREEN_TEXT: 'context:screen-text',
  CONTEXT_TRANSCRIPT: 'context:transcript',

  // Auto-capture
  AUTO_CAPTURE_UPDATE: 'auto-capture:update',

  // Conversations
  CONVERSATIONS_LIST: 'conversations:list',
  CONVERSATIONS_SAVE: 'conversations:save',
  CONVERSATIONS_DELETE: 'conversations:delete',
  CONVERSATIONS_CLEAR: 'conversations:clear',

  // Onboarding
  ONBOARDING_COMPLETE: 'onboarding:complete',

  // Updates
  UPDATE_STATUS: 'update:status',

  // App
  APP_QUIT: 'app:quit',
  APP_VERSION: 'app:version',
  APP_INSTALL_UPDATE: 'app:install-update'
} as const

export type IpcChannel = (typeof IPC_CHANNELS)[keyof typeof IPC_CHANNELS]
