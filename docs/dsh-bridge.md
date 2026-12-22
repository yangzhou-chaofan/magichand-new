# DSH bridge：把本机 agent session 接到任务森林

本文只记录 DSH 协议层的细节。换一个 agent 平台时的通用接入顺序、能力矩阵和一次性优化清单见 [`platform-integration.md`](platform-integration.md)。

## 1. 核心映射

本仓库没有把“一个 UI 节点”直接当成一个独立 DSH session。更贴合用户心智的映射是：

```text
Magic Hand SessionRecord  ⇄  DSH sessionId
Magic Hand TaskNode       ⇄  这个 DSH session 里的一次 prompt
```

因此：

- **Continue**：把新 prompt 发进**同一个** DSH session。DSH 自己保留上下文；UI 里新 node 的 `parentId` 是上一个 node。
- **New tree**：生成新的 DSH `sessionId`，然后在里面发第一条 prompt。UI 里出现一棵新的树。
- **Forest**：多棵树的集合。每个 session 是一棵树根，每条用户任务是从根或父任务长出的节点。

这个映射来自 DSH 的直接能力：`session/prompt` 对同一个 `sessionId` 追加后续输入，而 SDK 服务器会在第一次使用未知 `sessionId` 时创建 session。DSH 的 `session.title` 事件有标题信息，但本仓库目前用用户首次 prompt 派生稳定的 UI 标题，不跟随模型生成的标题变化。

Magic Hand 在启动 SDK profile 时通过 `--patch server/map-protocol.yml` 叠加一个系统提示补丁：每轮回答末尾附 `magic-meta`（`intent` / `outcome`），独立结果表用 `magic-table` 围栏标记，重要链接/导出文件用 `magic-link` 围栏标记。桥接层只把事件交给上层；`server/index.ts` 解析回答、剥离元数据，并把表格和链接提升为 result node。这个补丁不改动 DSH 自身数据格式，模型仍然正常回复。

## 2. 启动方式

本仓库使用官方 SDK profile：

```sh
dsh --profile sdk
```

它通过 stdio 提供换行分隔的 JSON-RPC 2.0。服务器启动时会：

1. 用 `MAGICHAND_MODE` 决定 `demo` / `live`；
2. `auto` 时先尝试真实 DSH，失败则回退到 demo；
3. 对真实 DSH 发送握手：

```json
{
  "jsonrpc": "2.0",
  "id": "1",
  "method": "initialize",
  "params": {
    "cwd": "/path/to/workspace",
    "provider": "deepseek-official",
    "model": "deepseek-flash",
    "reasoningEffort": "high",
    "approvalRequests": true
  }
}
```

4. 收到 `deepseek-harness-sdk-runtime` 的 `serverInfo` 后进入 ready；
5. 如果本地状态里已有历史树，会逐棵调用 `session/resume`（见第 6 节）。

相关代码：

- 协议与进程：[`server/dsh-bridge.ts`](../server/dsh-bridge.ts)
- 事件折叠与 HTTP：[`server/index.ts`](../server/index.ts)
- 凭据 / profile 由 DSH 自己管理；本仓库不读取模型密钥。
- 默认使用当前用户的 `$DSH_HOME`（通常 `~/.dsh`）。如果该环境还没有 SDK profile，DSH 会按自己的模板初始化。测试时可用 `MAGICHAND_DSH_HOME` 指向隔离目录。

### 隔离测试环境

真实 DSH 联调时没有改动用户的 `~/.dsh`，而是使用一个临时 DSH home：

```text
.tmp/dsh-sdk-home/
├── .credentials.yaml -> ~/.dsh/.credentials.yaml
└── profiles/sdk/
    ├── package.json
    └── cordis.patch.yml
```

启动：

```sh
MAGICHAND_MODE=live \
MAGICHAND_DSH_HOME=/absolute/path/to/isolated/dsh-home \
MAGICHAND_STORE_DIR=/absolute/path/to/magichand-store \
npm run start
```

## 3. 任务提交

`POST /api/tasks`：

```json
{
  "prompt": "用户输入的 task",
  "mode": "inherit",
  "sessionId": "sess_xxx"
}
```

服务器先写本地状态，再异步调用 DSH。

