Review this pull request. The change is split into 2 diff chunks at file boundaries, none dropped. You are reviewing chunk 2 of 2 (files: src/lib/utils.ts, src/locations/Sidebar.tsx). Review the code in this chunk; the other chunks are reviewed separately. Do not use tools. Do not clone. Do not comment, post, approve, request changes, or merge.

Repo: Something-Else-Studio/contentful-page-status
PR: 2
Head: 6c13668911ef41e740c141a0844923aa1633de9f

Format: line 1 of the review must be exactly `## Code review of 6c13668911ef41e740c141a0844923aa1633de9f`; line 2 must be exactly one of these and nothing else on that line:
Verdict: PASS
Verdict: NITS
Verdict: FAIL
Then a blank line and the review text. Do not repeat the Verdict line elsewhere.

PASS means no functional issue. NITS means only minor notes. FAIL means a real defect.

## Brief excerpt
Page status app showed only 'fails' when publish was rejected. Cause: publish.ts swallowed errors (`catch {}`), main-entry failures were counted but never listed, the UI flipped to Idle right after a failed publish, and the pre-scan ignored Rich Text links and non-en-US locales so unresolvable links (BrightLife Kids 60NHvjiblns1eIKMFCNIAQ -> Brightline entries) weren't flagged.

Changes: parsePublishError (+tests with the known-case shape), errorItems in publish status, failure stays on the Publishing note, getLinksFromEntry covers all locales + Rich Text with field/locale, docs updated. Repo has no dev branch, so base is main. Not merged; shipping needs an app bundle upload (Nick's go).

## Diff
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
index 27016b3..df4689b 100644
--- a/src/locations/Sidebar.tsx
+++ b/src/locations/Sidebar.tsx
@@ -37,6 +37,7 @@ import {
 	clearReferenceCache,
 } from "../lib/references";
 import { doPublish, doReversePublish } from "../lib/publish";
+import { describePublishDetail, linkTargetUrl } from "../lib/publishError";
 import { logError } from "../lib/debug";
 
 type Status = "Idle" | "Reading" | "Complete" | "Error" | "Publishing";
@@ -79,6 +80,8 @@ const Sidebar = () => {
 		ReturnType<typeof buildReferenceInformation>
 	>();
 	const [publishStatus, setPublishStatus] = useState<IPublishStatus>();
+	/** True when the last publish settled with ok=false (keeps the Refresh recovery visible). */
+	const [publishFailed, setPublishFailed] = useState(false);
 	const [progress, setProgress] = useState<IProgressStatus>({
 		processed: 0,
 		total: 0,
@@ -128,6 +131,7 @@ const Sidebar = () => {
 		setError(undefined);
 		setProgress({ processed: 0, total: 0, isComplete: false });
 		setPublishStatus(undefined);
+		setPublishFailed(false);
 		setShowScheduleOptions(false);
 	}, []);
 
@@ -277,6 +281,7 @@ const Sidebar = () => {
 	const handlePublish = useCallback(() => {
 		if (!information) return;
 		setStatus("Publishing");
+		setPublishFailed(false);
 
 		const selectedSafeRoots = upstreamRoots.filter(
 			(r) => r.safe && selectedRootIds.has(r.entry.sys.id),
@@ -303,12 +308,15 @@ const Sidebar = () => {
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
+				setPublishFailed(true);
+				clearReferenceCache(entryId);
 			})
 			.catch((err) => {
 				logError("Error publishing", err);
@@ -317,6 +325,7 @@ const Sidebar = () => {
 	}, [
 		information,
 		finishPublishSuccess,
+		entryId,
 		sdk,
 		isRootEntry,
 		upstreamRoots,
@@ -326,6 +335,7 @@ const Sidebar = () => {
 	const handleScheduledPublish = useCallback(() => {
 		if (!information || !scheduledDate) return;
 		setStatus("Publishing");
+		setPublishFailed(false);
 
 		const selectedSafeRoots = upstreamRoots.filter(
 			(r) => r.safe && selectedRootIds.has(r.entry.sys.id),
@@ -352,12 +362,15 @@ const Sidebar = () => {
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
+				setPublishFailed(true);
+				clearReferenceCache(entryId);
 			})
 			.catch((err) => {
 				logError("Error scheduling publish", err);
@@ -366,6 +379,7 @@ const Sidebar = () => {
 	}, [
 		information,
 		finishPublishSuccess,
+		entryId,
 		sdk,
 		scheduledDate,
 		isRootEntry,
@@ -477,21 +491,56 @@ const Sidebar = () => {
 							{publishStatus.isScheduled ? "Scheduled" : "Published"}:{" "}
 							{publishStatus.published}/{publishStatus.total}
 						</Text>
-						{publishStatus.errors > 0 && (
+						{(publishStatus.errors > 0 || publishFailed) && (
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
@@ -588,7 +637,12 @@ const Sidebar = () => {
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
@@ -597,7 +651,24 @@ const Sidebar = () => {
 				slug: details.slug ?? "",
 				message: details.errors?.[0]?.message ?? "Cannot be published",
 				referrers: (details.referrers ?? [])
-					.map((r) => r.referrerLabel || r.referrerEntryId)
+					.filter(
+						(r, i, arr) =>
+							arr.findIndex(
+								(o) =>
+									o.referrerEntryId === r.referrerEntryId &&
+									o.field === r.field &&
+									o.locale === r.locale,
+							) === i,
+					)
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

