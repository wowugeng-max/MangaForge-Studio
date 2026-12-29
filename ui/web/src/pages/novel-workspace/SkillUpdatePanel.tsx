import React, { useCallback, useEffect, useState } from 'react'
import { Alert, Button, Select, Space, Switch, Tag, Typography, message } from 'antd'
import { CloudDownloadOutlined, ReloadOutlined } from '@ant-design/icons'
import apiClient from '../../api/client'

const { Text } = Typography

type SkillUpdateStatusPayload = {
  policy: {
    auto_check: boolean
    auto_update: boolean
    check_interval_ms: number
  }
  last_checked_at: string | null
  last_updated_at: string | null
  last_result: string
  last_error: string
  busy_jobs?: number
  oh_story_core: {
    installed: boolean
    current_revision: string
    latest_revision: string
    update_available: boolean
    incomplete_install: boolean
    agents_version: number | null
    error?: string
  }
  writing_skills: Array<{
    id: string
    label: string
    current_revision: string
    latest_revision: string
    update_available: boolean
    error?: string
  }>
}

const INTERVAL_OPTIONS = [
  { value: 30 * 60 * 1000, label: '每 30 分钟' },
  { value: 2 * 60 * 60 * 1000, label: '每 2 小时' },
  { value: 6 * 60 * 60 * 1000, label: '每 6 小时' },
  { value: 24 * 60 * 60 * 1000, label: '每天一次' },
]

function shortRev(rev?: string): string {
  const s = String(rev || '').trim()
  return s ? s.slice(0, 7) : '—'
}

