# Packaging

Moved from `AGENTS.md`.


**The `gjsify.flatpak` block in `package.json` is the source of truth**: desktop entry, metainfo,
manifest and `flathub.json` are generated from it, so a hand edit of `data/*` is lost.
`npm run packaging:validate` is THE gate (`--show-manifest` only prints). Three finish-args are not
free (`--talk-name=org.freedesktop.Flatpak` + `--filesystem=host` make the sandbox close to
decorative; `--share=network` is for the bundled agent), and `packages/core/src/agents/sandbox.ts`
rests on four measured facts — read [data/README.md](data/README.md) before changing either.


## The development profile ("Lotsman (Dev)")

`gjsify build|ship --profile development` (env `GJSIFY_PROFILE`) builds a **second app** that runs next
to the installed one: id `eu.jumplink.Lotsman.Devel`, name "Lotsman (Dev)", version from `git describe`,
a striped icon and header bar, and its own directories (`lotsman-devel` under XDG config, data, state and
cache). The installed app's sessions and settings are never read or written, and the `kurier` migration
never runs for it. The gettext domain stays the base id.

```sh
gjsify workspace lotsman-cli build:app:dev   # → app/dist/lotsman-app-dev.gjs.mjs
gjsify workspace lotsman-cli start:app:dev   # run it
gjsify workspace lotsman-cli ship:dev        # packages with the .Devel desktop file, metainfo and icon
```

The dev build starts with an empty `~/.config/lotsman-devel`: copy `settings.json` over if you want the
same agent and folder. Models of the speech recogniser stay in gjsify's shared model cache (large,
immutable downloads that hold no user data), so the dev build does not fetch them again. Needs a gjsify
release with `--profile` (after 0.64.64).
