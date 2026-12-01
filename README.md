# Trip Monitoring Client · 出行票价监控客户端

**简体中文** | [English](README.en.md)

[![Release](https://img.shields.io/github/v/release/AmazingZ-sys/trip-monitoring-client?include_prereleases&label=Release)](https://github.com/AmazingZ-sys/trip-monitoring-client/releases)
[![CI](https://github.com/AmazingZ-sys/trip-monitoring-client/actions/workflows/ci.yml/badge.svg)](https://github.com/AmazingZ-sys/trip-monitoring-client/actions/workflows/ci.yml)
[![Release Pipeline](https://github.com/AmazingZ-sys/trip-monitoring-client/actions/workflows/release.yml/badge.svg)](https://github.com/AmazingZ-sys/trip-monitoring-client/actions/workflows/release.yml)

面向**个人旅游与日常差旅出行**的跨平台票价监控系统（Monorepo）。同时支持 **Electron 桌面端（Windows / macOS / Linux 开箱即用）**、**Web 端（Vercel 一键部署 / PWA）**、**Docker 自托管后端**，并已为 **移动端安装包** 预留统一共享架构。

> **路由说明**：系统架构与 `ticket-monitoring` 采集桥接均面向**任意城市/航线出行比价**设计；当前开箱默认预置的演示/监控线路为 **昆明 (`KMG`) → 北京 (`PEK` / `PKX` · `BJP`)**，你可以基于现有数据源与 `ticket-scraper` 接口按需扩展任意国内/国际旅游目的地航线与铁路站点。

---

## 目录

- [核心特性](#核心特性)
- [项目架构](#项目架构)
- [Release 安装包下载与安装指南](#release-安装包下载与安装指南)
- [使用指南](#使用指南)
- [自托管与多端部署（Docker / Vercel）](#自托管与多端部署docker--vercel)
- [本地开发与测试](#本地开发与测试)
- [致谢与开源声明](#致谢与开源声明)

---

## 核心特性

- **机票含税比价 + 多渠道 OTA 采集**：
  - 支持 **API.SH**（Trip.com）、**SerpApi**（Google Flights）、**道友 API**（国航含税明细）等商业/聚合数据源；
  - 集成开源项目 [**dengmeiluan/ticket-monitoring**](https://github.com/dengmeiluan/ticket-monitoring) 采集桥接架构（携程 / 飞猪 / 同程 / 途牛等），默认将国内裸票价作为「参考裸价」独立展示（避免误导比价），也可在后台按需开启「估算含税（裸价 + 可配置机建/燃油费）」。
- **火车票（12306 + 聚合数据）实时查询**：
  - 默认直连 **铁路 12306 公开票价接口**，无需密钥、无需登录即可查询直达动车组（G/D/C 字头）余票与票价；
  - 自动遵循 **15 天预售期**（未开售时显示预计起售日期）、过滤当天已发车次、优先比价可购 **动卧**，无动卧时自动回退其他可购席别最低价；支持配置聚合数据作为异常兜底源。
- **桌面端内置引擎，零服务器负担**：
  - Electron 客户端支持 **本机独立模式（默认）**：内置嵌入式 Python 3.12 运行时与本地采集桥接，数据库与 Cookie 100% 保存在用户本机，不访问任何第三方或作者服务器；
  - 也支持一键切换为 **远程服务器模式**，连接自建 Docker 实现 24 小时云端定时盯盘；
  - **内置版本管理与 GitHub Releases 自动更新**：启动时或手动检查仓库最新正式版 / Beta 版，Windows / Linux AppImage 支持应用内一键下载并重启覆盖更新，macOS（Apple Silicon & Intel）支持匹配架构安装包下载与一键打开安装。
- **可选登录与自定义账号密码**：
  - 默认 `AUTH_ENABLED=false` 免登录直用；
  - 公网或 Vercel 部署时，可在环境变量或后台「安全与登录设置」动态开启登录保护并自定义账号密码（`scrypt` 随机盐哈希存储 + HMAC-SHA256 Bearer Token 跨端鉴权）。
- **定时调度与 5 渠道日报推送**：
  - 每日北京时间定时汇总查询（默认 `08:00`）、服务启动错时补跑、失败 `5 分钟 / 20 分钟` 自动重试并保留历史报价；
  - 支持 **飞书、Bark、通用 Webhook、钉钉（企业应用 / 群机器人）、Telegram** 按优先级顺序故障转移推送。

---

## 项目架构

### 系统拓扑

```mermaid
flowchart TB
    subgraph Clients["多端客户端（共享 packages/shared）"]
        DESK["Electron 桌面端<br/>Win / macOS / Linux"]
        WEB["Web SPA & PWA<br/>Vercel / 浏览器"]
        MOB["移动端二期<br/>Capacitor Android / iOS"]
    end

    subgraph Proxy["可选边缘代理层"]
        VP["Vercel Serverless Proxy<br/>(/api/* -> BACKEND_ORIGIN)"]
    end

    subgraph Runtime["运行载体：桌面本机内置子进程 或 Docker 容器"]
        SRV["apps/server<br/>Python 3.12 + Flask + Waitress + SQLite"]
        SCR["services/ticket-scraper<br/>ticket-monitoring 标准化桥接 (:8766)"]
    end

    subgraph Upstreams["外部票价与通知服务"]
        FLIGHT["机票 API (API.SH / SerpApi / 道友)"]
        OTA["OTA 网页/H5 (携程 / 飞猪 / 同程 / 途牛)"]
        RAIL["铁路 12306 公开接口 / 聚合数据"]
        PUSH["飞书 / Bark / Webhook / 钉钉 / Telegram"]
    end

    DESK -->|默认本地模式| SRV
    DESK -->|可选远程模式| SRV
    WEB -->|直连或代理| VP --> SRV
    MOB --> SRV

    SRV --> FLIGHT
    SRV --> RAIL
    SRV --> PUSH
    SRV <-->|"HTTP /api/flights & /api/watch-dates"| SCR
    SCR --> OTA
```

### Monorepo 目录结构

```text
trip-monitoring-client/
├── packages/shared/           # 跨端共享 TypeScript 类型定义、北京时间格式化与 REST Client
├── apps/web/                  # React 18 + TypeScript + Vite + Tailwind 前端（Vercel / PWA / Electron 渲染层）
├── apps/desktop/              # Electron 桌面壳（系统托盘、safeStorage 加密、本地 Python 子进程管理）
├── apps/mobile/               # 移动端接入指引（二期 Capacitor 打包 Android / iOS）
├── apps/server/               # Python 3.12 轻量后端（调度 Worker、SQLite WAL、可选鉴权、CORS、机票/铁路 Provider）
├── services/ticket-scraper/   # 基于 dengmeiluan/ticket-monitoring 的标准化 HTTP 采集桥接服务
├── docs/                      # 架构设计文档 (DESIGN.md) 与数据源/推送配置指南
└── docker-compose.yml         # Docker 编排（轻量主服务 + 可选 --profile scraper 爬虫容器）
```

---

## Release 安装包下载与安装指南

前往 **[GitHub Releases 页面](https://github.com/AmazingZ-sys/trip-monitoring-client/releases)** 下载对应平台的构建产物：

### 1. Windows（x64）

| 文件名 | 形态 | 说明 |
| :--- | :--- | :--- |
| `trip-monitoring-client-<version>-win-x64-setup.exe` | 安装向导（NSIS） | 推荐，支持自定义安装路径与桌面/开始菜单快捷方式 |
| `trip-monitoring-client-<version>-win-x64-portable.exe` | 单文件便携版 | 免安装，解压即用（数据存于系统用户目录 `AppData`） |

> **首次运行提示**：安装包暂未购买商业代码签名证书。若 Windows Defender SmartScreen 弹出「Windows 已保护你的电脑」，点击 **更多信息 → 仍要运行** 即可。

### 2. macOS（Apple Silicon `arm64` / Intel `x64`）

| 文件名 | 适用芯片 | 形态 | 说明 |
| :--- | :--- | :--- | :--- |
| `trip-monitoring-client-<version>-mac-arm64.dmg` | Apple Silicon（M1–M4） | 磁盘镜像 | 打开后将应用拖入 `Applications` 文件夹 |
| `trip-monitoring-client-<version>-mac-arm64.zip` | Apple Silicon（M1–M4） | 压缩包 | 解压后直接运行 `.app` |
| `trip-monitoring-client-<version>-mac-x64.dmg` | Intel（x86_64） | 磁盘镜像 | 打开后将应用拖入 `Applications` 文件夹 |
| `trip-monitoring-client-<version>-mac-x64.zip` | Intel（x86_64） | 压缩包 | 解压后直接运行 `.app` |

> **首次运行提示**：由于未进行 Apple 公证（Notarization），首次打开如提示「无法验证开发者」或「已损坏」，请在终端执行以下命令放行后即可正常打开：
> ```sh
> xattr -cr "/Applications/出行票价监控.app"
> ```

### 3. Linux（x64）

| 文件名 | 适用发行版 | 安装 / 运行方式 |
| :--- | :--- | :--- |
| `trip-monitoring-client-<version>-linux-x86_64.AppImage` | 通用全发行版 | `chmod +x trip-monitoring-client-*.AppImage && ./trip-monitoring-client-*.AppImage` |
| `trip-monitoring-client-<version>-linux-amd64.deb` | Ubuntu / Debian | `sudo apt install ./trip-monitoring-client-*-linux-amd64.deb` |

### 4. Docker 多架构镜像（`linux/amd64` + `linux/arm64`）

每次发布 Release 会自动推送多架构镜像到 GitHub Container Registry（GHCR）：

```sh
# 主后端（含 12306 火车票、商业机票 API、定时日报与 Web API）
docker pull ghcr.io/amazingz-sys/trip-monitoring-server:latest
# 测试版请使用具体版本 tag 或 beta，例如：
docker pull ghcr.io/amazingz-sys/trip-monitoring-server:0.1.0-beta.4

# 可选：ticket-monitoring OTA 采集桥接 Sidecar
docker pull ghcr.io/amazingz-sys/trip-monitoring-scraper:0.1.0-beta.4
```

### 5. Vercel Web 部署包

Release 中附带 `trip-monitoring-web-vercel-<version>.tar.gz`（包含编译后的 `dist/`、`vercel.json` 与 Serverless 代理 `api/`），也可直接在 Vercel 导入 GitHub 仓库部署。

---

## 使用指南

### 第一步：选择运行方式
- **桌面端用户（最简单）**：打开客户端后默认处于 **「本机独立模式」**，应用会自动在后台启动内置 Python 引擎（免登录直接进入，数据与配置全部存在本地）。如果你在云服务器或 NAS 部署了 Docker 后端，可在顶部点 **「本机引擎」→「远程服务器模式」** 填入服务器地址切换。
- **Web / Vercel 用户**：打开网页后可直接连接预设后端，或点右上角 **「连接」** 输入你的后端地址。

### 第二步：添加出行日期
- 在右侧 **「添加监控日期」** 选择单个出发日期，或展开 **「批量添加日期」** 粘贴多个 `YYYY-MM-DD` 日期（支持空格、换行或逗号分隔），最多支持同时监控 **60 个未过期日期**。

### 第三步：配置数据源（火车票开箱即用，机票按需选配）
点击 **「数据源设置」**：
- **火车票（默认已开启）**：默认直连 12306 公开接口，无需任何配置即可点击 **「立即查询」** 获取直达高铁/动卧余票及最低价；如需异常兜底，可填入 **聚合数据** API Key。
- **机票（任选一种或多种）**：
  1. **API 源**：填入 API.SH、SerpApi 或道友 API 密钥即可获得官方/聚合含税总价；
  2. **OTA 采集源（`ticket-monitoring`）**：填写本地或 Sidecar 采集服务地址（桌面端本地模式已自动接入本地桥接端口）。默认将国内裸票价作为 **参考裸价** 展示；若你希望裸价直接参与总价排序，可勾选 **「开启估算含税」** 并设置当前机建/燃油标准（如 `50 + 20` 元）。

### 第四步：配置推送通知（可选）
- 点击推送记录卡片右上角 **「推送设置」**，支持 **飞书、Bark、通用 Webhook、钉钉、Telegram**。
- 可通过 **上移 / 下移** 调整推送优先级顺序，点击 **「测试已保存配置」** 即可验证通知是否送达。详细配置步骤见 [docs/PROVIDER_NOTIFY.md](docs/PROVIDER_NOTIFY.md)。

### 第五步：开启可选登录保护（推荐公网部署时开启）
- 点击顶部 **「安全（免登）」** 打开 **「安全与登录设置」**：
  - 勾选 **「启用账号密码登录」**，填写自定义 **账号** 与 **密码（至少 6 位）** 并保存；
  - 之后所有端访问该后端都需要通过自定义账号密码获取 Bearer Token 登录，修改密码或勾选「使其他设备令牌失效」可立即踢出旧设备。

---

## 自托管与多端部署（Docker / Vercel）

### Docker Compose 一键部署

```sh
cp .env.example .env
# 1. 轻量模式（仅主后端，含 12306 与机票 API，容器根文件系统只读）
docker compose up -d --build

# 2. 完整采集模式（额外启动 ticket-scraper Sidecar 容器）
docker compose --profile scraper up -d --build
```

常用 `.env` 配置项：
- `AUTH_ENABLED=false` / `AUTH_USERNAME=admin` / `AUTH_PASSWORD=`：可选登录开关与初始账号密码；
- `CHECK_AT=08:00`：每天自动查询并推送日报的北京时间；
- `CORS_ORIGINS=https://your-app.vercel.app`：放行远程前端跨域请求；
- `TICKET_MONITOR_URL=http://ticket-scraper:8766`：连接 Sidecar 采集服务。

### Vercel 部署与自动发布

1. 在 Vercel 导入仓库，将 **Root Directory** 设为 `apps/web`。
2. 选择后端连接方式：
   - **代理模式（推荐，无需后端域名和 HTTPS 证书）**：在 Vercel 项目 `Settings → Environment Variables` 添加 `BACKEND_ORIGIN=http://你的服务器IP:8787`，前端同源请求 `/api/*` 自动代理转发；
   - **直连模式**：在 GitHub Actions Variables 添加 `VITE_API_BASE_URL=https://api.你的域名.com`，并在后端 `.env` 配置 `CORS_ORIGINS`。
3. **自动触发发布**：仓库 [.github/workflows/release.yml](.github/workflows/release.yml) 会在推送 `v*` 标签或发布 GitHub Release 时自动构建 Docker GHCR 镜像、三平台 Electron 安装包与 Vercel 产物。若在仓库 Secrets 中配置了 `VERCEL_TOKEN`、`VERCEL_ORG_ID`、`VERCEL_PROJECT_ID`，Release 时还会自动触发 Vercel 部署。

---

## 本地开发与测试

```sh
# 1. 安装前端与桌面端依赖
pnpm install

# 2. 运行 Python 后端与爬虫桥接测试（需要 Python 3.12）
python3.12 -m venv .venv
.venv/bin/pip install -r apps/server/requirements.txt
pnpm test:server
PYTHONPATH=services/ticket-scraper .venv/bin/python -m unittest discover -s services/ticket-scraper -v

# 3. 启动 Web 开发与联调
pnpm build:shared
pnpm dev:web

# 4. 启动 Electron 桌面端开发（新终端）
VITE_DEV_SERVER_URL=http://localhost:5173 pnpm --filter @farewatch/desktop dev
```

更多参考文档：
- [系统架构与实现设计文档](docs/DESIGN.md)
- [机票数据源接入说明](docs/PROVIDER_FLIGHT.md)
- [火车票数据源接入说明](docs/PROVIDER_RAIL.md)
- [推送渠道配置说明](docs/PROVIDER_NOTIFY.md)
- [移动端接入说明（Capacitor 二期路线）](apps/mobile/README.md)

---

## 致谢与开源声明

- **感谢 [dengmeiluan/ticket-monitoring](https://github.com/dengmeiluan/ticket-monitoring) 开发者 @dengmeiluan**：本项目的 OTA 多渠道机票采集桥接架构、多口径价格区分（含税总价与国内裸价分离）及桌面端本地采集思路致敬并集成自 `ticket-monitoring`（采用 **Apache License 2.0** 协议，详见 [services/ticket-scraper/THIRD_PARTY_NOTICES.md](services/ticket-scraper/THIRD_PARTY_NOTICES.md)）。
- **感谢原 `jingkun-fare-watch`（京昆票价监控）开发者与贡献者**：本项目由原京昆票价监控服务端重构演进而来，继承并扩展了其简洁可靠的 12306 动车动卧查询、机票含税核验、SQLite 调度队列及 5 渠道推送核心。
- **合规与免责声明**：本项目仅限个人旅游出行比价与技术学习研究使用，请遵守各航空公司、OTA 平台及铁路 12306 的服务条款并合理控制查询频率；实际票价、税费与余票状态请以下单支付页面为准。
