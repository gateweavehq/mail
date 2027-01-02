import { existsSync, statSync } from "node:fs";
import { BaseSequencer, type TestSpecification } from "vitest/node";

/**
 * Orders worker tests by the cost of their whole suite. A shard entry is only a few lines, while
 * the tests live in its kit; Vitest's file-size fallback would otherwise start every shard last.
 */
export default class MailSequencer extends BaseSequencer {
	override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
		const sorted = await super.sort(files);
		return [...sorted].sort((a, b) => {
			if (a.project.name !== b.project.name) return a.project.name < b.project.name ? -1 : 1;
			return weight(b) - weight(a);
		});
	}
}

function weight(specification: TestSpecification): number {
	const path = specification.moduleId;
	const shard = /^(.*)-\d+\.test\.ts$/.exec(path)?.[1];
	const kit = shard ? `${shard}-kit.ts` : undefined;
	return size(kit && existsSync(kit) ? kit : path);
}

function size(path: string): number {
	try {
		return statSync(path).size;
	} catch {
		return 0;
	}
}
