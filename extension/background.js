// Connects tabs to rooms. The connections themselves live in offscreen.js.
const tabs = new Map(); // tabId -> { room, ep, members, online, problem }

const parse = (url) =>
  /^https:\/\/www\.crunchyroll\.com\/(?:([a-z]{2}(?:-[a-z0-9]{2,3})?)\/)?watch\/([A-Z0-9]+)/.exec(url || '');
const epOf = (url) => parse(url)?.[2] ?? null;
const tell = (tabId, msg) => chrome.tabs.sendMessage(tabId, msg).catch(() => {});
const save = () => chrome.storage.session.set({ tabs: [...tabs] });

let creating = null;
async function offscreen(msg) {
  if (!(await chrome.offscreen.hasDocument())) {
    creating ??= chrome.offscreen.createDocument({
      url: 'offscreen.html', reasons: ['WEB_RTC'], justification: 'Direct connection to friends in the room',
    }).finally(() => { creating = null; });
  }
  await creating;
  return chrome.runtime.sendMessage({ target: 'offscreen', ...msg }).catch(() => {});
}
const send = (tabId, msg) => tabs.has(tabId) && offscreen({ type: 'send', tabId, msg });

async function onRoom({ tabId, online, members, state, problem }) {
  const s = tabs.get(tabId);
  if (!s) return;
  Object.assign(s, { online, problem });
  if (!online) return save();
  s.members = members;
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab || tabs.get(tabId) !== s) return;
  const changed = state && state.ep !== s.ep;
  if (state) s.ep = state.ep;
  save();
  if (!state || epOf(tab.url) === state.ep) return tell(tabId, { type: 'state', state });
  // Follow only when the room's episode changes, so browsing elsewhere isn't interrupted.
  if (changed) {
    const locale = parse(tab.url)?.[1];
    chrome.tabs.update(tabId, { url: `https://www.crunchyroll.com/${locale ? locale + '/' : ''}watch/${state.ep}` });
  } else tell(tabId, { type: 'idle' });
}

function leave(tabId) {
  if (!tabs.delete(tabId)) return;
  save();
  offscreen({ type: 'close', tabId });
  tell(tabId, { type: 'idle' });
}

function join(tabId, room) {
  if (!/^[a-z0-9]{8,32}$/.test(room) || tabs.get(tabId)?.room === room) return;
  tabs.set(tabId, { room, ep: null, members: 0, online: false });
  save();
  offscreen({ type: 'open', tabId, room });
}

// The service worker is stopped and restarted by the browser; pick up where it left off.
const ready = chrome.storage.session.get('tabs').then(({ tabs: saved = [] }) => {
  for (const [id, s] of saved) {
    tabs.set(id, s);
    offscreen({ type: 'open', tabId: id, room: s.room }); // no-op if still connected
  }
});

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg.target === 'offscreen') return;
  ready.then(() => {
    if (msg.target === 'background') { onRoom(msg); return reply(); }
    const tabId = msg.tabId ?? sender.tab?.id;
    if (msg.type === 'join') join(tabId, msg.room);
    if (msg.type === 'leave') leave(tabId);
    if (msg.type === 'sync') send(tabId, { type: 'sync' });
    if (msg.type === 'set') send(tabId, msg);
    if (msg.type === 'init') {
      const ep = epOf(sender.tab.url);
      if (ep) send(tabId, { ...msg, ep });
    }
    const s = tabs.get(tabId);
    reply(s && {
      members: s.members, online: s.online, problem: s.problem,
      link: s.ep && `https://www.crunchyroll.com/watch/${s.ep}#party=${s.room}`,
    });
  });
  return true;
});

// Someone in the room opened another episode: take everyone there, paused at the start.
chrome.tabs.onUpdated.addListener(async (tabId, change) => {
  if (!change.url) return;
  await ready;
  const s = tabs.get(tabId), ep = epOf(change.url);
  if (!s?.ep || !ep || ep === s.ep) return;
  s.ep = ep;
  save();
  send(tabId, { type: 'nav', ep, t: 0, playing: false, id: crypto.randomUUID() });
});
chrome.tabs.onRemoved.addListener(async (tabId) => { await ready; leave(tabId); });
