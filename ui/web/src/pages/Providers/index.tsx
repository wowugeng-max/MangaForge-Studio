import React, { useEffect, useMemo, useState } from 'react'
import { Badge, Button, Card, Col, Collapse, Divider, Drawer, Form, Input, message, Popconfirm, Radio, Row, Select, Space, Switch, Table, Tag, Tooltip, Typography, Statistic } from 'antd'
import { ApiOutlined, CheckCircleOutlined, CodeOutlined, DeleteOutlined, EditOutlined, GlobalOutlined, MinusCircleOutlined, PlusOutlined, ReloadOutlined, SettingOutlined, ThunderboltOutlined } from '@ant-design/icons'
import { providerApi, type ProviderData } from '../../api/providers'

const { Text, Title } = Typography
const { TextArea } = Input

export const PRESET_PROVIDERS = [
  {
    label: '阿里云 (千问/万相)',
    color: 'orange',
    data: {
      id: 'aliyun_dashscope',
      display_name: '阿里百炼 (DashScope)',
      api_format: 'openai_compatible',
      auth_type: 'Bearer',
      response_mode: 'auto',
      service_type: 'llm',
      default_base_url: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      supported_modalities: ['chat', 'vision', 'text_to_image', 'image_to_image', 'text_to_video', 'image_to_video'],
      is_active: true,
      endpoints: {
        chat: '/chat/completions',
        vision: '/chat/completions',
        text_to_image: {
          url: 'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation',
          payload_template: {
            model: '{{model}}',
            input: {
              messages: [
                {
                  role: 'user',
                  content: [
                    { text: '{{prompt}}' },
                  ],
                },
              ],
            },
            parameters: {
              size: '{{size}}',
              prompt_extend: false,
            },
          },
          result_extractor: 'output.choices.0.message.content.0.image',
          model_routes: [
            {
              match: 'wanx',
              url: 'https://dashscope.aliyuncs.com/api/v1/services/aigc/text2image/image-synthesis',
              poll_url: 'https://dashscope.aliyuncs.com/api/v1/tasks/{{task_id}}',
              headers: { 'X-DashScope-Async': 'enable' },
              payload_template: {
                model: '{{model}}',
                input: { prompt: '{{prompt}}' },
                parameters: {
                  size: '{{size}}',
                  n: '{{n}}',
                  seed: '{{seed}}',
                },
              },
              task_id_extractor: 'output.task_id',
              status_extractor: 'output.task_status',
              result_extractor: 'output.results.0.url',
            },
          ],
        },
        image_to_image: {
          url: 'https://dashscope.aliyuncs.com/api/v1/services/aigc/text2image/image-synthesis',
          poll_url: 'https://dashscope.aliyuncs.com/api/v1/tasks/{{task_id}}',
          headers: { 'X-DashScope-Async': 'enable' },
          payload_template: {
            model: '{{model}}',
            input: { prompt: '{{prompt}}', ref_img: '{{image_url}}' },
            parameters: { size: '{{size}}' },
          },
          task_id_extractor: 'output.task_id',
          status_extractor: 'output.task_status',
          result_extractor: 'output.results.0.url',
        },
        text_to_video: {
          url: 'https://dashscope.aliyuncs.com/api/v1/services/aigc/video-generation/video-synthesis',
          poll_url: 'https://dashscope.aliyuncs.com/api/v1/tasks/{{task_id}}',
          headers: { 'X-DashScope-Async': 'enable' },
          payload_template: {
            model: '{{model}}',
            input: { prompt: '{{prompt}}' },
          },
          task_id_extractor: 'output.task_id',
          status_extractor: 'output.task_status',
          result_extractor: 'output.results.0.url',
        },
        image_to_video: {
          url: 'https://dashscope.aliyuncs.com/api/v1/services/aigc/video-generation/video-synthesis',
          poll_url: 'https://dashscope.aliyuncs.com/api/v1/tasks/{{task_id}}',
          headers: { 'X-DashScope-Async': 'enable' },
          payload_template: {
            model: '{{model}}',
            input: { prompt: '{{prompt}}', img_url: '{{image_url}}' },
          },
          task_id_extractor: 'output.task_id',
          status_extractor: 'output.task_status',
          result_extractor: 'output.results.0.url',
        },
      },
      custom_headers: {},
    },
  },
  {
    label: 'OpenAI Codex / Responses',
    color: 'geekblue',
    data: {
      id: 'openai-codex',
      display_name: 'OpenAI Codex / Responses',
      api_format: 'codex_responses',
      auth_type: 'Bearer',
      response_mode: 'auto',
      service_type: 'llm',
      default_base_url: 'https://api.openai.com/v1',
      supported_modalities: ['chat', 'vision'],
      is_active: true,
      endpoints: {
        responses: '/responses',
      },
    },
  },
  {
    label: 'Claude Code / Anthropic',
    color: 'purple',
    data: {
      id: 'claude-code',
      display_name: 'Claude Code / Anthropic',
      api_format: 'claude_code',
      auth_type: 'Bearer',
      response_mode: 'stream',
      service_type: 'llm',
      default_base_url: 'https://api.anthropic.com/v1',
      supported_modalities: ['chat', 'vision'],
      is_active: true,
      endpoints: {
        messages: '/messages',
      },
    },
  },
  {
    label: 'Claude Code（本机 CLI 登录态）',
    color: 'magenta',
    data: {
      id: 'claude-code-local',
      display_name: 'Claude Code (本机 CLI)',
      api_format: 'claude_code',
      auth_type: 'cli_login',
      response_mode: 'stream',
      service_type: 'llm',
      default_base_url: '',
      supported_modalities: ['chat', 'vision'],
      is_active: true,
      endpoints: {
        messages: '/messages',
      },
    },
  },
  {
    label: 'OpenAI 官方',
    color: 'green',
    data: {
      id: 'openai',
      display_name: 'OpenAI (ChatGPT)',
      api_format: 'openai_compatible',
      auth_type: 'Bearer',
      response_mode: 'auto',
      service_type: 'llm',
      default_base_url: 'https://api.openai.com/v1',
      supported_modalities: ['chat', 'vision', 'text_to_image', 'image_to_image'],
      is_active: true,
      endpoints: {
        chat: '/chat/completions',
        vision: '/chat/completions',
        text_to_image: '/images/generations',
        image_to_image: '/images/generations',
      },
    },
  },
  {
    label: 'Google Gemini',
    color: 'purple',
    data: {
      id: 'gemini',
      display_name: 'Google Gemini',
      api_format: 'gemini_native',
      auth_type: 'Bearer',
      response_mode: 'auto',
      service_type: 'llm',
      default_base_url: 'https://generativelanguage.googleapis.com/v1beta',
      supported_modalities: ['chat', 'vision'],
      is_active: true,
      endpoints: {},
      custom_headers: {},
    },
  },
  {
    label: 'DeepSeek 官方',
    color: 'cyan',
    data: {
      id: 'deepseek',
      display_name: 'DeepSeek 官方',
      api_format: 'openai_compatible',
      auth_type: 'Bearer',
      response_mode: 'auto',
      service_type: 'llm',
      default_base_url: 'https://api.deepseek.com/v1',
      supported_modalities: ['chat'],
      is_active: true,
      endpoints: { chat: '/chat/completions' },
    },
  },
  {
    label: '火山引擎 (豆包)',
    color: 'blue',
    data: {
      id: 'volcengine',
      display_name: '火山引擎 (豆包)',
      api_format: 'openai_compatible',
      auth_type: 'Bearer',
      response_mode: 'auto',
      service_type: 'llm',
      default_base_url: 'https://ark.cn-beijing.volces.com/api/v3',
      supported_modalities: ['chat', 'vision'],
      is_active: true,
      endpoints: { chat: '/chat/completions', vision: '/chat/completions' },
    },
  },
]

