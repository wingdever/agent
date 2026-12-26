# Windows 桌面版（便携包）

Electron UI 可以直接打包成 Windows x64 的便携 zip。它不是 Win32 重写：
程序入口是 `Agent.exe`，界面和运行时与 `pnpm start` 相同。

## 获取 / 构建

GitHub Actions 的 **Windows desktop build** 每次运行都会上传 artifact
`Agent-windows-x64`（`Agent-0.1.0-win-x64.zip`）。

本地构建（PowerShell）：

```powershell
pnpm install --frozen-lockfile
pnpm run dist:win
```

产物：`dist\Agent-0.1.0-win-x64.zip`（约 175 MB），以及可直接运行的
`dist\win-unpacked\Agent.exe`。

## 使用

1. 把 zip 解压到**有写权限的目录**（例如 Downloads，不要放 Program Files）。
   这是便携目录，不是安装器。
2. 运行 `Agent.exe`。首次启动会从 `assets/user/providers.json` 生成
   `resources/app/user/providers.json`（DeepSeek 占位，`api_key` 为空），
   并生成 `agent/`、`agents/main/`、`data/store.db`。
3. 在 Settings 的 provider 页填入 API key，或者直接编辑
   `resources/app/user/providers.json` 的 `api_key` 后重启。
4. 所有本地状态都在解压目录的 `resources/app/` 下：`user/` 配置、`data/`
   数据库、`agents/` 配置。移动目录即可迁移；删除目录即清除全部数据。

zip 未签名，Windows SmartScreen 可能提示。

## Windows 存储

`pg-micro` 只发布了 Linux/macOS 的二进制，Windows 上 `createCore` 会报
`Cannot find native binding`。Windows 默认改用已有的 `better-sqlite3`，
适配器在 `core/storage/sqlite-engine.js`：

- 同一套仓库查询和 schema；`$N` 占位符转为 `?`，`now()` 转为 SQLite 的
  `strftime('%Y-%m-%d %H:%M:%f', 'now')`，`DEFAULT now()` 变为带括号的表达式；
- 关闭 foreign keys，与 pg-micro 不强制 FK 的行为一致；
- Linux/macOS 仍走 pg-micro；`AGENT_STORAGE=sqlite` 可强制使用 SQLite。

## 当前限制

这是 Windows 支持的第一版：core 启动、窗口、会话存储和打包已验证。
Windows 上全量测试仍会失败在依赖 POSIX 的用例（终端/PTY 等），不要把
`pnpm test` 的 Linux 基线直接当成 Windows 基线。安装器、自动更新、代码
签名和图标也尚未配置。
