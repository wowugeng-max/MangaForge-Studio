import React, { useMemo } from 'react'
import { Button, Card, Empty, Space, Tag, Typography } from 'antd'
import { PlayCircleOutlined } from '@ant-design/icons'
import { buildNovelLobbyModel } from './novelLobbyModel'

const { Title, Text } = Typography

interface NovelLobbyDashboardProps {
  projects: any[]
  onOpenProject: (projectId: number) => void
  onCreateProject: () => void
}

function getProjectId(project: any) {
  const projectId = Number(project?.id)
  return Number.isFinite(projectId) ? projectId : null
}

export default function NovelLobbyDashboard({ projects, onOpenProject, onCreateProject }: NovelLobbyDashboardProps) {
  const model = useMemo(() => buildNovelLobbyModel(projects), [projects])
  const featured = model.featuredProject

  const openProject = (project: any) => {
    const projectId = getProjectId(project)
    if (projectId == null) return
    onOpenProject(projectId)
  }

  if (!featured) {
    return (
      <Card style={{ borderRadius: 12, marginBottom: 16 }}>
        <Empty description="还没有小说项目">
          <Button type="primary" onClick={onCreateProject}>新建小说</Button>
        </Empty>
      </Card>
    )
  }

  return (
    <Card
      size="small"
      style={{ borderRadius: 12, marginBottom: 16 }}
      styles={{ body: { padding: '14px 18px' } }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' }}>
        <Space direction="vertical" size={6} style={{ minWidth: 0 }}>
          <Space wrap size={8} align="center">
            <Text type="secondary" style={{ fontSize: 12 }}>继续写作</Text>
            <Title level={5} style={{ margin: 0, wordBreak: 'break-word' }}>
              {featured.project?.title || '未命名作品'}
            </Title>
            <Tag color="blue" bordered={false}>{featured.statusLabel}</Tag>
            <Tag bordered={false}>已写 {featured.writtenChapterCount}/{featured.chapterCount} 章</Tag>
            <Tag color="cyan" bordered={false}>{featured.writtenWordsLabel}</Tag>
            {featured.project?.length_target ? (
              <Tag color="purple" bordered={false}>{featured.project.length_target}</Tag>
            ) : null}
          </Space>
        </Space>

        <Button
          type="primary"
          icon={<PlayCircleOutlined />}
          onClick={() => openProject(featured.project)}
        >
          {featured.nextAction}
        </Button>
      </div>
    </Card>
  )
}