- 新节点初始 `queued`，UI 立刻通过 SSE 收到。
- `bridge.prompt(sessionId, prompt)` 调用 `session/prompt`；返回的 `messageId` 存在节点的 `dshMessageId`。
- 同一个 DSH session 仍然一次只允许一个 active task（SDK 通知只带 `sessionId`，没有 per-prompt 完成事件）。但入口不再因为树忙而拒绝请求，也不阻塞 Continue：`dispatch-plan.ts` 会沿父节点链找首选的继承 DSH session；如果它正忙或重启后无法恢复，优先复用树里其他空闲的 fork session（先找祖先路径上的，再找最近使用过的），都没有时才新建一个 fork DSH session（`execDshSessionId`，节点标记 `forked: true`）并行执行。
- `MAGICHAND_MAX_FORK_SESSIONS`（默认 3）限制同树同时运行的 fork 数，不限制历史 Chat 数。所有模型共享并发槽；主 Chat 不占 fork 槽。没有可用槽时保持 `queued`，释放后自动重新派发。显式设为 0 表示仅用主 Chat 串行运行，不为切换模型或超预算另开 Chat。
- Cohub 在实际派发时按 Runtime 的 `provider + model` 匹配：先看首选 Chat，再找同树祖先、最近使用的匹配 Chat（包括主 Chat）。跳过忙碌、不可用或超过预算的会话。旧映射缺少模型时可继续使用首选 Chat，避免丢失手动导入的历史；不随意借用未分类的其他 Chat。恢复任务不借用其他分支的 Chat。
- 同模型并行仍支持 native fork。目标模型与父 Chat 不同、又没有适合的空闲 Chat 时，不传 `forkFromSessionId`，用新 Chat 接受精简交接：最近 5 层路径、最多 8 条祖先和近期摘要、活动任务、当前附件、board 与按需读取入口。模型切回时优先回到原 Chat，不代表供应商一定保留了缓存。
- 同树 Chat 复用时按上次成功任务的开始时间同步其他分支的变化，覆盖该任务执行期间完成的结果。没有可靠时间点时保留原上下文注入方式。普通 DSH 不传模型路由参数。
- `GET /api/cohub` 的每个 Chat 提供 `lastProvider`、`lastModel`（实际请求优先）和最近回合的 `firstRequest`（有指标时含 input、cacheRead、cacheWrite、firstTokenMs），可用 `cacheRead / (input + cacheRead + cacheWrite)` 核对首请求命中率。最后一次请求的 `contextTokens` 只用于预算，不代表命中率。旧映射启动时异步回填。
- 上下文预算：shim 把每个 Chat 最近一次请求的上下文 token 数（input + cacheRead + cacheWrite）写入 `cohub-session-map.json` 的 `contextTokens`。调度时超过 `MAGICHAND_MAX_SESSION_CONTEXT_TOKENS`（默认 120k）或“大上下文（≥ `MAGICHAND_SESSION_COLD_MIN_TOKENS`）且空闲超过 `MAGICHAND_SESSION_COLD_IDLE_MS`（默认 1h）”的会话不再复用；新任务改为 fresh compact session（不传 `forkFromSessionId`，不复制巨大历史），只注入 tree outline、active tasks、近期结果和 board 路径，避免上下文膨胀、缓存不命中和重新上传。
- 服务端把每棵树的实时状态写到 `.magichand/boards/<tree>.md`（active tasks、部分 result、todos、最近活动），供并行 task 按需读取；prompt 只提供路径，不把整份快照塞进上下文。
- 轻量按需取读：board 的每个节点列出其 `chat`（Cohub chat id），并行 agent 可用 `node scripts/read-context.mjs --store <storeDir> <nodeId>` 或只读接口 `GET /api/nodes/:id/context` 读取单个节点的完整 prompt/result/todos/activity（不受 board 截断限制）；需要某个 chat 的原始对话时，再用 `cohub spaces sessions turns ls <chatId> --json` 读取对应 turns。prompt 只附加一行按需读取命令，默认不把其他 chat 的历史全量注入。
- 使用 Cohub shim 时，shim 会记录每个 Chat 最近 settled 的 turn id；新建 fork session 优先调用 `cohub spaces sessions turns fork <chatId> <turnId>` 继承父对话历史，失败才退回 `sessions create` 空 Chat。重启后的 `session/resume` 如果发现该 Chat 仍有 running/queued turn，会返回不可用，让 Magic Hand 走带部分进度的 fork 流程。
- 节点结束或失败后对应的 `activeByDshSession` 释放，空闲 fork 回到树内复用池；恢复中的节点（`resumeRequested`）不走复用池，原会话不可用时仍新建带部分进度的 fork。重启时主 session 与节点用过的 fork session 都会尝试 `session/resume`，失败的 session id 标记为 unavailable，不算进 fork 上限，下一次请求会再 fork 一个带上下文的新 session。
- UI 的 Continue / Note / 节点 Ask agent 在树忙时保持可用；节点卡片 `⇢` 和 Focus 的 `Parallel session` 标记 fork session。

## 4. 事件折叠

SDK 的 `session.event` 携带完整 `SessionEvent`：

```json
{
  "sessionId": "session-...",
  "event": {
    "type": "assistant/message",
    "seq": 17,
    "time": 176...,
    "data": { "...": "..." }
  }
}
```

