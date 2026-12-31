# Invariants

These are load-bearing. Breaking one breaks users' data or security, usually silently.

1. **Workspaces are private.** Every server function that reads or changes workspace data checks
   the caller's membership in D1 first (`currentMember` in `apps/web/src/server/access.ts`).
   Non-members get the same "not found" as a missing workspace.
2. **Server code never reaches the browser bundle.** In server functions, import server modules
   dynamically inside the handler, as `apps/web/src/lib/session.ts` does.
3. **One Better Auth instance is kept per isolate, built on first use and kept once its setup has
   finished** (`getAuth()`). workerd forbids I/O in global scope, and `test/startup-logs.test.ts`
   fails if a cold start logs an error. It also settles a promise only in the request that made
   it, so an instance kept earlier would fail every request after one cancelled during its setup.
4. **Admin rights are granted, never assumed.** What only owners and admins may do is decided
   with `isAdminRole` (`apps/web/src/lib/roles.ts`), which names the roles that may. Never compare
   a role with `member`: a role added later would be an admin without anyone granting it.
5. **A workspace keeps an owner**, in the database as well as in the endpoints: two triggers on
   `member` (`apps/web/migrations/0001_owner_triggers.sql`) refuse the change that would leave
   none.
6. **Migrations are append-only.** Generate them with Drizzle Kit and commit them. Never edit a
   migration that has been merged. Follow `.claude/skills/schema-change/SKILL.md`.
7. **Secrets stay local.** Never commit `.dev.vars` or print its contents.
8. **The `email()` handler has about 2 seconds of CPU**, measured on 2026-11-07, and
   `limits.cpu_ms` does not change that. It looks up and refuses, or stores: it reads the header
   block and streams the rest to R2. Parsing a message happens when someone opens it.
9. **Delivery is at least once.** A slow handler is cancelled after about 5 minutes and run
   again, and a sender retries after a temporary refusal. Handling the same mail twice must
   change nothing.
10. **On an internal failure, let the handler throw.** That tells the sender to try again (`421`).
    `message.setReject` is permanent (`555`): use it only for a real refusal, such as an address
    that does not exist, never for our own trouble.
