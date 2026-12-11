// Le planificateur des rappels : une fois par minute, calée sur la minute.
//
// Il lit le document, demande à reminders.ts ce qui est dû, et l'envoie. Il
// ne garde aucun état : le journal `hh_notif_sent` est la seule mémoire, ce
// qui rend un redémarrage sans conséquence (rien n'est renvoyé deux fois) et
// une longue coupure lisible (les rappels tombés pendant sont notés manqués).
import type { TaskItem } from '../tasks/ops';
import { ENTRETIEN_LIST_ID } from '../entretien/list';
import { PushPayload, SendReport, notify, recordMissed } from './push';
import { EmpMonthState, PrepList, PrepMember, QuietHours, ReminderHit, WarrantyWatch, cesuDue, dueReminders, parisWall, preparationDue, previousMonth, warrantyDue } from './reminders';

export interface SchedulerDeps {
  tasks: () => TaskItem[];
  /** Les listes du foyer : listes de préparation datées, et propriétaire des listes privées. */
  lists: () => PrepList[];
  /** Les membres du foyer, avec adulte/compte, pour choisir les destinataires d'un rappel de préparation. */
  members: () => PrepMember[];
  /** Les membres qui ont un compte : c'est à eux qu'une tâche sans responsable rappelle. */
  accounts: () => string[];
  /** Les adultes du foyer disposant d'un compte : destinataires du rappel CESU (module Employé à domicile, réservé aux adultes). */
  adults: () => string[];
  /** L'état d'un mois donné pour chaque employé actif : de quoi décider du rappel CESU. Relu à chaque minute. */
  employes: (month: string) => EmpMonthState[];
  /** Le jour du mois à partir duquel rappeler la déclaration CESU (réglage empRappelJour). */
  rappelJour: () => number;
  /** Adresse ouverte au tap sur la notification. */
  url: () => string;
  /**
   * Les réglages du foyer au moment du passage. Relus à chaque minute : couper
   * les rappels avant de partir en vacances ne doit pas demander de redémarrer
   * le service.
   */
  rules: () => { paused: boolean; quiet: QuietHours };
  /** Ce membre veut-il ce genre de rappel sur son téléphone ? `entretien` : les gestes de la liste Entretien ; `garantie` : les fins de garantie. */
  wants: (memberId: string, kind: 'reminder' | 'assigned' | 'entretien' | 'garantie' | 'revisions' | 'epopee') => boolean;
  /**
   * Les garanties d'équipement en cours, calculées à la date du jour, et le seuil
   * d'alerte (eqpGarantieAlerteJours). Vide quand le module Équipements est éteint.
   */
  garanties: () => { items: WarrantyWatch[]; alertDays: number };
  /**
   * Les bilans du dimanche du module Révisions dus à cet instant mural (voir
   * revisions/bilan.ts, weeklyHits). Vide quand le module est éteint.
   */
  revisionsWeekly: (nowWall: string) => ReminderHit[];
  /** Les bilans du dimanche du module Épopée dus à cet instant mural (voir epopee/bilan.ts, weeklyHits). Vide quand le module est éteint. */
  epopeeWeekly: (nowWall: string) => ReminderHit[];
  /** Le module Entretien est-il actif ? Éteint, ses gestes ne rappellent plus (ils restent dans la base). */
  entretienOn: () => boolean;
  log: (line: string) => void;
}

const payloadOf = (h: ReminderHit, url: string): PushPayload =>
  ({ kind: 'reminder', title: h.title, body: h.body, url, taskId: h.taskId, tag: 'task-' + h.taskId });
const prepPayloadOf = (h: ReminderHit, url: string): PushPayload =>
  ({ kind: 'reminder', title: h.title, body: h.body, url, taskId: h.taskId, tag: 'prep-' + h.taskId });
const cesuPayloadOf = (h: ReminderHit, url: string): PushPayload =>
  ({ kind: 'reminder', title: h.title, body: h.body, url, taskId: h.taskId, tag: 'cesu-' + h.taskId });
const warrantyPayloadOf = (h: ReminderHit, url: string): PushPayload =>
  ({ kind: 'reminder', title: h.title, body: h.body, url, tag: h.taskId });
/** Le tap sur un bilan ouvre le suivi de l'enfant (« rev-<membre> », voir sw.js). */
const revisionsPayloadOf = (h: ReminderHit, url: string): PushPayload =>
  ({ kind: 'reminder', title: h.title, body: h.body, url, tag: 'rev-' + h.taskId });

/** Le tap sur un bilan de l'Épopée ouvre le conseil de famille (« epo-<membre> », voir sw.js). */
const epopeePayloadOf = (h: ReminderHit, url: string): PushPayload =>
  ({ kind: 'reminder', title: h.title, body: h.body, url, tag: 'epo-' + h.taskId });

/** Ce qu'un envoi a atteint, par membre, pour le journal (vide quand tout a été ignoré). */
const reached = (r: SendReport): string => r.members.filter((m) => m.status !== 'skipped')
  .map((m) => `${m.memberId} : ${m.status === 'sent' ? m.devices + ' appareil(s)' : m.status === 'no-device' ? 'aucun appareil abonné' : 'échec (' + m.error + ')'}`)
  .join(' ; ');

