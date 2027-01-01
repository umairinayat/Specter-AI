// ChatGPT subscription — through `codex app-server`, OpenAI's interface for other apps
// https://developers.openai.com/codex/app-server
import { mkdirSync } from 'fs'
import type { SubscriptionModel, SubscriptionStatus } from '../../shared/subscriptions'
import { findProgram } from './find-program'
import { RpcError, RpcProcess, type RpcParams } from './rpc-process'
import { ANSWER_TIMEOUT_MS, LOGIN_TIMEOUT_MS, NOT_INSTALLED, NOT_SIGNED_IN, type AnswerRequest, type LoginEvents, type Subscription } from './types'

// Only an answer is wanted, so everything an answer does not need is switched off. That keeps
// the user's own Codex skills and files out of the request, and makes it smaller and faster.
const SWITCHED_OFF = [
  ...[
    'shell_tool', 'unified_exec', 'view_image', 'image_generation', 'browser_use', 'computer_use',
    'apps', 'plugins', 'hooks', 'goals', 'multi_agent', 'sleep_tool', 'tool_suggest'
  ].map((feature) => `features.${feature}`),
  'agents.enabled',
  'tools.update_plan.enabled',
  'tools.experimental_request_user_input.enabled',
  'skills.include_instructions',
  'skills.bundled.enabled',
  'include_environment_context',
  'include_permissions_instructions',
  'include_collaboration_mode_instructions',
  'include_apps_instructions',
  'analytics.enabled'
]
const ARGS = ['app-server', '-c', 'web_search=disabled', ...SWITCHED_OFF.flatMap((key) => ['-c', `${key}=false`])]

interface CodexModel {
  id: string
  displayName?: string
  description?: string
  hidden?: boolean
  isDefault?: boolean
  inputModalities?: string[]
}

interface CodexTurn {
  id: string
  status: string
  error?: { message?: string; codexErrorInfo?: unknown } | null
}

/** How Codex words an expired or missing sign-in. */
const SIGN_IN_AGAIN = /sign in|log in|unauthorized|refresh token/i

function readableError(error: CodexTurn['error']): string {
  const info = JSON.stringify(error?.codexErrorInfo ?? '')
  if (/unauthorized|:401/i.test(info) || SIGN_IN_AGAIN.test(error?.message || '')) return NOT_SIGNED_IN
  if (/usageLimit/i.test(info)) return 'Your ChatGPT plan has reached its usage limit. Wait for it to reset, or choose another AI in Settings.'
  return `ChatGPT: ${error?.message || 'no answer was returned.'}`
}

export class CodexSubscription implements Subscription {
  private server: Promise<RpcProcess> | null = null
  private cancelAnswer: (() => void) | null = null
  private abortLogin: (() => void) | null = null

  /**
   * @param home Specter's own Codex folder: a separate sign-in, without the user's Codex
   *   extensions, instructions and history.
   * @param cwd Empty folder to run in.
   */
  constructor(private readonly home: string, private readonly cwd: string) {}

  private connect(): Promise<RpcProcess> {
    if (this.server) return this.server
    const starting = this.start()
    this.server = starting
    const forget = () => {
      if (this.server === starting) this.server = null
    }
    starting.then((server) => server.onExit(forget), forget)
    return starting
  }

  private async start(): Promise<RpcProcess> {
    const program = await findProgram('codex', this.cwd)
    if (!program) throw new Error(NOT_INSTALLED)
    mkdirSync(this.home, { recursive: true })
    const env: NodeJS.ProcessEnv = { ...process.env, CODEX_HOME: this.home }
    // With a key present, usage could be billed to the API instead of the plan.
    delete env.OPENAI_API_KEY
    delete env.CODEX_API_KEY
    const server = new RpcProcess(program, ARGS, { cwd: this.cwd, env })
    try {
      await server.request('initialize', {
        clientInfo: { name: 'specter_ai', title: 'Specter AI', version: '1.0.0' },
        capabilities: null
      })
    } catch (err) {
      server.stop()
      throw err
    }
    server.notify('initialized')
    return server
  }

  async status(): Promise<SubscriptionStatus> {
    if (!(await findProgram('codex', this.cwd))) return { installed: false, signedIn: false }
    const server = await this.connect()
    let account: { type: string; email?: string | null; planType?: string } | null
    try {
      ({ account } = await server.request<{ account: typeof account }>('account/read', { refreshToken: false }))
    } catch (err) {
      // An expired sign-in is reported as an error; signing in again repairs it.
      if (err instanceof RpcError && SIGN_IN_AGAIN.test(err.message)) return { installed: true, signedIn: false }
      throw err
    }
    if (account?.type !== 'chatgpt') return { installed: true, signedIn: false }
    return {
      installed: true,
      signedIn: true,
      account: [account.email, account.planType && `${account.planType} plan`].filter(Boolean).join(' · ')
    }
  }

