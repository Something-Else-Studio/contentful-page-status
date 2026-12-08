import { describe, it, expect } from "vitest";
import {
	parsePublishError,
	describePublishDetail,
	linkTargetUrl,
} from "./publishError";
import { getLinksFromEntry } from "./utils";

// Shape of the real BrightLife Kids failure (entry 60NHvjiblns1eIKMFCNIAQ): body links
// to entries from another space in en-US and es-US.
const body = {
	status: 422,
	statusText: "Unprocessable Entity",
	message: "Validation error",
	details: {
		errors: [
			{
				name: "notResolvable",
				link: { type: "Link", linkType: "Entry", id: "3k2UtawmPiUdDb3OTnCsoV" },
				path: ["fields", "body", "en-US", "content", 2, "data", "target"],
			},
			{
				name: "notResolvable",
				link: { sys: { type: "Link", linkType: "Entry", id: "6UQuEhHOiqdQbKbh0rHjyQ" } },
				path: ["fields", "body", "es-US", "content", 0, "data", "target"],
			},
		],
	},
	sys: { type: "Error", id: "UnresolvedLinks" },
	requestId: "req-1",
};

describe("parsePublishError", () => {
	it("parses a CMA error whose message is a JSON string", () => {
		const f = parsePublishError(new Error(JSON.stringify(body)));
		expect(f.message).toBe("Validation error");
		expect(f.status).toBe(422);
		expect(f.code).toBe("UnresolvedLinks");
		expect(f.requestId).toBe("req-1");
		expect(f.details).toHaveLength(2);
		expect(f.details[0]).toMatchObject({
			name: "notResolvable",
			field: "body",
			locale: "en-US",
			link: { id: "3k2UtawmPiUdDb3OTnCsoV", linkType: "Entry" },
		});
		expect(f.details[1]).toMatchObject({
			locale: "es-US",
			link: { id: "6UQuEhHOiqdQbKbh0rHjyQ", linkType: "Entry" },
		});
	});

	it("parses App SDK style errors carrying details/data directly", () => {
		const f = parsePublishError({ message: "x", data: body });
		expect(f.details).toHaveLength(2);
		expect(parsePublishError({ error: body }).details).toHaveLength(2);
	});

	it("falls back to plain messages", () => {
		expect(parsePublishError(new Error("boom")).message).toBe("boom");
		expect(parsePublishError("nope").message).toBe("nope");
		expect(parsePublishError(undefined).details).toEqual([]);
	});

	it("describes details with field and locale", () => {
		const f = parsePublishError(new Error(JSON.stringify(body)));
		const text = describePublishDetail(f.details[1]);
		expect(text).toContain("Entry 6UQuEhHOiqdQbKbh0rHjyQ");
		expect(text).toContain('field "body"');
		expect(text).toContain("locale es-US");
	});

	it("builds editor links for link targets", () => {
		const url = linkTargetUrl(
			{ id: "abc", linkType: "Entry" },
			{ space: { sys: { id: "sp" } }, environment: { sys: { id: "master" } } },
		);
		expect(url).toBe("https://app.contentful.com/spaces/sp/environments/master/entries/abc");
		expect(linkTargetUrl({ id: "a", linkType: "Environment" }, {
			space: { sys: { id: "sp" } }, environment: { sys: { id: "m" } },
		})).toBeUndefined();
	});
});

describe("getLinksFromEntry", () => {
	it("finds rich-text links in every locale with field + locale", () => {
		const rt = (id: string) => ({
			nodeType: "document",
			content: [
				{
					nodeType: "embedded-entry-block",
					data: { target: { sys: { type: "Link", linkType: "Entry", id } } },
				},
			],
		});
		const links = getLinksFromEntry({
			fields: {
				body: { "en-US": rt("a"), "es-US": rt("b") },
				hero: { "en-US": { sys: { type: "Link", linkType: "Asset", id: "img" } } },
			},
		} as any);
		expect(links).toEqual([
			{ type: "Entry", id: "a", field: "body", locale: "en-US" },
			{ type: "Entry", id: "b", field: "body", locale: "es-US" },
			{ type: "Asset", id: "img", field: "hero", locale: "en-US" },
		]);
	});
});
