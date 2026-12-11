// Domain models for the Foyer household state.
import type { HouseholdSettings, MemberPrefs } from './settings/registry';

export type Recur = 'none' | 'daily' | 'weekday' | 'weekly' | 'biweekly' | 'monthly';
export type SchedType = 'ecole' | 'travail' | 'sport' | 'loisir' | 'sante' | 'repas' | 'autre';
export type ContactCat = 'Urgences' | 'Santé' | 'École' | 'Famille' | 'Maison' | 'Autre';

/**
 * `allerg` et `refuse` portent les contraintes alimentaires : allergènes de la
 * liste européenne, et clés d'articles du référentiel qu'on ne veut pas voir
 * arriver. Les deux sont confrontés au contenu des recettes (voir diet.ts).
 */
export interface Member {
  id: string; name: string; role: string; color: string; ini: string; email?: string; birthday?: string | null;
  /** Administrateur du foyer : seul à pouvoir changer les réglages partagés et gérer les accès. */
  admin?: boolean;
  /**
   * Membre mineur. `role` reste du texte libre (« Maman », « 12 ans »), qui
   * n'est pas exploitable : ce booléen l'est. Un enfant n'a **rien** dans les
   * Paramètres, écran comme API, pas même ses préférences : elles vivent dans
   * un document que tout compte lit, et l'écran n'a pas à devenir un endroit où
   * l'on bricole le foyer.
   */
  enfant?: boolean;
  allerg?: string[]; refuse?: string[];
  /**
   * Identifiants des notifications déjà lues par ce membre. Ici, et non dans le
   * navigateur, pour que « lu » sur un appareil se voie sur les autres. Élagué
   * aux notifications encore vivantes à chaque écriture (voir saveRead).
   */
  readNotifs?: string[];
}
export interface EventItem { id: string; date: string; time: string; title: string; who: string[]; recur: Recur; end?: string | null;
  /**
   * Heure de fin, HH:MM. `end` porte la date de fin (événement sur plusieurs
   * jours), `endTime` l'heure de fin dans la journée : les deux répondent à des
   * questions différentes (« jusqu'à quel jour » et « jusqu'à quelle heure »).
   * Absente, l'événement n'a pas de fin connue.
   */
  endTime?: string | null;
  /** Lieu, texte libre (« Salle des fêtes », « 12 rue des Lilas »). Publié dans le flux ICS. */
  place?: string | null;
  /**
   * Événement sur la journée entière (pas d'heure). Il peut s'étaler sur
   * plusieurs jours via `end`, et s'affiche alors comme une barre continue dans
   * la vue mois. Un événement sans heure est traité comme tel même sans le drapeau.
   */
  allDay?: boolean;
  /**
   * Créneau de repas à l'origine de l'événement (« 2026-08-21-soir »). Il évite
   * d'en créer un second pour le même repas, et fait disparaître l'événement
   * quand le repas est retiré : sans lui, l'agenda garderait un dîner annulé.
   */
  mealKey?: string | null;
  /** Auteur et date de création. Absents sur les événements d'avant leur suivi. */
  by?: string | null; at?: string | null;
  /** Dernier auteur d'une modification, et sa date. Absents tant que l'événement n'a pas été retouché depuis sa création. */
  upBy?: string | null; upAt?: string | null;
  /**
   * Dates (YYYY-MM-DD) qu'une série saute : une occurrence supprimée, ou
   * détachée en événement ponctuel parce qu'on l'a modifiée seule. Sans effet
   * sur un événement non récurrent.
   */
  skip?: string[];
}
/**
 * Un rayon du magasin. `kind` est facultatif : il relie un rayon du foyer à un
 * type connu du référentiel d'articles, pour que « farine » aille à l'épicerie
 * même si le rayon a été renommé « Sec & conserves ». Sans lui, le nom du rayon
 * sert de repli.
 */
export type Rayon = 'legumes' | 'viande' | 'frais' | 'surgele' | 'boulangerie' | 'epicerie' | 'boisson' | 'entretien';
export interface Aisle { id: string; name: string; color: string; position: number; kind?: Rayon | null; }
/**
 * Article du référentiel propre au foyer. La base intégrée à l'application en
 * connaît déjà quelques centaines : `articles` ne contient que ce qu'elle
 * ignore ou nomme mal, et gagne toujours contre elle. C'est ce qu'écrit l'écran
 * de reprise des ingrédients non reconnus.
 */
