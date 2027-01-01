import { expect } from "vitest";
import type { startMail } from "./mail-worker";

type Mail = Awaited<ReturnType<typeof startMail>>;

let clients = 0;

/** Signs up a new person, from an address of their own so sign-up limits stay out of the way. */
export async function signUp(mail: Mail, origin: string, name: string) {
	const headers = {
		"content-type": "application/json",
		origin,
		"cf-connecting-ip": `203.0.113.${++clients}`,
	};
	const response = await mail.fetch(`${origin}/api/auth/sign-up/email`, {
		method: "POST",
		headers,
		body: JSON.stringify({ name, email: `${name}@example.com`, password: "a-long-password" }),
	});
	expect(response.status).toBe(200);
	const { user } = (await response.json()) as { user: { id: string } };
	const cookie = response.headers
		.getSetCookie()
		.map((header) => header.split(";")[0])
		.join("; ");
	return { userId: user.id, headers: { ...headers, cookie } };
}

/** Creates a workspace as the person whose headers these are. Returns its id. */
export async function createWorkspace(
	mail: Mail,
	origin: string,
	headers: Record<string, string>,
	slug: string,
) {
	const create = (as: Record<string, string>) =>
		mail.fetch(`${origin}/api/auth/organization/create`, {
			method: "POST",
			headers: as,
			body: JSON.stringify({ name: slug, slug }),
		});
	let response = await create(headers);
	// A file that needs more workspaces than one person may own puts those they have aside while the
	// next is made. No account is made for it, which would send an email the tests count.
	if (response.status === 403) {
		const session = await mail.fetch(`${origin}/api/auth/get-session`, { headers });
		const { user } = (await session.json()) as { user: { id: string } };
		const aside = `aside-${slug}`;
		await mail.db
			.prepare(
				"INSERT INTO user (id, name, email, email_verified, created_at, updated_at) VALUES (?1, ?1, ?1, 0, 0, 0)",
			)
			.bind(aside)
			.run();
		const move = (from: string, to: string) =>
			mail.db.prepare("UPDATE member SET user_id = ?2 WHERE user_id = ?1").bind(from, to).run();
		await move(user.id, aside);
		// From another address: the refused try counted against this one's.
		response = await create({ ...headers, "cf-connecting-ip": `192.0.2.${++clients % 250}` });
		await move(aside, user.id);
	}
	expect(response.status).toBe(200);
	return ((await response.json()) as { id: string }).id;
}
