// Real Chromium smoke test against the built GitHub Pages site, without isolation headers.
// Usage: npm ci && node scripts/fetch-clangd.mjs && node scripts/fetch-compiler.mjs &&
//        npm run build && CHROME_BIN=/path/to/chrome node tests/browser-e2e.mjs
// Node 24+ is required. Runtime assets are served from the built site.
// Set E2E_MULTI_ONLY=1 to run only the two-instance scenario.
// Set E2E_VISUAL_ONLY=1 to check the home page and editor geometry only.
// Set E2E_MINIMAL_ONLY=1 to check the minimal UI without waiting for clangd.
// Set E2E_STYLE_ONLY=1 for toolbar geometry/style checks; E2E_STYLE_URL can target a deployed page.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createReadStream, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist');
const profile = mkdtempSync(path.join(os.tmpdir(), 'cpp-course-e2e-'));
const chromeBin = process.env.CHROME_BIN || 'google-chrome';
const timeout = Number(process.env.E2E_TIMEOUT_MS || 240000);
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
let chrome, socket, server, closing = false;
let chromeLog = '';
let fatal;

async function main() {
  assert.ok(existsSync(path.join(root, 'compiler/index.html')), 'dist/compiler/index.html missing: build the site first');
  // Make a second SSR-equivalent instance from the actual built markup, without
  // modifying dist or course content. Astro's instance id is the sole source of
  // the section's generated element ids and their label references.
  const html = readFileSync(path.join(root, 'compiler/index.html'), 'utf8');
  const sections = [...html.matchAll(/<section\b[^>]*\bdata-cpp-compiler\b[^>]*>[\s\S]*?<\/section>/g)];
  assert.equal(sections.length, 1, 'fixture requires exactly one built compiler section');
  const section = sections[0][0];
  const instanceId = section.match(/\bdata-instance="([^"]+)"/)?.[1];
  assert.ok(instanceId && /^[\w-]+$/.test(instanceId), 'fixture needs a safe generated instance id');
  const secondSection = section.replaceAll(instanceId, `${instanceId}-fixture-2`);
  const multiHtml = html.replace(section, section + secondSection);
  server = http.createServer((req, res) => {
    try {
      const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
      if (!pathname.startsWith('/cpp-course/')) { res.writeHead(404).end(); return; }
      if (pathname === '/cpp-course/compiler-multi/') {
        res.writeHead(200, { 'Content-Type': 'text/html', 'Content-Length': Buffer.byteLength(multiHtml), 'Cache-Control': 'no-cache' });
        res.end(multiHtml); return;
      }
      let file = path.resolve(root, pathname.slice('/cpp-course/'.length));
      if (file !== root && !file.startsWith(root + path.sep)) { res.writeHead(403).end(); return; }
      if (statSync(file).isDirectory()) file = path.join(file, 'index.html');
      const size = statSync(file).size;
      res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream', 'Content-Length': size, 'Cache-Control': 'no-cache' });
      createReadStream(file).on('error', () => res.destroy()).pipe(res);
    } catch { res.writeHead(404).end('not found'); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}/cpp-course/compiler/`;
  const response = await fetch(url);
  assert.equal(response.status, 200);
  assert.equal(response.headers.has('cross-origin-opener-policy'), false, 'origin must not inject COOP');
  assert.equal(response.headers.has('cross-origin-embedder-policy'), false, 'origin must not inject COEP');

  chrome = spawn(chromeBin, ['--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  chrome.stderr.on('data', data => { chromeLog = (chromeLog + data).slice(-8000); });
  chrome.on('error', error => { fatal = error; });
  chrome.on('exit', (code, signal) => { if (!closing) fatal = new Error(`Chromium exited unexpectedly: ${code ?? signal}`); });
  let port;
  const until = Date.now() + timeout;
  while (!port && Date.now() < until) {
    if (fatal) throw fatal;
    try { port = (await (await import('node:fs/promises')).readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]; }
    catch { await pause(250); }
  }
  assert.ok(port, `Chromium did not start. stderr: ${chromeLog}`);
  let page;
  while (!page && Date.now() < until) {
    if (fatal) throw fatal;
    const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    page = pages.find(item => item.type === 'page');
    if (!page) await pause(250);
  }
  assert.ok(page, `Chromium page missing: ${chromeLog}`);
  socket = new WebSocket(page.webSocketDebuggerUrl);
  await once(socket, 'open');
  let id = 0;
  const pending = new Map();
  const exceptions = [];
  socket.addEventListener('message', event => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const item = pending.get(msg.id); pending.delete(msg.id);
      if (msg.error) item.reject(new Error(JSON.stringify(msg.error))); else item.resolve(msg.result);
    } else if (msg.method === 'Runtime.exceptionThrown') exceptions.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
  });
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const n = ++id; pending.set(n, { resolve, reject }); socket.send(JSON.stringify({ id: n, method, params }));
  });
  const evaluate = async expression => {
    const result = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  async function wait(label, expression) {
    const deadline = Date.now() + timeout;
    let lastError;
    while (Date.now() < deadline) {
      if (fatal) throw fatal;
      try { const value = await evaluate(expression); if (value) { console.log(`PASS ${label}`); return value; } }
      catch (error) { lastError = error; }
      await pause(500);
    }
    let state;
    try { state = await evaluate(`({url:location.href, isolated:crossOriginIsolated, body:document.body?.innerText?.slice(-4000)})`); } catch {}
    throw new Error(`${label} timed out; state=${JSON.stringify(state)}; last error=${lastError || 'none'}; Chromium stderr=${chromeLog}`);
  }
  await call('Page.enable'); await call('Runtime.enable');
  const sectionAt = index => `document.querySelectorAll('[data-cpp-compiler]')[${index}]`;
  async function setCode(code, index = 0, expectedMarker) {
    const section = sectionAt(index);
    await evaluate(`${section}.querySelector('.editor-frame').scrollIntoView({block:'center'})`);
    await pause(300);
    const point = await evaluate(`(()=>{const r=${section}.querySelector('.editor-frame').getBoundingClientRect();return {x:r.x+100,y:Math.min(innerHeight-50,Math.max(150,r.y+140))}})()`);
    await call('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 });
    await call('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 });
    await call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', modifiers: 2, windowsVirtualKeyCode: 65 });
    await call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', modifiers: 2, windowsVirtualKeyCode: 65 });
    await call('Input.insertText', { text: code });
    // The output should never be attributed to a failed editor insertion.
    const marker = expectedMarker || (code.includes('missing_name') ? 'missing_name' : code.includes('twice=') ? 'twice=' : code.includes('hello from C++') ? 'hello from C++' : 'while');
    await wait(`editor ${index + 1} accepts source`, `${section}.querySelector('.view-lines')?.innerText.replace(/\\u00a0/g,' ').includes(${JSON.stringify(marker)})`);
  }
  async function run(label, expectedStatus, expectedOutput, index = 0) {
    const section = sectionAt(index);
    await evaluate(`${section}.querySelector('.run').click()`);
    assert.ok(await evaluate(`!${section}.querySelector('.output').hidden`), `${label}: output must open on run`);
    await wait(`${label} completion`, `!${section}.querySelector('.run')?.disabled`);
    const status = await evaluate(`${section}.querySelector('.run-status').textContent`);
    const output = await evaluate(`${section}.querySelector('.output').innerText`);
    assert.ok(status.includes(expectedStatus), `${label}: unexpected status: ${status}; output: ${output}`);
    assert.match(output, expectedOutput, `${label}: unexpected output: ${output}`);
  }

  async function checkToolbar(pageUrl) {
    const originalTheme = await evaluate(`document.documentElement.getAttribute('data-theme')`);
    for (const width of [375, 1280]) {
      await call('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
      for (const theme of ['light', 'dark']) {
        const style = await evaluate(`(()=>{
          document.documentElement.dataset.theme=${JSON.stringify(theme)};
          const s=document.querySelector('[data-cpp-compiler]'), run=s.querySelector('.run'), input=s.querySelector('.stdin-toggle');
          const rect=e=>{const r=e.getBoundingClientRect();return {top:r.top,bottom:r.bottom,left:r.left,right:r.right,width:r.width,height:r.height}};
          const css=getComputedStyle(run), icon=getComputedStyle(run.querySelector('svg'));
          const background=getComputedStyle(s).backgroundColor;
          return {run:rect(run),input:rect(input),color:icon.color,background,border:css.borderTopColor,borderWidth:parseFloat(css.borderTopWidth),borderStyle:css.borderTopStyle,marginTop:css.marginTop};
        })()`);
        const rgb = value => {
          const channels = value.match(/[\d.]+/g)?.map(Number);
          assert.ok(channels?.length >= 3 && (channels.length < 4 || channels[3] === 1), `expected opaque RGB color: ${value}`);
          return channels.slice(0, 3);
        };
        const luminance = color => rgb(color).map(v => v / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0);
        const contrast = (a, b) => { const x = luminance(a), y = luminance(b); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05); };
        const [r, g, b] = rgb(style.color);
        console.log(`Toolbar ${pageUrl} ${width}px ${theme}: ${JSON.stringify(style)}`);
        assert.ok(Math.abs(style.run.top - style.input.top) < 1 && Math.abs(style.run.bottom - style.input.bottom) < 1, `play and stdin must align: ${JSON.stringify(style)}`);
        assert.ok(style.run.left >= style.input.right && style.run.width >= 40 && style.run.height >= 40, `toolbar buttons must be adjacent and usable: ${JSON.stringify(style)}`);
        assert.ok(g >= 120 && g > r * 1.5 && g > b * 1.5, `play icon must be bright green: ${JSON.stringify(style)}`);
        assert.ok(contrast(style.color, style.background) >= 3, `play icon must contrast with the panel: ${JSON.stringify(style)}`);
        assert.ok(style.borderWidth >= 1 && style.borderStyle !== 'none' && contrast(style.border, style.background) >= 3, `play border must be clearly visible: ${JSON.stringify(style)}`);
      }
    }
    await call('Emulation.clearDeviceMetricsOverride');
    await evaluate(`(()=>{const theme=${JSON.stringify(originalTheme)}; if(theme===null) document.documentElement.removeAttribute('data-theme'); else document.documentElement.dataset.theme=theme})()`);
    console.log(`PASS toolbar geometry and styling on ${pageUrl}`);
  }

  if (process.env.E2E_STYLE_ONLY) {
    // Style checks do not need client JS; avoid service-worker reload races.
    await call('Emulation.setScriptExecutionDisabled', { value: true });
    for (const pageUrl of process.env.E2E_STYLE_URL ? [process.env.E2E_STYLE_URL] : [`http://127.0.0.1:${server.address().port}/cpp-course/`, url]) {
      await call('Page.navigate', { url: pageUrl });
      await wait(`toolbar on ${pageUrl}`, `document.readyState === 'complete' && !!document.querySelector('[data-cpp-compiler] .run svg')`);
      await checkToolbar(pageUrl);
    }
    assert.deepEqual(exceptions, [], `uncaught page exceptions: ${JSON.stringify(exceptions)}`);
    return;
  }

  if (!process.env.E2E_MULTI_ONLY) {
  for (const pageUrl of [`http://127.0.0.1:${server.address().port}/cpp-course/`, url]) {
  await call('Page.navigate', { url: pageUrl });
  await wait(`visible Monaco on ${pageUrl}`, `(()=>{const s=document.querySelector('[data-cpp-compiler]');const r=s?.querySelector('.editor-frame')?.getBoundingClientRect();return !!(s?.dataset.mounted==='true' && (${process.env.E2E_MINIMAL_ONLY ? 'true' : 'navigator.serviceWorker.controller && crossOriginIsolated'}) && s.querySelector('.monaco-editor .view-lines') && r?.width>0 && r?.height>0)})()`);
  await checkToolbar(pageUrl);
  const ui = await evaluate(`(()=>{
    const s=document.querySelector('[data-cpp-compiler]'), run=s.querySelector('.run');
    const visible=e=>!!(e && e.getClientRects().length && getComputedStyle(e).visibility!=='hidden');
    return {
      initial:s.querySelector('.initial-code')?.value,
      editor:s.querySelector('.view-lines')?.innerText.replace(/\\u00a0/g,' '),
      runVisible:visible(run), runLabel:run?.getAttribute('aria-label') || run?.getAttribute('title') || run?.innerText,
      playIcon:!!run?.querySelector('svg, img, [class*="icon"]') || /[▶►▷]/.test(run?.innerText || ''),
      runText:run?.innerText.trim(),
      promo:s.innerText,
      stdin:!!s.querySelector('textarea.stdin'), output:!!s.querySelector('.output'),
      stop:!!s.querySelector('button.stop'),
    };
  })()`);
  assert.ok(ui.initial?.includes('int main()') && ui.editor?.includes('int main()'), `initialCode must be present in the editor: ${JSON.stringify(ui)}`);
  const marker = pageUrl === url ? 'Привет, мир!' : 'Как тебя зовут?';
  assert.ok(ui.initial.includes(marker) && ui.editor.includes(marker), `custom initialCode must appear in Monaco: ${JSON.stringify(ui)}`);
  assert.ok(ui.runVisible && ui.runLabel && ui.playIcon && (!ui.runText || /^[▶►▷]$/.test(ui.runText)), `run must be an accessible visible play-icon button: ${JSON.stringify(ui)}`);
  for (const promo of ['Интерактивная практика', 'Редактор Monaco с поддержкой диагностики и дополнения кода от clangd.', 'C++20 · clangd · WASM']) {
    assert.ok(!ui.promo.includes(promo), `compiler must not show promotional text: ${promo}`);
  }
  assert.ok(ui.stdin && ui.output && ui.stop, `stdin, output and stop controls must remain available: ${JSON.stringify(ui)}`);
  const inputState = await evaluate(`(()=>{
    const s=document.querySelector('[data-cpp-compiler]'), input=s.querySelector('.stdin');
    const toggle=s.querySelector('[aria-controls="'+CSS.escape(input.closest('[hidden]')?.id || '')+'"]');
    if (!toggle) return {toggle:false};
    toggle.click();
    const expanded=toggle.getAttribute('aria-expanded'), visible=input.getClientRects().length>0;
    input.value='42'; toggle.click(); toggle.click();
    return {toggle:true, expanded, visible, value:input.value};
  })()`);
  assert.deepEqual(inputState, {toggle:true, expanded:'true', visible:true, value:'42'}, `stdin panel must open and preserve input: ${JSON.stringify(inputState)}`);
  console.log(`PASS minimal compiler UI and custom initialCode on ${pageUrl}`);
  if (process.env.E2E_MINIMAL_ONLY) {
    if (pageUrl === url) {
      await wait('service worker isolation before execution', `(()=>{const s=document.querySelector('[data-cpp-compiler]');return !!(crossOriginIsolated && navigator.serviceWorker.controller && s?.dataset.mounted==='true' && s.querySelector('.view-lines'))})()`);
      await setCode('#include <iostream>\nint main(){ int x; std::cin >> x; std::cout << "twice=" << x*2 << "\\n"; }');
      await evaluate(`document.querySelector('.stdin').value='21\\n'`);
      await run('C++ stdin', 'код завершения 0', /twice=42/);
      await setCode('int main() { while(true) {} }');
      await evaluate(`document.querySelector('.run').click()`);
      await wait('stop visible and enabled', `(()=>{const e=document.querySelector('.stop');return e && !e.hidden && !e.disabled})()`);
      await evaluate(`document.querySelector('.stop').click()`);
      await wait('stop ends execution', `document.querySelector('.run-status')?.textContent==='Остановлено' && !document.querySelector('.run').disabled && document.querySelector('.stop').disabled`);
      assert.match(await evaluate(`document.querySelector('.output').innerText`), /Выполнение остановлено/);
    }
    continue;
  }
  await setCode('int alpha = 1;\nint beta = 2;\nint gamma = 3;', 0, 'gamma');
  const geometry = await evaluate(`(()=>{
    const section=document.querySelector('[data-cpp-compiler]');
    const lines=[...section.querySelectorAll('.view-line')];
    const cursor=section.querySelector('.cursors-layer .cursor');

    const rect=e=>{const r=e.getBoundingClientRect();return {top:r.top,bottom:r.bottom,left:r.left,right:r.right,height:r.height}};
    const last=lines.at(-1), walker=document.createTreeWalker(last,NodeFilter.SHOW_TEXT);
    let node, tail; while(node=walker.nextNode()) if(node.textContent.length) tail=node;
    const range=document.createRange(); range.selectNodeContents(tail);
    return {lines:lines.map(rect), cursor:rect(cursor), text:rect(range), frame:rect(section.querySelector('.editor-frame')), lineHeight:parseFloat(getComputedStyle(last).lineHeight)};
  })()`);
  assert.equal(geometry.lines.length, 3, `expected three rendered lines: ${JSON.stringify(geometry)}`);
  for (let i = 1; i < geometry.lines.length; i++) {
    assert.ok(Math.abs(geometry.lines[i].top - geometry.lines[i - 1].top - geometry.lineHeight) < 1, `text lines must be spaced by one line height: ${JSON.stringify(geometry)}`);
  }
  assert.ok(Math.abs(geometry.cursor.top - geometry.lines[2].top) < 1, `caret must align vertically with typed text: ${JSON.stringify(geometry)}`);
  assert.ok(Math.abs(geometry.cursor.left - geometry.text.right) < 2, `caret must follow typed text: ${JSON.stringify(geometry)}`);
  assert.ok(geometry.text.top >= geometry.frame.top && geometry.text.bottom <= geometry.frame.bottom, `typed text must be visible inside editor: ${JSON.stringify(geometry)}`);
  console.log(`PASS typed Monaco text and caret geometry on ${pageUrl}`);
  }
  if (process.env.E2E_VISUAL_ONLY || process.env.E2E_MINIMAL_ONLY) return;
  await wait('clangd initializes', `document.querySelector('.status')?.dataset.state==='ready'`);
  await setCode('#include <iostream>\nint main(){ std::cout << missing_name; }');
  await wait('clangd diagnostic', `document.querySelector('.problems')?.innerText.includes('missing_name')`);
  await setCode('#include <iostream>\nint main(){ std::cout << "hello from C++\\n"; }');
  await wait('clangd clears diagnostic', `document.querySelector('.status')?.textContent.includes('ошибок нет') && !document.querySelector('.problems')?.innerText.includes('missing_name')`);
  await run('C++ stdout', 'код завершения 0', /hello from C\+\+/);
  await setCode('#include <iostream>\nint main(){ int x; std::cin >> x; std::cout << "twice=" << x*2 << "\\n"; }');
  await evaluate(`document.querySelector('.stdin').value='21\\n'`);
  await run('C++ stdin', 'код завершения 0', /twice=42/);
  await setCode('int main() { return missing_name; }');
  await run('compiler failure', 'код завершения 1', /error:.*missing_name/i);
  await setCode('int main() { while(true) {} }');
  await run('execution timeout', 'Время выполнения истекло', /тайм-ауту/);
  await evaluate(`document.querySelector('.run').click()`);
  await wait('stop enabled', `!document.querySelector('.stop')?.disabled`);
  await evaluate(`document.querySelector('.stop').click()`);
  await wait('stop ends execution', `document.querySelector('.run-status')?.textContent==='Остановлено' && !document.querySelector('.run').disabled && document.querySelector('.stop').disabled`);
  assert.match(await evaluate(`document.querySelector('.output').innerText`), /Выполнение остановлено/);
  }

  await call('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/cpp-course/compiler-multi/` });
  await wait('two mounted editors and isolation', `(()=>{const s=[...document.querySelectorAll('[data-cpp-compiler]')];return s.length===2 && crossOriginIsolated && !!navigator.serviceWorker.controller && s.every(e=>e.dataset.mounted==='true' && e.querySelector('.view-lines'))})()`);
  const fixture = await evaluate(`(()=>{const s=[...document.querySelectorAll('[data-cpp-compiler]')]; const ids=[...document.querySelectorAll('[id]')].map(e=>e.id); return {instances:s.map(e=>e.dataset.instance), editorIds:s.map(e=>e.dataset.editorId), uniqueIds:new Set(ids).size===ids.length, labels:s.every(e=>[...e.querySelectorAll('label[for]')].every(l=>e.querySelector('#'+CSS.escape(l.htmlFor))))}})()`);
  assert.equal(new Set(fixture.instances).size, 2, 'instance identities must differ');
  assert.equal(new Set(fixture.editorIds).size, 2, 'editor identities must differ');
  assert.ok(fixture.uniqueIds && fixture.labels, `fixture IDs and labels must be valid: ${JSON.stringify(fixture)}`);
  await wait('both clangd instances initialize', `[...document.querySelectorAll('[data-cpp-compiler]')].every(s=>s.querySelector('.status')?.dataset.state==='ready')`);

  await setCode('int main(){ return missing_alpha; }', 0, 'missing_alpha');
  await setCode('int main(){ return missing_beta; }', 1, 'missing_beta');
  assert.ok(await evaluate(`${sectionAt(0)}.querySelector('.view-lines').innerText.includes('missing_alpha')`), 'editing the second instance must not change the first source');
  await wait('independent clangd diagnostics', `(()=>{const [a,b]=document.querySelectorAll('[data-cpp-compiler]'); const x=a.querySelector('.problems').innerText,y=b.querySelector('.problems').innerText; return x.includes('missing_alpha') && !x.includes('missing_beta') && y.includes('missing_beta') && !y.includes('missing_alpha')})()`);

  const alpha = '#include <stdio.h>\nint main(){ int n; scanf("%d", &n); printf("alpha=%d\\n", n); }';
  const beta = '#include <stdio.h>\nint main(){ int n; scanf("%d", &n); printf("beta=%d\\n", n); }';
  await setCode(alpha, 0, 'alpha=');
  await wait('first diagnostics clear without changing second', `(()=>{const [a,b]=document.querySelectorAll('[data-cpp-compiler]');return a.querySelector('.status').textContent.includes('ошибок нет') && b.querySelector('.problems').innerText.includes('missing_beta')})()`);
  await setCode(beta, 1, 'beta=');
  assert.ok(await evaluate(`${sectionAt(0)}.querySelector('.view-lines').innerText.includes('alpha=')`), 'second valid source must not replace first source');
  await wait('both diagnostics clear independently', `[...document.querySelectorAll('[data-cpp-compiler]')].every(s=>s.querySelector('.status').textContent.includes('ошибок нет'))`);
  await evaluate(`(()=>{const [a,b]=document.querySelectorAll('[data-cpp-compiler]');a.querySelector('.stdin').value='17\\n';b.querySelector('.stdin').value='29\\n'})()`);
  await run('first instance compilation', 'код завершения 0', /alpha=17/, 0);
  const before = await evaluate(`${sectionAt(0)}.querySelector('.output').innerText`);
  assert.equal(await evaluate(`${sectionAt(1)}.querySelector('.output').innerText`), '', 'first run must not write to second output');
  await run('second instance compilation', 'код завершения 0', /beta=29/, 1);
  assert.equal(await evaluate(`${sectionAt(0)}.querySelector('.output').innerText`), before, 'second run must not change first output');
  assert.ok(!before.includes('beta=') && !(await evaluate(`${sectionAt(1)}.querySelector('.output').innerText`)).includes('alpha='), 'outputs must not leak across instances');
  console.log('PASS two independent compiler instances');
  assert.deepEqual(exceptions, [], `uncaught page exceptions: ${JSON.stringify(exceptions)}`);
  console.log('Browser E2E passed');
}

try { await main(); }
catch (error) { console.error(error.stack || error); process.exitCode = 1; }
finally {
  closing = true;
  socket?.close();
  if (chrome && chrome.exitCode === null && chrome.signalCode === null) {
    const exited = once(chrome, 'exit').catch(() => {});
    chrome.kill('SIGTERM');
    await Promise.race([exited, pause(5000)]);
    if (chrome.exitCode === null && chrome.signalCode === null) { chrome.kill('SIGKILL'); await exited; }
  }
  if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