export interface Article {
  key: string; name: string; syn: string[]; rayon: Rayon;
  /** Denrée de fond de placard : proposée, mais exclue de la liste par défaut. */
  pantry?: boolean;
  allerg?: string[];
}
export interface ShopList { id: string; name: string; color: string; icon: string; }
/**
 * Un article de courses. `state` a trois valeurs plutôt qu'un booléen : en
 * magasin, « je ne l'ai pas trouvé » n'est ni « à prendre » ni « pris ».
 * `by` et `at` disent qui a coché et quand, ce qui rend lisible ce que l'autre
 * téléphone vient de faire.
 */
export type ShopState = 'a-prendre' | 'panier' | 'indisponible';
export interface ShopItem {
  id: string; name: string; qty: string; aisleId: string;
  state: ShopState; listId: string; by?: string | null; at?: string | null;
  /**
   * Provenance. `art` porte la clé d'article, `gen` marque ce que la génération
   * depuis les repas a écrit : une régénération ne peut ainsi remplacer que ce
   * qu'elle a elle-même produit, et ne touche jamais un ajout fait à la main.
   */
  art?: string | null; gen?: boolean | null;
  /** Identifiant de la photo du produit (fichier rangé sur le disque), ou absent. */
  photoId?: number | null;
  /** Nom du jeton d'accès quand l'état vient d'un assistant (posé par le serveur MCP). */
  via?: string | null;
}
/**
 * Un souvenir d'achat : ce que le foyer a déjà mis dans sa liste, pour le
 * reproposer à la saisie (et, plus tard, nourrir les habituels). Alimenté côté
 * serveur au passage en coché et à la suppression d'un coché. Voir backend
 * shopping/memory.ts.
 */
export interface ShopMemoryEntry {
  name: string;
  art?: string | null;
  aisleId?: string | null;
  qty?: string | null;
  count: number;
  lastAt: string;
  fav?: boolean;
}
/**
 * Un lieu de vacances et les affaires qui y restent d'une fois sur l'autre (la
 * maison de la montagne, le mobil-home au bord de mer). Contrairement à une
 * liste de préparation, un inventaire ne se remet jamais à zéro : il dit ce qui
 * est là-bas. `state` a deux valeurs, posées par les deux gestes « J'ai laissé »
 * et « J'ai ramené ». Écrits par opérations, comme les courses (voir places/ops).
 */
export interface Place {
  id: string; name: string; color: string; icon: string; position: number;
  /** Note libre (adresse, code de la boîte à clés, etc.). */
  note?: string | null;
  by?: string | null; at?: string | null;
}
export type PlaceItemState = 'la-bas' | 'ici';
export interface PlaceItem {
  id: string; placeId: string; name: string; qty: string; state: PlaceItemState;
  by?: string | null; at?: string | null;
}
/**
 * Type d'une liste de tâches. Seules les listes `taches` sont l'affaire du
 * jour : elles comptent dans « Toutes » et sur l'accueil. Une liste de corvées
 * ou une checklist (valise, fournitures, idées) vit dans son propre onglet,
 * sans peser sur la journée. C'est ce qui range « la tâche qui n'aurait jamais
 * dû en être une » : une liste d'idées est une checklist, hors du quotidien.
 */
