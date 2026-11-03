import { useEffect, useRef, useState } from 'react'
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
import {
  getSession,
  isEmailNotConfirmedError,
  requestAccessWithPassword,
  resendSignupConfirmation,
  sendPasswordReset,
  signInWithPassword,
  signOut,
  updatePassword,
} from './api/auth.js'
import { sendRequestReceivedEmail, submitSignupRequest } from './api/signup.js'
import { isExpectedAuthError, reportError } from './lib/sentry.js'
import {
  acceptUserPolicies,
  getCurrentAbmUser,
  markEmailVerified,
  lookupUserAccess,
  recordSignupPoliciesAck,
  refreshCurrentAbmUser,
} from './lib/abmUser.js'
import { companyDomainError } from './lib/companyDomain.js'
import { workEmailError } from './lib/workEmail.js'
import { clearPendingPasswordSetup } from './lib/pendingPasswordSetup.js'
import { getPolicyVersions, LEGAL_POLICIES } from './legal/policyContent.js'
import PolicyDocument from './legal/PolicyDocument.jsx'
import { initialAuthStep, normalizePath, pathForAuthStep } from './appRoutes.js'
import { consumeAuthCallbackError } from './lib/supabaseClient.js'
import { previewTeamInvite, storeTeamInvite } from './lib/teamInvite.js'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const MIN_PASSWORD_LENGTH = 8
const PENDING_CONFIRM_EMAIL_KEY = 'automatisor.pendingConfirmEmail'

function readPendingConfirmEmail() {
  if (typeof sessionStorage === 'undefined') return ''
  return sessionStorage.getItem(PENDING_CONFIRM_EMAIL_KEY) || ''
}

function rememberPendingConfirmEmail(value) {
  if (typeof sessionStorage === 'undefined') return
  const normalized = String(value || '').trim()
  if (!EMAIL_RE.test(normalized)) return
  sessionStorage.setItem(PENDING_CONFIRM_EMAIL_KEY, normalized)
}

