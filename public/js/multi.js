/* =============================================================================
 *  multi.js — couche multi-utilisateurs (Colyseus) au-dessus du prototype D
 *
 *  - Écran d'accueil : nom + code de salle (?room=...), ou exploration hors ligne.
 *  - Réseau : la pose (tête, mains, rayons) part ~20 fois/s ; le changement de
 *    plan et la sélection sont DEMANDÉS au serveur, qui fait autorité.
 *  - Autres joueurs : avatar (tête, buste, mains), RAYON d'interaction, nom,
 *    anneau autour de l'objet qu'ils ont sélectionné.
 *  - Plans : un joueur qui n'est pas dans le même plan que vous apparaît comme
 *    un fantôme translucide… sauf à travers la fenêtre (touche F), qui montre
 *    l'autre plan : il y redevient net.
 * ============================================================================= */
(function () {
  'use strict';
  const THREE = AFRAME.THREE;
  const { GLSL, injectShader, util } = RealmShift;
  const D = Object.assign({}, RealmShift.config); // configuration du prototype D

  const SEND_MS = 50;           // fréquence d'envoi de la pose (20 Hz)
  const SPECTRAL_TINT = new THREE.Color('#7fffe0');
  const NEG_Z = new THREE.Vector3(0, 0, -1);
  const tmpV = new THREE.Vector3(), tmpV2 = new THREE.Vector3(), tmpQ = new THREE.Quaternion();
  const tmpE = new THREE.Euler(), tmpBox = new THREE.Box3(), tmpC = new THREE.Color();

  const Net = {
    client: null, room: null, connected: false, offline: false,
    lastSend: 0, lastRealm: 0, lastSel: '', spawned: false,
  };
  const Multi = { sys: null, avatars: new Map(), oids: new Map(), ui: {}, mouse: new THREE.Vector2(), mouseIn: false };
  RealmShift.net = Net;

  const asciiLabel = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\x20-\x7e]/g, '?');

  /* ---------------------------------------------------------------------------
   *  Matériau « fantôme » : alpha réduit quand le joueur est dans l'autre plan,
   *  plein à travers la fenêtre (même masque que le décor : GLSL.LENS).
   * ------------------------------------------------------------------------- */
  function ghostMaterial(mat, sys, ghost) {
    mat.transparent = true;
    mat.onBeforeCompile = (shader) => {
      const u = sys.uniforms;
      Object.assign(shader.uniforms, {
        uLensPos: u.uLensPos, uLensN: u.uLensN, uLensR: u.uLensR, uLensOn: u.uLensOn, uLightRatio: u.uLightRatio,
        uGhost: ghost,
      });
      injectShader(shader, {
        vHead: 'varying vec3 vAW;',
        vBody: 'vAW = (modelMatrix * vec4(transformed, 1.0)).xyz;',
        fHead: GLSL.LENS + '\nvarying vec3 vAW;\nuniform float uGhost;',
        fBody: 'gl_FragColor.a *= mix(uGhost, 1.0, lensMask(vAW));',
      });
    };
    mat.customProgramCacheKey = () => 'realm-ghost-' + mat.type;
    return mat;
  }

  /* ---------------------------------------------------------------------------
   *  Avatar d'un autre joueur
   * ------------------------------------------------------------------------- */
  class Avatar {
    constructor(id, p, sys) {
      this.id = id;
      this.sys = sys;
      this.ghost = { value: 1 };
      this.base = new THREE.Color(p.color);
      this.rv = p.realm;        // plan affiché (anime la transition du joueur distant)
      this.tp = p.tp;
      this.first = true;
      this.sel = '';

      const bodyMat = (this.bodyMat = ghostMaterial(new THREE.MeshStandardMaterial({
        color: this.base.clone(), emissive: this.base.clone().multiplyScalar(0.3), roughness: 0.55, flatShading: true,
      }), sys, this.ghost));
      const darkMat = ghostMaterial(new THREE.MeshBasicMaterial({ color: '#0d1b1e' }), sys, this.ghost);
      const rayMat = (this.rayMat = ghostMaterial(new THREE.MeshBasicMaterial({ color: this.base.clone(), opacity: 0.8, fog: false }), sys, this.ghost));

      this.root = new THREE.Group();
      // Tête
      this.head = new THREE.Group();
      const skull = new THREE.Mesh(new THREE.IcosahedronGeometry(0.14, 1), bodyMat);
      skull.scale.set(1, 1.1, 1.05);
      const visor = new THREE.Mesh(new THREE.BoxGeometry(0.21, 0.07, 0.06), darkMat);
      visor.position.set(0, 0.02, -0.125);
      this.head.add(skull, visor);
      // Buste (suit la tête, ne tourne qu'autour de la verticale)
      this.torso = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.2, 0.62, 10), bodyMat);
      // Mains + rayons
      const rayGeo = new THREE.CylinderGeometry(0.006, 0.006, 1, 6, 1, true);
      rayGeo.rotateX(-Math.PI / 2);         // axe Y -> -Z
      rayGeo.translate(0, 0, -0.5);         // de 0 à -1 : on règle la longueur avec scale.z
      this.hands = ['left', 'right'].map(() => {
        const g = new THREE.Group();
        const box = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.05, 0.11), bodyMat);
        const ray = new THREE.Mesh(rayGeo, rayMat);
        const dot = new THREE.Mesh(new THREE.SphereGeometry(0.03, 12, 8), rayMat);
        g.add(box, ray, dot);
        g.visible = false;
        return { g, ray, dot, pos: new THREE.Vector3(), dir: new THREE.Vector3(0, 0, -1), len: 0 };
      });
      this.root.add(this.head, this.torso, ...this.hands.map((h) => h.g));
      // Anneau autour de l'objet sélectionné par ce joueur
      this.ring = new THREE.Mesh(new THREE.TorusGeometry(1, 0.03, 8, 64),
        new THREE.MeshBasicMaterial({ color: this.base.clone(), transparent: true, opacity: 0.9, fog: false, depthWrite: false }));
      this.ring.rotation.x = -Math.PI / 2;
      this.ring.visible = false;
      sys.el.object3D.add(this.root, this.ring);
      // Nom (texte A-Frame : police sans accents)
      this.label = document.createElement('a-entity');
      this.label.setAttribute('text', { value: '', align: 'center', width: 2.4, color: p.color, side: 'double', baseline: 'bottom' });
      sys.el.appendChild(this.label);
      this.labelText = '';
    }

    update(p, dt, time, myCam) {
      const sys = this.sys;
      const snap = this.first || p.tp !== this.tp;   // première image ou téléportation : pas de glissé
      this.first = false;
      this.tp = p.tp;
      const a = snap ? 1 : 1 - Math.exp(-dt * 14);

      // Tête + buste
      tmpV.set(p.hx, p.hy, p.hz);
      tmpQ.set(p.qx, p.qy, p.qz, p.qw);
      if (tmpQ.lengthSq() < 0.5) tmpQ.identity(); else tmpQ.normalize();
      this.head.position.lerp(tmpV, a);
      this.head.quaternion.slerp(tmpQ, a);
      tmpE.setFromQuaternion(this.head.quaternion, 'YXZ');
      this.torso.position.set(this.head.position.x, this.head.position.y - 0.47, this.head.position.z);
      this.torso.rotation.set(0, tmpE.y, 0);

      // Mains et rayons
      [p.left, p.right].forEach((hp, i) => {
        const h = this.hands[i];
        h.g.visible = !!hp.on;
        if (!hp.on) return;
        tmpV.set(hp.x, hp.y, hp.z);
        tmpV2.set(hp.dx, hp.dy, hp.dz);
        if (tmpV2.lengthSq() < 1e-6) tmpV2.copy(NEG_Z); else tmpV2.normalize();
        const s = snap || !h.wasOn ? 1 : a;
        h.pos.lerp(tmpV, s);
        h.dir.lerp(tmpV2, s).normalize();
        h.len += (Math.min(Math.max(hp.len, 0.05), 40) - h.len) * s;
        h.g.position.copy(h.pos);
        h.g.quaternion.setFromUnitVectors(NEG_Z, h.dir);
        h.ray.scale.set(1, 1, h.len);
        h.dot.position.set(0, 0, -h.len);
      });
      this.hands[0].wasOn = !!p.left.on;
      this.hands[1].wasOn = !!p.right.on;

      // Plan : transition animée comme chez le joueur distant, puis comparaison avec le nôtre
      const step = dt / Math.max(sys.duration, 0.05);
      this.rv = p.realm > this.rv ? Math.min(p.realm, this.rv + step) : Math.max(p.realm, this.rv - step);
      const shown = util.ease.inOutCubic(this.rv);
      const same = 1 - Math.abs(shown - sys.value);
      let g = 0.2 + 0.8 * same * same;
      if (g < 0.95) g *= 0.8 + 0.2 * Math.sin(time * 0.007 + this.id.length);  // scintillement du fantôme
      if (!p.online) g *= 0.35;
      this.ghost.value = g;
      const solid = g > 0.95;
      this.bodyMat.depthWrite = solid;
      tmpC.copy(this.base).lerp(SPECTRAL_TINT, shown * 0.55);
      this.bodyMat.color.copy(tmpC);
      this.bodyMat.emissive.copy(tmpC).multiplyScalar(0.3 + 0.4 * shown);
      this.rayMat.color.copy(tmpC);

      // Nom au-dessus de la tête, tourné vers nous
      const txt = asciiLabel(p.name) + '\n' + (p.online ? (p.realm ? '[spectral]' : '[materiel]') : '(reconnexion...)');
      if (txt !== this.labelText) { this.labelText = txt; this.label.setAttribute('text', 'value', txt); }
      const lo = this.label.object3D;
      lo.position.set(this.head.position.x, this.head.position.y + 0.24, this.head.position.z);
      lo.rotation.set(0, Math.atan2(myCam.x - lo.position.x, myCam.z - lo.position.z), 0);
      if (this.label.components.text && this.label.components.text.material) {
        this.label.components.text.material.uniforms.opacity.value = Math.max(0.35, g);
      }

      // Sélection de ce joueur
      if (p.selected !== this.sel) {
        this.sel = p.selected;
        const el = Multi.oids.get(this.sel);
        this.ring.visible = !!el;
        if (el) {
          tmpBox.setFromObject(el.object3D);
          tmpBox.getCenter(tmpV);
          tmpBox.getSize(tmpV2);
          const r = Math.max(tmpV2.x, tmpV2.z) * 0.6 + 0.35 + 0.08 * (p.slot % 4);
          this.ring.position.set(tmpV.x, tmpBox.min.y + 0.05 + 0.02 * (p.slot % 4), tmpV.z);
          this.ring.scale.setScalar(r);
          this.selEl = el;
        } else this.selEl = null;
      }
      if (this.ring.visible) {
        // objet d'un plan où l'on n'est pas : anneau discret
        const hiddenForMe = this.selEl && this.selEl.is('realm-hidden');
        this.ring.material.opacity = (hiddenForMe ? 0.3 : 0.85) * (0.8 + 0.2 * Math.sin(time * 0.005));
        this.ring.material.color.copy(this.base);
        this.ring.rotation.z = -time * 0.0005;
      }
    }

    dispose() {
      this.sys.el.object3D.remove(this.root, this.ring);
      this.label.remove();
      this.root.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
    }
  }

  /* ---------------------------------------------------------------------------
   *  Réseau
   * ------------------------------------------------------------------------- */
  function status(text, kind) {
    const t = document.getElementById('mp-text'), dot = document.getElementById('mp-dot');
    if (t) t.textContent = text;
    if (dot) dot.dataset.kind = kind || 'off';
  }

  async function connect(name, code) {
    Net.client = new Colyseus.Client(location.origin);
    const room = await Net.client.joinOrCreate('realm', { name, room: code });
    Net.room = room;
    Net.connected = true;
    Net.code = code;
    status('Connecté', 'ok');
    room.onDrop(() => status('Connexion perdue, reconnexion…', 'warn'));
    room.onReconnect(() => status('Connecté', 'ok'));
    room.onLeave(() => {
      Net.connected = false;
      status('Déconnecté (rechargez la page pour revenir)', 'off');
      for (const av of Multi.avatars.values()) av.dispose();
      Multi.avatars.clear();
    });
    room.onError((code, msg) => status('Erreur ' + code + (msg ? ' : ' + msg : ''), 'warn'));
    const roomEl = document.getElementById('mp-room');
    if (roomEl) roomEl.textContent = code;
    const url = new URL(location.href);
    url.searchParams.set('room', code);
    history.replaceState(null, '', url);
  }

  function send(type, payload) {
    if (!Net.connected || !Net.room) return false;
    try { Net.room.send(type, payload); return true; } catch (e) { return false; }
  }

  function requestShift(to) {
    if (!send('realm', to)) Multi.sys.shiftTo(to);
  }
  function requestSelect(el) {
    const oid = el ? el.dataset.oid : '';
    if (!send('select', oid)) Multi.sys.el.systems.selection.select(el);
  }

  const R = (v) => Math.round(v * 1000) / 1000;   // arrondi : messages plus courts
  function handPayload(side, inVR) {
    const off = [0, 0, 0, 0, 0, 0, -1, 0];
    const sys = Multi.sys;
    if (inVR) {
      const el = document.getElementById(side + '-hand');
      const rc = el && el.components.raycaster;
      if (!RealmShift.hands[side] || !rc || !rc.raycaster) return off;
      const { origin: o, direction: d } = rc.raycaster.ray;
      const hit = rc.intersections && rc.intersections[0];
      return [1, R(o.x), R(o.y), R(o.z), R(d.x), R(d.y), R(d.z), R(hit ? hit.distance : 4)];
    }
    // Ordinateur : « main » virtuelle sous la caméra, qui pointe vers la souris
    if (side === 'left' || !Multi.mouseIn || !sys.el.camera) return off;
    const cam = sys.el.camera;
    Multi.ray = Multi.ray || new THREE.Raycaster();
    Multi.ray.setFromCamera(Multi.mouse, cam);
    const sceneRc = sys.el.components.raycaster;
    const hit = sceneRc && sceneRc.intersections && sceneRc.intersections[0];
    const target = hit ? hit.point.clone() : Multi.ray.ray.at(6, new THREE.Vector3());
    const o = new THREE.Vector3(0.18, -0.22, -0.15).applyMatrix4(cam.matrixWorld);
    const d = target.sub(o);
    const len = d.length();
    d.normalize();
    return [1, R(o.x), R(o.y), R(o.z), R(d.x), R(d.y), R(d.z), R(len)];
  }

  function sendPose(now) {
    if (now - Net.lastSend < SEND_MS) return;
    Net.lastSend = now;
    const sys = Multi.sys;
    const cam = sys.el.camera;
    if (!cam) return;
    cam.getWorldPosition(tmpV);
    cam.getWorldQuaternion(tmpQ);
    const inVR = sys.el.is('vr-mode');
    const tpc = document.getElementById('rig').components['teleport-controls'];
    send('pose', {
      h: [R(tmpV.x), R(tmpV.y), R(tmpV.z), R(tmpQ.x), R(tmpQ.y), R(tmpQ.z), R(tmpQ.w)],
      l: handPayload('left', inVR),
      r: handPayload('right', inVR),
      vr: inVR,
      tp: tpc ? tpc.count : 0,
    });
  }

  /* ---------------------------------------------------------------------------
   *  Synchronisation à chaque image
   * ------------------------------------------------------------------------- */
  function syncFromState(sys, time, dt) {
    const room = Net.room;
    if (!room || !room.state || !room.state.players) return;
    const players = room.state.players;
    const me = players.get(room.sessionId);
    if (me) {
      // Apparition : chacun sa place autour de la dalle centrale, face au centre
      if (!Net.spawned) {
        Net.spawned = true;
        const a = (me.slot * Math.PI * 2) / 12;
        const rig = document.getElementById('rig').object3D;
        rig.position.set(Math.sin(a) * 6.5, 0, Math.cos(a) * 6.5);
        rig.rotation.y = a;
      }
      // Plan décidé par le serveur
      if (me.realm !== Net.lastRealm) {
        Net.lastRealm = me.realm;
        sys.shiftTo(me.realm);
      }
      // Sélection validée par le serveur
      if (me.selected !== Net.lastSel) {
        Net.lastSel = me.selected;
        sys.el.systems.selection.select(Multi.oids.get(me.selected) || null);
      }
    }
    // Autres joueurs
    sys.el.camera.getWorldPosition(tmpV);
    const myCam = tmpV.clone();
    const seen = new Set();
    players.forEach((p, id) => {
      if (id === room.sessionId) return;
      seen.add(id);
      let av = Multi.avatars.get(id);
      if (!av) { av = new Avatar(id, p, sys); Multi.avatars.set(id, av); }
      av.update(p, dt, time, myCam);
    });
    for (const [id, av] of Multi.avatars) {
      if (!seen.has(id)) { av.dispose(); Multi.avatars.delete(id); }
    }
  }

  function updatePlayerList() {
    const ul = Multi.ui.list;
    if (!ul) return;
    ul.textContent = '';
    if (!Net.room || !Net.room.state || !Net.room.state.players) {
      const li = document.createElement('li');
      li.textContent = Net.offline ? 'Mode hors ligne : vous êtes seul.' : '—';
      ul.appendChild(li);
      return;
    }
    Net.room.state.players.forEach((p, id) => {
      const li = document.createElement('li');
      const dot = document.createElement('i');
      dot.style.background = p.color;
      const name = document.createElement('span');
      name.textContent = p.name + (id === Net.room.sessionId ? ' (vous)' : '') + (p.online ? '' : ' — reconnexion…');
      const realm = document.createElement('em');
      realm.textContent = (p.realm ? 'spectral' : 'matériel') + (p.vr ? ' · VR' : '');
      realm.className = p.realm ? 'spec' : 'mat';
      li.append(dot, name, realm);
      ul.appendChild(li);
    });
  }

  /* ---------------------------------------------------------------------------
   *  Interface : écran d'accueil + panneau multi dans le HUD
   * ------------------------------------------------------------------------- */
  const CSS = `
#lobby{position:fixed;inset:0;z-index:30;display:flex;align-items:center;justify-content:center;
  background:radial-gradient(circle at 50% 40%,rgba(18,53,51,.92),rgba(4,14,16,.97));font:14px/1.5 system-ui,"Segoe UI",sans-serif;color:#e8f1ef}
#lobby .card{width:min(420px,92vw);background:rgba(10,22,24,.85);border:1px solid rgba(138,255,224,.3);border-radius:14px;padding:22px 24px}
#lobby h1{font-size:19px;margin:0 0 6px}
#lobby p{color:#b9cdc9;margin:0 0 14px}
#lobby label{display:block;margin:10px 0;color:#b9cdc9}
#lobby input{display:block;width:100%;box-sizing:border-box;margin-top:4px;padding:9px 10px;border-radius:8px;border:1px solid #2f5d58;background:#0b1f22;color:#fff;font:inherit}
#lobby button{width:100%;margin-top:10px;padding:10px;border-radius:8px;border:1px solid #8affe0;background:#123533;color:#eafff9;font:inherit;font-weight:600;cursor:pointer}
#lobby button:hover{background:#1b4a46}
#lobby button.alt{border-color:#4a6b67;background:transparent;color:#b9cdc9;font-weight:400}
#lobby button:disabled{opacity:.6;cursor:wait}
#lobby .err{color:#ff9d8f;min-height:1.3em;margin:10px 0 0}
#hud #mp{border:1px solid rgba(138,255,224,.2);border-radius:8px;padding:8px 10px;margin:0 0 10px}
#hud #mp .st{display:flex;align-items:center;gap:7px;font-weight:600}
#hud #mp-dot{width:9px;height:9px;border-radius:50%;background:#777}
#hud #mp-dot[data-kind=ok]{background:#5fe08a}#hud #mp-dot[data-kind=warn]{background:#ffd23f}
#hud #mp .room{color:#b9cdc9;margin:4px 0}
#hud #mp .room b{color:#fff}
#hud #mp .room button{width:auto;padding:1px 8px;font-weight:400;margin-left:6px}
#hud #mp ul{list-style:none;margin:6px 0;padding:0}
#hud #mp li{display:flex;align-items:center;gap:7px;padding:2px 0}
#hud #mp li i{width:10px;height:10px;border-radius:50%;flex:0 0 10px}
#hud #mp li span{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#hud #mp li em{font-style:normal;font-size:12px}
#hud #mp li em.mat{color:#f0c27a}#hud #mp li em.spec{color:#8affe0}
#hud #mp select{flex:1;font:inherit;background:#0b1f22;color:#fff;border:1px solid #2f5d58;border-radius:6px;padding:3px}
`;

  function buildLobby(onJoin, onSolo) {
    const params = new URLSearchParams(location.search);
    const box = document.createElement('div');
    box.id = 'lobby';
    box.innerHTML = `
<div class="card">
  <h1>Changement de plan, à plusieurs</h1>
  <p>Chacun bascule entre le plan <b>matériel</b> et le plan <b>spectral</b> de son côté. Les joueurs d'un
  autre plan apparaissent comme des fantômes ; leurs rayons et leurs sélections restent visibles.</p>
  <label>Votre nom <input id="lb-name" maxlength="20" autocomplete="off"></label>
  <label>Salle <input id="lb-room" maxlength="32" autocomplete="off"></label>
  <button id="lb-join">Rejoindre la salle</button>
  <button id="lb-solo" class="alt">Explorer seul, hors ligne</button>
  <p class="err" id="lb-err"></p>
</div>`;
    document.body.appendChild(box);
    const $ = (id) => document.getElementById(id);
    $('lb-name').value = localStorage.getItem('realm-name') || '';
    $('lb-room').value = params.get('room') || 'salle-1';
    const join = async () => {
      const name = $('lb-name').value.trim();
      const code = ($('lb-room').value.trim() || 'salle-1').replace(/[^\w-]/g, '-').slice(0, 32);
      localStorage.setItem('realm-name', name);
      $('lb-join').disabled = true;
      $('lb-err').textContent = '';
      try {
        await onJoin(name, code);
        box.remove();
      } catch (e) {
        $('lb-err').textContent = 'Connexion impossible : ' + (e && e.message ? e.message : e) +
          '. Le serveur est-il lancé (npm start) ?';
        $('lb-join').disabled = false;
      }
    };
    $('lb-join').addEventListener('click', join);
    box.addEventListener('keydown', (e) => { if (e.key === 'Enter') join(); e.stopPropagation(); });
    box.addEventListener('keyup', (e) => e.stopPropagation());
    $('lb-solo').addEventListener('click', () => { onSolo(); box.remove(); });
    setTimeout(() => (($('lb-name').value ? $('lb-join') : $('lb-name')).focus()), 50);
  }

  function buildPanel(hudEl) {
    const box = document.createElement('div');
    box.id = 'mp';
    box.innerHTML = `
<div class="st"><i id="mp-dot"></i><span id="mp-text">Pas encore connecté</span></div>
<div class="room">Salle : <b id="mp-room">—</b><button id="mp-copy" title="Copier l'adresse de cette salle">Copier le lien</button></div>
<ul id="mp-players"></ul>
<div class="row"><label>Déplacement</label><select id="mp-move">
  <option value="both">Stick + téléportation</option>
  <option value="smooth">Stick seulement</option>
  <option value="teleport">Téléportation seulement</option>
</select></div>`;
    hudEl.insertBefore(box, hudEl.querySelector('#btn-shift'));
    Multi.ui.list = box.querySelector('#mp-players');
    box.querySelector('#mp-copy').addEventListener('click', (e) => {
      const url = location.href;
      (navigator.clipboard ? navigator.clipboard.writeText(url) : Promise.reject())
        .then(() => (e.target.textContent = 'Copié'), () => window.prompt('Lien de la salle :', url));
      e.target.blur();
    });
    const sel = box.querySelector('#mp-move');
    sel.value = localStorage.getItem('realm-move') || 'both';
    const apply = () => {
      RealmShift.moveMode = sel.value;
      localStorage.setItem('realm-move', sel.value);
      // téléportation seule : pas de déplacement continu au clavier non plus
      const cam = document.getElementById('camera');
      if (cam) cam.setAttribute('wasd-controls', 'enabled', sel.value !== 'teleport');
      sel.blur();
    };
    sel.addEventListener('change', apply);
    apply();
  }

  /* ---------------------------------------------------------------------------
   *  Branchement sur le prototype D
   * ------------------------------------------------------------------------- */
  RealmShift.configure({
    title: 'Changement de plan — multi-utilisateurs',
    desc: 'Chaque joueur a <b>son propre plan</b>. Ceux qui sont dans l\'autre plan apparaissent en <b>fantômes</b>, ' +
      'sauf à travers la <b>fenêtre</b> (F). On voit les <b>rayons</b> et les <b>sélections</b> de tous ; on ne ' +
      'sélectionne que les objets de son plan (le serveur vérifie).',
    requestShift,
    requestSelect,

    init(sys) {
      if (D.init) D.init(sys);
      Multi.sys = sys;
      document.querySelectorAll('[data-oid]').forEach((el) => Multi.oids.set(el.dataset.oid, el));
      const canvas = sys.el.canvas;
      canvas.addEventListener('pointermove', (e) => {
        const r = canvas.getBoundingClientRect();
        Multi.mouse.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
        Multi.mouseIn = true;
      });
      canvas.addEventListener('pointerleave', () => (Multi.mouseIn = false));
      buildLobby(connect, () => { Net.offline = true; status('Hors ligne', 'off'); });
    },

    tick(sys, time, dt) {
      if (D.tick) D.tick(sys, time, dt);
      if (!Net.connected) return;
      syncFromState(sys, time, dt);
      sendPose(time);
      if (!Multi.nextList || time > Multi.nextList) { Multi.nextList = time + 500; updatePlayerList(); }
    },

    hud(hudEl, sys) {
      const style = document.createElement('style');
      style.textContent = CSS;
      document.head.appendChild(style);
      if (D.hud) D.hud(hudEl, sys);
      buildPanel(hudEl);
      updatePlayerList();
    },
  });
})();
