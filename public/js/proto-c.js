/* =============================================================================
 *  Prototype C — MORPHING vers une géométrie spectrale + objets propres à un plan
 *
 *  Principe : chaque objet possède DEUX formes. La forme spectrale est stockée
 *  dans un attribut de sommet `aSpectral` (ici générée procéduralement en JS ;
 *  en production elle viendrait d'une « shape key » / morph target Blender
 *  exportée en glTF). Chaque sommet a aussi un retard `aDelay` : la base d'un
 *  pilier bascule avant son sommet, le sol ondule du centre vers l'extérieur,
 *  les objets proches du joueur partent avant les objets lointains.
 *
 *  En plus : des objets n'existent que dans un plan et apparaissent /
 *  disparaissent par dissolution (bruit + bord incandescent). Ils ne sont
 *  sélectionnables que dans leur plan.
 *
 *  Choix de design : transition VERROUILLÉE (pas de demi-tour en cours).
 * ============================================================================= */
(function () {
  const THREE = AFRAME.THREE;
  const { GLSL, injectShader, materialUniforms, util } = RealmShift;
  const { vnoise, hash3, mulberry32, clamp } = util;

  const tmpV = new THREE.Vector3(), camV = new THREE.Vector3();
  const exclusives = [];

  /* --- Construction de la forme spectrale (fonction pure de la position :
         les sommets dupliqués restent soudés, pas de fissures) --- */
  function buildSpectral(mesh) {
    const ud = mesh.material.userData.realm;
    const geo = mesh.geometry;
    const pos = geo.attributes.position;
    const n = pos.count;
    const spec = new Float32Array(n * 3);
    const delay = new Float32Array(n);
    const H = ud.height;
    const R = mulberry32(ud.seed * 977 + 13);
    const twist = (R() > 0.5 ? 1 : -1) * (0.8 + R() * 1.4);
    const lean = R() * Math.PI * 2, leanAmt = 0.2 + R() * 0.5;
    const stretch = 1.1 + R() * 0.35;
    const bulgeF = 3 + R() * 5, ph = R() * 6.28;
    const q = (v) => Math.round(v * 1000) / 1000;

    for (let i = 0; i < n; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      let X = x, Y = y, Z = z, D;
      if (ud.exclusive) {
        D = hash3(q(x), q(y), q(z));
      } else if (ud.kind === 1) {
        // Sol : relief chaotique qui croît avec la distance au centre, ondulation radiale
        const dist = Math.hypot(x, z);
        const amp = clamp((dist - 3) / 18, 0, 1);
        Y = y + (vnoise(x * 0.1, 0.5, z * 0.1) * 2 - 1) * 0.55 * amp + Math.sin(dist * 0.6) * 0.12 * amp;
        D = clamp(dist / 50, 0, 1) * 0.85 + hash3(q(x), 0, q(z)) * 0.15;
      } else {
        const hn = Math.max(0, y / H);
        const a = twist * hn;
        const c = Math.cos(a), s = Math.sin(a);
        X = x * c - z * s; Z = x * s + z * c;
        const bul = 1 + 0.3 * Math.sin(hn * bulgeF + ph);
        X *= bul; Z *= bul;
        const nz = vnoise(x * 2.2 + ph, y * 2.2, z * 2.2) - 0.5;  // aspérités
        const rl = Math.hypot(X, Z) || 1;
        const push = nz * 0.45 * Math.min(1, rl);
        X += (X / rl) * push; Z += (Z / rl) * push;
        Y = y * stretch;
        const l = leanAmt * hn * hn * Math.min(H, 5) * 0.4;   // inclinaison
        X += Math.cos(lean) * l; Z += Math.sin(lean) * l;
        D = clamp(hn * 0.75 + hash3(q(x), q(y), q(z)) * 0.25, 0, 1);
      }
      spec[i * 3] = X; spec[i * 3 + 1] = Y; spec[i * 3 + 2] = Z;
      delay[i] = D;
    }
    geo.setAttribute('aSpectral', new THREE.BufferAttribute(spec, 3));
    geo.setAttribute('aDelay', new THREE.BufferAttribute(delay, 1));
  }

  const VHEAD = /* glsl */ `
attribute vec3 aSpectral;
attribute float aDelay;
uniform float uObjDelay;
uniform float uExclusive;   // 0 aucun, 1 matériel seulement, 2 spectral seulement
varying float vMorphA;   // avancement du morphing dans le plan courant
varying float vMorphB;   // ... et dans l'autre plan (vu à travers la fenêtre)
varying float vWob;
`;
  const FHEAD = /* glsl */ `
uniform float uExclusive;
uniform vec3 uFogOther0; uniform vec3 uFogOther1;
varying float vMorphA;
varying float vMorphB;
varying float vWob;
`;

  RealmShift.configure({
    title: 'Proto C — Morphing & objets d\'un seul plan',
    desc: 'Chaque objet a <b>deux formes</b> et se transforme <b>sommet par sommet</b>, de la base vers le ' +
      'haut, des objets proches vers les lointains ; le sol ondule en cercle. Certains objets ' +
      '<b>n\'existent que dans un plan</b> (porte et tonneaux matériels, passerelle et glyphes spectraux) ' +
      'et se dissolvent. Transition <b>verrouillée</b>.',
    duration: 2.6,
    lock: true,

    patch(mesh, sys) {
      const mat = mesh.material;
      const ud = mat.userData.realm;
      buildSpectral(mesh);
      const own = materialUniforms(mesh, sys, {
        uObjDelay: { value: 0 },
        uExclusive: { value: ud.exclusive },
        uFogOther0: { value: util.srgbVec(RealmShift.PALETTE.material.fog) },
        uFogOther1: { value: util.srgbVec(RealmShift.PALETTE.spectral.fog) },
      });
      if (ud.exclusive) exclusives.push(mesh);
      mat.onBeforeCompile = (shader) => {
        Object.assign(shader.uniforms, sys.uniforms, own);
        injectShader(shader, {
          vHead: GLSL.UNIFORMS + GLSL.NOISE + GLSL.LENS + VHEAD,
          vBody: /* glsl */ `
{
  // ltA : plan courant ; ltB : l'autre plan, montré par la fenêtre (masque lm, calculé par sommet)
  float tA = uRealm * 1.4 - uObjDelay * 0.4;
  float tB = (1.0 - uRealm) * 1.4;
  float ltA = smoothstep(0.0, 1.0, clamp((tA - aDelay * 0.55) / 0.45, 0.0, 1.0));
  float ltB = smoothstep(0.0, 1.0, clamp((tB - aDelay * 0.55) / 0.45, 0.0, 1.0));
  float lm = lensMask((modelMatrix * vec4(position, 1.0)).xyz);
  float lt = uExclusive > 0.5 ? 0.0 : mix(ltA, ltB, lm);
  vec3 spec = mix(position, aSpectral, uStrength * uDeform);
  float wob = sin(lt * 3.14159265);
  vec3 j = vec3(sin(dot(position, vec3(3.1, 1.7, 2.3)) + uTime * 9.0),
                sin(dot(position, vec3(1.3, 2.9, 0.7)) + uTime * 7.0),
                cos(dot(position, vec3(2.2, 0.9, 3.3)) + uTime * 8.0));
  transformed = mix(position, spec, lt);
  transformed += j * wob * 0.07 * uStrength * uDeform * min(uHeight, 3.0) * (1.0 - uKind);
  transformed += (spec - position) * 0.07 * sin(uTime * 1.3 + aDelay * 6.0) * lt;  // respiration
  float fixedM = uExclusive < 1.5 ? 0.0 : 1.0;
  vMorphA = uExclusive > 0.5 ? fixedM : ltA;
  vMorphB = uExclusive > 0.5 ? fixedM : ltB;
  vWob = wob;
  vRWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;
}`,
          fHead: GLSL.UNIFORMS + GLSL.NOISE + GLSL.GRADE + GLSL.LENS + FHEAD,
          fBody: /* glsl */ `
float lmF = lensMask(vRWorld);          // masque de la fenêtre, net, par pixel
float vMorph = mix(vMorphA, vMorphB, lmF);
gl_FragColor.rgb *= mix(vec3(1.0), uLightRatio, lmF);   // éclairage de l'autre plan dans la fenêtre
{
  if (uExclusive > 0.5) {
    // Dissolution : seuil de bruit + bord incandescent (dans la fenêtre : visibilité inversée)
    float visA = uExclusive < 1.5 ? 1.0 - uRealm : uRealm;
    float vis = mix(visA, 1.0 - visA, lmF);
    float n = rNoise(vRWorld * 2.3) * 0.8 + rNoise(vRWorld * 8.0) * 0.2;
    float edge = vis * 1.2 - 0.1;
    if (n > edge) discard;
    float rim = 1.0 - smoothstep(0.0, 0.08, edge - n);
    gl_FragColor.rgb += rim * (uExclusive < 1.5 ? vec3(1.0, 0.55, 0.15) : vec3(0.3, 1.0, 0.85)) * 1.6;
  }
  float glow = vWob * 0.45 * smoothstep(0.35, 0.75, rNoise(vRWorld * 1.2 + vec3(0.0, -uTime * 2.0, 0.0)));
  glow += vMorph * 0.08 * smoothstep(0.6, 0.9, rNoise(vRWorld * 1.5 + vec3(0.0, -uTime * 0.8, 0.0)));
  glow += lmF * (1.0 - lmF) * 1.4;      // liseré lumineux au bord de la fenêtre
  gl_FragColor.rgb = realmGrade(gl_FragColor.rgb, vMorph) + vec3(0.35, 1.0, 0.85) * glow * uTintAmt;
}`,
          // brouillard : dans la fenêtre, couleur de brume de l'autre plan
          fFog: /* glsl */ `
#ifdef USE_FOG
  #ifdef FOG_EXP2
    float rFogF = 1.0 - exp(-fogDensity * fogDensity * vFogDepth * vFogDepth);
  #else
    float rFogF = smoothstep(fogNear, fogFar, vFogDepth);
  #endif
  vec3 rFogC = mix(fogColor, mix(uFogOther0, uFogOther1, 1.0 - uRealm), lmF);
  gl_FragColor.rgb = mix(gl_FragColor.rgb, rFogC, rFogF);
#endif`,
        });
      };
      mat.customProgramCacheKey = () => 'realm-proto-c';
      mat.needsUpdate = true;
    },

    onShiftStart(sys, to) {
      // Retard par objet selon la distance au joueur : les proches basculent en premier
      sys.el.camera.getWorldPosition(camV);
      for (const m of sys.meshes) {
        const u = m.material.userData.realmUniforms;
        if (!u || m.material.userData.realm.kind === 1) continue;
        m.getWorldPosition(tmpV);
        const od = clamp(tmpV.distanceTo(camV) / 40, 0, 1);
        u.uObjDelay.value = to ? od : 1 - od;
      }
    },

    tick(sys) {
      // Visibilité / sélectionnabilité des objets propres à un plan
      let changed = false;
      for (const m of exclusives) {
        const ud = m.material.userData.realm;
        const vis = ud.exclusive === 1 ? 1 - sys.value : sys.value;
        // rendu aussi quand la fenêtre est ouverte : on peut l'apercevoir à travers
        m.visible = vis > 0.002 || sys.uniforms.uLensOn.value > 0.001;
        const hidden = vis < 0.5;
        const el = ud.el;
        if (hidden !== el.is('realm-hidden')) {
          changed = true;
          if (hidden) {
            el.addState('realm-hidden');
            el.classList.remove('selectable');
            const sel = sys.el.systems.selection;
            if (sel.selected === el) sel.select(null);
          } else {
            el.removeState('realm-hidden');
            if (el.hasAttribute('selectable')) el.classList.add('selectable');
          }
        }
      }
      if (changed) {
        document.querySelectorAll('[raycaster]').forEach((e) => {
          const rc = e.components.raycaster;
          if (rc) rc.refreshObjects();
        });
      }
    },

    extraWorld(add) {
      // --- Plan matériel uniquement : porte en bois dans l'ouverture du cercle, tonneaux, lanterne
      for (let i = 0; i < 6; i++) {
        add({ pos: { x: -1.9 + i * 0.76, y: 0, z: -8.7 }, prop: { shape: 'box', size: { x: 0.7, y: 3.2, z: 0.18 }, color: i % 2 ? '#8b5a2b' : '#7a4d24', exclusive: 'material' }, label: 'Porte de bois (matériel)' });
      }
      add({ pos: { x: 0, y: 2.4, z: -8.6 }, prop: { shape: 'box', size: { x: 4.8, y: 0.25, z: 0.3 }, color: '#5e3b1b', exclusive: 'material' }, label: 'Linteau (matériel)' });
      [[3.2, 4.4], [3.9, 3.6], [-3.6, 4.2]].forEach(([x, z]) =>
        add({ pos: { x, y: 0, z }, prop: { shape: 'cylinder', size: { x: 0.4, y: 1.0, z: 0.36 }, color: '#8b5a2b', exclusive: 'material' }, label: 'Tonneau (matériel)' }));
      add({ pos: { x: -2.5, y: 0, z: 3.0 }, prop: { shape: 'cylinder', size: { x: 0.06, y: 2.2, z: 0.08 }, color: '#2d2a26', exclusive: 'material' }, label: 'Lanterne (matériel)' });
      add({ pos: { x: -2.5, y: 2.2, z: 3.0 }, prop: { shape: 'octa', size: { x: 0.2, y: 1.3, z: 1 }, color: '#ffcf6b', emissive: '#ffb53b', glow: 0.9, exclusive: 'material' }, label: 'Lanterne (matériel)' });

      // --- Plan spectral uniquement : passerelle flottante, glyphes, œil
      for (let i = 0; i < 9; i++) {
        const a = -0.9 + i * 0.22;
        add({ pos: { x: Math.sin(a) * 6 - 6, y: 0.35 + i * 0.32, z: Math.cos(a) * 6 - 10 }, rot: { x: 0, y: THREE.MathUtils.radToDeg(a), z: 0 },
          prop: { shape: 'box', size: { x: 1.4, y: 0.15, z: 0.9 }, color: '#7fffe0', emissive: '#3fe0c0', glow: 0.35, exclusive: 'spectral' }, label: 'Passerelle spectrale' });
      }
      [[3.5, 1.6, -2.5], [-4, 2.0, -1], [5, 1.4, 4.5]].forEach(([x, y, z], i) =>
        add({ pos: { x, y, z }, rot: { x: 90, y: i * 50, z: 0 }, prop: { shape: 'arch', size: { x: 0.45, y: 1, z: 0.06 }, color: '#aefff0', emissive: '#5fffd8', glow: 0.8, exclusive: 'spectral' }, label: 'Glyphe spectral' }));
      add({ pos: { x: 0, y: 3.6, z: 0 }, prop: { shape: 'sphere', size: { x: 0.45, y: 1, z: 1 }, color: '#d8fff7', emissive: '#5fffd8', glow: 0.7, exclusive: 'spectral' }, label: 'Œil spectral' });
    },
  });
})();
