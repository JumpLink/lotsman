/** Every word on the website's screenshots. All of it is invented; nothing here is a real session. */

/** One stored session: `minutes` before now, the turns as [kind, text] or [tool, title, kind]. */
const en = [
  {
    id: 'ses_site_recipes',
    agent: 'claude',
    folder: 'recipes',
    minutes: 12,
    title: 'Sort the recipes',
    turns: [
      ['user', 'Sort my recipe collection by season and tell me what is in it twice.'],
      ['tool', 'List recipes', 'search'],
      ['tool', 'Read 48 files', 'read'],
      [
        'agent',
        'I read all 48 recipes. This is how they spread over the year:\n\n' +
          '- **Spring:** 11 recipes, most of them with asparagus and wild garlic\n' +
          '- **Summer:** 14 recipes\n' +
          '- **Autumn:** 13 recipes, seven of them with pumpkin\n' +
          '- **Winter:** 10 recipes\n\n' +
          'Two are in the collection twice: `pumpkin-soup.md` is the same as `soup-pumpkin.md`, and ' +
          '`apple-cake.md` differs from `apple-cake-old.md` only in the amount of sugar.',
      ],
      ['user', 'Good. Do not delete anything yet, just write the list to a file.'],
      ['tool', 'Write seasons.md', 'edit'],
      ['agent', 'Done. The list is in `seasons.md`, with a link to every recipe. I deleted nothing.'],
    ],
  },
  {
    id: 'ses_site_choir',
    agent: 'opencode',
    folder: 'choir-website',
    minutes: 47,
    title: 'Rehearsal times',
    turns: [
      ['user', 'The rehearsal times on the website are wrong.'],
      ['agent', 'Which ones are right?'],
    ],
  },
  {
    id: 'ses_site_choir_links',
    agent: 'claude',
    parent: 'ses_site_choir',
    folder: 'choir-website',
    minutes: 52,
    title: 'Check all links',
    turns: [
      ['user', 'Check all links.'],
      ['agent', 'All 31 links work.'],
    ],
  },
  {
    id: 'ses_site_photos',
    agent: 'pi',
    folder: 'photo-tool',
    minutes: 60 * 26,
    title: 'Slow photo import',
    turns: [
      ['user', 'Why is the import slow?'],
      ['agent', 'It reads every picture twice.'],
    ],
  },
  {
    id: 'ses_site_garden',
    agent: 'opencode',
    folder: 'garden-plan',
    minutes: 60 * 24 * 3,
    title: 'Watering plan',
    turns: [
      ['user', 'Make a watering plan.'],
      ['agent', 'Here is a plan for three beds.'],
    ],
  },
];

const de = [
  {
    ...en[0],
    folder: 'rezepte',
    title: 'Rezepte sortieren',
    turns: [
      ['user', 'Sortiere meine Rezeptsammlung nach Jahreszeiten und sag mir, was doppelt ist.'],
      ['tool', 'Rezepte auflisten', 'search'],
      ['tool', '48 Dateien lesen', 'read'],
      [
        'agent',
        'Ich habe alle 48 Rezepte gelesen. So verteilen sie sich über das Jahr:\n\n' +
          '- **Frühling:** 11 Rezepte, die meisten mit Spargel und Bärlauch\n' +
          '- **Sommer:** 14 Rezepte\n' +
          '- **Herbst:** 13 Rezepte, sieben davon mit Kürbis\n' +
          '- **Winter:** 10 Rezepte\n\n' +
          'Zwei sind doppelt: `kuerbissuppe.md` ist dasselbe wie `suppe-kuerbis.md`, und ' +
          '`apfelkuchen.md` unterscheidet sich von `apfelkuchen-alt.md` nur in der Zuckermenge.',
      ],
      ['user', 'Gut. Lösche noch nichts, schreib nur die Liste in eine Datei.'],
      ['tool', 'jahreszeiten.md schreiben', 'edit'],
      [
        'agent',
        'Fertig. Die Liste steht in `jahreszeiten.md`, mit einem Link zu jedem Rezept. Gelöscht habe ich nichts.',
      ],
    ],
  },
  {
    ...en[1],
    folder: 'chor-website',
    title: 'Probenzeiten',
    turns: [
      ['user', 'Die Probenzeiten auf der Website stimmen nicht.'],
      ['agent', 'Welche stimmen denn?'],
    ],
  },
  {
    ...en[2],
    folder: 'chor-website',
    title: 'Alle Links prüfen',
    turns: [
      ['user', 'Prüfe alle Links.'],
      ['agent', 'Alle 31 Links funktionieren.'],
    ],
  },
  {
    ...en[3],
    folder: 'foto-werkzeug',
    title: 'Langsamer Fotoimport',
    turns: [
      ['user', 'Warum ist der Import langsam?'],
      ['agent', 'Er liest jedes Bild zweimal.'],
    ],
  },
  {
    ...en[4],
    folder: 'gartenplan',
    title: 'Gießplan',
    turns: [
      ['user', 'Mach einen Gießplan.'],
      ['agent', 'Hier ist ein Plan für drei Beete.'],
    ],
  },
];

export const SESSIONS = { en, de };

/** The main session, only in the `talk` scene: its page shows the last exchange in large type. */
export const MAIN = {
  en: {
    id: 'ses_site_main',
    agent: 'claude',
    folder: 'home',
    minutes: 3,
    title: 'Main session',
    turns: [
      ['user', 'How far are the recipes?'],
      ['agent', 'All sorted. Two of them were there twice, and I deleted nothing.'],
    ],
  },
  de: {
    id: 'ses_site_main',
    agent: 'claude',
    folder: 'zuhause',
    minutes: 3,
    title: 'Hauptsitzung',
    turns: [
      ['user', 'Wie weit sind die Rezepte?'],
      ['agent', 'Alle sortiert. Zwei waren doppelt, gelöscht habe ich nichts.'],
    ],
  },
};

const text = (sessionUpdate, value) => ({ sessionUpdate, content: { type: 'text', text: value } });
const options = [
  { optionId: 'once', name: 'Allow once', kind: 'allow_once' },
  { optionId: 'always', name: 'Always allow', kind: 'allow_always' },
  { optionId: 'no', name: 'Decline', kind: 'reject_once' },
];
const ask = (title, command) => ({
  toolCallId: 'site_ask',
  title,
  kind: 'execute',
  status: 'pending',
  rawInput: { command },
});

/** The turn `agent.mjs` plays in the `permission` scene, and what the person typed for it. */
export const TURN = {
  en: {
    prompt: 'Thursday 7:30 pm is right. Please change it and publish the page.',
    steps: [
      text(
        'agent_message_chunk',
        'I changed the rehearsal time in `index.html`. Publishing uploads the page to your web server.',
      ),
    ],
    ask: ask('Publish the website', './publish.sh'),
    options,
  },
  de: {
    prompt: 'Donnerstag 19:30 Uhr stimmt. Bitte ändere das und veröffentliche die Seite.',
    steps: [
      text(
        'agent_message_chunk',
        'Die Probenzeit in `index.html` ist geändert. Beim Veröffentlichen wird die Seite auf deinen Webserver geladen.',
      ),
    ],
    ask: ask('Website veröffentlichen', './veroeffentlichen.sh'),
    options,
  },
};
