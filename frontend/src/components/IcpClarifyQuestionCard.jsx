import { Collapse, Input, Radio, Space, Typography } from 'antd'

const { Text } = Typography

function IcpClarifyQuestionCard({ index, question, answer, onChange, inputName, defaultOpen = false }) {
  const selected = answer?.selected
  const customText = answer?.customText || ''
  const freeText = question.options.find((option) => option.freeText)

  const header = (
    <Text strong style={{ fontSize: 13, color: 'rgba(0,0,0,0.88)' }}>
      {index + 1}. {question.question}
    </Text>
  )

  return (
    <Collapse
      size="small"
      defaultActiveKey={defaultOpen ? ['q'] : []}
      style={{ marginBottom: 12, background: '#fff' }}
      items={[
        {
          key: 'q',
          label: header,
          children: (
            <div className="icp-clarify-card-body">
              {question.grounding ? (
                <Text
                  type="secondary"
                  style={{ display: 'block', marginBottom: 10, fontSize: 12, lineHeight: 1.45 }}
                >
                  {question.grounding}
                </Text>
              ) : null}
              <Radio.Group
                value={selected}
                onChange={(e) => onChange({ selected: e.target.value, customText })}
                style={{ width: '100%' }}
              >
                <Space orientation="vertical" size={6} style={{ width: '100%' }}>
                  {question.options.map((option) => (
                    <Radio key={option.label} name={inputName} value={option.label} style={{ fontSize: 13 }}>
                      {option.label}
                    </Radio>
                  ))}
                </Space>
              </Radio.Group>
              {freeText ? (
                <Input
                  placeholder="Type your own answer"
                  value={customText}
                  disabled={selected !== freeText.label}
                  onChange={(e) => onChange({ selected, customText: e.target.value })}
                  style={{ marginTop: 8, marginLeft: 24, maxWidth: 420 }}
                  size="small"
                />
              ) : null}
            </div>
          ),
        },
      ]}
    />
  )
}

export default IcpClarifyQuestionCard