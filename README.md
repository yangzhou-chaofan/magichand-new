# Magic Hand — prompt forest

一个面向 **DeepSeek Harness（DSH）** 的本地项目地图。

它把“正在做的事”画成一片森林：每棵树是一个 DSH session，节点可以是用户提出的 task、自由想法 thought、交给 agent 的 human note，或 agent 产出的结果（例如一张表）。同一棵树可以像自由 mind map 一样从任意节点长出子节点：用户边思考边加 thought（不调用模型），需要时再让 agent 结合节点在整棵树里的位置决定如何处理。左侧的胶囊、发丝贝塞尔连线、bloom 云、悬停弹簧和点击卡片后的 FLIP 聚焦，来自对 DMCG Archive 节点树的视觉拆解。

![Magic Hand prompt forest](docs/screenshots/forest.png)

> 这是独立 web app，不是 DSH 内置页面。它通过官方 `dsh --profile sdk` 的 stdio JSON-RPC 连接本机 DSH。视觉参考归 DMCG 所有；本仓库只复用了可观察的视觉语法和运动参数。

---

## 快速开始

要求：Node.js 22+（当前在 Node 24 上开发），npm。live 模式还需要本机可运行的 `dsh`。

```sh
cd magichand-new
npm install

# 先看 UI / 不调用模型（推荐第一次启动）
npm run dev:demo

# 打开 http://127.0.0.1:5173
```

真实 DSH：

```sh
# 自动检测：DSH 可用则使用 live，否则回退 demo
npm run dev

# 强制真实 DSH；SDK 初始化失败时直接报错
npm run dev:live
```

如果 DSH 环境还没装 SDK profile，`dsh --profile sdk` 会按 DSH 自己的模板初始化；如果想隔离测试，可以设置 `MAGICHAND_DSH_HOME`（见 `.env.example`）。DSH 会话与凭据由 DSH 管理，本项目不会读取模型 API key。

生产构建：

```sh
npm run build
npm start          # http://127.0.0.1:4318，同时提供 API 与构建后的前端
npm run start:supervised  # 常驻守护：崩溃/退出后自动重启，日志在 .magichand/logs/
```

需要临时从公网测试时，不要直接暴露本机 DSH。服务始终只 bind `127.0.0.1`，公网通过本机 nginx 反代或隧道进入；项目内置单管理员密码保护和公网使用说明，见 [公网测试](docs/public-testing.md)。

## 它在做什么

