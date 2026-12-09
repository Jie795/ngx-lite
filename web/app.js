"use strict";

const $ = (id) => document.getElementById(id);
const editor = $("editor");
const fileList = $("file-list");

let currentFile = null;      // 当前打开的配置文件名
let currentMode = "conf";    // conf | backup
let filesCache = [];

// ---------------- API 封装 ----------------

async function api(path, opts = {}) {
  const init = { credentials: "same-origin", headers: {} };
  if (opts.body !== undefined) {
    init.method = opts.method || "POST";
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(opts.body);
  } else if (opts.method) {
    init.method = opts.method;
  }
  const res = await fetch(path, init);
  let data = { code: res.status, msg: "响应解析失败", data: null };
  try { data = await res.json(); } catch { /* ignore */ }
  if (res.status === 401) { showLogin(); throw new Error(data.msg || "未登录"); }
  if (!res.ok) throw new Error(data.msg || ("HTTP " + res.status));
  return data.data;
}

// ---------------- 控制台输出 ----------------

function stamp() {
  const d = new Date();
  const p = (n, w = 2) => String(n).padStart(w, "0");
  return p(d.getHours()) + ":" + p(d.getMinutes()) + ":" + p(d.getSeconds());
}

function out(msg, cls) {
  const el = $("console-out");
  const span = document.createElement("span");
  span.className = cls || "";
  span.textContent = "[" + stamp() + "] " + msg + "\n";
  el.appendChild(span);
  el.scrollTop = el.scrollHeight;
}

function outBlock(title, text, cls) {
  const el = $("console-out");
  const head = document.createElement("span");
  head.className = cls || "";
  head.textContent = "[" + stamp() + "] " + title + "\n";
  const body = document.createElement("span");
  body.className = "muted";
  body.textContent = text + "\n\n";
  el.appendChild(head); el.appendChild(body);
  el.scrollTop = el.scrollHeight;
}

// ---------------- 登录 ----------------

function showLogin() {
  $("login-overlay").classList.remove("hidden");
  $("app").classList.add("hidden");
  $("login-pwd").value = "";
  setTimeout(() => $("login-pwd").focus(), 50);
}

function showApp() {
  $("login-overlay").classList.add("hidden");
  $("app").classList.remove("hidden");
  refreshAll();
}

$("login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const errEl = $("login-err");
  errEl.textContent = "";
  try {
    await api("/api/login", { body: { password: $("login-pwd").value } });
    showApp();
  } catch (err) {
    errEl.textContent = err.message;
  }
});

$("btn-logout").addEventListener("click", async () => {
  try { await api("/api/logout", { method: "POST" }); } catch { /* ignore */ }
  showLogin();
});

// ---------------- 状态 ----------------

async function refreshStatus() {
  const badge = $("nginx-badge");
  try {
    const s = await api("/api/status");
    if (s.nginx_running) {
      const mem = s.memory_rss_kb != null ? (s.memory_rss_kb / 1024).toFixed(1) + "MB" : "?";
      badge.textContent = "nginx 运行中 · " + s.nginx_version + " · PID " + s.nginx_pid + " · " + mem +
        " · 启用 " + s.conf_enabled + " / 停用 " + s.conf_disabled;
      badge.className = "badge ok";
    } else {
      badge.textContent = "nginx 未运行 · 启用 " + s.conf_enabled + " / 停用 " + s.conf_disabled;
      badge.className = "badge bad";
    }
    $("conf-dir").textContent = "配置目录：" + s.conf_dir;
  } catch (err) {
    badge.textContent = "状态获取失败";
    badge.className = "badge bad";
    out("获取状态失败：" + err.message, "err");
  }
}

$("btn-status").addEventListener("click", refreshStatus);

// ---------------- 文件列表 ----------------

async function loadFiles() {
  const data = await api("/api/confs");
  filesCache = data.files || [];
  $("conf-dir").textContent = "配置目录：" + (data.conf_dir || "");
  renderFileList();
}

function renderFileList() {
  fileList.innerHTML = "";
  if (!filesCache.length) {
    const li = document.createElement("li");
    li.className = "empty";
    li.textContent = "暂无配置文件";
    fileList.appendChild(li);
    return;
  }
  for (const f of filesCache) {
    const li = document.createElement("li");
    li.dataset.name = f.name;
    if (f.name === currentFile && currentMode === "conf") li.classList.add("active");
    const dot = document.createElement("span");
    dot.className = "dot " + (f.enabled ? "on" : "off");
    dot.title = f.enabled ? "已启用" : "已禁用";
    const name = document.createElement("span");
    name.textContent = f.name;
    const meta = document.createElement("span");
    meta.className = "meta";
    meta.textContent = fmtSize(f.size);
    li.appendChild(dot); li.appendChild(name); li.appendChild(meta);
    li.addEventListener("click", () => openFile(f.name));
    fileList.appendChild(li);
  }
}

