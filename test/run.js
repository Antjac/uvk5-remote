// Usage: node test/run.js [screenshot folder]      CHROME=<path> to use another browser
// The parts are independent: each runs at the same time in its own browser.
const PARTS = ['usb', 'kenwood', 'page', 'android', 'install'];
const { spawn } = require('node:child_process');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { pathToFileURL } = require('node:url');
const assert = require('node:assert/strict');

const chromePath = process.env.CHROME || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find((p) => fs.existsSync(p));
const page = pathToFileURL(path.join(__dirname, '..', 'index.html')).href;
const shots = process.argv[2];
const part = process.env.PART;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!part) {
  for (const name of PARTS) {
    let log = '';
    const child = spawn(process.execPath, [__filename, ...process.argv.slice(2)], { env: { ...process.env, PART: name } });
    child.stdout.on('data', (d) => { log += d; });
    child.stderr.on('data', (d) => { log += d; });
    child.on('close', (code) => { console.log(`--- ${name}: ${code ? 'FAILED' : 'passed'}\n${log}`); if (code) process.exitCode = 1; });
  }
} else (async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'uvk5-remote-'));
  const chrome = spawn(chromePath, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
  try {
    const portFile = path.join(profile, 'DevToolsActivePort');
    for (let i = 0; i < 100 && !fs.existsSync(portFile); i++) await sleep(100);
    await sleep(200);
    const port = fs.readFileSync(portFile, 'utf8').split('\n')[0];
    const target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page');
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((r) => { ws.onopen = r; });
    let id = 0; const waiting = new Map(), errors = [];
    ws.onmessage = ({ data }) => {
      const m = JSON.parse(data);
      if (m.id) { waiting.get(m.id)(m); waiting.delete(m.id); }
      if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    };
    const cdp = (method, params = {}) => new Promise((r) => { waiting.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
    const js = async (expression) => {
      const { result } = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception.description);
      return result.result.value;
    };
    const until = async (expression, ms = 5000) => {
      for (const end = Date.now() + ms; Date.now() < end; await sleep(30)) if (await js(expression)) return;
      throw new Error('timeout: ' + expression + ' | status: ' + await js('$("status").textContent'));
    };
    const size = (width, height, mobile = false) => cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
    const shot = async (name) => {
      if (!shots) return;
      const { result } = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
      fs.writeFileSync(path.join(shots, name), Buffer.from(result.data, 'base64'));
    };
    const mouse = async (selector, ms = 40) => {
      const [x, y] = await js(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
      await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
      await sleep(ms);
      await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
    };
    const kb = async (key, code, vk, ms = 40, text) => {
      await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk, text });
      await sleep(ms);
      await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk });
    };
    const pressed = async (expected, what) => {
      await until(`radio.pressed.length >= ${expected.length}`, 9000).catch(() => {});
      await sleep(250);
      assert.deepEqual(await js('radio.pressed.splice(0)'), expected, what);
      console.log('ok  ', what);
    };
    const ok = async (expression, what) => { assert.equal(await js(expression), true, what); console.log('ok  ', what); };

    await cdp('Page.enable'); await cdp('Runtime.enable'); await size(1200, 860);

    await cdp('Page.navigate', { url: page }); await sleep(500);
    await ok('isSecureContext && "serial" in navigator && !$("connect").disabled', 'Web Serial is available when the file is opened directly');

    const fake = fs.readFileSync(path.join(__dirname, 'fake-radio.js'), 'utf8');
    await cdp('Page.addScriptToEvaluateOnNewDocument', { source: fake });
    await cdp('Page.reload'); await sleep(500);
    await ok('[...document.querySelectorAll(".key")].every((b) => b.disabled)', 'keys are disabled until connected');

    if (part === 'install') {
      const http = require('node:http'), root = path.join(__dirname, '..');
      const types = { '.html': 'text/html', '.js': 'text/javascript', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
      const server = http.createServer((req, res) => {
        const file = path.join(root, req.url.endsWith('/') ? 'index.html' : path.normalize(req.url.split('?')[0]));
        if (!fs.existsSync(file)) { res.writeHead(404).end(); return; }
        res.writeHead(200, { 'content-type': types[path.extname(file)] }).end(fs.readFileSync(file));
      });
      await new Promise((r) => server.listen(0, '127.0.0.1', r));
      await cdp('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/` }); await sleep(500);
      await until('navigator.serviceWorker.controller !== null');
      const { result } = await cdp('Page.getInstallabilityErrors');
      assert.deepEqual(result.installabilityErrors.filter((e) => e.errorId !== 'in-incognito'), []); console.log('ok   Chrome finds the app installable');
      server.closeAllConnections(); await new Promise((r) => server.close(r));
      await cdp('Page.reload'); await sleep(600);
      await ok('document.querySelectorAll(".key").length === 18 && typeof UsbPort === "function"', 'the app opens with the server gone');
    }
    if (part === 'android') {
      await cdp('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Mobile Safari/537.36' });
      await size(390, 844, true); await cdp('Page.reload'); await sleep(500);
      await ok('viaUsb && !$("other").hidden', 'Android uses WebUSB and offers the other ports');
    }

    const same = `(() => { const d = ctx.getImageData(0, 0, 128, 64).data; const ink = parseInt(PALETTES[palette][1].slice(1, 3), 16);
      for (let y = 0; y < 64; y++) for (let x = 0; x < 128; x++) if ((d[(y * 128 + x) * 4] === ink) !== radio.pixel(x, y)) return false; return true; })()`;

    for (const usb of { usb: [true], kenwood: [false], android: [true, false] }[part] || []) {
      const name = (part === 'android' ? 'Android ' : '') + (usb ? 'USB-C' : 'Kenwood');
      await js(`radio.usb = ${usb}; radio.noise = ${!usb}; radio.flags = 4; lcd.fill(0); draw()`);
      await mouse('#connect');
      if (!usb) {
        await until('link && !link.live && lcd.some((v) => v)', 1500);
        console.log('ok   Kenwood: drawing starts before the frame is complete');
      }
      await until('link && link.live'); await sleep(400);
      await ok('radio.baud === 38400 && radio.dtr && $("connect").textContent === "Disconnect"', `${name}: connects`);
      await ok(same, `${name}: all 8192 screen pixels match`);
      await ok('$("led-rx").classList.contains("on") && !$("led-tx").classList.contains("on")', `${name}: RX light`);
      await mouse('.pad .key:nth-child(1)'); await pressed(['10'], `${name}: short press on Menu`);
      await mouse('.pad .key:nth-child(8)', 700); await pressed(['L14'], `${name}: long press on *`);
      await js('$("freq").value = "145,5"'); await mouse('#tune-form .main');
      const start = Date.now(); await until('radio.pressed.length >= 6'); const took = Date.now() - start;
      assert.ok(took < 1900, `tuning took ${took} ms`); console.log(`ok   ${name}: six digits in ${took} ms`);
      await pressed(['1', '4', '5', '5', '0', '0'], `${name}: tune 145.500`);
      await mouse('[data-macro="F 3"]'); await pressed(['15', '3'], `${name}: VFO / memory shortcut`);
      await mouse('[data-macro="8+"]'); await pressed(['L8'], `${name}: long-press shortcut`);
      await mouse('#favs li:nth-child(2) .tune'); await pressed(['4', '3', '3', '5', '0', '0'], `${name}: favourite`);
      await kb('Enter', 'Enter', 13); await pressed(['10'], `${name}: Enter is Menu after a click`);
      await kb('(', 'Digit5', 53); await pressed(['5'], `${name}: AZERTY digit row`);
      await kb('ArrowUp', 'ArrowUp', 38); await pressed(['11'], `${name}: arrow key`);
      await kb('Escape', 'Escape', 27, 700); await pressed(['L13'], `${name}: held Esc is a long press`);
      await ok('radio.overwritten === 0', `${name}: no key lost`);
      if (usb) {
        await mouse('.pad .key:nth-child(3)', 1200);
        await sleep(400);
        const n = await js('radio.pressed.splice(0).filter((k) => k === "12").length');
        assert.ok(n >= 4 && n <= 7, `repeats: ${n}`); console.log('ok   held Down repeats', n, 'times');
        await shot(`${part}.png`);
        await js('radio.unplug()'); await until('!link && !opening');
        await ok('!$("notice").hidden && $("connect").textContent === "Connect"', 'unplugging is reported');
        if (part === 'android') await mouse('#connect'); else await js('radio.replug()');
        await until('link && link.live'); console.log('ok   reconnects');
      }
      await mouse('#connect'); await until('!link && !opening');
      await ok('radio.closed && $("notice").hidden', `${name}: disconnects and closes the port`);
    }

    if (part === 'page') {
    await mouse('#connect'); await until('link && link.live'); await sleep(200);
    await mouse('#connect'); await until('!link && !opening');
    await js('radio.silent = true'); await mouse('#connect'); await until('!$("notice").hidden', 7000);
    await ok('$("notice").textContent.includes("F4HWN")', 'a silent radio is explained');
    await mouse('#connect'); await until('!link && !opening');
    await js('radio.builtin = true'); await mouse('#connect'); await until('!$("notice").hidden', 7000);
    await ok('$("notice").textContent.includes("COM1")', 'a port that is not USB is pointed out');
    await mouse('#connect'); await until('!link && !opening');

    await ok(`parseFrequency("446.00625") === "446006" && parseFrequency("50") === "050000" && parseFrequency("88.1") === "088100"
      && ["", "17.9", "1200", "abc", "145.5.5"].every((t) => parseFrequency(t) === null)`, 'frequency parsing');
    await js('$("freq").value = "446.006"; $("fav-name").value = "<b>PMR 1</b>"'); await mouse('#fav-form button');
    await cdp('Page.reload'); await sleep(400);
    await ok('$("favs").children.length === 3 && $("favs").lastChild.querySelector("span").textContent === "<b>PMR 1</b>"', 'favourites survive a reload, as plain text');
    await ok(same, 'the screen survives a reload');
    await size(375, 800, true); await sleep(200);
    await ok('document.documentElement.scrollWidth <= 375', 'no sideways scroll on a narrow window');
    const ratio = '(() => { const c = $("lcd"); return Math.abs(c.clientWidth / c.clientHeight - 8 / 5) < 0.02; })()';
    await ok(ratio, 'screen proportions, narrow'); await shot('narrow.png');
    await size(1200, 960); await sleep(200);
    await ok(ratio + ' && $("lcd").clientWidth === 512', 'screen proportions, wide: 4 x 5 per pixel');
    }
    assert.deepEqual(errors, []); console.log('ok   no script error');
    await cdp('Browser.close');
  } finally {
    chrome.kill(); await sleep(500);
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 }); } catch { /* Chrome still closing */ }
  }
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
