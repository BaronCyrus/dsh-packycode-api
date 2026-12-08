# Gemini 在 DSH「完全访问」下何时能直接执行 Windows PowerShell

截至 2026-12-08，插件 **1.6.8** 已在 Windows 11 25H2 ARM64 上用官方 Antigravity CLI **1.5.26** 验证了工作区内免询问的 PowerShell。相同插件、相同 CLI 在两台 Windows Server 上运行相同命令时都向 DSH 请求审批。用户看到的差别出现在终端沙箱和会话审批这一层。1.5.26 是核查时 Google 已发布的最新 CLI。[Windows 验证记录](https://github.com/BaronCyrus/dsh-packycode-api/actions/runs/48016846564) · [Google CLI 1.5.26](https://github.com/google-antigravity/antigravity-cli/releases/tag/1.5.26)

## 三个 Windows 宿主的实际结果

验证使用官方 CLI、插件实际启动参数和 DSH 审批服务。回环模型服务只发出约定的工具调用。每次在临时工作区生成随机标记，再检查工具结果是否真的带回标记。人工审批和自动审查器的答复由测试给定。该测试衡量命令执行与审批，不衡量真实 Gemini 选择工具或真实审查器判断风险的能力。[测试脚本](https://github.com/BaronCyrus/dsh-packycode-api/blob/864dc76f35cf1b879ce33cd031f97fc492b3afb4/scripts/gemini-windows-check.mjs#L74) · [CLI 版本和校验值](https://github.com/BaronCyrus/dsh-packycode-api/blob/864dc76f35cf1b879ce33cd031f97fc492b3afb4/.github/workflows/gemini-windows.yml#L45)

| Windows 宿主 | 「完全访问」下的三种 PowerShell 列目录 | 同一预设下的原生文件读取 |
| --- | --- | --- |
| Windows 11 Enterprise 25H2 ARM64，26200.9974 | 三次均取得标记，各 0 次审批 | 取得标记，0 次审批。[作业日志](https://github.com/BaronCyrus/dsh-packycode-api/actions/runs/48016846564/job/147307862879) |
| Windows Server 2022 x64，20348.5870 | 每个命令各请求 1 次，DSH 拒绝，均未取得标记 | 取得标记，0 次审批。[作业日志](https://github.com/BaronCyrus/dsh-packycode-api/actions/runs/48016846564/job/147307862558) |
| Windows Server 2025 24H2 x64，26100.33828 | 每个命令各请求 1 次，DSH 拒绝，均未取得标记 | 取得标记，0 次审批。[作业日志](https://github.com/BaronCyrus/dsh-packycode-api/actions/runs/48016846564/job/147307863056) |

三种命令分别使用 `Get-ChildItem -Name`、相对路径的递归管道、绝对路径的递归管道。换写路径或删掉管道没有改变这两个 Server 样本的结果。在这两台宿主上，切换到「工作区写入」并允许一次，或在 DSH「自动审查」预设下由测试审查器批准，都实际取得了标记。此次矩阵没有 Windows 11 桌面版 x64 样本，无法把差异单独归因于 CPU 架构。[命令定义](https://github.com/BaronCyrus/dsh-packycode-api/blob/864dc76f35cf1b879ce33cd031f97fc492b3afb4/scripts/gemini-windows-check.mjs#L29) · [Server 2022 结果](https://github.com/BaronCyrus/dsh-packycode-api/actions/runs/48016846564/job/147307862558) · [Server 2025 结果](https://github.com/BaronCyrus/dsh-packycode-api/actions/runs/48016846564/job/147307863056)

## Google 的宿主条件与 DSH 的审批

Google 的 Windows 终端沙箱在进程安全环境（PSE）中用 AppContainer 隔离命令，要求 **Windows 11 24H2 或更新版本，且装有 2026 年 8 月或更新的系统更新**。可用 `winver` 核对桌面系统的版本和构建号。微软的 8 月 11 日更新在 24H2 上为 26100.9168，在 25H2 上为 26200.9168。Google 单列了 Windows 11 桌面版，Server 2025 的 `24H2` 名称或同系列构建号不足以确认支持。对于符合版本条件的其他机器，实际执行一次工作区命令仍是判断本机行为的依据。[Google CLI 终端沙箱](https://antigravity.google/docs/sandbox/?tab=cli) · [微软 KB5121003](https://support.microsoft.com/en-us/servicing/os/windows-11/2026/08/kb5121003-windows-11-24h2-25h2-security-update)

Google 说明，终端沙箱不可用时，`--sandbox` 无效，`proceed-in-sandbox` 回到 `request-review`，同时隐藏原生 `auto` 模式。Google 的 1.4.1 发布说明记载了旧 Windows 的这一回退，1.4.4 为具备条件的个人账号增加了 Windows Auto。Windows 10 替代隔离方案仍列在上游待办。即使有沙箱，访问隔离区外的服务等操作也可能需要审批。[沙箱不可用时的行为](https://antigravity.google/docs/sandbox/#if-the-sandbox-isnt-available) · [Google 1.4.1](https://github.com/google-antigravity/antigravity-cli/releases/tag/1.4.1) · [Google 1.4.4](https://github.com/google-antigravity/antigravity-cli/releases/tag/1.4.4) · [上游问题 #2110](https://github.com/google-antigravity/antigravity-cli/issues/2110)

插件在有效会话满足 `danger-full-access`、`approval=never` 且未进入计划流程时，为普通工具会话提供独立配置目录、`--sandbox`、`proceed-in-sandbox` 和 `accept-edits`，并设置 `allowNonWorkspaceAccess: false`。CLI 判断操作能在沙箱内执行时，DSH 没有待答复的审批。CLI 发出 `session/request_permission` 时，插件把它交给当前会话的 DSH 审批策略，只有单次批准才返回 `allow_once`。在 `never` 下，请求被拒绝。修改桌面上个人 `agy` 的设置不会改变插件生成的配置。[仓库权限约定](https://github.com/BaronCyrus/dsh-packycode-api/blob/864dc76f35cf1b879ce33cd031f97fc492b3afb4/AGENTS.md#L21) · [DSH 预设与审批](https://github.com/BaronCyrus/dsh-packycode-api/blob/864dc76f35cf1b879ce33cd031f97fc492b3afb4/src/antigravity-transport.js#L22) · [CLI 配置和启动](https://github.com/BaronCyrus/dsh-packycode-api/blob/864dc76f35cf1b879ce33cd031f97fc492b3afb4/src/antigravity-acp.js#L83) · [ACP 单次答复](https://github.com/BaronCyrus/dsh-packycode-api/blob/864dc76f35cf1b879ce33cd031f97fc492b3afb4/src/antigravity-acp.js#L18)

## 其他客户端怎样处理完全自动执行

| 选择 | 执行权限及适用范围 |
| --- | --- |
| Google 原生 `auto` | 需要可用的终端沙箱及支持的账号。CLI 自行评估申请在沙箱外执行的命令，可以自动允许安全、可逆的操作，更高风险的操作仍可要求确认。1.5.25 增加了 ACP 自动审查信息，供客户端区分自动允许与转交审批。DSH「自动审查」使用 DSH 自己的审查器。[Google 沙箱说明](https://antigravity.google/docs/sandbox/#cli-configuration) · [Google 1.5.25](https://github.com/google-antigravity/antigravity-cli/releases/tag/1.5.25) · [DSH 自动审查](https://github.com/BaronCyrus/dsh-packycode-api/blob/864dc76f35cf1b879ce33cd031f97fc492b3afb4/README.md#L207) |
| Google 原生 Turbo、`always-proceed` 和跳过审批参数 | App 的 Turbo 关闭终端沙箱，允许完整文件系统、网络工具及 MCP。CLI 的 `always-proceed` 按文档默认允许命令、网页和 MCP，显式 Ask/Deny 规则仍适用。CLI 另有 `allowNonWorkspaceAccess` 控制工作区外文件。Google 的 ACP 参数 `--dangerously-skip-permissions` 会自动批准工具请求，文档建议只在有外部隔离或可丢弃的环境使用。这些选项都会改变 DSH 可审查的范围。[Google 权限预设](https://antigravity.google/docs/permissions/#permission-presets) · [CLI 设置](https://antigravity.google/docs/cli/reference/#configuration-keys-settingsjson) · [官方 ACP 参数](https://antigravity.google/docs/ide/extensions/acp/#permissions) |
| Cherry Studio、LobeHub | Cherry Studio 将独立的 `bypassPermissions` 选择映射到官方 ACP 跳过审批参数，普通启动使用 `agy acp`。LobeHub 的 Antigravity 适配在启动时固定加入这个参数。这两项源码解释了其他客户端怎样获得免询问体验，均未验证旧 Windows 上的命令隔离。[Cherry Studio 固定版本](https://github.com/CherryHQ/cherry-studio/blob/78761cd2f8b64a84dd6f43199d331cfc3b3ca82e/packages/agent-runtime-antigravity-acp/src/cli.ts#L4-L26) · [LobeHub 固定版本](https://github.com/lobehub/lobehub/blob/e71a058a7677e863ce2e102c43425751d0b561fb/packages/heterogeneous-agents/src/adapters/antigravity/launch.ts#L45-L55) |
| Microsoft Intelligent Terminal | 通过另一份独立分发的 Google ACP 服务端接入 Windows 与 WSL。它只在服务端公布 `mode=yolo` 和可恢复的 `default` 时启用该选项。DSH 使用随 CLI 提供的 `agy acp`。客户端只能依赖当前服务端实际公布的模式。[微软权限适配源码](https://github.com/microsoft/intelligent-terminal/blob/dc4ee6593a22627afebc8532d2d2c017d3a9849a/tools/wta/src/protocol/acp/native_yolo/providers/antigravity.rs#L7-L40) · [微软集成文档](https://github.com/microsoft/intelligent-terminal/blob/dc4ee6593a22627afebc8532d2d2c017d3a9849a/doc/installing-dependencies.md#google-antigravity-acp-windows-and-wsl) |

ACP 协议允许客户端按用户设置自动回答权限请求。协议也定义了可选的客户端终端能力，供代理主动请求 `terminal/create` 等方法。声明 `terminal: true` 本身不会接管代理的内置命令，也不会提供操作系统隔离。DSH 当前声明 `clientCapabilities: {}`，工具由官方 CLI 执行。[ACP 权限协议](https://agentclientprotocol.com/protocol/v1/tool-calls#requesting-permission) · [ACP 终端协议](https://agentclientprotocol.com/protocol/v1/terminals) · [DSH 握手](https://github.com/BaronCyrus/dsh-packycode-api/blob/864dc76f35cf1b879ce33cd031f97fc492b3afb4/src/antigravity-acp.js#L134)

本次另在 macOS ARM64、CLI 1.5.25 的独立临时目录与回环模型服务上做了对照。客户端声明终端能力后，按插件沙箱设置运行目录列表得到标记，收到 0 次权限请求和 0 次 `terminal/*` 调用。关闭沙箱并指定 `default` 与 `proceed-in-sandbox` 时，该操作请求了一次权限，拒绝后没有标记。关闭沙箱使用 `always-proceed` 时，目录列表直接取得标记。该测试会话公布了 `default`、`accept-edits`、`plan` 三种模式。在这次有限的本机测试中，额外配置的逐条否决也没有得到预期验证。拟保留的限制应在目标 Windows 宿主及 CLI 版本上逐项验收，以拒绝后确实没有命令副作用为准。[Google 的配置字段定义](https://antigravity.google/docs/cli/reference/#configuration-keys-settingsjson)

## 已发布的 1.6.8 可选的做法

- **要在本机免询问执行普通 PowerShell**，桌面版 Windows 可以升级到受支持的 Windows 11 并安装所需累积更新，再于同一宿主的 DSH 中使用「完全访问」，以临时工作区的简单目录列表核验。如果当前任务只需读取已知文本文件，两个 Server 样本的原生 `read_file` 均无需审批，表格查找也可利用已有的工作区索引。[Windows 11 作业](https://github.com/BaronCyrus/dsh-packycode-api/actions/runs/48016846564/job/147307862879) · [DSH 表格查找](https://github.com/BaronCyrus/dsh-packycode-api/blob/864dc76f35cf1b879ce33cd031f97fc492b3afb4/README.md#L263)
- **要在当前 Server 上跑 PowerShell**，可在当前会话使用「工作区写入」并单次确认，或选择「自动审查」让 DSH 逐项判断。两种路径都保留拒绝能力。终端沙箱缺失时，获准的命令可能以当前 Windows 用户权限执行。[DSH 使用说明](https://github.com/BaronCyrus/dsh-packycode-api/blob/864dc76f35cf1b879ce33cd031f97fc492b3afb4/README.md#L205) · [会话切换入口](https://github.com/BaronCyrus/dsh-packycode-api/blob/864dc76f35cf1b879ce33cd031f97fc492b3afb4/README.md#L265)
- **若接受 Linux 工具链**，WSL2 提供真实 Linux 内核，可考虑让宿主、Linux 版 `agy` 和工作区都在同一发行版内运行，并验证该环境允许 Google 采用的非特权用户命名空间。微软的 WSL 集成有单独的 Linux 二进制和工作目录处理。这次未对 DSH 在 WSL2 中的完整流程或 Windows 版 DSH 跨入 WSL 的启动方式做端到端验证，原生 Windows PowerShell 任务仍应在 Windows 宿主单独验收。[微软 WSL2 说明](https://learn.microsoft.com/en-us/windows/wsl/compare-versions) · [微软 Antigravity 集成](https://github.com/microsoft/intelligent-terminal/pull/995) · [Google 沙箱条件](https://antigravity.google/docs/sandbox/#if-the-sandbox-isnt-available)

## 后续实现采用现有「完全权限」预设

用户选择「完全权限」即为当前会话授权。插件在前台 Gemini 会话核实有效预设和 `never` 审批策略后，使用 Google 官方的 `--dangerously-skip-permissions` 启动 CLI。切换到需要审批的预设或进入计划模式时，插件终止带有旧授权的进程。标题和自动审查各自使用独立进程。插件请求原生终端沙箱。当系统无法提供隔离时，命令可使用当前操作系统账号的文件和网络权限。以上 Windows 对照数据属于 1.6.8，新参数的 Windows 验收要求列目录和读取实际取得测试标记，且审批次数为零。[Google ACP 参数](https://antigravity.google/docs/ide/extensions/acp/#permissions) · [CLI 启动代码](../../src/antigravity-acp.js) · [Windows 验收脚本](../../scripts/gemini-windows-check.mjs)

在 macOS ARM64 的临时目录中，用官方 CLI 1.5.25 和回环模型服务对照验证了这个参数。两组均在测试副本中关闭终端沙箱，执行相同的目录列表命令。对照组发出 1 次审批请求，拒绝后未读到文件名。启用参数的组发出 0 次审批请求，并在工具结果中返回了随机生成的文件名。
