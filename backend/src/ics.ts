// Flux ICS du calendrier partagé.
//
// Extrait de server.ts pour être testable : un fichier ICS n'est relu par
// personne, seulement par des agendas qui refusent en silence ce qu'ils ne
// comprennent pas. Les lignes se terminent par CRLF, comme l'exige la RFC 5545.
import { HouseholdState } from './seed';
import { Deadline } from './finances/contracts';
import { setting } from './settings/registry';
import { CalendarFacts, NO_CALENDAR, addDaysIso, publishedSlotOccurrences } from './schedule';

// Fenêtre glissante des créneaux d'emploi du temps publiés : quelques semaines
// en arrière (l'agenda garde le passé proche) et six mois devant. Un créneau
// hebdomadaire y tient en une trentaine d'occurrences, dérivées à la volée.
const SLOT_PAST_DAYS = 31;
const SLOT_AHEAD_DAYS = 183;

const pad2 = (n: number): string => String(n).padStart(2, '0');
const icsDate = (ds: string): string => ds.replace(/-/g, '');
function icsAddDay(ds: string): string {
  const d = new Date(ds + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + 1);
  return `${d.getUTCFullYear()}${pad2(d.getUTCMonth() + 1)}${pad2(d.getUTCDate())}`;
}
const icsEsc = (s: string): string => String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
function icsRrule(recur: string): string {
  switch (recur) {
    case 'daily': return 'FREQ=DAILY';
    case 'weekday': return 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR';
    case 'weekly': return 'FREQ=WEEKLY';
    case 'biweekly': return 'FREQ=WEEKLY;INTERVAL=2';
    case 'monthly': return 'FREQ=MONTHLY';
    default: return '';
  }
}
const DEADLINE_SUMMARY: Record<string, string> = {
  preavis: 'Dernier jour pour résilier',
  renouvellement: 'Reconduction tacite',
  fin: 'Fin de contrat',
};
// Tournures construites pour rester correctes quel que soit le nom du contrat :
// « de Assurance habitation » n'est pas du français, et l'élision ne peut pas se
// deviner à partir d'un nom saisi librement.
const DEADLINE_DETAIL: Record<string, string> = {
  preavis: 'Passé ce jour, le contrat est reconduit automatiquement.',
  renouvellement: 'Reconduction automatique du contrat.',
  fin: 'Le contrat prend fin.',
};

/**
 * Le module met en forme, il n'interroge rien : les échéances lui sont passées.
 * C'est ce qui permet de le tester sans base et de garder la requête là où elle
 * a un sens.
 */
