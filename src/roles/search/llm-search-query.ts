import { LINKEDIN_PROFILE_SITE } from '../../common/constants/google';
import { countryName } from './filter-terms';
import { ParsedFilterRow, ParsedRoleFilters } from './role-filter-parser';
import { locationMatters, remoteAllowed } from './work-types';

// An LLM-written Boolean query for Vertex, used instead of the rule-based
// builder when it validates. Anything that fails validation, or any error,
// means the caller falls back to buildSearchQuery.

export const MAX_QUERY_LENGTH = 1200;
// OR terms allowed in one parenthesised group.
export const MAX_OR_TERMS = 12;

export type SearchQueryInput = {
  roleName: string | null;
  industry: string | null;
  titles: string[];
  skills: string[][];
  languages: string[][];
  location: {
    places: string[];
    remote: boolean;
    placeMatters: boolean;
  } | null;
  minYearsExperience: number | null;
  excludeCompanies: string[];
  includeCompanies: string[];
  education: { qualifications: string[]; institutions: string[] }[];
};

const isMandatory = (row: ParsedFilterRow<unknown>) =>
  row.priority === 'ESSENTIAL' || row.nonNegotiable;

// The mandatory filters as plain data for the prompt (and the saved
// snapshot). OPTIONAL rows are left to scoring, as in the rule-based query.
export function buildSearchQueryInput(
  filters: ParsedRoleFilters,
  roleName: string | undefined,
  regionNames: string[] = [],
): SearchQueryInput {
  const mandatory = <T>(rows: ParsedFilterRow<T>[]) =>
    rows.filter(isMandatory).map((row) => row.value);
  const location = filters.location;
  const places = regionNames.length
    ? regionNames
    : location
      ? [countryName(location.value.countryCode)].filter(
          (name): name is string => !!name,
        )
      : [];
  const companies = mandatory(filters.companies);
  return {
    roleName: roleName?.trim() || null,
    industry: filters.industry?.value.trim() || null,
    titles: filters.jobTitles.flatMap((row) => row.value.titles),
    skills: mandatory(filters.skills),
    languages: mandatory(filters.languages),
    location:
      location && isMandatory(location)
        ? {
            places,
            remote: remoteAllowed(location.value),
            placeMatters: locationMatters(location.value),
          }
        : null,
    minYearsExperience: filters.experience?.value.minYears ?? null,
    excludeCompanies: companies
      .filter((c) => c.type === 'exclude')
      .flatMap((c) => c.names),
    includeCompanies: companies
      .filter((c) => c.type === 'include')
      .flatMap((c) => c.names),
    education: mandatory(filters.education).map((e) => ({
      qualifications: e.qualifications,
      institutions: e.institutions,
    })),
  };
}

export function buildSearchQueryPrompt(input: SearchQueryInput): string {
  return [
    'You write Boolean x-ray search queries for Vertex AI Search over public LinkedIn profiles, to find the best candidates for a recruiter.',
    `Return ONE query on a single line and nothing else: no explanation, no markdown, no code fences. It must start with ${LINKEDIN_PROFILE_SITE}, followed by space-separated groups (a space is AND).`,
    'Syntax: each group is parenthesised and OR-joins quoted terms, e.g. ("account manager" OR "client services manager"). Exclude with -"term". Quote every phrase; balance all quotes and parentheses.',
    '',
    'Rules:',
    `- Keep it broad enough to return results: at most ${MAX_OR_TERMS} terms per OR group, and short terms (1-4 words). No long phrases, no sentences.`,
    '- Do NOT require a degree or qualification; leave education out of the query. Scoring handles it later.',
    '- Do not put minimum years of experience in the query.',
    '- Only use the filters given below. Required items must shape the query; do not invent requirements.',
    '',
    'Industry-aware expansion: expand each job title and skill into the variants people in that industry really write on their profiles, using the industry below. For example "account manager" means client service or account director in an agency, but key account manager or sales executive in sales.',
    'Exclude look-alike titles that mean something different in this context with -"term" (for example "bank account manager" when the industry is not banking). Do not exclude titles the role could genuinely use.',
    '',
    `Industry context: ${input.industry ? JSON.stringify(input.industry) : 'not given (infer it from the role name and titles)'}`,
    `Filters: ${JSON.stringify(input)}`,
  ].join('\n');
}

// Accepts the model's text only if it is a usable query; returns the cleaned
// query, or null to fall back.
export function validateLlmQuery(raw: string): string | null {
  const query = raw
    .replace(/```[a-z]*/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!query || query.length > MAX_QUERY_LENGTH) return null;
  if (!query.startsWith(LINKEDIN_PROFILE_SITE)) return null;
  return balancedWithCappedGroups(query) ? query : null;
}

// Quotes pair up (a \" inside a phrase doesn't count), parentheses balance
// outside quotes, no group is empty, and no group has too many OR terms.
function balancedWithCappedGroups(query: string): boolean {
  const ors: number[] = [];
  let inQuote = false;
  let groupHasTerm = false;
  for (let i = 0; i < query.length; i++) {
    const char = query[i];
    if (inQuote) {
      if (char === '\\') i++;
      else if (char === '"') inQuote = false;
      continue;
    }
    if (char === '"') {
      inQuote = true;
      groupHasTerm = true;
    } else if (char === '(') {
      ors.push(0);
      groupHasTerm = false;
    } else if (char === ')') {
      if (ors.length === 0 || !groupHasTerm) return false;
      ors.pop();
      groupHasTerm = true;
    } else if (ors.length > 0 && query.startsWith(' OR ', i)) {
      ors[ors.length - 1]++;
      if (ors[ors.length - 1] >= MAX_OR_TERMS) return false;
    }
  }
  return !inQuote && ors.length === 0;
}
