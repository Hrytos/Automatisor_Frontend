import { useLayoutEffect, useRef } from 'react'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** Space kept between the timeline and the bottom of the visible page area. */
const BOTTOM_GAP = 16

/** The nearest parent that scrolls (the page area under the app header), or null. */
function scrollParent(node) {
  for (let el = node?.parentElement; el; el = el.parentElement) {
    const { overflowY } = getComputedStyle(el)
    if (overflowY === 'auto' || overflowY === 'scroll') return el
  }
  return null
}

/**
 * Keeps the panel inside the visible page area: its height runs from where it starts on screen to
 * BOTTOM_GAP above the bottom of the scrolling page area (the app header, banners and the page
 * padding are not part of it). Measured again on scroll and when the window or the area resizes.
 */
function useFitHeight(ref, enabled) {
  useLayoutEffect(() => {
    const panel = ref.current
    const area = scrollParent(panel)
    if (!enabled || !panel || !area) return undefined
    const fit = () => {
      const bottom = area.getBoundingClientRect().bottom - BOTTOM_GAP
      const top = panel.getBoundingClientRect().top
      panel.style.maxHeight = `${Math.max(120, Math.floor(bottom - top))}px`
    }
    fit()
    area.addEventListener('scroll', fit, { passive: true })
    const observer = new ResizeObserver(fit)
    observer.observe(area)
    return () => {
      area.removeEventListener('scroll', fit)
      observer.disconnect()
    }
  }, [ref, enabled])
}

/**
 * A sticky timeline panel beside the feed: one row per year with its story count.
 * The year being read opens a list of its months (newest first), each with its story count.
 * Clicking a year or a month jumps to its first story.
 */
function FeedTimeline({ years, active, onJump }) {
  const ref = useRef(null)
  useFitHeight(ref, years.length > 0)
  if (!years.length) return null
  const activeYear = active?.slice(0, 4)
  return (
    <nav ref={ref} className="nf-timeline" aria-label="Jump to a year or month">
      <div className="nf-tl-head">
        <span>Timeline</span>
        <button type="button" className="nf-tl-top" onClick={() => onJump(0, years[0].months[0].key)}>
          Latest
        </button>
      </div>
      <ol className="nf-tl-years">
        {years.map((y) => {
          const open = y.year === activeYear
          return (
            <li key={y.year} className={open ? 'open' : undefined}>
              <button
                type="button"
                className="nf-tl-year"
                aria-expanded={open}
                onClick={() => onJump(y.firstIdx, y.months[0].key)}
              >
                <span>{y.year}</span>
                <span className="nf-tl-count">{y.count}</span>
              </button>
              {open ? (
                <ol className="nf-tl-months">
                  {y.months.map((m) => (
                    <li key={m.key}>
                      <button
                        type="button"
                        className={`nf-tl-month${m.key === active ? ' on' : ''}`}
                        aria-current={m.key === active ? 'true' : undefined}
                        onClick={() => onJump(m.firstIdx, m.key)}
                      >
                        <span className="nf-tl-dot" aria-hidden="true" />
                        <span className="nf-tl-month-label">{MONTHS[Number(m.key.slice(5, 7)) - 1]}</span>
                        <span className="nf-tl-count">{m.count}</span>
                      </button>
                    </li>
                  ))}
                </ol>
              ) : null}
            </li>
          )
        })}
      </ol>
    </nav>
  )
}

export default FeedTimeline
