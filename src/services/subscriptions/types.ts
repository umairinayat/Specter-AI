import type { SignInPage, SubscriptionModel, SubscriptionStatus } from '../../shared/subscriptions'

export type { SignInPage }

export interface AnswerRequest {
  model: SubscriptionModel
  system: string
  /** Earlier messages and the question, as plain text. */
  prompt: string
  /** Base64 JPEG. */
  image?: string
  onChunk: (text: string) => void
}

export interface LoginEvents {
  /** Open the sign-in page in the browser. */
  openPage: (url: string) => void
  /** The program opens the page itself; show the address in case that does not work. */
  showPage: (page: SignInPage) => void
}

export interface Subscription {
  status(): Promise<SubscriptionStatus>
  /** Resolves when the user has signed in. */
  login(events: LoginEvents): Promise<void>
  cancelLogin(): void
  logout(): Promise<void>
  models(): Promise<SubscriptionModel[]>
  /** Resolves 'cancelled' when cancel() ended it. */
  answer(request: AnswerRequest): Promise<'done' | 'cancelled'>
  cancel(): void
  /** Stop the program. It starts again when needed. */
  dispose(): void
}

export const NOT_INSTALLED = 'The program for this subscription is not installed. Open Settings to see how to install it.'
export const NOT_SIGNED_IN = 'You are not signed in to this subscription. Open Settings and choose Sign in.'
/** A hung program must never block the overlay forever. */
export const ANSWER_TIMEOUT_MS = 180_000
export const LOGIN_TIMEOUT_MS = 10 * 60_000
