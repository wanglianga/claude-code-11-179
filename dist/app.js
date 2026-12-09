// 街区派送工作台（修复版）
// ---------------------------------------------------------------------------
// 针对附件 dist/app.js 中三类缺陷的修复：
//  1) 启动即 Promise.all 预载 e1/h1/next 三个历史地图分区，且查询前还要
//     await 预载 Promise —— 首条指引被地图下载拖到 350ms 之外，且指引前
//     已有 3 次地图响应。修复：地图分区完全按需加载；查询只取 /lookup 编码，
//     用内置“公开入口目录”同步渲染指引，不等待任何地图。
//  2) 响应守卫被常量 f=true 短路（(f || o===t)），晚到的柳巷旧响应会覆盖
//     新切的槐巷结果（H1 -> E1 闪回）。修复：每次查询一个代次令牌，只有
//     最新代次允许落地；晚到响应只计数丢弃，绝不写入界面。
//  3) 签收只把裸编码写进 #receipt，不上报、不保留真实地点，也没有换牌复查。
//     修复：签收把“真实地点”等字段 POST /sync 入站点台账，凭证展示真实地点；
//     换牌复查调用 /api/plate-audit（旧 lab 缺失时用 /journal + 内置时间线
//     兜底），只读比对，不改写已签记录。
// 同时保留附件的全部 DOM 钩子：#old/#new/#huai/#unknown/#reused/#map/
// #adjacent/#sign、#result、#mapview、#geo、#receipt，以及 /lookup 裸字符串
// 协议与 /sync、/journal 接口，可直接配合题目 lab.py 使用。

const $ = (id) => document.getElementById(id);

// --- 站点公开入口目录（只含入口级指引，与 server/domain.py 保持一致） -------
const DIRECTORY = {
  E1: {
    code: 'E1', label: '柳巷 38 号 E1', short: '柳巷38', street: '柳巷', number: '38', map: 'e1',
    marker: 'E1 柳巷38',
    guide: '柳巷 38 号，入口 E1：街口转入柳巷前行约 120 米，门楣为 38 号牌的院门。',
    realLocation: '柳巷 38 号 E1（原柳巷旧 12 号入口，换牌后位置未变）',
  },
  E2: {
    code: 'E2', label: '柳巷 12 号 E2', short: '柳巷12', street: '柳巷', number: '12', map: 'e1',
    marker: 'E2 柳巷12',
    guide: '柳巷 12 号，入口 E2：旧号 12 重新分配后的现入口，位于柳巷中段。',
    realLocation: '柳巷 12 号 E2（2025-06 旧号重新分配后的入口）',
  },
  H1: {
    code: 'H1', label: '槐巷 12 号 H1', short: '槐巷12', street: '槐巷', number: '12', map: 'h1',
    marker: 'H1 槐巷12',
    guide: '槐巷 12 号，入口 H1：转入槐巷后第二处院门，门楣 12 号牌。',
    realLocation: '槐巷 12 号 H1',
  },
  N1: {
    code: 'N1', label: '相邻入口 N1', short: '相邻', street: '柳巷·槐巷街口', number: null, map: 'next',
    marker: 'N1 相邻',
    guide: '相邻入口 N1：与当前入口相邻，巷内步行可互通。',
    realLocation: '相邻入口 N1',
  },
};

