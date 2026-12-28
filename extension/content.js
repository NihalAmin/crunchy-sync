// Runs in every Crunchyroll frame; whichever frame holds the player does the syncing.
const NUDGE_FROM = 0.3;   // s of drift before gently changing speed
const NUDGE_UNTIL = 0.1;  // s of drift at which speed returns to normal
const SEEK_FROM = 3;      // s of drift before jumping
const SEEK_COOLDOWN = 10_000; // ms between drift jumps, so slow connections don't rebuffer forever
const SETTLE = 3000;      // ms after load in which player events (autoplay, resume) aren't the user's

let joined = false;
let state = null;     // room state: { ep, t, playing, id }
let base = 0;         // performance.now() when state.t was true
let pending = null;   // our last unacknowledged change
let video = null;
let readyAt = 0;
let nudging = false;
let ownSeek = null;
let lastDriftSeek = -Infinity;

const now = () => performance.now();
const send = (msg) => {
  try { return chrome.runtime.sendMessage(msg).catch(() => {}); } catch {} // extension was reloaded
};
const expected = () => state.t + (state.playing ? (now() - base) / 1000 : 0);
// ponytail: short clips are assumed to be ads/previews; use player ad markers if that misfires.
const usable = () => video?.isConnected && video.readyState >= 1 && video.duration > 60;
const live = () => joined && state && usable() && now() - readyAt > SETTLE;

function publish() {
  const s = { ep: state.ep, t: video.currentTime, playing: !video.paused, id: crypto.randomUUID() };
  state = s;
  base = now();
  pending = { id: s.id, until: now() + 2000 };
  send({ type: 'set', ...s });
}

function onPlayPause() {
  if (!live() || video.paused === !state.playing) return;
  if (video.duration - video.currentTime < 1) return; // reached the end, nobody pressed pause
  publish();
}
function onSeeking() {
  if (ownSeek !== null && Math.abs(video.currentTime - ownSeek) < 0.5) return;
  if (live() && Math.abs(video.currentTime - expected()) > 1) publish();
}
const onSeeked = () => { ownSeek = null; };
const onLoad = () => { readyAt = now(); };
const events = { play: onPlayPause, pause: onPlayPause, seeking: onSeeking, seeked: onSeeked, emptied: onLoad, loadedmetadata: onLoad };

function hook(v) {
  if (v === video) return;
  if (video) for (const [e, f] of Object.entries(events)) video.removeEventListener(e, f);
  video = v;
  readyAt = now();
  if (v) for (const [e, f] of Object.entries(events)) v.addEventListener(e, f);
}

const area = (v) => v.clientWidth * v.clientHeight;
const findVideo = () => [...document.querySelectorAll('video')].sort((a, b) => area(b) - area(a))[0] ?? null;

function seek(t) { ownSeek = t; video.currentTime = t; }
function setNudge(rate) {
  if (rate !== 1 || nudging) video.playbackRate = rate;
  nudging = rate !== 1;
}

// Make the player match the room. `hard` = the room just changed, so jump rather than nudge.
function apply(hard) {
  if (!state || !usable()) return;
  const target = expected();
  if (target > video.duration - 1) return setNudge(1);
  const drift = video.currentTime - target, off = Math.abs(drift);

  if (!state.playing) {
    setNudge(1);
    if (!video.paused) video.pause();
    if (off > 0.3 && !video.seeking) seek(target);
    return showPrompt(false);
  }
  if (video.paused) {
    if (off > 0.3) seek(target);
    video.play().then(() => showPrompt(false), (e) => { if (e.name === 'NotAllowedError') showPrompt(true); });
    return;
  }
  showPrompt(false);
  if (hard) { setNudge(1); if (off > 0.5) seek(target); return; }
  if (video.seeking || video.readyState < 3) return; // buffering: catch up afterwards
  if (off > SEEK_FROM && now() - lastDriftSeek > SEEK_COOLDOWN) {
    lastDriftSeek = now();
    setNudge(1);
    seek(target);
  } else if (off > (nudging ? NUDGE_UNTIL : NUDGE_FROM)) setNudge(drift > 0 ? 0.9 : 1.1);
  else setNudge(1);
}

// Browsers block autoplay until the page is clicked; ask for that click.
let prompt = null;
function showPrompt(on) {
  if (!on) { prompt?.remove(); prompt = null; return; }
  if (prompt) return;
  prompt = document.createElement('button');
  prompt.textContent = 'Click to join the watch party';
  prompt.style.cssText = 'position:fixed;top:24px;left:50%;transform:translateX(-50%);z-index:2147483647;' +
    'padding:14px 24px;font:600 16px system-ui;color:#000;background:#ff8a3d;border:0;border-radius:8px;cursor:pointer';
  prompt.onclick = () => apply(true);
  (document.fullscreenElement ?? document.body).append(prompt);
}

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === 'idle') {
    joined = false; state = null; pending = null;
    if (video) setNudge(1);
    showPrompt(false);
    hook(null);
  }
  if (msg.type === 'state') {
    joined = true;
    // Ignore older room states until the server confirms our own latest change.
    if (pending && msg.state && msg.state.id !== pending.id && now() < pending.until) return;
    pending = null;
    const old = state;
    state = msg.state;
    base = now();
    if (state && old && old.ep !== state.ep) readyAt = now();
    hook(findVideo());
    if (state && old?.id !== state.id) apply(true);
  }
});

function tick() {
  if (window === top) {
    const room = /^#party=([a-z0-9]{8,32})$/.exec(location.hash)?.[1];
    if (room) {
      history.replaceState(history.state, '', location.pathname + location.search);
      send({ type: 'join', room });
    }
  }
  if (!joined) return;
  hook(findVideo());
  if (!usable()) return;
  if (state) return apply(false);
  // Empty room: start it from wherever this player is. Repeats until the server answers.
  readyAt = -Infinity;
  send({ type: 'init', t: video.currentTime, playing: !video.paused, id: crypto.randomUUID() });
}
tick();
setInterval(tick, 1000);
send({ type: 'sync' });
setInterval(() => joined && send({ type: 'sync' }), 25_000); // also wakes a killed service worker
