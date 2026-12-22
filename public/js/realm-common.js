/* =============================================================================
 *  realm-common.js — socle partagé par les prototypes « changement de plan »
 *
 *  Contenu :
 *   - RealmShift.configure(...)  : point d'entrée de chaque prototype
 *   - système  `realm`           : état matériel/spectral, transition temporisée,
 *                                  environnement (ciel, brouillard, lumières,
 *                                  particules, voile autour de la tête), audio, HUD
 *   - composant `prop`           : objet du décor (géométrie subdivisée + matériau patchable)
 *   - composant `selectable`     : survol / sélection (souris ou laser VR)
 *   - système  `selection`       : anneau + étiquette sur l'objet sélectionné
 *   - composant `realm-world`    : construction procédurale du décor
 *   - composant `xr-locomotion`  : déplacement au stick + rotation par crans en VR
 *
 *  Valeur de plan : 0 = plan matériel, 1 = plan spectral.
 *
 *  Copie adaptée pour la version multi-utilisateurs (dossier multi/) :
 *   - config.requestShift / config.requestSelect : le changement de plan et la
 *     sélection passent par le serveur, qui fait autorité (voir multi.js) ;
 *   - système `realm` : toggle() demande, shiftTo() exécute ;
 *   - chaque objet du décor reçoit un identifiant stable `data-oid`
 *     (« o<n>:<plan> »), identique sur tous les clients ;
 *   - RealmShift.moveMode : 'both' | 'smooth' | 'teleport'.
 * ============================================================================= */