- **一棵树 = 一个 DSH session**。树胶囊显示节点数、最新状态、todo 进度和最新节点摘要；点击后展开整棵树。
- **一个节点 = 一次 task / thought / human note / result**。卡片展示模型提炼的 intent / outcome 摘要、状态、todo 进度；悬停只做卡片抬升和邻接避让，不弹出额外内容层；prompt 原文放在 Focus 里。
- **Working 计时与最新反应**：运行中的 task 在卡片、手机卡片/索引、树胶囊、Activity 行和 Focus 里实时显示已工作时长（如 `2m 14s`）和距最近一次响应的时间（如 `last response 8s ago`）；assistant message、tool call、todo 更新都会刷新最近响应时间，悬停/Focus 可看到具体时钟时间。
- **从任意节点 ＋ 添加子节点**：悬停卡片右下角的 `＋`（手机上每张卡片都有）会在该节点下方打开一个小输入框。`Enter` 或 **Thought** 添加自由想法节点（`kind: thought`，本地即时保存、不调用模型）；`⌘/Ctrl+Enter` 或 **Ask agent** 把它作为 agent note 交给模型处理。Focus 面板里也有 **Add child** 按钮。
- **自由 mind map**：thought 节点可以连续添加、形成分支，树忙时也能加；之后在 Focus 里点 **Ask agent about this node**，或在下一次任务/note 触发时，agent 会看到整棵树的 outline 和该节点位置（祖先、兄弟、子节点、thought）。
- **单次回复不会铺满地图 + 可折叠笔记组**：agent 用 `magic-notes` / `magic-expand` 时，带嵌套子项的 bullet 会渲染成可折叠的 group 卡片（默认展开，点击 `−` / `+N` 折叠或展开子笔记）；桌面和手机都支持按需 collapse / expand。每个任务最多生成 2 条 Agent Note（包含嵌套项和重试），超长列表保留在正文。`magic-expand` 每次最多展开 8 个想法，同一路径的溢出项合并为 `More thoughts (N)`。
- **结果节点**：agent 把独立的表格用 `magic-table` 围栏标出，或者把重要的链接/导出文件用 `magic-link` 围栏或平台标准 `<interaction-json>` link 组件标出，应用解析后把它们提升为独立的 result node（旧的带 `<interaction-json>` 的结果会在启动时回填成节点）；表格节点在画布显示迷你表格、Focus 显示完整表格，链接节点点击直接在新标签页打开外部 URL，或在应用内打开/预览本地工作区文件。
- **Reference 文件上传**：底部输入框支持点击回形针、拖拽或粘贴上传参考文件（图片、PDF、HTML、文本等，单文件最大 25 MB，每个任务最多 10 个）；文件保存在 `.magichand/references/<id>/`，随 task / note 一起持久化，卡片显示附件数量，Focus 显示 REFERENCES 列表并可点击预览；派发时 agent prompt 与 live tree board 都会带上参考文件路径。
- **人类 note**：输入框切到 **Note**，或通过节点 `＋` 的 **Ask agent** 创建。它不会被当前 turn 卡住：优先复用空闲的继承 session，否则立即开一个带树上下文的 fork DSH session 并行读取；如果 agent 认为需要行动，回复会成为该 note 的 result；如果不需要，回复 `No action needed.`。
- **连续输入 / 并行继承 session**：树里有任务运行时，Continue、Note、节点 `＋` 的 Ask agent 仍然可用，不阻塞下一条 request。执行时若首选 DSH session 正忙（或重启后不可恢复），自动新建继承足够上下文的 fork session：prompt 包含完整 tree outline/路径、近期完成节点的 outcome/result、当前 active tasks 列表，并要求 agent 先判断能否安全并行（有冲突就不做冲突修改并说明需要等待什么）。fork session 建立后，后续节点直接复用该对话历史，不再每轮重复注入整棵树；节点卡片以 `⇢` 标记、Focus 显示 `Parallel session`；同一棵树的所有分支仍共享同一 UI 树和 `parentId` 结构。Cohub bridge 另外会把每棵树的状态实时写到 `.magichand/boards/<tree>.md`（Live tree board），并在首个 fork prompt 里给出路径，方便并行 task 读取最新进度和部分结果。
- **重启不 fail task、自动续跑**：服务优雅停止或意外崩溃时，正在运行的任务会保存为「等待继续」的排队状态，不会被标成失败或取消；重启后自动续跑。续跑优先复用原 DSH session（启动时已 `session/resume`），原 session 不可用时自动 fork 并带上树上下文、已保存的部分输出、最近 activity 和 todo 状态；已完成或真正失败的任务不受影响。历史遗留的 interrupted 节点在 Focus 里提供 **Continue interrupted task**（`POST /api/nodes/:id/continue`），从保存的进度继续而不是从头重跑；归档树里的排队/中断任务保持暂停，恢复归档后继续。恢复前后同一节点可再次派发（Re-evaluate / Continue / Retry 不会被旧的去重锁卡住）。
- **树位置上下文**：note 以及包含 thought / 分支的普通任务会带 `[Magic Hand project map]` 前导，包含完整树 outline（`◆` 标出当前节点）和 root → … → 当前节点的路径；agent 据此判断用户想做什么。
- **Continue** 继承当前树的 DSH session；从底部输入框新建的普通任务默认指向最近一个 task / note / thought（结果节点不改变对话链）。
- **New tree** 创建新的 DSH session 和新的树根。
- **项目切换快捷键**：`⌘/Ctrl + ↑/↓` 在活动树之间循环切换（首尾循环，输入框和弹窗内不抢占）；切换时顶部树下拉会短暂出现并沿切换方向上下滑动过渡。
- **Forest** 胶囊回到森林索引：相机飞向中部，只保留树根胶囊；点任意树根再展开。
- **Archive / Restore 任意树**：森林索引的树胶囊、树切换菜单、手机端索引行和当前树标题旁都可以直接把任意一棵树归档。归档不删除节点，归档后的树从森林、Activity、Mindmap 和统计中隐藏；正在运行的 turn 会在后台跑完，排队中的节点暂停。顶栏 **Archived**（手机端在森林索引里）可查看已归档树并随时 **Restore**，排队节点会恢复调度。
- **重命名树**：森林索引的树胶囊、树切换菜单、手机端索引行、当前树标题旁和 Archived 列表都可以打开重命名对话框（`PATCH /api/sessions/:id`）；只修改树标签，保留节点、DSH session 和上下文，最长 120 字符并自动去除 Markdown。
- **Focus**：点击卡片从原矩形弹到 `940×559` 阅读面板，画布 `blur(34px) / opacity(.4)`。prompt 和 result 现在用 GFM Markdown 渲染（粗体、列表、代码、链接、表格）；note 的 prompt/response 分栏标识。Focus 不再带插画背景，改为全宽纸面阅读列。Esc / 背景 / ✕ 关闭。
- **文件链接预览**：Markdown 里的本地文件链接（如 `/workspace/...`、`docs/guide.md`）点击后在应用内打开预览面板，不再落到 SPA 首页；支持 Markdown、CSV/TSV 表格、文本/代码、图片、PDF 和目录列表，带 Raw / Download 入口，外部链接仍在新标签页打开。CSV/TSV 会按表头以可搜索、可排序、分页的表格展示（最多解析前 20 MB 并提示截断）；目录浏览支持返回上级文件夹和按文件名过滤。服务端只读取允许的根目录（默认 `MAGICHAND_WORKDIR`，嵌套在 `/workspace` 下时自动加入 `/workspace`，可用 `MAGICHAND_FILE_ROOTS` 追加），拒绝越界路径与逃逸符号链接。
- **排版与整体缩放**：字号与主题入口集中在 Runtime 面板：APPEARANCE 区域可在 System / Day / Night 之间切换（跟随系统或固定日/夜配色），TEXT SIZE 提供带滑杆的调节，支持 70%–200% 缩放并保存在 localStorage。缩放会同时放大字号以及对应界面：卡片、画布节点间距/连线、session 胶囊、Focus 面板与 rail、输入框、菜单和手机列表（大字时自动单列）；卡面和 Focus 保留低对比纸面色及状态层。
- 顶栏 **Activity** 显示全森林 in-flight 数量；活动面板跨树列出正在运行 / 排队的任务和最近结果，点击任一任务切换到对应树。
- 滚轮与拖动画布可平移；桌面树在 ≤900px 时退化为手机列表（和参考页一样，不在手机上画树）。

