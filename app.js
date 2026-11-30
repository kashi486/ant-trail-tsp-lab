'use strict';
const $ = id => document.getElementById(id);

/* ---------- theme & constants ---------- */
const C = {
  bg: '#0a1016', grid: 'rgba(150,180,200,.055)', frame: 'rgba(150,180,200,.14)', tick: 'rgba(160,185,200,.5)',
  city: '#eef4f8', label: '#c3d1db', ant: '#ffb547', best: '#38e1a6', pher: '94,196,255',
  cross: 'rgba(200,220,235,.22)', danger: '#ff7a7a'
};
const SANS = '-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif';
const MONO = '"SF Mono",ui-monospace,Menlo,Consolas,monospace';
const STAGES = ['单只蚂蚁构造', '多轮蚁群搜索', '最终路线巡游'];
const GL = 48, GB = 28;           // left / bottom gutters reserved for axis labels
const MAX_CITIES = 50, HIT_R = 10;

const map = $('map'), chart = $('chart'), wrap = $('mapwrap');
let cities = ACO.DEFAULT.map(r => r.slice()), run = null, stage = 0, pos = 0, playing = false, busy = false, last = 0;
let zoom = 1, pan = [0, 0], picking = false, frozen = null, hover = null, selected = -1, lastPick = null, drag = null, suppressClick = false;

/* ---------- helpers ---------- */
const textOf = cs => cs.map(r => r.join('\t')).join('\n');
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
function setStatus(t, live = false) { $('status').textContent = t; $('status').classList.toggle('live', live); }
function showError(e) { $('error').textContent = e && e.message || e; }
function parseLoose(text) {
  const lines = text.trim().split(/\r?\n/).filter(s => s.trim());
  if (!lines.length) return [];
  if (lines.length === 1) {
    const r = lines[0].trim().split(/[\s,，;；]+/).map(Number);
    if (r.length !== 3 || r.some(n => !Number.isFinite(n)) || !Number.isInteger(r[0]) || r[0] < 1) throw Error('每行须为三列：编号、X、Y');
    return [r];
  }
  return ACO.parse(text);
}
function params() {
  const p = {};
  for (const id of ['ants', 'iterations', 'alpha', 'beta', 'rho', 'q', 'seed']) {
    const input = $(id), v = Number(input.value);
    if (input.value === '' || !Number.isFinite(v) || v < Number(input.min) || v > Number(input.max)) throw Error('请检查参数：' + input.parentElement.firstChild.textContent.trim());
    p[id] = v;
  }
  for (const id of ['ants', 'iterations', 'seed']) if (!Number.isInteger(p[id])) throw Error('数量、次数、种子须为整数');
  return p;
}

/* ---------- city list ---------- */
function setCities(next, { keepView = false, message = '' } = {}) {
  cities = next;
  if (!keepView) { zoom = 1; pan = [0, 0]; frozen = picking ? fit(next) : null; }
  if (selected >= cities.length) selected = -1;
  $('coords').value = textOf(cities);
  $('error').textContent = '';
  renderTable();
  resetRun();
  if (message) setStatus(message);
}
function renderTable() {
  const box = $('citytable');
  $('count').textContent = cities.length + ' 个城市';
  $('count2').textContent = cities.length;
  if (!cities.length) { box.innerHTML = '<div class="empty">暂无城市<br>开启「取点模式」，在画布上点击即可添加</div>'; return; }
  box.innerHTML = '<table><thead><tr><th>编号</th><th>X</th><th>Y</th><th></th></tr></thead><tbody>' +
    cities.map((r, i) => `<tr data-i="${i}"${i === selected ? ' class="sel"' : ''}>` +
      r.map((v, j) => `<td><input type="number" step="any" value="${v}" aria-label="城市 ${r[0]} ${['编号', 'X', 'Y'][j]}"></td>`).join('') +
      `<td><button class="del" data-del="${i}" title="删除" aria-label="删除城市 ${r[0]}">×</button></td></tr>`).join('') +
    '</tbody></table>';
}
function markSelected() {
  $('citytable').querySelectorAll('tr[data-i]').forEach(tr => tr.classList.toggle('sel', +tr.dataset.i === selected));
}
function scrollRow(i, flash) {
  const box = $('citytable'), tr = box.querySelector(`tr[data-i="${i}"]`);
  if (!tr) return;
  box.scrollTo({ top: tr.offsetTop - box.clientHeight / 2 + tr.offsetHeight / 2, behavior: 'smooth' });
  if (flash) { tr.classList.add('flash'); requestAnimationFrame(() => requestAnimationFrame(() => tr.classList.remove('flash'))); }
}
function applyTable() {
  const rows = [...$('citytable').querySelectorAll('tbody tr')].map(tr => [...tr.querySelectorAll('input')].map(x => x.value).join('\t')).join('\n');
  try {
    cities = parseLoose(rows);
    $('coords').value = textOf(cities);
    $('error').textContent = '';
    $('count').textContent = cities.length + ' 个城市';
    resetRun();
    setStatus('坐标已更新');
  } catch (e) { showError(e); }
}
function applyText() {
  try { setCities(parseLoose($('coords').value), { message: '坐标已应用，点击开始探索' }); } catch (e) { showError(e); }
}
function addCity(x, y) {
  if (cities.length >= MAX_CITIES) return showError('最多支持 50 个城市');
  if (cities.some(r => r[1] === x && r[2] === y)) return showError('该位置已有城市');
  const id = cities.reduce((m, r) => Math.max(m, r[0]), 0) + 1;
  lastPick = [id, x, y];
  selected = cities.length;
  setCities([...cities, [id, x, y]], { keepView: true, message: `已添加城市 #${id}（${x}, ${y}）` });
  scrollRow(cities.length - 1, true);
  updateReadout();
}
function removeCity(i) {
  const gone = cities[i];
  if (lastPick && lastPick[0] === gone[0]) lastPick = null;
  selected = -1;
  setCities(cities.filter((_, k) => k !== i), { keepView: picking, message: `已删除城市 #${gone[0]}` });
  updateReadout();
}