// --- 五个试件（与 /lookup?kind= 的五种 kind 一一对应；日期约束见题面） -----
const SAMPLES = {
  old: {
    kind: 'old', orderId: 'PKG-LX-OLD-01', title: '柳巷旧单',
    printedAddress: '柳巷 12 号（旧门牌）', issueDate: '2024-03-12', expect: 'E1',
    basis: '签发日期 2024-03-12，在换牌与旧号重分配之前：当时柳巷 12 号即 E1；该入口后改挂 38 号牌且 E1 未变。按签发当时归属辨认 → E1（现柳巷 38 号）。',
  },
  new: {
    kind: 'new', orderId: 'PKG-LX-NEW-02', title: '柳巷现址',
    printedAddress: '柳巷 38 号', issueDate: '2025-11-08', expect: 'E1',
    basis: '签发日期 2025-11-08；面单为换牌后的现址柳巷 38 号，对应入口 E1。',
  },
  huai: {
    kind: 'huai', orderId: 'PKG-HX-OLD-03', title: '槐巷旧单',
    printedAddress: '槐巷 12 号', issueDate: '2024-05-20', expect: 'H1',
    basis: '签发日期 2024-05-20；槐巷 12 号门牌从未变更，始终通往 H1。',
  },
  unknown: {
    kind: 'unknown', orderId: 'PKG-UNKNOWN-04', title: '日期不明单',
    printedAddress: '12 号（街名与签发日期均缺失）', issueDate: null, expect: '待核',
    basis: '缺签发日期，且“12 号”在两处都说得通：柳巷旧 12 号历史归 E1（今 38 号）、旧号重分配后归 E2；槐巷 12 号归 H1。按规则须待核，不得直接指引。',
    candidates: ['E1', 'E2', 'H1'],
  },
  reused: {
    kind: 'reused', orderId: 'PKG-LX-REUSE-05', title: '旧号重新分配单',
    printedAddress: '柳巷 12 号（旧号新用）', issueDate: '2026-09-02', expect: 'E2',
    basis: '签发日期 2026-09-02，晚于 2025-06 旧号重分配：此时柳巷 12 号按当时归属辨认 → E2。',
  },
};

const PLATE_TIMELINE = [
  { date: '2024-09-01', detail: '柳巷旧 12 号换牌为 38 号；原入口 E1 位置与归属不变。' },
  { date: '2025-06-01', detail: '旧号“12”重新分配给入口 E2；此后柳巷 12 号 = E2。' },
];
const CURRENT_PLATES = [
  { street: '柳巷', number: '38', code: 'E1', label: '柳巷 38 号 E1' },
  { street: '柳巷', number: '12', code: 'E2', label: '柳巷 12 号 E2' },
  { street: '槐巷', number: '12', code: 'H1', label: '槐巷 12 号 H1' },
];

// --- 运行态与核验计量 -------------------------------------------------------
const net = { mapResponses: 0, mapEvents: [] };
const metrics = {
  firstQuery: null,   // {waitMs, delta, total, code}
  openMap: null,      // {waitMs, delta, total, partition}
  adjacent: null,     // {waitMs, delta, total, partition}
  staleDropped: 0,
  queryCount: 0,
};
let queryEpoch = 0;        // 查询代次：只允许最新一次查询落地
let mapEpoch = 0;          // 街图代次：防止快速切换分区时旧图覆盖新图
let current = null;        // 当前已落地的指引
const receipts = new Map(); // orderId -> 签收行（本地凭证缓存）

// 供 Playwright 验证脚本读取的权威页面内指标
window.__delivery = {
  getMetrics() {
    return {
      metrics: JSON.parse(JSON.stringify(metrics)),
      mapResponses: net.mapResponses,
      mapEvents: net.mapEvents.map((e) => ({ ...e })),
      queryEpoch,
      current: current
        ? { orderId: current.sample.orderId, kind: current.sample.kind, code: current.code,
            pending: current.pending, latencyMs: Math.round(current.latencyMs) }
        : null,
      receipts: [...receipts.values()],
    };
  },
};

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function renderMetrics() {
  const set = (id, v) => { $(id).textContent = v; };
  const f = metrics.firstQuery, m = metrics.openMap, a = metrics.adjacent;
  set('m-first-wait', f ? f.waitMs : '—');
  set('m-first-delta', f ? f.delta : '—');
  set('m-first-total', f ? f.total : '0');
  set('m-map-wait', m ? m.waitMs : '—');
  set('m-map-delta', m ? m.delta : '—');
  set('m-map-total', m ? m.total : '0');
  set('m-adj-wait', a ? a.waitMs : '—');
  set('m-adj-delta', a ? a.delta : '—');
  set('m-adj-total', a ? a.total : '0');
  $('metrics-note').textContent =
    '考核口径：冷开 390×844 Chromium，仅查有日期的柳巷旧单时，确认查询后首条可用指引须 ≤ 350ms，' +
    '且指引出现前 /map-*.json 响应数为 0。' +
    (metrics.staleDropped ? ` 已拦截 ${metrics.staleDropped} 次晚到旧响应（代次守卫生效）。` : '');
}

