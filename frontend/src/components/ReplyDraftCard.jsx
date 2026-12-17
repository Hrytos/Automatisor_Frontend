import { Button } from 'antd'

/** One drafted email inside a reply-draft chat (from a ```draft block). */
export function ReplyDraftCard({ text, onUse = null }) {
  return (
    <div className="reply-draft-card">
      <div className="reply-draft-card__label">Draft</div>
      <div className="reply-draft-card__body">{text}</div>
      {onUse ? (
        <Button size="small" type="primary" ghost onClick={() => onUse(text)}>
          Use this draft
        </Button>
      ) : null}
    </div>
  )
}

/**
 * react-markdown overrides that show ```draft blocks as a draft card, wrapped like an email.
 * onUse: optional, adds "Use this draft" (only where there is a reply box to fill).
 */
export function replyDraftMarkdown(onUse = null) {
  return {
    pre({ node, children, ...rest }) {
      const code = node?.children?.[0]
      const classes = code?.properties?.className
      const isDraft = Array.isArray(classes) && classes.includes('language-draft')
      if (!isDraft) return <pre {...rest}>{children}</pre>
      const text = (code.children || [])
        .map((child) => child.value || '')
        .join('')
        .trim()
      return <ReplyDraftCard text={text} onUse={onUse} />
    },
  }
}