/* ---------- pick mode ---------- */
function setPicking(on) {
  picking = on;
  if (on) { playing = false; frozen = fit(cities); }
  else { frozen = null; zoom = 1; pan = [0, 0]; }
  wrap.classList.toggle('picking', on);
  $('pick').setAttribute('aria-pressed', on);
  $('picklabel').textContent = on ? '取点中' : '取点模式';
  if (on) setStatus('取点模式 · 视图已锁定', true); else setStatus(cities.length >= 2 ? '取点完成，点击开始探索' : '至少需要 2 个城市');
  sync(); draw();
}
function clearAndPick() {
  if (!picking) setPicking(true);
  lastPick = null; selected = -1;
  setCities([], { keepView: true, message: '画布已清空 · 点击添加城市' });
  updateReadout();
}

/* ---------- view transform ---------- */
function fit(cs) {
  if (!cs.length) return { minX: 0, maxX: 100, minY: 0, maxY: 100 };
  const xs = cs.map(r => r[1]), ys = cs.map(r => r[2]);
  const b = { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
  if (b.maxX === b.minX && b.maxY === b.minY) { b.minX -= 10; b.maxX += 10; b.minY -= 10; b.maxY += 10; }
  return b;
}
function view(w, h) {
  const b = frozen || fit(cities), sx = b.maxX - b.minX, sy = b.maxY - b.minY, pw = w - GL, ph = h - GB;
  const base = Math.min(sx > 0 ? (pw - 96) / sx : Infinity, sy > 0 ? (ph - 84) / sy : Infinity);
  const scale = (Number.isFinite(base) && base > 0 ? base : 1) * zoom;
  const cx = (b.maxX + b.minX) / 2, cy = (b.maxY + b.minY) / 2, ox = GL + pw / 2 + pan[0], oy = ph / 2 + pan[1];
  return {
    w, h, pw, ph, scale,
    toS: (x, y) => [ox + (x - cx) * scale, oy - (y - cy) * scale],
    toW: (X, Y) => [cx + (X - ox) / scale, cy + (oy - Y) / scale],
    inPlot: (X, Y) => X >= GL && X <= w && Y >= 0 && Y <= ph
  };
}
const decimals = v => clamp(Math.ceil(-Math.log10(1 / v.scale)), 0, 6);
function nice(raw) { const p = 10 ** Math.floor(Math.log10(raw)), m = raw / p; return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p; }
function hitCity(v, X, Y) {
  let best = -1, bd = HIT_R;
  cities.forEach((r, i) => { const [x, y] = v.toS(r[1], r[2]), d = Math.hypot(x - X, y - Y); if (d < bd) { bd = d; best = i; } });
  return best;
}
function mapView() { const r = map.getBoundingClientRect(); return view(r.width, r.height); }
function local(e) { const r = map.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }

/* ---------- playback state ---------- */
function duration() { return !run ? 1 : stage === 1 ? run.rounds.length : cities.length; }
function resetRun() { run = null; playing = false; pos = 0; stage = 0; sync(); draw(); }
function advance() { if (pos >= duration()) { if (stage < 2) { stage++; pos = 0; } else { pos = duration(); playing = false; } } }
function state() {
  if (!run) return null;
  if (stage === 0) return { route: run.first.route, tau: null, best: null, k: 0, f: pos / cities.length };
  if (stage === 1) { const k = Math.min(Math.floor(pos), run.rounds.length - 1); return { ...run.rounds[k], tau: k === 0 ? null : run.rounds[k - 1].tau, k: k + 1, f: Math.min(1, pos - k) }; }
  return { ...run.rounds.at(-1), k: run.rounds.length, f: pos / cities.length };
}
function sync() {
  document.querySelectorAll('[data-stage]').forEach(b => b.classList.toggle('active', +b.dataset.stage === stage));
  $('playlabel').textContent = playing ? '暂停' : run ? '继续播放' : '开始探索';
  $('playicon').innerHTML = playing
    ? '<rect x="2.5" y="1.5" width="3.2" height="11" rx="1"/><rect x="8.3" y="1.5" width="3.2" height="11" rx="1"/>'
    : '<path d="M3 1.8v10.4a.6.6 0 0 0 .9.5l8.4-5.2a.6.6 0 0 0 0-1L3.9 1.3a.6.6 0 0 0-.9.5z"/>';
  const p = run ? Math.min(1000, pos / duration() * 1000) : 0;
  $('progress').value = p;
  $('progress').style.setProperty('--p', p / 10 + '%');
  $('resetview').hidden = zoom === 1 && !pan[0] && !pan[1];
  if (run && !picking) setStatus(playing ? `播放中 · ${STAGES[stage]}` : `已暂停 · ${STAGES[stage]}`, playing);
}

/* ---------- drawing ---------- */
function setup(canvas) {
  const rect = canvas.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(rect.width * dpr); canvas.height = Math.round(rect.height * dpr);
  const ctx = canvas.getContext('2d'); ctx.scale(dpr, dpr);
  return [ctx, rect.width, rect.height];
}
function line(ctx, x1, y1, x2, y2) { ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke(); }
function stroke(ctx, pts, route, color, width = 2, close = true, glow = 0) {
  if (!route.length) return;
  ctx.beginPath(); route.forEach((i, k) => k ? ctx.lineTo(...pts[i]) : ctx.moveTo(...pts[i])); if (close) ctx.closePath();
  ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  if (glow) { ctx.shadowColor = color; ctx.shadowBlur = glow; }
  ctx.stroke(); ctx.shadowBlur = 0;
}
function dot(ctx, x, y, r, color, glow = 0) {
  ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fillStyle = color;
  if (glow) { ctx.shadowColor = color; ctx.shadowBlur = glow; }
  ctx.fill(); ctx.shadowBlur = 0;
}
function marker(ctx, pts, route, progress, r = 5) {
  const n = route.length, at = Math.min(progress, n - 1e-5), i = Math.floor(at), f = at - i, a = pts[route[i]], b = pts[route[(i + 1) % n]];
  const x = a[0] + (b[0] - a[0]) * f, y = a[1] + (b[1] - a[1]) * f;
  dot(ctx, x, y, r * 2.2, 'rgba(255,181,71,.12)'); dot(ctx, x, y, r, C.ant, 14);
}
function drawGrid(ctx, v) {
  const [x0, y1] = v.toW(GL, 0), [x1, y0] = v.toW(v.w, v.ph), step = nice(90 / v.scale), d = clamp(-Math.floor(Math.log10(step) + 1e-9), 0, 8);
  ctx.lineWidth = 1; ctx.font = '10px ' + MONO; ctx.fillStyle = C.tick;
  ctx.textAlign = 'center';
  for (let k = Math.ceil(x0 / step); k * step <= x1; k++) {
    const [X] = v.toS(k * step, 0); ctx.strokeStyle = C.grid; line(ctx, X, 0, X, v.ph);
    if (X > GL + 12 && X < v.w - 16) ctx.fillText((k * step).toFixed(d), X, v.ph + 18);
  }
  ctx.textAlign = 'right';
  for (let k = Math.ceil(y0 / step); k * step <= y1; k++) {
    const [, Y] = v.toS(0, k * step); ctx.strokeStyle = C.grid; line(ctx, GL, Y, v.w, Y);
    if (Y > 10 && Y < v.ph - 6) ctx.fillText((k * step).toFixed(d), GL - 8, Y + 3);
  }
  ctx.strokeStyle = C.frame; line(ctx, GL + .5, 0, GL + .5, v.ph); line(ctx, GL, v.ph + .5, v.w, v.ph + .5);
  ctx.textAlign = 'left';
}
function renderMap(ctx, w, h, clean = false) {
  const v = view(w, h), pts = cities.map(r => v.toS(r[1], r[2])), s = state(), n = cities.length;
  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, w, h);
  const g = ctx.createRadialGradient(GL + v.pw / 2, v.ph / 2, 0, GL + v.pw / 2, v.ph / 2, Math.max(w, h) * .7);
  g.addColorStop(0, 'rgba(56,225,166,.05)'); g.addColorStop(1, 'rgba(0,0,0,0)'); ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
  drawGrid(ctx, v);
  ctx.save(); ctx.beginPath(); ctx.rect(GL + 1, 0, v.pw, v.ph); ctx.clip();

  if (s && $('pheromone').checked) {
    const tau = s.tau || cities.map(() => cities.map(() => 1)), max = Math.max(...tau.flat());
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      const t = tau[i][j] / max; if (t < .025) continue;
      stroke(ctx, pts, [i, j], `rgba(${C.pher},${.04 + .4 * t})`, .3 + 2.2 * t, false);
    }
  }
  if (s) {
    if (stage === 0) {
      const k = Math.min(Math.floor(pos), n - 1), a = s.route[k], b = s.route[(k + 1) % n], f = pos - k;
      const end = [pts[a][0] + (pts[b][0] - pts[a][0]) * f, pts[a][1] + (pts[b][1] - pts[a][1]) * f];
      stroke(ctx, pts, s.route.slice(0, k + 1), C.ant, 2.4, false, 10);
      ctx.beginPath(); ctx.moveTo(...pts[a]); ctx.lineTo(...end); ctx.strokeStyle = C.ant; ctx.shadowColor = C.ant; ctx.shadowBlur = 10; ctx.stroke(); ctx.shadowBlur = 0;
      marker(ctx, pts, s.route, pos);
    } else {
      stroke(ctx, pts, s.best.route, C.best, 2.4, true, 14);
      if (stage === 1) for (const a of s.ants) { stroke(ctx, pts, a.route, 'rgba(255,181,71,.05)', .8); marker(ctx, pts, a.route, s.f * n, 3); }
      else marker(ctx, pts, s.best.route, pos);
    }
  }

  const hv = !clean && hover && v.inPlot(hover.x, hover.y) ? hover : null, hit = hv ? hitCity(v, hv.x, hv.y) : -1;
  if (hv && !drag) {
    ctx.setLineDash([3, 4]); ctx.strokeStyle = C.cross; ctx.lineWidth = 1;
    line(ctx, hv.x, 0, hv.x, v.ph); line(ctx, GL, hv.y, v.w, hv.y); ctx.setLineDash([]);
  }
  pts.forEach(([x, y], i) => {
    const isSel = !clean && i === selected, isNew = !clean && picking && lastPick && cities[i][0] === lastPick[0];
    dot(ctx, x, y, 7.5, 'rgba(255,255,255,.06)');
    if (isSel || isNew) { ctx.beginPath(); ctx.arc(x, y, 9, 0, Math.PI * 2); ctx.strokeStyle = C.best; ctx.lineWidth = 1.5; ctx.stroke(); }
    if (picking && i === hit) { ctx.beginPath(); ctx.arc(x, y, 9, 0, Math.PI * 2); ctx.strokeStyle = C.danger; ctx.lineWidth = 1.5; ctx.stroke(); }
    dot(ctx, x, y, 3.8, C.city, 6);
    const near = pts.findIndex((p, j) => j !== i && Math.hypot(p[0] - x, p[1] - y) < 19), dy = near >= 0 ? (i < near ? -13 : 20) : -13;
    ctx.fillStyle = C.label; ctx.font = '600 11px ' + SANS; ctx.textAlign = 'center';
    ctx.fillText(cities[i][0], x + (near >= 0 ? 11 : 0), y + dy);
  });
  ctx.textAlign = 'left';

  if (hv && picking && hit < 0 && !drag) {
    const d = decimals(v), [wx, wy] = v.toW(hv.x, hv.y), label = `${wx.toFixed(d)}, ${wy.toFixed(d)}`;
    ctx.beginPath(); ctx.arc(hv.x, hv.y, 6, 0, Math.PI * 2); ctx.strokeStyle = C.best; ctx.lineWidth = 1.5; ctx.stroke();
    dot(ctx, hv.x, hv.y, 1.8, C.best);
    ctx.font = '11px ' + MONO; const tw = ctx.measureText(label).width + 14;
    let lx = hv.x + 12, ly = hv.y - 30; if (lx + tw > v.w - 4) lx = hv.x - 12 - tw; if (ly < 4) ly = hv.y + 12;
    ctx.fillStyle = 'rgba(8,13,18,.85)'; ctx.strokeStyle = 'rgba(56,225,166,.5)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.roundRect ? ctx.roundRect(lx, ly, tw, 20, 6) : ctx.rect(lx, ly, tw, 20); ctx.fill(); ctx.stroke();
    ctx.fillStyle = C.best; ctx.fillText(label, lx + 7, ly + 14);
  }
  ctx.restore();
  if (!n && !clean) {
    ctx.fillStyle = 'rgba(200,215,225,.4)'; ctx.font = '13px ' + SANS; ctx.textAlign = 'center';
    ctx.fillText(picking ? '在画布任意位置点击，添加第一个城市' : '暂无城市 · 开启取点模式或粘贴坐标', GL + v.pw / 2, v.ph / 2); ctx.textAlign = 'left';
  }
}
function updateReadout() {
  const v = mapView(), d = decimals(v), hv = hover && v.inPlot(hover.x, hover.y) ? hover : null;
  if (hv) { const [x, y] = v.toW(hv.x, hv.y); $('hx').textContent = x.toFixed(d); $('hy').textContent = y.toFixed(d); }
  else { $('hx').textContent = '—'; $('hy').textContent = '—'; }
  const k = hv ? hitCity(v, hv.x, hv.y) : -1;
  let sub = '';
  if (k >= 0) sub = `城市 <b>#${cities[k][0]}</b> · (${cities[k][1]}, ${cities[k][2]})${picking ? ' · 点击删除' : ''}`;
  else if (picking && lastPick) sub = `最近取点 <b>#${lastPick[0]}</b> · (${lastPick[1]}, ${lastPick[2]})`;
  else if (picking) sub = '点击画布添加城市';
  $('hsub').innerHTML = sub;
  map.classList.toggle('on-city', k >= 0);
}
function drawMap() { const [c, w, h] = setup(map); renderMap(c, w, h); updateReadout(); }