/** Un passage. Exporté pour les tests, et pour forcer un passage à la main. */
export async function tick(deps: SchedulerDeps, nowWall = parisWall()): Promise<void> {
  const { paused, quiet } = deps.rules();
  // Suspendu : on ne calcule rien et on ne note rien. À la reprise, les rappels
  // de la période ne sont pas rattrapés, et l'écran le dit avant de suspendre.
  if (paused) return;

  // Les gestes d'entretien rappellent comme toute tâche, sauf que chacun choisit
  // de les recevoir à part (entretienRappel), et qu'un module éteint les tait.
  const all = deps.tasks();
  const gestes = new Set(all.filter((t) => t.listId === ENTRETIEN_LIST_ID).map((t) => t.id));
  const entretienOn = deps.entretienOn();
  const tasks = entretienOn ? all : all.filter((t) => !gestes.has(t.id));
  const wantsHit = (h: ReminderHit, m: string): boolean => deps.wants(m, gestes.has(h.taskId) ? 'entretien' : 'reminder');

  const privateOwners = new Map(deps.lists().filter((l) => l.scope && l.scope !== 'shared').map((l) => [l.id, l.scope!]));
  const { hits, missed } = dueReminders(tasks, deps.accounts(), nowWall, quiet, privateOwners);
  for (const h of missed) {
    const pour = h.memberIds.filter((m) => wantsHit(h, m));
    if (!pour.length) continue;
    const n = recordMissed(h.key, pour, payloadOf(h, deps.url()));
    if (n) deps.log(`Notifications : rappel manqué pour « ${h.title} » (prévu ${h.fireAt.replace('T', ' ')}, service arrêté à ce moment-là).`);
  }
  for (const h of hits) {
    const pour = h.memberIds.filter((m) => wantsHit(h, m));
    if (!pour.length) continue;
    const parts = reached(await notify(h.key, pour, payloadOf(h, deps.url())));
    if (parts) deps.log(`Notifications : rappel « ${h.title} » (${h.fireAt.replace('T', ' ')}) → ${parts}`);
  }
  // Rappels de préparation : un départ approche et il reste des affaires à préparer.
  for (const h of preparationDue(deps.lists(), deps.tasks(), deps.members(), nowWall)) {
    const pour = h.memberIds.filter((m) => deps.wants(m, 'reminder'));
    if (!pour.length) continue;
    const parts = reached(await notify(h.key, pour, prepPayloadOf(h, deps.url())));
    if (parts) deps.log(`Notifications : préparation « ${h.title} » (${h.fireAt.replace('T', ' ')}) → ${parts}`);
  }
  // Rappel CESU : le mois écoulé a des présences non déclarées (module Employé à domicile).
  const mois = previousMonth(nowWall);
  for (const h of cesuDue(deps.employes(mois), mois, deps.adults(), nowWall, deps.rappelJour())) {
    const pour = h.memberIds.filter((m) => deps.wants(m, 'reminder'));
    if (!pour.length) continue;
    const parts = reached(await notify(h.key, pour, cesuPayloadOf(h, deps.url())));
    if (parts) deps.log(`Notifications : rappel CESU « ${h.body} » → ${parts}`);
  }
  // Fin de garantie proche (module Équipements), une fois par fiche et par date de fin.
  const { items, alertDays } = deps.garanties();
  for (const h of warrantyDue(items, deps.adults(), nowWall, alertDays)) {
    const pour = h.memberIds.filter((m) => deps.wants(m, 'garantie'));
    if (!pour.length) continue;
    const parts = reached(await notify(h.key, pour, warrantyPayloadOf(h, deps.url())));
    if (parts) deps.log(`Notifications : fin de garantie « ${h.body} » → ${parts}`);
  }
  // Bilan des Révisions du dimanche, une fois par enfant et par semaine.
  for (const h of deps.revisionsWeekly(nowWall)) {
    const pour = h.memberIds.filter((m) => deps.wants(m, 'revisions'));
    if (!pour.length) continue;
    const parts = reached(await notify(h.key, pour, revisionsPayloadOf(h, deps.url())));
    if (parts) deps.log(`Notifications : bilan des révisions « ${h.body} » → ${parts}`);
  }
  // Bilan de l'Épopée du dimanche, une fois par enfant enrôlé et par semaine.
  for (const h of deps.epopeeWeekly(nowWall)) {
    const pour = h.memberIds.filter((m) => deps.wants(m, 'epopee'));
    if (!pour.length) continue;
    const parts = reached(await notify(h.key, pour, epopeePayloadOf(h, deps.url())));
    if (parts) deps.log(`Notifications : bilan de l’Épopée « ${h.body} » → ${parts}`);
  }
}

/** Démarre la boucle. Rend de quoi l'arrêter. */
export function startScheduler(deps: SchedulerDeps): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  const run = async (): Promise<void> => {
    try { await tick(deps); } catch (e) { deps.log('Notifications : passage du planificateur en erreur : ' + (e as Error).message); }
    if (!stopped) timer = setTimeout(run, 60_000 - (Date.now() % 60_000) + 500);
  };
  timer = setTimeout(run, 60_000 - (Date.now() % 60_000) + 500);
  return () => { stopped = true; if (timer) clearTimeout(timer); };
}
