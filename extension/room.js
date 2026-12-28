// The shared state of a room. Runs in the browser of whoever is currently hosting it.
const MAX_MEMBERS = 50;

const validState = (m) =>
  !!m && /^[A-Z0-9]{5,20}$/.test(m.ep) && Number.isFinite(m.t) && m.t >= 0 && m.t < 1e5 &&
  typeof m.playing === 'boolean' && typeof m.id === 'string' && m.id.length <= 40;

// `t` is advanced to "now" before sending, so members never need synchronized clocks.
const current = (s) => s && {
  ep: s.ep, id: s.id, playing: s.playing, t: s.t + (s.playing ? (Date.now() - s.at) / 1000 : 0),
};

class Room {
  members = new Set(); // { send(msg) }
  constructor(state) { this.state = state; }
  snapshot() { return { members: this.members.size, state: current(this.state) }; }
  broadcast() { const m = this.snapshot(); for (const x of this.members) x.send(m); }
  add(member) { this.members.add(member); this.broadcast(); }
  remove(member) { if (this.members.delete(member)) this.broadcast(); }
  receive(member, m) {
    if (m?.type === 'sync') return member.send(this.snapshot());
    if (!validState(m)) return;
    // init: only fills an empty room, as a guess. restore: a returning member's last known state,
    // which beats a newcomer's guess if the newcomer got to host first.
    // set: only for the episode the room is on. nav: changes episode.
    const ok = m.type === 'init' ? !this.state
      : m.type === 'restore' ? !this.state || (this.state.guess && this.state.id !== m.id)
      : m.type === 'set' ? this.state?.ep === m.ep
      : m.type === 'nav';
    if (!ok) return;
    this.state = { ep: m.ep, t: m.t, playing: m.playing, id: m.id, at: Date.now(), guess: m.type === 'init' };
    this.broadcast();
  }
}