function info() {
  const s = state();
  if (!s) {
    for (const id of ['iteration', 'cost', 'best']) $(id).textContent = '—';
    $('cost-label').textContent = '已走距离'; $('route').innerHTML = '';
    $('choices').innerHTML = '<p class="hint" style="margin:0">开始探索后，在「单只蚂蚁构造」阶段这里会显示每一步候选城市的距离与选择概率。</p>';
    $('explain').textContent = picking
      ? '取点模式：点击画布空白处添加城市，点击已有城市将其删除。视图已锁定，坐标按当前比例自动取整；完成后会重新适配视图。'
      : '城市坐标保持固定。移动点表示蚂蚁，蓝色线条表示信息素，绿色闭合线表示已找到的最佳路线。';
    return;
  }
  const n = cities.length, route = stage === 0 ? s.route : s.best.route;
  $('iteration').innerHTML = `${s.k}<small> / ${run.params.iterations}</small>`;
  $('best').textContent = stage === 0 ? '—' : s.best.length.toFixed(4);
  if (stage === 0) {
    const k = Math.min(Math.floor(pos), n - 1); let d = 0;
    for (let i = 0; i < k; i++) d += run.distance[route[i]][route[i + 1]];
    d += (pos - k) * run.distance[route[k]][route[(k + 1) % n]];
    $('cost-label').textContent = '已走距离';
    $('cost').textContent = d.toFixed(4);
    $('explain').textContent = '第一轮 · 第一只蚂蚁。依据距离与信息素的加权，按概率选择下一座未访问城市；走完后返回起点。';
    const step = run.first.steps[k];
    $('choices').innerHTML = step
      ? `<div class="choices-title">从城市 <b>#${cities[step.from][0]}</b> 出发的候选</div><table><thead><tr><th>城市</th><th>距离</th><th>概率</th></tr></thead><tbody>` +
        step.choices.map((j, i) => { const p = step.probs[i] * 100; return `<tr class="${j === step.next ? 'chosen' : ''}"><td>#${cities[j][0]}</td><td>${run.distance[step.from][j].toFixed(3)}</td><td><div class="pbar"><i style="width:${p}%"></i><span>${p.toFixed(1)}%</span></div></td></tr>`; }).join('') + '</tbody></table>'
      : '<p class="hint" style="margin:0">所有城市已访问，最后返回起点形成闭合路线。</p>';
    $('route').innerHTML = '<b>已访问</b>' + route.slice(0, k + 1).map(i => cities[i][0]).join(' → ');
  } else {
    $('cost-label').textContent = '本轮最短距离';
    $('cost').textContent = s.local.toFixed(4);
    $('route').innerHTML = '<b>历史最佳</b>' + [...route, route[0]].map(i => cities[i][0]).join(' → ');
    $('explain').textContent = stage === 1
      ? '每只蚂蚁构造一条完整路线。该轮结束后统一挥发信息素，并按路线长度增加信息素；绿线为截至本轮的历史最佳。'
      : '搜索结束：' + run.stopReason + '。亮点沿最终找到的路线巡游；播放时间不代表算法耗时。';
    $('choices').innerHTML = '<p class="hint" style="margin:0">切换到「单只蚂蚁构造」阶段，可查看每一步的选择概率。</p>';
  }
}
function drawChart() {
  const [c, w, h] = setup(chart); c.clearRect(0, 0, w, h);
  if (!run) { c.fillStyle = '#5b6977'; c.font = '13px ' + SANS; c.textAlign = 'center'; c.fillText('完成计算后，曲线将随动画进度绘制', w / 2, h / 2); return; }
  const n = stage === 0 ? 0 : stage === 2 ? run.rounds.length : Math.min(run.rounds.length, Math.floor(pos) + 1), rs = run.rounds.slice(0, n);
  const min = Math.min(...run.rounds.map(r => r.best.length)) * .97, max = Math.max(...run.rounds.map(r => r.local)) * 1.03;
  const L = 64, R = 24, T = 16, B = 30;
  const px = i => L + i / Math.max(1, run.rounds.length - 1) * (w - L - R), py = val => h - B - (val - min) / (max - min || 1) * (h - T - B);
  c.font = '10.5px ' + MONO; c.lineWidth = 1;
  for (let k = 0; k < 4; k++) {
    const val = min + (max - min) * k / 3, y = py(val);
    c.strokeStyle = 'rgba(150,180,200,.07)'; line(c, L, y, w - R, y);
    c.fillStyle = '#5b6977'; c.textAlign = 'right'; c.fillText(val.toFixed(1), L - 10, y + 3);
  }
  c.textAlign = 'left'; c.fillText('1', L, h - 10); c.textAlign = 'right'; c.fillText('迭代 ' + run.rounds.length, w - R, h - 10); c.textAlign = 'left';
  if (!rs.length) return;
  c.beginPath(); rs.forEach((r, i) => i ? c.lineTo(px(i), py(r.local)) : c.moveTo(px(i), py(r.local)));
  c.strokeStyle = 'rgba(160,180,195,.35)'; c.lineWidth = 1; c.stroke();
  c.beginPath(); rs.forEach((r, i) => i ? c.lineTo(px(i), py(r.best.length)) : c.moveTo(px(i), py(r.best.length)));
  const path = new Path2D(); rs.forEach((r, i) => i ? path.lineTo(px(i), py(r.best.length)) : path.moveTo(px(i), py(r.best.length)));
  path.lineTo(px(rs.length - 1), h - B); path.lineTo(px(0), h - B); path.closePath();
  const g = c.createLinearGradient(0, T, 0, h - B); g.addColorStop(0, 'rgba(56,225,166,.22)'); g.addColorStop(1, 'rgba(56,225,166,0)');
  c.fillStyle = g; c.fill(path);
  c.strokeStyle = C.best; c.lineWidth = 2; c.shadowColor = C.best; c.shadowBlur = 8; c.stroke(); c.shadowBlur = 0;
  const lr = rs.at(-1); dot(c, px(rs.length - 1), py(lr.best.length), 3.5, C.best, 10);
}
function draw() { drawMap(); info(); drawChart(); }

