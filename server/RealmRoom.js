/* =============================================================================
 *  RealmRoom — salle Colyseus du « changement de plan » multi-utilisateurs
 *
 *  Le serveur fait autorité sur :
 *   - le plan de chaque joueur (0 matériel, 1 spectral), avec un délai minimal
 *     entre deux bascules (la transition côté client dure 2,6 s et est verrouillée) ;
 *   - la sélection : un objet propre à un plan ne peut être sélectionné que par
 *     un joueur qui se trouve dans ce plan. Changer de plan annule une sélection
 *     devenue impossible.
 *
 *  Les poses (tête, mains, rayons) sont envoyées par chaque client ~20 fois/s ;
 *  le serveur les recopie dans l'état, et Colyseus n'envoie aux autres que ce
 *  qui a changé (deltas binaires, toutes les 50 ms).
 *
 *  Identifiant d'objet : « o<numéro>:<plan> » avec plan = n (les deux plans),
 *  m (matériel seulement) ou s (spectral seulement). Le décor est généré de
 *  façon déterministe côté client, donc tous les clients ont les mêmes numéros.
 * ============================================================================= */
import { Room } from 'colyseus';
import { schema, t, MapSchema } from '@colyseus/schema';
import { appendFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

/* ---------------------------------------------------------------------------
 *  État partagé
 * ------------------------------------------------------------------------- */
// Une main : position de départ du rayon, direction, longueur (jusqu'à l'objet visé)
export const Hand = schema({
  on: t.boolean().default(false),
  x: t.float32().default(0), y: t.float32().default(0), z: t.float32().default(0),
  dx: t.float32().default(0), dy: t.float32().default(0), dz: t.float32().default(-1),
  len: t.float32().default(0),
}, 'Hand');

export const Player = schema({
  name: t.string().default(''),
  color: t.string().default('#ffffff'),
  slot: t.uint8().default(0),        // place dans la salle : couleur + point d'apparition
  online: t.boolean().default(true), // false pendant une coupure (reconnexion possible)
  vr: t.boolean().default(false),
  realm: t.uint8().default(0),       // 0 matériel, 1 spectral
  selected: t.string().default(''),  // identifiant de l'objet sélectionné
  tp: t.uint8().default(0),          // compteur de téléportations (les autres « sautent » au lieu de glisser)
  // tête : position + orientation (quaternion)
  hx: t.float32().default(0), hy: t.float32().default(1.6), hz: t.float32().default(0),
  qx: t.float32().default(0), qy: t.float32().default(0), qz: t.float32().default(0), qw: t.float32().default(1),
  left: Hand,
  right: Hand,
}, 'Player');

export const RealmState = schema({
  players: t.map(Player),
}, 'RealmState');

/* ---------------------------------------------------------------------------
 *  Réglages
 * ------------------------------------------------------------------------- */
const SHIFT_COOLDOWN_MS = 2700; // durée de la transition (2,6 s) + marge
const MAX_PLAYERS = 12;
const COLORS = ['#ff7a59', '#59c3ff', '#ffd23f', '#b48cff', '#5fe08a', '#ff5fa2',
  '#3fe0d0', '#ff9f1c', '#9ad04f', '#e06cff', '#4f8dff', '#ffb3a7'];
const OID = /^o\d{1,5}:[nms]$/;

const DATA_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');

/** Un joueur dans le plan `realm` peut-il sélectionner l'objet `oid` ? */
function canSelect(oid, realm) {
  const k = oid.slice(-1);
  return k === 'n' || (k === 'm' && realm === 0) || (k === 's' && realm === 1);
}

const finite = (a, n) => Array.isArray(a) && a.length === n && a.every((v) => Number.isFinite(v) && Math.abs(v) < 1e4);

/* ---------------------------------------------------------------------------
 *  Salle
 * ------------------------------------------------------------------------- */
export class RealmRoom extends Room {
  maxClients = MAX_PLAYERS;

  onCreate(options) {
    this.setState(new RealmState());
    if (!this.state.players) this.state.players = new MapSchema();
    this.setPatchRate(50);
    this.code = String(options?.room || 'salle-1').slice(0, 32);
    this.lastShift = new Map();
    this.log('room-created', null);

    // Pose : h = [x,y,z, qx,qy,qz,qw] ; l / r = [on, x,y,z, dx,dy,dz, len]
    this.onMessage('pose', (client, m) => {
      const p = this.state.players.get(client.sessionId);
      if (!p || !m) return;
      if (finite(m.h, 7)) {
        [p.hx, p.hy, p.hz, p.qx, p.qy, p.qz, p.qw] = m.h;
      }
      this.setHand(p.left, m.l);
      this.setHand(p.right, m.r);
      p.vr = !!m.vr;
      if (Number.isInteger(m.tp)) p.tp = m.tp & 255;
    });

    // Demande de changement de plan (to = 0 ou 1)
    this.onMessage('realm', (client, to) => {
      const p = this.state.players.get(client.sessionId);
      if (!p) return;
      to = to === 1 ? 1 : 0;
      if (p.realm === to) return;
      const now = Date.now();
      if (now - (this.lastShift.get(client.sessionId) || 0) < SHIFT_COOLDOWN_MS) return; // transition en cours
      this.lastShift.set(client.sessionId, now);
      p.realm = to;
      if (p.selected && !canSelect(p.selected, to)) p.selected = '';
      this.log('realm', p, { to });
    });

    // Sélection ('' = désélectionner)
    this.onMessage('select', (client, oid) => {
      const p = this.state.players.get(client.sessionId);
      if (!p) return;
      if (!oid) {
        if (p.selected) this.log('deselect', p, { oid: p.selected });
        p.selected = '';
        return;
      }
      if (typeof oid !== 'string' || !OID.test(oid)) return;
      if (!canSelect(oid, p.realm)) return; // objet d'un autre plan : refusé
      p.selected = oid;
      this.log('select', p, { oid });
    });
  }

  setHand(h, a) {
    if (!finite(a, 8)) return;
    h.on = a[0] > 0.5;
    [, h.x, h.y, h.z, h.dx, h.dy, h.dz, h.len] = a;
  }

  onJoin(client, options) {
    const used = new Set();
    this.state.players.forEach((p) => used.add(p.slot));
    let slot = 0;
    while (used.has(slot)) slot++;
    const p = new Player();
    p.slot = slot;
    p.color = COLORS[slot % COLORS.length];
    p.name = String(options?.name || '').replace(/[<>\u0000-\u001f]/g, '').trim().slice(0, 20) || `Joueur ${slot + 1}`;
    p.left = new Hand();
    p.right = new Hand();
    this.state.players.set(client.sessionId, p);
    this.log('join', p);
  }

  // Coupure réseau (Wi-Fi du casque…) : on garde la place 20 s
  onDrop(client) {
    const p = this.state.players.get(client.sessionId);
    if (p) { p.online = false; this.log('drop', p); }
    this.allowReconnection(client, 20);
  }

  onReconnect(client) {
    const p = this.state.players.get(client.sessionId);
    if (p) { p.online = true; this.log('reconnect', p); }
  }

  onLeave(client) {
    const p = this.state.players.get(client.sessionId);
    if (p) this.log('leave', p);
    this.state.players.delete(client.sessionId);
    this.lastShift.delete(client.sessionId);
  }

  onDispose() {
    this.log('room-disposed', null);
  }

  /** Journal d'expérimentation : une ligne JSON par événement, horodatée par le serveur. */
  log(ev, p, extra) {
    const line = JSON.stringify(Object.assign({
      t: new Date().toISOString(), room: this.code, roomId: this.roomId, ev,
      player: p ? p.name : undefined, slot: p ? p.slot : undefined, realm: p ? p.realm : undefined,
    }, extra || {}));
    const file = path.join(DATA_DIR, `events-${new Date().toISOString().slice(0, 10)}.jsonl`);
    mkdir(DATA_DIR, { recursive: true })
      .then(() => appendFile(file, line + '\n'))
      .catch((e) => console.warn('Journal :', e.message));
  }
}
