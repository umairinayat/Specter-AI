// Rolling transcript — keeps the most recent speech and, when known, who said it

export type Speaker = 'interviewer' | 'me'

const LABELS: Record<Speaker, string> = { interviewer: 'Interviewer', me: 'Me' }

/** Add newly heard speech. Speech without a known speaker is added unlabelled. */
export function addToTranscript(
  transcript: string,
  text: string,
  speaker: Speaker | undefined,
  limit: number
): string {
  const heard = text.trim()
  if (!heard) return transcript
  let updated = `${transcript} ${heard}`
  if (speaker) {
    const label = `${LABELS[speaker]}: `
    const lastLine = transcript.slice(transcript.lastIndexOf('\n') + 1)
    if (!lastLine.startsWith(label)) updated = `${transcript}\n${label}${heard}`
  }
  return updated.trim().slice(-limit)
}
