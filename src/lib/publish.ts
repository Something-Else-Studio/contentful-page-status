import type { SidebarAppSDK } from "@contentful/app-sdk";
import type { EntityMetaSysProps, EntryProps, KeyValueMap } from "contentful-management";
import type {
	IPublishErrorItem,
	IReferenceInformation,
	IPublishStatus,
	IUpstreamRoot,
} from "./types";
import { logError } from "./debug";
import { parsePublishError } from "./publishError";

export async function doPublish(
	information: IReferenceInformation,
	sdk: SidebarAppSDK,
	setStatus: (status: IPublishStatus) => void,
	scheduledTime?: string,
	overrideEntry?: { id: string; entry: EntryProps<KeyValueMap> },
): Promise<boolean> {
	const { draftAssets, updatedAssets, draftEntries, updatedEntries } =
		information;
	const total =
		draftAssets.length +
		updatedAssets.length +
		draftEntries.length +
		updatedEntries.length;

	let published = 0;
	let errors = 0;
	const errored: EntityMetaSysProps[] = [];
	const errorItems: IPublishErrorItem[] = [];
	const scheduledActionIds: string[] = [];

	const isScheduled = !!scheduledTime;

	const report = () =>
		setStatus({
			total,
			published,
			errors,
			errored,
			errorItems,
			isScheduled,
			scheduledTime,
			scheduledActionIds,
		});

	setStatus({
		total,
		published: 0,
		errors: 0,
		errored: [],
		errorItems: [],
		isScheduled,
		scheduledTime,
		scheduledActionIds,
	});

	const schedulePublish = async (
		entityType: "asset" | "entry",
		id: string,
		spaceId: string,
		environmentId: string,
	) => {
		if (!scheduledTime) return false;
		const scheduleDate = new Date(scheduledTime);
		try {
			const scheduledAction = await sdk.cma.scheduledActions.create(
				{ spaceId },
				{
					environment: {
						sys: { type: "Link", linkType: "Environment", id: environmentId },
					},
					entity: {
						sys: {
							type: "Link",
							linkType: entityType === "entry" ? "Entry" : "Asset",
							id,
						},
					},
					action: "publish",
					scheduledFor: { datetime: scheduleDate.toISOString() },
				},
			);
			if (scheduledAction?.sys?.id) {
				scheduledActionIds.push(scheduledAction.sys.id);
			}
			return true;
		} catch (error) {
			logError(`Error scheduling ${entityType}:`, error);
			throw error;
		}
	};

	const publishImmediately = async (
		entityType: "asset" | "entry",
		id: string,
		entity: EntryProps<KeyValueMap> | any,
	) => {
		try {
			if (entityType === "asset") {
				const latest = await sdk.cma.asset.get({ assetId: id });
				await sdk.cma.asset.publish({ assetId: id }, latest);
			} else {
				const latest = await sdk.cma.entry.get({ entryId: id });
				await sdk.cma.entry.publish({ entryId: id }, latest);
			}
			return true;
		} catch (error) {
			logError(`Error publishing ${entityType}:`, error);
			throw error;
		}
	};

	for (const asset of [...draftAssets, ...updatedAssets]) {
		try {
			if (isScheduled) {
				await schedulePublish(
					"asset",
					asset.sys.id,
					asset.sys.space.sys.id,
					asset.sys.environment.sys.id,
				);
			} else {
				await publishImmediately("asset", asset.sys.id, asset);
			}
			published++;
		} catch (error) {
			errors++;
			errored.push(asset.sys);
			errorItems.push({ sys: asset.sys, failure: parsePublishError(error) });
		}
		report();
	}

	for (const entry of [...draftEntries, ...updatedEntries]) {
		try {
			if (isScheduled) {
				await schedulePublish(
					"entry",
					entry.sys.id,
					entry.sys.space.sys.id,
					entry.sys.environment.sys.id,
				);
			} else {
				await publishImmediately("entry", entry.sys.id, entry);
			}
			published++;
		} catch (error) {
			errors++;
			errored.push(entry.sys);
			errorItems.push({ sys: entry.sys, failure: parsePublishError(error) });
		}
		report();
	}

	if (errors === 0) {
		let mainSys: EntityMetaSysProps | undefined;
		try {
			if (overrideEntry) {
				mainSys = overrideEntry.entry.sys as EntityMetaSysProps;
				if (isScheduled && scheduledTime) {
					await schedulePublish(
						"entry",
						overrideEntry.id,
						overrideEntry.entry.sys.space.sys.id,
						overrideEntry.entry.sys.environment.sys.id,
					);
				} else {
					await publishImmediately("entry", overrideEntry.id, overrideEntry.entry);
				}
			} else {
				const entrySys = sdk.entry.getSys();
				mainSys = entrySys as unknown as EntityMetaSysProps;
				if (isScheduled && scheduledTime) {
					await schedulePublish(
						"entry",
						entrySys.id,
						entrySys.space.sys.id,
						entrySys.environment.sys.id,
					);
				} else {
					await sdk.entry.publish();
				}
			}
		} catch (error) {
			logError("Error with main entry:", error);
			errors++;
			// If getSys() itself threw, mainSys is unset: fall back to a valid minimal sys built
			// from sdk.ids (so editor links still resolve) so the error count and list never disagree.
			const failedSys =
				mainSys ??
				({
					type: "Entry",
					id: sdk.ids?.entry ?? "this entry",
					space: { sys: { type: "Link", linkType: "Space", id: sdk.ids?.space } },
					environment: {
						sys: {
							type: "Link",
							linkType: "Environment",
							id: sdk.ids?.environmentAlias ?? sdk.ids?.environment,
						},
					},
				} as unknown as EntityMetaSysProps);
			errored.push(failedSys);
			errorItems.push({ sys: failedSys, failure: parsePublishError(error) });
			report();
		}
	}

	return errors === 0;
}

