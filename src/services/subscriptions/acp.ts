// Antigravity and Grok Build subscriptions — through the Agent Client Protocol (ACP), the
// interface both companies offer for showing their program inside another app.
// https://agentclientprotocol.com, https://antigravity.google/docs/ide/extensions/acp,
// https://docs.grok.com/build/cli/headless-scripting#acp
import { stripVTControlCharacters } from 'util'
import type { SubscriptionModel, SubscriptionProvider, SubscriptionStatus } from '../../shared/subscriptions'
import { findProgram } from './find-program'
import { RpcError, RpcProcess, startProgram, type RpcParams } from './rpc-process'
import {
  ANSWER_TIMEOUT_MS, LOGIN_TIMEOUT_MS, NOT_INSTALLED, NOT_SIGNED_IN,
  type AnswerRequest, type LoginEvents, type SignInPage, type Subscription
} from './types'

export interface AcpProgram {
  provider: SubscriptionProvider
  /** Arguments that start the ACP server. */
  args: string[]
  /** Sign-in method that reuses a finished sign-in without opening a browser. */
  savedLogin?: string
  /** Sign-in method that opens the browser. Without it, the program's own `login` command is used. */
  browserLogin?: string
  /** API keys that would take over from the subscription. */
  apiKeys: string[]
  /** Extra environment variables. */
  env?: Record<string, string>
  /** Extra environment variables for answering, not for signing in. */
  serverEnv?: Record<string, string>
}

const AUTH_REQUIRED = -32000

interface SelectChoice { value: string; name: string; description?: string | null }
interface ConfigOption {
  id: string
  category?: string | null
  currentValue?: unknown
  options?: Array<SelectChoice | { options: SelectChoice[] }>
}
interface SessionResult {
  sessionId: string
  configOptions?: ConfigOption[] | null
  /** Older way to offer models. */
  models?: { currentModelId?: string; availableModels?: Array<{ modelId: string; name: string; description?: string | null }> } | null
}
interface InitializeResult {
  agentCapabilities?: {
    promptCapabilities?: { image?: boolean }
    sessionCapabilities?: { close?: object | null; delete?: object | null }
    auth?: { logout?: object | null }
  }
  authMethods?: Array<{ id: string }>
}
interface Connection {
  server: RpcProcess
  images: boolean
  capabilities: NonNullable<NonNullable<InitializeResult['agentCapabilities']>['sessionCapabilities']>
  loginMethods: string[]
  canLogOut: boolean
}

function findOption(session: SessionResult, category: string): ConfigOption | undefined {
  return session.configOptions?.find((o) => o.category === category) || session.configOptions?.find((o) => o.id === category)
}

function choices(option: ConfigOption | undefined): SelectChoice[] {
  return (option?.options || []).flatMap((entry) => 'options' in entry ? entry.options : [entry])
}

export function readModels(session: SessionResult, images: boolean): SubscriptionModel[] {
  const option = findOption(session, 'model')
  if (option) {
    return choices(option).map((c) => ({
      id: c.value, name: c.name, description: c.description || '', images, isDefault: c.value === option.currentValue
    }))
  }
  return (session.models?.availableModels || []).map((m) => ({
    id: m.modelId, name: m.name, description: m.description || '', images, isDefault: m.modelId === session.models?.currentModelId
  }))
}