### 输入语义

底部输入框有三种模式：

| 模式 | 行为 | DSH 映射 |
|---|---|---|
| Continue | 继承当前树的上下文，新任务成为子节点；树忙时自动 fork 继承 session 并行 | 首选继承的 DSH `sessionId`，忙时新建带上下文的 `sessionId` |
| New tree | 独立上下文，新树根 | 新 DSH `sessionId` |
| Note | 插入一个人工节点；不等待当前 turn，忙时并行继承 session 处理 | 优先继承 session，忙时 fork 新 `sessionId` 带树上下文 |
| 节点 `＋` → Thought | 从任意节点长出自由 thought 子节点，不调用模型 | 仅写入本地 map，不占用 DSH turn |
| 节点 `＋` → Ask agent | 从任意节点长出 note 子节点，携带整棵树位置上下文交给 agent | 同一个 `sessionId` 追加带 tree context 的 prompt |

“同一个 DSH session 一次只跑一个 active turn”仍是 DSH 协议层限制；Magic Hand 通过为并发 request 新建继承上下文的 fork DSH session 来实现连续输入与并行执行。每个 fork session 只跑一个节点，完成后可被后续子节点复用；agent 会根据 prompt 里的 active tasks 判断是否可以同步进行。

## 架构

```text
React 19 + Vite
        │  REST + SSE
        ▼
Express (127.0.0.1:4318)
        │  state / task queue / SSE
        ▼
DshBridge ── stdio, newline-delimited JSON-RPC ──► dsh --profile sdk
        │                                         │
        ▼                                         ▼
.magichand/state.live.json              DSH session / tool / model
```

