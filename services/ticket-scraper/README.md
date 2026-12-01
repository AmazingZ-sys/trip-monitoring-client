# ticket-scraper（`ticket-monitoring` 采集桥接服务）

本目录提供与开源项目 [dengmeiluan/ticket-monitoring](https://github.com/dengmeiluan/ticket-monitoring)（Apache-2.0）对接的标准化 HTTP 桥接层（`bridge.py`）：

- **在 Electron 桌面端**：由主进程自动以子进程拉起，优先复用用户系统已安装的 Chrome / Microsoft Edge（零额外 200MB Chromium 体积），登录态持久化于应用 `userData/scraper_userdata`。
- **在 Docker Compose 环境**：可通过 `--profile scraper` 作为 Sidecar 容器启动，也可将 `TICKET_MONITOR_UPSTREAM_URL` 指向你独立运行的 `ticket-monitoring` 实例，自动转换 `/api/state` 为标准 `/api/flights` 报价。
