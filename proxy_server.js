// proxy-server.js  —  后端：控制 API + 真实 HTTP 代理
// 运行: node proxy-server.js
// 依赖: npm install express http-proxy-middleware

const express = require('express');
const { createProxyMiddleware } = require('http-proxy-middleware');
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const app = express();
app.use(express.json());
app.use(express.static(__dirname));   // 提供 index.html

// ---------- 状态 ----------
let services = [];
let selectedService = null;
let proxyPort = 8080;
let proxyServer = null;
let proxyRunning = false;

// Per-server model tracking for change detection
const serverModels = new Map(); // "serverIp:port" -> Set of model names

const SERVER_JSON = path.join(__dirname, 'server.json');

function saveServerJson() {
  const data = {
    proxyPort,
    selectedService: selectedService ? {
      serverIp: selectedService.serverIp,
      port: selectedService.port,
      model: selectedService.model
    } : null,
    services: services.map(s => ({
      serverIp: s.serverIp, port: s.port, model: s.model, status: s.status
    }))
  };
  fs.writeFileSync(SERVER_JSON, JSON.stringify(data, null, 2), 'utf-8');
}

function parseProperties(content) {
  // Remove UTF-8 BOM if present
  content = content.replace(/^\uFEFF/, '');
  const lines = content.split(/\r?\n/);
  const result = [];
  for (let line of lines) {
    line = line.trim();
    if (!line || line.startsWith('#')) continue;
    try {
      const url = new URL(line);
      const serverIp = url.hostname;
      const port = parseInt(url.port, 10);
      if (serverIp && !isNaN(port) && port > 0 && port <= 65535) {
        result.push({ serverIp, port });
      }
    } catch (_) { /* skip invalid lines */ }
  }
  return result;
}

// ---------- 真实代理服务器 ----------
function stopProxyServer(cb) {
  if (proxyServer) {
    proxyServer.close(() => {
      console.log('[proxy] 代理已停止');
      proxyServer = null;
      proxyRunning = false;
      if (cb) cb();
    });
  } else {
    proxyRunning = false;
    if (cb) cb();
  }
}

function createProxyServer(target, port, cb) {
  const targetUrl = `http://${target.serverIp}:${target.port}`;
  console.log(`[proxy] 启动代理: 0.0.0.0:${port} → ${targetUrl} (model: ${target.model})`);

  const proxyMiddleware = createProxyMiddleware({
    target: targetUrl,
    changeOrigin: true,
    onError: (err, req, res) => {
      console.error('[proxy] 转发错误:', err.message);
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Proxy error', detail: err.message }));
      }
    },
    onProxyReq: (proxyReq, req) => {
      console.log(`[proxy] ${req.method} ${req.url} → ${targetUrl}${req.url}`);
    }
  });

  const server = http.createServer((req, res) => proxyMiddleware(req, res));

  server.listen(port, '0.0.0.0', () => {
    console.log(`[proxy] ✅ 代理服务已监听 0.0.0.0:${port}`);
    proxyServer = server;
    proxyRunning = true;
    if (cb) cb(null);
  });

  server.on('error', (err) => {
    console.error('[proxy] 启动失败:', err.message);
    proxyRunning = false;
    if (cb) cb(err);
  });
}

function startProxyServer(target, port, cb) {
  if (proxyServer) {
    stopProxyServer(() => createProxyServer(target, port, cb));
  } else {
    createProxyServer(target, port, cb);
  }
}

// ---------- 模型变更检测 ----------
async function refreshAllServerModels() {
  // Collect unique servers (deduplicate by serverIp:port)
  const seen = new Set();
  const baseServices = services.map(s => `${s.serverIp}:${s.port}`).filter(k => !seen.has(k) && seen.add(k)).map(key => {
    const [ip, port] = key.split(':');
    return { serverIp: ip, port: parseInt(port) };
  });

  let changed = false;
  for (const s of baseServices) {
    const models = await fetchModels(s.serverIp, s.port);
    const key = `${s.serverIp}:${s.port}`;
    const prev = serverModels.get(key);
    if (!models || !prev) {
      // new or lost
      serverModels.set(key, models ? new Set(models) : new Set());
      changed = true;
      continue;
    }
    const curr = new Set(models);
    if (new Set([...curr.keys()].sort()).toString() !== new Set([...prev.keys()].sort()).toString()) {
      serverModels.set(key, curr);
      changed = true;

      // Remove old entries for models that no longer exist
      const oldSet = prev;
      services = services.filter(svc => !(svc.serverIp === s.serverIp && svc.port === s.port && !curr.has(svc.model)));

      // Add new entries for newly available models
      const existingModels = new Set(services.filter(svc => svc.serverIp === s.serverIp && svc.port === s.port).map(svc => svc.model));
      for (const model of curr) {
        if (!existingModels.has(model)) {
          const idx = services.filter(s => s.serverIp === s.serverIp && !!(s.serverIp === s.serverIp)).length;
          services.push({ serverIp: s.serverIp, port: s.port, model, status: 'untested', id: `svc-${Date.now()}-${idx}` });
        }
      }
    }
  }

  const accessible = services.filter(s => s.status !== 'unavailable');
  if (accessible.length !== services.length) {
    services = accessible;
    saveServerJson();
  }

  return changed;
}

