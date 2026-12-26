#!/usr/bin/env node
/**
 * Is the built website (`_site`) complete enough to replace what is online?
 *
 * `gjsify site build` warns and goes on when the release lookup fails, a picture is missing or a text has no
 * German. The deploy then deletes everything the build does not contain, and that includes
 * `oauth/client.json`: logins of MCP servers depend on its address (ADR 0027). So this fails instead.
 *
 *   node scripts/check-site.mjs [dir]                 all checks
 *   node scripts/check-site.mjs --oauth-only [dir]    only the OAuth document, right before a deploy
 *
 * In GitHub Actions it also writes `released`: whether the newest release is the version these texts describe.
 */
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const site = args.find((arg) => !arg.startsWith('--')) ?? join(ROOT, '_site');
const problems = [];
const text = (path) => (existsSync(path) ? readFileSync(path, 'utf8') : '');

const OAUTH = 'oauth/client.json';
const served = join(site, OAUTH);
if (!existsSync(served)) problems.push(`${OAUTH} is missing; logins of MCP servers would stop working`);
else if (!readFileSync(served).equals(readFileSync(join(ROOT, 'data/oauth-client.json'))))
  problems.push(`${OAUTH} differs from data/oauth-client.json`);
if (!existsSync(join(site, '.nojekyll'))) problems.push('.nojekyll is missing');

if (!args.includes('--oauth-only')) {
  const version = JSON.parse(text(join(ROOT, 'app/package.json'))).version;
  const metainfo = text(join(ROOT, 'data/eu.jumplink.Lotsman.metainfo.xml'));

  const downloads = {
    Flatpak: /\.flatpak"/,
    AppImage: /\.AppImage"/,
    deb: /_amd64\.deb"/,
    rpm: /\.rpm"/,
    'macOS (Apple)': /\.macos\.arm64\.zip"/,
    'macOS (Intel)': /\.macos\.x86_64\.zip"/,
    'Windows installer': /\.msi"/,
    'Windows folder': /\.windows\.x64\.zip"/,
  };
  // Taken off a release on purpose, by the release the page links to: before a release that is still the one before.
  // 0.8.1: the Flatpak in one file did not install.
  const withheld = new Set(['0.8.1 Flatpak']);
  // The tool's own marks beside the macOS and Windows files, per language.
  const unsigned = { en: ['Not notarized', 'Unsigned'], de: ['Nicht notarisiert', 'Nicht signiert'] };
  const released = new Set();

  for (const lang of ['en', 'de']) {
    const page = text(join(site, lang, 'index.html'));
    if (!page) problems.push(`${lang}/index.html is missing`);
    for (const name of ['privacy', 'legal-notice', 'support'])
      if (!existsSync(join(site, lang, name, 'index.html')))
        problems.push(`${lang}/${name}/index.html is missing`);
    const tags = [...page.matchAll(/\/releases\/download\/v([^/"]+)\//g)].map(([, tag]) => tag);
    for (const tag of tags) released.add(tag);
    for (const [name, pattern] of Object.entries(downloads)) {
      const wanted = !tags.some((tag) => withheld.has(`${tag} ${name}`));
      if (pattern.test(page) !== wanted)
        problems.push(`${lang}: ${wanted ? 'no download' : 'a withdrawn download'} for ${name}`);
    }
    for (const mark of unsigned[lang])
      if (!page.includes(mark)) problems.push(`${lang}: no download is marked "${mark}"`);
    for (const [, name] of metainfo.matchAll(/docs\/screenshots\/([\w-]+)\.en\.(?:light|dark)\.png/g))
      for (const scheme of ['light', 'dark'])
        if (!page.includes(`docs-screenshots-${name}.${lang}.${scheme}-`))
          problems.push(`${lang}: the picture ${name}.${lang}.${scheme}.png is not on the page`);
    if (!text(join(ROOT, `docs/privacy${lang === 'en' ? '' : `.${lang}`}.md`)).includes(version))
      problems.push(
        `the privacy text (${lang}) does not name version ${version}: read it again, then renew it`,
      );
  }

  const plain = (xml) =>
    xml
      .replaceAll('&quot;', '"')
      .replaceAll('&apos;', "'")
      .replaceAll('&lt;', '<')
      .replaceAll('&gt;', '>')
      .replaceAll('&amp;', '&');
  const german = text(join(ROOT, 'site/metainfo/de.po'));
  for (const [, , value] of metainfo.matchAll(/<(summary|p|li|caption)>([^<]+)<\/\1>/g)) {
    const id = plain(value).replaceAll('\\', '\\\\').replaceAll('"', '\\"');
    if (!german.includes(`msgid "${id}"\nmsgstr "`) || german.includes(`msgid "${id}"\nmsgstr ""`))
      problems.push(`site/metainfo/de.po has no German for: ${plain(value).slice(0, 70)}…`);
  }

  const current = released.size === 1 && released.has(version);
  if (!current)
    console.log(
      `note: the texts describe ${version}, the downloads are ${[...released].join(', ') || 'none'}`,
    );
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `released=${current}\n`);
}

const unique = [...new Set(problems)];
for (const problem of unique) console.error(`check-site: ${problem}`);
if (unique.length > 0) process.exit(1);
console.log(`${site} ok`);
