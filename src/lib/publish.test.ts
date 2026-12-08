import { describe, it, expect, vi } from "vitest";
import { doPublish, doReversePublish } from "./publish";
import { getEditorEntry } from "./utils";

const info: any = {
	draftAssets: [],
	updatedAssets: [],
	draftEntries: [],
	updatedEntries: [],
};

describe("doPublish error reporting", () => {
	it("records the main entry failure with its parsed reason", async () => {
		const sys = {
			id: "60NHvjiblns1eIKMFCNIAQ",
			type: "Entry",
			space: { sys: { id: "c27ds9epot4n" } },
			environment: { sys: { id: "master" } },
		};
		const err = new Error(
			JSON.stringify({
				status: 422,
				message: "Validation error",
				details: {
					errors: [
						{
							name: "notResolvable",
							link: { sys: { type: "Link", linkType: "Entry", id: "x" } },
							path: ["fields", "body", "es-US"],
						},
					],
				},
			}),
		);
		const sdk: any = {
			entry: { getSys: () => sys, publish: vi.fn().mockRejectedValue(err) },
		};
		const statuses: any[] = [];
		const ok = await doPublish(info, sdk, (s) => statuses.push(s));
		expect(ok).toBe(false);
		const last = statuses[statuses.length - 1];
		expect(last.errors).toBe(1);
		expect(last.errorItems[0].failure.details[0]).toMatchObject({
			field: "body",
			locale: "es-US",
			link: { id: "x" },
		});
	});
});

describe("doPublish when the entry sys cannot be read", () => {
	it("still lists a fallback item so the error count matches the list", async () => {
		const sdk: any = {
			ids: { entry: "abc123", space: "sp1", environment: "master" },
			entry: {
				getSys: () => {
					throw new Error("sys unavailable");
				},
				publish: vi.fn(),
			},
		};
		const statuses: any[] = [];
		const ok = await doPublish(info, sdk, (s) => statuses.push(s));
		expect(ok).toBe(false);
		const last = statuses[statuses.length - 1];
		expect(last.errors).toBe(1);
		expect(last.errorItems).toHaveLength(1);
		expect(last.errored).toHaveLength(1);
		expect(last.errorItems[0].sys).toMatchObject({ type: "Entry", id: "abc123" });
		// the fallback sys is complete enough for the sidebar's editor link (no "/" fallback)
		expect(getEditorEntry(last.errorItems[0].sys)).toBe(
			"https://app.contentful.com/spaces/sp1/environments/master/entries/abc123",
		);
	});
});

describe("doReversePublish aggregation", () => {
	const mkSys = (id: string) => ({
		id,
		type: "Entry",
		space: { sys: { id: "sp" } },
		environment: { sys: { id: "master" } },
	});
	it("keeps earlier failures in the final status when a later root succeeds", async () => {
		const sys = mkSys("comp");
		const sdk: any = {
			entry: {
				getSys: () => sys,
				publish: vi.fn().mockRejectedValue(new Error("Validation error")),
			},
			cma: {
				entry: {
					get: vi.fn().mockResolvedValue({}),
					publish: vi.fn().mockResolvedValue({}),
				},
			},
		};
		const statuses: any[] = [];
		const ok = await doReversePublish(
			info,
			[{ entry: { sys: mkSys("page") }, safe: true } as any],
			sdk,
			(s) => statuses.push(s),
		);
		expect(ok).toBe(false);
		const last = statuses[statuses.length - 1];
		expect(last.errors).toBe(1);
		expect(last.errorItems[0].sys.id).toBe("comp");
		expect(last.errorItems[0].failure.message).toBe("Validation error");
	});
});
