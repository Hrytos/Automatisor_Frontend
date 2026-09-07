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
  requestAccessWithPassword,
  resendSignupConfirmation,
  signInWithPassword,
  signOut,
} from './api/auth.js'
import { findOrgByDomain, submitSignupRequest } from './api/signup.js'
import { acceptUserPolicies, lookupUserAccess, refreshCurrentAbmUser } from './lib/abmUser.js'
import { companyDomainError, normalizeCompanyDomain } from './lib/companyDomain.js'
import { workEmailError } from './lib/workEmail.js'
import { LEGAL_POLICIES } from './legal/policyContent.js'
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

function AuthPage({ onAuthenticated, initialEmail = '', onAuthInProgressChange }) {
  const [step, setStep] = useState('email')
  const [email, setEmail] = useState(initialEmail)
  const [firstName, setFirstName] = useState('')
  const [lastName, setLastName] = useState('')
  const [companyName, setCompanyName] = useState('')
  const [companyDomain, setCompanyDomain] = useState('')
  const [existingOrg, setExistingOrg] = useState(null)
  const [lookingUpOrg, setLookingUpOrg] = useState(false)
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [checkingEmail, setCheckingEmail] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState(null)
  const [policiesAccepted, setPoliciesAccepted] = useState(false)
  const [openPolicyId, setOpenPolicyId] = useState(null)
  const [resending, setResending] = useState(false)
  const [resent, setResent] = useState(false)

  const openPolicy = openPolicyId ? LEGAL_POLICIES[openPolicyId] : null
  const isSignUp = step === 'signup'
  const passwordReady = password.length >= MIN_PASSWORD_LENGTH
  const confirmReady = !isSignUp || password === confirmPassword
  const canSubmitPassword = passwordReady && confirmReady && (!isSignUp || policiesAccepted)

  useEffect(() => {
    if (initialEmail) setEmail(initialEmail)
  }, [initialEmail])

  const finishLogin = (user) => {
    onAuthenticated?.(user)
  }

  const completeAfterSession = async ({ isNewRequest } = {}) => {
    if (isNewRequest) {
      await submitSignupRequest({
        email: email.trim(),
        firstName,
        lastName,
        companyName: existingOrg?.company_name || companyName,
        companyDomain,
      })
    }
    const user = await refreshCurrentAbmUser()
    if (!user) {
      setError('This login has no Automatisor account. Sign up to continue.')
      onAuthInProgressChange?.(false)
      return
    }
    if (isNewRequest && !user.user_verified) {
      if (!policiesAccepted) {
        setError('Please accept the policies to continue.')
        onAuthInProgressChange?.(false)
        return
      }
      const verified = await acceptUserPolicies()
      finishLogin(verified)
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
      if (access?.exists && access.email_verified === false && !access.access_enabled) {
        setStep('check-email')
      } else if (access?.exists) {
        setStep('signin')
      } else {
        setStep('details')
      }
    } catch (err) {
      setError(err.message)
    } finally {
      setCheckingEmail(false)
    }
  }

  const lookupOrg = async (rawDomain) => {
    const domainError = companyDomainError(rawDomain)
    if (domainError) {
      setExistingOrg(null)
      return
    }
    setLookingUpOrg(true)
    try {
      const org = await findOrgByDomain(rawDomain)
      setExistingOrg(org)
      if (org?.company_name) setCompanyName(org.company_name)
    } catch (err) {
      console.warn('[signup] Org lookup failed', err)
      setExistingOrg(null)
    } finally {
      setLookingUpOrg(false)
    }
  }

  const handleContinueDetails = (event) => {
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
    if (!existingOrg && !companyName.trim()) {
      setError('Enter the organization name.')
      return
    }
    setError(null)
    setStep('signup')
  }

  const handleSubmitPassword = async (event) => {
    event?.preventDefault()
    if (!passwordReady) {
      setError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`)
      return
    }
    if (isSignUp && password !== confirmPassword) {
      setError('Passwords do not match.')
      return
    }
    if (isSignUp && !policiesAccepted) {
      setError('Please accept the policies to continue.')
      return
    }

    setSubmitting(true)
    setError(null)
    onAuthInProgressChange?.(true)
    try {
      const existingSession = await getSession()
      if (existingSession) await signOut()
      if (isSignUp) {
        const result = await requestAccessWithPassword(email.trim(), password)
        await submitSignupRequest({
          email: email.trim(),
          firstName,
          lastName,
          companyName: existingOrg?.company_name || companyName,
          companyDomain,
        })
        if (result.needsEmailConfirmation || !result.session) {
          setResent(false)
          setStep('check-email')
          onAuthInProgressChange?.(false)
          return
        }
        await completeAfterSession({ isNewRequest: false })
        return
      }
      await signInWithPassword(email.trim(), password)
      await completeAfterSession({ isNewRequest: false })
    } catch (err) {
      if (isEmailNotConfirmedError(err)) {
        setResent(false)
        setStep('check-email')
        onAuthInProgressChange?.(false)
        return
      }
      setError(err.message)
      onAuthInProgressChange?.(false)
    } finally {
      setSubmitting(false)
    }
  }

  const handleResendConfirmation = async () => {
    setResending(true)
    setError(null)
    try {
      await resendSignupConfirmation(email.trim())
      setResent(true)
    } catch (err) {
      setError(err.message)
    } finally {
      setResending(false)
    }
  }

  const handleChangeEmail = () => {
    setStep('email')
    setPassword('')
    setConfirmPassword('')
    setPoliciesAccepted(false)
    setExistingOrg(null)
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
              <CardDescription>
                Sign up as {email}. Organizations are matched by company website.
              </CardDescription>
            </CardHeader>
            <CardContent className="px-5">
              <form onSubmit={handleContinueDetails}>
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
                      onChange={(e) => {
                        setCompanyDomain(e.target.value)
                        setExistingOrg(null)
                      }}
                      onBlur={() => lookupOrg(companyDomain)}
                      required
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="company-name">Company name</FieldLabel>
                    <Input
                      id="company-name"
                      placeholder="Acme"
                      value={existingOrg?.company_name || companyName}
                      disabled={!!existingOrg}
                      onChange={(e) => setCompanyName(e.target.value)}
                      required={!existingOrg}
                    />
                    {lookingUpOrg ? <FieldDescription>Checking website…</FieldDescription> : null}
                    {existingOrg ? (
                      <FieldDescription>
                        You&apos;ll join {existingOrg.company_name}. Organization already exist.
                      </FieldDescription>
                    ) : null}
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

        {step === 'check-email' && (
          <>
            <CardHeader className="px-5">
              <CardTitle>Check your email</CardTitle>
              <CardDescription>
                We sent a confirmation link to {email}. Confirm the address to finish signing up.
                After that you can sign in; access is enabled once we approve it.
              </CardDescription>
            </CardHeader>
            <CardContent className="px-5">
              <FieldGroup className="gap-4">
                {resent ? (
                  <FieldDescription>Link sent again. Check your inbox and spam folder.</FieldDescription>
                ) : null}
                <AuthError message={error} />
                <Field>
                  <Button
                    type="button"
                    className="w-full"
                    disabled={resending}
                    onClick={handleResendConfirmation}
                  >
                    {resending ? <Loader2 className="animate-spin" /> : null}
                    Resend confirmation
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

        {(step === 'signup' || step === 'signin') && (
          <>
            <CardHeader className="px-5">
              <CardTitle>{isSignUp ? 'Create your password' : 'Enter your password'}</CardTitle>
              <CardDescription>
                {isSignUp ? (
                  <>
                    Sign up as {email}
                    {normalizeCompanyDomain(companyDomain)
                      ? ` at ${normalizeCompanyDomain(companyDomain)}`
                      : ''}
                    . If this email already has a login, use that password.
                  </>
                ) : (
                  <>Sign in as {email}.</>
                )}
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
                    {isSignUp ? (
                      <FieldDescription>Must be at least {MIN_PASSWORD_LENGTH} characters.</FieldDescription>
                    ) : null}
                  </Field>
                  {isSignUp ? (
                    <Field>
                      <FieldLabel htmlFor="confirm-password">Confirm password</FieldLabel>
                      <Input
                        id="confirm-password"
                        type="password"
                        value={confirmPassword}
                        onChange={(e) => setConfirmPassword(e.target.value)}
                        required
                      />
                    </Field>
                  ) : null}
                  {isSignUp ? (
                    <div className="flex items-start gap-3">
                      <Checkbox
                        id="policies"
                        className="mt-0.5"
                        checked={policiesAccepted}
                        onCheckedChange={(value) => setPoliciesAccepted(value === true)}
                      />
                      <label
                        htmlFor="policies"
                        className="text-sm leading-relaxed text-muted-foreground cursor-pointer"
                      >
                        By signing up, you agree to the{' '}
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
                    <Button type="submit" className="w-full" disabled={!canSubmitPassword || submitting}>
                      {submitting ? <Loader2 className="animate-spin" /> : null}
                      {isSignUp ? 'Sign up' : 'Sign in'}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      className="w-full"
                      onClick={isSignUp ? () => setStep('details') : handleChangeEmail}
                    >
                      <ArrowLeft />
                      {isSignUp ? 'Back' : 'Use a different email'}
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
