import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DatabaseService } from '../database/database.service';
import {
  ActiveFaultCategory,
  ActiveFaultCertainty,
  ActiveFaultVO,
  GeoHazardDatasetCode,
  GeoHazardDatasetVO,
  LiquefactionLevel,
  LiquefactionZoneVO,
} from '../database/repositories/interfaces/geo-hazard.interface';
import { createMockDatabaseService, MockDatabaseService } from '../database/test/mock';
import { GeoHazardService } from './geo-hazard.service';
import { GeoHazardSyncOutcome, GeoHazardSyncService } from './geo-hazard-sync.service';
import { ActiveFaultSource } from './sources/active-fault.source';
import { LiquefactionSource } from './sources/liquefaction.source';

const MAP_SERVER_URL = 'https://gis.liquid.net.tw/arcgis/rest/services/P04032/Soil_cgs_2026/MapServer';
const FAULT_URL = 'https://www.geologycloud.tw/api/v1/zh-tw/ActiveFault?all=true';
const SHA256_PATTERN = /^[0-9a-f]{64}$/;

function zone(level: LiquefactionLevel, lng = 121.5): LiquefactionZoneVO {
  return {
    level,
    surveyYear: '2026',
    polygons: [
      [
        [
          [lng, 25.0],
          [lng + 0.1, 25.0],
          [lng + 0.1, 25.1],
          [lng, 25.0],
        ],
      ],
    ],
  };
}

function fault(name: string): ActiveFaultVO {
  return {
    name,
    category: ActiveFaultCategory.FIRST,
    certainty: ActiveFaultCertainty.OBSERVED,
    lines: [
      [
        [121.5, 25.0],
        [121.6, 25.05],
      ],
    ],
  };
}

function dataset(code: GeoHazardDatasetCode, overrides: Partial<GeoHazardDatasetVO> = {}): GeoHazardDatasetVO {
  return { code, featureCount: 2, contentHash: 'f'.repeat(64), checkedAt: new Date('2026-11-01T00:00:00.000Z'), ...overrides };
}

