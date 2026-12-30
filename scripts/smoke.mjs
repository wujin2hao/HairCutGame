// 端到端冒烟：Vite + 本机 Chrome/Edge（无额外依赖，走 CDP）。截图写入 node_modules/.cache/smoke/
// 用法：node scripts/smoke.mjs          dev server，各场景用独立浏览器，最多同时两个
//       node scripts/smoke.mjs selfie   只跑指定场景（可多个）
//       node scripts/smoke.mjs --dist   检查 dist/ 产物（先 npm run build）
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createServer, preview } from 'vite';

const OUT = resolve('node_modules/.cache/smoke');
const G = 'window.__HAIRCUT__';
const CDP_TIMEOUT = 10000;
const chromePath = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find((p) => p && existsSync(p));
if (!chromePath) throw new Error('未找到 Chrome / Edge，请设置 CHROME_PATH');

/** 照片中的不同颜色数（粗量化）；空白图只有 1 种 */
const PHOTO_COLORS = `(() => {
  const c = document.querySelector('.result .photo canvas'), { data } = c.getContext('2d').getImageData(0, 0, c.width, c.height);
  const seen = new Set();
  for (let i = 0; i < data.length; i += 4 * 37) seen.add((data[i] >> 3) << 10 | (data[i + 1] >> 3) << 5 | data[i + 2] >> 3);
  return seen.size;
})()`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 必须异步：同步重试会卡住事件循环，拖垮并行场景的轮询 */
async function removeProfile(dir) {
  let error;
  for (let i = 0; i < 25; i++) {
    try {
      await rm(dir, { recursive: true, force: true });
      return;
    } catch (e) {
      error = e;   // 浏览器退出后系统可能短暂占用文件
      await sleep(400);
    }
  }
  console.warn(`WARN  临时目录清理失败：${dir}（${error.code ?? error.message}）`);
}

/** 清掉以往异常退出留下的 profile；仍在运行的其他冒烟进程不受影响 */
async function sweepProfiles() {
  for (const name of readdirSync(OUT)) {
    const pid = Number(name.match(/^profile-(\d+)/)?.[1]);
    if (!pid) continue;
    try {
      process.kill(pid, 0);
    } catch (e) {
      if (e.code === 'ESRCH') await removeProfile(resolve(OUT, name));
    }
  }
}

/** CDP 连接：错误响应 reject，请求有超时，断线时清理全部等待者 */
async function connect(wsUrl, onEvent) {
  const ws = new WebSocket(wsUrl);
  const pending = new Map();
  let id = 0, closed = null;
  const failAll = (reason) => {
    closed ??= new Error(reason);
    for (const p of pending.values()) { clearTimeout(p.timer); p.reject(closed); }
    pending.clear();
  };
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = () => rej(new Error('CDP 连接失败'));
  });
  ws.onerror = () => failAll('CDP 连接出错');
  ws.onclose = () => failAll('CDP 连接已断开');
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (!m.id) { onEvent(m); return; }
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    clearTimeout(p.timer);
    if (m.error) p.reject(new Error(`${p.method}: ${m.error.message}`)); else p.resolve(m.result);
  };
  const send = (method, params = {}) => new Promise((res, reject) => {
    if (closed) { reject(closed); return; }
    const key = ++id;
    const timer = setTimeout(() => { pending.delete(key); reject(new Error(`${method} 超时`)); }, CDP_TIMEOUT);
    pending.set(key, { method, resolve: res, reject, timer });
    ws.send(JSON.stringify({ id: key, method, params }));
  });
  return { send, close: () => ws.close() };
}

async function runScenario(name, url, body) {
  const lines = [], problems = [];
  let failed = false, session = null, endpoint = null;
  const check = (ok, label) => { lines.push(`${ok ? 'PASS' : 'FAIL'}  [${name}] ${label}`); if (!ok) failed = true; };
  const profile = resolve(OUT, `profile-${process.pid}-${name}`);
  mkdirSync(profile, { recursive: true });
  const chrome = spawn(chromePath, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
    '--window-size=1200,860', '--no-first-run', '--disable-breakpad', '--mute-audio', '--enable-unsafe-swiftshader', 'about:blank']);
  const exited = new Promise((r) => chrome.once('exit', r));
  try {
    endpoint = await new Promise((res, rej) => {
      let text = '';
      const timer = setTimeout(() => rej(new Error('Chrome 启动超时')), 15000);
      chrome.stderr.on('data', (d) => {
        text += d;
        const m = text.match(/ws:\/\/\S+/);
        if (m) { clearTimeout(timer); res(m[0]); }
      });
      chrome.on('error', rej);
    });
    const targets = await (await fetch(`http://${new URL(endpoint).host}/json`)).json();
    session = await connect(targets.find((t) => t.type === 'page').webSocketDebuggerUrl, ({ method, params }) => {
      if (method === 'Runtime.exceptionThrown') problems.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text);
      if (method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(params.type)) problems.push(params.args.map((a) => a.value ?? a.description).join(' '));
      if (method === 'Network.responseReceived' && params.response.status >= 400) problems.push(`${params.response.status} ${params.response.url}`);
    });
    const cdp = session.send;
    for (const d of ['Runtime', 'Page', 'Network']) await cdp(`${d}.enable`);
    await cdp('Page.navigate', { url });
    const h = helpers(cdp);
    await h.evaluate(`(() => { const t0 = performance.now(); let n = 0, worst = 0, prev = t0;
      const f = (t) => { n++; worst = Math.max(worst, t - prev); prev = t; requestAnimationFrame(f); };
      requestAnimationFrame(f);
      window.__fps = () => ({ fps: Math.round(n / (performance.now() - t0) * 1000), worstMs: Math.round(worst) });
    })()`);
    await body(h, check).finally(async () => {
      const f = await h.evaluate('window.__fps?.()').catch(() => null);
      if (f) lines.push(`INFO  [${name}] 平均 ${f.fps} fps，最长一帧 ${f.worstMs} ms`);
    });
    check(problems.length === 0, `无控制台错误 / 警告${problems.length ? `:\n${problems.join('\n')}` : ''}`);
  } catch (e) {
    check(false, `${e.stack}\n${problems.join('\n')}`);
  } finally {
    // 先让浏览器自行退出（会带走全部子进程并释放文件锁），超时才强杀
    // Browser.close 必须走浏览器级端点，页面会话发出的不会让进程退出
    if (endpoint) {
      await connect(endpoint, () => {}).then((b) => b.send('Browser.close')).catch(() => {});
    }
    const graceful = await Promise.race([exited.then(() => true), sleep(endpoint ? 12000 : 0).then(() => false)]);
    if (!graceful) {
      console.warn(`WARN  [${name}] 浏览器未能正常退出，强制结束`);
      chrome.kill();
      await Promise.race([exited, sleep(3000)]);
    }
    session?.close();
    await removeProfile(profile);
  }
  console.log(lines.join('\n'));
  return !failed;
}

