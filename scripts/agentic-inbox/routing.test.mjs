import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { verifyRouting } from "./routing.mjs";

const domain = "example.test";
const zoneId = "1".repeat(32);
const target = "new-worker";
const customer = "2".repeat(32);
const canary = "3".repeat(32);
const catchId = "4".repeat(32);

function fixture() {
	const catchAll = {
		id: catchId,
		enabled: true,
		matchers: [{ type: "all" }],
		actions: [{ type: "forward", value: ["private-forward@example.test"] }],
	};
	const literal = (id, recipient, worker) => ({
		id,
		enabled: true,
		priority: 0,
		matchers: [{ type: "literal", field: "to", value: recipient }],
		actions: [{ type: "worker", value: [worker] }],
	});
	const before = {
		domain,
		zoneId,
		readAt: "2026-12-11T13:00:00Z",
		rules: [
			literal(customer, "private-customer@example.test", "old-worker"),
			literal(canary, "private-canary@example.test", target),
			catchAll,
		],
		catchAll,
	};
	const after = structuredClone(before);
	after.readAt = "2026-12-11T13:10:00Z";
	after.rules[0].actions[0].value[0] = target;
	return { before, after, plan: { domain, zoneId, worker: target, ruleIds: [customer] } };
}

test("verifies the approved worker change and ignores rule order", () => {
	const { before, after, plan } = fixture();
	after.rules.reverse();
	assert.deepEqual(verifyRouting(before, after, plan), {
		state: "routing_cutover_verified",
		changed: 1,
		untouched: 1,
		catchAllUnchanged: true,
	});
	after.rules = after.rules.filter((rule) => rule.id !== catchId);
	assert.equal(verifyRouting(before, after, plan).catchAllUnchanged, true);
});

test("refuses contradictory metadata and changes outside the approved worker action", () => {
	for (const [mutate, code] of [
		[
			({ after }) => {
				after.zoneId = "0".repeat(32);
			},
			"ROUTING_SCOPE_MISMATCH",
		],
		[
			({ before, after }) => {
				after.readAt = before.readAt;
			},
			"ROUTING_SNAPSHOT_INVALID",
		],
		[
			({ after }) => {
				after.rules.push(after.rules[0]);
			},
			"ROUTING_SNAPSHOT_INVALID",
		],
		[
			({ after }) => {
				after.rules.pop();
				after.rules.pop();
			},
			"ROUTING_RULE_SET_CHANGED",
		],
		[
			({ after }) => {
				after.rules[1].priority += 1;
			},
			"ROUTING_UNPLANNED_RULE_CHANGED",
		],
		[
			({ after }) => {
				after.rules[0].enabled = false;
			},
			"ROUTING_PLANNED_RULE_MISMATCH",
		],
		[
			({ after }) => {
				after.rules[0].matchers[0].value = "wrong@example.test";
			},
			"ROUTING_PLANNED_RULE_MISMATCH",
		],
		[
			({ after }) => {
				after.rules[0].actions[0].value[0] = "third-worker";
			},
			"ROUTING_PLANNED_RULE_MISMATCH",
		],
		[
			({ after }) => {
				after.catchAll.enabled = false;
			},
			"ROUTING_CATCH_ALL_CHANGED",
		],
		[
			({ before, after }) => {
				after.rules[1].matchers[0].value = before.rules[1].matchers[0].value =
					before.rules[0].matchers[0].value;
			},
			"ROUTING_RECIPIENT_AMBIGUOUS",
		],
	]) {
		const input = fixture();
		mutate(input);
		assert.throws(() => verifyRouting(input.before, input.after, input.plan), { code });
	}
});

test("the CLI prints only counts and fails closed before touching any provider", () => {
	const folder = mkdtempSync(join(tmpdir(), "mail-routing-"));
	try {
		const input = fixture();
		const run = () => {
			for (const [name, data] of Object.entries(input))
				writeFileSync(join(folder, name), JSON.stringify(data));
			return spawnSync(
				process.execPath,
				[
					fileURLToPath(new URL("./cli.mjs", import.meta.url)),
					"verify-routing",
					"--before",
					join(folder, "before"),
					"--after",
					join(folder, "after"),
					"--plan",
					join(folder, "plan"),
				],
				{ encoding: "utf8" },
			);
		};
		const approved = run();
		assert.equal(approved.status, 0, approved.stderr);
		assert.deepEqual(JSON.parse(approved.stdout), {
			state: "routing_cutover_verified",
			changed: 1,
			untouched: 1,
			catchAllUnchanged: true,
		});
		input.after.rules[0].actions[0].value[0] = "third-worker";
		const refused = run();
		assert.equal(refused.status, 1);
		assert.equal(refused.stdout, "");
		assert.deepEqual(JSON.parse(refused.stderr), {
			state: "failed",
			code: "ROUTING_PLANNED_RULE_MISMATCH",
		});
	} finally {
		rmSync(folder, { recursive: true, force: true });
	}
});

test("accepts the raw catch-all read, which has no priority", () => {
	const { before, after, plan } = fixture();
	assert.equal(before.catchAll.priority, undefined);
	assert.equal(verifyRouting(before, after, plan).state, "routing_cutover_verified");
});

test("still refuses a malformed priority on the catch-all or any rule", () => {
	for (const mutate of [
		(snapshot) => {
			snapshot.catchAll.priority = 1.5;
		},
		(snapshot) => {
			delete snapshot.rules[0].priority;
		},
		(snapshot) => {
			snapshot.rules[1].priority = "0";
		},
	]) {
		const { before, after, plan } = fixture();
		mutate(before);
		mutate(after);
		assert.throws(() => verifyRouting(before, after, plan), { code: "ROUTING_SNAPSHOT_INVALID" });
	}
});
