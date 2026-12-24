# pi-nono-tools

Run Pi's `bash`, `read`, `write`, `edit`, `ls`, `find` and `grep` operations
through the [nono CLI](https://nono.sh/). No extension settings, generated
profiles, daemon or persistent worker.

## Use

Install Node.js 24+, Pi 1.11+, nono, Bash, `file` and ripgrep (`rg`) on macOS
or Linux. From this checkout:

```sh
npm ci
pi -e ./src/index.ts
```

To select an existing native nono profile:

```sh
NONO_PROFILE=my-profile pi -e ./src/index.ts
```

The extension launches `nono --silent run --allow-cwd -- <program> ...` from
Pi's working directory. `--allow-cwd` consents to the working directory in
non-interactive mode. It does not request read-write access. Select a profile
that permits writes if you need `write` or `edit`. Nono decides what is
allowed, including network access. **Do not assume the default blocks network
access.** Use `nono profile show my-profile` to inspect your profile.

The CLI receives `NONO_PROFILE`, `NONO_NETWORK_PROFILE`, `PATH`, `HOME`,
`TMPDIR`, `LANG`, `XDG_CONFIG_HOME`, `XDG_DATA_HOME` and `XDG_STATE_HOME`,
not the entire Pi environment. The extension does not read `safetypin.json`.

## Scope

- Each operation starts a fresh nono process. A file tool may use more than
  one process, e.g. reading and then writing an edit. Failed commands are
  never retried outside nono. The final edit diff replaces host-side preview.
- Optional tools stay optional. `find` and `grep` use ripgrep's glob syntax.
  Search limits apply to output lines, including context.
- This does **not** sandbox Pi, other extensions, other tools, or interactive
  `!` commands. Don't load another override for the same tools.

## Checks

`npm run check && npm run lint && npm test` exercises Pi's real extension
loader and all seven tools with a recording CLI stand-in, not a sandbox.

Run `npm run test:nono` separately in a terminal that can start nono. It uses
an isolated workspace and sibling fixture and expects the selected policy to
allow workspace reads but deny writes to the sibling directly and via a
symlink. It does not change your nono configuration.
