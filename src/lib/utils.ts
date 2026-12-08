import type { EntryProps, KeyValueMap } from "contentful-management";
import type { IEditorLinkSys } from "./types";
import { logError } from "./debug";

/**
 * Top-level "page-like" content types that:
 * - Have their own component trees (contents / topContent / indexPage*Content / alternativeContents etc.)
 * - Are treated as roots for downward dependency scanning + publishing (root mode in sidebar)
 * - Are the targets collected by upward `fetchUpstreamRoots` for the reverse "Used on N pages" flow
 *
 * When you edit one of these, the sidebar does a full downward scan of its references.
 * When you edit a shared component/collection, these are the things that get surfaced
 * so editors can selectively (shallow) republish the pages that embed the component
 * after publishing the component itself.
 *
 * Sources / rationale:
 * - se-core-product model (IBasePage, IBaseArticle, IBaseCustomType, etc. + converters/reval)
 * - brightline / brightlifekids schemas + usage
 * - pedestal / headwater schemas + their DEFAULT_CONTENT_TYPES in setup-contentful-webhooks.ts
 * - sitemaps, preview, cms-edit resolves, revalidation handlers, etc. across the platform
 *
 * Explicitly excluded:
 * - "template" (referenced *into* pages; pre/post wrappers)
 * - "navigation" / "navigationItem" (purely structural)
 * - "pageTest" (A/B test config metadata, not content)
 */
export const ROOT_CONTENT_TYPES = [
  "article",
  "articleType",
  "customType",
  "page",
  "pageVariant",
  "person",
  "tag",
  "tagType",
];

export function getEntryLabel(entry: EntryProps<KeyValueMap>): string {
	if (!entry.fields) return "Untitled";

	const titleField =
		entry.fields["title"] ||
		entry.fields["name"] ||
		entry.fields["label"] ||
		entry.fields["headline"];
	if (titleField) {
		return titleField["en-US"] || Object.values(titleField)[0] || "Untitled";
	}

	const firstField = Object.values(entry.fields)[0];
	if (firstField) {
		return firstField["en-US"] || Object.values(firstField)[0] || "Untitled";
	}

	return "Untitled";
}

/** True when the entity has been archived in Contentful (CMA sys.archivedVersion / sys.archivedAt). */
export function isArchived(entity: {
	sys: { archivedVersion?: number | null; archivedAt?: string | null };
}): boolean {
	return entity.sys.archivedVersion != null || !!entity.sys.archivedAt;
}

/** The entry's real slug field value, or "" when it has none (no label fallback). */
export function getRawSlug(entry: EntryProps<KeyValueMap>): string {
	const slugField = entry.fields?.["slug"];
	if (!slugField) return "";
	const value = slugField["en-US"] || Object.values(slugField)[0];
	return typeof value === "string" ? value : "";
}

export function getEntrySlug(entry: EntryProps<KeyValueMap>): string {
	const slugField = entry.fields?.["slug"];
	if (slugField) {
		return slugField["en-US"] || Object.values(slugField)[0] || "";
	}
	return getEntryLabel(entry);
}

export interface IEntryLink {
	type: "Entry" | "Asset";
	id: string;
	/** Field id the link was found in. */
	field?: string;
	/** Locale code the link was found in. */
	locale?: string;
}

function collectLinks(
	node: unknown,
	out: { type: "Entry" | "Asset"; id: string }[],
	depth = 0,
): void {
	if (!node || typeof node !== "object" || depth > 50) return;
	if (Array.isArray(node)) {
		node.forEach((n) => collectLinks(n, out, depth + 1));
		return;
	}
	const obj = node as { sys?: { type?: string; linkType?: string; id?: string } };
	if (
		obj.sys?.type === "Link" &&
		(obj.sys.linkType === "Entry" || obj.sys.linkType === "Asset") &&
		typeof obj.sys.id === "string"
	) {
		out.push({ type: obj.sys.linkType, id: obj.sys.id });
		return;
	}
	// Rich Text (embedded entries/assets, hyperlinks) nests links under node.data.target
	Object.values(node as Record<string, unknown>).forEach((v) =>
		collectLinks(v, out, depth + 1),
	);
}

/**
 * Every Entry/Asset link in the entry, across ALL locales and including links nested
 * inside Rich Text documents, each tagged with its field and locale.
 */
export function getLinksFromEntry(entry: EntryProps<KeyValueMap>): IEntryLink[] {
	const links: IEntryLink[] = [];
	if (!entry.fields) return links;

	Object.entries(entry.fields).forEach(([field, fieldValue]) => {
		if (!fieldValue || typeof fieldValue !== "object") return;
		Object.entries(fieldValue as Record<string, unknown>).forEach(
			([locale, value]) => {
				const found: { type: "Entry" | "Asset"; id: string }[] = [];
				collectLinks(value, found);
				found.forEach((l) => links.push({ ...l, field, locale }));
			},
		);
	});

	return links;
}

export function getMissingIds(
	requestedIds: string[],
	foundItems: { sys: { id: string } }[],
) {
	const foundIds = new Set(foundItems.map((item) => item.sys.id));
	return requestedIds.filter((id) => !foundIds.has(id));
}

export function getEditorEntry(sys: IEditorLinkSys): string {
	try {
		return `https://app.contentful.com/spaces/${sys.space.sys.id}/environments/${sys.environment.sys.id}/${
			sys.type === "Asset" ? "assets" : "entries"
		}/${sys.id}`;
	} catch (error) {
		logError("getEditorEntry error", error);
		return "/";
	}
}