/* ---------- actions ---------- */
async function calculate() {
  if (busy) return;
  try {
    if (picking) setPicking(false);
    const pending = ACO.parse($('coords').value), p = params();
    cities = pending; renderTable(); zoom = 1; pan = [0, 0]; resetRun();
    busy = true; $('error').textContent = '';
    setStatus('正在计算搜索记录…', true);
    document.querySelectorAll('button').forEach(b => b.disabled = true);
    run = await ACO.solve(cities, p, k => setStatus(`正在计算 ${k}/${p.iterations} 轮`, true));
    stage = 0; pos = 0; playing = true;
  } catch (e) { showError(e); }
  finally { busy = false; document.querySelectorAll('button').forEach(b => b.disabled = false); sync(); draw(); }
}

$('apply').onclick = applyText;
$('defaults').onclick = () => { lastPick = null; selected = -1; setCities(ACO.DEFAULT.map(r => r.slice()), { message: '已恢复题目坐标' }); };
$('clear').onclick = clearAndPick;
$('pick').onclick = () => setPicking(!picking);
$('pickdone').onclick = () => setPicking(false);
$('pickclear').onclick = clearAndPick;
$('resetview').onclick = () => { zoom = 1; pan = [0, 0]; sync(); drawMap(); };
$('newrun').onclick = calculate;
$('play').onclick = () => { if (!run) return calculate(); playing = !playing; sync(); };
$('restart').onclick = () => { playing = false; stage = 0; pos = 0; sync(); draw(); };
$('step').onclick = () => { if (!run) return calculate(); playing = false; pos = Math.floor(pos + 1.00001); advance(); sync(); draw(); };
document.querySelectorAll('[data-stage]').forEach(b => b.onclick = () => {
  if (!run) return showError('请先开始一次探索，再切换阶段。');
  stage = +b.dataset.stage; pos = 0; playing = false; sync(); draw();
});
$('progress').oninput = () => { if (!run) return; playing = false; pos = +$('progress').value / 1000 * duration(); sync(); draw(); };
$('pheromone').onchange = drawMap;

