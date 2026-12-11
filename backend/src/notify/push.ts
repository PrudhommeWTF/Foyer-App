// Le canal Web Push : clés VAPID, abonnements des appareils, envoi, et le
// journal de ce qui est parti.
//
// Ce qu'il faut savoir avant de lire la suite : le push est **muet quand il
// casse**. Le service push d'Apple ou de Google répond « accepté » et ne rend
// aucun compte de ce que le téléphone en fait ; un abonnement peut mourir sans
// que personne ne le sache (icône supprimée de l'écran d'accueil, autorisation
// retirée). Tout ce que ce module peut faire, il le fait : retirer les
// abonnements que le service déclare morts (404, 410), garder la date du
// dernier envoi accepté et la dernière erreur par appareil, et journaliser
// chaque envoi. C'est ce que l'écran Paramètres montre.
import type { Database } from 'better-sqlite3';
import webpush from 'web-push';

export interface PushDevice {
  id: number; memberId: string; endpoint: string; p256dh: string; auth: string;
  ua: string; createdAt: string; lastOkAt: string | null; lastError: string | null;
}

export interface PushPayload {
  kind: 'reminder' | 'assigned' | 'test' | 'ecole';
  title: string;
  body: string;
  /** Adresse ouverte au tap. Vide : la racine de l'application. */
  url?: string;
  taskId?: string;
  /** Regroupe les notifications d'une même tâche : la dernière remplace la précédente. */
  tag?: string;
}

/** Ce qu'un envoi à un appareil a donné. `statusCode` vient du service push. */
export type Sender = (device: PushDevice, payload: PushPayload) => Promise<void>;

/**
 * Ce qu'un envoi a donné pour un membre.
 *
 * `partial` existe parce que le reste mentait : avec deux appareils dont un
 * seul répond, le journal notait « envoyé » et jetait l'échec de l'autre. Un
 * téléphone qui ne sonne plus se présentait alors comme un envoi réussi.
 */
export type SendStatus = 'sent' | 'partial' | 'no-device' | 'failed' | 'missed' | 'skipped';
export interface MemberReport {
  memberId: string;
  status: SendStatus;
  /** Appareils atteints, sur `total` abonnés. */
  devices: number;
  total: number;
  error: string | null;
}
export interface SendReport { key: string; members: MemberReport[]; }

let database: Database;
/**
 * Le sujet est résolu **à chaque envoi**, pas une fois au démarrage : il peut
 * dépendre de l'adresse publique du foyer, qui est un réglage. La corriger
 * répare les rappels sans redémarrer le service.
 */
let subject: () => string = () => FALLBACK_SUBJECT;
let sender: Sender = async (d, p) => {
  await webpush.sendNotification(
    { endpoint: d.endpoint, keys: { p256dh: d.p256dh, auth: d.auth } },
    JSON.stringify(p),
    // Un timeout borne l'envoi : sans lui, `web-push` n'en impose aucun, et un
    // hôte qui accepte la connexion sans jamais répondre tiendrait le socket
    // ouvert indéfiniment (slow-loris).
    { TTL: 6 * 3600, timeout: 10000, vapidDetails: { subject: subject(), publicKey: keys.publicKey, privateKey: keys.privateKey } },
  );
};
let keys = { publicKey: '', privateKey: '' };

/** Remplace l'envoi réel, pour les tests. */
export function setSender(s: Sender): void { sender = s; }

/**
 * Le contact déclaré au service push quand rien d'autre ne convient.
 *
 * C'est le dépôt du projet : une adresse réelle, joignable, et qui ne dépend
 * d'aucune configuration. Elle vaut mieux qu'une adresse locale, qu'Apple
 * refuse (voir `resolveVapidSubject`).
 */
export const FALLBACK_SUBJECT = 'https://github.com/PrudhommeWTF/Foyer-App';

/** Un sujet écarté, et pourquoi. Le démarrage le dit, plutôt que d'échouer plus tard. */
export interface SubjectChoice { subject: string; rejected: { value: string; reason: string } | null; }

/**
 * Le contact que le service push peut joindre, tel qu'il part dans le jeton VAPID.
 *
 * **Apple refuse un contact qui ne mène nulle part** et répond alors 403
 * (`BadJwtToken`), sans que rien d'autre ne le laisse deviner. Le défaut
 * historique, « mailto:foyer@localhost », passe au travers du garde de la
 * bibliothèque : sur une adresse `mailto:`, `URL.hostname` est vide, donc son
 * contrôle du « localhost » ne se déclenche jamais. D'où ce contrôle-ci, qui
 * regarde le domaine réel de l'adresse.
 *
 * Les candidats sont essayés dans l'ordre : ce que l'exploitant a posé, puis
 * l'adresse publique du foyer, puis le dépôt du projet. Le premier qui tient la
 * route gagne, et celui qui a été écarté est nommé.
 */
