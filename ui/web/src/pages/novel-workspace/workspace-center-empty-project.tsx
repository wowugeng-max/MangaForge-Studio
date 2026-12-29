import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  CheckCircleOutlined,
  ExperimentOutlined,
  FileTextOutlined,
  LoadingOutlined,
  RocketOutlined,
  StopOutlined,
} from '@ant-design/icons'
import { Alert, Button, Card, Collapse, Input, Space, Tag, Typography, message } from 'antd'
import apiClient from '../../api/client'
import { axiosKernelRequest, createKernelJobApi } from '../../kernel/jobs/client'
import type { KernelJobDetail } from '../../kernel/jobs/types'

const { Title, Text } = Typography

type OpenBookState =
  | { phase: 'idle' }
  | { phase: 'running'; jobId: string; detail?: KernelJobDetail }
  | { phase: 'awaiting_selection'; jobId: string; candidateId: string; detail: KernelJobDetail }
  | { phase: 'failed'; jobId: string | null; errorCode: string; errorMessage: string }

function formatElapsed(ms: number) {
  const sec = Math.max(0, Math.floor(ms / 1000))
  const m = Math.floor(sec / 60)
  const s = sec % 60
  return m > 0 ? `${m}分${String(s).padStart(2, '0')}秒` : `${s}秒`
}

