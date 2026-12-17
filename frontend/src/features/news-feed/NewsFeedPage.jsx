import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Alert, Button, Empty, Input, Segmented, Spin, Tag, Tooltip, Typography } from 'antd'
import { AppstoreOutlined, UnorderedListOutlined } from '@ant-design/icons'
import { USER_LOCATION_CHANGED } from '../../lib/abmUser.js'
import { capture } from '../../lib/analytics.js'
import { loadNewsFeed, loadTeamListKey, teamListKey } from '../../api/newsFeed.js'
import { GROUPS } from './categories.js'
import { buildTimeline, marketPosts, matchesGroups, monthKey, placePoints, sitePoints } from './feedModel.js'
import { cleanZip, zipLocator } from './zipLocation.js'
import NewsFeedPost from './NewsFeedPost.jsx'
import NewsListItem from './NewsListItem.jsx'
import FeedTimeline from './FeedTimeline.jsx'
import { NewsActionsProvider } from './NewsActions.jsx'
import './newsFeed.css'

const { Title, Text } = Typography

const PAGE = 12
// Two ways to show a story: two cards side by side, or a news list row.
const VIEWS = [
  { value: 'cards', icon: <AppstoreOutlined />, label: 'Cards' },
  { value: 'list', icon: <UnorderedListOutlined />, label: 'List' },
]

// The zip typed in the toolbar, kept in this browser so the page opens where it was left.
const ZIP_KEY = 'newsFeed.zip'
// With no zip typed and none on the profile: downtown Atlanta, Georgia.
const DEFAULT_ZIP = '30303'

const stored = {
  get(key) {
    try {
      return localStorage.getItem(key) || ''
    } catch {
      return ''
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(key, value)
    } catch {
      /* private window: the choice is not remembered */
    }
  },
}

