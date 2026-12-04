import {
	constants,
	createCipheriv,
	createDecipheriv,
	createPrivateKey,
	createPublicKey,
	privateDecrypt,
	publicEncrypt,
	randomBytes,
} from "node:crypto";
import { link, open, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { ExportError, MAX_ARCHIVE_BYTES, validateArchive } from "./source.mjs";

const AAD = Buffer.from("gateweave-agentic-inbox-source:v1:rsa-oaep-sha256:aes-256-gcm");
const MAX_CIPHERTEXT_BASE64 = 4 * Math.ceil(MAX_ARCHIVE_BYTES / 3);
export const MAX_ENVELOPE_BYTES = MAX_CIPHERTEXT_BASE64 + 64 * 1024;
const fail = (code) => {
	throw new ExportError(code);
};

export function encryptArchive(archive, publicPem) {
	let publicKey;
	try {
		if (!/^-----BEGIN (RSA )?PUBLIC KEY-----/.test(publicPem.trim())) fail("PUBLIC_KEY_INVALID");
		publicKey = createPublicKey(publicPem);
	} catch {
		fail("PUBLIC_KEY_INVALID");
	}
	if (
		publicKey.asymmetricKeyType !== "rsa" ||
		(publicKey.asymmetricKeyDetails?.modulusLength ?? 0) < 3072
	)
		fail("PUBLIC_KEY_INVALID");
	const plaintext = Buffer.from(JSON.stringify(archive));
	if (plaintext.length > MAX_ARCHIVE_BYTES) {
		plaintext.fill(0);
		fail("SIZE_LIMIT");
	}
	const key = randomBytes(32);
	try {
		const nonce = randomBytes(12);
		const cipher = createCipheriv("aes-256-gcm", key, nonce);
		cipher.setAAD(AAD);
		const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
		const wrapped = publicEncrypt(
			{ key: publicKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" },
			key,
		);
		return {
			format: "gateweave-agentic-inbox-envelope",
			version: 1,
			protection: "RSA-OAEP-SHA256+AES-256-GCM",
			wrappedKey: wrapped.toString("base64"),
			nonce: nonce.toString("base64"),
			tag: cipher.getAuthTag().toString("base64"),
			ciphertext: ciphertext.toString("base64"),
		};
	} finally {
		key.fill(0);
		plaintext.fill(0);
	}
}

export function decryptArchive(envelope, privatePem) {
	let key;
	let plaintext;
	try {
		if (
			envelope?.format !== "gateweave-agentic-inbox-envelope" ||
			envelope.version !== 1 ||
			envelope.protection !== "RSA-OAEP-SHA256+AES-256-GCM" ||
			typeof envelope.ciphertext !== "string" ||
			envelope.ciphertext.length > MAX_CIPHERTEXT_BASE64 ||
			typeof envelope.wrappedKey !== "string" ||
			envelope.wrappedKey.length > 64 * 1024
		)
			fail("ENVELOPE_INVALID");
		const privateKey = createPrivateKey(privatePem);
		if (
			privateKey.asymmetricKeyType !== "rsa" ||
			(privateKey.asymmetricKeyDetails?.modulusLength ?? 0) < 3072
		)
			fail("ENVELOPE_INVALID");
		key = privateDecrypt(
			{ key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" },
			Buffer.from(envelope.wrappedKey, "base64"),
		);
		const nonce = Buffer.from(envelope.nonce, "base64");
		const tag = Buffer.from(envelope.tag, "base64");
		if (key.length !== 32 || nonce.length !== 12 || tag.length !== 16) fail("ENVELOPE_INVALID");
		const decipher = createDecipheriv("aes-256-gcm", key, nonce);
		decipher.setAAD(AAD);
		decipher.setAuthTag(tag);
		plaintext = Buffer.concat([
			decipher.update(Buffer.from(envelope.ciphertext, "base64")),
			decipher.final(),
		]);
		return JSON.parse(plaintext.toString("utf8"));
	} catch {
		fail("VERIFY_FAILED");
	} finally {
		key?.fill(0);
		plaintext?.fill(0);
	}
}

export function verifyEnvelope(envelope, privatePem) {
	try {
		return validateArchive(decryptArchive(envelope, privatePem));
	} catch {
		fail("VERIFY_FAILED");
	}
}

export async function publishExclusive(filename, envelope) {
	const temp = join(
		dirname(filename),
		`.${basename(filename)}.${randomBytes(12).toString("hex")}.tmp`,
	);
	let handle;
	let created = false;
	try {
		handle = await open(temp, "wx", 0o600);
		created = true;
		await handle.writeFile(JSON.stringify(envelope));
		await handle.sync();
		await handle.close();
		handle = undefined;
		// A hard link publishes the complete ciphertext without replacing an existing file.
		await link(temp, filename);
		await unlink(temp).catch(() => {});
	} catch (error) {
		await handle?.close().catch(() => {});
		if (created) await unlink(temp).catch(() => {});
		fail(error?.code === "EEXIST" ? "OUTPUT_EXISTS" : "OUTPUT_FAILED");
	}
}
