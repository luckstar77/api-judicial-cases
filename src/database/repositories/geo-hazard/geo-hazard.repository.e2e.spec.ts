import { NestExpressApplication } from '@nestjs/platform-express';
import { DataSource } from 'typeorm';
import { createTestApp } from '../../../test/test-app';
import { DatabaseService } from '../../database.service';
import { ActiveFault, GeoHazardDataset, LiquefactionZone } from '../../entities';
import { createActiveFault, createGeoHazardDataset, createLiquefactionZone } from '../../test/factory';
import { clearAllDataInDB } from '../../test/utils';
import {
  ActiveFaultCategory,
  ActiveFaultCertainty,
  ActiveFaultVO,
  GeoHazardDatasetCode,
  LiquefactionLevel,
  LiquefactionZoneVO,
  PolygonVO,
} from '../interfaces/geo-hazard.interface';
import { GeoHazardRepository } from './geo-hazard.repository';

const SQUARE: PolygonVO = [
  [
    [121.5, 25.0],
    [121.6, 25.0],
    [121.6, 25.1],
    [121.5, 25.1],
    [121.5, 25.0],
  ],
];
const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);
const SYNCED_AT = new Date('2026-12-01T03:00:00.000Z');
const LATER = new Date('2026-12-08T03:00:00.000Z');

