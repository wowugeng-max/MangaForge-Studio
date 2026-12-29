# Claude Code 内核驱动（Kernel Driver）设计规范

日期：2026-09-02  
状态：实施中  
前置：
- `2026-08-15-codex-kernel-vault-design.md`（v1.9）
- `2026-08-16-novel-workbench-verb-contracts-design.md`（v1.8）
- `2026-09-02-high-ceiling-novel-workbench-roadmap.md`

## 1. 目标

让 MangaForge Kernel 在保持**动词、合同、投影、收获、结构门禁、Vault 与领域入库完全不变**的前提下，原生支持 **Claude Code CLI（`claude`）** 作为一等执行驱动，与现有 `codex app-server` 驱动平级并存：

- 本机仅安装 `claude`（无 `codex`）即可跑通全部 9 个已实现动词。
- 合同无需为 Claude Code 复制一份：驱动层自动完成 `.claude/` 目录挂载、agent 格式转换、skill 触发前缀（`$skill` → `/skill`）和事件流归一化。
- 路由规则零学习成本：按任务选中模型所属供应商的 `api_format` 自动选择驱动。

## 2. 驱动路由规则

| `provider.api_format` | 解析结果 Driver | 说明 |
|---|---|---|
| `claude_code`、`anthropic` | `claude-code` | 走本机 `claude` CLI 无头模式 |
| `codex_responses` | `codex` | 走 `codex app-server`（保持既有行为） |
| `openai_compatible` | `codex`（仅 `supports_chat_wire_api=true`） | 保持既有行为，否则 `PROVIDER_TRANSLATE_FAILED` |
| 其他 | `PROVIDER_TRANSLATE_FAILED` | 明确报错，不静默回退旧 LLM |

## 3. 运行时配置与二进制检测

`{workspace}/.mangaforge/kernel/runtime.json` 保持完全向后兼容，新增可选字段：

```json
{
  "engine": "codex-app-server",
  "codex_version": "",
  "binary": "codex",
  "protocol": "app-server-stdio",
  "supports_chat_wire_api": false,
  "claude_binary": "claude",
  "claude_version": ""
}
```

- `checkKernelBinary(runtime)` 继续检测 Codex。
- 新增 `checkClaudeCodeBinary(runtime)` 检测 Claude Code（兼容 Windows 下 `claude.cmd` / `claude.exe` / `claude.ps1` 调用解析）。
- `validateCreateKernelJob` 先确定模型对应 Driver，再只校验该 Driver 的二进制可用性（选 Claude 模型不因缺 `codex` 报 503；选 Codex 模型不因缺 `claude` 报 503）。
- `GET /api/kernel/runtime` 与 `GET /api/kernel/contracts` 在保留既有 `runtime` 顶层字段的基础上，附带 `drivers: { codex, claude_code }`；只要任一驱动可用，`runtime.available` 即为 `true`。

## 4. 投影与 Pack 挂载（`targetCli: 'claude-code'`）

`deployKernelPackMounts` 新增可选参数 `targetCli?: 'codex' | 'claude-code'`（默认 `'codex'`，完全兼容既有调用）：

1. **Skill 树**：
   - `codex`：挂载到 `.agents/skills/{skillName}`（Windows 下用 `junction` 或降级复制，避免 EPERM）。
   - `claude-code`：挂载到 `.claude/skills/{skillName}`（同时保留 `.agents/skills/{skillName}` 避免脚本跨路径硬引用失败）。
2. **Reviewer Agents**：
   - `claude-code`：挂载到 `.claude/agents/{agent}.md`。
   - 优先读取 `{oh-story-core}/agents/claude/{agent}.md`；若不存在（如当前仅拉取了 `.toml` 或走仓库 fallback），自动解析 `.toml` 的 `name` / `description` / `developer_instructions` 转换为标准 Claude Code Agent Markdown（含 YAML frontmatter `name`、`description`、`tools: Read, Grep, Glob`），并将参考路径 `.codex/skills/story-setup/references/agent-references` 重写为 `.claude/skills/story-setup/references/agent-references`。