export function buildProviderSubmitPayload(values: Record<string, any>):
  | { ok: true; payload: Record<string, any> }
  | { ok: false; error: string } {
  const headersObj: Record<string, string> = {}
  ;(values.custom_headers_list || []).forEach((item: any) => {
    if (item?.key && item?.value) headersObj[item.key] = item.value
  })

  const parsedEndpoints: Record<string, any> = {}
  if (values.endpoints) {
    for (const [key, val] of Object.entries(values.endpoints)) {
      const strVal = String(val).trim()
      if (!strVal) continue
      if (strVal.startsWith('{')) {
        try {
          parsedEndpoints[key] = JSON.parse(strVal)
        } catch {
          return { ok: false, error: `[${key}] 路由的 JSON 格式错误，请检查大括号和引号！` }
        }
      } else {
        parsedEndpoints[key] = strVal
      }
    }
  }

  const { custom_headers_list, ...restValues } = values
  return {
    ok: true,
    payload: { ...restValues, custom_headers: headersObj, endpoints: parsedEndpoints },
  }
}

export default function ProviderManager() {
  const [providers, setProviders] = useState<ProviderData[]>([])
  const [loading, setLoading] = useState(false)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [form] = Form.useForm()

  const loadData = async () => {
    setLoading(true)
    try {
      const { data } = await providerApi.getAll()
      setProviders(data)
    } catch {
      message.error('数据链路加载失败')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    loadData()
  }, [])

  const onEdit = (record?: ProviderData) => {
    if (record) {
      setEditingId(record.id)
      const headersObj = record.custom_headers || {}
      const headersList = Object.entries(headersObj).map(([key, value]) => ({ key, value }))
      const formattedEndpoints: Record<string, string> = {}
      if (record.endpoints) {
        Object.entries(record.endpoints).forEach(([key, val]) => {
          formattedEndpoints[key] = typeof val === 'object' ? JSON.stringify(val, null, 2) : val as string
        })
      }
      form.setFieldsValue({ ...record, custom_headers_list: headersList, endpoints: formattedEndpoints })
    } else {
      setEditingId(null)
      form.resetFields()
      form.setFieldsValue({ is_active: true, api_format: 'openai_compatible', auth_type: 'Bearer', response_mode: 'auto', service_type: 'llm', supported_modalities: ['chat'], custom_headers_list: [], endpoints: {} })
    }
    setDrawerOpen(true)
  }

  const onSave = async () => {
    try {
      const values = await form.validateFields()
      const normalized = buildProviderSubmitPayload(values)
      if (!normalized.ok) {
        message.error(normalized.error)
        return
      }
      const payload = normalized.payload
      if (editingId) await providerApi.update(editingId, payload)
      else await providerApi.create(payload)
      message.success(editingId ? '算力节点已重构' : '新厂商成功注入大动脉')
      setDrawerOpen(false)
      loadData()
    } catch (e: any) {
      if (e.errorFields) return
      message.error(e.response?.data?.detail || '操作失败')
    }
  }

  const protocolTag = (apiFormat: string) => {
    if (apiFormat === 'openai_compatible') return { color: 'cyan', label: 'STANDARD' }
    if (apiFormat === 'codex_responses') return { color: 'geekblue', label: 'CODEX' }
    if (apiFormat === 'claude_code') return { color: 'purple', label: 'CLAUDE' }
    return { color: 'purple', label: 'NATIVE' }
  }

  const columns = [
    { title: '厂商与 ID', key: 'name', render: (_: any, r: ProviderData) => <Space direction="vertical" size={0}><Text strong style={{ fontSize: 15 }}>{r.display_name}</Text><Text type="secondary" style={{ fontSize: 12, fontFamily: 'monospace' }}>{r.id}</Text></Space> },
    { title: '通信底座', key: 'api_format', render: (_: any, r: ProviderData) => { const protocol = protocolTag(r.api_format); return <Space size={4} wrap><Tag color={protocol.color} bordered={false} style={{ padding: '2px 8px' }}>{protocol.label}</Tag><Tag bordered={false}>{r.response_mode === 'stream' ? 'STREAM' : r.response_mode === 'non_stream' ? 'NON-STREAM' : 'AUTO'}</Tag></Space> } },
    { title: '算力模态', dataIndex: 'supported_modalities', render: (mods: string[]) => <Space size={[0, 4]} wrap>{mods?.map(m => <Tag key={m} bordered={false}>{m.toUpperCase()}</Tag>)}</Space> },
    { title: '状态', dataIndex: 'is_active', render: (a: boolean) => <Badge status={a ? 'processing' : 'default'} text={a ? '监听中' : '已断开'} /> },
    { title: '操作', align: 'right' as const, render: (_: any, record: ProviderData) => <Space><Tooltip title="配置参数"><Button type="text" shape="circle" icon={<EditOutlined style={{ color: '#1890ff' }} />} onClick={() => onEdit(record)} /></Tooltip><Popconfirm title="确定彻底断开此厂商算力？" onConfirm={() => providerApi.delete(record.id).then(loadData)} okText="确认" cancelText="取消" okButtonProps={{ danger: true }}><Button type="text" shape="circle" danger icon={<DeleteOutlined />} /></Popconfirm></Space> },
  ]

  return (
    <div style={{ padding: '24px 32px' }}>
      <Row gutter={24} style={{ marginBottom: '32px' }}>
        <Col span={18}>
          <Title level={2} style={{ margin: 0, letterSpacing: '-0.5px' }}>厂商中枢 <Text type="secondary" style={{ fontWeight: 400 }}>/ Provider Matrix</Text></Title>
          <Text type="secondary">通过 DSL 模板驱动协议，实现全网大模型算力的零代码动态接入与调度。</Text>
        </Col>
        <Col span={6} style={{ textAlign: 'right', alignSelf: 'center' }}>
          <Button type="primary" size="large" icon={<PlusOutlined />} onClick={() => onEdit()} style={{ borderRadius: '8px', height: '48px', padding: '0 24px', fontWeight: 600, boxShadow: '0 4px 12px rgba(24,144,255,0.35)' }}>接入新算力源</Button>
        </Col>
      </Row>

      <Row gutter={24} style={{ marginBottom: '24px' }}>
        <Col span={6}><Card variant="borderless" style={{ borderRadius: '12px' }} styles={{ body: { padding: '16px 24px' } }}><Statistic title="已就绪厂商" value={providers.length} prefix={<ApiOutlined style={{ color: '#1890ff' }} />} /></Card></Col>
        <Col span={6}><Card variant="borderless" style={{ borderRadius: '12px' }} styles={{ body: { padding: '16px 24px' } }}><Statistic title="活跃节点" value={providers.filter(p => p.is_active).length} prefix={<ThunderboltOutlined style={{ color: '#52c41a' }} />} /></Card></Col>
      </Row>

      <Card variant="borderless" style={{ borderRadius: '16px', boxShadow: '0 2px 16px rgba(0,0,0,0.03)' }} styles={{ body: { padding: '0' } }}>
        <Table dataSource={providers} columns={columns} rowKey="id" loading={loading} pagination={false} style={{ padding: '8px' }} />
      </Card>

      <Drawer title={<Space><CodeOutlined /> {editingId ? '编辑算力节点' : '接入全新引擎'}</Space>} width={650} onClose={() => setDrawerOpen(false)} open={drawerOpen} extra={<Button type="primary" onClick={onSave} icon={<CheckCircleOutlined />}>注入配置</Button>} styles={{ header: { borderBottom: '1px solid #f0f0f0' }, body: { padding: '24px' } }}>
        {!editingId && <div style={{ marginBottom: 24, padding: '12px 16px', background: '#f8fafc', borderRadius: 8, border: '1px dashed #cbd5e1' }}><div style={{ fontSize: 12, color: '#64748b', marginBottom: 8 }}>💡 一键填入主流厂商官方网关与 DSL 模板：</div><Space size={[8, 8]} wrap>{PRESET_PROVIDERS.map(preset => <Tag key={preset.data.id} color={preset.color} style={{ cursor: 'pointer', padding: '4px 8px', fontSize: 12 }} onClick={() => { const presetData = { ...preset.data }; const headersList = Object.entries(presetData.custom_headers || {}).map(([key, value]) => ({ key, value })); const formattedEndpoints: Record<string, string> = {}; if (presetData.endpoints) { Object.entries(presetData.endpoints).forEach(([key, val]) => { formattedEndpoints[key] = typeof val === 'object' ? JSON.stringify(val, null, 2) : String(val); }); } form.setFieldsValue({ ...presetData, custom_headers_list: headersList, endpoints: formattedEndpoints }); message.info(`已应用 ${preset.label} 预设配置`); }}>{preset.label}</Tag>)}</Space></div>}

        <Form form={form} layout="vertical" requiredMark={false}>
          <Title level={5} style={{ marginBottom: 16 }}>基础身份信息</Title>
          <Form.Item name="id" label="厂商唯一标识 (ID)" rules={[{ required: true, message: '标识必填' }]}><Input disabled={!!editingId} placeholder="如: volcengine, kimi" style={{ borderRadius: '6px' }} /></Form.Item>
          <Form.Item name="display_name" label="UI 显示名称" rules={[{ required: true, message: '名称必填' }]}><Input placeholder="如: 火山引擎 (豆包)" style={{ borderRadius: '6px' }} /></Form.Item>
          <Divider style={{ margin: '24px 0' }} />
          <Title level={5} style={{ marginBottom: 16 }}>协议与全局网关</Title>
          <Form.Item name="service_type" label="核心服务驱动类型" rules={[{ required: true, message: '必须指定算力类型' }]}><Radio.Group optionType="button" buttonStyle="solid"><Radio value="llm">🤖 AI 大语言/多模态模型</Radio><Radio value="comfyui">🚀 物理算力引擎 (ComfyUI)</Radio></Radio.Group></Form.Item>
          <Form.Item name="api_format" label="通信协议规范"><Select style={{ width: '100%' }}><Select.Option value="openai_compatible">OpenAI 标准兼容 (V1)</Select.Option><Select.Option value="codex_responses">Codex / OpenAI Responses</Select.Option><Select.Option value="claude_code">Claude Code / Anthropic Messages</Select.Option><Select.Option value="gemini_native">Google Gemini 原生</Select.Option></Select></Form.Item>
          <Form.Item name="auth_type" label="认证方式" extra="本机已登录 Claude Code CLI（订阅/OAuth）可直接选 cli_login，无需填 API Key。">
            <Select style={{ width: '100%' }}>
              <Select.Option value="Bearer">Bearer Token（标准/中转）</Select.Option>
              <Select.Option value="x-api-key">x-api-key（Anthropic 官方 API Key）</Select.Option>
              <Select.Option value="cli_login">本机 CLI 登录态（cli_login，免 Key）</Select.Option>
            </Select>
          </Form.Item>
          <Form.Item name="response_mode" label="响应返回模式" extra="流式可绕开部分网关的长请求超时；非流式适合短任务或不支持 stream 的厂商。">
            <Radio.Group optionType="button" buttonStyle="solid">
              <Radio value="auto">自动</Radio>
              <Radio value="stream">流式 Stream</Radio>
              <Radio value="non_stream">非流式</Radio>
            </Radio.Group>
          </Form.Item>
          <Form.Item name="default_base_url" label="官方 API 网关 (Base URL)" extra="💡 提示：所有未配置高级路由的请求，默认拼接此地址。"><Input prefix={<GlobalOutlined />} placeholder="https://..." style={{ borderRadius: '6px' }} /></Form.Item>
          <Divider style={{ margin: '24px 0' }} />
          <Title level={5} style={{ marginBottom: 16 }}>模态与开关</Title>
          <Form.Item name="supported_modalities" label="支持的生成能力" rules={[{ required: true }]}><Select mode="multiple" placeholder="请选择模态" style={{ width: '100%' }}><Select.Option value="chat">CHAT (文本对话)</Select.Option><Select.Option value="vision">VISION (视觉理解)</Select.Option><Select.Option value="text_to_image">T2I (纯文生图)</Select.Option><Select.Option value="image_to_image">I2I (图生图)</Select.Option><Select.Option value="text_to_video">T2V (纯文生视频)</Select.Option><Select.Option value="image_to_video">I2V (图生视频)</Select.Option></Select></Form.Item>
          <Form.Item name="is_active" label="当前节点状态" valuePropName="checked">
            <Switch checkedChildren="已激活" unCheckedChildren="已休眠" />
          </Form.Item>
          <Collapse ghost expandIconPosition="end" style={{ background: '#f8fafc', borderRadius: '8px', border: '1px solid #e2e8f0', marginTop: 24, padding: '4px 0' }}>
            <Collapse.Panel header={<Space><SettingOutlined style={{ color: '#64748b' }} /><Text strong style={{ color: '#334155' }}>高级路由覆盖与 DSL 映射模板</Text></Space>} key="1">
              <div style={{ marginBottom: 24 }}>
                <Text strong style={{ fontSize: 13, color: '#475569' }}>模态级方言映射 (DSL Overrides)</Text>
                <div style={{ fontSize: 12, color: '#94a3b8', marginBottom: 12 }}>支持直接填入 URL 或填入完整的 JSON DSL 映射模板以支持原生 API 渲染。</div>
                <Form.List name="custom_headers_list">
                  {(fields, { add, remove }) => <>{fields.map(({ key, name, ...restField }) => <Space key={key} style={{ display: 'flex', marginBottom: 8 }} align="baseline"><Form.Item {...restField} name={[name, 'key']} rules={[{ required: true }]}><Input placeholder="Header Key" style={{ width: 220 }} /></Form.Item><Form.Item {...restField} name={[name, 'value']} rules={[{ required: true }]}><Input placeholder="Header Value" style={{ width: 280 }} /></Form.Item><Button icon={<MinusCircleOutlined />} onClick={() => remove(name)} /></Space>)}<Button type="dashed" onClick={() => add()} icon={<PlusOutlined />}>添加自定义 Header</Button></>}
                </Form.List>
                <Divider />
                <Form.Item name={['endpoints', 'chat']} label="对话端点 (chat)"><Input /></Form.Item>
                <Form.Item name={['endpoints', 'responses']} label="Codex Responses 端点 (responses)"><Input placeholder="/responses" /></Form.Item>
                <Form.Item name={['endpoints', 'messages']} label="Claude Messages 端点 (messages)"><Input placeholder="/messages" /></Form.Item>
                <Form.Item name={['endpoints', 'vision']} label="视觉端点 (vision)"><Input /></Form.Item>
                <Form.Item name={['endpoints', 'text_to_image']} label="文生图端点 (text_to_image)">
                  <TextArea rows={6} placeholder={`{
  "url": "...",
  "payload_template": {
    "model": "{{model}}",
    "input": { "prompt": "{{prompt}}" }
  },
  "result_extractor": "data.0.url"
}`} style={{ fontFamily: 'monospace', fontSize: 13, backgroundColor: '#fff' }} />
                </Form.Item>
                <Form.Item name={['endpoints', 'image_to_image']} label="图生图端点 (image_to_image)">
                  <TextArea rows={6} placeholder={`{
  "url": "...",
  "headers": { "X-DashScope-Async": "enable" },
  "payload_template": {
    "model": "{{model}}",
    "input": { "prompt": "{{prompt}}", "image_url": "{{image_url}}" }
  },
  "task_id_extractor": "output.task_id",
  "status_extractor": "output.task_status",
  "result_extractor": "output.results.0.url"
}`} style={{ fontFamily: 'monospace', fontSize: 13, backgroundColor: '#fff' }} />
                </Form.Item>
                <Form.Item name={['endpoints', 'text_to_video']} label="文生视频端点 (text_to_video)">
                  <TextArea rows={6} placeholder={`{
  "url": "...",
  "payload_template": {
    "model": "{{model}}",
    "input": { "prompt": "{{prompt}}" }
  },
  "task_id_extractor": "output.task_id",
  "status_extractor": "output.task_status",
  "result_extractor": "output.results.0.url"
}`} style={{ fontFamily: 'monospace', fontSize: 13, backgroundColor: '#fff' }} />
                </Form.Item>
                <Form.Item name={['endpoints', 'image_to_video']} label="图生视频端点 (image_to_video)">
                  <TextArea rows={6} placeholder={`{
  "url": "...",
  "payload_template": {
    "model": "{{model}}",
    "input": { "prompt": "{{prompt}}", "img_url": "{{image_url}}" }
  },
  "task_id_extractor": "output.task_id",
  "status_extractor": "output.task_status",
  "result_extractor": "output.results.0.url"
}`} style={{ fontFamily: 'monospace', fontSize: 13, backgroundColor: '#fff' }} />
                </Form.Item>
              </div>
            </Collapse.Panel>
          </Collapse>
        </Form>
      </Drawer>
    </div>
  )
}
