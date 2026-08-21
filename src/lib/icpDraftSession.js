import { useSyncExternalStore } from 'react'

export const initialIcpDraftSession = {
  segmentName: '',
  criteria: '',
  showResults: false,
  matchingResults: [],
  matching: false,
  matchError: null,
  saving: false,
}

let draft = { ...initialIcpDraftSession }
const listeners = new Set()

export function getIcpDraftSession() {
  return draft
}

export function subscribeIcpDraftSession(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function patchIcpDraftSession(partial) {
  draft = { ...draft, ...partial }
  listeners.forEach((listener) => listener())
}

export function resetIcpDraftSession() {
  draft = { ...initialIcpDraftSession }
  listeners.forEach((listener) => listener())
}

export function useIcpDraftSession() {
  return useSyncExternalStore(subscribeIcpDraftSession, getIcpDraftSession, getIcpDraftSession)
}
