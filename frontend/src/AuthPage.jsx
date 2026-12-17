import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { AlertCircle, ArrowLeft, Loader2 } from 'lucide-react'
import { AuthShell } from './components/auth/auth-shell.jsx'
import { Alert, AlertDescription } from './components/ui/alert.jsx'
import { Button } from './components/ui/button.jsx'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './components/ui/card.jsx'
import { Checkbox } from './components/ui/checkbox.jsx'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from './components/ui/dialog.jsx'
import { Field, FieldDescription, FieldGroup, FieldLabel } from './components/ui/field.jsx'
import { Input } from './components/ui/input.jsx'
import { getSession, sendEmailOtp, verifyEmailOtp } from './api/auth.js'
import { sendRequestReceivedEmail, submitSignupRequest } from './api/signup.js'
import { isExpectedAuthError, reportError } from './lib/sentry.js'
import {
  acceptUserPolicies,
  markEmailVerified,
  lookupUserAccess,
  recordSignupPoliciesAck,
  refreshCurrentAbmUser,
} from './lib/abmUser.js'
import { companyDomainError } from './lib/companyDomain.js'
import { userLocationError } from './lib/userLocation.js'
import { workEmailError } from './lib/workEmail.js'
import { getPolicyVersions, LEGAL_POLICIES } from './legal/policyContent.js'
import PolicyDocument from './legal/PolicyDocument.jsx'
import { initialAuthStep, normalizePath, pathForAuthStep } from './appRoutes.js'
import { consumeAuthCallbackError } from './lib/supabaseClient.js'
import { previewTeamInvite, storeTeamInvite } from './lib/teamInvite.js'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const CODE_RE = /^\d{6}$/

function PolicyLink({ children, onClick }) {
  return (
    <button
      type="button"
      className="inline text-primary font-medium underline underline-offset-3 hover:opacity-80"
      onClick={(e) => {
        e.preventDefault()
        e.stopPropagation()
        onClick()
      }}
    >
      {children}
    </button>
  )
}

function AuthError({ message }) {
  if (!message) return null
  return (
    <Alert variant="destructive">
      <AlertCircle />
      <AlertDescription>{message}</AlertDescription>
    </Alert>
  )
}

