# Ruflo Orchestration Modes

Ruflo Web UI 后端提供两种多 Agent 编排模式：**Pipeline** 和 **Coordinator**。两者都基于 Claude CLI (`claude -p`) 驱动每个 Agent，通过 SSE 向前端实时推送执行事件。

---

## SSE（Server-Sent Events）

SSE 是一种基于 HTTP 的服务端推送协议。客户端发起一个普通 HTTP 请求，服务端保持连接不关闭，持续以 `data: ...\n\n` 的文本格式逐条推送事件。

### 与 WebSocket 对比

| 维度 | SSE | WebSocket |
|------|-----|-----------|
| 方向 | 单向（服务端 → 客户端） | 双向 |
| 协议 | 普通 HTTP，无需升级 | 需要协议升级握手 |
| 数据格式 | 纯文本（`text/event-stream`） | 文本或二进制 |
| 断线重连 | 浏览器原生支持自动重连 | 需自行实现 |
| 适用场景 | 服务端单向推流（日志、进度、LLM 输出） | 需要客户端实时发消息（聊天室、协作编辑） |

### 在 Ruflo 中的使用

Ruflo 选择 SSE 而非 WebSocket 传输 Agent 输出，因为这里只需服务端单向推送，不需要客户端在流式传输中途发消息。

**后端**（Express）：

```typescript
// 设置 SSE 响应头
res.writeHead(200, {
  'Content-Type': 'text/event-stream',
  'Cache-Control': 'no-cache',
  Connection: 'keep-alive',
});

// 逐条推送事件
res.write(`data: ${JSON.stringify({ type: 'agent_delta', agent: 'coder', text: '...' })}\n\n`);

// 结束标记
res.write('data: [DONE]\n\n');
res.end();
```

**前端**（fetch + ReadableStream）：

```typescript
const res = await fetch('/api/chat', { method: 'POST', body: ... });
const reader = res.body.getReader();

while (true) {
  const { done, value } = await reader.read();
  if (done) break;
  // 解析 "data: {...}\n" 行，逐条处理事件
}
```

> 注意：Ruflo 前端没有使用浏览器原生的 `EventSource` API，因为 `EventSource` 只支持 GET 请求，而 `/api/chat` 需要 POST 发送消息体。所以用 `fetch` + 手动解析 SSE 格式实现。

---

## 整体架构

```
Frontend (Next.js)                    Backend (Express + WebSocket)
┌──────────────┐   POST /api/chat    ┌────────────────────────────────┐
│  Chat UI     │ ────SSE Stream────> │  Route Handler                 │
│  Agent Panel │                     │    ├─ Pipeline: orchestrate()  │
│  Swarm Ctrl  │                     │    └─ Coordinator: orchCoord() │
└──────────────┘                     └──────────┬─────────────────────┘
                                                │
                                     ┌──────────▼──────────┐
                                     │  Agent Execution     │
                                     │  claude -p (子进程)  │
                                     │  stream-json 输出    │
                                     └──────────┬──────────┘
                                                │
                                     ┌──────────▼──────────┐
                                     │  Ruflo CLI           │
                                     │  swarm init          │
                                     │  memory store        │
                                     └─────────────────────┘
```

### 共有组件

| 组件 | 说明 |
|------|------|
| `runAgentWithMCPPhase()` | 单个 Agent 执行器。启动 `claude -p --output-format stream-json` 子进程，解析流式 JSON 事件，向前端推送 `agent_start`/`agent_delta`/`agent_complete` |
| `callClaudePlain()` | 简化版 Agent 调用，无流式输出，用于 Coordinator 决策和最终综合 |
| `rufloExec()` | Ruflo CLI 命令执行器（`node CLI_BIN <cmd>`），用于 swarm init、memory store 等 |
| `memoryStore()` | Fire-and-forget memory 存储，使用 `execFile` 直接传参避免 shell 转义问题 |

---

## Pipeline 模式

### 原理

固定阶段顺序，每阶段由一个专职 Agent 执行，前一阶段的输出作为下一阶段的输入上下文。类似工厂流水线。

