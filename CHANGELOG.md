# Changelog

Notable changes to Gateweave Mail, newest first. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org). Until 1.0, any release may change how things work:
read its entry before updating a self-hosted copy.

Each version's [GitHub release](https://github.com/gateweavehq/mail/releases) carries the same
notes. Publishing a release deploys it.

## [0.13.24] - 2027-01-02

- Shorten the Mail check's test step
- Skip the long check when only documents change

## [0.13.23] - 2027-01-02

- Bump the dependencies group across 1 directory with 2 updates

## [0.13.22] - 2027-01-02

- Run the packages' tests side by side

## [0.13.21] - 2027-01-02

- Let the checks run on Depot when CI_RUNNER says so
- Load one small browser for the tests and use half of the cores

## [0.13.20] - 2027-01-01

- Search finds a thread by all its words, also when they stand in different messages, and each word finds the words it starts. The page says that the Trash and imported mail are left out and links to both.
- Imported mail is searched by the text people read, and by Cc, Bcc and attachment names.
- `/health/jobs` shows when the email provider refuses mail, when signed deliveries are refused, and delivery events that could not be saved.
- Search engines may list only the start page and the sign-in pages. Set `SEARCH_NOINDEX` to keep a whole deployment out.

## [0.13.19] - 2027-01-01

Somebody who is stuck finds the people who run the server, and a refused account mail is seen.

### Added

- **Where to ask for help.** Where the server names its legal notice, sign-in, error pages, refusals and account mail point
  to it. Without it every page and mail reads as before.

### Fixed

- **A refused account mail**, such as a password reset to an address that takes nothing, is noted in `/health/jobs` for a
  day, by name only and without the address.

