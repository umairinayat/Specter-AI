// Model router — a fast model answers normal questions and hands hard ones to a stronger model

/** Sent by the fast model, alone, when a question should go to the stronger model. */
export const ESCALATE_MARKER = '[[ESCALATE]]'

/** Added to the system prompt of the fast model only. */
export const ROUTING_PROMPT = `Routing (never mention this to the user):
You are the fast first responder. A stronger, slower model is available for hard questions.
Reply with exactly ${ESCALATE_MARKER} and nothing else when the latest question needs any of these:
- writing or debugging code beyond a few simple lines, or an algorithm problem
- multi-step maths, logic, or a proof
- a system or architecture design with trade-offs
- choosing between options that are very close, where you are not sure which is right
- text in the screenshot that you cannot read clearly but need for the answer
For everything else (facts, definitions, clear multiple choice, short explanations, questions about the user's own experience) answer directly and never write the marker.`

const HARD_QUESTION_PATTERNS = [
  /\b(?:write|implement|code|create|build|complete)\b.{0,40}\b(?:function|algorithm|program|script|class|sql|query|regex|code)\b/i,
  /\b(?:debug|refactor|optimi[sz]e|fix)\b.{0,40}\b(?:code|function|query|algorithm|bug|error|script)\b/i,
  /\b(?:time|space) complexity\b/i,
  /\bleetcode\b/i,
  /\bsystem design\b/i,
  /\bdesign (?:a|an|the)\b.{0,40}\b(?:system|architecture|service|platform|pipeline|database|schema|api)\b/i,
  /\b(?:prove that|derive the|proof of)\b/i
]
// "Tell me about a time you wrote a script…" is about experience, not a coding task.
const EXPERIENCE_QUESTION = /\b(?:tell me about|have you|did you|do you have|your experience|a time (?:when )?you|describe (?:a|your))\b/i

/** Questions that are clearly hard from their wording skip the fast model entirely. */
export function isClearlyHard(question: string): boolean {
  if (EXPERIENCE_QUESTION.test(question)) return false
  return HARD_QUESTION_PATTERNS.some((pattern) => pattern.test(question))
}

export interface RouteCallbacks {
  onChunk: (content: string) => void
  onDone: () => void
  onError: (error: string) => void
}

export interface RouteOptions {
  question: string
  fastModel: string
  strongModel: string
  /** Stream one model's answer. `isFast` asks for ROUTING_PROMPT to be included. */
  run: (model: string, isFast: boolean, callbacks: RouteCallbacks) => Promise<void>
  /** Called whenever a model starts, so usage can be reported against it. */
  onModel: (model: string) => void
  isCancelled: () => boolean
  callbacks: RouteCallbacks
}

/**
 * Answer with the fast model unless the question is hard. The fast model's first
 * characters are held back until they cannot be the marker, so a hand-off is
 * invisible and a normal answer is not delayed.
 */
export async function streamRouted(options: RouteOptions): Promise<void> {
  const { question, fastModel, strongModel, run, onModel, isCancelled, callbacks } = options

  const runStrong = (): Promise<void> => {
    onModel(strongModel)
    return run(strongModel, false, callbacks)
  }
  if (isClearlyHard(question)) return runStrong()

  let held = ''
  let answering = false
  let handOff = false
  const release = (): void => {
    answering = true
    if (held) callbacks.onChunk(held)
    held = ''
  }

  onModel(fastModel)
  await run(fastModel, true, {
    onChunk: (content) => {
      if (answering) {
        callbacks.onChunk(content)
        return
      }
      if (handOff) return
      held += content
      const start = held.trimStart()
      if (start.startsWith(ESCALATE_MARKER)) handOff = true
      else if (!ESCALATE_MARKER.startsWith(start)) release()
    },
    onDone: () => {
      if (answering) {
        callbacks.onDone()
      } else if (isCancelled()) {
        handOff = false
        callbacks.onDone()
      } else {
        // Marker received, or nothing usable at all — either way the user needs an answer.
        handOff = true
      }
    },
    onError: (error) => {
      // Nothing shown yet, so the stronger model can still answer cleanly.
      if (answering || isCancelled()) {
        handOff = false
        callbacks.onError(error)
      } else {
        handOff = true
      }
    }
  })

  if (!handOff) return
  if (isCancelled()) {
    callbacks.onDone()
    return
  }
  await runStrong()
}