### 阶段定义

```
research → code → review → revision → test → coordinator(综合)
```

| 阶段 | Agent 类型 | 职责 |
|------|-----------|------|
| research | researcher | 分析需求、收集上下文，不写代码 |
| code | coder | 根据 researcher 输出编写初始实现 |
| review | reviewer | 审查代码，输出编号的改进建议列表 |
| revision | coder | 根据 reviewer 反馈修改代码（第二次调用 coder） |
| test | tester | 为最终代码编写测试 |
| coordinator | (综合) | 合并所有阶段输出，生成最终结构化响应 |

### 执行流程

```
orchestrate(userMsg, cwd, emit)
│
├─ 1. 筛选阶段：根据已 spawn 的 Agent 类型过滤可用阶段
│     agentTypes = Set(activeAgents.map(a => a.type))
│     phases = ORCHESTRATION_PHASES.filter(p => agentTypes.has(p.agentType))
│
├─ 2. Swarm Init：rufloExec("swarm init --topology ... --max-agents ...")
│
├─ 3. Memory Store：存储用户请求到 namespace "swarm"
│
├─ 4. 顺序执行各阶段：
│     for (phase of phases):
│       ├─ 构建上下文（phaseContext）
│       ├─ 生成系统提示（getPhaseSystemPrompt）
│       ├─ runAgentWithMCPPhase() ──→ claude -p 子进程
│       ├─ 收集输出 → phaseOutputs[phase.name]
│       └─ emit level_complete
│
└─ 5. Coordinator 综合：
      ├─ 拼接所有 phaseOutputs 到一个 prompt
      ├─ claude -p 生成最终响应
      └─ 流式输出给前端
```

### 上下文传递

通过 `phaseOutputs` 字典（内存中）实现阶段间上下文传递：

```typescript
const phaseOutputs: Record<string, string> = {};

// code 阶段：接收 research 输出
if (phase.name === 'code') phaseContext = phaseOutputs['research'];

// review 阶段：接收 code 输出
if (phase.name === 'review') phaseContext = phaseOutputs['code'];

// revision 阶段：接收 code + review 输出
if (phase.name === 'revision') phaseContext = phaseOutputs['code'] + phaseOutputs['review'];

// test 阶段：接收 revision 或 code 输出
if (phase.name === 'test') phaseContext = phaseOutputs['revision'] || phaseOutputs['code'];
```

### 特点

- 阶段固定、可预测
- 必须预先 spawn 对应类型的 Agent
- 每个阶段只执行一次（无重试/迭代）
- review → revision 实现了一轮反馈修正

---

## Coordinator 模式

### 原理

由一个 LLM Coordinator 动态决定下一步执行哪个 Agent、什么任务。Coordinator 通过 JSON 指令驱动执行循环，根据已有结果自主判断下一步。类似人类项目经理。

### 决策协议

Coordinator 输出严格的 JSON 格式：

```json
// 派发 Agent
{"action": "execute", "agent": "coder", "task": "Write a bubble sort...", "reason": "User needs implementation"}

// 标记完成
{"action": "complete", "summary": "Done. Code written, reviewed, tested."}
```

### 执行流程

```
orchestrateWithCoordinator(userMsg, cwd, emit)
│
├─ 1. Swarm Init
│
├─ 2. Memory Store：存储用户请求到 namespace "coordinator"（fire-and-forget）
│
├─ 3. 决策循环（最多 MAX_COORDINATOR_ROUNDS = 10 轮）：
│     for (round = 0; round < 10; round++):
│       │
│       ├─ 构建 Coordinator Prompt：
│       │   ├─ 系统指令（可用 agents、JSON 格式要求、规则）
│       │   ├─ 用户请求
│       │   └─ 历史记录（前几轮的 agent + task + output）
│       │
│       ├─ callClaudePlain(coordPrompt) ──→ 获取决策 JSON
│       │
│       ├─ parseCoordinatorDecision() ──→ 解析决策
│       │
│       ├─ 如果 action === "complete"：
│       │   ├─ 最终综合 prompt（包含全部历史输出）
│       │   ├─ claude -p 流式生成最终响应
│       │   ├─ memoryStore 存储最终结果
│       │   └─ break
│       │
│       └─ 如果 action === "execute"：
│           ├─ 创建临时 AgentState
│           ├─ getAgentTaskPrompt(role, task, cwd) 生成任务提示
│           ├─ runAgentWithMCPPhase() ──→ 执行 Agent
│           ├─ history.push({ round, agent, task, output })
│           └─ memoryStore 存储本轮输出（fire-and-forget）
│
└─ 4. 循环结束
```

