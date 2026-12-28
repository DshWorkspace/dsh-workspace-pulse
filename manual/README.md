# 安装指南

## 安装

适用于 DeepSeek Harness Web `0.3.x` 和 `0.4.x`。将下方路径替换为 `.tgz` 安装包的实际路径。

```sh
dsh plugin --profile web add /绝对路径/dsh-workspace-pulse-0.1.3.tgz
```

打开 DSH Web，折叠 Workspace 即可查看计数。要停用插件，从侧栏「插件」进入 `dsh-workspace-pulse`，关闭插件。

如需分组计数，在同一 profile 启用支持联动的 `dsh-ws-manager`，选择「按分组」。「最近项目」汇总入选工作区的全部会话，「最近会话」只统计该列表中的会话。原行和副本各自显示计数，同一父组内按会话去重。

## 从源码打包

使用 Node.js 22 或更新版本，在仓库根目录运行以下命令。

```sh
npm ci
npm run package:plugin
```

生成的安装包位于 `artifacts/`。
