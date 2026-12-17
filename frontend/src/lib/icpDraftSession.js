import { useSyncExternalStore } from 'react'

export const initialIcpDraftSession = {
  phase: 'input',
  segmentName: '',
  criteria: '',
  answers: {},
  questions: [],
  reading: '',
  collectedAnswers: [],
  conflict: null,
  conflictAnswer: {},
  progressLog: [],
  progressStatus: '',
  resolvedCriteria: '',
  criteriaDisplay: null,
  criteriaDisplayFor: '',
  criteriaDisplayLoading: false,
  matchingResults: [],
  matching: false,
  matchError: null,
  saving: false,
  corpusSites: 0,
  corpusAccounts: 0,
  activeFits: { High: true, Medium: true, Low: true },
}

let draft = { ...initialIcpDraftSession, activeFits: { High: true, Medium: true, Low: true } }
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
