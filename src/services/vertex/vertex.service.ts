import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { type ConfigType } from '@nestjs/config';
import { protos, SearchServiceClient } from '@google-cloud/discoveryengine';
import { type JWTInput } from 'google-auth-library';
import * as gaxFallback from 'google-gax/fallback';
import AiConfig from '../../config/ai.config';
import { RequestException } from '../../common/exception/core/ExceptionBase';

type SearchResult =
  protos.google.cloud.discoveryengine.v1.SearchResponse.ISearchResult;

export interface VertexSearchResult {
  results: SearchResult[];
  // Opaque token for the next page; absent once there are no more results.
  nextPageToken?: string;
  totalSize?: number;
  attributionToken?: string;
}

export type VertexTarget = {
  vertexProjectId: string;
  vertexLocation: string;
  vertexEngineId: string;
  vertexServingConfigId: string;
};

const DEFAULT_COLLECTION_ID = 'default_collection';
const DEFAULT_PAGE_SIZE = 10;

// gRPC (the client's default) is unreliable in serverless isolates: Vercel
// logs showed "Legacy server list" then a successful 0-hit page for a query
// that returns thousands locally with the same credentials. HTTP/1.1 REST
// is the supported fallback (google-gax `fallback: 'rest'`).
export const VERTEX_SEARCH_TRANSPORT = 'rest' as const;

export function vertexSearchClientOptions(
  apiEndpoint: string,
  auth: { credentials: JWTInput } | { apiKey: string } | Record<string, never>,
) {
  return {
    apiEndpoint,
    fallback: VERTEX_SEARCH_TRANSPORT,
    ...auth,
  };
}

export function describeVertexTarget(target: VertexTarget): string {
  return (
    `project=${target.vertexProjectId} location=${target.vertexLocation} ` +
    `engine=${target.vertexEngineId} servingConfig=${target.vertexServingConfigId}`
  );
}

export function vertexEmptyPageLog(
  target: VertexTarget,
  {
    totalSize,
    attributionToken,
    queryChars,
    hasNextPage,
  }: {
    totalSize?: number;
    attributionToken?: string;
    queryChars: number;
    hasNextPage: boolean;
  },
): string {
  return (
    `Vertex AI Search returned 0 results (${describeVertexTarget(target)}, ` +
    `totalSize=${totalSize ?? 'n/a'}, ` +
    `attributionToken=${attributionToken ?? 'n/a'}, ` +
    `queryChars=${queryChars}, hasNextPage=${hasNextPage})`
  );
}

export type VertexSearchRequestBody = {
  servingConfig: string;
  query: string;
  pageSize: number;
  pageToken?: string;
};

export type VertexAuthMode = 'service_account' | 'api_key' | 'adc';

// Opt-in so a local vs Vercel log diff can show the exact SearchRequest
// and the auth principal. Never include a private key or other secret.
export function vertexDebugRequestEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env.VERTEX_DEBUG_REQUEST === '1';
}

export function vertexDebugRequestLog({
  request,
  authMode,
  clientEmail,
}: {
  request: VertexSearchRequestBody;
  authMode: VertexAuthMode;
  clientEmail?: string;
}): string {
  const principal = clientEmail
    ? `client_email=${clientEmail}`
    : 'client_email=n/a';
  return (
    `Vertex AI Search request (auth=${authMode} ${principal}): ` +
    JSON.stringify(request)
  );
}

// Decode the base64 service-account JSON. Fail loudly with a message that
// names the usual Vercel paste mistakes; never include the secret itself.
export function decodeVertexServiceAccount(raw: string): JWTInput {
  const compact = raw.replace(/\s+/g, '');
  if (!compact) {
    throw new Error('VERTEX_SERVICE_ACCOUNT is empty');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(compact, 'base64').toString('utf8'));
  } catch {
    throw new Error(
      "VERTEX_SERVICE_ACCOUNT is not valid base64 JSON. On Vercel, paste the same single-line base64 string as locally (`base64 -i key.json | tr -d '\\n'`), with no quotes or line breaks.",
    );
  }
  const key = parsed as JWTInput;
  if (
    key.type !== 'service_account' ||
    typeof key.private_key !== 'string' ||
    !key.private_key.includes('BEGIN PRIVATE KEY')
  ) {
    throw new Error(
      'VERTEX_SERVICE_ACCOUNT JSON is not a service-account key (missing type or private_key).',
    );
  }
  return key;
}

@Injectable()
export class VertexService {
  private readonly logger = new Logger(VertexService.name);
  private readonly client: SearchServiceClient;
  private readonly servingConfig: string;
  private readonly target: VertexTarget;
  private readonly authMode: VertexAuthMode;
  private readonly clientEmail?: string;

