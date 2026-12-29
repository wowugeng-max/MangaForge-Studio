import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { Alert, Button, Space, Tag, Tooltip, Typography, message } from 'antd'
import {
  ArrowRightOutlined,
  CheckCircleOutlined,
  DownOutlined,
  FileSyncOutlined,
  FileTextOutlined,
  LoadingOutlined,
  RobotOutlined,
  SafetyOutlined,
  StopOutlined,
  ThunderboltOutlined,
  UpOutlined,
  WarningOutlined,
} from '@ant-design/icons'
import type { EditorView } from '@codemirror/view'
import apiClient from '../../api/client'
import { axiosKernelRequest, createKernelJobApi } from '../../kernel/jobs/client'
import type { KernelActivityStep, ProjectStoryFlow } from '../../kernel/jobs/types'
import { QuickPolishModal } from './QuickPolishModal'
import { TrackingLedgerDrawer } from './TrackingLedgerDrawer'

const { Text } = Typography

const VERB_LABELS: Record<string, string> = {
  open_book: '深度开书',
  expand_outline: '扩写大纲',
  write_chapter: '内核写本章',
  write_continue: '日更续写',
  rewrite_chapter: '整章回炉',
  review_chapter: '多角色审稿',
  apply_review: '按建议改稿',
  deslop_chapter: '文件级去AI',
  adapt_pack: '适配 Skill',
}

function formatDuration(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000))
  const m = Math.floor(sec / 60)
  const s = sec % 60
  return m > 0 ? `${m}分${String(s).padStart(2, '0')}秒` : `${s}秒`
}

function stepTagColor(kind: KernelActivityStep['kind']): string {
  switch (kind) {
    case 'agent': return 'purple'
    case 'write': return 'green'
    case 'bash': return 'geekblue'
    case 'read': return 'default'
    case 'search': return 'cyan'
    case 'think': return 'gold'
    case 'message': return 'blue'
    default: return 'default'
  }
}

