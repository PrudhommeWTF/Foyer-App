// Accès aux tâches dans le document d'état.
//
// Un lot d'opérations est lu, appliqué et réécrit dans une seule transaction
// SQLite, donc deux téléphones qui cochent en même temps se sérialisent au lieu
// de s'écraser. Le journal `hh_task_ops` retient les opérations déjà vues :
// une file hors ligne rejouée n'a aucun effet de plus.
import type { Database } from 'better-sqlite3';
import { docDb, idsOf, initDoc, readDoc, writeDoc } from '../state/doc';
import { ApplyResult, TaskItem, applyOps, reconcile } from './ops';
import { assignedBy } from '../notify/reminders';

/** Appelé après un lot, hors transaction, pour chaque membre qu'un autre vient d'affecter. */
export type AssignHook = (memberId: string, task: TaskItem, opId: string) => void;
let assignHook: AssignHook | null = null;
export function onAssigned(fn: AssignHook | null): void { assignHook = fn; }

/**
 * Appelé après un lot, hors transaction, avec les gestes d'entretien dont le
 * stock vient de passer sous son seuil, et l'auteur du lot. Le serveur y branche
 * l'ajout automatique aux courses (réglage entretienCoursesAuto).
 */
export type StockAlertHook = (taskIds: string[], meta: { by: string | null; via: string | null }) => void;
let stockAlertHook: StockAlertHook | null = null;
export function onStockAlerts(fn: StockAlertHook | null): void { stockAlertHook = fn; }

/**
 * Appelé **dans** la transaction d'un lot, avec les tâches avant et après :
 * ce qui doit être écrit avec le lot ou pas du tout. Le module Entretien y
 * inscrit le coût des réalisations (entretien/costs.ts).
 */
export type CommitHook = (before: TaskItem[], after: TaskItem[]) => void;
let commitHook: CommitHook | null = null;
export function onTaskCommit(fn: CommitHook | null): void { commitHook = fn; }

/** Au-delà, le journal des opérations est élagué : c'est une mémoire courte contre les rejeux, pas un historique. */
const OPS_JOURNAL_MAX = 2000;

export function initTasks(db: Database): void { initDoc(db); }

const items = (doc: Record<string, any>): TaskItem[] => (Array.isArray(doc['tasks']) ? doc['tasks'] : []);
/** Les tâches d'un document déjà lu, pour partager un seul parse (voir /live). */
export const taskItemsOf = items;

export interface TasksSnapshot { items: TaskItem[]; version: number }

export function getTasks(): TasksSnapshot {
  const { doc, version } = readDoc();
  return { items: items(doc), version };
}

export interface ApplyOutcome extends ApplyResult { version: number }

/**
 * Applique un lot et rend l'état résultant. Le lot entier tient dans une
 * transaction : soit tout est écrit, soit rien ne l'est, et jamais un état
 * intermédiaire que l'autre téléphone lirait au milieu.
 */
