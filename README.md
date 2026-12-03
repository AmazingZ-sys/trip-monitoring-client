# Trip Monitoring Client · 出行票价监控客户端

**简体中文** | [English](README.en.md)

[![Release](https://img.shields.io/github/v/release/AmazingZ-sys/trip-monitoring-client?include_prereleases&label=Release)](https://github.com/AmazingZ-sys/trip-monitoring-client/releases)
[![CI](https://github.com/AmazingZ-sys/trip-monitoring-client/actions/workflows/ci.yml/badge.svg)](https://github.com/AmazingZ-sys/trip-monitoring-client/actions/workflows/ci.yml)
[![Release Pipeline](https://github.com/AmazingZ-sys/trip-monitoring-client/actions/workflows/release.yml/badge.svg)](https://github.com/AmazingZ-sys/trip-monitoring-client/actions/workflows/release.yml)

按出发日期对比**单程机票和 12306 动车票价**，并定时查看日报。可在 Windows、macOS、Linux 上使用内置引擎的桌面端，也可通过 Web 端连接自托管 Docker 后端。[打开在线 Web 端](https://trip.amazingzsys.site/)

在线页面提示「无法连接后端服务」时，可点击 **配置服务器地址**，填入自托管后端的 API 地址。

---

## 目录

- [快速示例](#快速示例)
- [核心特性](#核心特性)
- [项目架构](#项目架构)
- [Release 安装包下载与安装指南](#release-安装包下载与安装指南)
- [使用指南](#使用指南)
- [自托管与多端部署（Docker / Vercel）](#自托管与多端部署docker--vercel)
- [本地开发与测试](#本地开发与测试)
- [致谢与开源声明](#致谢与开源声明)

---

## 快速示例

以默认的 **昆明 → 北京** 为例，在 Web 或桌面端比较接下来一周的票价。

1. 看板顶部显示当前航线。要换城市，点 **切换航线**，选择热门航线或搜索城市后保存。
2. 在 **添加监控日期** 中点 **未来 7 天**，再点 **添加所选 7 个日期**。只考虑周末时可以用 **本周末** 快捷项。
3. 点 **立即查询**，在每张日期卡上对比 **机票订单总价** 和 **动车票价（12306）**。报价均为单人单程人民币。多平台机票列表会标明「含税」「估算含税」或「裸价」。12306 尚未开售时，卡片会显示预计起售日期。
4. 点 **每日推送** 设置自动查询时间。日报可在 **推送记录** 展开查看，也可按需发送到配置好的通知渠道。

![Web 看板显示昆明到北京的机票订单总价、12306 动卧报价和已监控的出发日期](docs/screenshots/web-dashboard.png)

*线上 Web 前端连接本地演示后端后在 Chrome 中截取，图中价格为演示数据。*

---

## 核心特性

- **自定义航线和批量日期**。支持按城市名或机场三字码搜索、互换出发地和目的地，以及自定义机场和 12306 站点码。可单选、区间选择或多选出发日期，每个后端最多同时监控 60 个未过期日期。
- **机票含税比价 + 多渠道 OTA 采集**：
  - 支持 **API.SH**（Trip.com）、**SerpApi**（Google Flights）、**道友 API**（国航含税明细）等商业/聚合数据源；
  - 集成开源项目 [**dengmeiluan/ticket-monitoring**](https://github.com/dengmeiluan/ticket-monitoring) 采集桥接架构（携程 / 飞猪 / 同程 / 途牛等），默认将国内裸票价作为「参考裸价」独立展示（避免误导比价），也可在后台按需开启「估算含税（裸价 + 可配置机建/燃油费）」。
- **火车票（12306 + 聚合数据）实时查询**：
  - 默认直连 **铁路 12306 公开票价接口**，无需密钥、无需登录即可查询直达动车组（G/D/C 字头）余票与票价；
  - 自动遵循 **15 天预售期**（未开售时显示预计起售日期）、过滤当天已发车次、优先比价可购 **动卧**，无动卧时自动回退其他可购席别最低价；支持配置聚合数据作为异常兜底源。
- **桌面端内置引擎**：
  - Electron 客户端默认使用 **本机独立模式**。内置 Python 3.12 运行时与本地采集桥接，数据库与 Cookie 存在本机，查询时连接已启用的数据源。
  - 也支持一键切换为 **远程服务器模式**，连接自建 Docker 实现 24 小时云端定时盯盘；
  - 点击顶部版本号可检查 GitHub Releases 更新、接收 Beta 版，并使用系统代理或自定义代理。安装包下载支持重试与断点续传。Windows 安装版和 Linux AppImage 支持应用内重启更新，macOS 可打开对应架构的安装包。
- **可选登录与自定义账号密码**：
  - 默认 `AUTH_ENABLED=false` 免登录直用；
  - 公网或 Vercel 部署时，可在环境变量或后台「安全与登录设置」动态开启登录保护并自定义账号密码（`scrypt` 随机盐哈希存储 + HMAC-SHA256 Bearer Token 跨端鉴权）。
- **定时调度与 5 渠道日报推送**：
  - 每日按北京时间汇总查询，默认 `08:00`。支持修改时间、暂停定时查询、启动时补跑，以及手动查询后发送报告。失败时按 `5 分钟 / 20 分钟` 自动重试并保留历史报价。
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

发布流程会将多架构镜像推送到 GitHub Container Registry（GHCR）。正式版附加 `latest` 标签，预发行版附加 `beta` 标签，也可指定完整版本号。

```sh
# 主后端（含 12306 火车票、商业机票 API、定时日报与 Web API）
docker pull ghcr.io/amazingz-sys/trip-monitoring-server:beta

# 可选的 ticket-monitoring OTA 采集桥接
docker pull ghcr.io/amazingz-sys/trip-monitoring-scraper:beta
```

### 5. Vercel Web 部署包

Release 中附带 `trip-monitoring-web-vercel-<version>.tar.gz`（包含编译后的 `dist/`、`vercel.json` 与 Serverless 代理 `api/`），也可直接在 Vercel 导入 GitHub 仓库部署。

---

## 使用指南

### 连接后端

- **桌面端**默认启动本机引擎。在云服务器或 NAS 部署后端后，可点 **本机引擎 → 远程服务器模式**，填入后端地址。
- **Web 端**可使用部署时预设的后端，也可点右上角 **连接** 输入后端 API 地址。

### 切换航线与批量监控

- 在 **切换航线** 中可直接选 **上海 → 北京** 等热门航线。用 **高级** 可填写自定义城市、机场和 12306 站点码。每个后端监控一条航线，切换后保留监控日期并清除旧航线报价。
- 在 **添加监控日期** 中，除了点选日历，还可以展开 **粘贴文本批量导入**，粘贴用空格、逗号或换行分隔的 `YYYY-MM-DD` 日期。

![Web 航线设置展示热门航线、城市搜索及自定义机场和 12306 站点码入口](docs/screenshots/web-route-settings.png)

### 配置数据源

- **火车票**默认直连 12306 公开接口，无需密钥。需要兜底时，可在 **数据源设置** 中填入聚合数据 API Key。[火车票数据源接入说明](docs/PROVIDER_RAIL.md)
- **机票**可配置 API.SH、SerpApi 或道友 API，也可接入 `ticket-monitoring` OTA 采集服务。桌面端本机模式会自动接入内置桥接。OTA 国内裸票价默认作为参考显示，启用 **开启估算含税** 后可按填写的机建和燃油费估算总价。[机票数据源接入说明](docs/PROVIDER_FLIGHT.md)

### 配置通知与登录

- 在 **推送设置** 中可暂停定时查询、开启手动查询后推送，并配置飞书、Bark、通用 Webhook、钉钉或 Telegram。用 **上移 / 下移** 调整渠道优先级，再用 **测试已保存配置** 验证送达。[推送渠道配置说明](docs/PROVIDER_NOTIFY.md)
- 对外部署时可在 **安全（免登）** 中启用账号密码登录。设置账号和至少 6 位的密码后，连接该后端的各端都需要登录。修改密码或使其他设备令牌失效可注销旧会话。

---

## 自托管与多端部署（Docker / Vercel）

### Docker Compose 一键部署

```sh
cp .env.example .env
docker compose up -d --build
```

后端默认监听 `http://127.0.0.1:8787`。需要 OTA 采集时，在 `.env` 中设置 `TICKET_MONITOR_URL=http://ticket-scraper:8766`，再启用采集容器。

```sh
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
   - **直连模式**：在 Web 构建环境设置 `VITE_API_BASE_URL=https://api.你的域名.com`，并在后端 `.env` 的 `CORS_ORIGINS` 中放行 Web 地址。用 GitHub Actions 构建时，可将 `VITE_API_BASE_URL` 设为仓库变量。
3. 推送 `v*` 标签或发布 GitHub Release 会自动构建 Docker 镜像、三平台 Electron 安装包和 Vercel 部署包。配置仓库 Secrets 中的 `VERCEL_TOKEN`、`VERCEL_ORG_ID`、`VERCEL_PROJECT_ID` 后，正式版自动部署到 Vercel Production，预发行版部署到 Preview。[发布工作流](.github/workflows/release.yml)

---

## 本地开发与测试

在仓库根目录运行以下命令，需要 Node.js 20+、pnpm 9+ 和 Python 3.12。

```sh
pnpm install
python3.12 -m venv .venv
.venv/bin/pip install -r apps/server/requirements.txt
pnpm build:shared

pnpm test:server
PYTHONPATH=services/ticket-scraper .venv/bin/python -m unittest discover -s services/ticket-scraper -v
```

启动演示后端。演示模式使用独立的数据库和示例报价。

```sh
DEMO_MODE=true PYTHONPATH=apps/server .venv/bin/python -m farewatch
```

另开终端启动 Web，打开 `http://localhost:5173`。Vite 会将 API 请求代理到 `http://127.0.0.1:8787`。

```sh
pnpm dev:web
```

Vite 运行时，可在新终端构建并启动 Electron 开发版。

```sh
pnpm --filter @farewatch/desktop build
VITE_DEV_SERVER_URL=http://localhost:5173 pnpm dev:desktop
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
