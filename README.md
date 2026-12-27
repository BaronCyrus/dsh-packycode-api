<div align="center">

<img src="docs/assets/dsh-packycode-mascot.png" width="220" height="220" alt="DSH PackyCode API 吉祥物">

# DSH PackyCode API

**简体中文** · [English](README.en.md)

**用 PackyCode 的 API Key，在 DSH 里选模型、轮换 Key、看余额。**

安装后自带 `PackyCode` 模型分组，不用改 YAML，也不用另配 provider。

[![CI](https://github.com/BaronCyrus/dsh-packycode-api/actions/workflows/ci.yml/badge.svg)](https://github.com/BaronCyrus/dsh-packycode-api/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/dsh-packycode-api?logo=npm&label=npm)](https://www.npmjs.com/package/dsh-packycode-api)
[![npm 总下载量](https://img.shields.io/npm/dt/dsh-packycode-api?logo=npm&label=%E6%80%BB%E4%B8%8B%E8%BD%BD%E9%87%8F)](https://www.npmjs.com/package/dsh-packycode-api)
[![MIT](https://img.shields.io/badge/license-MIT-111111.svg)](LICENSE)
[![Star](https://img.shields.io/github/stars/BaronCyrus/dsh-packycode-api?style=flat&logo=github&label=Star)](https://github.com/BaronCyrus/dsh-packycode-api/stargazers)

[功能](#功能) · [安装](#安装) · [日常使用](#日常使用) · [模型与分组](#模型与分组) · [更新与卸载](#更新与卸载) · [支持作者](#支持作者)

</div>

## 功能

| 能力 | 使用体验 |
| --- | --- |
| **自带模型路由** | 安装后模型选择器出现 `PackyCode` 分组，不需要配置 provider，也不用改 `cordis.patch.yml` |
| **自选显示的模型** | 设置页的模型列表默认全选；取消勾选后，切换列表立即隐藏该模型，已有会话仍可继续使用 |
| **多 Key 按顺序使用** | 额度用尽或 Key 被拒绝时自动切到下一个可用 Key；失败的那一步由重试接手 |
| **按分组选 Key** | 每个 Key 后面列出它所在的 PackyCode 分组和能用的模型；当前 Key 的分组用不了所选模型（例如没有 cc 分组却选了 Claude）时，这一轮自动改用分组合适的 Key |
| **余额一眼可见** | 设置页列出每个 Key 的剩余、已用、额度、重置周期和用量条；输入框默认显示所选模型预计使用的 Key 余额（运行中显示实际使用的 Key），也可在设置页关闭聊天框余额显示 |
| **Claude 按分组选通道** | `cc` 分组只接受官方客户端，这些 Key 的 Claude 会话由本机 Claude Code 自己完成：它用自己的系统提示词和工具做事，DSH 显示每次工具调用，并负责授权、计划审阅和提问；`cc-sale`、`cc-expensive`、`claude-officially` 等分组走插件内 HTTP，由 DSH 自己的 agent 执行 |
| **网页搜索可走 PackyCode** | 可选：DSH 的 `web_search` 改用 PackyCode 搜索，后端在 DeepSeek 与 GPT 之间切换；可只对 PackyCode 模型生效 |
| **图片生成与编辑** | 独立图片 Key，支持 GPT Image 2 / 2.6 Flare / 2.6 Sunburst、型号与质量设置、参考图编辑和 PNG 原图保存；已通过网关生图与编辑实测 |
| **自动审查可换模型** | 开启 DSH 自带的「自动授权审查」后，权限菜单里的「自动审查」可改用 jev-1.14.0 或 DeepSeek Flash 审查每次工具调用，审查规则和处理方式保持官方原样 |
| **凭据不离开本机** | Key 只存在 DSH 凭据文件里。浏览器只能看到备注、状态和余额，拿不到 Key |

<img width="774" height="455" alt="截屏2026-10-15 10 34 28" src="https://github.com/user-attachments/assets/060c4192-00ea-40e6-9b85-bbec605b5c31" />
<img width="575" height="522" alt="截屏2026-10-15 10 34 49" src="https://github.com/user-attachments/assets/89cf89ca-fce3-427d-95cb-94fa2b05d6aa" />
<img width="272" height="425" alt="截屏2026-10-13 10 07 46" src="https://github.com/user-attachments/assets/040fc57a-2dd2-4195-9bbc-5fa3357d1eb1" />

## 安装

先准备好 **DeepSeek Harness** 和 **PackyCode（PackyAPI）的 API Key**。尚未安装 DSH，可查看 [DSH 官方说明](https://github.com/deepseek-ai/deepseek-harness#run)。还没有 API Key 的，可以通过[这个邀请链接](https://www.packyapi.ai/register?aff=Im3l)注册 PackyCode 申请。

### 1. 安装插件

打开桌面应用的**插件**页，点击**添加插件**，在**包名或地址**中填入**带版本号**的包名：

```text
dsh-packycode-api@1.9.0
```

在**安装源**中选择**官方源**，然后点击**安装**。上例使用 `1.9.0`，公开发布的最新版本以 [npm 页面](https://www.npmjs.com/package/dsh-packycode-api) 为准。

> **一定要带版本号。** 只填 `dsh-packycode-api` 时，安装前的提示显示的是 npm 上的最新版，但 DSH 自带的 pnpm 默认只安装发布满 24 小时的版本，实际装上的可能是好几个版本之前的旧版，而安装提示里看不出这一点。填写精确版本时，pnpm 会直接安装这个版本，并自动把它加入 profile 的 `minimumReleaseAgeExclude`。装好后可以在 **设置 → PackyCode → 插件版本** 核对「当前版本」。

首次安装后**无需重启 DSH**，可直接打开**设置 → PackyCode** 添加 Key。这适用于 1.1.7 及以后的版本；更早的版本首次安装后要重启一次，见「常见问题」。更新已加载的旧版时，按「插件版本」卡片的重启提示操作。

### 2. 添加 Key

打开 **设置 → PackyCode**，在「添加 Key」里粘贴 API Key。备注可选，用来区分多个 Key。点「添加」。还没有添加过 Key 时，「账户与 Key」里会显示同一个注册邀请链接，点击后在系统浏览器中打开；添加 Key 之后就不再显示。

> 不要把 Key 粘贴到公开 Issue、聊天记录或截图里。插件不会读取环境变量 `PACKY_CODE_API_KEY`，也不会在失败时偷偷改用别的 provider。

### 3. 选择模型

回到对话，在模型选择器里选 `PackyCode` 分组下的模型。Key 的分组决定通道。`cc` 上的 Claude 使用官方 Claude Code CLI，`gemini` 分组的 Carbon、Hydrogen 和 Neon 使用官方 Antigravity CLI。

<details>
<summary>检查安装 / 其它 profile / 本地目录</summary>

桌面应用的**插件**页可以看到已安装状态与版本，也可以在那里启用、停用或卸载。

**仅用于非 desktop profile：** `dsh plugin --profile <name> add dsh-packycode-api@1.9.0`。不要对 `desktop` 使用它 —— CLI 会直接拒绝（`profile "desktop" is managed exclusively by the Electron application`）。

本地开发要加 `link:` 前缀：`dsh plugin --profile <name> add link:/path/to/dsh-packycode-api`。**不要直接写路径（或 `file:`）** —— 那样的安装会把整个仓库目录（连同 `node_modules`）复制进 profile，之后它会在 profile 内部挡住 DSH 自带的包，插件看起来像没装，见「常见问题」。已经那样装过的话，先卸载再按上面的方式重装。

没有浏览器的 profile 也能走模型路由，只是看不到设置页和输入框额度。

</details>

## 日常使用

**选择显示的模型。** 在 **设置 → PackyCode → 显示的模型** 中勾选要在切换列表里看到的模型，默认全选，也支持「全选」和「全不选」。选择保存在当前 profile，修改后立即生效；取消勾选不会中断已有会话。后续新增的模型默认勾选。

**DSH 0.4.0 RC 的会话标题。** DSH 可为标题单独选择辅助模型。下文的标题规则适用于交给 PackyCode 的请求。若希望标题跟随当前 PackyCode 对话，请将 DSH 的会话标题模型设为跟随主模型。

### GPT 与官方 Codex CLI

GPT 对话按本次实际使用的 Key 选择通道。分组包含 `codex` 或 `codex-sale` 时，插件启动本机官方 `codex app-server`，由 Codex 执行工具。只使用 `azure-officially` 等允许第三方接入的 GPT 分组时，仍由 DSH 通过 HTTP 调用 Responses。请先在[模型广场](https://www.packyapi.ai/pricing)核对该分组的型号和费用。分组读取失败时，在「设置 → PackyCode」刷新后再试。

**能选模型，为什么仍被拒绝？** 模型菜单列出插件支持的型号，Key 下的 ✓ 表示分组或模型列表覆盖该型号。[Codex 分组限制第三方接入](https://docs.packyapi.ai/docs/token/)，网关可能在第一步或工具执行后拒绝请求。开始长任务前，悬停或聚焦输入框旁的余额，核对预计使用的 Key 和通道。如果所有启用的 Key 都明确不覆盖该模型，余额旁会显示提示。

遇到客户端策略拒绝时，先核对工具结果和文件改动。若提示「原线程已保留」，可在同一会话发新消息，例如「先核对已完成的步骤，只处理剩余任务」。原线程保留了工具结果，空闲五分钟或更换 Key、Codex 分组、工作区或权限后会关闭。再次被拒时，把诊断里的时间、模型、分组和 Request ID 提供给 PackyCode 客服。若要使用 DSH 的工具，请核对型号和费用后选用仅含 `azure-officially` 的 Key，并确认显示「GPT 经 HTTP」。

- 在 **设置 → PackyCode → Codex CLI** 查看本机版本、安装位置、最新版本和会话计数。点击「安装 Codex CLI」会使用 npm 全局安装官方包。出现新版本后，点击「更新 Codex CLI」会按来源使用 npm、Homebrew 或官方自更新，并重新检测实际生效的程序。手动安装后可点「重新检测」。[官方安装说明](https://developers.openai.com/codex/cli/)
- 非标准安装可展开「自定义 Codex CLI 路径」，填写 DSH 宿主上 `codex`、`codex.exe`、npm 的 `codex.cmd` 或官方包入口的绝对路径，然后点「验证并保存」。路径不能附带命令参数。验证会运行 `--version` 和 `app-server --help`。指定路径失效时不会自动改用另一份程序。点击「恢复自动检测」可以撤销指定。路径变更在下一轮对话生效。
- 在 Windows 上，插件从所选 npm 安装中找到对应架构的 `codex.exe`，直接在后台启动。已保存的 `codex.cmd` 或 `codex.js` 路径仍然有效。若提示缺少原生组件，点击「更新 Codex CLI」即可通过 npm 补装。关闭会话时插件会退出该会话的进程。
- 插件使用独立临时配置，无需改动个人 Codex 设置或登录。Key 列表和输入框的余额提示会显示 GPT 通道。同一会话复用 Codex 线程。切换凭据、工作区或权限会重新建线程。空闲五分钟后进程关闭，下一轮从 DSH 对话恢复上下文。标题和压缩使用单独的临时工作区。
- 额外权限请求和提问交给当前会话。计划模式使用只读沙箱。展开命令卡片可看工作目录、退出码、耗时与输出。文件卡片按文件显示实际应用的新增、修改、删除或重命名，可打开仍存在的文件。过长的结果会提示截断。DSH 展示工具回执，不重复执行命令。独立网页搜索仍使用原搜索后端。
- **选项提问**　普通模式和计划模式都支持 Codex 的 `request_user_input`。模型调用这个工具时，DSH 会显示提问卡片，可选择选项或填写自定义回答。模型直接在回复中列出的文字选项不会自动变成卡片。
- **插话与排队**　任务运行时用 DSH 的「插话发送」补充要求。插件在 DSH 接收消息后，通过 `turn/steer` 把它交给当前 Codex 轮次，已开始的命令可能仍会完成。Codex 把补充消息记入对话后，插件才计为送达。若轮次已结束且明确没有接收，补充消息会在原线程接着处理。若无法确认送达，插件会提示并停止自动重发。「排队发送」保留到下一轮。DSH 默认用 Enter 排队，Ctrl+Enter（macOS 上为 Cmd+Enter）插话，如果改过回车行为则两者对调。
- **Codex 请求重试**　普通前台对话默认使用官方 CLI 的 HTTP 请求重试和流式重试。遇到间歇性的「请使用标准 Codex 客户端」403 时，如果 CLI 通知将重试且输入和工具状态已确认，CLI 在原轮次内重试当前模型请求。插件不会重新提交任务、重发命令或另开一轮重试 403。持续拒绝、套餐不覆盖、原因不明的 403、未确认的插话和未完成的操作都会停止。请核对工具结果后再决定是否继续。
- **网络中断**　遇到短暂断流或 HTTP 502、503、504 时，插件只在尚未执行工具、输入已确认且没有部分答复时允许 CLI 流式重试。若 CLI 没有发出重试通知就报告本轮失败，插件在这些条件下可用空输入续答一次。CLI 内部的 HTTP 请求重试可能早于第一条流式重试通知。
- **工具执行后等待答复超时**　连续 600 秒没有新输出时，DSH 默认会判定流空闲超时。插件会把 Codex 的推理活动、命令输出和原生重试合并为简短的进度提示。若最后一项工具已成功、没有待处理的操作或审批且允许重试，插件会保留原轮次最多 30 秒，等 DSH 凭同一回执重新接收输出一次，不重发任务。若再次超时或无法安全恢复，先核对工作区和工具结果，再发送新消息说明还需要完成什么。可在「设置 → PackyCode → 诊断信息」查看超时时长和恢复结果。
- **工具调用期间压缩上下文**　DSH 把早期消息换成摘要时，当前 Codex 轮次可凭匹配的工具回执继续。正在等待回执的时间不计入五分钟空闲期。诊断记录会标明对话请求是沿用原线程，还是在新线程中使用了历史消息、跨模型历史或压缩摘要。
- **长任务的用量和回复**　上下文检查采用最近一次模型请求的用量，缓存命中只计算一次。诊断报告中的 `codexUsage` 分列单次输入和线程累计输入。若 Codex 已正常生成最终答复，但 DSH 在交付时判定超限，压缩后可为同一工具回执补交一次文字，避免重复执行工具。
- **工具执行后轮次失败**　即使输入为空，新轮次也可能再次请求相同的命令。插件会停止自动续答，包括只读操作。若显示「原线程已保留」，请先核对工具结果和工作区，再在同一会话发送明确的新消息，例如「只根据已有结果总结，不再执行工具」。原线程可保留五分钟，切换 Key、分组、工作区、权限或 CLI 后可能无法复用。
- **核对工具回执**　`codex[].toolCount` 是记录生成时该次 Codex 调用的回执数。一次 DSH 对话轮次可能包含多次 Codex 调用。`failedAttempts` 和 `turnEnds` 中的 `toolResults` 统计本轮截至当时已记录的工具结果，`codexReceipts` 只统计其中带有 Codex 操作卡片的回执。流中尚未执行的工具参数不计入结果。
- **排查中断**　在重启 DSH 或重载插件前，打开 **设置 → PackyCode → 诊断信息**，选择原会话生成报告。反馈时请附上时间、模型、CLI 版本、失败原因、原生错误码、可用的 HTTP 状态与 Request ID、工具回执数和线程保留状态。报告还会区分 CLI 重试和插话确认。错误原因来自预设分类，无法识别时标为原因未知。请勿发送 Key、原始报错、命令输出或项目内容。
- 客户端政策拒绝不会停用 Key 或切换到 HTTP。如果工具启动后中断，先检查工作区，再用新消息继续。请遵守 [PackyCode 的分组政策](https://docs.packyapi.ai/docs/token/)。

**GPT 会话标题。** Sol 和 Astra 会话生成或刷新标题时，统一使用 `gpt-6.2-sol`、`low` 推理档位和标准速度，即使正文启用了 Fast 模式也一样。正文继续使用你选择的模型和推理档位。

**GPT 快速模式（Fast mode）。** 选中任意 PackyCode GPT 模型（`gpt-6.2-sol`、`gpt-6.3-astra`）时，点击聊天输入框右下角的模型菜单，在「启用智能体团队协作」下方会出现「启用 Fast 模式」开关，默认关闭。开启后，GPT 对话请求会附带 `service_tier: "priority"`（与官方 Codex CLI 一致），提高生成速度；PackyCode 网关在开启透传的渠道上按 `priority` 档位倍率计费（高于标准价）。其他模型、会话标题和网页搜索不受影响，切换后从下一步请求立即生效。

**GPT 上下文长度。** 在模型菜单的「启用 Fast 模式」下方打开「上下文长度」，可选 **272K、400K、1M**。默认 1M（1,050,000 token），当前配置下的 PackyCode GPT 会话共用此设置。切换后从下一轮对话生效，已经在执行的 Codex 工具会先完成。调小窗口时，DSH 可能在下一次请求前先压缩对话历史。

使用官方 Codex CLI 时，网关的模型列表可能缺少窗口信息。选择 400K 或 1M 后，插件会读取本机 CLI 内置的模型指令，在该进程的临时目录生成[本地模型目录](https://developers.openai.com/codex/config-reference/)，进程退出后清理。如果当前 CLI 缺少所选模型，请更新 CLI，或先选择 272K。可以在「设置 → PackyCode → 诊断信息」中生成会话报告，核对最近一次请求的窗口和用量。

| 设置 | DSH 窗口 | CLI 0.178.0 回报窗口 |
| --- | ---: | ---: |
| 272K | 272,000 | 258,400 |
| 400K | 400,000 | 380,000 |
| 1M | 1,050,000 | 997,500 |

CLI 会预留一部分窗口。回报值与单次最大输入是不同指标。[Sol](https://developers.openai.com/api/docs/models/gpt-6.2-sol) 和 [Astra](https://developers.openai.com/api/docs/models/gpt-6.3-astra) 标注的最大输入为 922,000 token，系统指令、工具和对话历史也占用输入。超过 272K 的输入可能按长上下文费率计费，实际限制和费用以所用 PackyCode 分组为准。

**调整重试与流超时。** 在 **设置 → PackyCode → 高级选项** 调整最大重试次数（0–100，默认 20）和流空闲超时（30–3600 秒，默认 600 秒）。内置 HTTP 路由从下一步请求生效，重试和 Key 轮换共用每一步的次数。临时的上游断流和 `server_error` 不会停用或切换 Key。前台 Codex 对话从下一轮应用设置。设为 5 或更高时使用 [Codex CLI 默认值](https://developers.openai.com/codex/config-reference/)，当前为 HTTP 请求最多重试 4 次、流最多重试 5 次。两层可以叠加。在 CLI 0.178.0 上模拟持续 503 时，一步最多发出了 30 次 HTTP 请求，诊断里的流重试通知只有 5 次。设为 1–4 时仅保留相应次数的流式重试。设为 0 会关闭两层重试和自动续答。计划模式、标题、压缩和自动审查均关闭这些重试。`cc` 分组的 Claude Code CLI 自行管理流传输。

**换 Key。** Key 按添加顺序使用。点「切到此 Key」指定优先使用的 Key，下一轮就生效；「重命名」改备注（最多 60 字，不能为空）；充值或更换后点「重新启用」。

**看分组。** 「账户与 Key」里每个 Key 下面列出它所在的 PackyCode 分组（鼠标悬停可看分组说明），以及能用哪些模型：✓ 可用、◐ 部分可用、✕ 不可用。分组由网关自己报出（对一个不存在的模型 id 的拒绝里会写明「已选分组」，单分组的 Key 则是「分组 … 下模型 … 无可用渠道」，不产生费用），再对照 PackyCode 公开的模型分组表。Claude 的分组覆盖要按具体模型确认，不能假定 `cc-sale` 支持全部三个型号；GPT 分组见上文；DeepSeek 需要 `deepseek-officially` / `deepseek-sale`；Hy4 需要 `hunyuan-officially`。

**按需查余额。** Key 列表和管理按钮无需等待余额返回。对话和图片 Key 各自每轮最多同时查询 4 个 Key，所有备用主机共用 20 秒网络等待时间。在「账户与 Key」关闭「设置页自动查询余额」后，两个设置卡片只在点击各自的「刷新」时查询余额。若要停止全部自动余额查询，请同时关闭「聊天框显示余额」。

**看余额。** 「账户与 Key」按 Key 显示剩余和已用额度。周期重置的 Key 还会显示本期上限和累计用量，不限额的 Key 显示「不限额度」。账号总余额请到 PackyCode 控制台查看。「刷新」会跳过约 60 秒的缓存。如果读取失败，插件会注明原因，并保留上次读到的余额和读取时间，直到重启 DSH。

选中 PackyCode 模型时，输入框默认显示该模型预计使用的 Key 的余额，运行中以实际使用的 Key 为准。悬停或聚焦可查看 Key 名称、读取时间及使用的通道。旧余额带有 `≈` 标记。关闭「聊天框显示余额」不影响设置页。

**余额接口。** 默认先从 `https://www.packyapi.ai/api/usage/token/` 读取。主站不可达时，插件用同一个 Key 请求 `https://cf.api.fan` 的 `/v1/dashboard/billing/subscription` 和 `/v1/dashboard/billing/usage`。备用接口可查剩余和累计用量，但没有重置周期，因此不显示周期上限和进度条。可在「高级：接口地址」分别修改模型和余额接口地址。

**用 Gemini 分组。** 打开 **设置 → PackyCode → Antigravity CLI**。卡片会显示本机 `agy` 的版本和路径，以及可获取的官方版本。未安装时点「安装 Antigravity CLI」。发现官方新版时，点「更新 Antigravity CLI」即可在宿主上运行这份 `agy` 的 `update` 命令。卡片会显示更新后的实测版本。手动安装或更新后可点「重新检测」。这些操作使用 DSH 宿主独立的 `/antigravity-cli` 通道。检测读取本机版本，下载使用 Google 官方发布源，添加 PackyCode Key 之前即可安装。升级 PackyCode 插件后，请让宿主加载新版插件并重新打开设置页。随后添加含 `gemini` 分组的对话 Key，选择它覆盖的模型即可。工具由 Antigravity 执行。当前会话的「完全权限」和 `never` 审批同时生效时，插件启动 `agy acp` 并传入 Google 官方的 `--dangerously-skip-permissions`。这次选择即授权 CLI 直接执行工具。切换到其他权限预设或进入计划模式时，插件关闭带有该参数的进程，之后的工具请求按新策略处理。CLI 仍发给 DSH 的额外审批请求遵循当前会话策略。缺少审批服务时，CLI 在临时工作目录中运行，工具请求会被拒绝。[官方安装说明](https://antigravity.google/docs/cli/tutorial/) · [Google ACP 文档](https://antigravity.google/docs/cli/acp/)

**用 Claude。** 直接选择四个 Claude 模型之一。Key 在 `cc` 分组时，这个会话由本机的官方 Claude Code CLI 完成，需要先在 **设置 → PackyCode → Claude Code CLI** 一键安装（或自行 `npm install -g @anthropic-ai/claude-code --allow-scripts=@anthropic-ai/claude-code`），版本过低或有新版本时在同一处点「更新 Claude Code CLI」；`cc-sale`、`cc-expensive`、`claude-officially` 等分组直接走插件内 HTTP，不需要 CLI。「账户与 Key」里每个能用 Claude 的 Key 会标出「Claude 经官方 CLI」或「Claude 经 HTTP」，通道由分组决定，不能手动切换；分组还没读到时先走 CLI。经 HTTP 时工具由 DSH 执行，计划模式、提问、待办、子代理、附件、思考档位和历史都和其它模型一样；经 CLI 时由 Claude Code 自己执行，差别见下方「Claude Code CLI 通道」。

**网页搜索。** DSH 的 `web_search` 默认调用 DeepSeek 官方接口（用 `DEEPSEEK_API_KEY` 计费）。在 **设置 → PackyCode → 网页搜索** 里可以改走 PackyCode：

| 搜索路由 | 效果 |
| --- | --- |
| 不接管（默认） | 不改 DSH 的搜索设置 |
| 自动（按模型路由） | PackyCode 模型用 PackyCode 搜索，其他模型照旧 |
| 始终使用 PackyCode 搜索 | 原本走 DSH 默认搜索的请求都改走 PackyCode |

| 搜索后端 | 模型与协议 | 说明 |
| --- | --- | --- |
| DeepSeek（默认） | `deepseek-flash`，`/v1/messages` + `web_search_20250305` | 每次约几千 token；需要 DeepSeek 分组 |
| GPT | `gpt-6.2-sol`，`/v1/responses` + `web_search` | 需要支持 HTTP Responses 联网搜索的分组，独立搜索不启动 CLI |

PackyCode 没有专用搜索接口：一次搜索就是一次带服务端搜索工具的模型调用，用这里的 Key 计费，额度用尽或 Key 被拒绝时同样切到下一个 Key。

**Claude 的搜索。** Claude 对话使用 DSH 的 `web_search`，遵守上表的路由选择，搜索所用 Key 与其它原生模型遵循同一规则。

<details>
<summary>网页搜索是怎么接进 DSH 的</summary>

- 插件向 DSH 的 `web` 服务注册两个搜索后端：`packycode-api`（始终走 PackyCode）和 `packycode-api-auto`（按发起会话的模型路由）。只注册不会改变任何行为。
- 选「自动」或「始终」时，插件在当前 profile 的 `cordis.patch.yml` 末尾写入一段带 `# >>> dsh-packycode-api: web search provider` 标记的 `- id: web` 配置，把 web 行的基础 `searchProvider` 指向上面的后端；DSH 会热加载这个文件，不用重启。切回「不接管」会删掉这段，其它内容原样保留。
- 不直接改 web 运行时的搜索槽位：Codex、Kimi 等订阅插件每次 web 重启都会重写那个槽位，两边都写会互相触发重启。它们对自己不负责的模型会回退到 web 行的基础配置，所以写基础配置能和它们共存：Codex 模型仍走 Codex 搜索，其余请求才轮到这里的选择。
- 这段配置用注释记下写入前的基础搜索（`# fallback: …`）。「自动」模式下非 PackyCode 模型的请求交给它；如果它又把请求转回本插件，就直接交给 DSH 内置的 `deepseek-official`，不会循环。
- 结果只取结构化数据：DeepSeek 用 `web_search_tool_result` 块，GPT 用 `url_citation` 标注和 `web_search_call` 记录；模型写的摘要作为 `content` 一并返回。
- 当前 Key 的分组覆盖不到所选后端的模型（网关报 `当前令牌未覆盖供应商`）时，会试下一个 Key，不停用 Key；都不行就提示切换后端。
- 设置页会显示当前生效的基础搜索和运行时搜索。如果另一个插件的补丁排在后面并覆盖了基础搜索，这里会提示。

</details>

<details>
<summary>什么时候会自动切换 Key</summary>

- **会切换并停用当前 Key：** 额度用尽（网关报额度、余额、insufficient quota 之类），或 Key 被拒绝（HTTP 401 / `无效的令牌`）。失败的那一步由 harness 重试，从而用上新 Key。
- **按分组改用，不停用：** 分组读数显示当前 Key 用不了这一轮的模型、而另一个 Key 能用时，这一轮直接用那个 Key。「使用中」的 Key 不变，其它模型照常用它。Gemini 只选分组或可用模型列表已确认覆盖的 Key。其他模型在分组未读到时照旧使用当前 Key。
- **不会切换：** 限速（429）；网关把上游渠道故障误报成 400（`当前令牌未覆盖供应商 …`）；以及「只允许官方客户端」的 403。网关表示「客户端已授权，无需发送连通性测试消息」的 403 单独记为 `GATEWAY_TEST_MESSAGE`，直接说明请求被当作测试消息拒绝，不禁用 Key。仅 Haiku 工具上下文可按下方规则原样重发一次。
- 全部 Key 都停用时，请求失败并说明没有可用 Key，不会回退到别的凭据。

</details>

### Claude 上游拒绝

如果上游明确返回 Anthropic 服务条款拦截，插件会显示 `UPSTREAM_CONTENT_POLICY`，停止自动重试并保留当前 Key。即使流中出现了 `write` 的参数，也要以工具回执和工作区为准。先检查已完成的修改，再单独处理符合条款的剩余任务，避免重复写入。

如需排查，请在「设置 → PackyCode → 诊断信息」中选择原会话，记录时间、模型、失败步骤和错误码。DSH 提供有效的 HTTP 错误状态或可识别的请求 ID 时，报告会保留这些字段。流开始后才收到拒绝时，可能没有 HTTP 错误状态。

### Claude Code CLI 通道

PackyCode 的 `cc` 分组（「claude code专用」）只接受官方 Claude Code 客户端，而且按请求内容判断是不是 Claude Code 自己在工作：1.3.4–1.3.9 借 CLI 发出的是 DSH 的系统提示词和工具，会被判为「客户端存在异常」。从 1.4.0 起，这些 Key 的 Claude 会话**由 Claude Code 自己当 agent**，DSH 负责界面和把关，和 paseo 等工具使用官方 CLI 的方式一样：

- **Claude Code 用自己的提示词和工具。** 不追加 DSH 的系统提示词，也不挂 DSH 的工具；读写文件、执行命令、子代理都由 Claude Code 自己完成，在本机直接执行。项目里的 `CLAUDE.md` 照常生效。DSH 为自己的 agent 附加的内容（`AGENTS.md`、运行环境、时间、技能列表，以及审批、计划模式、换模型的提示）不会交给 Claude Code，它只收到你自己发的消息。
- **每次工具调用都是一张 DSH 工具卡片。** 展开 `claude_code` 卡片可查看命令和实际输出。改文件时先显示调用预览，CLI 返回可确认的补丁后显示实际增删的行。插件通过 Claude Code 的官方开关为 `cc` 对话启用原生任务工具，`TaskCreate` 和 `TaskUpdate` 的实际结果会汇入一张可展开的清单。[Claude Code 任务工具说明](https://code.claude.com/docs/en/tools-reference#task-tool-availability)
- **授权交给 DSH。** Claude Code 请求授权时，按会话的权限预设处理：`workspace-write`（默认）下工作目录内的文件修改直接进行，其它需要授权的操作（例如非只读命令）弹出 DSH 的授权提示；`read-only` 下修改文件也要授权；`auto` 下交给自动审查，审查拒绝时再问你；`danger-full-access` 下不询问。拒绝的理由会原样告诉 Claude Code。
- **计划模式和提问也在 DSH 里完成。** `/plan` 后 Claude Code 进入它自己的计划模式，把计划写成文件再提交；DSH 用自己的计划审阅界面展示，批准后按预设继续，选「继续规划」时你的反馈会交给它修改。Claude Code 向你提问时，问题出现在 DSH 的提问界面。
- **一个 DSH 会话对应一个 Claude Code 会话。** 同一个 DSH 会话复用一个常驻 CLI 进程；进程空闲 20 分钟结束、DSH 重启、换模型或换 Key 后，用 Claude Code 自己保存的会话记录续接。编辑过历史消息、分叉会话或从别的模型切过来时，用 DSH 的历史新开一个 Claude Code 会话。你在 Claude Code 工作时插话，插件会停下它当前的请求，把这句话作为下一条消息交给它。DSH 发起的历史压缩在本地生成摘要，Claude Code 自己的上下文由它自己压缩。运行期间，输入框旁会显示 CLI 报告的压缩进展。续接时会核对前文，即使两段对话最后的答复相同，改过的前文也会触发重建。
- **工具完成后续接。** 如果 CLI 已经写完答复，但进程在 DSH 收到答复前退出，插件会核对当前会话、工作目录、模型和工具回执。核对通过后直接交付已保存的最终文本，不重复发送任务或执行工具。
- **工作目录。** 从符号链接打开项目时，CLI 和续接检查都使用链接指向的实际目录。指定目录不可用时，插件会提示检查目录并停止本次工具请求。如果工具运行后链接改指其他目录，先检查原目录中的修改，再发新消息。处理当前项目的文件时可直接给出相对路径。如果要求使用绝对路径，请在消息中写出完整路径。
- **与你自己的 Claude Code 隔离。** 使用独立配置目录 `~/.dsh/packycode-claude-cli`，不读取 `~/.claude` 的设置和登录状态，也不读项目里的 `.claude/settings.json`、hooks 和 `.mcp.json`；只把插件保存的 Key 交给子进程。自动更新、遥测、自动记忆、后台任务和模型回退都关闭，失败重试交还给 DSH 的重试策略（会按 Key 轮换）。
- **默认启用网关兼容设置。** 插件在 CLI 子进程中设置 `CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS=1`，避免重建会话历史时，逐轮 effort 产生的空 `system` 控制消息被网关以 `system content must contain at least one block` 拒绝，无需手动编辑配置。这个[官方兼容开关](https://code.claude.com/docs/en/llm-gateway-protocol#disable-pre-release-capabilities)也会关闭实验性 context management、结构化输出格式、task budget、部分工具 schema 字段及 MCP 工具搜索；顶层 effort、adaptive thinking 和普通非空 system 消息保留。它只影响插件启动的 Claude Code，不修改你的 Claude 设置或其它模型的 HTTP 请求。
- **版本过低一键更新。** 插件需要 Claude Code 2.1.259 或更新版本（实测从这一版起支持插件用到的授权请求和权限模式切换）。更旧的 CLI 在请求发出前就被拦下并说明原因，CLI 卡片标出「版本过低」并提供「更新 Claude Code CLI」：官方安装器（`~/.local/bin/claude`）装的执行 `claude update`；npm 全局安装的执行 `npm install -g @anthropic-ai/claude-code@latest --allow-scripts=@anthropic-ai/claude-code`，因为 npm 12 默认不运行安装脚本，而 `claude update` 在 npm 安装上不会放行脚本，会留下一个无法运行的 CLI。CLI 能用但不是最新版时，卡片也会提示新版本并提供同一个按钮：插件在本机读取 npm 上 `@anthropic-ai/claude-code` 的 `latest`（与官方安装器的 `latest` 通道是同一版本），30 分钟内最多读一次，点「重新检测」立即重读；读不到时不提示。只有点这个按钮时才会更新你的 Claude Code。
- **出错会说清原因。** 未安装 CLI、CLI 版本过旧、请求仍被网关判为客户端异常，分别给出说明和下一步，不会改走其它通道或提供商，也不会停用 Key。

**和 DSH 自己执行相比的差别：** 命令和文件修改由 Claude Code 在本机直接执行，不经过 DSH 的沙箱，只受上面的授权把关；DSH 自己的工具（子代理、todo、后台任务、生图、DSH 搜索、目标和定时任务等）在这些会话里不可用，Claude Code 用它自己的同类工具（它的 WebSearch 可能被 PackyCode 拒绝）；DSH 的文件改动面板不记录 Claude Code 的修改；授权只有单次允许。`auto` 预设下，Claude Code 自己放行的只读操作也会被审查一次。Claude Code 的会话记录和计划文件保存在 `~/.dsh/packycode-claude-cli/`。新进程启动约 0.3–1 秒。需要 Claude Code 2.1.259 或更新版本（实测 2.1.259、2.1.295 与 2.1.310）。Windows 上 Claude Code 还需要 Git for Windows。

### 图片生成与编辑

在 **设置 → PackyCode → 图片生成与编辑 → 添加图片 Key** 填入专用 Key。它与「账户与 Key」里的对话 Key 分开保存；图片请求只用此处选择的 Key。添加 Key 不会自动发起付费测试。

图片卡片会显示每个图片 Key 的剩余、已用、额度、重置周期和使用进度，不汇总合计。默认每分钟更新余额，关闭「设置页自动查询余额」后可点卡片右上角的「刷新」手动查询。读取失败时保留上次余额并标出时间。图片 Key 变更或生图成功后会清理图片余额缓存。仅查询专用图片 Key 的额度，与对话 Key 的余额分开显示。

选择请求型号与质量后，可在 PackyCode 对话里点 **创建图片** 补充描述，或明确要求使用 `packycode_image_generate`。上传参考图后描述修改要求会调用 `/v1/images/edits`；新图调用 `/v1/images/generations`。图片型号独立于对话型号，其他插件的图片工具仍可并存。

**GPT 经 Codex CLI**　Sol 和 Astra 的普通对话也可以使用「创建图片」。当 DSH 在本轮提供图片工具时，插件通过 [Codex 动态工具接口](https://developers.openai.com/codex/app-server/#dynamic-tool-calls-experimental) 把请求交给 DSH。DSH 使用独立图片 Key 和已保存的图片设置，保留原图，把预览交给 Codex 继续对话。可上传参考图，也可接着要求修改上一张生成的图片。计划模式、标题、压缩和自动审查不提供此工具。

**出图后文字答复遇到 403**　DSH 保存图片、Codex 确认收到结果后，若网关间歇性提示「请使用标准 Codex 客户端」，CLI 可按重试设置在原轮次内重试当前答复。这个过程不会重新提交图片请求。若仍报错并提示「图片已保存」，请先查看聊天中的图片卡片，避免重复扣费。

Claude 与其它模型一样，通过 DSH 的 `packycode_image_generate` 工具生图、编辑图片并回传会话，使用独立的图片 Key、设置和余额缓存。旧版 CLI 会话已经保存的图片仍可查看，无需重新生成。 `cc` 分组的 Claude 会话由 Claude Code 自己执行，用不了这个工具。

**详情里有图、主聊天却显示「图片无法预览」：** 图片结果会在主聊天单独展示，收起思维链或工具详情时仍可见，包括 PTC 嵌套调用。修复版重新打开历史对话也会用已保存的附件补出图片卡片，无需再次生图；模型回复里遗留的无效本机路径图片链接不影响这张卡片。

工具调用可将 `model` 和 `quality` 设为 `settings` 来跟随已保存的图片设置；`auto` 是一个明确的 API 质量档位。新图可省略 `referenceImages` 或传空数组；显式指定 `operation: edit` 时必须提供有效参考图，错误的真实参考图不会被丢弃后改生成新图。

`gpt-image-2` 的质量为 `auto / low / medium / high`；两款 2.6 另支持 `xhigh / max`。设置里原来选的 2.5 Flare / Sunburst 会按同名的 2.6 型号读取，质量不变，无需重新设置。质量按 Images API 的 `quality` 原样发送，不作为文字推理强度；不会自动换型号、降档或重试付费请求。输出先采用 PNG，每次一张，聊天预览之外的原图保存在 `~/.dsh/packycode-api/images/`（设置了 `DSH_HOME` 时跟随该目录）。参考图与可选 PNG mask 必须来自当前会话；不能用路径替代附件引用。

`MiniMax-H3-Image` 和 `MiniMax-H3-Image-Highspeed`（出图更快、单价更高）走同样的两个端点，但参数不同：没有质量档位（设置里只有「自动」，请求不带 `quality`），不支持透明背景和 mask，带这两项的请求会在发出前被拒绝，不会丢掉后照常生图。MiniMax 按输出像素计费，不给尺寸时默认出 4K；插件在尺寸为 `auto` 时附带 `area: "2K"`，由模型按描述或参考图选比例、约 400 万像素出图，也可以在对话里指定尺寸（如 `2720x1536`），上限与 GPT Image 相同（单边 3840、829 万像素）。

图片卡片会在每个图片 Key 下显示它的分组。型号列表只列出当前使用的 Key 所在分组支持的型号，并在下方说明哪些型号因分组不支持而隐藏；已保存的型号若不被当前 Key 支持，会保留在列表里并标注「当前 Key 不支持」，同时给出警告和所需分组，不会自动改成别的型号。例如 MiniMax 两个型号在 PackyCode 只开给 `image` 分组，`image-sale` 分组的 Key 看不到它们。分组没读到时不隐藏任何型号。

点击生成图可在应用内查看大图，右上角关闭按钮左侧的「下载原图」可选择保存位置，另存本机保留的完整 PNG。取消保存不会报错；若原图已被移走或删除，会提示失败，不会改为下载聊天缩略图。已有会话也可使用此功能，前提是记录对应的本机原图仍存在。

用户填入图片 Key 后，可运行 `node scripts/image-check.mjs --all --edit` 验证全部型号与一次编辑（Key 所在分组不提供的型号会单独报错，不影响其它型号）；用 `--model <型号> --edit` 单独验证某个型号的生图和编辑，搭配 `--quality xhigh` 或 `--quality max` 验证质量。测试会消耗图片额度，输出写入 `.artifacts/`，日志只显示 Key 的掩码尾号，并记录网关回报的型号/质量。

2026-11-05 实测：2.6 Flare 和 2.6 Sunburst 都通过 `low`、`xhigh`、`max` 的生图与编辑，响应回报的 quality 与请求一致；`gpt-image-2` 通过 `low` 生图，Sunburst 的 `auto` 被网关回报为 `low`。合计 15 次请求全部成功，无重试，均返回 1024×1024 PNG；编辑正确改色并保留构图。Flare 的 xhigh 生图/编辑约 14/15 秒、max 约 24/26 秒；Sunburst 的 xhigh 约 51/64 秒、max 约 96/97 秒。这是已构建图片 client 的网关验证；本轮未新建 DSH 对话验证完整聊天流程。完整范围和记录见[协议核查与网关实测](docs/research/image-api.md)。

### 自动审查

DSH 自带一个实验性插件「自动授权审查」，默认关闭。开启后，输入框下方的权限菜单（「仅可查看 / 工作区内修改 / 完全权限」）会多出一项 **自动审查**（带 EXP 标记）。选了自动审查的会话里，每次工具调用前都先由模型审查：

- 放行的直接执行，不使用沙箱。
- 拒绝的改为请你批准；在子代理里则直接拒绝。
- 审查本身失败时，这次调用不执行。

官方默认用当前对话的模型审查。本插件不改官方的审查逻辑，只替换审查模型。在 **设置 → PackyCode → 自动审查** 里选：

| 审查模型 | 说明 | 需要的分组 |
| --- | --- | --- |
| jev-1.14.0（默认） | TypeSafe 的决策分类模型，一次约 0.4 秒，只按输入计费；拒绝时只给出风险等级 | `typesafe-officially` |
| DeepSeek Flash | 一次约 2 秒，拒绝时写明原因 | `deepseek-officially` / `deepseek-sale` |
| 跟随对话模型 | 不接管，按官方默认审查 | — |

以前保存的 `jev-latest` 仍然有效，会按 `jev-1.14.0` 审查。

使用步骤：

1. 在 DSH 左侧「插件」页开启「自动授权审查」。
2. 在输入框的权限菜单里选「自动审查」，确认风险提示。
3. 在「设置 → PackyCode → 自动审查」选审查模型。

**Gemini 在 Windows 上列目录、读文件时也能使用自动审查。** 在当前 Gemini 会话的权限菜单中选择「自动审查」并确认风险提示。发送 `@旧对话 继续` 时也可以这样用。每个原生请求在 DSH 中显示为 `antigravity_action`，审查器读取完整参数和工作目录。审查通过后 CLI 执行该次操作；需要人工决定时沿用 DSH 的单次确认，审查失败则停止该操作。在终端沙箱不可用的系统上，批准的命令可能以本机用户权限运行。

有 `deepseek-officially` 或 `deepseek-sale` 分组的 Key 可以选择 DeepSeek Flash；也可选择「跟随对话模型」，由独立、禁用工具的 Gemini 会话审查。未提供审查工具的会话、计划模式及信息不完整或需要脱敏的原生请求继续走 DSH 原有的审批流程。

卡片会显示：官方插件是否已开启、本插件处理过多少次审查（放行 / 拒绝 / 失败）和最近一次结果。如果没有 Key 能调用所选模型，卡片会提示。

<details>
<summary>怎么接管的</summary>

- 官方审查器每次审查发出一个模型请求：
  - 系统提示是它固定的 `REVIEW_POLICY`；
  - DSH 0.2.1 把审查内容放在一条用户消息里，分成四段 JSON：ENVIRONMENT、PROJECT_INSTRUCTIONS、FILTERED_HISTORY、PENDING_ACTION；DSH 0.2.2 改为第一条消息是环境，之后每条消息是一个会话条目，最后一条是待审的工具调用。两种格式插件都读；
  - 要求返回一个 `{"risk","decision","reason"?}` 对象。请求里的 `temperature: 0` 会在发给 PackyCode 模型前去掉：部分模型会以 `Unsupported parameter: temperature` 拒绝整次审查，而审查结论不依赖采样。
- 所有模型请求都经过 DSH 的 `llm/stream` 流水线。本插件在这里只认这一种请求，对话等其它请求原样放过。
- **DeepSeek Flash**：同一个请求原样改发到 PackyCode 线路，结果仍由官方解析。
- **jev-1.14.0**：它写不出 JSON。插件把四段内容和官方规则原文作为 System One 的 state，问两个问题：风险等级，以及你是否明确要求过这个操作。
  - 放行条件：「低风险，或中风险且你要求过」的概率不低于 0.6，且高风险概率低于 0.2。
  - 拒绝时，理由里写明是 jev-1.14.0 判定的中风险或高风险。
  - jev-1.14.0 上下文较小，过长的历史会从最旧的开始截掉，你的指令优先保留。
- 看什么、按什么规则判、放行或拒绝后怎么处理，都由官方插件决定。官方对审查失败（例如 Key 调不了 jev-1.14.0）的处理是拒绝这次调用，本插件不改变这一点。
- 实测方式：37 个场景，用官方的请求格式和官方解析器。其中 35 个有明确答案，两个模型都全部符合预期。
  - jev-1.14.0 中位 0.35 秒，DeepSeek Flash 中位 2.3 秒。
- 如果以后 DSH 再改审查请求的格式：
  - 只要系统提示还是 `REVIEW_POLICY`，请求就仍由本插件接管；格式读不出来时，这次审查失败（官方因此拒绝这次调用），不会悄悄改成由对话模型审查；
  - jev-1.14.0 读不懂新格式时，这次审查失败，卡片计数里会看到。
- 菜单里「自动审查」的说明写的是「由同一模型审查」，那是 DSH 的文字。选了 jev-1.14.0 或 DeepSeek Flash 时，实际由所选模型审查。

</details>

## 模型与分组

| 模型 | 怎么调用 | 推理档位 | 适合的令牌分组 |
| --- | --- | --- | --- |
| `deepseek-flash` | HTTP，Responses，可带图 | 可关；`low` / `high` / `max` | `deepseek-officially`、`deepseek-sale` |
| `deepseek-v4-pro`（DeepSeek V4 Pro） | HTTP，Responses，只收文字；1M 上下文，384K 输出 | 同上 | 同上 |
| `gpt-6.2-sol` | 按分组走 Codex CLI 或 HTTP Responses，可带图 | 不能关；`low` / `medium` / `high` / `xhigh` / `max` | 以模型广场当前分组为准 |
| `gpt-6.3-astra` | 同上 | 不能关；`low` / `medium` / `high` / `xhigh` / `max` | 以模型广场当前分组为准 |
| `grok-4.7`（Grok 4.7） | HTTP，Responses，可带图；500k 上下文 | 不能关；`low` / `medium` / `high` / `xhigh` | 以设置页从网关读取的 Grok 分组覆盖为准 |
| `hy4`（Hy4，腾讯混元） | HTTP，Responses，可带图；1024K 上下文（输入最多 960K），64K 输出 | 可关；只有 `high` | `hunyuan-officially` |
| `gemini-4-carbon`（Gemini 4 Carbon） | Antigravity CLI，可带图，1,048,576 上下文，32,768 输出 | `medium` | `gemini` |
| `gemini-4-hydrogen`（Gemini 4 Hydrogen） | Antigravity CLI，可带图，1,048,576 上下文，65,536 输出 | `medium` | `gemini` |
| `gemini-4-neon`（Gemini 4 Neon） | Antigravity CLI，可带图，1,048,576 上下文，65,536 输出 | `low` / `medium` / `high`（默认） / `xhigh` | `gemini` |
| `claude-fable-5-2`（Claude Fable 5.2） | Anthropic Messages，可带图和原生工具：`cc` 分组由本机 Claude Code CLI 当 agent，其它分组走 HTTP；1M 上下文，128K 输出 | 不能关；`low` / `medium` / `high` / `xhigh` / `max` | 以设置页读取的 Claude 分组覆盖为准 |
| `claude-opus-5-6`（Claude Opus 5.6） | 同上 | 同上 | 同上 |
| `claude-sonnet-5-6`（Claude Sonnet 5.6） | 同上 | 同上 | 同上 |
| `claude-haiku-5-5` | 同上；Claude 会话标题固定走它 | 同上 | 同上 |

模型能否使用取决于当前 Key 的分组。旧会话如果选了 Opus 5.5、Sonnet 5.5 或已移除的 GPT 模型，请在模型选择器里重新选择。插件不会自动切换已有会话的模型。

`jev-1.14.0`（TypeSafe Jev）不在模型选择器里：它是只回答分类问题的决策模型，不能对话，只用于[自动审查](#自动审查)。PackyCode 按版本号列出它，不再提供 `jev-latest` 别名，所以插件直接发送 `jev-1.14.0`。插件在宿主侧直接调用 `/v1/systemone`，需要 Key 在 `typesafe-officially` 分组；「账户与 Key」里每个 Key 的「Jev」一项会显示能否使用。

目录中除 DeepSeek V4 Pro 外，所有模型都声明了文字和图像输入。DeepSeek Flash 的识图能力按 [官方图像理解文档](https://api-docs.deepseek.com/zh-cn/guides/vision/) 配置；图片通过 DSH 附件服务读取，再随 Responses 请求发送。DeepSeek V4 Pro 按 [官方模型与价格页](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/) 只收文字：DSH 不让给它附图，会话里已有的图片（比如从 Flash 切过来的会话）会换成一行「图片已省略」的说明再发送。PackyCode 网关收到发给 V4 Pro 的图片不报错，而是直接丢掉。

Gemini 的对话、图片和工具续聊由 `agy acp` 处理。插件将所选模型和对应 Key 写入私有临时配置，确认 CLI 已加载该模型后，在发送首条消息前删除含 Key 的文件。CLI 不可用时，对话会提示安装或检查 `agy`。

在 Windows 的「完全权限」Gemini 会话里，可以直接说「帮我找项目里的任务表和本地化表，核对任务 ID 和中文名」。插件用 DSH 当前工作区的文件引用索引自动查找候选表，不需要输入文件路径或使用 `@`。模型收到与请求相关的相对路径，文本表和本地化文件由 Antigravity 的 `read_file` 读取。每轮最多提供 32 个候选路径。此功能也可定位 Excel 工作簿；当前 CLI 的文本读取器无法解析二进制 `.xlsx` 的单元格。

在 Windows Server 和 Windows 10 等缺少 Antigravity 终端沙箱的系统上，「完全权限」下的命令可能以当前 Windows 用户的权限直接执行。如果 CLI 仍为某条终端命令请求额外审批，DSH 的 `never` 策略会拒绝这次请求。此时输入框上方会显示「本会话切换为工作区写入」，切换后可重新发送并逐次确认。[Google 终端沙箱说明](https://antigravity.google/docs/sandbox/?tab=cli)

同一会话可连续追问。会话关闭或空闲五分钟后，插件清理临时目录。再次使用时，从 DSH 的可见对话历史恢复上下文。生成或刷新 Gemini 会话标题时，插件统一使用独立的 Gemini 4 Hydrogen `low` 会话。正文按会话所选的模型和思考档位继续运行。模型覆盖情况以 [PackyCode 模型广场](https://www.packyapi.ai/api/pricing) 为准。

Grok 4.7 的上下文与推理档位来自 [官方文档](https://docs.x.ai/developers/grok-4-7)。官方没有单独限制文字输出长度；插件将输出上限设为上下文大小，并按每次请求的剩余上下文收紧。

Hy4 的协议、上下文、输出上限和识图能力来自腾讯云 TokenHub 的 [混元调用指南](https://cloud.tencent.com/document/product/1823/132252)，推理档位来自 [深度思考](https://cloud.tencent.com/document/product/1823/131208)：Hy4 默认开启思考，`reasoning_effort` 只有 `high` 和 `no_think` 两档。插件按 `high` 发送，关闭推理时发送 `reasoning.effort: "no_think"`，返回时不带思考。网关也接受 `low`、`medium`、`xhigh`、`max`，但 Hy4 的文档没有这些档位，实测时它们的提示 token 与 `high` 相同，推理长度也看不出差别，所以插件不提供。图片和 DeepSeek Flash 一样由 DSH 附件服务读取，随 Responses 请求发送。推理以 `summary_text` 条目返回；按 TokenHub [保留式思考](https://cloud.tencent.com/document/product/1823/133534) 的要求，插件把推理原样回传给工具续聊和之后的轮次。DSH 的系统提示词只写了「powered by DeepSeek Harness」和「powered by the hy4 model」，没说 hy4 是谁家的模型，hy4 会因此自称 DeepSeek 的模型、否认自己是混元（其它模型都认得出自己的模型名）。所以插件在 hy4 每个请求的系统提示词末尾补一句英文说明：hy4 是腾讯混元的 Hy4，经 PackyCode 接入，DeepSeek Harness 只是运行它的应用。DSH 自己的提示词原样保留，其它模型的请求不受影响。

Responses 请求只有 GPT 模型保留 `prompt_cache_key`，其他 Responses 模型默认省略。当前网关的 Grok 路由会将这个字段误报成 `Incorrect API key provided`；DeepSeek Flash 和 Hy4 不带它也能命中前缀缓存。GPT 的工具定义还会显式带上 `strict: false`：PackyCode 的 GPT 通道把没写 `strict` 的工具当作严格模式，模型会被迫填满所有可选参数（见「常见问题」）。

DeepSeek Flash 走网关的 Responses 接口（`/api/pricing` 列出 `openai-response`）。关闭推理时发送 `reasoning.effort: "none"`，网关返回时不带思考；开启时思考内容以 `reasoning_text` 返回，并随同一轮的工具调用一起回传。

<details>
<summary>协议、分组与客户端兼容性</summary>

- 插件支持 HTTP、Codex CLI、Claude Code CLI 和 Antigravity CLI。Claude 使用 `anthropic-messages`，base URL 不带 `/v1`；SDK 会拼出 `/v1/messages`。经 CLI 时，插件仍由 pi-ai 把 DSH 的请求转换成 Messages 格式，但只把其中的新内容（用户的新消息、DSH 处理完的工具调用）交给 Claude Code；Claude Code 每发一次 API 请求就是 DSH 的一步，它的原始流事件按同一协议解析，其中的工具调用改写成 `claude_code` 或 `exit_plan_mode`。
- 走 HTTP 的 Claude 请求带上实测通过的 CLI 兼容请求头、Bearer 认证、会话元数据和身份系统提示前缀，并保留原始 DSH 系统说明、工具 schema、附件及签名回放。兼容版本固定为 `2.1.295`。
- Bearer 只来自插件保存并按模型选中的 Key；CLI 通道把同一个 Key 以 `ANTHROPIC_AUTH_TOKEN` 交给子进程，并清除继承环境里的 `ANTHROPIC_*` / `CLAUDE_*` 变量。不读取 CLI 登录状态、外部配置或环境 Key，不切换其它提供商。
- 通道由当前 Key 的分组决定，不能手动固定，也不会因为某次拒绝而自动换通道。分组还没读到时按 CLI 发送：`cc` 分组的 Key 走 HTTP 一定被拒，而官方客户端各个 Claude 分组都接受，读到分组后其它分组再改走 HTTP。带 Claude 的请求会先等待最多约 6 秒读取分组；读取失败的 Key 约 30 秒后重读，会话打开时也会提前读一次。一轮对话从 CLI 开始，就在 CLI 上做完，下一轮再按分组选。客户端政策拒绝会直接说明原因，不禁用 Key。服务端规则变化可能使兼容处理失效，详见 [PackyCode 分组政策](https://docs.packyapi.ai/docs/token/)。
- Haiku 与 Sonnet 的工具请求都已出现「客户端异常」403 后相同请求成功的情况。插件只对这一特定响应等待 1 秒、原样重发一次；Haiku 另覆盖已捕获的「客户端已授权，无需发送测试消息」403，两种错误共用一次上限。再次拒绝仍会报错。Opus、纯文本请求、普通「只允许官方 CLI」拒绝、429 和已经开始的响应流不触发这次重发。原始失败保留在实测记录中；这不是网关内部判定已得到修复的证明。
- Claude 流收到 `message_stop` 后即可完成，不再等网关关闭 HTTP 连接；跨分片的 CRLF 换行保持完整。流内错误与取消仍会返回，未收到响应头的等待也不会被当作成功。
- DSH 的 bash/read/write/edit/glob/grep 在 HTTP 请求中使用已声明的 CLI 标准名称（如 `Bash`、`Read`），其它工具使用 MCP 命名；经 CLI 时 DSH 的工具不发给 Claude Code。回到 DSH 时仅还原本次实际提供的工具名称，未知名称不会获得执行权限。工具参数、调用 id、结果和历史签名不变。思考展示采用 CLI 默认：Haiku 为 `omitted`，Sonnet / Opus 为 `updates`（附带相应 beta）。所选推理强度和输出上限不变，空思考块的签名仍完整回传；明确指定的显示模式优先。
- Claude 请求中的旧工作目录句式会在与当前会话元数据一致时转换为单独的 JSON 路径，避免把提示语的句号复制进路径。真实目录名中的点、Windows 盘符、UNC、空格和反斜杠保持不变；命令参数不会被自动修剪。命令工具优先使用当前目录或 `workdir`，Windows 的 PowerShell 工具保持其原有语法。
- 两条通道的 Claude 对话都保留完整 DSH 工具循环、权限及计划模式；网页搜索和生图使用宿主工具。会话标题由 `claude-haiku-5-5` 生成（与对话走同一条通道）；Sol 和 Astra 的标题由 GPT-6.2 Sol 以 `low` 推理档位生成，DeepSeek V4 Pro 的标题由 DeepSeek Flash 生成。
- 1.2.x 的 `claudeCliMode`、`claudeCliCwd` 设置不再恢复：Claude Code 的权限由会话的 DSH 权限预设决定，工作目录就是会话目录。名为 `claude_code` 的工具现在是 cc 会话里显示 Claude Code 工具调用的镜像工具，只由插件使用，不是 1.2.x 的委派工具。`claudeCliPath` 重新生效，用于指定 CLI 位置（留空则按常见安装位置和 PATH 查找）。1.3.4 的 `claudeTransport` 已移除，profile 里残留的值会被忽略。除非你在 CLI 卡片里点「更新 Claude Code CLI」，用户独立安装的 Claude Code 不会被改动。
- Codex 的 Responses 请求仍需要 `prompt_cache_key`；插件补上缺失的会话标识，其它 Responses 模型省略该字段。
- 构建后可用 `node scripts/claude-check.mjs` 验证四个 Claude 模型的订单核算、工单归类、库存补货、只读库存查询工具回传、商品色卡标注、中文标题和计划模式（只读查询 → `exit_plan_mode` 提交计划 → 审批），并核对业务答案；加 `--transport cli` 则改跑 cc 通道的检查（`scripts/claude-agent-check.mjs`）：在临时目录里让 Claude Code 自己读文件计算、改文件（授权批准）、删文件（授权拒绝）、计划审阅后实施、提问、用三个原生任务跟踪库存修改、看图和起标题，核对任务状态、文件和答案，并统计网关的「客户端异常」和「反滥用」拒绝次数。`node scripts/claude-stability.mjs --start --hours 6 --key-label <备注名>` 开始有截止时间和请求上限的采样；定时执行同一脚本继续采样，用 `--status` 查看记录。业务场景版本和每轮构建分别记录；测试消息拒绝将对应检查记为失败，其余预定检查继续，真实凭据或额度错误仍会停止整个窗口。测试不改变已保存的凭据，也不启动 DSH。
- 连续对话可用 `node scripts/claude-conversation-check.mjs --model claude-haiku-5-5 --rounds 3 --key-label <备注名> --output .artifacts/claude-conversation.json`：同一插件适配器处理独立会话，每组保留六轮对话和完整工具历史，检查追问中的数值一致性、最终 JSON 和异常字符；遇到失败停止该批次并保留记录。单请求默认 65 秒、输出上限 2048 token；诊断可通过 `--timeout-ms`（5000–300000）和 `--max-tokens`（1024–128000）显式调整。`--capture-wire` 记录这组模拟业务的完整请求、非认证头和中断前的流事件，用于精确重放；不记录 Key。报告包含场景版本、适配器生命周期、所用上限、首响应和完整响应耗时。这些选项不修改插件的运行参数。

</details>

## 更新与卸载

> **从 1.3.2 或更早版本升级：** 请在插件页填写 `dsh-packycode-api@1.9.0` 安装，不要点旧版设置页里的「更新插件」。旧按钮安装时会绕过 pnpm 的发布冷却期：装到的版本如果发布还不满 24 小时，这个 profile 在它满 24 小时之前就装不了其他插件。装好并重启后，按钮就换成了修好的版本，以后直接点即可。

**更新：** 打开 **设置 → PackyCode**，有新版本时点「更新插件」。它会在当前 profile 目录里用 DSH 自带的 pnpm 安装精确版本，并读回 `package.json` 确认版本落地。安装遵守 pnpm 的发布冷却策略，不会绕过它：默认情况下 pnpm 会直接装上这个版本，并把它记进 profile 的 `minimumReleaseAgeExclude`；如果你给 pnpm 配了更严格的策略，按钮会提示什么时候可以更新。新版本号是从 npm 读到的，pnpm 却从 profile 配置的安装源下载：刚发布的版本，安装源（尤其是国内镜像）可能还没同步到，这时按钮会提示过几分钟再更新；连不上安装源时，会提示检查网络或代理。本地 `link:` 开发安装不会出现这个按钮。完成后完全退出并重新打开桌面应用。只刷新页面不会重载 Host。也可以在**插件**页重新安装，同样要填写带版本号的包名（例如 `dsh-packycode-api@1.9.0`），否则装上的可能是发布满 24 小时的旧版。

**从本地路径安装切回官方源时，必须先卸载。** 「更新」是 `pnpm add`，它只重写包目录里的文件，不会删除更早一次本地路径安装留在包目录内的 `node_modules`；那份旧依赖会继续挡住 DSH 自带的包，插件行加载失败且看不出原因。「卸载」执行的是 `pnpm remove`，会删掉整个包目录，重装才是干净的。用 `node scripts/install-check.mjs` 可以确认当前 profile 是否处于这个状态。

**卸载：** 用过 PackyCode 网页搜索的话，先在 **设置 → PackyCode → 网页搜索** 切回「不接管」，再到**插件**页卸载本插件，然后重启桌面应用。否则 `cordis.patch.yml` 里会留下指向已卸载后端的 web 配置，`web_search` 会报 `configured web provider "packycode-api-auto" is not registered`；这时手动删掉带 `dsh-packycode-api: web search provider` 标记的那一段即可。卸载不会删除其它插件、整个 profile，也不会撤销 PackyCode 控制台里的令牌。

## 常见问题

**升级到 DSH 0.4.0 RC 或 0.3 系列后，设置和模型列表里都找不到 PackyCode？** 旧版插件的版本声明可能让 DSH 在启动时跳过加载。请在**插件**页选择**官方源**，安装 `dsh-packycode-api@1.9.0`，然后完全退出并重新打开 DSH。无需添加版本豁免或重新填写 Key。

插件 1.9.0 支持从 `0.4.0-rc.1` 起的 DSH 0.4.0 候选版，已在 `0.4.0-rc.1` 上验证。兼容范围保留从 `0.3.0-rc.1` 起的 0.3 系列和此前支持的旧版。0.4.0 的 Alpha 版和正式版暂未纳入。

**装好了，但设置里完全没有 PackyCode 这一项？** 说明插件行在启动时加载失败了 —— DSH 只在宿主日志里记录这件事，设置页不会显示原因。先用仓库里的 `node scripts/install-check.mjs` 查一次（只读，不发网络请求）；手动检查则是看这个目录是否存在：

```sh
ls ~/.dsh/profiles/desktop/node_modules/dsh-packycode-api/node_modules
```

有输出就是残留：从 npm 安装的包不会自带 `node_modules`，这一份通常来自更早一次「本地路径」安装（`file:` 或直接写路径，而不是 `link:`）。它位于 profile 目录内部，而 DSH 解析插件导入时优先使用 profile 内的副本，所以插件拿到的仍是那份旧依赖 —— 例如 `@deepseek-ai/schemastery` 3.18.2 没有 `Schema.volatile()`，模块在导入阶段就抛错。导入失败时 Loader 不会为这一行创建 fiber，客户端 bundle 也不会被组合，于是模型路由、RPC 通道和设置页全都不会出现。

修复：到**插件**页**卸载**本插件，再用带版本号的包名重新**安装**（例如 `dsh-packycode-api@1.9.0`），然后完全退出并重新打开桌面应用。卸载执行的是 `pnpm remove`，会删掉整个包目录；直接重装或点「更新」只重写文件，不会清掉这份残留。也可以手动删掉上面那个 `node_modules` 再重启。

**首次安装后，设置页每张卡片都显示 `transport failure for /packycode-api/…: HTTP 405`？** 实际装上的是 1.1.6 或更早的版本，通常是因为安装时只填了包名：安装提示显示的是最新版，pnpm 实际装的却是发布满 24 小时的旧版（见「安装插件」）。这些旧版要等 DSH 重启、重建它的 `connection` 服务之后，才能注册设置通道。所以首次安装后 `/packycode-api` 通道还不存在，请求落到静态页面，返回 405；模型路由和设置页本身照常加载。1.1.7 起首次安装不需要重启。先确认装上的版本：

```sh
grep '"version"' ~/.dsh/profiles/desktop/node_modules/dsh-packycode-api/package.json
```

处理：完全退出并重新打开桌面应用，旧版即可正常使用。然后在 **设置 → PackyCode → 插件版本** 点「检查更新」→「更新插件」（它会固定安装最新版，不受 24 小时规则限制），再重启一次。

**某个模型不可用，但 Key 是有效的？** 看「账户与 Key」里这个 Key 的分组和 ✓ / ✕：分组不覆盖这个模型时，换一个分组合适的 Key，或在 PackyCode 控制台给 Key 加上对应分组。存了分组合适的 Key 时，插件会自动用它跑这个模型。分组拒绝不会停用 Key。

**GPT 模型改文件时报 `invalid justification: expected a non-empty sentence`？** 这是 1.4.2 及更早版本的问题，更新到 1.4.3 即可。PackyCode 的 GPT 通道把没写 `strict` 的工具当作严格模式，模型被迫填满所有可选参数，把 DSH 的沙箱提权参数填成 `sandbox_permissions: "workspace-write"` 加空的 `justification`，DSH 的 edit / write 于是拒绝这次调用。1.4.3 起 GPT 的工具定义显式带上 `strict: false`。模型通常会换一种方式完成这一步，已有会话不需要处理。

**GPT 高峰期报 `Upstream response stream was interrupted` 中断任务？** 网关可能在已返回 HTTP 200 的流里报告上游中断。内置 HTTP 路由和 GPT 网页搜索按重试策略处理，Key 不会因此停用。使用 Codex CLI 且已执行工具时，请按上面的「工具执行后轮次失败」说明核对结果。重试次数和流空闲超时可在 **设置 → PackyCode → 高级选项** 中修改。

**Claude 报「只接受官方 Claude Code CLI」或「客户端存在异常」？** 这是网关的客户端政策拒绝，不等于 Key 失效。看这个 Key 下方标的是「Claude 经 HTTP」还是「经官方 CLI」：`cc` 分组的 Key 总是走 CLI，其它分组走 HTTP。cc 分组按请求内容判断是不是 Claude Code 自己在工作；1.4.0 起 cc 会话由 Claude Code 自己完成，正常不会被拒。偶尔仍被拒时重发一次；反复出现时，把错误里的网关原文（含 request id）发给 PackyCode 客服，或改用 `cc-sale` / `cc-expensive` / `claude-officially` 分组的 Key。更新 Claude Code CLI 不能解决这个拒绝。插件不会因此禁用 Key 或切换提供商。

**提示「本机没有可用的 Claude Code CLI」？** 当前 Key 在 `cc` 分组，需要本机 CLI。提示里写着「插件还没读到当前 Key 的分组」时，是分组读取暂时失败（网络或代理不稳时常见）：稍后重发即可，不在 `cc` 分组的 Key 读到分组后会自动改走 HTTP。到 **设置 → PackyCode → Claude Code CLI** 点「安装」，或在终端执行 `npm install -g @anthropic-ai/claude-code --allow-scripts=@anthropic-ai/claude-code` 后点「重新检测」；装在非常规位置时可在配置里填 `claudeCliPath`。不想装的话，换用 `cc-sale` / `cc-expensive` 分组的 Key。

**提示「本机的 Claude Code CLI 版本过旧」？** 本机 CLI 低于 2.1.259。到 **设置 → PackyCode → Claude Code CLI** 点「更新 Claude Code CLI」，完成后重发；也可以在终端执行 `claude update`（npm 安装的执行卡片上显示的 npm 命令），再点「重新检测」。Homebrew 安装的用 `brew upgrade claude-code`。

**余额对不上账号账单？** 设置页只显示这里列出的每个 Key 自己的额度，不含同账号下没添加到本插件的其它令牌。API Key 读不到账号的总余额，请到 PackyCode 控制台查看。个别 Key 读失败时会在它那一行注明。

**余额刷新时主站超时，`cf.api.fan` 返回 404？** [PackyAPI 2026 年 12 月 15 日公告](https://www.packyapi.ai/api/status)说明，`packyapi.com` 已下架，`.ai` 和 `.net` 主站不再支持中国大陆直连。插件会跳过已下架的旧地址。`cf.api.fan` 不提供 `/api/usage/token/`，插件会自动改用上面的计费接口。若刷新仍失败，请检查 DSH 到模型接口的网络连接。只有超时或 404 时，无法判断 Key 是否有效。

**选了 Claude 模型一直显示「深度求索中」？** 先查看 DSH 的错误或诊断信息。网关返回的 429、503 等错误交由宿主的重试策略处理。若本机 Claude Code CLI 启动或恢复会话后 90 秒内没有有效输出，插件会停止该进程和本次自动重试。提示中会显示启动阶段、输出状态、可识别的错误类别和进程状态，原始 stderr 不随启动超时上报。若工具可能已运行，请先检查工作区，再发新消息继续。

**限速之后 Key 被停用了？** 不该发生。429 不会切换 Key。额度用尽或 401 才会停用；充值后点「重新启用」。

**插件页安装报 `ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION`？** pnpm 默认只接受发布满 24 小时的版本，并且会检查 profile 里的整个 lockfile。（只填本插件的包名不会报这个错，而是悄悄装上满 24 小时的旧版，见「安装插件」。）报错里点名的往往是另一个刚更新过的插件，不是本插件。等它发布满 24 小时再重试，或把报错里的 `包名@版本` 加到 profile 目录 `pnpm-workspace.yaml` 的 `minimumReleaseAgeExclude` 下。已安装本插件后，设置页的「更新插件」不受这个限制。

**网页搜索报「no stored API key's group covers …」？** 所选搜索后端的模型不在你的令牌分组里（或网关暂时把它路由到了别的供应商）。在 **设置 → PackyCode → 网页搜索** 换一个后端，或添加分组覆盖它的 Key。

**需要安装 Claude Code 吗？** 只有 Key 在 `cc` 分组、又要用 Claude 模型时需要。插件用独立配置目录运行它，不改动你自己的 Claude Code 登录和设置；只有你点「更新 Claude Code CLI」时才会更新这份安装。其它分组和其它模型都不需要。

**回答被截断（「已达到输出 token 上限」）、请求反复失败，怎么反馈？** 打开 **设置 → PackyCode → 诊断信息**，选出问题的会话（最近 20 个，按时间倒序，标着所在文件夹名），点「生成诊断信息」再点「复制」，把内容贴到 [Issue](https://github.com/BaronCyrus/dsh-packycode-api/issues) 或发给插件作者。内容只有设置和数字：插件版本、会话 id 与创建时间、每个 Key 的序号与分组（不含备注名和 Key 本身）、每次请求用的模型、推理档位和输出上限、最近若干步的 token 用量与结束原因，以及重试和失败的错误码（错误信息已脱敏并截短）。另有一段 `network`，记录插件这次运行以来连接 PackyCode 服务器的情况（不分会话）：Node 版本、连接设置（地址族自动选择及每个地址的等待时间）和代理变量的协议类型（不含代理地址），每个服务器当前解析到的地址、请求数、各状态码次数、失败与中止次数、响应头耗时，以及最近 12 次失败各自的阶段（连接、请求或响应中途）、耗时、底层错误码和每个尝试地址的结果。不含对话内容、文件路径和 Key。复制不可用时，文本会被全选，按 ⌘C 或 Ctrl+C 即可。

## 安全边界

本项目是社区插件，与 DeepSeek、PackyCode 无隶属或背书关系。模型请求会发到你配置的 PackyCode 接口；凭据不返回浏览器，不代表推理在本地完成。`cc` 分组的 Claude 会话由本机 Claude Code CLI 子进程完成：Key 只以环境变量交给它；它的工具（读写文件、执行命令等）在本机直接执行，不经过 DSH 的沙箱，需要授权的操作按会话的权限预设交给你或自动审查决定，`danger-full-access` 预设下不询问。

Key 存在本机 DSH 凭据文件（`~/.dsh/.credentials.yaml`，权限由 DSH 设为仅所有者可读），不进设置文档、日志或对话记录。余额请求只在宿主侧发出，带超时并禁止重定向。

普通问题请提交 [Issue](https://github.com/BaronCyrus/dsh-packycode-api/issues)，请求出错时可附上「诊断信息」卡片生成的内容。不要附带 Key、令牌或凭据文件内容。更多说明见 [SECURITY.md](SECURITY.md)。

## 本地开发

```sh
git clone https://github.com/BaronCyrus/dsh-packycode-api.git
cd dsh-packycode-api
pnpm install --frozen-lockfile
pnpm run check
```

`pnpm run check` 会跑全部测试、重新构建，并在 `.artifacts/` 打出 tarball。`lib/` 是已提交的构建产物，改 `src/` 后用 `pnpm run build` 生成，不要手改。

真机网关用 `node scripts/live-check.mjs` 验证：它通过插件注册的同一条路由，读余额和分组、让每个 HTTP 模型回答一次、演练 Key 轮换和失败分类，只打印 Key 的末 4 位。加 `--with-search` 会每个搜索后端各搜一次；默认运行只消耗少量额度。

排查「装了却看不到插件」用 `node scripts/install-check.mjs`：它只读当前 profile，列出被包内残留 `node_modules` 挡住的宿主包（含版本）和对应的修复步骤，发现问题时以退出码 1 结束；`--profile <name>`、`--home <dir>` 可指定其它 profile，`--json` 输出结构化结果。

使用 Agent 修改或发布时，先读 [AGENTS.md](AGENTS.md)。发布由推送 `v*` 标签触发 [Publish workflow](.github/workflows/publish.yml)：先发布到 npm，再用 `docs/releases/v<版本>.md` 和同一个包创建 GitHub Release。不要在本机执行 `npm publish`。

## License

[MIT](LICENSE)

## 支持作者

本插件免费开源，赞赏全凭心意。如果它让你在 DSH 里用 PackyCode 省了不少折腾，欢迎扫码支持，让插件持续跟上新模型和新版 DSH。

<table align="center">
  <tr>
    <td align="center"><img src="docs/assets/sponsor-wechat.png" width="200" alt="微信赞赏码"><br><b>微信赞赏</b></td>
    <td align="center"><img src="docs/assets/sponsor-alipay.png" width="200" alt="支付宝收款码"><br><b>支付宝</b></td>
  </tr>
</table>

## 交流与反馈

使用 QQ 扫描下方二维码，加入 DSH PackyCode 插件交流群，交流使用心得、反馈问题和建议。

<p align="center">
  <img src="docs/assets/qq-group.jpeg" width="320" alt="DSH PackyCode 插件 QQ 群二维码">
</p>
