import React from 'react'
import { DownOutlined, MoreOutlined, UpOutlined } from '@ant-design/icons'
import { Button, Popover, Space, Tag, Tooltip, Typography } from 'antd'
import {
  buildChapterWorkflowPresenter,
  type ChapterWorkflowInput,
  type ChapterWorkflowPresenter,
} from './chapter-workflow-presenter'
import type { ChapterHeaderStatus } from './chapter-header-status'
import type { WritingCockpitActionKey } from './writingCockpitModel'

const SAVE_DOT_LABELS = { saved: '已保存', saving: '保存中', error: '保存失败' } as const


const MODEL_ACTION_KEYS = new Set([
  'generate',
  'repair_generate',
  'refresh_current_quality',
  'apply_editor_revision',
  'create_editor_report',
  'accept_chapter_and_continue',
  'write_continue',
  'expand_outline',
])

const LOCAL_ACTION_KEYS = new Set([
  'repair_materials',
  'sync_story_state',
  'open_story_assets',
  'open_versions',
  'view_brief',
  'view_quality',
  'open_generation_diagnostics',
])

function crystalClassForAction(key: string, kind?: string) {
  if (kind === 'danger') return 'novel-btn-crystal novel-btn-crystal-model'
  if (MODEL_ACTION_KEYS.has(key) || kind === 'primary') return 'novel-btn-crystal novel-btn-crystal-model'
  if (LOCAL_ACTION_KEYS.has(key)) return 'novel-btn-crystal novel-btn-crystal-local'
  if (kind === 'ghost') return 'novel-btn-crystal novel-btn-crystal-display'
  // secondary rewrite/generate etc. already covered; remaining defaults are display
  if (key === 'generate' || /复检|重写|生成|修订|修复/.test(String(kind || ''))) {
    return 'novel-btn-crystal novel-btn-crystal-model'
  }
  return 'novel-btn-crystal novel-btn-crystal-display'
}

function normalizeDetailsSummary(summary?: string | string[]): string[] {
  if (!summary) return []
  const parts = Array.isArray(summary) ? summary : String(summary).split(' · ')
  return parts.map(part => String(part || '').trim()).filter(Boolean)
}

const { Text, Title } = Typography

export type ChapterActionBarHandlers = {
  onGenerate: () => void
  onRepairGenerate: () => void
  onRepairMaterials: () => void
  onRefreshQuality: () => void
  onCreateEditorReport: () => void
  onApplyEditorRevision: () => void
  onSyncStoryState: () => void
  onAcceptAndContinue: () => void
  onWriteContinue: () => void
  onWriteContinueCount?: (count: number) => void
  onExpandOutline: () => void
  onOpenStoryAssets: () => void
  onOpenDiagnostics: () => void
  onOpenVersions: () => void
  onOpenBrief: () => void
  onOpenQuality: () => void
}

