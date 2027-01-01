# Self-hosting

Gateweave Mail runs on your own Cloudflare account as one Worker. It is early: today it has
accounts, workspaces, a directory of addresses, and mailboxes that keep the mail sent to them and
reply and write, formatted and with files, from people and agents. It uses:

- a D1 database for accounts, the list of workspaces, and their domains, mailboxes and addresses;
- an R2 bucket for mail as it arrived, one object per message;
- a Durable Object per mailbox, which holds the index of its messages;
- a Durable Object that counts rate limits, one per client address or recipient;
- a Durable Object per workspace for its webhooks, which holds their secrets and what they are
  still to deliver;
- a Durable Object per workspace for its audience, which holds its message templates;
- a queue, `gateweave-mail-events`, for Email Service's delivery events;
- optionally, Cloudflare Email Service, to send password resets, verification and invitations,
  and the mail people write from mailboxes.

You need a Cloudflare account with the **Workers Paid** plan. Sign-in takes more CPU than the Free
plan gives a request, and Email Sending is a Paid feature. Turn on R2 in the account before the
first deploy, by opening R2 in the dashboard once and following its steps: until then, the bucket
can't be created, and the deploy fails.

**Getting a domain's mail to the Worker.** Prove the domain under a workspace's Settings, then turn
on Email Routing for that same domain in the Cloudflare account that runs the Worker. Each domain
or subdomain is proved on its own: proving `example.com` gives no addresses on
`mail.example.com`. Then choose:

- **Send its catch-all to the Worker.** The Worker decides which addresses exist, and a new one
  works at once. A zone has one catch-all, and it also catches every subdomain with Email Routing
  on, so use this where nothing else needs it.
- **Add a routing rule per address.** Use this when something else holds the catch-all. A zone gets
  200 rules in all, and a new one can take over a minute to work, with mail going to the catch-all
  until it does.

A domain whose DNS isn't on that Cloudflare account can receive through
[Resend](https://resend.com) instead: see [Email](#email).

Mail is early, so think before doing this for a domain people rely on: what arrives is kept and
shown, and a message to an address that doesn't exist is refused. You can
deploy without Email Routing. Proof stays after the TXT record is removed, but whoever runs the
domain's DNS decides who holds it: if another workspace on the same server proves it later, it
moves to them, unless your record is still there too.

There are two ways to deploy: the button, which also sets up deploys on every push, or the
command line.

## Deploy with the button

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/gateweavehq/mail)

The button copies this repository to your GitHub or GitLab account and connects the copy to
Workers Builds, so every push to its main branch deploys. On the form:

- **Git account** is the first field, the account the copy goes to. If nothing is connected yet,
  connect GitHub or GitLab there.
- **Project name** names the Worker. It answers on `<project name>.<your subdomain>.workers.dev`.
- **D1 database**: choose **+ Create new** and give it a name. The form picks an existing database
  when one in your account has the name in `wrangler.jsonc` (`gateweave-mail`), so check it
  before you deploy.
- **R2 bucket** holds the mail. Make a new one in the same way, and check that the form hasn't
  picked an existing bucket named `gateweave-mail`.