### 上下文传递

通过 `history` 数组实现，每轮把完整的 `{ round, agent, task, output }` 追加到数组：

```typescript
const history: { round: number; agent: string; task: string; output: string }[] = [];

// 每轮执行完后
history.push({ round: round + 1, agent: agentType, task: decision.task, output: agentOutput });

// 下一轮 Coordinator prompt 中拼接历史
for (const h of history) {
  coordPrompt += `[Round ${h.round} - ${h.agent}]\nTask: ${h.task}\nOutput:\n${h.output.slice(0, 3000)}\n`;
}
```

注意：每轮 output 截断到 3000 字符以控制 prompt 长度。

### Coordinator 的规则（内置在 prompt 中）

1. 简单编码任务直接派 coder
2. coder 之后**必须**派 reviewer
3. reviewer 发现问题 → 再派 coder 修改（带 reviewer 反馈）
4. reviewer 说 LGTM → 派 tester
5. 每轮 task 字段必须包含充分上下文
6. Coordinator 不自己回答问题，只派发 Agent

### Memory 持久化

每轮输出异步存储到 Ruflo memory store（namespace: `coordinator`）：

```
coordinator/user-request-coord-session-{timestamp}     ← 用户请求
coordinator/coord-session-{timestamp}-round-1-coder    ← 第1轮 coder 输出
coordinator/coord-session-{timestamp}-round-2-reviewer ← 第2轮 reviewer 输出
coordinator/coord-session-{timestamp}-round-3-coder    ← 第3轮 coder 修改
coordinator/coord-session-{timestamp}-final            ← 最终综合结果
```

### 特点

- Agent 调度动态、灵活
- 无需预先 spawn Agent（按需创建）
- 支持迭代修正（coder → reviewer → coder → reviewer ...）
- Coordinator 自主判断何时完成
- 最多 10 轮，防止无限循环

---

## 两种模式对比

| 维度 | Pipeline | Coordinator |
|------|----------|-------------|
| 调度方式 | 固定阶段顺序 | LLM 动态决策 |
| 灵活性 | 低 — 阶段硬编码 | 高 — 按需调度任意 Agent |
| 迭代能力 | 1 轮 review→revision | 多轮 coder↔reviewer 迭代 |
| Agent 要求 | 必须预先 spawn | 按需创建 |
| 上下文传递 | `phaseOutputs` 字典 | `history` 数组 + prompt 拼接 |
| Memory 持久化 | namespace "swarm" | namespace "coordinator" |
| 可预测性 | 高 — 阶段固定 | 低 — 取决于 LLM 决策 |
| 最大轮数 | 固定 5 阶段 + 综合 | 最多 10 轮 |
| 适用场景 | 标准 coding 任务 | 复杂/探索性任务 |

---

## Agent 执行细节

两种模式最终都通过 `runAgentWithMCPPhase()` 执行单个 Agent：

```
runAgentWithMCPPhase(agent, userMsg, systemPrompt, cwd, ...)
│
├─ 启动子进程：
│   claude -p --verbose --output-format stream-json
│           --permission-mode bypassPermissions
│           --append-system-prompt '{systemPrompt}'
│
├─ stdin 写入用户消息，然后关闭
│
├─ stdout 逐行解析 JSON 事件：
│   ├─ type: "assistant" → 提取 text blocks → emit agent_delta
│   ├─ type: "result"    → 提取最终输出
│   └─ tool_use/tool_result → emit tool_call/tool_result
│
└─ close 事件：
    ├─ 记录耗时
    ├─ emit agent_complete
    └─ resolve(finalOutput)
```