export type ListKind = 'taches' | 'corvees' | 'checklist' | 'preparation' | 'devoirs' | 'entretien';
export interface TaskList {
  id: string; name: string; color: string; icon: string;
  kind: ListKind;
  /**
   * 'shared', ou l'identifiant du membre pour une liste privée. Privée veut
   * dire **cachée** aux autres membres, pas chiffrée : le document du foyer est
   * lu en entier par tout compte authentifié.
   */
  scope: string;
  position: number;
  archived?: boolean;
  /**
   * Comment les tâches se rangent dans cette liste. 'echeance' (défaut absent) :
   * groupées et triées par date (aujourd'hui, en retard, à venir), l'ordre
   * manuel ne faisant que départager. 'manuel' : une seule liste dans l'ordre
   * manuel, la date devenant une étiquette, sauf les tâches en retard qui
   * remontent triées par date pour ne jamais être enterrées.
   */
  order?: 'manuel' | 'echeance';
  /**
   * Listes de préparation (kind 'preparation') : le trousseau d'un départ,
   * rempli à l'avance, coché au moment de partir, remis à zéro pour la fois
   * suivante. Ces quatre champs ne concernent qu'elles.
   */
  /** Membre concerné par le départ. La liste reste partagée (l'enfant coche son sac). */
  forMember?: string | null;
  /** Date du départ, AAAA-MM-JJ. Porte la date à la place des articles. */
  departure?: string | null;
  /** Rappel J-N tant qu'il reste des articles non préparés. 3 par défaut. */
  remindDaysBefore?: number | null;
  /** Dernier « tout remettre à zéro », pour l'afficher. */
  lastResetAt?: string | null;
  /** Lieu de destination (voir Place) : l'écran montre alors ce qui y est déjà, pour ne pas l'emporter. */
  placeId?: string | null;
}
/** Un modèle de liste : un nom, un type, des intitulés. On en fait une liste en un geste. */
export interface TaskTemplate { id: string; name: string; kind: ListKind; color: string; icon: string; items: string[]; }
/**
 * Comment une tâche revient. Deux modes, et c'est le choix de fond du module :
 * `base: 'due'` à date fixe (les poubelles du mardi), `base: 'done'` à partir
 * de la réalisation (le test de la piscine, une semaine après l'avoir fait,
 * qu'il ait été fait samedi ou dimanche : sans cela l'application accumule un
 * retard fictif et devient un reproche). `grace` est la tolérance en jours
 * avant d'être en retard, pour ce qui se fait « vers le 15 avril ». Le calcul
 * de l'occurrence suivante vit dans recurrence.ts.
 */
export interface TaskRec {
  freq: 'daily' | 'weekly' | 'monthly' | 'yearly';
  /** Toutes les N unités. 1 par défaut. */
  every: number;
  /** Hebdomadaire à date fixe : les jours, lundi = 1 … dimanche = 7. */
  days?: number[];
  base: 'due' | 'done';
  grace?: number;
  until?: string | null;
  /** La saison, bornes comprises en MM-JJ : la série ne tombe que de `from` à `to` (voir recurrence.ts). */
  season?: { from: string; to: string } | null;
  /** Jour du mois retenu d'une série mensuelle ou annuelle à date fixe (posé par anchorRec, recurrence.ts). */
  day?: number;
}
/**
 * Le réglage de rappel d'une tâche. Aucun par défaut, réglé tâche par tâche.
 * L'heure qui en découle est calculée par le serveur (backend notify/reminders.ts) :
 * à l'heure de la tâche (9 h sans heure), une heure avant, la veille à 18 h, le matin à 9 h.
 */
export type Remind = 'at' | '1h' | 'eve' | 'morning';
/**
 * Une réalisation passée d'une série : quand, par qui, et l'échéance qu'elle
 * soldait. `used` : ce qu'un geste d'entretien a pris dans son stock.
 */
export interface TaskDone { at: string; by: string | null; due: string | null; used?: number; via?: string; }
/**
 * Le consommable d'un geste d'entretien (cartouche, filtre, piles) : `use` par
 * geste fait, `countedAt` le jour du dernier changement connu de la quantité.
 */
export interface MaintenanceStock {
  qty: number; unit: string; use: number; threshold: number; article: string; countedAt: string;
  /** Posé par le serveur au passage sous le seuil (une alerte par passage). */
  alerted?: boolean;
}
/** Ce qu'une tâche de la liste Entretien porte en plus. Voir backend tasks/ops.ts. */
export interface Maintenance { roomId?: string; howto?: string; stock?: MaintenanceStock; pausedUntil?: string; catalogId?: string; equipmentId?: number; }
/** Une modification des champs d'entretien : une clé absente n'est pas touchée, une clé à null est retirée. */
export interface MaintenancePatch {
  roomId?: string | null; howto?: string | null; pausedUntil?: string | null; catalogId?: string | null; equipmentId?: number | null;
  stock?: (Omit<MaintenanceStock, 'countedAt' | 'alerted'> & { countedAt?: string }) | null;
}
/** Une pièce de la maison, socle commun (Entretien y range ses gestes). */
export interface Room { id: string; name: string; position: number; }
/**
 * Une tâche. Elle ne voyage plus dans l'enregistrement du document : chaque
 * geste est une opération ciblée (voir task-ops.ts), ce qui rend impossible
 * qu'un téléphone périmé décoche ce que l'autre vient de cocher.
 */
