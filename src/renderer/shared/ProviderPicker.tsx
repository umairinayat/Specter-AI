// Chooses which AI answers: an API key or a subscription
import { AI_PROVIDERS, isSubscription, SUBSCRIPTIONS, type AiProvider } from '../../shared/subscriptions'

export function providerLabel(provider: AiProvider): string {
  if (isSubscription(provider)) return SUBSCRIPTIONS[provider].label
  return provider === 'openai' ? 'OpenAI API' : 'OpenRouter'
}

function providerDesc(provider: AiProvider): string {
  if (isSubscription(provider)) return SUBSCRIPTIONS[provider].desc
  return provider === 'openai' ? 'GPT credits' : '500+ models, also Claude'
}

const GROUPS = [
  { title: 'With an API key (pay per use)', providers: AI_PROVIDERS.filter((p) => !isSubscription(p)) },
  { title: 'With your subscription (sign in)', providers: AI_PROVIDERS.filter(isSubscription) }
]

interface Props {
  value: AiProvider
  onChange: (provider: AiProvider) => void
  disabled?: boolean
}

export default function ProviderPicker({ value, onChange, disabled }: Props) {
  return (
    <div className="space-y-3">
      {GROUPS.map((group) => (
        <div key={group.title}>
          <p className="text-xs text-white/40 mb-1.5">{group.title}</p>
          <div className="flex gap-2">
            {group.providers.map((provider) => (
              <button
                key={provider}
                type="button"
                aria-pressed={value === provider}
                onClick={() => { if (provider !== value) onChange(provider) }}
                disabled={disabled}
                className={`flex-1 px-3 py-2.5 rounded-xl text-sm transition-colors text-left ${
                  value === provider
                    ? 'bg-violet-500/20 text-violet-300 border border-violet-500/30'
                    : 'bg-white/5 text-white/40 border border-white/10 hover:border-white/20'
                }`}
              >
                <div className="font-medium">{providerLabel(provider)}</div>
                <div className="text-[10px] text-white/30 mt-0.5">{providerDesc(provider)}</div>
              </button>
            ))}
          </div>
        </div>
      ))}
      <p className="text-xs text-white/30">
        Claude works with an OpenRouter key. Anthropic does not let other apps use a Claude subscription.
      </p>
    </div>
  )
}