export function ChapterActionBar({
  input,
  loading = false,
  primaryDisabled = false,
  title,
  headerStatus,
  menuExtra,
  trailing,
  detailsOpen = false,
  compactReasonRow = false,
  onToggleDetails,
  detailsSummary,
  handlers,
  presenter: presenterOverride,
}: {
  input?: ChapterWorkflowInput
  loading?: boolean
  primaryDisabled?: boolean
  title?: React.ReactNode
  headerStatus?: ChapterHeaderStatus
  menuExtra?: React.ReactNode
  trailing?: React.ReactNode
  detailsOpen?: boolean
  compactReasonRow?: boolean
  onToggleDetails?: () => void
  detailsSummary?: string | string[]
  handlers: ChapterActionBarHandlers
  presenter?: ChapterWorkflowPresenter
}) {
  const presenter = presenterOverride || buildChapterWorkflowPresenter(input || {})
  const [moreOpen, setMoreOpen] = React.useState(false)

  const run = (key: string) => {
    setMoreOpen(false)
    switch (key) {
      case 'generate':
        handlers.onGenerate()
        break
      case 'repair_generate':
        handlers.onRepairGenerate()
        break
      case 'repair_materials':
        handlers.onRepairMaterials()
        break
      case 'refresh_current_quality':
        handlers.onRefreshQuality()
        break
      case 'create_editor_report':
        handlers.onCreateEditorReport()
        break
      case 'apply_editor_revision':
        handlers.onApplyEditorRevision()
        break
      case 'sync_story_state':
        handlers.onSyncStoryState()
        break
      case 'accept_chapter_and_continue':
        handlers.onAcceptAndContinue()
        break
      case 'write_continue':
        handlers.onWriteContinue()
        break
      case 'expand_outline':
        handlers.onExpandOutline()
        break
      case 'open_story_assets':
        handlers.onOpenStoryAssets()
        break
      case 'open_generation_diagnostics':
        handlers.onOpenDiagnostics()
        break
      case 'open_versions':
        handlers.onOpenVersions()
        break
      case 'view_brief':
        handlers.onOpenBrief()
        break
      case 'view_quality':
        handlers.onOpenQuality()
        break
      default:
        break
    }
  }

  const phaseColor = presenter.phase === 'ready_next'
    ? 'green'
    : presenter.phase === 'failed_admission' || presenter.phase === 'blocked_materials'
      ? 'red'
      : presenter.phase === 'needs_revision' || presenter.phase === 'needs_state_sync'
        ? 'gold'
        : 'blue'

  const primaryDanger = presenter.primaryAction.kind === 'danger'
  const summaryItems = normalizeDetailsSummary(detailsSummary)
  const hideReasonRow = Boolean(
    compactReasonRow
    && !detailsOpen
    && presenter.phase !== 'failed_admission'
    && presenter.phase !== 'blocked_materials',
  )

  return (
    <div className="chapter-action-bar">
      <div className="chapter-action-bar-top">
        <div className="chapter-action-bar-titleblock">
          {title ? (
            <div className="chapter-action-bar-title-row">
              {typeof title === 'string' ? (
                <Title level={5} className="chapter-action-bar-title">{title}</Title>
              ) : title}
            </div>
          ) : null}
          <div className="chapter-action-bar-tags">
            <Tag color={phaseColor} bordered={false}>{presenter.phaseLabel}</Tag>
            {headerStatus ? (
              <>
                <span className="chapter-action-bar-word-label">{headerStatus.wordLabel}</span>
                {headerStatus.sessionLabel ? (
                  <span className="chapter-action-bar-session-label">{headerStatus.sessionLabel}</span>
                ) : null}
                {headerStatus.saveDot ? (
                  <Tooltip title={SAVE_DOT_LABELS[headerStatus.saveDot]}>
                    <span className={`chapter-action-bar-save-dot is-${headerStatus.saveDot}`} aria-label={SAVE_DOT_LABELS[headerStatus.saveDot]} />
                  </Tooltip>
                ) : null}
              </>
            ) : null}
          </div>
        </div>

        <div className="chapter-action-bar-actions">
          <Button
            type={primaryDanger ? 'primary' : 'default'}
            danger={primaryDanger}
            className={crystalClassForAction(String(presenter.primaryAction.key), presenter.primaryAction.kind)}
            disabled={primaryDisabled}
            loading={loading}
            onClick={() => run(presenter.primaryAction.key)}
          >
            {presenter.primaryAction.label}
          </Button>
          <Popover
            trigger="click"
            open={moreOpen}
            onOpenChange={setMoreOpen}
            placement="bottomRight"
            overlayClassName="chapter-action-bar-menu-popover"
            content={(
              <div className="chapter-action-bar-menu">
                <Space direction="vertical" size={6} style={{ width: '100%' }}>
                  {presenter.secondaryActions.map(action => (
                    action.key === 'write_continue' ? (
                      <div key="write_continue-choices" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, width: '100%' }}>
                        <Button
                          block
                          className={crystalClassForAction('write_continue', action.kind)}
                          onClick={() => {
                            setMoreOpen(false)
                            if (handlers.onWriteContinueCount) handlers.onWriteContinueCount(1)
                            else handlers.onWriteContinue()
                          }}
                        >
                          续写 1 章
                        </Button>
                        <Button
                          block
                          className={crystalClassForAction('write_continue', action.kind)}
                          onClick={() => {
                            setMoreOpen(false)
                            if (handlers.onWriteContinueCount) handlers.onWriteContinueCount(2)
                            else handlers.onWriteContinue()
                          }}
                        >
                          连写 2 章
                        </Button>
                      </div>
                    ) : (
                      <Button
                        key={`${action.key}-${action.label}`}
                        block
                        type={action.kind === 'ghost' ? 'text' : 'default'}
                        className={crystalClassForAction(String(action.key), action.kind)}
                        onClick={() => run(action.key)}
                      >
                        {action.label}
                      </Button>
                    )
                  ))}
                  {menuExtra}
                </Space>
              </div>
            )}
          >
            <Button className="novel-editor-more-actions" icon={<MoreOutlined />}>更多</Button>
          </Popover>
          {hideReasonRow && onToggleDetails ? (
            <Tooltip title={summaryItems.length ? summaryItems.join(' · ') : presenter.reasonText}>
              <Button
                size="small"
                type="text"
                icon={<DownOutlined />}
                onClick={onToggleDetails}
                aria-expanded={false}
                aria-label="展开详情"
              >
                详情
              </Button>
            </Tooltip>
          ) : null}
          {trailing}
        </div>
      </div>

      {!hideReasonRow && (
        <div className="chapter-action-bar-reason-row">
          <Text type="secondary" className="chapter-action-bar-reason">
            {presenter.reasonText}
          </Text>
          {onToggleDetails ? (
            <button
              type="button"
              className={`chapter-action-bar-details-toggle${detailsOpen ? ' is-open' : ''}`}
              onClick={onToggleDetails}
              aria-expanded={detailsOpen}
              aria-label={detailsOpen ? '收起详情' : '展开详情'}
            >
              <span className="chapter-action-bar-details-toggle-label">
                {detailsOpen ? <UpOutlined /> : <DownOutlined />}
                <span>{detailsOpen ? '收起详情' : '展开详情'}</span>
              </span>
              {!detailsOpen ? (
                <span className="chapter-action-bar-details-toggle-summary" aria-hidden={summaryItems.length === 0}>
                  {summaryItems.length > 0
                    ? summaryItems.map(item => (
                        <span key={item} className="chapter-action-bar-details-chip">{item}</span>
                      ))
                    : <span className="chapter-action-bar-details-chip is-muted">查看队列与交稿状态</span>}
                </span>
              ) : (
                <span className="chapter-action-bar-details-toggle-hint">点击收起辅助面板</span>
              )}
            </button>
          ) : null}
        </div>
      )}
    </div>
  )
}

export type { WritingCockpitActionKey }