### 前端 SSE 事件流

```
orchestration_start  → 显示模式/拓扑信息
level_start         → 显示当前阶段/轮次
agent_start         → Agent 卡片高亮
agent_delta         → 实时文本流
tool_call           → 工具调用指示器
tool_result         → 工具结果
agent_complete      → Agent 完成
level_complete      → 阶段/轮次结束
orchestration_step  → 步骤信息（swarm init, memory store 等）
message_complete    → 整体完成
error               → 错误信息
```

---

## 内部落地定制方向

当前架构是一个通用的多 Agent 编排框架。要在内部研发流程中真正落地，需要在以下三个方向做深度定制。

### 1. Spec/TDD 详细流程与 Skill

当前 Pipeline 的 5 个阶段（research → code → review → revision → test）是粗粒度的。内部使用需要拆解为更完整的软件工程流程，并为每个环节配置专属 Skill（可复用的 prompt 模板 + 工具集 + 验证规则）。

#### 建议流程

```
需求分析 → Spec 编写 → Spec Review → 测试用例设计(TDD) → 编码实现 → 测试执行 → Code Review → 修正 → 集成验证
```

#### 需要定制的 Skill

| 环节 | Skill 名称 | 说明 |
|------|-----------|------|
| 需求分析 | `spec-analyst` | 输入用户故事/需求描述，输出结构化的需求规格（功能点、边界条件、非功能需求）。内置内部需求模板格式 |
| Spec 编写 | `spec-writer` | 根据需求分析输出，生成技术 Spec 文档（接口定义、数据结构、时序图、依赖关系）。遵循内部 Spec 模板 |
| Spec Review | `spec-reviewer` | 审查 Spec 的完整性、一致性、可测试性。输出结构化的审查意见（阻塞项/建议项） |
| TDD 测试设计 | `tdd-designer` | 在编码前根据 Spec 设计测试用例（单元测试 + 集成测试）。输出测试骨架代码，明确输入输出和断言 |
| 编码实现 | `tdd-coder` | 基于测试用例骨架编写实现代码，目标是通过所有预定义测试。内置内部代码规范检查 |
| 测试执行 | `test-runner` | 实际运行测试套件，解析结果，对失败用例生成修复建议 |
| Code Review | `code-reviewer` | 结合内部编码规范、安全规则、性能基线审查代码。输出分级意见（blocker/warning/suggestion） |
| 集成验证 | `integration-checker` | 检查变更与现有系统的兼容性（API 契约、数据库 migration、配置变更） |

#### Skill 的技术实现

每个 Skill 需要包含：

```yaml
name: tdd-designer
description: 根据 Spec 设计 TDD 测试用例
system_prompt: |
  你是 TDD 测试设计师。根据提供的技术 Spec，设计完整的测试用例。
  规则：
  - 每个功能点至少 1 个正向用例 + 1 个边界用例 + 1 个异常用例
  - 测试框架：{project_test_framework}
  - 输出格式：可直接运行的测试骨架代码（断言写死，实现留空）
  ...
tools:          # 该 Skill 可调用的工具
  - file_read
  - file_write
  - test_run
validation:     # 输出质量验证规则
  - 测试文件语法正确
  - 覆盖 Spec 中所有功能点
  - 包含边界和异常用例
template: |     # 输出模板
  ## 测试设计：{feature_name}
  ### 测试矩阵
  | 用例 | 输入 | 预期输出 | 类型 |
  ...
```

#### Pipeline 模式改造示意

```
ORCHESTRATION_PHASES = [
  { name: 'spec-analysis',  agentType: 'analyst',   skill: 'spec-analyst' },
  { name: 'spec-write',     agentType: 'designer',  skill: 'spec-writer' },
  { name: 'spec-review',    agentType: 'reviewer',  skill: 'spec-reviewer',    checkpoint: true },
  { name: 'tdd-design',     agentType: 'tester',    skill: 'tdd-designer' },
  { name: 'tdd-review',     agentType: 'reviewer',  skill: 'tdd-reviewer',     checkpoint: true },
  { name: 'implement',      agentType: 'coder',     skill: 'tdd-coder' },
  { name: 'test-run',       agentType: 'tester',    skill: 'test-runner' },
  { name: 'code-review',    agentType: 'reviewer',  skill: 'code-reviewer',    checkpoint: true },
  { name: 'revision',       agentType: 'coder',     skill: 'tdd-coder' },
  { name: 'integration',    agentType: 'checker',   skill: 'integration-checker' },
];
```