/**
 * Shallow republish of a single root page/article entry (no deep dependency walk).
 * Used for the "publish component then republish the pages that use it" flow.
 * This ensures the page's published snapshot picks up the newly published component
 * (via its links) without forcing publish of the page's other draft/updated children.
 */
export async function republishRoot(
	rootEntry: EntryProps<KeyValueMap>,
	sdk: SidebarAppSDK,
	setStatus: (status: IPublishStatus) => void,
	scheduledTime?: string,
): Promise<boolean> {
	const total = 1;
	let published = 0;
	let errors = 0;
	const errored: EntityMetaSysProps[] = [];
	const errorItems: IPublishErrorItem[] = [];
	const scheduledActionIds: string[] = [];

	const isScheduled = !!scheduledTime;

	setStatus({
		total,
		published: 0,
		errors: 0,
		errored: [],
		errorItems: [],
		isScheduled,
		scheduledTime,
		scheduledActionIds,
	});

	const id = rootEntry.sys.id;
	const spaceId = rootEntry.sys.space.sys.id;
	const environmentId = rootEntry.sys.environment.sys.id;

	try {
		if (isScheduled && scheduledTime) {
			const scheduleDate = new Date(scheduledTime);
			const scheduledAction = await sdk.cma.scheduledActions.create(
				{ spaceId },
				{
					environment: {
						sys: { type: "Link", linkType: "Environment", id: environmentId },
					},
					entity: {
						sys: { type: "Link", linkType: "Entry", id },
					},
					action: "publish",
					scheduledFor: { datetime: scheduleDate.toISOString() },
				},
			);
			if (scheduledAction?.sys?.id) {
				scheduledActionIds.push(scheduledAction.sys.id);
			}
			published++;
		} else {
			const latest = await sdk.cma.entry.get({ entryId: id });
			await sdk.cma.entry.publish({ entryId: id }, latest);
			published++;
		}
	} catch (error) {
		logError("Error republishing root entry:", error);
		errors++;
		errored.push(rootEntry.sys as EntityMetaSysProps);
		errorItems.push({
			sys: rootEntry.sys as EntityMetaSysProps,
			failure: parsePublishError(error),
		});
	}

	setStatus({ total, published, errors, errored, errorItems, isScheduled, scheduledTime, scheduledActionIds });

	return errors === 0;
}

export async function doReversePublish(
	information: IReferenceInformation,
	upstreamRoots: IUpstreamRoot[],
	sdk: SidebarAppSDK,
	setStatus: (status: IPublishStatus) => void,
	scheduledTime?: string,
	options?: { skipComponentPublish?: boolean },
): Promise<boolean> {
	let ok = true;
	// Failures from earlier steps, carried into every later status so the final
	// status shown to the user still lists them (each step resets its own counters).
	const carried: IPublishErrorItem[] = [];
	let lastStatus: IPublishStatus | undefined;

	const merged = (s: IPublishStatus): IPublishStatus => ({
		...s,
		errors: s.errors + carried.length,
		errored: [...carried.map((c) => c.sys), ...s.errored],
		errorItems: [...carried, ...(s.errorItems ?? [])],
	});
	const stepStatus = (s: IPublishStatus) => {
		lastStatus = s;
		setStatus(merged(s));
	};
	const finishStep = () => {
		if (lastStatus?.errorItems) carried.push(...lastStatus.errorItems);
		lastStatus = undefined;
	};

	if (!options?.skipComponentPublish) {
		const componentOk = await doPublish(information, sdk, stepStatus, scheduledTime);
		if (!componentOk) ok = false;
		finishStep();
	}

	for (const root of upstreamRoots.filter((r) => r.safe)) {
		const rootOk = await republishRoot(root.entry, sdk, stepStatus, scheduledTime);
		if (!rootOk) ok = false;
		finishStep();
	}

	return ok;
}