export function resolveVapidSubject(input: { env?: string; publicUrl?: string }): SubjectChoice {
  let rejected: SubjectChoice['rejected'] = null;
  for (const value of [input.env, input.publicUrl]) {
    if (!value) continue;
    const reason = subjectProblem(value);
    if (!reason) return { subject: value, rejected };
    // Seul le premier refus est rapporté : c'est celui que quelqu'un a posé
    // exprès, donc celui qu'il faut corriger.
    rejected ||= { value, reason };
  }
  return { subject: FALLBACK_SUBJECT, rejected };
}

/** Ce qui empêche un sujet de servir, ou une chaîne vide quand il convient. */
export function subjectProblem(value: string): string {
  let url: URL;
  try { url = new URL(value); } catch { return 'ce n’est pas une adresse valide'; }
  if (url.protocol !== 'https:' && url.protocol !== 'mailto:') return 'seules les adresses « https: » et « mailto: » sont acceptées';
  // Sur un « mailto: », le domaine est dans le chemin, pas dans le hostname.
  const domaine = url.protocol === 'mailto:' ? (url.pathname.split('@')[1] || '') : url.hostname;
  if (!domaine) return 'aucun domaine dans cette adresse';
  if (domaine === 'localhost' || domaine.endsWith('.localhost') || domaine.endsWith('.local')) {
    return 'une adresse locale, qu’Apple refuse (erreur 403 BadJwtToken)';
  }
  if (!domaine.includes('.')) return 'un domaine sans point ne mène nulle part, et Apple le refuse';
  return '';
}

/**
 * Prépare le canal : les clés VAPID sont générées une fois et gardées en base
 * (`hh_meta`), parce qu'en changer invalide tous les abonnements. Une paire
 * fournie par l'environnement l'emporte, pour qui veut la tenir ailleurs.
 */