### 2. Agent 角色专属 Skill

当前每个 Agent 的能力由一段 system prompt 硬编码定义（`getAgentTaskPrompt` 和 `getPhaseSystemPrompt`）。内部使用需要将 Agent 能力模块化为可组合的 Skill 体系。

#### 设计思路

```
Agent = 基础角色 + Skill 集合 + 内部知识库 + 工具权限
```

| Agent 角色 | 基础 Skill | 内部定制 Skill |
|-----------|-----------|---------------|
| researcher | 需求分析、代码搜索 | 内部 wiki 查询、Jira 关联、历史方案检索 |
| coder | 代码生成、重构 | 内部代码规范检查、模块模板生成、依赖合规检查 |
| reviewer | 代码审查、安全扫描 | 内部 review checklist、性能基线对比、合规审计 |
| tester | 测试生成、测试执行 | 内部测试框架适配、覆盖率达标检查、回归用例库匹配 |
| designer | 架构设计、API 设计 | 内部架构规范、技术选型约束、容量评估模型 |

#### Skill 加载机制

```typescript
// 当前：硬编码 prompt
const prompt = getAgentTaskPrompt('coder', task, cwd);

// 改造后：动态加载 Skill
const skills = loadSkills(agentType, projectConfig);
const prompt = buildPromptWithSkills(agentType, task, skills, {
  codeStandards: projectConfig.codeStandards,
  testFramework: projectConfig.testFramework,
  reviewChecklist: projectConfig.reviewChecklist,
});
```

#### Skill 注册与发现

```
.ruflo/skills/
├── spec-analyst.yaml       # 需求分析
├── spec-writer.yaml        # Spec 编写
├── tdd-designer.yaml       # TDD 测试设计
├── tdd-coder.yaml          # TDD 编码
├── code-reviewer.yaml      # Code Review（内部规范）
├── test-runner.yaml         # 测试执行
└── integration-checker.yaml # 集成验证
```

项目级配置 `.ruflo/project.yaml` 指定默认 Skill 绑定：

```yaml
agents:
  coder:
    skills: [tdd-coder, internal-code-standards]
    tools: [file_read, file_write, terminal, git]
    knowledge: [architecture-doc, api-contracts]
  reviewer:
    skills: [code-reviewer, security-scanner]
    tools: [file_read, git_diff, lint]
    knowledge: [review-checklist, security-rules]
```

### 3. 人工卡点（Human-in-the-Loop Checkpoints）

当前两种模式都是全自动执行的，Agent 输出直接传递给下一阶段。内部研发流程中，关键节点需要人参与确认、修改或否决后才能继续。

#### 需要设卡点的环节

| 卡点 | 触发条件 | 人需要做什么 | 否决后的行为 |
|------|---------|-------------|-------------|
| **Spec 确认** | spec-write 完成后 | 审核 Spec，补充遗漏需求，确认范围 | 带反馈重新生成 Spec |
| **测试用例确认** | tdd-design 完成后 | 审核测试覆盖度，补充用例，调整优先级 | 带反馈重新设计 |
| **Code Review 裁决** | code-review 有 blocker 时 | 判断 blocker 是否真的需要修改 | 标记 waive 或要求修改 |
| **上线前确认** | 所有阶段完成后 | 确认变更范围、影响面、回滚方案 | 终止流程 |
| **异常兜底** | Agent 连续失败 2 次 | 人工介入诊断问题 | 手动修复后恢复流程 |

#### 技术实现方案

**后端**：在 orchestration 循环中加入 checkpoint 暂停机制。

