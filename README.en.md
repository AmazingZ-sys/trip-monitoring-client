# Trip Monitoring Client

[简体中文](README.md) | **English**

[![Release](https://img.shields.io/github/v/release/AmazingZ-sys/trip-monitoring-client?include_prereleases&label=Release)](https://github.com/AmazingZ-sys/trip-monitoring-client/releases)
[![CI](https://github.com/AmazingZ-sys/trip-monitoring-client/actions/workflows/ci.yml/badge.svg)](https://github.com/AmazingZ-sys/trip-monitoring-client/actions/workflows/ci.yml)
[![Release Pipeline](https://github.com/AmazingZ-sys/trip-monitoring-client/actions/workflows/release.yml/badge.svg)](https://github.com/AmazingZ-sys/trip-monitoring-client/actions/workflows/release.yml)

A travel fare monitor for comparing **one-way flights and China Railway 12306 trains** by departure date. Run it as an **Electron desktop app** on Windows, macOS, or Linux, or use the **Web app** with a self-hosted Docker backend. [Open the online version](https://trip.amazingzsys.site/)

The default route is **Kunming → Beijing**. You can choose a different city pair in the Web app or desktop client and configure airport and railway station codes as needed.

If the online app cannot reach a backend, open **Configure Server Address (配置服务器地址)** and enter your self-hosted backend URL.

---

## Table of Contents

- [Quick Example](#quick-example)
- [Key Features](#key-features)
- [Architecture](#architecture)
- [Release Downloads & Installation](#release-downloads--installation)
- [User Guide](#user-guide)
- [Self-Hosting & Cloud Deployment (Docker / Vercel)](#self-hosting--cloud-deployment-docker--vercel)
- [Local Development & Testing](#local-development--testing)
- [Acknowledgments & Disclaimer](#acknowledgments--disclaimer)

---

## Quick Example

Use the default **Kunming → Beijing** route to compare flight and train fares for the next seven days in the Web app or desktop client.

1. The dashboard shows the current route. To compare a different city pair, open **Switch Route (切换航线)**, choose a preset or search for cities, and save.
2. In **Add Watch Dates (添加监控日期)**, choose **Next 7 Days (未来 7 天)** and add the selected dates. Use **This Weekend (本周末)** for a shorter trip.
3. Click **Check Now (立即查询)** and compare the flight order total with the 12306 fare on each date card. Both are one-way prices per person in CNY. Flight comparisons label tax-inclusive, estimated-tax, and base fares, so check the label before comparing amounts. Rail fares show an expected sale date for departures outside the presale window.
4. To repeat the comparison each morning, open **Notification Settings (推送设置)** and set a Beijing-time schedule. Read reports in **Notification History (推送记录)** or enable a channel to receive them directly.

![Web dashboard showing Kunming to Beijing flight totals, 12306 sleeper fares, and watched departure dates](docs/screenshots/web-dashboard.png)

*The hosted Web app in Chrome connected to a local demo backend. All fares shown are sample data.*

---

## Key Features

- **Custom routes and date windows**. Choose a preset, search cities by name or IATA code, or enter custom airport and optional 12306 station codes. Track a single date, a range, or several nonconsecutive dates, up to 60 active dates per backend.
- **Tax-Inclusive Flight Comparison + Multi-Channel OTA Scraping**:
  - Supports commercial/aggregator flight APIs including **API.SH** (Trip.com), **SerpApi** (Google Flights), and **Daoyou API** (Air China breakdown);
  - Integrates the [**dengmeiluan/ticket-monitoring**](https://github.com/dengmeiluan/ticket-monitoring) bridge architecture (Ctrip, Fliggy, Tongcheng, Tuniu, etc.). Domestic base fares without taxes are kept separate as **Reference Fares** by default so they never distort tax-inclusive comparisons, with an optional **Estimated Tax Mode** (configurable airport + fuel fees).
- **12306 Rail & High-Speed Train Querying**:
  - Connects directly to China Railway **12306 public fare endpoints** out of the box—no API key or login required;
  - Enforces the **15-day presale window** (displaying expected ticket release dates), filters departed trains on the travel day, prioritizes available **EMU Sleepers (动卧)** before falling back to the cheapest available EMU seat (`G`/`D`/`C`), and supports Juhe Data as an automatic fallback source.
- **Standalone Desktop Mode**:
  - Electron desktop builds default to **Local Standalone Mode**. The embedded Python 3.12 runtime and scraper bridge run on your device, store the database and configuration locally, and connect to the fare sources you enable.
  - Optionally switchable to **Remote Server Mode** to connect to your 24/7 Docker instance;
  - The built-in updater checks GitHub Releases automatically or on demand, supports Beta releases, and follows the system proxy or a custom proxy. Installer downloads support retries and resume. Windows installers and Linux AppImages support restarting to install updates in-app. On macOS, the updater opens the installer for your architecture.
- **Optional Authentication with Custom Credentials**:
  - Auth is **disabled by default (`AUTH_ENABLED=false`)** for instant local access;
  - Enable login protection anytime via environment variables or the in-app **Security & Login Settings** dialog with custom username and password (`scrypt` salted hash + HMAC-SHA256 Bearer tokens).
- **Scheduled Daily Reports & 5-Channel Notifications**:
  - Set the daily check time in Beijing time (`08:00` by default), pause daily checks, or send a report after a manual check. Failed lookups retry after 5 and 20 minutes and can display the last available quote.
  - Failover delivery across **Feishu, Bark, Generic Webhook, DingTalk (Enterprise App / Custom Bot), and Telegram**.

---

## Architecture

### System Topology

```mermaid
flowchart TB
    subgraph Clients["Multi-Platform Clients (Sharing packages/shared)"]
        DESK["Electron Desktop<br/>Win / macOS / Linux"]
        WEB["Web SPA & PWA<br/>Vercel / Browser"]
        MOB["Mobile Phase 2<br/>Capacitor Android / iOS"]
    end

    subgraph Proxy["Optional Edge Proxy"]
        VP["Vercel Serverless Proxy<br/>(/api/* -> BACKEND_ORIGIN)"]
    end

    subgraph Runtime["Execution Host: Local Embedded Subprocess or Docker"]
        SRV["apps/server<br/>Python 3.12 + Flask + Waitress + SQLite"]
        SCR["services/ticket-scraper<br/>ticket-monitoring Bridge (:8766)"]
    end

    subgraph Upstreams["External Fare Sources & Push Channels"]
        FLIGHT["Flight APIs (API.SH / SerpApi / Daoyou)"]
        OTA["OTA Channels (Ctrip / Fliggy / Tongcheng / Tuniu)"]
        RAIL["China Railway 12306 / Juhe Fallback"]
        PUSH["Feishu / Bark / Webhook / DingTalk / Telegram"]
    end

    DESK -->|Default Local Mode| SRV
    DESK -->|Optional Remote Mode| SRV
    WEB -->|Direct or Proxied| VP --> SRV
    MOB --> SRV

    SRV --> FLIGHT
    SRV --> RAIL
    SRV --> PUSH
    SRV <-->|"HTTP /api/flights & /api/watch-dates"| SCR
    SCR --> OTA
```

### Monorepo Structure

```text
trip-monitoring-client/
├── packages/shared/           # Shared TypeScript types, Beijing-time formatters, and REST client
├── apps/web/                  # React 18 + TypeScript + Vite + Tailwind frontend (Vercel / PWA / Electron UI)
├── apps/desktop/              # Electron main/preload shell (Tray, safeStorage, local Python engine manager)
├── apps/mobile/               # Mobile roadmap & Capacitor packaging guide (Android / iOS)
├── apps/server/               # Lightweight Python 3.12 backend (Worker, SQLite WAL, Auth, CORS, Providers)
├── services/ticket-scraper/   # Standardized HTTP bridge adapting dengmeiluan/ticket-monitoring
├── docs/                      # Architecture design doc (DESIGN.md) & provider guides
└── docker-compose.yml         # Docker Compose setup (lightweight server + optional --profile scraper)
```

---

## Release Downloads & Installation

Download pre-built artifacts from the **[GitHub Releases](https://github.com/AmazingZ-sys/trip-monitoring-client/releases)** page:

### 1. Windows (x64)

| Artifact | Type | Notes |
| :--- | :--- | :--- |
| `trip-monitoring-client-<version>-win-x64-setup.exe` | NSIS Installer | Recommended; supports custom install path & shortcuts |
| `trip-monitoring-client-<version>-win-x64-portable.exe` | Portable Executable | No installation required; data stored under `%APPDATA%` |

> **First-Run Note**: Unsigned community builds may trigger Windows SmartScreen. Click **More info → Run anyway** to proceed.

### 2. macOS (Apple Silicon `arm64` / Intel `x64`)

| Artifact | Architecture | Type | Notes |
| :--- | :--- | :--- | :--- |
| `trip-monitoring-client-<version>-mac-arm64.dmg` | Apple Silicon (M1–M4) | Disk Image | Drag the app into `/Applications` |
| `trip-monitoring-client-<version>-mac-arm64.zip` | Apple Silicon (M1–M4) | Archive | Unzip and launch directly |
| `trip-monitoring-client-<version>-mac-x64.dmg` | Intel (x86_64) | Disk Image | Drag the app into `/Applications` |
| `trip-monitoring-client-<version>-mac-x64.zip` | Intel (x86_64) | Archive | Unzip and launch directly |

> **First-Run Note**: Because the build is not Apple-notarized, if macOS Gatekeeper warns that the app cannot be verified or is damaged, clear the quarantine attribute once in Terminal:
> ```sh
> xattr -cr "/Applications/出行票价监控.app"
> ```

### 3. Linux (x64)

| Artifact | Distro | Install / Run |
| :--- | :--- | :--- |
| `trip-monitoring-client-<version>-linux-x86_64.AppImage` | Universal | `chmod +x trip-monitoring-client-*.AppImage && ./trip-monitoring-client-*.AppImage` |
| `trip-monitoring-client-<version>-linux-amd64.deb` | Ubuntu / Debian | `sudo apt install ./trip-monitoring-client-*-linux-amd64.deb` |

### 4. Multi-Arch Docker Images (`linux/amd64` + `linux/arm64`)

The release workflow publishes multi-architecture images to GitHub Container Registry (GHCR) with a version tag. Stable releases also get `latest`, and prereleases get `beta`.

```sh
# Backend
docker pull ghcr.io/amazingz-sys/trip-monitoring-server:beta
# Optional ticket-monitoring OTA scraper bridge
docker pull ghcr.io/amazingz-sys/trip-monitoring-scraper:beta
```

### 5. Vercel Web Bundle

Each Release also includes `trip-monitoring-web-vercel-<version>.tar.gz` (containing `dist/`, `vercel.json`, and serverless proxy `api/`), or you can deploy straight from GitHub on Vercel.

---

## User Guide

- **Connections.** The desktop app starts its local engine by default. Open **Local Engine (本机引擎)** and choose Remote Server Mode to use your own backend. In the Web app, open **Connect (连接)** to enter another backend URL.
- **Routes.** Choose a preset such as **Shanghai → Beijing (上海 → 北京)** or enter custom airport and 12306 station codes under Advanced. Each backend tracks one route at a time. Switching routes keeps the watched dates and clears the previous route's quotes.
- **Dates.** Pick one date, a continuous range, or several individual dates. You can also paste `YYYY-MM-DD` dates separated by spaces, commas, or newlines.
- **Data sources.** 12306 works without an API key. Add a Juhe key if you need a fallback. For live flight prices, configure an API.SH, SerpApi, or Daoyou key, or connect the `ticket-monitoring` bridge under **Data Sources (数据源设置)**. To include estimated taxes in a domestic OTA fare, enable **Estimate Tax (开启估算含税)** and enter the airport and fuel fees.
- **Notifications.** In **Notification Settings (推送设置)**, enable and order Feishu, Bark, generic Webhook, DingTalk, or Telegram. Use **Test Saved Configuration (测试已保存配置)** to check delivery. You can also enable notifications for manual checks. [Notification channel setup](docs/PROVIDER_NOTIFY.md)
- **Desktop updates.** Click the version in the header to check for updates, opt into Beta releases, or set a proxy for downloading installers.
- **Login.** Open **Security (安全)** to enable account and password login for your backend. The password must be at least six characters long.

![Web route settings showing route presets, city search, and advanced airport and 12306 station code settings](docs/screenshots/web-route-settings.png)

---

## Self-Hosting & Cloud Deployment (Docker / Vercel)

### Docker Compose

```sh
cp .env.example .env
docker compose up -d --build
```

For OTA scraping, set `TICKET_MONITOR_URL=http://ticket-scraper:8766` in `.env` and start the backend with the scraper profile.

```sh
docker compose --profile scraper up -d --build
```

The server listens on `http://127.0.0.1:8787` by default. The React Web app and desktop client include the route editor, calendar presets, and schedule editor shown above.

### Vercel Deployment

1. Import this repository in Vercel and set **Root Directory** to `apps/web`.
2. Choose how the frontend reaches your backend:
   - **Serverless Proxy (Recommended when backend is HTTP-only)**: Set `BACKEND_ORIGIN=http://your-server-ip:8787` in Vercel Environment Variables; requests to `/api/*` are proxied server-side with zero CORS or Mixed-Content issues.
   - **Direct HTTPS**: Set `VITE_API_BASE_URL=https://api.your-domain.com` and add your Vercel URL to `CORS_ORIGINS` on the backend.
3. **Automated releases.** Pushing a `v*` tag or publishing a GitHub Release builds the GHCR Docker images, Electron installers, and the Vercel bundle. With `VERCEL_TOKEN`, `VERCEL_ORG_ID`, and `VERCEL_PROJECT_ID` configured as repository secrets, stable releases deploy to Vercel Production and prereleases deploy to Preview. [Release workflow](.github/workflows/release.yml)

---

## Local Development & Testing

Run the following commands from the repository root with Node.js 20+, pnpm 9+, and Python 3.12.

```sh
pnpm install
python3.12 -m venv .venv
.venv/bin/pip install -r apps/server/requirements.txt
pnpm build:shared

pnpm test:server
PYTHONPATH=services/ticket-scraper .venv/bin/python -m unittest discover -s services/ticket-scraper -v
```

Start the backend with sample prices and a separate demo database.

```sh
DEMO_MODE=true PYTHONPATH=apps/server .venv/bin/python -m farewatch
```

In another terminal, start Vite and open `http://localhost:5173`. Vite proxies API requests to `http://127.0.0.1:8787`.

```sh
pnpm dev:web
```

To open the same Vite frontend in Electron, run these commands while Vite is running.

```sh
pnpm --filter @farewatch/desktop build
VITE_DEV_SERVER_URL=http://localhost:5173 pnpm dev:desktop
```

Additional documentation:
- [Architecture & Design Document](docs/DESIGN.md)
- [Flight Providers Guide](docs/PROVIDER_FLIGHT.md)
- [Rail Providers Guide](docs/PROVIDER_RAIL.md)
- [Notification Channels Guide](docs/PROVIDER_NOTIFY.md)
- [Mobile Roadmap (Capacitor)](apps/mobile/README.md)

---

## Acknowledgments & Disclaimer

- **Thanks to [@dengmeiluan](https://github.com/dengmeiluan) and [dengmeiluan/ticket-monitoring](https://github.com/dengmeiluan/ticket-monitoring)**: The OTA multi-channel scraping bridge, tax-inclusive vs. base-fare separation, and local desktop scraping design are adapted from and inspired by `ticket-monitoring` under the **Apache License 2.0** (see [services/ticket-scraper/THIRD_PARTY_NOTICES.md](services/ticket-scraper/THIRD_PARTY_NOTICES.md)).
- **Thanks to the original `jingkun-fare-watch` authors & contributors**: Built atop the clean, reliable 12306 rail lookup, flight tax verification, SQLite scheduling queue, and 5-channel notification core.
- **Disclaimer**: This project is intended strictly for personal travel price tracking and educational use. Please respect the terms of service of airlines, OTA platforms, and China Railway 12306, keep query intervals reasonable, and verify final fares and availability on the official checkout page.
