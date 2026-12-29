import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { Alert, Button, Drawer, Empty, Input, Modal, Space, Tag, Typography, message } from 'antd'
import { FileTextOutlined, PlusOutlined, ReloadOutlined, SaveOutlined } from '@ant-design/icons'
import apiClient from '../../api/client'
import { axiosKernelRequest, createKernelJobApi } from '../../kernel/jobs/client'
import type { ProjectTrackingLedger } from '../../kernel/jobs/types'

const { Text } = Typography
const { TextArea } = Input

export function TrackingLedgerDrawer({
  open,
  projectId,
  onClose,
}: {
  open: boolean
  projectId: number
  onClose: () => void
}) {
  const kernelApi = useMemo(() => createKernelJobApi(axiosKernelRequest(apiClient)), [])
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [ledger, setLedger] = useState<ProjectTrackingLedger | null>(null)
  const [selectedPath, setSelectedPath] = useState<string>('')
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [fixNote, setFixNote] = useState('')
  const [newFileModalOpen, setNewFileModalOpen] = useState(false)
  const [newFilePath, setNewFilePath] = useState('追踪/伏笔.md')

  const loadLedger = useCallback(async () => {
    if (!projectId) return
    setLoading(true)
    try {
      const res = await kernelApi.getTrackingLedger(projectId)
      if (!res.ok) {
        message.error(res.message || '加载追踪账本失败')
        return
      }
      setLedger(res.ledger)
      const nextDrafts: Record<string, string> = {}
      for (const file of res.ledger.files) nextDrafts[file.rel_path] = file.content
      setDrafts(nextDrafts)
      setSelectedPath(prev => (prev && nextDrafts[prev] !== undefined ? prev : (res.ledger.files[0]?.rel_path || '')))
    } finally {
      setLoading(false)
    }
  }, [kernelApi, projectId])

  useEffect(() => {
    if (open && projectId) void loadLedger()
  }, [open, projectId, loadLedger])

  const originalByPath = useMemo(() => {
    const map: Record<string, string> = {}
    for (const file of ledger?.files || []) map[file.rel_path] = file.content
    return map
  }, [ledger])

  const allPaths = useMemo(() => {
    const paths = Object.keys(drafts)
    return paths.sort((a, b) => {
      if (a === '追踪/_tracking-state.json') return -1
      if (b === '追踪/_tracking-state.json') return 1
      return a.localeCompare(b)
    })
  }, [drafts])

  const dirtyPaths = useMemo(
    () => allPaths.filter(path => drafts[path] !== originalByPath[path]),
    [allPaths, drafts, originalByPath],
  )

  const jsonValidationError = useMemo(() => {
    if (selectedPath !== '追踪/_tracking-state.json') return ''
    const raw = drafts[selectedPath] ?? ''
    if (!raw.trim()) return '追踪/_tracking-state.json 不能为空'
    try {
      const parsed = JSON.parse(raw)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return '必须是 JSON 对象'
      }
      return ''
    } catch (error: any) {
      return `JSON 语法错误：${String(error?.message || error)}`
    }
  }, [drafts, selectedPath])

  const handleSave = async () => {
    if (!dirtyPaths.length) {
      message.info('当前没有未保存的修改')
      return
    }
    if (jsonValidationError) {
      message.error(jsonValidationError)
      return
    }
    setSaving(true)
    try {
      const files = dirtyPaths.map(rel_path => ({ rel_path, content: drafts[rel_path] ?? '' }))
      const res = await kernelApi.saveTrackingLedger(projectId, files, fixNote.trim() || undefined)
      if (!res.ok) {
        message.error(res.message || '保存追踪纠偏失败')
        return
      }
      setLedger(res.ledger)
      const nextDrafts: Record<string, string> = {}
      for (const file of res.ledger.files) nextDrafts[file.rel_path] = file.content
      setDrafts(nextDrafts)
      setFixNote('')
      message.success(`已提交 ${res.savedPaths.length} 份追踪纠偏，下一章投影立即生效`)
    } finally {
      setSaving(false)
    }
  }

  const handleAddFile = () => {
    const clean = newFilePath.trim().replaceAll('\\', '/')
    if (!clean.startsWith('追踪/') || clean.includes('..') || clean.endsWith('/')) {
      message.error('路径必须以 追踪/ 开头且为合法文件名')
      return
    }
    setDrafts(prev => ({
      ...prev,
      [clean]: prev[clean] ?? (clean === '追踪/_tracking-state.json'
        ? JSON.stringify({
            schema_version: 1,
            book_title: '',
            last_chapter: 0,
            state_revision: 1,
            context: {
              position: { volume: '第一卷', volume_start_chapter: 1, story_time: '', scene: '' },
              long_term_constraints: [],
              active_character_names: [],
              continuity_risks: [],
              recent_chapters: [],
              next_chapter_commitments: [],
            },
            character_snapshots: {},
            foreshadow: [],
            timeline_events: [],
          }, null, 2) + '\n'
        : `# ${clean.replace(/^追踪\//, '')}\n\n`),
    }))
    setSelectedPath(clean)
    setNewFileModalOpen(false)
  }

  const currentMeta = (ledger?.files || []).find(f => f.rel_path === selectedPath)

  return (
    <>
      <Drawer
        title="oh-story 追踪账本（防漂移真相）"
        width={920}
        open={open}
        onClose={onClose}
        extra={(
          <Space>
            <Button size="small" icon={<PlusOutlined />} onClick={() => setNewFileModalOpen(true)}>
              新增追踪文件
            </Button>
            <Button size="small" icon={<ReloadOutlined />} loading={loading} onClick={() => void loadLedger()}>
              刷新
            </Button>
            <Button
              size="small"
              type="primary"
              icon={<SaveOutlined />}
              loading={saving}
              disabled={dirtyPaths.length === 0 || Boolean(jsonValidationError)}
              onClick={() => void handleSave()}
            >
              保存纠偏 ({dirtyPaths.length})
            </Button>
          </Space>
        )}
      >
        <Space direction="vertical" size={12} style={{ width: '100%' }}>
          <Space wrap size={[8, 8]}>
            <Tag color={ledger?.state_summary.has_state_json ? 'green' : 'default'}>
              权威 JSON：{ledger?.state_summary.has_state_json ? '已就绪' : '尚未提交'}
            </Tag>
            {ledger?.state_summary.last_committed_chapter != null ? (
              <Tag color="blue">已追踪至第 {ledger.state_summary.last_committed_chapter} 章</Tag>
            ) : null}
            {ledger?.state_summary.state_revision != null ? (
              <Tag>修订版 r{ledger.state_summary.state_revision}</Tag>
            ) : null}
            <Tag>共 {allPaths.length} 份追踪文档</Tag>
          </Space>

          {ledger?.stale_after_apply_review ? (
            <Alert
              type="warning"
              showIcon
              message="近期执行过「按建议改稿」，追踪账本尚未同步刷新"
              description="若改稿涉及人物关系、时间线或伏笔变动，建议在此直接核对并保存纠偏，防止下一章出现设定漂移。"
            />
          ) : null}

          {dirtyPaths.length > 0 ? (
            <Input
              size="small"
              value={fixNote}
              onChange={(e) => setFixNote(e.target.value)}
              placeholder="可选：填写本次人工纠偏备注（例如：修正第12章林渊境界与伏笔状态）"
            />
          ) : null}

          {allPaths.length === 0 ? (
            <Empty
              description="当前项目还没有内核提交的 oh-story 追踪文档。写章/续写提交后会自动生成，也可以点击右上角「新增追踪文件」手动初始化。"
            />
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: '260px 1fr', gap: 12, minHeight: 460 }}>
              <div style={{ border: '1px solid #e2e8f0', borderRadius: 8, padding: 8, overflowY: 'auto', maxHeight: 540 }}>
                {allPaths.map(path => {
                  const active = path === selectedPath
                  const dirty = dirtyPaths.includes(path)
                  return (
                    <div
                      key={path}
                      onClick={() => setSelectedPath(path)}
                      style={{
                        padding: '6px 8px',
                        borderRadius: 6,
                        cursor: 'pointer',
                        marginBottom: 4,
                        background: active ? '#eff6ff' : 'transparent',
                        border: active ? '1px solid #93c5fd' : '1px solid transparent',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 6,
                      }}
                    >
                      <Space size={6} style={{ minWidth: 0 }}>
                        <FileTextOutlined style={{ color: active ? '#2563eb' : '#64748b' }} />
                        <Text ellipsis style={{ maxWidth: 180, fontSize: 12 }} strong={active}>
                          {path.replace(/^追踪\//, '')}
                        </Text>
                      </Space>
                      {dirty ? <Tag color="orange" style={{ margin: 0 }}>改</Tag> : null}
                    </div>
                  )
                })}
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <Space style={{ justifyContent: 'space-between', width: '100%' }}>
                  <Text strong style={{ fontFamily: 'monospace', fontSize: 12 }}>{selectedPath}</Text>
                  {currentMeta ? (
                    <Text type="secondary" style={{ fontSize: 11 }}>
                      来源：{currentMeta.source_verb || 'kernel'} · {currentMeta.updated_at}
                    </Text>
                  ) : (
                    <Tag color="blue">新建未提交</Tag>
                  )}
                </Space>
                {jsonValidationError ? (
                  <Alert type="error" showIcon message={jsonValidationError} />
                ) : null}
                <TextArea
                  value={drafts[selectedPath] ?? ''}
                  onChange={(e) => setDrafts(prev => ({ ...prev, [selectedPath]: e.target.value }))}
                  rows={22}
                  style={{ fontFamily: 'monospace', fontSize: 12 }}
                />
              </div>
            </div>
          )}
        </Space>
      </Drawer>

      <Modal
        title="新增追踪文件"
        open={newFileModalOpen}
        onOk={handleAddFile}
        onCancel={() => setNewFileModalOpen(false)}
        okText="创建"
        cancelText="取消"
      >
        <Input
          value={newFilePath}
          onChange={(e) => setNewFilePath(e.target.value)}
          placeholder="例如：追踪/伏笔.md 或 追踪/角色状态/主角.md"
        />
      </Modal>
    </>
  )
}
