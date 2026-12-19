// ---------- 调用后端 API ----------
const API_BASE = 'http://localhost:3000';

async function apiStartProxy(serviceId, port) {
  const resp = await fetch(`${API_BASE}/api/proxy/start`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ serviceId, port })
  });
  return resp.json();
}

async function apiStopProxy() {
  const resp = await fetch(`${API_BASE}/api/proxy/stop`, { method: 'POST' });
  return resp.json();
}

async function apiImport(content, fileName) {
  const resp = await fetch(`${API_BASE}/api/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content, fileName })
  });
  return resp.json();
}

async function apiTest() {
  const resp = await fetch(`${API_BASE}/api/test`, { method: 'POST' });
  return resp.json();
}

async function apiStatus() {
  const resp = await fetch(`${API_BASE}/api/status`);
  return resp.json();
}

// 双击服务 → 调用后端启动真实代理
window.setActiveService = async function(serviceId) {
  const port = parseInt(document.getElementById('proxyPort').value, 10) || 8080;
  const result = await apiStartProxy(serviceId, port);
  if (result.success) {
    // 更新 UI：代理运行中
    document.getElementById('proxyDot').classList.add('running');
    document.getElementById('proxyStatusLabel').textContent =
      `本地代理服务：运行中（端口 ${result.proxyPort}）`;
    document.getElementById('proxyDetail').textContent =
      `转发目标 → ${result.target.serverIp}:${result.target.port} (${result.target.model})`;
    document.getElementById('stopProxyBtn').disabled = false;
    setMessage(`✅ 代理已启动：${result.proxyPort} → ${result.target.serverIp}:${result.target.port}`);
  } else {
    setMessage(`❌ 代理启动失败：${result.error}`, true);
  }
  renderServiceTable();
};

// 停止代理
document.getElementById('stopProxyBtn').addEventListener('click', async () => {
  const result = await apiStopProxy();
  if (result.success) {
    document.getElementById('proxyDot').classList.remove('running');
    document.getElementById('proxyStatusLabel').textContent = '本地代理服务：已停止';
    document.getElementById('proxyDetail').textContent = '双击下方任一 Ollama 服务 → 重新启动本地代理';
    document.getElementById('stopProxyBtn').disabled = true;
    setMessage('⏹ 代理已停止');
  }
});