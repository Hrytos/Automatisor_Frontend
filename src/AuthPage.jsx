import { useEffect, useState } from 'react'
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
  sendPasswordReset,
  signInWithPassword,
  signOut,
  updatePassword,
} from './api/auth.js'
import { sendRequestReceivedEmail, submitSignupRequest } from './api/signup.js'
import {
  acceptUserPolicies,
  getCurrentAbmUser,
  markEmailVerified,
  lookupUserAccess,
  refreshCurrentAbmUser,
} from './lib/abmUser.js'
import { companyDomainError } from './lib/companyDomain.js'
import { workEmailError } from './lib/workEmail.js'
import { clearPendingPasswordSetup } from './lib/pendingPasswordSetup.js'
import { getPolicyVersions, LEGAL_POLICIES } from './legal/policyContent.js'
import PolicyDocument from './legal/PolicyDocument.jsx'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const MIN_PASSWORD_LENGTH = 8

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
}) {
  const [step, setStep] = useState(passwordRecovery ? 'new-password' : 'email')
  const [email, setEmail] = useState(initialEmail)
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

  const finishLogin = (user) => {
    onAuthenticated?.(user)
  }

  const completeAfterSession = async () => {
    const user = await refreshCurrentAbmUser()
    if (!user) {
      setError('This login has no Automatisor account. Sign up to continue.')
      onAuthInProgressChange?.(false)
      return
    }
    finishLogin(user)
  }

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
      if (access?.exists && !access.access_enabled) setStep('request-received')
      else if (access?.exists) setStep('signin')
      else setStep('details')
    } catch (err) {
      setError(err.message)
    } finally {
      setCheckingEmail(false)
    }
  }

  const handleSubmitDetails = async (event) => {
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

    setSubmitting(true)
    setError(null)
    try {
      await submitSignupRequest({
        email: email.trim(),
        firstName,
        lastName,
        companyName,
        companyDomain,
      })
      try {
        await sendRequestReceivedEmail(email.trim())
      } catch (mailErr) {
        console.warn('[signup] Request received email failed:', mailErr.message)
      }
      setResent(false)
      setStep('request-received')
    } catch (err) {
      setError(err.message)
    } finally {
      setSubmitting(false)
    }
  }

  const handleSubmitPassword = async (event) => {
    event?.preventDefault()
    if (!passwordReady) {
      setError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`)
      return
    }

    setSubmitting(true)
    setError(null)
    onAuthInProgressChange?.(true)
    try {
      const existingSession = await getSession()
      if (existingSession) await signOut()
      await signInWithPassword(email.trim(), password)
      await completeAfterSession()
    } catch (err) {
      if (isEmailNotConfirmedError(err)) {
        setError('This account is not ready to sign in yet. Check your email for the set-password link.')
        onAuthInProgressChange?.(false)
        return
      }
      setError(err.message)
      onAuthInProgressChange?.(false)
    } finally {
      setSubmitting(false)
    }
  }

  const handleResendRequestEmail = async () => {
    setResending(true)
    setError(null)
    try {
      await sendRequestReceivedEmail(email.trim())
      setResent(true)
    } catch (err) {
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
      if (access?.exists && !access.access_enabled) {
        setError('Your account is not approved yet. You will receive a set-password email after approval.')
        return
      }
      const existingSession = await getSession()
      if (existingSession) await signOut()
      await sendPasswordReset(email.trim())
      setResent(false)
      setStep('reset-sent')
    } catch (err) {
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
      if (needsPolicyAcceptance) {
        try {
          await markEmailVerified()
        } catch (err) {
          console.warn('[auth] Failed to mark email verified', err)
        }
      }
      clearPendingPasswordSetup()
      await completeAfterSession()
    } catch (err) {
      setError(err.message)
      onAuthInProgressChange?.(false)
    } finally {
      setSubmitting(false)
    }
  }

  const handleChangeEmail = () => {
    setStep('email')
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
              <CardDescription>Sign up as {email}.</CardDescription>
            </CardHeader>
            <CardContent className="px-5">
              <form onSubmit={handleSubmitDetails}>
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
                  <p className="text-sm leading-relaxed text-muted-foreground">
                    By proceeding further, you acknowledge our{' '}
                    <PolicyLink onClick={() => setOpenPolicyId('privacy')}>
                      Privacy Policy
                    </PolicyLink>{' '}
                    governs how we handle this information, and our{' '}
                    <PolicyLink onClick={() => setOpenPolicyId('cookies')}>
                      Cookie Policy
                    </PolicyLink>{' '}
                    describes how we use cookies.
                  </p>
                  <AuthError message={error} />
                  <Field>
                    <Button
                      type="submit"
                      className="w-full"
                      disabled={submitting}
                    >
                      {submitting ? <Loader2 className="animate-spin" /> : null}
                      Sign up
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

        {step === 'request-received' && (
          <>
            <CardHeader className="px-5">
              <CardTitle>Request received</CardTitle>
              <CardDescription>
                We received your request{email ? ` for ${email}` : ''}. We will email you once your
                account is approved so you can set a password and sign in.
              </CardDescription>
            </CardHeader>
            <CardContent className="px-5">
              <FieldGroup className="gap-4">
                {resent ? (
                  <FieldDescription>Email sent again. Check your inbox and spam folder.</FieldDescription>
                ) : null}
                <AuthError message={error} />
                <Field>
                  <Button
                    type="button"
                    className="w-full"
                    disabled={resending}
                    onClick={handleResendRequestEmail}
                  >
                    {resending ? <Loader2 className="animate-spin" /> : null}
                    Resend email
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

        {step === 'signin' && (
          <>
            <CardHeader className="px-5">
              <CardTitle>Enter your password</CardTitle>
              <CardDescription>Sign in as {email}.</CardDescription>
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