// ---------- 控制 API ----------
async function fetchModels(serverIp, port) {
  const url = `http://${serverIp}:${port}/api/tags`;
  try {
    const resp = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!resp.ok) return null;
    const data = await resp.json();
    return (data.models || []).map(m => m.name);
  } catch (e) {
    console.error(`[fetchModels] ${serverIp}:${port} 失败:`, e.message);
    return null;
  }
}

app.post('/api/import', async (req, res) => {
  const { content, fileName } = req.body;
  if (!content) return res.status(400).json({ error: '缺少文件内容' });
  const baseServices = parseProperties(content);
  if (!baseServices.length) return res.status(400).json({ error: '未解析到有效服务' });

  // Fetch /api/tags from each server and expand into per-model entries.
  // Only keep servers that are actually reachable; unreachable ones are dropped.
  const allServices = [];
  let skipped = 0;
  for (const s of baseServices) {
    const models = await fetchModels(s.serverIp, s.port);
    if (!models || !models.length) { skipped++; continue; }
    const valid = models.filter(m => !m.toLowerCase().includes('cloud'));
    allServices.push(...valid.map((model, i) => ({
      serverIp: s.serverIp, port: s.port, model, status: 'untested',
      id: `svc-${Date.now()}-${i}`
    })));
  }

  services = allServices;
  if (!services.length) return res.status(400).json({ error: '未找到可用模型' });

  selectedService = null;
  saveServerJson();
  const suffix = skipped > 0 ? `（${skipped} 个不可达已跳过）` : '';
  res.json({ success: true, services, fileName, skipCount: skipped, skipSuffix: suffix || '' });
});

app.get('/api/status', (req, res) => {
  // Filter out unavailable entries from previous tests
  const accessible = services.filter(s => s.status !== 'unavailable');
  if (accessible.length !== services.length) {
    services = accessible;
    saveServerJson();
  }
  res.json({ proxyRunning, proxyPort, selectedService, services: accessible });
});

app.post('/api/test', async (req, res) => {
  if (!services.length) return res.status(400).json({ error: '没有服务' });

  for (const svc of services) {
    if (svc.status === 'unreachable') {
      // Skip unreachable entries — user should re-import or scan first
      continue;
    }
    svc.status = 'testing';
    const url = `http://${svc.serverIp}:${svc.port}/api/chat`;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: svc.model,
          messages: [{ role: 'user', content: 'ping' }],
          stream: false
        }),
        signal: controller.signal
      });
      clearTimeout(timer);
      if (!resp.ok) {
        svc.status = 'unavailable';
      } else {
        const data = await resp.json();
        svc.status = (data && data.message && data.message.content) ? 'available' : 'unavailable';
      }
    } catch (e) {
      svc.status = 'unavailable';
    }
  }
  saveServerJson();
  const accessible = services.filter(s => s.status !== 'unavailable');
  if (accessible.length !== services.length) {
    services = accessible;
    saveServerJson();
  }
  res.json({ success: true, services: accessible });
});

app.post('/api/proxy/start', (req, res) => {
  const { serviceId, port } = req.body;
  const svc = services.find(s => s.id === serviceId);
  if (!svc) return res.status(404).json({ error: '服务不存在' });

  if (port) proxyPort = port;
  selectedService = svc;

  startProxyServer(svc, proxyPort, (err) => {
    if (err) return res.status(500).json({ error: '代理启动失败', detail: err.message });
    saveServerJson();
    res.json({
      success: true, proxyPort, target: svc,
      message: `代理已启动: 0.0.0.0:${proxyPort} → ${svc.serverIp}:${svc.port}`
    });
  });
});