export interface TaskItem {
  id: string; listId: string; text: string;
  note?: string;
  /** Catégorie libre : « Maison », « Administratif »… Sert à organiser, pas à filtrer le jour. */
  cat?: string;
  /** Membres affectés. Vide veut dire « le premier qui passe », et c'est licite. */
  who: string[];
  /** Échéance, AAAA-MM-JJ. Null : aucun jour en particulier. */
  due: string | null;
  /** Heure de l'échéance, HH:MM. Ignorée sans `due`. */
  time?: string | null;
  done: boolean;
  /** Qui a coché, et quand. Sert à l'afficher, pas à arbitrer. */
  doneAt?: string | null; doneBy?: string | null;
  /** Devoir ÉcoleDirecte dont la tâche est la projection (posé par le serveur seul). */
  edId?: number | null;
  /** Exercice des Révisions dont la tâche est l'entraînement du jour (posé par le serveur seul, coché quand l'objectif est atteint). */
  revEx?: string | null;
  /** Auteur et date de création. */
  by?: string | null; at?: string | null;
  /** Nom du jeton d'accès quand la tâche a été créée par un assistant (posé par le serveur MCP). */
  via?: string | null;
  /** Dernier auteur d'une modification, et sa date. Absents tant qu'aucune retouche n'a eu lieu depuis la création. */
  upBy?: string | null; upAt?: string | null;
  /**
   * Liste de courses que cette tâche ouvre. La tâche reste entièrement à
   * l'utilisateur (il la coche, la déplace, la supprime) : le lien n'est qu'un
   * raccourci, et le compte des articles restants, une information de plus.
   */
  shopListId?: string | null;
  /**
   * Une série : la tâche porte son échéance **courante**. La cocher inscrit une
   * ligne dans `history` et avance `due`. Il n'y a pas une tâche par
   * occurrence, donc rien qui s'accumule et rien à purger.
   */
  rec?: TaskRec | null;
  history?: TaskDone[];
  /** Rappel avant l'échéance. Sans échéance, il n'a pas de sens et n'est pas gardé. */
  remind?: Remind | null;
  /**
   * Contrat du module Finances dont la tâche découle (échéance, piste
   * d'économie). Un raccourci, comme la liste de courses : la tâche reste au
   * foyer. Les contrats ne vivent pas dans le document ; si celui-ci a disparu,
   * c'est l'écran Finances qui le dit.
   */
  contractId?: number | null;
  /**
   * Tâche parente, pour une sous-tâche. **Un seul niveau**, dans la même liste.
   * Une sous-tâche est un détail du parent : ni date, ni récurrence, ni rappel.
   */
  parentId?: string | null;
  /**
   * Clé d'ordre manuel dans la liste, en indexation fractionnaire (voir
   * task-order.ts). Absente, la tâche passe en fin de liste. Le tri se fait sur
   * (ord, id), jamais sur `ord` seul.
   */
  ord?: string;
  /** Geste d'entretien (liste Entretien seulement) : pièce, détail, stock, pause. */
  maintenance?: Maintenance;
}
export interface Contact { id: string; name: string; role: string; phone: string; email: string; cat: ContactCat; color: string; urgent: boolean; birthday?: string | null; }
/**
 * Les symbologies qu'on sait lire à la caméra **et** réafficher (voir cards.ts).
 * Le format est stocké avec le code : sans lui, on ne saurait pas si « 3560070…»
 * se redessine en EAN-13 ou en QR.
 */
export type CardFormat = 'qr' | 'ean13' | 'ean8' | 'upca' | 'code128' | 'code39' | 'itf' | 'codabar';
/**
 * Une carte de fidélité : un code partagé par tout le foyer, réaffiché à l'écran
 * en QR ou en code-barres pour être scanné en caisse. À défaut de logo, le logo
 * est un monogramme dérivé du nom (initiales + `color`).
 */