- demo 模式使用 `server/demo-runtime.ts`，不启动 DSH、不发模型请求。
- live 模式使用真实 SDK 的 `session/prompt`、`session/resume` 和 `session.event`；`todo/write` 与 `tool/call` 会回填到任务节点。
- DSH SDK profile 启动时加载 [`server/map-protocol.yml`](server/map-protocol.yml)：要求 agent 在回答末尾附 `magic-meta`（intent / outcome），把独立结果表放进 `magic-table` 围栏，把重要链接或导出文件放进 `magic-link` 围栏。应用解析后剥离元数据、写入摘要字段，并把表格和链接提升为 result node。
- SSE 在每次状态变化时推送完整 `ForestState`（当前规模很小，先保证实现简单、状态一致）。

详细的 UI/motion 拆解见 [`docs/ui-teardown.md`](docs/ui-teardown.md)，DSH 协议与事件折叠见 [`docs/dsh-bridge.md`](docs/dsh-bridge.md)，公网测试步骤见 [`docs/public-testing.md`](docs/public-testing.md)，接入任意新 agent 平台的通用清单见 [`docs/platform-integration.md`](docs/platform-integration.md)。

## 接入新的 agent 平台（一次性优化）

Magic Hand 的核心不绑定具体模型平台。换一个新平台时，不需要改 UI 和调度核心，只需要写一个桥接适配器，把平台概念映射成两个对象：**一棵树 = 一个平台会话（session / chat / thread）**，**一个节点 = 一次 prompt / turn**。完整的接入顺序、能力矩阵、优化优先级和验收清单见 [`docs/platform-integration.md`](docs/platform-integration.md)。

给定一个新的 agent，按这个顺序对接即可让平台获得最基本的会话继承与多任务能力：

1. **最小会话能力**：创建 / 继续 / 恢复会话，向同一会话发送 prompt 并保留上下文；新建树对应新会话。
2. **事件与终态**：把平台的 assistant 文本、tool call、todo 和 turn 终态（completed / max-tokens / error / cancelled）折叠回节点，保留错误原文；带 `magic-meta` / `magic-table` 的元数据协议只在新建会话时注入，解析后剥离。
3. **同树多任务**：会话忙时不阻塞整棵树，优先复用空闲的继承会话，否则 fork 新会话并行；新 fork 收到整棵树 outline、当前节点路径、active tasks 和近期完成结果，由 agent 判断能否安全并行。平台支持原生 fork 时，新会话直接继承父会话历史。
4. **上下文与共享树板**：已继承上下文的 fork 会话不重复注入整棵树；每个树把全部节点、状态、部分结果、todo 和活动实时写到 `.magichand/boards/<sessionId>.md`，prompt 给出路径，供并行任务读取最新进展。近期结果优先包含当前分支的已完成祖先，并纳入结果表。
5. **重启恢复**：服务重启后自动恢复历史会话；运行中的任务保留部分输出、activity、todo 和原执行会话，优先续跑原会话，不可用或仍忙时自动 fork 并带上下文继续。
6. **按平台能力补齐**：审批转发、取消 / 中断、附件、模型切换、会话列表等属于可选增强；平台没有的能力不要伪造，也不要绕过平台自身的权限 / 审批 / sandbox。

平台适配器只需要实现 `initialize`、`session/prompt`、`session/resume`、`shutdown` 以及 `session.event` / `session.status` 通知；具体平台的 CLI / HTTP / SDK 调用都留在适配器内。

## 目录