function clearPendingConfirmEmail() {
  if (typeof sessionStorage === 'undefined') return
  sessionStorage.removeItem(PENDING_CONFIRM_EMAIL_KEY)
}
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
  passwordRecovery = false,
  policyCompletionOnly = false,
  signupPoliciesAckOnFile = false,
  emailVerificationRequired = false,
  accessApproved = false,
  authEmailConfirmed = false,
}) {
  const location = useLocation()
  const navigate = useNavigate()
  const [step, setStep] = useState(() =>
    initialAuthStep(location.pathname, {
      passwordRecovery,
      emailVerificationRequired,
      policyCompletionOnly,
      signupPoliciesAckOnFile,
    }),
  )
  const [email, setEmail] = useState(() => initialEmail || readPendingConfirmEmail())
  const [firstName, setFirstName] = useState('')
  const [lastName, setLastName] = useState('')
  const [companyName, setCompanyName] = useState('')
  const [companyDomain, setCompanyDomain] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [checkingEmail, setCheckingEmail] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState(null)
  const [policiesAccepted, setPoliciesAccepted] = useState(false)
  const [needsPolicyAcceptance, setNeedsPolicyAcceptance] = useState(false)
  const [openPolicyId, setOpenPolicyId] = useState(null)
  const [resending, setResending] = useState(false)
  const [resent, setResent] = useState(false)
  const emailVerifiedSyncAttemptedRef = useRef(false)
  const passwordSignInInFlightRef = useRef(false)
  const [inviteEmailLocked, setInviteEmailLocked] = useState(false)
  const [invitePreview, setInvitePreview] = useState(null)

  useEffect(() => {
    const next = pathForAuthStep(step)
    if (!next || normalizePath(next) === normalizePath(location.pathname)) return
    navigate(next, { replace: true })
  }, [step, location.pathname, navigate])

  const openPolicy = openPolicyId ? LEGAL_POLICIES[openPolicyId] : null
  const isNewPassword = step === 'new-password'
  const passwordReady = password.length >= MIN_PASSWORD_LENGTH
  const canSubmitSignIn = passwordReady

  useEffect(() => {
    if (initialEmail) setEmail(initialEmail)
  }, [initialEmail])

  useEffect(() => {
    if (!passwordRecovery) return
    setStep('new-password')
    setPassword('')
    setConfirmPassword('')
    setPoliciesAccepted(false)
    setError(null)
  }, [passwordRecovery])

  useEffect(() => {
    if (!policyCompletionOnly || emailVerificationRequired || passwordRecovery) return
    if (signupPoliciesAckOnFile) setStep('signup-finishing')
    else setStep('accept-policies')
  }, [policyCompletionOnly, signupPoliciesAckOnFile, emailVerificationRequired, passwordRecovery])

  useEffect(() => {
    if (!emailVerificationRequired || passwordRecovery) return
    setStep('confirm-email')
    setResent(false)
  }, [emailVerificationRequired, passwordRecovery])

  useEffect(() => {
    const message = consumeAuthCallbackError()
    if (!message) return
    setError(message)
    if (!readPendingConfirmEmail()) return
    setEmail((current) => current || readPendingConfirmEmail())
    setStep('confirm-email')
  }, [])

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
        setInvitePreview(preview)
        setEmail(String(preview.email || '').trim())
        setInviteEmailLocked(true)
        // Someone who already has an account signs in and switches team; only new people sign up.
        const access = await lookupUserAccess(String(preview.email || '').trim()).catch(() => null)
        if (cancelled) return
        if (access?.exists && !access.email_verified) {
          setStep(access.auth_login_exists ? 'confirm-email' : 'finish-auth-signup')
        } else if (access?.exists) {
          setStep('signin')
        } else {
          setStep('details')
        }
        setError(null)
      } catch (err) {
      reportError(err, { area: 'auth', expected: isExpectedAuthError(err) })
        if (!cancelled) setError(err.message || 'Failed to load invite.')
      }
    })()

    return () => {
      cancelled = true
    }
  }, [location.search])

  useEffect(() => {
    if (step !== 'confirm-email') return
    rememberPendingConfirmEmail(email)
  }, [step, email])

  useEffect(() => {
    if (step !== 'new-password') return undefined
    let cancelled = false
    getCurrentAbmUser()
      .then((user) => {
        if (!cancelled) setNeedsPolicyAcceptance(!user?.user_verified)
      })
      .catch(() => {
        if (!cancelled) setNeedsPolicyAcceptance(true)
      })
    return () => {
      cancelled = true
    }
  }, [step])

  const finishLogin = (user, authSession) => {
    clearPendingConfirmEmail()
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

  useEffect(() => {
    if (!emailVerificationRequired || !authEmailConfirmed || emailVerifiedSyncAttemptedRef.current) {
      return undefined
    }
    emailVerifiedSyncAttemptedRef.current = true
    let cancelled = false
    ;(async () => {
      setSubmitting(true)
      setError(null)
      onAuthInProgressChange?.(true)
      try {
        await markEmailVerified()
        if (cancelled) return
        await completeAfterSession()
      } catch (err) {
      reportError(err, { area: 'auth', expected: isExpectedAuthError(err) })
        emailVerifiedSyncAttemptedRef.current = false
        if (!cancelled) {
          setError(err.message || 'Could not save email confirmation. Try again or resend the link.')
          onAuthInProgressChange?.(false)
        }
      } finally {
        if (!cancelled) setSubmitting(false)
      }
    })()
    return () => {
      cancelled = true
      emailVerifiedSyncAttemptedRef.current = false
    }
  }, [emailVerificationRequired, authEmailConfirmed])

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
      setPoliciesAccepted(false)
      setPassword('')
      setConfirmPassword('')
      setResent(false)
      if (access?.exists && !access.email_verified) {
        setStep(access.auth_login_exists ? 'confirm-email' : 'finish-auth-signup')
      } else if (access?.exists) setStep('signin')
      else setStep('details')
    } catch (err) {
      reportError(err, { area: 'auth', expected: isExpectedAuthError(err) })
      setError(err.message)
    } finally {
      setCheckingEmail(false)
    }
  }

  const handleContinueFromDetails = (event) => {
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
    setError(null)
    setPassword('')
    setConfirmPassword('')
    setPoliciesAccepted(false)
    setStep('signup-password')
  }

  const handleSubmitSignupPassword = async (event) => {
    event?.preventDefault()
    if (!passwordReady) {
      setError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`)
      return
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.')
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
      const { session, needsEmailConfirmation } = await requestAccessWithPassword(
        email.trim(),
        password,
      )
      await submitSignupRequest({
        email: email.trim(),
        firstName,
        lastName,
        companyName,
        companyDomain,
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
      setResent(false)
      if (needsEmailConfirmation || !session) {
        setStep('confirm-email')
        onAuthInProgressChange?.(false)
        return
      }
      await finishVerifiedSignup()
    } catch (err) {
      reportError(err, { area: 'auth', expected: isExpectedAuthError(err) })
      setError(err.message)
      onAuthInProgressChange?.(false)
    } finally {
      setSubmitting(false)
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

  const handleSubmitPassword = async (event) => {
    event?.preventDefault()
    if (passwordSignInInFlightRef.current) return
    if (!passwordReady) {
      setError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`)
      return
    }

    passwordSignInInFlightRef.current = true
    setSubmitting(true)
    setError(null)
    onAuthInProgressChange?.(true)
    try {
      // Do not call signOut() before signIn — global logout can finish after the new
      // session is created and immediately revoke it (logout?scope=global after token 200).
      const authSession = await signInWithPassword(email.trim(), password)
      await completeAfterSession(authSession)
    } catch (err) {
      reportError(err, { area: 'auth', expected: isExpectedAuthError(err) })
      if (isEmailNotConfirmedError(err)) {
        setError('Confirm your email first. Check your inbox for the confirmation link from Automatisor.')
        setStep('confirm-email')
        onAuthInProgressChange?.(false)
        return
      }
      setError(err.message)
      onAuthInProgressChange?.(false)
    } finally {
      passwordSignInInFlightRef.current = false
      setSubmitting(false)
    }
  }

  const handleFinishAuthSignup = async (event) => {
    event?.preventDefault()
    if (!passwordReady) {
      setError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`)
      return
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.')
      return
    }
    setSubmitting(true)
    setError(null)
    onAuthInProgressChange?.(true)
    try {
      const { session, needsEmailConfirmation } = await requestAccessWithPassword(
        email.trim(),
        password,
      )
      setResent(false)
      if (needsEmailConfirmation || !session) {
        setStep('confirm-email')
        onAuthInProgressChange?.(false)
        return
      }
      await finishVerifiedSignup()
    } catch (err) {
      reportError(err, { area: 'auth', expected: isExpectedAuthError(err) })
      setError(err.message)
      onAuthInProgressChange?.(false)
    } finally {
      setSubmitting(false)
    }
  }

  const handleResendRequestEmail = async () => {
    const address = email.trim()
    if (!EMAIL_RE.test(address)) {
      setError('Enter your work email to resend the confirmation. Use a different email below.')
      return
    }
    setResending(true)
    setError(null)
    try {
      await resendSignupConfirmation(address)
      setResent(true)
    } catch (err) {
      reportError(err, { area: 'auth', expected: isExpectedAuthError(err) })
      setError(err.message)
    } finally {
      setResending(false)
    }
  }

  const handleForgotPassword = async () => {
    if (!EMAIL_RE.test(email)) {
      setError('Enter a valid email address.')
      return
    }
    setSubmitting(true)
    setError(null)
    try {
      const access = await lookupUserAccess(email.trim())
      if (access?.exists && !access.email_verified) {
        setError('Confirm your email first. Use the link we sent when you signed up, or resend it from the previous screen.')
        setStep('confirm-email')
        return
      }
      const existingSession = await getSession()
      if (existingSession) await signOut({ scope: 'local' })
      await sendPasswordReset(email.trim())
      setResent(false)
      setStep('reset-sent')
    } catch (err) {
      reportError(err, { area: 'auth', expected: isExpectedAuthError(err) })
      setError(err.message)
    } finally {
      setSubmitting(false)
    }
  }

  const handleUpdatePassword = async (event) => {
    event?.preventDefault()
    if (!passwordReady) {
      setError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`)
      return
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.')
      return
    }
    if (needsPolicyAcceptance && !policiesAccepted) {
      setError('Please accept the policies to continue.')
      return
    }
    setSubmitting(true)
    setError(null)
    onAuthInProgressChange?.(true)
    try {
      await updatePassword(password)
      if (needsPolicyAcceptance) {
        const versions = getPolicyVersions()
        await acceptUserPolicies({
          userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
          ...versions,
        })
      }
      try {
        await markEmailVerified()
      } catch (err) {
      reportError(err, { area: 'auth', expected: isExpectedAuthError(err) })
        console.warn('[auth] Failed to mark email verified', err)
      }
      clearPendingPasswordSetup()
      await completeAfterSession()
    } catch (err) {
      reportError(err, { area: 'auth', expected: isExpectedAuthError(err) })
      setError(err.message)
      onAuthInProgressChange?.(false)
    } finally {
      setSubmitting(false)
    }
  }

  const handleChangeEmail = () => {
    clearPendingConfirmEmail()
    setStep('email')
    setPassword('')
    setConfirmPassword('')
    setPoliciesAccepted(false)
    setError(null)
    if (location.pathname !== '/login' && location.pathname !== '/signup') {
      navigate('/login', { replace: true })
    }
  }

  const handleSignOutFromVerificationGate = () => {
    signOut()
      .catch((err) => console.error('Failed to sign out', err))
      .finally(() => {
        onAuthInProgressChange?.(false)
        handleChangeEmail()
        navigate('/login', { replace: true })
      })
  }

  const handleBackToDetails = () => {
    setStep('details')
    setPassword('')
    setConfirmPassword('')
    setPoliciesAccepted(false)
    setError(null)
  }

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
                    <Button type="submit" className="w-full" disabled={checkingEmail}>
                      {checkingEmail ? <Loader2 className="animate-spin" /> : null}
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
              <CardTitle>Your details</CardTitle>
              <CardDescription>
                {invitePreview
                  ? `Join ${invitePreview.team_name || 'your team'} at ${invitePreview.org_name || 'your organization'} as ${email}.`
                  : `Sign up as ${email}.`}
              </CardDescription>
            </CardHeader>
            <CardContent className="px-5">
              <form onSubmit={handleContinueFromDetails}>
                <FieldGroup className="gap-3">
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
                  <AuthError message={error} />
                  <Field>
                    <Button type="submit" className="w-full">
                      Continue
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

        {step === 'signup-password' && (
          <>
            <CardHeader className="px-5">
              <CardTitle>Create a password</CardTitle>
              <CardDescription>Sign up as {email}.</CardDescription>
            </CardHeader>
            <CardContent className="px-5">
              <form onSubmit={handleSubmitSignupPassword}>
                <FieldGroup className="gap-4">
                  <Field>
                    <FieldLabel htmlFor="signup-password">Password</FieldLabel>
                    <Input
                      id="signup-password"
                      type="password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      autoFocus
                      required
                    />
                    <FieldDescription>Must be at least {MIN_PASSWORD_LENGTH} characters.</FieldDescription>
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="signup-confirm-password">Confirm password</FieldLabel>
                    <Input
                      id="signup-confirm-password"
                      type="password"
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      required
                    />
                  </Field>
                  <div className="flex items-start gap-3">
                    <Checkbox
                      id="policies-signup-password"
                      className="mt-0.5"
                      checked={policiesAccepted}
                      onCheckedChange={(value) => setPoliciesAccepted(value === true)}
                    />
                    <label
                      htmlFor="policies-signup-password"
                      className="text-sm leading-relaxed text-muted-foreground cursor-pointer"
                    >
                      I agree to the{' '}
                      <PolicyLink onClick={() => setOpenPolicyId('terms')}>
                        {LEGAL_POLICIES.terms.title}
                      </PolicyLink>
                      ,{' '}
                      <PolicyLink onClick={() => setOpenPolicyId('privacy')}>
                        {LEGAL_POLICIES.privacy.title}
                      </PolicyLink>
                      , and{' '}
                      <PolicyLink onClick={() => setOpenPolicyId('cookies')}>
                        {LEGAL_POLICIES.cookies.title}
                      </PolicyLink>
                      .
                    </label>
                  </div>
                  <AuthError message={error} />
                  <Field>
                    <Button
                      type="submit"
                      className="w-full"
                      disabled={
                        submitting ||
                        !passwordReady ||
                        password !== confirmPassword ||
                        !policiesAccepted
                      }
                    >
                      {submitting ? <Loader2 className="animate-spin" /> : null}
                      Sign up
                    </Button>
                    <Button type="button" variant="ghost" className="w-full" onClick={handleBackToDetails}>
                      <ArrowLeft />
                      Back to your details
                    </Button>
                  </Field>
                </FieldGroup>
              </form>
            </CardContent>
          </>
        )}

        {step === 'finish-auth-signup' && (
          <>
            <CardHeader className="px-5">
              <CardTitle>Finish creating your login</CardTitle>
              <CardDescription>
                We have your signup details for {email}, but no password login yet. Choose a password
                so we can send a confirmation email.
              </CardDescription>
            </CardHeader>
            <CardContent className="px-5">
              <form onSubmit={handleFinishAuthSignup}>
                <FieldGroup className="gap-4">
                  <Field>
                    <FieldLabel htmlFor="finish-password">Password</FieldLabel>
                    <Input
                      id="finish-password"
                      type="password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      autoFocus
                      required
                    />
                    <FieldDescription>Must be at least {MIN_PASSWORD_LENGTH} characters.</FieldDescription>
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="finish-confirm-password">Confirm password</FieldLabel>
                    <Input
                      id="finish-confirm-password"
                      type="password"
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      required
                    />
                  </Field>
                  <AuthError message={error} />
                  <Field>
                    <Button
                      type="submit"
                      className="w-full"
                      disabled={
                        submitting ||
                        !passwordReady ||
                        password !== confirmPassword
                      }
                    >
                      {submitting ? <Loader2 className="animate-spin" /> : null}
                      Create login and send confirmation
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

        {step === 'confirm-email' && (
          <>
            <CardHeader className="px-5">
              <CardTitle>Confirm your email</CardTitle>
              <CardDescription>
                {emailVerificationRequired && accessApproved ? (
                  <>
                    Your Automatisor access is approved. Confirm your work email
                    {email ? ` (${email})` : ''} before you can use the app — open the confirmation link we
                    sent when you signed up, then return here.
                  </>
                ) : (
                  <>
                    We sent a confirmation link{email ? ` to ${email}` : ''}. Open it, then sign in with the
                    password you chose. Check spam; delivery can take a few minutes. If nothing arrives, use
                    resend below (only works after your login was created).
                  </>
                )}
              </CardDescription>
            </CardHeader>
            <CardContent className="px-5">
              <FieldGroup className="gap-4">
                {emailVerificationRequired && authEmailConfirmed && submitting ? (
                  <FieldDescription>Email confirmed — finishing setup…</FieldDescription>
                ) : null}
                {resent ? (
                  <FieldDescription>Email sent again. Check your inbox and spam folder.</FieldDescription>
                ) : null}
                <AuthError message={error} />
                <Field>
                  <Button
                    type="button"
                    className="w-full"
                    disabled={resending || (emailVerificationRequired && submitting)}
                    onClick={handleResendRequestEmail}
                  >
                    {resending ? <Loader2 className="animate-spin" /> : null}
                    Resend confirmation email
                  </Button>
                  {emailVerificationRequired ? (
                    <Button
                      type="button"
                      variant="ghost"
                      className="w-full"
                      onClick={handleSignOutFromVerificationGate}
                    >
                      Sign out
                    </Button>
                  ) : (
                    <Button type="button" variant="ghost" className="w-full" onClick={handleChangeEmail}>
                      <ArrowLeft />
                      Use a different email
                    </Button>
                  )}
                </Field>
              </FieldGroup>
            </CardContent>
          </>
        )}

        {step === 'reset-sent' && (
          <>
            <CardHeader className="px-5">
              <CardTitle>Check your email</CardTitle>
              <CardDescription>
                We sent a password reset link to {email}. Open it to choose a new password.
              </CardDescription>
            </CardHeader>
            <CardContent className="px-5">
              <FieldGroup className="gap-4">
                <AuthError message={error} />
                <Field>
                  <Button
                    type="button"
                    className="w-full"
                    disabled={submitting}
                    onClick={handleForgotPassword}
                  >
                    {submitting ? <Loader2 className="animate-spin" /> : null}
                    Resend reset link
                  </Button>
                  <Button type="button" variant="ghost" className="w-full" onClick={handleChangeEmail}>
                    <ArrowLeft />
                    Use a different email
                  </Button>
                </Field>
              </FieldGroup>
            </CardContent>
          </>
        )}

        {isNewPassword && (
          <>
            <CardHeader className="px-5">
              <CardTitle>Set a new password</CardTitle>
              <CardDescription>
                Choose a new password{email ? ` for ${email}` : ''}.
              </CardDescription>
            </CardHeader>
            <CardContent className="px-5">
              <form onSubmit={handleUpdatePassword}>
                <FieldGroup className="gap-4">
                  <Field>
                    <FieldLabel htmlFor="new-password">New password</FieldLabel>
                    <Input
                      id="new-password"
                      type="password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      autoFocus
                      required
                    />
                    <FieldDescription>Must be at least {MIN_PASSWORD_LENGTH} characters.</FieldDescription>
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="confirm-new-password">Confirm password</FieldLabel>
                    <Input
                      id="confirm-new-password"
                      type="password"
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      required
                    />
                  </Field>
                  {needsPolicyAcceptance ? (
                    <div className="flex items-start gap-3">
                      <Checkbox
                        id="policies-password"
                        className="mt-0.5"
                        checked={policiesAccepted}
                        onCheckedChange={(value) => setPoliciesAccepted(value === true)}
                      />
                      <label
                        htmlFor="policies-password"
                        className="text-sm leading-relaxed text-muted-foreground cursor-pointer"
                      >
                        I agree to the{' '}
                        <PolicyLink onClick={() => setOpenPolicyId('terms')}>
                          {LEGAL_POLICIES.terms.title}
                        </PolicyLink>
                        ,{' '}
                        <PolicyLink onClick={() => setOpenPolicyId('privacy')}>
                          {LEGAL_POLICIES.privacy.title}
                        </PolicyLink>
                        , and{' '}
                        <PolicyLink onClick={() => setOpenPolicyId('cookies')}>
                          {LEGAL_POLICIES.cookies.title}
                        </PolicyLink>
                        .
                      </label>
                    </div>
                  ) : null}
                  <AuthError message={error} />
                  <Field>
                    <Button
                      type="submit"
                      className="w-full"
                      disabled={
                        !passwordReady ||
                        password !== confirmPassword ||
                        (needsPolicyAcceptance && !policiesAccepted) ||
                        submitting
                      }
                    >
                      {submitting ? <Loader2 className="animate-spin" /> : null}
                      Save password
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
                Your email is confirmed{email ? ` for ${email}` : ''}. Finishing account setup…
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
                Your email is confirmed{email ? ` for ${email}` : ''}. Accept our policies to continue.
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
                      I agree to the{' '}
                      <PolicyLink onClick={() => setOpenPolicyId('terms')}>
                        {LEGAL_POLICIES.terms.title}
                      </PolicyLink>
                      ,{' '}
                      <PolicyLink onClick={() => setOpenPolicyId('privacy')}>
                        {LEGAL_POLICIES.privacy.title}
                      </PolicyLink>
                      , and{' '}
                      <PolicyLink onClick={() => setOpenPolicyId('cookies')}>
                        {LEGAL_POLICIES.cookies.title}
                      </PolicyLink>
                      .
                    </label>
                  </div>
                  <AuthError message={error} />
                  <Field>
                    <Button
                      type="submit"
                      className="w-full"
                      disabled={!policiesAccepted || submitting}
                    >
                      {submitting ? <Loader2 className="animate-spin" /> : null}
                      Continue
                    </Button>
                  </Field>
                </FieldGroup>
              </form>
            </CardContent>
          </>
        )}

        {step === 'signin' && (
          <>
            <CardHeader className="px-5">
              <CardTitle>{invitePreview ? 'Sign in to join your team' : 'Enter your password'}</CardTitle>
              <CardDescription>
                {invitePreview
                  ? `Sign in as ${email} to join ${invitePreview.team_name || 'your team'} at ${invitePreview.org_name || 'your organization'}. You already have an account, so there is no signup.`
                  : `Sign in as ${email}.`}
              </CardDescription>
            </CardHeader>
            <CardContent className="px-5">
              <form onSubmit={handleSubmitPassword}>
                <FieldGroup className="gap-4">
                  <Field>
                    <FieldLabel htmlFor="password">Password</FieldLabel>
                    <Input
                      id="password"
                      type="password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      autoFocus
                      required
                    />
                  </Field>
                  <AuthError message={error} />
                  <Field>
                    <Button type="submit" className="w-full" disabled={!canSubmitSignIn || submitting}>
                      {submitting ? <Loader2 className="animate-spin" /> : null}
                      Sign in
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      className="w-full"
                      disabled={submitting}
                      onClick={handleForgotPassword}
                    >
                      Forgot password?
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
