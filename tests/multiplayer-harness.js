/* Teste multiplayer da Serpente Arena sem navegador:
   sobe N instâncias reais do jogo (o mesmo index.html) em contextos
   separados, ligadas por um PeerJS falso com latência e perda configuráveis.
   BroadcastChannel fica DESLIGADO de propósito: é o cenário de aparelhos
   diferentes, em que só o PeerJS conecta. O código do jogo não é alterado;
   o harness só expõe o estado interno para conferência (instrumentação
   aplicada na cópia em memória, nunca no arquivo publicado).
   Uso: node tests/multiplayer-harness.js */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
let code = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)][1][1];
const expose = `
      window.__game = { state, eliminateSnake, returnToLobby, initRoomNetwork,
        sendNet, startArenaMatch,
        get peer() { return peer; }, get peerConns() { return peerConns; } };
      requestAnimationFrame(frameLoop);`;
if (!code.includes('requestAnimationFrame(frameLoop);')) throw new Error('âncora não encontrada');
const anchorAt = code.lastIndexOf('requestAnimationFrame(frameLoop);');
code = code.slice(0, anchorAt) + expose + code.slice(anchorAt + 'requestAnimationFrame(frameLoop);'.length);

/* ---------------- relógio virtual + rede falsa ---------------- */
let now = 100000; // ms virtuais, compartilhado por todas as instâncias
const netQueue = []; // {at, fn}
let netLatencyMs = 0;
let fastDropRate = 0;
let dropSeed = 7;
function schedule(delayMs, fn) { netQueue.push({ at: now + delayMs, fn }); }
function flushNet() {
  netQueue.sort((a, b) => a.at - b.at);
  while (netQueue.length && netQueue[0].at <= now) netQueue.shift().fn();
}

const peerRegistry = new Map(); // peerId -> FakePeer
class FakeDataChannel {
  constructor(conn) { this.conn = conn; this.readyState = 'connecting'; this.bufferedAmount = 0; this.onmessage = null; this.onclose = null; }
  send(str) {
    if (fastDropRate > 0) {
      dropSeed = (dropSeed * 1103515245 + 12345) % 2147483648;
      if (dropSeed / 2147483648 < fastDropRate) return; // pacote perdido
    }
    const other = this.conn.pair && this.conn.pair._fast;
    if (!other) return;
    schedule(netLatencyMs, () => { if (other.onmessage) other.onmessage({ data: str }); });
  }
  close() { this.readyState = 'closed'; if (this.onclose) this.onclose(); }
}
class FakeConn {
  constructor(peerId) {
    this.peer = peerId; this.open = false; this.pair = null; this._fast = null;
    this.handlers = {};
    this.peerConnection = {
      createDataChannel: () => {
        const dc = new FakeDataChannel(this);
        dc.readyState = 'open';
        return dc;
      },
      getStats: async () => new Map(),
    };
    this.dataChannel = { bufferedAmount: 0 };
  }
  on(ev, fn) { this.handlers[ev] = fn; }
  emit(ev, arg) { if (this.handlers[ev]) this.handlers[ev](arg); }
  send(msg) {
    const copy = JSON.parse(JSON.stringify(msg));
    const other = this.pair;
    if (!other) return;
    schedule(netLatencyMs, () => other.emit('data', copy));
  }
  close() {
    this.open = false;
    if (this.pair && this.pair.open) { const p = this.pair; schedule(0, () => { p.open = false; p.emit('close'); }); }
    this.emit('close');
  }
}
class FakePeer {
  constructor(id) {
    this.handlers = {}; this.destroyed = false; this.conns = [];
    if (id && peerRegistry.has(id)) {
      this.id = id;
      schedule(0, () => this.emit('error', { type: 'unavailable-id' }));
      return;
    }
    this.id = id || ('guest-' + Math.random().toString(36).slice(2, 10));
    peerRegistry.set(this.id, this);
    schedule(0, () => { if (!this.destroyed) this.emit('open', this.id); });
  }
  on(ev, fn) { this.handlers[ev] = fn; }
  emit(ev, arg) { if (this.handlers[ev]) this.handlers[ev](arg); }
  connect(remoteId) {
    const remote = peerRegistry.get(remoteId);
    const mine = new FakeConn(remoteId);
    this.conns.push(mine);
    if (!remote || remote.destroyed) {
      schedule(0, () => this.emit('error', { type: 'peer-unavailable' }));
      return mine;
    }
    const theirs = new FakeConn(this.id);
    mine.pair = theirs; theirs.pair = mine;
    remote.conns.push(theirs);
    schedule(netLatencyMs, () => {
      remote.emit('connection', theirs);
      mine.open = true; theirs.open = true;
      mine.emit('open'); theirs.emit('open');
    });
    return mine;
  }
  destroy() {
    this.destroyed = true;
    if (peerRegistry.get(this.id) === this) peerRegistry.delete(this.id);
    for (const c of this.conns) if (c.open) c.close();
  }
}

