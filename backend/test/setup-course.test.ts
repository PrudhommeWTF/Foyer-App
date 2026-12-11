// Deux POST /setup simultanés (double clic, deux onglets) : un seul foyer.
// Le premier contrôle « aucun compte » passe pour les deux pendant le hachage
// bcrypt ; sans second contrôle dans la transaction, deux administrateurs
// étaient créés, liés au même membre m1.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, it } from 'node:test';
import { SECRET, appel } from './securite-helpers';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foyer-setup-'));
let server: http.Server | undefined;
after(async () => {
  if (server) await new Promise<void>((r) => server!.close(() => r()));
  fs.rmSync(dir, { recursive: true, force: true });
});

it('deux POST /setup en parallèle : un seul compte créé', async () => {
  process.env.FOYER_DATA_DIR = dir;
  process.env.FOYER_DB_PATH = path.join(dir, 'foyer.db');
  process.env.FOYER_JWT_SECRET = SECRET;
  const { app } = await import('../src/server');
  server = http.createServer(app);
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
  const corps = (email: string) => ({ household: { name: 'Foyer' }, admin: { name: 'Thomas', email, password: 'MotDePasseSolide1' } });
  const [a, b] = await Promise.all([appel(base, 'POST', '/setup', corps('a@example.fr')), appel(base, 'POST', '/setup', corps('b@example.fr'))]);
  assert.deepEqual([a.status, b.status].sort(), [201, 409]);
  const { countUsers } = await import('../src/db');
  assert.equal(countUsers(), 1);
});