// --- 查询：即时指引，不等待地图 ---------------------------------------------
function setQueryStatus(msg, cls = '') {
  const el = $('query-status');
  el.textContent = msg || '';
  el.className = 'query-status' + (cls ? ' ' + cls : '');
}

async function queryKind(kind) {
  const sample = SAMPLES[kind];
  if (!sample) return;
  const epoch = ++queryEpoch;
  metrics.queryCount += 1;
  const t0 = performance.now();
  setQueryStatus(`正在确认查询：${sample.title}…`);

  let code;
  try {
    // 附件实验室协议：GET /lookup?kind=... 返回裸 JSON 字符串；old 服务端延迟 200ms。
    const resp = await fetch(`/lookup?kind=${encodeURIComponent(kind)}`, { cache: 'no-store' });
    code = await resp.json();
  } catch (err) {
    if (epoch === queryEpoch) setQueryStatus('查询请求失败，请检查演示服务器后重试。', 'err');
    return;
  }
  const latencyMs = performance.now() - t0;

  // 关键修复：非最新代次的响应（典型：柳巷 old 慢响应晚于槐巷 huai 快响应）
  // 一律丢弃，绝不写入 #result / current，杜绝“槐巷结果闪回柳巷”。
  if (epoch !== queryEpoch) {
    metrics.staleDropped += 1;
    renderMetrics();
    return;
  }

  const pending = code === '待核' || sample.issueDate === null;
  const entry = pending ? null : DIRECTORY[code] || null;
  current = { sample, code: pending ? null : code, pending, entry, latencyMs };

  renderGuidance(current);
  setQueryStatus('');

  // 首查考核行：页面会话内第一次“柳巷旧单（有日期）”查询
  if (kind === 'old' && !metrics.firstQuery) {
    const total = net.mapResponses;
    metrics.firstQuery = { waitMs: Math.round(latencyMs), delta: total, total, code: code };
  }
  renderMetrics();
  updateSignButton();
}

function renderGuidance(cur) {
  const out = $('result');
  if (cur.pending) {
    const chips = cur.sample.candidates
      .map((c) => `<span class="chip" data-code="${c}">${esc(DIRECTORY[c].label)}</span>`).join('');
    out.innerHTML = `
      <div class="guide-card review" data-status="review" data-code="pending">
        <div class="guide-head">
          <span class="code-badge warn">待核</span>
          <strong>${esc(cur.sample.title)}</strong>
          <span class="pill pill-warn">须站点待核</span>
        </div>
        <p class="guide-addr">面单：${esc(cur.sample.printedAddress)} ｜ 签发日期：${cur.sample.issueDate ? esc(cur.sample.issueDate) : '缺失'}</p>
        <p class="guide-basis">${esc(cur.sample.basis)}</p>
        <div class="candidates" aria-label="候选入口">${chips}</div>
        <p class="guide-meta">确认查询 → 待核结论 ${cur.latencyMs.toFixed(0)} ms ｜ 指引出现前地图响应 ${net.mapResponses} 次</p>
        <button id="submit-review" class="btn-warn" type="button">提交站点待核</button>
      </div>`;
    $('submit-review').addEventListener('click', submitReview);
    return;
  }
  const e = cur.entry;
  out.innerHTML = `
    <div class="guide-card ok" data-status="guidance" data-code="${esc(e.code)}">
      <div class="guide-head">
        <span class="code-badge">${esc(e.code)}</span>
        <strong>${esc(e.label)}</strong>
        <span class="pill pill-ok">首个可用指引</span>
      </div>
      <p class="guide-text">${esc(e.guide)}</p>
      <p class="guide-basis">归属辨认：${esc(cur.sample.basis)}</p>
      <p class="guide-addr">试件 ${esc(cur.sample.orderId)} ｜ 面单「${esc(cur.sample.printedAddress)}」｜ 签发 ${esc(cur.sample.issueDate || '—')}</p>
      <p class="guide-meta">确认查询 → 指引渲染 ${cur.latencyMs.toFixed(0)} ms ｜ 指引出现前地图响应 ${net.mapResponses} 次</p>
    </div>`;
}

