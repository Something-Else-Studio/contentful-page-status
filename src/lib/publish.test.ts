import { describe, it, expect, vi } from "vitest";
import { doPublish } from "./publish";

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