export function applyTaskOps(ops: unknown, opts: { trusted?: boolean; entretienOff?: boolean } = {}): ApplyOutcome {
  const database = docDb();
  const assigned: { memberId: string; task: TaskItem; opId: string }[] = [];
  const outcome = database.transaction((): ApplyOutcome => {
    const { doc, version } = readDoc();
    const before = items(doc);
    const avant = JSON.stringify(before);
    const journal = database.prepare('SELECT 1 FROM hh_task_ops WHERE op_id = ?');
    const taskLists = (): Record<string, any>[] => (Array.isArray(doc['taskLists']) ? doc['taskLists'] : []);
    const result = applyOps(before, ops, {
      listIds: idsOf(doc, 'taskLists'),
      listKind: (id) => taskLists().find((l) => l['id'] === id)?.['kind'] as string | undefined,
      memberIds: idsOf(doc, 'members'),
      shopListIds: idsOf(doc, 'shopLists'),
      alreadyApplied: (opId) => !!journal.get(opId),
      trusted: opts.trusted === true,
      entretienOff: opts.entretienOff === true,
    });

    // Rien de retenu : ne pas faire tourner le numéro de version pour rien, les
    // autres téléphones se rechargeraient sans raison.
    if (!result.applied.length) return { ...result, version };

    // Qui vient d'être affecté par quelqu'un d'autre : comparé avant et après
    // le lot, opération par opération, pour porter l'identifiant de chacune.
    if (assignHook && Array.isArray(ops)) {
      const avant = new Map(before.map((t) => [t.id, t]));
      const apres = new Map(result.items.map((t) => [t.id, t]));
      for (const raw of ops as { opId?: unknown; op?: unknown; id?: unknown; by?: unknown }[]) {
        if (!result.applied.includes(String(raw?.opId)) || (raw.op !== 'add' && raw.op !== 'edit')) continue;
        const id = String(raw.id);
        for (const m of assignedBy(avant.get(id), apres.get(id), typeof raw.by === 'string' ? raw.by : null)) {
          assigned.push({ memberId: m, task: apres.get(id)!, opId: String(raw.opId) });
        }
        // Une seconde opération du lot sur la même tâche ne doit pas re-signaler la première.
        if (apres.has(id)) avant.set(id, apres.get(id)!);
      }
    }

    // Tout déjà journalisé ou sans effet : les identifiants sont retenus, le
    // document n'est pas réécrit et la version ne bouge pas.
    const changed = result.listResets.length > 0 || JSON.stringify(result.items) !== avant;
    doc['tasks'] = result.items;
    // Une remise à zéro pose aussi `lastResetAt` sur la liste, qui vit dans le
    // document : c'est écrit dans la même transaction que les coches effacées.
    if (result.listResets.length) {
      const byId = new Map(result.listResets.map((r) => [r.listId, r.at]));
      doc['taskLists'] = taskLists().map((l) => (byId.has(l['id']) ? { ...l, lastResetAt: byId.get(l['id']) } : l));
    }
    const nextVersion = changed ? writeDoc(doc) : version;
    if (changed) commitHook?.(before, result.items);

    const remember = database.prepare('INSERT OR IGNORE INTO hh_task_ops (op_id) VALUES (?)');
    for (const opId of result.applied) remember.run(opId);
    database.prepare(
      'DELETE FROM hh_task_ops WHERE op_id NOT IN (SELECT op_id FROM hh_task_ops ORDER BY applied_at DESC, rowid DESC LIMIT ?)',
    ).run(OPS_JOURNAL_MAX);

    return { ...result, version: nextVersion };
  })();
  for (const a of assigned) assignHook?.(a.memberId, a.task, a.opId);
  if (outcome.stockAlerts.length && stockAlertHook) {
    const first = (Array.isArray(ops) ? ops[0] : null) as { by?: unknown; via?: unknown } | null;
    stockAlertHook(outcome.stockAlerts, { by: typeof first?.by === 'string' ? first.by : null, via: typeof first?.via === 'string' ? first.via : null });
  }
  return outcome;
}

/**
 * Réinjecte les tâches du serveur dans un document reçu du client, et rattrape
 * ce que l'édition des listes, des membres, des listes de courses et des
 * documents implique.
 *
 * C'est le cœur du dispositif anti-écrasement : le champ `tasks` envoyé par un
 * téléphone est ignoré, quel que soit son âge. Un client périmé ne peut donc
 * plus transporter les tâches, et aucune coche ne se décoche toute seule.
 */
export function preserveTasks(incoming: Record<string, any>, current?: Record<string, any>): { dropped: number; unassigned: number; unlinked: number; orphaned: number } {
  // Comme preserveShopping : réutiliser le document déjà lu par l'appelant plutôt
  // que de le reparser.
  const doc = current ?? readDoc().doc;
  const res = reconcile(items(doc), idsOf(incoming, 'taskLists'), idsOf(incoming, 'members'), idsOf(incoming, 'shopLists'), idsOf(incoming, 'rooms'));
  incoming['tasks'] = res.items;
  return { dropped: res.dropped, unassigned: res.unassigned, unlinked: res.unlinked, orphaned: res.orphaned };
}
