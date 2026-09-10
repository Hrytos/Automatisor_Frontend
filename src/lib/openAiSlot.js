/** Shared cap on in-flight OpenAI proxy requests (avoids 503 overload). */
const MAX_IN_FLIGHT = 2

let active = 0
const waitQueue = []

function releaseSlot() {
  active = Math.max(0, active - 1)
  const next = waitQueue.shift()
  if (next) {
    active += 1
    next(releaseSlot)
  }
}

function acquireSlot() {
  return new Promise((resolve) => {
    if (active < MAX_IN_FLIGHT) {
      active += 1
      resolve(releaseSlot)
    } else {
      waitQueue.push(resolve)
    }
  })
}

/** Run one OpenAI request; queues when the global cap is reached. */
export async function withOpenAiSlot(fn) {
  const release = await acquireSlot()
  try {
    return await fn()
  } finally {
    release()
  }
}