export interface LoyaltyCard {
  id: string; name: string; code: string; format: CardFormat; color: string;
  /** Texte libre : numéro d'adhérent, date d'expiration, etc. */
  note?: string;
  /**
   * Logo choisi, en data-URI. Recherché en ligne d'après le nom (voir logos.ts
   * côté serveur) et gardé dans le document, jamais sur le disque. Absent : le
   * monogramme tient lieu de logo.
   */
  logo?: string;
  /** Nombre de fois que la carte a été ouverte pour être présentée en caisse, et la dernière. Sert au classement « fréquemment utilisées ». */
  uses?: number;
  lastUsedAt?: string;
}
/**
 * Un créneau du planning porte plusieurs plats : une entrée, un plat, un dessert
 * se choisissent séparément. Chacun est soit une recette du carnet, soit un
 * texte libre (« restes », « pizza », « chez les parents »).
 *
 * L'enveloppe `MealValue` existe pour ce qu'elle accueillera ensuite sans
 * changer de forme une seconde fois : le nombre de couverts réel et les convives
 * absents, prévus au modèle cible.
 */
export interface MealItem { rid?: string; text?: string; }
export interface MealValue {
  items: MealItem[];
  /** Couverts posés à la main. Priment sur le décompte des présents. */
  pax?: number | null;
  /** Membres exceptionnellement absents de ce créneau, en dérogation à la semaine type. */
  away?: string[];
  /** Qui a prévu ce créneau et quand, pour le fil d'activité. Posés à l'enregistrement. */
  at?: string;
  by?: string | null;
}
// `photoId` désigne un fichier servi par /api/files : les octets ne sont plus
// dans le document, qui repartait en entier à chaque enregistrement.
export interface Recipe {
  id: string; name: string; level: string; color: string;
  photoId?: number | null;
  /**
   * Portions de la recette d'origine, et temps séparés. Le champ `time` en texte
   * libre qui les précédait était ambigu et inexploitable : la mise à l'échelle
   * des courses (recette pour 4, planning à 6) a besoin d'un nombre.
   */
  portions?: number | null;
  prepMin?: number | null;
  cookMin?: number | null;
  /** Page d'origine quand la recette vient d'un import. */
  source?: string | null;
  /** Étiquettes libres du foyer : « végétarien », « du dimanche », « des enfants ». */
  tags?: string[];
  /**
   * Note de la famille, de 1 à 5. Elle sert à retrouver ce qu'on a aimé et pèse
   * dans les suggestions, en dernier critère : une bonne note ne doit pas
   * l'emporter sur « pas fait depuis trois semaines », sinon on mangerait
   * toujours la même chose.
   */
  rating?: number | null;
  ingr: string[]; steps: string[];
  /** Qui a ajouté la recette au carnet et quand, pour le fil d'activité. Posés à la création. */
  at?: string;
  by?: string | null;
}
/**
 * Un créneau de la semaine type.
 *
 * `who` porte **plusieurs** membres, et c'est le choix de fond du module : un
 * emploi du temps de foyer n'est pas quatre agendas côte à côte, c'est un
 * agenda partagé où chaque créneau porte une ou plusieurs personnes. La messe
 * du dimanche, un trajet en voiture, un repas de famille sont une ligne, pas
 * quatre. Une liste vide est licite et se lit « sans membre » : c'est ce que
 * deviennent les créneaux dont le membre a été supprimé, plutôt que de partir
 * avec lui.
 *
 * `dow` numérote le jour, lundi = 1 et dimanche = 7, comme `weekdayOf` et la
 * semaine type des repas (voir presence.ts).
 */
/**
 * Quand un créneau vaut. Trois concepts, pas plus, inspirés d'iCalendar réduit à
 * ce qu'un foyer utilise : une règle hebdomadaire, une fenêtre de validité, une
 * liste d'occurrences annulées. Voir docs/emploi-du-temps.md.
 */
export type SchedRec = 'weekly' | 'once';
/** Filtre calendaire : toujours, seulement en période scolaire, seulement en vacances. */
export type SchedWhen = 'always' | 'school' | 'holidays';