// --- 街图：按需加载分区 + canvas 道路 + 可点开的入口标记 --------------------
async function fetchMapPartition(partition) {
  const url = `/map-${partition}.json`;
  const t0 = performance.now();
  const resp = await fetch(url, { cache: 'no-store' });
  if (!resp.ok) throw new Error(`map ${partition} HTTP ${resp.status}`);
  const data = await resp.json();
  const ms = performance.now() - t0;
  net.mapResponses += 1; // 一次 /map-*.json 响应计一次地图响应
  net.mapEvents.push({ partition, ms: Math.round(ms), at: Math.round(performance.now()) });
  return { data, ms };
}

async function openMap(partition, stepKey) {
  const p = partition || (current && !current.pending && current.entry ? current.entry.map : 'e1');
  const epoch = ++mapEpoch;
  const before = net.mapResponses;
  $('mapview').innerHTML = `<div class="map-loading">街图分区 /map-${esc(p)}.json 加载中…（题目服务器对地图分区模拟 450ms 响应）</div>`;
  let data, ms;
  try {
    ({ data, ms } = await fetchMapPartition(p));
  } catch (err) {
    if (epoch === mapEpoch) $('mapview').innerHTML = `<div class="map-error">街图分区 ${esc(p)} 加载失败：${esc(err.message)}</div>`;
    return;
  }
  if (epoch !== mapEpoch) return; // 旧分区晚到，不覆盖当前街图
  renderMap(data, p, ms);
  // 与旧版行为一致：打开街图即把分区 label 同步到 #geo
  $('geo').textContent = data.label;

  const waitMs = Math.round(ms);
  const delta = net.mapResponses - before;
  if (stepKey === 'openMap' || (!metrics.openMap && stepKey !== 'adjacent')) {
    metrics.openMap = { waitMs, delta, total: net.mapResponses, partition: p };
  }
  if (stepKey === 'adjacent') {
    metrics.adjacent = { waitMs, delta, total: net.mapResponses, partition: p };
  }
  renderMetrics();
}

function markerPositions(partition) {
  // 标记位置为画布百分比坐标；与分区公开入口对应
  if (partition === 'h1') {
    return { primary: { code: 'H1', x: 50, y: 56 }, adjacent: { code: 'N1', x: 80, y: 26 } };
  }
  if (partition === 'next') {
    return { primary: { code: 'N1', x: 62, y: 40 }, adjacent: { code: 'E1', x: 26, y: 66 } };
  }
  return { primary: { code: 'E1', x: 54, y: 60 }, adjacent: { code: 'N1', x: 80, y: 24 } };
}

function renderMap(data, partition, ms) {
  const pos = markerPositions(partition);
  const primary = DIRECTORY[pos.primary.code];
  const adjacent = DIRECTORY[pos.adjacent.code];
  $('mapview').innerHTML = `
    <div class="map-card" data-partition="${esc(partition)}">
      <div class="map-head">
        <strong>${esc(data.label || primary.label)}</strong>
        <span class="map-meta">分区 ${esc(partition)} ｜ 道路记录 ${Array.isArray(data.roads) ? data.roads.length : 0} 条 ｜ 本次加载 ${Math.round(ms)} ms ｜ 累计地图响应 ${net.mapResponses}</span>
      </div>
      <div class="canvas-wrap">
        <canvas id="street-canvas" width="720" height="460" aria-label="街区道路示意图"></canvas>
        <button type="button" id="map-marker-current" class="map-marker marker-current"
                style="left:${pos.primary.x}%;top:${pos.primary.y}%" data-code="${primary.code}"
                aria-label="点开当前入口 ${esc(primary.label)}">${esc(primary.marker)}</button>
        <button type="button" id="map-marker-adjacent" class="map-marker marker-adjacent"
                style="left:${pos.adjacent.x}%;top:${pos.adjacent.y}%" data-code="${adjacent.code}"
                aria-label="点开相邻入口 ${esc(adjacent.label)}">${esc(adjacent.marker)}</button>
      </div>
      <div class="map-entrance-list">
        <button type="button" id="map-entrance-current" class="entrance-btn primary" data-code="${primary.code}">
          点开当前入口：${esc(primary.label)}
        </button>
        <button type="button" id="map-entrance-adjacent" class="entrance-btn" data-code="${adjacent.code}">
          点开相邻入口：${esc(adjacent.label)}
        </button>
      </div>
    </div>`;
  drawRoads($('street-canvas'), data, partition);

  const openDetail = (code) => showEntranceDetail(code);
  const currentBtns = [$('map-marker-current'), $('map-entrance-current')];
  const adjacentBtns = [$('map-marker-adjacent'), $('map-entrance-adjacent')];
  currentBtns.forEach((b) => b && b.addEventListener('click', () => openDetail(pos.primary.code)));
  adjacentBtns.forEach((b) => b && b.addEventListener('click', () => {
    // 在 next 分区上，“相邻”指回 E1 柳巷分区；其余分区的相邻入口是 N1（加载 next 分区）
    if (partition === 'next') {
      openMap('e1');
      showEntranceDetail('E1');
    } else {
      openMap('next', 'adjacent');
    }
  }));
}