const box = $('citytable');
box.addEventListener('change', e => { if (e.target.matches('input')) applyTable(); });
box.addEventListener('click', e => { const b = e.target.closest('[data-del]'); if (b) removeCity(+b.dataset.del); });
box.addEventListener('focusin', e => { const tr = e.target.closest('tr[data-i]'); if (tr) { selected = +tr.dataset.i; markSelected(); drawMap(); } });
box.addEventListener('paste', e => {
  const t = e.clipboardData.getData('text'); if (!/[\t\n]/.test(t)) return;
  e.preventDefault(); $('coords').value = t; applyText();
});

/* ---------- canvas interaction ---------- */
map.addEventListener('wheel', e => {
  e.preventDefault();
  const { x, y } = local(e), [wx, wy] = mapView().toW(x, y);
  zoom = clamp(zoom * Math.exp(-clamp(e.deltaY, -100, 100) * .0025), .4, 60);
  const [X, Y] = mapView().toS(wx, wy); pan[0] += x - X; pan[1] += y - Y;
  hover = { x, y }; sync(); drawMap();
}, { passive: false });
map.addEventListener('pointerdown', e => {
  if (e.pointerType !== 'mouse' || e.button !== 0) return;
  drag = { x: e.clientX, y: e.clientY, moved: false };
});
window.addEventListener('pointermove', e => {
  if (drag) {
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) > 4) { drag.moved = true; map.classList.add('dragging'); }
    if (drag.moved) { pan[0] += dx; pan[1] += dy; drag.x = e.clientX; drag.y = e.clientY; sync(); }
  }
  if (e.target === map || drag) { hover = local(e); drawMap(); }
});
window.addEventListener('pointerup', () => {
  if (drag && drag.moved) { suppressClick = true; setTimeout(() => suppressClick = false, 0); }
  drag = null; map.classList.remove('dragging');
});
map.addEventListener('pointerleave', () => { if (!drag) { hover = null; drawMap(); } });
map.addEventListener('click', e => {
  if (suppressClick || busy) return;
  const { x, y } = local(e), v = mapView();
  if (!v.inPlot(x, y)) return;
  const k = hitCity(v, x, y);
  if (picking) {
    if (k >= 0) return removeCity(k);
    const d = decimals(v), [wx, wy] = v.toW(x, y);
    return addCity(+wx.toFixed(d), +wy.toFixed(d));
  }
  selected = k; markSelected(); drawMap();
  if (k >= 0) scrollRow(k, false);
});