export function initPush(
  db: Database,
  env: { publicKey?: string; privateKey?: string; subject?: string } = {},
  publicUrl: () => string = () => '',
): { publicKey: string; generated: boolean; subject: SubjectChoice } {
  database = db;
  const read = (k: string): string => (db.prepare('SELECT value FROM hh_meta WHERE key = ?').get(k) as { value: string } | undefined)?.value || '';
  let generated = false;
  if (env.publicKey && env.privateKey) {
    keys = { publicKey: env.publicKey, privateKey: env.privateKey };
  } else {
    keys = { publicKey: read('vapid_public'), privateKey: read('vapid_private') };
    if (!keys.publicKey || !keys.privateKey) {
      keys = webpush.generateVAPIDKeys();
      const put = db.prepare("INSERT INTO hh_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
      put.run('vapid_public', keys.publicKey);
      put.run('vapid_private', keys.privateKey);
      generated = true;
    }
  }
  // Le sujet est le contact que le service push peut joindre. Il est recalculé à
  // chaque envoi, pour que corriger l'adresse publique du foyer répare les
  // rappels sans redémarrage.
  subject = () => resolveVapidSubject({ env: env.subject, publicUrl: publicUrl() }).subject;
  return { publicKey: keys.publicKey, generated, subject: resolveVapidSubject({ env: env.subject, publicUrl: publicUrl() }) };
}

export function publicKey(): string { return keys.publicKey; }

const rowToDevice = (r: Record<string, unknown>): PushDevice => ({
  id: r['id'] as number, memberId: r['member_id'] as string, endpoint: r['endpoint'] as string,
  p256dh: r['p256dh'] as string, auth: r['auth'] as string, ua: (r['ua'] as string) || '',
  createdAt: r['created_at'] as string, lastOkAt: (r['last_ok_at'] as string) || null, lastError: (r['last_error'] as string) || null,
});

export function listDevices(memberId?: string): PushDevice[] {
  const rows = memberId
    ? database.prepare('SELECT * FROM hh_push_subs WHERE member_id = ? ORDER BY id').all(memberId)
    : database.prepare('SELECT * FROM hh_push_subs ORDER BY id').all();
  return (rows as Record<string, unknown>[]).map(rowToDevice);
}

/** Enregistre un appareil. Un même abonnement ré-envoyé (rechargement de la page) ne fait pas de doublon. */
export function addDevice(memberId: string, sub: { endpoint: string; keys: { p256dh: string; auth: string } }, ua: string): PushDevice {
  database.prepare(`INSERT INTO hh_push_subs (member_id, endpoint, p256dh, auth, ua) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(endpoint) DO UPDATE SET member_id = excluded.member_id, p256dh = excluded.p256dh, auth = excluded.auth, ua = excluded.ua`)
    .run(memberId, sub.endpoint, sub.keys.p256dh, sub.keys.auth, ua.slice(0, 200));
  return rowToDevice(database.prepare('SELECT * FROM hh_push_subs WHERE endpoint = ?').get(sub.endpoint) as Record<string, unknown>);
}

/** Retire un appareil. Un membre ne retire que les siens. */
export function removeDevice(memberId: string, id: number): boolean {
  return database.prepare('DELETE FROM hh_push_subs WHERE id = ? AND member_id = ?').run(id, memberId).changes > 0;
}
/** Retire l'abonnement de ce navigateur, qu'il désigne par son adresse. */
export function removeDeviceByEndpoint(memberId: string, endpoint: string): boolean {
  return database.prepare('DELETE FROM hh_push_subs WHERE endpoint = ? AND member_id = ?').run(endpoint, memberId).changes > 0;
}

/** La forme minimale d'un abonnement tel que le navigateur le rend. */
export function isSubscription(v: unknown): v is { endpoint: string; keys: { p256dh: string; auth: string } } {
  const s = v as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | null;
  return !!s && typeof s.endpoint === 'string' && /^https:\/\//.test(s.endpoint) && !!s.keys
    && typeof s.keys.p256dh === 'string' && typeof s.keys.auth === 'string';
}

/**
 * Les domaines des services push des navigateurs. Le serveur émet un POST vers
 * l'endpoint d'un abonnement : sans contrôle d'hôte, un membre pourrait faire
 * pointer cet envoi sur une adresse interne (`https://192.168.1.1/`) et s'en
 * servir pour cartographier le réseau du foyer (SSRF aveugle). Ces quatre
 * domaines couvrent Chrome/Android (FCM), Firefox, Edge/Windows et Safari/Apple,
 * soit la totalité des navigateurs qui savent s'abonner au Web Push.
 */
const PUSH_HOSTS = ['fcm.googleapis.com', 'push.services.mozilla.com', 'notify.windows.com', 'push.apple.com'];

/** Vrai si l'endpoint vise un service push connu, et non une adresse arbitraire. */
export function isPushEndpointAllowed(endpoint: string): boolean {
  let host: string;
  try { host = new URL(endpoint).hostname.toLowerCase(); } catch { return false; }
  return PUSH_HOSTS.some((h) => host === h || host.endsWith('.' + h));
}

export interface SentRow { key: string; memberId: string; kind: string; taskId: string | null; title: string; status: SendStatus; error: string | null; sentAt: string; }

/** Les derniers envois, tous membres confondus : c'est l'écran d'état. */
export function recentSends(limit = 30, memberId: string | null = null): SentRow[] {
  return (database.prepare('SELECT * FROM hh_notif_sent WHERE ? IS NULL OR member_id = ? ORDER BY sent_at DESC, rowid DESC LIMIT ?').all(memberId, memberId, limit) as Record<string, unknown>[]).map((r) => ({
    key: r['key'] as string, memberId: r['member_id'] as string, kind: r['kind'] as string, taskId: (r['task_id'] as string) || null,
    title: r['title'] as string, status: r['status'] as SendStatus, error: (r['error'] as string) || null, sentAt: r['sent_at'] as string,
  }));
}

function alreadySent(key: string, memberId: string): boolean {
  return !!database.prepare('SELECT 1 FROM hh_notif_sent WHERE key = ? AND member_id = ?').get(key, memberId);
}

function record(key: string, memberId: string, payload: PushPayload, status: SendStatus, error: string | null): void {
  database.prepare(`INSERT INTO hh_notif_sent (key, member_id, kind, task_id, title, status, error) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(key, member_id) DO UPDATE SET status = excluded.status, error = excluded.error, sent_at = datetime('now')`)
    .run(key, memberId, payload.kind, payload.taskId ?? null, payload.title, status, error);
  // Pruned by age, not count: this is the only anti-duplicate memory, and some keys must outlive
  // a busy month (CESU month left open, warranty alert window up to 180 days, weekly reports).
  database.prepare("DELETE FROM hh_notif_sent WHERE sent_at < datetime('now', '-400 days')").run();
}

/**
 * Ce que le service push a répondu, en une poignée de mots.
 *
 * Sans cela, un refus se résume à « HTTP 403 » et n'est **pas diagnosticable** :
 * c'est le corps de la réponse qui nomme la cause (« BadJwtToken » quand le
 * contact déclaré ne convient pas, « VapidPkHashMismatch » quand l'appareil
 * s'est abonné avec d'autres clés). Le corps est tronqué : il n'a pas vocation
 * à remplir une colonne de base.
 */
export function reasonOf(e: unknown): string {
  const body = (e as { body?: unknown }).body;
  const texte = typeof body === 'string' ? body : body ? JSON.stringify(body) : '';
  const propre = texte.replace(/\s+/g, ' ').trim();
  if (!propre) return '';
  // Apple et Google répondent du JSON : « {"reason":"BadJwtToken"} ».
  const m = /"reason"\s*:\s*"([^"]+)"/.exec(propre);
  return ' : ' + (m ? m[1] : propre.slice(0, 120));
}

