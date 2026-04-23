const http = require('http');
const { WebSocketServer, WebSocket } = require('ws');
const { execFile, spawn: spawnChild } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const PLUGIN_PROXY_PREFIX = '/api/plugins/preview/rpc/proxy';
const PLUGIN_WS_PREFIX = '/plugin-ws/preview';
const PREVIEW_WS_BOOTSTRAP_TYPE = 'preview-proxy-connect';

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function normalizeHostname(hostname) {
  return String(hostname || '').trim().replace(/^\[|\]$/g, '').toLowerCase();
}

function isAllowedPreviewHostname(hostname) {
  const normalized = normalizeHostname(hostname);
  if (!normalized) {
    return true;
  }

  if (
    normalized === 'localhost'
    || normalized === '::1'
    || normalized === '127.0.0.1'
    || normalized === 'host.docker.internal'
    || normalized.endsWith('.local')
  ) {
    return true;
  }

  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(normalized)) {
    return false;
  }

  const octets = normalized.split('.').map((part) => Number(part));
  if (octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return false;
  }

  return (
    octets[0] === 10
    || octets[0] === 127
    || (octets[0] === 192 && octets[1] === 168)
    || (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31)
    || (octets[0] === 169 && octets[1] === 254)
  );
}

function decodeTarget(target) {
  try {
    return Buffer.from(String(target || ''), 'base64url').toString('utf8');
  } catch {
    return null;
  }
}

function resolvePreviewTarget(encodedTarget) {
  const decoded = decodeTarget(encodedTarget);
  if (!decoded) {
    return { error: 'Invalid preview target.' };
  }

  let targetUrl;
  try {
    targetUrl = new URL(decoded);
  } catch {
    return { error: 'Invalid preview URL.' };
  }

  if (!['http:', 'https:'].includes(targetUrl.protocol)) {
    return { error: 'Only http or https preview targets are supported.' };
  }

  if (!isAllowedPreviewHostname(targetUrl.hostname)) {
    return { error: 'Preview proxy only supports local or private network targets.' };
  }

  return { targetUrl };
}

function resolvePreviewSocketTarget(rawUrl) {
  let targetUrl;
  try {
    targetUrl = new URL(rawUrl);
  } catch {
    return { error: 'Invalid preview WebSocket URL.' };
  }

  if (!['ws:', 'wss:'].includes(targetUrl.protocol)) {
    return { error: 'Only ws or wss preview targets are supported.' };
  }

  if (!isAllowedPreviewHostname(targetUrl.hostname)) {
    return { error: 'Preview WebSocket proxy only supports local or private network targets.' };
  }

  return {
    upstreamUrl: targetUrl.toString(),
    origin: `${targetUrl.protocol === 'wss:' ? 'https:' : 'http:'}//${targetUrl.host}`,
  };
}

function buildProxyPrefix(encodedTarget) {
  return `${PLUGIN_PROXY_PREFIX}/${encodedTarget}`;
}

function appendTokenToPath(pathWithQuery = '', token = '') {
  if (!token) {
    return pathWithQuery;
  }

  const [pathPart, hashPart = ''] = String(pathWithQuery || '').split('#');
  const separator = pathPart.includes('?') ? '&' : '?';
  const withToken = `${pathPart}${separator}token=${encodeURIComponent(token)}`;
  return hashPart ? `${withToken}#${hashPart}` : withToken;
}

function rewriteLocationHeader(location, upstreamUrl, targetUrl, proxyPrefix, token) {
  if (!location) {
    return null;
  }

  try {
    const resolved = new URL(location, upstreamUrl);
    if (resolved.origin !== targetUrl.origin) {
      return resolved.toString();
    }

    const path = `${resolved.pathname || '/'}${resolved.search || ''}${resolved.hash || ''}`;
    return appendTokenToPath(`${proxyPrefix}${path}`, token);
  } catch {
    if (location.startsWith('/')) {
      return appendTokenToPath(`${proxyPrefix}${location}`, token);
    }
    return location;
  }
}

