import { createContext, useCallback, useContext, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Button, Tag } from 'antd'
import { PlusOutlined } from '@ant-design/icons'
import AddAccountModal from '../../AddAccountModal.jsx'
import { PATH } from '../../appRoutes.js'
import { capture } from '../../lib/analytics.js'
import { findCompanyWebsite } from '../../services/companyWebsite.js'
import { actionsFor, facilityAddress } from './feedModel.js'

/**
 * The calls to action on a Market Watch story, the same in the card view and the list view.
 * A story about one of the team's own facilities has none.
 *
 *   Add account    near you, and a company  the Add Account drawer of the Accounts page, with the company filled in.
 *                  is named                 After the add, its sites open on the Discover map.
 *   Add facility   the article has a site   the Discover map, opened on that site's card (/discover?site=…&address=…
 *                  (site_id) the team has   &name=…), as when its pin is clicked: the Google listing, saved or
 *                  not saved                researched as usual. The address is the fallback when the site is not
 *                                           on the map. Also on "Your account" stories at a site the team lacks.
 *
 * Both buttons look the same.
 *
 * A local story has no website for its company. It is found first (services/companyWebsite.js: Google Maps,
 * then web search, as on the Discover map), and the drawer shows it so the user can check it before adding.
 */

const ActionsContext = createContext(null)

/** Where the story's company is, for finding its website: the street address, or the town. */
function placeOf(post) {
  const p = post.article.place || {}
  return facilityAddress(post) || [p.city, p.state].filter(Boolean).join(', ')
}

/** One provider per page: it holds the Add Account drawer and what each post has done. */
export function NewsActionsProvider({ children, onChanged }) {
  const navigate = useNavigate()
  // post key → { busy: 'add' | '', added }
  const [state, setState] = useState(() => new Map())
  const [addFor, setAddFor] = useState(null) // the post whose company is being added

  const patch = useCallback((key, next) => {
    setState((prev) => new Map(prev).set(key, { ...(prev.get(key) || {}), ...next }))
  }, [])

  /** Add account: a known company opens at once; a local story finds the website first. */
  const addAccount = useCallback(
    async (post) => {
      if (post.account?.domain) {
        setAddFor({ post, web: { domain: post.account.domain, sure: true, source: 'account' } })
        return
      }
      patch(post.key, { busy: 'add' })
      const web = await findCompanyWebsite({ name: post.article.company, place: placeOf(post) }).catch(() => ({}))
      patch(post.key, { busy: '' })
      setAddFor({ post, web })
    },
    [patch],
  )

  /** Add facility: open the story's site on the Discover map (its card, as when its pin is clicked). */
  const addFacility = useCallback(
    (post) => {
      const params = new URLSearchParams({ site: post.article.siteId, address: facilityAddress(post) })
      const name = post.site?.name || post.account?.name || post.article.company
      if (name) params.set('name', name)
      capture('market watch add facility', { kind: post.kind })
      navigate(`${PATH.discover}?${params}`)
    },
    [navigate],
  )

  const value = useMemo(() => ({ state, addAccount, addFacility }), [state, addAccount, addFacility])

  const addPost = addFor?.post || null
  const web = addFor?.web || {}
  const company = addPost?.account?.name || addPost?.article.company || 'this company'
  const initialAccount = addPost
    ? {
        name: addPost.account?.name || addPost.article.company || '',
        domain: web.domain || '',
        note:
          web.source === 'account'
            ? `Add ${company} to your accounts. Its sites are found and shown on the Discover map.`
            : web.sure
              ? `Add ${company} from the news. We found its website (${web.domain}); its sites are found and shown on the Discover map.`
              : web.domain
                ? `Add ${company} from the news. We think its website is ${web.domain}: check it before you add.`
                : `Add ${company} from the news. We could not find its website: enter it to add the company.`,
      }
    : null

  return (
    <ActionsContext.Provider value={value}>
      {children}
      <AddAccountModal
        open={Boolean(addPost)}
        initialAccount={initialAccount}
        onClose={() => setAddFor(null)}
        onAdded={async (_plan, result) => {
          if (addPost) patch(addPost.key, { added: true })
          capture('market watch add account', { kind: addPost?.kind })
          onChanged?.()
          if (result?.stayHere || !result?.accountId) return
          // As on the Accounts page: open the company's sites on the Discover map.
          navigate(`${PATH.discover}?account=${encodeURIComponent(result.accountId)}`)
        }}
      />
    </ActionsContext.Provider>
  )
}

/** The buttons for one post, or nothing. `size` follows the layout (cards: middle, list: small). */
export function NewsActions({ post, size = 'middle' }) {
  const ctx = useContext(ActionsContext)
  const can = actionsFor(post)
  if (!ctx || (!can.addAccount && !can.addFacility)) return null
  const done = ctx.state.get(post.key) || {}

  return (
    <div className="nf-cta">
      {can.addAccount ? (
        done.added ? (
          <Tag color="green">Added to Accounts</Tag>
        ) : (
          <Button
            size={size}
            type="primary"
            icon={<PlusOutlined />}
            loading={done.busy === 'add'}
            onClick={() => ctx.addAccount(post)}
          >
            Add Account
          </Button>
        )
      ) : null}
      {can.addFacility ? (
        <Button size={size} type="primary" icon={<PlusOutlined />} onClick={() => ctx.addFacility(post)}>
          Add Facility
        </Button>
      ) : null}
    </div>
  )
}
