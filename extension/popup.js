const $ = (id) => document.getElementById(id);
let tabId, onEpisode;

const ask = (type, extra) => chrome.runtime.sendMessage({ type, tabId, ...extra });

async function render() {
  const s = await ask('status');
  $('main').hidden = !s && !onEpisode;
  $('leave').hidden = !s;
  if (!s) {
    $('status').textContent = onEpisode ? 'Start a room for this episode.' : 'Open a Crunchyroll episode first.';
    $('main').textContent = 'Create room';
    $('main').disabled = false;
    $('main').onclick = async () => {
      const room = [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, '0')).join('');
      await ask('join', { room });
      render();
    };
    return;
  }
  $('status').textContent = !s.online ? s.problem || 'Connecting…'
    : !s.link ? 'Waiting for the video to load…'
    : `In a room: ${s.members} ${s.members === 1 ? 'person' : 'people'} connected.`;
  if ($('main').textContent !== 'Copied') $('main').textContent = 'Copy invite link';
  $('main').disabled = !s.link;
  $('main').onclick = async () => {
    await navigator.clipboard.writeText(s.link);
    $('main').textContent = 'Copied';
    setTimeout(() => { $('main').textContent = 'Copy invite link'; }, 1500);
  };
}

$('leave').onclick = async () => { await ask('leave'); render(); };

chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
  tabId = tab.id;
  onEpisode = /^https:\/\/www\.crunchyroll\.com\/(?:[^/]+\/)?watch\//.test(tab.url || '');
  render();
  setInterval(render, 1000);
});
