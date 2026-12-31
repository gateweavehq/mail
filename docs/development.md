# Development

Detail behind [AGENTS.md](../AGENTS.md).

## The project

Gateweave Mail is mailboxes for people and AI agents, on Cloudflare, with no server to run. It
is part of [Gateweave](https://gateweave.com), next to
[Gateweave Track](https://github.com/gateweavehq/track),
[Gateweave ID](https://github.com/gateweavehq/id) and
[Gateweave Agents](https://github.com/gateweavehq/agents). Everything ships as one Worker.

It is early. Today it has accounts (sign-up, sign-in, password reset, an account page, sign-in
through an OpenID Connect provider), workspaces with members and invitations, a directory of
proved domains, mailboxes and addresses, and an `email()` handler that refuses an address that
doesn't exist and stores mail for one that does, in a Durable Object per mailbox and R2. Members
read the mailboxes they are given, with formatted mail in a sandboxed frame, and reply to their
mail and write new mail from them, with formatting and files, through Cloudflare Email Service. Owners and admins
write message templates, with `{{variables}}`, that anyone in the workspace reads and agents send. Agents read theirs
with a key, over MCP (`/mcp`) or the API (`/api/v1`, with an OpenAPI document), and send from the mailboxes that let them, in HTML and with files too: on their own, unless their policy has
their mail wait for a person to approve it, and they can make addresses for
themselves within limits an owner or admin sets. Aliases and transactional sending in Resend's shape are planned, not built.

Read [docs/architecture.md](architecture.md) before changing auth or the `email()` handler.

## Repository map

| Path              | What lives there                                                            |
| ----------------- | --------------------------------------------------------------------------- |
| `apps/web`        | The Worker: TanStack Start UI, Better Auth, rate limiting, email, `email()` |
| `packages/mail`   | `@gateweave/mail`: a TypeScript SDK and a CLI for the agent API             |
| `plugins/`        | The Claude Code plugin, with the skill that tells agents how to use Mail    |
| `.claude-plugin/` | The marketplace that offers the plugin                                      |
| `docs/`           | Architecture, self-hosting, the invariants and these notes                  |
| `scripts/`        | Repository tooling (`doctor`, `update-copy`)                                |
| `.claude/skills/` | Step-by-step playbooks for recurring tasks (plain Markdown, any agent)      |
| `wrangler.jsonc`  | The Worker's config, at the root because the Deploy button reads it there   |

Add another package only when a second consumer needs the same code, not before.

Wrangler commands that use the build output (`deploy`, `versions upload`, `preview`) must run
from the repository root, where the build leaves its pointer next to `wrangler.jsonc`. Use
`bun run wrangler …`, which does that.

## Commands

Requirements: Node.js 26 (see `.node-version`; 22+ works) and Bun 1.5. Bun installs packages and runs
scripts, and the scripts run on Node: see [docs/bun.md](bun.md). Always write `bun run`, since
`bun build` and `bun test` are commands of Bun's own. Run from the repository root unless noted.

| Command              | Purpose                                                                      |
| -------------------- | ---------------------------------------------------------------------------- |
| `bun install`        | Install dependencies                                                         |
| `bun run doctor`     | Check the local toolchain and setup, with fixes for anything missing         |
| `bun run dev:setup`  | One-time: create `.dev.vars` and migrate the local D1 database               |
| `bun run dev`        | Run the app on http://localhost:4750 (Workers, D1 and Durable Objects local) |
| `bun run check`      | Biome lint and format check (`bun run format` fixes most findings)           |
| `bun run typecheck`  | Type-check every package (regenerates Wrangler and route types first)        |
| `bun run test`       | Run every test suite                                                         |
| `bun run test:e2e`   | Build, then run the browser tests (Playwright, Chromium) on port 4752        |
| `bun run test:smoke` | Check a live deployment from outside (`MAIL_SMOKE_URL=https://…`)            |
| `bun run build`      | Production build                                                             |
| `bun run verify`     | Check, typecheck, test, build; CI runs more (see below)                      |
| `bun run deploy`     | Build, apply D1 migrations, deploy                                           |
| `bun run wrangler`   | The pinned Wrangler, run from the repository root                            |

Gateweave's products use the 47xx ports locally: Mail is 475x (dev 4750, browser tests 4752).

Scope a command to one package with `bun run --cwd <folder> <script>`, for example
`bun run --cwd apps/web test`. Run `bun run verify` before you consider a change done.

Besides `verify`, CI runs `bun run audit:dependencies`, packs the SDK as a release would
(`bun run --cwd packages/mail release --dry-run`) and, when the app changed, the browser tests.

## Code style

- TypeScript is strict, with `noUncheckedIndexedAccess`. Avoid `any` and non-null assertions.
- Biome formats: tabs, 100 columns, double quotes. Don't hand-format; run `bun run format`.
- Validate untrusted input at the boundary with zod. Inside, trust the types.
- Prefer `#private` fields, named exports and small modules. Default exports only where a
  framework requires them.
- Comments explain why, not what. Match the tone and density of the file you are editing.
- Generated files are not edited by hand: `routeTree.gen.ts`, `worker-configuration.d.ts`,
  `apps/web/src/server/db/auth-schema.ts` (`bun run --cwd apps/web auth:schema`),
  `packages/mail/openapi.json` (a snapshot `openapi.test.ts` writes with `vitest -u`),
  `packages/mail/src/api.gen.ts` (`bun run --cwd packages/mail generate`), and everything
  under `apps/web/migrations/` except custom migrations
  (`drizzle-kit generate --custom`, such as `0001_owner_triggers.sql`).
- Dependencies are pinned to exact versions. Shared ones go in `workspaces.catalog`
  of the root `package.json`, and a new version must be 3 days old
  ([docs/bun.md](bun.md#changing-dependencies)). `drizzle-orm` stays on 0.45 while 1.0 is a release candidate.
  Moving later is its own change: Wrangler reads 1.0's folder per migration through
  `migrations_pattern`, but the names each D1 has recorded and the tests' migration loader would
  have to follow.
- UI code copied into the repository (components, blocks, hooks) must come from an MIT or
  Apache-2.0 source, such as shadcn/ui, Magic UI or SmoothUI. Note the source and keep its
  copyright notice in a comment at the top of the file. Paid or restricted kits (Aceternity UI,
  shadcn.io blocks, shadcnstudio Pro) cannot ship in an AGPL repository.

## Code shared with the other Gateweave products

Auth, rate limiting, email, the Worker test harness and the UI primitives came from
[gateweavehq/agents](https://github.com/gateweavehq/agents), which took them from
[gateweavehq/track](https://github.com/gateweavehq/track). The copies that `shared-parts.json`
lists, the UI primitives among them, are changed at their source and brought over with
`node scripts/shared-parts.mjs --update`; `bun run check` fails on a copy changed here without a
reason under `differs`. The rest is owned here. When you fix a bug in shared code, check whether
the others have the same bug, especially in auth and rate limiting. They become shared packages
only when it is worth the cost.

## Testing

- Test behavior through public APIs, not internals.
- `apps/web` has unit tests in `src/` and Worker tests in `test/`. The Worker tests build the app
  and run it in workerd through Miniflare, with every outbound request failing as a deployed
  Worker's request to its own hostname does; see `test/mail-worker.ts`. That harness also
  delivers a message to the Worker's `email()` handler (`deliver`), the way Email Routing does.
- `packages/mail` has its tests in `test/`, in Node: the generator, the client against a fake
  `fetch`, webhook signatures, and the CLI through `run`, which takes its environment, streams,
  files, `fetch` and clock as arguments. `apps/web/test/sdk.test.ts` runs both against the Worker.
- `apps/web/e2e` has browser tests: Playwright drives Chromium against the production build
  (`vite preview`, port 4752, its own empty local database). They cover what the other suites
  cannot: sign-up, the account page, and a page a policy breaks (`e2e/fixtures.ts` fails a test on
  any refusal). `bun run test:e2e` builds and runs them; the first time, run
  `bun run --cwd apps/web playwright install chromium`. They are not part of
  `bun run verify`; CI runs them as the `e2e` job. Every test signs up its own user and workspace.
  To run them in two checkouts at once, give each its own port with `MAIL_E2E_PORT`.
- `apps/web/smoke` holds the smoke tests, for a live deployment rather than a local build:
  `MAIL_SMOKE_URL=https://mail.example.com bun run test:smoke`. They load the sign-in page and check
  that `/mcp` and `/api/v1` turn away a stranger and that a sign-up with nothing in it makes no
  account, with `fetch` and no browser. They sign in to nothing and change nothing. Gateweave
  Cloud's deploy runs them after production, with `MAIL_SMOKE_SSO=1` so that the page must offer
  its provider and `MAIL_SMOKE_CLOSED=1` so that sign-up must be closed. `test/smoke.test.ts` runs
  the same checks against the built Worker, and against stand-ins that are wrong, so a check that
  is wrong fails in CI and not in a release.
- Gateweave Cloud's release job stops before it changes anything unless the `cloud` Worker has
  the secrets named in `apps/web/scripts/cloud-secrets.json`
  (`scripts/check-cloud-secrets.mjs`): production must never go live with sign-up open. Add a
  name there when a release must not go out without it; never make the guard read a value.
- Every bug fix gets a test that fails without the fix. Never weaken or skip a test to make a
  change pass.

## Git and pull requests

- `main` is protected: changes land through pull requests with a green `check`, squash or rebase
  merged. Branch from `main` as `feat/…`, `fix/…`, `docs/…` or `chore/…`.
- Commit messages follow [Conventional Commits](https://www.conventionalcommits.org), with a
  scope when it helps: `fix(web): keep the workspace menu open on mobile`. Explain why in the
  body.
- Commits, pull requests, comments and release notes carry no AI attribution: no
  `Co-authored-by` trailer naming an AI, no "Generated with" line and no session link. If your
  tool adds them, take them out before you push, and out of the message of a squash merge,
  which GitHub fills from the commits. History already merged stays as it is.
- Fill in the pull request template. A CLA bot asks first-time contributors to sign once.
- Follow `.claude/skills/open-pull-request/SKILL.md` for the full flow.
- Pull requests leave `CHANGELOG.md` alone, so parallel branches do not conflict there. A
  maintainer adds each version's entry when releasing.
- `@gateweave/mail` is released apart from the app, to `pkg.gateweave.com` with
  `bun run --cwd packages/mail release`, not to npm; `packages/mail/README.md` says how.

## Playbooks

Each folder in `.claude/skills/` holds a `SKILL.md` for a recurring task. They are plain Markdown,
so any agent can follow them:

| Skill               | Use it to                                                  |
| ------------------- | ---------------------------------------------------------- |
| `schema-change`     | Change the D1 schema with a migration                      |
| `run-locally`       | Start the app and check a change in a real browser         |
| `open-pull-request` | Take a change from a branch to a merged-ready pull request |
