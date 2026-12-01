# trip-monitoring-client 架构设计与实现文档

> 本文档定义了将原单体「京昆票价监控 (`jingkun-fare-watch`)」重构为跨平台 Monorepo（`trip-monitoring-client`）的完整技术方案，涵盖 **机票多源含税监控 + `ticket-monitoring` OTA 采集**、**12306/聚合火车票查询**、**可选登录与自定义账号密码**、**Web (Vercel)**、**Electron 桌面端 (Windows / macOS / Linux)**、**Docker 后端** 以及 **后期移动端平滑演进**。

---

## 1. 项目定位与总体架构

### 1.1 设计目标

1. **多端统一体验**：同一套前端代码同时服务于 Vercel 静态网页、PWA 手机主屏应用、Electron 跨平台桌面安装包以及二期 Capacitor 移动端。
2. **零门槛与可自托管兼得**：
   - **桌面独立模式**：Electron 安装包可内嵌 Python 后端与 `ticket-monitoring` 采集引擎，用户开箱即用，数据与 Cookie 100% 留在本机，不经过任何第三方或作者服务器。
   - **服务端模式**：后端保持极简 Python 3.12 + SQLite，Docker 一键部署（7×24 小时定时采集与日报推送），供 Web / Electron / 移动端远程连接。
3. **登录保护可选**：默认免登录直接运行访问；开启后支持自定义账号与密码，适配局域网、公网反向代理与多端 Token 鉴权。
4. **严格的价格口径**：机票含税总价、OTA 国内裸价参考、12306 动车动卧票价严格区分，避免错误比价。

### 1.2 系统整体架构拓扑

```mermaid
flowchart TB
    subgraph Clients["多端客户端（共享 packages/shared）"]
        WEB["Web SPA (Vercel / PWA)"]
        DESK["Electron 桌面端 (Win / macOS / Linux)"]
        MOB["移动端二期 (Capacitor Android / iOS)"]
    end

    subgraph Proxy["可选边缘接入层"]
        VP["Vercel Serverless Proxy (/api/* -> BACKEND_ORIGIN)"]
    end

    subgraph LocalOrDocker["运行载体：Docker 容器 或 Electron 本机子进程"]
        API["apps/server (Python 3.12 + Flask + Waitress + SQLite)"]
        SCRAPER["services/ticket-scraper (ticket-monitoring 采集桥接)"]
        VOL1[("farewatch.db (SQLite WAL)")]
        VOL2[("scraper_userdata (Browser State)")]
    end

    subgraph External["外部数据源与推送渠道"]
        FAPI["机票 API (API.SH / SerpApi / 道友 API)"]
        OTA["国内 OTA (携程 / 飞猪 / 同程 / 途牛)"]
        RAIL["铁路数据源 (12306 公开接口 / 聚合数据备用)"]
        NOTIFY["推送渠道 (飞书 / Bark / Webhook / 钉钉 / Telegram)"]
    end

    WEB -->|直连 HTTPS 或走代理| VP --> API
    DESK -->|远程模式| API
    DESK -->|默认本地模式: 拉起内嵌引擎| API
    MOB --> API

    API --> VOL1
    API --> FAPI
    API --> RAIL
    API --> NOTIFY
    API -- "HTTP 查询 / 同步日期" --> SCRAPER
    SCRAPER --> VOL2
    SCRAPER --> OTA
```

### 1.3 Monorepo 目录结构

