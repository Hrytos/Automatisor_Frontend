import { useState } from 'react'
import { PlusOutlined, AudioOutlined, ArrowUpOutlined, ReadOutlined, CoffeeOutlined, EditOutlined } from '@ant-design/icons'

const suggestions = [
  'Does this facility have a need for my solutions?',
  'Summarise the current state of operations at this facility',
  'What tech & automation infrastructure does this facility already have?',
]

const quickActions = [
  { icon: <ReadOutlined />, label: 'Research facilities' },
  { icon: <CoffeeOutlined />, label: 'Discover opportunities' },
  { icon: <EditOutlined />, label: 'Get recommendations' },
]

function AskAutomatisorPage() {
  const [question, setQuestion] = useState('')

  return (
    <div className="ask-automatisor-page">
      <div className="ask-automatisor-content">
        <div className="ask-automatisor-greeting">
          Hi <span className="ask-automatisor-name">Krishna</span>
        </div>
        <div className="ask-automatisor-subheading">What can I help you with today?</div>

        <div className="ask-automatisor-suggestions">
          {suggestions.map((suggestion) => (
            <div
              key={suggestion}
              className="ask-automatisor-suggestion-card"
              onClick={() => setQuestion(suggestion)}
            >
              {suggestion}
            </div>
          ))}
        </div>

        <div className="ask-automatisor-input-box">
          <textarea
            className="ask-automatisor-textarea"
            placeholder="Ask anything"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
          />
          <div className="ask-automatisor-input-footer">
            <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 14 }}>
              <button className="ask-automatisor-icon-btn ask-automatisor-send" type="button">
                <ArrowUpOutlined />
              </button>
            </div>
          </div>
        </div>

        <div className="ask-automatisor-quick-actions">
          {quickActions.map((action) => (
            <div key={action.label} className="ask-automatisor-pill">
              {action.icon}
              <span>{action.label}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

export default AskAutomatisorPage