export interface SchedSlot {
  id: string; who: string[]; dow: number; start: string; end: string; label: string; k: SchedType;
  /**
   * Le créneau se passe **hors du foyer**. C'est de là que vient le nombre de
   * couverts : personne n'est attendu à table pendant un créneau marqué ainsi
   * (voir presence.ts). Un créneau à la maison, lui, ne dit rien de plus que
   * ce qu'il est.
   */
  away?: boolean;
  /** Toutes les semaines (le cas majoritaire) ou une seule fois. */
  rec: SchedRec;
  /**
   * Une semaine sur `interval` pour une règle hebdomadaire : 1 (ou absent) veut
   * dire toutes les semaines, 2 une semaine sur deux. La **phase** se compte
   * depuis le début de validité `from` : « à partir du 8 septembre, puis toutes
   * les 2 semaines ». Sans `from`, l'intervalle est ignoré (on affiche toutes
   * les semaines), comme le module affiche plutôt que de cacher quand une
   * information manque.
   */
  interval?: number;
  /** Pour `once` : la date de l'unique occurrence. Ignoré sinon. */
  date?: string;
  /**
   * Période de validité d'une règle hebdomadaire, bornes incluses. Sans elle,
   * l'emploi du temps de l'an dernier pollue celui de cette année : les
   * activités démarrent en septembre et s'arrêtent en juin.
   */
  from?: string;
  until?: string | null;
  when?: SchedWhen;
  /** Occurrences annulées, en dates ISO. C'est l'EXDATE d'iCalendar. */
  skip?: string[];
  /** Occurrence détachée : la série dont elle vient, pour pouvoir la retrouver. */
  srcId?: string;
  /**
   * Créneau **publié à l'agenda** : ses occurrences apparaissent dans le
   * calendrier partagé, pour qui ne regarde que lui. Rien n'est recopié dans
   * `events` : les occurrences sont dérivées à la volée (voir slotEventsOn),
   * si bien que la récurrence réelle du créneau (période de validité, filtre
   * scolaire/vacances, dates sautées) est respectée sans jamais figer une
   * occurrence périmée. Modifier le créneau met l'agenda à jour d'office.
   */
  sync?: boolean;
}
export interface Notif {
  id: string; title: string; desc: string; time: string; read: boolean; kind: string;
  /** Ouvre l'élément précis (un contrat…) au lieu du seul écran du `kind`. */
  open?: () => void;
}
/**
 * Le repli d'identité du document : le membre qui compte quand la session ne dit
 * pas qui elle est.
 *
 * Il portait aussi le nom, le rôle, l'email, le téléphone et la couleur de
 * l'administrateur, recopiés du membre et tenus à jour pour rien : aucun écran
 * ne les lisait. Voir la migration 10.
 */
export interface Profile { memberId: string; }
/**
 * Les réglages du foyer. Leur forme est **dérivée du registre** : un réglage se
 * déclare dans settings/registry.ts et nulle part ailleurs, et se lit avec
 * `setting('cle', doc)`. Tout est facultatif, la valeur par défaut prend le
 * relais, ce qui rend un document ancien lisible sans migration.
 */
export type Settings = HouseholdSettings;

/**
 * Les préférences personnelles, par identifiant de membre. Un membre absent de
 * la table n'a rien réglé : ses défauts s'appliquent, et il n'y a rien à créer
 * pour lui.
 */
export type Prefs = Record<string, MemberPrefs>;

export interface HouseholdState {
  familyName: string;
  members: Member[];
  events: EventItem[];
  aisles: Aisle[];
  articles: Article[];
  /**
   * « J'ai déjà ça » : clé d'article (ou nom normalisé si non reconnu) vers la
   * date du geste. Ce n'est pas un inventaire, qui demanderait une tenue
   * quotidienne et ferait rater des achats dès qu'il est mal tenu : juste la
   * mémoire de ce qu'on a dit avoir, avec sa date, qui se périme (voir
   * shopping-plan.ts, STOCK_DAYS).
   */
  stock?: Record<string, string>;
  shopLists: ShopList[];
  shop: ShopItem[];
  /** Mémoire d'achats : clé d'article (ou nom normalisé) vers un souvenir d'achat. Écrite par opérations, côté serveur. */
  shopMemory?: Record<string, ShopMemoryEntry>;
  taskLists: TaskList[];
  taskTemplates: TaskTemplate[];
  tasks: TaskItem[];
  /** Lieux de vacances et affaires qui y restent : écrits par opérations (voir places.ops). */
  places: Place[];
  placeItems: PlaceItem[];
  /** Pièces de la maison, socle commun. */
  rooms: Room[];
  contacts: Contact[];
  cards: LoyaltyCard[];
  meals: Record<string, MealValue>;
  recipes: Recipe[];
  sched: SchedSlot[];
  profile: Profile;
  settings: Settings;
  prefs?: Prefs;
}