本仓库对事件的折叠逻辑：

| 事件 | 处理 |
|---|---|
| `turn/start` | 节点 `queued → running`，记录 `startedAt` |
| `user/message`（source = user） | 确认任务进入执行 |
| `assistant/message` | 只取 `content` 中 `type: "text"` 的块，忽略 `reasoning` 块；存到 `result` |
| `tool/call` | 记录 `name` 与参数摘要，进入 `activity` |
| `todo/write` | 整表替换节点的 `todos`（DSH 的 todo 是 last-write-wins，不带 id） |
| `turn/end` | `completed` → done；`error`/`blocked` → error；`aborted` → cancelled；`max-tokens` → done（保留 finishReason） |
| `session.status` | `running` 纠正 queued；`idle` 在缺少 turn end 时做兜底收敛 |
| `approval/request` | 进入 runtime 的待审批列表，UI 显示审批条 |
| `session/title` | 目前忽略，避免标题在任务进行中闪动 |

`assistant/message` 是 step 级的 durable 消息，不是 token stream。SDK 的 `session.event` 不会逐个 token 推送；所以运行期间 UI 主要展示状态点、todo 进度和工具活动，完成后显示结果文本。

### finishReason 映射

`completed`、`max-tokens` 被视为正常结束，其余视为错误或取消。错误信息来自 `reason.error.message`，例如 provider 失败或工具失败。`session.status = idle` 是兜底：如果队列已经处理了 prompt 但没收到终态，而节点已有 result 则完成，否则显示为错误，避免永远停在半空。

## 5. 审批

`initialize.approvalRequests: true` 让 DSH 把内部审批转成 server-to-client 请求：

```json
{
  "jsonrpc": "2.0",
  "id": 42,
  "method": "approval/request",
  "params": { "sessionId": "...", "toolName": "bash", "reason": "..." }
}
```

桥接层：

1. 把 wire id 与本地随机审批 id 分离，界面只看到本地 id；
2. 通过 `state.runtime.pendingApprovals` 广播到 UI；
3. UI 的 Allow once / Always allow / Reject 调 `POST /api/approvals/:id`；DSH 协议只支持一次性 `allowed-once`，所以 Always allow 由 Magic Hand 在本地状态里按树记住一条规则（工具 + 权限范围，例如 `bash::sandbox:danger-full-access`，不区分具体 justification），之后收到匹配的 `approval/request` 时立即自动回复 `allowed-once` 并同时清理已排队的同类审批；
4. 桥接层回复 `{outcome: "allowed-once" | "rejected" | "cancelled"}`。

如果桥接进程退出，未完成的审批会被丢弃，节点进入错误态——fail closed。当前自动测试没有强制触发审批路径；DSH 在 workspace-write sandbox 里执行我们的最小 bash 测试不需要审批。审批 UI 已接线，但不同 DSH 工具和权限组合仍需要更多端到端验证。

## 6. 重启、恢复与取消

- 本地状态文件：
  - demo：`.magichand/state.demo.json`
  - live：`.magichand/state.live.json`
  - DSH 的会话日志仍由 DSH 写在自己的 `$DSH_HOME` 下。
- 重启不会直接把任务标成失败：优雅关闭（SIGINT/SIGTERM）或意外崩溃后，`running` 任务会被保存为 `queued` 且 `resumeRequested: true`，保留部分 `result`、`activity`、`todos`、`execDshSessionId`；原本就在 `queued` 的任务和 note 也保持排队，不会被取消。重启后调度器自动派发这些节点续跑。
- live 启动后，对已有任务的历史树和节点用过的 fork session 逐个调用 `session/resume`：
  - 成功：续跑节点优先回到自己的 `execDshSessionId`，保留该会话里的上下文；
  - 失败或原 session 正忙：自动 fork 一个新的继承 session，并在 prompt 里带上树 outline、已保存的部分输出、最近 activity、todo 状态和当前 active tasks，要求 agent 从断点继续而不是重做已完成的工作。
  - 只有历史状态里早已被标记为 `cancelled` + `interrupted` 的节点不会自动重跑，Focus 里提供显式的 **Continue interrupted task**（`POST /api/nodes/:id/continue`），同样保留进度并优先复用原 session；真正失败（`error`）的节点仍走 Retry 从头重跑。
  - 归档树里的排队节点和中断续跑节点保持 `queued` 暂停，Restore 后由调度器继续。
- 同一个节点在失败/中断后再次 Continue、Retry 或 Re-evaluate 时，派发去重会在 prompt 被接受或拒绝后释放，不会永久卡在队列里。
- DSH SDK 没有 per-session close 或 prompt cancel 方法。关闭本机 API 进程会关闭整个 SDK runtime；前端暂时没有“取消当前任务”按钮。

