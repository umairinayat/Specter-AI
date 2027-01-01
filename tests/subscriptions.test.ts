import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { delimiter, join } from 'path'
import { pickModel, type SubscriptionModel } from '../src/shared/subscriptions'
import { createSubscriptions, toPrompt, type Subscription } from '../src/services/subscriptions'
import { readModels } from '../src/services/subscriptions/acp'
import { NOT_SIGNED_IN } from '../src/services/subscriptions/types'

const model = (id: string, isDefault = false): SubscriptionModel => ({ id, name: id, description: '', images: true, isDefault })

describe('pickModel', () => {
  const models = [model('a'), model('b', true)]

  it('keeps a chosen model the plan offers', () => {
    expect(pickModel(models, 'a')?.id).toBe('a')
  })

  it('uses the default when the chosen model is gone or none was chosen', () => {
    expect(pickModel(models, 'retired-model')?.id).toBe('b')
    expect(pickModel(models, '')?.id).toBe('b')
    expect(pickModel([], 'a')).toBeUndefined()
  })
})

describe('toPrompt', () => {
  it('separates instructions, earlier messages and the question', () => {
    const { system, prompt } = toPrompt([
      { role: 'system', content: 'MY CV' },
      { role: 'user', content: 'first' },
      { role: 'assistant', content: 'reply' },
      { role: 'user', content: 'the question' }
    ])
    expect(system).toContain('MY CV')
    expect(prompt).toBe('[EARLIER IN THIS CHAT]\nUSER: first\n\nYOU: reply\n\n[NOW]\nthe question')
  })

  it('keeps a screenshot with the earlier question it belongs to', () => {
    const { prompt, image } = toPrompt([{ role: 'user', content: 'Q1', image: 'aW1n' }, { role: 'assistant', content: 'B' }, { role: 'user', content: 'why?' }])
    expect(image).toBe('aW1n')
    expect(prompt).toContain('USER: Q1\n(The attached screenshot was sent with this message.)')
  })

  it('sends only the question when there is no history', () => {
    expect(toPrompt([{ role: 'user', content: 'hi' }]).prompt).toBe('hi')
  })
})

describe('readModels', () => {
  it('reads the older model list too', () => {
    const models = readModels({
      sessionId: 's',
      models: { currentModelId: 'm2', availableModels: [{ modelId: 'm1', name: 'One' }, { modelId: 'm2', name: 'Two' }] }
    }, false)
    expect(models.map((m) => [m.id, m.isDefault, m.images])).toEqual([['m1', false, false], ['m2', true, false]])
  })
})

