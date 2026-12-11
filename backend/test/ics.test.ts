// Flux ICS : personne ne relit ce fichier, seulement des agendas qui refusent en
// silence ce qu'ils ne comprennent pas. D'où ces tests.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildIcs } from '../src/ics';
import { Deadline } from '../src/finances/contracts';
import { EMPTY_STATE } from '../src/seed';
import type { HouseholdState } from '../src/seed';
import type { TaskItem } from '../src/tasks/ops';

const state = (over: Partial<HouseholdState> = {}): HouseholdState =>
  ({ ...structuredClone(EMPTY_STATE), familyName: 'Foyer Dupont', ...over }) as HouseholdState;

const deadline = (over: Partial<Deadline> = {}): Deadline => ({
  contractId: 7, contractName: 'Assurance habitation', provider: 'AXA',
  kind: 'preavis', date: '2026-09-15', daysAway: 27, assetId: null, memberIds: [], ...over,
});

/** Unfold nothing, just split: the builder must already emit CRLF. */
const lines = (ics: string): string[] => ics.split('\r\n');

describe('flux ICS', () => {
  it('respecte l’ossature attendue et termine ses lignes en CRLF', () => {
    const ics = buildIcs(state());
    assert.ok(ics.startsWith('BEGIN:VCALENDAR\r\n'));
    assert.ok(ics.endsWith('END:VCALENDAR\r\n'));
    assert.ok(lines(ics).includes('VERSION:2.0'));
    assert.ok(!ics.includes('\n\n'), 'aucune ligne vide, un agenda peut s’y perdre');
  });

  it('échappe ce qui casserait le format, plutôt que de l’émettre tel quel', () => {
    const ics = buildIcs(state({ familyName: 'Dupont; Martin, et Cie' }));
    // Point-virgule et virgule sont des séparateurs en ICS : ils doivent sortir échappés.
    assert.ok(ics.includes('X-WR-CALNAME:Dupont\\; Martin\\, et Cie'));
  });

  it('rend chaque échéance en journée entière, avec un lendemain pour fin', () => {
    const ics = buildIcs(state(), [deadline({ kind: 'renouvellement', date: '2026-09-15' })]);
    const l = lines(ics);
    assert.ok(l.includes('DTSTART;VALUE=DATE:20260915'));
    assert.ok(l.includes('DTEND;VALUE=DATE:20260916'), 'une journée entière se termine le lendemain');
    assert.ok(l.includes('SUMMARY:Reconduction tacite : Assurance habitation'));
  });

  it('donne un identifiant stable par contrat et par type, pour que l’agenda déplace au lieu d’empiler', () => {
    const sept = buildIcs(state(), [deadline({ date: '2026-09-15' })]);
    const octobre = buildIcs(state(), [deadline({ date: '2027-09-15' })]);
    assert.ok(sept.includes('UID:fin-preavis-7@foyer'));
    assert.ok(octobre.includes('UID:fin-preavis-7@foyer'), 'même UID malgré la reconduction');
    // La date d'échéance passe bien à 2027, sans garder celle de 2026. On vise la
    // date de l'événement (VALUE=DATE) et pas une occurrence quelconque de la
    // chaîne : le DTSTAMP porte la date du jour, qui tombe pile sur 20260915 un
    // 15 septembre 2026, et ferait échouer un simple `includes` à cette date.
    assert.ok(octobre.includes('DTSTART;VALUE=DATE:20270915'), 'la reconduction porte la nouvelle date');
    assert.ok(!octobre.includes('VALUE=DATE:20260915'), 'et ne garde pas l’ancienne échéance');
  });

  it('publie les créneaux d’emploi du temps synchronisés, pas les autres', () => {
    const slot = { id: 's1', who: [], dow: 1, start: '08:30', end: '16:30', label: 'École', k: 'ecole', rec: 'weekly', sync: true };
    const off = { ...slot, id: 's2', label: 'Piano', sync: false };
    const ics = buildIcs(state({ sched: [slot, off] as HouseholdState['sched'] }), [], undefined, '2026-09-07');
    const l = lines(ics);
    // 2026-09-07 est un lundi (dow=1) : l'occurrence tombe ce jour, dans la fenêtre.
    assert.ok(l.includes('UID:slot-s1-2026-09-07@foyer'));
    assert.ok(l.includes('DTSTART:20260907T083000'));
    assert.ok(l.includes('DTEND:20260907T163000'));
    assert.ok(l.includes('SUMMARY:École'));
    assert.ok(l.includes('CATEGORIES:Emploi du temps'));
    assert.ok(!ics.includes('Piano'), 'un créneau non publié ne doit pas apparaître');
  });

  it('ne réveille personne sauf pour la date limite de résiliation', () => {
    const preavis = buildIcs(state(), [deadline({ kind: 'preavis' })]);
    assert.ok(preavis.includes('BEGIN:VALARM'));
    assert.ok(preavis.includes('TRIGGER:-P7D'));

    for (const kind of ['renouvellement', 'fin'] as const) {
      assert.ok(!buildIcs(state(), [deadline({ kind })]).includes('VALARM'), `${kind} n’a pas à sonner`);
    }
  });

  it('mêle événements du foyer et échéances dans le même calendrier', () => {
    const withEvent = state({
      events: [{ id: 'e1', date: '2026-09-01', time: '18:30', title: 'Réunion école', who: [], recur: 'none' }],
    } as Partial<HouseholdState>);
    const ics = buildIcs(withEvent, [deadline()]);
    assert.equal((ics.match(/BEGIN:VEVENT/g) || []).length, 2);
    assert.ok(ics.includes('SUMMARY:Réunion école'));
    assert.ok(ics.includes('SUMMARY:Dernier jour pour résilier : Assurance habitation'));
  });

  it('publie le lieu de l’événement dans LOCATION, et rien quand il n’y en a pas', () => {
    const avec = state({
      events: [{ id: 'e1', date: '2026-09-01', time: '18:30', title: 'Réunion école', who: [], recur: 'none', place: 'Salle B, 12 rue des Lilas' }],
    } as Partial<HouseholdState>);
    assert.ok(buildIcs(avec).includes('LOCATION:Salle B\\, 12 rue des Lilas'), 'le lieu est publié et échappé');
    const sans = state({
      events: [{ id: 'e1', date: '2026-09-01', time: '18:30', title: 'Réunion école', who: [], recur: 'none' }],
    } as Partial<HouseholdState>);
    assert.ok(!buildIcs(sans).includes('LOCATION:'), 'sans lieu, pas de ligne LOCATION');
  });

  it('publie les dates sautées d’une série en EXDATE, sous la forme de DTSTART', () => {
    const ics = buildIcs(state({
      events: [
        { id: 'e1', date: '2026-09-01', time: '18:00', title: 'Judo', who: [], recur: 'weekly', skip: ['2026-09-15', '2026-09-29'] },
        { id: 'e2', date: '2026-09-02', time: '', title: 'Marché', who: [], recur: 'weekly', skip: ['2026-09-09'] },
        { id: 'e3', date: '2026-09-03', time: '10:00', title: 'Ponctuel', who: [], recur: 'none', skip: ['2026-09-03'] },
      ],
    } as Partial<HouseholdState>));
    assert.ok(ics.includes('EXDATE:20260915T180000\r\nEXDATE:20260929T180000'), 'une ligne par date, à l’heure de la série');
    assert.ok(ics.includes('EXDATE;VALUE=DATE:20260909'), 'journée entière : date seule');
    assert.equal((ics.match(/EXDATE/g) || []).length, 3, 'rien pour un événement ponctuel');
  });

  it('sans échéance, le flux reste exactement celui d’avant', () => {
    const withEvent = state({
      events: [{ id: 'e1', date: '2026-09-01', time: '', title: 'Vacances', who: [], recur: 'none' }],
    } as Partial<HouseholdState>);
    assert.equal((buildIcs(withEvent).match(/BEGIN:VEVENT/g) || []).length, 1);
    assert.ok(!buildIcs(withEvent).includes('fin-preavis'));
  });
});