function shouldTreatAsText(contentType = '') {
  const normalized = String(contentType || '').toLowerCase();
  return normalized.startsWith('text/')
    || normalized.includes('json')
    || normalized.includes('javascript')
    || normalized.includes('ecmascript')
    || normalized.includes('xml')
    || normalized.includes('svg');
}

function rewriteRootRelativeReferences(text, proxyPrefix, token) {
  const prefixed = appendTokenToPath(`${proxyPrefix}/`, token);
  const replacements = [
    [/(<(?:script|img|iframe|source|track)\b[^>]*\bsrc=["'])\/(?!\/|api\/plugins\/preview\/rpc\/proxy\/)/gi, `$1${prefixed}`],
    [/(<(?:link|a)\b[^>]*\bhref=["'])\/(?!\/|api\/plugins\/preview\/rpc\/proxy\/)/gi, `$1${prefixed}`],
    [/((?:action|poster|content)=["'])\/(?!\/|api\/plugins\/preview\/rpc\/proxy\/)/gi, `$1${prefixed}`],
    [/(url\((['"]?))\/(?!\/|api\/plugins\/preview\/rpc\/proxy\/)/gi, `$1${prefixed}`],
    [/(from\s*["'])\/(?!\/|api\/plugins\/preview\/rpc\/proxy\/)/g, `$1${prefixed}`],
    [/(import\(\s*["'])\/(?!\/|api\/plugins\/preview\/rpc\/proxy\/)/g, `$1${prefixed}`],
    [/(new URL\(\s*["'])\/(?!\/|api\/plugins\/preview\/rpc\/proxy\/)/g, `$1${prefixed}`],
    [/(fetch\(\s*["'])\/(?!\/|api\/plugins\/preview\/rpc\/proxy\/)/g, `$1${prefixed}`],
    [/(EventSource\(\s*["'])\/(?!\/|api\/plugins\/preview\/rpc\/proxy\/)/g, `$1${prefixed}`],
    [/(["'`])\/(@vite\/|@id\/|@fs\/|src\/|node_modules\/|@react-refresh|__vite_ping|vite\.svg|favicon[^"'`\s)]*)/g, `$1${appendTokenToPath(`${proxyPrefix}/$2`, token)}`],
  ];

  return replacements.reduce((value, [pattern, replacement]) => value.replace(pattern, replacement), text);
}

function buildPreviewBridge({ encodedTarget, proxyPrefix, targetOrigin, token }) {
  const bridgeConfig = JSON.stringify({
    targetOrigin,
    proxyPrefix,
    wsProxyPath: PLUGIN_WS_PREFIX,
    wsBootstrapType: PREVIEW_WS_BOOTSTRAP_TYPE,
    token: token || '',
  });

  return `<script>
(function () {
  const config = ${bridgeConfig};
  const targetOrigin = new URL(config.targetOrigin);
  const localHosts = new Set(['localhost', '127.0.0.1', '::1', 'host.docker.internal']);

  function appendToken(value) {
    if (!config.token) return value;
    const [pathPart, hashPart = ''] = String(value || '').split('#');
    const separator = pathPart.includes('?') ? '&' : '?';
    const withToken = pathPart + separator + 'token=' + encodeURIComponent(config.token);
    return hashPart ? withToken + '#' + hashPart : withToken;
  }

  function isPrivateHost(hostname) {
    const normalized = String(hostname || '').trim().replace(/^\\[|\\]$/g, '').toLowerCase();
    if (!normalized) return true;
    if (localHosts.has(normalized) || normalized.endsWith('.local')) return true;
    if (!/^\\d{1,3}(?:\\.\\d{1,3}){3}$/.test(normalized)) return false;
    const octets = normalized.split('.').map((part) => Number(part));
    if (octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
    return octets[0] === 10
      || octets[0] === 127
      || (octets[0] === 192 && octets[1] === 168)
      || (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31)
      || (octets[0] === 169 && octets[1] === 254);
  }

  var isExternalAccess = targetOrigin.host !== window.location.host;

  function rewriteHttpUrl(value) {
    try {
      const original = new URL(value, window.location.href);
      if (original.origin === window.location.origin && original.pathname.startsWith(config.proxyPrefix + '/')) {
        return appendToken(original.pathname + original.search + original.hash);
      }
      if (original.origin === targetOrigin.origin) {
        return appendToken(config.proxyPrefix + original.pathname + original.search + original.hash);
      }
      if (isExternalAccess && original.origin === window.location.origin
          && !original.pathname.startsWith('/api/') && !original.pathname.startsWith('/plugin-ws/')) {
        return appendToken(config.proxyPrefix + original.pathname + original.search + original.hash);
      }
      if (!/^[a-zA-Z][a-zA-Z\\d+\\-.]*:/.test(String(value || '')) && String(value || '').startsWith('/')) {
        return appendToken(config.proxyPrefix + value);
      }
    } catch {
      if (typeof value === 'string' && value.startsWith('/')) {
        return appendToken(config.proxyPrefix + value);
      }
    }
    return value;
  }

  function resolveWsRoute(value) {
    try {
      const original = new URL(value, window.location.href);
      if (original.protocol === 'http:' || original.protocol === 'https:') {
        original.protocol = original.protocol === 'https:' ? 'wss:' : 'ws:';
      }
      const sameTargetHost = original.host === targetOrigin.host;
      const samePageHost = original.host === window.location.host;
      const shouldProxy = ['ws:', 'wss:'].includes(original.protocol) && (sameTargetHost || samePageHost || isPrivateHost(original.hostname));
      if (!shouldProxy) {
        return null;
      }
      var upstreamUrl = original.toString();
      if (samePageHost && !sameTargetHost) {
        var remapped = new URL(original.toString());
        remapped.protocol = targetOrigin.protocol === 'https:' ? 'wss:' : 'ws:';
        remapped.host = targetOrigin.host;
        upstreamUrl = remapped.toString();
      }
      const base = (window.location.protocol === 'https:' ? 'wss://' : 'ws://') + window.location.host;
      const authQuery = config.token ? '?token=' + encodeURIComponent(config.token) : '';
      return {
        proxyUrl: base + config.wsProxyPath + authQuery,
        upstreamUrl: upstreamUrl,
      };
    } catch {
      return null;
    }
  }

  const nativeFetch = window.fetch;
  if (nativeFetch) {
    window.fetch = function patchedFetch(input, init) {
      if (typeof input === 'string') {
        return nativeFetch.call(this, rewriteHttpUrl(input), init);
      }
      if (input instanceof Request) {
        return nativeFetch.call(this, new Request(rewriteHttpUrl(input.url), input), init);
      }
      return nativeFetch.call(this, input, init);
    };
  }

  if (window.XMLHttpRequest && window.XMLHttpRequest.prototype) {
    const originalOpen = window.XMLHttpRequest.prototype.open;
    window.XMLHttpRequest.prototype.open = function patchedOpen(method, url, ...rest) {
      return originalOpen.call(this, method, rewriteHttpUrl(url), ...rest);
    };
  }

  if (window.EventSource) {
    const NativeEventSource = window.EventSource;
    window.EventSource = function PatchedEventSource(url, eventSourceConfig) {
      return new NativeEventSource(rewriteHttpUrl(url), eventSourceConfig);
    };
    window.EventSource.prototype = NativeEventSource.prototype;
  }

  if (window.WebSocket) {
    const NativeWebSocket = window.WebSocket;
    window.WebSocket = function PatchedWebSocket(url, protocols) {
      const route = resolveWsRoute(url);
      if (!route) {
        return protocols !== undefined ? new NativeWebSocket(url, protocols) : new NativeWebSocket(url);
      }

      const socket = protocols !== undefined
        ? new NativeWebSocket(route.proxyUrl, protocols)
        : new NativeWebSocket(route.proxyUrl);

      socket.addEventListener('open', function bootstrapPreviewSocket() {
        socket.send(JSON.stringify({
          __previewProxy: true,
          type: config.wsBootstrapType,
          url: route.upstreamUrl,
        }));
      }, { once: true });

      return socket;
    };
    window.WebSocket.prototype = NativeWebSocket.prototype;
    window.WebSocket.CONNECTING = NativeWebSocket.CONNECTING;
    window.WebSocket.OPEN = NativeWebSocket.OPEN;
    window.WebSocket.CLOSING = NativeWebSocket.CLOSING;
    window.WebSocket.CLOSED = NativeWebSocket.CLOSED;
  }
})();
</script>`;
}

function injectPreviewBridge(html, bridge) {
  if (/<head[^>]*>/i.test(html)) {
    return html.replace(/<head([^>]*)>/i, `<head$1>${bridge}`);
  }

  if (/<body[^>]*>/i.test(html)) {
    return html.replace(/<body([^>]*)>/i, `<body$1>${bridge}`);
  }

  return `${bridge}${html}`;
}

function rewritePreviewText(text, { contentType, proxyPrefix, encodedTarget, targetUrl, token }) {
  let output = String(text ?? '');
  output = output.split(targetUrl.origin).join(proxyPrefix);
  output = rewriteRootRelativeReferences(output, proxyPrefix, token);

  if (String(contentType || '').toLowerCase().includes('text/html')) {
    output = injectPreviewBridge(output, buildPreviewBridge({
      encodedTarget,
      proxyPrefix,
      targetOrigin: targetUrl.origin,
      token,
    }));
  }

  return output;
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(chunk);
  }
  return chunks.length > 0 ? Buffer.concat(chunks) : null;
}

function buildProxyRequestHeaders(req, targetUrl, bodyBuffer) {
  const headers = {};

  for (const [key, value] of Object.entries(req.headers || {})) {
    if (value == null) continue;

    const normalized = key.toLowerCase();
    if ([
      'host',
      'connection',
      'content-length',
      'authorization',
      'cookie',
      'origin',
      'referer',
      'x-forwarded-for',
      'x-forwarded-host',
      'x-forwarded-proto',
    ].includes(normalized)) {
      continue;
    }

    headers[normalized] = value;
  }

  headers.host = targetUrl.host;
  headers['accept-encoding'] = 'identity';
  headers.origin = targetUrl.origin;
  headers.referer = targetUrl.origin;

  if (bodyBuffer) {
    headers['content-length'] = String(bodyBuffer.length);
  }

  return headers;
}

async function handlePreviewProxy(req, res, urlObj) {
  const trimmedPath = urlObj.pathname.replace(/^\/proxy\//, '');
  const segments = trimmedPath.split('/').filter(Boolean);
  const encodedTarget = segments.shift();
  if (!encodedTarget) {
    sendJson(res, 400, { error: 'Missing preview target.' });
    return;
  }

  const { targetUrl, error } = resolvePreviewTarget(encodedTarget);
  if (!targetUrl) {
    sendJson(res, 400, { error });
    return;
  }

  const proxyPrefix = buildProxyPrefix(encodedTarget);
  const token = urlObj.searchParams.get('token') || '';
  const upstreamUrl = new URL(targetUrl.toString());
  upstreamUrl.pathname = segments.length > 0 ? `/${segments.join('/')}` : '/';

  const upstreamSearch = new URLSearchParams(urlObj.searchParams);
  upstreamSearch.delete('token');
  upstreamUrl.search = upstreamSearch.toString() ? `?${upstreamSearch.toString()}` : '';
  upstreamUrl.hash = '';

  const bodyBuffer = ['GET', 'HEAD'].includes(req.method) ? null : await readBody(req);
  const requestHeaders = buildProxyRequestHeaders(req, targetUrl, bodyBuffer);

  try {
    const upstreamResponse = await fetch(upstreamUrl.toString(), {
      method: req.method,
      headers: requestHeaders,
      body: bodyBuffer || undefined,
      redirect: 'manual',
    });

    const contentType = upstreamResponse.headers.get('content-type') || '';
    const locationHeader = rewriteLocationHeader(
      upstreamResponse.headers.get('location'),
      upstreamUrl,
      targetUrl,
      proxyPrefix,
      token
    );

    res.statusCode = upstreamResponse.status;
    res.setHeader('Cache-Control', 'no-store');

    upstreamResponse.headers.forEach((value, key) => {
      const normalized = key.toLowerCase();
      if ([
        'content-length',
        'content-encoding',
        'transfer-encoding',
        'x-frame-options',
        'content-security-policy',
        'content-security-policy-report-only',
        'location',
        'set-cookie',
      ].includes(normalized)) {
        return;
      }
      res.setHeader(key, value);
    });

    if (locationHeader) {
      res.setHeader('Location', locationHeader);
    }

    if (!shouldTreatAsText(contentType)) {
      const buffer = Buffer.from(await upstreamResponse.arrayBuffer());
      res.setHeader('Content-Length', String(buffer.length));
      res.end(buffer);
      return;
    }

    const rawText = await upstreamResponse.text();
    const rewritten = rewritePreviewText(rawText, {
      contentType,
      proxyPrefix,
      encodedTarget,
      targetUrl,
      token,
    });

    res.setHeader('Content-Length', String(Buffer.byteLength(rewritten)));
    res.end(rewritten);
  } catch (fetchError) {
    sendJson(res, 502, {
      error: 'Failed to reach preview target.',
      details: fetchError instanceof Error ? fetchError.message : String(fetchError),
      target: upstreamUrl.toString(),
    });
  }
}

// ==================== Cloudflare Tunnel Management ====================

const CF_CONFIG_PATH = path.join(os.homedir(), '.claude-code-ui', 'preview-cf-config.json');
const CF_API_BASE = 'https://api.cloudflare.com/client/v4';

const activeTunnels = new Map(); // port -> { process, url, mode, hostname, dnsRecordId }
let namedTunnelProcess = null;

function loadCfConfig() {
  try {
    if (fs.existsSync(CF_CONFIG_PATH)) {
      return JSON.parse(fs.readFileSync(CF_CONFIG_PATH, 'utf8'));
    }
  } catch { /* ignore */ }
  return null;
}

function saveCfConfig(config) {
  const dir = path.dirname(CF_CONFIG_PATH);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(CF_CONFIG_PATH, JSON.stringify(config, null, 2));
}

let cfConfig = loadCfConfig();

async function cfApi(method, apiPath, body) {
  if (!cfConfig?.apiToken) throw new Error('Cloudflare API token not configured');
  const opts = {
    method,
    headers: { 'Authorization': `Bearer ${cfConfig.apiToken}`, 'Content-Type': 'application/json' },
  };
  if (body) opts.body = JSON.stringify(body);
  const res = await fetch(`${CF_API_BASE}${apiPath}`, opts);
  const data = await res.json();
  if (!data.success) {
    throw new Error(`CF API: ${(data.errors || []).map(e => e.message).join(', ')}`);
  }
  return data.result;
}

async function ensureTunnel() {
  if (cfConfig?.tunnelId) {
    try {
      await cfApi('GET', `/accounts/${cfConfig.accountId}/cfd_tunnel/${cfConfig.tunnelId}`);
      return cfConfig.tunnelId;
    } catch { /* tunnel gone, create new */ }
  }
  const tunnelSecret = crypto.randomBytes(32).toString('base64');
  const result = await cfApi('POST', `/accounts/${cfConfig.accountId}/cfd_tunnel`, {
    name: `cloudcli-preview-${Date.now()}`,
    tunnel_secret: tunnelSecret,
    config_src: 'cloudflare',
  });
  cfConfig.tunnelId = result.id;
  saveCfConfig(cfConfig);
  return result.id;
}

async function getTunnelToken(tunnelId) {
  return await cfApi('GET', `/accounts/${cfConfig.accountId}/cfd_tunnel/${tunnelId}/token`);
}

async function updateTunnelIngress(tunnelId) {
  const ingress = [];
  for (const [port, t] of activeTunnels) {
    if (t.mode === 'named') {
      ingress.push({
        hostname: t.hostname,
        service: `http://localhost:${port}`,
        originRequest: { httpHostHeader: `localhost:${port}` },
      });
    }
  }
  ingress.push({ service: 'http_status:404' });
  await cfApi('PUT', `/accounts/${cfConfig.accountId}/cfd_tunnel/${tunnelId}/configurations`, {
    config: { ingress },
  });
}

async function createDnsRecord(subdomain, tunnelId) {
  const result = await cfApi('POST', `/zones/${cfConfig.zoneId}/dns_records`, {
    type: 'CNAME',
    name: subdomain,
    content: `${tunnelId}.cfargotunnel.com`,
    proxied: true,
    comment: 'CloudCLI Preview Tunnel',
  });
  return result.id;
}

async function deleteDnsRecordSafe(recordId) {
  try { await cfApi('DELETE', `/zones/${cfConfig.zoneId}/dns_records/${recordId}`); } catch { /* ignore */ }
}

function startQuickTunnel(port) {
  return new Promise((resolve, reject) => {
    const proc = spawnChild('cloudflared', [
      'tunnel', '--url', `http://localhost:${port}`,
      '--http-host-header', `localhost:${port}`,
    ], { stdio: ['ignore', 'pipe', 'pipe'] });

    let output = '';
    let resolved = false;

    const timeout = setTimeout(() => {
      if (!resolved) { resolved = true; proc.kill(); reject(new Error('Tunnel timeout (30s)')); }
    }, 30000);

    proc.stderr.on('data', (data) => {
      if (resolved) return;
      output += data.toString();
      const match = output.match(/https:\/\/[a-zA-Z0-9-]+\.trycloudflare\.com/);
      if (match) {
        clearTimeout(timeout);
        resolved = true;
        activeTunnels.set(port, { process: proc, url: match[0], mode: 'quick' });
        proc.on('exit', () => activeTunnels.delete(port));
        resolve(match[0]);
      }
    });

    proc.on('error', (err) => {
      clearTimeout(timeout);
      if (!resolved) { resolved = true; reject(new Error(`cloudflared not found: ${err.message}`)); }
    });

    proc.on('exit', (code) => {
      clearTimeout(timeout);
      activeTunnels.delete(port);
      if (!resolved) { resolved = true; reject(new Error(`cloudflared exited (code ${code})`)); }
    });
  });
}

async function startNamedTunnel(port) {
  const tunnelId = await ensureTunnel();
  const hostname = `p${port}.${cfConfig.domain}`;
  const dnsRecordId = await createDnsRecord(hostname, tunnelId);

  activeTunnels.set(port, { process: null, url: `https://${hostname}`, mode: 'named', hostname, dnsRecordId });
  await updateTunnelIngress(tunnelId);
  await restartNamedTunnelProcess(tunnelId);
  return `https://${hostname}`;
}

async function restartNamedTunnelProcess(tunnelId) {
  if (namedTunnelProcess) {
    namedTunnelProcess.kill('SIGTERM');
    namedTunnelProcess = null;
    await new Promise(r => setTimeout(r, 1000));
  }
  const token = await getTunnelToken(tunnelId);

  return new Promise((resolve, reject) => {
    const proc = spawnChild('cloudflared', ['tunnel', 'run', '--token', token], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    namedTunnelProcess = proc;
    let resolved = false;

    const timeout = setTimeout(() => { if (!resolved) { resolved = true; resolve(); } }, 15000);

    proc.stderr.on('data', (data) => {
      if (!resolved && data.toString().includes('Registered tunnel connection')) {
        clearTimeout(timeout); resolved = true; resolve();
      }
    });

    proc.on('error', (err) => {
      clearTimeout(timeout); namedTunnelProcess = null;
      if (!resolved) { resolved = true; reject(new Error(`cloudflared: ${err.message}`)); }
    });

    proc.on('exit', () => { namedTunnelProcess = null; });
  });
}

async function stopTunnel(port) {
  const tunnel = activeTunnels.get(port);
  if (!tunnel) return;

  if (tunnel.mode === 'quick') {
    tunnel.process?.kill('SIGTERM');
  } else if (tunnel.mode === 'named' && tunnel.dnsRecordId) {
    await deleteDnsRecordSafe(tunnel.dnsRecordId);
  }

  activeTunnels.delete(port);

  if (tunnel.mode === 'named') {
    const hasNamed = [...activeTunnels.values()].some(t => t.mode === 'named');
    if (hasNamed && cfConfig?.tunnelId) {
      await updateTunnelIngress(cfConfig.tunnelId);
      await restartNamedTunnelProcess(cfConfig.tunnelId);
    } else if (!hasNamed && namedTunnelProcess) {
      namedTunnelProcess.kill('SIGTERM');
      namedTunnelProcess = null;
    }
  }
}

async function cleanupAllTunnels() {
  const ports = [...activeTunnels.keys()];
  for (const port of ports) await stopTunnel(port);
  if (namedTunnelProcess) { namedTunnelProcess.kill('SIGTERM'); namedTunnelProcess = null; }
}

function checkCloudflared() {
  return new Promise((resolve) => {
    execFile('cloudflared', ['--version'], (err, stdout) => {
      resolve(err ? { installed: false } : { installed: true, version: stdout.trim() });
    });
  });
}

async function handleTunnelRequest(req, res, urlObj) {
  try {
    if (req.method === 'GET' && urlObj.pathname === '/tunnel/check') {
      sendJson(res, 200, await checkCloudflared());
      return;
    }

    if (req.method === 'GET' && urlObj.pathname === '/tunnel/config') {
      sendJson(res, 200, {
        configured: !!(cfConfig?.apiToken && cfConfig?.accountId && cfConfig?.zoneId && cfConfig?.domain),
        domain: cfConfig?.domain || null,
        tunnelId: cfConfig?.tunnelId || null,
      });
      return;
    }

    if (req.method === 'POST' && urlObj.pathname === '/tunnel/config') {
      const body = await readBody(req);
      const data = JSON.parse(body.toString());
      cfConfig = { ...cfConfig, apiToken: data.apiToken, accountId: data.accountId, zoneId: data.zoneId, domain: data.domain };
      saveCfConfig(cfConfig);
      sendJson(res, 200, { ok: true });
      return;
    }

    if (req.method === 'POST' && urlObj.pathname === '/tunnel/start') {
      const body = await readBody(req);
      const { port, mode } = JSON.parse(body.toString());
      if (!port || port < 1 || port > 65535) { sendJson(res, 400, { error: 'Invalid port' }); return; }
      if (activeTunnels.has(port)) { sendJson(res, 200, { url: activeTunnels.get(port).url }); return; }

      const url = mode === 'named' ? await startNamedTunnel(port) : await startQuickTunnel(port);
      sendJson(res, 200, { url });
      return;
    }

    if (req.method === 'POST' && urlObj.pathname === '/tunnel/stop') {
      const body = await readBody(req);
      const { port } = JSON.parse(body.toString());
      await stopTunnel(port);
      sendJson(res, 200, { ok: true });
      return;
    }

    if (req.method === 'GET' && urlObj.pathname === '/tunnel/status') {
      const tunnels = {};
      for (const [port, t] of activeTunnels) tunnels[port] = { url: t.url, mode: t.mode };
      sendJson(res, 200, { tunnels });
      return;
    }

    sendJson(res, 404, { error: 'Not found' });
  } catch (err) {
    sendJson(res, 500, { error: err.message });
  }
}

// ==================== Request Router ====================

function handleRequest(req, res) {
  const urlObj = new URL(req.url, 'http://127.0.0.1');

  if (req.method === 'GET' && urlObj.pathname === '/health') {
    sendJson(res, 200, { ok: true });
    return;
  }

  if (urlObj.pathname.startsWith('/tunnel')) {
    void handleTunnelRequest(req, res, urlObj);
    return;
  }

  if (urlObj.pathname === '/proxy' || urlObj.pathname.startsWith('/proxy/')) {
    void handlePreviewProxy(req, res, urlObj);
    return;
  }

  sendJson(res, 404, { error: 'Not found' });
}

function createUpstreamWsUrl(requestUrl) {
  const urlObj = new URL(requestUrl, 'http://127.0.0.1');
  const trimmedPath = urlObj.pathname.replace(/^\/ws\//, '');
  const segments = trimmedPath.split('/').filter(Boolean);
  const encodedTarget = segments.shift();

  if (!encodedTarget) {
    return { error: 'Missing preview target.' };
  }

  const { targetUrl, error } = resolvePreviewTarget(encodedTarget);
  if (!targetUrl) {
    return { error };
  }

  const upstreamProtocol = targetUrl.protocol === 'https:' ? 'wss:' : 'ws:';
  const upstreamPath = segments.length > 0 ? `/${segments.join('/')}` : '/';
  urlObj.searchParams.delete('token');

  return {
    upstreamUrl: `${upstreamProtocol}//${targetUrl.host}${upstreamPath}${urlObj.search ? urlObj.search : ''}`,
    origin: targetUrl.origin,
  };
}

function startPreviewSocketBridge(clientWs, initialConnection = null) {
  let upstream = null;
  const pendingMessages = [];

  function flushPending() {
    while (pendingMessages.length > 0 && upstream?.readyState === WebSocket.OPEN) {
      const next = pendingMessages.shift();
      upstream.send(next.data, { binary: next.isBinary });
    }
  }

  function connectUpstream(connection) {
    upstream = new WebSocket(connection.upstreamUrl, {
      headers: { origin: connection.origin },
    });

    upstream.on('open', flushPending);
    upstream.on('message', (data, isBinary) => {
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(data, { binary: isBinary });
      }
    });

    upstream.on('close', () => {
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.close();
      }
    });

    upstream.on('error', () => {
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.close(4502, 'Preview upstream error');
      }
    });
  }

  if (initialConnection) {
    connectUpstream(initialConnection);
  }

  clientWs.on('message', (data, isBinary) => {
    if (!upstream) {
      if (isBinary) {
        clientWs.close(4400, 'Invalid preview bootstrap payload');
        return;
      }

      let payload;
      try {
        payload = JSON.parse(data.toString('utf8'));
      } catch {
        clientWs.close(4400, 'Invalid preview bootstrap payload');
        return;
      }

      if (!payload || payload.__previewProxy !== true || payload.type !== PREVIEW_WS_BOOTSTRAP_TYPE || typeof payload.url !== 'string') {
        clientWs.close(4400, 'Missing preview target');
        return;
      }

      const connection = resolvePreviewSocketTarget(payload.url);
      if (!connection.upstreamUrl) {
        clientWs.close(4400, connection.error || 'Invalid preview target');
        return;
      }

      connectUpstream(connection);
      return;
    }

    if (upstream.readyState === WebSocket.OPEN) {
      upstream.send(data, { binary: isBinary });
      return;
    }

    if (upstream.readyState === WebSocket.CONNECTING) {
      pendingMessages.push({ data, isBinary });
    }
  });

  clientWs.on('close', () => {
    if (upstream && (upstream.readyState === WebSocket.OPEN || upstream.readyState === WebSocket.CONNECTING)) {
      upstream.close();
    }
  });

  clientWs.on('error', () => {
    if (upstream && (upstream.readyState === WebSocket.OPEN || upstream.readyState === WebSocket.CONNECTING)) {
      upstream.close();
    }
  });
}

const server = http.createServer(handleRequest);
const wss = new WebSocketServer({ noServer: true });

wss.on('connection', (clientWs, request) => {
  const { upstreamUrl, origin, error } = createUpstreamWsUrl(request.url);
  const requestUrl = new URL(request.url, 'http://127.0.0.1');
  const isGenericProxyPath = requestUrl.pathname === '/ws';

  if (upstreamUrl) {
    startPreviewSocketBridge(clientWs, { upstreamUrl, origin });
    return;
  }

  if (!isGenericProxyPath) {
    clientWs.close(4400, error || 'Invalid preview target');
    return;
  }

  startPreviewSocketBridge(clientWs);
});

server.on('upgrade', (request, socket, head) => {
  if (!(request.url === '/ws' || request.url.startsWith('/ws?') || request.url.startsWith('/ws/'))) {
    socket.destroy();
    return;
  }

  wss.handleUpgrade(request, socket, head, (ws) => {
    wss.emit('connection', ws, request);
  });
});

server.listen(0, '127.0.0.1', () => {
  const { port } = server.address();
  console.log(JSON.stringify({ ready: true, port }));
});

process.on('SIGTERM', async () => { await cleanupAllTunnels(); process.exit(0); });
process.on('SIGINT', async () => { await cleanupAllTunnels(); process.exit(0); });