// 把分区 roads（40 条 × 100 个 0..99 坐标序列的道路记录）绘制成示意街图
function drawRoads(canvas, data, partition) {
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height;
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = '#f4f6f9';
  ctx.fillRect(0, 0, W, H);

  const roads = Array.isArray(data.roads) ? data.roads : [];
  ctx.lineCap = 'round';
  roads.forEach((road, ri) => {
    if (!Array.isArray(road) || road.length < 2) return;
    const yBase = 26 + (ri / Math.max(1, roads.length - 1)) * (H - 52);
    ctx.beginPath();
    road.forEach((v, i) => {
      const x = 18 + (Number(v) / 99) * (W - 36);
      const y = yBase + Math.sin(i * 0.35 + ri * 0.7) * 2.2;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = ri % 5 === 0 ? '#b9c6d4' : '#d3dce6';
    ctx.lineWidth = ri % 5 === 0 ? 4 : 2.4;
    ctx.stroke();
  });

  // 几条纵向连通街
  ctx.strokeStyle = '#c4d0dd';
  ctx.lineWidth = 3.5;
  [0.24, 0.52, 0.78].forEach((fx) => {
    ctx.beginPath();
    ctx.moveTo(W * fx, 18);
    ctx.lineTo(W * fx + 14, H - 18);
    ctx.stroke();
  });

  // 街巷名
  ctx.fillStyle = 'rgba(31,78,121,.55)';
  ctx.font = '600 22px system-ui, sans-serif';
  const streetName = partition === 'h1' ? '槐 巷' : partition === 'next' ? '街 口' : '柳 巷';
  ctx.fillText(streetName, 20, 30);
  ctx.font = '13px system-ui, sans-serif';
  ctx.fillStyle = 'rgba(93,107,122,.8)';
  ctx.fillText('历史门牌地图分区（道路记录由 /map-' + partition + '.json 提供）', 20, H - 12);
}

function showEntranceDetail(code) {
  const e = DIRECTORY[code];
  if (!e) return;
  $('geo').textContent = `已点开 ${e.label}：${e.guide}`;
}

// --- 签收：真实地点随 /sync 上报并在凭证中保留 ------------------------------
function updateSignButton() {
  const btn = $('sign');
  if (!current) { btn.disabled = false; btn.textContent = '确认签收'; return; }
  if (current.pending) { btn.disabled = false; btn.textContent = '待核单不可签收'; return; }
  if (receipts.has(current.sample.orderId)) { btn.disabled = true; btn.textContent = '已签收 ✓'; return; }
  btn.disabled = false;
  btn.textContent = '确认签收';
}

function receiptBlocked(message) {
  $('receipt').innerHTML = `<div class="receipt-blocked">${esc(message)}</div>`;
}

function renderReceipt(row) {
  const syncText = row.offline
    ? '本地凭证（/sync 不可达，未同步）'
    : row.syncAck
      ? `已上报站点 /sync，站点确认单号：${esc((row.syncAck || []).join(', ') || row.id)}`
      : '已写入本地凭证';
  $('receipt').innerHTML = `
    <div class="receipt-card signed" data-order-id="${esc(row.id)}" data-code="${esc(row.code)}">
      <h3>✓ 现场签收凭证 <span class="pill pill-ok">已签收</span></h3>
      <div class="receipt-row"><span class="k">试件单号</span><span class="v">${esc(row.id)}</span></div>
      <div class="receipt-row"><span class="k">试件</span><span class="v">${esc(row.orderTitle)}（${esc(row.kind)}）</span></div>
      <div class="receipt-row"><span class="k">面单地址</span><span class="v">${esc(row.printedAddress)}</span></div>
      <div class="receipt-row"><span class="k">签发日期</span><span class="v">${esc(row.issueDate || '缺失')}</span></div>
      <div class="receipt-row"><span class="k">签收员</span><span class="v">${esc(row.signedBy)}</span></div>
      <div class="receipt-row"><span class="k">签收时间</span><span class="v">${esc(row.signedAt)}</span></div>
      <div class="receipt-location" data-real-location>真实地点：${esc(row.location)}</div>
      <div class="receipt-row"><span class="k">站点同步</span><span class="v">${esc(syncText)}</span></div>
      <p class="receipt-hint" style="margin:8px 0 0">真实地点按签收时归属永久留痕；后续换牌/旧号重分配只影响当前门牌映射，不改写本凭证。</p>
    </div>`;
}

async function onSign() {
  if (!current) { receiptBlocked('请先查询一件试件并得到确定入口指引，再办理签收。'); return; }
  if (current.pending) {
    receiptBlocked('该单缺签发日期且柳巷 / 槐巷两处都说得通，已置「待核」，须站点复核确认后才能签收。');
    return;
  }
  const orderId = current.sample.orderId;
  if (receipts.has(orderId)) { renderReceipt(receipts.get(orderId)); return; }

  const e = current.entry;
  const row = {
    id: orderId,
    kind: current.sample.kind,
    orderTitle: current.sample.title,
    printedAddress: current.sample.printedAddress,
    issueDate: current.sample.issueDate,
    code: e.code,
    entranceName: e.label,
    location: e.realLocation, // 真实地点：签收时的物理入口，不随换牌改变
    status: 'signed',
    signedBy: 'D179（派送员）',
    signedAt: new Date().toISOString(),
  };
  const btn = $('sign');
  btn.disabled = true;
  btn.textContent = '同步中…';
  try {
    const resp = await fetch('/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify([row]),
    });
    row.syncAck = await resp.json();
  } catch (err) {
    row.offline = true;
  }
  receipts.set(orderId, row);
  renderReceipt(row);
  updateSignButton();
  await refreshJournal();
}

async function submitReview() {
  const s = SAMPLES.unknown;
  const row = {
    id: s.orderId,
    kind: 'unknown',
    orderTitle: s.title,
    printedAddress: s.printedAddress,
    issueDate: null,
    candidates: s.candidates,
    status: 'pending_review',
    submittedBy: 'D179（派送员）',
    submittedAt: new Date().toISOString(),
  };
  const btn = $('submit-review');
  if (btn) { btn.disabled = true; btn.textContent = '提交中…'; }
  try {
    await fetch('/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify([row]),
    });
  } catch (err) { /* 台账刷新会暴露不可达 */ }
  if (btn) { btn.disabled = true; btn.textContent = '已提交站点待核 ✓'; }
  await refreshJournal();
}

