/* =============================================================================
 *  teleport.js — téléportation (VR et ordinateur) + état des manettes
 *
 *  VR : pousser le stick droit vers l'avant affiche un arc depuis la manette
 *       droite ; relâcher le stick téléporte au point visé (si l'arc est vert).
 *  Ordinateur : maintenir T affiche la cible sous la souris ; relâcher T téléporte.
 *
 *  La cible est le sol (plan y = 0), à moins de `maxDist` mètres.
 *  La tête de l'utilisateur (et non l'origine du rig) arrive sur la cible.
 * ============================================================================= */
(function () {
  'use strict';
  const THREE = AFRAME.THREE;

  // Manettes réellement connectées (utilisé aussi par multi.js)
  RealmShift.hands = { left: false, right: false };
  document.addEventListener('DOMContentLoaded', () => {
    for (const side of ['left', 'right']) {
      const el = document.getElementById(side + '-hand');
      if (!el) continue;
      el.addEventListener('controllerconnected', () => (RealmShift.hands[side] = true));
      el.addEventListener('controllerdisconnected', () => (RealmShift.hands[side] = false));
    }
  });

  const N = 32;              // points de l'arc
  const G = 9.8;

  AFRAME.registerComponent('teleport-controls', {
    schema: {
      hand: { default: '#right-hand' },
      speed: { default: 8 },     // vitesse initiale de l'arc (m/s) : portée
      maxDist: { default: 18 },  // distance horizontale maximale (m)
    },

    init() {
      this.aimVR = false;
      this.aimDesk = false;
      this.valid = false;
      this.target = new THREE.Vector3();
      this.count = 0;            // nombre de téléportations (envoyé aux autres joueurs)
      this.mouse = new THREE.Vector2();
      this.ray = new THREE.Raycaster();
      this.head = new THREE.Vector3();
      this.o = new THREE.Vector3();
      this.d = new THREE.Vector3();
      this.okColor = new THREE.Color('#7dffb2');
      this.badColor = new THREE.Color('#ff6a5c');

      // Arc
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * 3), 3));
      this.arc = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: this.okColor, transparent: true, opacity: 0.9, fog: false, depthTest: false }));
      this.arc.frustumCulled = false;
      this.arc.renderOrder = 950;
      // Cible : anneau + disque
      this.marker = new THREE.Group();
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.32, 0.025, 8, 48),
        new THREE.MeshBasicMaterial({ color: this.okColor, transparent: true, opacity: 0.95, fog: false }));
      const disc = new THREE.Mesh(new THREE.CircleGeometry(0.3, 40),
        new THREE.MeshBasicMaterial({ color: this.okColor, transparent: true, opacity: 0.25, fog: false, depthWrite: false }));
      ring.rotation.x = disc.rotation.x = -Math.PI / 2;
      this.marker.add(ring, disc);
      this.markerMats = [ring.material, disc.material];
      this.arc.visible = this.marker.visible = false;
      this.el.sceneEl.object3D.add(this.arc, this.marker);

      // VR : stick droit
      const hand = document.querySelector(this.data.hand);
      this.handEl = hand;
      if (hand) {
        hand.addEventListener('thumbstickmoved', (e) => {
          const { x, y } = e.detail;
          if (!this.allowed()) { this.aimVR = false; return; }
          if (y < -0.7 && Math.abs(x) < 0.6) this.aimVR = true;
          else if (this.aimVR && Math.hypot(x, y) < 0.3) {
            this.aimVR = false;
            if (this.valid) this.teleport(this.target);
          }
        });
      }

      // Ordinateur : touche T + souris
      window.addEventListener('keydown', (e) => {
        if (e.code !== 'KeyT' || e.repeat || (e.target && e.target.tagName === 'INPUT')) return;
        if (this.allowed()) this.aimDesk = true;
      });
      window.addEventListener('keyup', (e) => {
        if (e.code !== 'KeyT' || !this.aimDesk) return;
        this.aimDesk = false;
        if (this.valid) this.teleport(this.target);
      });
      const onCanvas = () => {
        const canvas = this.el.sceneEl.canvas;
        canvas.addEventListener('pointermove', (e) => {
          const r = canvas.getBoundingClientRect();
          this.mouse.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
        });
      };
      if (this.el.sceneEl.canvas) onCanvas(); else this.el.sceneEl.addEventListener('render-target-loaded', onCanvas);
    },

    allowed() { return RealmShift.moveMode !== 'smooth'; },

    /** Calcule l'arc depuis (o, d) ; renvoie true si la cible est valide. */
    solveArc(o, d) {
      const vx = d.x * this.data.speed, vy = d.y * this.data.speed, vz = d.z * this.data.speed;
      // o.y + vy t - G/2 t² = 0  ->  t > 0
      const disc = vy * vy + 2 * G * Math.max(o.y, 0.01);
      const tHit = (vy + Math.sqrt(disc)) / G;
      const pos = this.arc.geometry.attributes.position;
      for (let i = 0; i < N; i++) {
        const t = (tHit * i) / (N - 1);
        pos.setXYZ(i, o.x + vx * t, o.y + vy * t - 0.5 * G * t * t, o.z + vz * t);
      }
      pos.needsUpdate = true;
      this.target.set(o.x + vx * tHit, 0, o.z + vz * tHit);
      this.el.sceneEl.camera.getWorldPosition(this.head);
      return Math.hypot(this.target.x - this.head.x, this.target.z - this.head.z) <= this.data.maxDist;
    },

    tick() {
      const scene = this.el.sceneEl;
      const inVR = scene.is('vr-mode');
      let aiming = false;
      if (inVR && this.aimVR && this.handEl && this.handEl.components.raycaster) {
        const r = this.handEl.components.raycaster.raycaster.ray;
        this.valid = this.solveArc(r.origin, r.direction);
        this.arc.visible = true;
        aiming = true;
      } else if (!inVR && this.aimDesk && scene.camera) {
        this.ray.setFromCamera(this.mouse, scene.camera);
        const { origin: o, direction: d } = this.ray.ray;
        this.arc.visible = false;
        if (d.y < -1e-3) {
          const t = -o.y / d.y;
          this.target.set(o.x + d.x * t, 0, o.z + d.z * t);
          scene.camera.getWorldPosition(this.head);
          this.valid = Math.hypot(this.target.x - this.head.x, this.target.z - this.head.z) <= this.data.maxDist;
        } else this.valid = false;
        aiming = true;
      }
      if (!aiming) { this.arc.visible = this.marker.visible = false; this.valid = false; return; }
      const col = this.valid ? this.okColor : this.badColor;
      this.arc.material.color.copy(col);
      for (const m of this.markerMats) m.color.copy(col);
      this.marker.visible = true;
      this.marker.position.set(this.target.x, 0.03, this.target.z);
      this.marker.scale.setScalar(this.valid ? 1 : 0.6);
    },

    teleport(target) {
      const cam = this.el.sceneEl.camera;
      cam.getWorldPosition(this.head);
      const p = this.el.object3D.position;
      p.x += target.x - this.head.x;
      p.z += target.z - this.head.z;
      this.count = (this.count + 1) & 255;
      this.el.emit('teleported', { to: target.clone() });
    },
  });
})();
