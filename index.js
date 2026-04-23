const SANS = "Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
const MONO = "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', monospace";
const STORAGE_KEY = 'preview.targets.v1';
const MODE_KEY = 'preview.mode.v1';
const DEVICE_KEY = 'preview.device.v1';
const PLUGIN_PROXY_PREFIX = '/api/plugins/preview/rpc/proxy';

const DEVICES = {
  desktop: { label: 'Desktop', width: '100%', height: '100%', ua: null },
  tablet: { label: 'Tablet', width: '768px', height: '1024px', ua: null },
  mobile: { label: 'Mobile', width: '375px', height: '812px', ua: null },
};

function palette(isDark) {
  return isDark ? {
    bg: '#09090b', surface: '#111217', surfaceAlt: '#161922',
    border: '#252936', borderStrong: '#3b4254',
    text: '#f4f4f5', muted: '#9ca3af',
    accent: '#38bdf8', accentSoft: 'rgba(56,189,248,0.12)',
    warning: '#f59e0b', warningSoft: 'rgba(245,158,11,0.08)',
    danger: '#f87171', dangerSoft: 'rgba(248,113,113,0.12)',
    success: '#34d399', successSoft: 'rgba(52,211,153,0.12)',
    white: '#ffffff',
  } : {
    bg: '#f8fafc', surface: '#ffffff', surfaceAlt: '#f8fafc',
    border: '#e2e8f0', borderStrong: '#cbd5e1',
    text: '#0f172a', muted: '#64748b',
    accent: '#0284c7', accentSoft: 'rgba(2,132,199,0.08)',
    warning: '#d97706', warningSoft: 'rgba(217,119,6,0.06)',
    danger: '#dc2626', dangerSoft: 'rgba(220,38,38,0.08)',
    success: '#059669', successSoft: 'rgba(5,150,105,0.08)',
    white: '#ffffff',
  };
}

function escapeHtml(v) {
  return String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function getProjectKey(p) { return p?.path || p?.name || '__none__'; }

function readStoredTargets() {
  try { const r = localStorage.getItem(STORAGE_KEY); return r ? JSON.parse(r) : {}; } catch { return {}; }
}
function writeStoredTargets(t) { try { localStorage.setItem(STORAGE_KEY, JSON.stringify(t)); } catch {} }

function normalizeHostname(h) { return String(h || '').trim().replace(/^\[|\]$/g, '').toLowerCase(); }

function isLocalHostname(hostname) {
  const n = normalizeHostname(hostname);
  if (!n) return true;
  if (['localhost', '::1', '127.0.0.1'].includes(n) || n.endsWith('.local')) return true;
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(n)) return false;
  const o = n.split('.').map(Number);
  if (o.some(x => !Number.isInteger(x) || x < 0 || x > 255)) return false;
  return o[0] === 10 || o[0] === 127 || (o[0] === 192 && o[1] === 168)
    || (o[0] === 172 && o[1] >= 16 && o[1] <= 31) || (o[0] === 169 && o[1] === 254);
}

function preferredProtocol(h, fb = 'http:') { return isLocalHostname(h) ? 'http:' : (fb === 'https:' ? 'https:' : 'http:'); }
function getAuthToken() { try { return localStorage.getItem('auth-token') || ''; } catch { return ''; } }

function base64UrlEncode(v) {
  try {
    const b = new TextEncoder().encode(String(v || ''));
    let s = ''; b.forEach(c => { s += String.fromCharCode(c); });
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  } catch { return ''; }
}

function buildProxyUrl(targetUrl) {
  const enc = base64UrlEncode(`${targetUrl.protocol}//${targetUrl.host}`);
  if (!enc) return null;
  const p = `${targetUrl.pathname || '/'}${targetUrl.search || ''}`;
  const token = getAuthToken();
  const sep = p.includes('?') ? '&' : '?';
  const q = token ? `${sep}token=${encodeURIComponent(token)}` : '';
  return `${PLUGIN_PROXY_PREFIX}/${enc}${p}${q}${targetUrl.hash || ''}`;
}

