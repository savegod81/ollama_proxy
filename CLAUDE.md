# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Ollama Proxy Manager — a Node.js application that manages multiple remote Ollama instances and forwards local requests to them via an HTTP proxy. It consists of:
- **Backend API** (`proxy_server.js`): Express server (port 3000) providing service import, health testing, and proxy control endpoints
- **Frontend UI** (`index.html`): Single-page web app for importing service configs, testing availability, and managing the local proxy
- **State persistence** (`server.json`): Stores current proxy port, selected service, and service list with test results

**Note**: `package.json` declares `"main": "ollama_proxy.js"` but that file contains browser-side JavaScript (references `window`, `document.getElementById`). The actual Node.js entry point is `proxy_server.js`. Run with `node proxy_server.js`.

## How to Develop

```bash
# Start the app
node proxy_server.js

# Install dependencies
npm install
```

No tests exist yet. The project uses Express 5 and http-proxy-middleware as its only runtime dependencies.

## Architecture

### Two-server model

The process runs two servers simultaneously:
1. **Control API** on port 3000 (Express) — serves the static `index.html` and exposes REST endpoints
2. **HTTP proxy** on a configurable port (default 8080) — forward-proxy to one Ollama instance at a time, built with `http-proxy-middleware`

### API Endpoints

| Endpoint | Method | Purpose |
|---|---|---|
| `/api/import` | POST | Import a `.properties` file (format: `serverIp:port:model`). Populates the service list. |
| `/api/status` | GET | Current state: proxy running?, port, selected service, all services with test status. |
| `/api/test` | POST | Ping every imported service at `/api/chat` with a "ping" message (5s timeout). Updates status to `available`/`unavailable`. |
| `/api/proxy/start` | POST | Start (or switch) the local HTTP proxy to forward to the given service. Accepts `{ serviceId, port? }`. |
| `/api/proxy/stop` | POST | Stop the forwarding proxy and clear selection. |
| `/api/port` | POST | Update the default proxy port. Accepts `{ port }`. |

### State Flow

1. User imports a properties file (or edits `server.json` directly) → `services` populated
2. Click "Batch Test" → each service is hit with a test chat request → status updated
3. Double-click a row → HTTP proxy starts on the configured local port, forwarding all requests to that Ollama instance
4. State is persisted to `server.json` after every mutation

### Key Patterns in Code

- **Single file server**: All routes and the proxy logic live in `proxy_server.js`. No route controllers, middleware, or model layer — it's intentionally flat.
- **Proxy lifecycle**: `createProxyServer()` builds an Express app wrapping `http-proxy-middleware` on a raw `http.Server`. `stopProxyServer()` tears down and nulls the server handle. Only one proxy target at a time (switching stops the old one first).
- **Properties parser** (`parseProperties()`): Parses each line as a full URL via `new URL(...)`, extracting hostname and port. Blank lines and lines starting with `#` are skipped. During import, `/api/tags` is called on every server to discover all available models — each model becomes its own row entry.
- **Frontend**: Self-contained in `index.html` — CSS inline, JS inline. The separate `ollama_proxy.js` contains client-side helper functions (`setActiveService`, `apiStopProxy`, etc.) that **overlap** with the inline script in `index.html`. Both define the same functions — one is likely a working copy of code that ended up inlined. It is not referenced as a `<script src>` tag currently.

### Data Format (.properties)

```
http://server_ip:port/
http://192.168.1.10:11434/
http://10.0.0.5:11434/
```

Each line is a full URL `http://IP:PORT/`. Blank lines and lines starting with `#` are skipped. Model names are fetched from each server's `/api/tags` endpoint — every available model becomes its own service entry, so users can proxy to a specific model individually.

### server.json Schema

```json
{
  "proxyPort": 8080,
  "selectedService": { "serverIp": "...", "port": 11434, "model": "..." },
  "services": [{ "serverIp": "...", "port": 11434, "model": "...", "status": "available" }]
}
```
