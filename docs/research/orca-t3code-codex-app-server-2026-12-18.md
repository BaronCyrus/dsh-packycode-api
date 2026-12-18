# Orca 和 T3 Code 怎样运行 Codex 聊天

2026-12-18 对照 [Orca v1.4.313](https://github.com/stablyai/orca/releases/tag/v1.4.313)、[T3 Code v0.1.16](https://github.com/pingdotgg/t3code/releases/tag/v0.1.16) 和 [插件 v1.8.4](https://github.com/BaronCyrus/dsh-packycode-api/tree/ffa197c345222bd4cc44f22b798aceea016ff1f4)。这里研究的是 Orca 的结构化聊天和 T3 Code 的 Codex 适配器。客服实际使用的产品版本、入口和配置尚未确认。

**Orca 和 T3 Code 的 31 次前台 403 全部在同一原生轮次内恢复。** 两者使用官方 Codex CLI 的流式重试。对照时插件将 `stream_max_retries` 设为 0，遇到的 7 次 403 均终止了任务。首次拒绝的原因仍需 PackyCode 根据请求 ID 核实。

## 同一把 Key 的真实网关对照

在 macOS 上分别运行两款客户端的官方发布版聊天服务和插件，使用同一把插件保存的 Key、Codex CLI 0.178.0、Sol Low、400K 窗口和标准速度。每家 10 个独立会话，轮换顺序串行执行。每组要求依次运行 5 个命令、在途中追加 3 条消息，核对主答复后再验证排队追问。

| 客户端 | 前台 403 请求 | 同轮恢复 | 主任务通过 | 含追问完整通过 |
| --- | ---: | ---: | ---: | ---: |
| Orca | 18 | 18 | 10/10 | 10/10 |
| T3 Code | 13 | 13 | 10/10 | 10/10 |
| 修复前的插件 | 7 | 0 | 4/10 | 2/10 |

两款客户端的每次前台 403 都能对应到 `willRetry=true` 和同一轮次随后的 HTTP 200，中间没有新的 `turn/start`。T3 Code 其他线程的 3 次 403 不计入表内。三家共核对 142 条命令记录，未发现重复或跳号，87 条已提交插话都有匹配的消息确认。

插件另有一组在主任务通过后追问超时。该组的 240 秒总时限有约 235 秒用于主任务，另外两端分阶段计时。新版[复测脚本](../../scripts/codex-steer-live.mjs)给主任务和追问各自计时。不同客户端的请求数量和内容也有差异，这批数据不能用于估算各客户端的长期拒绝率。

## 从发送消息到执行工具

三者都通过本地标准输入输出与 Codex 交换 JSON-RPC 消息。进程先完成 `initialize` 和 `initialized`，新建会话用 `thread/start`，提交输入用 `turn/start`。模型请求由 Codex 按本机的提供商配置发出。显式指定 `--listen stdio://` 与默认传输一致。参见 [Codex 协议](https://developers.openai.com/codex/app-server/) 和 [PackyCode 的 Codex 配置](https://docs.packyapi.ai/docs/cli/3-codex.html)。

| 环节 | Orca | T3 Code | DSH 插件 1.8.4 |
| --- | --- | --- | --- |
| 进程与配置 | [拼装启动参数](https://github.com/stablyai/orca/blob/v1.4.313/src/main/codex/structured/launch/codex-structured-launch-resolution.ts#L264-L301)，按需[关闭 Orca 自己的状态钩子](https://github.com/stablyai/orca/blob/v1.4.313/src/main/codex/structured/launch/codex-structured-orca-hooks-off.ts#L11-L43)。可用系统账号或[独立账号目录](https://github.com/stablyai/orca/blob/v1.4.313/docs/site/content/docs/agents/codex.mdx#L18-L28) | [实例选择 CLI 和配置目录](https://github.com/pingdotgg/t3code/blob/v0.1.16/apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts#L2243-L2264)，常规[启动参数](https://github.com/pingdotgg/t3code/blob/v0.1.16/apps/server/src/provider/codexLaunchArgs.ts#L19-L28)含 `thread_unload_delay_secs=0`，同一实例可服务多条线程 | [每个活动会话使用独立进程](https://github.com/BaronCyrus/dsh-packycode-api/blob/ffa197c345222bd4cc44f22b798aceea016ff1f4/src/codex-transport.js#L219-L267)。[临时目录](https://github.com/BaronCyrus/dsh-packycode-api/blob/ffa197c345222bd4cc44f22b798aceea016ff1f4/src/codex-binary.js#L57-L68)隔离个人配置，只用插件选定的 Key，[配置中禁用 hooks](https://github.com/BaronCyrus/dsh-packycode-api/blob/ffa197c345222bd4cc44f22b798aceea016ff1f4/src/codex-app-server.js#L21-L47) |
| 多轮与重开 | [普通会话按原生 ID 恢复](https://github.com/stablyai/orca/blob/v1.4.313/src/main/codex/structured/threads/codex-structured-thread-open.ts#L111-L175)，部分只读任务用临时线程 | [新建](https://github.com/pingdotgg/t3code/blob/v0.1.16/apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts#L9480-L9502)和[恢复](https://github.com/pingdotgg/t3code/blob/v0.1.16/apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts#L8724-L8746)分开处理，归档、正在关闭等情况各有处理 | [临时线程](https://github.com/BaronCyrus/dsh-packycode-api/blob/ffa197c345222bd4cc44f22b798aceea016ff1f4/src/codex-app-server.js#L179-L214)存活时直接复用，空闲 5 分钟后回收。冷启动时[引用 DSH 历史](https://github.com/BaronCyrus/dsh-packycode-api/blob/ffa197c345222bd4cc44f22b798aceea016ff1f4/src/cli-input.js#L97-L124) |
| 工具与插话 | [提交输入](https://github.com/stablyai/orca/blob/v1.4.313/src/main/codex/structured/turns/codex-structured-turn-start.ts#L156-L175)和[插话](https://github.com/stablyai/orca/blob/v1.4.313/src/main/codex/structured/turns/codex-structured-turn-steer.ts#L46-L57)携带消息 ID，按[原生事件](https://github.com/stablyai/orca/blob/v1.4.313/src/main/codex/structured/turns/codex-dispatch-receipt-correlation.ts#L231-L246)核对 | [插话前登记消息](https://github.com/pingdotgg/t3code/blob/v0.1.16/apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts#L9812-L9836)，收到对应的[用户消息事件](https://github.com/pingdotgg/t3code/blob/v0.1.16/apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts#L6432-L6438)后[确认](https://github.com/pingdotgg/t3code/blob/v0.1.16/apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts#L2913-L2922) | 工具由 CLI 执行，DSH 展示回执。[插话校验轮次 ID](https://github.com/BaronCyrus/dsh-packycode-api/blob/ffa197c345222bd4cc44f22b798aceea016ff1f4/src/codex-app-server.js#L219-L244)，尚未逐条核对用户消息事件 |
| 错误与重试 | [区分重试通知和终态](https://github.com/stablyai/orca/blob/v1.4.313/src/main/codex/structured/journal/codex-provider-retry-row.ts#L1-L30)，[合并重复错误](https://github.com/stablyai/orca/blob/v1.4.313/src/main/codex/structured/journal/codex-turn-failures.ts#L123-L189) | [记录重试次数](https://github.com/pingdotgg/t3code/blob/v0.1.16/apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts#L6220-L6266)，[保留前序错误证据](https://github.com/pingdotgg/t3code/blob/v0.1.16/apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts#L7498-L7547) | [已区分重试和失败](https://github.com/BaronCyrus/dsh-packycode-api/blob/ffa197c345222bd4cc44f22b798aceea016ff1f4/src/codex-app-server.js#L165-L176)，[记录发生阶段和 Request ID](https://github.com/BaronCyrus/dsh-packycode-api/blob/ffa197c345222bd4cc44f22b798aceea016ff1f4/src/codex-transport.js#L102-L123)。提供商两项重试上限均设为 0 |

在所查版本的聊天启动代码里，没看到 Orca 或 T3 Code 强制将这两项重试上限置零。它们的实际设置还受用户配置、启动参数和 CLI 版本影响。客服截图中的 `--disable hooks` 和插件配置中的 `hooks = false` 都用于禁用钩子，两个参考项目各有自己的启动参数。

## 在本机重现一次中途拒绝

macOS，官方 Codex CLI 0.178.0，Sol Low，400K，临时工作区，只读工具。用本地 HTTP 服务模拟模型列表和 Responses 流，所有输入都是合成数据。未使用真实 Key，未请求 PackyCode，也未运行 Orca 或 T3 Code 桌面程序。

在 [连续工具调用测试](../../scripts/codex-steer-check.mjs) 的临时副本中，核对每次请求的模型和推理档位，保留选择题、10 次文件读取、10 次插话、3 次模拟宿主压缩和 1 条排队消息。让第 7 次模型请求（第 5 次读文件之后）收到一次带客户端策略提示的 HTTP 403。模拟服务此后恢复正常，从失败处继续返回预定响应。

| 本地条件 | 实际观察 |
| --- | --- |
| 无故障，插件原配置 | 13 次模型请求，10 个工具回执、10 次插话和排队消息均通过检查 |
| 单次 403，插件原配置 | 共 7 次请求。第 5 次读文件后停止，记录为 `client-policy`、`after-tool`、`retry=false` |
| 单次 403，临时配置采用 CLI 默认重试设置 | 共 14 次请求。第 7、8 次的 `input` 相同，CLI 报告 `willRetry=true`。共收到 10 个工具回执，排队消息在第二轮正常完成 |
| 持续 403，单独运行官方 CLI | 默认配置下同一失败步骤收到 6 次请求，最终失败。原配置下该步骤收到 1 次请求，最终也失败 |

另用单个只读命令，分别在首次请求、工具返回后的请求注入一次 403。逐一对照两项设置，本机此次差异来自流重试 `stream_max_retries`，单独改变 HTTP 请求重试 `request_max_retries` 未改变结果。[Codex 配置参考](https://developers.openai.com/codex/config-reference/) 分别说明两项设置。测试中 CLI 重发了当前模型请求，未重做前一个只读命令。真实任务仍有重复写文件、执行外部操作或重复计费的风险。

对照显式和默认 stdio、额外禁用 hooks、声明用户线程来源、切换临时与持久线程，正常样本都能完成读文件和插话。此前 Astra High 的 40 次真实对照有 39 次完成全部验收，1 次状态未确认，未捕获明确 403。没有证据将旧会话恢复认定为拒绝原因。本轮保留现有线程方案。

## 另外两处值得借鉴

1. **识别插话何时真正进入对话。** 正常执行时，CLI 先确认 `turn/steer`，工具结束后才发出带 `clientId` 的 `userMessage`。在收到确认后立即发出 `turn/interrupt` 的 3 次独立 CLI 对照中，均未收到该消息事件，同线程下一轮输入也没有这条插话。建议用 `clientUserMessageId` 对照事件，区分已提交、已记录和状态未知，避免在结果不明时自动重发。这个实验没有验证 DSH 的停止按钮会丢消息。
2. **补齐结构化错误状态。** 本机 0.178.0 生成的 `ErrorNotification` 定义中，另有 `responseStreamConnectionFailed` 和 `responseTooManyFailedAttempts` 两种可携带 HTTP 状态的错误。[T3 Code 有相应处理](https://github.com/pingdotgg/t3code/blob/v0.1.16/apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts#L1463-L1521)。用只有结构化状态、正文为 `Forbidden` 的合成错误调用 1.8.4 的解析函数，这两种都漏记了 403。[当前解析函数](../../src/codex-recovery.js)补齐了状态，仍需有明确的网关措辞才能标为客户端策略拒绝。

Token 统计上，[Orca](https://github.com/stablyai/orca/blob/v1.4.313/src/main/codex/structured/journal/codex-context-usage.ts#L25-L49) 从最近一次用量计算上下文占用，[T3 Code](https://github.com/pingdotgg/t3code/blob/v0.1.16/apps/server/src/provider/CodexTurnTokenUsage.ts#L69-L115) 用累计值的差计算轮次用量。[插件 1.8.4](https://github.com/BaronCyrus/dsh-packycode-api/blob/ffa197c345222bd4cc44f22b798aceea016ff1f4/src/codex-turn.js#L20-L45) 已把最近一次请求与线程累计量分开。无需为排查 403 调整窗口档位。

## 第一阶段修复与验证

第一阶段恢复了普通前台对话的流式重试。当时流重试上限取高级选项中的最大重试次数和 5 的较小值，独立的 HTTP 重试层仍为 0。插件仅在 CLI 已经通知要重试、输入与工具结果可确认时，允许它处理实测中间歇出现的标准 Codex 客户端提示。套餐限制、普通禁止访问、单独的转接禁令、未确认的插话和部分回复会停止恢复。明确的最终拒绝不会触发额外的 `turn/start`。

本地检查可在构建后运行 `node scripts/codex-steer-check.mjs gpt-6.3-astra --window=400k --fault=403-write`。该用例在第 5 条写入命令后拒绝一次，比较失败前后的模型输入，核对文件中每个序号只出现一次。换成 `--fault=403-persistent` 验证重试上限，或用 `--fault=403-denied` 验证套餐拒绝立即停止。

### 第一阶段修正重试条件后的真实复测

首版过滤条件遇到转接警示就中止，Sol Low 两组中一组通过，另一组在第 3 条命令后停止。单独跟踪的下一组在第 1 条命令后确认了原因。CLI 已发出 `willRetry=true`，网关的标准 Codex 客户端提示里同时附有转接警示。修正后，单独的转接禁令仍然会停止，通用警示不再遮蔽实测的标准客户端提示。

随后在 macOS 上使用 DSH 0.3.0-rc.4 组件、官方 Codex CLI 0.178.0 和 400K 窗口，分别运行每个模型的可写、只读任务各一次。每次均使用临时目录和新会话，包含排队追问。

| 模型与档位 | 沙箱 | 403 及恢复 | 完成命令 | 已确认插话 | 追问 |
| --- | --- | --- | ---: | ---: | --- |
| Sol Low | 工作区写入 | 未遇到 | 5/5 | 3/3 | 通过 |
| Sol Low | 只读 | 第 3 条命令后连续 3 次，全部恢复 | 5/5 | 3/3 | 通过 |
| Astra High | 工作区写入 | 未遇到 | 5/5 | 3/3 | 通过 |
| Astra High | 只读 | 第 4 条命令后 1 次，已恢复 | 5/5 | 3/3 | 通过 |

四次任务的回执顺序均为 1 到 5。两次可写任务另核对了执行日志，每个序号各出现一次。这批真实网关恢复的四次 403 均在只读任务中，写入后遇到 403 的验证使用本地模拟服务。样本不足以推断长期成功率。

真实网关拒绝仍可能发生。联系 PackyCode 时提供失败时间、模型、分组和 Request ID，核实分组权限与具体拒绝原因，勿提供 Key。


## 第二阶段恢复两层原生默认值

[插件当前的前台配置](../../src/codex-app-server.js)在高级选项设为 5 或更高时省略 `request_max_retries` 和 `stream_max_retries`，由已安装的 CLI 选择默认值。设为 1 至 4 时关闭嵌套的 HTTP 重试，流重试按用户选择执行。设为 0、计划模式和后台任务均不启用这两层重试。手动继续沿用存活线程的工具结果，未接入 `thread/resume`。

[官方配置参考](https://developers.openai.com/codex/config-reference/)列出的默认值分别是 4 和 5。HTTP 重试可以在发出第一条 `willRetry` 通知前就恢复，因此通知数只代表流重试，不能据此计算所有 HTTP 请求。用 CLI 0.178.0 在第 5 条命令后注入故障时观察到以下结果。

| 本地模拟条件 | 该步骤返回错误次数 | 流重试通知 | 结果 |
| --- | ---: | ---: | --- |
| 单次 403，写入已完成 | 1 | 1 | 10 次写入和 10 次插话通过 |
| 持续 403，默认配置 | 6 | 5 | 耗尽后停止 |
| 持续 403，用户设为 2 | 3 | 2 | 耗尽后停止 |
| 403，用户设为 0 或套餐不覆盖 | 1 | 0 | 立即停止 |
| 单次 503，写入已完成 | 1 | 0 | HTTP 层恢复，10 次写入和 10 次插话通过 |
| 持续 503，写入已完成 | 5 | 0 | HTTP 层耗尽后停止 |
| 持续 503，只读命令已完成 | 30 | 5 | 两层均耗尽，未重发用户输入 |

持续 503 的 30 次尝试是同一个步骤内的请求次数。每次流尝试最多包含 1 次初始 HTTP 请求和 4 次 HTTP 重试。这会增加等待时间。需要限制尝试次数时，可将高级选项调至 1 至 4。

## 两层重试恢复默认值后的 Sol Low 复测

2026-12-18 在 macOS 上用 Codex CLI 0.178.0 串行执行 10 个独立对话，使用插件保存的同一个 codex 分组 Key、GPT-6.2 Sol Low、400K 窗口和标准速度。复用上次三端对照中每组的分片、批号、插话及追问，全部采用工作区写入和按需审批。主任务和追问分别限时 240 秒。

| 客户端 | 遇到 403 的组数 | 前台 403 请求数 | 遇到 403 后完整通过的组数 | 主任务通过 | 含追问通过 |
| --- | --- | --- | --- | --- | --- |
| Orca | 8 | 18 | 8 | 10/10 | 10/10 |
| T3 Code | 6 | 13 | 6 | 10/10 | 10/10 |
| 修复前插件 | 7 | 7 | 0 | 4/10 | 2/10 |
| 本轮插件 | 9 | 14 | 9 | 10/10 | 10/10 |

本轮有 9 组遇到 403，14 次拒绝都能在同一原生轮次中核对到重试通知和后续 HTTP 200。其中 2 次出现在首条命令前，10 次出现在主任务的命令执行后，2 次出现在追问时。50 条工具回执逐一匹配落盘序号。30 条插话都收到原生确认，全部补充号都出现在主答复和后续追问中。未发现命令重复或跳号，所有原始任务均只发送一次。没有使用 `thread/resume`。

上轮插件的 1 次追问超时与测试时限有关。两次实测的时间段不同。第一阶段仅开启流式重试时已经观察到 403 恢复。本轮这 14 次恢复都有流重试通知，HTTP 记录没有额外的请求层重试。样本说明这些拒绝可以恢复，无法保证每次都恢复或解释上游拒绝的具体原因。