/* ---------------- DOM falso por instância ---------------- */
function makeCtx() {
  return new Proxy({}, {
    get: (t, k) => (k in t ? t[k] : () => undefined),
    set: (t, k, v) => { t[k] = v; return true; },
  });
}
function makeEl(id) {
  const hidden0 = /^(modal|hud-overlay|respawn-banner|qr-panel|tab-panel-visual|tab-panel-room)/.test(id || '');
  const classes = new Set(hidden0 ? ['hidden'] : []);
  const el = {
    id, style: {}, dataset: {}, textContent: '', innerHTML: '', value: '',
    width: 92, height: 92, _listeners: {},
    classList: {
      add: c => classes.add(c), remove: c => classes.delete(c),
      toggle: (c, f) => { if (f === undefined) f = !classes.has(c); f ? classes.add(c) : classes.delete(c); },
      contains: c => classes.has(c),
    },
    addEventListener(ev, fn) { el._listeners[ev] = fn; },
    removeEventListener() {},
    getContext: () => makeCtx(),
    closest: () => null, querySelectorAll: () => [], appendChild() {}, removeChild() {},
    blur() {}, focus() {}, click() {}, select() {},
    setAttribute() {}, getAttribute: () => null,
  };
  return el;
}

let instanceSeq = 0;
function createPlayer(name, roomCode) {
  const els = {};
  const listeners = {};
  const store = {
    serpente_arena_profile_v1: JSON.stringify({ name, avatar: { type: 'emoji', value: '🐍' } }),
  };
  const timers = [];   // {at, fn, interval}
  const player = {
    name, els, store, active: true, rafCb: null,
    get game() { return sandbox.__game; },
    get state() { return sandbox.__game.state; },
  };
  let seed = 1000 + (++instanceSeq) * 7919;
  const sandbox = {
    console, JSON, Math: Object.create(Math),
    Date: class extends Date { static now() { return now; } constructor(...a) { super(...(a.length ? a : [now])); } },
    performance: { now: () => now },
    setTimeout: (fn, ms) => { timers.push({ at: now + (ms || 0), fn, interval: 0 }); return timers.length; },
    clearTimeout: () => {},
    setInterval: (fn, ms) => { timers.push({ at: now + ms, fn, interval: ms }); return timers.length; },
    clearInterval: () => {},
    requestAnimationFrame: cb => { player.rafCb = cb; },
    localStorage: { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); } },
    location: {
      protocol: 'https:', hostname: 'ederdandan.github.io',
      origin: 'https://ederdandan.github.io', pathname: '/snake/',
      search: roomCode ? `?sala=${roomCode}` : '', hash: '',
      href: 'https://ederdandan.github.io/snake/' + (roomCode ? `?sala=${roomCode}` : ''),
    },
    history: { replaceState() {}, state: null },
    navigator: { vibrate() {} },
    Peer: FakePeer,
    URL, URLSearchParams, TextDecoder, atob, btoa,
    innerWidth: 390, innerHeight: 844, devicePixelRatio: 2,
  };
  sandbox.Math.random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.document = {
    addEventListener: (ev, fn) => { listeners[ev] = fn; },
    getElementById: id => els[id] ??= makeEl(id),
    querySelectorAll: () => [],
    createElement: () => makeEl(''),
    documentElement: makeEl('html'),
    body: makeEl('body'),
    activeElement: null, visibilityState: 'visible', fullscreenEnabled: false,
  };
  sandbox.document.body.addEventListener = (ev, fn) => { listeners['body:' + ev] = fn; };
  sandbox.addEventListener = (ev, fn) => { listeners['win:' + ev] = fn; };
  player.sandbox = sandbox;
  player.listeners = listeners;
  player.timers = timers;
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: 'index.html' });
  listeners['DOMContentLoaded']();
  player.click = (id, dataset) => {
    const btn = makeEl(id); btn.dataset = dataset || {};
    listeners['body:click']({ target: { closest: () => btn } });
  };
  player.steer = angle => {
    const cv = els['arena-canvas'];
    if (cv && cv._listeners.mousemove) {
      cv._listeners.mousemove({ clientX: 195 + Math.cos(angle) * 100, clientY: 422 + Math.sin(angle) * 100 });
    }
  };
  return player;
}