一个需要注意的取舍：resume 是启动时串行执行的。如果历史树很多或某个 DSH 会话恢复很慢，API 启动会相应变慢；这是为了在 UI 打开前把上下文准备好。

## 7. demo runtime

`MAGICHAND_MODE=demo` 不启动模型，也不连接 DSH SDK。它：

- 启动时创建三棵只读示例树（Archive motion / Brand field notes / DSH bridge）；
- 新任务会经过 queued → running → done，并产生 todo、tool 和 assistant 活动；
- 结果文本明确写着 “Demo runtime — 这是本地模拟输出”；
- 每个模式使用独立状态文件，不会把 demo 节点混进 live 树。

`npm run dev:demo` 是给 UI 评审和离线开发用的；`npm run dev`（auto）优先真实 DSH。

## 8. 安全边界

- HTTP server 只绑定 `127.0.0.1:4318`（端口可用环境变量覆盖）。
- 默认没有密码：任何非 loopback Host 都会被拒绝；没有密码时 localhost 直接可用，`/api` 的 Origin 只接受 loopback。公网测试前需要先在 localhost 的 `/__gate` 设置管理员密码。
- 密码写入 `.magichand/auth.json`（可配置 `MAGICHAND_AUTH_FILE`），使用随机盐 + scrypt 哈希；设置后所有浏览器都要通过 `/__gate` 登录。默认勾选“Remember this device for 90 days”时拿到 90 天 HttpOnly / SameSite=Lax cookie，会话 token 哈希持久化在密码文件旁的 `auth-sessions.json`（权限 `0600`），重启服务后仍有效并滑动续期；不勾选则为 12 小时内存会话。修改密码只允许从 localhost 发起，并会撤销其他全部 session 和记住的设备；退出登录会撤销当前设备；公网登录者只能退出登录。
- 登录失败按客户端 IP 限速（10 分钟 5 次，锁 5 分钟）；可选用 `MAGICHAND_PUBLIC_ORIGINS` 补充被反向代理或隧道改写 Host 时的 origin。公开入口仍是单管理员密码，不是多用户账号系统。详见 [`public-testing.md`](public-testing.md)。
- prompt 限制 24k 字符；API 请求体限制 256kb。
- DSH 子进程环境：
  - `cwd` 默认是 `MAGICHAND_WORKDIR` 或 API 进程 cwd；
  - 权限与 sandbox 由 DSH 自己的 tool policy 决定；
  - 本仓库不绕过 DSH 的 approval / sandbox。
- 这是一个本地单用户工具，不是多用户服务：没有账号体系、角色权限或 per-user session 隔离；同一个密码被所有测试者共享。即使通过密码门公网测试，所有访问者也会共享同一个森林、DSH session 和工作区。不要在未设置密码的情况下暴露端口。

## 9. 验证记录

在隔离的 DSH home 上完成：

1. `initialize` 握手成功，返回 `deepseek-harness-sdk-runtime`；
2. 发送真实 prompt：`Reply with exactly MAGICHAND_LIVE_OK and nothing else.` → 节点经过 running → done，结果 `MAGICHAND_LIVE_OK`；
3. 在同一棵树继续：`... followed by _2 ...` → 结果 `MAGICHAND_LIVE_OK_2`，验证同一 DSH session；
4. 触发 `todo_write` 的 prompt → UI 收到 `todo/write` 的 in_progress / completed 两个快照，focus 面板显示 AGENT TODO 和活动；
5. 触发 bash 的 prompt → UI 收到 `tool/call`，结果显示 `MAGICHAND_BASH_OK`；
6. 关闭并重启 API 进程后，历史树通过 `session/resume` 恢复；继续追问上一轮 bash 输出，真实 DSH 返回 `MAGICHAND_BASH_OK_RESUMED`，说明上下文跨进程恢复；
7. 无 session 的 live 初始状态显示 “No trees yet”，输入框默认 New tree。

## 10. 已知限制与下一轮

- 一棵树同一时间只能有一个 active task；没有队列编辑。
- 不支持从旧节点 fork 出一棵新树。DSH SDK 的公开方法没有 fork；未来可以接 DSH Web 的 session controller 或先实现单 session 串行分支语义。
- 不支持图片 / 文件附件；`session/prompt` 只发送 text block。
- 不处理 `user-question/ask`；`ask_user_question` 等需要用户回答的工具目前会走 DSH 的 NO_PROVIDER 路径。
- 没有模型 / reasoning effort / 权限预设的 UI 切换，只通过环境变量配置。
- 不读取 DSH 已存在的 session 列表；只展示由本 app 创建并写入本地状态文件的树。接入 DSH 的 `session.list` 是下一步的 session 管理能力。
- 没有 token 级输出，也没有 per-prompt cancel。
- 审批流已实现但不同工具的审批触发路径还需要更多测试。
