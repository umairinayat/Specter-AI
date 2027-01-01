// Models page — choose the AI and its model: an API key or a subscription
import { useState, useEffect, useCallback } from 'react'
import {
  Cpu, Search, Check, DollarSign, Hash,
  Loader2, RefreshCw, Star, ChevronDown, ChevronUp, Zap, ToggleLeft, ToggleRight
} from 'lucide-react'
import { DEFAULT_SETTINGS, MODEL_SETTINGS } from '../../../shared/constants'
import { isSubscription, pickModel, type AiProvider, type SubscriptionModel } from '../../../shared/subscriptions'
import ProviderPicker, { providerLabel } from '../../shared/ProviderPicker'
import SubscriptionCard from '../../shared/SubscriptionCard'

interface Model {
  id: string
  name: string
  /** Missing for a subscription: the plan covers it. */
  pricing?: { prompt: string; completion: string }
  context_length: number
  description?: string
  /** False when screenshots cannot be sent to this model. */
  images?: boolean
}

const OPENROUTER_RECOMMENDED_MODELS = [
  'google/gemini-3-flash-preview',
  'anthropic/claude-sonnet-4',
  'deepseek/deepseek-chat',
  'meta-llama/llama-4-maverick',
  'meta-llama/llama-3.3-70b-instruct',
  'meta-llama/llama-3.1-8b-instruct',
  'upstage/solar-pro-3:free'
]

const OPENAI_RECOMMENDED_MODELS = [
  'gpt-6.2-sol',
  'gpt-5.5',
  'gpt-5.4',
  'gpt-5.4-mini',
  'gpt-5.4-nano'
]