/* Avança o relógio virtual rodando frames, timers e rede de todos. */
async function step(players, seconds, onFrame) {
  const frames = Math.round(seconds * 60);
  for (let f = 0; f < frames; f++) {
    now += 1000 / 60;
    flushNet();
    for (const p of players) {
      if (!p.active) continue;
      for (const t of p.timers) {
        if (t.at <= now) { t.fn(); if (t.interval) t.at = now + t.interval; else t.at = Infinity; }
      }
    }
    flushNet();
    if (onFrame) onFrame(f / 60);
    for (const p of players) {
      if (!p.active || !p.rafCb) continue;
      const cb = p.rafCb; p.rafCb = null; cb(now);
    }
    flushNet();
    await Promise.resolve();
  }
}

/* Cada humano persegue o orbe mais próximo (como um jogador faria). */
function steerToOrbs(players) {
  for (const p of players) {
    if (!p.active || p.state.phase !== 'playing') continue;
    const me = p.state.snakes[p.state.localSlot];
    if (!me || !me.alive) continue;
    let best = null, bd = Infinity;
    for (const o of p.state.orbs) {
      const d = Math.hypot(o.x - me.x, o.y - me.y);
      if (d < bd) { bd = d; best = o; }
    }
    if (best) p.steer(Math.atan2(best.y - me.y, best.x - me.x));
  }
}

const results = [];
function check(label, ok, detail) {
  results.push({ label, ok, detail });
  console.log(`${ok ? '  OK  ' : ' FALHA'} ${label}${detail ? ' — ' + detail : ''}`);
}
function snapshot(p) {
  const me = p.state.snakes[p.state.localSlot];
  return {
    phase: p.state.phase, slot: p.state.localSlot, isHost: p.state.isHost,
    hostConnected: p.state.hostConnected,
    score: me ? Math.round(me.score) : null, alive: me ? me.alive : null,
    x: me ? Math.round(me.x) : null, y: me ? Math.round(me.y) : null,
    snakes: p.state.snakes.length,
    humans: p.state.snakes.filter(s => !s.isBot).length,
    gameover: !p.els['modal-gameover'].classList.contains('hidden'),
    banner: !p.els['respawn-banner'].classList.contains('hidden'),
  };
}

async function createSession(guestCount, mode) {
  peerRegistry.clear(); netQueue.length = 0;
  const host = createPlayer('Anfitriao');
  await step([host], 0.2);
  const codeRoom = host.state.roomCode;
  host.click('btn-tab-room', { tabBtn: 'room' }); // prepara o PeerJS do anfitrião
  const players = [host];
  for (let i = 1; i <= guestCount; i++) {
    const g = createPlayer('Convidado' + i, codeRoom);
    players.push(g);
    await step(players, 0.5);
  }
  if (mode && mode !== 'endless') {
    host.state.mode = mode;
    host.state.totalCompetitors = mode === '2v2' ? 4 : 6;
  }
  return { host, players, codeRoom };
}

