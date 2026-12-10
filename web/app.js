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

// ---------------- Nginx 配置语法高亮 ----------------

const editorHighlight = $("editor-highlight");
const editorCode = editorHighlight.querySelector("code");

// 依次匹配：注释 / 字符串 / 变量 / IP / 数字与容量 / 行首指令
const TOKEN_RE = /(#[^\n]*)|("(?:[^"\\]|\\.)*")|(\$[A-Za-z0-9_]+)|(\b\d{1,3}(?:\.\d{1,3}){3}(?::\d{1,5})?\b)|(\b\d+(?:\.\d+)?[kKmMgG]?\b)|(^[ \t]*[A-Za-z_][\w]*)/gm;

function escapeHtml(s) {
  return s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
}

function highlightNginx(src) {
  // 1. 先按规则收集语法 token 区间
  const tokens = [];
  TOKEN_RE.lastIndex = 0;
  let t;
  while ((t = TOKEN_RE.exec(src)) !== null) {
    const cls = t[1] ? "tok-com"
      : t[2] ? "tok-str"
      : t[3] ? "tok-var"
      : t[4] || t[5] ? "tok-num"
      : "tok-dir";
    tokens.push({ start: t.index, end: t.index + t[0].length, cls });
    if (t[0].length === 0) TOKEN_RE.lastIndex++;
  }

  // 2. 合并 token 与查找匹配的区间边界，逐段渲染，保证叠加时颜色与高亮都不丢
  const hits = findMatches;
  const points = new Set([0, src.length]);
  for (const tk of tokens) { points.add(tk.start); points.add(tk.end); }
  for (const h of hits) { points.add(h.start); points.add(h.end); }
  const sorted = Array.from(points).sort((a, b) => a - b);

  let html = "";
  let ti = 0;
  let hi = 0;
  for (let i = 0; i < sorted.length - 1; i++) {
    const start = sorted[i];
    const end = sorted[i + 1];
    if (end <= start) continue;

    while (ti < tokens.length && tokens[ti].end <= start) ti++;
    const token = ti < tokens.length && tokens[ti].start <= start ? tokens[ti] : null;

    while (hi < hits.length && hits[hi].end <= start) hi++;
    const hit = hi < hits.length && hits[hi].start <= start && end <= hits[hi].end;

    let cls = token ? token.cls : "";
    if (hit) cls += " find-hit" + (hi === findIndex ? " find-hit-current" : "");
    const text = escapeHtml(src.slice(start, end));
    html += cls ? '<span class="' + cls.trim() + '">' + text + "</span>" : text;
  }
  return html;
}

function syncEditorScroll() {
  editorHighlight.scrollTop = editor.scrollTop;
  editorHighlight.scrollLeft = editor.scrollLeft;
}

function renderHighlight() {
  editorCode.innerHTML = highlightNginx(editor.value) + "\n";
  syncEditorScroll();
}

let highlightQueued = false;
let composing = false;

function scheduleHighlight() {
  if (highlightQueued || composing) return;
  highlightQueued = true;
  requestAnimationFrame(() => {
    highlightQueued = false;
    renderHighlight();
  });
}

editor.addEventListener("input", scheduleHighlight);
editor.addEventListener("scroll", syncEditorScroll);
window.addEventListener("resize", syncEditorScroll);

// 输入法组字期间临时显示 textarea 原生文字，避免中文候选内容透明不可见
editor.addEventListener("compositionstart", () => {
  composing = true;
  editor.classList.add("composing");
  editorCode.innerHTML = "";
});
editor.addEventListener("compositionend", () => {
  composing = false;
  editor.classList.remove("composing");
  renderHighlight();
});

// ---------------- 查找与替换 ----------------

const findBar = $("find-bar");
const findInput = $("find-input");
const replaceInput = $("replace-input");
const findCount = $("find-count");

let findMatches = [];
let findIndex = -1;
let findQuery = "";

function openFind(focusReplace) {
  findBar.classList.remove("hidden");
  const selected = editor.value.slice(editor.selectionStart, editor.selectionEnd);
  if (selected && !selected.includes("\n")) findInput.value = selected;
  refreshFind(editor.selectionStart);
  const target = focusReplace ? replaceInput : findInput;
  target.focus();
  target.select();
}

function closeFind(focusEditor = true) {
  findBar.classList.add("hidden");
  findMatches = [];
  findIndex = -1;
  renderHighlight();
  if (focusEditor) editor.focus();
}

function refreshFind(fromPos = 0) {
  findQuery = findInput.value;
  findMatches = [];
  findIndex = -1;
  if (findQuery) {
    const hay = editor.value.toLowerCase();
    const needle = findQuery.toLowerCase();
    let i = hay.indexOf(needle);
    while (i !== -1) {
      findMatches.push({ start: i, end: i + findQuery.length });
      i = hay.indexOf(needle, i + Math.max(1, needle.length));
    }
  }
  if (!findMatches.length) {
    findCount.textContent = findQuery ? "无匹配" : "";
    renderHighlight();
    return;
  }
  let idx = findMatches.findIndex((m) => m.start >= fromPos);
  if (idx === -1) idx = 0;
  findIndex = idx;
  selectMatch();
}

function selectMatch() {
  const m = findMatches[findIndex];
  if (!m) return;
  findCount.textContent = (findIndex + 1) + "/" + findMatches.length;
  renderHighlight();

  const target = document.activeElement === replaceInput ? replaceInput : findInput;
  editor.focus({ preventScroll: true });
  editor.setSelectionRange(m.start, m.end);

  // 将匹配项滚动到可视区域（按行号估算，跳过折行误差影响不大）
  const lh = parseFloat(getComputedStyle(editor).lineHeight) || 22;
  const line = (editor.value.slice(0, m.start).match(/\n/g) || []).length;
  const top = line * lh;
  if (top < editor.scrollTop || top + lh > editor.scrollTop + editor.clientHeight - lh) {
    editor.scrollTop = Math.max(0, top - editor.clientHeight / 2);
  }
  syncEditorScroll();
  target.focus({ preventScroll: true });
}

function jumpMatch(dir) {
  if (!findMatches.length) {
    refreshFind(editor.selectionStart);
    return;
  }
  findIndex = (findIndex + dir + findMatches.length) % findMatches.length;
  selectMatch();
}

function replaceOne() {
  if (!findQuery || !findMatches.length) return;
  const m = findMatches[findIndex];
  if (!m) return;
  editor.setRangeText(replaceInput.value, m.start, m.end, "end");
  setDirty(true);
  refreshFind(m.start + replaceInput.value.length);
  replaceInput.focus({ preventScroll: true });
}

function replaceAll() {
  if (!findQuery) return;
  const pattern = findQuery.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(pattern, "gi");
  const count = (editor.value.match(re) || []).length;
  if (!count) {
    findCount.textContent = "无匹配";
    return;
  }
  editor.value = editor.value.replace(re, () => replaceInput.value);
  findMatches = [];
  findIndex = -1;
  renderHighlight();
  setDirty(true);
  findCount.textContent = "已替换 " + count + " 处";
}

$("btn-find-prev").addEventListener("click", () => jumpMatch(-1));
$("btn-find-next").addEventListener("click", () => jumpMatch(1));
$("btn-find-close").addEventListener("click", () => closeFind());
$("btn-replace").addEventListener("click", replaceOne);
$("btn-replace-all").addEventListener("click", replaceAll);

findInput.addEventListener("input", () => refreshFind(editor.selectionStart));
findInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    jumpMatch(e.shiftKey ? -1 : 1);
  } else if (e.key === "Escape") {
    e.preventDefault();
    closeFind();
  }
});
replaceInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    replaceOne();
  } else if (e.key === "Escape") {
    e.preventDefault();
    closeFind();
  }
});

