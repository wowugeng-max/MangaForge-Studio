import React, { useEffect, useState } from 'react'
import { Alert, Button, Input, Modal, Space, Tag, Typography, message } from 'antd'
import { CheckOutlined, ThunderboltOutlined } from '@ant-design/icons'
import type { EditorView } from '@codemirror/view'
import apiClient from '../../api/client'

const { Text } = Typography
const { TextArea } = Input

const QUICK_POLISH_PRESETS = [
  { label: '去AI味·改动作细节', prompt: '去掉抽象情绪词和解释性总结，改成具体动作、眼神与环境感官细节，保留原意与字数节奏。' },
  { label: '压节奏·删水字', prompt: '精简冗余修饰与重复过渡句，让节奏更紧绷干脆，不丢核心信息。' },
  { label: '增强画面与感官', prompt: '增强听觉、触觉、光影与空间画面感，避免空洞形容词。' },
  { label: '对话更自然有锋芒', prompt: '打磨对话口吻与潜台词，去掉书面腔和解释腔，让人物交锋更有压迫感。' },
  { label: '强化悬念与钩子', prompt: '收紧结尾句节奏，强化悬念张力与下一拍的期待感。' },
] as const

function readSelectionFromEditor(view: EditorView | null): {
  from: number
  to: number
  selected: string
  before: string
  after: string
} {
  if (!view) return { from: 0, to: 0, selected: '', before: '', after: '' }
  const doc = view.state.doc
  const full = doc.toString()
  let { from, to } = view.state.selection.main
  if (from === to) {
    // No explicit selection -> pick the current non-empty line/paragraph around cursor
    const line = doc.lineAt(from)
    from = line.from
    to = line.to
  }
  const selected = full.slice(from, to)
  const before = full.slice(Math.max(0, from - 800), from)
  const after = full.slice(to, Math.min(full.length, to + 800))
  return { from, to, selected, before, after }
}