(async () => {
  /* ============ Cenário 1: 4 jogadores no Infinito, mortes individuais ============ */
  console.log('\n== 1) Anfitrião + 3 convidados, Infinito, 20s de jogo ==');
  netLatencyMs = 40; fastDropRate = 0;
  let { host, players } = await createSession(3);
  check('sala com 4 humanos', Object.keys(host.state.remotePeers).length === 3,
    `badge="${host.els['room-peers-badge'].textContent}"`);
  check('convidados conectados', players.slice(1).every(p => p.state.hostConnected),
    players.slice(1).map(p => p.els['room-peers-badge'].textContent).join(', '));
  host.click('btn-start-arena');
  await step(players, 20, () => steerToOrbs(players));
  for (const p of players) {
    const s = snapshot(p);
    check(`${p.name} jogando`, s.phase === 'playing' && !s.gameover,
      `slot=${s.slot} massa=${s.score} cobras=${s.snakes} humanos=${s.humans} pos=(${s.x},${s.y})`);
  }
  // Sincronia: posição do convidado 1 vista pelo anfitrião x vista por ele mesmo
  const g1 = players[1];
  const hostView = host.state.snakes[g1.state.localSlot];
  const selfView = g1.state.snakes[g1.state.localSlot];
  const div = Math.hypot(hostView.x - selfView.x, hostView.y - selfView.y);
  check('posição do convidado sincronizada (40ms de latência)', div < 120, `divergência=${div.toFixed(0)}px`);

  console.log('\n== 2) Anfitrião morre: ninguém mais é afetado ==');
  const before = players.slice(1).map(p => snapshot(p));
  host.state.snakes[0].score = 640;
  host.game.eliminateSnake(host.state.snakes[0], 'Teste');
  await step(players, 1);
  check('anfitrião vê renascimento, sem fim de jogo',
    snapshot(host).banner && !snapshot(host).gameover,
    `motivo="${host.els['respawn-reason'].textContent}"`);
  check('convidados seguem jogando durante a morte do anfitrião',
    players.slice(1).every(p => snapshot(p).phase === 'playing' && !snapshot(p).gameover));
  await step(players, 2.5, () => steerToOrbs(players));
  const hostAfter = snapshot(host);
  check('anfitrião renasceu com massa inicial', hostAfter.alive && hostAfter.score >= 100 && hostAfter.score < 300,
    `massa=${hostAfter.score}`);
  check('recorde do anfitrião salvo (640)', host.store.serpente_arena_endless_best_v4 === '640',
    `salvo=${host.store.serpente_arena_endless_best_v4}`);
  const after = players.slice(1).map(p => snapshot(p));
  check('massa dos convidados não foi resetada',
    after.every((s, i) => s.score >= before[i].score - 1),
    before.map(s => s.score).join('/') + ' -> ' + after.map(s => s.score).join('/'));

  console.log('\n== 3) Convidado morre: só ele renasce, recorde é dele ==');
  host.state.snakes[g1.state.localSlot].score = 520;
  host.game.eliminateSnake(host.state.snakes[g1.state.localSlot], 'Anfitriao');
  await step(players, 0.5);
  check('convidado vê a causa da morte', snapshot(g1).banner,
    `motivo="${g1.els['respawn-reason'].textContent}"`);
  check('recorde do convidado salvo no aparelho dele (520)',
    g1.store.serpente_arena_endless_best_v4 === '520', `salvo=${g1.store.serpente_arena_endless_best_v4}`);
  await step(players, 3, () => steerToOrbs(players));
  check('convidado renasceu e os outros seguiram',
    snapshot(g1).alive && players.every(p => snapshot(p).phase === 'playing' && !snapshot(p).gameover),
    `massa convidado=${snapshot(g1).score}`);

  console.log('\n== 4) Convidado sai por vontade própria ==');
  const g2 = players[2];
  g2.game.returnToLobby(true);
  await step(players, 1);
  check('anfitrião removeu o convidado na hora', !Object.values(host.state.remotePeers).some(r => r.slot === 2),
    `restantes=${Object.keys(host.state.remotePeers).length}`);
  check('cobra de quem saiu virou bot', host.state.snakes[2].isBot === true);
  check('quem ficou segue jogando', [host, players[1], players[3]].every(p => snapshot(p).phase === 'playing'));
  check('quem saiu está no lobby da própria sala', snapshot(g2).phase === 'lobby' && snapshot(g2).isHost);

  console.log('\n== 5) Novo jogador entra no meio da partida ==');
  const late = createPlayer('Atrasado', host.state.roomCode);
  players.push(late);
  await step(players, 2, () => steerToOrbs(players));
  const lateSnap = snapshot(late);
  const lateSnakeHost = host.state.snakes[late.state.localSlot];
  console.log(`  info: atrasado slot=${lateSnap.slot} fase=${lateSnap.phase} ` +
    `cobraNoAnfitriao isBot=${lateSnakeHost && lateSnakeHost.isBot} massa=${lateSnap.score}`);
  check('atrasado controla a própria cobra ao entrar',
    lateSnakeHost && lateSnakeHost.isBot === false,
    lateSnakeHost && lateSnakeHost.isBot ? 'ele assiste ao bot até a próxima rodada' : '');

  /* ============ Cenário 2: sala cheia ============ */
  console.log('\n== 6) Sala cheia: 6 jogadores + 1 tentando entrar ==');
  netLatencyMs = 10;
  ({ host, players } = await createSession(5));
  check('6 humanos na sala', Object.keys(host.state.remotePeers).length === 5,
    `badge="${host.els['room-peers-badge'].textContent}"`);
  const seventh = createPlayer('Setimo', host.state.roomCode);
  players.push(seventh);
  await step(players, 1.5);
  check('sétimo é recusado sem derrubar a sala',
    Object.keys(host.state.remotePeers).length === 5 && seventh.state.isHost,
    `sétimo virou anfitrião da própria sala=${seventh.state.isHost}`);

  /* ============ Cenário 3: convidado some (aba oculta) e volta ============ */
  console.log('\n== 7) Convidado some por 9s (aba oculta/sem rede) e volta ==');
  netLatencyMs = 20;
  ({ host, players } = await createSession(2));
  host.click('btn-start-arena');
  await step(players, 5, () => steerToOrbs(players));
  const ghost = players[1];
  ghost.active = false; // congela frames e timers dele, como aba oculta
  await step(players, 9, () => steerToOrbs(players));
  check('anfitrião transforma quem sumiu em bot',
    host.state.snakes[ghost.state.localSlot].isBot === true,
    `remotePeers=${Object.keys(host.state.remotePeers).length}`);
  ghost.active = true;
  const ghostPosBefore = { x: ghost.state.snakes[ghost.state.localSlot].x, y: ghost.state.snakes[ghost.state.localSlot].y };
  await step(players, 4, () => steerToOrbs(players));
  const ghostSnakeHost = host.state.snakes[ghost.state.localSlot];
  console.log(`  info: ao voltar, convidado acha que está conectado=${ghost.state.hostConnected}, ` +
    `cobra no anfitrião isBot=${ghostSnakeHost.isBot}, fase=${ghost.state.phase}`);
  check('convidado que volta reassume a cobra',
    ghostSnakeHost.isBot === false,
    ghostSnakeHost.isBot ? 'ele fica zumbi: conectado, mas quem joga é o bot' : '');

  /* ============ Cenário 4: anfitrião fecha o app ============ */
  console.log('\n== 8) Anfitrião fecha o app no meio do Infinito ==');
  ({ host, players } = await createSession(2));
  host.click('btn-start-arena');
  await step(players, 5, () => steerToOrbs(players));
  host.active = false;
  if (host.game.peer) host.game.peer.destroy();
  await step(players, 10, () => steerToOrbs(players));
  for (const p of players.slice(1)) {
    const s = snapshot(p);
    console.log(`  info: ${p.name} fase=${s.phase} isHost=${s.isHost} conectado=${s.hostConnected}`);
  }
  check('convidados continuam a partida sem o anfitrião (migração)',
    players.slice(1).every(p => snapshot(p).phase === 'playing'),
    players.slice(1).map(p => `${p.name}:${snapshot(p).phase}${snapshot(p).isHost ? '/anfitriao' : ''}`).join(' '));
  const newHost = players.slice(1).find(p => snapshot(p).isHost);
  check('um convidado assumiu como anfitrião', !!newHost, newHost ? newHost.name : 'ninguém');
  const scoresBefore = players.slice(1).map(p => snapshot(p).score);
  await step(players, 5, () => steerToOrbs(players));
  check('partida segue viva depois da migração',
    players.slice(1).every(p => snapshot(p).phase === 'playing' && !snapshot(p).gameover),
    'massas ' + scoresBefore.join('/') + ' -> ' + players.slice(1).map(p => snapshot(p).score).join('/'));
  const lateAfterMigration = createPlayer('PosMigracao', newHost.state.roomCode);
  players.push(lateAfterMigration);
  await step(players, 2, () => steerToOrbs(players));
  check('novo jogador entra pelo código depois da migração e já joga',
    lateAfterMigration.state.hostConnected && snapshot(lateAfterMigration).phase === 'playing' &&
    newHost.state.snakes[lateAfterMigration.state.localSlot] &&
    newHost.state.snakes[lateAfterMigration.state.localSlot].isBot === false,
    `slot=${lateAfterMigration.state.localSlot}`);

  /* ============ Cenário 5: latência alta + perda de pacotes ============ */
  console.log('\n== 9) Rede ruim: 180ms de latência + 25% de perda no canal rápido ==');
  netLatencyMs = 180; fastDropRate = 0.25;
  ({ host, players } = await createSession(3));
  host.click('btn-start-arena');
  await step(players, 20, () => steerToOrbs(players));
  let maxDiv = 0;
  for (const p of players.slice(1)) {
    const hv = host.state.snakes[p.state.localSlot];
    const sv = p.state.snakes[p.state.localSlot];
    maxDiv = Math.max(maxDiv, Math.hypot(hv.x - sv.x, hv.y - sv.y));
  }
  check('todos seguem jogando em rede ruim',
    players.every(p => snapshot(p).phase === 'playing' && !snapshot(p).gameover));
  console.log(`  info: maior divergência anfitrião x convidado = ${maxDiv.toFixed(0)}px`);
  netLatencyMs = 0; fastDropRate = 0;

  /* ============ Cenário 6: convidado trapaceando (teleporte) ============ */
  console.log('\n== 10) Convidado adulterado tenta teleportar ==');
  netLatencyMs = 10;
  ({ host, players } = await createSession(1));
  host.click('btn-start-arena');
  await step(players, 3, () => steerToOrbs(players));
  const cheater = players[1];
  const slot = cheater.state.localSlot;
  const posBefore = { x: host.state.snakes[slot].x, y: host.state.snakes[slot].y };
  for (let i = 0; i < 10; i++) {
    cheater.game.sendNet({ type: 'I', x: posBefore.x + 5000, y: posBefore.y, a: 0, ta: 0, b: 0, e: host.state.snakes[slot].epoch || 0, r: 10 });
    await step(players, 0.1, () => steerToOrbs(players));
  }
  const moved = Math.hypot(host.state.snakes[slot].x - posBefore.x, host.state.snakes[slot].y - posBefore.y);
  console.log(`  info: cobra do convidado andou ${moved.toFixed(0)}px em 1s (velocidade normal ≈215px/s, turbo ≈344px/s)`);
  check('anfitrião rejeita posição impossível do convidado', moved < 600,
    moved >= 600 ? 'posição do convidado é aceita sem validar velocidade' : '');

  /* ============ Cenário 7: 2v2 online, cor do time ============ */
  console.log('\n== 11) 2v2 online: cores dos times ==');
  ({ host, players } = await createSession(1, '2v2'));
  players[1].state.selectedColor = '#facc15';
  host.click('btn-start-arena');
  await step(players, 2);
  for (const s of host.state.snakes) {
    console.log(`  info: slot=${s.id} ${s.name} time=${s.team} cor=${s.color} bot=${s.isBot}`);
  }
  const teamColors = {};
  let consistent = true;
  for (const s of host.state.snakes) {
    if (teamColors[s.team] && teamColors[s.team] !== s.color) consistent = false;
    teamColors[s.team] = s.color;
  }
  check('cada time tem uma cor só', consistent,
    consistent ? '' : 'humano mantém a cor escolhida e mistura com a do time');

  console.log('\n== 12) Anfitrião sai por vontade própria no meio do Infinito ==');
  netLatencyMs = 30;
  ({ host, players } = await createSession(3));
  host.click('btn-start-arena');
  await step(players, 6, () => steerToOrbs(players));
  host.game.returnToLobby(true);
  await step(players, 3, () => steerToOrbs(players));
  check('anfitrião saiu para o lobby dele', snapshot(host).phase === 'lobby');
  check('quem ficou continua jogando (migração voluntária)',
    players.slice(1).every(p => snapshot(p).phase === 'playing' && !snapshot(p).gameover),
    players.slice(1).map(p => `${p.name}:${snapshot(p).phase}${snapshot(p).isHost ? '/anfitriao' : ''}`).join(' '));
  check('exatamente um novo anfitrião',
    players.slice(1).filter(p => snapshot(p).isHost).length === 1);
  await step(players, 5, () => steerToOrbs(players));
  check('partida segue viva após saída voluntária',
    players.slice(1).every(p => snapshot(p).phase === 'playing'));

  console.log('\n== 13) Modo Clássico Nokia (solo) ==');
  peerRegistry.clear(); netQueue.length = 0; netLatencyMs = 0;
  const classicPlayer = createPlayer('Classico');
  await step([classicPlayer], 0.2);
  classicPlayer.state.mode = 'classic';
  classicPlayer.state.classicWallMode = 'die';
  classicPlayer.game.startArenaMatch();
  await step([classicPlayer], 1);
  check('clássico iniciou jogando', classicPlayer.state.phase === 'playing' && !!classicPlayer.state.classic,
    `cobra=${classicPlayer.state.classic.snake.length} maçãs=${classicPlayer.state.classic.apples}`);
  // força comer: coloca a maçã na frente da cabeça
  const c1 = classicPlayer.state.classic;
  c1.food = { x: c1.snake[0].x + c1.dir.x, y: c1.snake[0].y + c1.dir.y };
  await step([classicPlayer], 0.5);
  check('comeu a maçã e cresceu', c1.apples === 1 && c1.snake.length === 4,
    `maçãs=${c1.apples} tamanho=${c1.snake.length}`);
  // parede mata
  c1.snake = [{ x: 18, y: 9 }, { x: 17, y: 9 }, { x: 16, y: 9 }];
  c1.dir = { x: 1, y: 0 }; c1.queue = []; c1.food = { x: 0, y: 0 };
  await step([classicPlayer], 0.5);
  check('parede mata encerra com recorde salvo',
    classicPlayer.state.phase === 'gameover' && classicPlayer.state.classicBest === 1,
    `fase=${classicPlayer.state.phase} recorde=${classicPlayer.state.classicBest}`);
  // atravessa a parede
  classicPlayer.state.classicWallMode = 'wrap';
  classicPlayer.game.startArenaMatch();
  const c2 = classicPlayer.state.classic;
  c2.snake = [{ x: 18, y: 9 }, { x: 17, y: 9 }, { x: 16, y: 9 }];
  c2.dir = { x: 1, y: 0 }; c2.queue = []; c2.food = { x: 5, y: 5 };
  await step([classicPlayer], 0.5);
  check('atravessa a parede e continua', classicPlayer.state.phase === 'playing' && c2.snake[0].x < 18,
    `cabeça x=${c2.snake[0].x}`);

  const fails = results.filter(r => !r.ok);
  console.log(`\nResumo: ${results.length - fails.length}/${results.length} verificações OK; ` +
    `${fails.length} problema(s) encontrado(s).`);
  process.exit(0);
})().catch(err => { console.error('ERRO NO HARNESS:', err); process.exit(1); });
