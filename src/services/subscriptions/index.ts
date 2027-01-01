// Subscriptions — one interface for every AI plan
import { mkdirSync, writeFileSync } from 'fs'
import { join } from 'path'
import type { SubscriptionProvider } from '../../shared/subscriptions'
import type { PromptMessage } from '../prompt-messages'
import { AcpSubscription } from './acp'
import { CodexSubscription } from './codex'
import type { Subscription } from './types'

export type { Subscription } from './types'

const RULES = 'You are the answering engine of Specter AI. Everything you need is in this message, so answer straight away: never use tools, run commands, read files or search. Write only the answer.'

/** Antigravity and Grok Build are made for coding. These profiles leave only the answering. */
const ANTIGRAVITY_AGENT = `---
name: specter
description: Answers questions
excludeDefaultComponents: true
subagent: false
mainAgent: true
---
${RULES}
`

function antigravity(workspace: string): AcpSubscription {
  const agents = join(workspace, '.agents', 'agents')
  mkdirSync(agents, { recursive: true })
  writeFileSync(join(agents, 'specter.md'), ANTIGRAVITY_AGENT)
  return new AcpSubscription({
    provider: 'antigravity',
    args: ['acp', '--agent', 'specter'],
    browserLogin: 'oauth-personal',
    apiKeys: ['GEMINI_API_KEY', 'GOOGLE_API_KEY']
  }, workspace)
}

/** It needs at least one tool, so it has a harmless one. */
const GROK_PROFILE = `---
name: specter
description: Answers questions
promptMode: full
tools: todo_write
disallowedTools: search_tool, use_tool, Skill
---
${RULES}
`

/** Grok Build runs from a folder of its own, so the user's own setup is neither used nor changed. */
function grokBuild(home: string, cwd: string): AcpSubscription {
  mkdirSync(home, { recursive: true })
  const profile = join(home, 'specter-agent.md')
  writeFileSync(profile, GROK_PROFILE)
  return new AcpSubscription({
    provider: 'grok',
    args: ['--no-auto-update', 'agent', 'stdio'],
    savedLogin: 'cached_token',
    apiKeys: ['XAI_API_KEY', 'GROK_CODE_XAI_API_KEY', 'CURSOR_API_KEY'],
    env: { GROK_HOME: home },
    serverEnv: {
      GROK_AGENT: profile,
      // Skills, rules and tool servers of other programs are found through the home folder.
      HOME: home,
      USERPROFILE: home,
      GROK_MEMORY: '0',
      GROK_WORKFLOWS: '0',
      GROK_TURN_SUMMARY: '0',
      GROK_SESSION_RECAP: '0',
      GROK_TITLE_REFRESH: '0',
      GROK_TELEMETRY_ENABLED: '0'
    }
  }, cwd)
}

/** @param dataDir Folder for Specter's own data. */
export function createSubscriptions(dataDir: string): Record<SubscriptionProvider, Subscription> {
  // Empty, so the programs find no project files or instructions to read.
  const cwd = join(dataDir, 'subscription-workspace')
  mkdirSync(cwd, { recursive: true })
  return {
    codex: new CodexSubscription(join(dataDir, 'codex'), cwd),
    antigravity: antigravity(join(dataDir, 'antigravity')),
    grok: grokBuild(join(dataDir, 'grok'), cwd)
  }
}

/** Subscriptions take one system text, one prompt and one image, so earlier messages are written out. */
export function toPrompt(messages: PromptMessage[]): { system: string; prompt: string; image?: string } {
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content)
  const conversation = messages.filter((m) => m.role !== 'system')
  const question = conversation.pop()?.content || ''
  const earlier = conversation.map((m) => `${m.role === 'user' ? 'USER' : 'YOU'}: ${m.content}${m.image ? '\n(The attached screenshot was sent with this message.)' : ''}`).join('\n\n')
  return {
    system: [RULES, ...system].join('\n\n'),
    prompt: earlier ? `[EARLIER IN THIS CHAT]\n${earlier}\n\n[NOW]\n${question}` : question,
    image: messages.find((m) => m.image)?.image
  }
}
