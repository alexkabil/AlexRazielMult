/* =============================================================================
 *  Serveur : fichiers du client WebXR + salles Colyseus, sur le même port.
 *  Lancer avec `npm start` (port 2567 par défaut, variable PORT pour changer).
 * ============================================================================= */
import { Server, WebSocketTransport } from 'colyseus';
import express from 'express';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { RealmRoom } from './RealmRoom.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(here, '..', 'public');
const require = createRequire(import.meta.url);
const sdkDir = path.dirname(require.resolve('@colyseus/sdk/package.json'));
const port = Number(process.env.PORT) || 2567;

const server = new Server({
  transport: new WebSocketTransport(),
  greet: false,
  express: (app) => {
    // SDK client Colyseus (version navigateur, variable globale `Colyseus`)
    app.get('/vendor/colyseus.js', (req, res) => res.sendFile(path.join(sdkDir, 'dist', 'colyseus.js')));
    app.use(express.static(publicDir));
  },
});

// Une salle par code (?room=...) : deux groupes peuvent jouer en parallèle
server.define('realm', RealmRoom).filterBy(['room']);

await server.listen(port);
console.log(`Serveur prêt : http://localhost:${port}`);
