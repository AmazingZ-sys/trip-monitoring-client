# 京昆出行票价监控 (`trip-monitoring-client`)

> 跨平台机票 & 12306 动车票价监控 Monorepo：支持 **Vercel Web 前端**、**Electron 桌面客户端（Windows / macOS / Linux，可内嵌本地引擎开箱即用）**、**Docker 自托管后端**，并已为 **移动端（PWA / Capacitor）** 预留统一共享层。

详细架构与接口设计请参阅 [docs/DESIGN.md](docs/DESIGN.md)。

---

## 核心特性

- **机票含税比价 + 多渠道 OTA 采集**：
  - 支持 API.SH（Trip.com）、SerpApi（Google Flights）、道友 API（国航）等商业/聚合含税数据源；
  - 集成 [**dengmeiluan/ticket-monitoring**](https://github.com/dengmeiluan/ticket-monitoring) 采集桥接架构（携程 / 飞猪 / 同程 / 途牛），国内裸票价默认作为独立「参考裸价」展示不污染含税对比，也可在后台按需开启「估算含税（机建 + 燃油）」。
- **火车票（12306 + 聚合数据）查询**：
  - 默认直连铁路 12306 公开票价接口，**无需 API Key、无需登录**；
  - 自动遵循 15 天预售期规则（显示预计起售日期）、过滤当天已发车次、优先比价可购 **动卧**，无动卧时回退其他可购动车席别最低价；支持配置聚合数据作为异常兜底源。
- **登录保护可选 + 自定义账号密码**：
  - 默认 `AUTH_ENABLED=false` 免登录直接访问；
  - 支持通过环境变量或后台「安全与登录设置」动态开启登录保护，自定义账号与密码（`scrypt` 随机盐哈希存储 + HMAC-SHA256 Bearer Token 跨端鉴权）。
- **定时调度与 5 渠道推送**：
  - 每日北京时间自动查询、启动错时补跑、失败 5min / 20min 自动重试并保留历史报价；
  - 支持 **飞书、Bark、通用 Webhook、钉钉（企业应用 / 群机器人）、Telegram** 顺序故障转移推送。

---

## Monorepo 目录结构

```text
trip-monitoring-client/
├── packages/shared/           # 跨端共享 TypeScript 类型、格式化与 API Client
├── apps/web/                  # React + Vite + Tailwind 前端（Vercel / PWA / 桌面渲染层）
├── apps/desktop/              # Electron 桌面端（Win / macOS / Linux，支持内置本地 Python 引擎）
├── apps/mobile/               # 移动端接入指引（二期 Capacitor Android / iOS）
├── apps/server/               # Python 3.12 + Flask + Waitress + SQLite 后端服务
├── services/ticket-scraper/   # ticket-monitoring 标准化桥接服务（Sidecar / 桌面本地子进程）
└── docs/                      # 设计文档与各数据源 / 推送配置指南
```

---

## 部署与运行指南

### 1. Docker 部署后端（推荐 24 小时挂机）

```sh
cp .env.example .env
# 轻量模式（12306 + 商业机票 API，主容器开启 read_only 只读根文件系统）
docker compose up -d --build

# 完整采集模式（额外启动 ticket-scraper Sidecar 容器）
docker compose --profile scraper up -d --build
```

- 默认免登录访问 `http://127.0.0.1:8787`；如需开启登录，在 `.env` 设置 `AUTH_ENABLED=true`、`AUTH_USERNAME`、`AUTH_PASSWORD`，或直接进入后台「安全与登录设置」配置。
- 若使用 Vercel 等远程前端访问，请在 `.env` 的 `CORS_ORIGINS` 中添加前端域名（例如 `https://your-app.vercel.app`）。

### 2. 部署前端到 Vercel

1. 在 Vercel 导入本仓库，将 **Root Directory** 设置为 `apps/web`；
2. 按需选择以下两种连接方式之一：
   - **Proxy 代理模式（推荐，解决 HTTPS 页面访问 HTTP 后端的混合内容与 CORS 问题）**：在 Vercel 环境变量配置 `BACKEND_ORIGIN=http://你的服务器IP:8787`，前端保持默认同源请求 `/api/*`；
   - **直连 HTTPS 后端模式**：在 Vercel 环境变量配置 `VITE_API_BASE_URL=https://api.your-domain.com`，并在后端 `CORS_ORIGINS` 放行 Vercel 域名。

### 3. Electron 桌面端（Windows / macOS / Linux）

桌面端支持 **双模式运行**：
- **本机独立模式（默认）**：直接拉起内置 Python 后端与 `ticket-scraper` 采集服务，所有数据库与配置存于用户本机 `userData` 目录，**零服务器负载、数据完全私有**，且自动复用本机 Chrome / Microsoft Edge。
- **远程服务器模式**：可在「服务器与连接设置」切换至远程 Docker 后端地址。

**本地开发运行：**

```sh
pnpm install
pnpm build:shared
# 终端 1：启动前端开发服务
pnpm dev:web
# 终端 2：启动 Electron（连接 Vite 热更新与本机 .venv 后端）
VITE_DEV_SERVER_URL=http://localhost:5173 pnpm --filter @farewatch/desktop dev
```

**三平台打包发布与自动化 Release（Docker / Electron / Vercel）：**
- 创建并推送 `v*` 标签（如 `git tag v0.1.0-beta.1 && git push origin v0.1.0-beta.1`）或在 GitHub 页面发布 Release 时，[.github/workflows/release.yml](.github/workflows/release.yml) 会自动并行执行：
  1. **Docker 多架构镜像（GHCR）**：构建并推送 `linux/amd64` + `linux/arm64` 镜像至：
     - `ghcr.io/amazingz-sys/trip-monitoring-server:<version>`
     - `ghcr.io/amazingz-sys/trip-monitoring-scraper:<version>`
  2. **Electron 跨平台安装包**：准备独立 Python 运行时并产出 Windows（NSIS 安装包 & Portable 便携版）、macOS（DMG & ZIP）、Linux（AppImage & DEB），自动上传至 GitHub Release；
  3. **Vercel Web 打包与可选自动部署**：打包 `trip-monitoring-web-vercel-<version>.tar.gz` 上传至 Release；若在仓库 Secrets 中配置了 `VERCEL_TOKEN`、`VERCEL_ORG_ID`、`VERCEL_PROJECT_ID`，则同步触发 Vercel 自动部署（正式版部署 Production，测试版发布 Preview）。

### 4. 本地 Python 后端开发与测试

```sh
python3.12 -m venv .venv
.venv/bin/pip install -r apps/server/requirements.txt
# 运行后端 56 项单元测试与爬虫桥接测试
pnpm test:server
PYTHONPATH=services/ticket-scraper .venv/bin/python -m unittest discover -s services/ticket-scraper -v
```

更多说明：
- [机票数据源接入说明](docs/PROVIDER_FLIGHT.md)
- [火车票数据源接入说明](docs/PROVIDER_RAIL.md)
- [推送渠道配置说明](docs/PROVIDER_NOTIFY.md)
- [移动端接入路线](apps/mobile/README.md)

---

## 致谢与开源声明（Acknowledgments）

- **感谢 [dengmeiluan/ticket-monitoring](https://github.com/dengmeiluan/ticket-monitoring) 开发者 @dengmeiluan**：本项目的 OTA 多渠道机票采集桥接架构、多源价格口径区分（含税总价与国内裸价分离）及桌面本地采集思路均致敬并集成自 `ticket-monitoring`（采用 **Apache License 2.0** 协议，详见 [services/ticket-scraper/THIRD_PARTY_NOTICES.md](services/ticket-scraper/THIRD_PARTY_NOTICES.md)）。
- **感谢原 `jingkun-fare-watch`（京昆票价监控）开发者与贡献者**：本项目基于原京昆票价监控服务端重构演进而来，保留并扩展了其简洁可靠的 12306 动车动卧查询、机票含税核验、SQLite 调度重试队列及 5 渠道日报推送底座。
- **合规与免责声明**：本项目仅用于个人出行比价与技术学习交流，请遵守各航空公司、OTA 平台及铁路 12306 的服务条款并合理控制查询频率；实际票价、税费与余票状态请以下单支付页面为准。
