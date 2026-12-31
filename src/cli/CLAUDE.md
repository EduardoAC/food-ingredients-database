# src/cli/

Stricli app `food-ingredients`. `index.ts` builds the app and exports `runCli(argv)`; `routes.ts`
maps `sync init|run|status` and `search`; each command is a file in `commands/`.

## Rules

- No auto-run here: the executable entry is `src/bin/cli.ts`. `runCli()` loads `.env` from the
  cwd (existing environment wins) and runs one command.
- Commands log through `this.logger` (the Stricli context), not `console`, so tests can capture
  output.
- Every command that touches data takes `--dataDir`; keep that for new commands.
- Flags are parsed and validated in the flag definition (`parse`), with errors that list the
  allowed values (see `dataTypes` in `commands/syncRun.ts`).
- `sync run` passes one `providerOptions` object to every provider; add new provider flags there.
- Update the README's CLI section when flags change.

## Tests

`tests/cli/sync.test.ts` drives `runCli` in a temp cwd with MSW; `tests/cli/binEntry.test.ts`
runs `src/bin/cli.ts` in a child process and checks `sync status` starts no sync.
