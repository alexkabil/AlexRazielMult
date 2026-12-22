# Changement de plan, multi-utilisateurs (WebXR + Colyseus)

Version à plusieurs du prototype D (fenêtre sur l'autre plan, objets propres à un plan, murs ancres).
Chaque joueur bascule **de son côté** entre le plan matériel et le plan spectral.

- **Déplacement** : stick (continu) et/ou téléportation, au choix dans le panneau.
- **Les autres joueurs** : avatar (tête, buste, mains), **rayon d'interaction** jusqu'à l'objet visé, nom et plan.
  Un joueur qui n'est pas dans votre plan apparaît en **fantôme** ; à travers la **fenêtre** (F) il redevient net.
- **Sélection** : chacun sélectionne les objets **de son plan** (le serveur vérifie). La sélection des autres
  apparaît comme un anneau à leur couleur, discret si l'objet n'existe pas dans votre plan.
  Changer de plan annule une sélection devenue impossible.

## Lancer

```
npm install
npm start
```

Puis ouvrir http://localhost:2567 (plusieurs onglets ou plusieurs appareils pour tester à plusieurs).
Le code de salle se met dans l'adresse (`?room=atelier`) : chaque code est une salle séparée (12 joueurs maximum).

### Sur Quest

- Par câble : `adb reverse tcp:2567 tcp:2567`, puis http://localhost:2567 dans le navigateur du casque.
- Sans câble : WebXR exige le HTTPS. Passez par un tunnel (Cloudflare Tunnel, ngrok) ou par un serveur avec
  certificat (voir « Déployer » plus bas).

## Commandes

| | Ordinateur | VR |
|---|---|---|
| Changer de plan | `R` / `Espace` | A ou X |
| Se déplacer | `ZQSD` / `WASD` | stick gauche |
| Tourner | glisser la souris | stick droit gauche/droite (par crans) |
| Se téléporter | maintenir `T` en visant le sol, relâcher | stick droit vers l'avant, viser, relâcher |
| Sélectionner | clic | gâchette |
| Fenêtre sur l'autre plan | `F` | poignée gauche maintenue, ou Y |

## Organisation

| Fichier | Rôle |
|---|---|
| `server/index.js` | Serveur Express + Colyseus sur un seul port : fichiers du client, SDK client, salles |
| `server/RealmRoom.js` | État partagé (schémas) et règles : plan, délai entre bascules, sélection autorisée, journal |
| `public/index.html` | Scène A-Frame (rig, manettes, décor) |
| `public/js/realm-common.js`, `proto-c.js`, `proto-d.js` | **Copies** des fichiers des prototypes (`../js/`) ; seul `realm-common.js` est modifié (crochets réseau, identifiants d'objets, mode de déplacement) |
| `public/js/teleport.js` | Téléportation (arc en VR, cible souris sur ordinateur) |
| `public/js/multi.js` | Accueil, connexion, envoi de la pose, avatars, rayons et sélections des autres, panneau |
| `docs/` | Guide du code avec références aux lignes (`documentation.md`), et sa génération HTML |

### Documentation HTML

`npm run docs` (pandoc requis) génère `docs/html/index.html` : le guide, avec un
sommaire, dont chaque référence ouvre une page source numérotée avec les lignes
concernées surlignées. Le script ([docs/build.mjs](docs/build.mjs)) vérifie au
passage que chaque référence tombe dans le fichier et sur une ligne non vide.
Les pages sont autonomes (styles intégrés) : on peut ouvrir `index.html`
directement depuis l'explorateur.

### Ce qui passe sur le réseau

- **Client → serveur** : `pose` 20 fois par seconde (tête, deux rayons, compteur de téléportations),
  `realm` (demande de changement de plan), `select` (identifiant d'objet, ou vide pour désélectionner).
- **Serveur → clients** : l'état (`players`), en deltas binaires toutes les 50 ms.
- **Qui décide** : chaque client décide de sa propre pose ; le serveur décide du plan et de la sélection.
  Une bascule demandée part au serveur, qui la valide puis la renvoie : la transition commence alors chez tous.
- **Identifiants d'objets** : `o<numéro>:<n|m|s>` (deux plans / matériel / spectral). Le décor est généré dans
  le même ordre chez tout le monde : si vous ajoutez des objets, ajoutez-les à la fin pour ne pas décaler les numéros
  pendant une session.

### Journal d'expérimentation

Le serveur écrit chaque événement (arrivée, départ, coupure, changement de plan, sélection) dans
`data/events-AAAA-MM-JJ.jsonl`, une ligne JSON horodatée par le serveur. Les poses ne sont pas enregistrées.

## Déployer (Docker)

```
docker build -t realm-multi .
docker run -d --restart unless-stopped -p 2567:2567 -v ./data:/app/data realm-multi
```

En production, mettez Caddy devant (HTTPS automatique, WebSockets transmis sans réglage) :

```
xr.mondomaine.fr {
    reverse_proxy app:2567
}
```

## Limites connues

- La téléportation en VR (arc depuis la manette droite) n'a pas été testée dans un casque, seulement sur ordinateur.
- Pas de collisions : on traverse les murs, y compris ceux d'un seul plan.
- La sélection n'est pas exclusive : plusieurs joueurs peuvent sélectionner le même objet.
- Pas de voix : pour parler, il faudra un service WebRTC à part (LiveKit, par exemple).
- Les fichiers de `public/js/` sont des copies : une évolution des prototypes d'origine n'y est pas reportée automatiquement.
