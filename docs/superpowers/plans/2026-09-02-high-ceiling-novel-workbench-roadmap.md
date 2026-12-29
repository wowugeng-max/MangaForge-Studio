# 高上限长篇网文创作台演进规划（Roadmap）

日期：2026-09-02  
状态：已确认（用户拍板定位与优先级：先支持 Claude Code Driver）  
定位：**高上限长篇网文创作台**（自用 / 重度作者，追求“真能写出好书、抗 AI 味、长篇不崩”）

## 1. 架构定锚

1. **单一事实源**：写作与防漂移真相收敛到领域 SQLite 表（章节/大纲/设定/角色）+ `oh-story` 追踪账本（`追踪/_tracking-state.json` 及派生 Markdown），不再扩张第一时期自研 `story_state` 与 38 条理论正则。
2. **重创作走 Kernel，轻编辑走直调**：
   - 重动词（`open_book`、`expand_outline`、`write_chapter`、`write_continue`、`rewrite_chapter`、`review_chapter`、`apply_review`、`deslop_chapter`、`adapt_pack`）统一走 Kernel 沙箱执行 Skill。
   - 轻动作（划词润色、单段微调、起章名）保留极薄直调流式接口，不经过 11 万行旧规则引擎。
3. **只做结构硬门，不做文风教条**：网关只校验产物完备性、目录写入边界、追踪提交、改稿原句保留与子代理审稿证据；朱雀/指纹/冲突正则永远仅作只读参考分。
4. **协议归工作台，执行器可插拔**：把“投影 → 执行 → 收获 → 门禁 → 竞选 → 领域入库”从单一 `codex app-server` 解耦为 `KernelAgentDriver`，支持跨引擎/跨模型同场竞跑选优。

## 2. 执行阶段与调整后的优先级

### Phase 0：Windows 跨平台与内核基线修复（随 Phase 1 同步落地）
- 消除 `ui/server/package.json` 与 `ui/server/src/index.ts` 中的 macOS 硬编码路径。
- 修复 `kernel/projection/snapshot.ts` 相对路径反斜杠导致的 Windows glob 失配。
- 修复 `kernel/projection/pack-mounts.ts` 在 Windows 下目录 symlink 权限降级（junction / copy）。
- 修复 `kernel` 单测中的 POSIX 路径与 `sleep` 假定，确保 Windows 下 `bun test src/kernel/` 全绿。

### Phase 1（当前最高优）：Kernel 多 Driver 抽象 + Claude Code 原生支持
详见专项设计：[2026-09-02-claude-code-kernel-driver-design.md](../specs/2026-09-02-claude-code-kernel-driver-design.md)
- 按模型所属供应商 `api_format` 自动路由 Driver：
  - `claude_code` / `anthropic` → `claude-code` Driver（原生 `claude -p --output-format stream-json`）
  - `codex_responses` / 允许时的 `openai_compatible` → `codex` Driver（既有 `codex app-server`）
- 投影层支持 `.claude/skills/`、`.claude/agents/*.md`、`.claude/skills/story-setup/references/agent-references/` 与 `.story-deployed (target_cli: claude-code)`。
- 从 Claude Code `stream-json` 解析 `spawnEvidence`、`lastAgentMessage` 与 `events.jsonl`，无缝兼容全部现有 9 个动词、门禁与 Vault 竞选。
- 运行时状态接口与探针支持双引擎独立检测（无 Codex 但有 Claude Code 时工作台可正常发起内核任务）。

### Phase 2：“长篇不崩”核心闭环补强
1. **全书历史正文只读挂载**：新增 `history_chapters` 只读挂载到 `参考/已写正文/`，禁止修改，让 Agent 按需 `grep/read` 回溯历史伏笔与语感，不膨胀初始 Prompt。
2. **追踪账本可视化与人工纠偏**：工作台展示最新已提交的 `追踪/_tracking-state.json` / `伏笔.md` / `角色状态/` / `时间线.md`，支持作者手动纠偏并提交为新的追踪快照；补齐 `apply_review` 后的追踪刷新提醒/能力。
3. **多候选盲选对比打磨**：支持同动词一键并跑多候选（甚至跨模型/跨引擎 PK）+ 并排 Diff + 参考分对比采纳。

### Phase 3：工作台减噪与轻编辑助手
1. 规划区/验收桌默认隐藏第一时期遗留入口（旧 `story-state-sync`、旧未来 100 章、`generateChapterForGroup`、38 条理论回执噪音卡片），收进折叠兼容开关。
2. 编辑器内新增极薄“划词直调流式微调”能力（<4K tokens 轻上下文，3~5 秒返回 Diff）。
3. 扩展 `scripts/refactor-boundaries.json`，冻结对 `ui/server/src/novel-writing-service/` 的新增引用。

### Phase 4：遗留债务有序退役与备选 Tool-Loop Driver
- 实跑 1~2 部 30~50 章长篇验证稳定后，按模块归档/下线第一时期 7 万行旧编排层，仅保留独立工具模块（参考分、去 AI 扫描、段保留检查等）。
- 视需要补充通用轻量 `tool-loop` Driver，支持国产/开源模型直接执行 `oh-story` `SKILL.md`。