(function () {
  'use strict';
  const THREE = AFRAME.THREE;

  /* ---------------------------------------------------------------------------
   *  Configuration publique
   * ------------------------------------------------------------------------- */
  const RealmShift = (window.RealmShift = {
    config: {
      title: 'Prototype',
      desc: '',
      duration: 1.8,     // durée de la transition (s)
      lock: false,       // true : impossible de rebasculer pendant une transition
      extraUniforms: null, // () => ({ uFoo: {value: ...} })
      patch: null,       // (mesh, sys) => patche le matériau du mesh
      init: null,        // (sys) => appelé une fois la scène chargée
      onShiftStart: null,// (sys, to) =>
      onShiftEnd: null,  // (sys, to) =>
      tick: null,        // (sys, timeMs, dtSec) =>
      extraWorld: null,  // (add, rand, worldEl) => objets supplémentaires
      hud: null,         // (hudEl, sys) => commandes supplémentaires dans le HUD
      requestShift: null,  // (to) => demande de changement de plan (sinon : bascule locale)
      requestSelect: null, // (el | null) => demande de sélection (sinon : sélection locale)
    },
    configure(cfg) { Object.assign(this.config, cfg); },
    moveMode: 'both',    // déplacement : 'both' (stick + téléportation), 'smooth', 'teleport'
  });

  /* ---------------------------------------------------------------------------
   *  Utilitaires
   * ------------------------------------------------------------------------- */
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  const lerp = (a, b, t) => a + (b - a) * t;
  const ease = {
    inOutCubic: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
    outCubic: (t) => 1 - Math.pow(1 - t, 3),
    inOutSine: (t) => -(Math.cos(Math.PI * t) - 1) / 2,
  };
  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  /** Couleur hexadécimale -> vec3 en espace d'affichage (sRGB), pour les ShaderMaterial bruts. */
  function srgbVec(hex) {
    const c = parseInt(hex.replace('#', ''), 16);
    return new THREE.Vector3(((c >> 16) & 255) / 255, ((c >> 8) & 255) / 255, (c & 255) / 255);
  }
  /** Hash / bruit de valeur 3D côté JS (même famille que la version GLSL). */
  function fract(x) { return x - Math.floor(x); }
  function hash3(x, y, z) {
    x = fract(x * 0.3183099 + 0.1) * 17; y = fract(y * 0.3183099 + 0.1) * 17; z = fract(z * 0.3183099 + 0.1) * 17;
    return fract(x * y * z * (x + y + z));
  }
  function vnoise(x, y, z) {
    const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
    let fx = x - ix, fy = y - iy, fz = z - iz;
    fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy); fz = fz * fz * (3 - 2 * fz);
    const h = (a, b, c) => hash3(ix + a, iy + b, iz + c);
    return lerp(
      lerp(lerp(h(0, 0, 0), h(1, 0, 0), fx), lerp(h(0, 1, 0), h(1, 1, 0), fx), fy),
      lerp(lerp(h(0, 0, 1), h(1, 0, 1), fx), lerp(h(0, 1, 1), h(1, 1, 1), fx), fy),
      fz
    );
  }
  RealmShift.util = { clamp, lerp, ease, mulberry32, srgbVec, hash3, vnoise };

  /* ---------------------------------------------------------------------------
   *  Palettes des deux plans
   * ------------------------------------------------------------------------- */
  const PALETTE = {
    material: {
      skyTop: '#3d74bd', skyBottom: '#f2cfa4', fog: '#dcc8a8', fogDensity: 0.018,
      sun: '#fff0d2', sunI: 1.7, hemiSky: '#d2e2ff', hemiGround: '#7a6448', hemiI: 0.95,
    },
    spectral: {
      skyTop: '#04121a', skyBottom: '#25625c', fog: '#1a4a4a', fogDensity: 0.03,
      sun: '#8affe0', sunI: 0.75, hemiSky: '#5fdcc8', hemiGround: '#0a1819', hemiI: 0.85,
    },
  };
  RealmShift.PALETTE = PALETTE;

  /* ---------------------------------------------------------------------------
   *  Morceaux de GLSL réutilisables (injectés dans les MeshStandardMaterial)
   * ------------------------------------------------------------------------- */
  const GLSL = {};
  GLSL.UNIFORMS = /* glsl */ `
uniform float uRealm;     // 0 matériel -> 1 spectral (valeur globale lissée)
uniform float uPulse;     // 0 au repos, 1 au milieu de la transition
uniform float uTime;
uniform float uStrength;  // intensité globale des déformations (réglage confort)
uniform float uTintAmt;   // intensité globale de la teinte
uniform float uDeform;    // force propre à l'objet
uniform float uKind;      // 0 objet, 1 sol
uniform float uHeight;    // hauteur de l'objet (base en y = 0)
varying vec3 vRWorld;
`;
  GLSL.NOISE = /* glsl */ `
float rHash(vec3 p){ p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float rNoise(vec3 x){
  vec3 i = floor(x); vec3 f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(rHash(i + vec3(0,0,0)), rHash(i + vec3(1,0,0)), f.x),
                 mix(rHash(i + vec3(0,1,0)), rHash(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(rHash(i + vec3(0,0,1)), rHash(i + vec3(1,0,1)), f.x),
                 mix(rHash(i + vec3(0,1,1)), rHash(i + vec3(1,1,1)), f.x), f.y), f.z);
}
`;
  /* Étalonnage « spectral » : désaturation + bichromie bleu-vert. Appliqué en espace d'affichage. */
  GLSL.GRADE = /* glsl */ `
vec3 realmGrade(vec3 c, float r){
  float l = dot(c, vec3(0.299, 0.587, 0.114));
  vec3 duo = mix(vec3(0.02, 0.07, 0.09), vec3(0.48, 0.9, 0.8), smoothstep(0.03, 0.95, l));
  return mix(c, duo, clamp(r * uTintAmt, 0.0, 1.0));
}
`;
  /* Déformation procédurale (torsion, gonflement, inclinaison, étirement, tremblement).
     p : position locale, base de l'objet en y = 0. r : niveau spectral, pl : impulsion de transition. */
  GLSL.DISPLACE = /* glsl */ `
vec3 realmDisplace(vec3 p, float r, float pl, vec3 origin){
  float seed = rHash(floor(origin * 3.17 + 0.5)) * 6.2831853;
  float k = uDeform * uStrength;
  r *= k; pl *= k;
  if (uKind < 0.5) {
    float hn = clamp(p.y / max(uHeight, 0.001), 0.0, 1.5);
    float ang = hn * (r * 1.1 * sin(seed + 1.3) + pl * 0.6 * sin(uTime * 6.0 + seed));
    float c = cos(ang), s = sin(ang);
    p.xz = mat2(c, s, -s, c) * p.xz;
    p.xz *= 1.0 + r * 0.22 * sin(hn * 4.5 + uTime * 1.2 + seed);
    p.xz += vec2(cos(seed), sin(seed)) * r * 0.25 * hn * hn * min(uHeight, 5.0);
    p.y  *= 1.0 + r * 0.15;
    float amp = pl * 0.08 * min(uHeight, 3.0);
    p += amp * vec3(sin(p.y * 7.0 + uTime * 13.0 + seed), 0.0, cos(p.y * 6.0 + uTime * 11.0 + seed));
  } else {
    // Sol : ondulations seulement loin du joueur (confort en VR)
    vec3 wp = origin + p;
    float far = smoothstep(4.0, 14.0, distance(wp.xz, cameraPosition.xz));
    float h = rNoise(vec3(wp.x * 0.12, uTime * 0.12, wp.z * 0.12)) * 2.0 - 1.0;
    p.y += far * (r * 1.4 * h + pl * 0.35 * sin(length(wp.xz) * 0.7 - uTime * 7.0));
  }
  return p;
}
`;
  /* Fenêtre sur l'autre plan : 1 si le point wp est vu À TRAVERS le disque de la lentille.
     Calcul par œil (cameraPosition) : la fenêtre est correcte en stéréo, sans passe de rendu en plus. */
  GLSL.LENS = /* glsl */ `
uniform vec3  uLensPos;   // centre du disque (monde)
uniform vec3  uLensN;     // normale du disque
uniform float uLensR;     // rayon
uniform float uLensOn;    // 0 fermée -> 1 ouverte
uniform vec3  uLightRatio;
float lensMask(vec3 wp){
  if (uLensOn < 0.001) return 0.0;
  vec3 rd = wp - cameraPosition;
  float den = dot(rd, uLensN);
  if (abs(den) < 1e-6) return 0.0;
  float t = dot(uLensPos - cameraPosition, uLensN) / den;
  if (t <= 0.0 || t >= 1.0) return 0.0;   // la lentille doit être entre l'œil et le point
  float d = distance(cameraPosition + rd * t, uLensPos);
  float r = uLensR * uLensOn;
  return 1.0 - smoothstep(r * 0.88, r, d);
}
`;
  RealmShift.GLSL = GLSL;

  /** Injecte du code dans les shaders d'un MeshStandardMaterial (via onBeforeCompile). */
  RealmShift.injectShader = function (shader, o) {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\n' + (o.vHead || ''))
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n' + (o.vBody || ''));
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\n' + (o.fHead || ''))
      .replace('#include <fog_fragment>', (o.fBody || '') + '\n' + (o.fFog || '#include <fog_fragment>'));
  };

  /** Uniformes propres à un matériau + uniformes partagés du système. */
  RealmShift.materialUniforms = function (mesh, sys, extra) {
    const ud = mesh.material.userData.realm;
    const own = Object.assign(
      { uDeform: { value: ud.deform }, uKind: { value: ud.kind }, uHeight: { value: ud.height } },
      extra || {}
    );
    mesh.material.userData.realmUniforms = own;
    return own;
  };

  /* ---------------------------------------------------------------------------
   *  Audio procédural (Web Audio) : vent, bourdon spectral, « whoosh » de transition
   * ------------------------------------------------------------------------- */
  class RealmAudio {
    constructor() { this.ctx = null; this.muted = false; }
    ensure() {
      if (!this.ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        const ctx = (this.ctx = new AC());
        this.master = ctx.createGain();
        this.master.gain.value = this.muted ? 0 : 0.55;
        this.master.connect(ctx.destination);
        // Bruits (blanc pour le whoosh, brun pour le vent)
        const len = ctx.sampleRate * 2;
        this.white = ctx.createBuffer(1, len, ctx.sampleRate);
        const brown = ctx.createBuffer(1, len, ctx.sampleRate);
        const w = this.white.getChannelData(0), b = brown.getChannelData(0);
        let last = 0;
        for (let i = 0; i < len; i++) {
          const x = Math.random() * 2 - 1;
          w[i] = x;
          last = (last + 0.02 * x) / 1.02;
          b[i] = last * 3.5;
        }
        const wind = ctx.createBufferSource();
        wind.buffer = brown; wind.loop = true;
        this.windF = ctx.createBiquadFilter(); this.windF.type = 'lowpass'; this.windF.frequency.value = 900;
        const windG = ctx.createGain(); windG.gain.value = 0.35;
        wind.connect(this.windF).connect(windG).connect(this.master);
        wind.start();
        // Bourdon du plan spectral
        this.droneG = ctx.createGain(); this.droneG.gain.value = 0;
        const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 420;
        [55, 82.41, 110.6].forEach((f, i) => {
          const o = ctx.createOscillator();
          o.type = i === 0 ? 'sawtooth' : 'sine';
          o.frequency.value = f; o.detune.value = (i - 1) * 7;
          o.connect(lp); o.start();
        });
        lp.connect(this.droneG).connect(this.master);
      }
      if (this.ctx.state === 'suspended') this.ctx.resume();
    }
    update(r) {
      if (!this.ctx) return;
      const t = this.ctx.currentTime;
      this.windF.frequency.setTargetAtTime(lerp(900, 240, r), t, 0.05);
      this.droneG.gain.setTargetAtTime(r * 0.12, t, 0.1);
    }
    whoosh(toSpectral, dur) {
      if (!this.ctx) return;
      const ctx = this.ctx, t = ctx.currentTime;
      const src = ctx.createBufferSource(); src.buffer = this.white;
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 2.5;
      bp.frequency.setValueAtTime(toSpectral ? 2800 : 160, t);
      bp.frequency.exponentialRampToValueAtTime(toSpectral ? 160 : 2800, t + dur);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.8, t + dur * 0.35);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      src.connect(bp).connect(g).connect(this.master);
      src.start(t); src.stop(t + dur + 0.1);
      const o = ctx.createOscillator(); o.type = 'triangle';
      o.frequency.setValueAtTime(toSpectral ? 440 : 110, t);
      o.frequency.exponentialRampToValueAtTime(toSpectral ? 110 : 440, t + dur);
      const og = ctx.createGain();
      og.gain.setValueAtTime(0.0001, t);
      og.gain.exponentialRampToValueAtTime(0.07, t + dur * 0.5);
      og.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(og).connect(this.master);
      o.start(t); o.stop(t + dur + 0.1);
    }
    setMuted(m) {
      this.muted = m;
      if (this.master) this.master.gain.value = m ? 0 : 0.55;
    }
  }

  /* ---------------------------------------------------------------------------
   *  HUD (écran) — injecté par JS pour garder les pages HTML courtes
   * ------------------------------------------------------------------------- */
  const HUD_CSS = `
#hud{position:fixed;top:12px;left:12px;width:330px;max-height:calc(100vh - 24px);overflow:auto;z-index:10;
  font:13px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;color:#e8f1ef;background:rgba(10,22,24,.78);
  border:1px solid rgba(138,255,224,.25);border-radius:10px;padding:12px 14px;backdrop-filter:blur(6px)}
#hud h1{font-size:15px;margin:0 0 4px}
#hud .desc{color:#b9cdc9;margin:0 0 10px}
#hud .desc b{color:#fff}
#hud button{font:inherit;cursor:pointer;border-radius:7px;border:1px solid #8affe0;background:#123533;color:#eafff9;padding:8px 10px;width:100%;font-weight:600}
#hud button:hover{background:#1b4a46}
#hud .row{display:flex;align-items:center;gap:8px;margin:7px 0}
#hud .row label{flex:0 0 112px;color:#b9cdc9}
#hud .row input[type=range]{flex:1}
#hud .row output{flex:0 0 38px;text-align:right;font-variant-numeric:tabular-nums}
#hud .checks{display:flex;flex-wrap:wrap;gap:4px 14px;margin:6px 0}
#hud .checks label{color:#b9cdc9;cursor:pointer}
#hud .status{display:flex;justify-content:space-between;margin:10px 0 4px;font-weight:600}
#hud .bar{height:6px;border-radius:3px;background:linear-gradient(90deg,#f0c27a,#8affe0);opacity:.25;position:relative}
#hud .bar i{position:absolute;inset:0 auto 0 0;width:0;background:linear-gradient(90deg,#f0c27a,#8affe0);border-radius:3px}
#hud .keys{color:#9fb5b1;font-size:12px;margin-top:10px;border-top:1px solid rgba(255,255,255,.08);padding-top:8px}
#hud kbd{background:#203b39;border-radius:4px;padding:0 5px;color:#fff}
#hud a{color:#8affe0}
#hud .sel{margin-top:6px;color:#ffd27a;min-height:1.4em}
#hud .toggle{position:absolute;top:8px;right:10px;width:auto;padding:0 6px;border:none;background:none;font-size:16px}
#hud.min > :not(h1):not(.toggle){display:none}
`;
  function buildHud(sys) {
    const cfg = RealmShift.config;
    const style = document.createElement('style');
    style.textContent = HUD_CSS;
    document.head.appendChild(style);
    const hud = document.createElement('div');
    hud.id = 'hud';
    hud.innerHTML = `
<button class="toggle" title="Réduire / agrandir">▾</button>
<h1>${cfg.title}</h1>
<p class="desc">${cfg.desc}</p>
<button id="btn-shift">Changer de plan</button>
<div class="status"><span id="realm-name">Plan matériel</span><span id="realm-pct">0 %</span></div>
<div class="bar"><i id="realm-bar"></i></div>
<div class="row"><label>Durée (s)</label><input id="rng-dur" type="range" min="0.3" max="5" step="0.1"><output id="out-dur"></output></div>
<div class="row"><label>Déformation</label><input id="rng-str" type="range" min="0" max="2" step="0.05"><output id="out-str"></output></div>
<div class="row"><label>Teinte</label><input id="rng-tint" type="range" min="0" max="1" step="0.05"><output id="out-tint"></output></div>
<div class="checks">
  <label><input id="chk-env" type="checkbox" checked> Ciel / brouillard / lumières</label>
  <label><input id="chk-veil" type="checkbox" checked> Voile (vignette)</label>
  <label><input id="chk-motes" type="checkbox" checked> Particules</label>
  <label><input id="chk-audio" type="checkbox" checked> Son</label>
</div>
<div class="sel" id="sel-name"></div>
<div class="keys">
  <kbd>R</kbd> / <kbd>Espace</kbd> changer de plan · <kbd>ZQSD</kbd>/<kbd>WASD</kbd> se déplacer ·
  glisser pour regarder · clic = sélectionner · maintenir <kbd>T</kbd> = viser, relâcher = se téléporter<br>
  VR : <b>A / X</b> changer de plan · gâchette sélectionner · stick gauche avancer ·
  stick droit : gauche/droite tourner, <b>vers l'avant viser puis relâcher = téléportation</b>
</div>`;
    document.body.appendChild(hud);
    const $ = (id) => document.getElementById(id);
    hud.querySelector('.toggle').addEventListener('click', (e) => {
      hud.classList.toggle('min');
      e.currentTarget.textContent = hud.classList.contains('min') ? '▸' : '▾';
    });
    $('btn-shift').addEventListener('click', (e) => { sys.toggle(); e.currentTarget.blur(); });
    const bindRange = (id, out, get, set, fmt) => {
      const r = $(id), o = $(out);
      r.value = get(); o.textContent = fmt(get());
      r.addEventListener('input', () => { set(parseFloat(r.value)); o.textContent = fmt(get()); });
    };
    bindRange('rng-dur', 'out-dur', () => sys.duration, (v) => (sys.duration = v), (v) => v.toFixed(1));
    bindRange('rng-str', 'out-str', () => sys.uniforms.uStrength.value, (v) => (sys.uniforms.uStrength.value = v), (v) => v.toFixed(2));
    bindRange('rng-tint', 'out-tint', () => sys.uniforms.uTintAmt.value, (v) => (sys.uniforms.uTintAmt.value = v), (v) => v.toFixed(2));
    $('chk-env').addEventListener('change', (e) => (sys.envOn = e.target.checked));
    $('chk-veil').addEventListener('change', (e) => (sys.veil.visible = e.target.checked));
    $('chk-motes').addEventListener('change', (e) => (sys.motes.visible = e.target.checked));
    $('chk-audio').addEventListener('change', (e) => { sys.audio.ensure(); sys.audio.setMuted(!e.target.checked); });
    return { name: $('realm-name'), pct: $('realm-pct'), bar: $('realm-bar'), sel: $('sel-name'), audio: $('chk-audio') };
  }

  /* ---------------------------------------------------------------------------
   *  Ciel en dégradé (ShaderMaterial) — sortie directement en espace d'affichage
   * ------------------------------------------------------------------------- */
  function makeSky(sys) {
    const P = PALETTE;
    const mat = new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, fog: false,
      uniforms: {
        uRealm: sys.uniforms.uRealm, uTime: sys.uniforms.uTime, uEnv: sys.envUniform,
        uLensPos: sys.uniforms.uLensPos, uLensN: sys.uniforms.uLensN, uLensR: sys.uniforms.uLensR, uLensOn: sys.uniforms.uLensOn,
        uMTop: { value: srgbVec(P.material.skyTop) }, uMBot: { value: srgbVec(P.material.skyBottom) },
        uSTop: { value: srgbVec(P.spectral.skyTop) }, uSBot: { value: srgbVec(P.spectral.skyBottom) },
      },
      vertexShader: /* glsl */ `
varying vec3 vDir; varying vec3 vWorld;
void main(){
  vDir = position;
  vWorld = (modelMatrix * vec4(position, 1.0)).xyz;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`,
      fragmentShader: /* glsl */ `
uniform float uRealm; uniform float uTime; uniform float uEnv;
uniform vec3 uMTop, uMBot, uSTop, uSBot;
varying vec3 vDir; varying vec3 vWorld;
${GLSL.NOISE}
${GLSL.LENS}
void main(){
  vec3 d = normalize(vDir);
  float h = clamp(d.y * 0.5 + 0.5, 0.0, 1.0);
  vec3 m = mix(uMBot, uMTop, smoothstep(0.48, 0.9, h));
  float sun = pow(max(dot(d, normalize(vec3(-0.45, 0.42, -0.78))), 0.0), 350.0);
  m += vec3(1.0, 0.9, 0.7) * (sun * 2.0 + pow(max(dot(d, normalize(vec3(-0.45, 0.42, -0.78))), 0.0), 12.0) * 0.18);
  vec3 s = mix(uSBot, uSTop, smoothstep(0.45, 0.85, h));
  float sw = rNoise(vec3(d.x * 4.0 + uTime * 0.05, d.y * 7.0 - uTime * 0.03, d.z * 4.0));
  float sw2 = rNoise(vec3(d.x * 11.0, d.y * 15.0 + uTime * 0.08, d.z * 11.0));
  s += vec3(0.25, 0.75, 0.68) * smoothstep(0.55, 0.85, sw) * 0.22 * (1.0 - h * 0.6);
  s += vec3(0.6, 1.0, 0.95) * smoothstep(0.86, 0.95, sw2) * 0.25 * smoothstep(0.5, 0.8, h);
  float lm = lensMask(vWorld);
  float rr = mix(uRealm * uEnv, 1.0 - uRealm, lm);   // dans la fenêtre : l'autre plan
  vec3 col = mix(m, s, rr) + vec3(0.6, 1.0, 0.9) * lm * (1.0 - lm) * 2.0;
  gl_FragColor = vec4(col, 1.0);
}`,
    });
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(300, 48, 24), mat);
    mesh.renderOrder = -10;
    mesh.frustumCulled = false;
    return mesh;
  }

  /* Particules flottantes : poussière dorée (matériel) / lucioles spectrales */
  function makeMotes(sys) {
    const N = 700, rand = mulberry32(99);
    const pos = new Float32Array(N * 3), seed = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      pos[i * 3] = (rand() - 0.5) * 70; pos[i * 3 + 1] = rand() * 14; pos[i * 3 + 2] = (rand() - 0.5) * 70;
      seed[i] = rand();
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
    const mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
      uniforms: { uRealm: sys.uniforms.uRealm, uTime: sys.uniforms.uTime },
      vertexShader: /* glsl */ `
attribute float aSeed; uniform float uTime; uniform float uRealm; varying float vA;
void main(){
  vec3 p = position;
  p.y = mod(p.y + uTime * (0.15 + aSeed * 0.35) * (0.4 + uRealm), 14.0);
  p.x += sin(uTime * 0.6 + aSeed * 20.0) * 0.6;
  p.z += cos(uTime * 0.5 + aSeed * 17.0) * 0.6;
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_PointSize = mix(2.0, 5.5, uRealm) * (12.0 / max(-mv.z, 0.5));
  gl_Position = projectionMatrix * mv;
  vA = mix(0.16, 0.9, uRealm) * smoothstep(0.0, 1.5, p.y) * smoothstep(14.0, 11.0, p.y);
}`,
      fragmentShader: /* glsl */ `
uniform float uRealm; varying float vA;
void main(){
  float d = length(gl_PointCoord - 0.5);
  float a = smoothstep(0.5, 0.0, d) * vA;
  gl_FragColor = vec4(mix(vec3(1.0, 0.85, 0.6), vec3(0.45, 1.0, 0.9), uRealm) * a, a);
}`,
    });
    const pts = new THREE.Points(geo, mat);
    pts.frustumCulled = false;
    return pts;
  }

  /* Voile attaché à la tête : vignette colorée pendant la transition.
     Fonctionne en WebXR (contrairement à un post-traitement plein écran). */
  function makeVeil(sys) {
    const mat = new THREE.ShaderMaterial({
      side: THREE.BackSide, transparent: true, depthTest: false, depthWrite: false, fog: false,
      uniforms: { uRealm: sys.uniforms.uRealm, uPulse: sys.uniforms.uPulse, uTime: sys.uniforms.uTime },
      vertexShader: /* glsl */ `
varying vec3 vDir;
void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `
uniform float uRealm; uniform float uPulse; uniform float uTime; varying vec3 vDir;
${GLSL.NOISE}
void main(){
  float fwd = dot(vDir, vec3(0.0, 0.0, -1.0));
  float edge = smoothstep(0.95, 0.35, fwd);
  float n = rNoise(vDir * 6.0 + vec3(0.0, 0.0, uTime * 1.5));
  float a = edge * (uPulse * (0.65 + 0.35 * n) + uRealm * 0.22);
  vec3 col = mix(vec3(1.0, 0.72, 0.35), vec3(0.2, 0.95, 0.8), uRealm);
  gl_FragColor = vec4(col * (0.6 + 0.6 * n), clamp(a, 0.0, 0.92));
}`,
    });
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(0.35, 32, 16), mat);
    mesh.renderOrder = 1000;
    mesh.frustumCulled = false;
    return mesh;
  }

  /* ---------------------------------------------------------------------------
   *  Système principal : état du plan + transition temporisée
   * ------------------------------------------------------------------------- */
  AFRAME.registerSystem('realm', {
    schema: { duration: { default: 0 }, strength: { default: 1 } },

    init() {
      const cfg = RealmShift.config;
      RealmShift.sys = this;
      this.duration = this.data.duration || cfg.duration;
      this.uniforms = {
        uRealm: { value: 0 }, uPulse: { value: 0 }, uTime: { value: 0 },
        uStrength: { value: this.data.strength }, uTintAmt: { value: 1 },
        // fenêtre sur l'autre plan (fermée par défaut ; utilisée par les protos C et D)
        uLensPos: { value: new THREE.Vector3() }, uLensN: { value: new THREE.Vector3(0, 0, 1) },
        uLensR: { value: 0.15 }, uLensOn: { value: 0 },
        // rapport « lumière de l'autre plan / lumière du plan courant », pour éclairer
        // correctement ce qu'on voit dans la fenêtre (les lumières de la scène sont celles du plan courant)
        uLightRatio: { value: new THREE.Vector3(1, 1, 1) },
      };
      if (cfg.extraUniforms) Object.assign(this.uniforms, cfg.extraUniforms());
      this.envUniform = { value: 1 };
      this.envOn = true;
      this.target = 0;      // plan visé
      this.progress = 0;    // avancement linéaire 0..1
      this.value = 0;       // avancement lissé (easing)
      this.moving = false;
      this.meshes = [];
      this.audio = new RealmAudio();
      this._v = new THREE.Vector3();

      // Brouillard + lumières créés ici pour être présents avant la compilation des shaders
      const P = PALETTE;
      this.col = {};
      for (const k of ['fog', 'sun', 'hemiSky', 'hemiGround']) {
        this.col[k] = [new THREE.Color(P.material[k]), new THREE.Color(P.spectral[k])];
      }
      const o3d = this.el.object3D;
      o3d.fog = this.fog = new THREE.FogExp2(P.material.fog, P.material.fogDensity);
      this.hemi = new THREE.HemisphereLight(P.material.hemiSky, P.material.hemiGround, P.material.hemiI);
      this.sun = new THREE.DirectionalLight(P.material.sun, P.material.sunI);
      this.sun.position.set(-9, 8.5, -15.6);
      o3d.add(this.hemi, this.sun);

      if (this.el.hasLoaded) this.setup();
      else this.el.addEventListener('loaded', () => this.setup());
    },

    setup() {
      const cfg = RealmShift.config;
      this.sky = makeSky(this);
      this.motes = makeMotes(this);
      this.el.object3D.add(this.sky, this.motes);
      this.cameraEl = this.el.querySelector('[camera]');
      this.veil = makeVeil(this);
      // attaché à la caméra THREE elle-même : en WebXR c'est elle qui reçoit la pose du casque
      (this.cameraEl.getObject3D('camera') || this.cameraEl.object3D).add(this.veil);
      this.hud = buildHud(this);
      if (cfg.hud) cfg.hud(document.getElementById('hud'), this);
      this.setupInput();
      this.setupVrPanel();
      if (cfg.init) cfg.init(this);
    },

    setupInput() {
      window.addEventListener('keydown', (e) => {
        if (e.target && e.target.tagName === 'INPUT') return;
        if (e.code === 'KeyR' || e.code === 'Space') { e.preventDefault(); this.toggle(); }
        if (e.code === 'KeyM') { this.hud.audio.click(); }
      });
      const wake = () => this.audio.ensure();
      window.addEventListener('pointerdown', wake);
      this.el.addEventListener('enter-vr', wake);
      for (const id of ['left-hand', 'right-hand']) {
        const hand = document.getElementById(id);
        if (!hand) continue;
        for (const ev of ['abuttondown', 'xbuttondown']) hand.addEventListener(ev, () => this.toggle());
      }
    },

    /* Petit panneau d'aide attaché à la manette gauche (visible en VR seulement) */
    setupVrPanel() {
      const left = document.getElementById('left-hand');
      if (!left) return;
      const panel = document.createElement('a-entity');
      panel.setAttribute('position', '0 0.06 -0.08');
      panel.setAttribute('rotation', '-50 0 0');
      panel.setAttribute('visible', false);
      panel.innerHTML = `
<a-plane width="0.2" height="0.085" color="#0b1f22" opacity="0.8" material="shader: flat; transparent: true"></a-plane>
<a-entity position="0 0 0.002" text="value: ; align: center; width: 0.19; color: #e8fff9; wrapCount: 30"></a-entity>`;
      left.appendChild(panel);
      this.vrPanel = panel;
      this.el.addEventListener('enter-vr', () => panel.setAttribute('visible', true));
      this.el.addEventListener('exit-vr', () => panel.setAttribute('visible', false));
    },

    updateVrText() {
      if (!this.vrPanel) return;
      const t = this.vrPanel.children[1];
      if (!t) return;
      const name = this.target ? 'SPECTRAL' : 'MATERIEL';
      t.setAttribute('text', 'value', `Plan : ${name}\nA/X : changer de plan\nGachette : selectionner\nStick G : avancer / D : tourner\nStick D en avant : teleport`);
    },

    /** Lumière approximative (soleil + ciel) pour un niveau de plan x, en linéaire. */
    lightAt(x, out) {
      const P = PALETTE, c = this.col;
      const sun = (this._ls || (this._ls = new THREE.Color())).lerpColors(c.sun[0], c.sun[1], x)
        .multiplyScalar(lerp(P.material.sunI, P.spectral.sunI, x));
      return out.lerpColors(c.hemiSky[0], c.hemiSky[1], x)
        .multiplyScalar(lerp(P.material.hemiI, P.spectral.hemiI, x)).add(sun);
    },
    updateLightRatio(cur, other) {
      const a = this.lightAt(cur, this._la || (this._la = new THREE.Color()));
      const b = this.lightAt(other, this._lb || (this._lb = new THREE.Color()));
      const f = (o, c) => clamp(Math.pow(o / Math.max(c, 1e-3), 1 / 2.2), 0.25, 4); // en espace d'affichage
      this.uniforms.uLightRatio.value.set(f(b.r, a.r), f(b.g, a.g), f(b.b, a.b));
    },

    /** Demande la bascule vers l'autre plan. Retourne false si refusé (verrou).
        En multi-utilisateurs, la demande part au serveur, qui rappelle shiftTo(). */
    toggle() {
      const cfg = RealmShift.config;
      if (cfg.lock && this.moving) return false;
      const to = this.target === 1 ? 0 : 1;
      if (cfg.requestShift) { cfg.requestShift(to); return true; }
      return this.shiftTo(to);
    },

    /** Lance la transition vers le plan `to` (0 ou 1). */
    shiftTo(to) {
      const cfg = RealmShift.config;
      if (to === this.target) return false;
      this.target = to;
      this.moving = true;
      this.audio.ensure();
      this.audio.whoosh(this.target === 1, this.duration * Math.abs(this.target - this.progress));
      this.el.emit('realm-shift-start', { to: this.target });
      if (cfg.onShiftStart) cfg.onShiftStart(this, this.target);
      this.updateVrText();
      return true;
    },

    /** Enregistre un mesh du décor et laisse le prototype patcher son matériau. */
    register(mesh) {
      this.meshes.push(mesh);
      const cfg = RealmShift.config;
      if (cfg.patch) cfg.patch(mesh, this);
    },

    tick(time, dtMs) {
      const cfg = RealmShift.config;
      // durée réelle respectée même à bas FPS (on ne borne que les gros à-coups)
      const dt = Math.min(dtMs || 16, 250) / 1000;
      const u = this.uniforms;
      u.uTime.value = time / 1000;

      // Avancement linéaire vers la cible (interruptible : repart de l'état courant)
      if (this.progress !== this.target) {
        const step = dt / Math.max(this.duration, 0.05);
        this.progress = this.target > this.progress
          ? Math.min(this.target, this.progress + step)
          : Math.max(this.target, this.progress - step);
        if (this.progress === this.target) {
          this.moving = false;
          this.el.emit('realm-shift-end', { to: this.target });
          if (cfg.onShiftEnd) cfg.onShiftEnd(this, this.target);
        }
      }
      this.value = ease.inOutCubic(this.progress);
      u.uRealm.value = this.value;
      u.uPulse.value = Math.sin(Math.PI * this.progress);

      // Environnement
      const e = this.envOn ? this.value : 0;
      this.envUniform.value = this.envOn ? 1 : 0;
      const P = PALETTE, c = this.col;
      this.fog.color.lerpColors(c.fog[0], c.fog[1], e);
      this.fog.density = lerp(P.material.fogDensity, P.spectral.fogDensity, e);
      this.hemi.color.lerpColors(c.hemiSky[0], c.hemiSky[1], e);
      this.hemi.groundColor.lerpColors(c.hemiGround[0], c.hemiGround[1], e);
      this.hemi.intensity = lerp(P.material.hemiI, P.spectral.hemiI, e);
      this.sun.color.lerpColors(c.sun[0], c.sun[1], e);
      this.sun.intensity = lerp(P.material.sunI, P.spectral.sunI, e);
      if (u.uLensOn.value > 0) this.updateLightRatio(e, 1 - this.value);
      if (this.sky && this.el.camera) {
        this.el.camera.getWorldPosition(this._v);
        this.sky.position.copy(this._v);
      }

      this.audio.update(this.value);

      if (this.hud) {
        const name = this.progress === 1 ? 'Plan spectral' : this.progress === 0 ? 'Plan matériel'
          : this.target ? 'Vers le plan spectral…' : 'Vers le plan matériel…';
        if (this.hud.name.textContent !== name) this.hud.name.textContent = name;
        this.hud.pct.textContent = Math.round(this.value * 100) + ' %';
        this.hud.bar.style.width = this.value * 100 + '%';
      }
      if (!this._vrTextInit && this.vrPanel) { this._vrTextInit = true; this.updateVrText(); }

      if (cfg.tick) cfg.tick(this, time, dt);
    },
  });

  /* ---------------------------------------------------------------------------
   *  Géométries subdivisées (nécessaire pour déformer dans le vertex shader)
   * ------------------------------------------------------------------------- */
  function makeGeometry(shape, s) {
    let g;
    switch (shape) {
      case 'ground':
        g = new THREE.PlaneGeometry(110, 110, 110, 110);
        g.rotateX(-Math.PI / 2);
        return g;
      case 'box':
        g = new THREE.BoxGeometry(s.x, s.y, s.z,
          Math.max(2, Math.round(s.x * 3)), Math.max(4, Math.round(s.y * 4)), Math.max(2, Math.round(s.z * 3)));
        break;
      case 'cylinder':
        g = new THREE.CylinderGeometry(s.x, s.z || s.x, s.y, 16, Math.max(6, Math.round(s.y * 4)));
        break;
      case 'cone':
        g = new THREE.ConeGeometry(s.x, s.y, 14, Math.max(6, Math.round(s.y * 4)));
        break;
      case 'sphere':
        g = new THREE.SphereGeometry(s.x, 20, 14);
        break;
      case 'ico':
        g = new THREE.IcosahedronGeometry(s.x, 2);
        g.scale(1, s.y || 1, 1);
        break;
      case 'octa':
        g = new THREE.OctahedronGeometry(s.x, 1);
        g.scale(1, s.y || 1, 1);
        break;
      case 'dodeca':
        g = new THREE.DodecahedronGeometry(s.x, 1);
        g.scale(1, s.y || 1, 1);
        break;
      case 'arch':
        g = new THREE.TorusGeometry(s.x, s.z, 10, 40, Math.PI);
        return g; // déjà posé sur y = 0
      case 'knot':
        g = new THREE.TorusKnotGeometry(s.x, s.z, 160, 20);
        break;
      default:
        g = new THREE.BoxGeometry(1, 1, 1, 3, 4, 3);
    }
    g.computeBoundingBox();
    g.translate(0, -g.boundingBox.min.y, 0); // base posée sur y = 0
    return g;
  }

  /* ---------------------------------------------------------------------------
   *  Composant `prop` : un objet du décor
   * ------------------------------------------------------------------------- */
  AFRAME.registerComponent('prop', {
    schema: {
      shape: { default: 'box' },
      size: { type: 'vec3', default: { x: 1, y: 1, z: 1 } },
      color: { type: 'color', default: '#999999' },
      rough: { default: 0.85 },
      metal: { default: 0 },
      emissive: { type: 'color', default: '#000000' },
      glow: { default: 0 },
      deform: { default: 1 },
      seed: { default: 0 },
      exclusive: { default: 'none', oneOf: ['none', 'material', 'spectral'] },
    },
    init() {
      const d = this.data;
      const geo = makeGeometry(d.shape, d.size);
      geo.computeBoundingBox();
      geo.computeBoundingSphere();
      geo.boundingSphere.radius *= 1.6; // marge : les déformations GPU ne sont pas connues du CPU
      const mat = new THREE.MeshStandardMaterial({
        color: d.color, roughness: d.rough, metalness: d.metal, flatShading: true,
        emissive: new THREE.Color(d.emissive).multiplyScalar(d.glow),
      });
      if (d.exclusive !== 'none') mat.side = THREE.DoubleSide;
      mat.userData.baseEmissive = mat.emissive.clone();
      mat.userData.realm = {
        deform: d.deform,
        kind: d.shape === 'ground' ? 1 : 0,
        height: d.shape === 'ground' ? 1 : Math.max(0.1, geo.boundingBox.max.y),
        seed: d.seed,
        exclusive: { none: 0, material: 1, spectral: 2 }[d.exclusive],
        el: this.el,
      };
      const mesh = new THREE.Mesh(geo, mat);
      this.el.setObject3D('mesh', mesh);
      this.el.sceneEl.systems.realm.register(mesh);
    },
  });

  /* ---------------------------------------------------------------------------
   *  Sélection
   * ------------------------------------------------------------------------- */
  const HL_MAT = new THREE.Color('#ffc861'), HL_SPEC = new THREE.Color('#5fffd8');

  AFRAME.registerComponent('selectable', {
    schema: { label: { default: 'Objet' } },
    init() {
      this.el.classList.add('selectable');
      this.hover = 0;
      this.isHover = false;
      this.tmp = new THREE.Color();
      this.el.addEventListener('mouseenter', () => (this.isHover = true));
      this.el.addEventListener('mouseleave', () => (this.isHover = false));
      this.el.addEventListener('click', () => {
        if (this.el.is('realm-hidden')) return;
        const sel = this.el.sceneEl.systems.selection;
        const next = sel.selected === this.el ? null : this.el;
        const cfg = RealmShift.config;
        if (cfg.requestSelect) cfg.requestSelect(next);
        else sel.select(next);
      });
    },
    tick(t, dt) {
      const mesh = this.el.getObject3D('mesh');
      if (!mesh) return;
      const hov = this.isHover && !this.el.is('realm-hidden') ? 1 : 0;
      this.hover += (hov - this.hover) * Math.min(1, (dt || 16) / 90);
      const isSel = this.el.sceneEl.systems.selection.selected === this.el ? 1 : 0;
      const realm = this.el.sceneEl.systems.realm.value;
      const k = this.hover * 0.22 + isSel * (0.3 + 0.12 * Math.sin(t * 0.006));
      this.tmp.lerpColors(HL_MAT, HL_SPEC, realm).multiplyScalar(k);
      mesh.material.emissive.copy(mesh.material.userData.baseEmissive).add(this.tmp);
    },
  });

  AFRAME.registerSystem('selection', {
    init() {
      this.selected = null;
      this.box = new THREE.Box3();
      this.v = new THREE.Vector3();
      this.c = new THREE.Vector3();
      this.ring = new THREE.Mesh(
        new THREE.TorusGeometry(1, 0.035, 8, 64),
        new THREE.MeshBasicMaterial({ color: '#ffc861', transparent: true, opacity: 0.9, fog: false, depthWrite: false })
      );
      this.ring.rotation.x = -Math.PI / 2;
      this.ring.visible = false;
      this.el.object3D.add(this.ring);
      this.label = document.createElement('a-entity');
      this.label.setAttribute('text', { value: '', align: 'center', width: 6, color: '#ffffff', side: 'double', baseline: 'bottom' });
      this.label.setAttribute('visible', false);
      this.el.appendChild(this.label);
    },
    select(el) {
      this.selected = el;
      const hudSel = document.getElementById('sel-name');
      if (!el) {
        this.ring.visible = false;
        this.label.setAttribute('visible', false);
        if (hudSel) hudSel.textContent = '';
        this.el.emit('selection-changed', { el: null });
        return;
      }
      const name = el.getAttribute('selectable').label;
      this.label.setAttribute('text', 'value', name);
      this.label.setAttribute('visible', true);
      if (hudSel) hudSel.textContent = 'Sélection : ' + name;
      this.box.setFromObject(el.object3D);
      this.box.getCenter(this.c);
      this.box.getSize(this.v);
      this.ring.position.set(this.c.x, this.box.min.y + 0.03, this.c.z);
      const r = Math.max(this.v.x, this.v.z) * 0.6 + 0.25;
      this.ring.scale.set(r, r, r);
      this.ring.visible = true;
      this.label.object3D.position.set(this.c.x, this.box.max.y + 0.35, this.c.z);
      this.el.emit('selection-changed', { el });
    },
    tick(t) {
      if (!this.selected) return;
      const realm = this.el.systems.realm.value;
      this.ring.material.color.lerpColors(HL_MAT, HL_SPEC, realm);
      this.ring.rotation.z = t * 0.0006;
      this.ring.material.opacity = 0.65 + 0.25 * Math.sin(t * 0.005);
      const cam = this.el.camera;
      if (cam) {
        cam.getWorldPosition(this.v);
        const p = this.label.object3D.position;
        this.label.object3D.rotation.set(0, Math.atan2(this.v.x - p.x, this.v.z - p.z), 0);
      }
    },
  });

  /* ---------------------------------------------------------------------------
   *  Décor procédural : une place en ruine, piliers, arches, arbres, cristaux…
   * ------------------------------------------------------------------------- */
  AFRAME.registerComponent('realm-world', {
    init() {
      const rand = mulberry32(7);
      let seed = 1, oid = 0;
      const add = (spec) => {
        const e = document.createElement('a-entity');
        e.setAttribute('position', spec.pos || { x: 0, y: 0, z: 0 });
        if (spec.rot) e.setAttribute('rotation', spec.rot);
        const p = Object.assign({ seed: seed++ }, spec.prop);
        e.setAttribute('prop', p);
        // identifiant stable, partagé par tous les clients (même ordre de construction)
        e.dataset.oid = 'o' + oid++ + ':' + { none: 'n', material: 'm', spectral: 's' }[p.exclusive || 'none'];
        if (spec.label) e.setAttribute('selectable', { label: spec.label });
        e.realmSpec = spec; // garde la description (position…) pour les prototypes
        this.el.appendChild(e);
        return e;
      };
      const deg = THREE.MathUtils.radToDeg;

      // Sol
      add({ prop: { shape: 'ground', color: '#8d7c5b', rough: 1, deform: 1 } });
      // Dalle centrale + relique
      add({ prop: { shape: 'cylinder', size: { x: 4, y: 0.25, z: 4.2 }, color: '#b9ab8f', deform: 0.1 }, label: 'Dalle centrale' });
      add({ pos: { x: 0, y: 0.25, z: 0 }, prop: { shape: 'box', size: { x: 1.1, y: 1.1, z: 1.1 }, color: '#a89b80', deform: 0.6 }, label: 'Piédestal' });
      add({ pos: { x: 0, y: 1.45, z: 0 }, prop: { shape: 'knot', size: { x: 0.55, y: 1, z: 0.17 }, color: '#d4a62a', metal: 0.3, rough: 0.4, emissive: '#d4a62a', glow: 0.15, deform: 1.2 }, label: 'Relique' });

      // Cercle de piliers (une ouverture vers -z)
      for (let i = 0; i < 10; i++) {
        const a = Math.PI + (i + 0.5) * ((Math.PI * 2) / 10);
        const broken = i % 3 === 1;
        const h = broken ? 1.4 + rand() * 1.2 : 4 + rand() * 1.8;
        add({
          pos: { x: Math.sin(a) * 9, y: 0, z: Math.cos(a) * 9 },
          prop: { shape: 'cylinder', size: { x: 0.45, y: h, z: 0.5 }, color: '#cbbfa6', deform: 1 },
          label: broken ? 'Pilier brisé' : 'Pilier',
        });
        if (!broken) {
          add({ pos: { x: Math.sin(a) * 9, y: h, z: Math.cos(a) * 9 }, rot: { x: 0, y: deg(a), z: 0 },
            prop: { shape: 'box', size: { x: 1.3, y: 0.35, z: 1.3 }, color: '#bdb196', deform: 0.8 } });
        }
      }
      // Arches
      for (let i = 0; i < 3; i++) {
        const a = 0.6 + i * 2.1;
        add({ pos: { x: Math.sin(a) * 15, y: 0, z: Math.cos(a) * 15 }, rot: { x: 0, y: deg(a) + 90, z: 0 },
          prop: { shape: 'arch', size: { x: 2.3, y: 1, z: 0.38 }, color: '#a99b81', deform: 1 }, label: 'Arche' });
      }
      // Murailles en ruine
      for (let i = 0; i < 5; i++) {
        const a = 1.0 + i * 1.15 + rand() * 0.3;
        const r = 21 + rand() * 3;
        add({ pos: { x: Math.sin(a) * r, y: 0, z: Math.cos(a) * r }, rot: { x: 0, y: deg(a), z: 0 },
          prop: { shape: 'box', size: { x: 4 + rand() * 2, y: 1.6 + rand() * 1.6, z: 0.6 }, color: '#9c8f78', deform: 0.9 }, label: 'Muraille' });
      }
      // Escalier menant à une plateforme
      for (let i = 0; i < 6; i++) {
        add({ pos: { x: 11 + i * 0.75, y: 0, z: -8 }, prop: { shape: 'box', size: { x: 0.75, y: 0.3 * (i + 1), z: 2.2 }, color: '#b3a68a', deform: 0.5 } });
      }
      add({ pos: { x: 16.4, y: 0, z: -8 }, prop: { shape: 'box', size: { x: 3, y: 1.8, z: 3 }, color: '#a89b80', deform: 0.5 }, label: 'Plateforme' });
      add({ pos: { x: 16.4, y: 1.8, z: -8 }, prop: { shape: 'octa', size: { x: 0.45, y: 2.4, z: 1 }, color: '#86c5e8', rough: 0.2, emissive: '#5fb4e0', glow: 0.25, deform: 1.3 }, label: 'Grand cristal' });

      // Arbres
      for (let i = 0; i < 14; i++) {
        const a = rand() * Math.PI * 2, r = 17 + rand() * 12;
        const x = Math.sin(a) * r, z = Math.cos(a) * r;
        const h = 2 + rand() * 1.5;
        add({ pos: { x, y: 0, z }, prop: { shape: 'cylinder', size: { x: 0.22, y: h, z: 0.32 }, color: '#6b4a2f', deform: 1.2 }, label: 'Tronc' });
        add({ pos: { x, y: h - 0.4, z }, prop: { shape: 'ico', size: { x: 1.1 + rand() * 0.6, y: 1.15, z: 1 }, color: rand() > 0.5 ? '#5f8f3e' : '#6f9a45', deform: 1.2 }, label: 'Feuillage' });
      }
      // Rochers
      for (let i = 0; i < 12; i++) {
        const a = rand() * Math.PI * 2, r = 5 + rand() * 18;
        add({ pos: { x: Math.sin(a) * r, y: -0.1, z: Math.cos(a) * r }, rot: { x: 0, y: rand() * 360, z: 0 },
          prop: { shape: 'dodeca', size: { x: 0.4 + rand() * 0.7, y: 0.65, z: 1 }, color: '#7d776d', deform: 0.9 }, label: 'Rocher' });
      }
      // Cristaux
      for (let i = 0; i < 7; i++) {
        const a = rand() * Math.PI * 2, r = 4.5 + rand() * 9;
        add({ pos: { x: Math.sin(a) * r, y: 0, z: Math.cos(a) * r }, rot: { x: (rand() - 0.5) * 20, y: rand() * 360, z: (rand() - 0.5) * 20 },
          prop: { shape: 'octa', size: { x: 0.22 + rand() * 0.15, y: 2.2, z: 1 }, color: '#7fb3d5', rough: 0.25, emissive: '#4fa3d9', glow: 0.3, deform: 1.3 }, label: 'Cristal' });
      }

      if (RealmShift.config.extraWorld) RealmShift.config.extraWorld(add, rand, this.el);
    },
  });

  /* ---------------------------------------------------------------------------
   *  Déplacement VR : stick gauche = marche (direction du regard), stick droit = rotation par crans
   * ------------------------------------------------------------------------- */
  AFRAME.registerComponent('xr-locomotion', {
    schema: { speed: { default: 2.6 }, snap: { default: 30 } },
    init() {
      this.move = { x: 0, y: 0 };
      this.turnReady = true;
      this.dir = new THREE.Vector3();
      this.head = new THREE.Vector3();
      const left = document.getElementById('left-hand');
      const right = document.getElementById('right-hand');
      if (left) left.addEventListener('thumbstickmoved', (e) => { this.move.x = e.detail.x; this.move.y = e.detail.y; });
      if (right) right.addEventListener('thumbstickmoved', (e) => this.onTurn(e.detail.x));
    },
    onTurn(x) {
      if (Math.abs(x) < 0.3) { this.turnReady = true; return; }
      if (!this.turnReady || Math.abs(x) < 0.75) return;
      this.turnReady = false;
      const ang = THREE.MathUtils.degToRad(-Math.sign(x) * this.data.snap);
      const rig = this.el.object3D;
      const cam = this.el.sceneEl.camera;
      cam.getWorldPosition(this.head);
      // rotation autour de la tête de l'utilisateur et non de l'origine du rig
      const dx = rig.position.x - this.head.x, dz = rig.position.z - this.head.z;
      const c = Math.cos(ang), s = Math.sin(ang);
      rig.position.x = this.head.x + dx * c + dz * s;
      rig.position.z = this.head.z - dx * s + dz * c;
      rig.rotation.y += ang;
    },
    tick(t, dtMs) {
      if (RealmShift.moveMode === 'teleport') return;
      const { x, y } = this.move;
      if (Math.hypot(x, y) < 0.15) return;
      const cam = this.el.sceneEl.camera;
      if (!cam) return;
      cam.getWorldDirection(this.dir);
      this.dir.y = 0;
      if (this.dir.lengthSq() < 1e-6) return;
      this.dir.normalize();
      const dt = Math.min(dtMs, 60) / 1000;
      const sp = this.data.speed * dt;
      const p = this.el.object3D.position;
      // avant/arrière (stick y négatif = avant) + pas de côté
      p.x += (-y * this.dir.x - x * this.dir.z) * sp;
      p.z += (-y * this.dir.z + x * this.dir.x) * sp;
    },
  });
})();
