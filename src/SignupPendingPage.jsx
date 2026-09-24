import { AuthShell } from './components/auth/auth-shell.jsx'
import { Button } from './components/ui/button.jsx'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './components/ui/card.jsx'
import { Field, FieldGroup } from './components/ui/field.jsx'
import { signOut } from './api/auth.js'

function SignupPendingPage({ email }) {
  return (
    <AuthShell>
      <Card className="gap-4 py-5">
        <CardHeader className="px-5">
          <CardTitle>Access pending approval</CardTitle>
          <CardDescription>
            Setup is complete
            {email ? ` for ${email}` : ''}. Your account is waiting for Automatisor to enable full app
            access. You can sign out and return later — we will not email you again for this step.
          </CardDescription>
        </CardHeader>
        <CardContent className="px-5">
          <FieldGroup>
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

export default SignupPendingPage
