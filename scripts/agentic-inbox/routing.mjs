import { isDeepStrictEqual } from "node:util";
import { ExportError } from "./source.mjs";

const cloudflareId = /^[a-f0-9]{32}$/;
const domainName = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;
const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const validId = (value) => typeof value === "string" && cloudflareId.test(value);
const utcTime = (value) =>
	typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(value)
		? Date.parse(value)
		: Number.NaN;

function validRule(rule, { priorityOptional = false } = {}) {
	const typed = (part) => record(part) && typeof part.type === "string" && part.type.length > 0;
	return (
		record(rule) &&
		validId(rule.id) &&
		typeof rule.enabled === "boolean" &&
		// The catch-all read has no priority; when present it must still be an integer.
		((priorityOptional && rule.priority === undefined) || Number.isSafeInteger(rule.priority)) &&
		Array.isArray(rule.matchers) &&
		rule.matchers.length > 0 &&
		rule.matchers.every(typed) &&
		Array.isArray(rule.actions) &&
		rule.actions.length > 0 &&
		rule.actions.every(typed)
	);
}

function snapshotRules(snapshot) {
	const ids = new Set();
	const rules = new Map();
	if (
		!validRule(snapshot.catchAll, { priorityOptional: true }) ||
		!snapshot.catchAll.matchers.some((matcher) => matcher.type === "all") ||
		!Array.isArray(snapshot.rules)
	)
		throw new ExportError("ROUTING_SNAPSHOT_INVALID");

	for (const rule of snapshot.rules) {
		const isCatchAll = record(rule) && rule.id === snapshot.catchAll.id;
		if (!validRule(rule, { priorityOptional: isCatchAll }) || ids.has(rule.id))
			throw new ExportError("ROUTING_SNAPSHOT_INVALID");
		ids.add(rule.id);
		if (rule.id === snapshot.catchAll.id) {
			if (!isDeepStrictEqual(rule, snapshot.catchAll))
				throw new ExportError("ROUTING_SNAPSHOT_INVALID");
		} else {
			if (rule.matchers.some((matcher) => matcher.type === "all"))
				throw new ExportError("ROUTING_SNAPSHOT_INVALID");
			rules.set(rule.id, rule);
		}
	}
	return rules;
}

function exactRecipient(matcher, domain) {
	if (matcher?.type !== "literal" || matcher.field !== "to" || typeof matcher.value !== "string")
		return null;
	const parts = matcher.value.toLowerCase().split("@");
	return parts.length === 2 && parts[0] && !/\s/.test(parts[0]) && parts[1] === domain
		? matcher.value.toLowerCase()
		: null;
}

/** Validate a saved metadata diff against a separately reviewed cutover plan. */
export function verifyRouting(before, after, plan) {
	if (
		!record(plan) ||
		Object.keys(plan).sort().join(",") !== "domain,ruleIds,worker,zoneId" ||
		typeof plan.domain !== "string" ||
		!domainName.test(plan.domain) ||
		!validId(plan.zoneId) ||
		typeof plan.worker !== "string" ||
		!plan.worker ||
		/\s/.test(plan.worker) ||
		!Array.isArray(plan.ruleIds) ||
		!plan.ruleIds.length ||
		!plan.ruleIds.every(validId)
	)
		throw new ExportError("ROUTING_PLAN_INVALID");
	const planned = new Set(plan.ruleIds);
	if (planned.size !== plan.ruleIds.length) throw new ExportError("ROUTING_PLAN_INVALID");

	for (const snapshot of [before, after]) {
		if (snapshot?.domain !== plan.domain || snapshot?.zoneId !== plan.zoneId)
			throw new ExportError("ROUTING_SCOPE_MISMATCH");
	}
	if (!(utcTime(after.readAt) > utcTime(before.readAt)))
		throw new ExportError("ROUTING_SNAPSHOT_INVALID");
	const original = snapshotRules(before);
	const current = snapshotRules(after);
	if (!isDeepStrictEqual(before.catchAll, after.catchAll))
		throw new ExportError("ROUTING_CATCH_ALL_CHANGED");
	if (
		original.size !== current.size ||
		[...original.keys()].some((id) => !current.has(id)) ||
		[...planned].some((id) => !original.has(id))
	)
		throw new ExportError("ROUTING_RULE_SET_CHANGED");

	const claimedRecipients = new Set();
	for (const id of planned) {
		const rule = original.get(id);
		const recipient = rule.matchers.length === 1 && exactRecipient(rule.matchers[0], plan.domain);
		const action = rule.actions[0];
		if (
			!rule.enabled ||
			!recipient ||
			claimedRecipients.has(recipient) ||
			rule.actions.length !== 1 ||
			action?.type !== "worker" ||
			!Array.isArray(action.value) ||
			action.value.length !== 1 ||
			typeof action.value[0] !== "string" ||
			!action.value[0] ||
			action.value[0] === plan.worker ||
			!isDeepStrictEqual(current.get(id), {
				...rule,
				actions: [{ ...action, value: [plan.worker] }],
			})
		)
			throw new ExportError("ROUTING_PLANNED_RULE_MISMATCH");
		claimedRecipients.add(recipient);
	}
	for (const [id, rule] of original) {
		if (planned.has(id)) continue;
		if (!isDeepStrictEqual(rule, current.get(id)))
			throw new ExportError("ROUTING_UNPLANNED_RULE_CHANGED");
		if (
			rule.enabled &&
			rule.matchers.some((matcher) => claimedRecipients.has(exactRecipient(matcher, plan.domain)))
		)
			throw new ExportError("ROUTING_RECIPIENT_AMBIGUOUS");
	}
	return {
		state: "routing_cutover_verified",
		changed: planned.size,
		untouched: original.size - planned.size,
		catchAllUnchanged: true,
	};
}