describe('GeoHazardSyncService', () => {
  let service: GeoHazardSyncService;
  let databaseService: MockDatabaseService;
  const liquefactionSource = { fetchZones: jest.fn() };
  const activeFaultSource = { fetchFaults: jest.fn() };
  const geoHazardService = { invalidateCache: jest.fn() };

  /** 取得某次同步寫入的內容雜湊 */
  function storedHash(callIndex = 0): string {
    return databaseService.geoHazardRepository.replaceLiquefactionZones.mock.calls[callIndex][1].contentHash;
  }

  beforeEach(async () => {
    jest.resetAllMocks();
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
    databaseService = createMockDatabaseService();
    const moduleRef = await Test.createTestingModule({
      providers: [
        GeoHazardSyncService,
        { provide: DatabaseService, useValue: databaseService },
        { provide: LiquefactionSource, useValue: liquefactionSource },
        { provide: ActiveFaultSource, useValue: activeFaultSource },
        { provide: GeoHazardService, useValue: geoHazardService },
      ],
    }).compile();
    service = moduleRef.get(GeoHazardSyncService);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('liquefaction', () => {
    const zones = [zone(LiquefactionLevel.HIGH), zone(LiquefactionLevel.LOW, 121.7)];

    it('should store the zones on the first sync', async () => {
      databaseService.geoHazardRepository.findDataset.mockResolvedValue(undefined);
      liquefactionSource.fetchZones.mockResolvedValue({ items: zones, sourceUrl: MAP_SERVER_URL, version: 'Soil_cgs_2026/Soil_20260921' });

      const result = await service.sync(GeoHazardDatasetCode.LIQUEFACTION);

      expect(result).toEqual({ code: GeoHazardDatasetCode.LIQUEFACTION, outcome: GeoHazardSyncOutcome.UPDATED, featureCount: 2 });
      expect(databaseService.geoHazardRepository.replaceLiquefactionZones).toHaveBeenCalledWith(zones, {
        contentHash: expect.stringMatching(SHA256_PATTERN),
        sourceUrl: MAP_SERVER_URL,
        version: 'Soil_cgs_2026/Soil_20260921',
        etag: undefined,
        syncedAt: expect.any(Date),
      });
      expect(databaseService.geoHazardRepository.markFailed).not.toHaveBeenCalled();
    });

    it('should make the query side pick up new data right away, and leave it alone otherwise', async () => {
      databaseService.geoHazardRepository.findDataset.mockResolvedValue(undefined);
      liquefactionSource.fetchZones.mockResolvedValue({ items: zones, sourceUrl: MAP_SERVER_URL });

      await service.sync(GeoHazardDatasetCode.LIQUEFACTION);
      expect(geoHazardService.invalidateCache.mock.calls).toEqual([[GeoHazardDatasetCode.LIQUEFACTION]]);

      databaseService.geoHazardRepository.findDataset.mockResolvedValue(dataset(GeoHazardDatasetCode.LIQUEFACTION, { contentHash: storedHash() }));
      await service.sync(GeoHazardDatasetCode.LIQUEFACTION);
      liquefactionSource.fetchZones.mockRejectedValue(new Error('timeout'));
      await service.sync(GeoHazardDatasetCode.LIQUEFACTION);

      expect(geoHazardService.invalidateCache).toHaveBeenCalledTimes(1);
    });

    it('should only record the check when the content is unchanged, whatever the order of the features', async () => {
      databaseService.geoHazardRepository.findDataset.mockResolvedValue(undefined);
      liquefactionSource.fetchZones.mockResolvedValue({ items: zones, sourceUrl: MAP_SERVER_URL, version: 'v1' });
      await service.sync(GeoHazardDatasetCode.LIQUEFACTION);
      databaseService.geoHazardRepository.findDataset.mockResolvedValue(dataset(GeoHazardDatasetCode.LIQUEFACTION, { contentHash: storedHash() }));
      liquefactionSource.fetchZones.mockResolvedValue({ items: [...zones].reverse(), sourceUrl: MAP_SERVER_URL, version: 'v1' });

      const result = await service.sync(GeoHazardDatasetCode.LIQUEFACTION);

      expect(result).toEqual({ code: GeoHazardDatasetCode.LIQUEFACTION, outcome: GeoHazardSyncOutcome.UNCHANGED, featureCount: 2 });
      expect(databaseService.geoHazardRepository.replaceLiquefactionZones).toHaveBeenCalledTimes(1);
      expect(databaseService.geoHazardRepository.markChecked).toHaveBeenCalledWith(GeoHazardDatasetCode.LIQUEFACTION, {
        checkedAt: expect.any(Date),
        sourceUrl: MAP_SERVER_URL,
        version: 'v1',
        etag: undefined,
      });
    });

    it('should replace the zones when the content changed', async () => {
      databaseService.geoHazardRepository.findDataset.mockResolvedValue(dataset(GeoHazardDatasetCode.LIQUEFACTION));
      liquefactionSource.fetchZones.mockResolvedValue({ items: [...zones, zone(LiquefactionLevel.MEDIUM, 121.9)], sourceUrl: MAP_SERVER_URL });

      const result = await service.sync(GeoHazardDatasetCode.LIQUEFACTION);

      expect(result.outcome).toBe(GeoHazardSyncOutcome.UPDATED);
      expect(databaseService.geoHazardRepository.replaceLiquefactionZones).toHaveBeenCalledTimes(1);
      expect(databaseService.geoHazardRepository.markChecked).not.toHaveBeenCalled();
    });

    it('should rewrite unchanged content when forced', async () => {
      databaseService.geoHazardRepository.findDataset.mockResolvedValue(undefined);
      liquefactionSource.fetchZones.mockResolvedValue({ items: zones, sourceUrl: MAP_SERVER_URL });
      await service.sync(GeoHazardDatasetCode.LIQUEFACTION);
      databaseService.geoHazardRepository.findDataset.mockResolvedValue(dataset(GeoHazardDatasetCode.LIQUEFACTION, { contentHash: storedHash() }));

      const result = await service.sync(GeoHazardDatasetCode.LIQUEFACTION, { isForced: true });

      expect(result.outcome).toBe(GeoHazardSyncOutcome.UPDATED);
      expect(databaseService.geoHazardRepository.replaceLiquefactionZones).toHaveBeenCalledTimes(2);
    });
  });

  describe('guards against bad upstream data', () => {
    it('should keep the existing data when the upstream returns no features', async () => {
      databaseService.geoHazardRepository.findDataset.mockResolvedValue(dataset(GeoHazardDatasetCode.LIQUEFACTION));
      liquefactionSource.fetchZones.mockResolvedValue({ items: [], sourceUrl: MAP_SERVER_URL });

      const result = await service.sync(GeoHazardDatasetCode.LIQUEFACTION);

      expect(result).toEqual({ code: GeoHazardDatasetCode.LIQUEFACTION, outcome: GeoHazardSyncOutcome.FAILED, message: 'upstream returned no features' });
      expect(databaseService.geoHazardRepository.replaceLiquefactionZones).not.toHaveBeenCalled();
      expect(databaseService.geoHazardRepository.markFailed).toHaveBeenCalledWith(GeoHazardDatasetCode.LIQUEFACTION, {
        attemptedAt: expect.any(Date),
        failureMessage: 'upstream returned no features',
      });
    });

    it('should refuse an update that loses more than half of the features', async () => {
      databaseService.geoHazardRepository.findDataset.mockResolvedValue(dataset(GeoHazardDatasetCode.LIQUEFACTION, { featureCount: 5 }));
      liquefactionSource.fetchZones.mockResolvedValue({ items: [zone(LiquefactionLevel.HIGH), zone(LiquefactionLevel.LOW, 121.7)], sourceUrl: MAP_SERVER_URL });

      const result = await service.sync(GeoHazardDatasetCode.LIQUEFACTION);

      expect(result).toMatchObject({ outcome: GeoHazardSyncOutcome.FAILED, message: 'feature count dropped from 5 to 2' });
      expect(databaseService.geoHazardRepository.replaceLiquefactionZones).not.toHaveBeenCalled();
    });

    it('should accept a smaller update that keeps at least half of the features', async () => {
      databaseService.geoHazardRepository.findDataset.mockResolvedValue(dataset(GeoHazardDatasetCode.LIQUEFACTION, { featureCount: 4 }));
      liquefactionSource.fetchZones.mockResolvedValue({ items: [zone(LiquefactionLevel.HIGH), zone(LiquefactionLevel.LOW, 121.7)], sourceUrl: MAP_SERVER_URL });

      await expect(service.sync(GeoHazardDatasetCode.LIQUEFACTION)).resolves.toMatchObject({ outcome: GeoHazardSyncOutcome.UPDATED });
    });

    it('should accept a large drop when forced', async () => {
      databaseService.geoHazardRepository.findDataset.mockResolvedValue(dataset(GeoHazardDatasetCode.LIQUEFACTION, { featureCount: 500 }));
      liquefactionSource.fetchZones.mockResolvedValue({ items: [zone(LiquefactionLevel.HIGH)], sourceUrl: MAP_SERVER_URL });

      await expect(service.sync(GeoHazardDatasetCode.LIQUEFACTION, { isForced: true })).resolves.toMatchObject({ outcome: GeoHazardSyncOutcome.UPDATED });
    });
  });

  describe('failures', () => {
    it('should record a source failure and never throw', async () => {
      databaseService.geoHazardRepository.findDataset.mockResolvedValue(dataset(GeoHazardDatasetCode.LIQUEFACTION));
      liquefactionSource.fetchZones.mockRejectedValue(new Error('unknown liquefaction level: EXTREME'));

      const result = await service.sync(GeoHazardDatasetCode.LIQUEFACTION);

      expect(result).toEqual({ code: GeoHazardDatasetCode.LIQUEFACTION, outcome: GeoHazardSyncOutcome.FAILED, message: 'unknown liquefaction level: EXTREME' });
      expect(databaseService.geoHazardRepository.markFailed).toHaveBeenCalledWith(GeoHazardDatasetCode.LIQUEFACTION, {
        attemptedAt: expect.any(Date),
        failureMessage: 'unknown liquefaction level: EXTREME',
      });
    });

    it('should still report the failure when it cannot be recorded', async () => {
      databaseService.geoHazardRepository.findDataset.mockRejectedValue(new Error('ECONNREFUSED'));
      databaseService.geoHazardRepository.markFailed.mockRejectedValue(new Error('ECONNREFUSED'));

      await expect(service.sync(GeoHazardDatasetCode.ACTIVE_FAULT)).resolves.toEqual({
        code: GeoHazardDatasetCode.ACTIVE_FAULT,
        outcome: GeoHazardSyncOutcome.FAILED,
        message: 'ECONNREFUSED',
      });
    });

    it('should describe a failure that is not an Error', async () => {
      databaseService.geoHazardRepository.findDataset.mockResolvedValue(undefined);
      liquefactionSource.fetchZones.mockRejectedValue('boom');

      await expect(service.sync(GeoHazardDatasetCode.LIQUEFACTION)).resolves.toMatchObject({ outcome: GeoHazardSyncOutcome.FAILED, message: 'boom' });
    });
  });

  describe('active fault', () => {
    const faults = [fault('山腳斷層'), fault('車籠埔斷層')];

    it('should send the stored etag and only record the check on 304', async () => {
      databaseService.geoHazardRepository.findDataset.mockResolvedValue(dataset(GeoHazardDatasetCode.ACTIVE_FAULT, { etag: 'W/"abc"' }));
      activeFaultSource.fetchFaults.mockResolvedValue(undefined);

      const result = await service.sync(GeoHazardDatasetCode.ACTIVE_FAULT);

      expect(activeFaultSource.fetchFaults).toHaveBeenCalledWith('W/"abc"');
      expect(result).toEqual({ code: GeoHazardDatasetCode.ACTIVE_FAULT, outcome: GeoHazardSyncOutcome.UNCHANGED, featureCount: 2 });
      expect(databaseService.geoHazardRepository.markChecked).toHaveBeenCalledWith(GeoHazardDatasetCode.ACTIVE_FAULT, { checkedAt: expect.any(Date) });
      expect(databaseService.geoHazardRepository.replaceActiveFaults).not.toHaveBeenCalled();
    });

    it('should store the faults with the new etag when the content changed', async () => {
      databaseService.geoHazardRepository.findDataset.mockResolvedValue(dataset(GeoHazardDatasetCode.ACTIVE_FAULT, { etag: 'W/"abc"' }));
      activeFaultSource.fetchFaults.mockResolvedValue({ items: faults, sourceUrl: FAULT_URL, etag: 'W/"def"' });

      const result = await service.sync(GeoHazardDatasetCode.ACTIVE_FAULT);

      expect(result).toEqual({ code: GeoHazardDatasetCode.ACTIVE_FAULT, outcome: GeoHazardSyncOutcome.UPDATED, featureCount: 2 });
      expect(databaseService.geoHazardRepository.replaceActiveFaults).toHaveBeenCalledWith(faults, {
        contentHash: expect.stringMatching(SHA256_PATTERN),
        sourceUrl: FAULT_URL,
        version: undefined,
        etag: 'W/"def"',
        syncedAt: expect.any(Date),
      });
    });

    it.each([
      ['there is no stored data yet', dataset(GeoHazardDatasetCode.ACTIVE_FAULT, { etag: 'W/"abc"', contentHash: undefined, featureCount: 0 }), {}],
      ['the dataset was never synced', undefined, {}],
      ['the sync is forced', dataset(GeoHazardDatasetCode.ACTIVE_FAULT, { etag: 'W/"abc"' }), { isForced: true }],
    ])('should download the full content when %s', async (_name, stored, options) => {
      databaseService.geoHazardRepository.findDataset.mockResolvedValue(stored);
      activeFaultSource.fetchFaults.mockResolvedValue({ items: faults, sourceUrl: FAULT_URL, etag: 'W/"abc"' });

      await service.sync(GeoHazardDatasetCode.ACTIVE_FAULT, options);

      expect(activeFaultSource.fetchFaults).toHaveBeenCalledWith(undefined);
      expect(databaseService.geoHazardRepository.replaceActiveFaults).toHaveBeenCalledTimes(1);
    });
  });

  describe('concurrency', () => {
    it('should share one run when the same dataset is synced twice at once', async () => {
      databaseService.geoHazardRepository.findDataset.mockResolvedValue(undefined);
      liquefactionSource.fetchZones.mockResolvedValue({ items: [zone(LiquefactionLevel.HIGH)], sourceUrl: MAP_SERVER_URL });

      const [first, second] = await Promise.all([service.sync(GeoHazardDatasetCode.LIQUEFACTION), service.sync(GeoHazardDatasetCode.LIQUEFACTION)]);

      expect(first).toBe(second);
      expect(liquefactionSource.fetchZones).toHaveBeenCalledTimes(1);

      await service.sync(GeoHazardDatasetCode.LIQUEFACTION);
      expect(liquefactionSource.fetchZones).toHaveBeenCalledTimes(2);
    });

    it('should run a forced sync after a running normal one instead of sharing its result', async () => {
      const zones = [zone(LiquefactionLevel.HIGH)];
      databaseService.geoHazardRepository.findDataset.mockResolvedValue(undefined);
      liquefactionSource.fetchZones.mockResolvedValue({ items: zones, sourceUrl: MAP_SERVER_URL });
      await service.sync(GeoHazardDatasetCode.LIQUEFACTION);
      databaseService.geoHazardRepository.findDataset.mockResolvedValue(
        dataset(GeoHazardDatasetCode.LIQUEFACTION, { contentHash: storedHash(), featureCount: 1 }),
      );

      const [normal, forced, joined] = await Promise.all([
        service.sync(GeoHazardDatasetCode.LIQUEFACTION),
        service.sync(GeoHazardDatasetCode.LIQUEFACTION, { isForced: true }),
        service.sync(GeoHazardDatasetCode.LIQUEFACTION),
      ]);

      expect(normal.outcome).toBe(GeoHazardSyncOutcome.UNCHANGED);
      expect(forced.outcome).toBe(GeoHazardSyncOutcome.UPDATED);
      // 排在強制同步之後的一般同步直接共用強制同步的結果
      expect(joined).toBe(forced);
      expect(liquefactionSource.fetchZones).toHaveBeenCalledTimes(3);
    });
  });

  describe('syncAll', () => {
    it('should sync every dataset and continue after one fails', async () => {
      databaseService.geoHazardRepository.findDataset.mockResolvedValue(undefined);
      liquefactionSource.fetchZones.mockRejectedValue(new Error('timeout'));
      activeFaultSource.fetchFaults.mockResolvedValue({ items: [fault('山腳斷層')], sourceUrl: FAULT_URL });

      const results = await service.syncAll({ isForced: true });

      expect(results).toEqual([
        { code: GeoHazardDatasetCode.LIQUEFACTION, outcome: GeoHazardSyncOutcome.FAILED, message: 'timeout' },
        { code: GeoHazardDatasetCode.ACTIVE_FAULT, outcome: GeoHazardSyncOutcome.UPDATED, featureCount: 1 },
      ]);
    });
  });
});
