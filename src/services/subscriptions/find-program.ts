// Finds the official program of each subscription, including copies outside PATH
import { existsSync, readdirSync } from 'fs'
import { homedir } from 'os'
import { delimiter, join } from 'path'
import type { SubscriptionProvider } from '../../shared/subscriptions'
import { startProgram } from './rpc-process'

const WINDOWS = process.platform === 'win32'
const NAMES: Record<SubscriptionProvider, string> = { codex: 'codex', antigravity: 'agy', grok: 'grok' }

/** The ChatGPT extension for VS Code, Cursor and Windsurf contains the same Codex program. */
function codexInEditors(): string[] {
  const found: string[] = []
  for (const editor of ['.vscode', '.cursor', '.windsurf']) {
    const extensions = join(homedir(), editor, 'extensions')
    try {
      const newestFirst = readdirSync(extensions)
        .filter((name) => name.startsWith('openai.chatgpt-'))
        .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
      for (const name of newestFirst) {
        const bin = join(extensions, name, 'bin')
        for (const platform of readdirSync(bin)) {
          found.push(join(bin, platform, WINDOWS ? 'codex.exe' : 'codex'))
        }
      }
    } catch {
      // Editor or extension not installed.
    }
  }
  return found
}

export function programCandidates(provider: SubscriptionProvider): string[] {
  const name = NAMES[provider]
  const home = homedir()
  const folders = (process.env.PATH || process.env.Path || '').split(delimiter).filter(Boolean)
  // Apps started from the desktop do not get the PATH of the user's terminal.
  if (WINDOWS) {
    if (process.env.APPDATA) folders.push(join(process.env.APPDATA, 'npm'))
    if (process.env.LOCALAPPDATA) folders.push(join(process.env.LOCALAPPDATA, 'agy', 'bin'))
  } else {
    folders.push('/opt/homebrew/bin', '/usr/local/bin', join(home, '.npm-global', 'bin'))
  }
  folders.push(join(home, '.local', 'bin'), join(home, '.grok', 'bin'))

  const files = WINDOWS ? [`${name}.exe`, `${name}.cmd`] : [name]
  const candidates = folders.flatMap((folder) => files.map((file) => join(folder, file)))
  if (provider === 'codex') candidates.push(...codexInEditors())
  return [...new Set(candidates)].filter((path) => existsSync(path))
}

/** A leftover shim of a removed program still exists on disk, so really start it. */
function starts(command: string, cwd: string): Promise<boolean> {
  return new Promise((resolve) => {
    const child = startProgram(command, ['--version'], cwd, process.env)
    const timer = setTimeout(() => {
      child.kill()
      resolve(false)
    }, 10_000)
    const finish = (ok: boolean) => {
      clearTimeout(timer)
      resolve(ok)
    }
    child.on('error', () => finish(false))
    child.on('close', (code) => finish(code === 0))
  })
}

const working = new Map<SubscriptionProvider, string>()

export async function findProgram(provider: SubscriptionProvider, cwd: string): Promise<string | null> {
  const known = working.get(provider)
  if (known && existsSync(known)) return known
  for (const candidate of programCandidates(provider)) {
    if (await starts(candidate, cwd)) {
      working.set(provider, candidate)
      return candidate
    }
  }
  return null
}