function helpers(cdp) {
  const h = { cdp };
  h.evaluate = async (expression) => {
    const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(`${expression}\n${r.exceptionDetails.exception?.description}`);
    return r.result.value;
  };
  h.until = async (expr, ms = 15000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(40)) if (await h.evaluate(expr)) return;
    throw new Error(`等待超时: ${expr}`);
  };
  h.shot = async (name) => {
    const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
    writeFileSync(resolve(OUT, `${name}.png`), Buffer.from(data, 'base64'));
  };
  h.resize = (width, height) => cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  h.key = async (code, key) => {
    await cdp('Input.dispatchKeyEvent', { type: 'keyDown', code, key });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', code, key });
  };
  /** 只允许点击当前可见且可用的按钮，避免误点上一局的隐藏按钮 */
  h.act = (name) => h.evaluate(`(() => {
    const b = document.querySelector('[data-act=${name}]');
    if (!b || b.disabled || !b.checkVisibility()) throw new Error('按钮不可点击: ${name}');
    b.click();
  })()`);
  h.state = (s, ms) => h.until(`${G}.state === '${s}'`, ms);
  h.mouse = (type, p) => cdp('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
  h.dragTo = async (y) => {
    const at = (yy) => h.evaluate(`${G}.stage.projectCutPlane(438, ${yy})`);
    const from = await h.evaluate(`${G}.guide.y`);
    await h.mouse('mousePressed', await at(from));
    await h.mouse('mouseMoved', await at((from + y) / 2));
    await h.mouse('mouseMoved', await at(y));
    await h.mouse('mouseReleased', await at(y));
    return h.evaluate(`${G}.guide.y`);
  };
  /** 页面内按帧派发键盘事件：悬停在虚线高度，贴线时剪切。A 版每推进 20px 剪一次，B 版推进完就剪；给出 waypoints（刀刃右端 x）时只在这些位置下刀 */
  h.autopilot = (offset = 0, waypoints = null) => h.evaluate(`(() => {
    const g = ${G}; let held = false, last = 1e9; const stops = ${JSON.stringify(waypoints)};
    window.__cuts = [];
    const key = (type, code) => window.dispatchEvent(new KeyboardEvent(type, { code }));
    const tick = () => {
      if (g.state !== 'AIMING') return;
      const goal = g.playerGuideY + ${offset}, want = g.sc.y + g.sc.vy * 0.05 > goal;
      if (want !== held) { held = want; key(want ? 'keydown' : 'keyup', 'Space'); }
      const ready = stops ? g.sc.x <= stops[0] : g.options.mode === 'B' ? g.sc.pendingAdvance === 0 : last - g.sc.x > 20;
      // 掉帧时放宽贴线要求，保证相邻两剪间隔小于刀刃长度
      const slack = stops ? (stops[0] - g.sc.x > 6 ? 3 : 1.5) : last < 1e9 && last - g.sc.x > 38 ? 3 : 1.5;
      if (ready && Math.abs(g.sc.y - goal) < slack) { last = g.sc.x; stops?.shift(); window.__cuts.push({ x: g.sc.x, y: g.sc.y }); key('keydown', 'KeyJ'); key('keyup', 'KeyJ'); }
      requestAnimationFrame(tick);
    };
    tick();
  })()`);
  /** 直接剪好并推进到自拍；heights 为主发丝逐根高度的表达式（i = 从左数序号），null 不剪；须在垂落段内（> 273） */
  h.pose = async (heights, target = 285) => {
    if (await h.evaluate(`${G}.state`) === 'RESULT') await h.act('retry');
    await h.act('skip');
    await h.evaluate(`(() => { const g = ${G}; g.targetY = g.playerGuideY = ${target};
      g.hair.strands.filter((s) => !s.isEdge).sort((a, b) => a.arcEnd.x - b.arcEnd.x)
        .forEach((s, i) => { const y = ${heights}; if (y !== null) g.hair.cut({ x0: s.arcEnd.x - 0.01, x1: s.arcEnd.x + 0.01, y }); });
      g.sc.x = 170; })()`);
    await h.state('SELFIE');
  };
  h.finish = async (ms = 25000) => { await h.state('RESULT', ms); return h.evaluate(`${G}.result`); };
  /**
   * 自动驾驶的下刀记录：missed = 被某次刀刃区间覆盖却没剪断的主发丝（必须为 0）；
   * maxGap = 相邻两剪的最大间隔，超过刀刃长 55 说明是驾驶没跟上，而非切割漏判。仅适用于直线段高度
   */
  h.coverage = () => h.evaluate(`(() => {
    const cuts = window.__cuts, main = ${G}.hair.strands.filter((s) => !s.isEdge);
    const missed = main.filter((s) => s.endY === s.fullEnd.y && !s.cutInArc
      && cuts.some((c) => c.y > s.arcEnd.y && s.arcEnd.x >= c.x - 55 && s.arcEnd.x <= c.x)).length;
    const gaps = cuts.slice(1).map((c, i) => cuts[i].x - c.x);
    return { missed, cuts: cuts.length, first: cuts.length ? Math.round(cuts[0].x) : null, maxGap: gaps.length ? Math.round(Math.max(...gaps)) : null };
  })()`);
  /** 结算按钮逐帧探针：showResult 返回的同一 tick 为第 0 帧，之后逐帧采样到动画结束 */
  h.probeButtons = () => h.evaluate(`(() => { const { ui } = ${G}, show = ui.showResult.bind(ui);
    const probe = () => { const stage = document.querySelector('.stage').getBoundingClientRect();
      return ['retry', 'next'].map((name) => { const b = document.querySelector('.result [data-act=' + name + ']'), r = b.getBoundingClientRect();
        const inside = r.left >= stage.left && r.right <= stage.right && r.top >= stage.top && r.bottom <= stage.bottom;
        return { ok: inside && document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === b, at: [r.x, r.y, r.width, r.height].map((v) => v.toFixed(1)).join() }; }); };
    ui.showResult = (...a) => { show(...a); const frames = window.__frames = [probe()]; window.__framesDone = false;
      const t0 = performance.now(), step = () => { frames.push(probe()); if (performance.now() - t0 < 600) requestAnimationFrame(step); else window.__framesDone = true; }; requestAnimationFrame(step); }; })()`);
  h.buttonFrames = async () => {
    await h.until('window.__framesDone === true');
    const r = await h.evaluate(`(() => { const f = window.__frames; return { n: f.length, ok: f.every((p) => p.every((b) => b.ok)), spots: new Set(f.map((p) => p.map((b) => b.at).join('|'))).size }; })()`);
    await h.evaluate('window.__framesDone = false');
    return { n: r.n, ok: r.ok && r.spots === 1 && r.n > 5 };
  };
  /** 显存与材质计数 */
  h.resources = () => h.evaluate(`(() => {
    const { info } = ${G}.stage.renderer, materials = new Set();
    ${G}.stage.scene.traverse((o) => { if (o.material) materials.add(o.material); });
    return { geo: info.memory.geometries, tex: info.memory.textures, prog: info.programs.length, mat: materials.size };
  })()`);
  /** 统计进入 RESULT 的次数 */
  h.countResults = () => h.evaluate(`(() => {
    const ui = ${G}.ui, show = ui.showResult.bind(ui);
    window.__results = 0;
    ui.showResult = (...args) => { window.__results++; show(...args); };
  })()`);
  return h;
}

/** 正式一局 + 3D 视角 + 窗口缩放取景 */
async function fullFlow({ evaluate, until, shot, resize, key, act, state, dragTo, autopilot, coverage, finish }, check) {
  await until(`!!${G}`);
  await key('KeyJ', 'j');
  await until(`${G}.gesture.nodding`);
  await shot('1-gesture');
  check(await evaluate(`${G}.hair.cutCount`) === 0, '比划阶段忽略 J');
  await state('SETTING_GUIDE');
  const target = await evaluate(`${G}.targetY`);
  const y1 = await dragTo(target);
  check(Math.abs(y1 - target) < 1, `正面视角拖线 ${y1.toFixed(1)} ≈ ${target.toFixed(1)}`);
  await shot('2-guide');
  await act('tilt');
  await until(`${G}.stage.tilt === 1`);
  await dragTo(320);
  const y2 = await dragTo(target);
  check(Math.abs(y2 - target) < 1, `3D 视角拖线 ${y2.toFixed(1)} ≈ ${target.toFixed(1)}`);
  await shot('3-guide-tilt');
  // 双指：第二根手指不得抢走或中断拖动
  const multi = await evaluate(`(() => {
    const g = ${G}, m = g.machine, y0 = g.guide.y;
    m.handleInput({ type: 'pointerdown', id: 1, point: { x: 438, y: y0 } });
    m.handleInput({ type: 'pointerdown', id: 2, point: { x: 300, y: y0 } });
    m.handleInput({ type: 'pointermove', id: 2, point: { x: 300, y: 200 } });
    m.handleInput({ type: 'pointerup', id: 2, point: { x: 300, y: 200 } });
    const kept = g.guide.y === y0 && g.drag?.id === 1;
    m.handleInput({ type: 'pointerup', id: 1, point: { x: 438, y: y0 } });
    return kept && g.drag === null;
  })()`);
  check(multi, '拖线时忽略第二根手指');
  await act('confirm');
  await autopilot();   // 剪刀确认后就开始推进，须立即接管；等镜头回正再接管会在卡顿时错过最右侧发丝
  await until(`${G}.stage.tilt === 0`);
  check(await evaluate(`!${G}.options.tilted`), '进入切割自动切回正面视角');
  await until(`${G}.sc.x < 330`);
  await shot('4-cutting');
  const good = await finish();
  const cover = await coverage();
  check(cover.cuts > 0 && cover.missed === 0, `下刀区间内无漏剪（${cover.cuts} 剪，首剪 x=${cover.first}，最大间隔 ${cover.maxGap}px）`);
  // 星级映射由 rules 场景精确验证；这里允许掉帧造成的少量起伏
  check(good.stars >= 2 && good.cutCount === 58 && !good.practice, `贴线剪完：${good.total} 分 / ${good.stars} 星 / ${good.cutCount} 根，计正式成绩`);
  check(await evaluate(`[...${G}.hair.edgeNeighbors].every((pair) => { const [e, n] = pair.map((s) => (s.cutInArc ? s.cutEnd.y : s.endY)); return e <= n + 0.01; })`), '真实剪完一局，边缘发丝无长须');
  await sleep(900);
  await shot('5-result-good');

  // 结算停留期间缩放窗口：脸与面板始终不相交，且脸完整留在画布内
  for (const [w, h] of [[1200, 860], [420, 820], [760, 700], [700, 900], [360, 640], [1000, 480]]) {
    await resize(w, h);
    await sleep(900);
    const r = await evaluate(`(() => {
      const f = ${G}.stage.faceScreenRect(), p = ${G}.ui.resultRect, c = ${G}.stage.canvas.getBoundingClientRect();
      return {
        apart: f.right <= p.left || f.left >= p.right || f.bottom <= p.top || f.top >= p.bottom,
        inside: f.left >= c.left && f.right <= c.right && f.top >= c.top && f.bottom <= c.bottom,
      };
    })()`);
    check(r.apart && r.inside, `结算取景 ${w}×${h}：脸与面板不相交`);
    if (w === 420) check(await evaluate(`(() => { const s = document.querySelector('.screen').getBoundingClientRect(), c = document.querySelector('.comments li').getBoundingClientRect();
      return c.bottom <= s.bottom && document.documentElement.scrollWidth <= innerWidth; })()`), '窄屏正式局首屏完整显示第一条热评');
    await shot(`5-result-${w}x${h}`);
  }
}

