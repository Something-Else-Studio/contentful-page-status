# Project Context: Contentful Page Status App

## Rules
- **Always update documentation (CLAUDE.md and README.md) when making code changes.**
- Ensure that technical details in the documentation match the implementation.

This is a Contentful app that provides intelligent publishing capabilities for content with complex dependency structures. The app helps content editors ensure all referenced content is published before publishing the main entry, and can also propagate changes made to a shared component upward to all pages/articles that use it.

## Core Functionality

The app's main purpose is to:
1. Recursively analyze all content references within an entry
2. Identify unpublished or out-of-date dependencies
3. Enable batch publishing of all dependencies with one click
4. Allow scheduling of content publication for future dates
5. For non-root entries (components): find all root nodes that use this component (lightweight upward discovery) and *shallow-republish just those page/article entries* after the component is (deep) published ("reverse publish" / "touch pages"). This avoids the previous heavy per-page tree analysis and side-publishing of unrelated drafts on the pages.

## Tech Stack

- **React 18.3** with TypeScript 6
- **Vite 8** for building and development
- **Node.js 24** (pinned via `.nvmrc` and `engines`)
- **pnpm 11** for package management
- **Contentful App SDK 4** for integration
- **Forma 36 v6** (Contentful's design system)
- **Contentful Management API client 12** for content operations
- **Vitest 4** for testing

## Code Structure

```
/
├── src/
│ ├── index.tsx               # App entry point and SDK initialization
│ ├── App.tsx                # Location router component
│ ├── lib/
│ │ ├── types.ts           # All shared interfaces and types
│ │ ├── debug.ts           # debugLog/debugError gated by DEBUG_ENABLED; logError always on for operational failures
│ │ ├── utils.ts           # Pure helpers: ROOT_CONTENT_TYPES, getEntryLabel, getEditorEntry, etc.
│ │ ├── references.ts      # Fetch logic: fetchReferencesIteratively, fetchUpstreamRoots, buildReferenceInformation, cache
│ │ ├── publish.ts         # Publish orchestration: doPublish, doReversePublish
│ │ └── publishError.ts    # parsePublishError: CMA/App SDK/bulk-action errors -> message + per-field/locale link details
│ ├── locations/
│ │ ├── Sidebar.tsx        # React component only (~300 lines)
│ │ └── ConfigScreen.tsx   # App configuration screen (allows customizing ROOT_CONTENT_TYPES via installation parameters)
│ └── components/
│ └── LocalhostWarning.tsx # Dev environment warning
├── test/
│ └── mocks/               # Test mocks for SDK and CMA
├── package.json             # Dependencies and scripts
├── .nvmrc                   # Node 24 pin
├── pnpm-workspace.yaml      # pnpm config (React 18 overrides)
├── vite.config.mts         # Vite + Vitest + PNA dev-server config
└── tsconfig.json           # TypeScript configuration
```

## Key Files

### `src/lib/types.ts`
All shared interfaces. Includes `IEntrySysLike` (minimal sys shape accepted by `buildReferenceInformation` — satisfies both `EntrySys` from app-sdk and `EntryProps.sys` from contentful-management without casting), `IEditorLinkSys` (minimal shape for `getEditorEntry`), and `EntryReferenceError` (derived from `EntryReferenceProps["errors"]` since contentful-management v12 no longer exports it from the package root).

### `src/lib/references.ts`
Core fetch logic:
- `fetchReferencesIteratively()`: Downward BFS — recursively fetches all outgoing dependencies. Results cached for 60 s by entry ID. Cache is explicitly cleared (via exported `clearReferenceCache(entryId)`) on publish completion (in `finishPublishSuccess`) and at the start of every manual `retrieveInformation`/`Refresh` (including the "Refresh to check status" note). This ensures post-publish scans see the true state and prevents VersionMismatch (stale `sys.version` in the entity objects passed to CMA publish) on re-attempts.
- Archived entities (`sys.archivedVersion` / `sys.archivedAt`, helper `isArchived` in utils) are ignored by the downward scan (not errors, not in draft/updated lists) and by `fetchUpstreamRoots` (dropped from roots, not traversed, so never in "Used on" or reverse-publish).
- Warnings (`IScanWarning`, non-blocking, never counted in `errorCount`): a linked root that is unpublished (`unpublished`) or archived (`archived`), and `duplicate-slug` from `findDuplicateSlugWarnings()` (one `getMany` per distinct content type + slug via `fields.slug`, ignoring archived matches, capped at 50). Carried on `IAllReferences.warnings` → `IReferenceInformation.warnings`; `fetchUpstreamRoots` returns its own `warnings` for upstream roots.
- Blocking errors (missing/inaccessible entries and assets, fetch failures) are built by `blockingError()` with `sys` (incl. space/environment for editor links) and `details.label`, `details.slug`, `details.referrers` (each with `referrerLabel`).
- `buildReferenceInformation()`: Builds `IReferenceInformation` from raw references. Parameter typed as `IEntrySysLike` (no unsafe casts needed).
- `fetchUpstreamRoots()`: Upward BFS via `links_to_entry` CMA query. Returns all root-type ancestors plus a `failedLookups` count. Caps: Sidebar shows at most `UPSTREAM_ROOT_LIMIT` (50) in the checkbox list (discovery itself walks all); the "Used on" header reflects the total discovered count. No longer performs full per-root downward scans.

### `src/lib/publish.ts`
- `doPublish()`: Immediate or scheduled publishing of a dependency set. Optional `overrideEntry` publishes a different entry than the current sidebar entry.
- `doReversePublish()`: Publishes the component first (unless `skipComponentPublish`), then each selected safe upstream root in sequence.

### `src/lib/utils.ts`
Pure, SDK-free helpers: `ROOT_CONTENT_TYPES`, `getEntryLabel`, `getEntrySlug`, `getLinksFromEntry`, `getMissingIds`, `isArchived`, `getRawSlug`, `getEditorEntry` (typed with `IEditorLinkSys` — no `EntityMetaSysProps` cast).

### `src/locations/Sidebar.tsx`
React component only (~810 lines). Opens in an **Idle** state — no dependency scan runs until the user clicks **Refresh**. After Refresh, uses two loading phases ("Scanning dependencies…" / "Finding pages that use this…") with distinct progress labels and detail text. For components, upstream discovery is lightweight (just the `links_to_entry` BFS; no per-root deep tree analysis). Shows upstream roots left-aligned with slug labels, per-page checkboxes (plus select-all), truncated-count note (when more than 50 roots exist), and failed-lookup warning. (Badges are present but all treated as selectable.)

When there are blocking errors, the red banner lists every blocker (label, slug, editor link, referrer) and a Refresh button; Publish/Schedule are not rendered. The "N items need publishing" list is still shown. Warnings render in a yellow Note (label, slug, link, reason, related links for duplicate slugs) regardless of publish state and never hide Publish.

When dependencies need publishing (no errors):
- The action row shows the main Publish (or "Publish + N pages") / Schedule... buttons stacked on the left and a refresh icon-only `IconButton` (with `ArrowClockwiseIcon`) on the right (non-wrapping full-width row).
- Below the action row, in smaller font (0.8em): a full-width non-wrapping "N items need publishing:" header (block, nowrap), followed directly below it by the vertical list of specific draft/updated entries and assets.
- Each item in the list is a left-aligned editor link + right-aligned `Badge` ("draft" warning or "changed" primary), rendered as a `Stack` of `Flex` rows (consistent row style with the "Used on" upstream list; no `<List>` bullets).
- The list appears below the "N items need publishing" label as requested for visual hierarchy.

Up-to-date status reads "This entry is up to date" (not dependency count, which is 0 for leaf components). After any publish (success or with per-item errors such as VersionMismatch), the flow always returns to Idle with the "Publish complete. Refresh to check status." note (the Publishing UI is never left stuck; a Refresh button is rendered in the note when `publishStatus.errors > 0`). The references cache is cleared on publish completion and on the next Refresh; entities are re-fetched immediately before each CMA publish call. The user must Refresh to rescan after the note. Switching entries resets to Idle and clears stale scan data.

## Two Operating Modes

The sidebar detects whether the current entry is a root node (`ROOT_CONTENT_TYPES.includes(contentTypeId)`):

**Root mode** (article, page, pageVariant, customType, articleType, tag, tagType, person, ...): Existing behaviour — traverse all dependencies downward, publish them, then publish the root. These are the content types that have their own component trees and are treated as top-level publishable units (see full list + rationale in `src/lib/utils.ts`).

**Component mode** (any content type not in ROOT_CONTENT_TYPES): After fetching the component's own dependencies, `fetchUpstreamRoots()` is called to find all pages/articles (and other roots like customType, tagType, person, pageVariant, etc.) that (directly or indirectly) reference this component. (Lightweight discovery only — no per-root deep scans or "safe tree" analysis.) The UI shows a left-aligned "Used on N pages" section with slug labels and checkboxes (all discovered roots selected by default). The publish button label reflects the selected count (`Publish + N pages` or `Publish N pages` when the component is up to date). Selected roots are passed to `doReversePublish`, which does a deep publish of the component (unless `skipComponentPublish`), then *shallow* republishes just the selected root page/article/etc. entries themselves. This "touches" the pages so their published snapshots pick up the new component version (and triggers their revalidation webhooks) without walking/publishing the pages' other dirty children or sub-trees. When the component is already up to date, selecting pages still works for shallow-republishing just the pages.

## Development Commands

```bash
# Install dependencies
pnpm install

# Start development server (runs on http://localhost:3000)
pnpm run dev

# Run tests
pnpm test

# Build for production
pnpm run build

# Create app definition in Contentful
pnpm run create-app-definition

# Upload to Contentful
pnpm run upload
```

## Common Development Tasks

### Adding a New Feature

1. Most features will be added to `src/locations/Sidebar.tsx`
2. Use Forma 36 components from `@contentful/f36-components`
3. Follow existing patterns for state management with React hooks

### Modifying the Publishing Logic

The publishing logic in `doPublish()` follows this order:
1. Publish (or schedule) all draft/updated assets first
2. Then publish (or schedule) all draft/updated entries
3. Finally publish (or schedule) the main entry
4. Handle errors and show appropriate messages

For the component reverse flow (`doReversePublish` + `republishRoot`): deep `doPublish` the component (unless `skipComponentPublish`), *then* for each selected root call `republishRoot` which does a *shallow* publish/schedule of just that page/article entry (no dep walk). This is the refined "publish shared thing then republish the pages that embed it" behaviour (lighter, no side effects on sibling children).

Internals for robustness (added to address VersionMismatch + stuck UI after publish): `publishImmediately` and `republishRoot` now perform a fresh `sdk.cma.xxx.get(...)` immediately before the publish (non-scheduled paths) so the object carries the current `sys.version`; `doReversePublish` now aggregates success from every `republishRoot` and returns an accurate `ok` boolean; Sidebar promise handlers always settle to Idle (via `finishPublishSuccess` which also clears the references cache) regardless of `ok`. A recovery Refresh button appears in the Publishing note on errors. See also the cache description in references.ts.

### Updating Root Content Types

In `fetchReferencesIteratively()` and `fetchUpstreamRoots()`, the types in `ROOT_CONTENT_TYPES` are treated specially:
- During downward traversal: recursion stops at them (they are page boundaries). An unpublished or archived referenced root becomes a non-blocking warning (archived ones are otherwise ignored).
- During upward discovery (component mode): these are the ancestors that get collected and offered for selective shallow republish.

The list is **now configurable** via the app's installation parameters (set on the ConfigScreen). If a custom `rootContentTypes` array is provided in the installation parameters, it is used; otherwise it falls back to the built-in default list in `src/lib/utils.ts`.

The built-in defaults (and rationale) are documented in `src/lib/utils.ts` and come from the se-core-product model + real usage on brightline and pedestal sites (page, article, pageVariant, customType, articleType, tag, tagType, person, ...).

To customize per space/installation, go to the app's configuration screen in Contentful and set the comma-separated list of content type IDs. The Sidebar and reference traversal code will pick up the configured value via `sdk.app.getParameters()`.

```typescript
const ROOT_CONTENT_TYPES = [
  'article',
  'articleType',
  'customType',
  'page',
  'pageVariant',
  'person',
  'tag',
  'tagType',
];
```

### Working with the Contentful SDK

Key SDK objects available:
- `sdk.entry`: Current entry being edited
- `sdk.space`: Current space information
- `sdk.user`: Current user
- `sdk.cma`: Contentful Management API client

### API Patterns

Fetching entries:
```typescript
const response = await sdk.cma.entry.getMany({
 query: {
 'sys.id[in]': ids.join(','),
 include: 2
 }
});
```

Publishing content:
```typescript
await sdk.cma.entry.publish({ entryId }, entry);
```

Creating scheduled actions:
```typescript
await sdk.cma.scheduledAction.create({
 entity: { sys: { id: entryId, type: 'Link', linkType: 'Entry' } },
 environment: { sys: { id: environment.sys.id, type: 'Link', linkType: 'Environment' } },
 scheduledFor: { datetime: scheduledDate },
 action: 'publish'
});
```

## Testing Strategy

- Unit tests use Vitest with React Testing Library
- Mocks are provided for Contentful SDK and CMA
- Test files should be colocated with components
- Run tests before committing changes

## Error Handling

The app handles several error scenarios:
- Missing references (shows as named blocking errors in UI); unpublished/archived linked pages and duplicate slugs (non-blocking warnings)
- Publishing failures (e.g. VersionMismatch 409 from stale `sys.version` on CMA publish, or other errors) — caught per-item, shown live in the Publishing progress Note (with list of errored ids + a Refresh recovery button), and the promise always settles: on success the UI returns to the Idle "Publish complete. Refresh to check status." note; on failure it stays on the Publishing note (reasons + Refresh button) until the user clicks Refresh. Cache is cleared and fresh entity GETs are done immediately before publish to mitigate.
- API rate limits (should implement retry logic if needed)

When an entry or asset is reported as missing or inaccessible, the app tracks which entry (and content type) referenced it. "Entry not found" and "Missing asset" console messages include this referrer info (e.g. `Entry not found: <id> (referenced from: Entry <refId> [contentType])`) so you can locate the broken reference. The same referrer data is attached to the error object as `details.referrers` for potential UI use.

Publish-time errors such as `VersionMismatch` (HTTP 409 with `X-Contentful-Version` header) are logged via `logError` (always on) and surfaced in the in-progress UI; they no longer leave the sidebar stuck (the Refresh button in the Publishing note always recovers) and the references cache + pre-publish GETs protect against the common stale-version case after a prior publish + "Refresh to check".

### Publish failure reasons
`parsePublishError()` (`src/lib/publishError.ts`) parses what a publish call rejects with (CMA errors carry a JSON string in `message`; App SDK errors may carry `details`/`data`; bulk/scheduled action payloads use `error`). It extracts message, status, code (e.g. `UnresolvedLinks`), requestId and `details.errors[]` (name, field, locale from `path`, `link {id, linkType}`). `IPublishStatus.errorItems` carries one `{sys, failure}` per failed entity (including the main entry), and the Publishing note shows the reason, per-field/locale details and a link to each broken target. On failure the sidebar now stays on that note (Refresh resets) instead of flipping straight to Idle. `getLinksFromEntry` scans all locales and Rich Text nodes (`data.target`), so the pre-publish scan names missing targets with their field/locale in blockers.

## Performance Considerations

- Excludes certain content types to avoid infinite recursion
- Uses `include` parameter to reduce API calls
- Shows progress indicators for long operations
- Fetches in batches when possible

## Deployment

1. Build the app: `pnpm run build`
2. Upload to Contentful: `pnpm run upload`
3. For CI/CD, use: `pnpm run upload-ci` with environment variables:
 - `CONTENTFUL_ORG_ID`
 - `CONTENTFUL_APP_DEF_ID`
 - `CONTENTFUL_ACCESS_TOKEN`

## Important Notes

- The app only works within Contentful's web app (not standalone)
- Requires proper permissions to publish content
- Different behavior in master vs other environments
- Some content types are intentionally excluded from processing

## Debugging Tips

1. Use browser DevTools to inspect API calls
2. Verbose console output (reference traversal, stats, missing-entry diagnostics) is **off by default**. Enable via `VITE_DEBUG=true` when running dev (`pnpm run dev`), or set `DEBUG_FROM_SOURCE = true` in [`src/lib/debug.ts`](src/lib/debug.ts). Publish and sidebar fetch errors always use `logError` (not gated).
3. The localhost warning component helps identify dev environment
4. Chrome 142+ Local Network Access: the Vite dev server must respond to PNA preflights from `app.contentful.com` with `Access-Control-Allow-Private-Network: true` (see `vite.config.mts`)
5. Most errors are caught and displayed in the UI

## Future Improvements to Consider

- Add configuration options for excluded content types
- Implement retry logic for failed publishes
- Add more granular progress tracking
- Support for bulk operations across multiple entries
- Caching to improve performance for large content trees