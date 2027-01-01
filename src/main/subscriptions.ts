// Subscriptions in the app: sign-in from the settings pages, model lists, clean shutdown
import { app, ipcMain, shell, type WebContents } from 'electron'
import { createSubscriptions, type Subscription } from '../services/subscriptions'
import { isSubscription, type SubscriptionModel, type SubscriptionProvider } from '../shared/subscriptions'
import { IPC_CHANNELS } from '../shared/ipc-channels'
import { getSetting } from '../services/store'

let subscriptions: Record<SubscriptionProvider, Subscription> | null = null
const modelLists = new Map<SubscriptionProvider, SubscriptionModel[]>()

export function getSubscription(provider: SubscriptionProvider): Subscription {
  subscriptions ??= createSubscriptions(app.getPath('userData'))
  return subscriptions[provider]
}

async function loadModels(provider: SubscriptionProvider): Promise<SubscriptionModel[]> {
  const models = await getSubscription(provider).models()
  modelLists.set(provider, models)
  return models
}

/** The plan's models, from memory when they were read before. */
export async function planModels(provider: SubscriptionProvider): Promise<SubscriptionModel[]> {
  return modelLists.get(provider) || loadModels(provider)
}

/** Start the chosen subscription's program ahead of the first question. */
export function warmUpSubscription(): void {
  const provider = getSetting<string>('aiProvider')
  if (!isSubscription(provider)) return
  planModels(provider).catch((err: unknown) => {
    console.warn('[Specter] Subscription is not ready:', err instanceof Error ? err.message : err)
  })
}

export function cancelSubscriptionAnswers(): void {
  for (const subscription of Object.values(subscriptions || {})) subscription.cancel()
}

export function stopSubscriptions(): void {
  for (const subscription of Object.values(subscriptions || {})) subscription.dispose()
}

function openPage(url: string): void {
  if (new URL(url).protocol !== 'https:') throw new Error('The sign-in page address is not secure.')
  void shell.openExternal(url)
}

export function registerSubscriptionHandlers(): void {
  const handle = <T>(channel: string, action: (provider: SubscriptionProvider, sender: WebContents) => Promise<T> | T): void => {
    ipcMain.handle(channel, (event, provider: unknown) => {
      if (!isSubscription(provider)) throw new Error('Unknown subscription.')
      return action(provider, event.sender)
    })
  }

  handle(IPC_CHANNELS.SUBSCRIPTION_STATUS, async (provider) => {
    try {
      return await getSubscription(provider).status()
    } catch (err: unknown) {
      return { installed: true, signedIn: false, problem: err instanceof Error ? err.message : String(err) }
    }
  })
  handle(IPC_CHANNELS.SUBSCRIPTION_LOGIN, async (provider, sender) => {
    await getSubscription(provider).login({
      openPage,
      showPage: (page) => { if (!sender.isDestroyed()) sender.send(IPC_CHANNELS.SUBSCRIPTION_SIGN_IN_PAGE, page) }
    })
    modelLists.delete(provider) // another plan can have other models
  })
  handle(IPC_CHANNELS.SUBSCRIPTION_CANCEL_LOGIN, (provider) => getSubscription(provider).cancelLogin())
  handle(IPC_CHANNELS.SUBSCRIPTION_LOGOUT, async (provider) => {
    await getSubscription(provider).logout()
    modelLists.delete(provider)
  })
  handle(IPC_CHANNELS.SUBSCRIPTION_MODELS, loadModels)
}
