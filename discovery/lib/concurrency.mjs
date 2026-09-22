/**
 * Run async work over items with a fixed concurrency cap.
 *
 * The Python pipeline checks candidates one at a time, which is the single
 * biggest reason a run takes minutes. Same checks, run N at a time.
 */
export async function mapWithConcurrency(items, concurrency, fn) {
  const list = items || []
  if (!list.length) return []
  const limit = Math.max(1, Math.min(concurrency, list.length))
  const results = new Array(list.length)
  let nextIndex = 0

  async function worker() {
    while (nextIndex < list.length) {
      const index = nextIndex
      nextIndex += 1
      results[index] = await fn(list[index], index)
    }
  }

  await Promise.all(Array.from({ length: limit }, () => worker()))
  return results
}