/** Market Watch: news about the team's accounts and facilities, and facilities near the user's zip code, latest first. */
function NewsFeedPageBody({ isActive, reloadRef }) {
  const [data, setData] = useState(null)
  const [locate, setLocate] = useState(null)
  const [error, setError] = useState(null)
  const [loading, setLoading] = useState(false)
  const [groups, setGroups] = useState(() => new Set())
  const [shown, setShown] = useState(PAGE)
  const [view, setView] = useState(() => (stored.get('newsFeed.view') === 'list' ? 'list' : 'cards'))
  const sentinelRef = useRef(null)
  const feedRef = useRef(null)
  const [activeMonth, setActiveMonth] = useState(null)
  const [jumpTo, setJumpTo] = useState(null)
  const startedRef = useRef(false)

  const load = useCallback(() => {
    setLoading(true)
    setError(null)
    Promise.all([loadNewsFeed(), zipLocator()])
      .then(([feed, locator]) => {
        setData(feed)
        setLocate(() => locator)
      })
      .catch((err) => {
        console.error('Failed to load Market Watch', err)
        setError(err.message || 'Failed to load Market Watch')
      })
      .finally(() => setLoading(false))
  }, [])

  useEffect(() => {
    if (reloadRef) reloadRef.current = load
  }, [reloadRef, load])

  useEffect(() => {
    if (!isActive || startedRef.current) return
    startedRef.current = true
    load()
  }, [isActive, load])

  // Opened again: when the team's accounts or facilities changed since the last load (added or
  // removed on Accounts, Facilities, Discover, a CSV upload, or by a teammate), load again. The
  // stories on screen stay until the new ones arrive.
  const dataRef = useRef(null)
  dataRef.current = data
  useEffect(() => {
    if (!isActive || !dataRef.current) return undefined
    let cancelled = false
    loadTeamListKey()
      .then((key) => {
        if (!cancelled && dataRef.current && key !== teamListKey(dataRef.current.team)) load()
      })
      .catch((err) => console.warn('[news feed] could not check the team list', err))
    return () => {
      cancelled = true
    }
  }, [isActive, load])

  // A new zip on the Profile page: load again the next time this page is open ("Near you" moves).
  // "Near" is around one zip: the one typed in the toolbar (kept in this browser), else the one
  // on the profile (automatisor_user.zip_code), else DEFAULT_ZIP (Atlanta).
  const [typedZip, setTypedZip] = useState(() => cleanZip(stored.get(ZIP_KEY)))

  // A new zip on the Profile page also wins over the one typed here before.
  useEffect(() => {
    const stale = () => {
      startedRef.current = false
      stored.set(ZIP_KEY, '')
      setTypedZip('')
    }
    window.addEventListener(USER_LOCATION_CHANGED, stale)
    return () => window.removeEventListener(USER_LOCATION_CHANGED, stale)
  }, [])

  const activeZip = cleanZip(typedZip) || cleanZip(data?.userZip) || DEFAULT_ZIP
  const origin = useMemo(() => (locate && activeZip ? locate(activeZip) : null), [activeZip, locate])
  const changeZip = useCallback((zip) => {
    stored.set(ZIP_KEY, zip)
    setTypedZip(zip)
    capture('market watch zip changed', { cleared: !zip })
  }, [])
  const points = useMemo(() => (data && locate ? sitePoints(data, locate) : null), [data, locate])
  // Local stories (no account) are placed by the zip on the article.
  const storyPoints = useMemo(() => (data && locate ? placePoints(data, locate) : null), [data, locate])
  const base = useMemo(
    () => (data ? marketPosts(data, points, origin, storyPoints || undefined) : []),
    [data, points, origin, storyPoints],
  )
  const posts = useMemo(() => base.filter((post) => matchesGroups(post, groups)), [base, groups])

  // A new list starts at the top with one page of posts.
  useEffect(() => setShown(PAGE), [groups])

  useEffect(() => {
    const el = sentinelRef.current
    if (!el || shown >= posts.length) return undefined
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting) setShown((n) => n + PAGE)
      },
      { rootMargin: '600px 0px' },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [posts.length, shown])

  const timeline = useMemo(() => buildTimeline(posts), [posts])

  // Timeline click: load enough stories to include the target, then scroll to it.
  const jump = (idx, month) => {
    setActiveMonth(month)
    setShown((n) => (idx < n ? n : Math.ceil((idx + 1) / PAGE) * PAGE))
    setJumpTo(idx)
  }

  useEffect(() => {
    if (jumpTo == null) return
    const el = feedRef.current?.querySelector(`[data-idx="${jumpTo}"]`)
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' })
      setJumpTo(null)
    }
  }, [jumpTo, shown])

  // The month being read: the story nearest the top of the screen.
  useEffect(() => {
    const root = feedRef.current
    if (!root) return
    const seen = new Map()
    const observer = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const i = Number(e.target.dataset.idx)
          if (e.isIntersecting) seen.set(i, e.target.dataset.month)
          else seen.delete(i)
        }
        if (seen.size) setActiveMonth(seen.get(Math.min(...seen.keys())))
      },
      { rootMargin: '0px 0px -70% 0px' },
    )
    root.querySelectorAll('.nf-item').forEach((el) => observer.observe(el))
    return () => observer.disconnect()
  }, [posts, shown, view])

  const changeView = (value) => {
    setView(value)
    stored.set('newsFeed.view', value)
  }

  const toggleGroup = (key, checked) => {
    setGroups((current) => {
      const next = new Set(current)
      if (checked) next.add(key)
      else next.delete(key)
      return next
    })
  }

  const visible = posts.slice(0, shown)

  return (
    <div className="nf-page">
      <Title level={3} style={{ marginBottom: 4 }}>
        Market Watch
      </Title>
      <Text type="secondary" className="nf-subtitle">
        News about your target accounts, facilities, and warehousing events.
      </Text>

      <div className="nf-toolbar">
        <div className="nf-filters">
          <Text type="secondary" style={{ fontSize: 12 }}>
            Signals
          </Text>
          {GROUPS.map(({ key, label, question }) => (
            <Tooltip key={key} title={question}>
              <Tag.CheckableTag checked={groups.has(key)} onChange={(checked) => toggleGroup(key, checked)}>
                {label}
              </Tag.CheckableTag>
            </Tooltip>
          ))}
        </div>
        <span className="nf-toolbar-divider" aria-hidden="true" />
        <span className="nf-near">
          <Text type="secondary" style={{ fontSize: 12 }}>
            Add a Zip Code
          </Text>
          <ZipBox zip={activeZip} locate={locate} onChange={changeZip} />
        </span>
        <span className="nf-toolbar-divider" aria-hidden="true" />
        <Segmented options={VIEWS} value={view} onChange={changeView} />
      </div>

      {error ? (
        <Alert type="error" showIcon message={error} action={<Button onClick={load}>Try again</Button>} />
      ) : null}

      {loading && !data ? (
        <div className="nf-center">
          <Spin />
        </div>
      ) : null}

      {data && !error ? (
        <div className="nf-feed-row">
          <div className="nf-feed" ref={feedRef}>
            {visible.length ? (
              visible.map((post, i) => (
                <Fragment key={post.key}>
                  {i === 0 || visible[i - 1].section !== post.section ? (
                    <div className="nf-section">{post.section}</div>
                  ) : null}
                  <div className="nf-item" data-idx={i} data-month={monthKey(post.article.date)}>
                    {view === 'list' ? <NewsListItem post={post} /> : <NewsFeedPost post={post} />}
                  </div>
                </Fragment>
              ))
            ) : (
              <EmptyFeed data={data} filtered={groups.size > 0} />
            )}
            {shown < posts.length ? (
              <div ref={sentinelRef} className="nf-center">
                <Spin size="small" />
              </div>
            ) : visible.length ? (
              <div className="nf-end">You reached the end of the feed.</div>
            ) : null}
          </div>
          <FeedTimeline years={timeline} active={activeMonth} onJump={jump} />
        </div>
      ) : null}
    </div>
  )
}

