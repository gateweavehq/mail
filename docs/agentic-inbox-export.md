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
