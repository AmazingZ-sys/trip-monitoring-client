# Trip Monitoring Client

[简体中文](README.md) | **English**

[![Release](https://img.shields.io/github/v/release/AmazingZ-sys/trip-monitoring-client?include_prereleases&label=Release)](https://github.com/AmazingZ-sys/trip-monitoring-client/releases)
[![CI](https://github.com/AmazingZ-sys/trip-monitoring-client/actions/workflows/ci.yml/badge.svg)](https://github.com/AmazingZ-sys/trip-monitoring-client/actions/workflows/ci.yml)
[![Release Pipeline](https://github.com/AmazingZ-sys/trip-monitoring-client/actions/workflows/release.yml/badge.svg)](https://github.com/AmazingZ-sys/trip-monitoring-client/actions/workflows/release.yml)

A cross-platform **travel & trip fare monitoring Monorepo** built for personal vacations, holiday trips, and regular commutes. It ships as an **Electron desktop app (Windows / macOS / Linux, ready out of the box with an embedded local engine)**, a **Web SPA / PWA deployable on Vercel**, a **self-hosted Docker backend**, and a shared architecture ready for **mobile packaging**.

> **Route Scope**: Both the core architecture and the `ticket-monitoring` scraper bridge are designed for **general travel fare monitoring across destinations**. Out of the box, the default pre-configured example route is **Kunming (`KMG`) → Beijing (`PEK` / `PKX` · `BJP`)**, and you can extend the provider/station configuration for any domestic or international travel routes.

---

## Table of Contents

- [Key Features](#key-features)
- [Architecture](#architecture)
- [Release Downloads & Installation](#release-downloads--installation)
- [User Guide](#user-guide)
- [Self-Hosting & Cloud Deployment (Docker / Vercel)](#self-hosting--cloud-deployment-docker--vercel)
- [Local Development & Testing](#local-development--testing)
- [Acknowledgments & Disclaimer](#acknowledgments--disclaimer)

---

## Key Features

- **Tax-Inclusive Flight Comparison + Multi-Channel OTA Scraping**:
  - Supports commercial/aggregator flight APIs including **API.SH** (Trip.com), **SerpApi** (Google Flights), and **Daoyou API** (Air China breakdown);
  - Integrates the [**dengmeiluan/ticket-monitoring**](https://github.com/dengmeiluan/ticket-monitoring) bridge architecture (Ctrip, Fliggy, Tongcheng, Tuniu, etc.). Domestic base fares without taxes are kept separate as **Reference Fares** by default so they never distort tax-inclusive comparisons, with an optional **Estimated Tax Mode** (configurable airport + fuel fees).
- **12306 Rail & High-Speed Train Querying**:
  - Connects directly to China Railway **12306 public fare endpoints** out of the box—no API key or login required;
  - Enforces the **15-day presale window** (displaying expected ticket release dates), filters departed trains on the travel day, prioritizes available **EMU Sleepers (动卧)** before falling back to the cheapest available EMU seat (`G`/`D`/`C`), and supports Juhe Data as an automatic fallback source.
- **Zero-Server Desktop Mode (Privacy-First)**:
  - Electron desktop builds default to **Local Standalone Mode**, launching an embedded Python 3.12 runtime and local scraper bridge so all SQLite data, API keys, and OTA cookies remain strictly on your device—zero load on external servers;
  - Optionally switchable to **Remote Server Mode** to connect to your 24/7 Docker instance;
  - **Built-in Version Management & GitHub Releases Auto-Update**: Checks GitHub Releases (stable or optional Beta pre-releases) automatically or on demand; supports in-app download + restart-to-install on Windows / Linux AppImage and architecture-matched DMG/installer download on macOS (Apple Silicon & Intel).
- **Optional Authentication with Custom Credentials**:
  - Auth is **disabled by default (`AUTH_ENABLED=false`)** for instant local access;
  - Enable login protection anytime via environment variables or the in-app **Security & Login Settings** dialog with custom username and password (`scrypt` salted hash + HMAC-SHA256 Bearer tokens).
- **Scheduled Daily Reports & 5-Channel Notifications**:
  - Automated daily checks (UTC+8), catch-up runs on restart, automatic retries (`5 min` / `20 min`) with stale-price fallback;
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

Every Release automatically publishes multi-architecture images to GitHub Container Registry (GHCR):

```sh
# Primary backend (12306 rail, commercial flight APIs, daily reports & REST API)
docker pull ghcr.io/amazingz-sys/trip-monitoring-server:latest
# For pre-releases / beta tags:
docker pull ghcr.io/amazingz-sys/trip-monitoring-server:0.1.0-beta.4

# Optional: ticket-monitoring OTA scraper bridge Sidecar
docker pull ghcr.io/amazingz-sys/trip-monitoring-scraper:0.1.0-beta.4
```

### 5. Vercel Web Bundle

Each Release also includes `trip-monitoring-web-vercel-<version>.tar.gz` (containing `dist/`, `vercel.json`, and serverless proxy `api/`), or you can deploy straight from GitHub on Vercel.

---

## User Guide

1. **Choose Connection Mode**:
   - **Desktop App**: Starts in **Local Standalone Mode** by default with no login prompt. Open **Local Engine → Remote Server Mode** in the top bar anytime to point it at your Docker backend.
   - **Web / Vercel**: Connect to the pre-configured backend or click **Connect** in the header to enter your own server URL.
2. **Add Travel Dates**:
   - Use the **Add Watch Date** panel (single date picker or bulk paste up to **60 active dates**).
3. **Configure Data Sources**:
   - **Rail (12306)**: Ready immediately without any API key—click **Check Now** to fetch live train availability and fares; optionally add a Juhe API key as fallback.
   - **Flights**: Add at least one API key (API.SH / SerpApi / Daoyou) and/or configure the `ticket-monitoring` bridge URL. Toggle **Estimate Tax** if you want bare domestic OTA fares combined with configured airport + fuel fees.
4. **Configure Push Channels (Optional)**:
   - Open **Notification Settings** to enable and prioritize Feishu, Bark, Webhook, DingTalk, or Telegram, and verify delivery with **Test Channel**.
5. **Enable Optional Login (Recommended for Public Exposure)**:
   - Click **Security** in the top bar to toggle login protection on/off and set a custom username and password (at least 6 characters).

---

## Self-Hosting & Cloud Deployment (Docker / Vercel)

### Docker Compose

```sh
cp .env.example .env
# Lightweight mode (backend only, read-only root filesystem)
docker compose up -d --build

# Full mode (backend + ticket-scraper Sidecar)
docker compose --profile scraper up -d --build
```

### Vercel Deployment

1. Import this repository in Vercel and set **Root Directory** to `apps/web`.
2. Choose how the frontend reaches your backend:
   - **Serverless Proxy (Recommended when backend is HTTP-only)**: Set `BACKEND_ORIGIN=http://your-server-ip:8787` in Vercel Environment Variables; requests to `/api/*` are proxied server-side with zero CORS or Mixed-Content issues.
   - **Direct HTTPS**: Set `VITE_API_BASE_URL=https://api.your-domain.com` and add your Vercel URL to `CORS_ORIGINS` on the backend.
3. **Automated Releases**: Pushing a `v*` tag or publishing a GitHub Release runs [.github/workflows/release.yml](.github/workflows/release.yml) to build GHCR Docker images, Electron installers (Win/macOS/Linux), and the Vercel bundle (plus automatic Vercel deployment when `VERCEL_TOKEN`, `VERCEL_ORG_ID`, and `VERCEL_PROJECT_ID` repository secrets are configured).

---

## Local Development & Testing

```sh
# 1. Install workspace dependencies
pnpm install

# 2. Run Python backend & scraper bridge unit tests (Python 3.12)
python3.12 -m venv .venv
.venv/bin/pip install -r apps/server/requirements.txt
pnpm test:server
PYTHONPATH=services/ticket-scraper .venv/bin/python -m unittest discover -s services/ticket-scraper -v

# 3. Start Web dev server
pnpm build:shared
pnpm dev:web

# 4. Start Electron in dev mode (in a second terminal)
VITE_DEV_SERVER_URL=http://localhost:5173 pnpm --filter @farewatch/desktop dev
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
