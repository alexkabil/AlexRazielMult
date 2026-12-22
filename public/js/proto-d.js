/* =============================================================================
 *  Prototype D — FENÊTRE sur l'autre plan (s'appuie sur le prototype C)
 *
 *  Une lentille montre, à travers son disque, l'AUTRE plan que celui où l'on se
 *  trouve : formes, teinte, ciel, brume et objets propres à un plan.
 *
 *  Technique : pas de deuxième rendu ni de texture. Chaque pixel (et chaque
 *  sommet) teste si le rayon œil→point traverse le disque de la lentille
 *  (lensMask, dans realm-common.js). Comme le test utilise la position de
 *  l'œil courant, la fenêtre est correcte en stéréo dans un casque.
 *
 *  Référentiel commun : une cour dont les murs sont des « ANCRES ». Ils
 *  existent dans les deux plans avec la même forme (seule la teinte change),
 *  si bien qu'à travers la fenêtre ils restent alignés avec ce qu'on voit
 *  autour. Les objets propres à un plan se repèrent par rapport à eux.
 *
 *  Règle de jeu proposée : on VOIT l'autre plan dans la fenêtre, mais on ne
 *  peut sélectionner que les objets du plan où l'on est.
 * ============================================================================= */
(function () {
  const THREE = AFRAME.THREE;
  const C = Object.assign({}, RealmShift.config); // configuration du prototype C
  const { ease } = RealmShift.util;

  const st = {
    open: false,      // ouverte au clavier / bouton
    held: false,      // maintenue en VR (poignée gauche)
    amount: 0,        // animation d'ouverture 0..1
    radius: 0.12,     // rayon (m) sur ordinateur
    radiusVR: 0.09,   // rayon (m) en VR
    dist: 0.45,       // distance à l'œil sur ordinateur
    mouse: new THREE.Vector2(0, 0),
    vr: false,
  };
  let lens, rim, glass;
  const v = new THREE.Vector3(), q = new THREE.Quaternion(), Z = new THREE.Vector3(0, 0, 1);

  /* ---------- Cour aux murs « ancres » ---------- */
  const ANCHOR = { color: '#a39478', deform: 0.04 };
  const WOOD = '#7a4d24';
  const COURT = { x0: 10.2, x1: 19.8, z0: -0.8, z1: 8.8 };

  function buildCourtyard(add) {
    const wall = (x, z, len, rotY, extra, label) => add({
      pos: { x, y: 0, z }, rot: { x: 0, y: rotY, z: 0 },
      prop: Object.assign({ shape: 'box', size: { x: len, y: 3, z: 0.5 } }, extra),
      label,
    });
    const anchor = (x, z, len, rotY) => wall(x, z, len, rotY, ANCHOR, 'Mur ancre (2 plans)');

    // Mur nord (z = 0) : une section n'existe que dans le plan matériel -> brèche côté spectral
    anchor(12.5, 0, 3, 0);
    wall(15, 0, 2, 0, { color: '#8f826a', exclusive: 'material' }, 'Section de mur (matériel) — brèche en spectral');
    anchor(17.5, 0, 3, 0);
    // Mur sud (z = 8) : ouverture fermée par une barrière qui n'existe que dans le plan spectral
    anchor(12.6, 8, 3.2, 0);
    wall(15, 8, 1.6, 0, { color: '#8affe0', emissive: '#3fe0c0', glow: 0.5, exclusive: 'spectral' }, 'Barrière spectrale');
    anchor(17.4, 8, 3.2, 0);
    // Mur ouest (x = 11), face à la place : porte en bois matérielle (ouverte en spectral)
    anchor(11, 1.6, 3.2, 90);
    wall(11, 4, 1.6, 90, { color: WOOD, size: { x: 1.6, y: 2.6, z: 0.2 }, exclusive: 'material' }, 'Porte de la cour (matériel)');
    anchor(11, 6.4, 3.2, 90);
    // Mur est (x = 19)
    anchor(19, 4, 8.5, 90);

    // Intérieur : un puits ancre au centre, objets propres à chaque plan autour
    add({ pos: { x: 15, y: 0, z: 4 }, prop: { shape: 'cylinder', size: { x: 0.8, y: 0.9, z: 0.85 }, color: '#9a8d74', deform: 0.04 }, label: 'Puits (ancre, 2 plans)' });
    add({ pos: { x: 13, y: 0, z: 2 }, prop: { shape: 'box', size: { x: 1.6, y: 0.8, z: 0.9 }, color: '#8b5a2b', exclusive: 'material' }, label: 'Table (matériel)' });
    add({ pos: { x: 17.6, y: 0, z: 6.6 }, rot: { x: 0, y: 20, z: 0 }, prop: { shape: 'box', size: { x: 0.9, y: 0.6, z: 0.55 }, color: '#6b4423', exclusive: 'material' }, label: 'Coffre (matériel)' });
    for (const ry of [0, 180]) {
      add({ pos: { x: 15, y: 0.03, z: 4 }, rot: { x: -90, y: 0, z: ry },
        prop: { shape: 'arch', size: { x: 1.7, y: 1, z: 0.06 }, color: '#aefff0', emissive: '#5fffd8', glow: 0.8, exclusive: 'spectral' }, label: 'Sceau spectral' });
    }
    add({ pos: { x: 17, y: 1.1, z: 2 }, prop: { shape: 'octa', size: { x: 0.18, y: 1.8, z: 1 }, color: '#d8fff7', emissive: '#5fffd8', glow: 0.9, exclusive: 'spectral' }, label: 'Clé spectrale' });
    add({ pos: { x: 12.4, y: 0, z: 6.2 }, prop: { shape: 'ico', size: { x: 0.5, y: 1.6, z: 1 }, color: '#bff7ee', emissive: '#3fe0c0', glow: 0.6, exclusive: 'spectral' }, label: 'Gardien spectral' });
  }

  /* ---------- Lentille ---------- */
  function buildLens(sys) {
    lens = new THREE.Group();
    rim = new THREE.Mesh(
      new THREE.TorusGeometry(1, 0.05, 10, 72),
      new THREE.MeshBasicMaterial({ color: '#bfeee4', transparent: true, opacity: 0.95, depthWrite: false, fog: false })
    );
    glass = new THREE.Mesh(
      new THREE.CircleGeometry(1, 64),
      new THREE.ShaderMaterial({
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, side: THREE.DoubleSide,
        uniforms: { uTime: sys.uniforms.uTime, uRealm: sys.uniforms.uRealm },
        vertexShader: /* glsl */ `
varying vec2 vUv;
void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
        fragmentShader: /* glsl */ `
uniform float uTime; uniform float uRealm; varying vec2 vUv;
void main(){
  float r = length(vUv - 0.5) * 2.0;
  float edge = smoothstep(0.7, 1.0, r) * 0.35;
  float rip = 0.05 * (0.5 + 0.5 * sin(r * 28.0 - uTime * 4.0)) * r;
  float a = edge + rip;
  vec3 col = mix(vec3(0.4, 1.0, 0.9), vec3(1.0, 0.8, 0.45), uRealm);  // couleur de l'AUTRE plan
  gl_FragColor = vec4(col * a, a);
}`,
      })
    );
    rim.renderOrder = glass.renderOrder = 900;
    lens.add(rim, glass);
    lens.visible = false;
    attachLens(sys);
  }

  function attachLens(sys) {
    const parent = st.vr
      ? (document.getElementById('left-hand') || {}).object3D
      : sys.el.camera;
    if (!parent) return;
    parent.add(lens);
    lens.position.set(0, 0.025, -0.13);
    lens.quaternion.identity();
  }

  function placeDesktopLens(sys) {
    const cam = sys.el.camera;
    const t = Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2) * st.dist;
    lens.position.set(st.mouse.x * t * cam.aspect, st.mouse.y * t, -st.dist);
    v.copy(lens.position).negate().normalize();
    lens.quaternion.setFromUnitVectors(Z, v); // le disque fait face à l'œil
  }

  function updateLens(sys, dt) {
    if (!lens) return;
    const target = st.open || st.held ? 1 : 0;
    st.amount += Math.sign(target - st.amount) * Math.min(Math.abs(target - st.amount), dt / 0.3);
    const k = ease.outCubic(st.amount);
    const u = sys.uniforms;
    u.uLensOn.value = k;
    lens.visible = k > 0.001;
    if (!lens.visible) return;
    if (!st.vr) placeDesktopLens(sys);
    const R = st.vr ? st.radiusVR : st.radius;
    lens.scale.setScalar(R * k);
    rim.material.color.setRGB(1, 0.8, 0.45).lerp(new THREE.Color(0.45, 1, 0.9), 1 - sys.value);
    lens.getWorldPosition(u.uLensPos.value);
    lens.getWorldQuaternion(q);
    u.uLensN.value.copy(Z).applyQuaternion(q);
    u.uLensR.value = R;
  }

  function setOpen(o) {
    st.open = o;
    const b = document.getElementById('btn-lens');
    if (b) b.textContent = o ? 'Fermer la fenêtre (F)' : 'Ouvrir une fenêtre sur l\'autre plan (F)';
  }

  /* ---------- Configuration ---------- */
  RealmShift.configure({
    title: 'Proto D — Fenêtre sur l\'autre plan',
    desc: 'Ouvrez la <b>fenêtre</b> (F) : à travers elle, vous voyez <b>l\'autre plan</b> (formes, teinte, ciel, ' +
      'objets qui n\'existent que là-bas). Sur ordinateur elle suit la souris ; en VR elle est dans la main gauche ' +
      '(maintenir la poignée). La <b>cour à droite</b> a des murs <b>ancres</b> présents dans les deux plans : ils ' +
      'restent alignés à travers la fenêtre et servent de repère. On voit l\'autre plan, mais on ne touche que le sien.',

    extraWorld(add, rand, worldEl) {
      // retire les éléments aléatoires du décor qui tomberaient dans la cour
      for (const el of Array.from(worldEl.children)) {
        const p = el.realmSpec && el.realmSpec.pos;
        if (p && p.x > COURT.x0 && p.x < COURT.x1 && p.z > COURT.z0 && p.z < COURT.z1) el.remove();
      }
      if (C.extraWorld) C.extraWorld(add, rand, worldEl);
      buildCourtyard(add);
    },

    init(sys) {
      if (C.init) C.init(sys);
      buildLens(sys);
      window.addEventListener('keydown', (e) => {
        if (e.target && e.target.tagName === 'INPUT') return;
        if (e.code === 'KeyF') setOpen(!st.open);
      });
      sys.el.canvas.addEventListener('pointermove', (e) => {
        const r = sys.el.canvas.getBoundingClientRect();
        st.mouse.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      });
      const left = document.getElementById('left-hand');
      if (left) {
        left.addEventListener('gripdown', () => (st.held = true));
        left.addEventListener('gripup', () => (st.held = false));
        left.addEventListener('ybuttondown', () => setOpen(!st.open));
      }
      sys.el.addEventListener('enter-vr', () => { st.vr = true; attachLens(sys); });
      sys.el.addEventListener('exit-vr', () => { st.vr = false; st.held = false; attachLens(sys); });
    },

    tick(sys, time, dt) {
      if (C.tick) C.tick(sys, time, dt);
      updateLens(sys, dt);
    },

    hud(hudEl, sys) {
      const box = document.createElement('div');
      box.innerHTML = `
<button id="btn-lens" style="margin-top:8px;border-color:#f0c27a">Ouvrir une fenêtre sur l'autre plan (F)</button>
<div class="row"><label>Taille fenêtre</label><input id="rng-lens" type="range" min="0.04" max="0.3" step="0.01"><output id="out-lens"></output></div>
<div style="color:#9fb5b1;font-size:12px">VR : maintenir la <b>poignée gauche</b> (ou Y) pour lever la fenêtre.</div>`;
      hudEl.insertBefore(box, hudEl.querySelector('.sel'));
      box.querySelector('#btn-lens').addEventListener('click', (e) => { setOpen(!st.open); e.currentTarget.blur(); });
      const r = box.querySelector('#rng-lens'), o = box.querySelector('#out-lens');
      r.value = st.radius; o.textContent = st.radius.toFixed(2);
      r.addEventListener('input', () => {
        st.radius = parseFloat(r.value);
        st.radiusVR = st.radius * 0.75;
        o.textContent = st.radius.toFixed(2);
      });
    },
  });
})();
