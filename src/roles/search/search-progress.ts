// How far a role's paged search has got and how its last run ended, kept on
// the active filter set's metadata so it survives reloads and restarts, and a
// new filter set starts from page 1.
export const SEARCH_PROGRESS_KEY = 'searchProgress';

// Where a run stands once no job is working on it. 'running' is written while
// a job works; read back with no job alive, it means the worker died.
export const SEARCH_RUN_STATUSES = [
  'running',
  'paused',
  'stopped',
  'complete',
  'failed',
] as const;
export type SearchRunStatus = (typeof SEARCH_RUN_STATUSES)[number];

export type SearchProgress = {
  version: 1;
  // 0 until the first page of a run from scratch is saved.
  pagesLoaded: number;
  // The opaque s1. token for the next page; null before page 1 and once
  // every page is loaded.
  nextPageToken: string | null;
  // Set by Look deeper: pagesLoaded when the broader query (see
  // broadenFilters) took over from the role's own, exhausted one. Null while
  // the run is still on the role's own query.
  broadFrom: number | null;
  estimatedTotal: number | null;
  status: SearchRunStatus;
  error: string | null;
  updatedAt: string;
};

export type SearchProgressPatch = Partial<
  Omit<SearchProgress, 'version' | 'updatedAt'>
>;

// What the app sees: the resume token stays on the server.
export type PublicSearchProgress = Omit<
  SearchProgress,
  'version' | 'nextPageToken' | 'broadFrom'
> & { hasMore: boolean };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

// The current query has no pages left. A broader pass that hasn't loaded a
// page yet isn't: it starts from its own first page.
export const isExhausted = (progress: SearchProgress) =>
  progress.pagesLoaded > (progress.broadFrom ?? 0) &&
  progress.nextPageToken === null;

export function parseSearchProgress(metadata: unknown): SearchProgress | null {
  const raw = isRecord(metadata) ? metadata[SEARCH_PROGRESS_KEY] : undefined;
  if (!isRecord(raw) || raw.version !== 1) return null;
  const { pagesLoaded, nextPageToken, estimatedTotal, status, error } = raw;
  if (typeof pagesLoaded !== 'number' || pagesLoaded < 0) return null;
  if (nextPageToken !== null && typeof nextPageToken !== 'string') return null;
  const progress: SearchProgress = {
    version: 1,
    pagesLoaded,
    nextPageToken,
    broadFrom: typeof raw.broadFrom === 'number' ? raw.broadFrom : null,
    estimatedTotal: typeof estimatedTotal === 'number' ? estimatedTotal : null,
    // Progress saved before runs had a status ended after a page.
    status: 'stopped',
    error: typeof error === 'string' ? error : null,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
  };
  if (SEARCH_RUN_STATUSES.includes(status as SearchRunStatus)) {
    progress.status = status as SearchRunStatus;
  } else if (isExhausted(progress)) {
    progress.status = 'complete';
  }
  return progress;
}

export function mergeSearchProgress(
  current: SearchProgress | null,
  patch: SearchProgressPatch,
  now = new Date(),
): SearchProgress {
  return {
    version: 1,
    pagesLoaded: 0,
    nextPageToken: null,
    broadFrom: null,
    estimatedTotal: null,
    status: 'running',
    error: null,
    ...current,
    ...patch,
    updatedAt: now.toISOString(),
  };
}

export function withSearchProgress(
  metadata: unknown,
  progress: SearchProgress,
): Record<string, unknown> {
  return {
    ...(isRecord(metadata) ? metadata : {}),
    [SEARCH_PROGRESS_KEY]: progress,
  };
}

export function toPublicSearchProgress(
  progress: SearchProgress,
): PublicSearchProgress {
  const { pagesLoaded, estimatedTotal, status, error, updatedAt } = progress;
  return {
    pagesLoaded,
    hasMore: !isExhausted(progress),
    estimatedTotal,
    status,
    error,
    updatedAt,
  };
}

// Filter-set metadata as the API returns it, with the progress made public.
export function publicFilterMetadata(
  metadata: unknown,
): Record<string, unknown> {
  if (!isRecord(metadata)) return {};
  const rest = { ...metadata };
  delete rest[SEARCH_PROGRESS_KEY];
  const progress = parseSearchProgress(metadata);
  if (!progress) return rest;
  return { ...rest, [SEARCH_PROGRESS_KEY]: toPublicSearchProgress(progress) };
}

// Decides what start/resume/deeper should write, under a row lock on Vercel
// so two overlapping requests cannot both run (or overwrite each other's
// progress). runningFresh means a run claimed this row recently enough that
// it is still in flight.
export type SearchRunPlan =
  | { action: 'noop' }
  | { action: 'already-running' }
  | { action: 'claimed'; patch: SearchProgressPatch };

export function planSearchRun(
  progress: SearchProgress | null,
  {
    restart = false,
    deeper = false,
    canBroaden = false,
    runningFresh = false,
  }: {
    restart?: boolean;
    deeper?: boolean;
    canBroaden?: boolean;
    runningFresh?: boolean;
  },
): SearchRunPlan {
  if (runningFresh) return { action: 'already-running' };
  if (deeper && !restart) {
    if (
      !progress ||
      progress.broadFrom !== null ||
      !isExhausted(progress) ||
      !canBroaden
    ) {
      return { action: 'noop' };
    }
    return {
      action: 'claimed',
      patch: {
        broadFrom: progress.pagesLoaded,
        nextPageToken: null,
        status: 'running',
        error: null,
      },
    };
  }
  if (!restart && progress && isExhausted(progress)) return { action: 'noop' };
  if (restart) {
    return {
      action: 'claimed',
      patch: {
        pagesLoaded: 0,
        nextPageToken: null,
        broadFrom: null,
        estimatedTotal: null,
        status: 'running',
        error: null,
      },
    };
  }
  return {
    action: 'claimed',
    patch: { status: 'running', error: null },
  };
}
