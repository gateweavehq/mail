import type { Email } from "./mailer";

/** An email before it is addressed. */
export type Message = Omit<Email, "to">;

const PRODUCT = "Gateweave Mail";
const DAY = 24 * 60 * 60 * 1000;

export function passwordResetEmail({ url }: { url: string }): Message {
	const message = compose({
		subject: `Reset your ${PRODUCT} password`,
		heading: "Reset your password",
		body: [
			`Someone asked to reset the password of your ${PRODUCT} account. If it was you, choose a new password below. The link works for one hour, once.`,
			"Resetting it signs you out on every device.",
		],
		action: { label: "Choose a new password", url },
		footer: "If you did not ask for this, ignore this email. Your password stays as it is.",
	});
	return { ...message, reset: true };
}

export function verificationEmail({ url }: { url: string }): Message {
	return compose({
		subject: `Verify your email for ${PRODUCT}`,
		heading: "Verify your email",
		body: [
			`Confirm that this address is yours to finish setting up your ${PRODUCT} account. Workspaces you are invited to need it before you can join. The link opens a page with a button that confirms it, and works for 24 hours.`,
		],
		action: { label: "Verify email", url },
		footer: `If you did not create a ${PRODUCT} account, do not confirm it. You can ignore this email.`,
	});
}

export function invitationEmail({
	inviter,
	workspace,
	url,
	expiresAt,
	now = Date.now(),
}: {
	inviter: { name: string; email: string };
	workspace: string;
	url: string;
	expiresAt: number;
	now?: number;
}): Message {
	// Names are typed by whoever sends the invitation, so they are kept short and on one line.
	const name = clip(inviter.name, 60);
	const space = clip(workspace, 60);
	const days = Math.max(1, Math.round((expiresAt - now) / DAY));
	return compose({
		subject: `${name} invited you to ${space} on ${PRODUCT}`,
		heading: `Join ${space}`,
		body: [`${name} (${inviter.email}) invited you to the ${space} workspace on ${PRODUCT}.`],
		action: { label: `Join ${space}`, url },
		footer: `The invitation works only for this email address and expires in ${days} ${days === 1 ? "day" : "days"}. If you were not expecting it, ignore this email.`,
	});
}

/** To whoever changed their password, so that someone who did not hears of it. */
export function passwordChangedEmail({ email, reach }: { email: string; reach?: string }): Message {
	return compose({
		reach,
		subject: `Your ${PRODUCT} password was changed`,
		heading: "Your password was changed",
		body: [
			`The password of the ${PRODUCT} account for ${email} was changed, from a session signed in to it. Every other session of this account is signed out.`,
		],
		footer:
			"If this was not you, reset your password from the sign-in page, which signs everyone else out, and tell whoever runs this server.",
	});
}

/** To someone whose tries at their password ran out, which may not have been them. */
export function passwordTriesSpentEmail({
	email,
	reach,
}: {
	email: string;
	reach?: string;
}): Message {
	return compose({
		reach,
		subject: `Too many tries at your ${PRODUCT} password`,
		heading: "Too many tries at your password",
		body: [
			`Someone signed in to the ${PRODUCT} account for ${email} has tried a password too many times lately. For now a password offered from a signed-in session is refused, even if it is the right one, so it can't be changed in account settings. Signing in still works, and this comes back by itself, a little at a time.`,
		],
		footer:
			'If this was not you, someone may have a copy of a session. Choose "Sign out everywhere" in your account settings, which asks for no password. If you have a password, reset it from the sign-in page. Then tell whoever runs this server.',
	});
}

/** To whoever deleted their account, so that someone who did not hears of it. */
export function accountDeletedEmail({ email, reach }: { email: string; reach?: string }): Message {
	return compose({
		reach,
		subject: `Your ${PRODUCT} account was deleted`,
		heading: "Your account was deleted",
		body: [
			`The ${PRODUCT} account for ${email} has been deleted, from a session signed in to it. It cannot be brought back.`,
			"Workspaces you belonged to stay with the people still in them.",
		],
		footer:
			"If this was not you, someone else had your password or a recent session. Tell whoever runs this server.",
	});
}

function compose({
	subject,
	heading,
	body,
	action,
	footer: said,
	reach,
}: {
	subject: string;
	heading: string;
	body: string[];
	/** The button, for a message that asks for something. */
	action?: { label: string; url: string };
	footer: string;
	/** Where whoever runs this server can be reached, for a mail that asks to tell them. */
	reach?: string;
}): Message {
	const footer = reach ? `${said} Whoever runs this server can be reached through ${reach}` : said;
	const link = action ? [`${action.label}: ${action.url}`] : [];
	const text = [...body, ...link, footer, `— ${PRODUCT}`].join("\n\n");
	const button = action
		? `<p style="margin:24px 0"><a href="${escapeHtml(action.url)}" style="display:inline-block;padding:10px 16px;background:#171717;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:600">${escapeHtml(action.label)}</a></p>
<p style="margin:0 0 16px;font-size:13px;color:#525252">Or paste this link into your browser:<br><span style="word-break:break-all">${escapeHtml(action.url)}</span></p>`
		: "";
	const paragraphs = body
		.map((line) => `<p style="margin:0 0 16px">${escapeHtml(line)}</p>`)
		.join("");
	const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escapeHtml(subject)}</title></head>
