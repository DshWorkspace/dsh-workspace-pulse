# <img src="assets/workspace-pulse-icon.svg" width="30" height="30" alt=""> DSH Workspace Pulse

折叠 DeepSeek Harness Web 侧栏中的 Workspace 后，名称旁会显示两项计数。左边绿色数字统计带原生绿点的未读会话，右边蓝色数字统计运行中的会话。两项计数归零时各自隐藏。鼠标悬停在工作区行时，计数暂时隐藏，移开后恢复。工作区树视图中的父 Workspace 会汇总所有子 Workspace 的计数。

在支持来源筛选联动的 Codex on DSH 聚合页，两个数字只统计已勾选来源的会话。

搭配支持分组计数的 `dsh-ws-manager` 时，折叠普通分组、「最近项目」或「最近会话」也能看到计数。父组汇总所有层级，同一会话通过副本或智能组重复出现时只计一次。

支持 DeepSeek Harness Web `0.3.x` 和 `0.4.x`，已在 `0.3.0-rc.2` 和 `0.4.0-rc.1` 验证。多目录工作区按原生侧栏的会话归属计数，共用主目录的工作区各自显示。

[安装指南](manual/README.md)
