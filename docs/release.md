# 自动构建与发布

每次 push 都会运行单元测试，并通过 `npm run package:plugin` 生成 `.tgz`。安装包可在 GitHub Actions 对应运行的 Artifacts 中下载。

推送与 `package.json` 版本匹配的 `v` 开头标签（例如 `v0.1.0`）时，工作流会将同一个安装包发布到 GitHub Release 和 npm。预发行版本会标记为 GitHub prerelease，并发布到 npm 的 `next`。版本号由维护者手动更新，`package-lock.json` 需同步。

发版时将本版中文更新说明写入 `.github/releases/v<版本>.md`，随版本号一并提交。GitHub Release 正文取自标签对应提交中的这份文件。文件缺失或仅含空白时，标签构建失败，GitHub Release 和 npm 均不发布。

发版前核对 [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/) 授权。仓库填 `DshWorkspace/dsh-workspace-pulse`，工作流文件名填 `build.yml`，允许直接发布。新绑定须在两天内完成首次发布。
