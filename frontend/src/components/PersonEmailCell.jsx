import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { Input, message } from 'antd'

export function isPlausibleEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value || '').trim())
}

const PersonEmailCell = forwardRef(function PersonEmailCell({ value, onSave }, ref) {
  const [draft, setDraft] = useState(value || '')
  const [focused, setFocused] = useState(false)
  // True while a save is running. The typed text must stay on screen until the save ends.
  const savingRef = useRef(false)
  const lastSavedRef = useRef(String(value || '').trim())

  useEffect(() => {
    if (focused || savingRef.current) return
    lastSavedRef.current = String(value || '').trim()
    setDraft(value || '')
  }, [value, focused])

  const commit = useCallback(async () => {
    const next = draft.trim()
    if (next === lastSavedRef.current) return
    if (next && !isPlausibleEmail(next)) {
      message.warning('Enter a valid email')
      setDraft(lastSavedRef.current)
      return
    }
    savingRef.current = true
    try {
      await onSave(next)
      lastSavedRef.current = next
    } catch {
      // The parent shows the error message and rolls its own state back.
      setDraft(lastSavedRef.current)
    } finally {
      savingRef.current = false
    }
  }, [draft, onSave])

  useImperativeHandle(
    ref,
    () => ({
      flush: () => commit(),
    }),
    [commit],
  )

  return (
    <Input
      size="small"
      value={draft}
      placeholder="name@company.com"
      onChange={(event) => setDraft(event.target.value)}
      onFocus={() => setFocused(true)}
      onBlur={() => {
        setFocused(false)
        void commit()
      }}
      onPressEnter={(event) => event.currentTarget.blur()}
    />
  )
})

export default PersonEmailCell