```text
trip-monitoring-client/
├── package.json                     # pnpm workspace 根配置与统一脚本
├── pnpm-workspace.yaml              # workspace 包定义 (packages/*, apps/*)
├── docker-compose.yml               # Docker 编排：轻量 server + 可选 scraper profile
├── .env.example                     # 全量环境变量模板
├── README.md                        # 项目介绍、部署指引、源项目致谢与开源声明
├── docs/
│   ├── DESIGN.md                    # 本文档
│   ├── PROVIDER_FLIGHT.md           # 机票数据源与 ticket-monitoring 接入说明
│   ├── PROVIDER_RAIL.md             # 火车票数据源（12306 / 聚合数据）说明
│   └── PROVIDER_NOTIFY.md           # 5 大推送渠道配置说明
├── packages/
│   └── shared/                      # 跨端共享逻辑（TypeScript，零 DOM/Node 依赖）
│       └── src/
│           ├── types.ts             # 全量请求/响应类型与 StorageAdapter 契约
│           ├── constants.ts         # 渠道元信息、数据源定义、状态映射
│           ├── format.ts            # 北京时间格式化、金额明细、安全链接校验
│           └── api-client.ts        # 统一 REST 客户端（BaseURL / Bearer Token / 401 处理）
├── apps/
│   ├── web/                         # React + Vite + Tailwind 前端（Vercel / Electron / PWA）
│   │   ├── vercel.json              # SPA 路由回退配置
│   │   ├── api/[...path].ts         # Vercel Serverless 代理（解决 HTTPS->HTTP 混合内容与 CORS）
│   │   ├── public/manifest.json     # PWA 清单
│   │   └── src/
│   ├── desktop/                     # Electron 桌面端（Windows / macOS / Linux）
│   │   ├── electron-builder.yml     # NSIS / Portable / DMG / ZIP / AppImage / DEB 打包配置
│   │   ├── scripts/                 # 嵌入式 Python 运行时构建脚本
│   │   └── src/
│   │       ├── main.ts              # 窗口、系统托盘、外链安全校验、IPC
│   │       ├── preload.ts           # contextBridge + safeStorage 桥接
│   │       └── local-engine.ts      # 本机 Python 后端与爬虫子进程生命周期管理
│   ├── mobile/                      # 移动端预留目录（二期 Capacitor Android/iOS）
│   └── server/                      # Python 3.12 后端服务
│       ├── Dockerfile               # 极简非 root 只读兼容镜像
│       ├── requirements.txt         # Flask, waitress
│       ├── farewatch/
│       │   ├── auth.py              # 可选登录开关、scrypt 账号密码校验、HMAC Token
│       │   ├── cors.py              # 跨端 CORS 支持
│       │   ├── db.py                # SQLite 持久化
│       │   ├── web.py               # REST API + 可选静态资源托管
│       │   ├── worker.py            # 定时调度、启动补跑、重试与日报生成
│       │   ├── notify.py            # 5 渠道推送与重试
│       │   ├── push_settings.py
│       │   ├── source_settings.py
│       │   └── providers/
│       │       ├── flight.py        # 机票多源汇总与最低价排序
│       │       ├── ticket_monitor.py# ticket-monitoring 适配器
│       │       └── rail.py          # 12306 + 聚合数据火车票查询
│       └── tests/                   # 后端单元测试集
├── services/
│   └── ticket-scraper/              # 基于 dengmeiluan/ticket-monitoring 的轻量采集桥接
│       ├── bridge.py                # 标准化 HTTP 接口（/healthz, /api/flights, /api/watch-dates）
│       ├── Dockerfile
│       ├── requirements.txt
│       └── THIRD_PARTY_NOTICES.md   # Apache-2.0 版权与许可声明
└── .github/
    └── workflows/
        ├── ci.yml                   # Python 测试 + TS 类型检查 + 多端构建
        └── release-desktop.yml      # Tag 触发：Win / macOS / Linux 三平台 Electron 自动打包
```

---

## 2. 机票价格查询与 `ticket-monitoring` 集成设计

### 2.1 多源架构与比价原则

机票按**单成人、单程经济舱**查询（默认航线：昆明长水 `KMG` → 北京首都 `PEK` / 北京大兴 `PKX`）：

1. **商业 / 聚合 API 源（原生含税）**：
   - **API.SH (`apish`)**：Trip.com 实时单程含税总价与合计税费。
   - **SerpApi (`serpapi`)**：Google Flights 多航司含税总价（支持 PEK/PKX 联合查询）。
   - **道友 API (`daoyou`)**：中国国航票面价 + 机场建设费 (`CN`) + 燃油附加费 (`YQ`/`YR`) + 其他税费，按 3.1 秒间隔串行查询双机场并校验 `base + tax_amount == total`。
