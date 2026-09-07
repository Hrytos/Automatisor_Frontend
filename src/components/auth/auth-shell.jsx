import iconLogo from '../../assets/automatisor-logo-short.png'
import wordmarkLogo from '../../assets/automatisor-wordmark.png'
import { cn } from '@/lib/utils'

export function AuthShell({ children, className }) {
  return (
    <div className="flex min-h-svh flex-col items-center bg-muted p-4 md:p-6">
      <div className={cn('my-auto flex w-full max-w-sm flex-col gap-4', className)}>
        <div className="flex items-center justify-center gap-2">
          <img src={iconLogo} alt="Automatisor" className="h-7 w-auto" />
          <img src={wordmarkLogo} alt="automatisor" className="h-[18px] w-auto" />
        </div>
        {children}
      </div>
    </div>
  )
}