function zone(level: LiquefactionLevel, surveyYear?: string): LiquefactionZoneVO {
  return { level, surveyYear, polygons: [SQUARE] };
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

describe('GeoHazardRepository E2E', () => {
  let app: NestExpressApplication;
  let dataSource: DataSource;
  let repository: GeoHazardRepository;

  beforeAll(async () => {
    ({ app, dataSource } = await createTestApp());
    repository = app.get(DatabaseService).geoHazardRepository;
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await clearAllDataInDB(dataSource);
  });

  describe('replaceLiquefactionZones / loadLiquefactionZones', () => {
    it('should store the zones and the dataset state together', async () => {
      const zones = [zone(LiquefactionLevel.HIGH, '2026'), zone(LiquefactionLevel.LOW)];

      await repository.replaceLiquefactionZones(zones, {
        contentHash: HASH_A,
        sourceUrl: 'https://example.test/a',
        syncedAt: SYNCED_AT,
        version: 'v1',
        etag: 'W/"1"',
      });

      const loaded = await repository.loadLiquefactionZones();
      expect(loaded?.dataset).toEqual({
        code: GeoHazardDatasetCode.LIQUEFACTION,
        version: 'v1',
        contentHash: HASH_A,
        etag: 'W/"1"',
        sourceUrl: 'https://example.test/a',
        featureCount: 2,
        checkedAt: SYNCED_AT,
        dataChangedAt: SYNCED_AT,
        attemptedAt: SYNCED_AT,
        failureMessage: undefined,
      });
      expect(loaded?.features).toHaveLength(2);
      expect(loaded?.features).toEqual(expect.arrayContaining(zones));
    });

    it('should replace every previous zone and clear the stale version, etag and failure', async () => {
      await createGeoHazardDataset(dataSource, { code: GeoHazardDatasetCode.LIQUEFACTION, version: 'old', etag: 'W/"old"', failureMessage: 'boom' });
      await createLiquefactionZone(dataSource, { level: LiquefactionLevel.MEDIUM });
      await createLiquefactionZone(dataSource, { level: LiquefactionLevel.MEDIUM });

      await repository.replaceLiquefactionZones([zone(LiquefactionLevel.LOW, '2027')], {
        contentHash: HASH_B,
        sourceUrl: 'https://example.test/b',
        syncedAt: LATER,
      });

      const loaded = await repository.loadLiquefactionZones();
      expect(loaded?.features).toEqual([zone(LiquefactionLevel.LOW, '2027')]);
      expect(loaded?.dataset).toMatchObject({ contentHash: HASH_B, featureCount: 1, dataChangedAt: LATER, checkedAt: LATER });
      expect(loaded?.dataset.version).toBeUndefined();
      expect(loaded?.dataset.etag).toBeUndefined();
      expect(loaded?.dataset.failureMessage).toBeUndefined();
      await expect(dataSource.getRepository(GeoHazardDataset).count()).resolves.toBe(1);
    });

    it('should write more zones than one insert batch holds', async () => {
      const zones = Array.from({ length: 45 }, () => zone(LiquefactionLevel.LOW, '2021'));

      await repository.replaceLiquefactionZones(zones, { contentHash: HASH_A, sourceUrl: 'https://example.test/a', syncedAt: SYNCED_AT });

      const loaded = await repository.loadLiquefactionZones();
      expect(loaded?.features).toHaveLength(45);
      expect(loaded?.dataset.featureCount).toBe(45);
      const ids = (await dataSource.getRepository(LiquefactionZone).find()).map((row) => row.id);
      expect(new Set(ids).size).toBe(45);
    });

    it('should keep the previous zones when the replacement fails midway', async () => {
      await repository.replaceLiquefactionZones([zone(LiquefactionLevel.HIGH, '2026')], {
        contentHash: HASH_A,
        sourceUrl: 'https://example.test/a',
        syncedAt: SYNCED_AT,
      });
      const tooLongYear = '2'.repeat(11);

      await expect(
        repository.replaceLiquefactionZones([zone(LiquefactionLevel.LOW), zone(LiquefactionLevel.LOW, tooLongYear)], {
          contentHash: HASH_B,
          sourceUrl: 'https://example.test/b',
          syncedAt: LATER,
        }),
      ).rejects.toThrow();

      const loaded = await repository.loadLiquefactionZones();
      expect(loaded?.features).toEqual([zone(LiquefactionLevel.HIGH, '2026')]);
      expect(loaded?.dataset).toMatchObject({ contentHash: HASH_A, featureCount: 1, dataChangedAt: SYNCED_AT });
    });

    it('should not fail on an oversized version label or etag from the upstream', async () => {
      const longVersion = 'v'.repeat(250);
      const longEtag = `W/"${'e'.repeat(300)}"`;

      await repository.replaceLiquefactionZones([zone(LiquefactionLevel.HIGH, '2026')], {
        contentHash: HASH_A,
        sourceUrl: 'https://example.test/a',
        syncedAt: SYNCED_AT,
        version: longVersion,
        etag: longEtag,
      });
      await repository.markChecked(GeoHazardDatasetCode.LIQUEFACTION, { checkedAt: LATER, version: longVersion, etag: longEtag });

      const dataset = await repository.findDataset(GeoHazardDatasetCode.LIQUEFACTION);
      expect(dataset?.version).toBe('v'.repeat(200));
      // 截斷的 ETag 永遠比對不到，寧可不存、下次下載完整內容
      expect(dataset?.etag).toBeUndefined();
      expect(dataset?.checkedAt).toEqual(LATER);
    });

    it('should return undefined before the first successful sync', async () => {
      await expect(repository.loadLiquefactionZones()).resolves.toBeUndefined();

      await repository.markFailed(GeoHazardDatasetCode.LIQUEFACTION, { attemptedAt: SYNCED_AT, failureMessage: 'upstream down' });

      await expect(repository.loadLiquefactionZones()).resolves.toBeUndefined();
    });

    it('should serialize concurrent replacements so one complete version wins', async () => {
      const first = Array.from({ length: 30 }, () => zone(LiquefactionLevel.HIGH, '2026'));
      const second = Array.from({ length: 25 }, () => zone(LiquefactionLevel.LOW, '2021'));

      await Promise.all([
        repository.replaceLiquefactionZones(first, { contentHash: HASH_A, sourceUrl: 'https://example.test/a', syncedAt: SYNCED_AT }),
        repository.replaceLiquefactionZones(second, { contentHash: HASH_B, sourceUrl: 'https://example.test/b', syncedAt: LATER }),
      ]);

      const loaded = await repository.loadLiquefactionZones();
      const levels = new Set(loaded?.features.map((feature) => feature.level));
      expect(levels.size).toBe(1);
      expect(loaded?.features).toHaveLength(loaded?.dataset.contentHash === HASH_A ? 30 : 25);
      expect(loaded?.dataset.featureCount).toBe(loaded?.features.length);
    });
  });

  describe('replaceActiveFaults / loadActiveFaults', () => {
    it('should store faults without touching the liquefaction data', async () => {
      await repository.replaceLiquefactionZones([zone(LiquefactionLevel.HIGH, '2026')], {
        contentHash: HASH_A,
        sourceUrl: 'https://example.test/a',
        syncedAt: SYNCED_AT,
      });
      await createActiveFault(dataSource, { name: '舊斷層' });

      await repository.replaceActiveFaults([fault('山腳斷層'), fault('車籠埔斷層')], {
        contentHash: HASH_B,
        sourceUrl: 'https://example.test/f',
        syncedAt: LATER,
        etag: 'W/"f"',
      });

      const loaded = await repository.loadActiveFaults();
      expect(loaded?.features).toHaveLength(2);
      expect(loaded?.features).toEqual(expect.arrayContaining([fault('山腳斷層'), fault('車籠埔斷層')]));
      expect(loaded?.dataset).toMatchObject({ code: GeoHazardDatasetCode.ACTIVE_FAULT, contentHash: HASH_B, etag: 'W/"f"', featureCount: 2 });
      await expect(dataSource.getRepository(ActiveFault).count()).resolves.toBe(2);
      await expect(repository.loadLiquefactionZones()).resolves.toMatchObject({
        dataset: { contentHash: HASH_A },
        features: [zone(LiquefactionLevel.HIGH, '2026')],
      });
    });
  });

  describe('markChecked', () => {
    it('should record the check, clear the failure and keep the data untouched', async () => {
      await repository.replaceActiveFaults([fault('山腳斷層')], {
        contentHash: HASH_A,
        sourceUrl: 'https://example.test/f',
        syncedAt: SYNCED_AT,
        version: 'v1',
        etag: 'W/"1"',
      });
      await repository.markFailed(GeoHazardDatasetCode.ACTIVE_FAULT, { attemptedAt: SYNCED_AT, failureMessage: 'timeout' });

      await repository.markChecked(GeoHazardDatasetCode.ACTIVE_FAULT, { checkedAt: LATER });

      await expect(repository.findDataset(GeoHazardDatasetCode.ACTIVE_FAULT)).resolves.toEqual({
        code: GeoHazardDatasetCode.ACTIVE_FAULT,
        version: 'v1',
        contentHash: HASH_A,
        etag: 'W/"1"',
        sourceUrl: 'https://example.test/f',
        featureCount: 1,
        checkedAt: LATER,
        dataChangedAt: SYNCED_AT,
        attemptedAt: LATER,
        failureMessage: undefined,
      });
    });

    it('should overwrite the version, etag and source url only when given', async () => {
      await repository.replaceActiveFaults([fault('山腳斷層')], {
        contentHash: HASH_A,
        sourceUrl: 'https://example.test/f',
        syncedAt: SYNCED_AT,
        version: 'v1',
        etag: 'W/"1"',
      });

      await repository.markChecked(GeoHazardDatasetCode.ACTIVE_FAULT, { checkedAt: LATER, version: 'v2', etag: 'W/"2"', sourceUrl: 'https://example.test/g' });

      await expect(repository.findDataset(GeoHazardDatasetCode.ACTIVE_FAULT)).resolves.toMatchObject({
        version: 'v2',
        etag: 'W/"2"',
        sourceUrl: 'https://example.test/g',
        contentHash: HASH_A,
      });
    });
  });

  describe('markFailed', () => {
    it('should create the dataset row on a first failure and truncate a long message', async () => {
      await repository.markFailed(GeoHazardDatasetCode.LIQUEFACTION, { attemptedAt: SYNCED_AT, failureMessage: 'x'.repeat(1500) });

      const dataset = await repository.findDataset(GeoHazardDatasetCode.LIQUEFACTION);
      expect(dataset).toMatchObject({ code: GeoHazardDatasetCode.LIQUEFACTION, featureCount: 0, attemptedAt: SYNCED_AT });
      expect(dataset?.failureMessage).toHaveLength(1000);
      expect(dataset?.checkedAt).toBeUndefined();
      expect(dataset?.contentHash).toBeUndefined();
    });

    it('should keep the last good data and its check time', async () => {
      await repository.replaceLiquefactionZones([zone(LiquefactionLevel.HIGH, '2026')], {
        contentHash: HASH_A,
        sourceUrl: 'https://example.test/a',
        syncedAt: SYNCED_AT,
      });

      await repository.markFailed(GeoHazardDatasetCode.LIQUEFACTION, { attemptedAt: LATER, failureMessage: 'upstream returned no features' });

      await expect(repository.loadLiquefactionZones()).resolves.toMatchObject({
        dataset: { contentHash: HASH_A, checkedAt: SYNCED_AT, attemptedAt: LATER, failureMessage: 'upstream returned no features' },
        features: [zone(LiquefactionLevel.HIGH, '2026')],
      });
    });
  });

  describe('findDatasets', () => {
    it('should list every dataset ordered by code', async () => {
      await createGeoHazardDataset(dataSource, { code: GeoHazardDatasetCode.LIQUEFACTION });
      await createGeoHazardDataset(dataSource, { code: GeoHazardDatasetCode.ACTIVE_FAULT });

      const datasets = await repository.findDatasets();

      expect(datasets.map((dataset) => dataset.code)).toEqual([GeoHazardDatasetCode.ACTIVE_FAULT, GeoHazardDatasetCode.LIQUEFACTION]);
    });
  });
});