function fmtSize(n) {
  if (n == null) return "";
  if (n < 1024) return n + "B";
  return (n / 1024).toFixed(1) + "K";
}

async function openFile(name) {
  const data = await api("/api/confs/" + encodeURIComponent(name));
  currentFile = name;
  currentMode = "conf";
  editor.value = data.content || "";
  editor.readOnly = false;
  $("cur-file").textContent = name + (data.enabled ? "（已启用）" : "（已禁用）");
  setEditorButtons(true);
  renderFileList();
  await loadBackups(name);
}

async function loadBackups(name) {
  const sel = $("backup-select");
  sel.innerHTML = '<option value="">历史备份…</option>';
  $("btn-view-backup").disabled = true;
  $("btn-restore").disabled = true;
  try {
    const data = await api("/api/confs/" + encodeURIComponent(name) + "/backups");
    for (const b of (data.backups || [])) {
      const opt = document.createElement("option");
      opt.value = b.backup_name;
      opt.textContent = b.backup_name + "（" + b.modified + "）";
      sel.appendChild(opt);
    }
  } catch (err) {
    out("读取备份列表失败：" + err.message, "err");
  }
}

$("backup-select").addEventListener("change", () => {
  const has = !!$("backup-select").value;
  $("btn-view-backup").disabled = !has;
  $("btn-restore").disabled = !has;
});

$("btn-view-backup").addEventListener("click", async () => {
  const backupName = $("backup-select").value;
  if (!backupName || !currentFile) return;
  const data = await api("/api/confs/" + encodeURIComponent(currentFile) +
    "/backups/" + encodeURIComponent(backupName));
  currentMode = "backup";
  editor.value = data.content || "";
  editor.readOnly = true;
  $("cur-file").textContent = "[备份快照] " + backupName + "（只读）";
  setEditorButtons(false);
  renderFileList();
});

$("btn-restore").addEventListener("click", async () => {
  const backupName = $("backup-select").value;
  if (!backupName || !currentFile) return;
  if (!confirm("确认回滚 " + currentFile + " 到 " + backupName + " ？")) return;
  try {
    const data = await api("/api/confs/" + encodeURIComponent(currentFile) + "/restore",
      { body: { backup_name: backupName } });
    outBlock("回滚结果", data.output || (data.success ? "回滚成功" : "回滚失败"),
      data.success ? "ok" : "err");
    if (data.restored) await openFile(currentFile);
  } catch (err) {
    out("回滚失败：" + err.message, "err");
  }
});

$("btn-refresh").addEventListener("click", () => loadFiles().catch(e => out(e.message, "err")));

// ---------------- 新建 / 编辑 ----------------

const TEMPLATES = {
  proxy: `# 反向代理模板
server {
    listen 80;
    server_name example.com;   # TODO: 改成你的域名

    location / {
        proxy_pass http://127.0.0.1:3000;   # TODO: 改成后端服务地址
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 60s;
    }
}
`,
  https: `# HTTPS 站点模板（证书由 1Panel 续期后只读挂载到 /etc/nginx/certs）
server {
    listen 443 ssl;
    http2 on;
    server_name example.com;   # TODO: 改成你的域名

    ssl_certificate     /etc/nginx/certs/example.com/fullchain.pem;   # TODO: 改成实际路径
    ssl_certificate_key /etc/nginx/certs/example.com/privkey.pem;     # TODO: 改成实际路径
    ssl_protocols TLSv1.2 TLSv1.3;

    location / {
        proxy_pass http://127.0.0.1:3000;   # TODO: 改成后端服务地址
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
    }
}
`,
  redirect: `# HTTP 自动跳转 HTTPS 模板
server {
    listen 80;
    server_name example.com;   # TODO: 改成你的域名
    return 301 https://$host$request_uri;
}
`
};

$("btn-new").addEventListener("click", async () => {
  const name = prompt("输入新配置文件名（以 .conf 结尾，如 app.example.com.conf）：");
  if (!name) return;
  const content = TEMPLATES[$("tpl-select").value] || "";
  try {
    await api("/api/confs", { body: { name, content } });
    out("已创建配置文件：" + name, "ok");
    await loadFiles();
    await openFile(name);
  } catch (err) {
    out("新建失败：" + err.message, "err");
  }
});

function setEditorButtons(enabled) {
  $("btn-save").disabled = !enabled;
  $("btn-apply").disabled = !enabled;
  $("btn-toggle").disabled = !enabled;
  $("btn-delete").disabled = !enabled;
}

