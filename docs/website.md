# The website

<https://jumplink.eu/lotsman/> is built by `gjsify site build` from files this repository has anyway. No HTML is
written by hand.

| On the page | Comes from |
|---|---|
| Name, one-line summary, description, captions, release notes | `gjsify.flatpak` in `package.json`, through the metainfo ([data/README.md](../data/README.md)) |
| Their German text | `site/metainfo/de.po` |
| The note over the downloads | `gjsify.site.components` in `package.json`; German in `site/po/de.po` |
| Downloads | the newest GitHub release, read when the page is built |
| Pictures | `docs/screenshots/<picture>.<language>.<light or dark>.png` |
| Privacy, legal notice | `docs/privacy*.md`, `docs/legal-notice*.md` |

## Build and look

```bash
GITHUB_TOKEN=$(gh auth token) npm run site:build     # writes _site and checks it
mkdir -p /tmp/lotsman-www && ln -sfn "$PWD/_site" /tmp/lotsman-www/lotsman
python3 -m http.server 8080 --bind 127.0.0.1 --directory /tmp/lotsman-www    # http://127.0.0.1:8080/lotsman/
```

`gjsify site build` only warns when the release lookup fails or a text has no translation.
`scripts/check-site.mjs` makes that an error.

## With each release

The page describes the version people can download, not `main`. In the change that sets the new version:

1. Read the summary, the description and the platform note again, and renew them with their German text.
2. Read `docs/privacy.md` and `docs/privacy.de.md` against the code: every connection Lotsman makes by itself, every
   file it writes. Set the version they name and the version in their source links.
3. Take the pictures again from a build of that version.
4. `npm run site:build`. The check fails while the privacy text names another version or a text has no German.

While `main` describes a version that is not released, the workflow builds but does not deploy. The Release run starts it
again when the packages are there.

## Pictures

Every picture shows invented sessions (`scripts/site-screenshots/scenes.mjs`) and a stand-in agent, in a throwaway home,
without network. Never take one from a real window.

```bash
git archive --prefix=lotsman-release/ v0.8.0 | tar -x -C /tmp
(cd /tmp/lotsman-release && npx gjsify install && npx gjsify workspace lotsman-cli build:app)
scripts/site-screenshots/shoot.sh /tmp/lotsman-release                 # all 16
scripts/site-screenshots/shoot.sh /tmp/lotsman-release 'phone.de.*'    # some of them
```

`HEADLESS_RUN` names a program that runs a command on an invisible screen and saves the window; without it the script
takes `scripts/headless-run` of the werkstatt workspace. Look at every picture before you commit it.

## The OAuth document

The `gh-pages` branch also serves `oauth/client.json`, and logins of MCP servers depend on that address
([ADR 0027](adr/0027-global-mcp-servers.md)). A deploy removes everything the build does not contain, so the build copies
`data/oauth-client.json`, and the workflow stops before the deploy when the file is missing or differs.
