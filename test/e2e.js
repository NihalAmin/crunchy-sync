// Loads the real extension in two separate browsers against a stand-in Crunchyroll page.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cpSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PeerServer } from 'peer';
import { chromium } from 'playwright';

// Usage: node test/e2e.js [sync|autoplay|handover]  (no argument: all, in parallel)
// PUBLIC=1 uses the real public PeerJS service instead of a local one.
const scenario = process.argv[2];
if (!scenario) {
  const codes = await Promise.all(['sync', 'autoplay', 'handover'].map((s) => new Promise((r) =>
    spawn(process.execPath, ['test/e2e.js', s], { stdio: 'inherit' }).on('exit', r))));
  process.exit(codes.some((c) => c !== 0) ? 1 : 0);
}
const PORT = { sync: 18787, autoplay: 18788, handover: 18789 }[scenario], EP1 = 'GTESTEP01', EP2 = 'GTESTEP02';
const url = (ep) => `https://www.crunchyroll.com/watch/${ep}`;
const tmp = mkdtempSync(join(tmpdir(), 'crunchy-sync-'));
const ext = join(tmp, 'extension');
cpSync('extension', ext, { recursive: true });
writeFileSync(join(ext, 'config.js'), process.env.PUBLIC ? 'const PEER_OPTIONS = {};'
  : `const PEER_OPTIONS = { host: 'localhost', port: ${PORT}, secure: false };`);

// 10 minutes of silent audio in a <video>: seeks and plays like the real thing.
const page = `<!doctype html><body><video controls style="width:640px;height:360px"></video><script>
const n=8000*600,b=new DataView(new ArrayBuffer(44+n)),s=(o,t)=>[...t].forEach((c,i)=>b.setUint8(o+i,c.charCodeAt()));
s(0,'RIFF');b.setUint32(4,36+n,true);s(8,'WAVEfmt ');b.setUint32(16,16,true);b.setUint16(20,1,true);b.setUint16(22,1,true);
b.setUint32(24,8000,true);b.setUint32(28,8000,true);b.setUint16(32,1,true);b.setUint16(34,8,true);s(36,'data');b.setUint32(40,n,true);
new Uint8Array(b.buffer,44).fill(128);
document.querySelector('video').src=URL.createObjectURL(new Blob([b],{type:'audio/wav'}));</script>`;

const startService = () => new Promise((r) => { PeerServer({ port: PORT, host: 'localhost' }, r); });
if (!process.env.PUBLIC) await startService();
const browsers = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function open(name, args = []) {
  const ctx = await chromium.launchPersistentContext(join(tmp, name), {
    channel: 'chromium', headless: true,
    args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, ...args],
  });
  browsers.push(ctx);
  await ctx.route('https://www.crunchyroll.com/**', (r) => r.fulfill({ contentType: 'text/html', body: page }));
  return { ctx, page: ctx.pages()[0], sw: ctx.serviceWorkers()[0] ?? await ctx.waitForEvent('serviceworker') };
}
const get = (p) => p.evaluate(() => { const v = document.querySelector('video'); return { t: v.currentTime, paused: v.paused, rate: v.playbackRate }; });
const act = (p, fn, arg) => p.evaluate(`(${fn})(document.querySelector('video'), ${JSON.stringify(arg)})`);
async function until(what, fn, ms = 12_000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try { last = await fn(); if (last === true) return console.log(`ok   [${scenario}]`, what); } catch (e) { last = e.message; }
    await sleep(100);
  }
  assert.fail(`${what}: ${JSON.stringify(last)}`);
}
const synced = (paused, near) => async () => {
  const [a, b] = await Promise.all([get(A.page), get(B.page)]);
  const good = a.paused === paused && b.paused === paused && Math.abs(a.t - b.t) < 0.5 && (near === undefined || (a.t > near - 4 && a.t < near + 60));
  return good || { a, b };
};