2. **`dengmeiluan/ticket-monitoring`（Apache-2.0）多渠道 OTA 采集**：
   - 支持从携程、飞猪、同程、途牛、去哪儿 H5 采集航班价格与明细。
   - **双运行形态**：
     - **Docker Sidecar 模式**：在 `docker-compose.yml` 中作为独立容器 (`--profile scraper`) 运行，不污染主后端极简镜像。
     - **Electron 本机模式**：在桌面客户端内由本地 Python 子进程运行，浏览器引擎优先复用用户系统已安装的 Edge/Chrome（`channel="msedge"` / `channel="chrome"`），大幅压缩安装包体积并获得更好的家宽 IP + 真实浏览器抗风控能力。

### 2.2 含税总价 (`quote`) 与国内裸价参考 (`reference`) 分层机制

国内 OTA 网页端/日历经常仅返回**不含机建与燃油附加费的裸票价**。若直接将裸价与含税 API 及动车票价做 `min()` 对比，会导致价格虚低 70~120 元并产生误导。系统通过两层数据结构严格隔离：

```mermaid
flowchart LR
    TM["ticket-monitoring 返回报价"] --> CHECK{"tax_included == true ?"}
    CHECK -->|是| QUOTE["写入标准 quote 池<br/>参与多源含税最低价排序"]
    CHECK -->|否: 国内裸价| EST{"用户是否开启<br/>估算含税模式?"}
    EST -->|否: 默认严格模式| REF["写入 flight.reference<br/>独立展示「OTA 参考裸价」"]
    EST -->|是: 手动开启| CALC["total = 裸价 + 配置机建 + 配置燃油<br/>标注「估算含税」后进入 quote 池"]
```

- **严格模式（默认）**：当所有含税源均未配置或查询无结果时，`worker.py` 自动调用 `self.calendar.lookup(day)`（由 `ticket_monitor.py` 实现）补充 `reference` 参考裸价，界面与日报明确标注「含税口径及余票待核实」；当已存在可核验含税 `quote` 时，仍可在前端卡片辅助区显示采集参考价供横向对照。
- **估算含税模式（可选）**：用户可在后台「数据源设置」中手动启用 `ticket_monitor_estimate_tax`，并自定义当前国内机建费（默认 `50` 元）与燃油附加费（默认 `20` 元），系统自动换算并在来源文案中显式标注 `（估算含税）`。

### 2.3 桥接接口契约 (`services/ticket-scraper/bridge.py`)

- `GET /healthz`：返回服务状态、可用采集渠道及浏览器可用性（`msedge` / `chrome` / `playwright`）。
- `GET /api/flights?from=KMG&to=BJS&date=YYYY-MM-DD&max_age=21600`：优先读取本地采集缓存库（`prices.db`）或上游 `ticket-monitoring` 的 `/api/state` 转换出标准化航班列表（含 `channel`, `price`, `tax_included`, `flight_no`, `airline`, `from_code`, `to_code`, `departure`, `arrival`, `url`）。
- `POST /api/watch-dates`：接收主后端同步的监控日期列表，由爬虫服务按自身节流节奏后台巡检，避免主后端 60 日连查触发 OTA 滑块验证码。

---

## 3. 火车票查询模块设计

火车票模块（`apps/server/farewatch/providers/rail.py`）作为核心出行方式之一，与机票并列展示并在同一份日报中呈现，便于用户在同一界面直接权衡「飞北京」与「坐动卧/高铁进京」。

### 3.1 数据源与零成本主用策略

| 优先级 | 数据源 | 密钥需求 | 说明 |
| :---: | :--- | :---: | :--- |
| **1（主源）** | **铁路 12306 公开票价接口** | 无需 Key / 无需登录 | 直连 `https://kyfw.12306.cn/otn/leftTicketPrice/query`，查询昆明（站码 `KMM`）至北京（站码 `BJP`）直达车次实时余票与票价；可通过 `RAIL_12306_ENABLED=false` 关闭。 |
| **2（备用源）** | **聚合数据火车订票查询 API** | 需配置 `RAIL_JUHE_API_KEY` | 接口 `https://apis.juhe.cn/fapigw/train/query`；仅当 12306 主源连接异常、限流、非 JSON 或字段缺失时自动触发兜底；若 12306 正常返回“无余票”则**不会**误调备用源浪费付费额度。 |

