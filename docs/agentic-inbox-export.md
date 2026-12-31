# Agentic Inbox source export

Use the standalone Node 24 exporter to make an encrypted source archive from a Cloudflare Agentic Inbox that you are signed into. The source stays live during the export. You can verify the archive offline before preparing the destination and switching mail delivery.

The source contract was checked against public `cloudflare/agentic-inbox` commit `48039bb6785af34e592c2966f87cde2b255c4c80`: `workers/index.ts`, `workers/app.ts`, `workers/db/schema.ts`, `workers/durableObject/index.ts`, `workers/durableObject/migrations.ts`, `workers/lib/mailbox.ts`, and `workers/lib/email-helpers.ts` have the verified upstream blobs. Fork compatibility is checked at preflight by matching the live mailbox manifest and validating folder-filtered pages and message shapes. Unchecked forks may have different routes or data shapes; the tool fails closed.

## Guided export

In a copy of this repository, with Node 24, run one command and answer its questions:

```sh
node scripts/agentic-inbox/cli.mjs export
```

It needs no DevTools port. It asks for:

1. The address of your old inbox.
2. Your sign-in token. Agentic Inbox sits behind Cloudflare Access. Sign in with your usual
   browser, open the developer tools (F12), then **Application** (Firefox: **Storage**), then
   **Cookies**, and copy the value of `CF_Authorization`. With `cloudflared` installed,
   `cloudflared access login <address>` and then `cloudflared access token -app=<address>` print
   the same kind of token. The paste is not shown. The token is kept in memory only and is sent only
   to the address you gave.
3. A yes, after it lists the mailboxes it found. It exports all of them.
4. A public key file, or Enter to make a new key pair.
5. The name of the export file, or Enter for `agentic-inbox-export.enc.json`.