let A, B;
async function sync() {
  const free = ['--autoplay-policy=no-user-gesture-required'];
  A = await open('a', free);
  B = await open('b', free);

  await A.page.goto(url(EP1));
  await act(A.page, (v) => { v.currentTime = 100; return v.play(); });

  // Create the room through the real popup, pointed at A's tab.
  const id = new URL(A.sw.url()).host;
  const popup = await A.ctx.newPage();
  await popup.addInitScript(() => {
    const q = chrome.tabs.query.bind(chrome.tabs);
    chrome.tabs.query = async () => (await q({})).filter((t) => t.url?.includes('crunchyroll'));
  });
  await popup.goto(`chrome-extension://${id}/popup.html`);
  await popup.getByRole('button', { name: 'Create room' }).click();
  await popup.getByRole('button', { name: 'Copy invite link' }).click({ timeout: 10_000 });
  const link = await popup.evaluate(async () => (await chrome.runtime.sendMessage({ type: 'status', tabId: (await chrome.tabs.query({}))[0].id })).link);
  assert.match(link, new RegExp(`/watch/${EP1}#party=[a-f0-9]{16}$`));

  await B.page.goto(link);
  await until('friend joins mid-episode at the same spot', synced(false, 102));
  await until('popup shows 2 people', async () => (await popup.locator('#status').textContent()).includes('2 people') || 'no');
  await sleep(3500); // settle

  await act(B.page, (v) => v.pause());
  await until('pause by friend reaches host', synced(true));
  await act(A.page, (v) => v.play());
  await until('play by host reaches friend', synced(false));
  await act(B.page, (v) => { v.currentTime = 300; });
  await until('seek while playing', synced(false, 300));
  await act(A.page, (v) => v.pause());
  await until('pause again', synced(true));
  await act(A.page, (v) => { v.currentTime = 50; });
  await until('seek while paused', synced(true, 50));
  await act(A.page, (v) => { v.play(); setTimeout(() => v.pause(), 30); setTimeout(() => v.play(), 60); });
  await sleep(1000);
  await until('rapid toggling converges', synced(false));

  // Lag B by slowing its player: must recover by speed nudge without moving A.
  await act(B.page, (v) => { v.playbackRate = 0.2; });
  await sleep(900);
  await until('small drift nudges speed', async () => (await get(B.page)).rate === 1.1 || get(B.page));
  await until('drift is corrected and speed returns to normal', async () => {
    const [a, b] = await Promise.all([get(A.page), get(B.page)]);
    return (b.rate === 1 && Math.abs(a.t - b.t) < 0.3) || { a, b };
  }, 20_000);

  await A.page.goto(url(EP2));
  await until('friend follows to next episode', async () => B.page.url() === url(EP2) || B.page.url());
  await until('next episode waits at the start', synced(true, 0));
  await sleep(4000);
  await act(B.page, (v) => v.play());
  await until('next episode starts for both', synced(false, 0));

  await popup.getByRole('button', { name: 'Leave room' }).click();
  await sleep(300);
  await act(A.page, (v) => v.pause());
  await sleep(1500);
  assert.equal((await get(B.page)).paused, false);
  console.log('ok   leaving stops syncing');
}

// Opening an invite link for an empty room starts it.
async function hostByLink(name, room) {
  const h = await open(name, ['--autoplay-policy=no-user-gesture-required']);
  await h.page.goto(url(EP1));
  await act(h.page, (v) => { v.currentTime = 100; return v.play(); });
  await h.page.evaluate((r) => { location.hash = `party=${r}`; }, room);
  await sleep(4000);
  return h;
}

// Default browser rules: playback is blocked until the page is clicked.
async function autoplay() {
  const room = 'abcdef' + Date.now();
  A = await hostByLink('a', room);
  const C = await open('c');
  // Playwright's evaluate/locators count as a user gesture and would unlock autoplay,
  // so the page reports by console and the click is a raw mouse event.
  await C.page.addInitScript(() => {
    new MutationObserver(() => { if (document.body?.innerText.includes('Click to join')) console.log('prompt'); })
      .observe(document, { childList: true, subtree: true });
    document.addEventListener('playing', () => console.log('playing'), true);
  });
  const log = [];
  C.page.on('console', (m) => log.push(m.text()));
  await C.page.goto(`${url(EP1)}#party=${room}`);
  await until('blocked autoplay shows the prompt', async () => log.includes('prompt') || log);
  await sleep(1500);
  assert(!log.includes('playing'), 'must stay blocked until the click');
  await C.page.mouse.click(640, 45);
  B = C;
  await until('clicking the prompt joins at the right spot', synced(false, 110));
}

// The host's browser closes: a friend's takes over and the room carries on.
async function handover() {
  const room = 'fedcba' + Date.now();
  const host = await hostByLink('a', room);
  const free = ['--autoplay-policy=no-user-gesture-required'];
  A = await open('b', free);
  await A.page.goto(`${url(EP1)}#party=${room}`);
  await until('guest joined', async () => !(await get(A.page)).paused || 'paused');
  await act(host.page, (v) => { v.currentTime = 400; });
  await until('guest is in sync with host', async () => (await get(A.page)).t > 399 || get(A.page));
  await host.ctx.close();
  await sleep(1000);
  B = await open('c', free);
  await B.page.goto(`${url(EP1)}#party=${room}`);
  await until('new friend joins after the host left', synced(false, 408), 40_000);
  await sleep(3500);
  await act(B.page, (v) => v.pause());
  await until('controls still work after handover', synced(true));
}

try {
  await { sync, autoplay, handover }[scenario]();
  console.log(`${scenario}: all passed`);
} finally {
  await Promise.all(browsers.map((b) => b.close()));
}
process.exit(0);