/** 重试 / 调试 / 输入来源 / 各档星级 / 显存 */
async function rulesFlow({ evaluate, until, shot, key, act, state, dragTo, autopilot, finish, resources }, check) {
  await until(`!!${G}`);
  const target = await evaluate(`${G}.targetY`);
  await key('KeyK', 'k');
  check(await evaluate(`${G}.state`) === 'AIMING', 'K 跳到切割');

  // 键盘与触屏同时按住，松开其一不影响另一个
  const sources = await evaluate(`(() => {
    const g = ${G}, m = g.machine, seen = [];
    m.handleInput({ type: 'lift', on: true, source: 'key' });
    m.handleInput({ type: 'lift', on: true, source: 'touch:7' });
    m.handleInput({ type: 'lift', on: false, source: 'touch:7' });
    seen.push(g.held.lift.size);
    m.handleInput({ type: 'lift', on: false, source: 'key' });
    seen.push(g.held.lift.size);
    return seen.join();
  })()`);
  check(sources === '1,0', '抬升按输入来源分别计');
  await evaluate(`${G}.sc.x = 190`);
  const none = await finish();
  check(none.total === 0 && none.practice, '完全不剪 = 0 分，跳过计为练习局');
  check(await evaluate("!!document.querySelector('.result .practice')"), '练习局标注可见');
  await sleep(150);
  await shot('6-result-practice');

  await act('retry');
  check(await evaluate(`${G}.targetY`) === target && await evaluate(`${G}.hair.cutCount`) === 0, '重试：目标不变、头发复原');
  await act('debug');
  await key('KeyK', 'k');
  await sleep(300);
  await shot('7-debug');
  await act('debug');
  await evaluate(`${G}.sc.x = 190`);
  check((await finish()).practice, '调试局结算标为练习');

  // 关掉调试、不跳过，走完整流程重试同一目标：仍是练习局
  await act('retry');
  await state('SETTING_GUIDE');
  await dragTo(target);
  await act('confirm');
  await evaluate(`${G}.sc.x = 190`);
  const again = await finish();
  check(again.practice && await evaluate(`!${G}.skipped && !${G}.options.debug`)
    && await evaluate("!!document.querySelector('.result .practice')"), '看过目标后正常重试，仍标为练习');

  await act('next');
  // 弧段短切，3/4 视角
  check(await evaluate(`${G}.customerIndex === 1 && !${G}.targetSeen`), '下一位顾客：新目标恢复正式局');
  await act('skip');
  await act('tilt');
  check((await evaluate("document.querySelector('.hint').textContent")).includes('投影差'), '切割中切到 3D 视角给出提示');
  await autopilot(-45);
  await until(`${G}.sc.x < 300`);
  await shot('8-arc-cut-tilt');
  const arc = await finish();
  check(arc.cutCount === 58, `弧段高度整排剪断 ${arc.cutCount} / 58`);
  await act('tilt');

  // 四档星级：设定切口偏差，由真实评分流程决定表情与立绘
  for (const [offset, stars, expression] of [[0, 3, 'happy'], [6, 2, 'smile'], [9, 1, 'sad'], [20, 0, 'cry']]) {
    await act('retry');
    await act('skip');
    await evaluate(`(() => { const g = ${G}; g.targetY = g.playerGuideY = 280;
      g.hair.cut({ x0: 0, x1: 600, y: 280 + ${offset} }); g.sc.x = 170; })()`);
    const r = await finish();
    const shown = await evaluate(`${G}.customer.expression`);
    check(r.stars === stars && shown === expression, `${r.total} 分 → ${r.stars} 星 → ${shown}`);
    await sleep(1300);
    const [likes, dislikes] = await evaluate(`['.like b', '.dislike b'].map((s) => Number(document.querySelector('.result ' + s).textContent.replace(/,/g, '')))`);
    check(stars <= 1 ? dislikes > likes : likes > dislikes, `${stars} 星赞踩一致：赞 ${likes} / 踩 ${dislikes}`);
    await shot(`9-${expression}`);
  }

  // 显存：所有部件都渲染过之后，反复整排剪断（奇数轮在半空中重置）
  const settled = `${G}.hair.fallingPieces.length === 0`;
  await until(settled);
  await sleep(100);
  const before = await resources();
  let peak = 0;
  for (let i = 0; i < 6; i++) {
    await evaluate(`${G}.hair.restore(); ${G}.hair.cut({ x0: 0, x1: 600, y: 240 })`);
    await sleep(120);
    peak = Math.max(peak, (await resources()).geo);
    if (i % 2 === 0) await until(settled);
  }
  await evaluate(`${G}.hair.restore()`);
  await sleep(100);
  const after = await resources();
  check(peak >= before.geo + 60 && JSON.stringify(after) === JSON.stringify(before),
    `资源回到基线：${JSON.stringify(before)}，几何体峰值 ${peak}`);
}