```text
magichand-new/
├── src/
│   ├── App.tsx
│   ├── components/        ForestCanvas, BloomLayer, TaskCard, FocusOverlay, Composer, NodeComposer, ...
│   ├── hooks/             useSpringValue, useForest, useElementSize, useViewportSize
│   ├── lib/               motion.ts, layout.ts, format.ts
│   └── styles.css
├── server/
│   ├── index.ts           Express API, SSE, task dispatch, event folding
│   ├── access.ts          password gate, login pages, cookie sessions, origin policy
│   ├── password.ts        scrypt password hash + auth file
│   ├── store.ts           sessions / nodes / scheduling state
│   ├── dsh-bridge.ts      dsh --profile sdk stdio JSON-RPC client
│   ├── tree-context.ts    tree outline + node-position + parallel prompt context
│   ├── tree-board.ts      shared live tree board snapshot per session
│   ├── dispatch-plan.ts   choose inherited vs forked DSH session per node
│   ├── map-protocol.ts    magic-meta / magic-table / magic-link parsing
│   ├── demo-runtime.ts    simulated task execution
│   └── demo-seed.ts       three-tree demo forest
├── shared/                types + title derivation
├── tests/                 unit tests
├── docs/                  teardown, platform integration, protocol notes + screenshots
└── .env.example
```

## 配置

| 变量 | 默认 | 含义 |
|---|---|---|
| `MAGICHAND_MODE` | `auto` | `auto` / `demo` / `live` |
| `MAGICHAND_DSH_BIN` | `dsh` | DSH 可执行文件 |
| `MAGICHAND_DSH_HOME` | 未设置 | 给子进程设置独立的 `DSH_HOME` |
| `MAGICHAND_PROVIDER` | `deepseek-official` | SDK `initialize.provider` |
| `MAGICHAND_MODEL` | `deepseek-flash` | SDK `initialize.model` |
| `MAGICHAND_EFFORT` | `high` | SDK `reasoningEffort` |
| `MAGICHAND_MAX_FORK_SESSIONS` | `3` | 每棵树最多保留的并行 fork 会话数；超出的排队任务等空闲槽位释放后再派发 |
| `MAGICHAND_MAX_SESSION_CONTEXT_TOKENS` | `120000` | 单会话上下文预算；超过后新任务转到 fresh compact session，不再 native fork 巨大历史（0 关闭） |
| `MAGICHAND_SESSION_COLD_IDLE_MS` | `3600000` | 大上下文会话空闲超过该时长（ms）后按冷缓存轮换到 fresh compact session |
| `MAGICHAND_SESSION_COLD_MIN_TOKENS` | `40000` | 只对超过该上下文大小的空闲会话触发冷缓存轮换 |
| `MAGICHAND_WORKDIR` | API 进程 cwd | DSH session 的工作目录 |
| `MAGICHAND_STORE_DIR` | `.magichand/` | 本地状态目录（demo/live 分文件保存） |
| `MAGICHAND_AUTH_FILE` | `.magichand/auth.json` | 单管理员密码哈希文件 |
| `MAGICHAND_PUBLIC_ORIGINS` | 未设置 | 可选；逗号分隔的公网 origin 白名单 |
| `MAGICHAND_FILE_ROOTS` | 未设置 | 可选；`:` 分隔的额外根目录，供 Markdown 文件链接预览读取 |
| `MAGICHAND_HOST` | `127.0.0.1` | 监听地址；默认只监听本机，容器/反代场景可显式覆盖 |
| `MAGICHAND_FRAME_ANCESTORS` | 未设置 | 可选；允许被指定来源通过 iframe 嵌入（CSP `frame-ancestors`） |
| `PORT` | `4318` | API / 生产页面端口 |

把 `.env.example` 复制为 `.env` 即可覆盖这些值（真实 shell 环境变量优先；`.env` 已加入 `.gitignore`）。实际系统里 DSH 的工具权限仍由 DSH 的 policy、sandbox 和审批机制决定。本仓库只透传 prompt 和事件，不绕过它们。

## 密码管理

