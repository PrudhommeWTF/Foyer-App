// Quand une tâche doit rappeler, et à qui.
//
// Tout est pur et se calcule sur l'heure murale du foyer (Europe/Paris), en
// chaînes « AAAA-MM-JJTHH:MM » comparables : c'est ce qui permet de tester le
// planificateur sans horloge, et d'être insensible aux changements d'heure,
// une tâche « à 18 h » restant à 18 h.
//
// Le volume est décidé ici, pas dans le canal : un rappel par tâche qui en
// demande un, aux membres affectés (ou à tout le foyer quand la tâche n'a pas
// de responsable), et une notification quand quelqu'un d'autre m'affecte une
// tâche. Rien d'autre.
import type { TaskItem } from '../tasks/ops';
import { REMINDS } from '../tasks/ops';

/** Heure de référence d'une tâche datée sans heure, et heure du rappel « la veille ». */
export const MORNING = '09:00';
export const EVE = '18:00';
export const HOUSEHOLD_TZ = 'Europe/Paris';

/** Au-delà de ce retard, un rappel n'est plus envoyé : il est noté manqué. */
export const LATE_WINDOW_MIN = 120;

const pad = (n: number): string => String(n).padStart(2, '0');

/** L'heure murale du foyer, « AAAA-MM-JJTHH:MM », pour un instant donné. */
export function parisWall(at: Date = new Date()): string {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: HOUSEHOLD_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
  const hm = new Intl.DateTimeFormat('en-GB', { timeZone: HOUSEHOLD_TZ, hour: '2-digit', minute: '2-digit', hour12: false }).format(at);
  return `${day}T${hm === '24:00' ? '00:00' : hm}`;
}

