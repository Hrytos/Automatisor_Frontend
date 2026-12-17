import { useState } from 'react'
import { ExportOutlined } from '@ant-design/icons'
import { valueText, vendorText } from './categories.js'
import { dateLabel, isWebUrl, milesLabel, reasonLabel } from './feedModel.js'
import { NewsActions } from './NewsActions.jsx'

const place = (site) => [site?.city, site?.state].filter(Boolean).join(', ')

/** The name in the header: the company, or the town of a local story that names no company. */
export const whoName = (article) =>
  article.company || (article.place?.city ? `${article.place.city} news` : 'Unknown company')

function initialOf(name) {
  return (String(name || '').match(/[A-Za-z0-9]/) || ['?'])[0].toUpperCase()
}

function CoverLogo({ account, name }) {
  const [failed, setFailed] = useState(false)
  return (
    <span className="nf-cover-logo" aria-hidden="true">
      {account?.logo && !failed ? (
        <img src={account.logo} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} />
      ) : (
        initialOf(name)
      )}
    </span>
  )
}

export function Logo({ account, name }) {
  const [failed, setFailed] = useState(false)
  if (account?.logo && !failed) {
    return (
      <span className="nf-avatar">
        <img src={account.logo} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} />
      </span>
    )
  }
  return <span className="nf-avatar nf-avatar-initial">{initialOf(name)}</span>
}

/** "Facility · Columbus, OH · 12 mi" and similar, under the company name. Company-wide news has none. */
function whereLine(post) {
  if (post.kind === 'company') return []
  const miles = milesLabel(post.miles)
  if (post.kind === 'place') {
    const kind = post.article.place?.street ? 'Facility' : 'Local news'
    return [kind, place(post.article.place), miles].filter(Boolean)
  }
  return ['Facility', place(post.site), miles].filter(Boolean)
}

function signalPhrase(signal) {
  return [valueText(signal), vendorText(signal.vendor)].filter(Boolean).join(' · ')
}

function CoverSlide({ post }) {
  const { article } = post
  const link = isWebUrl(article.url) ? article.url : undefined
  // The article's own photo, when we have one. A broken photo falls back to the navy cover.
  const [photoFailed, setPhotoFailed] = useState(false)
  const photo = article.image && !photoFailed ? article.image : ''
  return (
    <a className={`nf-cover${photo ? ' nf-cover-photo' : ''}`} href={link} target="_blank" rel="noopener noreferrer">
      {photo ? (
        <img
          className="nf-cover-img"
          src={photo}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setPhotoFailed(true)}
          // A tiny picture (an icon or thumbnail) looks blurry when stretched over the cover.
          onLoad={(event) => {
            if (event.currentTarget.naturalWidth < 300) setPhotoFailed(true)
          }}
        />
      ) : null}
      <CoverLogo account={post.account} name={whoName(article)} />
      <span className="nf-cover-text">
        <span className="nf-cover-source">{article.host || 'News'}</span>
        <span className="nf-cover-title">{article.title || article.url}</span>
        <span className="nf-cover-tags">
          {article.signals.map((signal) => (
            <span key={signal.name} className="nf-cover-tag">
              {signal.label}
            </span>
          ))}
        </span>
      </span>
    </a>
  )
}

/** One signal as a small chip. The article sentence behind it shows on hover. */
export function SignalChip({ signal }) {
  const phrase = signalPhrase(signal)
  return (
    <span className="nf-chip" title={signal.text || undefined}>
      <span className="nf-chip-name">{signal.label}</span>
      {phrase ? <span className="nf-muted"> · {phrase}</span> : null}
    </span>
  )
}

/** Grey links to the same story on other sites. */
export function AlsoIn({ links }) {
  if (!links?.length) return null
  return (
    <div className="nf-also">
      <span>Seen in</span>
      {links.map((link) => (
        <a key={link.url} href={link.url} target="_blank" rel="noopener noreferrer" title={link.title}>
          {link.host}
        </a>
      ))}
    </div>
  )
}

/** One story: the article card (header + cover) on the left; on the right the summary, the signal tags,
 * and the buttons. */
function NewsFeedPost({ post }) {
  const { article, account } = post
  const summary = article.summary || ''
  const where = whereLine(post)

  return (
    <article className="nf-post">
      <div className="nf-card nf-card-article">
        <header className="nf-head">
          <Logo account={account} name={whoName(article)} />
          <span className="nf-who">
            <strong>{whoName(article)}</strong>
            {where.length ? <span>{where.join(' · ')}</span> : null}
          </span>
          {reasonLabel(post) ? <span className={`nf-reason nf-reason-${post.reason}`}>{reasonLabel(post)}</span> : null}
          <span className="nf-when">{dateLabel(article.date)}</span>
        </header>
        <CoverSlide post={post} />
      </div>

      <div className="nf-card nf-card-info">
        {summary ? (
          <section>
            <p className="nf-kicker">Summary</p>
            <p className="nf-summary-text">{summary}</p>
          </section>
        ) : null}

        {article.signals.length ? (
          <section>
            <p className="nf-kicker">Signals</p>
            <div className="nf-chips">
              {article.signals.map((signal) => (
                <SignalChip key={signal.name} signal={signal} />
              ))}
            </div>
          </section>
        ) : null}

        <div className="nf-actions">
          <NewsActions post={post} />
          {isWebUrl(article.url) ? (
            <a className="nf-read" href={article.url} target="_blank" rel="noopener noreferrer">
              Read the article <ExportOutlined />
            </a>
          ) : null}
        </div>
        <AlsoIn links={article.alsoIn} />
      </div>
    </article>
  )
}

export default NewsFeedPost