describe('flux ICS : les tâches datées, sur demande', () => {
  const tache = (over: Partial<TaskItem> = {}): TaskItem => ({
    id: 't1', listId: 'l1', text: 'Sortir les poubelles', who: ['m1'], due: '2026-09-08', done: false, ...over,
  });
  const avec = (tasks: TaskItem[], icsTasks = true): HouseholdState => state({
    members: [{ id: 'm1', name: 'Marie', role: 'Maman', color: '#000', ini: 'M' }],
    taskLists: [{ id: 'l1', name: 'Maison', color: '#000', icon: 'checklist', kind: 'taches', scope: 'shared', position: 0 }],
    tasks,
    settings: { ...EMPTY_STATE.settings, icsTasks },
  });

  it('sans le réglage, aucune tâche ne sort : le flux reste l’agenda de la famille', () => {
    const ics = buildIcs(avec([tache()], false));
    assert.ok(!ics.includes('task-t1@foyer'));
    assert.equal(buildIcs(avec([], false)), buildIcs(state({ settings: { ...EMPTY_STATE.settings, icsTasks: false }, members: avec([], false).members, taskLists: avec([], false).taskLists })), 'le réglage éteint ne change rien au flux');
  });

  it('avec le réglage, une tâche datée devient une journée entière, avec un identifiant stable', () => {
    const L = lines(buildIcs(avec([tache()])));
    assert.ok(L.includes('UID:task-t1@foyer'));
    assert.ok(L.includes('DTSTART;VALUE=DATE:20260908'));
    assert.ok(L.includes('DTEND;VALUE=DATE:20260909'));
    assert.ok(L.includes('SUMMARY:Tâche : Sortir les poubelles'));
    assert.ok(L.includes('CATEGORIES:Tâche'));
    assert.ok(L.includes('DESCRIPTION:Maison. Marie'), 'la liste et le membre sont dans la description');
  });

  it('une heure donne un créneau d’une heure, comme les événements', () => {
    const L = lines(buildIcs(avec([tache({ time: '19:00' })])));
    assert.ok(L.includes('DTSTART:20260908T190000'));
    assert.ok(L.includes('DTEND:20260908T200000'));
  });

  it('une tâche faite ou sans date ne sort pas ; une série n’y met que son occurrence courante', () => {
    const ics = buildIcs(avec([
      tache({ id: 'faite', done: true }),
      tache({ id: 'sans-date', due: null }),
      tache({ id: 'serie', rec: { freq: 'weekly', every: 1, base: 'due' }, history: [{ at: '2026-09-01T10:00:00Z', by: 'm1', due: '2026-09-01' }] }),
    ]));
    assert.ok(!ics.includes('task-faite@foyer'));
    assert.ok(!ics.includes('task-sans-date@foyer'));
    assert.ok(ics.includes('task-serie@foyer'));
    assert.ok(!ics.includes('RRULE'), 'pas de RRULE : l’agenda suivrait une autre règle que l’application');
    assert.equal((ics.match(/task-serie@foyer/g) || []).length, 1);
  });

  it('un intitulé avec virgule ou point-virgule est échappé', () => {
    const ics = buildIcs(avec([tache({ text: 'Appeler ; puis relancer, vite' })]));
    assert.ok(ics.includes('SUMMARY:Tâche : Appeler \\; puis relancer\\, vite'));
  });

  it('une tâche d’une liste privée ne sort pas : le flux est partagé avec toute la famille', () => {
    const st = avec([tache({ id: 'perso', listId: 'lp', note: 'Rendez-vous chez le psy' })]);
    st.taskLists.push({ id: 'lp', name: 'Perso', color: '#000', icon: 'checklist', kind: 'taches', scope: 'm1', position: 1 });
    assert.ok(!buildIcs(st).includes('task-perso@foyer'));
  });
});
