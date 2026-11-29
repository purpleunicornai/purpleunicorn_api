import { SearchService } from '../search/search.service';
import {
  mergeSearchProgress,
  parseSearchProgress,
  planSearchRun,
  SearchProgress,
  withSearchProgress,
} from '../search/search-progress';
import { FakeJob, FakeQueue } from './fake-queue-spec';
import { RoleSearchJobData, roleSearchJobId } from './role-search-job';
import { RoleSearchJobsService } from './role-search-jobs.service';
import { RoleSearchProcessor } from './role-search.processor';

const progress = (patch: Partial<SearchProgress> = {}) => ({
  searchProgress: {
    version: 1,
    pagesLoaded: 2,
    nextPageToken: 's1.next',
    broadFrom: null,
    estimatedTotal: 1240,
    status: 'paused',
    error: null,
    updatedAt: '2026-11-17T10:00:00.000Z',
    ...patch,
  },
});

const jobData = (
  patch: Partial<RoleSearchJobData> = {},
): RoleSearchJobData => ({
  orgId: 'org-1',
  roleId: 'role-1',
  filterId: 'filter-1',
  userId: 'user-1',
  userName: 'Jane Admin',
  roleName: 'Senior Finance Manager',
  control: null,
  ...patch,
});

const startInput = {
  orgId: 'org-1',
  roleId: 'role-1',
  userId: 'user-1',
  userName: 'Jane Admin',
  roleName: 'Senior Finance Manager',
};