// --- 站点台账与换牌复查 ------------------------------------------------------
async function refreshJournal() {
  const panel = $('journal-panel');
  let rows = [];
  try {
    const resp = await fetch('/journal', { cache: 'no-store' });
    rows = await resp.json();
  } catch (err) {
    panel.innerHTML = '<p class="muted">/journal 暂不可达（使用题目 lab.py 以外的静态服务时属正常）。</p>';
    return;
  }
  if (!rows.length) { panel.innerHTML = '<p class="muted">暂无上报记录。</p>'; return; }
  panel.innerHTML = rows.map((r) => `
    <div class="journal-row" data-journal-id="${esc(r.id)}">
      <span><span class="j-id">${esc(r.id)}</span> · ${esc(r.status || 'booked')}${r.code ? ' · ' + esc(r.code) : ''}${r.location ? ' · ' + esc(r.location) : ''}</span>
      <span class="j-status ${esc(r.status || '')}">${r.status === 'signed' ? '已签收' : r.status === 'pending_review' ? '待核' : '已入账'}</span>
    </div>`).join('');
}

function renderAuditFallback(rows) {
  return {
    timeline: PLATE_TIMELINE,
    currentPlates: CURRENT_PLATES,
    records: rows.filter((r) => r.status === 'signed' || r.location).map((r) => {
      const sample = Object.values(SAMPLES).find((s) => s.orderId === r.id) || SAMPLES[r.kind];
      const expectedCode = sample && sample.expect !== '待核' ? sample.expect : r.code;
      return {
        id: r.id, kind: r.kind, orderTitle: r.orderTitle, printedAddress: r.printedAddress,
        issueDate: r.issueDate, signedAt: r.signedAt,
        storedCode: r.code, storedLocation: r.location, storedLabel: r.entranceName,
        recheckCode: expectedCode,
        locationRetained: !!(r.code && expectedCode === r.code && r.location),
      };
    }),
    policy: '已签收件保留签收时真实地点；换牌复查只比对、不改写。',
  };
}