### 3.2 车次筛选、预售期与比价规则

1. **15 天预售期规则（零无效请求）**：
   - 按北京时间计算 `days = (travel_date - today).days`。
   - `days < 0`：直接返回 `empty`（出发日期已过）。
   - `days >= 15`：不发网络请求，直接返回 `empty` 并提示「尚未进入 15 天预售期，预计 `YYYY-MM-DD` 起售」。
2. **直达动车组过滤**：
   - 仅保留车次编号匹配 `^[GDC][0-9]{1,5}$` 的动车组列车（高铁 `G`、动车 `D`、城际 `C`），排除受控车次（`controlled_train_flag in ('1', '2')`）和不可网购车次（`canWebBuy in ('N', 'IS_TIME_NOT_BUY')`）。
   - 若查询日期为**当天**，自动过滤出发时刻已早于或等于当前北京时间的已发车次。
3. **席别优先级与比价逻辑**：
   - 必须同时满足**有余票**（`有` / `有票` / 正整数）且**有可核验票价**（12306 原生整数价位需除以 10 转换为元，保留两位小数）。
   - **动卧优先**：存在可购 `动卧`（席别码 `srrb`）时，优先在所有可购动卧中取最低价，标记为「当前可购的最低价动卧」。
   - **其他席别兜底**：无可用动卧时，从 `高级软卧`、`软卧`、`硬卧`、`商务座`、`特等座`、`一等座`、`二等座`、`软座`、`硬座`、`无座` 中选取可购最低价，提示「当前可购的最低价动车席别，暂无可购动卧」。
4. **跨日到达计算 & 直达链接**：
   - 根据 `day_difference` 或 `lishi`（历时）计算 `arrival_day_offset`（如昆明南→北京西夕发朝至动卧 `D940` 显示 `次日`），并在卡片与日报附上 `https://kyfw.12306.cn/otn/leftTicket/init?linktypeid=dc` 快捷购票入口。
   - **后期多线路扩展预留**：站点编码与航线机场三字码后续可通过配置文件/设置项参数化（当前保持昆明→北京零配置开箱即用）。

---

## 4. 定时调度、重试兜底与多渠道推送

1. **定时与补跑**：
   - 默认每天北京时间 `08:00`（`CHECK_AT` 可配置）自动创建一次 `daily` 查询任务；若服务在当日定时点之后才启动/恢复，会自动补跑当日尚未完成的查询。
   - 单实例文件锁（`flock`）+ SQLite WAL 保证任务不重复执行。
2. **查询失败重试与历史报价**：
   - 单项查询返回 `error` 时，分别在 **5 分钟**、**20 分钟**后自动重试；若仍失败，界面保留该日期最近一次成功的报价并标记 `历史报价`（含采集时间戳）。
3. **5 渠道日报推送与顺序故障转移**：
   - 支持 **飞书**、**Bark**、**通用 Webhook**、**钉钉（企业应用机器人 / 群自定义机器人）**、**Telegram（支持自定义中转 Base URL）**。
   - 任务结束后生成汇总日报，按后台设定顺序依次尝试已启用渠道，首个投递成功即结束；全部暂时失败时按 `1 分钟 → 5 分钟 → 30 分钟 → 120 分钟` 间隔重试，同时完整保留站内推送记录。

---

## 5. 可选登录与自定义账号密码设计

为同时满足「本地单人免登直用」与「公网部署安全防护」两种场景，鉴权模块（`apps/server/farewatch/auth.py`）支持灵活开关与跨端 Token。

### 5.1 开关策略与兼容规则