3. **Agent References 与哨兵文件**：
   - 拷贝到 `.claude/skills/story-setup/references/agent-references/`。
   - `.story-deployed` 写入 `target_cli: claude-code` 与 `references_dir: .claude/skills/story-setup/references/agent-references`。

## 5. Claude Code CLI 调用协议与隔离

每个候选在 `projectDir` 启动一次独立无头进程：

```text
claude -p
  --output-format stream-json
  --verbose
  --permission-mode bypassPermissions
  --setting-sources project
  --strict-mcp-config
  --no-session-persistence
  --forward-subagent-text
  --model <model.model_name>
  [--effort <low|medium|high|xhigh|max>]
```

- **Prompt 传输**：通过 `stdin` 写入并关闭（避免 Windows 命令行长度上限与多行转义问题）。
- **Skill 语法翻译**：当 `contract.invoke.mention` 为 `$xxx` 时，翻译为 `/xxx\n<prompt>`，并在启动前校验投影目录存在 `.claude/skills/{skill_name}/SKILL.md`（缺失返回 `SKILL_NOT_FOUND`）。
- **认证与供应商环境变量（`buildClaudeCodeEnv`）**：
  - 当 `provider.auth_type === 'cli_login'` 时，不注入 `ANTHROPIC_API_KEY` / `ANTHROPIC_BASE_URL`，直接使用本机 Claude Code 登录态（无需 `api_key_id`）。
  - 其他情况（标准 API Key / 中转）：
    - 注入 `ANTHROPIC_API_KEY`（当 `auth_type` 为 `bearer`/`auth_token` 且配置了第三方中转时同时兼容 `ANTHROPIC_AUTH_TOKEN` 或 `ANTHROPIC_API_KEY`，优先按 `auth_type` 映射）。
    - 若 `default_base_url` 非空，自动归一化去掉尾部 `/v1/messages` 或 `/v1` 写入 `ANTHROPIC_BASE_URL`。
    - 若存在 `custom_headers`，序列化为 `ANTHROPIC_CUSTOM_HEADERS`（`Key: Value\n...`）。
  - 始终设置 `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`、保留系统 `PATH`/`SystemRoot`/`COMSPEC` 等基础环境变量。
- **超时与取消**：沿用 `turnTimeoutsForContract(contract)` 的 `idleTimeoutMs` / `hardTimeoutMs`；支持 `session.close()` 立即终止子进程；逐行 JSONL 写入 `events.jsonl`。

## 6. 事件流归一化与 `spawnEvidence`

从 Claude Code `stream-json` 提取：
- `threadId`：`system/init` 或 `result` 的 `session_id`。
- `turnId`：`result` 的 `uuid`（或 `claude-turn-1`）。
- `lastAgentMessage`：`result.result` 优先，兜底取最后一条主线程 `assistant` 文本块。
- `spawnEvidence`：
  - 识别主线程 `assistant` 消息中 `type === 'tool_use'` 且 `name` 为 `Agent` / `Task` 的调用，取 `id` 为子代理线程标识、`input.subagent_type` 或 `input.name` 为 `agent`。
  - 识别带 `parent_tool_use_id` 的转发子代理事件，补全 `subagent_threads` 与 `agent_hints`。
  - 让现有 `require_spawn_evidence`（完整四审防静默 solo）与实时进度 `hint` 原生生效。

## 7. 跨平台路径归一化（Phase 0 同步修复）

- `snapshot.ts`：`walkFiles` 返回的相对路径统一 `.replaceAll('\\', '/')`，保证 Windows 与 POSIX 下 `manifest`、`write_scope`、`ignore`、`glob` 和 `rel_path` 行为完全一致。
- `ui/server/package.json` 与 `ui/server/src/index.ts` 移除 macOS 硬编码绝对路径。
