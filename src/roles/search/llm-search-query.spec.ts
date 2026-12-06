import {
  buildSearchQueryInput,
  buildSearchQueryPrompt,
  MAX_OR_TERMS,
  MAX_QUERY_LENGTH,
  validateLlmQuery,
} from './llm-search-query';
import { ParsedRoleFilters } from './role-filter-parser';

const SITE = 'site:linkedin.com/in';

const filters: ParsedRoleFilters = {
  jobTitles: [
    {
      priority: 'ESSENTIAL',
      nonNegotiable: false,
      value: { titles: ['Account Manager'], option: 'main_title' },
    },
  ],
  skills: [
    { priority: 'ESSENTIAL', nonNegotiable: false, value: ['Client service'] },
    { priority: 'OPTIONAL', nonNegotiable: false, value: ['Excel'] },
  ],
  languages: [],
  industry: {
    priority: 'ESSENTIAL',
    nonNegotiable: false,
    value: 'Advertising',
  },
  companies: [
    {
      priority: 'ESSENTIAL',
      nonNegotiable: false,
      value: { names: ['Acme'], type: 'exclude' },
    },
  ],
  education: [
    {
      priority: 'ESSENTIAL',
      nonNegotiable: false,
      value: {
        qualifications: ['BCom'],
        institutions: [],
        institutionType: 'include',
      },
    },
  ],
  experience: {
    priority: 'ESSENTIAL',
    nonNegotiable: false,
    value: { minYears: 5 },
  },
  location: {
    priority: 'ESSENTIAL',
    nonNegotiable: false,
    value: {
      countryCode: 'ZA',
      regions: [{ type: 'city', value: 'Cape Town' }],
      remoteWork: true,
      workAuthorizationRequired: false,
    },
  },
};

describe('validateLlmQuery', () => {
  it('accepts a valid query, trimming and collapsing whitespace', () => {
    expect(
      validateLlmQuery(
        `  ${SITE}\n("account manager" OR "client director")  \n`,
      ),
    ).toBe(`${SITE} ("account manager" OR "client director")`);
  });

  it('strips code fences the model may add', () => {
    expect(validateLlmQuery('```\n' + SITE + ' ("a")\n```')).toBe(
      `${SITE} ("a")`,
    );
  });

  it.each([
    ['empty', '   '],
    ['no site operator', '("account manager" OR "client director")'],
    ['site operator not first', `("a") ${SITE}`],
    ['prose before the query', `Sure! ${SITE} ("a")`],
    ['unbalanced quotes', `${SITE} ("account manager OR "client director")`],
    ['unclosed paren', `${SITE} ("a" OR "b"`],
    ['stray close paren', `${SITE} "a")`],
    ['empty group', `${SITE} ()`],
    ['too long', `${SITE} ("${'a'.repeat(MAX_QUERY_LENGTH)}")`],
    [
      'oversized OR group',
      `${SITE} (${Array.from({ length: MAX_OR_TERMS + 1 }, (_, i) => `"t${i}"`).join(' OR ')})`,
    ],
  ])('rejects %s', (_label, raw) => {
    expect(validateLlmQuery(raw)).toBeNull();
  });

  it('allows a group of exactly the maximum size and escaped quotes', () => {
    const group = Array.from(
      { length: MAX_OR_TERMS },
      (_, i) => `"t${i}"`,
    ).join(' OR ');
    expect(validateLlmQuery(`${SITE} (${group})`)).not.toBeNull();
    expect(validateLlmQuery(`${SITE} ("say \\"hi\\"")`)).not.toBeNull();
  });

  it('does not count parentheses inside quoted phrases', () => {
    expect(validateLlmQuery(`${SITE} ("CA(SA" OR "b")`)).not.toBeNull();
  });
});

describe('buildSearchQueryInput', () => {
  it('keeps mandatory filters and the industry, leaving optional rows out', () => {
    const input = buildSearchQueryInput(filters, ' Account Manager ', [
      'Western Cape',
    ]);
    expect(input).toEqual({
      roleName: 'Account Manager',
      industry: 'Advertising',
      titles: ['Account Manager'],
      skills: [['Client service']],
      languages: [],
      location: { places: ['Western Cape'], remote: true, placeMatters: true },
      minYearsExperience: 5,
      excludeCompanies: ['Acme'],
      includeCompanies: [],
      education: [{ qualifications: ['BCom'], institutions: [] }],
    });
  });

  it('has no industry or location when the filters have none', () => {
    const input = buildSearchQueryInput(
      {
        jobTitles: [],
        skills: [],
        languages: [],
        companies: [],
        education: [],
      },
      undefined,
    );
    expect(input).toMatchObject({
      roleName: null,
      industry: null,
      location: null,
    });
  });
});

describe('buildSearchQueryPrompt', () => {
  it('passes the industry context and filters, and the syntax and breadth rules', () => {
    const prompt = buildSearchQueryPrompt(
      buildSearchQueryInput(filters, 'Account Manager', ['Western Cape']),
    );
    expect(prompt).toContain('Industry context: "Advertising"');
    expect(prompt).toContain('"Account Manager"');
    expect(prompt).toContain('"Client service"');
    expect(prompt).toContain(`start with ${SITE}`);
    expect(prompt).toContain(`at most ${MAX_OR_TERMS} terms per OR group`);
    expect(prompt).toContain('Do NOT require a degree');
    expect(prompt).toContain('look-alike titles');
  });

  it('asks the model to infer the industry when none is given', () => {
    const prompt = buildSearchQueryPrompt(
      buildSearchQueryInput(
        { ...filters, industry: undefined },
        'Account Manager',
      ),
    );
    expect(prompt).toContain('Industry context: not given');
  });
});