- **默认免登录**：`AUTH_ENABLED=false`（默认），无需任何凭据即可直接进入后台。
- **开启登录保护**：
  1. **环境变量初始化**：设置 `AUTH_ENABLED=true`、`AUTH_USERNAME=<自定义账号>`、`AUTH_PASSWORD=<自定义密码>`；
  2. **旧版环境变量兼容**：若未设置 `AUTH_ENABLED`，但配置了原版 `ADMIN_PASSWORD`，系统自动开启登录保护且账号默认为 `admin`；
  3. **Web / 桌面后台动态配置**：在控制台「安全与登录设置」弹窗内，可随时开启/关闭登录开关、修改用户名或重置密码（写入 SQLite `settings.auth_config`，优先级高于环境变量）。
- **防止误锁死**：开启登录时强制要求非空用户名且密码长度 `>= 6` 位；若服务器忘记密码，可通过环境变量 `AUTH_RESET=true` 启动清除数据库中的 `auth_config` 恢复初始状态。

### 5.2 密码哈希与跨端 Token 机制

- **密码存储**：采用 Python 标准库 `hashlib.scrypt(password, salt=16B, n=16384, r=8, p=1)` 计算哈希并存储 `scrypt$<salt_hex>$<hash_hex>`，绝不落盘明文密码。
- **Bearer Token 签发**：
  - 使用项目密钥 `session_key` 签发轻量级自包含 Token：`base64url(json_payload).hmac_sha256(key, payload)`。
  - Payload 字段：`{"sub": username, "ver": token_version, "iat": now, "exp": now + ttl}`（默认有效期 7 天）。
  - 每次**修改密码 / 修改用户名 / 关闭登录 / 点击「全部设备下线」**时，`token_version` 自动 `+1`，所有历史 Token 立即失效。
- **暴力破解防护**：同一来源对 `/api/auth/login` 连续错误 5 次后触发短暂冷却（429 限流提示）。
- **CORS 跨域支撑**：`cors.py` 允许配置 `CORS_ORIGINS`（逗号分隔或 `*`），默认放行本地 Vite、Electron (`app://-` / `file://` `null` origin) 与 Capacitor (`capacitor://localhost`)。

---

## 6. 多端交付架构设计

### 6.1 Web 前端与 Vercel 部署（`apps/web` + `packages/shared`）

- **前端技术栈**：React 18 + TypeScript + Vite + Tailwind CSS，移动优先响应式布局（`<768px` 单列堆叠 + 移动端适配底部留白与触控热区）。
- **Vercel 部署与跨域 / 混合内容方案**：
  1. **直连 HTTPS 后端**：在 Vercel 配置 `VITE_API_BASE_URL=https://api.example.com`，后端 `CORS_ORIGINS` 加入 Vercel 域名；
  2. **Serverless 反向代理（零 CORS & 解决 HTTP 后端被 HTTPS 页面拦截）**：Vercel 配置环境变量 `BACKEND_ORIGIN=http://your-vps:8787`，前端请求同源 `/api/*`，由 `apps/web/api/[...path].ts` 转发到 `BACKEND_ORIGIN`；
  3. **公开静态页自定义连接模式**：未预设固定后端时，用户可在网页右上角「服务器连接」输入自己的本地或云端后端地址（持久化于 `localStorage`）。
- **PWA 支持**：内置 `manifest.json`，手机浏览器访问 Vercel 地址即可「添加到主屏幕」获得类原生体验。

### 6.2 Electron 桌面端（`apps/desktop` — Windows / macOS / Linux）

- **双连接模式**：
  - **本地独立模式（默认）**：应用启动时自动寻找空闲端口，通过 `local-engine.ts` 拉起内嵌 Python `farewatch` 后端（数据存于 Electron `userData/farewatch.db`，默认免登录）及可选的 `ticket-scraper` 采集服务（浏览器会话存于 `userData/scraper_userdata`）。
  - **远程服务器模式**：用户可在设置中切换为连接自建的 Docker 后端 URL，实现 24 小时挂机推送。
- **跨平台打包矩阵 (`electron-builder.yml`)**：
  - **Windows**：NSIS 安装向导 (`.exe`) + Portable 免安装版；
  - **macOS**：`.dmg` + `.zip`（支持 Apple Silicon `arm64` 与 `x86_64`）；
  - **Linux**：`.AppImage`（通用便携）+ `.deb`（Debian / Ubuntu）。
