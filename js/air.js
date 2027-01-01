/* Sala para transmitir desde la página propia, sin cuentas. Usa dos servidores MQTT públicos a la
 * vez (si uno se cae, sigue el otro). Todo va cifrado con una clave que sólo viaja en el link. */
const SERVERS = ['wss://broker.emqx.io:8084/mqtt', 'wss://broker.hivemq.com:8884/mqtt'];
const BEAT = 4000;     // cada cuánto aviso que sigo acá
const GONE = 25000;    // sin avisos por este tiempo, se fue
const KEEP = 30;       // segundos de keepalive MQTT
const utf = new TextEncoder(), text = new TextDecoder();

export const newCode = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(18)))).replace(/\+/g, '-').replace(/\//g, '_');
export const isCode = (s) => /^[\w-]{24}$/.test(s || '');

const field = (s) => { const b = utf.encode(s); return [b.length >> 8, b.length & 255, ...b]; };
/** Arma un paquete MQTT: tipo, largo variable y cuerpo. */
export function packet(type, ...parts) {
  let n = parts.reduce((a, p) => a + p.length, 0);
  const head = [type];
  do { head.push((n & 127) | (n > 127 ? 128 : 0)); n >>= 7; } while (n);
  const out = new Uint8Array(head.length + parts.reduce((a, p) => a + p.length, 0));
  out.set(head);
  let k = head.length;
  for (const p of parts) { out.set(p, k); k += p.length; }
  return out;
}
/** Separa paquetes MQTT aunque lleguen partidos o pegados. */
export function unpacker(onPacket) {
  let held = new Uint8Array(0);
  return (chunk) => {
    const all = new Uint8Array(held.length + chunk.length);
    all.set(held); all.set(chunk, held.length);
    let k = 0;
    for (;;) {
      let n = 0, p = k + 1, shift = 0, more = true;
      while (more && p < all.length && shift < 28) { n |= (all[p] & 127) << shift; shift += 7; more = all[p++] > 127; }
      if (more || p + n > all.length) break;
      onPacket(all[k], all.subarray(p, p + n));
      k = p + n;
    }
    held = all.slice(k);
  };
}

/** Una conexión que se rehace sola. */
function line(url, topic, onData, onState) {
  let ws, up = false, closed = false, wait = 1000, retry, ping, alive = 0;
  const lost = () => {
    clearInterval(ping);
    if (up) { up = false; onState(); }
    if (closed) return;
    clearTimeout(retry);
    retry = setTimeout(dial, wait);
    wait = Math.min(wait * 2, 15000);
  };
  function dial() {
    let mine;
    try { mine = ws = new WebSocket(url, 'mqtt'); } catch { return lost(); }
    ws.binaryType = 'arraybuffer';
    const drop = () => { if (ws === mine) { ws = null; mine.close(); lost(); } };
    const slow = setTimeout(() => { if (!up) drop(); }, 10000);
    ws.onopen = () => mine.send(packet(0x10, field('MQTT'), [4, 2, 0, KEEP], field(`f${newCode().replace(/\W/g, '').slice(0, 20)}`)));
    const read = unpacker((type, body) => {
      alive = Date.now();
      if (type >> 4 === 2) {
        if (body[1]) return drop();
        mine.send(packet(0x82, [0, 1], field(topic), [0]));
      } else if (type >> 4 === 9) {
        if (body[2] === 0x80) return drop();
        up = true; wait = 1000; clearTimeout(slow);
        ping = setInterval(() => (Date.now() - alive > KEEP * 1500 ? drop() : mine.send(packet(0xc0))), (KEEP * 1000) / 2);
        onState();
      } else if (type >> 4 === 3) onData(body.slice(2 + (body[0] << 8 | body[1])));
    });
    ws.onmessage = (e) => { if (ws === mine) read(new Uint8Array(e.data)); };
    ws.onclose = ws.onerror = () => { clearTimeout(slow); drop(); };
  }
  dial();
  return {
    up: () => up,
    // Si la subida no da abasto, mejor perder un pedacito que acumular atraso.
    send: (bytes) => { if (up && ws.bufferedAmount < 65536) ws.send(packet(0x30, field(topic), bytes)); },
    close: () => { closed = true; clearTimeout(retry); ws?.close(); },
  };
}

/** Misma forma que la sala de un artifact: emit, on, presence, peers, onPeers. */
export async function airRoom(code, servers = SERVERS) {
  const hash = async (s) => new Uint8Array(await crypto.subtle.digest('SHA-256', utf.encode(s)));
  const topic = `falsete/${[...(await hash(`sala ${code}`))].slice(0, 16).map((b) => b.toString(16).padStart(2, '0')).join('')}`;
  const key = await crypto.subtle.importKey('raw', await hash(`clave ${code}`), 'AES-GCM', false, ['encrypt', 'decrypt']);
  const me = newCode(), peers = new Map(), seen = new Set(), subs = {};
  let lines = null, mine = {}, n = 0, onPeers = () => {}, inbox = Promise.resolve(), outbox = Promise.resolve();

  const send = (msg) => (outbox = outbox.then(async () => {
    if (!lines) return;
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const body = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, utf.encode(JSON.stringify({ f: me, n: n++, ...msg })));
    const bytes = new Uint8Array(12 + body.byteLength);
    bytes.set(iv); bytes.set(new Uint8Array(body), 12);
    for (const l of lines) l.send(bytes);
  }).catch(() => {}));
  const take = (bytes) => { inbox = inbox.then(async () => {
    const m = JSON.parse(text.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12) }, key, bytes.slice(12))));
    if (m.f === me || seen.has(`${m.f} ${m.n}`)) return; // llega una copia por cada servidor
    seen.add(`${m.f} ${m.n}`);
    if (seen.size > 400) seen.delete(seen.values().next().value);
    if (m.t) return subs[m.t]?.({ data: m.d });
    const was = peers.get(m.f);
    if (m.bye) peers.delete(m.f); else peers.set(m.f, { kind: 'viewer', presence: m.p || {}, at: Date.now() });
    if (!was && !m.bye) say(); // que quien llega sepa enseguida que estoy
    if (JSON.stringify(was?.presence) !== JSON.stringify(peers.get(m.f)?.presence)) onPeers();
  }).catch(() => {}); };
  const say = () => send({ p: mine });

  const beat = () => {
    let left = false;
    for (const [id, p] of peers) if (Date.now() - p.at > GONE) { peers.delete(id); left = true; }
    if (left) onPeers();
    say();
  };
  let timer;
  const room = {
    online: () => !!lines?.some((l) => l.up()),
    connect() {
      if (lines) return;
      lines = servers.map((url) => line(url, topic, take, () => { say(); onPeers(); }));
      timer = setInterval(beat, BEAT);
    },
    close() { clearInterval(timer); lines?.forEach((l) => l.close()); lines = null; },
    emit: async (t, d) => { send({ t, d }); },
    on: (t, fn) => { subs[t] = fn; },
    presence: async (patch) => { mine = { ...mine, ...patch }; say(); },
    peers: () => [...peers.values()],
    onPeers: (fn) => { onPeers = fn; },
  };
  addEventListener('pagehide', () => send({ bye: 1 }));
  addEventListener('pageshow', () => say());
  return room;
}