function renderAudit(audit) {
  const timelineHtml = (audit.timeline || []).map((e) => `
    <li><span class="t-date">${esc(e.date)}</span> · ${esc(e.detail || e.desc || '')}</li>`).join('');
  const platesHtml = `
    <table class="plate-table">
      <thead><tr><th>街巷</th><th>当前门牌</th><th>公开入口</th></tr></thead>
      <tbody>${(audit.currentPlates || []).map((p) => `
        <tr><td>${esc(p.street)}</td><td>${esc(p.number)} 号</td><td><strong>${esc(p.code)}</strong> · ${esc(p.label || '')}</td></tr>`).join('')}
      </tbody>
    </table>`;
  const recordsHtml = (audit.records || []).length ? audit.records.map((r) => `
    <div class="audit-record" data-audit-id="${esc(r.id)}">
      <div class="ar-head">
        <span>${esc(r.id)} · ${esc(r.orderTitle || r.kind || '')}</span>
        <span class="retain-badge ${r.locationRetained ? '' : 'bad'}">${r.locationRetained ? '真实地点已保留 ✓' : '需人工核对'}</span>
      </div>
      <p>签发日期：${esc(r.issueDate || '缺失')} ｜ 面单：${esc(r.printedAddress || '—')}${r.signedAt ? ` ｜ 签收于 ${esc(r.signedAt)}` : ''}</p>
      <p>签收真实地点（凭证原值）：<strong>${esc(r.storedLocation || r.storedLabel || '—')}</strong>（入口 ${esc(r.storedCode || '—')}）</p>
      <p>按签发日期复查的当时归属：<strong>${esc(r.recheckCode || '待核')}</strong>${r.recheckCode && r.storedCode && r.recheckCode === r.storedCode ? ' —— 与签收地点一致，换牌未改写。' : ' —— 存在差异，需站点复核。'}</p>
    </div>`).join('') : '<p class="muted">台账中还没有已签收记录：请先完成一次现场签收。</p>';
  $('audit-panel').innerHTML = `
    <ul class="timeline">${timelineHtml}</ul>
    ${platesHtml}
    ${recordsHtml}
    <p class="audit-policy">${esc(audit.policy || '已签收件保留真实地点，复查只读不改写。')}</p>`;
}

async function runAudit() {
  const panel = $('audit-panel');
  panel.innerHTML = '<p class="muted">正在调取台账与门牌时间线进行复查…</p>';
  let audit = null;
  try {
    const resp = await fetch('/api/plate-audit', { cache: 'no-store' });
    if (resp.ok) audit = await resp.json();
  } catch (err) { /* 走兜底 */ }
  if (!audit) {
    let rows = [];
    try { rows = await (await fetch('/journal', { cache: 'no-store' })).json(); } catch (err) { rows = []; }
    audit = renderAuditFallback(rows);
  }
  renderAudit(audit);
}

// --- 事件绑定（保留附件按钮 id 与行为语义） ----------------------------------
function init() {
  ['old', 'new', 'huai', 'unknown', 'reused'].forEach((kind) => {
    $(kind).addEventListener('click', () => queryKind(kind));
  });
  $('map').addEventListener('click', () => openMap(undefined, 'openMap'));
  $('adjacent').addEventListener('click', () => openMap('next', 'adjacent'));
  $('sign').addEventListener('click', onSign);
  $('audit').addEventListener('click', runAudit);
  $('refresh-journal').addEventListener('click', refreshJournal);
  renderMetrics();
  updateSignButton();
  refreshJournal();
}

init();
