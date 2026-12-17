# avtryon

avtryon 是一款面向 Windows 11 桌面端的实时 AI 虚拟换装软件：本地采集摄像头画面，经云端实时换装模型处理后，通过 Windows Media Foundation 虚拟摄像头（`avtryon Camera`）输出给微信视频、腾讯会议、OBS、抖音直播伴侣等支持摄像头输入的应用。

## 目录结构

| 目录 | 说明 |
| --- | --- |
| `apps/ui` | 前端界面（Vue 3 + Vite + TypeScript），负责摄像头采集、画面合成、实时换装交互与美颜/方向设置 |
| `apps/host` | Windows 桌面宿主（.NET 10 WinForms + WebView2），承载前端页面并通过共享帧环把画面写入虚拟摄像头；配套单元测试位于 `apps/host.tests` |
| `native/vcam` | C++20 Media Foundation 虚拟摄像头 DLL（`avtryon_vcam.dll`）与命令行工具（`vcamctl.exe`、`ring_probe.exe`、`ring_feeder.exe`）及帧环单元测试 |
| `services/api` | Node.js + Fastify 后端服务，提供邀请码登录、票据签发、用量账本、服装/人物素材与上游接口中转 |
| `scripts` | 仓库门禁检查（`check-lint.py`、`lint/`）、开发辅助脚本（`dev/`）与端到端验证及虚拟摄像头注册脚本（`verify/`） |

## 环境要求

- **操作系统**：Windows 11 x64（Media Foundation 虚拟摄像头依赖 Windows 11，不支持 Windows 10）
- **运行时与前端**：Node.js 22（`>= 22.18`，用于直接运行服务端 TypeScript 与内置测试）、pnpm 10、Microsoft Edge WebView2 Runtime
- **桌面宿主**：.NET 10 SDK
- **原生虚拟摄像头**：CMake 3.28+、Visual Studio 2022（含「使用 C++ 的桌面开发」工作负载与 Windows 11 SDK 10.0.22000 或更新版本）
- **仓库门禁与脚本**：Python 3.10+（CI 使用 Python 3.12）

> 仓库内代码、脚本与构建输出路径需为纯 ASCII。若克隆在包含中文的父目录下，运行 `build.ps1` 时会自动创建一个 ASCII 目录联接（默认 `D:\dev\avtryon`，可通过环境变量 `AVTRYON_ASCII_ROOT` 覆盖）再执行编译。

## 服务端环境变量（`services/api/.env`）

在 `services/api` 目录下将 `.env.example` 复制为 `.env` 后按需填写（`.env` 已被 `.gitignore` 忽略，请勿提交真实密钥或邀请码）：

| 变量名 | 含义 |
| --- | --- |
| `HOST` | 服务监听的主机地址（可选） |
| `PORT` | 服务监听的端口号，正整数（可选） |
| `DB_PATH` | SQLite 数据库文件路径，用于存储账号、会话与用量账本（可选） |
| `TICKET_SECRET` | 票据签发与校验密钥，至少 32 个字符（必填；更换后已签发票据会失效） |
| `XMAX_API_KEY` | 上游 Xmax 接口的永久 API Key（启用实时换装时必填） |
| `XMAX_API_BASE` | 上游 Xmax API 根地址（启用实时换装时必填） |
| `XMAX_KEY_EXPIRE_SECONDS` | 单次临时密钥的有效期上限，单位为秒，正整数且受内置上限约束（可选） |
| `XMAX_KEY_POINTS_LIMIT` | 单次临时密钥的点数上限，正整数且受内置上限约束（可选） |
| `XMAX_MODEL` | 调用上游实时换装时使用的模型标识（可选） |
| `TRUST_PROXY` | 服务端放在反向代理后面时填代理的地址（同一台机器上的 nginx 填 `127.0.0.1`），限流才会按真实客户端计数（可选） |
| `ALLOWED_ORIGINS` | 允许访问接口的前端 Origin 列表，多项以英文逗号分隔 |
| `GARMENTS` | 允许试穿的服装参考图列表，多项以英文逗号分隔，每项格式为「名称\|HTTPS图片地址」（可选） |