/**
 * Ce qu'un envoi incomplet raconte : combien d'appareils ont répondu, et
 * pourquoi les autres n'ont pas.
 *
 * Les raisons identiques sont fusionnées : trois appareils qui refusent tous
 * pour la même cause tiennent en une ligne, et c'est cette cause qu'on veut lire.
 */
export function detailOf(ok: number, total: number, echecs: string[]): string {
  const raisons = [...new Set(echecs)].join(' ; ');
  return total > 1 ? `${ok} appareil sur ${total} · ${raisons}` : raisons;
}

/** Note un rappel manqué (service arrêté trop longtemps), sans l'envoyer. Une fois. */
export function recordMissed(key: string, memberIds: string[], payload: PushPayload): number {
  let n = 0;
  for (const m of memberIds) { if (alreadySent(key, m)) continue; record(key, m, payload, 'missed', 'Service arrêté au moment du rappel.'); n++; }
  return n;
}

/**
 * Envoie à chaque membre, sur tous ses appareils. Idempotent par clé et
 * membre : rejouée après un redémarrage, elle ne renvoie rien. Un appareil que
 * le service push déclare mort est retiré, et ça se voit dans le journal.
 */
export async function notify(key: string, memberIds: string[], payload: PushPayload): Promise<SendReport> {
  const members: MemberReport[] = [];
  for (const memberId of [...new Set(memberIds)]) {
    if (alreadySent(key, memberId)) { members.push({ memberId, status: 'skipped', devices: 0, total: 0, error: null }); continue; }
    const devices = listDevices(memberId);
    if (!devices.length) { record(key, memberId, payload, 'no-device', null); members.push({ memberId, status: 'no-device', devices: 0, total: 0, error: null }); continue; }
    let ok = 0;
    const echecs: string[] = [];
    for (const d of devices) {
      try {
        await sender(d, payload);
        ok++;
        database.prepare("UPDATE hh_push_subs SET last_ok_at = datetime('now'), last_error = NULL WHERE id = ?").run(d.id);
      } catch (e) {
        const code = (e as { statusCode?: number }).statusCode;
        const msg = code ? `HTTP ${code}${reasonOf(e)}` : (e as Error).message;
        if (code === 404 || code === 410) {
          // Abonnement mort : l'icône a été retirée, ou l'autorisation révoquée.
          database.prepare('DELETE FROM hh_push_subs WHERE id = ?').run(d.id);
          echecs.push(`abonnement expiré (${msg}), appareil retiré`);
        } else {
          database.prepare('UPDATE hh_push_subs SET last_error = ? WHERE id = ?').run(msg, d.id);
          echecs.push(msg);
        }
      }
    }
    // Un envoi partiel n'est pas un envoi réussi : le dire, avec le compte et
    // les raisons. C'est la seule façon de voir qu'un appareil est resté muet
    // quand un autre a répondu.
    const status: SendStatus = ok === 0 ? 'failed' : echecs.length ? 'partial' : 'sent';
    const error = echecs.length ? detailOf(ok, devices.length, echecs) : null;
    record(key, memberId, payload, status, error);
    members.push({ memberId, status, devices: ok, total: devices.length, error });
  }
  return { key, members };
}