- **嵌入式 Python & 浏览器轻量化策略**：
  - 构建脚本 `scripts/prepare-python-runtime.mjs` 下载官方独立发行版 `python-build-standalone` 并预装 `flask`、`waitress`、`httpx` 等纯轻量依赖到 `extraResources`（免 PyInstaller 杀软误报）；
  - OTA 采集优先探测并复用用户本机 Chrome / Microsoft Edge，避免安装包内重复塞入 200MB Chromium 内核。
- **桌面安全与体验**：
  - `contextIsolation: true`、`nodeIntegration: false`，Token 使用 Electron `safeStorage` 加密存盘；
  - 所有购票/获取密钥外链严格校验 `https://` 后通过 `shell.openExternal` 交由系统浏览器打开；
  - 支持系统托盘常驻与快速触发「立即查询」。

### 6.3 Docker / Docker Compose 部署（`docker-compose.yml`）

- **轻量模式（默认）**：`docker compose up -d --build` 仅运行 `server`（Python 3.12-slim + `read_only: true` + `farewatch-data:/data`），适合使用 12306 + 商业机票 API 的服务器。
- **完整采集模式**：`docker compose --profile scraper up -d --build` 额外拉起 `ticket-scraper` Sidecar 容器并挂载 `scraper-userdata` 卷。

### 6.4 后期移动端平滑演进（`apps/mobile`）

- `packages/shared` 中的 `FarewatchClient` 通过依赖注入 `StorageAdapter` 屏蔽平台差异（Web 用 `localStorage`、Electron 用 `safeStorage` IPC、移动端用 `@capacitor/preferences`）。
- 二期只需在 `apps/mobile` 初始化 **Capacitor** 并指向 `../web/dist`，即可直接打包 Android (`.apk` / `.aab`) 与 iOS (`.ipa`) 安装包，核心业务代码复用率 > 95%。

---

## 7. 致谢与开源合规声明

- **机票多渠道采集致谢**：本项目机票采集扩展架构与多渠道报价思路参考并集成自开源项目 **[dengmeiluan/ticket-monitoring](https://github.com/dengmeiluan/ticket-monitoring)**（开发者 **@dengmeiluan**），遵循其 **Apache License 2.0** 协议，在仓库与安装包中完整保留版权与许可证声明。
- **原基础项目致谢**：本项目由 **京昆票价监控 (`jingkun-fare-watch`)** 重构演进而来，感谢原项目作者及贡献者提供的简洁可靠的 12306 动车查询、机票含税核验、SQLite 调度队列与多渠道推送底座。
- **合规提示**：第三方网站抓取与公开接口查询仅限个人学习研究与自托管出行比价，请合理控制请求频率并遵守目标平台服务条款，实际购票成交价及余票请以 12306 及航司/OTA 支付页为准。

---

## 8. 分阶段实施路线与验收标准

| 阶段 | 核心产出 | 验收标准 |
| :--- | :--- | :--- |
| **Step 1** | `docs/DESIGN.md`、`.gitignore`、Git 仓库初始化 | 文档完备；`git remote -v` 指向目标仓库且首次提交干净 |
| **Step 2** | Monorepo 骨架 + `apps/server` 迁移、可选鉴权、CORS、`ticket_monitor` 适配器、修复 `Worker.calendar` | Python 全量单元测试（既有 48 个 + 新增鉴权/爬虫测试）100% 通过 |
| **Step 3** | `packages/shared` + `apps/web` (React/Vite/Tailwind + Vercel Proxy + PWA) | `pnpm --filter @farewatch/shared build` 与 `pnpm --filter @farewatch/web build` 通过 |
| **Step 4** | `apps/desktop` Electron 主进程/托盘/本地 Python 引擎/`electron-builder.yml` | `pnpm --filter @farewatch/desktop typecheck && build` 通过 |
| **Step 5** | `services/ticket-scraper`、`docker-compose.yml`、`.env.example`、`apps/mobile/README.md`、GitHub Actions CI/Release、`README.md` | `docker compose config` 通过；全流程冒烟测试通过；Git 提交就绪 |
