/**
 * Reads for Gateweave Backup (docs/architecture.md, "Backups"). A backup dumps a Durable Object's
 * SQLite, a mailbox's or a workspace's webhooks, by sending the SELECTs of its dump, and they run
 * here together, in one transaction that is always rolled back: they see one moment, and nothing
 * they run can change the object. Only reads get in, one statement each, as a second guard.
 */
import * as v from "valibot";
import { expectedType, notMatching, tooBig, tooSmall, zodErrorMessage } from "../lib/zod-words";

const READ = /^\s*(?:SELECT\b|PRAGMA\s+table_(?:list|info|xinfo)\b)/i;

const statement = v.pipe(
	v.string(expectedType("string")),
	v.maxCodePoints(100_000, tooBig(100_000, "characters")),
	v.regex(READ, "A backup only reads: SELECT, or PRAGMA table_list, table_info or table_xinfo."),
	v.check((sql) => !sql.includes(";"), "One statement at a time."),
);

/**
 * Statements as a backup sends them. A refusal's first words land in the backup's catalog, so they are
 * zod's, in zod's order (AGT-391): the length of the list before any statement in it, then each
 * statement in turn. Valibot would judge the statements first.
 */
export const backupStatements = v.pipe(
	v.array(v.unknown(), expectedType("array")),
	v.minLength(1, tooSmall(1, "items")),
	v.maxLength(1000, tooBig(1000, "items")),
	v.rawTransform(({ dataset, addIssue, NEVER }) => {
		const read: string[] = [];
		dataset.value.forEach((given, key) => {
			const parsed = v.safeParse(statement, given);
			if (parsed.success) read.push(parsed.output);
			else {
				const path = [
					{ type: "array", origin: "value", input: dataset.value, key, value: given },
				] as const;
				for (const issue of parsed.issues) addIssue({ message: issue.message, path: [...path] });
			}
		});
		return dataset.issues ? NEVER : read;
	}),
);

/** A workspace's or a mailbox's id, as a backup's file name can hold it. */
export const PART = /^[A-Za-z0-9_-]{1,64}$/;

const cursorSchema = v.pipe(v.string(expectedType("string")), v.regex(PART, notMatching(PART)));

/** A workspace's id as `Backup.objects` takes it back for its next page, or it throws. */
export function cursorAfter(cursor: unknown): string {
	const parsed = v.safeParse(cursorSchema, cursor);
	if (parsed.success) return parsed.output;
	// What zod's parse threw, word for word: the backup that sent the cursor reads it (AGT-391).
	const [issue] = parsed.issues;
	const zodIssue =
		issue.type === "string"
			? { expected: "string", code: "invalid_type", path: [], message: issue.message }
			: {
					origin: "string",
					code: "invalid_format",
					format: "regex",
					pattern: String(PART),
					path: [],
					message: issue.message,
				};
	throw new Error(zodErrorMessage([zodIssue]));
}

export type BackupRow = Record<string, SqlStorageValue>;

class RollBack extends Error {}

/** Runs the statements together and rolls back whatever they did, returning each one's rows. */
export function readRolledBack(storage: DurableObjectStorage, statements: string[]): BackupRow[][] {
	let rows: BackupRow[][] = [];
	try {
		storage.transactionSync(() => {
			rows = statements.map((sql) => storage.sql.exec<BackupRow>(sql).toArray());
			throw new RollBack();
		});
	} catch (error) {
		if (!(error instanceof RollBack)) throw error;
	}
	return rows;
}

/**
 * Reads for a backup: statements from outside, checked first. A refusal says why, never what was
 * sent, since its message lands in the backup's catalog.
 */
export function readForBackup(storage: DurableObjectStorage, statements: unknown): BackupRow[][] {
	const parsed = v.safeParse(backupStatements, statements);
	if (!parsed.success) {
		const reason = parsed.issues[0]?.message ?? "Not a list of statements.";
		throw new Error(`The object refused the backup's read. ${reason}`);
	}
	return readRolledBack(storage, parsed.output);
}