All in [#267](https://github.com/gateweavehq/mail/pull/267).

### If you run your own

- No database migration and no new setting.

## [0.13.18] - 2027-01-01

A page that is open while Mail is updated brings your text back. Attached files must be added again.

### Fixed

- **A message being written** is there again after the page loads anew: recipients, subject and text. Attached files are not
  kept, and the composer names the ones to add again. What is kept goes away after sending, on Close and at sign-out.
- **Leaving a changed message** asks first.
- **A page whose files are gone** loads the new version by itself once, and after that offers a reload.
- **Empty Trash** from a page that does not say when its list was made is refused, and nothing is deleted.
- **The home says** when its agent figures stopped refreshing.
- **On a phone**, a menu that closes late no longer takes the focus out of sight.
- **Mail limits count one spelling of an address:** without `+tag`, and for Gmail without dots. Mail still goes to the address as
  written. Password resets have an allowance of their own, so invitations cannot use it up.
- **An account's first day** sends at most 10 invitation emails, afterwards 100 a day as before. Further invitations work as links.
- **One person can own 20 workspaces.** Those they have stay.
- **Saving a template** has a limit, 300 an hour and 1,000 a day for a workspace, and says how long to wait.
- **A sign-in request** holds 16 KB at most, and a workspace name 100 characters.

All in [#263](https://github.com/gateweavehq/mail/pull/263) and [#265](https://github.com/gateweavehq/mail/pull/265).

### If you run your own

- No database migration and no new setting.

## [0.13.17] - 2027-01-01

Mail works from a phone, with the keyboard alone and with a screen reader.

### Fixed

- **The keyboard's place is visible** on the rows of threads, messages and agents' mail, and the sidebar can be skipped.
- **Closing a dialog** gives the focus back to what opened it, a menu's button included, or to the section's heading when that
  is gone.
- **The phone's menu** takes the focus, closes with Escape and gives the focus back.
- **What becomes of an approved message** is read out.
- **What is wrong with a field** is said with the field. Errors that belong to no field stay longer and can be closed.
- **Fields have larger letters on a phone**, so that it no longer zooms in on them.

All in [#261](https://github.com/gateweavehq/mail/pull/261).

### If you run your own

- No database migration and no new setting.

## [0.13.16] - 2027-01-01

Work that stops half-way is finished or shown.

### Fixed

- **Delivery events kept during an outage** are handed back when their replay stops, and the next run takes them again. They
  count from the day they came, so an address removed from the suppression list since then stays off it.
- **The agent log** says "sent" only for mail that went. Mail that was refused, or that did not go at once, is named as such.
- **A Resend webhook** that could not be stored is removed from your Resend account again.
- **A deleted workspace's webhooks** are removed also when emptying them failed the first time: the daily run finishes it.
- **Threads that become one** keep what each person had read.

All in [#258](https://github.com/gateweavehq/mail/pull/258) and [#259](https://github.com/gateweavehq/mail/pull/259).

### If you run your own

- Two database migrations (0041 and 0042). They only add; the deploy applies them. No new setting.

## [0.13.15] - 2027-01-01

Agents, keys and members can do what they were given, and the pages say what that is.

### Changed

- **An agent's reply to its own sent mail** keeps that mail's recipients only when a person approved it. Otherwise they are
  checked against the agent's current policy.
- **A workspace** can have 1,000 people, with its agents on top, and says so when it is full.

### Fixed

- **The consent page** says whom a connected agent can write to, and where to add more.
- **The Members page** and removing an owner work in a workspace with more than 100 members.
- **A person's send** counts toward the day before the suppression list is checked.
- **A key for one job** is told whom to ask, and a request with an agent's key is decided by that key alone.
- **An agent's reply** is refused while its thread has mail in the Trash, and the answer says why.

All in [#256](https://github.com/gateweavehq/mail/pull/256).

### If you run your own

- No database migration and no new setting.

## [0.13.14] - 2027-01-01

Notices reach owners and admins once, and while they are true.

### Added

- **The sidebar shows how many messages wait for approval** in each mailbox.

### Fixed

- **Notices about your own account or workspace** have a sending allowance of their own. One that could go to
  nobody does not count as told.
- **A failing webhook** is told again at most once a day, and at once after its address or secret changed. One whose secret
  can no longer be read says so, with what to do.
- **Mail through Resend that stopped.** When Resend switched the receiving webhook off or deleted it, owners and admins
  are told once.
- **A domain that another workspace proved** is told once to the owners and admins of the workspace that had it.

All in [#253](https://github.com/gateweavehq/mail/pull/253).

### If you run your own

- No database migration and no new setting.

## [0.13.13] - 2027-01-01

Deleting and removing say what goes before the press, and the Trash keeps what came back.

### Fixed

- **Mail that was not sent.** "Move to Trash" never deletes it. It says why and points to Discard or Reject. An owner or
  admin can delete it for good after a question, and never while it is being sent.
- **Empty trash** deletes what the page listed. Mail put in the Trash or restored since then stays.
- **Removing** a person, an agent, a key or a sign-in, and changing who may use a mailbox, say what ends with it: webhooks,
  addresses and the activity log.
- **A send without a clear answer.** Discarding it says that it may already have arrived.

All in [#251](https://github.com/gateweavehq/mail/pull/251).

### If you run your own

- No database migration and no new setting.

## [0.13.12] - 2027-01-01

Webhooks and daily limits follow the settings as they are now.

### Fixed

- **Agents' webhooks.** A webhook whose host was taken off the agent's list, or whose key has expired, gets nothing more.
  It stays in the list, and each delivery says why it failed.
- **Daily limits.** Lowering or raising an agent's number of messages a day counts what was already written.
- **First steps.** The first pages say what to do next.

All in [#248](https://github.com/gateweavehq/mail/pull/248) and [#249](https://github.com/gateweavehq/mail/pull/249).

### If you run your own

- `SEND_PER_DAY=0` now sends nothing and `MAILBOX_BYTES=0` takes no mail. Both used to mean the default.
- No database migration and no new setting.

## [0.13.11] - 2027-01-01

Mail that could not be handed over is seen, and confirming an address now takes a press.

### Added

- **Leave a mailbox out of an import**, so that one over the limit no longer holds back the others.

### Fixed

- **Confirming an address.** The link in a verification mail opens a page, and the address is confirmed there by a press,
  in the account's own session or with its password. Links already sent keep working. Resetting the password of an account
  whose address was never confirmed also removes its other sign-ins and what apps were granted.
- **Lost mail is seen.** The Domains page says when Resend's webhook is off or gone. `/health/jobs` shows a received message
  Mail had to give up on, and account mail the email service refuses for our sender; a single refused recipient is not shown there.
- **Signing out** starts a new page, so nothing an earlier account had loaded shows to the next one.
- **Access stays as it was last set.** Saving an older page no longer brings back a person, a send limit or a recipient list
  that someone else changed since. What you typed stays.
- **Invitations and approvals** count only while whoever gave them may still give them. An app approval by someone who is no
  longer an admin stops working until an admin approves the app again. Webhooks show who added them.
- **Imports** show the server's reason when they are refused, and long file names keep their ending.
- **Pages** no longer fail for everyone after a visitor left while the first one loaded.
- **Texts.** A full mailbox says what really frees space.

All in [#239](https://github.com/gateweavehq/mail/pull/239), [#240](https://github.com/gateweavehq/mail/pull/240), [#241](https://github.com/gateweavehq/mail/pull/241),
[#242](https://github.com/gateweavehq/mail/pull/242), [#243](https://github.com/gateweavehq/mail/pull/243), [#244](https://github.com/gateweavehq/mail/pull/244),
[#245](https://github.com/gateweavehq/mail/pull/245) and [#247](https://github.com/gateweavehq/mail/pull/247).

### If you run your own

- No database migration and no new setting. A webhook object gains a column by itself.

## [0.13.10] - 2027-01-01

Search finds names and words in any script, and addresses keep their letters.

### Fixed

- **Search.** "Işık" is found by `isik`, "Straße" by `strasse` and "Łódź" by `lodz`. Chinese, Japanese and Thai mail is
  found by any part of a word. Each mailbox prepares its older mail for this in the background, newest first. Until then
  search finds that mail as before.
- **Workspace addresses.** "Işık Yazılım" suggested `is-k-yaz-l-m` and "Đặng" `ang`. Turkish, Vietnamese, German and
  Nordic letters now become Latin ones, and the form says when a name has none. Existing addresses do not change.
- **Order by name.** Mailboxes and agents that begin with Ç, İ, Ö or Ş no longer come after Z.
- **Initials** take a whole character, not half an emoji.

All in [#234](https://github.com/gateweavehq/mail/pull/234), [#235](https://github.com/gateweavehq/mail/pull/235),
[#236](https://github.com/gateweavehq/mail/pull/236) and [#237](https://github.com/gateweavehq/mail/pull/237).

### If you run your own

- No database migration and no new setting. Each mailbox builds its new search index by itself.

## [0.13.9] - 2027-01-01

The job health now tells the truth in more cases, and dates say which day and hour they mean.

### Fixed

- **Job health.** A daily step whose mailbox removals or deletes at Resend failed shows as failed. A mailbox step shows
  after three failures in a row, and now also when it cannot read a broken archive. Single webhook secrets that cannot
  be opened are still only in the log. A mail without a Message-ID is counted once.
- **Removals.** Mailboxes whose removal failed before keep a place in each daily run, so many new ones cannot hold them
  back.
- **Unused Resend webhooks** are first taken out of use and then deleted at Resend. A refused delete is tried again the next
  day.
- **Dates.** Ends and limits name the day, the hour and, outside this year, the year. An agent's limit of messages a day now
  explains itself: all of them can go at once, and they refill evenly over 24 hours.

All in [#231](https://github.com/gateweavehq/mail/pull/231) and [#232](https://github.com/gateweavehq/mail/pull/232).

### If you run your own

- Migration `0040` runs with the deploy and only adds. The version before still works on it. No new setting.

## [0.13.8] - 2027-01-01

Mail's background work no longer stops at the first failure, and you can watch it from outside.

### Added

- **`GET /health/jobs`** says when the daily run last ended and whether it worked, and shows for an hour when incoming mail
  could not be stored: names, ages and states, nothing else. It answers 200 when all is well and 503 otherwise, so any
  monitor can watch it.
- **Notices to owners and admins.** One mail a day while a mailbox turns mail away because it is full, and one when a
  webhook has failed every try of a delivery.

### Fixed

- **The daily run.** One step that failed stopped the ones after it. Now every step has its turn, and the run is shown as
  failed.
- **Delivery reports.** A report that could not be handled was lost after its last try, so an address that bounced could be
  written to again. Such reports are now kept for 30 days without the mail's content and run again each night. The Domains
  page says how many wait.
- **Members.** Somebody who accepted two invitations could be a member twice, and removing the member left the second
  membership in place. A person is now a member once.

All in [#228](https://github.com/gateweavehq/mail/pull/228) and [#229](https://github.com/gateweavehq/mail/pull/229).

### If you run your own

- Migrations `0038` and `0039` run with the deploy. If your database holds two memberships of one person, the one with the
  most rights stays, what belonged to the other moves to it, and the other is deleted.
- No new setting.

## [0.13.7] - 2027-01-01

One press makes one: invitations, messages and webhooks.

### Fixed

- **Invitations.** Two sent at once to one address made two invitations and two mails. There is now one open invitation
  for an address, and one that ran out makes way for a new one.
- **A message sent again after a lost answer.** The same message under the same draft id is still sent once. If its
  content changed in between, the answer is now a clear `409` instead of the result of the first message. After an unclear
  answer the `mail` command names the draft id, so that the same message can be sent again safely.
- **Webhooks.** Adding the webhook that is already there, with the same URL, events and mailboxes, is now refused with
  `409` and names the one you have. Its secret can be renewed there.

All in [#226](https://github.com/gateweavehq/mail/pull/226).

### If you run your own

- Migration `0037_one-pending-invitation.sql` runs with the deploy. If your database holds two open invitations for one
  address, the one that lasts longest stays and the others are marked canceled.
- No new setting.

## [0.13.6] - 2026-12-31

Buttons say so when the connection drops, and an AI tool's expired access is deleted.

### Fixed

- **A request without an answer.** When a sign-in, account or member request got no answer, for example without a
  connection, the button stayed busy and the page said nothing. It now says so and can be pressed again. A sign-out that
  failed no longer looks like one that worked, and no longer clears waiting invitations.
  ([#223](https://github.com/gateweavehq/mail/pull/223))
- **Expired access of AI tools.** Tokens stayed in the database after they had expired. The daily run now deletes them,
  as the privacy page says. ([#224](https://github.com/gateweavehq/mail/pull/224))

### If you run your own

- One migration, `0036_prune-expired-tokens.sql`. It only adds three indexes.

## [0.13.5] - 2026-12-31

An early click on the import page no longer puts file names into the web address.

### Fixed

- **Import before the page is ready.** A click on "Open archive" before the page's script had loaded sent the form the
  browser's own way, and the names of the chosen files landed in the web address. Their contents were never sent. The
  button now waits. ([#221](https://github.com/gateweavehq/mail/pull/221))

### If you run your own

- No migration and no new setting.

## [0.13.4] - 2026-12-31

Short dates name their year when it is not this one.

### Fixed

- **Dates from another year.** Lists showed "Dec 31" for a message of last year as they do for one of this year. The
  year now stands with it. ([#218](https://github.com/gateweavehq/mail/pull/218))

### If you run your own

- No migration and no new setting.

## [0.13.3] - 2026-12-31

A visitor who leaves early can no longer cause errors for others.

### Fixed

- **Errors after a cancelled page.** When someone left while the server was still setting up, sign-in, stored secrets,
  message ids and the check of a domain's DNS records could fail for later requests of the same server instance.
  ([#215](https://github.com/gateweavehq/mail/pull/215), [#216](https://github.com/gateweavehq/mail/pull/216))

### If you run your own

- No migration and no new setting.

## [0.13.2] - 2026-12-31

Mail that waited no longer goes out from an address the workspace has lost, and invitation emails are counted as they
are sent.

### Fixed

- **Mail that goes later checks its sender again.** A message that waited for approval or for another try is stopped
  when its address is no longer the mailbox's own on a proved domain. The text stays, and the message says why.
- **A message that may have gone is never called "not sent".** When an earlier try got no clear answer, a later try
  that is stopped keeps saying that it is uncertain.
- **Invitation emails.** Each email counts towards its sender's 100 a day, also when an invitation is sent again. More
  invitations still work as links. ([#213](https://github.com/gateweavehq/mail/pull/213))

### If you run your own

- No migration and no new setting.

## [0.13.1] - 2026-12-31

Messages about invitations and undelivered mail now say what really happened.

### Fixed

- **Inviting someone again with another role** now uses the new role. The earlier invitation ends, and its link stops
  working. ([#211](https://github.com/gateweavehq/mail/pull/211))
- **Held mail says why it is held**, also when its writer left or is a paused agent.
- **Mail that Mail itself could not store** is shown as failed, not as bounced.
- **A mailbox no longer says it is full** after mail was deleted for good.
- **Removing a domain or an address** no longer promises to refuse mail where the provider cannot do that.
- **The webhook page** gives the right time for retries: about 17 hours.
- **An HTML message** is now served with the same permissions header as every other page.
  ([#209](https://github.com/gateweavehq/mail/pull/209))

### If you run your own

- No migration.

## [0.13.0] - 2026-12-31

Moving your mail out of an old Agentic Inbox takes one guided command, and a person keeps to one
account at the sign-in provider.

### Added

- **A guided export from Agentic Inbox.** `node scripts/agentic-inbox/cli.mjs export` asks for what it
  needs, lists the mailboxes for your yes, and writes the encrypted file that Settings, Import mail
  takes. It has not been tried against a live Cloudflare Access yet; the way through a browser stays.
  ([#204](https://github.com/gateweavehq/mail/pull/204))

### Security

- **One provider account for each person.** If you sign in through an OpenID Connect provider, a
  second provider account with the same address is refused, and the sign-in page says what to do.
  Joining a password account for the first time works as before. ([#205](https://github.com/gateweavehq/mail/pull/205))
- **`ws` 8.23.4 and `js-yaml` 4.3.3** close known advisories. ([#202](https://github.com/gateweavehq/mail/pull/202))

### Upgrade

Run `bun run deploy` as for 0.12.3. There is no D1 migration, no mailbox schema change, and no new variable, secret or binding. Going back to 0.12.3 loses nothing.

## [0.12.3] - 2026-12-30

You can open messages with many different senders and approvers, and connect an agent even if you manage more than 100 workspaces.

### Fixed

- **Pages that name 100 people now load.** A page of 50 messages could fail to open if each message had a different sender and a different approver. This affected the mailbox, individual threads and the agent’s page. ([#193](https://github.com/gateweavehq/mail/pull/193))
- **You can choose from all your workspaces when connecting an agent.** If you managed more than 100 workspaces, the page could fail before you could choose a mailbox. ([#193](https://github.com/gateweavehq/mail/pull/193))
- **The browser tab names a missing page or workspace.** It said only “Gateweave Mail” before. ([#199](https://github.com/gateweavehq/mail/pull/199))

### Upgrade

Run `bun run deploy` as for 0.12.2. There is no D1 migration, no mailbox schema change, and no new variable, secret or binding. Going back to 0.12.2 loses nothing.

## [0.12.2] - 2026-12-26

Pages answer your first click, and times are your own from the start.

### Fixed

- **A click right after opening a page counts.** Pages with a time on them were built twice, and what you did in between could be lost. They are now built once, and times still show in your own time zone. ([#188](https://github.com/gateweavehq/mail/pull/188))
- **An imported date without a time zone is read as UTC**, for everybody the same. ([#188](https://github.com/gateweavehq/mail/pull/188))
- **On a phone, a closed menu is out of the way** of the Tab key and of screen readers. ([#186](https://github.com/gateweavehq/mail/pull/186))

### Upgrade

Run `bun run deploy` as for 0.12.1. There is no D1 migration, no mailbox schema change, and no new variable, secret or binding. Going back to 0.12.1 loses nothing.

## [0.12.1] - 2026-12-26

Pages load less JavaScript.

### Changed

- **zod no longer goes to the browser.** It was 23.6 kB, compressed, of the JavaScript every page loads; Valibot does its work there in 1.7 kB. Links with a missing or wrong search value open as before. ([#179](https://github.com/gateweavehq/mail/pull/179))

### Upgrade

Run `bun run deploy` as for 0.12.0. There is no D1 migration, no mailbox schema change, and no new variable, secret or binding. Going back to 0.12.0 loses nothing. Mail is now built and tested with Node.js 26, and `bun run repair:lock` can take a security fix that is younger than 3 days.

## [0.12.0] - 2026-12-25

Reply to all, and pictures in the text of a message.

### Added

- **Reply to all.** It answers everyone on a message, and the composer shows how many people get it before you send. Your own addresses are left out, and each person is in once.
- **Pictures in the text.** Put pictures into the text of a message: use the Picture button or paste one. A pasted picture used to be attached. The place and other camera data are left out, except in moving pictures, and a picture deleted from the text no longer goes along.

### Changed

- **Reply goes to the writer alone.** Until now it kept the people in Cc. Use Reply to all for them.

### Upgrade

Run `bun run deploy` as for 0.11.0. There is no D1 migration, no mailbox schema change, and no new variable, secret or binding. Going back to 0.11.0 loses nothing.

## [0.11.0] - 2026-12-25

A message can now be forwarded with its files, and a reply keeps the people the message was copied to.

### Added

- **Forward.** Each opened message in a thread has Forward. It opens the composer with To empty, From set to the address the message came to, "Fwd: " before the subject once, and the message quoted under a "Forwarded message" block that says who wrote it, when, about what and to whom. The message's files are already attached; a file Mail won't send is refused when the composer opens, as one added by hand would be. The forward starts a thread of its own. [#172](https://github.com/gateweavehq/mail/pull/172)

### Fixed

- **A reply keeps the people the message was copied to.** A person's Reply to mail that came in left the Cc empty, so colleagues on the message silently dropped out. Reply now offers them in Cc, as an agent's reply already did: each address once, not the people the reply already goes to, not the mailbox's own addresses, not an address the workspace's mail won't go to, and no more than one message may go to. A Reply-To that names an address twice now gives it once. An agent's reply also leaves the mailbox's own addresses out of Cc now. [#171](https://github.com/gateweavehq/mail/pull/171)

### Upgrade

Run `bun run deploy` as for 0.10.0. There is no D1 migration, no mailbox schema change, and no new variable, secret or binding. Going back to 0.10.0 loses nothing.

## [0.10.0] - 2026-12-24

**Before you go back to an older release:** a release before 0.10.0 does not know the Trash. Mail in the Trash shows in the mailbox again as if never deleted, and Delete there deletes it at once, with no Trash. See "The Trash" in [the architecture notes](https://github.com/gateweavehq/mail/blob/main/docs/architecture.md#what-exists).

Mail now shows each person what is new to them, and Delete puts mail in a Trash that can give it back for 30 days.

### Added

- **New mail, per person.** A thread with mail that came in since someone last read it is bold, with a dot, and screen readers hear "Unread:" before it. The sidebar lists the mailboxes a person may read, each with a count of threads holding new mail ("99+" past 99), on a phone's menu too. Opening a thread reads it for that person only. A person's own sends, and their agents' sends, never make a thread new, and an agent with its key is never told mail is new. Mail from before someone first looks counts as read, so a full mailbox does not show everything as new on the day you update. [#166](https://github.com/gateweavehq/mail/pull/166)
- **Trash.** Delete moves a message to the mailbox's Trash. Anyone who may read the mailbox can trash and restore mail; only owners and admins delete for good, one message or the whole Trash. An agent's key reaches none of it. Mail is deleted for good after 30 days in the Trash, and the Trash page says so. Mail that an import brought in already trashed stays until an owner empties the Trash. To lists, search, threads, unread counts, reading, answering and downloads, trashed mail is gone. A draft held for approval in a thread with trashed mail cannot be approved until that mail is restored. Unsent mail never goes in the Trash: an owner or admin still deletes it for good, as before. Trashed mail takes its space until it is deleted for good. [#169](https://github.com/gateweavehq/mail/pull/169)

### Changed

- **The workspace opens the mail.** `/<workspace>` opens the first mailbox the person may read. Setting up mailboxes moved to Settings › Mailboxes, and an owner or admin with no mailbox yet is sent there. A member with no mailbox sees "No mailboxes you can read". [#166](https://github.com/gateweavehq/mail/pull/166)
- **Back from a thread.** The mailbox name over a thread is now a Back control ("← Support"), so a phone no longer needs the menu to get back to the list. [#166](https://github.com/gateweavehq/mail/pull/166)

### Upgrade

Run `bun run deploy` as for 0.9.0. There is no D1 migration, and no new variable, secret or binding. Each mailbox adds its new tables and columns by itself when it next wakes (mailbox schema 23 and 24); nothing moves to the Trash on its own. Going back to 0.9.0 loses no mail, but read the note at the top of this entry about the Trash first.

## [0.9.0] - 2026-12-24

**Before you update a copy that Workers Builds deploys:** this release builds with Bun. If the build command under the Worker's Settings › Build starts with `pnpm`, change it to `npm run build` and the deploy command to `npm run deploy` first. Both also work with the release you run now. Otherwise the build stops and your copy keeps its old version. See [Updating](https://github.com/gateweavehq/mail/blob/main/docs/self-hosting.md#updating).

Mail can now import an archive exported from Cloudflare's Agentic Inbox on a page under Settings. It is also installed and run with Bun 1.5 instead of pnpm.

### Added

- **Import mail from Agentic Inbox.** Owners and admins find "Import mail" under Settings. They choose an exported archive and its private key, pick a mailbox for each old address and see how much each one brings before anything is written. The archive is opened in the browser, and the key is not sent to the server. An import brings at most 8 MiB, 500 messages, 500 folders and 1,000 files to a mailbox. Prove the domain and make the mailboxes first. If an import stops, running it again leaves alone what is already there. Making the archive still takes the command line: see [the guide](https://github.com/gateweavehq/mail/blob/main/docs/agentic-inbox-export.md). [#163](https://github.com/gateweavehq/mail/pull/163)

### Changed

- **Built with Bun.** `bun install` and `bun run deploy` take the place of `pnpm install` and `pnpm run deploy`, and `bun run wrangler` that of `pnpm wrangler`. Node.js stays: Wrangler, the build and the tests run on it. A new version of a package still has to be 14 days old before an install takes it. [#155](https://github.com/gateweavehq/mail/pull/155)
- **Dependencies:** Wrangler 4.173.0 and Miniflare 5.20261208.0, which build, deploy and test Mail. [#159](https://github.com/gateweavehq/mail/pull/159)

### Upgrade

Install [Bun](https://bun.com/docs/installation) 1.5 if you deploy from the command line, then run `bun install` and `bun run deploy`. The first `bun install` replaces what pnpm put in `node_modules`. There is no migration, and no new variable, secret or binding, so you can go back to 0.8.1 without losing anything.

## [0.8.1] - 2026-12-24

A security fix: password reset links are stored so that someone who can read the database, a backup or an export can no longer use one. Reset links that are open when you upgrade stop working, and the person asks for a new one.

### Fixed

- **A stored reset link can't be used.** The database kept a reset link's token as it was sent. It now keeps only a hash of it, and the hash itself is not accepted as a link. [#153](https://github.com/gateweavehq/mail/pull/153)
- **The guides:** the statement that lets someone back in on a server without email writes the hash; an agent made with a key sends on its own, while one connected through the browser has approval ticked by default; a second deployment needs its own queue name; and the README no longer speaks of receiving mail as something still to come. [#153](https://github.com/gateweavehq/mail/pull/153)

### Changed

- **Dependencies:** Better Auth and its MCP and OAuth provider plugins 1.7.30, the MCP server 2.5.0, jose 6.3.1 and lucide-react 1.89.0, with other updates. Dependabot waits 14 days before proposing a version. [#143](https://github.com/gateweavehq/mail/pull/143), [#150](https://github.com/gateweavehq/mail/pull/150)
- The guides say that Gateweave Cloud takes new accounts by invitation.

### Upgrade

D1 migration `0035_expire-reset-links` deletes the reset links stored the old way, so links that are open when you upgrade stop working and the person asks for a new one. `pnpm run deploy` applies it. There is no new variable or secret. If you kept a copy of the statement for letting someone back in without email, use the one in [docs/self-hosting.md](https://github.com/gateweavehq/mail/blob/main/docs/self-hosting.md) now.

## [0.8.0] - 2026-12-24

A webhook delivery that failed for good can be sent again, and a mailbox says how full it is before mail is lost.

### Added

- **Send a failed webhook delivery again.** After its last retry, 17 hours 35 minutes after the first try, a delivery is failed and stays listed for seven days. An owner or admin can now send it again under Settings, Webhooks, or with `POST /api/webhooks/<workspace>`. It starts from its first try with the same body and `webhook-id`, so a receiver can tell that it is the same event. An older try that is still waiting for an answer can't change the new round. [#147](https://github.com/gateweavehq/mail/pull/147)
- **Mailbox storage on its page.** A mailbox shows how much it holds of its limit, warns when it is nearly full, and says when it is full and since when it turned mail away. `GET /api/mail/<workspace>/<mailbox>` gives the same figures. [#148](https://github.com/gateweavehq/mail/pull/148)

### Fixed

- The webhook docs state how long Mail retries: 17 hours 35 minutes, not about a day. [#147](https://github.com/gateweavehq/mail/pull/147)
- Every page's description says what Mail does today. [#146](https://github.com/gateweavehq/mail/pull/146)

### Upgrade

There is no D1 migration, variable or secret. The webhook object adds one empty column to its own storage when it next starts.

## [0.7.0] - 2026-12-24

Connecting an MCP client now asks which workspace to use and lets the owner or admin choose and review mailbox access before approving. Pages also tell the browser that Mail uses no camera, microphone, location, payment or USB.

### Added

- **Choose and review access when connecting an agent.** The consent page asks for the workspace by name, slug and mailbox count; a single workspace is chosen for you, and switching workspaces clears the grants. Read-only or read-and-send access can be applied to every mailbox or to the current search results, adjusted per row and undone. Before approving, a review shows the workspace, the new agent, who is signed in, the grants and the effective daily send limit, and marks sending that has not been reviewed. The send limit and the approval setting stay separate from the access presets, and a read-only agent still gets a limit of zero. [#138](https://github.com/gateweavehq/mail/pull/138)

### Fixed

- **Connecting an agent in a workspace with more than 100 mailboxes.** The consent's mailbox ids are bound as one value, so approving no longer fails when more than 100 mailboxes are chosen (up to the limit of 500). [#138](https://github.com/gateweavehq/mail/pull/138)

### Security

- **Browser features denied on pages.** The app's HTML pages are sent with `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()`. A message's HTML, which sets its own Content Security Policy, does not get this header yet. [#144](https://github.com/gateweavehq/mail/pull/144)

### Changed

- Dependencies are updated to versions published on or before 5 December, among them TanStack Router 1.171.0, TanStack Start 1.170.1 and jose 6.3.0, and a frozen install now refuses any version younger than 14 days. pnpm moves to 12.28.0, which drops an advisory in 12.4.2. [#131](https://github.com/gateweavehq/mail/pull/131), [#139](https://github.com/gateweavehq/mail/pull/139), [#140](https://github.com/gateweavehq/mail/pull/140), [#142](https://github.com/gateweavehq/mail/pull/142)
- Deploy jobs run on the self-hosted cloud runners when the repository variable `DEPLOY_RUNNER` is `self`, and on GitHub-hosted runners otherwise. [#137](https://github.com/gateweavehq/mail/pull/137)

### Upgrade

No migration, variable or secret is new. Existing agents, grants and keys are unchanged. Deploy as usual.

## [0.6.0] - 2026-12-18

An MCP client such as Claude can now connect to Mail with one sign-in, and what it may do is decided by a separate agent that a workspace owner or admin creates on the consent page.

### Added

- **Sign in from an MCP client.** `/mcp` accepts OAuth 2.1 with PKCE and dynamic client registration. An unauthenticated `POST /mcp` answers 401 with resource metadata (RFC 9728) and names both ways in: sign in through the client, or send an agent key. Approving creates a separate Mail agent: the owner or admin chooses the workspace, the agent's name, mailbox read and send grants, the daily send limit (0 by default) and whether mail waits for approval (on by default). The page shows the client's self-asserted name beside its exact redirect host and creates no agent or mailbox grant before approval. Pausing or deleting the agent stops its calls; removing the consent asks the client to sign in again. Pasted `gwm_` keys work as before, and `/api/v1` stays key-only. [#128](https://github.com/gateweavehq/mail/pull/128)
- **`verify-routing` in the Agentic Inbox CLI.** It compares two saved Cloudflare routing snapshots with a reviewed cutover plan and accepts only the exact rules the plan changes; it reports the verification status, counts and error codes without exposing routing details, and changes nothing. The [migration guide](https://github.com/gateweavehq/mail/blob/main/docs/agentic-inbox-export.md) shows where it fits. [#123](https://github.com/gateweavehq/mail/pull/123)

### Changed

- `oauth` is now a reserved workspace URL, because MCP sign-in uses it.
- Major updates of the Cloudflare Vite plugin are no longer proposed automatically, and the quickstart's expected output is normalized. [#126](https://github.com/gateweavehq/mail/pull/126), [#122](https://github.com/gateweavehq/mail/pull/122)

### Upgrade

The deploy applies one D1 migration, which only adds the OAuth tables (`jwks`, `oauth_client`, `oauth_access_token` and their kin), so the previous code still runs against it. There is no new variable or secret: sign-in from an MCP client uses the existing `BETTER_AUTH_URL` and stays off until that address is pinned, as `docs/self-hosting.md` says. If you run your own copy, deploy this release with the normal immediate `pnpm run deploy` (migration first, then the Worker), not a gradual percentage rollout, and make the first MCP sign-in only after the deploy has been read back.

## [0.5.1] - 2026-12-09

Role addresses are easier to choose in settings, returning visitors reuse Mail's files from their browser cache, and Better Auth, which runs sign-in, is updated to 1.7.29.

### Added

- **Role address purpose cards.** The role-address planner in settings now shows purpose cards with realistic workspace examples instead of a plain dropdown. Common purposes come first, agent sending among them, and **Show all purposes** reveals the wider set: agencies, non-profits, newsletters, schools, events and open-source projects, with the extra role addresses those need, such as `membership`, `sponsors`, `speakers` and `tickets`. The verified-domain filter and the explicit step of adding an address to a mailbox are unchanged. [#118](https://github.com/gateweavehq/mail/pull/118)

### Changed

- **Static assets are cached as immutable.** Mail's fingerprinted files under `/assets/` are now served with `Cache-Control: public, max-age=31556952, immutable`, so a browser keeps them for a year instead of revalidating them on each visit. Pages, icons, manifests and other unversioned files are not covered by this rule. [#120](https://github.com/gateweavehq/mail/pull/120)
- **The dependency audit policy runs in CI and fails closed.** A critical advisory always fails the check, and a high advisory passes only while it matches a reviewed entry in a checked-in policy file, which starts empty. Output that is not JSON, an advisory with an unknown severity, or advisory counts that disagree with the report's totals fail the check instead of passing it. [#119](https://github.com/gateweavehq/mail/pull/119)
- **Better Auth is updated from 1.7.28 to 1.7.29,** together with other dependency updates, among them TanStack Start, Vite, Wrangler and Vitest. [#116](https://github.com/gateweavehq/mail/pull/116)
- A new browser test covers an invitation that spans provider sign-in and email verification, and the [Agentic Inbox migration guide](https://github.com/gateweavehq/mail/blob/main/docs/agentic-inbox-export.md) now walks through the delivery cutover: team access, a separate address canary, the final archive and route checks, rollback and retirement. [#117](https://github.com/gateweavehq/mail/pull/117), [#115](https://github.com/gateweavehq/mail/pull/115)

### Upgrade

No migration, variable or secret. Deploy as usual, with `pnpm install` first so the new dependency versions are installed.

## [0.5.0] - 2026-12-05

Gateweave Mail can preserve Cloudflare Agentic Inbox history in a private, read-only archive and let an automation suggest a reply without permission to send it.

### Added

- **Agentic Inbox migration.** The Node 24 CLI exports and verifies an encrypted source archive. `plan-import` checks the destination without writing, and `apply-import` publishes a verified archive to its pinned mailbox. The mailbox History view shows the archived messages, source folders and attachments. Legacy drafts are excluded. [Migration guide](https://github.com/gateweavehq/mail/blob/main/docs/agentic-inbox-export.md)
- **Mailbox-pinned draft replies.** A workspace administrator can grant a single mailbox and issue a key that reads from that mailbox and creates replies for human review. Draft replies stay held even when the agent would otherwise be allowed to send. [#111](https://github.com/gateweavehq/mail/pull/111), [#112](https://github.com/gateweavehq/mail/pull/112)
- **Expiring and codes-only agent keys.** Administrators can set an expiry and limit a codes-only key to selected recipient addresses. Existing ordinary keys continue to work.
- Sending-domain settings show the last Cloudflare Email Service send result. Verified domains can preview common role addresses and add them to existing mailboxes.

### Fixed

- Scoped or expiring keys issued by this release are rejected by older Workers that lack scope checks. Revoke any previously issued constrained key in the old format before rolling back to a version that predates scope enforcement. [#113](https://github.com/gateweavehq/mail/pull/113)
- Password resets and workspace invitations use separate handoffs. Reset tokens stay out of request URLs. Navigation and Domains timestamps render consistently during hydration.

### Upgrade

The deploy applies five D1 migrations. They add send-attempt metadata, register audience cleanup when a workspace is deleted, and store agent key scope, expiry and mailbox. Existing unscoped keys and routing continue to work. Importing history does not change inbound routing. Verify the archive and one test route per mailbox project before moving live traffic.

## [0.4.1] - 2026-11-27

Documentation, a new description for the `reply` tool, and six dependency updates. There is no
migration in this release.

### Added

- **A quickstart.** `docs/quickstart.md` takes a fresh clone to Gateweave Mail on your own
  Cloudflare account, at a workers.dev address, with a first address on a domain you have proved
  with one TXT record. `README.md` and `docs/self-hosting.md` link to it.
  ([#80](https://github.com/gateweavehq/mail/pull/80))
- **An MCP and HTTP reference page.** `docs/mcp.md` gives an agent's operations two ways, as
  tools on an MCP server and as routes of a REST API, and has a table of every tool with its
  input, output, route and what it needs.
  - **The table** is made from the list of operations in
    `apps/web/src/server/agent-api/operations.ts`. A test fails when the page differs from it.
  - **The table's code** is not part of the Worker. It is imported by a
    test, not by the app.
  - **The README** links to the page. ([#79](https://github.com/gateweavehq/mail/pull/79))

### Changed

- **The `reply` tool's description.** An MCP client reads it in the tool list, and an HTTP client
  in the OpenAPI document (`packages/mail/openapi.json`) and in the generated types
  (`packages/mail/src/api.gen.ts`).
  - **Before:** "Answers a message in its thread, from the address it came to."
  - **Now:** "Answers a message in its thread, from the address the message came to or from, or
    when that address has expired, from the mailbox's first available address."

  ([#79](https://github.com/gateweavehq/mail/pull/79))
- **Six dependencies are updated.**
  - **`lucide-react`:** 1.71.0 to 1.74.0.
  - **`@cloudflare/vite-plugin`:** 1.68.0 to 1.70.0.
  - **`@playwright/test`:** 1.65.0 to 1.65.1.
  - **`@seriousme/openapi-schema-validator`:** 2.11.0 to 2.12.0.
  - **`@biomejs/biome`:** 2.6.6 to 2.6.8.
  - **`wrangler`:** 4.160.0 to 4.164.0.

  ([#77](https://github.com/gateweavehq/mail/pull/77))
- **The contributing guide links the community rules.** `CONTRIBUTING.md` has an agents section,
  now "Contributing with agents", that links the
  [community rules](https://docs.gateweave.com/community-rules/). The pull request template
  gains an "Agents" heading for disclosure. ([#78](https://github.com/gateweavehq/mail/pull/78))

### If you run your own

No migration, variable or secret. Deploy as usual.

## [0.4.0] - 2026-11-20

An agent whose mail goes out without approval now sends only to addresses it may reach, and
its webhooks only to hosts it may use. This release has two D1 migrations.

### Changed

- **An agent under "Never" sends only to recipients it may reach.** Every To and Cc must be one
  of these:
  - inside the workspace;
  - on the agent's allowed list;
  - the From of mail still kept in a mailbox the agent can read, whether or not DMARC proved
    it, so anyone who writes in can be answered.

  Anything else is refused: no message is made, it uses none of the day's count, and the
  activity page shows the subject and the refused addresses. Mail an agent has read can no longer
  make it write to an address that never wrote to the mailbox. A message's From is not proved by
  this rule, so a forged From can still name an address the agent may then answer; "Allow any
  recipient" removes even this limit. ([#75](https://github.com/gateweavehq/mail/pull/75))
- **An agent's replies go only where they may.** On mail whose sender was proved, a reply
  follows Reply-To. On mail that was not proved, it goes to From, and each Cc must pass the same
  check. A reply to mail the mailbox sent keeps its original To and each distinct Cc.
  ([#75](https://github.com/gateweavehq/mail/pull/75))
- **An agent's webhooks need an allowed host.** Making one, changing its address, resuming it
  and sending a test all need a host on the agent's list. The hosts an agent already uses are
  added to its list the first time its settings are read, so nothing that works today stops.
  ([#75](https://github.com/gateweavehq/mail/pull/75))

### Added

- **"Allow any recipient and webhook host"**, per agent, for owners and admins, beside the
  approval setting. It is off for every agent, new and existing, and each change is logged with
  who made it. ([#75](https://github.com/gateweavehq/mail/pull/75))

### Fixed

- **Plain text made from HTML puts each link's words before its address**, and keeps a link whose
  tag was never closed. This is the text part Mail writes when mail is sent as HTML only.
  ([#74](https://github.com/gateweavehq/mail/pull/74))

### If you run your own

- **Update.** Two D1 migrations (`0027_agent_any_recipient`, `0028_agent_webhook_hosts`), which
  `pnpm run deploy` applies before the new code goes live. Each mailbox upgrades its own storage
  when it is next used.
- **Older mailboxes.** A mailbox that holds mail from before Mail indexed every sender checks
  that mail's sender against the stored original before trusting it. While a check cannot
  finish, a send to that sender answers 503 for up to an hour, then the sender counts as unknown.
- **An agent under "Never" that wrote to addresses outside these three kinds** is refused for
  those addresses from now on; addresses already on its allowed list still work. Add the others
  to its list, or turn on "Allow any recipient and webhook host" for it.

## [0.3.0] - 2026-11-19

Mail an agent sends now says that an AI agent wrote it, for people and for machines.

### Added

- **Agent mail says an AI agent wrote it.** Mail sent with an agent's key, by REST or MCP,
  replies and messages made from templates included, starts with "This message was written by
  an AI agent (agent name)." in the text, and in the HTML as its own paragraph before anything
  the agent wrote. It also carries the header `X-AI-Disclosure: mode=machine-generated`, or
  `mode=ai-originated` when it waited for a person's approval. Approval and sending again keep
  the marks the message was made with. This supports the transparency rules of the EU AI Act,
  Article 50, and cannot be turned off. A person's own mail is unchanged.
  ([#72](https://github.com/gateweavehq/mail/pull/72))

### Changed

- **An agent's HTML is cleaned so it cannot hide that line.** It loses its `<style>` elements
  and `<head>` (keeping the head's text), its `<html>` and `<body>` become plain blocks that
  keep only `lang` and `dir`, and its inline styles keep ordinary formatting: colours, common
  fonts, borders, spacing and table widths. Mail an agent wrote to rely on other styles may look
  plainer. ([#72](https://github.com/gateweavehq/mail/pull/72))

### If you run your own

No migration, variable or secret. Deploy as usual.

## [0.2.2] - 2026-11-19

Better Auth, which runs sign-in, is updated to 1.7.25.

### Changed

- **Better Auth 1.7.25** (from 1.7.20), the version Gateweave ID runs. Among its fixes: a
  sign-in code is no longer left hanging on Workers when an earlier request for it ended
  mid-query, and a session's cookies are cleared when the session is revoked.
  ([#69](https://github.com/gateweavehq/mail/pull/69))

### If you run your own

No migration, variable or secret. Deploy as usual.

## [0.2.1] - 2026-11-19

A security fix: after signing in, Mail could send a person on to another site.

### Fixed

- **The page to return to after signing in could be on another site.** A return path whose dot
  segments resolved to `//example.com` or `/\example.com`, such as `/.//example.com/x`, passed
  the check before resolution and was read by the browser as another site afterwards. Mail now
  refuses such a path; an ordinary `..` that stays on the site still works.
  ([#64](https://github.com/gateweavehq/mail/pull/64))

### Changed

- The icon is redrawn so the envelope's flap sits inside its frame.

### If you run your own

No migration, variable or secret. Deploy as usual.

## [0.2.0] - 2026-11-18

### Changed

- **An agent sends on its own by default.** An agent's policy now says one of three things: it
  sends on its own, it sends on its own to the addresses and domains listed and the rest waits for
  a person, or everything waits. A new agent sends on its own. An owner or admin chooses on the
  agent's page. **Agents made before this release keep what they had**: one with a list keeps its
  list, one without still has everything wait, until a person changes its policy.
  ([#62](https://github.com/gateweavehq/mail/pull/62))
- **Mail inside a workspace does not wait.** A message whose every recipient is a live address of
  the agent's own workspace is delivered whatever the policy says, unless the agent is paused. For
  an agent made before this release this begins when its policy is next saved.
- The agent's page states the brakes that need no person beside the choice: the agent's daily
  limit (20 for a new agent), the workspace's daily limit, the suppression list, an admin's pause
  and the agent's log, which records every message it sent on its own.

### Fixed

- An agent paused or deleted while one of its messages was being sent could still have that
  message go out. The pause and the membership are now read again just before the message is
  handed over.

### Worth knowing

- An agent that sends on its own can be led by a message it reads to write to anyone, up to its
  daily limit. For an agent that reads mail from strangers and should not write freely, choose
  "everything waits" or a list. Neither holds mail to the workspace's own addresses, which goes
  under every policy; only pausing the agent stops that.

### Running your own

- One D1 migration (`0026_agent_policy_approval.sql`, a nullable column), which `pnpm run deploy`
  applies before the new code goes live. No new setting.
- The `send_email`, `reply` and `send_template` operations answer "sent" or "held" as before; the
  skill in the Claude Code plugin says what becomes of a message under each policy.

## [0.1.0] - 2026-11-16

The first release. Mail gives a workspace mailboxes for people and agents on one Cloudflare Worker:
it receives mail and keeps it, and people and agents answer and write from their mailboxes. It is
early: expect breaking changes until 1.0.

### What is in it

- **Accounts and workspaces.** Sign-up, sign-in with a password, through an OpenID Connect provider
  or GitHub, password reset, invitations and roles.
- **Domains and addresses.** A workspace proves a domain with a DNS record and gives its addresses
  to mailboxes. Mail arrives through Cloudflare Email Routing or, with the workspace's own key,
  through Resend.
- **Mailboxes.** Each mailbox keeps its mail in its own Durable Object, with the raw messages sealed
  in R2. People read threads, see whether a sender's domain was proved, open attachments and
  choose whose remote images to load.
- **Sending.** Replies and new mail, formatted and with files, through Cloudflare Email Service or
  Resend, with delivery events, a suppression list and a daily limit per workspace. Mail between
  addresses of the same deployment is delivered directly.
- **Agents.** An agent is a member with a key. It reads and sends through an MCP server at `/mcp`
  and a REST API at `/api/v1`, waits for mail and reads verification codes, and can make addresses
  of its own. What it sends can wait for a person's approval, and an agent can be paused. Its page
  shows what it did.
- **Webhooks and templates.** A workspace's and an agent's webhooks for received and sent mail,
  with sealed signing secrets, and templates an agent can send from.
- **A client library and a plugin.** `@gateweave/mail` for the API, and a Claude Code plugin with a
  skill for the MCP server.

### Running your own

- **Sign-up can be closed.** Set `SIGN_UP_ALLOW` to the addresses and domains that may make an
  account. With it, the sign-up form makes no account, and a new one is made only for a listed or
  invited address that a provider proved. Without it sign-up is open: anyone who can reach the
  address can make an account and a workspace. See "Closing sign-up" in `docs/self-hosting.md`.
  ([#59](https://github.com/gateweavehq/mail/pull/59))
- **Set `SECRETS_KEY` before mail arrives**, and keep a copy: stored mail opens only with it.
- **Durable Objects can be kept in a jurisdiction** with `DURABLE_OBJECT_JURISDICTION`, set before
  the first mailbox is made. ([#60](https://github.com/gateweavehq/mail/pull/60))
- `docs/self-hosting.md` has the whole setup, and the Deploy to Cloudflare button makes the
  database, the bucket and the queue.