/** 自拍：清场、非空、跳过规则、店名安全、按钮不被动画阻塞 */
async function selfieFlow({ cdp, evaluate, until, shot, resize, key, act, state, pose }, check) {
  await until(`!!${G}`);
  await pose('285');
  await cdp('Input.dispatchKeyEvent', { type: 'keyDown', code: 'KeyJ', key: 'j' });
  await until(`${G}.selfie.time > 0.5`);
  await cdp('Input.dispatchKeyEvent', { type: 'keyDown', code: 'KeyJ', key: 'j', autoRepeat: true });
  await cdp('Input.dispatchKeyEvent', { type: 'keyUp', code: 'KeyJ', key: 'j' });
  await key('Tab', 'Tab');
  check(await evaluate(`${G}.state`) === 'SELFIE', '开头误触、按住不放、Tab 都不跳过');
  await until(`${G}.stage.orbit === 1 && ${G}.selfieRig.amount === 1`);
  await shot('s-finder');
  // 构图：手机（含手）不挡脸、完整入画，头部中心不漂移
  const view = `(() => { const g = ${G}, V = g.stage.pivot.constructor, box = (root) => {
      const r = { x0: 9, x1: -9, y0: 9, y1: -9 }, p = new V();
      root.updateWorldMatrix(true, true);
      root.traverse((o) => { const a = o.geometry?.attributes.position; if (!a) return;
        for (let i = 0; i < a.count; i++) { p.fromBufferAttribute(a, i).applyMatrix4(o.matrixWorld).project(g.stage.camera);
          r.x0 = Math.min(r.x0, p.x); r.x1 = Math.max(r.x1, p.x); r.y0 = Math.min(r.y0, p.y); r.y1 = Math.max(r.y1, p.y); } });
      return r; };
    const c = new V(0, -40, 0).project(g.stage.camera);
    return { phone: box(g.selfieRig.phone), face: box(g.customer.head.children[0]), c: [c.x, c.y] }; })()`;
  const comp = await evaluate(view);
  check(comp.phone.x1 < comp.face.x0, `手机不挡脸（右缘 ${comp.phone.x1.toFixed(2)} < 脸左缘 ${comp.face.x0.toFixed(2)}）`);
  check(comp.phone.x0 > -1 && comp.phone.y0 > -1 && comp.phone.y1 < 1, '手机完整入画');
  check(Math.hypot(...comp.c) < 0.08, `头部中心保持在画面中央（偏移 ${Math.hypot(...comp.c).toFixed(3)}）`);
  await state('RESULT');
  check(await evaluate(PHOTO_COLORS) > 50, '自拍照片非空白');
  check(await evaluate(`${G}.stage.orbitTarget === 0 && ${G}.guide.root.visible`), '拍完镜头开始回正，虚线恢复');
  await sleep(1300);
  await shot('s-perfect');

  // 帖子首帧（数字仍在滚动）按钮即可用；自拍可提前跳过
  await pose('(i === 2 ? null : 285)');
  await until(`${G}.selfie.time > 0.45`);
  await key('Space', ' ');
  const skipped = await evaluate(`({ state: ${G}.state, time: ${G}.selfie.time, sway: ${G}.hair.strands.some((s) => s.swayTime > 0), falling: ${G}.hair.fallingPieces.length })`);
  check(skipped.state === 'RESULT' && skipped.time < 1.25 && !skipped.sway && !skipped.falling, `重新按键可跳过（${skipped.time.toFixed(2)}s），照片已清场`);
  check(await evaluate(PHOTO_COLORS) > 50, '跳过时照片同样非空白');
  check(await evaluate(`document.querySelector('.comments').textContent.includes('左边第 3 根')`), '热评点名左边第 3 根');
  await sleep(1300);
  await shot('s-antenna');

  // 店名：恶意输入只作为文本出现；输入 J / 空格 / K 不触发游戏操作
  await evaluate(`(() => { const i = document.querySelector('.shop input'); i.focus(); i.value = '<img src=x>K'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  check(await evaluate(`document.querySelector('.tag').textContent === '#<img src=x>K' && !document.querySelector('.result img, header img')`), '店名按纯文本显示');
  await act('retry');
  await evaluate(`document.querySelector('.shop input').focus()`);
  await key('KeyK', 'k');
  check(await evaluate(`${G}.state`) === 'GESTURING', '编辑店名时忽略游戏快捷键');
  await act('skip');
  check(await evaluate(`document.activeElement.tagName !== 'INPUT'`), '开剪时退出店名编辑');
  await evaluate(`${G}.sc.x = 170`);
  await state('RESULT');

  for (const [name, heights, target] of [['choppy', '285 + (Math.floor(i / 12) % 2) * 16'], ['slope', '274 + i * 0.5'], ['short', '276', 305]]) {
    await pose(heights, target);
    await state('RESULT');
    const kind = await evaluate(`${G}.result.diagnosis.primary.kind`);
    check(kind === { choppy: 'choppy', slope: 'slope', short: 'tooShort' }[name], `真实切割诊断：${kind}`);
    await sleep(1300);
    await shot(`s-${name}`);
  }
  await resize(420, 820);
  await pose('285');
  await until(`${G}.stage.orbit === 1 && ${G}.selfieRig.amount === 1`);
  await shot('s-finder-narrow');
  const narrow = await evaluate(view);
  check(narrow.phone.x1 < narrow.face.x0 && narrow.phone.x0 > -1, '窄屏：手机不挡脸且完整入画');
  await state('RESULT');
  await until(`${G}.stage.orbit === 0 && ${G}.selfieRig.amount === 0 && !${G}.selfieRig.root.visible`);
  await sleep(1300);
  await shot('s-narrow');
  check(await evaluate('document.documentElement.scrollWidth <= innerWidth'), '窄屏无横向溢出');
}

/** 自拍的边界：清场、调试层、低星不歪头、快捷键、缩放、重置、拍照失败、结算首帧点击、输入法 */
async function selfieEdgeFlow({ cdp, evaluate, until, resize, key, act, state, mouse, pose }, check) {
  await until(`!!${G}`);

  // 真实刀宽、右端刚好盖住全部主发丝（边缘发丝可能在刀外）：不得留下长须
  const edges = await evaluate(`(() => { const { hair } = ${G};
    const start = Math.max(...hair.strands.filter((s) => !s.isEdge).map((s) => s.arcEnd.x));
    for (let x = start; x > 150; x -= 40) hair.cut({ x0: x - 55, x1: x, y: 285 });
    const over = [...hair.edgeNeighbors].map(([e, n]) => e.endY - n.endY), { cutCount } = hair;
    hair.restore();
    return { n: over.length, cutCount, worst: Math.max(...over) }; })()`);
  check(edges.n === 8 && edges.cutCount === 58 && edges.worst < 0.01, `真实刀宽剪完无边缘长须（最多超出 ${edges.worst.toFixed(3)}px）`);

  // 低星 + 调试局：自动拍
  await act('debug');
  await pose('274 + i * 0.5');
  const clean = await evaluate(`({ falling: ${G}.hair.fallingPieces.length, layer: ${G}.debug.root.visible, dom: !document.querySelector('.debug').hidden })`);
  check(!clean.falling && !clean.layer && !clean.dom, '进入自拍即清断发并隐藏 3D / DOM 调试层');
  await evaluate(`(() => { const g = ${G}, shoot = g.stage.captureSelfie.bind(g.stage); window.__rz = [];
    g.stage.captureSelfie = (...args) => { window.__rz.push(g.customer.neck.rotation.z); return shoot(...args); }; })()`);
  // 快捷键组合不跳过也不被拦截；聚焦按钮时普通键仍可跳过
  await until(`${G}.selfie.time > 0.45`);
  const passed = await evaluate(`(() => { const e = new KeyboardEvent('keydown', { code: 'KeyR', key: 'r', ctrlKey: true, cancelable: true });
    window.dispatchEvent(e); return !e.defaultPrevented && ${G}.state === 'SELFIE'; })()`);
  check(passed, 'Ctrl+R 不被拦截，也不算跳过');
  await state('RESULT');
  check(await evaluate(`${G}.debug.root.visible && !document.querySelector('.debug').hidden`), '离开自拍恢复调试显示');
  await act('debug');
  await pose('274 + i * 0.5');
  await until(`${G}.selfie.time > 0.45`);
  await evaluate(`document.querySelector('[data-act=mute]').focus()`);
  await key('KeyJ', 'j');
  check(await evaluate(`${G}.state`) === 'RESULT', '焦点在工具栏按钮上时，普通键仍可跳过');
  await evaluate(`document.activeElement.blur()`);
  const rz = await evaluate('window.__rz');
  check(rz.length === 2 && rz.every((v) => v === 0), '低星自动拍与跳过时都不歪头');
  await until(`${G}.customer.neck.rotation.z !== 0`, 3000);

  // 结算首帧用真实指针点击；旧的数字滚动必须停止
  for (const name of ['retry', 'next']) {
    if (name === 'next') { await pose('285'); await state('RESULT'); }
    const p = await evaluate(`(() => { window.__like = document.querySelector('.result .like b');
      const r = document.querySelector('.result [data-act=${name}]').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    await mouse('mousePressed', p);
    await mouse('mouseReleased', p);
    const at = await evaluate(`[${G}.state, window.__like.textContent]`);
    await sleep(200);
    check(at[0] === 'GESTURING' && await evaluate('window.__like.textContent') === at[1], `结算动画期间可点「${name}」，数字滚动随即取消`);
  }

  // 自拍中缩放：投影与裁剪同尺寸，照片不拉伸
  await pose('285');
  await resize(500, 800);
  await until(`${G}.selfie.taken`);
  check(await evaluate(`(() => { const { stage } = ${G}, { width, height } = stage.canvas; return Math.abs(stage.selfieCamera.aspect - width / height) < 1e-9 && width < 600; })()`)
    && await evaluate(`!!${G}.selfie.photo`), '自拍中缩放窗口，投影与缓冲比例一致');
  await state('RESULT');

  // 自拍中重置
  await pose('285');
  await act('reset');
  check(await evaluate(`(() => { const g = ${G}; return g.state === 'GESTURING' && g.stage.orbitTarget === 0 && !g.customer.upright && g.customer.turn === 0 && !g.selfieRig.root.visible; })()`), '自拍中重置，手机立即隐藏，镜头回正');

  // 拍照失败：只试一次，无图进入结算
  await pose('285');
  await evaluate(`(() => { const g = ${G}, { stage } = g, warn = console.warn;
    window.__tries = 0;
    const shoot = stage.captureSelfie;
    stage.captureSelfie = (pose, opts) => { window.__tries++; const { renderer } = stage, draw = renderer.render;
      renderer.render = (scene, camera) => { if (camera === stage.selfieCamera) throw new Error('模拟失败'); draw.call(renderer, scene, camera); };
      console.warn = () => {};
      const turn = g.customer.neck.rotation.y;
      try { return shoot.call(stage, pose, opts); } finally { window.__restored = g.debug.root.visible && turn !== 0 && g.customer.neck.rotation.y === turn; renderer.render = draw; setTimeout(() => { console.warn = warn; }); } };
    g.debug.root.visible = true; })()`);
  await state('RESULT');
  check(await evaluate(`window.__tries === 1 && ${G}.selfie.photo === null && ${G}.stage.orbitTarget === 0 && window.__restored
    && document.querySelector('.photo').textContent === '照片加载失败'`), '拍照失败只试一次、图层与姿态复原、无图结算');

  // 输入法组字中不提交店名
  const ime = await evaluate(`(() => { const i = document.querySelector('.shop input'), tag = () => document.querySelector('.tag').textContent, out = [tag()];
    i.focus(); i.value = 'jian';
    i.dispatchEvent(new CompositionEvent('compositionstart')); i.dispatchEvent(new InputEvent('input', { isComposing: true })); out.push(tag());
    i.value = '剪刀铺'; i.dispatchEvent(new CompositionEvent('compositionend')); out.push(tag()); i.blur();
    out.push(localStorage.getItem('haircut.shopName')); return out; })()`);
  check(ime[1] === ime[0] && ime[2] === '#剪刀铺' && ime[3] === '剪刀铺', '输入法组字中不改标签，上屏后才提交并保存');
}

/** 快门演出：抓拍时关灯、闪光衰减、低星手抖、外层静止、减少动态效果 */
async function flashFlow({ cdp, evaluate, until, shot, resize, state, pose }, check) {
  await until(`!!${G}`);
  check(await evaluate(`${G}.selfieRig.light.parent === ${G}.stage.scene && ${G}.selfieRig.light.visible && ${G}.selfieRig.light.intensity === 0`), '闪光灯常驻场景，平时强度为 0');
  await pose('274 + i * 0.5');
  // 记录抓拍那一次渲染的状态；快门后定住画面供截图
  await evaluate(`(() => { const g = ${G}, { renderer } = g.stage, draw = renderer.render; window.__shot = null; window.__xs = [];
    renderer.render = (scene, camera) => {
      if (camera === g.stage.selfieCamera) window.__shot = { light: g.selfieRig.light.intensity, rig: g.selfieRig.root.visible };
      else if (g.state === 'SELFIE' && !g.previewing && g.selfieRig.amount === 1) window.__xs.push(g.selfieRig.root.position.x);
      draw.call(renderer, scene, camera); };
    const flash = g.selfieRig.flash.bind(g.selfieRig);
    window.__programs = renderer.info.programs.length;
    g.selfieRig.flash = (lit) => { flash(lit); const { update } = g.selfieRig, q = g.stage.camera.quaternion; update.call(g.selfieRig, 0.07, q);
      g.selfieRig.update = () => {}; g.previewing = true; window.__release = () => { delete g.selfieRig.update; g.previewing = false; }; }; })()`);
  await until('!!window.__release');
  await sleep(500);
  const lit = await evaluate(`({ ...window.__shot, now: ${G}.selfieRig.light.intensity, star: ${G}.selfieRig.star.visible, same: ${G}.stage.renderer.info.programs.length === window.__programs })`);
  check(lit.light === 0 && !lit.rig && lit.now > 0.5 && lit.star, '抓拍时关灯并隐藏手机，随后闪光与星芒亮起');
  check(lit.same, '快门没有触发材质重新编译');
  await shot('s-flash');
  await resize(420, 820);
  await sleep(300);
  await shot('s-flash-narrow');
  await resize(1200, 860);
  check(await evaluate(`(() => { const xs = window.__xs; return xs.length > 5 && Math.max(...xs) - Math.min(...xs) > 1 && ${G}.customer.neck.rotation.z === 0; })()`), '低星手机发抖，头不歪');
  await evaluate('window.__release()');
  // 入场动画期间外层矩形不动
  await state('RESULT');
  const rects = await evaluate(`(async () => { const out = []; for (let i = 0; i < 12; i++) { const r = ${G}.ui.resultRect; out.push([r.left, r.top, r.width, r.height].map(Math.round).join()); await new Promise(requestAnimationFrame); } return new Set(out).size; })()`);
  check(rects === 1, '手机弹入时外层矩形静止');
  await sleep(700);
  check(await evaluate(`${G}.selfieRig.light.intensity === 0 && !${G}.selfieRig.star.visible`), '闪光完全熄灭');
  const shell = await evaluate(`getComputedStyle(document.querySelector('.shell')).backgroundColor`);
  check(shell === 'rgb(115, 145, 184)', `机壳颜色与顾客一致（${shell}）`);

  await evaluate(`delete ${G}.selfieRig.flash`);
  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await pose('285');
  await until(`${G}.selfieRig.amount === 1`);
  await shot('s-reduced');
  check(await evaluate(`${G}.selfieRig.shift`) === -80, '减少动态效果：手机外移以免挡脸');
  await until(`${G}.selfie.taken`);
  check(await evaluate(`${G}.stage.orbit === 0 && ${G}.selfieRig.light.intensity === 0 && getComputedStyle(document.querySelector('.flash')).display === 'none'`), '减少动态效果：不转镜头、不闪');
  await state('RESULT');
}

/** 结算首帧点击、闪光自然推进与收束、减少动态效果下的预览还原 */
async function motionFlow({ cdp, evaluate, until, shot, resize, key, act, state, pose, probeButtons, buttonFrames }, check) {
  await until("!!document.querySelector('.tuner-toggle')");
  await probeButtons();
  for (const [w, h] of [[420, 820], [360, 640], [1200, 860]]) {
    await resize(w, h);
    await pose('285');
    const r = await buttonFrames();
    check(r.ok, `${w}×${h}：弹入全程 ${r.n} 帧，两个按钮都在舞台内、可命中且不移动`);
    await shot(`m-result-${w}x${h}`);
  }

  // 闪光自然推进
  const dark = `(() => { const g = ${G}; return g.selfieRig.light.intensity === 0 && !g.selfieRig.star.visible && !document.querySelector('.flash').classList.contains('on'); })()`;
  const samples = `(() => { const g = ${G}, out = window.__lights = []; const step = () => { if (g.selfie?.taken) out.push(g.selfieRig.light.intensity); if (g.state === 'SELFIE') requestAnimationFrame(step); }; requestAnimationFrame(step); })()`;
  await pose('274 + i * 0.5');
  await evaluate(samples);
  await state('RESULT');
  const lights = (await evaluate('window.__lights')).filter((v) => v > 0);
  check(lights.length > 3 && lights[0] > 1 && lights.every((v, i) => !i || v <= lights[i - 1]) && await evaluate(dark), `闪光逐帧衰减（${lights.length} 帧），进入结算即全灭`);
  await until(`${G}.selfieRig.amount === 0`);
  await sleep(50);
  check(await evaluate(`${G}.selfieRig.shaking === false`), '收机后停止发抖');

  // 灯亮时再次抓拍：拍摄时灯灭，成功与异常都复原
  await pose('285');
  await until(`${G}.selfieRig.light.intensity > 0.3`);
  const dim = await evaluate(`(() => { const g = ${G}, { stage } = g, { renderer } = stage, draw = renderer.render, before = g.selfieRig.light.intensity, seen = [];
    let fail = false;
    renderer.render = (s, c) => { if (c === stage.selfieCamera) { seen.push(g.selfieRig.light.intensity); if (fail) throw new Error('模拟失败'); } draw.call(renderer, s, c); };
    g.shootSelfie(); const a = g.selfieRig.light.intensity; fail = true; let threw = false;
    try { g.shootSelfie(); } catch { threw = true; }
    renderer.render = draw;
    return seen.length === 2 && seen.every((v) => v === 0) && a === before && g.selfieRig.light.intensity === before && threw && g.selfieRig.root.visible; })()`);
  check(dim, '灯亮时抓拍会关灯，成功与异常路径都复原');
  await state('RESULT');

  // 闪光途中跳过 / 重置；快门前跳过不闪
  for (const how of ['跳过', '重置']) {
    await pose('285');
    await until(`${G}.selfieRig.light.intensity > 0.3`);
    if (how === '跳过') await key('KeyJ', 'j'); else await act('reset');
    check(await evaluate(dark), `闪光途中${how}，灯、星芒与白闪立即归零`);
  }
  await pose('285');
  await until(`${G}.selfie.time > 0.45`);
  await key('KeyJ', 'j');
  check(await evaluate(`${G}.state === 'RESULT' && !!${G}.selfie.photo && ${dark}`), '快门前跳过：有照片、不闪光');

  // 减少动态效果 + 低星：预览打断后偏移与发抖完整还原
  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  const pick = `(() => { const { selfieRig: r, stage } = ${G}; return JSON.stringify([stage.orbit, stage.orbitTarget, r.amount, r.target, r.shift, r.shiftTarget, r.shaking]); })()`;
  await evaluate("document.querySelector('.tuner-toggle').click()");
  await evaluate("document.querySelector('.tuner [data-do=hold]').click()");
  await until(`!${G}.previewing`);
  for (const how of ['定格', '重播', '工具栏']) {
    await pose('274 + i * 0.5');
    await until(`${G}.selfieRig.amount === 1`);
    // 冻结倒计时，专测姿态
    const before = await evaluate(`(() => { ${G}.selfie.time = 0.6; return ${pick}; })()`);
    await evaluate(`document.querySelector('.tuner [data-do=${how === '重播' ? 'replay' : 'hold'}]').click()`);
    await sleep(700);
    // 退出那一刻的姿态，而非之后的
    await evaluate(`(() => { const g = ${G}, end = g.endPreview; window.__after = null; g.endPreview = function () { const was = g.previewing; end.call(g); if (was) { window.__after = ${pick}; delete g.endPreview; } }; })()`);
    if (how === '定格') await evaluate("document.querySelector('.tuner [data-do=hold]').click()");
    if (how === '工具栏') { await act('mute'); await act('mute'); }
    await until('!!window.__after');
    const after = await evaluate('window.__after');
    check(before === after && JSON.parse(after)[4] === -80 && JSON.parse(after)[6] === true, `减少动态效果：${how}预览退出后姿态完整还原 ${after}`);
    await state('RESULT');
  }
  // 自拍中途切换系统偏好
  await pose('285');
  await until(`${G}.selfieRig.amount > 0.3`);
  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
  await until(`${G}.stage.orbitTarget === 1 && ${G}.selfieRig.shiftTarget === 0`, 1500);
  check(true, '自拍中途切换动态效果偏好，姿态随之更新');
  await state('RESULT');
}

/** 公主切：全程真实按键剪出（只剪中间，两侧留长），不改发丝状态。三种尺寸 + 减少动态效果 + 拍照失败 + 高弧段单剪反例 */
async function himeFlow({ cdp, evaluate, until, shot, resize, act, state, dragTo, autopilot, finish, probeButtons, buttonFrames, resources }, check) {
  await until(`!!${G}`);
  await probeButtons();
  const MIDDLE = [368, 340, 312, 287];   // 刀刃宽 55，覆盖 x ≈ 232~368，两侧各留约 12 根
  let baseline = null;
  const rounds = [
    { w: 1200, h: 860, formal: true }, { w: 420, h: 820 }, { w: 360, h: 640 }, { w: 360, h: 640, reduced: true },
    { w: 420, h: 820, broken: true }, { w: 1200, h: 860, single: true },
  ];
  for (const { w, h, formal, reduced, broken, single } of rounds) {
    const tag = `${w}×${h}${reduced ? ' 减少动态效果' : broken ? ' 拍照失败' : ''}`;
    await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' }] });
    await resize(w, h);
    if (formal) {
      await state('SETTING_GUIDE');
      await dragTo(285);
      await act('confirm');
    } else {
      await act('retry');
      await act('skip');   // 虚线停在默认高度 260，下刀在弧段
    }
    if (broken) await evaluate(`(() => { const { stage } = ${G}, warn = console.warn; console.warn = () => {};
      stage.captureSelfie = () => { throw new Error('模拟失败'); }; window.__mend = () => { delete stage.captureSelfie; console.warn = warn; }; })()`);
    await autopilot(single ? -25 : 0, single ? [327] : MIDDLE);   // 单剪放在 y ≈ 235：弧段越高，一刀剪到的根数越多
    const r = await finish();
    if (broken) await evaluate('window.__mend()');
    const frames = await buttonFrames();
    check(frames.ok, `${tag}：首帧起 ${frames.n} 帧，按钮都在舞台内、可命中且不移动`);
    if (single) {
      const cuts = await evaluate('window.__cuts');
      check(cuts.length === 1 && r.cutCount > 0 && !r.style && r.total < 70 && await evaluate(`!document.querySelector('.badge') && document.querySelector('.numbers').firstChild.textContent === '识别造型：齐刘海'`),
        `高弧段居中只剪一刀不算公主切（${cuts.length} 刀，y=${cuts[0]?.y.toFixed(1)}，${r.cutCount} 根，${r.total} 分），无徽章`);
      break;
    }
    check(r.style?.id === 'hime' && r.stars === 2 && r.total >= 80 && r.total <= 88 && r.total === r.style.total && r.diagnosis.primary.kind === 'style' && r.practice === !formal,
      `${tag}：真实下刀剪出公主切 ${r.total} 分 / ${r.stars} 星 / ${r.cutCount} 根，齐刘海参考 ${r.straightTotal} 分`);
    check(await evaluate(`document.querySelector('.photo').classList.contains('missing')`) === !!broken, broken ? '拍照失败：显示占位文字，徽章照常出现' : `${tag}：照片正常`);
    if (reduced) check(await evaluate(`getComputedStyle(document.querySelector('.badge')).animationName`) === 'none', '减少动态效果：徽章不弹跳');
    await sleep(1200);
    const ui = await evaluate(`(() => { const $ = (s) => document.querySelector('.result ' + s), badge = $('.badge'), post = $('.post');
      const b = badge.getBoundingClientRect(), p = $('.photo').getBoundingClientRect(), s = $('.screen').getBoundingClientRect(), tall = post.offsetHeight;
      const hit = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2) === badge;
      badge.hidden = true; const same = post.offsetHeight === tall; badge.hidden = false;
      return { text: badge.textContent, hit, same, inside: b.left >= p.left && b.right <= p.right && b.bottom <= Math.min(p.bottom, s.bottom) && b.top >= p.top,
        top: (b.top - p.top) / p.height, width: b.width / p.width,
        likes: $('.like b').textContent, dislikes: $('.dislike b').textContent, overflow: document.documentElement.scrollWidth > innerWidth }; })()`);
    const count = (t) => Number(t.replace(/,/g, ''));
    check(ui.text === '✂ 公主切' && ui.hit && ui.inside && ui.same && !ui.overflow, `${tag}：徽章在照片内可见，不增加排版高度（从照片 ${(ui.top * 100).toFixed(0)}% 处起，宽 ${(ui.width * 100).toFixed(0)}%）`);
    await sleep(1100);   // 上面切换 hidden 会重播徽章动画，等它播完再截图
    check(count(ui.likes) > count(ui.dislikes), `${tag}：赞 ${ui.likes} > 踩 ${ui.dislikes}`);
    const name = `hime-${w}x${h}${reduced ? '-reduced' : broken ? '-missing' : ''}`;
    await shot(name);
    const text = await evaluate(`(() => { const d = document.querySelector('.result details'); d.open = true; d.scrollIntoView({ block: 'start' });
      const n = d.querySelector('.numbers'); return { first: n.firstChild.textContent, all: n.textContent, used: n.querySelectorAll('.used').length }; })()`);
    check(text.first === '识别造型：公主切' && ['中间平齐', '两侧平齐', '长度对称', '宽度对称', '宽度比例', '阶梯清晰', '齐刘海参考分'].every((t) => text.all.includes(t)) && !text.used,
      `${tag}：详细数据列出造型与分项`);
    await shot(`${name}-details`);
    await until(`${G}.selfiePoseAtRest && ${G}.hair.fallingPieces.length === 0`);
    if (!baseline) { await resize(420, 820); await sleep(900); }   // 窄屏取景会首次露出置物架等部件，全部渲染过才算基线
    await sleep(100);
    const now = JSON.stringify(await resources());
    baseline ??= now;
    check(now === baseline, `${tag}：资源保持基线 ${now}`);
  }
}

/** 开发期机位面板：默认关闭、定格、滑块生效、快捷键屏蔽、重播、复制、存档与恢复默认 */
async function tunerFlow({ cdp, evaluate, until, shot, resize, mouse, key, act, state, pose }, check) {
  await until("!!document.querySelector('.tuner-toggle')");
  const press = (name) => evaluate(`document.querySelector('.tuner [data-do=${name}]').click()`);
  const slide = (path, value) => evaluate(`(() => { const i = document.querySelector('.tuner [data-path="${path}"] input');
    i.focus(); i.value = ${value}; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  check(await evaluate(`document.querySelector('.tuner').hidden && !${G}.previewing`), '默认关闭');
  await state('SETTING_GUIDE');
  await evaluate("document.querySelector('.tuner-toggle').click()");
  await until(`${G}.stage.orbit === 1 && ${G}.selfieRig.amount === 1`);
  check(await evaluate(`!${G}.guide.root.visible && !document.querySelector('.confirm').checkVisibility()`), '打开面板自动定格并让出画面');

  const cam = () => evaluate(`(() => { const c = ${G}.stage.camera, f = ${G}.stage.focus; return { az: Math.atan2(c.position.x - f.x, c.position.z - f.z), w: c.right - c.left, y: f.y }; })()`);
  const a = await cam();
  await slide('ORBIT.AZIMUTH', 0.8);
  await slide('ORBIT.ZOOM', 1.25);
  await slide('ORBIT.FOCUS.1', -60);
  await sleep(120);
  const b = await cam();
  check(Math.abs(b.az - 0.8) < 1e-6 && Math.abs(a.w / b.w - 1.25 / 0.6) < 1e-6 && b.y === -60, '滑块实时改变方位、缩放与焦点');
  check(await evaluate(`document.querySelector('[data-path="ORBIT.AZIMUTH"] output').textContent`) === '46°', '角度同时显示度数');
  await key('KeyK', 'k');
  await key('Space', ' ');
  check(await evaluate(`${G}.state === 'SETTING_GUIDE' && ${G}.previewing`), '调参时屏蔽游戏快捷键');
  await evaluate("document.querySelector('.tuner details').open = true");
  await until("!!document.querySelector('.tuner-photo canvas')");
  await sleep(100);
  await shot('t-panel');

  await press('replay');
  check(await evaluate(`${G}.stage.orbit`) < 0.05, '重播从正面开始');
  await until(`${G}.stage.orbit === 1`);
  await until(`${G}.stage.orbit === 0`);
  await until(`${G}.stage.orbit === 1`);
  check(await evaluate(`${G}.previewing`), '重播结束回到定格');

  const text = await evaluate(`(async () => { let got = ''; const real = navigator.clipboard.writeText;
    navigator.clipboard.writeText = async (t) => { got = t; }; document.querySelector('.tuner [data-do=copy]').click();
    await new Promise((r) => setTimeout(r, 50)); const ok = document.querySelector('.tuner [data-do=copy]').textContent;
    navigator.clipboard.writeText = async () => { throw new Error('denied'); }; document.querySelector('.tuner [data-do=copy]').click();
    await new Promise((r) => setTimeout(r, 50)); const box = document.querySelector('.tuner textarea');
    const fallback = !box.hidden && box.value === got && document.activeElement === box; navigator.clipboard.writeText = real; return { got, ok, fallback }; })()`);
  const json = JSON.parse(text.got);
  check(json.ORBIT.AZIMUTH === 0.8 && json.ORBIT.ZOOM === 1.25 && json.ORBIT.FOCUS[1] === -60 && text.ok.includes('已复制') && text.fallback, '复制参数；剪贴板受限时选中文本');

  await press('close');
  await until(`!${G}.previewing`);
  check(await evaluate(`${G}.guide.root.visible && ${G}.selfiePoseAtRest && ${G}.state === 'SETTING_GUIDE'`), '关闭后回到原来的阶段');
  await evaluate("document.querySelector('.tuner-toggle').click()");
  await act('reset');
  check(await evaluate(`!${G}.previewing && ${G}.state === 'GESTURING' && document.querySelector('.tuner [data-do=hold]').getAttribute('aria-pressed') === 'false'`), '定格中重置，预览随即结束');

  // 其余控件与店名编辑同样结束预览，姿态立即归位
  const held = `${G}.stage.orbit === 1 && ${G}.selfieRig.amount === 1`;
  const ended = `!${G}.previewing && ${G}.selfiePoseAtRest && document.querySelector('.tuner [data-do=hold]').getAttribute('aria-pressed') === 'false'`;
  const stuck = [];
  for (const name of ['tilt', 'mode', 'debug', 'mute', 'shop']) {
    await press('hold');
    await until(held);
    if (name === 'shop') await evaluate("document.querySelector('.shop input').focus()"); else await act(name);
    if (!await evaluate(ended)) stuck.push(name);
    if (name === 'shop') await evaluate('document.activeElement.blur()'); else await act(name);
  }
  check(!stuck.length, `视角 / 模式 / 调试 / 声音 / 店名操作都会结束定格${stuck.length ? `：${stuck}` : ''}`);

  // 转动很慢时直接进切割：拖滑块自动定格，点跳过镜头必须立即归位
  await slide('ORBIT.TIME', 2);
  await until(held);
  await act('skip');
  check(await evaluate(`${G}.state === 'AIMING' && ${ended}`), '定格中直接进切割，镜头与手机立即归位');
  await act('reset');
  await slide('ORBIT.TIME', 0.6);
  await act('reset');

  // 真实自拍中途开关定格：退回原进度后继续
  await pose('285');
  await until(`${G}.selfie.time > 0.3`);
  const pick = `{ time: g.selfie.time, orbit: g.stage.orbit, amount: g.selfieRig.amount, turn: g.customer.turn }`;
  const was = await evaluate(`(() => { const g = ${G}; document.querySelector('.tuner [data-do=hold]').click(); return ${pick}; })()`);
  await until(held);
  await evaluate(`(() => { const g = ${G}, end = g.endPreview.bind(g); g.endPreview = () => { end(); window.__back = { ...${pick}, going: g.stage.orbitTarget === 1 && g.selfieRig.target === 1 }; delete g.endPreview; }; })()`);
  await press('hold');
  await until('!!window.__back');
  const back = await evaluate('window.__back');
  check(was.orbit > 0 && was.orbit < 1 && back.going && ['time', 'orbit', 'amount', 'turn'].every((k) => back[k] === was[k]), `自拍中途定格再解除，接续原进度（环绕 ${was.orbit.toFixed(2)}）`);
  await state('RESULT');

  // 入场滑入途中定格：缩略图里必须有人（中央是脸，而非椅子背景）
  await until(`${G}.selfiePoseAtRest`);
  await evaluate("document.querySelector('.tuner-photo').replaceChildren()");
  await act('next');
  await press('hold');
  await until("!!document.querySelector('.tuner-photo canvas')");
  const seat = await evaluate(`(() => { const g = ${G}, grab = (c) => [...c.getContext('2d').getImageData(320, 420, 1, 1).data].slice(0, 3);
    const early = grab(document.querySelector('.tuner-photo canvas')), x = g.customer.root.position.x;
    const root = g.customer.root; root.visible = false; const empty = grab(g.shootSelfie()); root.visible = true;
    return { early, now: grab(g.shootSelfie()), empty, x }; })()`);
  const apart = (a, b) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));
  check(apart(seat.early, seat.now) < 12 && apart(seat.empty, seat.now) > 12, `入场途中定格，缩略图仍拍到人（当时 x=${seat.x.toFixed(0)}）`);

  // 主镜头滑块不重拍；拍照失败有提示
  const shots = await evaluate(`(async () => { const g = ${G}, shoot = g.shootSelfie, warn = console.warn, wait = () => new Promise((r) => setTimeout(r, 80)); let n = 0;
    const move = (path, v) => { const i = document.querySelector('.tuner [data-path="' + path + '"] input'); i.value = v; i.dispatchEvent(new Event('input', { bubbles: true })); };
    g.shootSelfie = (...a) => { n++; return shoot.apply(g, a); };
    move('ORBIT.ELEVATION', 0.3); await wait(); const main = n; move('FOV', 40); await wait(); const photo = n;
    g.shootSelfie = () => { throw new Error('模拟失败'); }; console.warn = () => {};
    move('FOV', 41); await wait(); const text = document.querySelector('.tuner-photo').textContent;
    delete g.shootSelfie; console.warn = warn; return { main, photo, text }; })()`);
  check(shots.main === 0 && shots.photo === 1 && shots.text.includes('失败'), '仅照片参数触发重拍，失败时有提示');

  // 精度统一
  await slide('ORBIT.AZIMUTH', 0.8);
  await evaluate(`(() => { const i = document.querySelector('[data-path="ORBIT.ELEVATION"] input[type=number]'); i.value = '0.34567';
    for (const t of ['input', 'change']) i.dispatchEvent(new Event(t, { bubbles: true })); })()`);
  const same = await evaluate(`[...document.querySelectorAll('[data-path="ORBIT.ELEVATION"] input')].map((i) => i.value).concat(JSON.parse(localStorage.getItem('haircut.dev.selfie'))['ORBIT.ELEVATION'])`);
  check(same.every((v) => Number(v) === 0.35), `滑块、数字框、存档精度一致（${same}）`);

  // 窄屏：滚到底仍能看到关闭按钮，脸不被面板遮住；鼠标点击后不留焦点
  await resize(420, 820);
  await press('defaults');
  await sleep(1200);
  await evaluate("document.querySelector('.tuner').scrollTop = 9999");
  const narrow = await evaluate(`(() => { const p = document.querySelector('.tuner').getBoundingClientRect(), b = document.querySelector('.tuner [data-do=close]').getBoundingClientRect(), f = ${G}.stage.faceScreenRect();
    return { closeShown: b.top >= p.top && b.bottom <= p.bottom, clear: f.bottom <= p.top }; })()`);
  await shot('t-panel-narrow');
  check(narrow.closeShown && narrow.clear, '窄屏：关闭按钮吸顶，脸不被面板遮挡');
  await evaluate("document.querySelector('.tuner').scrollTop = 0");
  const at = await evaluate(`(() => { const r = document.querySelector('.tuner [data-do=hold]').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  await mouse('mousePressed', at);
  await mouse('mouseReleased', at);
  await until(`!${G}.previewing`);
  check(await evaluate("!document.querySelector('.tuner').contains(document.activeElement)"), '鼠标点击按钮后不留焦点');
  await slide('ORBIT.AZIMUTH', 0.8);

  await cdp('Page.reload');
  await sleep(300);
  await until("!!document.querySelector('.tuner-toggle')");
  check(await evaluate(`document.querySelector('[data-path="ORBIT.AZIMUTH"] input').value`) === '0.8', '刷新后保留参数');
  await press('defaults');
  check(await evaluate(`document.querySelector('[data-path="ORBIT.AZIMUTH"] input').value === '0.69' && localStorage.getItem('haircut.dev.selfie') === null`), '恢复默认并清除存档');
}

/** B 版：空闲不动、连续空剪、全程通关，均只结算一次 */
async function modeBFlow({ evaluate, until, shot, act, state, dragTo, autopilot, finish, countResults }, check) {
  await until(`!!${G}`);
  await countResults();
  await act('mode');
  await state('SETTING_GUIDE');
  await dragTo(await evaluate(`${G}.targetY`));
  await act('confirm');
  await sleep(300);
  const x = await evaluate(`${G}.sc.x`);
  await sleep(250);
  check(await evaluate(`${G}.sc.x`) === x, '不剪不推进');
  await autopilot();
  await until(`${G}.sc.x < 320`, 30000);
  await shot('b-cutting');
  const full = await finish(30000);
  await sleep(700);
  check(full.cutCount === 58 && full.stars >= 2 && !full.practice, `全程通关：${full.total} 分 / ${full.cutCount} 根`);
  check(await evaluate('window.__results') === 1, '全程只结算一次');

  await act('retry');
  await act('skip');
  await evaluate(`(() => { for (let i = 0; i < 40; i++) for (const type of ['keydown', 'keyup'])
    window.dispatchEvent(new KeyboardEvent(type, { code: 'KeyJ' })); })()`);
  const spam = await finish();
  await sleep(700);
  check(spam.total === 0 && spam.cutCount === 0, '刘海外连续空剪 40 次 = 0 分');
  check(await evaluate('window.__results') === 2, '快速连按只结算一次');
}

/** 生产构建 */
async function distFlow({ cdp, evaluate, until, shot, resize, key }, check) {
  await resize(420, 820);
  await until("!!document.querySelector('canvas')");
  await sleep(500);
  await key('KeyK', 'k');
  await until("!document.querySelector('.keys').hidden");
  await cdp('Input.dispatchKeyEvent', { type: 'keyDown', code: 'Space', key: ' ' });
  await sleep(150);
  check(await evaluate("document.querySelector('.key.lift').classList.contains('on')"), 'Space 状态指示');
  await cdp('Input.dispatchKeyEvent', { type: 'keyUp', code: 'Space', key: ' ' });
  await until("!document.querySelector('.result').hidden", 20000);
  await sleep(900);
  check(await evaluate(PHOTO_COLORS) > 50, '自拍照片非空白');
  check(await evaluate('document.documentElement.scrollWidth <= innerWidth'), '窄屏无横向溢出');
  check(await evaluate(`typeof ${G}`) === 'undefined' && await evaluate("!document.querySelector('.tuner-toggle')"), '产物不含调试钩子与机位面板');
  await shot('dist-narrow-result');
}

mkdirSync(OUT, { recursive: true });
await sweepProfiles();
const dist = process.argv.includes('--dist');
const server = dist
  ? await preview({ preview: { port: 0, host: '127.0.0.1' }, logLevel: 'error' })
  : await (await createServer({ server: { port: 0, host: '127.0.0.1', hmr: false }, logLevel: 'error' })).listen();
const url = `http://127.0.0.1:${server.httpServer.address().port}/`;
const only = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const all = dist ? { dist: distFlow } : { rules: rulesFlow, full: fullFlow, modeB: modeBFlow, selfie: selfieFlow, selfieEdge: selfieEdgeFlow, tuner: tunerFlow, flash: flashFlow, motion: motionFlow, hime: himeFlow };
const unknown = only.filter((name) => !all[name]);
if (unknown.length) throw new Error(`未知场景：${unknown.join('、')}`);
const scenarios = Object.fromEntries(Object.entries(all).filter(([name]) => !only.length || only.includes(name)));
let ok = false;
try {
  const queue = Object.entries(scenarios), results = [];
  const worker = async () => {
    while (queue.length) {
      const [name, body] = queue.shift();
      results.push(await runScenario(name, url, body));
    }
  };
  await Promise.all([worker(), worker()]);
  ok = results.every(Boolean);
} finally {
  await server.close();
}
process.exit(ok ? 0 : 1);