/** The sign-in page a program wrote in its output, with the code to type there if it uses one. */
export function readSignInPage(output: string): SignInPage | null {
  const text = stripVTControlCharacters(output)
  const url = text.match(/https:\/\/[^\s"'<>]+(?=\s)/)?.[0]
  if (!url) return null
  const code = text.match(/\b[A-Z0-9]{4}-[A-Z0-9]{4}\b/)?.[0]
  return code ? { url, code } : { url }
}

/** Specter only wants an answer, so every request to use a tool is refused. */
function refuseTools(method: string, params: RpcParams): unknown {
  if (method !== 'session/request_permission') return undefined
  const options = (params.options || []) as Array<{ optionId: string; kind: string }>
  const reject = options.find((o) => o.kind === 'reject_once') || options.find((o) => o.kind.startsWith('reject'))
  return { outcome: reject ? { outcome: 'selected', optionId: reject.optionId } : { outcome: 'cancelled' } }
}

export class AcpSubscription implements Subscription {
  private connection: Promise<Connection> | null = null
  /** An unused session kept ready, so a question does not wait for one to start. */
  private spare: Promise<SessionResult> | null = null
  private cancelAnswer: (() => void) | null = null
  private abortLogin: (() => void) | null = null

  constructor(private readonly program: AcpProgram, private readonly cwd: string) {}

  private env(): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...process.env, ...this.program.env }
    for (const key of this.program.apiKeys) delete env[key]
    return env
  }

  private connect(): Promise<Connection> {
    if (this.connection) return this.connection
    const starting = this.start()
    this.connection = starting
    const forget = () => {
      if (this.connection !== starting) return
      this.connection = null
      this.spare = null
    }
    starting.then(({ server }) => server.onExit(forget), forget)
    return starting
  }

  private async start(): Promise<Connection> {
    const path = await findProgram(this.program.provider, this.cwd)
    if (!path) throw new Error(NOT_INSTALLED)
    const server = new RpcProcess(path, this.program.args, {
      cwd: this.cwd, env: { ...this.env(), ...this.program.serverEnv }, onRequest: refuseTools
    })
    try {
      const info = await server.request<InitializeResult>('initialize', {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: 'specter-ai', title: 'Specter AI', version: '1.0.0' }
      }, 60_000)
      const method = this.program.savedLogin
      if (method && info.authMethods?.some((m) => m.id === method)) {
        await server.request('authenticate', { methodId: method, _meta: { headless: true } })
      }
      return {
        server,
        images: !!info.agentCapabilities?.promptCapabilities?.image,
        capabilities: info.agentCapabilities?.sessionCapabilities || {},
        loginMethods: (info.authMethods || []).map((m) => m.id),
        canLogOut: !!info.agentCapabilities?.auth?.logout
      }
    } catch (err) {
      server.stop()
      throw this.readable(err)
    }
  }

  private readable(err: unknown): Error {
    if (err instanceof RpcError && (err.code === AUTH_REQUIRED || /auth|sign.?in|log.?in/i.test(err.message))) {
      return new Error(NOT_SIGNED_IN)
    }
    return err instanceof Error ? err : new Error(String(err))
  }

  private session(): Promise<SessionResult> {
    if (this.spare) return this.spare
    const opening = this.connect()
      .then(({ server }) => server.request<SessionResult>('session/new', { cwd: this.cwd, mcpServers: [] }, 60_000))
      .catch((err) => {
        if (this.spare === opening) this.spare = null
        throw this.readable(err)
      })
    this.spare = opening
    return opening
  }

  async status(): Promise<SubscriptionStatus> {
    if (!(await findProgram(this.program.provider, this.cwd))) return { installed: false, signedIn: false }
    try {
      await this.session()
      return { installed: true, signedIn: true }
    } catch (err) {
      if (err instanceof Error && err.message === NOT_SIGNED_IN) return { installed: true, signedIn: false }
      throw err
    }
  }

  /** The program opens the browser itself and saves the sign-in. */
  async login({ showPage }: LoginEvents): Promise<void> {
    this.cancelLogin()
    const { browserLogin } = this.program
    const connection = browserLogin ? await this.connect() : null
    if (browserLogin && connection?.loginMethods.includes(browserLogin)) await this.loginHere(connection.server, browserLogin, showPage)
    else await this.run('login', LOGIN_TIMEOUT_MS, showPage)
    this.restart()
  }

  private async loginHere(server: RpcProcess, methodId: string, showPage: LoginEvents['showPage']): Promise<void> {
    let cancelled = false
    this.abortLogin = () => {
      cancelled = true
      this.restart() // the only way to end a sign-in that is waiting for the browser
    }
    let output = ''
    const stopReading = server.onLog((text) => {
      output = (output + text).slice(-4000)
      const page = readSignInPage(output)
      if (page) showPage(page)
    })
    try {
      await server.request('authenticate', { methodId }, LOGIN_TIMEOUT_MS)
    } catch (err) {
      if (cancelled) throw new Error('Sign-in was cancelled.')
      this.restart()
      throw err
    } finally {
      stopReading()
      this.abortLogin = null
    }
  }

  cancelLogin(): void {
    this.abortLogin?.()
  }

  async logout(): Promise<void> {
    const connection = await this.connect().catch(() => null)
    if (connection?.canLogOut) await connection.server.request('logout', {})
    else await this.run('logout', 30_000)
    this.restart()
  }

  private async run(command: 'login' | 'logout', timeoutMs: number, showPage?: LoginEvents['showPage']): Promise<void> {
    const path = await findProgram(this.program.provider, this.cwd)
    if (!path) throw new Error(NOT_INSTALLED)
    await new Promise<void>((resolve, reject) => {
      const child = startProgram(path, [command], this.cwd, this.env())
      let output = ''
      let stopped = ''
      const stop = (reason: string) => {
        stopped = reason
        child.kill()
      }
      const timer = setTimeout(() => stop(`The ${command} command took too long. Try again.`), timeoutMs)
      if (command === 'login') this.abortLogin = () => stop('Sign-in was cancelled.')
      const finish = (error?: Error) => {
        clearTimeout(timer)
        this.abortLogin = null
        if (error) reject(error)
        else resolve()
      }
      child.stdin.on('error', () => {})
      for (const stream of [child.stdout, child.stderr]) {
        stream.on('data', (data: Buffer) => {
          output = (output + data.toString('utf8')).slice(-4000)
          const page = showPage && readSignInPage(output)
          if (page) showPage(page)
        })
      }
      child.on('error', finish)
      child.on('close', (code) => {
        if (stopped) finish(new Error(stopped))
        else if (code === 0) finish()
        else finish(new Error(stripVTControlCharacters(output).trim().split(/\r?\n/).pop() || `The ${command} command failed.`))
      })
    })
  }

  async models(): Promise<SubscriptionModel[]> {
    const { images } = await this.connect()
    return readModels(await this.session(), images)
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
      const { server, capabilities } = await this.connect()
      const session = await this.session()
      this.spare = null // used once, so questions never see each other's documents
      const { sessionId } = session
      try {
        await this.configure(server, session, model.id)
        if (cancelled) return 'cancelled'
        return await this.prompt(server, sessionId, [
          { type: 'text', text: `${system}\n\n${prompt}` },
          ...(image ? [{ type: 'image', mimeType: 'image/jpeg', data: image }] : [])
        ], onChunk, (stop) => { abort = stop })
      } finally {
        if (capabilities.delete) server.request('session/delete', { sessionId }).catch(() => {})
        else if (capabilities.close) server.request('session/close', { sessionId }).catch(() => {})
        this.session().catch(() => {}) // prepare the next one
      }
    } catch (err) {
      throw this.readable(err)
    } finally {
      if (this.cancelAnswer === cancel) this.cancelAnswer = null
    }
  }

  private async configure(server: RpcProcess, session: SessionResult, modelId: string): Promise<void> {
    const { sessionId } = session
    const option = findOption(session, 'model')
    let current = session
    if (option) {
      if (option.currentValue !== modelId) {
        const updated = await server.request<{ configOptions?: ConfigOption[] }>(
          'session/set_config_option', { sessionId, configId: option.id, value: modelId }
        )
        current = { ...session, configOptions: updated?.configOptions || session.configOptions }
      }
    } else if (session.models && session.models.currentModelId !== modelId) {
      await server.request('session/set_model', { sessionId, modelId })
    }
    // A live conversation needs the answer now, so use little thinking where that can be chosen.
    const thinking = findOption(current, 'thought_level')
    const low = choices(thinking).find((c) => /^low$/i.test(c.value) || /^low$/i.test(c.name))
    if (thinking && low && thinking.currentValue !== low.value) {
      await server.request('session/set_config_option', { sessionId, configId: thinking.id, value: low.value }).catch(() => {})
    }
  }

  private prompt(
    server: RpcProcess,
    sessionId: string,
    content: RpcParams[],
    onChunk: (text: string) => void,
    onStart: (stop: () => void) => void
  ): Promise<'done' | 'cancelled'> {
    return new Promise((resolve, reject) => {
      const stopListening = server.onNotification((method, params) => {
        if (method !== 'session/update' || params.sessionId !== sessionId) return
        const update = params.update as { sessionUpdate?: string; content?: { type?: string; text?: string } } | undefined
        if (update?.sessionUpdate === 'agent_message_chunk' && update.content?.text) onChunk(update.content.text)
      })
      onStart(() => {
        server.notify('session/cancel', { sessionId })
        stopListening()
        resolve('cancelled')
      })
      server.request<{ stopReason?: string }>('session/prompt', { sessionId, prompt: content }, ANSWER_TIMEOUT_MS)
        .then(({ stopReason }) => {
          if (stopReason === 'refusal') reject(new Error('The model declined to answer this question.'))
          else resolve(stopReason === 'cancelled' ? 'cancelled' : 'done')
        }, (err) => {
          server.notify('session/cancel', { sessionId })
          reject(err)
        })
        .finally(stopListening)
    })
  }

  cancel(): void {
    this.cancelAnswer?.()
  }

  private restart(): void {
    this.connection?.then(({ server }) => server.stop(), () => {})
    this.connection = null
    this.spare = null
  }

  dispose(): void {
    this.cancelLogin()
    this.restart()
  }
}