/* ---------- exports ---------- */
function download(blob, name) { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); }
$('png').onclick = () => { const cv = document.createElement('canvas'), dpr = 2, w = map.clientWidth, h = map.clientHeight; cv.width = w * dpr; cv.height = h * dpr; const c = cv.getContext('2d'); c.scale(dpr, dpr); renderMap(c, w, h, true); cv.toBlob(b => download(b, '蚁群搜索画面.png')); };
$('json').onclick = () => { if (!run) return showError('请先开始探索'); download(new Blob([JSON.stringify(run, null, 2)], { type: 'application/json' }), '蚁群搜索记录.json'); };

/* Portable GIF89a encoder. Fixed 9-bit literals with periodic clear codes keep the dictionary below 512 entries. */
function gifEncode(frames, w, h) {
  const bytes = [], put = (...a) => { for (const b of a) bytes.push(b); }, word = v => put(v & 255, v >> 8 & 255), ascii = s => { for (const c of s) put(c.charCodeAt(0)); };
  ascii('GIF89a'); word(w); word(h); put(0xf7, 0, 0);
  for (let i = 0; i < 256; i++) put(Math.round((i >> 5) * 255 / 7), Math.round(((i >> 2) & 7) * 255 / 7), Math.round((i & 3) * 255 / 3));
  put(0x21, 0xff, 11); ascii('NETSCAPE2.0'); put(3, 1, 0, 0, 0);
  for (const rgba of frames) {
    put(0x21, 0xf9, 4, 0, 12, 0, 0, 0, 0x2c); word(0); word(0); word(w); word(h); put(0, 8);
    const data = []; let bits = 0, count = 0;
    const write = code => { bits |= code << count; count += 9; while (count >= 8) { data.push(bits & 255); bits >>>= 8; count -= 8; } };
    for (let k = 0; k < rgba.length / 4; k++) { if (k % 200 === 0) write(256); const i = k * 4; write((rgba[i] >> 5) << 5 | (rgba[i + 1] >> 5) << 2 | rgba[i + 2] >> 6); }
    write(257); if (count) data.push(bits & 255);
    for (let i = 0; i < data.length; i += 255) { const block = data.slice(i, i + 255); put(block.length, ...block); }
    put(0);
  }
  put(0x3b);
  return new Blob([new Uint8Array(bytes)], { type: 'image/gif' });
}
$('gif').onclick = async () => {
  if (!run) return showError('请先开始探索');
  if (busy) return;
  playing = false; busy = true;
  const old = [stage, pos, zoom, pan.slice()], frames = [], W = 560, H = 380, cv = document.createElement('canvas');
  cv.width = W; cv.height = H; const ctx = cv.getContext('2d');
  document.querySelectorAll('button').forEach(b => b.disabled = true);
  try {
    zoom = 1; pan = [0, 0];
    for (const [s, steps] of [[0, 20], [1, 30], [2, 24]]) {
      stage = s;
      for (let k = 0; k < steps; k++) {
        pos = k / (steps - 1) * duration(); renderMap(ctx, W, H, true);
        ctx.fillStyle = '#e8eef3'; ctx.font = '600 13px ' + SANS;
        ctx.fillText(STAGES[stage] + (stage === 1 ? ' · 第 ' + Math.min(run.rounds.length, Math.floor(pos) + 1) + ' 轮' : ''), GL + 12, 22);
        frames.push(ctx.getImageData(0, 0, W, H).data);
        if (k % 5 === 0) { setStatus(`生成 GIF · ${frames.length}/74 帧`, true); await new Promise(r => setTimeout(r, 0)); }
      }
    }
    download(gifEncode(frames, W, H), '蚁群三阶段演示.gif');
    setStatus('GIF 已生成');
  } catch (e) { showError(e); }
  finally { [stage, pos, zoom, pan] = old; busy = false; document.querySelectorAll('button').forEach(b => b.disabled = false); sync(); draw(); }
};

/* ---------- loop ---------- */
window.addEventListener('resize', draw);
function tick(t) {
  const dt = Math.min(.1, (t - last) / 1000 || 0); last = t;
  if (playing && !busy && run) { pos += dt * Number($('speed').value) * (stage === 1 ? 1.4 : 1.6); advance(); sync(); draw(); }
  requestAnimationFrame(tick);
}
$('coords').value = textOf(cities);
renderTable(); sync(); draw(); requestAnimationFrame(tick);
