import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { DatabaseService } from '../database/database.service';
import { GeoHazardDatasetCode, GeoHazardDatasetVO } from '../database/repositories/interfaces/geo-hazard.interface';
import { createMockDatabaseService, MockDatabaseService } from '../database/test/mock';
import { GeoHazardSchedulerService } from './geo-hazard-scheduler.service';
import { GeoHazardSyncOutcome, GeoHazardSyncResult, GeoHazardSyncService } from './geo-hazard-sync.service';

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const STARTUP_DELAY_MS = 30_000;
const NOW = new Date('2026-12-01T00:00:00.000Z');

function checked(code: GeoHazardDatasetCode, daysAgo: number, overrides: Partial<GeoHazardDatasetVO> = {}): GeoHazardDatasetVO {
  return { code, featureCount: 10, contentHash: 'a'.repeat(64), checkedAt: new Date(NOW.getTime() - daysAgo * DAY_MS), ...overrides };
}

describe('GeoHazardSchedulerService', () => {
  let scheduler: GeoHazardSchedulerService;
  let databaseService: MockDatabaseService;
  let isEnabled: boolean;
  const syncService = { sync: jest.fn() };

  beforeEach(async () => {
    jest.resetAllMocks();
    jest.useFakeTimers({ now: NOW });
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
    isEnabled = true;
    databaseService = createMockDatabaseService();
    databaseService.geoHazardRepository.findDatasets.mockResolvedValue([]);
    syncService.sync.mockImplementation(async (code: GeoHazardDatasetCode): Promise<GeoHazardSyncResult> => ({
      code,
      outcome: GeoHazardSyncOutcome.UNCHANGED,
    }));
    const moduleRef = await Test.createTestingModule({
      providers: [
        GeoHazardSchedulerService,
        { provide: DatabaseService, useValue: databaseService },
        { provide: GeoHazardSyncService, useValue: syncService },
        { provide: ConfigService, useValue: { get: jest.fn(() => isEnabled) } },
      ],
    }).compile();
    scheduler = moduleRef.get(GeoHazardSchedulerService);
  });

  afterEach(() => {
    scheduler.onModuleDestroy();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  describe('runDueSyncs', () => {
    it('should sync every dataset that was never synced', async () => {
      const results = await scheduler.runDueSyncs();

      expect(syncService.sync.mock.calls).toEqual([[GeoHazardDatasetCode.LIQUEFACTION], [GeoHazardDatasetCode.ACTIVE_FAULT]]);
      expect(results).toHaveLength(2);
    });

    it('should check liquefaction monthly and active faults yearly', async () => {
      databaseService.geoHazardRepository.findDatasets.mockResolvedValue([
        checked(GeoHazardDatasetCode.LIQUEFACTION, 31),
        checked(GeoHazardDatasetCode.ACTIVE_FAULT, 31),
      ]);

      await scheduler.runDueSyncs();

      expect(syncService.sync.mock.calls).toEqual([[GeoHazardDatasetCode.LIQUEFACTION]]);
    });

    it('should leave liquefaction alone until a month has passed', async () => {
      databaseService.geoHazardRepository.findDatasets.mockResolvedValue([
        checked(GeoHazardDatasetCode.LIQUEFACTION, 29),
        checked(GeoHazardDatasetCode.ACTIVE_FAULT, 29),
      ]);

      await scheduler.runDueSyncs();

      expect(syncService.sync).not.toHaveBeenCalled();
    });

    it('should sync active faults once a year has passed', async () => {
      databaseService.geoHazardRepository.findDatasets.mockResolvedValue([
        checked(GeoHazardDatasetCode.LIQUEFACTION, 6),
        checked(GeoHazardDatasetCode.ACTIVE_FAULT, 366),
      ]);

      await scheduler.runDueSyncs();

      expect(syncService.sync.mock.calls).toEqual([[GeoHazardDatasetCode.ACTIVE_FAULT]]);
    });

    it('should leave active faults alone until a year has passed', async () => {
      databaseService.geoHazardRepository.findDatasets.mockResolvedValue([
        checked(GeoHazardDatasetCode.LIQUEFACTION, 6),
        checked(GeoHazardDatasetCode.ACTIVE_FAULT, 364),
      ]);

      await scheduler.runDueSyncs();

      expect(syncService.sync).not.toHaveBeenCalled();
    });

    it('should do nothing when every dataset is fresh', async () => {
      databaseService.geoHazardRepository.findDatasets.mockResolvedValue([
        checked(GeoHazardDatasetCode.LIQUEFACTION, 1),
        checked(GeoHazardDatasetCode.ACTIVE_FAULT, 1),
      ]);

      await expect(scheduler.runDueSyncs()).resolves.toEqual([]);
      expect(syncService.sync).not.toHaveBeenCalled();
    });

    it('should retry a failed sync after six hours', async () => {
      const failedAt = (hoursAgo: number): Partial<GeoHazardDatasetVO> => ({
        attemptedAt: new Date(NOW.getTime() - hoursAgo * HOUR_MS),
        failureMessage: 'timeout',
      });
      databaseService.geoHazardRepository.findDatasets.mockResolvedValue([
        checked(GeoHazardDatasetCode.LIQUEFACTION, 8, failedAt(5)),
        checked(GeoHazardDatasetCode.ACTIVE_FAULT, 31, failedAt(7)),
      ]);

      await scheduler.runDueSyncs();

      expect(syncService.sync.mock.calls).toEqual([[GeoHazardDatasetCode.ACTIVE_FAULT]]);
    });

    it('should skip a run that overlaps the previous one', async () => {
      let finishFirstSync: (result: GeoHazardSyncResult) => void = () => undefined;
      syncService.sync.mockImplementationOnce(() => new Promise<GeoHazardSyncResult>((resolve) => (finishFirstSync = resolve)));

      const firstRun = scheduler.runDueSyncs();
      await jest.advanceTimersByTimeAsync(0);
      await expect(scheduler.runDueSyncs()).resolves.toEqual([]);
      finishFirstSync({ code: GeoHazardDatasetCode.LIQUEFACTION, outcome: GeoHazardSyncOutcome.UPDATED });
      await firstRun;

      expect(syncService.sync).toHaveBeenCalledTimes(2);
      await scheduler.runDueSyncs();
      expect(syncService.sync).toHaveBeenCalledTimes(4);
    });

    it('should swallow unexpected errors so the timer keeps running', async () => {
      databaseService.geoHazardRepository.findDatasets.mockRejectedValue(new Error('ECONNREFUSED'));

      await expect(scheduler.runDueSyncs()).resolves.toEqual([]);

      databaseService.geoHazardRepository.findDatasets.mockResolvedValue([]);
      await expect(scheduler.runDueSyncs()).resolves.toHaveLength(2);
    });
  });

  describe('timers', () => {
    it('should run shortly after startup and then every hour', async () => {
      scheduler.onApplicationBootstrap();
      expect(syncService.sync).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(STARTUP_DELAY_MS);
      expect(syncService.sync).toHaveBeenCalledTimes(2);

      await jest.advanceTimersByTimeAsync(HOUR_MS);
      expect(syncService.sync).toHaveBeenCalledTimes(4);
    });

    it('should stop the timers when the module is destroyed', async () => {
      scheduler.onApplicationBootstrap();

      scheduler.onModuleDestroy();
      await jest.advanceTimersByTimeAsync(2 * HOUR_MS);

      expect(jest.getTimerCount()).toBe(0);
      expect(syncService.sync).not.toHaveBeenCalled();
    });

    it('should not schedule anything when GEO_HAZARD_SYNC_ENABLED is false', async () => {
      isEnabled = false;

      scheduler.onApplicationBootstrap();
      await jest.advanceTimersByTimeAsync(2 * HOUR_MS);

      expect(jest.getTimerCount()).toBe(0);
      expect(syncService.sync).not.toHaveBeenCalled();
    });
  });
});