11. **Mail is untrusted input.** Only `dmarc=pass` in Cloudflare's own `Authentication-Results`,
    among the headers it adds at the top, is proof of who sent a message, and only of the domain
    it checked (`header.from`), when that is the domain of the one address in the one `From`
    (`verifiedDomain`). For mail that came through Resend, only the DMARC result its API gives is
    (`resendVerifiedDomain`), never a header in that mail, which could copy Cloudflare's. Mail a
    mailbox here sends straight to another (`apps/web/src/server/mailbox/direct.ts`) is proved by
    the directory instead, with no DMARC result: its domain only while its sender is still an
    address of the sending mailbox on that proved domain, as each try checks again (`isOwnSender`),
    and only when DNS showed that domain's proof record as the message was decided (`heldToday`):
    a proof in the directory outlives its record, so on its own it says who held a domain once,
    not who holds it now. A forged message can arrive marked `dmarc=none`, bring an
    `Authentication-Results` of its own, or put an address in the name before the real one, so
    show the proved domain, never a mark alone. `message.from` is the envelope sender, not the
    person the reader will see, so show the `From` header. Show a message's HTML only as the page
    `messageHtml` serves, under its own policy (`framePolicy`: a sandbox without scripts or the
    app's origin, nothing from elsewhere but images the reader asked for), and only in a frame with
    the same sandbox; never in one of the app's pages. Serve the original only as a download.
12. **A mailbox's Durable Object has no public route.** Only `email()` and Resend's webhook, after
    looking the address up, another mailbox sending to an address here, after looking it up the
    same way (`findAddress`, in `direct.ts`), the queue's delivery events, after looking the sender up (see 17), and
    server code, after checking membership and that the mailbox is in the caller's
    workspace, reach it. So does a backup Worker, such as Gateweave Backup's, through the named
    `Backup` entrypoint (`apps/web/src/server/backup.ts`), which has no route: a service binding
    from a Worker in the same account is its access. It lists mailboxes from D1 and sends only
    reads, which the object checks and always rolls back (`apps/web/src/server/backup-read.ts`);
    a mailbox D1 no longer lists answers null and is never woken. Mail is read only through `openMailbox`
    (`apps/web/src/server/mailbox/read.ts`), which applies `canReadMailbox`: being in the workspace
    is not enough. Every R2 object is named by the mailbox's object, as pending, before it is
    written, so R2 never holds mail a mailbox doesn't know about. Every Durable Object's id, a
    mailbox's, a workspace's webhooks' or audience's, or a rate limit's, is made from
    `ownObjects(env.…)` (`apps/web/src/server/jurisdiction.ts`), never from the binding itself: a
    deployment may keep its objects in a jurisdiction (`DURABLE_OBJECT_JURISDICTION`), where the
    same name is another object, and nothing is derived from an object's id but its name.
13. **An agent credential is an agent's: it reads, and sends only as it was let.** A pasted
    key, a bearer token in Mail's key shape (`gwm_…`), is decided by that key alone
    (`currentCaller` in `apps/web/src/server/access.ts`), never by the cookies that come with it,
    even when the key is wrong. At `/mcp`, an OAuth access token signed for that exact resource
    with the `mail` scope is also decided alone: the gateway verifies its issuer, audience,
    signature and any DPoP binding, then checks its exact consent and agent membership in D1 on
    every call. It is the approved agent's credential, never the approving admin's session or
    rights. `/api/v1` stays key-only. Another bearer token, such as one a proxy adds, carries no
    key. Reading takes `currentCaller`, and so does the outbox, where
    the agent may only send, from a mailbox whose grant lets it (`mailbox_access.send`), within its
    policy (`agent_policy`), which says whether its mail goes on its own or is `held` until a
    person approves it: none of it waits (a new agent), all of it, or what goes to anyone the
    policy doesn't name. `outboxAnswer` alone decides that, mail that stays inside the agent's
    workspace never waits (`staysInWorkspace`), and a policy from before the choice, a row without
    `approval` or no row, reads exactly as it did (`readPolicy`): never give a missing value the
    new default. Only a person's session changes a policy, never an agent credential. Only
    people approve, reject, send again or discard. The agent may also make addresses for itself,
    in a mailbox it may send from, within `agent_address_policy`. The
    policy, the grant and the limits are checked in the statement that adds the row, every such
    address ends, and it may not take a name in `RESERVED_LOCAL_PARTS` or one in
    `removed_address`. It ends only addresses it made. Whatever else
    changes something takes `currentMember`, a person signed in. A paused agent's credential
    (`agent_pause`) does nothing: `findAgentByKey` says so for a pasted key and
    `oauthAgentStanding` for OAuth, and every way in with one goes through its check, so check a
    pause there, never route by route. What runs without a credential checks it
    too, and must go on doing so: the mailbox's alarm (`#holdPaused`, `heldWriters`) and the
    webhooks object (`#readers`, `pausedAmong`). Keep only a pasted key's hash, and never
    log a key or token. The MCP server (`apps/web/src/server/mcp/`) admits a working pasted key
    or such an OAuth token, never a session; the agent API under `/api/v1`
    (`apps/web/src/server/agent-api/`) admits only a working pasted key, never a session or an
    OAuth token. Both are made
    from one list of operations (`agent-api/operations.ts`), which call the same functions as the
    REST routes, with the credential their gateway verified, never around them: they add no
    access rules of their own, and must not widen theirs. Change an operation there, never one transport alone, and
    the skill for agents (`plugins/gateweave-mail/skills/mail/SKILL.md`) with it. Gateweave
    Agents keeps a copy of that skill in its own repository (`setups/mail` in
    [gateweavehq/agents](https://github.com/gateweavehq/agents)), which nothing here updates:
    whenever the skill changes, change that copy too, in a pull request there. The SDK's
    types in `packages/mail` are generated from them, through the OpenAPI document: after a
    change, update the document's snapshot (`bun run --cwd apps/web vitest run
    --project unit -u src/server/agent-api`), then run `bun run --cwd packages/mail generate`.
    What they hand an agent from a message is marked as the sender's words, beside the proved
    domain, and `get_verification_code` hands over only the code and the From's domain.
14. **A message that may have gone is never sent again by itself.** Email Service has no
    idempotency key, so a send that failed without a code, with its own failure, or that nothing
    finished, is `uncertain`, and only a person's "Send again" sends it again. Through Resend, the
    one exception, every try of a message carries its `outgoing.idempotency_key`, which Resend
    keeps for a day, so the alarm may try it again. Change that key only after Resend has refused
    it and no earlier try under it may have gone (`outgoing.maybe_sent`), and after such a try,
    never end it as `refused` or send it through another saving of the key
    (`outgoing.key_version`): Resend checks a key before the message, and knows an idempotency
    key only in its own account. Mail delivered straight to mailboxes here is the other: a
    mailbox keeps a message once, so the alarm may try it again too. Which way a message goes is
    decided at its first try and kept (`outgoing.direct`), so no later try hands a provider what a
    mailbox here already has, and one that may have gone through Resend never goes straight. A try
    records only its own outcome (`attempted_at`), so one the alarm gave up on changes nothing
    when it ends. A message some recipients have isn't discarded: deleting it records it as sent.
    A draft's id makes a second send of it the first. The copy and its `outgoing` row are
    written in one transaction before anything is called, each change of state is made only from
    the state it was found in, and the message's own id goes in its `References`, so its thread
    doesn't depend on the `Message-ID` the provider gives it.
15. **A workspace's provider key never leaves the server.** It is sealed with `SECRETS_KEY` and the
    workspace's id (`apps/web/src/server/secrets.ts`) before it is written (sealing it again under
    a new key keeps its `version`), opened only to send or to check it with Resend, and pages see
    only its last four characters. Never log it, return it
    or put it in an error. Putting one in takes an owner or admin with a recent sign-in.
16. **Resend's webhook admits only what the workspace's secret signed.** A delivery to
    `/api/inbound/resend/<channel>` carries no session: the channel finds the workspace, and the
    Svix signature, under the webhook's signing secret sealed in `resend_inbound`, within five
    minutes, proves Resend sent it (`apps/web/src/server/resend-inbound.ts`). An event about sent
    mail is data as in 17 (`apps/web/src/server/resend-events.ts`), and counts only when it was
    sent from a mailbox address of the channel's workspace, as the key's Resend account may send
    for others too. For received mail, the webhook's body names an email and nothing more is taken
    from it, and only while a domain of the workspace receives with Resend: who the mail is for,
    Resend's DMARC result
    and the raw mail come from Resend's API with the workspace's key. Mail is stored only for that
    workspace's addresses on proved domains set to receive with Resend, and only for the envelope's
    recipient, which Resend names in the email's `to`: never for an address that is only in its
    headers (`cc`, `received_for`), which the sender writes. Answer with a success only
    once it is stored, or when trying again can't help; otherwise answer 503, and Resend tries
    again for about a day.
17. **A delivery event is data, and only reaches the mailbox that sent the message.** Only the
    deployment's account can publish to its queue, but `queue()` still reads each event with zod
    (`apps/web/src/server/delivery-events.ts`), records it only in the mailbox of the sending
    address on a proved domain that is also the domain the event came from, and only for a message
    that mailbox sent under that provider's id. Remote text is cut short and shown as text. A
    record only moves forward (`DELIVERY_RANK`), so a repeated or late event can't undo a bounce.
    Log counts, never addresses. Resend's events, through its webhook (16), keep the same rules.
    The same events fill the sending workspace's suppression list
    (`apps/web/src/server/suppressions/`), only as `suppressionOf` reads them, and a bounce or a
    complaint only for a message that mailbox sent. An entry only gets stronger or longer until it
    ends or is removed, and an event from before a removal never brings it back. Every path that
    hands a mailbox's mail to a provider checks that list first: send, approve and Send again in
    the gateway, a try that waited in the object. It names people, so only owners and admins see
    it, or are told why an address is on it. Removing an entry clears a provider's own list only
    as far as that workspace may decide (`apps/web/src/server/suppressions/providers.ts`):
    Resend's with the workspace's own key, and Email Service's, which the deployment's account
    shares, only for that workspace's proved domains, and never an entry for the whole account,
    one added by hand or one marked read-only. Resend's word that it took an address off its own
    list, which every webhook of the account hears, counts only for the workspace whose mailbox
    sent the email that put it there, as Resend's API says with that workspace's key, and takes
    off only an entry Resend's events made, and not one said again since.
18. **A webhook tells of what happened, once, and only to whom the workspace's admins, or an agent
    for itself, chose.** A
    mailbox writes its event in the transaction that makes the change it tells of: storing a
    message, holding, sending or rejecting one, or a recipient's record moving on
    (`apps/web/src/server/mailbox/durable-object.ts`, `events.ts`, `deliveries.ts`). The
    workspace's `Webhooks` object queues each event once, whatever the mailbox hands over again
    (`apps/web/src/server/webhooks/durable-object.ts`). That object has no public route: only
    `POST /api/webhooks/<workspace>`, after checking where the request is from and that an owner
    or admin asks, the agent API, with an agent's credential and for that agent's own webhooks, the
    workspace's own mailboxes, and a backup Worker through the `Backup` entrypoint (12), which only
    reads, reach it. An agent's own webhook hears only of mailboxes the agent
    may read, as `canReadMailbox` decides when each event is queued and again when it is sent,
    never of what the agent did itself, names members by id only, as the agent API does, and goes
    when the credential that made it does: revoking the pasted key or taking back the exact OAuth
    consent removes it, and deleting the agent removes every one it made; admins may pause (which
    holds), test or delete it, never point it elsewhere. A body says who sent a message and what it
    is about, marked as words anyone may have written, never its text: that stays behind an agent's
    credential and its access. Secrets are shown once and never logged.
19. **Raw mail is read and written only through `RawMail`**
    (`apps/web/src/server/mailbox/sealed.ts`). A message's row says how its object is sealed
    (`message.seal`), and only `RawMail` opens it with `SECRETS_KEY` or `SECRETS_KEY_PREVIOUS`;
    never read or write an object in `RAW_MAIL` directly, though deleting one by name is fine.
    Sealed mail stays as it was written, so a change to the format is a new seal version beside
    `v1` and `v2`, never a change to one. The mailbox's alarm seals mail kept as it came, and
    seals again mail under `SECRETS_KEY_PREVIOUS` (`resealing.ts`): the copy is written and opened
    first, the row switches to it (object and seal) in one synchronous step, and only then, after a
    grace window (`stale_at`), is the original deleted. Keep that order.
20. **A workspace's `Audience` object has no public route, and a template's values are only ever
    text.** Only the gateway (`apps/web/src/server/audience/gateway.ts`), after the D1 membership
    check and with `isAdminRole` for any change, the agent API with an agent's key, to read, the
    workspace's deletion, and a backup Worker through the `Backup` entrypoint (12), which only
    reads, reach it. A template is rendered only by `renderTemplate`
    (`apps/web/src/lib/templates.ts`), which reads the body as formatted text first and puts the
    values in after, escaped, so a value can't make a link, formatting or HTML; never join a value
    into a body before `formatted` reads it, and never allow a variable in a link's words or
    address. `send_template` sends through `access.outbox` like `send_email`, never around it.
21. **A person's account is made only through Better Auth, where `SIGN_UP_ALLOW` is asked.** Its
    `user.create.before` hook (`apps/web/src/server/auth/config.ts`) is the one place every such
    path passes, and `mayMakeAccount` (`auth/sign-up.ts`) decides there: on a server with the
    setting, only an address a provider proved makes an account, one the list names or a pending
    invitation admits, and a typed one never does, so the sign-up form is refused for everyone.
    Only a setting that is not there is open: an empty one is a list of nobody. Never insert a
    person's `user` row around it, never compare an address by its ending, and keep every refusal
    the same words and code, whether or not the address has an account.
