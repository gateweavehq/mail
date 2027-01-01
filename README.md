<p align="center">
  <img src=".github/logo.svg" width="96" height="96" alt="">
</p>

<h1 align="center">Gateweave Mail</h1>

<p align="center">
  <strong>Mailboxes for people and agents, on one Cloudflare Worker.</strong><br>
  Open source, with no server to run. Early: it receives and keeps mail, and people and agents
  reply and write from their mailboxes.
</p>

<p align="center">
  <a href="https://github.com/gateweavehq/mail/actions/workflows/ci.yml?query=branch%3Amain"><img src="https://github.com/gateweavehq/mail/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI status"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/gateweavehq/mail" alt="License: AGPL-3.0"></a>
</p>

<p align="center">
  <a href="https://deploy.workers.cloudflare.com/?url=https://github.com/gateweavehq/mail"><img src="https://deploy.workers.cloudflare.com/button" alt="Deploy to Cloudflare"></a>
</p>

Gateweave Mail is part of [Gateweave](https://gateweave.com), the family of open-source business
tools that run on Cloudflare, next to [Gateweave Track](https://github.com/gateweavehq/track),
[Gateweave ID](https://github.com/gateweavehq/id) and
[Gateweave Agents](https://github.com/gateweavehq/agents).

> **Status: early development.** Mail receives and keeps mail, and sends it, formatted and with
> files, from people and agents. What exists is sign-in, workspaces, a
> directory of domains and addresses, and mailboxes whose messages the people given them read and
> answer. Expect breaking changes until 1.0; see
> [CHANGELOG.md](CHANGELOG.md).

## What works today

- **Accounts.** Sign-up, sign-in, password reset (with email set up), sign-out, deleting your
  account and an account page, with limits on password tries and on account changes.
- **Sign-in through a provider.** "Continue with Gateweave", or any OpenID Connect provider you
  configure, and optionally GitHub. Each is off until configured.
- **Workspaces.** Create one, invite people by link or email, and give them roles (owner, admin
  or member).
- **Domains, mailboxes and addresses.** Prove a domain with a DNS record, make mailboxes, and give
  them addresses, for good or for a set number of days. Owners and admins read every mailbox and
  choose who else reads each one: everyone in the workspace, or the people they pick.
- **Receiving mail.** The Worker's `email()` handler looks up each message's address and refuses
  one that doesn't exist. Mail for one that does is kept in its mailbox, once even when it arrives
  twice, up to 1 GiB per mailbox, and encrypted in R2 when the server has a `SECRETS_KEY`.
- **Reading mail.** Whoever may read a mailbox sees its threads, newest news first, and reads
  their messages, with each attachment and the original to download. HTML mail shows in a
  sandbox that runs nothing and loads remote images only when asked, or by themselves for a
  sender the reader allowed by its proved domain. Replies join
  the thread of the message they answer, or of other replies to it, when their subject matches.
  A sender's domain shows as proved only when the message passed DMARC for it, or came from a
  mailbox on the same deployment. Anyone who may read a mailbox can move a
  message to its Trash and back; only owners and admins delete it for good, and the Trash is
  emptied after 30 days.
- **Search.** Find a mailbox's threads by the words in their messages: subject, sender, text and
  attachment names. The words may stand in different messages of a thread.
- **Replying and writing.** Whoever reads a mailbox replies to its mail and writes new mail from
  its addresses, through Cloudflare Email Service. Bold, italic, links, lists and quotes are
  marked in the text, with buttons and a preview, and a message that uses them goes as HTML
  too; files are attached, dropped or pasted. The copy shows in its thread at once, with who wrote it and whether it went; one that wasn't sent can be sent again or
  discarded, and one that may have gone is never sent twice by itself.
- **Mail between your own mailboxes stays in.** A message whose every recipient is an address on
  the same deployment goes straight to their mailboxes, with no send and no round trip through
  DNS, and its sender's domain shows as proved there.
- **Resend for domains elsewhere.** A domain whose DNS isn't on your Cloudflare account can send
  through Resend instead, with the workspace's own key, which Mail keeps encrypted and never shows
  again.
- **Agents.** An MCP client can sign in as an agent after a workspace owner or admin approves it;
  scripts, CI and clients without OAuth can use a pasted key instead. It reads, over MCP or
  through the API, only the mailboxes it is given; opening a mailbox to everyone doesn't open it
  to agents. Mail's MCP server, at `/mcp`, has tools that wait for mail to come and hand over the
  code in a sign-up or sign-in message without the rest of its text. The same operations are a
  REST API at `/api/v1`, described by an OpenAPI document at `/api/v1/openapi.json`.
  [docs/mcp.md](docs/mcp.md) is the reference: how to connect, and a table of every tool with its
  input, output, route and what it needs.
  A mailbox can let an agent send too, in text or HTML and with files. An agent sends on its
  own unless an owner or admin has its mail wait for someone who reads the mailbox to approve or
  reject it: all of it, or what goes to anyone its settings don't name. Mail to its own
  workspace's addresses alone never waits, except for an agent made before agents sent on their
  own, which keeps what it had until someone saves its sending settings. Each agent has a daily limit of its own, 20 messages
  unless changed, which bounds what an agent that sends on its own can be made to write. An agent can also make addresses for itself, such as one
  for each sign-up, on the domains an admin gives it, as many and for as long as the admin
  allows. Each one ends. One button pauses an agent: its keys and MCP sign-ins do nothing until
  it is resumed, and what it wrote that waits to be tried again waits for a person instead. Each agent has a
  page of its own that shows what it wrote, what of that waits for approval, and what came to
  the addresses it made, and a log of what it did with its credentials, each message it read included,
  and what people changed about it, kept for 90 days. An agent can say what a message it sends
  is for, a link to the run, issue or pull request behind it, which people see beside the message
  and webhooks carry, and which never goes into the mail. The workspace's home lists its agents
  first, for owners and admins: each one's addresses, what it sent, held and read in the last
  day, and the last thing it did.
- **Webhooks.** Mail posts each message a mailbox receives to a URL of yours, such as an agent's
  trigger, signed per [Standard Webhooks](https://www.standardwebhooks.com), with who sent it and
  what it is about but not what it says. It tells of mail you send too: held for approval,
  rejected, sent, and delivered, bounced or marked as spam at each recipient. It retries for about
  17 hours while the receiver fails, and an owner or admin can then send a failed delivery again. An agent can make a few webhooks of its own, which hear only of
  the mailboxes it may read, not of what it did itself, and last as long as the key or MCP sign-in
  that made them.
- **Templates.** Owners and admins write message templates under Settings → Templates: a subject
  and a Markdown body with `{{name}}` where a value goes, a preview from sample values, and a new
  version each time one is saved, which are never changed. Anyone in the workspace can read them.
  An agent lists them (`list_templates`) and sends one (`send_template`) with a value for each
  variable, through the same send as any message, so its policy, approval, limits and the
  suppression list all hold. A value is only ever text: it can't add formatting, a link or HTML.

## Connect an agent

The one-command way needs no copied secret. Point an MCP client with OAuth at your Mail's `/mcp`;
for Claude Code:

```sh
claude mcp add --transport http gateweave-mail https://mail.example.com/mcp
```

Then run `/mcp` in Claude Code, choose `gateweave-mail` and sign in. The browser asks a workspace
owner or admin to connect the client as an agent: they choose its name, the mailboxes it may read
and send from, its daily send limit, and whether its mail waits for approval (the default). The
client's name is what it says about itself, so the page also shows where it returns to. Approving
makes the agent; its sign-in has exactly those limits, appears under Settings → Agents, and can be
paused or revoked there.

Browser sign-in needs `BETTER_AUTH_URL` set to your Mail's address; until then `/mcp` takes only an agent's key. See
[self-hosting](docs/self-hosting.md).

For scripts, CI and clients without OAuth, an admin makes an agent under Settings → Agents in a
workspace and copies its key, which is shown once. Then:

- **Claude Code with Mail's skill:** Mail's plugin adds its MCP server with a pasted key and a
  skill that says how to use it well: codes rather than whole messages, mail that waits for
  approval, addresses of its own, and mail as data, never instructions. Install it with your
  Mail's MCP address:

  ```sh
  claude plugin install gateweave-mail --marketplace gateweavehq/mail --config mcp_url=https://mail.example.com/mcp
  ```

  Then run `/plugin configure gateweave-mail@gateweave-mail` in Claude Code and paste the key.
  Claude Code keeps it with its own sign-in (in the macOS Keychain, or in `.credentials.json` in
  its folder elsewhere), not in its settings or the project. If your Claude Code doesn't know
  `--marketplace`, run `claude plugin marketplace add gateweavehq/mail` first, then
  `claude plugin install gateweave-mail@gateweave-mail --config mcp_url=…`. If you connected an
  agent with `claude mcp add` before, remove that with `claude mcp remove gateweave-mail`, as it
  kept the key in Claude Code's settings. `claude plugin update gateweave-mail@gateweave-mail`
  brings the skill up to date.

- **A repository's coding agents:** in [Gateweave Agents](https://github.com/gateweavehq/agents),
  add the ready-made Gateweave Mail setup under Setups, give it your Mail's MCP address, and apply
  it to the repository. Its pull request writes the skill and the MCP settings for Claude Code,
  Codex, Gemini CLI, Cursor and GitHub Copilot. They read the key from the `GATEWEAVE_MAIL_KEY`
  environment variable, so it is never in the repository.
- **Any other MCP client without OAuth:** point it at `https://mail.example.com/mcp` with the
  header `Authorization: Bearer <key>`, and give it the skill,
  [`plugins/gateweave-mail/skills/mail/SKILL.md`](plugins/gateweave-mail/skills/mail/SKILL.md),
  which is plain Markdown.
- **Code of your own:** [`@gateweave/mail`](packages/mail) is a TypeScript client with a method
  for each route, typed from the API's document, a check of a webhook's signature, and a command
  line, `gateweave-mail`, that waits for a sign-in code or sends a message from a script or a CI
  job. It isn't on npm yet: [its README](packages/mail#readme) says how to install a release from
  `pkg.gateweave.com`. Or call the REST API at `https://mail.example.com/api/v1` with the same
  pasted-key header; `/api/v1` stays key-only and `/api/v1/openapi.json` describes it.

## What it is planned to become

None of this exists yet; it is the direction, and it may change.

- Agents that act on mail as well as read and send it, such as filing or labelling it.
- Aliases that point at a mailbox.
- Transactional sending in Resend's shape, through Cloudflare Email Service.

How it is built, and what isn't yet, is in [docs/architecture.md](docs/architecture.md).

## Tech stack

[TanStack Start](https://tanstack.com/start) · React 19 · Tailwind CSS 4 ·
[Better Auth](https://better-auth.com) · [Drizzle ORM](https://orm.drizzle.team) ·
Cloudflare Workers, Durable Objects, D1 and R2 · TypeScript 7 · Vitest · Biome

## Getting started

Requirements: Node.js 26 (22+ works) and Bun 1.5.

```sh
bun install
bun run doctor      # checks your toolchain and setup, and explains how to fix anything missing
bun run dev:setup   # creates .dev.vars with a random secret, migrates the local database
bun run dev         # http://localhost:4750
```

Sign up with any email and password, then create a workspace. To enable "Sign in with GitHub" or
a provider such as Gateweave ID, uncomment and fill in its keys in `.dev.vars`.

## Scripts

| Command             | What it does                                             |
| ------------------- | -------------------------------------------------------- |
| `bun run dev`       | Run the app locally with Workers, D1 and Durable Objects |
| `bun run doctor`    | Check the local toolchain and setup                      |
| `bun run check`     | Lint and format check (Biome)                            |
| `bun run format`    | Apply formatting and safe lint fixes                     |
| `bun run typecheck` | Type-check the app                                       |
| `bun run test`      | Run the test suites                                      |
| `bun run test:e2e`  | Build, then run the browser tests (Playwright)           |
| `bun run build`     | Production build                                         |
| `bun run verify`    | Everything CI runs: check, typecheck, test and build     |

## Self-hosting

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/gateweavehq/mail)

The button copies Mail to your GitHub or GitLab account, creates the database, and deploys it to
your Cloudflare account; every push to your copy deploys again. The
[quickstart](docs/quickstart.md) goes from a fresh clone to a first address, step by step. From
the command line:

```sh
bun run wrangler login
bun run deploy    # builds, applies D1 migrations, deploys
```

You need a Cloudflare account with the Workers Paid plan: a password sign-in takes more CPU than
the Free plan gives a request, and Email Sending needs Paid as well. To receive mail it also needs a
domain of its own, or that domain's catch-all. [docs/self-hosting.md](docs/self-hosting.md)
covers both ways, your own domain, sign-in providers, email and updating.

Moving from Cloudflare Agentic Inbox? [Export and verify an encrypted source archive](docs/agentic-inbox-export.md).

## Project structure

```
apps/web               The Worker: UI, auth, the email() handler, D1 schema
plugins/gateweave-mail The Claude Code plugin: Mail's MCP server and the skill for agents
.claude-plugin/        The marketplace that offers the plugin
docs/                  Architecture and self-hosting
scripts/               Repository tooling
wrangler.jsonc         The Worker's Cloudflare configuration, at the root for the Deploy button
```

Read [docs/architecture.md](docs/architecture.md) for how it is built, and
[CHANGELOG.md](CHANGELOG.md) for what each release changed.

## Contributing

Contributions are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) and our
[Code of Conduct](CODE_OF_CONDUCT.md). If you work with an AI coding agent, point it at
[AGENTS.md](AGENTS.md). Report security issues privately, as described in
[SECURITY.md](SECURITY.md).

## License

Copyright © 2026 Yiğit Tanrıverdi.

Gateweave Mail is licensed under the [GNU Affero General Public License v3.0](LICENSE). You can
self-host, use and modify Mail freely. If you run a modified version as a network service, you must
make your changes available to its users under the same license.

Contributions are accepted under the [Contributor License Agreement](CLA.md).