export function buildIcs(state: HouseholdState, deadlines: Deadline[] = [], cal: CalendarFacts = NO_CALENDAR, today: string = new Date().toISOString().slice(0, 10)): string {
  const dtstamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '').slice(0, 15) + 'Z';
  const mname = (id: string): string => state.members.find((m) => m.id === id)?.name || '';
  const L: string[] = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Foyer//Calendrier//FR', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', `X-WR-CALNAME:${icsEsc(state.familyName)}`];
  for (const ev of state.events) {
    const allDay = ev.allDay || !ev.time || ev.time === '—';
    L.push('BEGIN:VEVENT', `UID:${ev.id}@foyer`, `DTSTAMP:${dtstamp}`);
    if (allDay) {
      L.push(`DTSTART;VALUE=DATE:${icsDate(ev.date)}`);
      L.push(`DTEND;VALUE=DATE:${icsAddDay(ev.end && ev.end !== ev.date ? ev.end : ev.date)}`);
    } else {
      const [hh, mm] = ev.time.split(':');
      L.push(`DTSTART:${icsDate(ev.date)}T${pad2(+hh)}${pad2(+mm)}00`);
      const endDate = ev.end && ev.end !== ev.date ? ev.end : ev.date;
      // Heure de fin si elle est connue, sinon la fin par défaut (une heure plus tard).
      const [eh, em] = ev.endTime ? ev.endTime.split(':') : [String(Math.min(+hh + 1, 23)), mm];
      L.push(`DTEND:${icsDate(endDate)}T${pad2(+eh)}${pad2(+em)}00`);
    }
    const rr = icsRrule(ev.recur);
    if (rr) {
      L.push(`RRULE:${rr}`);
      // Les dates sautées par la série, sous la même forme que DTSTART (date seule
      // ou date et heure locales) : sinon l'agenda abonné ne les reconnaît pas.
      const skip = (ev.skip || []).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d));
      // Une ligne par date : le flux ne replie pas ses lignes, et une liste
      // dépasserait vite les 75 octets que la norme autorise.
      const [hh, mm] = allDay ? ['', ''] : ev.time.split(':');
      for (const d of skip) L.push(allDay ? `EXDATE;VALUE=DATE:${icsDate(d)}` : `EXDATE:${icsDate(d)}T${pad2(+hh)}${pad2(+mm)}00`);
    }
    L.push(`SUMMARY:${icsEsc(ev.title)}`);
    if (ev.place) L.push(`LOCATION:${icsEsc(ev.place)}`);
    const who = (ev.who || []).map(mname).filter(Boolean).join(', ');
    if (who) L.push(`DESCRIPTION:${icsEsc(who)}`);
    L.push('END:VEVENT');
  }

  // Les créneaux d'emploi du temps publiés à l'agenda : dérivés à la volée sur une
  // fenêtre glissante, comme à l'écran, en respectant récurrence, validité, dates
  // sautées et filtre scolaire/vacances. Rien n'est stocké, donc rien de périmé.
  const from = addDaysIso(today, -SLOT_PAST_DAYS);
  const to = addDaysIso(today, SLOT_AHEAD_DAYS);
  for (const occ of publishedSlotOccurrences(state.sched || [], from, to, cal)) {
    const [sh, sm] = occ.start.split(':');
    // Fin explicite si elle vient après le début, sinon une heure par défaut.
    const [eh, em] = (occ.end && occ.end > occ.start) ? occ.end.split(':') : [String(Math.min(+sh + 1, 23)), sm];
    L.push('BEGIN:VEVENT', `UID:slot-${occ.slotId}-${occ.date}@foyer`, `DTSTAMP:${dtstamp}`);
    L.push(`DTSTART:${icsDate(occ.date)}T${pad2(+sh)}${pad2(+sm)}00`);
    L.push(`DTEND:${icsDate(occ.date)}T${pad2(+eh)}${pad2(+em)}00`);
    L.push(`SUMMARY:${icsEsc(occ.label)}`, 'CATEGORIES:Emploi du temps');
    const swho = occ.who.map(mname).filter(Boolean).join(', ');
    if (swho) L.push(`DESCRIPTION:${icsEsc(swho)}`);
    L.push('END:VEVENT');
  }

  // Les échéances de contrat ne sont pas stockées comme événements : elles sont
  // dérivées à la lecture, ici comme à l'écran. Un UID stable par contrat et par
  // type fait que l'agenda **déplace** l'entrée quand la date bouge, au lieu
  // d'en accumuler une par reconduction.
  for (const d of deadlines) {
    L.push('BEGIN:VEVENT', `UID:fin-${d.kind}-${d.contractId}@foyer`, `DTSTAMP:${dtstamp}`);
    L.push(`DTSTART;VALUE=DATE:${icsDate(d.date)}`);
    L.push(`DTEND;VALUE=DATE:${icsAddDay(d.date)}`);
    L.push(`SUMMARY:${icsEsc(DEADLINE_SUMMARY[d.kind] + ' : ' + d.contractName)}`);
    const detail = d.provider ? `${d.contractName} (${d.provider}).` : `${d.contractName}.`;
    L.push(`DESCRIPTION:${icsEsc(DEADLINE_DETAIL[d.kind] + ' ' + detail)}`);
    // Seule la date limite de résiliation coûte de l'argent si elle passe : elle
    // seule mérite qu'un agenda réveille quelqu'un une semaine avant.
    if (d.kind === 'preavis') {
      L.push('BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-P7D',
        `DESCRIPTION:${icsEsc('Dernière semaine pour résilier : ' + detail)}`, 'END:VALARM');
    }
    L.push('END:VEVENT');
  }

  // Les tâches datées, sur demande seulement : le flux est l'agenda de la
  // famille, et « sortir les poubelles » n'y a sa place que si le foyer le
  // veut. Une série n'y met que son occurrence courante : une RRULE dirait
  // autre chose que l'application (tolérance, base sur la réalisation), et
  // l'agenda déplace l'entrée quand la coche fait avancer l'échéance, grâce à
  // l'UID stable. Une tâche faite disparaît du flux, comme elle disparaît du jour.
  if (setting('icsTasks', state)) {
    const listName = (id: string): string => (state.taskLists || []).find((l) => l.id === id)?.name || '';
    // A private list is hidden from the other members; the feed is shared with the whole family.
    const prive = new Set((state.taskLists || []).filter((l) => l.scope !== 'shared').map((l) => l.id));
    for (const t of state.tasks || []) {
      if (t.done || !t.due || prive.has(t.listId)) continue;
      L.push('BEGIN:VEVENT', `UID:task-${t.id}@foyer`, `DTSTAMP:${dtstamp}`);
      if (t.time && /^\d{2}:\d{2}$/.test(t.time)) {
        const [hh, mm] = t.time.split(':');
        L.push(`DTSTART:${icsDate(t.due)}T${pad2(+hh)}${pad2(+mm)}00`);
        L.push(`DTEND:${icsDate(t.due)}T${pad2(Math.min(+hh + 1, 23))}${pad2(+mm)}00`);
      } else {
        L.push(`DTSTART;VALUE=DATE:${icsDate(t.due)}`);
        L.push(`DTEND;VALUE=DATE:${icsAddDay(t.due)}`);
      }
      L.push(`SUMMARY:${icsEsc('Tâche : ' + t.text)}`);
      L.push('CATEGORIES:Tâche');
      const who = (t.who || []).map(mname).filter(Boolean).join(', ');
      const detail = [listName(t.listId), who, t.note || ''].filter(Boolean).join('. ');
      if (detail) L.push(`DESCRIPTION:${icsEsc(detail)}`);
      L.push('END:VEVENT');
    }
  }

  L.push('END:VCALENDAR');
  return L.join('\r\n') + '\r\n';
}

