import {
  TOP_MATCH_THRESHOLD,
  asAverageScore,
  asCount,
  asIso,
  assembleRoleStats,
  mergeSourceCounts,
  sourceLabel,
  weekWindowStart,
} from './role-stats';

describe('role-stats helpers', () => {
  it('counts treat null, non-numeric and negative values as zero', () => {
    expect(asCount(12)).toBe(12);
    expect(asCount(12.4)).toBe(12);
    expect(asCount('3')).toBe(3);
    expect(asCount(null)).toBe(0);
    expect(asCount(undefined)).toBe(0);
    expect(asCount(-4)).toBe(0);
  });

  it('rounds an average score and keeps "no scores" as null, not zero', () => {
    expect(asAverageScore(87.6)).toBe(88);
    expect(asAverageScore('81')).toBe(81);
    expect(asAverageScore(null)).toBeNull();
    expect(asAverageScore(undefined)).toBeNull();
  });

  it('serialises last-search dates to ISO and drops invalid values', () => {
    expect(asIso(new Date('2026-11-23T14:32:00.000Z'))).toBe(
      '2026-11-23T14:32:00.000Z',
    );
    expect(asIso('2026-11-23T14:32:00.000Z')).toBe('2026-11-23T14:32:00.000Z');
    expect(asIso(null)).toBeNull();
    expect(asIso('')).toBeNull();
  });

  it('starts the "this week" window seven days before now', () => {
    const now = new Date('2026-11-29T15:00:00.000Z');
    expect(weekWindowStart(now).toISOString()).toBe('2026-11-22T15:00:00.000Z');
  });

  it('groups Vertex and LinkedIn under LinkedIn, and keeps GitHub distinct', () => {
    expect(sourceLabel('Vertex')).toBe('LinkedIn');
    expect(sourceLabel('linkedin')).toBe('LinkedIn');
    expect(sourceLabel('GitHub')).toBe('GitHub');
    expect(sourceLabel('Chrome extension')).toBe('Chrome extension');
    expect(sourceLabel('  ')).toBeNull();
    expect(
      mergeSourceCounts([
        { source: 'Vertex', count: 8 },
        { source: 'LinkedIn', count: 2 },
        { source: 'GitHub', count: 3 },
        { source: '', count: 9 },
      ]),
    ).toEqual([
      { name: 'LinkedIn', count: 10 },
      { name: 'GitHub', count: 3 },
    ]);
  });

  it('assembles a stats payload with the published top-match threshold', () => {
    const stats = assembleRoleStats({
      results: {
        candidates: 12,
        candidatesThisWeek: 4,
        shortlisted: 2,
        reviewing: 1,
        notSuitable: 3,
        averageScore: 81.2,
        topMatches: 5,
      },
      searches: {
        searches: 3,
        lastSearchAt: new Date('2026-11-29T10:00:00.000Z'),
        pagesLoaded: 9,
      },
      sources: [{ source: 'Vertex', count: 10 }],
      locations: [
        { city: 'Cape Town', countryCode: 'ZA', count: 6 },
        { city: '  ', countryCode: null, count: 2 },
      ],
      credits: { creditsUsed: 7 },
    });

    expect(stats.averageScore).toBe(81);
    expect(stats.topMatchThreshold).toBe(TOP_MATCH_THRESHOLD);
    expect(stats.sources).toEqual([{ name: 'LinkedIn', count: 10 }]);
    expect(stats.topLocations).toEqual([
      { city: 'Cape Town', countryCode: 'ZA', count: 6 },
    ]);
    expect(stats.lastSearchAt).toBe('2026-11-29T10:00:00.000Z');
    expect(stats.creditsUsed).toBe(7);
  });
});