## 本地运行步骤

### 1. 安装依赖并启动后端服务

```powershell
cd services/api
pnpm install
Copy-Item .env.example .env
# 编辑 services/api/.env 填入所需配置后启动：
pnpm dev
```

### 2. 创建账号并生成邀请码

在 `services/api` 目录下运行管理脚本（邀请码仅打印一次，请妥善保存）：

```powershell
cd services/api
node --env-file=.env src/admin.ts add <账号名称> <可用小时数>
```

后续如需给已有账号充值时长：

```powershell
node --env-file=.env src/admin.ts topup <账号ID> <增加小时数>
```

### 3. 构建前端、宿主与虚拟摄像头

在仓库根目录执行构建脚本（按顺序完成 UI 依赖安装与构建、宿主编译与测试、虚拟摄像头编译与测试、API 类型检查与测试，产物输出至 `out/`）：

```powershell
powershell -File build.ps1
```

如需指向非本地后端地址，可在构建前设置环境变量 `AVTRYON_API_BASE`。

### 4. 注册虚拟摄像头（需管理员权限，仅首次运行）

首次在新机器上使用，或虚拟摄像头 CLSID 发生变更时，需要以**管理员权限**执行一次注册脚本 `scripts/verify/vcam-install.ps1`。该脚本会把 `out/vcam/Release/avtryon_vcam.dll` 复制到 `%ProgramData%\avtryon\vcam`，授予当前用户目录写权限，并调用 `regsvr32` 写入 `HKLM`（系统 Frame Server 仅从该位置加载虚拟摄像头源）。

> 以下命令中的 `<repo>` 必须替换为本机仓库的绝对路径（提权后的 PowerShell 默认工作目录为 `System32`）：

```powershell
Start-Process powershell -Verb RunAs -Wait -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File <repo>\scripts\verify\vcam-install.ps1 -Dll <repo>\out\vcam\Release\avtryon_vcam.dll -User $env:USERDOMAIN\$env:USERNAME -Log <repo>\.kh\tmp\vcam-install.log"
```

DLL 注册完成后，在**普通权限**终端执行一次 `vcamctl.exe install` 创建系统虚拟摄像头 `avtryon Camera`：

```powershell
out\vcam\Release\vcamctl.exe install
```

可用 `out\vcam\Release\vcamctl.exe status` 确认 `avtryon Camera` 已就绪，或用 `out\vcam\Release\vcamctl.exe remove` 移除。

### 5. 启动桌面端

直接运行构建出的可执行文件，或在构建后附带 `-Run` 参数启动：

```powershell
.\out\host\avtryon.exe
# 或：
powershell -File build.ps1 -Run
```

> 可执行文件未进行代码签名，首次打开时若 Windows SmartScreen 提示「未知发布者」，选择「更多信息 -> 仍要运行」即可。打开后输入第 2 步生成的邀请码登录。

## 打包与发版

仓库通过 GitHub Actions 自动构建并发布版本：

- **持续集成（`.github/workflows/ci.yml`）**：每次 `push` 和 `pull_request` 自动运行门禁检查（`python scripts/check-lint.py --ci`）、UI 类型检查 / 单元测试 / 构建、API 类型检查 / 单元测试，以及 Windows 完整构建与测试，并上传 `out/host` 产物。
- **发布版本（`.github/workflows/release.yml`）**：推送 `v*` 格式的标签时触发，在 `windows-latest` 上运行 `build.ps1` 与 `scripts/release/package.ps1`，生成自包含压缩包 `avtryon-<tag>-win-x64.zip`（含 `app/`、`vcam/`、`vcam-install.ps1`、`register-camera.cmd`、`unregister-camera.cmd`）并发布到 GitHub Releases。

发版前或本地测试打包，可在仓库根目录执行：

```powershell
python scripts/check-lint.py --ci
powershell -File build.ps1
powershell -File scripts/release/package.ps1 -Tag v0.1.0
```

确认无误后在目标提交上打标签并推送即可触发发版：

```powershell
git tag v0.1.0
git push origin v0.1.0
```