function AuthPage({
  onAuthenticated,
  initialEmail = '',
  onAuthInProgressChange,
  policyCompletionOnly = false,
  signupPoliciesAckOnFile = false,
}) {
  const location = useLocation()
  const navigate = useNavigate()
  const [step, setStep] = useState(() =>
    initialAuthStep(location.pathname, {
      policyCompletionOnly,
      signupPoliciesAckOnFile,
    }),
  )
  const [email, setEmail] = useState(() => initialEmail || '')
  const [firstName, setFirstName] = useState('')
  const [lastName, setLastName] = useState('')
  const [companyName, setCompanyName] = useState('')
  const [companyDomain, setCompanyDomain] = useState('')
  const [city, setCity] = useState('')
  const [zipCode, setZipCode] = useState('')
  const [code, setCode] = useState('')
  const [authLoginExists, setAuthLoginExists] = useState(false)
  const [checkingEmail, setCheckingEmail] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState(null)
  const [policiesAccepted, setPoliciesAccepted] = useState(false)
  const [openPolicyId, setOpenPolicyId] = useState(null)
  const [resending, setResending] = useState(false)
  const [resent, setResent] = useState(false)
  const [inviteEmailLocked, setInviteEmailLocked] = useState(false)
  const [invitePreview, setInvitePreview] = useState(null)

  useEffect(() => {
    const next = pathForAuthStep(step)
    if (!next || normalizePath(next) === normalizePath(location.pathname)) return
    navigate(next, { replace: true })
  }, [step, location.pathname, navigate])

  const openPolicy = openPolicyId ? LEGAL_POLICIES[openPolicyId] : null
  const codeReady = CODE_RE.test(code.trim())

  useEffect(() => {
    if (initialEmail) setEmail(initialEmail)
  }, [initialEmail])

  useEffect(() => {
    if (step === 'signup-policies') setStep('details')
  }, [step])

  useEffect(() => {
    if (!policyCompletionOnly) return
    if (signupPoliciesAckOnFile) setStep('signup-finishing')
    else setStep('accept-policies')
  }, [policyCompletionOnly, signupPoliciesAckOnFile])

  useEffect(() => {
    const message = consumeAuthCallbackError()
    if (message) setError(message)
  }, [])

  const finishLogin = (user, authSession) => {
    onAuthenticated?.(user, authSession)
  }

  const finishVerifiedSignup = async () => {
    const versions = getPolicyVersions()
    await acceptUserPolicies({
      userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
      ...versions,
    })
    try {
      await markEmailVerified()
    } catch (err) {
      reportError(err, { area: 'auth', expected: isExpectedAuthError(err) })
      console.warn('[auth] Failed to mark email verified', err)
    }
    await completeAfterSession()
  }

  const completeAfterSession = async (authSession) => {
    const user = await refreshCurrentAbmUser()
    if (!user) {
      setError('This login has no Automatisor account. Sign up to continue.')
      onAuthInProgressChange?.(false)
      return
    }
    const session = authSession ?? (await getSession())
    finishLogin(user, session)
  }

  const deliverCode = async (address, loginExists) => {
    await sendEmailOtp(address, { shouldCreateUser: !loginExists })
    setAuthLoginExists(true)
    setCode('')
    setResent(false)
    setStep('code')
  }

  useEffect(() => {
    const params = new URLSearchParams(location.search)
    const inviteToken = params.get('invite')?.trim()
    if (!inviteToken) return undefined

    let cancelled = false
    ;(async () => {
      try {
        const preview = await previewTeamInvite(inviteToken)
        if (cancelled) return
        if (!preview) {
          setError('This invite link is invalid.')
          return
        }
        if (preview.expired) {
          setError('This invite link has expired. Ask your admin to resend it.')
          return
        }
        storeTeamInvite(inviteToken, preview.email)
        const invitedEmail = String(preview.email || '').trim()
        setInvitePreview(preview)
        setEmail(invitedEmail)
        setInviteEmailLocked(true)
        const access = await lookupUserAccess(invitedEmail).catch(() => null)
        if (cancelled) return
        setAuthLoginExists(Boolean(access?.auth_login_exists))
        setError(null)
        if (access?.exists) {
          setSubmitting(true)
          onAuthInProgressChange?.(true)
          try {
            await deliverCode(invitedEmail, Boolean(access?.auth_login_exists))
          } catch (err) {
            reportError(err, { area: 'auth', expected: isExpectedAuthError(err) })
            if (!cancelled) setError(err.message || 'Could not send a sign-in code.')
          } finally {
            if (!cancelled) {
              setSubmitting(false)
              onAuthInProgressChange?.(false)
            }
          }
        } else {
          setStep('details')
        }
      } catch (err) {
        reportError(err, { area: 'auth', expected: isExpectedAuthError(err) })
        if (!cancelled) setError(err.message || 'Failed to load invite.')
      }
    })()

    return () => {
      cancelled = true
    }
  }, [location.search, onAuthInProgressChange])

  const handleContinueEmail = async (event) => {
    event?.preventDefault()
    if (!EMAIL_RE.test(email)) {
      setError('Enter a valid email address.')
      return
    }
    const personal = workEmailError(email.trim())
    if (personal) {
      setError(personal)
      return
    }
    setCheckingEmail(true)
    setError(null)
    try {
      const access = await lookupUserAccess(email.trim())
      const loginExists = Boolean(access?.auth_login_exists)
      setAuthLoginExists(loginExists)
      setPoliciesAccepted(false)
      setCode('')
      setResent(false)
      if (access?.exists) {
        await deliverCode(email.trim(), loginExists)
      } else {
        setStep('details')
      }
    } catch (err) {
      reportError(err, { area: 'auth', expected: isExpectedAuthError(err) })
      setError(err.message)
    } finally {
      setCheckingEmail(false)
    }
  }

  const handleSubmitSignup = async (event) => {
    event?.preventDefault()
    if (!firstName.trim() || !lastName.trim()) {
      setError('Enter your first name and last name.')
      return
    }
    const domainError = companyDomainError(companyDomain)
    if (domainError) {
      setError(domainError)
      return
    }
    if (!companyName.trim()) {
      setError('Enter the organization name.')
      return
    }
    const locationError = userLocationError(city, zipCode)
    if (locationError) {
      setError(locationError)
      return
    }
    if (!policiesAccepted) {
      setError('Please accept the Terms, Privacy Policy, and Cookie Policy to continue.')
      return
    }

    setSubmitting(true)
    setError(null)
    onAuthInProgressChange?.(true)
    const policyVersions = getPolicyVersions()
    try {
      await submitSignupRequest({
        email: email.trim(),
        firstName,
        lastName,
        companyName,
        companyDomain,
        city,
        zipCode,
      })
      await recordSignupPoliciesAck({
        email: email.trim(),
        userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
        termsVersion: policyVersions.termsVersion,
        privacyVersion: policyVersions.privacyVersion,
        cookiesVersion: policyVersions.cookiesVersion,
      })
      try {
        await sendRequestReceivedEmail(email.trim())
      } catch (mailErr) {
        reportError(mailErr, { area: 'auth.email', expected: isExpectedAuthError(mailErr) })
        console.warn('[signup] Slack signup notify failed:', mailErr.message)
      }
      await deliverCode(email.trim(), authLoginExists)
    } catch (err) {
      reportError(err, { area: 'auth', expected: isExpectedAuthError(err) })
      setError(err.message)
    } finally {
      setSubmitting(false)
      onAuthInProgressChange?.(false)
    }
  }

  const handleAcceptPolicies = async (event) => {
    event?.preventDefault()
    if (!policiesAccepted) {
      setError('Please accept the Terms, Privacy Policy, and Cookie Policy to continue.')
      return
    }
    setSubmitting(true)
    setError(null)
    onAuthInProgressChange?.(true)
    try {
      await finishVerifiedSignup()
    } catch (err) {
      reportError(err, { area: 'auth', expected: isExpectedAuthError(err) })
      setError(err.message)
      onAuthInProgressChange?.(false)
    } finally {
      setSubmitting(false)
    }
  }

  useEffect(() => {
    if (step !== 'signup-finishing') return undefined
    let cancelled = false
    ;(async () => {
      setSubmitting(true)
      setError(null)
      onAuthInProgressChange?.(true)
      try {
        await finishVerifiedSignup()
      } catch (err) {
        reportError(err, { area: 'auth', expected: isExpectedAuthError(err) })
        if (cancelled) return
        setError(err.message)
        setStep('accept-policies')
        onAuthInProgressChange?.(false)
      } finally {
        if (!cancelled) setSubmitting(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [step])

  const handleSubmitCode = async (event) => {
    event?.preventDefault()
    if (!codeReady) {
      setError('Enter the 6-digit code from your email.')
      return
    }
    setSubmitting(true)
    setError(null)
    onAuthInProgressChange?.(true)
    try {
      const authSession = await verifyEmailOtp(email.trim(), code.trim())
      try {
        await markEmailVerified()
      } catch (err) {
        reportError(err, { area: 'auth', expected: isExpectedAuthError(err) })
        console.warn('[auth] Failed to mark email verified', err)
      }
      await completeAfterSession(authSession)
    } catch (err) {
      reportError(err, { area: 'auth', expected: isExpectedAuthError(err) })
      setError(err.message)
      onAuthInProgressChange?.(false)
    } finally {
      setSubmitting(false)
    }
  }

  const handleResendCode = async () => {
    const address = email.trim()
    if (!EMAIL_RE.test(address)) {
      setError('Enter your work email to resend the code.')
      return
    }
    setResending(true)
    setError(null)
    try {
      await sendEmailOtp(address, { shouldCreateUser: !authLoginExists })
      setResent(true)
    } catch (err) {
      reportError(err, { area: 'auth', expected: isExpectedAuthError(err) })
      setError(err.message)
    } finally {
      setResending(false)
    }
  }

  const handleChangeEmail = () => {
    setStep('email')
    setCode('')
    setPoliciesAccepted(false)
    setError(null)
    setResent(false)
    if (location.pathname !== '/login' && location.pathname !== '/signup') {
      navigate('/login', { replace: true })
    }
  }

  const policyLabel = (
    <>
      I agree to the{' '}
      <PolicyLink onClick={() => setOpenPolicyId('terms')}>{LEGAL_POLICIES.terms.title}</PolicyLink>
      ,{' '}
      <PolicyLink onClick={() => setOpenPolicyId('privacy')}>{LEGAL_POLICIES.privacy.title}</PolicyLink>
      , and{' '}
      <PolicyLink onClick={() => setOpenPolicyId('cookies')}>{LEGAL_POLICIES.cookies.title}</PolicyLink>
      .
    </>
  )

  return (
    <AuthShell>
      <Card className="gap-4 py-5">
        {step === 'email' && (
          <>
            <CardHeader className="px-5">
              <CardTitle>Log in or sign up</CardTitle>
              <CardDescription>Enter your work email to continue.</CardDescription>
            </CardHeader>
            <CardContent className="px-5">
              <form onSubmit={handleContinueEmail}>
                <FieldGroup className="gap-4">
                  <Field>
                    <FieldLabel htmlFor="email">Work email</FieldLabel>
                    <Input
                      id="email"
                      type="email"
                      placeholder="you@company.com"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      readOnly={inviteEmailLocked}
                      autoFocus
                      required
                    />
                  </Field>
                  <AuthError message={error} />
                  <Field>
                    <Button type="submit" className="w-full" disabled={checkingEmail || submitting}>
                      {checkingEmail || submitting ? <Loader2 className="animate-spin" /> : null}
                      Continue
                    </Button>
                  </Field>
                </FieldGroup>
              </form>
            </CardContent>
          </>
        )}

        {step === 'details' && (
          <>
            <CardHeader className="px-5">
              <CardDescription>
                {invitePreview
                  ? `Join ${invitePreview.team_name || 'your team'} at ${invitePreview.org_name || 'your organization'} as ${email}.`
                  : `Sign up as ${email}.`}
              </CardDescription>
            </CardHeader>
            <CardContent className="px-5">
              <form onSubmit={handleSubmitSignup}>
                <FieldGroup className="gap-3">
                  <CardTitle>Your details</CardTitle>
                  <div className="grid grid-cols-2 gap-4">
                    <Field>
                      <FieldLabel htmlFor="first-name">First name</FieldLabel>
                      <Input
                        id="first-name"
                        value={firstName}
                        onChange={(e) => setFirstName(e.target.value)}
                        autoFocus
                        required
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="last-name">Last name</FieldLabel>
                      <Input
                        id="last-name"
                        value={lastName}
                        onChange={(e) => setLastName(e.target.value)}
                        required
                      />
                    </Field>
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <Field>
                      <FieldLabel htmlFor="city">City</FieldLabel>
                      <Input
                        id="city"
                        placeholder="Austin"
                        value={city}
                        onChange={(e) => setCity(e.target.value)}
                        required
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="zip-code">ZIP code</FieldLabel>
                      <Input
                        id="zip-code"
                        placeholder="78701"
                        value={zipCode}
                        onChange={(e) => setZipCode(e.target.value)}
                        autoComplete="postal-code"
                        required
                      />
                    </Field>
                  </div>
                  <CardTitle className="pt-2">Company details</CardTitle>
                  <Field>
                    <FieldLabel htmlFor="company-domain">Company website</FieldLabel>
                    <Input
                      id="company-domain"
                      placeholder="acme.com"
                      value={companyDomain}
                      onChange={(e) => setCompanyDomain(e.target.value)}
                      required
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="company-name">Company name</FieldLabel>
                    <Input
                      id="company-name"
                      placeholder="Acme"
                      value={companyName}
                      onChange={(e) => setCompanyName(e.target.value)}
                      required
                    />
                  </Field>
                  <div className="flex items-start gap-3">
                    <Checkbox
                      id="policies-signup"
                      className="mt-0.5"
                      checked={policiesAccepted}
                      onCheckedChange={(value) => setPoliciesAccepted(value === true)}
                    />
                    <label
                      htmlFor="policies-signup"
                      className="text-sm leading-relaxed text-muted-foreground cursor-pointer"
                    >
                      {policyLabel}
                    </label>
                  </div>
                  <AuthError message={error} />
                  <Field>
                    <Button type="submit" className="w-full" disabled={submitting || !policiesAccepted}>
                      {submitting ? <Loader2 className="animate-spin" /> : null}
                      Email me a code
                    </Button>
                    <Button type="button" variant="ghost" className="w-full" onClick={handleChangeEmail}>
                      <ArrowLeft />
                      Use a different email
                    </Button>
                  </Field>
                </FieldGroup>
              </form>
            </CardContent>
          </>
        )}

        {step === 'code' && (
          <>
            <CardHeader className="px-5">
              <CardTitle>{invitePreview ? 'Sign in to join your team' : 'Enter your code'}</CardTitle>
              <CardDescription>
                {invitePreview
                  ? `We sent a 6-digit code to ${email}. Enter it to join ${invitePreview.team_name || 'your team'}.`
                  : `We sent a 6-digit code to ${email}.`}
              </CardDescription>
            </CardHeader>
            <CardContent className="px-5">
              <form onSubmit={handleSubmitCode}>
                <FieldGroup className="gap-4">
                  <Field>
                    <FieldLabel htmlFor="otp-code">Sign-in code</FieldLabel>
                    <Input
                      id="otp-code"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={6}
                      value={code}
                      onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      autoFocus
                      required
                    />
                    <FieldDescription>Check spam if it does not arrive within a minute.</FieldDescription>
                  </Field>
                  {resent ? <FieldDescription>Code sent again.</FieldDescription> : null}
                  <AuthError message={error} />
                  <Field>
                    <Button type="submit" className="w-full" disabled={!codeReady || submitting}>
                      {submitting ? <Loader2 className="animate-spin" /> : null}
                      Continue
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      className="w-full"
                      disabled={resending || submitting}
                      onClick={handleResendCode}
                    >
                      {resending ? <Loader2 className="animate-spin" /> : null}
                      Resend code
                    </Button>
                    <Button type="button" variant="ghost" className="w-full" onClick={handleChangeEmail}>
                      <ArrowLeft />
                      Use a different email
                    </Button>
                  </Field>
                </FieldGroup>
              </form>
            </CardContent>
          </>
        )}

        {step === 'signup-finishing' && (
          <>
            <CardHeader className="px-5">
              <CardTitle>Almost done</CardTitle>
              <CardDescription>
                Finishing account setup{email ? ` for ${email}` : ''}…
              </CardDescription>
            </CardHeader>
            <CardContent className="px-5 flex justify-center py-6">
              <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
            </CardContent>
          </>
        )}

        {step === 'accept-policies' && (
          <>
            <CardHeader className="px-5">
              <CardTitle>Almost done</CardTitle>
              <CardDescription>
                Accept our policies to continue{email ? ` as ${email}` : ''}.
              </CardDescription>
            </CardHeader>
            <CardContent className="px-5">
              <form onSubmit={handleAcceptPolicies}>
                <FieldGroup className="gap-4">
                  <div className="flex items-start gap-3">
                    <Checkbox
                      id="policies-post-confirm"
                      className="mt-0.5"
                      checked={policiesAccepted}
                      onCheckedChange={(value) => setPoliciesAccepted(value === true)}
                    />
                    <label
                      htmlFor="policies-post-confirm"
                      className="text-sm leading-relaxed text-muted-foreground cursor-pointer"
                    >
                      {policyLabel}
                    </label>
                  </div>
                  <AuthError message={error} />
                  <Field>
                    <Button type="submit" className="w-full" disabled={!policiesAccepted || submitting}>
                      {submitting ? <Loader2 className="animate-spin" /> : null}
                      Continue
                    </Button>
                  </Field>
                </FieldGroup>
              </form>
            </CardContent>
          </>
        )}
      </Card>

      <Dialog open={!!openPolicy} onOpenChange={(open) => !open && setOpenPolicyId(null)}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{openPolicy?.title}</DialogTitle>
          </DialogHeader>
          <div className="max-h-[70vh] overflow-y-auto">
            <PolicyDocument html={openPolicy?.bodyHtml} />
          </div>
          <DialogFooter>
            <Button type="button" onClick={() => setOpenPolicyId(null)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </AuthShell>
  )
}

export default AuthPage
