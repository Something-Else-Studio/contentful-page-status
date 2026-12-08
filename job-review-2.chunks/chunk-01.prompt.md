Review this pull request. The diff is the whole change. Do not use tools. Do not clone. Do not comment, post, approve, request changes, or merge.

Repo: Something-Else-Studio/contentful-page-status
PR: 2
Head: 30e27a24c2e36f62f3ba8215c92c2764c389d59d

Format: line 1 of the review must be exactly `## Code review of 30e27a24c2e36f62f3ba8215c92c2764c389d59d`; line 2 must be exactly one of these and nothing else on that line:
Verdict: PASS
Verdict: NITS
Verdict: FAIL
Then a blank line and the review text. Do not repeat the Verdict line elsewhere.

PASS means no functional issue. NITS means only minor notes. FAIL means a real defect.

## Brief excerpt
Page status app showed only 'fails' when publish was rejected. Cause: publish.ts swallowed errors (`catch {}`), main-entry failures were counted but never listed, the UI flipped to Idle right after a failed publish, and the pre-scan ignored Rich Text links and non-en-US locales so unresolvable links (BrightLife Kids 60NHvjiblns1eIKMFCNIAQ -> Brightline entries) weren't flagged.

Changes: parsePublishError (+tests with the known-case shape), errorItems in publish status, failure stays on the Publishing note, getLinksFromEntry covers all locales + Rich Text with field/locale, docs updated. Repo has no dev branch, so base is main. Not merged; shipping needs an app bundle upload (Nick's go).

## Diff
diff --git a/CLAUDE.md b/CLAUDE.md
index ffe02f5..34e17fe 100644
--- a/CLAUDE.md
+++ b/CLAUDE.md
@@ -38,7 +38,8 @@ The app's main purpose is to:
 │ │ ├── debug.ts           # debugLog/debugError gated by DEBUG_ENABLED; logError always on for operational failures
 │ │ ├── utils.ts           # Pure helpers: ROOT_CONTENT_TYPES, getEntryLabel, getEditorEntry, etc.
 │ │ ├── references.ts      # Fetch logic: fetchReferencesIteratively, fetchUpstreamRoots, buildReferenceInformation, cache
-│ │ └── publish.ts         # Publish orchestration: doPublish, doReversePublish
+│ │ ├── publish.ts         # Publish orchestration: doPublish, doReversePublish
+│ │ └── publishError.ts    # parsePublishError: CMA/App SDK/bulk-action errors -> message + per-field/locale link details
 │ ├── locations/
 │ │ ├── Sidebar.tsx        # React component only (~300 lines)
 │ │ └── ConfigScreen.tsx   # App configuration screen (allows customizing ROOT_CONTENT_TYPES via installation parameters)
@@ -208,12 +209,15 @@ await sdk.cma.scheduledAction.create({
 
 The app handles several error scenarios:
 - Missing references (shows as named blocking errors in UI); unpublished/archived linked pages and duplicate slugs (non-blocking warnings)
-- Publishing failures (e.g. VersionMismatch 409 from stale `sys.version` on CMA publish, or other errors) — caught per-item, shown live in the Publishing progress Note (with list of errored ids + a Refresh recovery button), and the promise always settles so the UI returns to the Idle "Publish complete. Refresh to check status." note (never stuck). Cache is cleared and fresh entity GETs are done immediately before publish to mitigate.
+- Publishing failures (e.g. VersionMismatch 409 from stale `sys.version` on CMA publish, or other errors) — caught per-item, shown live in the Publishing progress Note (with list of errored ids + a Refresh recovery button), and the promise always settles: on success the UI returns to the Idle "Publish complete. Refresh to check status." note; on failure it stays on the Publishing note (reasons + Refresh button) until the user clicks Refresh. Cache is cleared and fresh entity GETs are done immediately before publish to mitigate.
 - API rate limits (should implement retry logic if needed)
 
 When an entry or asset is reported as missing or inaccessible, the app tracks which entry (and content type) referenced it. "Entry not found" and "Missing asset" console messages include this referrer info (e.g. `Entry not found: <id> (referenced from: Entry <refId> [contentType])`) so you can locate the broken reference. The same referrer data is attached to the error object as `details.referrers` for potential UI use.
 
-Publish-time errors such as `VersionMismatch` (HTTP 409 with `X-Contentful-Version` header) are logged via `logError` (always on) and surfaced in the in-progress UI; they no longer leave the sidebar stuck because the publish promise is always settled back to Idle and the references cache + pre-publish GETs protect against the common stale-version case after a prior publish + "Refresh to check".
+Publish-time errors such as `VersionMismatch` (HTTP 409 with `X-Contentful-Version` header) are logged via `logError` (always on) and surfaced in the in-progress UI; they no longer leave the sidebar stuck (the Refresh button in the Publishing note always recovers) and the references cache + pre-publish GETs protect against the common stale-version case after a prior publish + "Refresh to check".
+
+### Publish failure reasons
+`parsePublishError()` (`src/lib/publishError.ts`) parses what a publish call rejects with (CMA errors carry a JSON string in `message`; App SDK errors may carry `details`/`data`; bulk/scheduled action payloads use `error`). It extracts message, status, code (e.g. `UnresolvedLinks`), requestId and `details.errors[]` (name, field, locale from `path`, `link {id, linkType}`). `IPublishStatus.errorItems` carries one `{sys, failure}` per failed entity (including the main entry), and the Publishing note shows the reason, per-field/locale details and a link to each broken target. On failure the sidebar now stays on that note (Refresh resets) instead of flipping straight to Idle. `getLinksFromEntry` scans all locales and Rich Text nodes (`data.target`), so the pre-publish scan names missing targets with their field/locale in blockers.
 
 ## Performance Considerations
 
diff --git a/README.md b/README.md
index 9dd7a97..2068d59 100644
--- a/README.md
+++ b/README.md
@@ -53,6 +53,10 @@ The sidebar does not scan automatically when you open an entry — click **Refre
 - No more hunting for unpublished dependencies
 - Progress tracking shows what's being published in real-time
 
+### 🧯 Clear Publish Errors
+- When a publish fails, the sidebar shows Contentful's reason, plus each broken link with its field, locale and a link to open the target
+- The pre-publish scan also checks Rich Text links and every locale, so missing targets are flagged before you publish
+
 ### 📅 Scheduled Publishing
 - Schedule your content AND all its dependencies for future publication
 - Perfect for coordinated content releases
diff --git a/src/lib/publish.test.ts b/src/lib/publish.test.ts
new file mode 100644
index 0000000..c2378ef
--- /dev/null
+++ b/src/lib/publish.test.ts
@@ -0,0 +1,48 @@
+import { describe, it, expect, vi } from "vitest";
+import { doPublish } from "./publish";
+
+const info: any = {
+	draftAssets: [],
+	updatedAssets: [],
+	draftEntries: [],
+	updatedEntries: [],
+};
+
+describe("doPublish error reporting", () => {
+	it("records the main entry failure with its parsed reason", async () => {
+		const sys = {
+			id: "60NHvjiblns1eIKMFCNIAQ",
+			type: "Entry",
+			space: { sys: { id: "c27ds9epot4n" } },
+			environment: { sys: { id: "master" } },
+		};
+		const err = new Error(
+			JSON.stringify({
+				status: 422,
+				message: "Validation error",
+				details: {
+					errors: [
+						{
+							name: "notResolvable",
+							link: { sys: { type: "Link", linkType: "Entry", id: "x" } },
+							path: ["fields", "body", "es-US"],
+						},
+					],
+				},
+			}),
+		);
+		const sdk: any = {
+			entry: { getSys: () => sys, publish: vi.fn().mockRejectedValue(err) },
+		};
+		const statuses: any[] = [];
+		const ok = await doPublish(info, sdk, (s) => statuses.push(s));
+		expect(ok).toBe(false);
+		const last = statuses[statuses.length - 1];
+		expect(last.errors).toBe(1);
+		expect(last.errorItems[0].failure.details[0]).toMatchObject({
+			field: "body",
+			locale: "es-US",
+			link: { id: "x" },
+		});
+	});
+});
diff --git a/src/lib/publish.ts b/src/lib/publish.ts
index b086ff1..485b587 100644
--- a/src/lib/publish.ts
+++ b/src/lib/publish.ts
@@ -1,7 +1,13 @@
 import type { SidebarAppSDK } from "@contentful/app-sdk";
 import type { EntityMetaSysProps, EntryProps, KeyValueMap } from "contentful-management";
-import type { IReferenceInformation, IPublishStatus, IUpstreamRoot } from "./types";
+import type {
+	IPublishErrorItem,
+	IReferenceInformation,
+	IPublishStatus,
+	IUpstreamRoot,
+} from "./types";
 import { logError } from "./debug";
+import { parsePublishError } from "./publishError";
 
 export async function doPublish(
 	information: IReferenceInformation,
@@ -21,15 +27,29 @@ export async function doPublish(
 	let published = 0;
 	let errors = 0;
 	const errored: EntityMetaSysProps[] = [];
+	const errorItems: IPublishErrorItem[] = [];
 	const scheduledActionIds: string[] = [];
 
 	const isScheduled = !!scheduledTime;
 
+	const report = () =>
+		setStatus({
+			total,
+			published,
+			errors,
+			errored,
+			errorItems,
+			isScheduled,
+			scheduledTime,
+			scheduledActionIds,
+		});
+
 	setStatus({
 		total,
 		published: 0,
 		errors: 0,
 		errored: [],
+		errorItems: [],
 		isScheduled,
 		scheduledTime,
 		scheduledActionIds,
@@ -104,11 +124,12 @@ export async function doPublish(
 				await publishImmediately("asset", asset.sys.id, asset);
 			}
 			published++;
-		} catch {
+		} catch (error) {
 			errors++;
 			errored.push(asset.sys);
+			errorItems.push({ sys: asset.sys, failure: parsePublishError(error) });
 		}
-		setStatus({ total, published, errors, errored, isScheduled, scheduledTime, scheduledActionIds });
+		report();
 	}
 
 	for (const entry of [...draftEntries, ...updatedEntries]) {
@@ -124,16 +145,19 @@ export async function doPublish(
 				await publishImmediately("entry", entry.sys.id, entry);
 			}
 			published++;
-		} catch {
+		} catch (error) {
 			errors++;
 			errored.push(entry.sys);
+			errorItems.push({ sys: entry.sys, failure: parsePublishError(error) });
 		}
-		setStatus({ total, published, errors, errored, isScheduled, scheduledTime, scheduledActionIds });
+		report();
 	}
 
 	if (errors === 0) {
+		let mainSys: EntityMetaSysProps | undefined;
 		try {
 			if (overrideEntry) {
+				mainSys = overrideEntry.entry.sys as EntityMetaSysProps;
 				if (isScheduled && scheduledTime) {
 					await schedulePublish(
 						"entry",
@@ -146,6 +170,7 @@ export async function doPublish(
 				}
 			} else {
 				const entrySys = sdk.entry.getSys();
+				mainSys = entrySys as unknown as EntityMetaSysProps;
 				if (isScheduled && scheduledTime) {
 					await schedulePublish(
 						"entry",
@@ -160,6 +185,11 @@ export async function doPublish(
 		} catch (error) {
 			logError("Error with main entry:", error);
 			errors++;
+			if (mainSys) {
+				errored.push(mainSys);
+				errorItems.push({ sys: mainSys, failure: parsePublishError(error) });
+			}
+			report();
 		}
 	}
 
@@ -182,6 +212,7 @@ export async function republishRoot(
 	let published = 0;
 	let errors = 0;
 	const errored: EntityMetaSysProps[] = [];
+	const errorItems: IPublishErrorItem[] = [];
 	const scheduledActionIds: string[] = [];
 
 	const isScheduled = !!scheduledTime;
@@ -191,6 +222,7 @@ export async function republishRoot(
 		published: 0,
 		errors: 0,
 		errored: [],
+		errorItems: [],
 		isScheduled,
 		scheduledTime,
 		scheduledActionIds,
@@ -229,9 +261,13 @@ export async function republishRoot(
 		logError("Error republishing root entry:", error);
 		errors++;
 		errored.push(rootEntry.sys as EntityMetaSysProps);
+		errorItems.push({
+			sys: rootEntry.sys as EntityMetaSysProps,
+			failure: parsePublishError(error),
+		});
 	}
 
-	setStatus({ total, published, errors, errored, isScheduled, scheduledTime, scheduledActionIds });
+	setStatus({ total, published, errors, errored, errorItems, isScheduled, scheduledTime, scheduledActionIds });
 
 	return errors === 0;
 }
diff --git a/src/lib/publishError.test.ts b/src/lib/publishError.test.ts
new file mode 100644
index 0000000..97324a2
--- /dev/null
+++ b/src/lib/publishError.test.ts
@@ -0,0 +1,108 @@
+import { describe, it, expect } from "vitest";
+import {
+	parsePublishError,
+	describePublishDetail,
+	linkTargetUrl,
+} from "./publishError";
+import { getLinksFromEntry } from "./utils";
+
+// Shape of the real BrightLife Kids failure (entry 60NHvjiblns1eIKMFCNIAQ): body links
+// to entries from another space in en-US and es-US.
+const body = {
+	status: 422,
+	statusText: "Unprocessable Entity",
+	message: "Validation error",
+	details: {
+		errors: [
+			{
+				name: "notResolvable",
+				link: { type: "Link", linkType: "Entry", id: "3k2UtawmPiUdDb3OTnCsoV" },
+				path: ["fields", "body", "en-US", "content", 2, "data", "target"],
+			},
+			{
+				name: "notResolvable",
+				link: { sys: { type: "Link", linkType: "Entry", id: "6UQuEhHOiqdQbKbh0rHjyQ" } },
+				path: ["fields", "body", "es-US", "content", 0, "data", "target"],
+			},
+		],
+	},
+	sys: { type: "Error", id: "UnresolvedLinks" },
+	requestId: "req-1",
+};
+
+describe("parsePublishError", () => {
+	it("parses a CMA error whose message is a JSON string", () => {
+		const f = parsePublishError(new Error(JSON.stringify(body)));
+		expect(f.message).toBe("Validation error");
+		expect(f.status).toBe(422);
+		expect(f.code).toBe("UnresolvedLinks");
+		expect(f.requestId).toBe("req-1");
+		expect(f.details).toHaveLength(2);
+		expect(f.details[0]).toMatchObject({
+			name: "notResolvable",
+			field: "body",
+			locale: "en-US",
+			link: { id: "3k2UtawmPiUdDb3OTnCsoV", linkType: "Entry" },
+		});
+		expect(f.details[1]).toMatchObject({
+			locale: "es-US",
+			link: { id: "6UQuEhHOiqdQbKbh0rHjyQ", linkType: "Entry" },
+		});
+	});
+
+	it("parses App SDK style errors carrying details/data directly", () => {
+		const f = parsePublishError({ message: "x", data: body });
+		expect(f.details).toHaveLength(2);
+		expect(parsePublishError({ error: body }).details).toHaveLength(2);
+	});
+
+	it("falls back to plain messages", () => {
+		expect(parsePublishError(new Error("boom")).message).toBe("boom");
+		expect(parsePublishError("nope").message).toBe("nope");
+		expect(parsePublishError(undefined).details).toEqual([]);
+	});
+
+	it("describes details with field and locale", () => {
+		const f = parsePublishError(new Error(JSON.stringify(body)));
+		const text = describePublishDetail(f.details[1]);
+		expect(text).toContain("Entry 6UQuEhHOiqdQbKbh0rHjyQ");
+		expect(text).toContain('field "body"');
+		expect(text).toContain("locale es-US");
+	});
+
+	it("builds editor links for link targets", () => {
+		const url = linkTargetUrl(
+			{ id: "abc", linkType: "Entry" },
+			{ space: { sys: { id: "sp" } }, environment: { sys: { id: "master" } } },
+		);
+		expect(url).toBe("https://app.contentful.com/spaces/sp/environments/master/entries/abc");
+		expect(linkTargetUrl({ id: "a", linkType: "Environment" }, {
+			space: { sys: { id: "sp" } }, environment: { sys: { id: "m" } },
+		})).toBeUndefined();
+	});
+});
+
+describe("getLinksFromEntry", () => {
+	it("finds rich-text links in every locale with field + locale", () => {
+		const rt = (id: string) => ({
+			nodeType: "document",
+			content: [
+				{
+					nodeType: "embedded-entry-block",
+					data: { target: { sys: { type: "Link", linkType: "Entry", id } } },
+				},
+			],
+		});
+		const links = getLinksFromEntry({
+			fields: {
+				body: { "en-US": rt("a"), "es-US": rt("b") },
+				hero: { "en-US": { sys: { type: "Link", linkType: "Asset", id: "img" } } },
+			},
+		} as any);
+		expect(links).toEqual([
+			{ type: "Entry", id: "a", field: "body", locale: "en-US" },
+			{ type: "Entry", id: "b", field: "body", locale: "es-US" },
+			{ type: "Asset", id: "img", field: "hero", locale: "en-US" },
+		]);
+	});
+});
diff --git a/src/lib/publishError.ts b/src/lib/publishError.ts
new file mode 100644
index 0000000..69943fa
--- /dev/null
+++ b/src/lib/publishError.ts
@@ -0,0 +1,169 @@
+import type { IEditorLinkSys, IPublishErrorDetail, IPublishFailure } from "./types";
+import { getEditorEntry } from "./utils";
+
+/**
+ * Turns whatever a Contentful publish call rejects with into something an editor
+ * can act on.
+ *
+ * Sources handled:
+ *  - contentful-management (`sdk.cma.*`): throws an Error whose `message` is a JSON
+ *    string `{status, statusText, message, details, requestId, ...}`.
+ *  - App SDK (`sdk.entry.publish()`): rejects with an object/Error that may carry
+ *    `details` / `data.details` directly.
+ *  - Bulk action / scheduled action payloads: `{ error: { message, details } }`.
+ *
+ * Validation failures (e.g. UnresolvedLinks) look like
+ * `details.errors[] = { name: "notResolvable", link: {sys:{type:"Link",linkType,id}} | {id,linkType},
+ * path: ["fields","body","en-US", ...] }`.
+ */
+
+type Json = Record<string, unknown>;
+
+const isObject = (v: unknown): v is Json =>
+	typeof v === "object" && v !== null && !Array.isArray(v);
+
+function tryParseJson(text: unknown): Json | undefined {
+	if (typeof text !== "string") return undefined;
+	const trimmed = text.trim();
+	if (!trimmed.startsWith("{")) return undefined;
+	try {
+		const parsed = JSON.parse(trimmed);
+		return isObject(parsed) ? parsed : undefined;
+	} catch {
+		return undefined;
+	}
+}
+
+/** Pulls `{id, linkType}` out of either `{sys:{id,linkType}}` or `{id,linkType}`. */
+function readLink(raw: unknown): { id: string; linkType: string } | undefined {
+	if (!isObject(raw)) return undefined;
+	const src = isObject(raw.sys) ? raw.sys : raw;
+	const id = src.id;
+	const linkType = src.linkType ?? raw.linkType;
+	if (typeof id !== "string") return undefined;
+	return { id, linkType: typeof linkType === "string" ? linkType : "Entry" };
+}
+
+function readDetailErrors(details: unknown): Json[] {
+	if (!isObject(details)) return [];
+	const errors = details.errors;
+	return Array.isArray(errors) ? errors.filter(isObject) : [];
+}
+
+function toDetail(e: Json): IPublishErrorDetail {
+	const path = Array.isArray(e.path)
+		? (e.path as unknown[]).filter(
+				(p): p is string | number =>
+					typeof p === "string" || typeof p === "number",
+			)
+		: undefined;
+	// path looks like ["fields", <fieldId>, <locale>, ...]
+	const field =
+		path && path[0] === "fields" && typeof path[1] === "string"
+			? path[1]
+			: undefined;
+	const locale =
+		path && path[0] === "fields" && typeof path[2] === "string"
+			? path[2]
+			: undefined;
+	const link = readLink(e.link);
+	return {
+		name: typeof e.name === "string" ? e.name : undefined,
+		message: typeof e.message === "string" ? e.message : undefined,
+		field,
+		locale,
+		path,
+		link,
+	};
+}
+
+/**
+ * @param err anything thrown/rejected by a publish call
+ */
+export function parsePublishError(err: unknown): IPublishFailure {
+	let body: Json | undefined;
+	let fallbackMessage = "Unknown error";
+
+	if (typeof err === "string") {
+		fallbackMessage = err;
+		body = tryParseJson(err);
+	} else if (isObject(err) || err instanceof Error) {
+		const e = err as unknown as Json;
+		const fromMessage = tryParseJson(e.message);
+		if (fromMessage) {
+			body = fromMessage;
+		} else if (isObject(e.error)) {
+			// bulk action / scheduled action payload
+			body = e.error;
+		} else if (isObject(e.data) && (e.data.details || e.data.message)) {
+			body = e.data;
+		} else {
+			body = e;
+		}
+		if (typeof e.message === "string" && !fromMessage) {
+			fallbackMessage = e.message;
+		}
+	}
+
+	const details = body?.details ?? (isObject(err) ? err.details : undefined);
+	const detailErrors = readDetailErrors(details).map(toDetail);
+	const message =
+		(typeof body?.message === "string" && body.message) || fallbackMessage;
+	const sys = isObject(body?.sys) ? body.sys : undefined;
+	const status =
+		typeof body?.status === "number"
+			? body.status
+			: typeof sys?.status === "number"
+				? sys.status
+				: undefined;
+	const requestId =
+		typeof body?.requestId === "string"
+			? body.requestId
+			: isObject(body?.sys) && typeof body.sys.requestId === "string"
+				? body.sys.requestId
+				: undefined;
+
+	return {
+		message,
+		status,
+		code: typeof sys?.id === "string" ? sys.id : undefined,
+		requestId,
+		details: detailErrors,
+	};
+}
+
+/** Editor URL for the entry/asset a broken link points at. Returns undefined when unknown. */
+export function linkTargetUrl(
+	link: { id: string; linkType: string },
+	context: Pick<IEditorLinkSys, "space" | "environment">,
+): string | undefined {
+	if (link.linkType !== "Entry" && link.linkType !== "Asset") return undefined;
+	return getEditorEntry({
+		id: link.id,
+		type: link.linkType,
+		space: context.space,
+		environment: context.environment,
+	});
+}
+
+/**
+ * One-line, human readable explanation of a single detail, e.g.
+ * `Link to Entry 3k2U… not found — field "body", locale es-US`.
+ */
+export function describePublishDetail(d: IPublishErrorDetail): string {
+	const where = [
+		d.field ? `field "${d.field}"` : undefined,
+		d.locale ? `locale ${d.locale}` : undefined,
+	]
+		.filter(Boolean)
+		.join(", ");
+	let what: string;
+	if (d.name === "notResolvable" && d.link) {
+		what = `Link to ${d.link.linkType} ${d.link.id} cannot be resolved (missing, deleted or in another space)`;
+	} else if (d.link) {
+		what = `${d.message ?? d.name ?? "Problem"} (${d.link.linkType} ${d.link.id})`;
+	} else {
+		what = d.message ?? d.name ?? "Validation problem";
+	}
+	return where ? `${what} — ${where}` : what;
+}
diff --git a/src/lib/references.ts b/src/lib/references.ts
index 45a7026..8d56432 100644
--- a/src/lib/references.ts
+++ b/src/lib/references.ts
@@ -180,6 +180,9 @@ export async function fetchReferencesIteratively(
 		referrerEntryId: string;
 		referrerContentType: string;
 		referrerLabel?: string;
+		/** Field and locale on the referrer that holds the link. */
+		field?: string;
+		locale?: string;
 	};
 	const entryReferrers = new Map<string, Referrer[]>();
 	const assetReferrers = new Map<string, Referrer[]>();
@@ -293,9 +296,14 @@ export async function fetchReferencesIteratively(
 				};
 
 				for (const link of links) {
+					const linkReferrer: Referrer = {
+						...referrer,
+						field: link.field,
+						locale: link.locale,
+					};
 					if (link.type === "Asset") {
 						const refs = assetReferrers.get(link.id) ?? [];
-						refs.push(referrer);
+						refs.push(linkReferrer);
 						assetReferrers.set(link.id, refs);
 						if (!trackedAssetIds.has(link.id)) {
 							assetIdsToFetch.add(link.id);
@@ -303,7 +311,7 @@ export async function fetchReferencesIteratively(
 						}
 					} else if (link.type === "Entry") {
 						const refs = entryReferrers.get(link.id) ?? [];
-						refs.push(referrer);
+						refs.push(linkReferrer);
 						entryReferrers.set(link.id, refs);
 						if (!entriesQueued.has(link.id)) {
 							entriesToProcess.push(link.id);
diff --git a/src/lib/types.ts b/src/lib/types.ts
index ffc6f41..4b89604 100644
--- a/src/lib/types.ts
+++ b/src/lib/types.ts
@@ -73,11 +73,41 @@ export interface IAllReferences {
 	processedEntryIds: Set<string>;
 }
 
+/** One problem inside a failed publish (e.g. a single unresolvable link). */
+export interface IPublishErrorDetail {
+	/** Contentful validation name, e.g. "notResolvable". */
+	name?: string;
+	message?: string;
+	field?: string;
+	locale?: string;
+	path?: (string | number)[];
+	/** Link target for link-related problems. */
+	link?: { id: string; linkType: string };
+}
+
+/** Parsed publish failure (see parsePublishError). */
+export interface IPublishFailure {
+	message: string;
+	status?: number;
+	/** Contentful error code, e.g. "UnresolvedLinks". */
+	code?: string;
+	requestId?: string;
+	details: IPublishErrorDetail[];
+}
+
+/** A failed publish for one entity, with the reason. */
+export interface IPublishErrorItem {
+	sys: EntityMetaSysProps;
+	failure: IPublishFailure;
+}
+
 export interface IPublishStatus {
 	total: number;
 	published: number;
 	errors: number;
 	errored: EntityMetaSysProps[];
+	/** Same entities as `errored` (plus the main entry), with the reason each failed. */
+	errorItems?: IPublishErrorItem[];
 	isScheduled?: boolean;
 	scheduledTime?: string;
 	scheduledActionIds?: string[];
diff --git a/src/lib/utils.ts b/src/lib/utils.ts
index 375b6a8..a557f6f 100644
--- a/src/lib/utils.ts
+++ b/src/lib/utils.ts
@@ -78,23 +78,57 @@ export function getEntrySlug(entry: EntryProps<KeyValueMap>): string {
 	return getEntryLabel(entry);
 }
 
-export function getLinksFromEntry(entry: EntryProps<KeyValueMap>) {
-	const links: { type: "Entry" | "Asset"; id: string }[] = [];
+export interface IEntryLink {
+	type: "Entry" | "Asset";
+	id: string;
+	/** Field id the link was found in. */
+	field?: string;
+	/** Locale code the link was found in. */
+	locale?: string;
+}
 
-	if (!entry.fields) return links;
+function collectLinks(
+	node: unknown,
+	out: { type: "Entry" | "Asset"; id: string }[],
+	depth = 0,
+): void {
+	if (!node || typeof node !== "object" || depth > 50) return;
+	if (Array.isArray(node)) {
+		node.forEach((n) => collectLinks(n, out, depth + 1));
+		return;
+	}
+	const obj = node as { sys?: { type?: string; linkType?: string; id?: string } };
+	if (
+		obj.sys?.type === "Link" &&
+		(obj.sys.linkType === "Entry" || obj.sys.linkType === "Asset") &&
+		typeof obj.sys.id === "string"
+	) {
+		out.push({ type: obj.sys.linkType, id: obj.sys.id });
+		return;
+	}
+	// Rich Text (embedded entries/assets, hyperlinks) nests links under node.data.target
+	Object.values(node as Record<string, unknown>).forEach((v) =>
+		collectLinks(v, out, depth + 1),
+	);
+}
 
-	Object.values(entry.fields).forEach((fieldValue) => {
-		const value = fieldValue["en-US"] || Object.values(fieldValue)[0];
+/**
+ * Every Entry/Asset link in the entry, across ALL locales and including links nested
+ * inside Rich Text documents, each tagged with its field and locale.
+ */
+export function getLinksFromEntry(entry: EntryProps<KeyValueMap>): IEntryLink[] {
+	const links: IEntryLink[] = [];
+	if (!entry.fields) return links;
 
-		if (Array.isArray(value)) {
-			value.forEach((item) => {
-				if (item?.sys?.type === "Link") {
-					links.push({ type: item.sys.linkType, id: item.sys.id });
-				}
-			});
-		} else if (value?.sys?.type === "Link") {
-			links.push({ type: value.sys.linkType, id: value.sys.id });
-		}
+	Object.entries(entry.fields).forEach(([field, fieldValue]) => {
+		if (!fieldValue || typeof fieldValue !== "object") return;
+		Object.entries(fieldValue as Record<string, unknown>).forEach(
+			([locale, value]) => {
+				const found: { type: "Entry" | "Asset"; id: string }[] = [];
+				collectLinks(value, found);
+				found.forEach((l) => links.push({ ...l, field, locale }));
+			},
+		);
 	});
 
 	return links;
diff --git a/src/locations/Sidebar.tsx b/src/locations/Sidebar.tsx
index 27016b3..ebec678 100644
--- a/src/locations/Sidebar.tsx
+++ b/src/locations/Sidebar.tsx
@@ -37,6 +37,7 @@ import {
 	clearReferenceCache,
 } from "../lib/references";
 import { doPublish, doReversePublish } from "../lib/publish";
+import { describePublishDetail, linkTargetUrl } from "../lib/publishError";
 import { logError } from "../lib/debug";
 
 type Status = "Idle" | "Reading" | "Complete" | "Error" | "Publishing";
@@ -303,12 +304,14 @@ const Sidebar = () => {
 				: doPublish(information, sdk, setPublishStatus);
 		publish
 			.then((ok) => {
-				// Always finish (reset + clear cache + Idle note) so we never get stuck
-				// in the Publishing UI (even when per-item publish failed with e.g. VersionMismatch).
-				// The Publishing note (with errored list + recovery Refresh button) will have
-				// already informed the user; on settle we return to Idle so they can Refresh
-				// immediately with fresh data.
-				finishPublishSuccess();
+				if (ok) {
+					finishPublishSuccess();
+					return;
+				}
+				// Failure: stay on the Publishing note so the per-item reasons (and
+				// per-field/locale broken-link details) remain visible. The Refresh
+				// button in that note resets state; drop the cache so it rescans fresh.
+				clearReferenceCache(entryId);
 			})
 			.catch((err) => {
 				logError("Error publishing", err);
@@ -317,6 +320,7 @@ const Sidebar = () => {
 	}, [
 		information,
 		finishPublishSuccess,
+		entryId,
 		sdk,
 		isRootEntry,
 		upstreamRoots,
@@ -352,12 +356,14 @@ const Sidebar = () => {
 				: doPublish(information, sdk, setPublishStatus, scheduledDate);
 		publish
 			.then((ok) => {
-				// Always finish (reset + clear cache + Idle note) so we never get stuck
-				// in the Publishing UI (even when per-item publish failed with e.g. VersionMismatch).
-				// The Publishing note (with errored list + recovery Refresh button) will have
-				// already informed the user; on settle we return to Idle so they can Refresh
-				// immediately with fresh data.
-				finishPublishSuccess();
+				if (ok) {
+					finishPublishSuccess();
+					return;
+				}
+				// Failure: stay on the Publishing note so the per-item reasons (and
+				// per-field/locale broken-link details) remain visible. The Refresh
+				// button in that note resets state; drop the cache so it rescans fresh.
+				clearReferenceCache(entryId);
 			})
 			.catch((err) => {
 				logError("Error scheduling publish", err);
@@ -366,6 +372,7 @@ const Sidebar = () => {
 	}, [
 		information,
 		finishPublishSuccess,
+		entryId,
 		sdk,
 		scheduledDate,
 		isRootEntry,
@@ -481,17 +488,52 @@ const Sidebar = () => {
 							<>
 								<Text fontColor="red900">Errors: {publishStatus.errors}</Text>
 								<List>
-									{publishStatus.errored.map((s: EntityMetaSysProps) => (
-										<ListItem key={s.id}>
-											<a
-												href={getEditorEntry(s)}
-												target="_blank"
-												rel="noreferrer"
-											>
-												{s.type} {s.id}
-											</a>
-										</ListItem>
-									))}
+									{(publishStatus.errorItems ?? []).length > 0
+										? (publishStatus.errorItems ?? []).map((item, idx) => (
+												<ListItem key={`${item.sys.id}-${idx}`}>
+													<a
+														href={getEditorEntry(item.sys)}
+														target="_blank"
+														rel="noreferrer"
+													>
+														{item.sys.type} {item.sys.id}
+													</a>
+													: {item.failure.message}
+													{item.failure.code ? ` (${item.failure.code})` : ""}
+													{item.failure.details.map((d, di) => {
+														const href = d.link
+															? linkTargetUrl(d.link, item.sys)
+															: undefined;
+														return (
+															<div key={di}>
+																{describePublishDetail(d)}
+																{href && (
+																	<>
+																		{" "}
+																		<a href={href} target="_blank" rel="noreferrer">
+																			open {d.link?.linkType}
+																		</a>
+																	</>
+																)}
+															</div>
+														);
+													})}
+													{item.failure.requestId && (
+														<div>Request ID: {item.failure.requestId}</div>
+													)}
+												</ListItem>
+											))
+										: publishStatus.errored.map((s: EntityMetaSysProps) => (
+												<ListItem key={s.id}>
+													<a
+														href={getEditorEntry(s)}
+														target="_blank"
+														rel="noreferrer"
+													>
+														{s.type} {s.id}
+													</a>
+												</ListItem>
+											))}
 								</List>
 								{/* Recovery button so the user is never stuck in the Publishing
 								    note (as happened with VersionMismatch). finish* paths now
@@ -588,7 +630,12 @@ const Sidebar = () => {
 				label?: string;
 				slug?: string;
 				errors?: { message?: string }[];
-				referrers?: { referrerLabel?: string; referrerEntryId: string }[];
+				referrers?: {
+					referrerLabel?: string;
+					referrerEntryId: string;
+					field?: string;
+					locale?: string;
+				}[];
 			};
 			const sys = err.sys as unknown as IEditorLinkSys;
 			return {
@@ -597,7 +644,15 @@ const Sidebar = () => {
 				slug: details.slug ?? "",
 				message: details.errors?.[0]?.message ?? "Cannot be published",
 				referrers: (details.referrers ?? [])
-					.map((r) => r.referrerLabel || r.referrerEntryId)
+					.map((r) => {
+						const where = [
+							r.field ? `field ${r.field}` : "",
+							r.locale ? r.locale : "",
+						]
+							.filter(Boolean)
+							.join(", ");
+						return `${r.referrerLabel || r.referrerEntryId}${where ? ` (${where})` : ""}`;
+					})
 					.join(", "),
 				href: safeEditorLink(sys),
 			};