document.addEventListener("keydown", (e) => {
  if (!(e.ctrlKey || e.metaKey) || $("app").classList.contains("hidden")) return;
  const key = e.key.toLowerCase();
  if (key === "f") {
    e.preventDefault();
    openFind(false);
  } else if (key === "h") {
    e.preventDefault();
    openFind(true);
  }
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !findBar.classList.contains("hidden")
    && $("confirm-modal").classList.contains("hidden")) {
    closeFind();
  }
});

// ---------------- 页内确认弹窗 ----------------

let confirmResolve = null;

function askConfirm(message, opts = {}) {
  if (confirmResolve) closeConfirm(false);
  return new Promise((resolve) => {
    confirmResolve = resolve;
    $("confirm-title").textContent = opts.title || "请确认";
    $("confirm-message").textContent = message;
    const ok = $("btn-confirm-ok");
    ok.textContent = opts.okText || "确定";
    ok.className = opts.danger ? "danger-solid" : "primary";
    $("confirm-modal").classList.remove("hidden");
    setTimeout(() => ok.focus(), 30);
  });
}

function closeConfirm(result) {
  if (!confirmResolve) return;
  const resolve = confirmResolve;
  confirmResolve = null;
  $("confirm-modal").classList.add("hidden");
  resolve(result);
}

