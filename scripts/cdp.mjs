#!/usr/bin/env node
// Dev helper: drive a running Tandem over the Chrome DevTools Protocol.
// Start the app with --remote-debugging-port=9333 (TANDEM_WORKSPACES=/tmp/… to keep test data out of ~/Documents).
//
//   node scripts/cdp.mjs eval "<js>" [--shot out.png] [--clip x,y,w,h] [--frame]   evaluate in the app (or the first artifact frame)
//   node scripts/cdp.mjs input '<steps json>' [--shot out.png]                      real mouse/keyboard input
//     steps: ["click",x,y] ["drag",x1,y1,x2,y2] ["move",x,y] ["wheel",x,y,dy,ctrl] ["key",key,keyCode]
const [mode, arg, ...rest] = process.argv.slice(2);
const flag = (name) => { const i = rest.indexOf(name); return i >= 0 ? rest[i + 1] ?? true : undefined; };
const port = process.env.CDP_PORT || 9333;
const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const target = targets.find((t) => (flag('--frame') ? t.type === 'iframe' : t.type === 'page'));
if (!target) throw new Error('No matching target; is the app running with --remote-debugging-port?');
const ws = new WebSocket(target.webSocketDebuggerUrl);
let id = 0;
const logs = [];
const send = (method, params = {}) => new Promise((res) => {
  const my = ++id;
  const on = (ev) => { const m = JSON.parse(ev.data); if (m.id === my) { ws.removeEventListener('message', on); res(m.result ?? m.error); } };
  ws.addEventListener('message', on);
  ws.send(JSON.stringify({ id: my, method, params }));
});
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type !== 'debug') logs.push(`${m.params.type}: ${m.params.args.map((a) => a.value ?? a.description).join(' ')}`);
  if (m.method === 'Runtime.exceptionThrown') logs.push(`EXC: ${m.params.exceptionDetails.exception?.description}`);
});
await new Promise((r) => ws.addEventListener('open', r));
await send('Runtime.enable');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (mode === 'eval') {
  const r = await send('Runtime.evaluate', { expression: arg, awaitPromise: true, returnByValue: true });
  console.log(JSON.stringify(r.result?.value ?? r.exceptionDetails?.exception?.description ?? r));
} else if (mode === 'input') {
  const mouse = (type, x, y) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
  for (const [op, ...a] of JSON.parse(arg)) {
    if (op === 'drag') {
      const [x1, y1, x2, y2] = a;
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x1, y: y1 });
      await mouse('mousePressed', x1, y1);
      for (let i = 1; i <= 12; i++) { await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x1 + ((x2 - x1) * i) / 12, y: y1 + ((y2 - y1) * i) / 12, button: 'left', buttons: 1 }); await sleep(16); }
      await mouse('mouseReleased', x2, y2);
    } else if (op === 'click') {
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a[0], y: a[1] });
      await mouse('mousePressed', a[0], a[1]);
      await mouse('mouseReleased', a[0], a[1]);
    } else if (op === 'move') await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a[0], y: a[1] });
    else if (op === 'wheel') await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: a[0], y: a[1], deltaX: 0, deltaY: a[2], modifiers: a[3] ? 2 : 0 });
    else if (op === 'key') for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: a[0], code: a[0], windowsVirtualKeyCode: a[1] ?? 0 });
    await sleep(250);
  }
} else throw new Error('mode must be eval or input');

const shot = flag('--shot');
if (shot) {
  await sleep(700);
  const c = flag('--clip');
  const clip = typeof c === 'string' ? (([x, y, width, height]) => ({ x, y, width, height, scale: 1 }))(c.split(',').map(Number)) : undefined;
  const r = await send('Page.captureScreenshot', { format: 'png', ...(clip ? { clip } : {}) });
  (await import('node:fs')).writeFileSync(shot, Buffer.from(r.data, 'base64'));
}
await sleep(300);
if (logs.length) console.error(logs.join('\n'));
ws.close();
