import {
	afterAll as baseAfterAll,
	afterEach as baseAfterEach,
	beforeAll as baseBeforeAll,
	beforeEach as baseBeforeEach,
	describe as baseDescribe,
	it as baseIt,
} from "vitest";

type TestApi = {
	afterAll: typeof baseAfterAll;
	afterEach: typeof baseAfterEach;
	beforeAll: typeof baseBeforeAll;
	beforeEach: typeof baseBeforeEach;
	describe: typeof baseDescribe;
	it: typeof baseIt;
};

type TestNode = {
	type: "test";
	title: string;
	args: unknown[];
	cases?: unknown;
	ordinal: number;
};

type HookNode = {
	type: "hook";
	hook: "afterAll" | "afterEach" | "beforeAll" | "beforeEach";
	args: unknown[];
};

type SuiteNode = {
	type: "suite";
	title: string;
	children: Node[];
};

type Node = TestNode | SuiteNode | HookNode;

const callIt = baseIt as unknown as (title: string, ...args: unknown[]) => void;
const callItEach = baseIt.each as unknown as (
	cases: unknown,
) => (title: string, ...args: unknown[]) => void;
const callDescribe = baseDescribe as unknown as (title: string, body: () => void) => void;
const callHook = {
	afterAll: baseAfterAll as unknown as (...args: unknown[]) => void,
	afterEach: baseAfterEach as unknown as (...args: unknown[]) => void,
	beforeAll: baseBeforeAll as unknown as (...args: unknown[]) => void,
	beforeEach: baseBeforeEach as unknown as (...args: unknown[]) => void,
};

/**
 * Registers a deterministic share of the tests a kit declares. Tests are first collected, so a
 * suite whose tests all belong to other shards is never registered as empty. Hooks declared inside
 * a suite are emitted with it, so their setup still runs before that suite's selected tests.
 */
export function shardTests(shard: number, count: number, declare: (api: TestApi) => void) {
	if (!Number.isInteger(shard) || shard < 0 || shard >= count)
		throw new Error(`shard ${shard} is outside ${count}`);
	const root: SuiteNode = { type: "suite", title: "", children: [] };
	const stack = [root];
	let tests = 0;
	const recordTest = (title: string, args: unknown[], cases?: unknown) => {
		if (cases !== undefined && !Array.isArray(cases))
			throw new Error("only an array of cases is supported in a sharded kit");
		stack[stack.length - 1]?.children.push({ type: "test", title, args, cases, ordinal: tests++ });
	};
	const it = Object.assign((title: string, ...args: unknown[]) => recordTest(title, args), {
		each:
			(cases: unknown) =>
			(title: string, ...args: unknown[]) =>
				recordTest(title, args, cases),
	}) as typeof baseIt;
	const hook =
		(name: HookNode["hook"]) =>
		(...args: unknown[]) => {
			stack[stack.length - 1]?.children.push({ type: "hook", hook: name, args });
		};
	const describe = Object.assign(
		(title: string, body: () => void) => {
			const node: SuiteNode = { type: "suite", title, children: [] };
			stack[stack.length - 1]?.children.push(node);
			stack.push(node);
			body();
			stack.pop();
		},
		{
			each: () => {
				throw new Error("describe.each is not supported in a sharded kit");
			},
		},
	) as unknown as typeof baseDescribe;

	declare({
		afterAll: hook("afterAll") as typeof baseAfterAll,
		afterEach: hook("afterEach") as typeof baseAfterEach,
		beforeAll: hook("beforeAll") as typeof baseBeforeAll,
		beforeEach: hook("beforeEach") as typeof baseBeforeEach,
		describe,
		it,
	});
	if (stack.length !== 1) throw new Error("a sharded suite was left open");

	// Plain tests go around in declaration order, which keeps clusters of slow tests from landing
	// in one shard by an unlucky hash. Parameterized cases go around too, so every shard takes a
	// share of one `it.each` instead of one shard paying for all of its cases.
	const casesOf = (test: TestNode) =>
		test.cases === undefined
			? undefined
			: (test.cases as unknown[]).filter((_, index) => index % count === shard);
	const include = (test: TestNode) =>
		test.cases === undefined ? test.ordinal % count === shard : (casesOf(test)?.length ?? 0) > 0;
	const hasTests = (node: SuiteNode, path: string): boolean =>
		node.children.some((child) => {
			if (child.type === "hook") return false;
			return child.type === "test" ? include(child) : hasTests(child, `${path}${child.title} > `);
		});
	const emit = (node: SuiteNode, path: string) => {
		if (!hasTests(node, path)) return;
		callDescribe(node.title, () => {
			for (const child of node.children) {
				if (child.type === "hook") {
					callHook[child.hook](...child.args);
				} else if (child.type === "test") {
					if (include(child)) {
						if (child.cases === undefined) callIt(child.title, ...child.args);
						else callItEach.call(baseIt, casesOf(child))(child.title, ...child.args);
					}
				} else {
					emit(child, `${path}${child.title} > `);
				}
			}
		});
	};
	for (const child of root.children) {
		if (child.type === "suite") emit(child, `${child.title} > `);
		else if (child.type === "hook") callHook[child.hook](...child.args);
		else if (include(child)) {
			if (child.cases === undefined) callIt(child.title, ...child.args);
			else callItEach.call(baseIt, casesOf(child))(child.title, ...child.args);
		}
	}
}