/** Arithmétique sur l'heure murale : des minutes en plus ou en moins, calendrier compris. */
export function wallAdd(wall: string, minutes: number): string {
  const [d, hm] = wall.split('T');
  const [y, mo, da] = d.split('-').map(Number);
  const [h, mi] = hm.split(':').map(Number);
  const t = new Date(Date.UTC(y, mo - 1, da, h, mi + minutes));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}T${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}`;
}

/**
 * Les heures de silence du foyer. `from` peut être après `to` : la fenêtre
 * enjambe alors minuit, ce qui est le cas normal (21:30 à 07:00).
 */
export interface QuietHours { from: string; to: string; }

/** L'heure murale HH:MM tombe-t-elle dans la fenêtre de silence ? */
export function inQuiet(wall: string, q: QuietHours): boolean {
  if (!q.from || !q.to || q.from === q.to) return false;
  const hm = wall.slice(11, 16);
  return q.from < q.to ? hm >= q.from && hm < q.to : hm >= q.from || hm < q.to;
}

/**
 * Décale un instant hors des heures de silence, à la première minute de reprise.
 *
 * Un rappel qui tombe la nuit n'est pas perdu, il attend le matin : le perdre
 * ferait rater l'échéance, et l'envoyer quand même ferait sonner la maison à
 * trois heures. Une fenêtre qui enjambe minuit reporte au lendemain matin.
 */
export function deferPastQuiet(wall: string, q: QuietHours): string {
  if (!inQuiet(wall, q)) return wall;
  const jour = wall.slice(0, 10);
  const hm = wall.slice(11, 16);
  // Fenêtre à cheval sur minuit et instant situé avant minuit : la reprise est le lendemain.
  const lendemain = q.from > q.to && hm >= q.from;
  return `${lendemain ? wallAdd(`${jour}T00:00`, 24 * 60).slice(0, 10) : jour}T${q.to}`;
}

/**
 * L'instant mural où la tâche rappelle, ou null si elle ne rappelle pas.
 *
 * Les heures de silence, quand elles sont données, repoussent l'instant à la
 * reprise plutôt que d'annuler le rappel.
 */
export function fireAt(t: Pick<TaskItem, 'due' | 'time' | 'remind'>, quiet?: QuietHours): string | null {
  if (!t.due || !t.remind || !REMINDS.includes(t.remind)) return null;
  const ref = `${t.due}T${t.time || MORNING}`;
  const brut = t.remind === 'at' ? ref
    : t.remind === '1h' ? wallAdd(ref, -60)
    : t.remind === 'morning' ? `${t.due}T${MORNING}`
    : wallAdd(`${t.due}T${EVE}`, -24 * 60);
  return quiet ? deferPastQuiet(brut, quiet) : brut;
}

export interface ReminderHit {
  /** Clé d'idempotence : la tâche, l'échéance et le réglage. Une tâche reportée rappelle à nouveau. */
  key: string;
  taskId: string;
  memberIds: string[];
  title: string;
  body: string;
  fireAt: string;
}

/** « Aujourd’hui à 18:00 », « Demain », « Le 05/09 à 09:00 ». */
export function whenLabel(t: Pick<TaskItem, 'due' | 'time'>, nowWall: string): string {
  const today = nowWall.slice(0, 10);
  const tomorrow = wallAdd(today + 'T00:00', 24 * 60).slice(0, 10);
  const jour = t.due === today ? 'Aujourd’hui' : t.due === tomorrow ? 'Demain' : 'Le ' + t.due!.slice(8, 10) + '/' + t.due!.slice(5, 7);
  return t.time ? `${jour} à ${t.time}` : jour;
}

/**
 * Les rappels à envoyer maintenant, et ceux qu'on a manqués (service arrêté
 * plus de deux heures) : ceux-là sont notés, pas envoyés, un rappel de 18 h
 * reçu à 23 h ne servant plus à rien.
 */
export function dueReminders(
  tasks: TaskItem[],
  accountMemberIds: string[],
  nowWall: string,
  quiet?: QuietHours,
  /** Liste privée → son propriétaire : une tâche sans responsable n'y rappelle que lui. */
  privateOwners: Map<string, string> = new Map(),
  lateWindowMin = LATE_WINDOW_MIN,
): { hits: ReminderHit[]; missed: ReminderHit[] } {
  const floor = wallAdd(nowWall, -lateWindowMin);
  const hits: ReminderHit[] = [];
  const missed: ReminderHit[] = [];
  for (const t of tasks || []) {
    if (t.done) continue;
    const at = fireAt(t, quiet);
    if (!at || at > nowWall) continue;
    const owner = privateOwners.get(t.listId);
    const hit: ReminderHit = {
      key: `rem|${t.id}|${t.due}|${t.time || ''}|${t.remind}`,
      taskId: t.id,
      memberIds: t.who.length ? [...t.who] : accountMemberIds.filter((m) => !owner || m === owner),
      title: t.text,
      body: whenLabel(t, nowWall) + (t.cat ? ' · ' + t.cat : ''),
      fireAt: at,
    };
    (at >= floor ? hits : missed).push(hit);
  }
  return { hits, missed };
}

/**
 * Qui vient d'être affecté par quelqu'un d'autre : les membres présents après
 * et absents avant, sauf l'auteur du geste. Une tâche faite n'affecte personne.
 */
export function assignedBy(before: TaskItem | undefined, after: TaskItem | undefined, by: string | null): string[] {
  if (!after || after.done) return [];
  const avant = new Set(before?.who || []);
  return after.who.filter((m) => !avant.has(m) && m !== by);
}

/** Une liste de préparation vue par le planificateur : de quoi décider du rappel. */
export interface PrepList { id: string; name: string; kind: string; scope?: string; forMember?: string | null; departure?: string | null; remindDaysBefore?: number | null; }
/** Un membre vu par le planificateur : adulte (destinataire par défaut) et disposant d'un compte (donc d'appareils). */
export interface PrepMember { id: string; name: string; adult: boolean; hasAccount: boolean; }

/** Jours pleins entre deux jours « AAAA-MM-JJ » (positif si `to` est après `from`). */
function dayDiff(from: string, to: string): number {
  const [y1, m1, d1] = from.split('-').map(Number);
  const [y2, m2, d2] = to.split('-').map(Number);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86_400_000);
}

/**
 * Les rappels de préparation dus : pour chaque liste de préparation datée, un
 * rappel par jour à partir de 18 h, du jour « départ - N » à la veille du
 * départ, tant qu'il reste au moins un article non préparé. Le défaut de N est 3,
 * borné à [1, 30]. Destinataires : les adultes du foyer, plus le membre concerné
 * s'il a un compte. Une seule notification par liste et par jour, la clé portant
 * le jour.
 *
 * Pas de « manqué » ici : un rappel raté à 18 h part encore le soir même (même
 * clé), et le lendemain rouvre une fenêtre neuve. Rien à rattraper.
 */
export function preparationDue(lists: PrepList[], tasks: Pick<TaskItem, 'listId' | 'done'>[], members: PrepMember[], nowWall: string): ReminderHit[] {
  const hits: ReminderHit[] = [];
  // Avant 18 h, le rappel du jour n'est pas encore dû.
  if (nowWall.slice(11, 16) < EVE) return hits;
  const today = nowWall.slice(0, 10);
  const adults = members.filter((m) => m.adult && m.hasAccount).map((m) => m.id);
  const accounts = new Set(members.filter((m) => m.hasAccount).map((m) => m.id));
  const name = (id: string): string => members.find((m) => m.id === id)?.name || '';
  for (const l of lists || []) {
    if (l.kind !== 'preparation' || !l.departure) continue;
    const n = Math.min(30, Math.max(1, l.remindDaysBefore ?? 3));
    const first = wallAdd(l.departure + 'T00:00', -n * 24 * 60).slice(0, 10);
    // Fenêtre [départ - N, veille du départ] : rien avant, rien le jour du départ ni après.
    if (today < first || today >= l.departure) continue;
    const reste = (tasks || []).filter((t) => t.listId === l.id && !t.done).length;
    if (!reste) continue;
    const jours = dayDiff(today, l.departure);
    const qui = l.forMember ? name(l.forMember) : '';
    const recipients = new Set(adults);
    if (l.forMember && accounts.has(l.forMember)) recipients.add(l.forMember);
    hits.push({
      key: `prep|${l.id}|${today}`,
      taskId: l.id,
      memberIds: [...recipients],
      title: l.name,
      body: `${qui ? 'Départ de ' + qui : 'Départ'} dans ${jours} jour${jours > 1 ? 's' : ''} : il reste ${reste} affaire${reste > 1 ? 's' : ''} à préparer.`,
      fireAt: today + 'T' + EVE,
    });
  }
  return hits;
}

/** Le mois précédent celui de l'instant mural, « AAAA-MM ». */
export function previousMonth(nowWall: string): string {
  const [y, m] = nowWall.slice(0, 7).split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 2, 1));
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`;
}

