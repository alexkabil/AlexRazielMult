/* =============================================================================
 *  Génère la documentation HTML avec pandoc :  npm run docs
 *
 *   docs/html/index.html      le guide (documentation.md), avec sommaire
 *   docs/html/src/*.html      une page par fichier source, lignes numérotées
 *
 *  Les références au code du guide (« ../server/RealmRoom.js#L103-L114 ») sont
 *  vérifiées (fichier connu, lignes dans le fichier, première ligne non vide),
 *  puis transformées en liens vers les pages sources par liens-sources.lua.
 * ============================================================================= */
import { spawnSync } from 'node:child_process';
import { readFileSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const docs = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(docs, '..');
const out = path.join(docs, 'html');

// Fichiers qui ont une page source (chemin depuis multi/, langage pandoc)
const SOURCES = {
  'server/index.js': 'javascript',
  'server/RealmRoom.js': 'javascript',
  'public/index.html': 'html',
  'public/js/multi.js': 'javascript',
  'public/js/teleport.js': 'javascript',
  'public/js/realm-common.js': 'javascript',
  'public/js/proto-c.js': 'javascript',
  'public/js/proto-d.js': 'javascript',
  'Dockerfile': 'dockerfile',
  'package.json': 'json',
};

const COMMON = ['--standalone', '--embed-resources', '--syntax-highlighting=pygments', '-c', 'doc.css', '-M', 'lang=fr'];

function pandoc(args, input) {
  const r = spawnSync('pandoc', args, { cwd: docs, input, encoding: 'utf8' });
  if (r.error) {
    console.error(r.error.code === 'ENOENT' ? 'pandoc est introuvable : installe-le (https://pandoc.org) ou ajoute-le au PATH.' : r.error.message);
    process.exit(1);
  }
  if (r.stderr.trim()) console.warn(r.stderr.trim());
  if (r.status !== 0) process.exit(r.status);
}

const lines = {};
for (const f of Object.keys(SOURCES)) lines[f] = readFileSync(path.join(root, f), 'utf8').replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');

/* 1. Vérification des références ------------------------------------------ */
const md = readFileSync(path.join(docs, 'documentation.md'), 'utf8');
const problems = [];
let refs = 0;
for (const m of md.matchAll(/\]\(\.\.\/([^)#\s]+)(?:#L(\d+)(?:-L(\d+))?)?\)/g)) {
  refs++;
  const [, file, a, b] = m;
  const at = md.slice(0, m.index).split('\n').length;
  const src = lines[file];
  if (!src) { problems.push(`documentation.md:${at}  ${file} : pas de page source (ajoute-le à SOURCES dans build.mjs)`); continue; }
  if (!a) continue;
  const from = +a, to = +(b || a);
  if (to < from || to > src.length) problems.push(`documentation.md:${at}  ${file}#L${a}${b ? '-L' + b : ''} : hors du fichier (${src.length} lignes)`);
  else if (!src[from - 1].trim()) problems.push(`documentation.md:${at}  ${file}#L${a} : ligne vide, le code a peut-être bougé`);
}

/* 2. Pages sources ---------------------------------------------------------- */
rmSync(path.join(out, 'src'), { recursive: true, force: true });
mkdirSync(path.join(out, 'src'), { recursive: true });
for (const [file, lang] of Object.entries(SOURCES)) {
  const text = lines[file].join('\n');
  // clôture plus longue que toute suite de ~ présente dans le fichier
  const longest = Math.max(0, ...(text.match(/~+/g) || []).map((s) => s.length));
  const fence = '~'.repeat(Math.max(4, longest + 1));
  const body = `<p class="src-nav"><a href="../index.html">← Retour au guide</a> · ${lines[file].length} lignes</p>\n\n` +
    `${fence} {#L .${lang} .numberLines}\n${text}\n${fence}\n`;
  pandoc([...COMMON, '-f', 'markdown', '-M', `title=multi/${file}`, '-V', 'maxwidth=110em',
    '--include-after-body=lignes.html', '-o', path.join(out, 'src', file.replace(/\//g, '_') + '.html')], body);
}

/* 3. Le guide --------------------------------------------------------------- */
pandoc([...COMMON, 'documentation.md', '--toc', '--toc-depth=2', '--number-sections', '-V', 'toc-title=Sommaire',
  '-V', 'maxwidth=52em', '--lua-filter=liens-sources.lua', '-o', path.join(out, 'index.html')]);

console.log(`Documentation générée : ${path.join(out, 'index.html')}`);
console.log(`${refs} références au code, ${Object.keys(SOURCES).length} pages sources.`);
if (problems.length) {
  console.warn(`\n${problems.length} référence(s) à vérifier :\n  ` + problems.join('\n  '));
  process.exitCode = 1;
}
