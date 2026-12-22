---
title: "Changement de plan, à plusieurs"
subtitle: "Guide du code de l'application multi-utilisateurs (Colyseus + A-Frame)"
lang: fr
---

# Lire ce guide

Chaque explication renvoie au code par une référence du type
[RealmRoom.js:103-114](../server/RealmRoom.js#L103-L114) : nom du fichier, puis
ligne ou plage de lignes. Dans la version HTML (`npm run docs`), un clic ouvre le
fichier source numéroté avec ces lignes surlignées. Dans un éditeur, le lien
ouvre le fichier lui-même.

Les numéros correspondent à la version actuelle du code. Si tu modifies un
fichier, les lignes peuvent se décaler : le script de génération signale les
références qui sortent du fichier ou tombent sur une ligne vide, mais pas
celles qui pointent désormais sur une autre instruction. Relis les références
de la section concernée après une grosse modification.

# Vue d'ensemble

| Fichier | Rôle |
|---|---|
| [server/index.js](../server/index.js) | Serveur HTTP + WebSocket sur un seul port : sert la page et héberge les salles Colyseus |
| [server/RealmRoom.js](../server/RealmRoom.js) | La salle : état partagé, règles (plan, sélection), reconnexion, journal |
| [public/index.html](../public/index.html) | La scène A-Frame (identique au prototype D, plus la téléportation) |
| [public/js/realm-common.js](../public/js/realm-common.js) | Le moteur des prototypes, avec des points d'entrée ajoutés pour le réseau |
| [public/js/proto-c.js](../public/js/proto-c.js), [proto-d.js](../public/js/proto-d.js) | Les prototypes C (objets propres à un plan) et D (fenêtre, touche F), inchangés |
| [public/js/teleport.js](../public/js/teleport.js) | Téléportation VR (arc) et ordinateur (touche T) |
| [public/js/multi.js](../public/js/multi.js) | La couche multi-utilisateurs : accueil, connexion, avatars, rayons, sélections |
| [Dockerfile](../Dockerfile) | Image de déploiement |

Le principe de répartition des rôles :

- **Chaque client est maître de sa position** (tête, mains, rayons). Il l'envoie
  20 fois par seconde et le serveur la recopie sans discuter.
- **Le serveur est maître du plan et de la sélection.** Le client ne fait que
  *demander* ; il n'applique le changement qu'en le voyant arriver dans l'état
  partagé.
- **Colyseus synchronise l'état** : le serveur modifie des objets JavaScript,
  et Colyseus envoie à chaque client uniquement les champs qui ont changé, en
  binaire, toutes les 50 ms.

```
 Client A                         Serveur (RealmRoom)                 Client B
 --------                         -------------------                 --------
 pose 20 Hz  ── 'pose' ─────────▶ recopie dans players[A]
 touche R    ── 'realm' 1 ──────▶ vérifie le délai, players[A].realm = 1
 clic objet  ── 'select' oid ───▶ vérifie le plan, players[A].selected = oid
                                  état modifié ──── deltas (50 ms) ──▶ avatar de A,
 shiftTo(1) ◀──── deltas ──────── (A reçoit aussi sa propre valeur)    fantôme, rayon,
 sélection  ◀────                                                      anneau
```

# Lancer, générer cette documentation

```powershell
cd multi
npm install      # une seule fois
npm start        # http://localhost:2567
npm run docs     # régénère docs/html/ (pandoc requis)
```

Le script de démarrage est défini dans [package.json](../package.json#L7-L10).
Le port vient de la variable `PORT`, 2567 par défaut
([index.js:16](../server/index.js#L16)).

# Le serveur

## Un seul port pour la page et les salles

[index.js:18-26](../server/index.js#L18-L26) crée le serveur Colyseus avec le
transport WebSocket et y greffe Express :

- [index.js:23](../server/index.js#L23) sert le SDK client de Colyseus
  (version navigateur, qui expose la variable globale `Colyseus`) à l'adresse
  `/vendor/colyseus.js`. Le chemin est retrouvé dans `node_modules`
  ([index.js:15](../server/index.js#L15)), donc la version servie est toujours
  celle installée.
- [index.js:24](../server/index.js#L24) sert le dossier `public/` (la page et
  les scripts).

[index.js:29](../server/index.js#L29) déclare le type de salle `realm`.
`filterBy(['room'])` fait que les clients qui envoient le même code de salle
(`?room=...`) se retrouvent ensemble, et que deux codes différents donnent deux
salles indépendantes.

## L'état partagé

L'état est décrit avec l'API `schema()` de `@colyseus/schema`, qui fonctionne
en JavaScript pur, sans décorateurs ni TypeScript :

- `Hand` ([RealmRoom.js:29-34](../server/RealmRoom.js#L29-L34)) : une main,
  c'est-à-dire l'origine du rayon, sa direction et sa longueur jusqu'à l'objet
  visé, plus `on` (manette présente ou non).
- `Player` ([RealmRoom.js:36-50](../server/RealmRoom.js#L36-L50)) : nom,
  couleur, place (`slot`), état de connexion (`online`), casque ou non (`vr`),
  plan (`realm`), objet sélectionné (`selected`), compteur de téléportations
  (`tp`), position et orientation de la tête (`hx…qw`), et les deux mains.
- `RealmState` ([RealmRoom.js:52-54](../server/RealmRoom.js#L52-L54)) : une
  table des joueurs, indexée par l'identifiant de session Colyseus.

Les types `float32` et `uint8` rendent les messages compacts. La fréquence
d'envoi des différences est fixée par `setPatchRate(50)`
([RealmRoom.js:84](../server/RealmRoom.js#L84)), soit 20 fois par seconde.

## Arrivée d'un joueur

`onJoin` ([RealmRoom.js:138-151](../server/RealmRoom.js#L138-L151)) :

- cherche la plus petite place libre
  ([RealmRoom.js:139-142](../server/RealmRoom.js#L139-L142)). Une place libérée
  par un départ est donc réutilisée ;
- en déduit la couleur ([RealmRoom.js:145](../server/RealmRoom.js#L145)), parmi
  les 12 de la palette ([RealmRoom.js:61-62](../server/RealmRoom.js#L61-L62)) ;
- nettoie le nom ([RealmRoom.js:146](../server/RealmRoom.js#L146)) : chevrons et
  caractères de contrôle retirés, 20 caractères maximum, « Joueur N » par
  défaut.

Le nombre de joueurs par salle est limité à 12
([RealmRoom.js:60](../server/RealmRoom.js#L60),
[RealmRoom.js:79](../server/RealmRoom.js#L79)) ; au-delà, Colyseus crée une
autre salle avec le même code.

## Les poses

Le message `pose` ([RealmRoom.js:90-100](../server/RealmRoom.js#L90-L100))
contient la tête sous forme de 7 nombres et chaque main sous forme de 8 nombres
(le format est rappelé en commentaire à la
[ligne 89](../server/RealmRoom.js#L89)). Avant de recopier quoi que ce soit, le
serveur vérifie que ce sont bien des tableaux de la bonne longueur, remplis de
nombres finis et raisonnables (`finite`,
[RealmRoom.js:73](../server/RealmRoom.js#L73)). Un message malformé est
simplement ignoré. Le découpage d'une main est fait par `setHand`
([RealmRoom.js:132-136](../server/RealmRoom.js#L132-L136)).

Le compteur de téléportations `tp` est recopié tel quel
([RealmRoom.js:99](../server/RealmRoom.js#L99)) ; son usage est expliqué dans
la section sur la téléportation.

## Le changement de plan

Le message `realm` ([RealmRoom.js:103-114](../server/RealmRoom.js#L103-L114))
porte le plan voulu (0 matériel, 1 spectral). Le serveur :

1. ignore la demande si le joueur y est déjà
   ([ligne 107](../server/RealmRoom.js#L107)) ;
2. l'ignore aussi si la bascule précédente date de moins de 2,7 s
   ([ligne 109](../server/RealmRoom.js#L109)), la durée de la transition côté
   client (2,6 s, [proto-c.js:99](../public/js/proto-c.js#L99)) plus une marge
   ([SHIFT_COOLDOWN_MS, ligne 59](../server/RealmRoom.js#L59)). Sans ce délai,
   un client rapide pourrait se retrouver dans un plan différent de celui que
   les autres voient ;
3. change le plan, puis **annule la sélection** si l'objet sélectionné n'existe
   pas dans le nouveau plan ([ligne 112](../server/RealmRoom.js#L112)).

## La sélection

Chaque objet sélectionnable a un identifiant `o<numéro>:<plan>` où le plan est
`n` (les deux plans), `m` (matériel seulement) ou `s` (spectral seulement).

Le message `select` ([RealmRoom.js:117-129](../server/RealmRoom.js#L117-L129)) :

- une chaîne vide désélectionne ([lignes 120-124](../server/RealmRoom.js#L120-L124)) ;
- sinon, l'identifiant doit avoir la bonne forme
  ([ligne 125](../server/RealmRoom.js#L125), expression de la
  [ligne 63](../server/RealmRoom.js#L63)) ;
- et le joueur doit être dans le plan de l'objet
  ([ligne 126](../server/RealmRoom.js#L126)). La règle est dans `canSelect`
  ([RealmRoom.js:68-71](../server/RealmRoom.js#L68-L71)) : il suffit de
  regarder la dernière lettre de l'identifiant.

Le serveur ne connaît donc pas le décor : la lettre finale lui suffit pour
appliquer la règle. La sélection n'est pas exclusive : deux joueurs peuvent
sélectionner le même objet.

## Coupures et départs

- `onDrop` ([RealmRoom.js:154-158](../server/RealmRoom.js#L154-L158)) est appelé
  quand la connexion tombe sans que le joueur soit parti volontairement (Wi-Fi
  du casque, onglet en veille). Le joueur passe `online = false` et sa place est
  gardée 20 s ([ligne 157](../server/RealmRoom.js#L157)).
- `onReconnect` ([RealmRoom.js:160-163](../server/RealmRoom.js#L160-L163)) le
  remet en ligne ; le SDK client se reconnecte de lui-même.
- `onLeave` ([RealmRoom.js:165-170](../server/RealmRoom.js#L165-L170)) le retire
  définitivement, après un départ volontaire ou à la fin des 20 s.

## Le journal d'expérimentation

`log` ([RealmRoom.js:177-186](../server/RealmRoom.js#L177-L186)) ajoute une
ligne JSON par événement dans `data/events-AAAA-MM-JJ.jsonl` (dossier défini à la
[ligne 65](../server/RealmRoom.js#L65)). L'heure est celle du serveur, ce qui
permet de comparer les joueurs entre eux. Exemple de ligne :

```json
{"t":"2026-12-22T10:41:07.512Z","room":"salle-1","roomId":"aB3xK9","ev":"select","player":"Alice","slot":0,"realm":1,"oid":"o96:s"}
```

Événements écrits : `room-created`, `join`, `realm`, `select`, `deselect`,
`drop`, `reconnect`, `leave`, `room-disposed`. Les poses ne sont pas
journalisées (ce serait 20 lignes par seconde et par joueur) ; pour les
enregistrer, il suffit d'appeler `this.log` dans le gestionnaire `pose`, de
préférence en sous-échantillonnant.

# Le client

## Chargement de la page

[index.html:7-14](../public/index.html#L7-L14) charge, dans cet ordre : A-Frame,
le SDK Colyseus servi par le serveur, le moteur commun, les prototypes C et D,
la téléportation, puis la couche multi. L'ordre compte : chaque script modifie
la configuration posée par le précédent.

Le « rig » du joueur ([index.html:24-27](../public/index.html#L24-L27)) porte
la caméra, les deux manettes avec leur rayon, et les deux modes de déplacement
(`xr-locomotion` pour le stick, `teleport-controls` pour la téléportation).

## Les points d'entrée ajoutés au moteur

`realm-common.js` est une copie du fichier des prototypes, avec quelques
modifications pour que la couche réseau puisse s'intercaler sans le réécrire :

- deux nouvelles options de configuration, `requestShift` et `requestSelect`
  ([realm-common.js:46-47](../public/js/realm-common.js#L46-L47)), et le mode de
  déplacement `moveMode` ([realm-common.js:50](../public/js/realm-common.js#L50)) ;
- la bascule est coupée en deux. `toggle()`
  ([realm-common.js:609-615](../public/js/realm-common.js#L609-L615)) est appelé
  par la touche R ou Espace ([ligne 554](../public/js/realm-common.js#L554)), les
  boutons A/X ([ligne 563](../public/js/realm-common.js#L563)) ou le bouton du
  panneau ([ligne 356](../public/js/realm-common.js#L356)). S'il existe un
  `requestShift`, il ne fait que demander. `shiftTo(to)`
  ([realm-common.js:618-629](../public/js/realm-common.js#L618-L629)) lance
  réellement la transition ;
- le clic sur un objet passe par `requestSelect` s'il existe
  ([realm-common.js:798-805](../public/js/realm-common.js#L798-L805)) ;
- chaque objet du décor reçoit son identifiant au moment de sa création
  ([realm-common.js:891](../public/js/realm-common.js#L891)). Le compteur
  ([ligne 883](../public/js/realm-common.js#L883)) suit l'ordre de construction,
  identique chez tous les clients puisque le décor est généré avec une graine
  fixe ;
- le déplacement au stick est coupé en mode « téléportation seulement »
  ([realm-common.js:997](../public/js/realm-common.js#L997)).

Sans `multi.js`, ces ajouts ne changent rien : les options valent `null` et le
moteur se comporte comme avant.

## Branchement de la couche multi

`multi.js` reprend la configuration du prototype D
([multi.js:17](../public/js/multi.js#L17)) et la complète avec
`RealmShift.configure` ([multi.js:477-515](../public/js/multi.js#L477-L515)) :

- `requestShift` et `requestSelect` y sont branchés
  ([lignes 482-483](../public/js/multi.js#L482-L483)) ;
- `init` ([lignes 485-497](../public/js/multi.js#L485-L497)) appelle d'abord
  l'`init` du prototype D, indexe tous les objets par identifiant
  ([ligne 488](../public/js/multi.js#L488)), suit la souris pour le rayon sur
  ordinateur, puis ouvre l'écran d'accueil ;
- `tick` ([lignes 499-505](../public/js/multi.js#L499-L505)) est la boucle
  appelée à chaque image ;
- `hud` ([lignes 507-514](../public/js/multi.js#L507-L514)) ajoute le panneau
  multi au panneau d'aide existant.

## Écran d'accueil et connexion

`buildLobby` ([multi.js:399-438](../public/js/multi.js#L399-L438)) affiche le
formulaire. Le nom est mémorisé dans le navigateur
([ligne 416](../public/js/multi.js#L416) et
[421](../public/js/multi.js#L421)), le code de salle vient de l'adresse
(`?room=`) ou vaut `salle-1` ([ligne 417](../public/js/multi.js#L417)) et il est
réduit aux lettres, chiffres et tirets ([ligne 420](../public/js/multi.js#L420)).
Les touches tapées dans le formulaire ne remontent pas à la scène
([lignes 434-435](../public/js/multi.js#L434-L435)) : sans cela, taper un « r »
dans son nom ferait changer de plan. Le bouton « Explorer seul »
([ligne 436](../public/js/multi.js#L436)) ferme l'accueil sans se connecter.

`connect` ([multi.js:217-238](../public/js/multi.js#L217-L238)) :

- rejoint ou crée la salle avec le nom et le code
  ([ligne 219](../public/js/multi.js#L219)) ;
- écoute les événements de connexion pour mettre à jour le voyant
  ([lignes 224-232](../public/js/multi.js#L224-L232)). À la déconnexion
  définitive, les avatars sont supprimés ;
- inscrit le code de salle dans l'adresse
  ([lignes 235-237](../public/js/multi.js#L235-L237)), pour que le bouton
  « Copier le lien » donne directement la bonne salle.

## Demander au serveur

`send` ([multi.js:240-243](../public/js/multi.js#L240-L243)) renvoie `false`
quand on n'est pas connecté. `requestShift`
([multi.js:245-247](../public/js/multi.js#L245-L247)) et `requestSelect`
([multi.js:248-251](../public/js/multi.js#L248-L251)) en profitent : hors ligne,
ils appliquent directement le changement en local. Le mode « Explorer seul »
fonctionne donc comme le prototype D.

## La boucle de synchronisation

`syncFromState` ([multi.js:302-341](../public/js/multi.js#L302-L341)) lit l'état
reçu à chaque image. Il n'utilise pas les fonctions de rappel de Colyseus : lire
l'état directement est plus simple et suffit pour une douzaine de joueurs.

- **Apparition** ([lignes 309-315](../public/js/multi.js#L309-L315)) : à la
  première image, le joueur est placé sur un cercle de 6,5 m selon sa place, et
  tourné vers le centre. Deux joueurs n'apparaissent donc jamais au même
  endroit.
- **Plan** ([lignes 317-320](../public/js/multi.js#L317-L320)) : quand le plan
  décidé par le serveur change, on lance la transition avec `shiftTo`.
- **Sélection** ([lignes 322-325](../public/js/multi.js#L322-L325)) : même
  principe, l'identifiant validé est retrouvé dans l'index des objets.
- **Autres joueurs** ([lignes 331-340](../public/js/multi.js#L331-L340)) : un
  avatar est créé pour chaque nouveau joueur, mis à jour, puis supprimé quand le
  joueur disparaît de l'état.

`sendPose` ([multi.js:280-297](../public/js/multi.js#L280-L297)) part au plus
toutes les 50 ms ([ligne 281](../public/js/multi.js#L281), réglage
[SEND_MS ligne 19](../public/js/multi.js#L19)). Les valeurs sont arrondies au
millimètre ([ligne 253](../public/js/multi.js#L253)) pour raccourcir les
messages.

## Parcours d'une action, de bout en bout

**Changer de plan.** Touche R → `toggle()`
([realm-common.js:609](../public/js/realm-common.js#L609)) → `requestShift`
([multi.js:245](../public/js/multi.js#L245)) → message `realm` → vérification
du serveur ([RealmRoom.js:103-114](../server/RealmRoom.js#L103-L114)) → état
modifié → chez ce joueur, `syncFromState` voit le nouveau plan
([multi.js:317-320](../public/js/multi.js#L317-L320)) et appelle `shiftTo`
([realm-common.js:618](../public/js/realm-common.js#L618)) ; chez les autres,
l'avatar devient progressivement fantôme
([multi.js:151-159](../public/js/multi.js#L151-L159)).

**Sélectionner un objet.** Clic → composant `selectable`
([realm-common.js:798-805](../public/js/realm-common.js#L798-L805)) →
`requestSelect` ([multi.js:248-251](../public/js/multi.js#L248-L251)) → message
`select` → vérification ([RealmRoom.js:117-129](../server/RealmRoom.js#L117-L129))
→ chez ce joueur, la sélection s'affiche
([multi.js:322-325](../public/js/multi.js#L322-L325)) ; chez les autres, un
anneau à sa couleur entoure l'objet
([multi.js:178-198](../public/js/multi.js#L178-L198)).

**Bouger.** Chaque image, `sendPose`
([multi.js:280-297](../public/js/multi.js#L280-L297)) → message `pose` → copie
dans l'état ([RealmRoom.js:90-100](../server/RealmRoom.js#L90-L100)) → chez les
autres, l'avatar se déplace en douceur
([multi.js:116-129](../public/js/multi.js#L116-L129)).

## Les rayons d'interaction

**Envoi.** `handPayload` ([multi.js:254-278](../public/js/multi.js#L254-L278))
prépare les 8 nombres d'une main :

- en VR ([lignes 257-264](../public/js/multi.js#L257-L264)), il reprend le rayon
  calculé par A-Frame pour la manette et la distance au premier objet touché
  (4 m s'il ne touche rien). Une manette non connectée est envoyée « éteinte » ;
- sur ordinateur ([lignes 266-277](../public/js/multi.js#L266-L277)), il fabrique
  une main droite virtuelle, un peu en bas à droite de la caméra
  ([ligne 273](../public/js/multi.js#L273)), qui pointe vers ce que vise la
  souris, ou à 6 m devant si elle ne vise rien.

**Affichage.** Le rayon est un cylindre de longueur 1 dont l'origine est
déplacée à une extrémité ([multi.js:88-90](../public/js/multi.js#L88-L90)) ; il
suffit ensuite de l'étirer pour lui donner la bonne longueur. Dans
`Avatar.update` ([multi.js:132-147](../public/js/multi.js#L132-L147)), chaque
main est orientée selon sa direction, le rayon est étiré
([ligne 145](../public/js/multi.js#L145)) et un point marque l'extrémité
([ligne 146](../public/js/multi.js#L146)).

## Les avatars et les fantômes

**Construction** ([multi.js:60-112](../public/js/multi.js#L60-L112)) : une tête
avec une visière, un buste qui ne tourne qu'autour de la verticale, deux mains
avec rayon, un anneau pour la sélection et une étiquette avec le nom. Le texte
A-Frame n'ayant pas d'accents, le nom est converti en ASCII
([multi.js:32](../public/js/multi.js#L32)).

**Mouvement** ([multi.js:116-129](../public/js/multi.js#L116-L129)) : la
position et l'orientation reçues sont lissées
([ligne 119](../public/js/multi.js#L119)), sauf à la première image ou après une
téléportation ([ligne 116](../public/js/multi.js#L116)) : l'avatar saute alors
directement à sa nouvelle place.

**Fantôme.** Le degré de visibilité est calculé à chaque image
([multi.js:151-159](../public/js/multi.js#L151-L159)) :

- le plan de l'autre joueur est animé à la même vitesse que chez lui
  ([lignes 152-154](../public/js/multi.js#L152-L154)), pour que sa transition se
  voie ;
- il est comparé au plan courant ([ligne 155](../public/js/multi.js#L155)). Même
  plan : opacité 1. Plan opposé : opacité 0,2
  ([ligne 156](../public/js/multi.js#L156)) ;
- un fantôme scintille ([ligne 157](../public/js/multi.js#L157)), un joueur en
  cours de reconnexion est encore plus pâle
  ([ligne 158](../public/js/multi.js#L158)) ;
- dans le plan spectral, la couleur de l'avatar tire vers le turquoise
  ([lignes 162-165](../public/js/multi.js#L162-L165)).

**À travers la fenêtre.** `ghostMaterial`
([multi.js:38-55](../public/js/multi.js#L38-L55)) modifie le shader des
matériaux de l'avatar : l'opacité vaut celle du fantôme, sauf là où le pixel est
vu à travers la fenêtre, où elle remonte à 1
([ligne 50](../public/js/multi.js#L50)). Le test « vu à travers la fenêtre » est
la fonction `lensMask` du moteur
([realm-common.js:178-188](../public/js/realm-common.js#L178-L188)), celle que
le décor utilise déjà ; elle reçoit les mêmes paramètres de fenêtre
([multi.js:42-45](../public/js/multi.js#L42-L45)). La fenêtre s'ouvre avec la
touche F ([proto-d.js:177](../public/js/proto-d.js#L177)).

**Étiquette** ([multi.js:167-175](../public/js/multi.js#L167-L175)) : nom et plan
(ou « reconnexion... »), placée au-dessus de la tête et tournée vers soi.

## Les sélections des autres

L'anneau est créé avec l'avatar ([multi.js:102-105](../public/js/multi.js#L102-L105)).
Quand la sélection du joueur change
([multi.js:178-191](../public/js/multi.js#L178-L191)), l'anneau est placé à la
base de l'objet et dimensionné d'après sa boîte englobante. Le rayon et la
hauteur dépendent un peu de la place du joueur
([lignes 186-187](../public/js/multi.js#L186-L187)), pour que plusieurs anneaux
autour du même objet ne se superposent pas.

Si l'objet n'existe pas dans le plan où l'on se trouve, l'anneau devient
discret ([multi.js:194-195](../public/js/multi.js#L194-L195)). L'état
`realm-hidden` qu'il teste est posé par le prototype C sur les objets de l'autre
plan ([proto-c.js:200-211](../public/js/proto-c.js#L200-L211)). Le prototype C
retire aussi localement la sélection d'un objet qui disparaît
([proto-c.js:205-206](../public/js/proto-c.js#L205-L206)) ; le serveur fait la même chose
de son côté ([RealmRoom.js:112](../server/RealmRoom.js#L112)), ce qui garde les
deux d'accord.

## La téléportation

Tout est dans [teleport.js](../public/js/teleport.js).

- **Manettes connectées** ([teleport.js:16-24](../public/js/teleport.js#L16-L24)) :
  `RealmShift.hands` indique quelles manettes sont réellement présentes. `multi.js`
  s'en sert pour ne pas envoyer le rayon d'une manette absente
  ([multi.js:260](../public/js/multi.js#L260)).
- **Réglages** ([teleport.js:30-34](../public/js/teleport.js#L30-L34)) : main
  utilisée, vitesse initiale de l'arc (donc sa portée) et distance maximale
  (18 m).
- **En VR** ([teleport.js:72-80](../public/js/teleport.js#L72-L80)) : pousser le
  stick droit vers l'avant (`y < -0.7`) commence la visée ; le relâcher (retour
  au centre) téléporte si la cible est valide.
- **Sur ordinateur** ([teleport.js:84-92](../public/js/teleport.js#L84-L92)) :
  maintenir T vise, relâcher téléporte. La touche est ignorée pendant la saisie
  dans un champ ([ligne 85](../public/js/teleport.js#L85)).
- **Calcul de l'arc** (`solveArc`,
  [teleport.js:106-120](../public/js/teleport.js#L106-L120)) : trajectoire
  balistique depuis la manette. L'instant où elle touche le sol est la solution
  d'une équation du second degré ([lignes 108-110](../public/js/teleport.js#L108-L110)).
  La cible est valide si elle est à moins de `maxDist` de la tête
  ([ligne 119](../public/js/teleport.js#L119)).
- **Affichage** (`tick`, [teleport.js:122-150](../public/js/teleport.js#L122-L150)) :
  arc en VR, simple cible sous la souris sur ordinateur
  ([lignes 131-141](../public/js/teleport.js#L131-L141)), vert si valide, rouge
  sinon ([ligne 144](../public/js/teleport.js#L144)).
- **Le saut** (`teleport`, [teleport.js:152-160](../public/js/teleport.js#L152-L160)) :
  le rig est déplacé de façon à ce que la *tête* arrive sur la cible, et pas
  l'origine du rig, qui peut être décalée si l'on s'est déplacé physiquement dans
  sa pièce ([lignes 155-157](../public/js/teleport.js#L155-L157)).

**Pourquoi un compteur.** Après chaque saut, `count` augmente
([teleport.js:158](../public/js/teleport.js#L158)). Il part avec la pose
([multi.js:289](../public/js/multi.js#L289) et
[295](../public/js/multi.js#L295)) et, quand les autres clients le voient
changer, ils déplacent l'avatar d'un coup au lieu de le faire glisser
([multi.js:116](../public/js/multi.js#L116)). Sans cela, on verrait le joueur
traverser le décor à grande vitesse.

## Le mode de déplacement

Le menu « Déplacement » du panneau ([multi.js:447-451](../public/js/multi.js#L447-L451))
est appliqué par [multi.js:460-471](../public/js/multi.js#L460-L471) et mémorisé
dans le navigateur :

| Mode | Stick / clavier | Téléportation |
|---|---|---|
| `both` | oui | oui |
| `smooth` | oui | non : [teleport.js:103](../public/js/teleport.js#L103) |
| `teleport` | non : [realm-common.js:997](../public/js/realm-common.js#L997) et ZQSD coupé [multi.js:467](../public/js/multi.js#L467) | oui |

Le mode « téléportation seulement » est souvent plus confortable pour les
personnes sensibles au mal des transports en VR.

## La liste des joueurs

`updatePlayerList` ([multi.js:343-365](../public/js/multi.js#L343-L365)) est
rafraîchie deux fois par seconde ([multi.js:504](../public/js/multi.js#L504)).
Les noms sont insérés avec `textContent`
([ligne 358](../public/js/multi.js#L358)), jamais en HTML : un nom contenant des
balises s'affiche tel quel au lieu d'être interprété.

# Protocole réseau

| Message (client → serveur) | Contenu | Traitement côté serveur | Envoyé par |
|---|---|---|---|
| `pose` | `{h:[7], l:[8], r:[8], vr, tp}` | [RealmRoom.js:90-100](../server/RealmRoom.js#L90-L100) | [multi.js:290-296](../public/js/multi.js#L290-L296) |
| `realm` | `0` ou `1` | [RealmRoom.js:103-114](../server/RealmRoom.js#L103-L114) | [multi.js:246](../public/js/multi.js#L246) |
| `select` | identifiant, ou `''` | [RealmRoom.js:117-129](../server/RealmRoom.js#L117-L129) | [multi.js:250](../public/js/multi.js#L250) |

Dans l'autre sens, il n'y a pas de message : tout passe par l'état
([RealmRoom.js:29-54](../server/RealmRoom.js#L29-L54)), lu par
[multi.js:302-341](../public/js/multi.js#L302-L341).

# Déploiement

Le [Dockerfile](../Dockerfile) part d'une image Node 24 légère
([ligne 1](../Dockerfile#L1)), installe uniquement les dépendances de production
([ligne 4](../Dockerfile#L4)), copie le serveur et le client
([lignes 5-6](../Dockerfile#L5-L6)), prépare le dossier du journal
([ligne 8](../Dockerfile#L8)) et lance le serveur sans les droits
administrateur ([lignes 11-12](../Dockerfile#L11-L12)).

```bash
docker build -t realm-multi .
docker run -d -p 2567:2567 -v ./data:/app/data realm-multi
```

En ligne, WebXR exige le HTTPS : on place Caddy devant (voir
`multi/README.md`). Caddy relaie aussi les WebSockets sans configuration
particulière.

# Modifier l'application

**Ajouter un objet au décor.** Les objets sont créés dans le composant
`realm-world` ([realm-common.js:880-964](../public/js/realm-common.js#L880-L964)).
Ajoute les nouveaux objets **après** le dernier appel à `add`
([ligne 958](../public/js/realm-common.js#L958)) : leur identifiant dépend de
l'ordre de création ([ligne 891](../public/js/realm-common.js#L891)), et un objet
inséré au milieu décalerait les numéros de tous les suivants. Tant que tous les
clients chargent le même fichier, cela reste cohérent, mais les journaux
d'expérimentation déjà enregistrés ne correspondraient plus.

**Changer la durée de transition.** Elle est fixée par le prototype C
([proto-c.js:99](../public/js/proto-c.js#L99)). Adapte le délai du serveur en
même temps ([RealmRoom.js:59](../server/RealmRoom.js#L59)).

**Ajouter un champ partagé** (par exemple un score). Ajoute-le au schéma
`Player` ([RealmRoom.js:36-50](../server/RealmRoom.js#L36-L50)), modifie-le dans
un gestionnaire de message du serveur, et lis-le côté client dans
`syncFromState` ([multi.js:302-341](../public/js/multi.js#L302-L341)) ou dans
`Avatar.update` ([multi.js:114](../public/js/multi.js#L114)).

**Ajouter une action** (par exemple attraper un objet). Côté serveur, un
`this.onMessage('grab', …)` dans `onCreate`
([RealmRoom.js:81-130](../server/RealmRoom.js#L81-L130)), qui vérifie la demande
et modifie l'état. Côté client, un appel à `send('grab', …)`
([multi.js:240](../public/js/multi.js#L240)), puis l'affichage du résultat lu
dans l'état.

# Limites connues

- La téléportation et les rayons en VR n'ont pas été testés dans un casque.
- Pas de collisions : on traverse les murs, dans les deux plans.
- La sélection n'est pas exclusive, et aucun objet ne peut être déplacé.
- Pas de voix (un service comme LiveKit serait à ajouter à côté).
- `realm-common.js`, `proto-c.js` et `proto-d.js` sont des copies : une
  correction faite dans les prototypes d'origine n'arrive pas ici
  automatiquement.