  async login({ openPage }: LoginEvents): Promise<void> {
    this.cancelLogin()
    const server = await this.connect()
    const { loginId, authUrl } = await server.request<{ loginId: string; authUrl: string }>('account/login/start', { type: 'chatgpt' })
    await new Promise<void>((resolve, reject) => {
      const finish = (error?: Error) => {
        clearTimeout(timer)
        stopListening()
        stopWatching()
        this.abortLogin = null
        if (error) reject(error)
        else resolve()
      }
      const cancel = (message: string) => {
        server.request('account/login/cancel', { loginId }).catch(() => {})
        finish(new Error(message))
      }
      const timer = setTimeout(() => cancel('Sign-in took too long. Try again.'), LOGIN_TIMEOUT_MS)
      const stopWatching = server.onExit(finish)
      const stopListening = server.onNotification((method, params) => {
        if (method !== 'account/login/completed' || params.loginId !== loginId) return
        finish(params.success ? undefined : new Error(String(params.error || 'Sign-in failed. Try again.')))
      })
      this.abortLogin = () => cancel('Sign-in was cancelled.')
      openPage(authUrl)
    })
  }

  cancelLogin(): void {
    this.abortLogin?.()
  }

  async logout(): Promise<void> {
    await (await this.connect()).request('account/logout', {})
  }

  async models(): Promise<SubscriptionModel[]> {
    const server = await this.connect()
    const { data } = await server.request<{ data: CodexModel[] }>('model/list', { limit: 100, includeHidden: false })
    const models = data
      .filter((m) => !m.hidden && !/astra/i.test(m.id))
      .map((m) => ({
        id: m.id,
        name: m.displayName || m.id,
        description: m.description || '',
        images: m.inputModalities?.includes('image') ?? true, // documented default for older versions
        isDefault: !!m.isDefault
      }))
    if (models.length > 0 && !models.some((m) => m.isDefault)) models[0].isDefault = true
    return models
  }

  async answer({ model, system, prompt, image, onChunk }: AnswerRequest): Promise<'done' | 'cancelled'> {
    this.cancel()
    let cancelled = false
    let abort = () => {}
    const cancel = () => {
      cancelled = true
      abort()
    }
    this.cancelAnswer = cancel
    try {
      const server = await this.connect()
      // Without a sign-in Codex retries for several seconds before it reports the problem.
      if (!(await this.status()).signedIn) throw new Error(NOT_SIGNED_IN)
      const { thread } = await server.request<{ thread: { id: string } }>('thread/start', {
        model: model.id,
        cwd: this.cwd,
        sandbox: 'read-only',
        approvalPolicy: 'never',
        ephemeral: true,
        baseInstructions: system
      })
      if (cancelled) return 'cancelled'

      return await new Promise((resolve, reject) => {
        let turnId = ''
        let currentItem = ''
        const finish = (settle: () => void) => {
          clearTimeout(timer)
          stopListening()
          stopWatching()
          settle()
        }
        const interrupt = () => {
          if (turnId) server.request('turn/interrupt', { threadId: thread.id, turnId }).catch(() => {})
        }
        const timer = setTimeout(() => {
          interrupt()
          finish(() => reject(new Error('ChatGPT took longer than 3 minutes. Try a shorter question.')))
        }, ANSWER_TIMEOUT_MS)
        const stopWatching = server.onExit((error) => finish(() => reject(error)))
        const stopListening = server.onNotification((method: string, params: RpcParams) => {
          if (params.threadId !== thread.id) return
          if (method === 'item/agentMessage/delta') {
            const item = String(params.itemId)
            // A turn can contain several messages; keep them apart.
            if (currentItem && item !== currentItem) onChunk('\n\n')
            currentItem = item
            onChunk(String(params.delta))
          } else if (method === 'turn/completed') {
            const turn = params.turn as CodexTurn
            if (turn.status === 'completed') finish(() => resolve('done'))
            else finish(() => reject(new Error(readableError(turn.error))))
          }
        })
        abort = () => {
          interrupt()
          finish(() => resolve('cancelled'))
        }
        server.request<{ turn: CodexTurn }>('turn/start', {
          threadId: thread.id,
          effort: 'low', // a live conversation needs the answer now
          input: [
            { type: 'text', text: prompt, text_elements: [] },
            ...(image ? [{ type: 'image', url: `data:image/jpeg;base64,${image}` }] : [])
          ]
        }).then(({ turn }) => {
          turnId = turn.id
          if (cancelled) interrupt()
        }, (error) => finish(() => reject(error)))
      })
    } finally {
      if (this.cancelAnswer === cancel) this.cancelAnswer = null
    }
  }

  cancel(): void {
    this.cancelAnswer?.()
  }

  dispose(): void {
    this.cancelLogin()
    this.server?.then((server) => server.stop(), () => {})
    this.server = null
  }
}