export function QuickPolishModal({
  open,
  chapterId,
  modelId,
  proseEditorRef,
  onClose,
}: {
  open: boolean
  chapterId: number
  modelId?: number
  proseEditorRef: React.MutableRefObject<EditorView | null>
  onClose: () => void
}) {
  const [range, setRange] = useState<{ from: number; to: number }>({ from: 0, to: 0 })
  const [selectedText, setSelectedText] = useState('')
  const [beforeContext, setBeforeContext] = useState('')
  const [afterContext, setAfterContext] = useState('')
  const [instruction, setInstruction] = useState(QUICK_POLISH_PRESETS[0].prompt)
  const [running, setRunning] = useState(false)
  const [polishedText, setPolishedText] = useState('')
  const [metaInfo, setMetaInfo] = useState<{ modelName: string; durationMs: number } | null>(null)
  const [errorText, setErrorText] = useState('')

  useEffect(() => {
    if (!open) return
    const snap = readSelectionFromEditor(proseEditorRef.current)
    setRange({ from: snap.from, to: snap.to })
    setSelectedText(snap.selected)
    setBeforeContext(snap.before)
    setAfterContext(snap.after)
    setPolishedText('')
    setMetaInfo(null)
    setErrorText('')
  }, [open, proseEditorRef])

  const handleRun = async () => {
    if (!selectedText.trim()) {
      message.warning('当前没有可微调的正文片段，请先在编辑器中选中一段或把光标放到正文段落中')
      return
    }
    if (!modelId) {
      message.warning('请先在顶部选择一个可用模型')
      return
    }
    setRunning(true)
    setErrorText('')
    try {
      const res = await apiClient.post(`/novel/chapters/${chapterId}/quick-polish`, {
        selected_text: selectedText,
        before_context: beforeContext,
        after_context: afterContext,
        instruction,
        model_id: modelId,
      })
      if (!res.data?.ok || !res.data?.polished_text) {
        setErrorText(String(res.data?.error || '模型未返回精修结果'))
        return
      }
      setPolishedText(String(res.data.polished_text))
      setMetaInfo({
        modelName: String(res.data.model_name || ''),
        durationMs: Number(res.data.duration_ms || 0),
      })
    } catch (error: any) {
      setErrorText(String(error?.response?.data?.error || error?.message || '微调请求失败'))
    } finally {
      setRunning(false)
    }
  }

  const handleApplyToEditor = () => {
    const view = proseEditorRef.current
    if (!view || !polishedText.trim()) return
    const docLen = view.state.doc.length
    const from = Math.min(Math.max(0, range.from), docLen)
    const to = Math.min(Math.max(from, range.to), docLen)
    view.dispatch({
      changes: { from, to, insert: polishedText },
      selection: { anchor: from, head: from + polishedText.length },
    })
    view.focus()
    message.success('已替换回正文（支持 Ctrl+Z 撤销）')
    onClose()
  }

  return (
    <Modal
      title={<Space><ThunderboltOutlined style={{ color: '#722ed1' }} /> 划词局部精修（直调快修 · 秒级返回）</Space>}
      open={open}
      onCancel={onClose}
      width={820}
      footer={[
        <Button key="close" onClick={onClose}>关闭</Button>,
        <Button
          key="run"
          type={polishedText ? 'default' : 'primary'}
          icon={<ThunderboltOutlined />}
          loading={running}
          onClick={() => void handleRun()}
        >
          {polishedText ? '再润一版' : '立即精修'}
        </Button>,
        <Button
          key="apply"
          type="primary"
          icon={<CheckOutlined />}
          disabled={!polishedText.trim()}
          onClick={handleApplyToEditor}
        >
          替换回正文
        </Button>,
      ]}
    >
      <Space direction="vertical" size={12} style={{ width: '100%' }}>
        <Space wrap size={[6, 6]}>
          <Text type="secondary" style={{ fontSize: 12 }}>快捷要求：</Text>
          {QUICK_POLISH_PRESETS.map(preset => (
            <Tag
              key={preset.label}
              color={instruction === preset.prompt ? 'purple' : 'default'}
              style={{ cursor: 'pointer' }}
              onClick={() => setInstruction(preset.prompt)}
            >
              {preset.label}
            </Tag>
          ))}
        </Space>

        <Input
          value={instruction}
          onChange={e => setInstruction(e.target.value)}
          placeholder="输入你的修改要求（例如：去掉抽象情绪词，改成冷峻动作细节）"
          onPressEnter={() => void handleRun()}
        />

        {errorText ? <Alert type="error" showIcon message={errorText} /> : null}

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
          <div>
            <Space style={{ justifyContent: 'space-between', width: '100%', marginBottom: 4 }}>
              <Text strong style={{ fontSize: 12 }}>原文片段</Text>
              <Text type="secondary" style={{ fontSize: 11 }}>{selectedText.length} 字</Text>
            </Space>
            <TextArea
              rows={10}
              value={selectedText}
              onChange={e => setSelectedText(e.target.value)}
              placeholder="在编辑器中划选一段文字，或直接粘贴到此处微调"
              style={{ fontSize: 13, lineHeight: 1.7 }}
            />
          </div>
          <div>
            <Space style={{ justifyContent: 'space-between', width: '100%', marginBottom: 4 }}>
              <Text strong style={{ fontSize: 12, color: '#531dab' }}>精修结果（可手动二次微调）</Text>
              <Text type="secondary" style={{ fontSize: 11 }}>
                {polishedText ? `${polishedText.length} 字` : '等待生成'}
                {metaInfo ? ` · ${metaInfo.modelName} · ${(metaInfo.durationMs / 1000).toFixed(1)}s` : ''}
              </Text>
            </Space>
            <TextArea
              rows={10}
              value={polishedText}
              onChange={e => setPolishedText(e.target.value)}
              placeholder="点击「立即精修」后 3~5 秒在此返回精修稿…"
              style={{ fontSize: 13, lineHeight: 1.7, background: polishedText ? '#faf5ff' : undefined }}
            />
          </div>
        </div>
      </Space>
    </Modal>
  )
}
