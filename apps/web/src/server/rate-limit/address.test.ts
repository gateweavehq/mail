import { describe, expect, it } from "vitest";
import { plainAddress } from "./address";

describe("plainAddress", () => {
	it("is lower case, without a tag, and for Gmail without dots", () => {
		expect(plainAddress(" Ada.L+news@Example.org ")).toBe("ada.l@example.org");
		expect(plainAddress("a.d.a+x@gmail.com")).toBe("ada@gmail.com");
		expect(plainAddress("A.da@googlemail.com")).toBe("ada@gmail.com");
		expect(plainAddress("+x@example.org")).toBe("+x@example.org");
	});
});