app.post('/api/proxy/stop', (req, res) => {
  stopProxyServer(() => {
    selectedService = null;
    saveServerJson();
    res.json({ success: true, message: '代理已停止' });
  });
});

app.post('/api/port', (req, res) => {
  const { port } = req.body;
  if (!port || port < 1 || port > 65535) return res.status(400).json({ error: '端口无效' });
  proxyPort = port;
  saveServerJson();
  res.json({ success: true, proxyPort });
});

// ---------- Fetch Ollama (Shodan scrape → ollama.properties) ----------
app.post('/api/fetch-ollama', (req, res) => {
  const cookie = process.env.polito;
  if (!cookie) return res.status(400).json({ error: '缺少环境变量 polito（Shodan 认证 cookie）' });

  const scriptPath = path.join(__dirname, 'get_ollama.js');
  if (!fs.existsSync(scriptPath)) {
    return res.status(500).json({ error: 'get_ollama.js 不存在，请先安装 puppeteer 并创建该文件' });
  }

  const child = spawn('node', [scriptPath], {
    env: { ...process.env, polito: cookie },
    stdio: ['inherit', 'pipe', 'pipe'],
  });

  let stderr = '';
  child.stderr.on('data', (buf) => { stderr += buf; });

  child.on('close', async (code) => {
    const propertiesFile = path.join(__dirname, 'ollama.properties');
    if (code !== 0 || !fs.existsSync(propertiesFile)) {
      res.json({ success: false, error: `脚本退出码 ${code}: ${stderr}` });
      return;
    }

    const content = fs.readFileSync(propertiesFile, 'utf8');
    const baseServices = parseProperties(content);
    if (!baseServices.length) {
      return res.json({ success: true, message: '已生成 ollama.properties，但未解析到有效服务', services: [], needsScan: true });
    }

    // Auto-import from ollama.properties and scan models immediately
    const allServices = [];
    let scanned = 0, failed = 0;
    for (const s of baseServices) {
      try {
        const models = await fetchModels(s.serverIp, s.port);
        if (!models || !models.length) { failed++; continue; }
        const valid = models.filter(m => !m.toLowerCase().includes('cloud'));
        allServices.push(...valid.map((model, i) => ({
          serverIp: s.serverIp, port: s.port, model, status: 'untested',
          id: `svc-${Date.now()}-${scanned}-${i}`
        })));
        scanned++;
      } catch (_) { failed++; }
    }

    services = allServices;
    selectedService = null;
    saveServerJson();

    res.json({ success: true, message: `已获取 ${baseServices.length} 个服务器（${scanned} 个可达，${failed} 个不可达）`, services, needsScan: failed > 0 });
  });
});

// ---------- Scan models for all IPs in ollama.properties ----------
app.post('/api/scan-models', async (req, res) => {
  const propertiesFile = path.join(__dirname, 'ollama.properties');
  if (!fs.existsSync(propertiesFile)) return res.status(400).json({ error: 'ollama.properties 不存在，请先 Fetch Ollama' });

  const content = fs.readFileSync(propertiesFile, 'utf8');
  const baseServices = parseProperties(content);
  if (!baseServices.length) return res.status(400).json({ error: '未解析到有效服务' });

  // Scan each server in parallel with longer timeout (10s)
  const allServices = [];
  let scanned = 0, failed = 0;
  for (const s of baseServices) {
    try {
      const models = await fetchModels(s.serverIp, s.port);
      if (!models || !models.length) { failed++; continue; }
      const valid = models.filter(m => !m.toLowerCase().includes('cloud'));
      allServices.push(...valid.map((model, i) => ({
        serverIp: s.serverIp, port: s.port, model, status: 'untested',
        id: `svc-${Date.now()}-${scanned}-${i}`
      })));
      scanned++;
    } catch (_) { failed++; }
  }

  services = allServices;
  selectedService = null;
  saveServerJson();

  res.json({ success: true, scanned, failed, total: allServices.length });
});

// ---------- 启动控制 API ----------
const API_PORT = 3000;
app.listen(API_PORT, () => {
  console.log(`\n========================================`);
  console.log(`Ollama 代理管理器后端已启动`);
  console.log(`控制 API:   http://localhost:${API_PORT}`);
  console.log(`前端界面:   http://localhost:${API_PORT}/`);
  console.log(`========================================\n`);
});