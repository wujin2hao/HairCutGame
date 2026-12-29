// 端到端冒烟：Vite + 本机 Chrome/Edge（无额外依赖，走 CDP）。截图写入 node_modules/.cache/smoke/
// 用法：node scripts/smoke.mjs          dev server，各场景用独立浏览器，最多同时两个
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
  /** 页面内按帧派发键盘事件：悬停在虚线高度，贴线时剪切。A 版每推进 20px 剪一次，B 版推进完就剪 */
  h.autopilot = (offset = 0) => h.evaluate(`(() => {
    const g = ${G}; let held = false, last = 1e9;
    window.__cuts = [];
    const key = (type, code) => window.dispatchEvent(new KeyboardEvent(type, { code }));
    const tick = () => {
      if (g.state !== 'AIMING') return;
      const goal = g.playerGuideY + ${offset}, want = g.sc.y + g.sc.vy * 0.05 > goal;
      if (want !== held) { held = want; key(want ? 'keydown' : 'keyup', 'Space'); }
      const ready = g.options.mode === 'B' ? g.sc.pendingAdvance === 0 : last - g.sc.x > 20;
      // 掉帧时放宽贴线要求，保证相邻两剪间隔小于刀刃长度
      const slack = last < 1e9 && last - g.sc.x > 38 ? 3 : 1.5;
      if (ready && Math.abs(g.sc.y - goal) < slack) { last = g.sc.x; window.__cuts.push({ x: g.sc.x, y: g.sc.y }); key('keydown', 'KeyJ'); key('keyup', 'KeyJ'); }
      requestAnimationFrame(tick);
    };
    tick();
  })()`);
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
    return { missed, cuts: cuts.length, maxGap: Math.round(Math.max(...gaps)) };
  })()`);
  /** 统计进入 RESULT 的次数 */
  h.countResults = () => h.evaluate(`(() => {
    const ui = ${G}.ui, show = ui.showResult.bind(ui);
    window.__results = 0;
    ui.showResult = (r) => { window.__results++; show(r); };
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
  await until(`${G}.stage.tilt === 0`);
  check(await evaluate(`!${G}.options.tilted`), '进入切割自动切回正面视角');
  await autopilot();
  await until(`${G}.sc.x < 330`);
  await shot('4-cutting');
  const good = await finish();
  const cover = await coverage();
  check(cover.missed === 0, `下刀区间内无漏剪（${cover.cuts} 剪，最大间隔 ${cover.maxGap}px）`);
  // 星级映射由 rules 场景精确验证；这里允许掉帧造成的少量起伏
  check(good.stars >= 2 && good.cutCount === 58 && !good.practice, `贴线剪完：${good.total} 分 / ${good.stars} 星 / ${good.cutCount} 根，计正式成绩`);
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
    await shot(`5-result-${w}x${h}`);
  }
}

/** 重试 / 调试 / 输入来源 / 各档星级 / 显存 */
async function rulesFlow({ evaluate, until, shot, key, act, state, dragTo, autopilot, finish }, check) {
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
    const shown = await evaluate(`[${G}.customer.expression, document.querySelector('.result img').src]`);
    const portrait = ['03', '02', '01', '04'][stars];
    check(r.stars === stars && shown[0] === expression && shown[1].includes(portrait), `${r.total} 分 → ${r.stars} 星 → ${shown[0]} / ${portrait}.png`);
    await sleep(350);
    await shot(`9-${expression}`);
  }

  // 显存：所有部件都渲染过之后，反复整排剪断（奇数轮在半空中重置）
  const resources = () => evaluate(`(() => {
    const { info } = ${G}.stage.renderer, materials = new Set();
    ${G}.stage.scene.traverse((o) => { if (o.material) materials.add(o.material); });
    return { geo: info.memory.geometries, tex: info.memory.textures, prog: info.programs.length, mat: materials.size };
  })()`);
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
  check(await evaluate("document.querySelector('.result img').naturalWidth") > 0, '结算立绘加载成功');
  check(await evaluate('document.documentElement.scrollWidth <= innerWidth'), '窄屏无横向溢出');
  check(await evaluate(`typeof ${G}`) === 'undefined', '产物不含调试钩子');
  await shot('dist-narrow-result');
}

mkdirSync(OUT, { recursive: true });
await sweepProfiles();
const dist = process.argv.includes('--dist');
const server = dist
  ? await preview({ preview: { port: 0, host: '127.0.0.1' }, logLevel: 'error' })
  : await (await createServer({ server: { port: 0, host: '127.0.0.1', hmr: false }, logLevel: 'error' })).listen();
const url = `http://127.0.0.1:${server.httpServer.address().port}/`;
const scenarios = dist ? { dist: distFlow } : { rules: rulesFlow, full: fullFlow, modeB: modeBFlow };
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
