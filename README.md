# pi-nono-tools

Run Pi's `bash`, `read`, `write`, `edit`, `ls`, `find` and `grep` operations
through the [nono CLI](https://nono.sh/). No extension settings, generated
profiles, daemon or persistent worker.

## Install from Git

On macOS or Linux, install Git, Node.js 24+, Pi 1.11+, nono, Bash, `file` and
ripgrep (`rg`). Then install the extension for your Pi sessions:

```sh
pi install git:github.com/spence-s/pi-nono-tools
```

To install only for the current project, use `pi install --local git:github.com/spence-s/pi-nono-tools` instead. Pi loads project packages after you trust the project.

## Use

Start `pi` normally to use nono's defaults, or select an existing native nono profile:

```sh
NONO_PROFILE=my-profile pi
```

For `~/.config/nono/profiles/pi.json`, use `NONO_PROFILE=pi pi` or an explicit path:

```sh
NONO_PROFILE="$HOME/.config/nono/profiles/pi.json" pi
```

To try a local checkout without installing the extension, run these commands from the repository root:

```sh
npm ci
pi -e ./src/index.ts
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

## Denial diagnostics

Pi receives the active wrapped tool names and the selected `NONO_PROFILE`, not
profile contents. On a filesystem permission error the extension checks the
requested path (the search root for searches) with `nono why --self --json` in
a fresh sandbox using the same launch options. This checks current policy,
not the history of the failed process. Only a denied result prompts a narrow
profile suggestion. An inconclusive check preserves the original error.

For Bash and network failures the agent gets diagnostic guidance instead of
guessing paths or hosts from command output. The extension never edits profiles
or retries a failed operation. Changes to a profile file apply on the next
invocation; restart Pi to change its environment.

## Checks

`npm run check && npm run lint && npm test` exercises Pi's real extension
loader and all seven tools with a recording CLI stand-in, not a sandbox.

Run `npm run test:nono` separately in a terminal that can start nono. It uses
an isolated workspace and sibling fixture and expects the selected policy to
allow workspace reads but deny writes to the sibling directly and via a
symlink. It does not change your nono configuration.