<body style="margin:0;padding:24px;background:#f5f5f5;color:#171717;font:15px/1.6 -apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif">
<div style="max-width:480px;margin:0 auto;padding:32px;background:#ffffff;border:1px solid #e5e5e5;border-radius:8px">
<p style="margin:0 0 24px;font-size:13px;font-weight:600;color:#525252">${PRODUCT}</p>
<h1 style="margin:0 0 16px;font-size:20px;line-height:1.3">${escapeHtml(heading)}</h1>
${paragraphs}
${button}
<p style="margin:24px 0 0;font-size:13px;color:#737373">${escapeHtml(footer)}</p>
</div>
</body>
</html>`;
	return { subject: oneLine(subject), text, html };
}

function oneLine(value: string): string {
	return value.replace(/\s+/g, " ").trim();
}

function clip(value: string, max: number): string {
	const line = oneLine(value);
	return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

function escapeHtml(value: string): string {
	return value
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&#39;");
}

/** To a workspace's owners and admins, once a day at most, while a mailbox turns mail away (AGT-420). */
export function mailboxFullEmail({
	mailbox,
	workspace,
}: {
	mailbox: string;
	workspace: string;
}): Message {
	return compose({
		subject: `${mailbox} in ${workspace} is full and turns mail away`,
		heading: "A mailbox is full",
		body: [
			`The mailbox ${mailbox} in ${workspace} is full, so mail sent to it is turned away for now. Senders are told to try again later and give up after their own time, usually a few days.`,
			"Delete mail from it, or empty its Trash, to make room. This mail comes again tomorrow if it is still full.",
		],
		footer: "You get this as an owner or admin of the workspace.",
	});
}

/** To a workspace's owners and admins, once, when a webhook has failed every try of a delivery (AGT-420). */
export function webhookFailingEmail({
	host,
	workspace,
	secretLost = false,
}: {
	host: string;
	workspace: string;
	/** Its secret can't be opened, so nothing can be signed and every try fails the same way. */
	secretLost?: boolean;
}): Message {
	return compose({
		subject: `A webhook of ${workspace} to ${host} is failing`,
		heading: "A webhook is failing",
		body: [
			secretLost
				? `A webhook of ${workspace} to ${host} can't send anything: its secret can no longer be read, so no delivery can be signed. Give it a new secret in the workspace's webhook settings and pass the new one to the receiver.`
				: `A webhook of ${workspace} to ${host} did not take a delivery in any of its tries, over about 18 hours. What it should have been told is marked failed in the workspace's webhook settings, where it can be sent again.`,
			"Check that the address answers. This mail comes again for this webhook only after it has taken a delivery and a day has passed, or once its address or secret changes.",
		],
		footer: "You get this as an owner or admin of the workspace.",
	});
}

/** To a workspace's owners and admins, once, when Resend stops passing its mail on. */
export function resendReceivingOffEmail({
	workspace,
	gone,
}: {
	workspace: string;
	/** The webhook was deleted in Resend, rather than switched off. */
	gone: boolean;
}): Message {
	return compose({
		subject: `Mail to ${workspace} through Resend has stopped`,
		heading: "Mail through Resend has stopped",
		body: [
			gone
				? `The webhook Resend uses to pass on mail for ${workspace} was deleted in Resend, so mail to its domains that receive through Resend no longer arrives.`
				: `The webhook Resend uses to pass on mail for ${workspace} is switched off in Resend, so mail to its domains that receive through Resend no longer arrives.`,
			"In the workspace's Domains settings, choose Resend again for the domain to make the webhook again, or switch it back on in Resend. This mail does not come again until mail arrives through Resend again and then stops.",
		],
		footer: "You get this as an owner or admin of the workspace.",
	});
}

/** To a workspace's owners and admins, once, when another workspace proves one of its domains. */
export function domainMovedEmail({
	domain,
	workspace,
}: {
	domain: string;
	workspace: string;
}): Message {
	return compose({
		subject: `${domain} is no longer proved for ${workspace}`,
		heading: "A domain went to another workspace",
		body: [
			`Another workspace on this server proved ${domain}, so it is no longer proved for ${workspace}. Mail to its addresses in ${workspace} is refused from now on.`,
			"If the domain is yours, add its TXT record again in the workspace's Domains settings to prove it back.",
		],
		footer: "You get this as an owner or admin of the workspace.",
	});
}