describe('ACP subscription', () => {
  const root = mkdtempSync(join(tmpdir(), 'specter-acp-'))
  const saved = { PATH: process.env.PATH, state: process.env.FAKE_ACP_STATE, key: process.env.GEMINI_API_KEY }
  let subscription: Subscription
  let grok: Subscription

  const log = () => readFileSync(join(root, 'log.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  const ask = async (prompt: string, onChunk?: (text: string) => void) => {
    let text = ''
    const result = await subscription.answer({
      model: model('deep'), system: 'RULES', prompt, image: 'aW1n',
      onChunk: (chunk) => { text += chunk; onChunk?.(chunk) }
    })
    return { result, text }
  }

  beforeAll(() => {
    const bin = join(root, 'bin')
    mkdirSync(bin)
    const script = join(__dirname, 'fixtures', 'fake-acp.mjs')
    for (const name of ['agy', 'grok']) {
      if (process.platform === 'win32') {
        writeFileSync(join(bin, `${name}.cmd`), `@"${process.execPath}" "${script}" %*\r\n`)
      } else {
        writeFileSync(join(bin, name), `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`)
        chmodSync(join(bin, name), 0o755)
      }
    }
    process.env.PATH = `${bin}${delimiter}${saved.PATH}`
    process.env.FAKE_ACP_STATE = root
    process.env.GEMINI_API_KEY = 'must-not-be-used'
    const all = createSubscriptions(join(root, 'data'))
    subscription = all.antigravity
    grok = all.grok
  })

  beforeEach(() => writeFileSync(join(root, 'log.jsonl'), ''))

  afterAll(async () => {
    subscription.dispose()
    grok.dispose()
    process.env.PATH = saved.PATH
    if (saved.state === undefined) delete process.env.FAKE_ACP_STATE
    else process.env.FAKE_ACP_STATE = saved.state
    if (saved.key === undefined) delete process.env.GEMINI_API_KEY
    else process.env.GEMINI_API_KEY = saved.key
    // Windows keeps the folder busy until the stopped program has fully ended.
    await vi.waitFor(() => rmSync(root, { recursive: true, force: true }), { timeout: 8000, interval: 100 })
  })

  it('knows when the user is not signed in, and says so', async () => {
    expect(await subscription.status()).toEqual({ installed: true, signedIn: false })
    await expect(ask('hi')).rejects.toThrow(NOT_SIGNED_IN)
  })

  it('can cancel a sign-in and start again', async () => {
    writeFileSync(join(root, 'slow-login'), '')
    const login = subscription.login({ openPage: vi.fn(), showPage: () => subscription.cancelLogin() })
    await expect(login).rejects.toThrow('Sign-in was cancelled.')
    rmSync(join(root, 'slow-login'))
    expect((await subscription.status()).signedIn).toBe(false)
  })

  it('signs in and lists the models of the plan', async () => {
    const showPage = vi.fn()
    await subscription.login({ openPage: vi.fn(), showPage })
    expect(showPage).toHaveBeenCalledWith({ url: 'https://example.com/sign-in' })
    expect(await subscription.status()).toEqual({ installed: true, signedIn: true })
    expect((await subscription.models()).map((m) => [m.id, m.isDefault, m.images])).toEqual([['fast', true, true], ['deep', false, true]])
  })

  it('sends the chosen model, the documents and the image, and refuses tools', async () => {
    expect(await ask('QUESTION')).toEqual({ result: 'done', text: 'Hello no' })
    const sent = log()
    const options = sent.filter((m) => m.method === 'session/set_config_option').map((m) => [m.params.configId, m.params.value])
    expect(options).toEqual([['model', 'deep'], ['effort', 'low']])
    expect(sent.find((m) => m.method === 'session/prompt').params.prompt).toEqual([
      { type: 'text', text: 'RULES\n\nQUESTION' },
      { type: 'image', mimeType: 'image/jpeg', data: 'aW1n' }
    ])
    expect(sent.every((m) => m.key === undefined)).toBe(true)
  })

  it('uses a new session for every question', async () => {
    await ask('one')
    await ask('two')
    const ids = log().filter((m) => m.method === 'session/prompt').map((m) => m.params.sessionId)
    expect(new Set(ids).size).toBe(2)
  })

  it('stops an answer when cancelled, and can answer again', async () => {
    const slow = await ask('SLOW', () => subscription.cancel())
    expect(slow.result).toBe('cancelled')
    expect((await ask('again')).result).toBe('done')
    expect(log().some((m) => m.method === 'session/cancel')).toBe(true)
  })

  it('reports a crash and starts the program again', async () => {
    await expect(ask('CRASH')).rejects.toThrow()
    expect((await ask('again')).result).toBe('done')
  })

  it('signs out', async () => {
    await subscription.logout()
    expect((await subscription.status()).signedIn).toBe(false)
  })

  it('uses the login command of a program that has one', async () => {
    const showPage = vi.fn()
    await grok.login({ openPage: vi.fn(), showPage })
    expect(showPage).toHaveBeenLastCalledWith({ url: 'https://example.com/device', code: 'ABCD-1234' })
    expect((await grok.status()).signedIn).toBe(true)
  })
})