export function SkillUpdatePanel({
  open,
  onUpdated,
}: {
  open: boolean
  onUpdated?: () => void
}) {
  const [status, setStatus] = useState<SkillUpdateStatusPayload | null>(null)
  const [loading, setLoading] = useState(false)
  const [checking, setChecking] = useState(false)
  const [updating, setUpdating] = useState(false)
  const [savingPolicy, setSavingPolicy] = useState(false)

  const loadStatus = useCallback(async () => {
    setLoading(true)
    try {
      const res = await apiClient.get('/novel/oh-story/core/update-status')
      if (res.data?.ok) setStatus(res.data)
    } catch {
      // ignore initial load error in offline / minimal test environments
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (open) void loadStatus()
  }, [open, loadStatus])

  const updatePolicy = async (patch: Partial<SkillUpdateStatusPayload['policy']>) => {
    setSavingPolicy(true)
    try {
      const res = await apiClient.put('/novel/oh-story/core/update-policy', patch)
      if (res.data?.ok) {
        setStatus(res.data)
        message.success('更新策略已保存')
      }
    } catch (error: any) {
      message.error(error?.response?.data?.error || '保存更新策略失败')
    } finally {
      setSavingPolicy(false)
    }
  }

  const handleCheck = async () => {
    setChecking(true)
    try {
      const res = await apiClient.post('/novel/oh-story/core/check-updates', { auto_apply: false })
      if (res.data?.ok) {
        setStatus(res.data)
        const pendingSkills = (res.data.writing_skills || []).filter((s: any) => s.update_available).length
        const hasAny = Boolean(res.data.oh_story_core?.update_available) || pendingSkills > 0
        if (hasAny) message.info('检测到可用更新，可点击「一键更新」升级')
        else message.success('oh-story 核心套件与已安装 Skill 均已是最新版本')
      }
    } catch (error: any) {
      message.error(error?.response?.data?.error || '检测更新失败')
    } finally {
      setChecking(false)
    }
  }

  const handleApply = async (target: 'all' | 'oh-story-core' | 'writing-skills' = 'all') => {
    setUpdating(true)
    try {
      const res = await apiClient.post('/novel/oh-story/core/apply-updates', { target })
      if (res.data?.ok) {
        setStatus(res.data)
        const updated: string[] = Array.isArray(res.data.updated_targets) ? res.data.updated_targets : []
        if (updated.length > 0) {
          message.success(`已更新：${updated.join('、')}`)
          onUpdated?.()
        } else {
          message.info('当前已是最新版本，无需更新')
        }
      }
    } catch (error: any) {
      if (error?.response?.data?.snapshot) setStatus(error.response.data.snapshot)
      message.error(error?.response?.data?.error || '执行更新失败')
    } finally {
      setUpdating(false)
    }
  }

  const core = status?.oh_story_core
  const pendingSkills = (status?.writing_skills || []).filter(item => item.update_available)
  const hasAnyUpdate = Boolean(core?.update_available) || pendingSkills.length > 0

  return (
    <Space direction="vertical" size={8} style={{ width: '100%' }}>
      <Space style={{ justifyContent: 'space-between', width: '100%' }} wrap>
        <Space size={8} wrap>
          <Text strong>oh-story 核心套件与 Skill 更新</Text>
          {core ? (
            !core.installed ? (
              <Tag color="default">未安装</Tag>
            ) : core.update_available ? (
              <Tag color="orange">发现新版本</Tag>
            ) : (
              <Tag color="green">已是最新</Tag>
            )
          ) : null}
          {core?.current_revision ? (
            <Text type="secondary" code>
              当前 {shortRev(core.current_revision)}
            </Text>
          ) : null}
          {core?.latest_revision && core.latest_revision !== core.current_revision ? (
            <Text type="warning" code>
              最新 {shortRev(core.latest_revision)}
            </Text>
          ) : null}
        </Space>
        <Space size={8}>
          <Button
            size="small"
            icon={<ReloadOutlined />}
            loading={checking || loading}
            onClick={() => void handleCheck()}
          >
            检测更新
          </Button>
          <Button
            size="small"
            type={hasAnyUpdate ? 'primary' : 'default'}
            icon={<CloudDownloadOutlined />}
            loading={updating}
            onClick={() => void handleApply('all')}
          >
            {core && !core.installed ? '立即安装 oh-story' : '一键更新'}
          </Button>
        </Space>
      </Space>

      <Space wrap size={[16, 8]} align="center">
        <Space size={6}>
          <Switch
            size="small"
            checked={status?.policy.auto_check ?? true}
            loading={savingPolicy}
            onChange={checked => void updatePolicy({ auto_check: checked })}
          />
          <Text>启动及定时自动检测</Text>
        </Space>
        <Space size={6}>
          <Switch
            size="small"
            checked={status?.policy.auto_update ?? true}
            loading={savingPolicy}
            onChange={checked => void updatePolicy({ auto_update: checked })}
          />
          <Text>无内核任务运行时自动更新</Text>
        </Space>
        <Select
          size="small"
          value={status?.policy.check_interval_ms ?? 6 * 60 * 60 * 1000}
          options={INTERVAL_OPTIONS}
          disabled={savingPolicy || !(status?.policy.auto_check ?? true)}
          onChange={value => void updatePolicy({ check_interval_ms: value })}
          style={{ width: 120 }}
        />
      </Space>

      {pendingSkills.length > 0 ? (
        <Text type="secondary" style={{ fontSize: 12 }}>
          有新版本的第三方写作 Skill：{pendingSkills.map(s => `${s.label} (${shortRev(s.current_revision)} → ${shortRev(s.latest_revision)})`).join('、')}
        </Text>
      ) : null}

      {status?.last_result === 'deferred_busy' ? (
        <Alert
          type="info"
          showIcon
          message="已检测到新版本，因当前有内核任务运行，将在任务空闲后自动更新"
        />
      ) : null}

      {status?.last_error ? (
        <Text type="danger" style={{ fontSize: 12 }}>
          最近检测/更新异常：{status.last_error}
        </Text>
      ) : null}

      <Text type="secondary" style={{ fontSize: 12 }}>
        上次检测：{status?.last_checked_at || '尚未检测'}
        {status?.last_updated_at ? ` · 最近更新：${status.last_updated_at}` : ''}
      </Text>
    </Space>
  )
}