- 初次使用：本地打开 app → 右上角 `Runtime` → `Password & access`（或直接访问 `/__gate`）→ 设置 12 位以上密码。
- 设置后，所有浏览器都必须通过 `/__gate` 登录；登录页默认勾选 **Remember this device for 90 days**，同一设备拿到 90 天 HttpOnly / SameSite=Lax cookie，服务重启后仍然有效；不勾选则是 12 小时临时 cookie。记住设备的会话以 sha256 哈希保存在 `.magichand/auth-sessions.json`（权限 `0600`），不存明文 token，活跃使用会滑动续期。
- 再次进入 `Runtime → Password & access` 可以改密码或退出登录；改密码会让所有其他浏览器立刻失效。
- 密码使用带随机盐的 scrypt 哈希保存到 `.magichand/auth.json`（权限 `0600`），不保存明文。
- 为了防止共享给公网测试者后被改密：**修改密码只允许从 localhost 发起**；公网登录者只能退出自己的会话。
- 同一 IP 连续 5 次输错会被限速 5 分钟。
- 忘记密码：先停掉 API 和公网入口（隧道或 nginx 路由），删除 `MAGICHAND_AUTH_FILE`（默认 `.magichand/auth.json`），重启后在 localhost 重新设置。删除前确保服务未暴露到公网。
- 没有密码时只允许 localhost 访问；任何非 loopback Host 都会 403。服务永远只 bind `127.0.0.1`，公网入口由本机 nginx 或隧道提供。

## 公网测试（简要）

1. 先构建并启动生产服务：`npm run build && npm start`（前端和 API 都在 `4318`；不要暴露 Vite 开发服务器）。
2. 在本机打开 `http://127.0.0.1:4318`，进入 `Runtime → Password & access`，设置管理员密码。
3. 用 Cloudflare Tunnel、ngrok、Tailscale 等把这个 localhost 端口发布出去，例如：
   ```sh
   cloudflared tunnel --url http://127.0.0.1:4318
   ```
   项目不会自动启动隧道。
4. 打开隧道 URL，用刚设置的密码登录。默认勾选“Remember this device for 90 days”，浏览器拿到 90 天会话 cookie，重启服务后无需重新登录；共享设备上可取消勾选，改用 12 小时临时会话。
5. 如果隧道改写了 `Host` / `X-Forwarded-Host` 导致 POST 被 403，把公开 URL 的 origin 填进 `MAGICHAND_PUBLIC_ORIGINS`。

只测 UI 时使用 `MAGICHAND_MODE=demo`；测试真实 DSH 时至少使用独立工作区和独立 DSH home，并且只分享给受信任的测试者。完整命令、风险、验证和清理步骤见 [public-testing.md](docs/public-testing.md)。

