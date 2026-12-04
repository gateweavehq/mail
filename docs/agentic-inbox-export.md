# Agentic Inbox source export

Use the standalone Node 24 exporter to make an encrypted source archive from an existing authorized Cloudflare Agentic Inbox session. The source stays live during the export. You can verify the archive offline before preparing the destination and switching mail delivery.

The source contract was checked against public `cloudflare/agentic-inbox` commit `48039bb6785af34e592c2966f87cde2b255c4c80`: `workers/index.ts`, `workers/app.ts`, `workers/db/schema.ts`, `workers/durableObject/index.ts`, `workers/durableObject/migrations.ts`, `workers/lib/mailbox.ts`, and `workers/lib/email-helpers.ts` have the verified upstream blobs. Fork compatibility is checked at preflight by matching the live mailbox manifest and validating folder-filtered pages and message shapes. Unchecked forks may have different routes or data shapes; the tool fails closed.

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
