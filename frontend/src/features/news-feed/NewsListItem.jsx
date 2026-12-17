import { useState } from 'react'
import { dateLabel, isWebUrl, reasonLabel } from './feedModel.js'
import { AlsoIn, Logo, SignalChip, whoName } from './NewsFeedPost.jsx'
import { NewsActions } from './NewsActions.jsx'

/** The article photo on the right. With no photo (or a broken or tiny one), a navy tile with the logo. */
function Thumb({ post }) {
  const { article, account } = post
  const [failed, setFailed] = useState(false)
  if (article.image && !failed) {
    return (
      <img
        className="nf-news-thumb"
        src={article.image}
        alt=""
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        onLoad={(event) => {
          if (event.currentTarget.naturalWidth < 200) setFailed(true)
        }}
      />
    )
  }
  return (
    <span className="nf-news-thumb nf-news-thumb-empty" aria-hidden="true">
      <Logo account={account} name={whoName(article)} />
    </span>
  )
}

/** One story in the news list layout: photo on the left; source line, title, summary, tags and CTA on the right. */
function NewsListItem({ post }) {
  const { article, account } = post
  const link = isWebUrl(article.url) ? article.url : undefined

  return (
    <article className="nf-news">
      <a className="nf-news-media" href={link} target="_blank" rel="noopener noreferrer" tabIndex={-1}>
        <Thumb post={post} />
      </a>
      <div className="nf-news-body">
        <div className="nf-news-source">
          <Logo account={account} name={whoName(article)} />
          <strong>{whoName(article)}</strong>
          <span className="nf-news-sep">•</span>
          <span>{dateLabel(article.date)}</span>
          {reasonLabel(post) ? <span className={`nf-reason nf-reason-${post.reason}`}>{reasonLabel(post)}</span> : null}
        </div>
        <a className="nf-news-title" href={link} target="_blank" rel="noopener noreferrer">
          {article.title || article.url}
        </a>
        {article.summary ? <p className="nf-news-summary">{article.summary}</p> : null}
        {article.signals.length ? (
          <div className="nf-chips">
            {article.signals.map((signal) => (
              <SignalChip key={signal.name} signal={signal} />
            ))}
          </div>
        ) : null}
        <NewsActions post={post} size="small" />
        <AlsoIn links={article.alsoIn} />
      </div>
    </article>
  )
}

export default NewsListItem
