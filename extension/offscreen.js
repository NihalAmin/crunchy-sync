// Holds the peer-to-peer connections (service workers can't use WebRTC).
//
// Whoever manages to claim the room's id on the PeerJS service hosts the room; everyone else
// connects to them. When the host disappears, everyone races for the id again and the winner
// continues from the last state it saw.
const ID = (room) => `crunchy-sync-${room}`;
const CONNECT_TIMEOUT = 15_000, SILENCE = 15_000;
const NO_SERVICE = "Can't reach the connection service. Retrying…";
const NO_DIRECT = "Can't connect to the room yet. If this continues, one of your networks may block direct connections.";

const links = new Map(); // tabId -> Link

class Link {
  last = null; // last known room state, with `at`
  constructor(tabId, room) { this.tabId = tabId; this.room = room; this.claim(); }

  post(msg) { chrome.runtime.sendMessage({ target: 'background', type: 'room', tabId: this.tabId, ...msg }).catch(() => {}); }

  // A message from the room for our own tab.
  deliver = (m) => {
    this.heard = Date.now();
    if (!m || !Number.isInteger(m.members) || (m.state && !validState(m.state))) return;
    if (m.state) this.last = { ...m.state, at: Date.now() };
    this.post({ online: true, members: m.members, state: m.state ?? null });
  };

  send(msg) {
    if (this.hosted) this.hosted.receive(this.self, msg);
    else if (this.conn?.open) this.conn.send(msg);
  }

  newPeer(id) {
    this.stop();
    return this.peer = new Peer(id, PEER_OPTIONS);
  }

  claim() {
    const peer = this.newPeer(ID(this.room));
    peer.on('open', () => { if (this.peer === peer && !this.hosted) this.host(peer); });
    peer.on('error', (e) => {
      if (this.peer !== peer) return;
      if (e.type === 'unavailable-id') this.join();
      else if (!this.hosted) this.retry(NO_SERVICE);
      // Hosting: guests stay connected directly; 'disconnected' below restores the service.
    });
    peer.on('disconnected', () => {
      if (this.peer === peer && this.hosted) {
        setTimeout(() => { if (this.peer === peer && peer.disconnected && !peer.destroyed) peer.reconnect(); }, 3000);
      }
    });
  }

  host(peer) {
    const room = this.hosted = new Room(this.last);
    this.self = { send: this.deliver };
    room.add(this.self);
    peer.on('connection', (conn) => {
      const member = { conn, seen: Date.now(), send: (m) => { if (conn.open) conn.send(m); } };
      conn.on('open', () => { if (room.members.size < MAX_MEMBERS) room.add(member); else conn.close(); });
      conn.on('data', (m) => { member.seen = Date.now(); if (room.members.has(member)) room.receive(member, m); });
      conn.on('close', () => room.remove(member));
      conn.on('error', () => conn.close());
    });
  }

  join() {
    const peer = this.newPeer(ID(crypto.randomUUID()));
    const fail = (why) => { if (this.peer === peer) this.retry(why); };
    this.timer = setTimeout(() => fail(NO_DIRECT), CONNECT_TIMEOUT);
    peer.on('error', (e) => {
      if (!this.conn?.open) fail(['peer-unavailable', 'webrtc', 'negotiation-failed'].includes(e.type) ? NO_DIRECT : NO_SERVICE);
    });
    peer.on('open', () => {
      if (this.peer !== peer || this.conn) return;
      const conn = this.conn = peer.connect(ID(this.room), { serialization: 'json', reliable: true });
      conn.on('open', () => {
        clearTimeout(this.timer);
        this.heard = Date.now();
        if (this.last) conn.send({ type: 'restore', ...current(this.last) });
      });
      conn.on('data', this.deliver);
      conn.on('close', () => fail());
      conn.on('error', () => fail(NO_DIRECT));
    });
  }

  retry(problem) {
    this.stop();
    this.post({ online: false, problem });
    this.timer = setTimeout(() => this.claim(), 500 + Math.random() * 1500);
  }

  stop() {
    clearTimeout(this.timer);
    const { peer } = this;
    this.peer = this.conn = this.hosted = null;
    peer?.destroy();
  }

  heartbeat() {
    if (this.hosted) {
      for (const m of this.hosted.members) {
        if (m.conn && Date.now() - m.seen > SILENCE) { this.hosted.remove(m); m.conn.close(); }
      }
    } else if (this.conn?.open && Date.now() - this.heard > SILENCE) return this.retry();
    this.send({ type: 'sync' });
  }
}

setInterval(() => { for (const l of links.values()) l.heartbeat(); }, 5000);

// Say goodbye when the browser closes, so the others take over at once.
addEventListener('pagehide', () => { for (const l of links.values()) l.stop(); });

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.target !== 'offscreen') return;
  const link = links.get(msg.tabId);
  if (msg.type === 'open' && link?.room !== msg.room) {
    link?.stop();
    links.set(msg.tabId, new Link(msg.tabId, msg.room));
  }
  if (msg.type === 'close') { link?.stop(); links.delete(msg.tabId); }
  if (msg.type === 'send') link?.send(msg.msg);
});
