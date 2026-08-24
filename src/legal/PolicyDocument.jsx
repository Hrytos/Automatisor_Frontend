import './policyDocument.css'

export default function PolicyDocument({ html }) {
  if (!html) return null
  return <div className="policy-document-root" dangerouslySetInnerHTML={{ __html: html }} />
}