```typescript
interface Checkpoint {
  id: string;
  phase: string;
  agentOutput: string;          // Agent 输出内容
  status: 'pending' | 'approved' | 'rejected';
  feedback?: string;            // 人的反馈/修改意见
  resolvedAt?: string;
}

// Pipeline 模式 — 阶段执行后检查 checkpoint
for (const phase of phases) {
  const result = await runAgent(phase, ...);
  phaseOutputs[phase.name] = result;

  if (phase.checkpoint) {
    const cp = createCheckpoint(phase.name, result);
    emit({ type: 'checkpoint_pending', checkpoint: cp });

    // 暂停执行，等待人确认
    const resolution = await waitForCheckpointResolution(cp.id);

    if (resolution.status === 'rejected') {
      // 带人的反馈重新执行该阶段
      phaseOutputs[phase.name] = await runAgent(phase, resolution.feedback, ...);
    }
  }
}
```

**Coordinator 模式**：新增 `checkpoint` action 类型。

```json
// Coordinator 判断需要人确认时输出
{
  "action": "checkpoint",
  "reason": "Spec 编写完成，需要确认需求范围和技术方案",
  "summary": "已生成 Spec，包含 3 个 API 接口、2 个数据表变更",
  "requires": ["scope_confirmation", "tech_approach_approval"]
}
```

**前端**：新增 Checkpoint UI 组件。

```
┌─────────────────────────────────────────────────┐
│  ⏸ Checkpoint: Spec Review                      │
│                                                  │
│  Spec 编写完成，请确认：                           │
│  ┌──────────────────────────────────────────┐    │
│  │ ## API 设计                               │    │
│  │ - POST /api/users — 创建用户              │    │
│  │ - GET /api/users/:id — 查询用户           │    │
│  │ ...                                       │    │
│  └──────────────────────────────────────────┘    │
│                                                  │
│  反馈（可选）：                                    │
│  ┌──────────────────────────────────────────┐    │
│  │ 需要补充批量查询接口                        │    │
│  └──────────────────────────────────────────┘    │
│                                                  │
│  [ ✅ 确认通过 ]    [ 🔄 带反馈重新生成 ]    [ ❌ 终止 ] │
└─────────────────────────────────────────────────┘
```

**SSE 事件扩展**：

```
checkpoint_pending   → 前端显示卡点 UI，暂停进度条
checkpoint_resolved  → 人确认后继续执行
checkpoint_rejected  → 人否决，带反馈回退重做
```

**API 扩展**：

```
POST /api/checkpoint/:id/resolve
Body: { status: "approved" | "rejected", feedback?: string }
```

#### 流程示意（带卡点的 Pipeline）

```
spec-analysis → spec-write → ⏸ 人确认 Spec
                                 ├─ 通过 → tdd-design → ⏸ 人确认测试用例
                                 │                          ├─ 通过 → implement → test-run → code-review
                                 │                          │                                    │
                                 │                          │                          有 blocker? → ⏸ 人裁决
                                 │                          │                                    │
                                 │                          │                          通过 → revision → integration → ⏸ 上线确认
                                 │                          └─ 否决（带反馈） → 重新设计测试用例
                                 └─ 否决（带反馈） → 重新编写 Spec
```

### 定制优先级建议

| 优先级 | 定制项 | 理由 |
|--------|-------|------|
| **P0** | Spec 确认卡点 + 上线前确认卡点 | 没有人工确认的全自动流程在内部不可控，这是最小可用的安全保障 |
| **P0** | coder 角色的内部代码规范 Skill | 直接影响产出代码质量，无规范约束的 Agent 输出不符合内部标准 |
| **P1** | TDD 流程（tdd-designer + tdd-coder + test-runner） | 先写测试再写代码，保证可测试性和覆盖率 |
| **P1** | reviewer 角色的内部 checklist Skill | 把团队积累的 review 经验固化到 Agent 中 |
| **P2** | Skill 注册/发现/组合机制 | 当 Skill 数量超过 10 个时，需要框架级支持 |
| **P2** | 异常兜底卡点 | 处理 Agent 连续失败、输出异常等边缘情况 |
