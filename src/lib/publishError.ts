import type { IEditorLinkSys, IPublishErrorDetail, IPublishFailure } from "./types";
import { getEditorEntry } from "./utils";

/**
 * Turns whatever a Contentful publish call rejects with into something an editor
 * can act on.
 *
 * Sources handled:
 *  - contentful-management (`sdk.cma.*`): throws an Error whose `message` is a JSON
 *    string `{status, statusText, message, details, requestId, ...}`.
 *  - App SDK (`sdk.entry.publish()`): rejects with an object/Error that may carry
 *    `details` / `data.details` directly.
 *  - Bulk action / scheduled action payloads: `{ error: { message, details } }`.
 *
 * Validation failures (e.g. UnresolvedLinks) look like
 * `details.errors[] = { name: "notResolvable", link: {sys:{type:"Link",linkType,id}} | {id,linkType},
 * path: ["fields","body","en-US", ...] }`.
 */

type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json =>
	typeof v === "object" && v !== null && !Array.isArray(v);

function tryParseJson(text: unknown): Json | undefined {
	if (typeof text !== "string") return undefined;
	const trimmed = text.trim();
	if (!trimmed.startsWith("{")) return undefined;
	try {
		const parsed = JSON.parse(trimmed);
		return isObject(parsed) ? parsed : undefined;
	} catch {
		return undefined;
	}
}

/** Pulls `{id, linkType}` out of either `{sys:{id,linkType}}` or `{id,linkType}`. */
function readLink(raw: unknown): { id: string; linkType: string } | undefined {
	if (!isObject(raw)) return undefined;
	const src = isObject(raw.sys) ? raw.sys : raw;
	const id = src.id;
	const linkType = src.linkType ?? raw.linkType;
	if (typeof id !== "string") return undefined;
	return { id, linkType: typeof linkType === "string" ? linkType : "Entry" };
}

function readDetailErrors(details: unknown): Json[] {
	if (!isObject(details)) return [];
	const errors = details.errors;
	return Array.isArray(errors) ? errors.filter(isObject) : [];
}

function toDetail(e: Json): IPublishErrorDetail {
	const path = Array.isArray(e.path)
		? (e.path as unknown[]).filter(
				(p): p is string | number =>
					typeof p === "string" || typeof p === "number",
			)
		: undefined;
	// path looks like ["fields", <fieldId>, <locale>, ...]
	const field =
		path && path[0] === "fields" && typeof path[1] === "string"
			? path[1]
			: undefined;
	const locale =
		path && path[0] === "fields" && typeof path[2] === "string"
			? path[2]
			: undefined;
	const link = readLink(e.link);
	return {
		name: typeof e.name === "string" ? e.name : undefined,
		message: typeof e.message === "string" ? e.message : undefined,
		field,
		locale,
		path,
		link,
	};
}

/**
 * @param err anything thrown/rejected by a publish call
 */
export function parsePublishError(err: unknown): IPublishFailure {
	let body: Json | undefined;
	let fallbackMessage = "Unknown error";

	if (typeof err === "string") {
		fallbackMessage = err;
		body = tryParseJson(err);
	} else if (isObject(err) || err instanceof Error) {
		const e = err as unknown as Json;
		const fromMessage = tryParseJson(e.message);
		if (fromMessage) {
			body = fromMessage;
		} else if (isObject(e.error)) {
			// bulk action / scheduled action payload
			body = e.error;
		} else if (isObject(e.data) && (e.data.details || e.data.message)) {
			body = e.data;
		} else {
			body = e;
		}
		if (typeof e.message === "string" && !fromMessage) {
			fallbackMessage = e.message;
		}
	}

	const details = body?.details ?? (isObject(err) ? err.details : undefined);
	const detailErrors = readDetailErrors(details).map(toDetail);
	const message =
		(typeof body?.message === "string" && body.message) || fallbackMessage;
	const sys = isObject(body?.sys) ? body.sys : undefined;
	const status =
		typeof body?.status === "number"
			? body.status
			: typeof sys?.status === "number"
				? sys.status
				: undefined;
	const requestId =
		typeof body?.requestId === "string"
			? body.requestId
			: isObject(body?.sys) && typeof body.sys.requestId === "string"
				? body.sys.requestId
				: undefined;

	return {
		message,
		status,
		code: typeof sys?.id === "string" ? sys.id : undefined,
		requestId,
		details: detailErrors,
	};
}

/** Editor URL for the entry/asset a broken link points at. Returns undefined when unknown. */
export function linkTargetUrl(
	link: { id: string; linkType: string },
	context: Pick<IEditorLinkSys, "space" | "environment">,
): string | undefined {
	if (link.linkType !== "Entry" && link.linkType !== "Asset") return undefined;
	return getEditorEntry({
		id: link.id,
		type: link.linkType,
		space: context.space,
		environment: context.environment,
	});
}

/**
 * One-line, human readable explanation of a single detail, e.g.
 * `Link to Entry 3k2U… not found — field "body", locale es-US`.
 */
export function describePublishDetail(d: IPublishErrorDetail): string {
	const where = [
		d.field ? `field "${d.field}"` : undefined,
		d.locale ? `locale ${d.locale}` : undefined,
	]
		.filter(Boolean)
		.join(", ");
	let what: string;
	if (d.name === "notResolvable" && d.link) {
		what = `Link to ${d.link.linkType} ${d.link.id} cannot be resolved (missing, deleted or in another space)`;
	} else if (d.link) {
		what = `${d.message ?? d.name ?? "Problem"} (${d.link.linkType} ${d.link.id})`;
	} else {
		what = d.message ?? d.name ?? "Validation problem";
	}
	return where ? `${what} — ${where}` : what;
}