export function StoryFlowLiveStrip({
  projectId,
  activeChapterId,
  selectedModelId,
  proseEditorRef,
  isImmersiveShell = false,
  onSelectChapter,
  onProjectMutated,
}: {
  projectId: number
  activeChapterId?: number
  selectedModelId?: number
  proseEditorRef: React.MutableRefObject<EditorView | null>
  isImmersiveShell?: boolean
  onSelectChapter?: (chapterId: number) => void
  onProjectMutated?: () => void | Promise<void>
}) {
  const kernelApi = useMemo(() => createKernelJobApi(axiosKernelRequest(apiClient)), [])
  const [flow, setFlow] = useState<ProjectStoryFlow | null>(null)
  const [timelineOpen, setTimelineOpen] = useState(true)
  const [syncingChapters, setSyncingChapters] = useState(false)
  const [cancellingJobId, setCancellingJobId] = useState('')
  const [dismissedFailedJobId, setDismissedFailedJobId] = useState('')
  const [trackingOpen, setTrackingOpen] = useState(false)
  const [polishOpen, setPolishOpen] = useState(false)

  const refreshFlow = useCallback(async () => {
    if (!projectId) return
    const res = await kernelApi.getStoryFlow(projectId)
    if (res.ok) setFlow(res.flow)
  }, [kernelApi, projectId])

  const hasActiveJob = Boolean(flow && flow.active_jobs.length > 0)

  useEffect(() => {
    if (!projectId) return
    void refreshFlow()
  }, [projectId, activeChapterId, refreshFlow])

  useEffect(() => {
    if (!projectId) return
    const interval = hasActiveJob ? 1500 : 12000
    const timer = window.setInterval(() => {
      void refreshFlow()
    }, interval)
    return () => window.clearInterval(timer)
  }, [projectId, hasActiveJob, refreshFlow])

  const handleSyncOutlineChapters = async () => {
    if (!projectId) return
    setSyncingChapters(true)
    try {
      const res = await kernelApi.syncOutlineChapters(projectId)
      if (!res.ok) {
        message.error(res.message || '同步细纲章节失败')
        return
      }
      message.success(`已按细纲自动补齐 ${res.createdCount} 个空章`)
      await onProjectMutated?.()
      await refreshFlow()
    } finally {
      setSyncingChapters(false)
    }
  }

  const handleCancelActiveJob = async (jobId: string) => {
    setCancellingJobId(jobId)
    try {
      const res = await kernelApi.cancelJob(jobId)
      if (res.ok) {
        message.info('已发送停止请求')
        await refreshFlow()
      } else {
        message.error(res.message || '停止任务失败')
      }
    } finally {
      setCancellingJobId('')
    }
  }

  if (!projectId || !flow) return null

  const activeJob = flow.active_jobs[0] || null
  const activeProgress = activeJob?.progress || null
  const activeActivity = activeProgress?.activity || null
  const recentFailed = !activeJob
    && flow.recent_failed_job
    && flow.recent_failed_job.id !== dismissedFailedJobId
    && flow.recent_failed_job.error_message
    ? flow.recent_failed_job
    : null

  const showNextEmptyJump = Boolean(
    flow.next_empty_chapter
    && Number(flow.next_empty_chapter.id) !== Number(activeChapterId || 0),
  )

  return (
    <>
      <div
        className="novel-story-flow-live-strip"
        style={{
          flexShrink: 0,
          borderBottom: '1px solid #e5e7eb',
          background: activeJob ? '#f5f8ff' : '#fafafa',
          padding: isImmersiveShell ? '6px 14px' : '8px 16px',
        }}
      >
        {/* 1. 故事驱动脉络条（非沉浸模式下精简展示） */}
        {!isImmersiveShell && (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <Space size={[8, 6]} wrap align="center">
              <Text type="secondary" style={{ fontSize: 12 }}>
                设定 {flow.counts.worldbuilding} · 角色 {flow.counts.characters} · 细纲 {flow.counts.chapter_outlines} 章 · 正文 {flow.counts.written_chapters}/{flow.counts.chapters} 章
              </Text>
              <Tooltip title="点击查看/人工纠偏 oh-story 追踪账本">
                <Tag
                  bordered={false}
                  color={flow.tracking.stale_after_apply_review ? 'orange' : flow.tracking.has_state_json ? 'cyan' : 'default'}
                  style={{ cursor: 'pointer', margin: 0 }}
                  icon={flow.tracking.stale_after_apply_review ? <WarningOutlined /> : <SafetyOutlined />}
                  onClick={() => setTrackingOpen(true)}
                >
                  {flow.tracking.stale_after_apply_review
                    ? '追踪待核对（改稿后）'
                    : flow.tracking.has_state_json
                      ? `追踪至第 ${flow.tracking.last_committed_chapter ?? '?'} 章`
                      : '追踪账本'}
                </Tag>
              </Tooltip>
              {flow.counts.unlinked_outline_chapters > 0 && (
                <Button
                  size="small"
                  type="primary"
                  ghost
                  icon={<FileSyncOutlined />}
                  loading={syncingChapters}
                  onClick={() => void handleSyncOutlineChapters()}
                >
                  补齐 {flow.counts.unlinked_outline_chapters} 个空章
                </Button>
              )}
              {showNextEmptyJump && flow.next_empty_chapter && onSelectChapter && (
                <Button
                  size="small"
                  type="link"
                  icon={<ArrowRightOutlined />}
                  onClick={() => onSelectChapter(flow.next_empty_chapter!.id)}
                  style={{ paddingInline: 4 }}
                >
                  跳至第 {flow.next_empty_chapter.chapter_no} 章
                </Button>
              )}
            </Space>

            <Space size={6} wrap>
              {activeChapterId ? (
                <Tooltip title="在编辑器中选中一段文字（或放光标到某段），3~5 秒直调精修">
                  <Button
                    size="small"
                    icon={<ThunderboltOutlined style={{ color: '#722ed1' }} />}
                    onClick={() => setPolishOpen(true)}
                  >
                    划词精修
                  </Button>
                </Tooltip>
              ) : null}
            </Space>
          </div>
        )}

        {/* 2. 内核实时活动透视面板 */}
        {activeJob && (
          <div
            style={{
              marginTop: isImmersiveShell ? 0 : 8,
              padding: '8px 12px',
              borderRadius: 8,
              border: '1px solid #bfdbfe',
              background: '#ffffff',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <Space size={[6, 4]} wrap align="center">
                {activeJob.status === 'awaiting_selection'
                  ? <CheckCircleOutlined style={{ color: '#16a34a' }} />
                  : <LoadingOutlined style={{ color: '#2563eb' }} />}
                <Text strong style={{ fontSize: 13 }}>
                  {VERB_LABELS[activeJob.verb] || activeJob.verb}
                </Text>
                {activeActivity?.driver === 'claude-code' ? <Tag color="purple">Claude Code</Tag> : null}
                {activeActivity?.driver === 'codex' ? <Tag color="geekblue">Codex</Tag> : null}
                {activeActivity?.model_name ? <Tag>{activeActivity.model_name}</Tag> : null}
                <Tag color="blue" bordered={false}>
                  {activeActivity?.current_step || activeProgress?.hint || '内核运行中…'}
                </Tag>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  已耗时 {formatDuration(activeProgress?.elapsed_ms || 0)}
                </Text>
                {activeActivity && activeActivity.tool_calls > 0 ? (
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    · 工具调用 {activeActivity.tool_calls} 次
                  </Text>
                ) : null}
                {activeActivity && activeActivity.usage.input_tokens > 0 ? (
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    · Token {Math.round((activeActivity.usage.input_tokens + activeActivity.usage.output_tokens) / 1000 * 10) / 10}k
                  </Text>
                ) : null}
              </Space>

              <Space size={6}>
                {activeActivity && activeActivity.steps.length > 0 && (
                  <Button
                    size="small"
                    type="text"
                    icon={timelineOpen ? <UpOutlined /> : <DownOutlined />}
                    onClick={() => setTimelineOpen(prev => !prev)}
                  >
                    {timelineOpen ? '收起轨迹' : `轨迹 (${activeActivity.steps.length})`}
                  </Button>
                )}
                {activeJob.status !== 'awaiting_selection' && (
                  <Button
                    size="small"
                    danger
                    icon={<StopOutlined />}
                    loading={cancellingJobId === activeJob.id}
                    onClick={() => void handleCancelActiveJob(activeJob.id)}
                  >
                    停止
                  </Button>
                )}
              </Space>
            </div>

            {activeActivity && activeActivity.touched_files.length > 0 && (
              <div style={{ marginTop: 6, display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center' }}>
                <Text type="secondary" style={{ fontSize: 11 }}>已写入：</Text>
                {activeActivity.touched_files.slice(-6).map(fp => (
                  <Tag key={fp} icon={<FileTextOutlined />} color="green" bordered={false} style={{ fontSize: 11, margin: 0 }}>
                    {fp}
                  </Tag>
                ))}
              </div>
            )}

            {timelineOpen && activeActivity && activeActivity.steps.length > 0 && (
              <div
                style={{
                  marginTop: 8,
                  paddingTop: 6,
                  borderTop: '1px dashed #e2e8f0',
                  maxHeight: 140,
                  overflowY: 'auto',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                }}
              >
                {activeActivity.steps.slice(-8).map((step, idx) => (
                  <div key={`${step.ts}-${idx}`} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                    <RobotOutlined style={{ color: '#94a3b8', fontSize: 11 }} />
                    <Tag color={stepTagColor(step.kind)} bordered={false} style={{ margin: 0, fontSize: 11 }}>
                      {step.label}
                    </Tag>
                    {step.detail ? (
                      <Text type="secondary" ellipsis style={{ fontSize: 11, maxWidth: 480 }}>
                        {step.detail}
                      </Text>
                    ) : null}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* 3. 最近失败任务清晰诊断条（不再黑盒消失） */}
        {recentFailed && (
          <Alert
            style={{ marginTop: isImmersiveShell ? 0 : 8 }}
            type="error"
            showIcon
            closable
            onClose={() => setDismissedFailedJobId(recentFailed.id)}
            message={`${VERB_LABELS[recentFailed.verb] || recentFailed.verb}失败（${recentFailed.error_code || 'ENGINE_FAILED'}）`}
            description={recentFailed.error_message}
          />
        )}
      </div>

      <TrackingLedgerDrawer
        open={trackingOpen}
        projectId={projectId}
        onClose={() => {
          setTrackingOpen(false)
          void refreshFlow()
        }}
      />

      {activeChapterId ? (
        <QuickPolishModal
          open={polishOpen}
          chapterId={activeChapterId}
          modelId={selectedModelId}
          proseEditorRef={proseEditorRef}
          onClose={() => setPolishOpen(false)}
        />
      ) : null}
    </>
  )
}