describe('RoleSearchJobsService', () => {
  let queue: FakeQueue;
  let filterSet: { uid: string; metadata: unknown } | null;
  let searchService: {
    findActiveFilterSet: jest.Mock;
    saveSearchProgress: jest.Mock;
    canBroaden: jest.Mock;
    prepareSearchRun: jest.Mock;
  };
  let processor: { runInline: jest.Mock };
  let service: RoleSearchJobsService;
  const jobId = roleSearchJobId('filter-1');
  const withFilterSet = (metadata: unknown) => {
    filterSet = { uid: 'filter-1', metadata };
    searchService.findActiveFilterSet.mockImplementation(() =>
      Promise.resolve(filterSet),
    );
  };
  const withJob = (state: string, patch: Partial<RoleSearchJobData> = {}) => {
    const job = new FakeJob(queue, jobId, jobData(patch), state);
    queue.jobs.set(jobId, job);
    return job;
  };

  beforeEach(() => {
    delete process.env.ROLE_SEARCH_PAGES_PER_RUN;
    queue = new FakeQueue();
    filterSet = null;
    searchService = {
      findActiveFilterSet: jest.fn().mockResolvedValue(null),
      saveSearchProgress: jest.fn().mockResolvedValue(undefined),
      canBroaden: jest.fn().mockResolvedValue(true),
      prepareSearchRun: jest.fn(
        async (
          _filterId: string,
          opts: {
            restart?: boolean;
            deeper?: boolean;
            rejectFreshRunningWithinMs?: number;
          },
        ) => {
          const current = parseSearchProgress(filterSet?.metadata);
          const runningFresh =
            opts.rejectFreshRunningWithinMs != null &&
            current?.status === 'running' &&
            Date.now() - Date.parse(current.updatedAt) <
              opts.rejectFreshRunningWithinMs;
          const plan = planSearchRun(current, {
            restart: opts.restart,
            deeper: opts.deeper,
            canBroaden: opts.deeper ? await searchService.canBroaden() : false,
            runningFresh,
          });
          if (plan.action !== 'claimed') return plan.action;
          if (filterSet) {
            filterSet.metadata = withSearchProgress(
              filterSet.metadata,
              mergeSearchProgress(current, plan.patch),
            );
          }
          return 'claimed';
        },
      ),
    };
    processor = { runInline: jest.fn().mockResolvedValue(undefined) };
    service = new RoleSearchJobsService(
      queue as never,
      searchService as unknown as SearchService,
      processor as unknown as RoleSearchProcessor,
    );
  });

  describe('start', () => {
    it('queues one job for the active filter set', async () => {
      withFilterSet({});

      const state = await service.start(startInput, { restart: true });

      expect(queue.add).toHaveBeenCalledWith('run', jobData(), {
        jobId,
        removeOnComplete: true,
        removeOnFail: true,
      });
      expect(state).toEqual(
        expect.objectContaining({
          status: 'queued',
          pagesLoaded: 0,
          hasMore: true,
          pagesPerRun: 5,
        }),
      );
    });

    it('resets progress to page 1 before queueing a restart, but not a resume', async () => {
      withFilterSet(progress());

      const restarted = await service.start(startInput, { restart: true });
      expect(searchService.prepareSearchRun).toHaveBeenCalledWith('filter-1', {
        restart: true,
        deeper: false,
        rejectFreshRunningWithinMs: undefined,
      });
      expect(restarted.pagesLoaded).toBe(0);

      queue.jobs.clear();
      searchService.prepareSearchRun.mockClear();
      await service.start(startInput, { restart: false });
      expect(searchService.prepareSearchRun).toHaveBeenCalledWith('filter-1', {
        restart: false,
        deeper: false,
        rejectFreshRunningWithinMs: undefined,
      });
      expect(queue.jobs.size).toBe(1);
    });

    it('is idempotent while a job is live, and un-pauses one asked to pause', async () => {
      withFilterSet(progress());
      const job = withJob('active', { control: 'pause' });

      const state = await service.start(startInput, { restart: false });

      expect(queue.add).not.toHaveBeenCalled();
      expect(job.data.control).toBeNull();
      expect(state.status).toBe('running');
    });

    it('keeps concurrent starts to one job', async () => {
      withFilterSet({});

      await Promise.all([
        service.start(startInput, { restart: true }),
        service.start(startInput, { restart: true }),
      ]);

      expect(queue.jobs.size).toBe(1);
    });

    it('does nothing when resuming a search with every page loaded', async () => {
      withFilterSet(progress({ nextPageToken: null, status: 'complete' }));

      const state = await service.start(startInput, { restart: false });

      expect(queue.add).not.toHaveBeenCalled();
      expect(state).toEqual(
        expect.objectContaining({ status: 'complete', hasMore: false }),
      );
    });

    it('looks deeper from where an exhausted run ended, with the broader query', async () => {
      withFilterSet(
        progress({ pagesLoaded: 5, nextPageToken: null, status: 'complete' }),
      );

      const before = await service.status('role-1');
      expect(before).toEqual(
        expect.objectContaining({ hasMore: false, canLookDeeper: true }),
      );

      await service.start(startInput, { deeper: true });

      expect(searchService.prepareSearchRun).toHaveBeenCalledWith('filter-1', {
        restart: false,
        deeper: true,
        rejectFreshRunningWithinMs: undefined,
      });
      expect(parseSearchProgress(filterSet?.metadata)?.broadFrom).toBe(5);
      expect(queue.add).toHaveBeenCalledWith('run', jobData(), {
        jobId,
        removeOnComplete: true,
        removeOnFail: true,
      });
    });

    it('does not look deeper while pages are left, after a broader pass, or with nothing to broaden', async () => {
      withFilterSet(progress());
      await service.start(startInput, { deeper: true });

      withFilterSet(
        progress({ pagesLoaded: 7, broadFrom: 5, nextPageToken: null }),
      );
      expect((await service.status('role-1')).canLookDeeper).toBe(false);
      await service.start(startInput, { deeper: true });

      searchService.canBroaden.mockResolvedValue(false);
      withFilterSet(progress({ pagesLoaded: 5, nextPageToken: null }));
      expect((await service.status('role-1')).canLookDeeper).toBe(false);
      await service.start(startInput, { deeper: true });

      expect(queue.add).not.toHaveBeenCalled();
    });

    it('refuses to start without saved filters', async () => {
      await expect(
        service.start(startInput, { restart: true }),
      ).rejects.toThrow('Save filters before running a search');
    });
  });

  describe('pause and stop', () => {
    it('asks a running job to pause after its page', async () => {
      withFilterSet(progress({ status: 'running' }));
      const job = withJob('active');

      const state = await service.pause('role-1');

      expect(job.data.control).toBe('pause');
      expect(state.status).toBe('pausing');
      expect(searchService.saveSearchProgress).not.toHaveBeenCalled();
    });

    it('asks a running job to stop before its next batch', async () => {
      withFilterSet(progress({ status: 'running' }));
      const job = withJob('active');

      expect((await service.stop('role-1')).status).toBe('stopping');
      expect(job.data.control).toBe('stop');
    });

    it('removes a job that has not started and records it as stopped', async () => {
      withFilterSet(progress());
      withJob('waiting');

      await service.stop('role-1');

      expect(queue.jobs.size).toBe(0);
      expect(searchService.saveSearchProgress).toHaveBeenCalledWith(
        'filter-1',
        { status: 'stopped' },
      );
    });

    it('does nothing without a live job', async () => {
      withFilterSet(progress());

      const state = await service.pause('role-1');

      expect(searchService.saveSearchProgress).not.toHaveBeenCalled();
      expect(state.status).toBe('paused');
    });
  });

  describe('status', () => {
    it('is idle before any search', async () => {
      expect(await service.status('role-1')).toEqual({
        status: 'idle',
        pagesLoaded: 0,
        hasMore: true,
        canLookDeeper: false,
        estimatedTotal: null,
        pagesPerRun: 5,
        error: null,
        updatedAt: null,
        live: null,
      });
    });

    it('reads how the last run ended from the filter set, so it survives a reload', async () => {
      withFilterSet(progress({ status: 'paused' }));
      expect((await service.status('role-1')).status).toBe('paused');

      withFilterSet(progress({ status: 'stopped' }));
      expect((await service.status('role-1')).status).toBe('stopped');

      withFilterSet(progress({ status: 'failed', error: 'Vertex timed out' }));
      expect(await service.status('role-1')).toEqual(
        expect.objectContaining({
          status: 'failed',
          error: 'Vertex timed out',
        }),
      );
    });

    it('treats a run saved as running with no job alive as stopped', async () => {
      withFilterSet(progress({ status: 'running' }));

      expect((await service.status('role-1')).status).toBe('stopped');
    });

    it('includes the live job progress while running', async () => {
      withFilterSet(progress({ status: 'running' }));
      const job = withJob('active');
      job.progress = { runPage: 1, page: 3, stage: 'scoring', savedIds: [] };

      expect((await service.status('role-1')).live).toEqual(job.progress);
    });

    it('reports the pages-per-run cap from the environment', async () => {
      process.env.ROLE_SEARCH_PAGES_PER_RUN = '8';
      expect((await service.status('role-1')).pagesPerRun).toBe(8);
      process.env.ROLE_SEARCH_PAGES_PER_RUN = 'lots';
      expect((await service.status('role-1')).pagesPerRun).toBe(5);
    });
  });

  // Vercel freezes a function once it responds, so there the start request
  // runs the search itself and no job is queued.
  describe('on Vercel', () => {
    const justNow = () => new Date().toISOString();

    beforeEach(() => {
      process.env.VERCEL = '1';
    });
    afterEach(() => {
      delete process.env.VERCEL;
    });

    it('runs the search inside the request, answers with how it ended, and never touches the queue', async () => {
      withFilterSet(progress({ status: 'paused', updatedAt: justNow() }));
      processor.runInline.mockImplementation(() => {
        withFilterSet(progress({ status: 'complete', pagesLoaded: 5 }));
        return Promise.resolve();
      });

      const state = await service.start(startInput, {});

      expect(processor.runInline).toHaveBeenCalledWith(jobData());
      expect(state).toEqual(
        expect.objectContaining({ status: 'complete', pagesLoaded: 5 }),
      );
      expect(queue.add).not.toHaveBeenCalled();
      expect(queue.getJob).not.toHaveBeenCalled();
    });

    it('resets a restart to page 1 before running it', async () => {
      withFilterSet(progress());

      await service.start(startInput, { restart: true });

      expect(searchService.prepareSearchRun).toHaveBeenCalledWith('filter-1', {
        restart: true,
        deeper: false,
        rejectFreshRunningWithinMs: expect.any(Number),
      });
      expect(parseSearchProgress(filterSet?.metadata)?.pagesLoaded).toBe(0);
      expect(processor.runInline).toHaveBeenCalledTimes(1);
    });

    it('leaves a run another request is on alone', async () => {
      withFilterSet(progress({ status: 'running', updatedAt: justNow() }));

      const state = await service.start(startInput, { restart: true });

      expect(processor.runInline).not.toHaveBeenCalled();
      expect(state.status).toBe('running');
    });

    it('picks up a run saved as running that outlived the max duration', async () => {
      withFilterSet(
        progress({
          status: 'running',
          updatedAt: new Date(Date.now() - 6 * 60_000).toISOString(),
        }),
      );

      await service.start(startInput, {});

      expect(processor.runInline).toHaveBeenCalledTimes(1);
    });

    it('does not let a concurrent deeper run while start is in flight', async () => {
      withFilterSet(
        progress({ pagesLoaded: 5, nextPageToken: null, status: 'complete' }),
      );
      let finish!: () => void;
      let started!: () => void;
      const gate = new Promise<void>((resolve) => {
        started = resolve;
      });
      processor.runInline.mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            started();
            finish = resolve;
          }),
      );

      const start = service.start(startInput, { restart: true });
      await gate;
      const deeper = await service.start(startInput, { deeper: true });

      expect(processor.runInline).toHaveBeenCalledTimes(1);
      expect(deeper.status).toBe('running');
      finish();
      await start;
    });

    it('reports a fresh running run as running and a stale one as stopped', async () => {
      withFilterSet(progress({ status: 'running', updatedAt: justNow() }));
      expect((await service.status('role-1')).status).toBe('running');

      withFilterSet(
        progress({
          status: 'running',
          updatedAt: new Date(Date.now() - 6 * 60_000).toISOString(),
        }),
      );
      expect((await service.status('role-1')).status).toBe('stopped');
      expect(queue.getJob).not.toHaveBeenCalled();
    });
  });
});
