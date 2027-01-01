// Subscriptions — AI plans the user already pays for, reached through each company's own
// official program. Specter starts that program; the sign-in and tokens stay inside it.

export const SUBSCRIPTION_PROVIDERS = ['codex', 'antigravity', 'grok'] as const
export type SubscriptionProvider = (typeof SUBSCRIPTION_PROVIDERS)[number]
export type AiProvider = 'openrouter' | 'openai' | SubscriptionProvider

export const AI_PROVIDERS: readonly AiProvider[] = ['openrouter', 'openai', ...SUBSCRIPTION_PROVIDERS]

export interface SubscriptionInfo {
  label: string
  desc: string
  /** The official program that has to be installed. */
  program: string
  installCommand: { windows: string; other: string }
  helpUrl: string
}

export const SUBSCRIPTIONS: Record<SubscriptionProvider, SubscriptionInfo> = {
  codex: {
    label: 'ChatGPT',
    desc: 'Plus, Pro or Business plan',
    program: 'OpenAI Codex',
    installCommand: { windows: 'npm install -g @openai/codex', other: 'npm install -g @openai/codex' },
    helpUrl: 'https://developers.openai.com/codex/cli'
  },
  antigravity: {
    label: 'Antigravity',
    desc: 'Google AI plan',
    program: 'Antigravity CLI',
    installCommand: {
      windows: 'irm https://antigravity.google/cli/install.ps1 | iex',
      other: 'curl -fsSL https://antigravity.google/cli/install.sh | bash'
    },
    helpUrl: 'https://antigravity.google/docs/getting-started?tab=cli'
  },
  grok: {
    label: 'Cursor / Grok Build',
    desc: 'Cursor, Grok or X plan',
    program: 'Grok Build CLI',
    installCommand: {
      windows: 'irm https://x.ai/cli/unified/install.ps1 | iex',
      other: 'curl -fsSL https://x.ai/cli/unified/install.sh | bash'
    },
    helpUrl: 'https://docs.grok.com/build/overview'
  }
}

export interface SubscriptionModel {
  id: string
  name: string
  description: string
  /** Whether screenshots can be sent to this model. */
  images: boolean
  isDefault: boolean
}

export interface SubscriptionStatus {
  installed: boolean
  signedIn: boolean
  /** Account and plan, when the program reports them. */
  account?: string
  /** Why the status could not be read. */
  problem?: string
}

/** Where to sign in, for when the browser did not open by itself. */
export interface SignInPage {
  url: string
  /** To type on that page. */
  code?: string
}

export function isSubscription(provider: unknown): provider is SubscriptionProvider {
  return SUBSCRIPTION_PROVIDERS.includes(provider as SubscriptionProvider)
}

/** The chosen model, or the plan's default when it is no longer offered. */
export function pickModel(models: SubscriptionModel[], chosen: string): SubscriptionModel | undefined {
  return models.find((m) => m.id === chosen) || models.find((m) => m.isDefault) || models[0]
}
