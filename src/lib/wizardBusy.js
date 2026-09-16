import { useSyncExternalStore } from 'react'

/** Tracks which wizard steps have an in-flight AI/save process (survives hidden mounted steps). */
const busySteps = new Set()
const listeners = new Set()

function notifyWizardBusy() {
  listeners.forEach((listener) => listener())
}

export function subscribeWizardBusy(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function isWizardStepBusy(step) {
  const n = Number(step)
  return Number.isFinite(n) && busySteps.has(n)
}

export function setWizardStepBusy(step, isBusy) {
  const n = Number(step)
  if (!Number.isFinite(n)) return
  const before = busySteps.has(n)
  if (isBusy) busySteps.add(n)
  else busySteps.delete(n)
  if (before !== busySteps.has(n)) notifyWizardBusy()
}

export function isWizardBusyExcept(step, ignoreSteps = []) {
  const n = Number(step)
  const ignore = new Set((ignoreSteps || []).map(Number))
  for (const s of busySteps) {
    if (s !== n && !ignore.has(s)) return true
  }
  return false
}

export function isWizardBusy() {
  return busySteps.size > 0
}

/** Subscribe Step 1 (etc.) to hidden Step 2 fit loading for UI locks. */
export function useWizardStepBusy(step) {
  const n = Number(step)
  return useSyncExternalStore(
    subscribeWizardBusy,
    () => isWizardStepBusy(n),
    () => false,
  )
}

/** Any downstream step busy (diagnostics). */
export function isPipelineBusy() {
  return isWizardStepBusy(2) || isWizardStepBusy(3) || isWizardStepBusy(4)
}

export function usePipelineBusy() {
  return useSyncExternalStore(subscribeWizardBusy, () => isPipelineBusy(), () => false)
}

/** Lock Step 1 solution switching only while Step 3/4 AI runs — not Step 2 fit entry/research. */
export function isUpstreamSolutionLocked() {
  return isWizardStepBusy(3) || isWizardStepBusy(4)
}

export function useUpstreamSolutionLocked() {
  return useSyncExternalStore(subscribeWizardBusy, () => isUpstreamSolutionLocked(), () => false)
}
