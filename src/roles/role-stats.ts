// Role overview KPIs, computed from stored rows only (no placeholders).
// "This week" is the last 7 days so the window does not depend on a timezone.
export const CANDIDATES_RECENT_DAYS = 7;
export const TOP_MATCH_THRESHOLD = 80;

export type RoleStatsSource = {
  name: string;
  count: number;
};

export type RoleStatsLocation = {
  city: string;
  countryCode: string | null;
  count: number;
};

export type RoleStats = {
  candidates: number;
  candidatesThisWeek: number;
  shortlisted: number;
  reviewing: number;
  notSuitable: number;
  // Null when no non-disqualified result has a score.
  averageScore: number | null;
  topMatches: number;
  topMatchThreshold: number;
  searches: number;
  lastSearchAt: string | null;
  pagesLoaded: number;
  sources: RoleStatsSource[];
  topLocations: RoleStatsLocation[];
  creditsUsed: number;
};

export type ResultStatsRow = {
  candidates: number;
  candidatesThisWeek: number;
  shortlisted: number;
  reviewing: number;
  notSuitable: number;
  averageScore: unknown;
  topMatches: number;
};

export type SearchStatsRow = {
  searches: number;
  lastSearchAt: Date | string | null;
  pagesLoaded: number;
};

export type SourceCountRow = {
  source: string | null;
  count: number;
};

export type LocationCountRow = {
  city: string;
  countryCode: string | null;
  count: number;
};

export type CreditsRow = {
  creditsUsed: number;
};

export function weekWindowStart(now = new Date()): Date {
  return new Date(now.getTime() - CANDIDATES_RECENT_DAYS * 24 * 60 * 60 * 1000);
}

export function asCount(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

// Scores are stored as integers; a missing AVG is "no scores", not zero.
export function asAverageScore(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n) : null;
}

export function asIso(value: Date | string | null | undefined): string | null {
  if (value == null || value === '') return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function sourceLabel(raw: string | null | undefined): string | null {
  const name = raw?.trim();
  if (!name) return null;
  const key = name.toLowerCase();
  if (key === 'vertex' || key === 'linkedin') return 'LinkedIn';
  if (key === 'github') return 'GitHub';
  return name;
}

export function mergeSourceCounts(rows: SourceCountRow[]): RoleStatsSource[] {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const name = sourceLabel(row.source);
    if (!name) continue;
    counts.set(name, (counts.get(name) ?? 0) + asCount(row.count));
  }
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .filter((row) => row.count > 0)
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

export function mapLocationCounts(
  rows: LocationCountRow[],
): RoleStatsLocation[] {
  return rows
    .map((row) => ({
      city: row.city.trim(),
      countryCode: row.countryCode?.trim() || null,
      count: asCount(row.count),
    }))
    .filter((row) => row.city && row.count > 0);
}

export function assembleRoleStats({
  results,
  searches,
  sources,
  locations,
  credits,
}: {
  results: ResultStatsRow;
  searches: SearchStatsRow;
  sources: SourceCountRow[];
  locations: LocationCountRow[];
  credits: CreditsRow;
}): RoleStats {
  return {
    candidates: asCount(results.candidates),
    candidatesThisWeek: asCount(results.candidatesThisWeek),
    shortlisted: asCount(results.shortlisted),
    reviewing: asCount(results.reviewing),
    notSuitable: asCount(results.notSuitable),
    averageScore: asAverageScore(results.averageScore),
    topMatches: asCount(results.topMatches),
    topMatchThreshold: TOP_MATCH_THRESHOLD,
    searches: asCount(searches.searches),
    lastSearchAt: asIso(searches.lastSearchAt),
    pagesLoaded: asCount(searches.pagesLoaded),
    sources: mergeSourceCounts(sources),
    topLocations: mapLocationCounts(locations),
    creditsUsed: asCount(credits.creditsUsed),
  };
}
