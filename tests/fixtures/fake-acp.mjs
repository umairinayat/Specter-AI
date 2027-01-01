// A small ACP program, as `agy acp` and `grok agent stdio` are, for tests.
// FAKE_ACP_STATE: a folder; the file "signed-in" in it means the user is signed in,
// and "slow-login" that the user never finishes the sign-in page.
import { appendFileSync, existsSync, rmSync, writeFileSync } from 'fs'
import { createInterface } from 'readline'
import { join } from 'path'

const state = process.env.FAKE_ACP_STATE
const signIn = join(state, 'signed-in')
const command = process.argv[2]
if (command === '--version') { console.log('fake 1.0.0'); process.exit(0) }
if (command === 'login') {
  console.error('Open \x1b[4mhttps://example.com/device\x1b[0m\nand enter ABCD-1234')
  writeFileSync(signIn, '')
  process.exit(0)
}
if (command === 'logout') { rmSync(signIn, { force: true }); process.exit(0) }

const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
const model = {
  id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'fast',
  options: [{ group: 'g', name: 'Group', options: [{ value: 'fast', name: 'Fast' }, { value: 'deep', name: 'Deep' }] }]
}
const thinking = {
  id: 'effort', name: 'Thinking', category: 'thought_level', type: 'select', currentValue: 'high',
  options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }]
}
let sessions = 0
let waiting // prompt being answered

process.stdout.write('a log line that is not JSON\n')
createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params, result } = JSON.parse(line)
  appendFileSync(join(state, 'log.jsonl'), JSON.stringify({ method, params, result, key: process.env.GEMINI_API_KEY }) + '\n')
  const say = (text) => send({
    method: 'session/update',
    params: { sessionId: params?.sessionId || waiting.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } }
  })
  if (method === 'initialize') {
    send({ id, result: { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: true }, sessionCapabilities: { close: {} }, auth: { logout: {} } }, authMethods: [{ id: 'oauth-personal' }] } })
  } else if (method === 'authenticate') {
    process.stderr.write('Opening https://example.com/sign-in\n')
    if (existsSync(join(state, 'slow-login'))) return
    writeFileSync(signIn, '')
    send({ id, result: {} })
  } else if (method === 'logout') {
    rmSync(signIn, { force: true })
    send({ id, result: {} })
  } else if (method === 'session/new') {
    if (existsSync(signIn)) send({ id, result: { sessionId: `s${++sessions}`, configOptions: [model, thinking] } })
    else send({ id, error: { code: -32000, message: 'Authentication required' } })
  } else if (method === 'session/set_config_option') {
    send({ id, result: { configOptions: [model, thinking] } })
  } else if (method === 'session/close') {
    send({ id, result: {} })
  } else if (method === 'session/prompt') {
    const text = params.prompt[0].text
    waiting = { id, sessionId: params.sessionId }
    if (text.includes('CRASH')) process.exit(3)
    say('Hello')
    if (text.includes('SLOW')) return
    // Ask to use a tool; the answer continues when the app has replied.
    send({
      id: 900, method: 'session/request_permission',
      params: { sessionId: params.sessionId, toolCall: { toolCallId: 't' }, options: [{ optionId: 'yes', kind: 'allow_once', name: 'Yes' }, { optionId: 'no', kind: 'reject_once', name: 'No' }] }
    })
  } else if (id === 900) {
    say(` ${result.outcome.optionId}`)
    send({ id: waiting.id, result: { stopReason: 'end_turn' } })
  } else if (method === 'session/cancel') {
    send({ id: waiting.id, result: { stopReason: 'cancelled' } })
  }
})