/** « Septembre 2026 » pour « 2026-09 », dans la locale du foyer. */
function monthLabel(mois: string): string {
  return new Intl.DateTimeFormat('fr-FR', { month: 'long', year: 'numeric', timeZone: HOUSEHOLD_TZ }).format(new Date(mois + '-01T12:00:00Z'));
}

/** L'état d'un employé pour un mois donné, vu par le planificateur (module Employé à domicile). */
export interface EmpMonthState { id: string; name: string; role: string; minutes: number; status: string; }

/**
 * Le rappel de déclaration CESU dû : à partir du jour `rappelJour` du mois (défaut 3,
 * borné [1, 10]), à 9 h, un rappel par employé dont le mois précédent a des présences
 * et n'est pas encore déclaré ni marqué sans présence. Une seule notification par
 * employé et par mois (la clé porte le mois) : un rappel unique, pas un harcèlement.
 *
 * Destinataires : les adultes du foyer (le module est réservé aux adultes, un enfant
 * n'en reçoit jamais rien). Pas de « manqué » : un rappel raté un jour repart le
 * lendemain tant que le mois reste ouvert, la clé mensuelle dédoublonnant l'envoi.
 */
export function cesuDue(emps: EmpMonthState[], month: string, adults: string[], nowWall: string, rappelJour: number): ReminderHit[] {
  const hits: ReminderHit[] = [];
  // Avant 9 h, ou avant le jour de rappel, ou sans adulte à prévenir : rien.
  if (nowWall.slice(11, 16) < MORNING || !adults.length) return hits;
  const seuil = Math.min(10, Math.max(1, Number.isFinite(rappelJour) ? rappelJour : 3));
  if (Number(nowWall.slice(8, 10)) < seuil) return hits;
  for (const e of emps || []) {
    if (e.minutes <= 0 || e.status !== 'ouvert') continue;
    const quoi = e.role === 'menage' ? 'le ménage' : e.name;
    hits.push({
      key: `emp|${e.id}|${month}`,
      taskId: 'emp-' + e.id,
      memberIds: [...adults],
      title: 'Déclaration CESU à faire',
      body: `${monthLabel(month)} : pensez à déclarer ${quoi} sur cesu.urssaf.fr.`,
      fireAt: nowWall.slice(0, 10) + 'T' + MORNING,
    });
  }
  return hits;
}

/** Une garantie d'équipement vue par le planificateur : déjà calculée (voir equipements/warranty.ts). */
export interface WarrantyWatch { id: number; name: string; until: string; daysLeft: number; }

/**
 * Le rappel de fin de garantie (module Équipements) : une garantie qui se
 * termine dans moins de `alertDays` jours (réglage eqpGarantieAlerteJours)
 * prévient les adultes, à partir de 9 h, **une seule fois par fiche et par date
 * de fin** : la clé porte la date, si bien qu'une garantie prolongée prévient à
 * nouveau à l'approche de sa nouvelle fin, et qu'un réglage changé ne fait pas
 * repartir un rappel déjà reçu.
 *
 * Le jour même de la fin compte encore (« jusqu'au » est inclusif). Une
 * garantie déjà terminée ne rappelle plus : il est trop tard pour agir.
 */
export function warrantyDue(items: WarrantyWatch[], adults: string[], nowWall: string, alertDays: number): ReminderHit[] {
  if (nowWall.slice(11, 16) < MORNING || !adults.length) return [];
  const fr = (d: string): string => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
  return (items || []).filter((w) => w.daysLeft >= 0 && w.daysLeft < alertDays).map((w) => ({
    key: `eqp-garantie|${w.id}|${w.until}`,
    taskId: 'eqp-' + w.id,
    memberIds: [...adults],
    title: 'Garantie bientôt terminée',
    body: `${w.name} : sous garantie jusqu’au ${fr(w.until)}`
      + (w.daysLeft === 0 ? ', dernier jour.' : ` (encore ${w.daysLeft} jour${w.daysLeft > 1 ? 's' : ''}).`),
    fireAt: nowWall.slice(0, 10) + 'T' + MORNING,
  }));
}