$("btn-confirm-ok").addEventListener("click", () => closeConfirm(true));
$("btn-confirm-cancel").addEventListener("click", () => closeConfirm(false));
$("confirm-modal").addEventListener("click", (e) => {
  if (e.target === $("confirm-modal")) closeConfirm(false);
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("confirm-modal").classList.contains("hidden")) closeConfirm(false);
});

// ---------------- 未保存修改保护 ----------------

let dirty = false;

function setDirty(v) {
  dirty = v;
  $("cur-file").classList.toggle("dirty", v);
}

// 有未保存修改时二次确认，避免误操作丢失编辑内容
async function confirmDiscard() {
  if (!dirty) return true;
  return askConfirm("当前文件有未保存的修改，确定放弃吗？", {
    title: "放弃未保存的修改",
    okText: "放弃修改",
    danger: true,
  });
}

editor.addEventListener("input", () => { if (!dirty) setDirty(true); });
// Tab 键插入 4 个空格，而不是跳出编辑器
editor.addEventListener("keydown", (e) => {
  if (e.key !== "Tab" || e.shiftKey) return;
  e.preventDefault();
  editor.setRangeText("    ", editor.selectionStart, editor.selectionEnd, "end");
  renderHighlight();
  setDirty(true);
});
window.addEventListener("beforeunload", (e) => {
  if (!dirty) return;
  e.preventDefault();
  e.returnValue = "";
});

// ---------------- 自定义下拉框 ----------------

function closeSelects() {
  document.querySelectorAll(".select.open").forEach((wrap) => {
    wrap.classList.remove("open");
    const trigger = wrap.querySelector(".select-trigger");
    if (trigger) trigger.setAttribute("aria-expanded", "false");
  });
}

// 将原生 select 包装成自定义下拉框，原生 select 仅作为取值与 change 事件的数据源
function enhanceSelect(select) {
  const wrap = select.parentElement;
  if (!wrap || !wrap.classList.contains("select")) return;

  const emptyText = select.id === "backup-select" ? "暂无历史备份" : "暂无选项";
  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.className = "select-trigger";
  trigger.setAttribute("aria-haspopup", "listbox");
  trigger.setAttribute("aria-expanded", "false");
  trigger.innerHTML =
    '<span class="select-label"></span>' +
    '<svg class="chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';

  const menu = document.createElement("div");
  menu.className = "select-menu";

  select.classList.add("select-native");
  wrap.appendChild(trigger);
  wrap.appendChild(menu);

  const label = trigger.querySelector(".select-label");

  function sync() {
    const opt = select.options[select.selectedIndex];
    const text = opt ? opt.textContent : "";
    label.textContent = text;
    label.classList.toggle("placeholder", !select.value);
    trigger.disabled = select.disabled;
    trigger.title = opt && opt.title ? opt.title : text;
  }

  function render() {
    menu.innerHTML = "";
    let count = 0;
    for (const opt of select.options) {
      if (!opt.value) continue; // 跳过占位项
      const item = document.createElement("div");
      item.className = "select-option" + (opt.value === select.value ? " selected" : "");
      item.dataset.value = opt.value;
      item.textContent = opt.textContent;
      item.title = opt.title || opt.textContent;
      menu.appendChild(item);
      count++;
    }
    if (!count) {
      const tip = document.createElement("div");
      tip.className = "select-empty";
      tip.textContent = emptyText;
      menu.appendChild(tip);
    }
  }

  trigger.addEventListener("click", (e) => {
    e.stopPropagation();
    const isOpen = wrap.classList.contains("open");
    closeSelects();
    if (isOpen) return;
    render();
    wrap.classList.add("open");
    trigger.setAttribute("aria-expanded", "true");
  });

  menu.addEventListener("click", (e) => {
    const item = e.target.closest(".select-option");
    if (!item) return;
    select.value = item.dataset.value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
    sync();
    closeSelects();
  });

  // 备份列表等选项是动态重建的，监听后自动同步显示文案
  new MutationObserver(sync).observe(select, { childList: true, subtree: true });
  sync();
}