function inferHostname(v) {
  const t = String(v || '').trim();
  if (!t) return '';
  try { return new URL(/^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//.test(t) ? t : `http://${t}`).hostname || ''; } catch { return ''; }
}

function normalizeTarget(value) {
  const trimmed = value.trim();
  if (!trimmed) return { url: null, error: null };

  if (/^\d+$/.test(trimmed)) {
    const port = Number(trimmed);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return { url: null, error: 'Port: 1-65535' };
    try {
      const url = new URL(`http://127.0.0.1:${port}/`);
      const proxied = buildProxyUrl(url);
      if (!proxied) return { url: null, error: 'Failed to build proxy URL.' };
      return { url: proxied, error: null, target: url.toString(), proxied: true, port };
    } catch { return { url: null, error: 'Invalid port.' }; }
  }

  const ih = inferHostname(trimmed);
  const candidate = /^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//.test(trimmed) ? trimmed
    : `${preferredProtocol(ih, window?.location?.protocol || 'http:')}//${trimmed}`;

  try {
    const url = new URL(candidate);
    if (!['http:', 'https:'].includes(url.protocol)) return { url: null, error: 'Only http/https supported.' };
    if (isLocalHostname(url.hostname)) {
      const proxied = buildProxyUrl(url);
      if (!proxied) return { url: null, error: 'Failed to build proxy URL.' };
      return { url: proxied, error: null, target: url.toString(), proxied: true };
    }
    return { url: url.toString(), error: null, target: url.toString(), proxied: false };
  } catch { return { url: null, error: 'Enter a port or URL.' }; }
}

// ==================== SVG Icons ====================
const I = {
  back: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>',
  forward: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>',
  refresh: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>',
  external: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>',
  desktop: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="14" rx="2" ry="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>',
  tablet: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="2" width="16" height="20" rx="2" ry="2"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>',
  mobile: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="2" width="14" height="20" rx="2" ry="2"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>',
  settings: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>',
  cloud: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/></svg>',
  warn: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>',
  x: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
  check: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
  globe: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>',
  lock: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>',
};

function ensureStyles() {
  if (document.getElementById('pv-styles')) return;
  const s = document.createElement('style');
  s.id = 'pv-styles';
  s.textContent = `
    .pv * { box-sizing: border-box; }
    .pv button, .pv input, .pv select { font: inherit; }
    .pv button { cursor: pointer; border: none; background: none; padding: 0; }
    .pv input:focus, .pv select:focus { outline: none; }
    @keyframes pv-pulse { 0%,100% { opacity:.3 } 50% { opacity:1 } }
    .pv-icon-btn { display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border-radius:6px;transition:background .15s,opacity .15s; }
    .pv-icon-btn:hover:not(:disabled) { background:rgba(128,128,128,.15); }
    .pv-icon-btn:disabled { opacity:.3;cursor:default; }
    .pv-icon-btn.active { background:rgba(56,189,248,.18); color:#38bdf8; }
    .pv-device-frame { transition: width .3s ease, height .3s ease; }
  `;
  document.head.appendChild(s);
}

// ==================== Mount ====================

export function mount(container, api) {
  ensureStyles();

  let ctx = api.context;
  let mounted = true;

  // Connection state
  let draftTarget = '';
  let connectionMode = localStorage.getItem(MODE_KEY) || 'proxy';
  let activeUrl = null;
  let activeTarget = null;
  let frameKey = 0;
  let loading = false;
  let error = null;
  let tunnelUrl = null;
  let tunnelStarting = false;

  // Browser chrome state
  let historyStack = [];
  let historyIndex = -1;
  let addressBarValue = '';
  let deviceMode = localStorage.getItem(DEVICE_KEY) || 'desktop';

  // CF settings state
  let showSettings = false;
  let cfConfigured = false;
  let cfDomain = '';
  let cfForm = { apiToken: '', accountId: '', zoneId: '', domain: '' };

  const root = document.createElement('div');
  root.className = 'pv';
  container.replaceChildren(root);

  function projectKey() { return getProjectKey(ctx?.project); }

  function loadStored() {
    const val = readStoredTargets()[projectKey()] || '';
    draftTarget = val;
    activeUrl = null;
    activeTarget = null;
    tunnelUrl = null;
    loading = false;
    error = null;
    historyStack = [];
    historyIndex = -1;
    addressBarValue = '';
    frameKey++;
  }

  function pushHistory(url) {
    if (historyIndex < historyStack.length - 1) {
      historyStack = historyStack.slice(0, historyIndex + 1);
    }
    historyStack.push(url);
    historyIndex = historyStack.length - 1;
    addressBarValue = url;
  }

  // ---- Connection ----

  function connectProxy() {
    const norm = normalizeTarget(draftTarget);
    error = norm.error;
    if (!norm.url) { activeUrl = null; activeTarget = null; loading = false; render(); return; }
    const stored = readStoredTargets();
    stored[projectKey()] = draftTarget.trim();
    writeStoredTargets(stored);
    activeUrl = norm.url;
    activeTarget = norm.target || norm.url;
    frameKey++;
    loading = true;
    pushHistory(activeTarget);
    render();
  }

  async function connectTunnel() {
    const port = parseInt(draftTarget.trim(), 10);
    if (!port || port < 1 || port > 65535) { error = 'Enter a valid port (1-65535).'; render(); return; }
    if (connectionMode === 'cf-tunnel' && !cfConfigured) { showSettings = true; error = 'Configure Cloudflare first.'; render(); return; }

    tunnelStarting = true; loading = true; error = null; render();

    try {
      const mode = connectionMode === 'cf-tunnel' ? 'named' : 'quick';
      const result = await api.rpc('POST', '/tunnel/start', { port, mode });
      tunnelUrl = result.url;
      activeUrl = result.url;
      activeTarget = result.url;
      frameKey++;
      tunnelStarting = false;
      writeStoredTargets({ ...readStoredTargets(), [projectKey()]: draftTarget.trim() });
      pushHistory(activeTarget);
      render();
    } catch (e) {
      tunnelStarting = false; loading = false;
      error = e?.error || e?.message || 'Tunnel failed';
      render();
    }
  }

  function connect() {
    if (connectionMode === 'proxy') connectProxy();
    else connectTunnel();
  }

  async function disconnect() {
    if (tunnelUrl) {
      const port = parseInt(draftTarget.trim(), 10);
      if (port) { try { await api.rpc('POST', '/tunnel/stop', { port }); } catch {} }
      tunnelUrl = null;
    }
    activeUrl = null; activeTarget = null; loading = false; error = null;
    historyStack = []; historyIndex = -1; addressBarValue = '';
    frameKey++;
    render();
  }

  function doRefresh() { if (!activeUrl) return; frameKey++; loading = true; render(); }

  function openExternal() { if (activeUrl) window.open(activeUrl, '_blank', 'noopener'); }

  function goBack() {
    if (historyIndex <= 0) return;
    historyIndex--;
    activeUrl = historyStack[historyIndex];
    activeTarget = historyStack[historyIndex];
    addressBarValue = activeTarget;
    frameKey++; loading = true;
    render();
  }

  function goForward() {
    if (historyIndex >= historyStack.length - 1) return;
    historyIndex++;
    activeUrl = historyStack[historyIndex];
    activeTarget = historyStack[historyIndex];
    addressBarValue = activeTarget;
    frameKey++; loading = true;
    render();
  }

  function clearTarget() {
    const stored = readStoredTargets();
    delete stored[projectKey()];
    writeStoredTargets(stored);
    draftTarget = '';
    disconnect();
  }

  // ---- CF Settings ----

  async function checkCfConfig() {
    try {
      const r = await api.rpc('GET', '/tunnel/config');
      cfConfigured = r.configured;
      cfDomain = r.domain || '';
    } catch { cfConfigured = false; }
  }

  async function saveCfSettings() {
    try {
      await api.rpc('POST', '/tunnel/config', cfForm);
      cfConfigured = true; cfDomain = cfForm.domain;
      showSettings = false; error = null; render();
    } catch (e) { error = 'Save failed: ' + (e?.message || e); render(); }
  }

  // ---- Render ----

  function render() {
    if (!mounted) return;
    const c = palette(ctx?.theme === 'dark');
    const isTunnel = connectionMode !== 'proxy';
    const connected = !!activeUrl;
    const dev = DEVICES[deviceMode];

    root.style.cssText = `display:flex;flex-direction:column;height:100%;font-family:${SANS};background:${c.bg};color:${c.text};overflow:hidden`;

    // ---- Connection Toolbar ----
    const connectionBar = `
      <div style="padding:8px 12px;display:flex;gap:6px;align-items:center;border-bottom:1px solid ${c.border};background:${c.surface};flex-shrink:0">
        <select data-role="mode" style="padding:5px 8px;border-radius:6px;border:1px solid ${c.border};background:${c.surfaceAlt};color:${c.text};font-size:12px;font-family:${SANS}">
          <option value="proxy" ${connectionMode === 'proxy' ? 'selected' : ''}>Proxy</option>
          <option value="quick-tunnel" ${connectionMode === 'quick-tunnel' ? 'selected' : ''}>Quick Tunnel</option>
          <option value="cf-tunnel" ${connectionMode === 'cf-tunnel' ? 'selected' : ''}>CF Tunnel</option>
        </select>
        <input data-role="target" value="${escapeHtml(draftTarget)}"
          placeholder="${isTunnel ? 'Port (e.g. 5173)' : 'Port or URL'}"
          style="flex:1;min-width:120px;padding:5px 10px;border-radius:6px;border:1px solid ${c.border};background:${c.surfaceAlt};color:${c.text};font-size:13px;font-family:${MONO}" />
        <button data-action="connect" ${!draftTarget.trim() || tunnelStarting ? 'disabled' : ''}
          style="padding:5px 14px;border-radius:6px;background:${c.accent};color:#fff;font-size:12px;font-weight:600;border:none;opacity:${!draftTarget.trim() || tunnelStarting ? '.4' : '1'}">
          ${tunnelStarting ? 'Starting...' : connected ? 'Reconnect' : 'Connect'}
        </button>
        ${connected ? `<button data-action="disconnect" style="padding:5px 14px;border-radius:6px;border:1px solid ${c.borderStrong};background:transparent;color:${c.text};font-size:12px;font-weight:600">Disconnect</button>` : ''}
        <button data-action="settings" class="pv-icon-btn ${showSettings ? 'active' : ''}" title="Settings" style="color:${c.muted}">${I.settings}</button>
      </div>`;

    // ---- Settings Panel ----
    const settingsPanel = showSettings ? `
      <div style="padding:12px;border-bottom:1px solid ${c.border};background:${c.surfaceAlt};flex-shrink:0">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px">
          <span style="font-size:13px;font-weight:700">${I.cloud} Cloudflare Tunnel</span>
          <button data-action="close-settings" class="pv-icon-btn" style="color:${c.muted}">${I.x}</button>
        </div>
        ${cfConfigured ? `
          <div style="display:flex;align-items:center;gap:6px;padding:8px 10px;border-radius:6px;background:${c.successSoft};border:1px solid rgba(52,211,153,.2);font-size:12px;color:${c.success};margin-bottom:8px">
            ${I.check} Configured &mdash; <span style="font-family:${MONO}">*.${escapeHtml(cfDomain)}</span>
          </div>
        ` : `
          <div style="display:flex;align-items:center;gap:6px;padding:8px 10px;border-radius:6px;background:${c.warningSoft};border:1px solid rgba(245,158,11,.2);font-size:12px;color:${c.warning};margin-bottom:8px">
            ${I.warn} Not configured. Required for CF Tunnel mode.
          </div>
        `}
        <div style="font-size:11px;color:${c.muted};margin-bottom:8px">Permissions needed: <span style="font-family:${MONO}">Account:Tunnel:Edit</span> + <span style="font-family:${MONO}">Zone:DNS:Edit</span></div>
        <div style="display:flex;flex-direction:column;gap:6px">
          <input data-role="cf-token" type="password" placeholder="API Token" value="${escapeHtml(cfForm.apiToken)}"
            style="padding:6px 10px;border-radius:6px;border:1px solid ${c.border};background:${c.bg};color:${c.text};font-size:12px;font-family:${MONO}" />
          <div style="display:flex;gap:6px">
            <input data-role="cf-account" placeholder="Account ID" value="${escapeHtml(cfForm.accountId)}"
              style="flex:1;padding:6px 10px;border-radius:6px;border:1px solid ${c.border};background:${c.bg};color:${c.text};font-size:12px;font-family:${MONO}" />
            <input data-role="cf-zone" placeholder="Zone ID" value="${escapeHtml(cfForm.zoneId)}"
              style="flex:1;padding:6px 10px;border-radius:6px;border:1px solid ${c.border};background:${c.bg};color:${c.text};font-size:12px;font-family:${MONO}" />
          </div>
          <input data-role="cf-domain" placeholder="Domain (e.g. dev.example.com)" value="${escapeHtml(cfForm.domain)}"
            style="padding:6px 10px;border-radius:6px;border:1px solid ${c.border};background:${c.bg};color:${c.text};font-size:12px;font-family:${SANS}" />
          <div style="display:flex;gap:6px;margin-top:2px">
            <button data-action="save-cf" style="padding:5px 14px;border-radius:6px;background:${c.accent};color:#fff;font-size:12px;font-weight:600;border:none">Save</button>
            <button data-action="close-settings" style="padding:5px 14px;border-radius:6px;border:1px solid ${c.borderStrong};background:transparent;color:${c.text};font-size:12px;font-weight:600">Cancel</button>
          </div>
        </div>
      </div>` : '';

    // ---- Tunnel Status Banner ----
    const tunnelBanner = tunnelUrl ? `
      <div style="padding:6px 12px;display:flex;align-items:center;gap:6px;border-bottom:1px solid ${c.border};background:${c.accentSoft};font-size:12px;color:${c.accent};flex-shrink:0">
        ${I.cloud} <span style="font-family:${MONO};user-select:all">${escapeHtml(tunnelUrl)}</span>
      </div>` : '';

    // ---- Error Banner ----
    const errorBanner = error ? `
      <div style="padding:6px 12px;display:flex;align-items:center;gap:6px;border-bottom:1px solid rgba(248,113,113,.2);background:${c.dangerSoft};font-size:12px;color:${c.danger};flex-shrink:0">
        ${I.warn} ${escapeHtml(error)}
      </div>` : '';

    // ---- Browser Chrome (only when connected) ----
    const displayUrl = addressBarValue || activeTarget || '';
    const browserChrome = connected ? `
      <div style="padding:4px 8px;display:flex;gap:2px;align-items:center;border-bottom:1px solid ${c.border};background:${c.surface};flex-shrink:0">
        <button data-action="back" class="pv-icon-btn" ${historyIndex <= 0 ? 'disabled' : ''} style="color:${c.muted}">${I.back}</button>
        <button data-action="forward" class="pv-icon-btn" ${historyIndex >= historyStack.length - 1 ? 'disabled' : ''} style="color:${c.muted}">${I.forward}</button>
        <button data-action="refresh" class="pv-icon-btn" style="color:${c.muted}">${I.refresh}</button>
        <div style="flex:1;display:flex;align-items:center;gap:6px;margin:0 4px;padding:4px 10px;border-radius:20px;background:${c.surfaceAlt};border:1px solid ${c.border}">
          <span style="color:${c.muted};flex-shrink:0">${displayUrl.startsWith('https') ? I.lock : I.globe}</span>
          <input data-role="address-bar" value="${escapeHtml(displayUrl)}"
            style="flex:1;border:none;background:transparent;color:${c.text};font-size:12px;font-family:${MONO};padding:0" />
        </div>
        <button data-action="open-external" class="pv-icon-btn" title="Open in new tab" style="color:${c.muted}">${I.external}</button>
        <div style="width:1px;height:16px;background:${c.border};margin:0 2px"></div>
        <button data-action="device-desktop" class="pv-icon-btn ${deviceMode === 'desktop' ? 'active' : ''}" title="Desktop" style="color:${c.muted}">${I.desktop}</button>
        <button data-action="device-tablet" class="pv-icon-btn ${deviceMode === 'tablet' ? 'active' : ''}" title="Tablet" style="color:${c.muted}">${I.tablet}</button>
        <button data-action="device-mobile" class="pv-icon-btn ${deviceMode === 'mobile' ? 'active' : ''}" title="Mobile" style="color:${c.muted}">${I.mobile}</button>
      </div>` : '';

    // ---- Loading indicator ----
    const loadingIndicator = loading ? `
      <div style="height:2px;background:${c.border};overflow:hidden;flex-shrink:0">
        <div style="width:30%;height:100%;background:${c.accent};animation:pv-pulse 1s ease-in-out infinite"></div>
      </div>` : '';

    // ---- Content area ----
    let content;
    if (!connected) {
      const modeDesc = connectionMode === 'proxy'
        ? 'Enter a port number or URL. Requests are proxied through the server.'
        : connectionMode === 'quick-tunnel'
          ? 'Enter a port. A temporary <strong>*.trycloudflare.com</strong> tunnel is created.'
          : `Enter a port. Creates <strong>p{port}.${escapeHtml(cfDomain || 'your-domain')}</strong> via CF Tunnel.`;

      content = `
        <div style="flex:1;display:flex;align-items:center;justify-content:center;padding:24px">
          <div style="max-width:420px;text-align:center">
            <div style="font-size:40px;margin-bottom:16px;opacity:.5">${I.globe}</div>
            <div style="font-size:16px;font-weight:700;margin-bottom:8px">Preview</div>
            <div style="font-size:13px;color:${c.muted};line-height:1.6;margin-bottom:20px">${modeDesc}</div>
            <div style="text-align:left;padding:12px 16px;border-radius:10px;background:${c.surfaceAlt};border:1px solid ${c.border};font-size:12px;line-height:2;color:${c.muted}">
              <div><span style="font-family:${MONO};color:${c.text}">5173</span> &mdash; Vite dev server</div>
              <div><span style="font-family:${MONO};color:${c.text}">3000</span> &mdash; Next.js / Express</div>
              <div><span style="font-family:${MONO};color:${c.text}">8080</span> &mdash; API docs / Swagger</div>
            </div>
          </div>
        </div>`;
    } else {
      const isFullWidth = deviceMode === 'desktop';
      const frameW = isFullWidth ? '100%' : dev.width;
      const frameH = isFullWidth ? '100%' : dev.height;

      content = `
        <div style="flex:1;display:flex;align-items:${isFullWidth ? 'stretch' : 'flex-start'};justify-content:center;overflow:auto;background:${isFullWidth ? c.white : c.bg};padding:${isFullWidth ? '0' : '16px'}">
          <div class="pv-device-frame" style="width:${frameW};height:${frameH};${isFullWidth ? '' : `border:1px solid ${c.borderStrong};border-radius:8px;overflow:hidden;box-shadow:0 4px 24px rgba(0,0,0,.12)`}">
            <iframe data-role="frame" data-key="${frameKey}" src="${escapeHtml(activeUrl)}"
              title="Preview" style="width:100%;height:100%;border:none;background:${c.white}"></iframe>
          </div>
        </div>`;
    }

    root.innerHTML = connectionBar + settingsPanel + tunnelBanner + errorBanner + browserChrome + loadingIndicator + content;

    // ---- Event Bindings ----
    const $ = (sel) => root.querySelector(sel);

    // Connection controls
    const targetInput = $('[data-role="target"]');
    if (targetInput) {
      targetInput.addEventListener('input', (e) => { draftTarget = e.target.value; });
      targetInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') connect(); });
    }

    $('[data-role="mode"]')?.addEventListener('change', (e) => {
      connectionMode = e.target.value;
      localStorage.setItem(MODE_KEY, connectionMode);
      render();
    });

    $('[data-action="connect"]')?.addEventListener('click', connect);
    $('[data-action="disconnect"]')?.addEventListener('click', disconnect);
    $('[data-action="settings"]')?.addEventListener('click', () => { showSettings = !showSettings; render(); });

    // Browser chrome
    $('[data-action="back"]')?.addEventListener('click', goBack);
    $('[data-action="forward"]')?.addEventListener('click', goForward);
    $('[data-action="refresh"]')?.addEventListener('click', doRefresh);
    $('[data-action="open-external"]')?.addEventListener('click', openExternal);

    const addrBar = $('[data-role="address-bar"]');
    if (addrBar) {
      addrBar.addEventListener('input', (e) => { addressBarValue = e.target.value; });
      addrBar.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          const val = addressBarValue.trim();
          if (!val) return;
          // Navigate to new URL within current target
          const norm = normalizeTarget(val);
          if (norm.url) {
            activeUrl = norm.url;
            activeTarget = norm.target || norm.url;
            frameKey++; loading = true;
            pushHistory(activeTarget);
            render();
          }
        }
      });
    }

    // Device mode
    $('[data-action="device-desktop"]')?.addEventListener('click', () => { deviceMode = 'desktop'; localStorage.setItem(DEVICE_KEY, deviceMode); render(); });
    $('[data-action="device-tablet"]')?.addEventListener('click', () => { deviceMode = 'tablet'; localStorage.setItem(DEVICE_KEY, deviceMode); render(); });
    $('[data-action="device-mobile"]')?.addEventListener('click', () => { deviceMode = 'mobile'; localStorage.setItem(DEVICE_KEY, deviceMode); render(); });

    // CF Settings form
    $('[data-role="cf-token"]')?.addEventListener('input', (e) => { cfForm.apiToken = e.target.value; });
    $('[data-role="cf-account"]')?.addEventListener('input', (e) => { cfForm.accountId = e.target.value; });
    $('[data-role="cf-zone"]')?.addEventListener('input', (e) => { cfForm.zoneId = e.target.value; });
    $('[data-role="cf-domain"]')?.addEventListener('input', (e) => { cfForm.domain = e.target.value; });
    $('[data-action="save-cf"]')?.addEventListener('click', saveCfSettings);
    root.querySelectorAll('[data-action="close-settings"]').forEach(el => el.addEventListener('click', () => { showSettings = false; render(); }));

    // Iframe events
    const iframe = $('[data-role="frame"]');
    if (iframe) {
      iframe.addEventListener('load', () => { loading = false; error = null; syncChrome(); });
      iframe.addEventListener('error', () => { loading = false; error = 'Failed to load preview.'; render(); });
    }
  }

  function syncChrome() {
    if (!mounted) return;
    const c = palette(ctx?.theme === 'dark');
    const bar = root.querySelector('[data-role="loading-bar"]');
    if (bar) bar.style.display = 'none';
  }

  // ---- Init ----
  loadStored();
  checkCfConfig().then(() => { if (mounted) render(); });
  render();

  const unsub = api.onContextChange((next) => {
    const prev = projectKey();
    ctx = next;
    if (projectKey() !== prev) loadStored();
    render();
  });

  container.__pvCleanup = () => { mounted = false; unsub?.(); };
}

export function unmount(container) {
  container.__pvCleanup?.();
  delete container.__pvCleanup;
  container.replaceChildren();
}
