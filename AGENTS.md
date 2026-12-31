# AGENTS.md

Guidance for AI coding agents (and humans) working in this repository. It is the single source
of truth for how the project is built; `CLAUDE.md` and other tool-specific files only add to it.

## The project

Gateweave Mail is mailboxes for people and AI agents, on Cloudflare, with no server to run.
Everything ships as one Worker (`apps/web`), beside an SDK and CLI for the agent API
(`packages/mail`) and a Claude Code plugin (`plugins/`).

Read [docs/architecture.md](docs/architecture.md) before changing auth or the `email()` handler,
and [docs/development.md](docs/development.md) for what exists, the repository map, code style,
shared code and testing.

## Commands

Node.js 26 (`.node-version`; 22+ works) and Bun 1.5, from the repository root. Always write
`bun run`: `bun build` and `bun test` are Bun's own ([docs/bun.md](docs/bun.md)).

| Command             | Purpose                                                             |
| ------------------- | ------------------------------------------------------------------- |
| `bun install`       | Install dependencies                                                |
| `bun run doctor`    | Check the toolchain and setup, with fixes                           |
| `bun run dev:setup` | One-time: `.dev.vars` and the local D1 database                     |
| `bun run dev`       | The app on http://localhost:4750                                    |
| `bun run check`     | Biome and the shared copies (`bun run format` fixes most findings)  |
| `bun run typecheck` | Every package                                                       |
| `bun run test`      | Every test suite except the browser tests                           |
| `bun run test:e2e`  | Browser tests, on port 4752                                         |
| `bun run verify`    | Check, typecheck, test, build                                       |
| `bun run wrangler`  | The pinned Wrangler, from the root, where the build output is found |

One package: `bun run --cwd apps/web test`. Run `bun run verify` before you call a change done.
More commands: [docs/development.md](docs/development.md#commands).

## How a change lands, is released and goes back

- Branch from `main` as `feat/…`, `fix/…`, `docs/…` or `chore/…`. `main` is protected: a pull
  request with a green `check`, squash or rebase merged. Follow
  `.claude/skills/open-pull-request/SKILL.md`.
- Conventional Commits, and the body says why. No AI attribution in commits, pull requests,
  comments or release notes.
- Pull requests leave `CHANGELOG.md` alone.
- Every green build of `main` goes to staging. A maintainer releases: adds the `CHANGELOG.md`
  entry and publishes a GitHub release, which deploys that tag to production.
- To go back, revert on `main` and release again. D1 migrations are applied before the code and
  nothing undoes them, so a schema change must also work with the code before it.

## What waits for the owner

Publishing a release, and so anything that reaches production.

## Traps

Breaking one of these loses users' data or security, usually silently. The full list, with the
reasons and the files, is [docs/invariants.md](docs/invariants.md); read the entries your change
touches.

- **Workspaces are private:** every server function checks membership first, or one workspace
  reads another's.
- **Server modules are imported inside server function handlers,** or they reach the browser.
- **Admin rights come from `isAdminRole`,** never from comparing with `member`: a new role would
  be an admin without anyone granting it.
- **The `email()` handler has about 2 seconds of CPU:** it stores or refuses, and never parses.
- **Delivery is at least once:** the same mail twice must change nothing.
- **Our own failure in `email()` is thrown,** not `setReject`, which tells the sender to give up.
- **Mail is untrusted input:** HTML only in the sandboxed frame, and a sender is proved only as
  invariant 11 says.
- **A message that may have gone is never sent again by itself:** it could arrive twice.
- **An agent's key reads and sends only as it was let,** and never falls back to cookies.
- **Secrets:** never commit or print `.dev.vars`, a key or a token.

## How we build

- The smallest change that does the job. A new package only when a second consumer needs it.
- Every bug fix has a test that fails without it. Never weaken or skip a test.
- Migrations are generated and append-only (`.claude/skills/schema-change/SKILL.md`).
- Changing an agent operation also changes the plugin's skill and the SDK's types (invariant 13).
- For a page, check it in a browser (`.claude/skills/run-locally/SKILL.md`).
