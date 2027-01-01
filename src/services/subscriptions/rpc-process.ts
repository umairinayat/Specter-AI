// JSON-RPC with a local program: one JSON message per line on stdin and stdout
import { spawn, type ChildProcessWithoutNullStreams } from 'child_process'
import { createInterface } from 'readline'

export type RpcParams = Record<string, unknown>

export class RpcError extends Error {
  constructor(message: string, readonly code?: number) {
    super(message)
  }
}

export interface RpcOptions {
  cwd: string
  env: NodeJS.ProcessEnv
  /** Answers requests the program makes. Requests without an answer are refused. */
  onRequest?: (method: string, params: RpcParams) => unknown
}

interface Pending {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer?: ReturnType<typeof setTimeout>
}

/** npm installs programs as .cmd files on Windows, which only start through the shell. */
export function startProgram(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv): ChildProcessWithoutNullStreams {
  const options = { cwd, env, windowsHide: true }
  // The arguments are fixed words from this app, so they need no escaping.
  if (/\.(cmd|bat)$/i.test(command)) return spawn(`"${command}" ${args.join(' ')}`, { ...options, shell: true })
  return spawn(command, args, options)
}

export class RpcProcess {
  private readonly child: ChildProcessWithoutNullStreams
  private readonly pending = new Map<number, Pending>()
  private readonly listeners = new Set<(method: string, params: RpcParams) => void>()
  private readonly logListeners = new Set<(text: string) => void>()
  private readonly exitListeners = new Set<(error: Error) => void>()
  private nextId = 1
  private errorOutput = ''
  private ended: Error | null = null

  constructor(command: string, args: string[], private readonly options: RpcOptions) {
    this.child = startProgram(command, args, options.cwd, options.env)
    createInterface({ input: this.child.stdout }).on('line', (line) => this.receive(line))
    this.child.stderr.on('data', (data: Buffer) => {
      const text = data.toString('utf8')
      this.errorOutput = (this.errorOutput + text).slice(-2000)
      for (const listener of [...this.logListeners]) listener(text)
    })
    this.child.stdin.on('error', () => {}) // the exit handler reports it
    this.child.on('error', (err) => this.end(err))
    this.child.on('close', (code) => {
      const detail = this.errorOutput.trim().split(/\r?\n/).pop()
      this.end(new Error(detail || `The program stopped unexpectedly (code ${code}).`))
    })
  }

  get running(): boolean {
    return this.ended === null
  }

  request<T>(method: string, params: RpcParams, timeoutMs = 30_000): Promise<T> {
    if (this.ended) return Promise.reject(this.ended)
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`No reply to ${method}. Try again.`))
      }, timeoutMs)
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer })
      this.send({ id, method, params })
    })
  }

  notify(method: string, params?: RpcParams): void {
    if (!this.ended) this.send(params ? { method, params } : { method })
  }

  /** Listen to notifications. Returns a function that stops listening. */
  onNotification(listener: (method: string, params: RpcParams) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Listen to what the program writes for people to read. Returns a function that stops listening. */
  onLog(listener: (text: string) => void): () => void {
    this.logListeners.add(listener)
    return () => this.logListeners.delete(listener)
  }

  onExit(listener: (error: Error) => void): () => void {
    this.exitListeners.add(listener)
    return () => this.exitListeners.delete(listener)
  }

  stop(): void {
    this.child.stdin.end() // lets a program started through the shell finish too
    this.child.kill()
    this.end(new Error('The program was stopped.'))
  }

  private send(message: Record<string, unknown>): void {
    this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
  }

  private receive(line: string): void {
    let message: { id?: number | string; method?: string; params?: RpcParams; result?: unknown; error?: { message?: string; code?: number } }
    try {
      message = JSON.parse(line)
    } catch {
      return // log text, not a message
    }
    if (typeof message !== 'object' || message === null) return

    if (message.method) {
      const params = message.params || {}
      if (message.id === undefined) {
        for (const listener of [...this.listeners]) listener(message.method, params)
        return
      }
      const result = this.options.onRequest?.(message.method, params)
      this.send(result === undefined
        ? { id: message.id, error: { code: -32601, message: 'Not supported' } }
        : { id: message.id, result })
      return
    }

    const waiting = this.pending.get(Number(message.id))
    if (!waiting) return
    this.pending.delete(Number(message.id))
    clearTimeout(waiting.timer)
    if (message.error) waiting.reject(new RpcError(message.error.message || 'The request failed.', message.error.code))
    else waiting.resolve(message.result)
  }

  private end(error: Error): void {
    if (this.ended) return
    this.ended = error
    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer)
      reject(error)
    }
    this.pending.clear()
    for (const listener of [...this.exitListeners]) listener(error)
  }
}