## API

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/state` | 当前森林状态 |
| GET | `/api/events` | SSE，事件名 `state` |
| POST | `/api/tasks` | `{ prompt, mode: "inherit" \| "new", sessionId? }` |
| POST | `/api/notes` | `{ sessionId, content, parentId? }`；创建 human note 并立即调度（忙时 fork session） |
| POST | `/api/nodes` | `{ sessionId?, parentId?, content, mode: "thought" \| "agent" }`；从任意节点添加子节点 |
| POST | `/api/nodes/:id/ask` | 把已有 free thought 转成 agent note，在相同树位置交给 agent |
| PATCH | `/api/sessions/:id` | `{ title }`；重命名任意树（含已归档树），只改标签，不影响节点和 session |
| POST | `/api/sessions/:id/archive` | 归档任意树：不删除节点，隐藏于正常视图，暂停排队节点调度，运行中的 turn 继续完成 |
| POST | `/api/sessions/:id/restore` | 恢复已归档树，并重新调度其排队节点 |
| POST | `/api/approvals/:id` | `{ decision: "allowed-once" \| "always" \| "rejected" \| "cancelled" }`；`always` 按树记住该工具与权限范围（如 `sandbox:danger-full-access`），后续同类审批自动允许 |
| GET | `/api/health` | 运行模式与状态 |

## 已实现 / 已验证

- UI：首屏、悬停、bloom 进/退场、缩放到父节点、hover 避让、focus FLIP、森林索引、相机飞行、wheel + drag 平移、手机列表。
- 项目地图：task / thought / note / result 节点；任意节点 `＋` 添加 free thought 或 Ask agent 子节点；树位置上下文（outline + path）随 note/分支任务传给 agent；模型生成的 intent / outcome 摘要；`magic-table` 结果节点；人类 note 由 agent 读取；树胶囊和 Activity 面板同步显示摘要。
- 视角（Perspective）：每棵树可在默认 Flow、按实际工作主题自动归类的 Workstreams、按当前状态的 Progress 之间切换；桌面分组画布、Mindmap 分组大纲与手机端同步，选择保存在 localStorage。
- 连续输入 / 并行：忙碌树不阻塞新 request；自动分配主 session / 继承 fork session，prompt 带 active tasks 与近期结果，agent 在 fork session 中判断能否安全并行；节点卡片 `⇢` 与 Focus `Parallel session` 标记 fork；重启后恢复主 session 与 fork session，恢复失败时自动 fork 新 session。
- 新平台优化（Cohub 适配器方向）：平台支持原生 fork 时从父对话最近已成 turn 分叉并继承真实历史，失败才退回新建 + prompt 上下文；已带上下文的 fork 会话后续节点不再重复注入整棵树；近期上下文优先包含当前分支已完成祖先并纳入结果表；共享实时树板 `.magichand/boards/<sessionId>.md` 随状态刷新并在 prompt 中给出路径；平台侧仍有 active turn 时 `session/resume` 报不可用，让 Magic Hand 走带部分进度的 fork；新增 `MAGICHAND_HOST` / `MAGICHAND_FRAME_ANCESTORS` 部署适配。通用接入方法见 [`docs/platform-integration.md`](docs/platform-integration.md)。
- 可读性：prompt/result 的 GFM Markdown 渲染（粗体/列表/代码/链接/表格），卡片和标签显示纯文本摘要；70%–200% 全局文字与界面缩放（Runtime 面板带滑杆）；卡面和 Focus 背景简化。
- 任务可观测性：节点卡片直接透出摘要 / 状态 / 运行活动；树胶囊显示每个 session 的实时状态与最新摘要；全局 Activity 面板汇总并行任务并支持跨树切换；手机端同步显示。
- 输入：Continue 继承（busy 时仍可用，自动并行）、New tree、Note、节点 `＋` 行内添加（Thought / Ask agent）、Focus 添加子节点与 Ask agent、submit 后收拢、错误 toast、审批条。
- 公网保护：单管理员密码（scrypt + 随机盐）、首次设置、修改密码、退出登录、HttpOnly session cookie、登录限速、Origin 白名单；无密码时拒绝非 loopback Host。
- 生产运行：`npm run build` 后通过 `npm start`（或通用 [`ecosystem.config.cjs`](ecosystem.config.cjs) PM2 示例）在本机运行；公网入口需自行配置反向代理或隧道并启用密码保护。
- 真实 DSH（隔离 home、`live`）：
  - prompt 执行，节点 running → done；
  - 同 session 继续，返回值带有上一轮上下文（`MAGICHAND_LIVE_OK_2`）；
  - `todo_write` → todo rail / focus panel 中的 AGENT TODO；
  - bash tool → tool activity 与结果回填；
  - API 重启后 `session/resume` 恢复上下文，继续追问得到 `MAGICHAND_BASH_OK_RESUMED`。
- `npm test`：全部单测通过（覆盖密码 gate 的 HTTP 测试、map protocol 解析、tree context 构造、已继承 fork 去重与 fresh fork 上下文、共享树板渲染、dispatch plan 并行 session 选择、70%–200% 缩放边界与 Focus/布局缩放、thought/分支/note 与结果节点 store 行为等）。
- `npm run build`：生产构建通过。

## 截图

- [首屏：三棵 demo 树与信息卡片](docs/screenshots/forest.png)
- [地图：摘要卡片、结果节点与人类 note](docs/screenshots/map-tree.png)
- [从任意节点 ＋ 添加子节点：自由 thought 或 Ask agent](docs/screenshots/map-add-node.png)
- [Focus：Markdown 阅读视图](docs/screenshots/map-markdown-focus.png)
- [排版：字号与界面缩放](docs/screenshots/text-size.png)
- [森林索引：每个 session 的状态与最新摘要](docs/screenshots/forest-index.png)
- [运行态：Working 进度、最新活动与卡片悬停](docs/screenshots/hover.png)
- [并行活动：Activity 面板](docs/screenshots/activity.png)
- [聚焦：全宽 Markdown 阅读面板](docs/screenshots/focus.png)
- [输入：Continue / New tree / Note](docs/screenshots/composer.png)
- [手机：信息卡片列表](docs/screenshots/mobile.png)
- [手机：森林索引与树摘要](docs/screenshots/mobile-forest.png)
- [真实 DSH：todo_write + tool activity](docs/screenshots/live-todo.png)
- [密码登录](docs/screenshots/login.png)
- [首次设置密码](docs/screenshots/password-setup.png)
- [密码管理](docs/screenshots/password-manage.png)

## 已知边界

- 一个 DSH session 同时只运行一个 turn；并发通过不同的继承 fork session 实现，每个节点占一个 session；没有取消、per-session close。
- DSH SDK 本身不支持原生 `session/fork`，也不把分支拆成独立 UI tree；并发通过带完整树上下文的继承 fork session 实现。使用 Cohub bridge 时，忙时新建的 Chat 优先通过 Cohub 原生 `spaces sessions turns fork` 从父会话最近的 settled turn 分叉，从而继承真实对话历史；未建立 turn id 的旧会话才退回到新建空 Chat + prompt 上下文。
- 不发送图片/文件附件；不处理 `user-question/ask`；没有模型 / effort 的 UI 切换。
- 只列出由本 app 创建并保存在 `.magichand/state.live.json` 的树，不读取本机已有的 DSH session 列表。
- 卡片以低对比纸面色作底，主体是摘要 / 状态 / 活动信息层；Focus 使用全宽纸面阅读列，不带插图。
- 悬停避让使用距离力场近似，不是原页面捕获的 60 卡布局。
- 没有 token 级流式文本；工具与 todo 活动是实时/step 级的。
- 审批 UI 已接线，但 workspace-write 下的最小 bash 测试不需要审批，因此不同工具的审批边缘路径仍需更多验证。
- 默认只 bind `127.0.0.1`（可用 `MAGICHAND_HOST` 显式覆盖），面向本地单用户；没有多用户账号隔离。公网测试使用单管理员密码，所有测试者共享一个森林、DSH session 和工作区；没有密码时任何非 loopback Host 都会被拒绝。
- 密码 gate 不会把访问者区分成不同用户，也不隔离浏览器到 DSH workspace 的权限；所有登录者共享同一份数据。登录 session 只保存在 API 进程内存中，重启后需要重新登录。
- 密码修改仅允许从 localhost 发起；公网无法改密码。同一份 `MAGICHAND_AUTH_FILE` 不建议被多个正在运行的实例同时管理，密码变更后请重启其他实例。

进一步的限制与下一轮路线见 [`docs/dsh-bridge.md`](docs/dsh-bridge.md)。

## 测试

```sh
npm test
npm run typecheck
npm run build
```

`tests/` 覆盖：cubic-bezier、damped spring、bloom 时间线、focus rect、布局 slot 与树关系、store 状态机、连续输入、dispatch plan（主 session / fork / 复用 / 不可用 fallback）、thought/note 显式父子分支、thought 转 agent note、tree context（outline/path/分支检测/并行提示）、demo seed、标题派生、map protocol 解析（metadata/表格）、访问 gate 的密码哈希 / 首次设置 / cookie / 记住设备跨重启 / 登录限速 / 修改密码撤销 / 过期行为。

## 设计来源

- UI / motion：DMCG Archive 节点树（`dmcg.co/archive`），以及随任务提供的只读 capture log 和 reference HTML。
- 协议：DeepSeek Harness `0.2.2-rc.1` 的官方 SDK stdio 文档和本机 `dsh --profile sdk` 实测。