/**
 * The zip "near" is around, as a small text box next to the Cards / List switch. Enter or leaving the box uses
 * it; only US zip codes are taken (one in the Census zip file). Emptying it goes back to the
 * profile zip, or DEFAULT_ZIP (Atlanta).
 */
function ZipBox({ zip, locate, onChange }) {
  const [draft, setDraft] = useState(zip)
  const [invalid, setInvalid] = useState(false)
  useEffect(() => {
    setDraft(zip)
    setInvalid(false)
  }, [zip])

  const apply = () => {
    const value = draft.trim()
    if (value === zip) return setInvalid(false)
    if (!value) return onChange('')
    const point = /^\d{5}$/.test(value) && locate ? locate(value) : null
    if (!point || point.approximate) return setInvalid(true)
    setInvalid(false)
    return onChange(value)
  }

  return (
    <Tooltip open={invalid} title="Enter a US zip code" placement="bottom">
      <Input
        size="small"
        className="nf-zip-input"
        aria-label="Zip code"
        placeholder="Zip code"
        inputMode="numeric"
        maxLength={5}
        status={invalid ? 'error' : undefined}
        value={draft}
        onChange={(event) => {
          setDraft(event.target.value.replace(/\D/g, ''))
          setInvalid(false)
        }}
        onPressEnter={(event) => {
          apply()
          event.currentTarget.blur()
        }}
        onBlur={apply}
      />
    </Tooltip>
  )
}

function EmptyFeed({ data, filtered }) {
  let description = 'No news matches these signals.'
  if (!filtered) {
    description =
      data.team.accountIds.size || data.team.siteIds.size || data.userZip
        ? 'No news yet about your accounts, your facilities or facilities near you.'
        : 'Add accounts or facilities, or a zip code above, to see news here.'
  }
  return (
    <div className="nf-empty">
      <Empty description={description} />
    </div>
  )
}

/** The page, with the calls to action (Add account, Save, Research) shared by all its stories. */
function NewsFeedPage(props) {
  // After Add account, Save or Research the feed loads again: the story is the team's now ("Your account").
  const reloadRef = useRef(null)
  const reload = useCallback(() => reloadRef.current?.(), [])
  return (
    <NewsActionsProvider onChanged={reload}>
      <NewsFeedPageBody {...props} reloadRef={reloadRef} />
    </NewsActionsProvider>
  )
}

export default NewsFeedPage