const OPENROUTER_DEFAULT_MODELS: Model[] = [
  {
    id: 'google/gemini-3-flash-preview',
    name: 'Gemini 3 Flash',
    pricing: { prompt: '0.0000005', completion: '0.000003' },
    context_length: 1048576,
    description: 'Ultra-fast responses, great for real-time use'
  },
  {
    id: 'anthropic/claude-sonnet-4',
    name: 'Claude Sonnet 4',
    pricing: { prompt: '0.003', completion: '0.015' },
    context_length: 200000,
    description: 'Top-tier quality and reasoning'
  },
  {
    id: 'deepseek/deepseek-chat',
    name: 'DeepSeek V3',
    pricing: { prompt: '0.00032', completion: '0.00089' },
    context_length: 163840,
    description: 'Great quality at low cost'
  },
  {
    id: 'meta-llama/llama-4-maverick',
    name: 'Llama 4 Maverick',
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
    name: 'Llama 3.1 8B Instruct',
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

const OPENAI_MODELS: Model[] = [
  {
    id: 'gpt-6.2-sol',
    name: 'GPT-6.2 Sol',
    pricing: { prompt: '0.000002', completion: '0.00001' },
    context_length: 1050000,
    description: 'Newer everyday model for coding and hard questions; thinks briefly before answering'
  },
  {
    id: 'gpt-5.5',
    name: 'GPT-5.5',
    pricing: { prompt: '0.000005', completion: '0.00003' },
    context_length: 1050000,
    description: 'Older flagship model for complex reasoning and coding'
  },
  {
    id: 'gpt-5.5-pro',
    name: 'GPT-5.5 Pro',
    pricing: { prompt: '0.00003', completion: '0.00018' },
    context_length: 1050000,
    description: 'Maximum quality for hard tasks; higher latency and cost'
  },
  {
    id: 'gpt-5.4',
    name: 'GPT-5.4',
    pricing: { prompt: '0.0000025', completion: '0.000015' },
    context_length: 0,
    description: 'Previous default model; strong quality at lower cost'
  },
  {
    id: 'gpt-5.4-mini',
    name: 'GPT-5.4 Mini',
    pricing: { prompt: '0.00000075', completion: '0.0000045' },
    context_length: 0,
    description: 'Lower-cost model for lighter production workflows'
  },
  {
    id: 'gpt-5.4-nano',
    name: 'GPT-5.4 Nano',
    pricing: { prompt: '0.0000002', completion: '0.00000125' },
    context_length: 0,
    description: 'Fast, cheap model for simple high-volume tasks'
  },
  {
    id: 'chat-latest',
    name: 'Chat Latest',
    pricing: { prompt: '0.000005', completion: '0.00003' },
    context_length: 400000,
    description: 'Latest instant model used in ChatGPT'
  }
]

function fastModelSettingKey(provider: AiProvider): 'openrouterFastModel' | 'openaiFastModel' {
  return provider === 'openai' ? 'openaiFastModel' : 'openrouterFastModel'
}

function modelsFor(provider: AiProvider, fetchedModels: Model[], planModels: SubscriptionModel[]): Model[] {
  if (isSubscription(provider)) return planModels.map((model) => ({ ...model, context_length: 0 }))
  if (provider === 'openai') return OPENAI_MODELS
  return fetchedModels.length > 0 ? fetchedModels : OPENROUTER_DEFAULT_MODELS
}

function recommendedFor(provider: AiProvider, planModels: SubscriptionModel[]): string[] {
  if (isSubscription(provider)) return planModels.filter((model) => model.isDefault).map((model) => model.id)
  if (provider === 'openai') return OPENAI_RECOMMENDED_MODELS
  return OPENROUTER_RECOMMENDED_MODELS
}

function formatPrice(price: string): string {
  const num = parseFloat(price)
  if (num === 0) return 'Free'
  return `$${(num * 1000000).toFixed(2)}/M`
}

function formatContextLength(len: number): string {
  if (!len) return 'Docs'
  if (len >= 1000000) return `${(len / 1000000).toFixed(1)}M`
  if (len >= 1000) return `${Math.round(len / 1000)}k`
  return `${len}`
}

export default function Models() {
  const [aiProvider, setAiProvider] = useState<AiProvider>('openrouter')
  const [models, setModels] = useState<Model[]>([])
  // Both belong to one plan, so they never show for another one.
  const [plan, setPlan] = useState<{ provider: AiProvider; models: SubscriptionModel[] } | null>(null)
  const [signedInTo, setSignedInTo] = useState<AiProvider | null>(null)
  const signedIn = signedInTo === aiProvider
  const planModels = plan?.provider === aiProvider ? plan.models : []
  const [selectedModel, setSelectedModel] = useState('')
  const [smartRouting, setSmartRouting] = useState(false)
  const [fastModel, setFastModel] = useState('')
  const [searchQuery, setSearchQuery] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [showAll, setShowAll] = useState(false)
  const [saving, setSaving] = useState(false)

  /** Show a provider with its models. Set together, so one provider never shows or saves another's model. */
  const showProvider = useCallback(async (provider: AiProvider) => {
    const fastKey = fastModelSettingKey(provider)
    const [model, fast, routing] = await Promise.all([
      window.specterAPI.getSetting<string>(MODEL_SETTINGS[provider]),
      window.specterAPI.getSetting<string>(fastKey),
      window.specterAPI.getSetting<boolean>('smartRouting')
    ])
    setAiProvider(provider)
    setSelectedModel(model || DEFAULT_SETTINGS[MODEL_SETTINGS[provider]])
    setFastModel(fast || DEFAULT_SETTINGS[fastKey])
    setSmartRouting(!!routing)
  }, [])

  useEffect(() => {
    window.specterAPI.getSetting<AiProvider>('aiProvider')
      .then((provider) => showProvider(provider || 'openrouter'))
      .catch((err) => console.error('Failed to load current model:', err))
  }, [showProvider])

  // A subscription's models come from the plan itself, so they are read after signing in.
  useEffect(() => {
    if (!isSubscription(aiProvider) || !signedIn) {
      setPlan(null)
      return
    }
    let current = true
    setLoading(true)
    window.specterAPI.subscriptionModels(aiProvider)
      .then((list) => { if (current) setPlan({ provider: aiProvider, models: list }) })
      .catch((err: unknown) => { if (current) setError(err instanceof Error ? err.message : String(err)) })
      .finally(() => { if (current) setLoading(false) })
    return () => {
      current = false
      setLoading(false)
    }
  }, [aiProvider, signedIn])

  const toggleRouting = useCallback(async () => {
    setError(null)
    try {
      await window.specterAPI.setSetting('smartRouting', !smartRouting)
      setSmartRouting(!smartRouting)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save smart routing.')
    }
  }, [smartRouting])

  const saveFastModel = useCallback(async (model: string) => {
    setError(null)
    try {
      await window.specterAPI.setSetting(fastModelSettingKey(aiProvider), model)
      setFastModel(model)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save the fast model.')
    }
  }, [aiProvider])

  const handleSelectProvider = useCallback(async (provider: AiProvider) => {
    setSaving(true)
    setError(null)
    setShowAll(false)
    setSearchQuery('')
    setModels([])
    try {
      await window.specterAPI.setSetting('aiProvider', provider)
      await showProvider(provider)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to switch provider.')
    } finally {
      setSaving(false)
    }
  }, [showProvider])

  const fetchModels = useCallback(async () => {
    if (aiProvider !== 'openrouter') return
    setLoading(true)
    setError(null)
    try {
      const fetched = await window.specterAPI.fetchModels()
      setModels(fetched)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to fetch models. Check your API key.')
    } finally {
      setLoading(false)
    }
  }, [aiProvider])

  const handleSelectModel = useCallback(async (modelId: string) => {
    setSaving(true)
    try {
      await window.specterAPI.setSetting(MODEL_SETTINGS[aiProvider], modelId)
      setSelectedModel(modelId)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save the model.')
    } finally {
      setSaving(false)
    }
  }, [aiProvider])

  const isPlan = isSubscription(aiProvider)
  const displayModels = modelsFor(aiProvider, models, planModels)
  const recommendedModels = recommendedFor(aiProvider, planModels)
  // A saved model the plan no longer offers is replaced by the plan's default.
  const activeModel = isPlan ? pickModel(planModels, selectedModel)?.id : selectedModel

  const filteredModels = displayModels.filter((m) => {
    if (!searchQuery) return showAll || isPlan || recommendedModels.includes(m.id)
    const q = searchQuery.toLowerCase()
    return (
      m.id.toLowerCase().includes(q) ||
      m.name.toLowerCase().includes(q) ||
      (m.description?.toLowerCase().includes(q))
    )
  })

  const sortedModels = [...filteredModels].sort((a, b) => {
    const aRec = recommendedModels.includes(a.id) ? 0 : 1
    const bRec = recommendedModels.includes(b.id) ? 0 : 1
    if (aRec !== bRec) return aRec - bRec
    return a.name.localeCompare(b.name)
  })

  const canShowAll = !searchQuery && !isPlan && displayModels.some((model) => !recommendedModels.includes(model.id))

  return (
    <div className="space-y-6 animate-fade-in">
      <div>
        <h2 className="text-xl font-semibold text-white/90">AI Models</h2>
        <p className="text-sm text-white/40 mt-1">
          Choose which {providerLabel(aiProvider)} model powers your AI assistant
        </p>
      </div>

      <ProviderPicker value={aiProvider} onChange={handleSelectProvider} disabled={saving} />

      {isPlan && <SubscriptionCard key={aiProvider} provider={aiProvider} onStatus={(ok) => setSignedInTo(ok ? aiProvider : null)} />}

      {/* Current model */}
      {activeModel && (
        <div className="px-4 py-3 rounded-xl bg-violet-500/10 border border-violet-500/20">
          <div className="flex items-center gap-2">
            <Check className="w-4 h-4 text-violet-400" />
            <span className="text-sm text-white/60">Active model:</span>
            <span className="text-sm text-violet-300 font-medium">{activeModel}</span>
          </div>
        </div>
      )}

      {/* Smart routing */}
      {!isPlan && (
        <div className="px-4 py-3 rounded-xl bg-white/[0.02] border border-white/5 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <Zap className="w-4 h-4 text-violet-400 mt-0.5 shrink-0" />
              <div>
                <p className="text-sm text-white/70">Smart routing</p>
                <p className="text-xs text-white/30 mt-0.5">
                  A fast model answers normal questions. Hard ones, such as coding or close choices, go to your active model.
                </p>
              </div>
            </div>
            <button
              onClick={toggleRouting}
              className="p-1 text-white/30 hover:text-white/60 shrink-0"
              title={smartRouting ? 'Turn off smart routing' : 'Turn on smart routing'}
            >
              {smartRouting ? <ToggleRight className="w-6 h-6 text-violet-400" /> : <ToggleLeft className="w-6 h-6" />}
            </button>
          </div>
          {smartRouting && (
            <div className="space-y-2">
              <label className="flex items-center gap-2 text-xs text-white/40">
                Fast model
                <select
                  value={fastModel}
                  onChange={(e) => saveFastModel(e.target.value)}
                  className="flex-1 bg-[#1a1a24] border border-white/10 rounded-lg px-2 py-1.5 text-xs text-white/80 focus:outline-none"
                >
                  {!displayModels.some((m) => m.id === fastModel) && <option value={fastModel}>{fastModel}</option>}
                  {displayModels.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                </select>
              </label>
              <p className={`text-xs ${fastModel === selectedModel ? 'text-amber-300' : 'text-white/30'}`}>
                {fastModel === selectedModel
                  ? 'The fast model and active model are the same, so nothing is routed. Pick a stronger active model below.'
                  : `Normal: ${fastModel} · Hard: ${selectedModel}`}
              </p>
            </div>
          )}
        </div>
      )}

      {/* Search + Fetch */}
      <div className="flex gap-2">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-white/20" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search models..."
            className="w-full bg-white/5 border border-white/10 rounded-xl pl-10 pr-4 py-2.5
                       text-sm text-white/90 placeholder-white/20 focus:border-violet-500/40
                       focus:outline-none transition-colors"
          />
        </div>
        {aiProvider === 'openrouter' && (
          <button
            onClick={fetchModels}
            disabled={loading}
            className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white/5 border border-white/10
                       text-white/50 text-sm hover:bg-white/10 hover:text-white/70
                       disabled:opacity-30 transition-colors"
          >
            {loading ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <RefreshCw className="w-4 h-4" />
            )}
            {loading ? 'Loading...' : 'Fetch All'}
          </button>
        )}
      </div>

      {error && (
        <div className="px-4 py-3 rounded-xl bg-red-500/10 border border-red-500/20">
          <p className="text-red-400 text-sm">{error}</p>
        </div>
      )}

      {/* Model list */}
      <div className="space-y-2">
        {sortedModels.map((model) => {
          const isSelected = activeModel === model.id
          const isRecommended = recommendedModels.includes(model.id)
          const isFree = !!model.pricing && parseFloat(model.pricing.prompt) === 0 && parseFloat(model.pricing.completion) === 0

          return (
            <button
              key={model.id}
              onClick={() => handleSelectModel(model.id)}
              disabled={saving}
              className={`w-full text-left px-4 py-3 rounded-xl border transition-all duration-200 ${
                isSelected
                  ? 'bg-violet-500/15 border-violet-500/30 shadow-lg shadow-violet-500/5'
                  : 'bg-white/[0.02] border-white/5 hover:bg-white/5 hover:border-white/10'
              }`}
            >
              <div className="flex items-start justify-between gap-4">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className={`text-sm font-medium truncate ${
                      isSelected ? 'text-violet-300' : 'text-white/70'
                    }`}>
                      {model.name}
                    </span>
                    {isRecommended && (
                      <Star className="w-3 h-3 text-amber-400 shrink-0" />
                    )}
                    {isFree && (
                      <span className="px-1.5 py-0.5 rounded text-[10px] bg-emerald-500/20 text-emerald-400
                                       font-medium shrink-0">
                        FREE
                      </span>
                    )}
                    {isSelected && (
                      <Check className="w-3.5 h-3.5 text-violet-400 shrink-0" />
                    )}
                  </div>
                  <p className="text-xs text-white/30 mt-0.5 font-mono truncate">{model.id}</p>
                  {model.description && (
                    <p className="text-xs text-white/20 mt-1 line-clamp-1">{model.description}</p>
                  )}
                </div>

                <div className="flex items-center gap-4 shrink-0 text-xs text-white/30">
                  {model.images === false && <span>Text only</span>}
                  {model.pricing ? (
                    <>
                      <div className="flex items-center gap-1" title="Input price per 1M tokens">
                        <DollarSign className="w-3 h-3" />
                        <span>{formatPrice(model.pricing.prompt)}</span>
                      </div>
                      <div className="flex items-center gap-1" title="Context length">
                        <Hash className="w-3 h-3" />
                        <span>{formatContextLength(model.context_length)}</span>
                      </div>
                    </>
                  ) : (
                    <span>In your plan</span>
                  )}
                </div>
              </div>
            </button>
          )
        })}
      </div>

      {/* Show all toggle */}
      {canShowAll && (
        <button
          onClick={() => setShowAll(!showAll)}
          className="flex items-center gap-2 text-sm text-white/30 hover:text-white/50 transition-colors"
        >
          {showAll ? (
            <>
              <ChevronUp className="w-4 h-4" />
              Show recommended only
            </>
          ) : (
            <>
              <ChevronDown className="w-4 h-4" />
              Show all {displayModels.length} models
            </>
          )}
        </button>
      )}

      {sortedModels.length === 0 && (
        <div className="text-center py-8">
          <Cpu className="w-8 h-8 text-white/10 mx-auto mb-3" />
          <p className="text-white/30 text-sm">
            {searchQuery ? 'No models match your search'
              : loading ? 'Loading models...'
                : isPlan && !signedIn ? 'Sign in to see your models' : 'No models available'}
          </p>
        </div>
      )}
    </div>
  )
}