It writes the encrypted export file and, if it made the keys, the private key beside it as
`<export file>.private-key.pem`. That key is not protected by a password. Whoever has both files can
read the mail, so store them apart, and delete them when you no longer need the archive. Then use
[Import from Settings](#import-from-settings). An existing file is never overwritten.

`SIGN_IN_FAILED` means that the token was refused or has run out: sign in again and copy it again.
Never put the token in the command itself. The options `--origin`, `--manifest`, `--public-key` and
`--output` answer a question in advance.

The guided export is tested against a made-up server, not yet against a live Cloudflare Access.
If your old inbox refuses it, use the export through a browser below.

## Export through a browser

Prepare a reviewed JSON manifest containing the mailbox IDs and source addresses you expect:

```json
{ "mailboxes": [{ "id": "synthetic-mailbox-id", "email": "person@example.test" }] }
```

Use only an existing, operator-owned, isolated Chrome session signed into that source. Start its local DevTools endpoint yourself. The tool only connects to an explicit loopback endpoint and never opens a browser, reads stored credentials, or handles a login. Do not point it at your usual browser profile. Use a 3072-bit or stronger RSA public key whose private half is held offline. These examples use synthetic paths and addresses:

```sh
node scripts/agentic-inbox/cli.mjs preflight --origin https://mail.example.test --manifest ./reviewed-mailboxes.json --cdp http://127.0.0.1:9222
node scripts/agentic-inbox/cli.mjs export --origin https://mail.example.test --manifest ./reviewed-mailboxes.json --cdp http://127.0.0.1:9222 --public-key ./archive-public.pem --output ./source-archive.enc.json
node scripts/agentic-inbox/cli.mjs verify --input ./source-archive.enc.json --private-key ./offline-private.pem
```

Preflight reports how many mailboxes, folders, and eligible messages it found. Export skips the `draft` folder and folders named Drafts, checks every folder-filtered page and attachment, and creates a new encrypted file. Verify decrypts in memory and reports aggregate counts and declared-size discrepancies. Keep the archive and private key under your own access controls.

Each source response has a 25 MiB limit and the archive has a 256 MiB limit. A larger source needs a separate export plan. Keep the original service active until you have verified the destination and its mail delivery.

## Import from Settings

An owner or admin can import the archive in the browser instead of with the commands below. In
Mail, open **Settings**, then **Import mail**, and choose the archive and its private key in PKCS #8
PEM form (convert an older `BEGIN RSA PRIVATE KEY` file with
`openssl pkcs8 -topk8 -nocrypt -in old.pem -out new.pem`). The page decrypts the archive with Web
Crypto and sends neither the archive nor the key anywhere. For each archived address it picks the
mailbox the server accepts: the one holding that exact address, or else the only mailbox named
like its local part. It shows each mailbox's messages, folders, files and size against the limits
below before anything is written. Importing posts the same history bodies as `apply-import`,
byte for byte, then reads each one back. Running it again after a fault skips the mailboxes that
already hold exactly that history. A mailbox that holds a different history is replaced only when
its box is ticked. The prerequisites are the same as for the commands: a proved domain and the
destination mailboxes, made through the normal Mail UI.

## Plan and apply an archive import

The destination import is a separate operator action. First create the destination workspace, prove its domain, and prepare its mailboxes through the normal Mail UI. Grant the people who need access to those mailboxes through the normal team membership and mailbox access controls. This importer does not create addresses or change access.

Prepare a reviewed target manifest with exactly one entry for each archived source address. Use the destination workspace's exact slug and ID, and distinct existing destination mailbox IDs. `expectedSha256` is `null` when the target has no history; for an existing history use its current 64-character SHA-256. An existing active human address must match the source address in the chosen mailbox. If there is no such address, the chosen mailbox must be the only mailbox whose name exactly equals the source address's local part, and the workspace must already have proved that domain. The tool does not choose or create aliases.

```json
{
	"slug": "synthetic-team",
	"workspaceId": "synthetic-workspace-id",
	"entries": [
		{
			"sourceAddress": "person@example.test",
			"mailboxId": "synthetic-destination-id",
			"expectedSha256": null
		}
	]
}
```

Use a separate isolated Chrome session with exactly one tab at the target HTTPS origin, already signed in as a workspace owner or admin. Supply its explicit loopback DevTools endpoint. The commands do not sign in or extract cookies or tokens. Keep the encrypted archive, RSA private key, and reviewed manifest under operator control.

```sh
node scripts/agentic-inbox/cli.mjs plan-import --origin https://mail.example.test --cdp http://127.0.0.1:9222 --input ./source-archive.enc.json --private-key ./offline-private.pem --target ./reviewed-target.json
node scripts/agentic-inbox/cli.mjs apply-import --origin https://mail.example.test --cdp http://127.0.0.1:9222 --input ./source-archive.enc.json --private-key ./offline-private.pem --target ./reviewed-target.json
```

`plan-import` uses only GET requests. It checks the workspace and directory, computes the exact archive projection for each mailbox, and returns aggregate eligible counts plus SHA-256 values in manifest order for review. `apply-import` repeats all checks before its first write, then posts only to the mapped mailbox history endpoints. It reports how many mailboxes were checked, written, or already matched exactly. The `written` count includes publications verified by a fresh GET. If the server acknowledges an exact publication and that GET fails verification, the failure receipt includes `publishedUnverified` set to `1`. If a later mailbox fails, earlier published mailboxes remain. Run the same plan and apply commands again after fixing the cause. The retry verifies exact matches and skips their POSTs. A mismatched history, changed mapping, or read-back mismatch stops the batch. No force or delete option exists.

The destination Writer accepts at most 8 MiB, 500 messages, 500 folders, and 1,000 attachments per mailbox body. This CLI rejects an oversized projection before any import write. It preserves eligible folder and message order and original nullable fields. Attachment bytes determine `size`; if the source's declared size differs, `sourceSize` records it. Drafts and raw MIME are outside this archive. Decrypted payloads stay in process memory.

Archive import fills mailbox history. Team access is managed separately in Mail. Delivery cutover is a later operator decision: verify the imported history and live receiving setup before changing any routing at the mail provider or DNS. These commands never change delivery routing or send mail.

## Move live delivery

Work one domain at a time. Keep a copy of the exact current routing rules and their original destinations so you can restore them by rule ID. Keep the legacy inbox available through the rollback window.

For repeatable routing verification, save two private JSON snapshots with `domain`, `zoneId`,
`readAt` (UTC ISO timestamp), the complete `rules` array, and the separate `catchAll` rule.
Keep the raw Cloudflare rule objects in those fields, including disabled and unmatched rules.
The rule list may include the catch-all if its object agrees with the separate read. Before the
switch, save a reviewed plan with the same `domain` and `zoneId`, the target `worker` name, and
`ruleIds` containing only the approved exact recipient rules. Keep the plan and the prior
snapshot outside version control.

```sh
node scripts/agentic-inbox/cli.mjs verify-routing --before before.json --after after.json --plan cutover-plan.json
```

The verifier prints counts and fails if anything outside the approved Worker actions changed.
It reads local files only. Run the separate delivery and legacy reconciliation checks below
before retiring the old inbox.

1. In Mail, open **Settings**, then **Members**. Check that the intended people are listed in **Members**. A row in **Pending invitations** shows the role the recipient will get after acceptance. Open **Directory** and check access on each assigned mailbox. Ask one team member to sign in and open their mailbox before moving traffic.
2. Add a separate test address on the proved domain and route it to a test mailbox in Mail. Send one message from an address you control. Verify that it arrives in the right workspace and that any test attachment opens. If the team sends from that domain, verify delivery to an address you control through the normal sending setup.
3. Recheck the legacy source before moving each set of routes. For any mailbox that changed since export, make a fresh encrypted export and set `expectedSha256` to the last verified destination history hash. Review the new plan, apply it and read back the message, folder and attachment totals and the updated hash. Stop if the destination returns an unexpected hash. Keep the encrypted archive with its verified recovery material.
4. Create the matching destination addresses in Mail. Change only the reviewed exact address rules, then read them back. Check that unmatched rules, the catch-all and shared booking or transactional mail still go where intended. Verify delivery through the changed route with a message you control. If verification fails, restore the recorded destinations and verify again. Restoring a rule only changes where future mail goes. Keep both inboxes accessible and check both for mail already delivered during the switch.
5. After the new rules have taken effect, recheck the legacy source for any messages, folders or attachments that changed during the switch. Repeat this check after any rollback. Review and import changes using the last verified destination history hash. Retire the legacy service only after this final reconciliation, team confirmation of access, delivery and archive recovery, and the end of the rollback window.
