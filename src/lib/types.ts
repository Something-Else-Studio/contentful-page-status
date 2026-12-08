import type {
	AssetProps,
	EntityMetaSysProps,
	EntryProps,
	EntryReferenceProps,
	KeyValueMap,
} from "contentful-management";

export type EntryReferenceError = NonNullable<
	EntryReferenceProps["errors"]
>[number];

export type Status = "Idle" | "Reading" | "Complete" | "Error" | "Publishing";

/** Minimal entry sys fields needed by buildReferenceInformation. Satisfied by both
 *  EntrySys (app-sdk) and EntryProps.sys (contentful-management) without casting. */
export interface IEntrySysLike {
	id: string;
	publishedAt?: string | null;
	publishedVersion?: number | null;
	version: number;
}

/** Minimal sys fields needed by getEditorEntry. Satisfied by both EntityMetaSysProps
 *  and EntryProps.sys without casting. */
export interface IEditorLinkSys {
	id: string;
	type: string;
	space: { sys: { id: string } };
	environment: { sys: { id: string } };
}

/** Non-blocking notice shown in the sidebar (never counts as an error, never blocks Publish). */
export interface IScanWarning {
	kind: "unpublished" | "archived" | "duplicate-slug";
	id: string;
	label: string;
	slug: string;
	reason: string;
	sys: IEditorLinkSys;
	/** Other entries involved (e.g. the pages sharing a slug). */
	related?: { id: string; label: string; slug: string; sys: IEditorLinkSys }[];
}

export interface IReferenceInformation {
	published: boolean;
	warnings: IScanWarning[];
	errors: EntryReferenceError[] | undefined;
	errorCount: number;
	entryCount: number;
	draftEntries: EntryProps<KeyValueMap>[];
	updatedEntries: EntryProps<KeyValueMap>[];
	draftEntryCount: number;
	updatedEntryCount: number;
	assetCount: number;
	draftAssets: AssetProps[];
	updatedAssets: AssetProps[];
	draftAssetCount: number;
	updatedAssetCount: number;
}

export interface IProgressStatus {
	processed: number;
	total: number;
	isComplete: boolean;
}

export interface IAllReferences {
	entries: EntryProps<KeyValueMap>[];
	assets: AssetProps[];
	errors: EntryReferenceError[];
	warnings: IScanWarning[];
	processedEntryIds: Set<string>;
}

/** One problem inside a failed publish (e.g. a single unresolvable link). */
export interface IPublishErrorDetail {
	/** Contentful validation name, e.g. "notResolvable". */
	name?: string;
	message?: string;
	field?: string;
	locale?: string;
	path?: (string | number)[];
	/** Link target for link-related problems. */
	link?: { id: string; linkType: string };
}

/** Parsed publish failure (see parsePublishError). */
export interface IPublishFailure {
	message: string;
	status?: number;
	/** Contentful error code, e.g. "UnresolvedLinks". */
	code?: string;
	requestId?: string;
	details: IPublishErrorDetail[];
}

/** A failed publish for one entity, with the reason. */
export interface IPublishErrorItem {
	sys: EntityMetaSysProps;
	failure: IPublishFailure;
}

export interface IPublishStatus {
	total: number;
	published: number;
	errors: number;
	errored: EntityMetaSysProps[];
	/** Same entities as `errored` (plus the main entry), with the reason each failed. */
	errorItems?: IPublishErrorItem[];
	isScheduled?: boolean;
	scheduledTime?: string;
	scheduledActionIds?: string[];
}

export interface IUpstreamRoot {
	entry: EntryProps<KeyValueMap>;
	/** @deprecated Full per-root dependency info no longer populated (heavy reverse scans removed for simplicity). */
	information?: IReferenceInformation;
	safe: boolean;
}

export interface IUpstreamRootsResult {
	roots: EntryProps<KeyValueMap>[];
	failedLookups: number;
	/** Duplicate-slug warnings for the discovered roots (non-blocking). */
	warnings?: IScanWarning[];
}

/** Installation parameters for the app (set via ConfigScreen). */
export interface AppInstallationParameters {
	/** Custom list of content type IDs to treat as "roots" for dependency publishing
	 *  and reverse "Used on" discovery. Falls back to the built-in default list
	 *  (article, page, pageVariant, customType, etc.) if empty or unset. */
	rootContentTypes?: string[];
}