document.addEventListener("click", closeSelects);
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeSelects(); });

enhanceSelect($("tpl-select"));
enhanceSelect($("backup-select"));

// ---------------- 面板拖拽与移动端侧栏 ----------------

const appEl = $("app");
const mainEl = document.querySelector("main");
const asideEl = document.querySelector("aside");
const sideMask = $("side-mask");
const MOBILE_MAX = 860;

function closeSidebar() {
  asideEl.classList.remove("open");
  sideMask.classList.remove("show");
}

$("btn-menu").addEventListener("click", () => {
  if (asideEl.classList.contains("open")) {
    closeSidebar();
  } else {
    asideEl.classList.add("open");
    sideMask.classList.add("show");
  }
});
sideMask.addEventListener("click", closeSidebar);
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeSidebar(); });
window.addEventListener("resize", () => { if (window.innerWidth > MOBILE_MAX) closeSidebar(); });

// 通用拖拽：按下分隔条后跟随指针移动，松开即结束
function dragResize(handle, cursor, onMove) {
  if (!handle) return;
  handle.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    document.body.classList.add("resizing");
    document.body.style.cursor = cursor;
    handle.classList.add("dragging");

    const move = (ev) => onMove(ev);
    const stop = () => {
      handle.classList.remove("dragging");
      document.body.classList.remove("resizing");
      document.body.style.cursor = "";
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
  });
}

// 左侧栏宽度
dragResize($("resize-side"), "col-resize", (ev) => {
  if (window.innerWidth <= MOBILE_MAX) return;
  const left = appEl.getBoundingClientRect().left;
  const w = Math.min(480, Math.max(200, ev.clientX - left));
  appEl.style.setProperty("--side-w", w + "px");
});

// 底部控制台高度
dragResize($("resize-console"), "row-resize", (ev) => {
  const rect = mainEl.getBoundingClientRect();
  const h = Math.min(rect.height - 160, Math.max(96, rect.bottom - ev.clientY - 3));
  mainEl.style.setProperty("--console-h", h + "px");
});

// ---------------- 登录 ----------------

function hideBootLoader() {
  $("boot-loader").classList.add("hidden");
}

function showLogin() {
  hideBootLoader();
  $("login-overlay").classList.remove("hidden");
  $("app").classList.add("hidden");
  $("login-pwd").value = "";
  document.title = "ngx-lite 控制台";
  setTimeout(() => $("login-pwd").focus(), 50);
}

function showApp() {
  hideBootLoader();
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
    li.addEventListener("click", async () => {
      if (!(await confirmDiscard())) return;
      openFile(f.name).catch((err) => out("打开文件失败：" + err.message, "err"));
    });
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
  document.title = name + " · ngx-lite";
  renderHighlight();
  closeFind(false);
  setDirty(false);
  setEditorButtons(true);
  renderFileList();
  closeSidebar(); // 移动端选中文件后自动收起侧栏
  await loadBackups(name);
}

