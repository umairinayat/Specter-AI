// Install, sign in and sign out for one subscription
import { useCallback, useEffect, useRef, useState } from 'react'
import { Check, Copy, ExternalLink, Loader2, LogIn, LogOut, RefreshCw } from 'lucide-react'
import { SUBSCRIPTIONS, type SignInPage, type SubscriptionProvider, type SubscriptionStatus } from '../../shared/subscriptions'

const BUTTON = 'inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs transition-colors disabled:opacity-40'
const PRIMARY = `${BUTTON} bg-violet-600 hover:bg-violet-500 text-white font-medium`
const SECONDARY = `${BUTTON} border border-white/10 text-white/50 hover:text-white/80`

interface Props {
  provider: SubscriptionProvider
  /** Called whenever the sign-in state becomes known or changes. */
  onStatus?: (signedIn: boolean) => void
  /** Called when the user finishes signing in here. */
  onSignedIn?: () => void
}

/** Give it `key={provider}` so one provider's state never shows for another. */
export default function SubscriptionCard({ provider, onStatus, onSignedIn }: Props) {
  const info = SUBSCRIPTIONS[provider]
  const [status, setStatus] = useState<SubscriptionStatus | null>(null)
  const [busy, setBusy] = useState<'login' | 'logout' | null>(null)
  const [signInPage, setSignInPage] = useState<SignInPage | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const mounted = useRef(true)
  const callbacks = useRef({ onStatus, onSignedIn })
  callbacks.current = { onStatus, onSignedIn }

  const refresh = useCallback(async () => {
    setStatus(null)
    const next = await window.specterAPI.subscriptionStatus(provider)
    if (!mounted.current) return
    setStatus(next)
    callbacks.current.onStatus?.(next.signedIn)
  }, [provider])

  useEffect(() => {
    mounted.current = true
    void refresh()
    return () => { mounted.current = false }
  }, [refresh])

  useEffect(() => window.specterAPI.onSubscriptionSignInPage(setSignInPage), [])

  const run = async (action: 'login' | 'logout') => {
    setBusy(action)
    setError(null)
    setSignInPage(null)
    try {
      if (action === 'login') {
        await window.specterAPI.subscriptionLogin(provider)
        if (mounted.current) callbacks.current.onSignedIn?.()
      } else {
        await window.specterAPI.subscriptionLogout(provider)
      }
    } catch (err: unknown) {
      if (mounted.current) setError(err instanceof Error ? err.message : String(err))
    }
    if (!mounted.current) return
    setBusy(null)
    await refresh()
  }

  const command = navigator.userAgent.includes('Windows') ? info.installCommand.windows : info.installCommand.other
  const copyCommand = async () => {
    try {
      await navigator.clipboard.writeText(command)
      setCopied(true)
    } catch {
      setError('Could not copy. Select the text and copy it yourself.')
    }
  }

  let content
  if (busy === 'login') {
    content = (
      <>
        <p className="text-sm text-white/70 flex items-center gap-2">
          <Loader2 className="w-4 h-4 animate-spin text-violet-400" /> Finish signing in in your browser
        </p>
        {signInPage && (
          <p className="text-xs text-white/40">
            Browser did not open?{' '}
            <button type="button" className="text-violet-300 hover:underline" onClick={() => window.specterAPI.openExternal(signInPage.url)}>
              Open the sign-in page
            </button>
            {signInPage.code && <> and enter the code <span className="font-mono text-white/70 select-text">{signInPage.code}</span></>}
          </p>
        )}
        <button type="button" className={SECONDARY} onClick={() => window.specterAPI.cancelSubscriptionLogin(provider)}>
          Cancel
        </button>
      </>
    )
  } else if (!status) {
    content = (
      <p className="text-sm text-white/50 flex items-center gap-2">
        <Loader2 className="w-4 h-4 animate-spin" /> Checking {info.label}...
      </p>
    )
  } else if (!status.installed) {
    content = (
      <>
        <p className="text-sm text-white/70">First install {info.program}, the official program for this subscription.</p>
        <p className="text-xs text-white/40">
          Open {navigator.userAgent.includes('Windows') ? 'PowerShell' : 'a terminal'}, paste this and press Enter:
        </p>
        <div className="flex items-center gap-2">
          <code className="flex-1 px-3 py-2 rounded-lg bg-black/40 font-mono text-[11px] text-violet-300 break-all select-text">
            {command}
          </code>
          <button type="button" className={SECONDARY} onClick={copyCommand}>
            {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />} {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
        <div className="flex gap-2">
          <button type="button" className={PRIMARY} onClick={() => void refresh()}>
            <RefreshCw className="w-3.5 h-3.5" /> Check again
          </button>
          <button type="button" className={SECONDARY} onClick={() => window.specterAPI.openExternal(info.helpUrl)}>
            Official instructions <ExternalLink className="w-3 h-3" />
          </button>
        </div>
      </>
    )
  } else if (status.signedIn) {
    content = (
      <>
        <p className="text-sm text-white/70 flex items-center gap-2">
          <Check className="w-4 h-4 text-emerald-400" /> Signed in{status.account ? `: ${status.account}` : ''}
        </p>
        <button type="button" className={SECONDARY} disabled={busy !== null} onClick={() => void run('logout')}>
          <LogOut className="w-3.5 h-3.5" /> Sign out
        </button>
      </>
    )
  } else {
    content = (
      <>
        <p className="text-sm text-white/70">Sign in to use the models of your {info.label} plan.</p>
        <p className="text-xs text-white/40">
          The sign-in page opens in your browser. {info.program} keeps the sign-in; Specter never sees your password.
        </p>
        {status.problem && <p className="text-xs text-amber-300">{status.problem}</p>}
        <div className="flex gap-2">
          <button type="button" className={PRIMARY} onClick={() => void run('login')}>
            <LogIn className="w-3.5 h-3.5" /> Sign in
          </button>
          <button type="button" className={SECONDARY} onClick={() => void refresh()}>
            <RefreshCw className="w-3.5 h-3.5" /> Check again
          </button>
        </div>
      </>
    )
  }

  return (
    <div className="rounded-xl bg-white/[0.03] border border-white/10 p-4 space-y-3">
      {content}
      {error && <p className="text-xs text-red-400">{error}</p>}
    </div>
  )
}
