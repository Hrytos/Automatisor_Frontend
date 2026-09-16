import { AuthShell } from './components/auth/auth-shell.jsx'
import { Button } from './components/ui/button.jsx'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './components/ui/card.jsx'
import { Field, FieldGroup } from './components/ui/field.jsx'
import { signOut } from './api/auth.js'

function TrialExpiredPage({ email, planName = 'Free Trial' }) {
  return (
    <AuthShell>
      <Card className="gap-4 py-5">
        <CardHeader className="px-5">
          <CardTitle>Your {planName} has ended</CardTitle>
          <CardDescription>
            {email ? `The trial for ${email} is over. ` : ''}
            Subscribe to Starter to continue using Automatisor.
          </CardDescription>
        </CardHeader>
        <CardContent className="px-5">
          <FieldGroup>
            <Field>
              <Button type="button" className="w-full" disabled>
                Upgrade to Starter (coming soon)
              </Button>
            </Field>
            <Field>
              <Button
                type="button"
                variant="outline"
                className="w-full"
                onClick={() => signOut().catch((err) => console.error('Failed to log out', err))}
              >
                Sign out
              </Button>
            </Field>
          </FieldGroup>
        </CardContent>
      </Card>
    </AuthShell>
  )
}

export default TrialExpiredPage