// 备份文件名形如 <配置名>.<YYYYMMDD_HHMMSS_mmm>.bak，下拉里只显示易读的时间，完整文件名放进 title
function fmtBackupLabel(b) {
  const m = /\.(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})_(\d{3})\.bak$/.exec(b.backup_name);
  if (!m) return b.backup_name;
  return m[1] + "-" + m[2] + "-" + m[3] + " " + m[4] + ":" + m[5] + ":" + m[6] + "." + m[7];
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
      opt.textContent = fmtBackupLabel(b);
      opt.title = b.backup_name;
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
  if (!(await confirmDiscard())) return;
  try {
    const data = await api("/api/confs/" + encodeURIComponent(currentFile) +
      "/backups/" + encodeURIComponent(backupName));
    currentMode = "backup";
    editor.value = data.content || "";
    editor.readOnly = true;
    $("cur-file").textContent = "[备份快照] " + backupName + "（只读）";
    renderHighlight();
    setDirty(false);
    setEditorButtons(false);
    renderFileList();
  } catch (err) {
    out("读取备份失败：" + err.message, "err");
  }
});

$("btn-restore").addEventListener("click", async () => {
  const backupName = $("backup-select").value;
  if (!backupName || !currentFile) return;
  if (!(await confirmDiscard())) return;
  if (!(await askConfirm("确认回滚 " + currentFile + " 到 " + backupName + " ？", {
    title: "回滚配置",
    okText: "回滚",
    danger: true,
  }))) return;
  try {
    const data = await api("/api/confs/" + encodeURIComponent(currentFile) + "/restore",
      { body: { backup_name: backupName } });
    if (data.restored && data.success === false) {
      outBlock("文件已回滚，但 nginx 配置校验未通过（其他配置可能仍有错误）", data.output || "", "warn");
    } else {
      outBlock("回滚结果", data.output || (data.success ? "回滚成功" : "回滚失败"),
        data.success ? "ok" : "err");
    }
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
  https: `# HTTPS 站点模板（证书路径按实际环境修改）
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

// ---------------- 新建配置文件弹窗 ----------------

let newBusy = false;

async function openNewModal() {
  if (!(await confirmDiscard())) return;
  $("new-name").value = "";
  $("new-err").textContent = "";
  const opt = $("tpl-select").selectedOptions[0];
  $("new-tpl-name").textContent = opt ? opt.textContent : "";
  $("new-modal").classList.remove("hidden");
  setTimeout(() => $("new-name").focus(), 30);
}

function closeNewModal() {
  if (newBusy) return;
  $("new-modal").classList.add("hidden");
}

// 未填写后缀时默认补全 .conf
function normalizeConfName(raw) {
  const name = raw.trim();
  if (!name) return "";
  if (name.endsWith(".conf") || name.endsWith(".conf.disabled")) return name;
  return name + ".conf";
}

async function submitNew() {
  if (newBusy) return;
  const errEl = $("new-err");
  const name = normalizeConfName($("new-name").value);
  errEl.textContent = "";
  if (!name) {
    errEl.textContent = "请输入配置文件名";
    $("new-name").focus();
    return;
  }
  newBusy = true;
  $("btn-new-ok").disabled = true;
  try {
    const content = TEMPLATES[$("tpl-select").value] || "";
    await api("/api/confs", { body: { name, content } });
    out("已创建配置文件：" + name, "ok");
    $("new-modal").classList.add("hidden");
    await loadFiles();
    await openFile(name);
  } catch (err) {
    errEl.textContent = err.message;
  } finally {
    newBusy = false;
    $("btn-new-ok").disabled = false;
  }
}

$("btn-new").addEventListener("click", openNewModal);
$("btn-new-cancel").addEventListener("click", closeNewModal);
$("btn-new-ok").addEventListener("click", submitNew);
$("new-name").addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    submitNew();
  }
});
$("new-modal").addEventListener("click", (e) => {
  if (e.target === $("new-modal")) closeNewModal();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("new-modal").classList.contains("hidden")) closeNewModal();
});

function setEditorButtons(enabled) {
  $("btn-format").disabled = !enabled;
  $("btn-save").disabled = !enabled;
  $("btn-apply").disabled = !enabled;
  $("btn-toggle").disabled = !enabled;
  $("btn-delete").disabled = !enabled;
}

// ---------------- 配置格式化 ----------------

// 统计一行中的净花括号数量（忽略字符串与行内注释里的花括号）
function braceDelta(line) {
  let delta = 0;
  let quote = "";
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === "\\") { i++; continue; }
      if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === "#") break; // 行内注释，其后内容忽略
    if (ch === "{") delta++;
    else if (ch === "}") delta--;
  }
  return delta;
}

// 以 4 空格为一级缩进规范化花括号层级，并压缩多余空行
function formatNginx(src) {
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  let depth = 0;
  let blank = false;

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) {
      if (out.length) blank = true; // 记录空行，连续空行只保留一个
      continue;
    }

    // 行首连续的闭合花括号先退回到对应层级
    let closers = 0;
    while (line[closers] === "}") closers++;
    const indentDepth = Math.max(0, depth - closers);

    if (blank && out.length) out.push("");
    blank = false;
    out.push("    ".repeat(indentDepth) + line);

    depth = Math.max(0, depth + braceDelta(line));
  }

  return out.join("\n");
}

function applyFormat() {
  if (!currentFile || currentMode !== "conf" || editor.readOnly) return;
  const before = editor.value;
  const formatted = formatNginx(before);
  if (formatted === before) {
    out("配置已是规范格式，无需调整", "ok");
    return;
  }
  // 使用 setRangeText 保留浏览器撤销栈，避免格式化后无法 Ctrl+Z 恢复
  editor.setRangeText(formatted, 0, before.length, "end");
  editor.focus();
  setDirty(true);
  renderHighlight();
  out("已格式化 " + currentFile + "（统一 4 空格缩进）", "ok");
}

$("btn-format").addEventListener("click", applyFormat);

async function save(apply) {
  if (!currentFile || currentMode !== "conf") return;
  try {
    const data = await api("/api/confs/" + encodeURIComponent(currentFile), {
      method: "PUT",
      body: { content: editor.value, auto_apply: apply },
    });
    setDirty(false);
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
  if (!(await confirmDiscard())) return;
  try {
    const data = await api("/api/confs/" + encodeURIComponent(currentFile) + "/toggle", { method: "PATCH" });
    if (data.reverted) {
      outBlock("启停失败（已回滚）", data.output || "", "err");
    } else if (data.success === false) {
      outBlock("切换已生效，但 nginx 配置校验未通过（其他配置可能仍有错误）", data.output || "", "warn");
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
  if (!(await confirmDiscard())) return;
  if (!(await askConfirm("确认删除 " + currentFile + " ？删除前会自动留存最终备份。", {
    title: "删除配置文件",
    okText: "删除",
    danger: true,
  }))) return;
  try {
    const data = await api("/api/confs/" + encodeURIComponent(currentFile), { method: "DELETE" });
    if (data.restored) {
      outBlock("删除失败（已自动恢复文件）", data.output || "", "err");
    } else if (data.success === false) {
      outBlock("已删除 " + currentFile + "，但 nginx 配置校验未通过（其他配置可能仍有错误）",
        data.output || "", "warn");
    } else {
      out("已删除 " + currentFile + (data.backup ? "（最终备份：" + data.backup + "）" : ""), "ok");
    }
    currentFile = null;
    editor.value = "";
    renderHighlight();
    $("cur-file").textContent = "未选择文件";
    document.title = "ngx-lite 控制台";
    setDirty(false);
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
    if (!$("confirm-modal").classList.contains("hidden")) return;
    if (!$("btn-apply").disabled) save(false);
  }
});

// Ctrl+Shift+F 快捷格式化
document.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === "f" || e.key === "F")) {
    e.preventDefault();
    if (!$("btn-format").disabled) applyFormat();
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