- **Queue**: the form creates `gateweave-mail-events`, which brings Email Service's delivery
  events (see [Email](#email)). Let it make a new one.
- **BETTER_AUTH_SECRET** signs sessions. Use a long random string, for example from
  `openssl rand -base64 32`, and keep it secret. Changing it later signs everyone out, and Mail
  no longer knows the ids of mail sent before as its own, though their threads stay whole.
- Leave the build and deploy commands as they are. The deploy command applies the database
  migrations before the new code goes live.

When the build finishes, set `SECRETS_KEY`, which encrypts mail (see
[Where mail is kept](#where-mail-is-kept)). Then open the Worker's address, create an account and
then a workspace. Anyone who can reach the address can sign up and create workspaces of their own;
a workspace is only visible to its members.

**Preview builds.** The button turns them on: a push to any other branch builds a Preview with its
own URL. A Preview gets none of the Worker's bindings or secrets, so its address only says that it
is not set up, and it cannot reach your data. To make Previews work, create another D1 database and
apply the migrations to it, name it and the Durable Objects under `previews` in `wrangler.jsonc` as
[Cloudflare's guide](https://developers.cloudflare.com/workers/previews/resources/) shows, and give
them a secret of their own with `bun run wrangler preview base-config secret put BETTER_AUTH_SECRET`.
If you don't need them, untick **Enable Preview builds** on the form, or turn them off later under
Settings › Build › Branch control.

**Dependabot.** The copy brings this repository's `.github/dependabot.yml`, so Dependabot opens a
pull request on it within minutes, and weekly after that. You don't need them: a release brings
updates that were tested together, and what you merge can conflict with the next update. Delete the
file unless you want them, and close what it opened.

## Deploy from the command line

Requirements: [Node.js](https://nodejs.org) 26, the version in `.node-version` (22+ works) and
[Bun](https://bun.com/docs/installation) 1.5. The [quickstart](quickstart.md) takes these
steps one at a time, up to a first address.

```sh
git clone https://github.com/gateweavehq/mail.git
cd mail
bun install
bun run wrangler login
bun run deploy
```

`bun run wrangler` runs the Wrangler version Mail pins, from the repository root. The Worker, its
database and its bucket are named `gateweave-mail`, and its queue `gateweave-mail-events`. To use other
names, change `name`, `database_name`, `bucket_name` and the queue's name under `queues.consumers`
in `wrangler.jsonc` before the first deploy. A second deployment on the
same account needs all four: a queue's name is unique in the account, and two deployments on one queue
would take each other's delivery events.

The first deploy does three things:

1. It creates the D1 database, the R2 bucket, the queue and the Durable Object namespaces.
2. It generates `BETTER_AUTH_SECRET`, which is never shown.
3. It applies the migrations.

Every later `bun run deploy` builds, applies new migrations, and only then deploys.

Then set `SECRETS_KEY`, which encrypts mail (see [Where mail is kept](#where-mail-is-kept)), open
the Worker's address, create an account and then a workspace. Anyone who can reach the address can
sign up and create workspaces of their own. A workspace is only visible to its members.

## Where the database lives

Every read and write of an account or a session goes to one place, the D1 database's primary, and
D1 puts it close to whoever asked for the database unless told otherwise. That may be far from your
people. To choose, make the database yourself before the first deploy, with a location hint
(`wnam`, `enam`, `weur`, `eeur`, `apac` or `oc`):

```sh
bun run wrangler d1 create gateweave-mail --location apac
```

Then pick it instead of **+ Create new** on the button's form, or put its id in `wrangler.jsonc` as
`database_id`.

### Keeping data in one jurisdiction

Cloudflare can keep data inside the EU, the US or FedRAMP data centers. Each part of Mail is set
on its own, and all of it before the first deploy: a database's, a bucket's and a queue's
jurisdiction can't change once they exist, and a Durable Object in a jurisdiction is another
object than the one of the same name outside it.

- **The database**: `bun run wrangler d1 create gateweave-mail --jurisdiction eu`, then use it as
  above.
- **Mail as it arrived**: `bun run wrangler r2 bucket create gateweave-mail --jurisdiction eu`, and
  `"jurisdiction": "eu"` on the `RAW_MAIL` binding in `wrangler.jsonc`.
- **Delivery events**: `bun run wrangler queues create gateweave-mail-events --jurisdiction eu`.
  `bun run deploy` makes a missing queue there by itself when `wrangler.jsonc` sets the variable
  below under `vars`.
- **Mailboxes, webhooks, templates and rate limits**, which are Durable Objects: set
  `DURABLE_OBJECT_JURISDICTION` to `eu`. Set it before the first mailbox exists. On a deployment
  that already has mail, its mailboxes, webhooks and templates would seem empty, since the Worker
  then looks for them in the jurisdiction, and nothing moves them there yet. A value Cloudflare
  doesn't have is an error, not a place: nothing is kept anywhere else instead.

Leave the variable out of `.dev.vars`: the local runtime has no jurisdictions and refuses one.

If your people are far from the database, the Worker can run near it instead of near each of them,
so the queries a request makes one after another don't each cross an ocean: set
`"placement": { "region": "…" }` in `wrangler.jsonc` to a cloud region near the database.

## Where mail is kept

Each message goes into the R2 bucket as it arrived, one object per message, and each mailbox's
Durable Object holds the index of its messages. A mailbox holds up to 1 GiB, which
`MAILBOX_BYTES` changes; past that, a sender is told to try again later. Mail in the Trash still
counts, so to make room, messages are moved to the Trash and an owner or admin deletes them for
good; the Trash is also emptied of mail older than 30 days. Removing a mailbox, or deleting its workspace, removes its mail at
once. The database keeps a record of each removal, and a daily run removes the mail again an hour
or more later, for a removal that stopped part way, then forgets the record. Mail only touches its
own mailboxes' objects, so the bucket can hold other things too. Deleting an account leaves mail
alone, since it belongs to the workspace.

**Encryption.** With `SECRETS_KEY` set, each message is encrypted (AES-256-GCM) before it reaches
R2, under a key of its own that comes from `SECRETS_KEY`, so the bucket, or a copy of it, gives
nobody the mail itself; R2 still shows each object's name and size. Mail kept without it, or
before encryption, is read as it is until a key is set, and then each mailbox encrypts it in the
background, a few messages at a time, with no action from you. A mailbox starts when it next
gets mail, is read, or has its alarm, so one nobody uses keeps its old mail as it came until
then. The unencrypted original is deleted 15 minutes after its encrypted copy takes its place. Make 32 random bytes, keep them
somewhere safe, such as a password manager, and give them to the Worker:

```sh
openssl rand -base64 32
bun run wrangler secret put SECRETS_KEY
```

Wrangler never shows a secret again. **Mail encrypted under one `SECRETS_KEY` can't be read under
another**, so losing it loses that mail, and the workspaces' Resend keys (see [Email](#email))
and their webhooks' signing secrets with it. A key shorter than 32 bytes, or not base64, encrypts
nothing, and the Worker's log says so. Once mail is encrypted, update Mail forward only: a version
from before encryption can't read it, and one from before key changes can't read what a later
version encrypted. Webhook secrets kept before a key was set are encrypted as each workspace's
webhooks object next wakes, and a version from before that can't sign with them.

**Changing the key.** To replace `SECRETS_KEY`, as when it may have leaked, keep the old one as
`SECRETS_KEY_PREVIOUS` first, then set the new one:

```sh
bun run wrangler secret put SECRETS_KEY_PREVIOUS   # the key you have now
openssl rand -base64 32
bun run wrangler secret put SECRETS_KEY            # the new one
```

From then on, everything new is encrypted under the new key, and what is under the old one still
opens. Each day the Cron Trigger encrypts again under the new key what is under the old one, and
the Worker's log says how far it got:

- `secrets:` for the workspaces' Resend keys and the secrets of Resend's webhooks, as
  `{"resealed":3,"unopened":0,"left":0}`, up to 500 a run, which is usually all of them.
- `raw mail:` for mail in R2, as `{"asked":12,"messages":340,"unopened":0,"left":3}`. The run asks
  up to 200 mailboxes a day what they hold under the old key, which wakes each to encrypt it again
  in the background, a few messages at a time; `left` is how many mailboxes haven't said they are
  done. A mailbox that is read or gets mail starts on it too.
- `webhooks:` for the signing secrets of the workspaces' own webhooks, as
  `{"asked":40,"unopened":0,"left":0}`. The run asks up to 200 workspaces a day, each of which
  encrypts its secrets again as it answers; `left` is how many haven't said they are done.
  A workspace whose webhooks are used, or whose page is opened, does it then too.

Once all three say `"left":0`, nothing needs the old key, and it can go:

```sh
bun run wrangler secret delete SECRETS_KEY_PREVIOUS
```

Until then, **keep `SECRETS_KEY_PREVIOUS` set**: removing it loses what is still under the old
key, and so does changing the key a second time, as there is room for one previous key only. An
`unopened` count is a secret or a message that neither key opens, which removing the old key
doesn't change: a Resend secret is mended only by adding that workspace's key again, and a
webhook's by giving it a new secret on the Webhooks page; until then each try of its deliveries
fails with a note saying so, and after the last try, about 18 hours on, they fail for good. If `unopened` is
most of your mail, `SECRETS_KEY_PREVIOUS` is likely not the key you had: put the right one, and
every mailbox is asked again. Setting a new key
without `SECRETS_KEY_PREVIOUS` loses everything under the old one, as losing it does, and mail
that arrives before `SECRETS_KEY_PREVIOUS` is set can be searched by its headers only.

**Backups.** Mail's Worker also exports a `Backup` entrypoint, for a backup Worker that has a
service binding to it, such as Gateweave Backup's. It has no route, so nothing on the internet
reaches it, and you can ignore it unless you run such a Worker. It reads the mailboxes' and the
workspaces' webhooks' and audience Durable Objects, which nothing else outside the Worker can; D1 and the R2
bucket you back up the usual way. See Backups in [docs/architecture.md](architecture.md) for what
it copies and what it leaves.

R2 storage and Durable Object storage are billed past what the plan includes: see
[R2 pricing](https://developers.cloudflare.com/r2/pricing/) and
[Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/).
R2 has no point-in-time recovery, so restoring D1 doesn't bring back removed mail.

## Settings

Everything except `BETTER_AUTH_SECRET` is optional. Set them in the Cloudflare dashboard (Workers &
Pages › your Worker › Settings › Variables and Secrets), or from the repository root:

```sh
bun run wrangler secret put BETTER_AUTH_URL
```

Keep tokens, keys and email addresses as secrets. Plain variables stay through a deploy too,
because `wrangler.jsonc` sets `keep_vars`.

| Name                       | What it does                                                                                                                                                            |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BETTER_AUTH_SECRET`       | Signs sessions and the ids of the mail Mail sends. Required.                                                                                                            |
| `BETTER_AUTH_URL`          | The address people use, such as `https://mail.example.com`. Inferred from each request when unset, but MCP OAuth sign-in is off until it is pinned.                     |
| `GITHUB_CLIENT_ID`         | Turns on "Sign in with GitHub", with `GITHUB_CLIENT_SECRET`.                                                                                                            |
| `GITHUB_CLIENT_SECRET`     | The client secret of the same GitHub OAuth app.                                                                                                                         |
| `OIDC_ISSUER`              | Turns on an OpenID Connect provider, with the two below. See [below](#sign-in-through-an-openid-connect-provider).                                                      |
| `OIDC_CLIENT_ID`           | This deployment's client ID at the provider.                                                                                                                            |
| `OIDC_CLIENT_SECRET`       | Its client secret there.                                                                                                                                                |
| `OIDC_PROVIDER_NAME`       | What the sign-in button calls it. Unset: "single sign-on".                                                                                                              |
| `SIGN_UP_ALLOW`            | Closes sign-up to all but these addresses and `@domain`s. Unset: anyone may sign up. See [below](#closing-sign-up).                                                     |
| `SIGN_UP_REQUEST_URL`      | An `https` address where people can ask for an account, linked from the sign-in page while sign-up is closed.                                                           |
| `EMAIL_FROM`               | Turns on email (invitations, password reset), such as `Gateweave Mail <mail@example.com>`.                                                                              |
| `MAILBOX_BYTES`            | How many bytes one mailbox may hold, as a whole number; `0` takes no mail. Unset: 1 GiB.                                                                                |
| `SEND_PER_DAY`             | How many messages one workspace may send from its mailboxes a day, as a whole number; `0` sends none. Unset: 200.                                                       |
| `DIRECT_DELIVERY`          | `off` sends mail to this deployment's own addresses through Email Service or Resend too. Unset: straight there.                                                         |
| `SECRETS_KEY`              | Encrypts mail in R2, workspaces' keys and webhook secrets: 32 random bytes, base64. See [Where mail is kept](#where-mail-is-kept).                                      |
| `SECRETS_KEY_PREVIOUS`     | The previous `SECRETS_KEY`, which only opens what it encrypted. See [Where mail is kept](#where-mail-is-kept).                                                          |
| `EMAIL_SENDING_ACCOUNT_ID` | Your account ID, with the token below, so that removing a suppression also clears Email Service's own list.                                                             |
| `EMAIL_SENDING_API_TOKEN`  | An API token for that account with Email Sending: Edit. See [Email](#email), under Suppressions.                                                                        |
| `LEGAL_NOTICE_URL`         | The address of your legal notice. See [below](#your-legal-pages).                                                                                                       |
| `PRIVACY_POLICY_URL`       | The address of your privacy policy.                                                                                                                                     |
| `TERMS_URL`                | The address of your terms.                                                                                                                                              |
| `SEARCH_NOINDEX`           | Set on a deployment searchers should not find, as staging: every answer says `noindex`. Unset, the start page and signing in stay findable and the rest says `noindex`. |

One more, `DURABLE_OBJECT_JURISDICTION`, keeps mailboxes, webhooks, templates and rate limits in a
jurisdiction such as `eu`. It belongs in `wrangler.jsonc` before the first deploy: see
[Keeping data in one jurisdiction](#keeping-data-in-one-jurisdiction).

### Your own domain

In the dashboard, open the Worker and add a custom domain under Settings › Domains & Routes. Or
add `"routes": [{ "pattern": "mail.example.com", "custom_domain": true }]` to `wrangler.jsonc`.
Then set `BETTER_AUTH_URL` to that address, and use it in the OAuth apps' URLs. MCP OAuth sign-in
needs it pinned so its tokens are bound to one canonical `/mcp` address. Sign-in needs HTTPS:
session cookies are marked `Secure`, so a browser won't keep them over plain HTTP. Turn on
[Always Use HTTPS](https://developers.cloudflare.com/ssl/edge-certificates/additional-options/always-use-https/)
for the domain so that nobody lands on the plain address.

Mail's pages refuse scripts they did not name, so a zone setting that adds scripts to a page does
nothing here or gets in the way. [Web Analytics' automatic setup and Rocket Loader](https://developers.cloudflare.com/fundamentals/reference/policies-compliances/content-security-policies/)
are two of them: leave those off for this hostname.

### Your legal pages

Mail comes with no legal notice, privacy policy or terms, and never links to Gateweave's: whoever
runs a copy decides what applies to it. Set any of the three addresses above, and it is linked from
the sign-in pages and the workspace menu. With `TERMS_URL` set, the sign-in page also says that
continuing means agreeing to them.

### Email

Mail sends email through [Cloudflare Email Service](https://developers.cloudflare.com/email-service/).
Onboard the sender's domain once with `bun run wrangler email sending enable example.com`, then set
`EMAIL_FROM` to an address on it. Without email, Mail works, but invitations have to be accepted
from a link that an admin copies, and nobody can reset a forgotten password for themselves.

Mailboxes send through the same binding, from their own addresses, whether `EMAIL_FROM` is set or
not. Onboard each domain whose addresses should send the same way. Until it is, a message from it
is refused, and its copy in the thread says why. A workspace sends up to 200 messages a day, which
`SEND_PER_DAY` changes; Email Service has limits of its own for the account, and won't send to an
address that bounced or complained before. An agent also has a day's count of its own, which an
owner or admin sets on the Agents page, and mail it writes that waits for approval counts against
the workspace's day only once it is approved.

How an agent starts depends on how it was connected. One made on the Agents page, which signs in
with a key, sends on its own, up to 20 messages a day. One connected through the browser (MCP
sign-in) waits for approval by default: the page that connects it has "Require approval" ticked,
and the person connecting it can untick it there. Either way, on its page an owner or admin can
have its mail wait for a person instead: all of it, or what goes to anyone a list doesn't name.
Mail whose every recipient is an address of the agent's own workspace never waits. After upgrading,
an agent set to send on its own (`never`) is refused if any To or Cc is outside the workspace,
its allowed list and the senders of mail still in mailboxes it can read. A reply can follow the
Reply-To of proved mail, and goes to all the recipients of sent mail that a person wrote, or
approved for that agent. A pending check of an older sender or a failed DNS lookup for a
workspace recipient returns a temporary 503. Retry the same draft. After three failed reads of
an original, that message can no longer establish a sender. Target refusals appear in the
agent's activity and use none of its daily budget.

In Settings > Agents, add a specific address or `@domain` to its allowed list. Enter exact
hosts such as `hooks.example.com` in the separate webhook host list. Mail adds the hosts of
existing agent webhooks when that agent's settings are opened or a webhook is first checked.
Each list holds up to 100 entries. A webhook whose host is taken off the list stays, and what it
has yet to deliver fails, saying so. The same holds once the key that made it has expired.

An owner or admin can select **Allow any recipient and
webhook host** to turn off both target checks for that agent. A sender can still ask an agent to
reply with sensitive data even while the checks are on.

Agents made before a server had this choice
keep what they had, mail inside the workspace waiting included, until someone saves their sending
settings: one whose list was empty still has everything wait.

#### AI disclosure in outgoing mail

Mail sent with an agent's key, including replies and messages made from templates, starts with
“This message was written by an AI agent (agent name).” in the text and at the start of the HTML
when present. Mail also adds the machine-readable header
`X-AI-Disclosure: mode=machine-generated` for mail sent on its own, or
`X-AI-Disclosure: mode=ai-originated` for mail held for a person's approval. Approval and
sending again keep the original marks.

So that nothing an agent writes can hide or cover that line, agent HTML loses its `<style>`
elements and the styling of `<html>` and `<body>`, and its inline styles keep only ordinary
formatting: colours, a short list of common fonts, borders, spacing and table widths.

These marks support the transparency requirements of the EU AI Act, Article 50. With no email
standard for this disclosure, Mail takes the mode values from the AI Content Disclosure Header
Internet-Draft. [EU AI Act](https://eur-lex.europa.eu/eli/reg/2024/1689/oj) ·
[draft-abaris-aicdh](https://datatracker.ietf.org/doc/draft-abaris-aicdh/)

The marks are always on for agent-sent mail. Attachments are not marked.

#### Direct delivery

A message whose every recipient is an address on this deployment, in any workspace, doesn't leave
it: it goes straight to their mailboxes, with no send and no spam score, and its copy shows each as
delivered at once. Its sender's domain counts as proved there. That needs DNS to agree today:
every domain involved keeps its `_gateweave-mail` TXT record (the Domains page shows it under
"Its TXT record"), and each recipient's MX points where its mail reaches Mail. Without them, the
message goes through the provider, as mail to anyone else does.
A message that also goes elsewhere goes through Email Service or Resend to everyone, as the headers
and the envelope are one list there. It still counts against the workspace's day, and an agent's
still waits for approval as its policy says. Set `DIRECT_DELIVERY` to `off` to send it all through
the provider, as when you test the real path.

**Delivery events.** Email Service says what each recipient's mail server did with a message:
delivered, delayed, bounced, failed, not sent, or marked as spam. Mail shows it under the message
in its thread. The events reach the Worker through the `gateweave-mail-events` queue, which needs
a subscription for each domain that sends through Email Service, with the domain's zone id from
its Overview page in the dashboard:

```sh
bun run wrangler queues subscription create gateweave-mail-events --source email.sending \
  --events message.delivered,message.deferred,message.bounced,message.failed,message.rejected,message.complained \
  --zone-id <zone id> --domain example.com --name mail-events-example-com
```

Give each domain's subscription a name of its own. A subscription takes a few minutes to start.
Settings › Domains says when events last came for each domain that sends this way, so a missing
one shows. Events for mail that other apps send from the same domain reach the queue too, and Mail
drops them. Queue operations past what the plan includes are billed: see
[Queues pricing](https://developers.cloudflare.com/queues/platform/pricing/).

**Suppressions.** When mail to an address bounces for good, or its person marks it as spam, the
events also put the address on the workspace's suppression list, and its mailboxes stop sending
to it: a send to it is refused, naming it. A complaint stays until someone removes it; a bounce,
or a send Email Service refused for its own list, ends after a week, except a bounce for a
mailbox or domain that doesn't exist. Owners and admins see the list in Settings › Suppressions
and can remove an address there. Email Service keeps a list of its own for the account, which
can still refuse the address: see it in the dashboard under **Compute** > **Email Service** >
**Email Sending** > **Suppressions**. With `EMAIL_SENDING_ACCOUNT_ID` and `EMAIL_SENDING_API_TOKEN`
set, removing an address in Mail also deletes what Email Service listed after a bounce or a
complaint for that workspace's own domains, and the page says what stays there: an entry for the
whole account, one added by hand, and one marked read-only, which only you can change. Every
workspace's domains share that list, so Mail never touches another domain's entries. Make the
token under **My Profile** > **API Tokens**, as a custom token with the account permission
**Email Sending: Edit** for this account only. Leave both unset to keep that list yours alone: the
page then tells admins that it may still have the address. Without the subscription, Mail's list
stays empty and only Email Service's applies.

A domain whose DNS isn't on the Cloudflare account that runs Mail can't be onboarded there, so it
can send through [Resend](https://resend.com) instead, with each workspace's own key, which
`SECRETS_KEY` encrypts (see [Where mail is kept](#where-mail-is-kept)): none can be added without
it. Then, in the workspace, an owner or admin verifies the domain at Resend, adds a Resend key under
Settings › Domains, and sets the domain to send with Resend. With a key that has full access,
Mail makes a webhook in that Resend account, which tells it what became of each message and keeps
the workspace's suppression list (see below for the address it needs). Removing an address in
Mail then takes it off that Resend account's own list too, which holds for all its domains, and
removing it in Resend's dashboard takes it off Mail's when the workspace's mail put it there,
unless Resend said it again since. A key
that may only send still sends, but Mail then learns nothing of bounces or complaints, and can't
take an address off Resend's list: the page says to do that in Resend.
Change `SECRETS_KEY` only as [Where mail is kept](#where-mail-is-kept) says, keeping the old one as
`SECRETS_KEY_PREVIOUS`: the keys sealed with it can't be opened with another, and would have to be
added again. Resend's own limits and quotas apply to that account.

Such a domain can receive through Resend too. In Resend, turn on receiving for the domain and add
the MX record it shows; as a domain's mail goes to one place, use a subdomain when the domain
already gets mail elsewhere. The workspace's key then needs full access, since a sending-only key
can't read received mail. Set the domain to receive with Resend under Settings › Domains: Mail
makes the webhook in that Resend account, pointing at `/api/inbound/resend/…` on the server's
address (`BETTER_AUTH_URL`), which has to be reachable from the internet. Once no domain sends or
receives with Resend, the webhook stays two weeks for what Resend still tells of mail sent before,
then the daily Cron Trigger removes it. Resend turns off a webhook whose deliveries keep failing, as
while the server is down for long; "Check the webhook" on the same page turns it back on. A key put
in later, as one from another Resend account, gets the webhook made in its account.
Resend takes mail for every address on the domain, so mail to an address that doesn't exist in
Mail is left out rather than refused, and stays in Resend.

#### A forgotten password on a server without email

Without email nobody can reset a forgotten password for themselves. As you hold the database, you
can do it for them, from the repository root. Find their `id` in this list. Don't paste an address someone sent you into a command, as it could run as part of it:

```sh
bun run wrangler d1 execute DB --remote --command "SELECT id, email FROM user ORDER BY email"
```

Then make a link for that `id`. It works once, for an hour, and using it signs them out everywhere.
Whoever opens it can choose the password, so send it only to them. The database keeps only the
link's SHA-256, so the token itself is never stored:

```sh
PERSON=the-id-from-that-list
TOKEN=$(openssl rand -hex 32)
HASH=$(printf %s "reset-password:$TOKEN" | openssl dgst -sha256 -binary | openssl base64 -A | tr '+/' '-_' | tr -d '=')
ROW_ID=$(openssl rand -hex 16)
bun run wrangler d1 execute DB --remote --command \
  "INSERT INTO verification (id, identifier, value, expires_at) VALUES ('$ROW_ID', '$HASH', '$PERSON', (unixepoch() + 3600) * 1000)"
echo "https://your-server/reset-password#$TOKEN"
```

### Sign in through an OpenID Connect provider

Any OpenID Connect provider can sign people in: Gateweave ID, Pocket ID, authentik, Keycloak, Okta
and others. It adds a button to the sign-in page, and passwords keep working.

1. Register Mail with the provider as a confidential client that uses the authorization code
   flow and `client_secret_basic`, with the scopes `openid`, `profile` and `email`:
   - Redirect URI: `https://mail.example.com/api/auth/callback/oidc` (your address)
   - Back-channel logout URI, if the provider has them:
     `https://mail.example.com/api/auth/backchannel-logout/oidc`
2. Set `OIDC_ISSUER` to the provider's issuer, the address its
   `/.well-known/openid-configuration` is under, then `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET`.
   `OIDC_PROVIDER_NAME` names the button, as in "Continue with Acme".

Someone new gets an account, named as the provider names them, and can change that name in Mail
without the provider changing it back. Someone whose address already has one links to it only when
the provider says the address is verified and they have verified it in Mail too, so anyone who could
sign up at the provider with that address cannot take over the account. Without
[email](#email) nobody can verify an address in Mail, so existing accounts stay with their
passwords. An account here keeps one account at the provider: another one with the same address is
refused, and the person signs in the way they did before or asks whoever runs the server.

If the provider is down, its button says so, and everything else keeps working. People already
signed in stay signed in, because Mail asks the provider nothing except when someone uses that
button or the provider signs someone out. With the back-channel logout URI registered, signing out
at the provider ends the Mail sessions it started. Signing out of Mail leaves the provider's
session alone.

A member's picture shows when it comes from the provider's own host or from GitHub. From anywhere
else, the page's policy stops it and their initials show instead.

If Mail and the provider are both Workers, give each a
[Custom Domain](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/#worker-to-worker-communication).
A Worker cannot reach another on its own zone through a route, and two on `workers.dev` cannot reach
each other at all: Cloudflare answers with error 1042, and the button says it could not reach the
provider. If they have to stay on `workers.dev`, add `global_fetch_strictly_public` to
`compatibility_flags` in each one's `wrangler.jsonc`.

### Closing sign-up

Anyone who reaches a new server can make an account on it. To close it, set `SIGN_UP_ALLOW` to the
people who may: whole addresses (`ada@example.com`) and domains with an `@` in front
(`@example.com`), separated by commas or spaces, in any case. A domain covers addresses at exactly
that domain, not at its subdomains.

```sh
bun run wrangler secret put SIGN_UP_ALLOW
```

With it set, new people come in through GitHub or your
[OpenID Connect provider](#sign-in-through-an-openid-connect-provider) only, so set one of them up
first. The sign-up form makes no account for anyone: a typed address proves nothing, so whoever
knew or guessed a listed or invited address, or made one up at a listed domain, would get in ahead
of its owner. A new account is made only for an address that comes verified from GitHub or the
provider, and is:

- **on the list**, or
- **invited to a workspace**, by an invitation that is pending and has not expired. The invited
  person continues with the provider under the invited address, and then accepts.

**Everyone with an account can let others in.** Anyone who has an account can create a workspace
and invite any address to it, and that invitation admits its address. This is a knowing choice,
the same as Gateweave Track's: closing sign-up keeps strangers out, not the guests of the people
you let in. There is no setting for less yet, so if you want less, keep the list short.

People who already have an account are not affected, whatever the list says, and taking an entry
off the list removes nobody. Everyone who is refused is told the same thing, that the server takes
new accounts by invitation, in words at least: the address a provider's sign-in comes back to
carries another `error` code when the address already has an account under another way of signing
in. The sign-in page says so too, never offers to create an account, and
tells someone who was invited to continue with the provider. Set `SIGN_UP_REQUEST_URL` to an
`https` address, such as a form or a waitlist, and the page links to it as "Ask for access".

Only a setting that is not there leaves sign-up open. One that is there with nothing usable in it,
the empty text included, closes sign-up to everyone but invited addresses, and the Worker's log
says so once for each isolate: to open sign-up again, delete the setting rather than emptying it.
An entry that is neither an address nor an `@domain` lets nobody in, and the log says how many
such entries there are, not which.

Make your own account before you set the list, or put your address on it and sign in through
GitHub or the provider. The list holds addresses of people who may have no account, so it is
personal data in your Worker's settings: take an entry out when someone asks to be forgotten.

## When someone deletes their account

People delete their own account on `/settings/account`, with no setting to turn on. The account,
its sessions and sign-ins, its memberships, the invitations it sent and the invitations addressed
to it are deleted from D1 at once. An account that is the only owner of a workspace is refused
until someone else owns it or it is deleted. Workspaces they belonged to stay with the people still
in them. Cloudflare keeps point-in-time recovery for D1 (30 days on Workers Paid, 7 on Free), and
restoring D1 to a time before a deletion brings the person back.

## Gateweave Cloud

Gateweave's own deployment is `https://mail.gateweave.com`. It takes new accounts by invitation,
and its sign-in page links to the [waitlist](https://gateweave.com/waitlist) as "Ask for access".
It is the `cloud` environment in
`wrangler.jsonc`. It is a Worker of its own name, `gateweave-mail-cloud`, with resources of its
own, so that everything it keeps stays in the EU: the database `gateweave-mail-eu` and the bucket
`gateweave-mail-eu` were made with the `eu` jurisdiction, the queue `gateweave-mail-events-eu` is
made there by the first release, and its Durable Objects go there by
`DURABLE_OBJECT_JURISDICTION`. A throwaway Worker on Cloudflare showed, on 2026-11-16, that an
object reached through `jurisdiction("eu")` knows its name (`ctx.id.name`) as one outside does,
reached from the Worker, from another object and in its alarm, which the mailboxes and webhooks
rely on. The Worker's requests are placed near `aws:eu-central-1` (Frankfurt), close to the
database. That is where Cloudflare is asked to run them, to save trips to the database, not a
promise about where anything is processed: only the jurisdictions above are that. Staging
(`https://mail-staging.gateweave.com`) is the `staging` environment: every green build of `main`
goes there, and its Durable Objects are still outside any jurisdiction.

Publishing a GitHub release deploys that tag to production (`.github/workflows/deploy.yml`), in
this order, and stops at the first step that fails:

1. **The Worker must have its secrets.** The job lists `gateweave-mail-cloud`'s by name, never by
   value, and stops
   unless all of `SIGN_UP_ALLOW`, `BETTER_AUTH_SECRET`, `SECRETS_KEY`, `BETTER_AUTH_URL`,
   `OIDC_ISSUER`, `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET` are there
   (`apps/web/scripts/cloud-secrets.json`). A Worker that does not exist yet has none. Without
   this, a first deploy would answer with a generated `BETTER_AUTH_SECRET` and nothing else:
   sign-up open to anyone, no sign-in provider, mail kept unsealed.
2. **The queue**, made with the `eu` jurisdiction if it is missing.
3. **The migrations**, applied to the `cloud` database.
4. **The Worker**, built and deployed with `CLOUDFLARE_ENV=cloud`.
5. **The smoke tests** ask the live deployment what a stranger would
   (`MAIL_SMOKE_URL=https://mail.example.com bun run test:smoke`): the sign-in page with its provider
   (`MAIL_SMOKE_SSO=1`), no offer of an account and the sign-up form refused as closed
   (`MAIL_SMOKE_CLOSED=1`), and `/mcp` and `/api/v1` turning away whoever has no key. They wait up
   to three minutes for a new domain to answer as itself, sign in to nothing and change nothing,
   so you can run them against your own deployment too. Set `MAIL_SMOKE_CLOSED=1` if yours has
   `SIGN_UP_ALLOW`, since without it the checks want sign-up to be open, and `MAIL_SMOKE_SSO=1`
   if it has a provider.

None of this changes what the top level is, which the Deploy button and `bun run deploy` use, or
staging. Production's Worker has a name of its own so that the top level can't reach it: a plain
`bun run deploy` in Gateweave's account, without `CLOUDFLARE_ENV=cloud`, or the Deploy button
there, makes a second, separate Worker named `gateweave-mail` with a new, empty database, bucket
and queue of its own, outside the EU. That leaves production alone, but it is still not wanted
there: only the release job deploys in that account, and such a stray Worker is to be deleted.

**The first release** therefore goes: secrets first, then the release, then a look by hand.

1. Put the secrets, each with `bun run wrangler secret put <NAME> --env cloud`. The first one makes
   the Worker `gateweave-mail-cloud`, empty and without a route, when Wrangler asks. Check with
   `bun run --cwd apps/web deploy:guard:cloud`, which is what the release runs first. The seven above are required.
   `OIDC_PROVIDER_NAME`, `EMAIL_FROM`, `SIGN_UP_REQUEST_URL` and the legal pages' addresses belong
   with them. `SIGN_UP_ALLOW` holds the addresses that may make an account, the first owner's
   among them.
2. Publish the release. The job does the five steps above.
3. By hand: sign in through the provider as a listed address, try to sign up as a stranger and see
   it refused, subscribe the queue to the sending domain's delivery events (see [Email](#email),
   with `gateweave-mail-events-eu` as the queue), and see that the daily run and the first event
   arrive.

## Updating

**Command line:**

```sh
git pull
bun install
bun run deploy
```

The deploy applies new D1 migrations before the new code goes live.

**From a release that used pnpm:** releases up to 0.8.1 were installed with pnpm, and later ones are
installed with Bun. On the command line, install [Bun](https://bun.com/docs/installation) 1.5 first
and keep Node.js. The first `bun install` replaces what pnpm put in `node_modules`. If Workers
Builds deploys your copy, open the Worker's Settings › Build before you push the update, and set the
build command to `npm run build` and the deploy command to `npm run deploy`. Both work before and
after the update. A build command that starts with `pnpm` stops with `Unsupported package manager
specification (bun@1.5.0)`, and nothing is deployed. Workers Builds takes the Bun version from
`package.json`.

**Button:** your copy does not follow this repository on its own, and shares no history with it,
so `git pull` refuses. This takes the latest release into your copy instead, as one commit on top
of it. A copy can skip releases, however old it is:

```sh
git remote add upstream https://github.com/gateweavehq/mail.git   # once
git fetch upstream
git show upstream/main:scripts/update-copy.mjs | node --input-type=module
git push
```

The script pushes nothing, and `git reset --hard HEAD~1` undoes it until you do. The push is what
deploys: Workers Builds builds it and applies the D1 migrations.

Since delivery events came in, Mail also deploys a queue. If the build of an update stops, saying
its API token can't reach Queues, add the permission Account › Queues › Edit to that token (the
Worker's Settings › Build shows which one it is, under My Profile › API Tokens), then retry the
build. The deploy stops before it changes anything.

If GitHub refuses the push with `push declined due to email privacy restrictions`, the commit
carries the address your GitHub settings keep private. Use the `noreply` address those settings
show you, and make the commit again:

```sh
git config user.email "<your noreply address>"
git commit --amend --reset-author --no-edit
git push
```

What your copy changed stays: the Worker's and database's names in `wrangler.jsonc`, the name in
`package.json`, and having no workflows. If something else you changed conflicts with the release,
the script names the files for you to fix before committing. To take a release other than the
latest, end the third line with `node --input-type=module - --to v1.2.3`.

Mail is in early development. Read [CHANGELOG.md](../CHANGELOG.md) before updating, as some
releases change how things work.