export function WorkspaceCenterEmptyProject({
  selectedProject,
  selectedModelId,
  incubatingOriginal,
  planning,
  onRunOriginalIncubator,
  onOpenReferenceConfig,
  onRunPlan,
  onOpenWritingBibleEditor,
  onCreateOutline,
  onCreateChapter,
  onProjectMutated,
}: {
  selectedProject?: any
  selectedModelId?: number
  incubatingOriginal?: boolean
  planning?: boolean
  onRunOriginalIncubator: () => void
  onOpenReferenceConfig: () => void
  onRunPlan: () => void
  onOpenWritingBibleEditor: () => void
  onCreateOutline: () => void
  onCreateChapter: () => void
  onProjectMutated?: () => void | Promise<void>
}) {
  const projectId = Number(selectedProject?.id || 0)
  const kernelApi = useMemo(() => createKernelJobApi(axiosKernelRequest(apiClient)), [])
  const [idea, setIdea] = useState(() => String(selectedProject?.synopsis || '').trim())
  const [state, setState] = useState<OpenBookState>({ phase: 'idle' })
  const [submitting, setSubmitting] = useState(false)
  const [committing, setCommitting] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const [previews, setPreviews] = useState<Record<string, { content: string; truncated?: boolean }>>({})
  const [loadingPreviewId, setLoadingPreviewId] = useState<string | null>(null)
  const [showMoreOptions, setShowMoreOptions] = useState(false)
  const pollRef = useRef<number | null>(null)

  const clearPoll = useCallback(() => {
    if (pollRef.current !== null) {
      window.clearTimeout(pollRef.current)
      pollRef.current = null
    }
  }, [])

  useEffect(() => () => clearPoll(), [clearPoll])

  const pollJob = useCallback((jobId: string) => {
    clearPoll()
    const tick = async () => {
      const res = await kernelApi.getJob(jobId)
      if (!('job' in res)) {
        setState({ phase: 'failed', jobId, errorCode: res.code || 'JOB_FETCH_FAILED', errorMessage: res.message || '查询开书任务失败' })
        return
      }
      const status = String(res.job.status || '')
      if (status === 'awaiting_selection') {
        const cand = (res.candidates || []).find(c => c.status === 'succeeded')
        setState({
          phase: 'awaiting_selection',
          jobId,
          candidateId: String(cand?.id || ''),
          detail: res,
        })
        return
      }
      if (status === 'failed' || status === 'cancelled') {
        const candErr = (res.candidates || []).find(c => c.error_message)?.error_message || ''
        setState({
          phase: 'failed',
          jobId,
          errorCode: String(res.job.error_code || status.toUpperCase()),
          errorMessage: String(res.job.error_message || candErr || '内核开书未成功'),
        })
        return
      }
      if (status === 'committed') {
        setState({ phase: 'idle' })
        await onProjectMutated?.()
        return
      }
      setState({ phase: 'running', jobId, detail: res })
      pollRef.current = window.setTimeout(() => { void tick() }, 1800)
    }
    void tick()
  }, [clearPoll, kernelApi, onProjectMutated])

  // Resume any in-flight or awaiting_selection open_book job for this project
  useEffect(() => {
    if (!projectId) return
    let cancelled = false
    void kernelApi.listJobs({ projectId, verb: 'open_book' }).then(res => {
      if (cancelled || !res.ok) return
      const active = res.jobs.find(j => ['queued', 'running', 'awaiting_selection'].includes(String(j.status || '')))
      if (active?.id) pollJob(active.id)
    })
    return () => { cancelled = true }
  }, [kernelApi, pollJob, projectId])

  const startOpenBook = async () => {
    if (!projectId) return
    if (!selectedModelId) {
      message.warning('请先在页面右上角选择一个 Claude Code / Codex 模型')
      return
    }
    const briefIdea = idea.trim() || `围绕《${selectedProject?.title || '未命名作品'}》（${selectedProject?.genre || '网文'}）建立完整世界观、核心角色卡、前期爽点节奏和首批章节细纲。`
    setSubmitting(true)
    try {
      const created = await kernelApi.createJobByVerb({
        projectId,
        subjectType: 'project',
        subjectId: projectId,
        modelId: Number(selectedModelId),
        verb: 'open_book',
        userBrief: {
          title: String(selectedProject?.title || ''),
          genre: String(selectedProject?.genre || ''),
          idea: briefIdea,
          length_target: String(selectedProject?.length_target || 'epic'),
          constraints: String(selectedProject?.synopsis || ''),
        },
      })
      if (!created.ok) {
        setState({
          phase: 'failed',
          jobId: null,
          errorCode: created.code || 'CREATE_FAILED',
          errorMessage: created.message || '创建开书任务失败',
        })
        return
      }
      setState({ phase: 'running', jobId: created.jobId })
      pollJob(created.jobId)
    } finally {
      setSubmitting(false)
    }
  }

  const handleCancel = async () => {
    if (state.phase !== 'running' && state.phase !== 'awaiting_selection') return
    setCancelling(true)
    clearPoll()
    try {
      await kernelApi.cancelJob(state.jobId)
      setState({ phase: 'idle' })
      message.info('已取消本次开书任务')
    } finally {
      setCancelling(false)
    }
  }

  const handleCommit = async () => {
    if (state.phase !== 'awaiting_selection' || !state.candidateId) return
    setCommitting(true)
    try {
      const committed = await kernelApi.commitJob(state.jobId, state.candidateId)
      if (!committed.ok) {
        message.error(committed.message || '采纳开书产物失败')
        return
      }
      // 自动按已采纳细纲补齐空章，直接可开写第一章
      const synced = await kernelApi.syncOutlineChapters(projectId)
      if (synced.ok && synced.createdCount > 0) {
        message.success(`已采纳开书设定与大纲，并自动补齐 ${synced.createdCount} 个待写章节`)
      } else {
        message.success('已采纳开书产物，正在进入写作台')
      }
      setState({ phase: 'idle' })
      await onProjectMutated?.()
    } finally {
      setCommitting(false)
    }
  }

  const handleLoadPreview = async (artifactId: string) => {
    if (previews[artifactId]) return
    setLoadingPreviewId(artifactId)
    try {
      const res = await kernelApi.getArtifactContent(artifactId)
      if (res.ok) {
        setPreviews(prev => ({ ...prev, [artifactId]: { content: res.content, truncated: res.truncated } }))
      }
    } finally {
      setLoadingPreviewId(null)
    }
  }

  const activity = state.phase === 'running' ? state.detail?.progress?.activity : null
  const elapsedMs = state.phase === 'running' ? Number(state.detail?.progress?.elapsed_ms || 0) : 0
  const artifacts = state.phase === 'awaiting_selection'
    ? (state.detail.artifacts || []).filter(a => !state.candidateId || a.candidate_id === state.candidateId)
    : []

  return (
    <div style={{ flex: 1, overflow: 'auto', padding: '28px 24px' }}>
      <div style={{ maxWidth: 820, width: '100%', margin: '0 auto', display: 'grid', gap: 16 }}>
        <div style={{ textAlign: 'center' }}>
          <Title level={3} style={{ marginBottom: 6 }}>开始创作《{selectedProject?.title}》</Title>
          <Text type="secondary">
            用 oh-story 内核一步完成开书（世界观、核心角色、总纲与首批细纲），采纳后自动生成可写章节。
          </Text>
        </div>

        <Card
          style={{ borderRadius: 12, borderColor: '#bfdbfe', background: '#ffffff' }}
          styles={{ body: { padding: 20 } }}
          title={(
            <Space size={8}>
              <RocketOutlined style={{ color: '#2563eb' }} />
              <span>oh-story 内核开书</span>
              <Tag color="blue" bordered={false}>推荐主流程</Tag>
            </Space>
          )}
        >
          <Space direction="vertical" size={12} style={{ width: '100%' }}>
            <Input.TextArea
              rows={4}
              value={idea}
              disabled={state.phase === 'running' || state.phase === 'awaiting_selection'}
              onChange={e => setIdea(e.target.value)}
              placeholder={`输入你的核心创意、主角金手指、爽点与冲突（留空则会按书名《${selectedProject?.title || ''}》自动展开）`}
              maxLength={12000}
              showCount
            />

            {!selectedModelId && (
              <Alert
                type="warning"
                showIcon
                message="尚未选择写作模型"
                description="请先在顶部工具栏右上角选择支持 Claude Code 或 Codex 的模型（例如 gpt-6-luna）。"
              />
            )}

            {state.phase === 'idle' && (
              <Space wrap>
                <Button
                  type="primary"
                  size="large"
                  icon={<RocketOutlined />}
                  loading={submitting}
                  disabled={!selectedModelId}
                  onClick={() => { void startOpenBook() }}
                >
                  开始内核开书
                </Button>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  将调用 Claude Code / Codex 在沙箱内生成设定、角色卡与细纲，停在采纳确认前，不会直接污染项目。
                </Text>
              </Space>
            )}

            {state.phase === 'running' && (
              <div style={{ padding: 12, borderRadius: 8, background: '#f5f8ff', border: '1px solid #bfdbfe' }}>
                <Space direction="vertical" size={8} style={{ width: '100%' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <Space wrap size={6}>
                      <LoadingOutlined style={{ color: '#2563eb' }} />
                      <Text strong>内核开书进行中</Text>
                      {activity?.driver === 'claude-code' ? <Tag color="purple">Claude Code</Tag> : null}
                      {activity?.driver === 'codex' ? <Tag color="geekblue">Codex</Tag> : null}
                      {activity?.model_name ? <Tag>{activity.model_name}</Tag> : null}
                      <Tag color="blue" bordered={false}>{activity?.current_step || state.detail?.progress?.hint || '初始化沙箱…'}</Tag>
                      <Text type="secondary" style={{ fontSize: 12 }}>已用时 {formatElapsed(elapsedMs)}</Text>
                      {activity && activity.tool_calls > 0 ? (
                        <Text type="secondary" style={{ fontSize: 12 }}>· 工具调用 {activity.tool_calls} 次</Text>
                      ) : null}
                    </Space>
                    <Button size="small" danger icon={<StopOutlined />} loading={cancelling} onClick={() => { void handleCancel() }}>
                      停止
                    </Button>
                  </div>
                  {activity && activity.touched_files.length > 0 && (
                    <Space wrap size={[4, 4]}>
                      <Text type="secondary" style={{ fontSize: 12 }}>已生成文件：</Text>
                      {activity.touched_files.slice(-8).map(fp => (
                        <Tag key={fp} icon={<FileTextOutlined />} color="green" bordered={false} style={{ margin: 0, fontSize: 11 }}>{fp}</Tag>
                      ))}
                    </Space>
                  )}
                </Space>
              </div>
            )}

            {state.phase === 'failed' && (
              <Alert
                type="error"
                showIcon
                message={`开书失败（${state.errorCode}）`}
                description={state.errorMessage}
                action={(
                  <Button size="small" type="primary" onClick={() => { setState({ phase: 'idle' }); void startOpenBook() }}>
                    重试
                  </Button>
                )}
              />
            )}

            {state.phase === 'awaiting_selection' && (
              <Space direction="vertical" size={12} style={{ width: '100%' }}>
                <Alert
                  type="success"
                  showIcon
                  icon={<CheckCircleOutlined />}
                  message={`开书完成，共生成 ${artifacts.length} 份核心文档（设定 / 角色 / 大纲）`}
                  description="可展开预览任意文档，确认无误后点「采纳并生成章节」即可直接开始写第一章。"
                />
                <Collapse
                  size="small"
                  onChange={(keys) => {
                    const list = Array.isArray(keys) ? keys : [keys]
                    for (const id of list) {
                      if (id) void handleLoadPreview(String(id))
                    }
                  }}
                  items={artifacts.map(item => ({
                    key: item.id,
                    label: `${item.rel_path}${loadingPreviewId === item.id ? '（加载中…）' : ''}`,
                    children: previews[item.id] ? (
                      <pre style={{ margin: 0, maxHeight: 260, overflow: 'auto', whiteSpace: 'pre-wrap', fontSize: 12, background: '#f8fafc', padding: 10, borderRadius: 6 }}>
                        {previews[item.id].content || '（空）'}
                        {previews[item.id].truncated ? '\n\n…（已截断）' : ''}
                      </pre>
                    ) : <Text type="secondary">正在读取内容…</Text>,
                  }))}
                />
                <Space wrap>
                  <Button type="primary" size="large" icon={<CheckCircleOutlined />} loading={committing} onClick={() => { void handleCommit() }}>
                    采纳并生成章节
                  </Button>
                  <Button danger loading={cancelling} disabled={committing} onClick={() => { void handleCancel() }}>
                    丢弃重来
                  </Button>
                </Space>
              </Space>
            )}
          </Space>
        </Card>

        <Card size="small" style={{ borderRadius: 10 }} styles={{ body: { padding: '10px 16px' } }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <Space wrap size={8}>
              <Text type="secondary" style={{ fontSize: 12 }}>手动起步：</Text>
              <Button size="small" onClick={onCreateOutline}>创建大纲</Button>
              <Button size="small" onClick={onCreateChapter}>新建第一章</Button>
              <Button size="small" onClick={onOpenWritingBibleEditor}>写作圣经</Button>
            </Space>
            <Button size="small" type="link" onClick={() => setShowMoreOptions(v => !v)}>
              {showMoreOptions ? '收起旧版方式' : '旧版开书方式'}
            </Button>
          </div>
          {showMoreOptions && (
            <Space wrap style={{ marginTop: 10, paddingTop: 10, borderTop: '1px dashed #e5e7eb' }}>
              <Button size="small" icon={<ExperimentOutlined />} loading={incubatingOriginal} onClick={onRunOriginalIncubator}>
                旧版原创孵化
              </Button>
              <Button size="small" onClick={onOpenReferenceConfig}>参考仿写配置</Button>
              <Button size="small" loading={planning} onClick={onRunPlan}>旧版 AI 规划</Button>
            </Space>
          )}
        </Card>
      </div>
    </div>
  )
}