async function save(apply) {
  if (!currentFile || currentMode !== "conf") return;
  try {
    const data = await api("/api/confs/" + encodeURIComponent(currentFile), {
      method: "PUT",
      body: { content: editor.value, auto_apply: apply },
    });
    if (data.output) {
      outBlock("保存并应用", data.output, data.success ? "ok" : "err");
      if (!data.success) {
        out("nginx -t 校验失败，可从「历史备份」下拉框选择上一版一键回滚", "warn");
      }
    } else {
      out("已保存 " + currentFile + (data.backup ? "（已自动备份 " + data.backup + "）" : ""), "ok");
    }
    refreshStatus();
    loadFiles().then(renderFileList).catch(() => {});
  } catch (err) {
    out("保存失败：" + err.message, "err");
  }
}

$("btn-save").addEventListener("click", () => save(false));
$("btn-apply").addEventListener("click", () => save(true));

$("btn-toggle").addEventListener("click", async () => {
  if (!currentFile || currentMode !== "conf") return;
  try {
    const data = await api("/api/confs/" + encodeURIComponent(currentFile) + "/toggle", { method: "PATCH" });
    if (data.reverted) {
      outBlock("启停失败（已回滚）", data.output || "", "err");
    } else {
      outBlock("启停成功", data.output || "", "ok");
    }
    currentFile = data.name;
    await loadFiles();
    await openFile(data.name);
    refreshStatus();
  } catch (err) {
    out("操作失败：" + err.message, "err");
  }
});

$("btn-delete").addEventListener("click", async () => {
  if (!currentFile || currentMode !== "conf") return;
  if (!confirm("确认删除 " + currentFile + " ？删除前会自动留存最终备份。")) return;
  try {
    const data = await api("/api/confs/" + encodeURIComponent(currentFile), { method: "DELETE" });
    if (data.restored) {
      outBlock("删除失败（已自动恢复文件）", data.output || "", "err");
    } else {
      out("已删除 " + currentFile + (data.backup ? "（最终备份：" + data.backup + "）" : ""), "ok");
    }
    currentFile = null;
    editor.value = "";
    $("cur-file").textContent = "未选择文件";
    setEditorButtons(false);
    await loadFiles();
    refreshStatus();
  } catch (err) {
    out("删除失败：" + err.message, "err");
  }
});

// ---------------- Nginx 操作与日志 ----------------

$("btn-test").addEventListener("click", async () => {
  $("console-title").textContent = "nginx -t";
  try {
    const data = await api("/api/nginx/test", { method: "POST" });
    outBlock("nginx -t " + (data.success ? "通过" : "失败"), data.output, data.success ? "ok" : "err");
  } catch (err) {
    out("执行失败：" + err.message, "err");
  }
});

$("btn-reload").addEventListener("click", async () => {
  $("console-title").textContent = "nginx -s reload";
  try {
    const data = await api("/api/nginx/reload", { method: "POST" });
    outBlock("reload " + (data.success ? "成功" : "失败"), data.output, data.success ? "ok" : "err");
    refreshStatus();
  } catch (err) {
    out("执行失败：" + err.message, "err");
  }
});

async function viewLog(type) {
  $("console-title").textContent = type === "error" ? "error.log（末尾 200 行）" : "access.log（末尾 200 行）";
  try {
    const data = await api("/api/logs?type=" + type + "&lines=200");
    if (!data.exists) {
      out("日志文件不存在：" + data.file, "warn");
      return;
    }
    const el = $("console-out");
    const head = document.createElement("span");
    head.className = "muted";
    head.textContent = "[" + stamp() + "] === " + data.file + "（" + data.count + " 行）===\n";
    const body = document.createElement("span");
    body.textContent = (data.lines || []).join("\n") + "\n\n";
    el.appendChild(head); el.appendChild(body);
    el.scrollTop = el.scrollHeight;
  } catch (err) {
    out("读取日志失败：" + err.message, "err");
  }
}

$("btn-log-error").addEventListener("click", () => viewLog("error"));
$("btn-log-access").addEventListener("click", () => viewLog("access"));
$("btn-clear").addEventListener("click", () => { $("console-out").innerHTML = ""; $("console-title").textContent = ""; });

// Ctrl+S 快捷保存
document.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === "s") {
    e.preventDefault();
    if (!$("btn-apply").disabled) save(false);
  }
});

// ---------------- 初始化 ----------------

async function refreshAll() {
  await Promise.all([
    loadFiles().then(() => { if (!currentFile && filesCache.length) openFile(filesCache[0].name).catch(() => {}); })
      .catch(e => out(e.message, "err")),
    refreshStatus(),
  ]);
}

(async function init() {
  try {
    await api("/api/confs");
    showApp();
  } catch {
    showLogin();
  }
})();
