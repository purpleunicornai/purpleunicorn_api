import {
  decodeVertexServiceAccount,
  describeVertexTarget,
  VERTEX_SEARCH_TRANSPORT,
  vertexDebugRequestEnabled,
  vertexDebugRequestLog,
  vertexEmptyPageLog,
  vertexSearchClientOptions,
} from './vertex.service';

const target = {
  vertexProjectId: 'model-obelisk-506520-i1',
  vertexLocation: 'global',
  vertexEngineId: 'purple-unicorn-search_1795726017726',
  vertexServingConfigId: 'default_search',
};

describe('decodeVertexServiceAccount', () => {
  const key = {
    type: 'service_account',
    project_id: 'model-obelisk-506520-i1',
    private_key:
      '-----BEGIN PRIVATE KEY-----\nMIIFake\n-----END PRIVATE KEY-----\n',
  };

  it('decodes a compact base64 service-account JSON', () => {
    const raw = Buffer.from(JSON.stringify(key)).toString('base64');
    expect(decodeVertexServiceAccount(raw).project_id).toBe(key.project_id);
  });

  it('strips whitespace so a Vercel value with line breaks still decodes', () => {
    const compact = Buffer.from(JSON.stringify(key)).toString('base64');
    const wrapped = compact.match(/.{1,40}/g)!.join('\n');
    expect(decodeVertexServiceAccount(wrapped).type).toBe('service_account');
  });

  it('fails loudly on empty, invalid base64 JSON, or a payload that is not a key', () => {
    expect(() => decodeVertexServiceAccount('')).toThrow(/empty/);
    expect(() => decodeVertexServiceAccount('%%%')).toThrow(
      /not valid base64 JSON/,
    );
    const notAKey = Buffer.from(JSON.stringify({ type: 'user' })).toString(
      'base64',
    );
    expect(() => decodeVertexServiceAccount(notAKey)).toThrow(
      /not a service-account key/,
    );
  });
});

describe('vertexEmptyPageLog', () => {
  it('names the project, engine, location, serving config, total size and attribution token, and no secret', () => {
    const message = vertexEmptyPageLog(target, {
      totalSize: 0,
      attributionToken: 'attr-1',
      queryChars: 917,
      hasNextPage: false,
    });
    expect(message).toContain('returned 0 results');
    expect(message).toContain('project=model-obelisk-506520-i1');
    expect(message).toContain('location=global');
    expect(message).toContain('engine=purple-unicorn-search_1795726017726');
    expect(message).toContain('servingConfig=default_search');
    expect(message).toContain('totalSize=0');
    expect(message).toContain('attributionToken=attr-1');
    expect(message).toContain('queryChars=917');
    expect(message.toLowerCase()).not.toContain('private_key');
    expect(message).not.toContain('BEGIN');
    expect(describeVertexTarget(target)).toContain(
      'engine=purple-unicorn-search_1795726017726',
    );
  });
});

describe('vertexSearchClientOptions', () => {
  it('uses HTTP/1.1 REST so Discovery Engine does not go through gRPC', () => {
    expect(VERTEX_SEARCH_TRANSPORT).toBe('rest');
    expect(
      vertexSearchClientOptions('discoveryengine.googleapis.com', {}),
    ).toEqual({
      apiEndpoint: 'discoveryengine.googleapis.com',
      fallback: 'rest',
    });
    const credentials = {
      type: 'service_account',
      client_email: 'search@example.iam.gserviceaccount.com',
      private_key:
        '-----BEGIN PRIVATE KEY-----\nfake\n-----END PRIVATE KEY-----\n',
    };
    expect(
      vertexSearchClientOptions('discoveryengine.googleapis.com', {
        credentials,
      }),
    ).toEqual({
      apiEndpoint: 'discoveryengine.googleapis.com',
      fallback: 'rest',
      credentials,
    });
  });
});

describe('vertexDebugRequestEnabled', () => {
  it('is on only when VERTEX_DEBUG_REQUEST is the string 1', () => {
    expect(vertexDebugRequestEnabled({ VERTEX_DEBUG_REQUEST: '1' })).toBe(true);
    expect(vertexDebugRequestEnabled({ VERTEX_DEBUG_REQUEST: 'true' })).toBe(
      false,
    );
    expect(vertexDebugRequestEnabled({})).toBe(false);
  });
});

describe('vertexDebugRequestLog', () => {
  it('prints the SearchRequest JSON and client_email, and no secret', () => {
    const request = {
      servingConfig:
        'projects/model-obelisk-506520-i1/locations/global/collections/default_collection/engines/purple-unicorn-search_1795726017726/servingConfigs/default_search',
      query: 'site:linkedin.com/in "engineer"',
      pageSize: 20,
      pageToken: 's1.next',
    };
    const message = vertexDebugRequestLog({
      request,
      authMode: 'service_account',
      clientEmail:
        'purpleunicorn@model-obelisk-506520-i1.iam.gserviceaccount.com',
    });
    expect(message).toContain('Vertex AI Search request');
    expect(message).toContain('auth=service_account');
    expect(message).toContain(
      'client_email=purpleunicorn@model-obelisk-506520-i1.iam.gserviceaccount.com',
    );
    expect(message).toContain(JSON.stringify(request));
    expect(message).toContain(request.servingConfig);
    expect(message).toContain('"pageSize":20');
    expect(message).toContain('"pageToken":"s1.next"');
    expect(message.toLowerCase()).not.toContain('private_key');
    expect(message).not.toContain('BEGIN');
  });

  it('uses client_email=n/a when no principal is available', () => {
    const message = vertexDebugRequestLog({
      request: {
        servingConfig:
          'projects/p/locations/global/collections/default_collection/engines/e/servingConfigs/default_search',
        query: 'q',
        pageSize: 10,
      },
      authMode: 'adc',
    });
    expect(message).toContain('auth=adc client_email=n/a');
  });
});