  constructor(
    @Inject(AiConfig.KEY)
    private readonly aiConf: ConfigType<typeof AiConfig>,
  ) {
    const {
      vertexProjectId,
      vertexLocation,
      vertexEngineId,
      vertexServingConfigId,
    } = this.aiConf;
    this.target = {
      vertexProjectId: String(vertexProjectId),
      vertexLocation: String(vertexLocation),
      vertexEngineId: String(vertexEngineId),
      vertexServingConfigId: String(vertexServingConfigId),
    };

    // https://cloud.google.com/generative-ai-app-builder/docs/locations#specify_a_multi-region_for_your_data_store
    const apiEndpoint =
      vertexLocation === 'global'
        ? 'discoveryengine.googleapis.com'
        : `${vertexLocation}-discoveryengine.googleapis.com`;

    const auth = this.resolveAuth();
    this.authMode = auth.mode;
    this.clientEmail = auth.clientEmail;
    this.client = new SearchServiceClient(
      vertexSearchClientOptions(apiEndpoint, auth.clientOptions),
      gaxFallback,
    );

    this.servingConfig =
      this.client.projectLocationCollectionEngineServingConfigPath(
        this.target.vertexProjectId,
        this.target.vertexLocation,
        DEFAULT_COLLECTION_ID,
        this.target.vertexEngineId,
        this.target.vertexServingConfigId,
      );

    const authLine = this.clientEmail
      ? `auth=${this.authMode} client_email=${this.clientEmail}`
      : `auth=${this.authMode}`;
    this.logger.log(
      `Vertex AI Search client: ${describeVertexTarget(this.target)} ${authLine} transport=${VERTEX_SEARCH_TRANSPORT}`,
    );
    if (
      auth.keyProjectId &&
      auth.keyProjectId !== this.target.vertexProjectId
    ) {
      this.logger.warn(
        `VERTEX_SERVICE_ACCOUNT project_id (${auth.keyProjectId}) differs from VERTEX_PROJECT_ID (${this.target.vertexProjectId})`,
      );
    }
  }

  async search(
    query: string,
    pageSize: number = DEFAULT_PAGE_SIZE,
    pageToken?: string,
  ): Promise<VertexSearchResult> {
    try {
      const request: VertexSearchRequestBody = {
        servingConfig: this.servingConfig,
        query,
        pageSize,
        pageToken,
      };
      if (vertexDebugRequestEnabled()) {
        this.logger.log(
          vertexDebugRequestLog({
            request,
            authMode: this.authMode,
            clientEmail: this.clientEmail,
          }),
        );
      }
      const [results, , response] = await this.client.search(
        request,
        // Warning: Should always disable autoPaginate to avoid iterating
        // through all pages. By default the client returns an iterable that
        // walks every page of results page-by-page until it exhausts them
        // all, which can mean many sequential requests for a single call.
        { autoPaginate: false },
      );
      const page: VertexSearchResult = {
        results: results ?? [],
        nextPageToken: response.nextPageToken || undefined,
        totalSize: response.totalSize ?? undefined,
        attributionToken: response.attributionToken ?? undefined,
      };
      if (page.results.length === 0) {
        this.logger.warn(
          vertexEmptyPageLog(this.target, {
            totalSize: page.totalSize,
            attributionToken: page.attributionToken,
            queryChars: query.length,
            hasNextPage: Boolean(page.nextPageToken),
          }),
        );
      }
      return page;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(
        `Vertex AI Search failed (${describeVertexTarget(this.target)}, queryChars=${query.length}): ${message}`,
        error,
      );
      throw new RequestException(
        'Vertex AI search request failed',
        HttpStatus.BAD_GATEWAY,
        'VERTEX_SEARCH_FAILED',
      );
    }
  }

  // Service-account credentials take priority; VERTEX_API_KEY is the
  // fallback for searchLite against public website data stores.
  private resolveAuth(): {
    mode: VertexAuthMode;
    clientOptions:
      { credentials: JWTInput } | { apiKey: string } | Record<string, never>;
    keyProjectId?: string;
    clientEmail?: string;
  } {
    const { vertexServiceAccount, vertexApiKey } = this.aiConf;

    if (vertexServiceAccount) {
      const credentials = decodeVertexServiceAccount(vertexServiceAccount);
      return {
        mode: 'service_account',
        clientOptions: { credentials },
        keyProjectId:
          typeof credentials.project_id === 'string'
            ? credentials.project_id
            : undefined,
        clientEmail:
          typeof credentials.client_email === 'string'
            ? credentials.client_email
            : undefined,
      };
    }

    if (vertexApiKey) {
      return { mode: 'api_key', clientOptions: { apiKey: vertexApiKey } };
    }

    return { mode: 'adc', clientOptions: {} };
  }
}
