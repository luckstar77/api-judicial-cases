import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DatabaseService } from '../database/database.service';
import {
  ActiveFaultCategory,
  ActiveFaultCertainty,
  ActiveFaultVO,
  GeoHazardDatasetCode,
  GeoHazardDatasetVO,
  LineVO,
  LiquefactionLevel,
  LiquefactionZoneVO,
  PolygonVO,
  PositionVO,
} from '../database/repositories/interfaces/geo-hazard.interface';
import { createMockDatabaseService, MockDatabaseService } from '../database/test/mock';
import { GeoHazardDataUnavailableError, GeoHazardService } from './geo-hazard.service';

const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);
const NOW = new Date('2026-12-01T00:00:00.000Z');
const CHECKED_AT = new Date('2026-11-30T00:00:00.000Z');
const CHANGED_AT = new Date('2026-09-25T00:00:00.000Z');
const REVALIDATE_MS = 60_000;
const DAY_MS = 86_400_000;

function square(minLng: number, minLat: number, size: number): PositionVO[] {
  return [
    [minLng, minLat],
    [minLng + size, minLat],
    [minLng + size, minLat + size],
    [minLng, minLat + size],
    [minLng, minLat],
  ];
}

function zone(level: LiquefactionLevel, polygons: PolygonVO[], surveyYear?: string): LiquefactionZoneVO {
  return { level, surveyYear, polygons };
}

function fault(name: string, lines: LineVO[], overrides: Partial<ActiveFaultVO> = {}): ActiveFaultVO {
  return { name, category: ActiveFaultCategory.FIRST, certainty: ActiveFaultCertainty.OBSERVED, lines, ...overrides };
}

function dataset(code: GeoHazardDatasetCode, overrides: Partial<GeoHazardDatasetVO> = {}): GeoHazardDatasetVO {
  return { code, version: 'v1', contentHash: HASH_A, featureCount: 3, checkedAt: CHECKED_AT, dataChangedAt: CHANGED_AT, attemptedAt: CHECKED_AT, ...overrides };
}

describe('GeoHazardService', () => {
  let service: GeoHazardService;
  let databaseService: MockDatabaseService;

  function givenZones(features: LiquefactionZoneVO[], overrides: Partial<GeoHazardDatasetVO> = {}): void {
    const stored = dataset(GeoHazardDatasetCode.LIQUEFACTION, overrides);
    databaseService.geoHazardRepository.loadLiquefactionZones.mockResolvedValue({ dataset: stored, features });
    databaseService.geoHazardRepository.findDataset.mockResolvedValue(stored);
  }

  function givenFaults(features: ActiveFaultVO[], overrides: Partial<GeoHazardDatasetVO> = {}): void {
    const stored = dataset(GeoHazardDatasetCode.ACTIVE_FAULT, overrides);
    databaseService.geoHazardRepository.loadActiveFaults.mockResolvedValue({ dataset: stored, features });
    databaseService.geoHazardRepository.findDataset.mockResolvedValue(stored);
  }

  beforeEach(async () => {
    jest.useFakeTimers({ now: NOW });
    databaseService = createMockDatabaseService();
    const moduleRef = await Test.createTestingModule({
      providers: [GeoHazardService, { provide: DatabaseService, useValue: databaseService }],
    }).compile();
    service = moduleRef.get(GeoHazardService);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  describe('lookupLiquefaction', () => {
    it('should return the level of the zone containing the point with the dataset it came from', async () => {
      givenZones([zone(LiquefactionLevel.HIGH, [[square(121.5, 25.0, 0.1)]], '2026'), zone(LiquefactionLevel.LOW, [[square(121.7, 25.0, 0.1)]], '2021')]);

      const result = await service.lookupLiquefaction(25.05, 121.55);

      expect(result).toEqual({
        level: 'high',
        label: '高潛勢',
        description: expect.stringContaining('可能性較高'),
        surveyYear: '2026',
        dataset: {
          code: 'liquefaction',
          name: '土壤液化潛勢圖',
          provider: '經濟部地質調查及礦業管理中心',
          license: '政府資料開放授權條款－第1版',
          referenceUrl: 'https://liquefaction.gsmma.gov.tw',
          notice: expect.stringContaining('初步評估'),
          version: 'v1',
          featureCount: 3,
          checkedAt: CHECKED_AT,
          dataChangedAt: CHANGED_AT,
          nextCheckAt: new Date(CHECKED_AT.getTime() + 30 * DAY_MS),
          checkIntervalDays: 30,
          isAvailable: true,
          isLastSyncFailed: false,
        },
      });
    });

    it.each([
      [LiquefactionLevel.MEDIUM, '中潛勢'],
      [LiquefactionLevel.LOW, '低潛勢'],
    ])('should label a %s zone', async (level, label) => {
      givenZones([zone(level, [[square(121.5, 25.0, 0.1)]], '2021')]);

      await expect(service.lookupLiquefaction(25.05, 121.55)).resolves.toMatchObject({ level, label, surveyYear: '2021' });
    });

    it('should report the higher level where zones overlap', async () => {
      givenZones([
        zone(LiquefactionLevel.LOW, [[square(121.5, 25.0, 0.1)]], '2021'),
        zone(LiquefactionLevel.HIGH, [[square(121.52, 25.02, 0.05)]], '2026'),
        zone(LiquefactionLevel.MEDIUM, [[square(121.5, 25.0, 0.08)]], '2021'),
      ]);

      await expect(service.lookupLiquefaction(25.05, 121.55)).resolves.toMatchObject({ level: 'high', surveyYear: '2026' });
      await expect(service.lookupLiquefaction(25.01, 121.51)).resolves.toMatchObject({ level: 'medium', surveyYear: '2021' });
      await expect(service.lookupLiquefaction(25.09, 121.59)).resolves.toMatchObject({ level: 'low' });
    });

    it('should report unsurveyed outside every zone and inside a hole', async () => {
      givenZones([zone(LiquefactionLevel.HIGH, [[square(121.5, 25.0, 0.1), square(121.54, 25.04, 0.02)]], '2026')]);

      const outside = await service.lookupLiquefaction(24.0, 121.0);
      expect(outside).toMatchObject({ level: 'unsurveyed', label: '未調查區', description: expect.stringContaining('不在官方調查範圍') });
      expect(outside.surveyYear).toBeUndefined();
      expect(outside.dataset.isAvailable).toBe(true);

      await expect(service.lookupLiquefaction(25.05, 121.55)).resolves.toMatchObject({ level: 'unsurveyed' });
      await expect(service.lookupLiquefaction(25.01, 121.51)).resolves.toMatchObject({ level: 'high' });
    });

    it('should search every polygon of a multi-polygon zone', async () => {
      givenZones([zone(LiquefactionLevel.MEDIUM, [[square(120.2, 23.0, 0.1)], [square(121.5, 25.0, 0.1)]], '2021')]);

      await expect(service.lookupLiquefaction(25.05, 121.55)).resolves.toMatchObject({ level: 'medium' });
      await expect(service.lookupLiquefaction(23.05, 120.25)).resolves.toMatchObject({ level: 'medium' });
      await expect(service.lookupLiquefaction(24.0, 120.8)).resolves.toMatchObject({ level: 'unsurveyed' });
    });

    it('should throw GeoHazardDataUnavailableError before the first sync', async () => {
      databaseService.geoHazardRepository.loadLiquefactionZones.mockResolvedValue(undefined);

      await expect(service.lookupLiquefaction(25.05, 121.55)).rejects.toBeInstanceOf(GeoHazardDataUnavailableError);
    });
  });

  describe('caching', () => {
    it('should load the zones once and answer later lookups from memory', async () => {
      givenZones([zone(LiquefactionLevel.HIGH, [[square(121.5, 25.0, 0.1)]], '2026')]);

      await service.lookupLiquefaction(25.05, 121.55);
      jest.advanceTimersByTime(REVALIDATE_MS - 1);
      await service.lookupLiquefaction(25.05, 121.55);

      expect(databaseService.geoHazardRepository.loadLiquefactionZones).toHaveBeenCalledTimes(1);
      expect(databaseService.geoHazardRepository.findDataset).not.toHaveBeenCalled();
    });

    it('should revalidate after a minute without reloading unchanged data, and pick up the new check time', async () => {
      givenZones([zone(LiquefactionLevel.HIGH, [[square(121.5, 25.0, 0.1)]], '2026')]);
      await service.lookupLiquefaction(25.05, 121.55);
      const recheckedAt = new Date(NOW.getTime() + 1000);
      databaseService.geoHazardRepository.findDataset.mockResolvedValue(dataset(GeoHazardDatasetCode.LIQUEFACTION, { checkedAt: recheckedAt }));

      jest.advanceTimersByTime(REVALIDATE_MS);
      const result = await service.lookupLiquefaction(25.05, 121.55);

      expect(databaseService.geoHazardRepository.findDataset).toHaveBeenCalledWith(GeoHazardDatasetCode.LIQUEFACTION);
      expect(databaseService.geoHazardRepository.loadLiquefactionZones).toHaveBeenCalledTimes(1);
      expect(result.dataset.checkedAt).toEqual(recheckedAt);
    });

    it('should reload when the stored content changed', async () => {
      givenZones([zone(LiquefactionLevel.HIGH, [[square(121.5, 25.0, 0.1)]], '2026')]);
      await service.lookupLiquefaction(25.05, 121.55);
      givenZones([zone(LiquefactionLevel.LOW, [[square(121.5, 25.0, 0.1)]], '2027')], { contentHash: HASH_B, version: 'v2' });

      jest.advanceTimersByTime(REVALIDATE_MS);
      const result = await service.lookupLiquefaction(25.05, 121.55);

      expect(result).toMatchObject({ level: 'low', surveyYear: '2027', dataset: { version: 'v2' } });
      expect(databaseService.geoHazardRepository.loadLiquefactionZones).toHaveBeenCalledTimes(2);
    });

    it('should revalidate right away once the cache is invalidated', async () => {
      givenZones([zone(LiquefactionLevel.HIGH, [[square(121.5, 25.0, 0.1)]], '2026')]);
      await service.lookupLiquefaction(25.05, 121.55);
      givenZones([zone(LiquefactionLevel.LOW, [[square(121.5, 25.0, 0.1)]], '2027')], { contentHash: HASH_B });

      service.invalidateCache(GeoHazardDatasetCode.ACTIVE_FAULT);
      await expect(service.lookupLiquefaction(25.05, 121.55)).resolves.toMatchObject({ level: 'high' });

      service.invalidateCache(GeoHazardDatasetCode.LIQUEFACTION);
      await expect(service.lookupLiquefaction(25.05, 121.55)).resolves.toMatchObject({ level: 'low' });
    });

    it('should not treat data loaded before an invalidation as freshly validated', async () => {
      const stale = { dataset: dataset(GeoHazardDatasetCode.LIQUEFACTION), features: [zone(LiquefactionLevel.HIGH, [[square(121.5, 25.0, 0.1)]], '2026')] };
      let finishLoad: (value: typeof stale) => void = () => undefined;
      databaseService.geoHazardRepository.loadLiquefactionZones.mockReturnValueOnce(new Promise((resolve) => (finishLoad = resolve)));

      const firstLookup = service.lookupLiquefaction(25.05, 121.55);
      service.invalidateCache(GeoHazardDatasetCode.LIQUEFACTION);
      finishLoad(stale);
      await expect(firstLookup).resolves.toMatchObject({ level: 'high' });
      givenZones([zone(LiquefactionLevel.LOW, [[square(121.5, 25.0, 0.1)]], '2027')], { contentHash: HASH_B });

      await expect(service.lookupLiquefaction(25.05, 121.55)).resolves.toMatchObject({ level: 'low' });
    });

    it('should answer a lookup made after an invalidation from the new data while an older load is still running', async () => {
      const stale = { dataset: dataset(GeoHazardDatasetCode.LIQUEFACTION), features: [zone(LiquefactionLevel.HIGH, [[square(121.5, 25.0, 0.1)]], '2026')] };
      let finishStaleLoad: (value: typeof stale) => void = () => undefined;
      databaseService.geoHazardRepository.loadLiquefactionZones.mockReturnValueOnce(new Promise((resolve) => (finishStaleLoad = resolve)));

      const lookupBefore = service.lookupLiquefaction(25.05, 121.55);
      service.invalidateCache(GeoHazardDatasetCode.LIQUEFACTION);
      givenZones([zone(LiquefactionLevel.LOW, [[square(121.5, 25.0, 0.1)]], '2027')], { contentHash: HASH_B });
      const lookupAfter = service.lookupLiquefaction(25.05, 121.55);
      await expect(lookupAfter).resolves.toMatchObject({ level: 'low' });
      finishStaleLoad(stale);

      await expect(lookupBefore).resolves.toMatchObject({ level: 'high' });
      // 較晚完成的舊載入不會蓋掉新版
      await expect(service.lookupLiquefaction(25.05, 121.55)).resolves.toMatchObject({ level: 'low' });
    });

    it('should keep answering from memory while the database is briefly unavailable', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      givenZones([zone(LiquefactionLevel.HIGH, [[square(121.5, 25.0, 0.1)]], '2026')]);
      await service.lookupLiquefaction(25.05, 121.55);
      databaseService.geoHazardRepository.findDataset.mockRejectedValueOnce(new Error('ECONNRESET'));

      jest.advanceTimersByTime(REVALIDATE_MS);
      await expect(service.lookupLiquefaction(25.05, 121.55)).resolves.toMatchObject({ level: 'high' });
      await expect(service.lookupLiquefaction(25.06, 121.56)).resolves.toMatchObject({ level: 'high' });

      expect(warn).toHaveBeenCalledWith(expect.stringContaining('ECONNRESET'));
      expect(databaseService.geoHazardRepository.findDataset).toHaveBeenCalledTimes(1);

      // 下一個確認間隔再向資料庫確認
      givenZones([zone(LiquefactionLevel.LOW, [[square(121.5, 25.0, 0.1)]], '2027')], { contentHash: HASH_B });
      jest.advanceTimersByTime(REVALIDATE_MS);
      await expect(service.lookupLiquefaction(25.05, 121.55)).resolves.toMatchObject({ level: 'low' });
    });

    it('should keep the data in memory when a newer version cannot be loaded yet', async () => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      givenZones([zone(LiquefactionLevel.HIGH, [[square(121.5, 25.0, 0.1)]], '2026')]);
      await service.lookupLiquefaction(25.05, 121.55);
      databaseService.geoHazardRepository.findDataset.mockResolvedValue(dataset(GeoHazardDatasetCode.LIQUEFACTION, { contentHash: HASH_B }));
      databaseService.geoHazardRepository.loadLiquefactionZones.mockRejectedValueOnce(new Error('ETIMEDOUT'));

      jest.advanceTimersByTime(REVALIDATE_MS);

      await expect(service.lookupLiquefaction(25.05, 121.55)).resolves.toMatchObject({ level: 'high' });
    });

    it('should share one load between concurrent lookups', async () => {
      givenZones([zone(LiquefactionLevel.HIGH, [[square(121.5, 25.0, 0.1)]], '2026')]);

      await Promise.all([service.lookupLiquefaction(25.05, 121.55), service.lookupLiquefaction(25.06, 121.56), service.lookupLiquefaction(24.0, 121.0)]);

      expect(databaseService.geoHazardRepository.loadLiquefactionZones).toHaveBeenCalledTimes(1);
    });

    it('should retry on the next lookup after a failed load', async () => {
      databaseService.geoHazardRepository.loadLiquefactionZones.mockRejectedValueOnce(new Error('ECONNRESET'));
      await expect(service.lookupLiquefaction(25.05, 121.55)).rejects.toThrow('ECONNRESET');
      givenZones([zone(LiquefactionLevel.HIGH, [[square(121.5, 25.0, 0.1)]], '2026')]);

      await expect(service.lookupLiquefaction(25.05, 121.55)).resolves.toMatchObject({ level: 'high' });
    });

    it('should become unavailable when the stored data disappears', async () => {
      givenZones([zone(LiquefactionLevel.HIGH, [[square(121.5, 25.0, 0.1)]], '2026')]);
      await service.lookupLiquefaction(25.05, 121.55);
      databaseService.geoHazardRepository.findDataset.mockResolvedValue(undefined);
      databaseService.geoHazardRepository.loadLiquefactionZones.mockResolvedValue(undefined);

      jest.advanceTimersByTime(REVALIDATE_MS);

      await expect(service.lookupLiquefaction(25.05, 121.55)).rejects.toBeInstanceOf(GeoHazardDataUnavailableError);
    });
  });

  describe('lookupActiveFaults', () => {
    /** 沿北緯 25 度、東經 121.5～121.6 的東西向斷層 */
    const eastWest: LineVO = [
      [121.5, 25.0],
      [121.6, 25.0],
    ];

    it('should return the nearest fault with its distance and the faults within the radius', async () => {
      givenFaults([
        fault('甲斷層', [eastWest]),
        fault(
          '乙斷層',
          [
            [
              [121.5, 25.05],
              [121.6, 25.05],
            ],
          ],
          { category: ActiveFaultCategory.SECOND, certainty: ActiveFaultCertainty.INFERRED },
        ),
        fault('丙斷層', [
          [
            [120.5, 23.0],
            [120.6, 23.0],
          ],
        ]),
      ]);

      const result = await service.lookupActiveFaults(25.01, 121.55, 10);

      expect(result).toEqual({
        nearest: { name: '甲斷層', category: 'first', categoryLabel: '第一類', certainty: 'observed', certaintyLabel: '觀察', distanceMeters: 1112 },
        isWithinFaultZone: false,
        faultZoneHalfWidthMeters: 150,
        radiusKm: 10,
        nearbyFaults: [
          { name: '甲斷層', category: 'first', categoryLabel: '第一類', certainty: 'observed', certaintyLabel: '觀察', distanceMeters: 1112 },
          { name: '乙斷層', category: 'second', categoryLabel: '第二類', certainty: 'inferred', certaintyLabel: '推測或隱伏', distanceMeters: 4448 },
        ],
        dataset: expect.objectContaining({
          code: 'active_fault',
          name: '臺灣活動斷層分布圖',
          checkIntervalDays: 365,
          nextCheckAt: new Date(CHECKED_AT.getTime() + 365 * DAY_MS),
        }),
      });
    });

    it('should merge the segments of one fault and describe the closest segment', async () => {
      givenFaults([
        fault('甲斷層', [eastWest], { certainty: ActiveFaultCertainty.OBSERVED }),
        fault(
          '甲斷層',
          [
            [
              [121.6, 25.0],
              [121.7, 25.0],
            ],
          ],
          { certainty: ActiveFaultCertainty.INFERRED },
        ),
      ]);

      const result = await service.lookupActiveFaults(25.001, 121.65, 10);

      expect(result.nearbyFaults).toEqual([
        { name: '甲斷層', category: 'first', categoryLabel: '第一類', certainty: 'inferred', certaintyLabel: '推測或隱伏', distanceMeters: 111 },
      ]);
    });

    it('should flag a point within 150 metres of a fault trace', async () => {
      givenFaults([fault('甲斷層', [eastWest])]);

      await expect(service.lookupActiveFaults(25.001, 121.55, 10)).resolves.toMatchObject({ isWithinFaultZone: true, nearest: { distanceMeters: 111 } });
      await expect(service.lookupActiveFaults(25.002, 121.55, 10)).resolves.toMatchObject({ isWithinFaultZone: false, nearest: { distanceMeters: 222 } });
    });

    it('should still report the nearest fault when nothing is within the radius', async () => {
      givenFaults([fault('甲斷層', [eastWest])]);

      const result = await service.lookupActiveFaults(25.2, 121.55, 5);

      expect(result.nearbyFaults).toEqual([]);
      expect(result.nearest).toMatchObject({ name: '甲斷層', distanceMeters: 22239 });
      expect(result.isWithinFaultZone).toBe(false);
    });

    it('should order equally distant faults by name', async () => {
      givenFaults([fault('甲斷層', [eastWest]), fault('乙斷層', [eastWest])]);

      const result = await service.lookupActiveFaults(25.01, 121.55, 10);

      expect(result.nearbyFaults.map((nearby) => nearby.name)).toEqual(['乙斷層', '甲斷層']);
      expect(result.nearest?.name).toBe('乙斷層');
    });

    it('should throw GeoHazardDataUnavailableError before the first sync', async () => {
      databaseService.geoHazardRepository.loadActiveFaults.mockResolvedValue(undefined);

      await expect(service.lookupActiveFaults(25.0, 121.5, 10)).rejects.toBeInstanceOf(GeoHazardDataUnavailableError);
    });
  });

  describe('fault pieces too short to draw', () => {
    /** 沿北緯 25 度的東西向斷層，以及它北邊約 110 公尺處、座標四捨五入後縮成一個點的碎段 */
    const drawable: LineVO = [
      [121.5, 25.0],
      [121.6, 25.0],
    ];
    const tooShort: LineVO = [
      [121.55, 25.001],
      [121.550001, 25.001001],
    ];

    it('should leave them out of the distance lookup too, so the list never names a fault the map cannot show', async () => {
      givenFaults([fault('甲斷層', [drawable]), fault('碎段斷層', [tooShort])]);

      const lookup = await service.lookupActiveFaults(25.001, 121.55, 10);
      const traces = await service.getActiveFaultTraces();

      expect(lookup.nearbyFaults.map((item) => item.name)).toEqual(['甲斷層']);
      expect(lookup.nearest).toMatchObject({ name: '甲斷層', distanceMeters: 111 });
      expect(traces.list.map((item) => item.name)).toEqual(['甲斷層']);
    });

    it('should measure a fault from its drawable pieces only, at full precision', async () => {
      givenFaults([fault('甲斷層', [drawable, tooShort])]);

      const lookup = await service.lookupActiveFaults(25.001, 121.55, 10);

      expect(lookup.nearest).toMatchObject({ name: '甲斷層', distanceMeters: 111 });
      expect((await service.getActiveFaultTraces()).list[0].lines).toEqual([drawable]);
    });

    it('should measure the distance from the coordinates as surveyed, not from the rounded ones the map draws', async () => {
      // Arrange：斷層在北緯 25.000004 度，畫圖時四捨五入成 25 度，往南挪了約 0.44 公尺；
      // 查詢點在原始位置北邊 10.2 公尺 → 用原始座標是 10 公尺，用四捨五入後的座標會是 11 公尺
      const surveyed: LineVO = [
        [121.5, 25.000004],
        [121.6, 25.000004],
      ];
      givenFaults([fault('甲斷層', [surveyed])]);

      // Act
      const lookup = await service.lookupActiveFaults(25.00009573, 121.55, 10);
      const traces = await service.getActiveFaultTraces();

      // Assert
      expect(lookup.nearest).toMatchObject({ name: '甲斷層', distanceMeters: 10 });
      expect(traces.list[0].lines).toEqual([
        [
          [121.5, 25],
          [121.6, 25],
        ],
      ]);
    });

    it.each([
      ['no line at all', []],
      ['a line of a single point', [[[121.55, 25.001]] as LineVO]],
      ['an empty line', [[] as LineVO]],
    ])('should treat a fault with %s as having nothing to draw or to measure', async (_name, lines) => {
      // Arrange
      givenFaults([fault('甲斷層', [drawable]), fault('空斷層', lines)]);

      // Act
      const lookup = await service.lookupActiveFaults(25.001, 121.55, 10);
      const traces = await service.getActiveFaultTraces();

      // Assert
      expect(lookup.nearbyFaults.map((item) => item.name)).toEqual(['甲斷層']);
      expect(traces.list.map((item) => item.name)).toEqual(['甲斷層']);
    });
  });

  describe('getActiveFaultTraces', () => {
    const northSouth: LineVO = [
      [121.45, 25.0],
      [121.45, 25.1],
    ];
    const northSouthExtension: LineVO = [
      [121.45, 25.1],
      [121.46, 25.2],
    ];
    const observedPart: LineVO = [
      [121.46, 25.2],
      [121.47, 25.3],
    ];
    const central: LineVO = [
      [120.7, 24.0],
      [120.7, 24.2],
    ];

    it('should merge the traces of one fault that share a category and certainty, ordered by name', async () => {
      const second = { category: ActiveFaultCategory.SECOND, certainty: ActiveFaultCertainty.INFERRED };
      givenFaults([
        fault('車籠埔斷層', [central]),
        fault('山腳斷層', [northSouth], second),
        fault('山腳斷層', [observedPart], { category: ActiveFaultCategory.SECOND }),
        fault('山腳斷層', [northSouthExtension], second),
      ]);

      const result = await service.getActiveFaultTraces();

      expect(result.list).toEqual([
        {
          name: '山腳斷層',
          category: 'second',
          categoryLabel: '第二類',
          certainty: 'inferred',
          certaintyLabel: '推測或隱伏',
          lines: [northSouth, northSouthExtension],
        },
        { name: '山腳斷層', category: 'second', categoryLabel: '第二類', certainty: 'observed', certaintyLabel: '觀察', lines: [observedPart] },
        { name: '車籠埔斷層', category: 'first', categoryLabel: '第一類', certainty: 'observed', certaintyLabel: '觀察', lines: [central] },
      ]);
      expect(result.dataset).toMatchObject({ code: 'active_fault', isAvailable: true, featureCount: 3 });
    });

    it('should round coordinates to five decimals, about one metre, to keep the response small', async () => {
      givenFaults([
        fault('山腳斷層', [
          [
            [121.456784, 25.012346],
            [121.5, 25.1],
          ],
        ]),
      ]);

      const result = await service.getActiveFaultTraces();

      expect(result.list[0].lines).toEqual([
        [
          [121.45678, 25.01235],
          [121.5, 25.1],
        ],
      ]);
    });

    it('should drop points that repeat after rounding and traces that collapse to a single point', async () => {
      givenFaults([
        fault('山腳斷層', [
          [
            [121.000001, 25.000001],
            [121.000002, 25.000002],
            [121.1, 25.1],
            [121.1, 25.1],
          ],
          [
            [121.200001, 25.2],
            [121.200002, 25.2],
          ],
        ]),
        fault('車籠埔斷層', [
          [
            [120.700001, 24.0],
            [120.700002, 24.0],
          ],
        ]),
      ]);

      const result = await service.getActiveFaultTraces();

      expect(result.list).toEqual([
        expect.objectContaining({
          name: '山腳斷層',
          lines: [
            [
              [121, 25],
              [121.1, 25.1],
            ],
          ],
        }),
      ]);
    });

    it('should merge a fault that arrives in a very large number of pieces', async () => {
      const pieceCount = 150_000;
      givenFaults([fault('山腳斷層', [northSouth]), fault('山腳斷層', new Array<LineVO>(pieceCount).fill(northSouthExtension))]);

      const result = await service.getActiveFaultTraces();

      expect(result.list).toHaveLength(1);
      expect(result.list[0].lines).toHaveLength(pieceCount + 1);
      await expect(service.lookupActiveFaults(25.05, 121.45, 10)).resolves.toMatchObject({ nearest: { name: '山腳斷層' } });
    });

    it('should build the traces once and share the stored data with the distance lookup', async () => {
      givenFaults([fault('山腳斷層', [northSouth])]);

      const first = await service.getActiveFaultTraces();
      const second = await service.getActiveFaultTraces();
      await service.lookupActiveFaults(25.05, 121.5, 10);

      expect(second.list).toBe(first.list);
      expect(databaseService.geoHazardRepository.loadActiveFaults).toHaveBeenCalledTimes(1);
    });

    it('should throw GeoHazardDataUnavailableError before the first sync', async () => {
      databaseService.geoHazardRepository.loadActiveFaults.mockResolvedValue(undefined);

      await expect(service.getActiveFaultTraces()).rejects.toBeInstanceOf(GeoHazardDataUnavailableError);
    });
  });

  describe('getDatasets', () => {
    it('should expose the tile template of the official liquefaction map service the data came from', async () => {
      const mapServerUrl = 'https://gis.liquid.net.tw/arcgis/rest/services/P04032/Soil_cgs_2026/MapServer';
      databaseService.geoHazardRepository.findDatasets.mockResolvedValue([
        dataset(GeoHazardDatasetCode.LIQUEFACTION, { sourceUrl: mapServerUrl }),
        dataset(GeoHazardDatasetCode.ACTIVE_FAULT, { sourceUrl: 'https://www.geologycloud.tw/api/v1/zh-tw/ActiveFault?all=true' }),
      ]);

      const [liquefaction, activeFault] = (await service.getDatasets()).list;

      expect(liquefaction.tileUrlTemplate).toBe(`${mapServerUrl}/tile/{z}/{y}/{x}`);
      expect(activeFault.tileUrlTemplate).toBeUndefined();
    });

    it.each([
      ['plain http', 'http://gis.liquid.net.tw/arcgis/rest/services/P04032/Soil_cgs_2026/MapServer'],
      ['another host', 'https://example.test/arcgis/rest/services/P04032/Soil_cgs_2026/MapServer'],
      ['a look-alike host', 'https://gis.liquid.net.tw.example.test/arcgis/MapServer'],
      ['a custom port', 'https://gis.liquid.net.tw:8443/arcgis/MapServer'],
      ['embedded credentials', 'https://user:secret@gis.liquid.net.tw/arcgis/MapServer'],
      ['a query string', 'https://gis.liquid.net.tw/arcgis/MapServer?token=1'],
      ['a fragment', 'https://gis.liquid.net.tw/arcgis/MapServer#x'],
      ['a trailing slash', 'https://gis.liquid.net.tw/arcgis/MapServer/'],
      ['another kind of service', 'https://gis.liquid.net.tw/arcgis/rest/services/P04032/Soil_cgs_2026/FeatureServer'],
      ['a script url', 'javascript:alert(1)//MapServer'],
      ['the active fault host, which serves no tiles', 'https://www.geologycloud.tw/arcgis/rest/services/P04032/Soil_cgs_2026/MapServer'],
      ['another official subdomain, which serves no tiles', 'https://liquefaction.gsmma.gov.tw/arcgis/rest/services/P04032/Soil_cgs_2026/MapServer'],
      ['something that is not a url', 'MapServer'],
    ])('should not hand browsers a tile template built from %s', async (_case, sourceUrl) => {
      databaseService.geoHazardRepository.findDatasets.mockResolvedValue([dataset(GeoHazardDatasetCode.LIQUEFACTION, { sourceUrl })]);

      const [liquefaction] = (await service.getDatasets()).list;

      expect(liquefaction.tileUrlTemplate).toBeUndefined();
      expect(liquefaction.isAvailable).toBe(true);
    });

    it('should not offer map tiles before the liquefaction data is available', async () => {
      const sourceUrl = 'https://gis.liquid.net.tw/arcgis/rest/services/P04032/Soil_cgs_2026/MapServer';
      databaseService.geoHazardRepository.findDatasets.mockResolvedValue([dataset(GeoHazardDatasetCode.LIQUEFACTION, { sourceUrl, contentHash: undefined })]);

      const [liquefaction] = (await service.getDatasets()).list;

      expect(liquefaction.tileUrlTemplate).toBeUndefined();
    });

    it('should describe every dataset, including one that was never synced', async () => {
      databaseService.geoHazardRepository.findDatasets.mockResolvedValue([dataset(GeoHazardDatasetCode.ACTIVE_FAULT, { featureCount: 134 })]);

      const result = await service.getDatasets();

      expect(result).toEqual({
        list: [
          {
            code: 'liquefaction',
            name: '土壤液化潛勢圖',
            provider: '經濟部地質調查及礦業管理中心',
            license: '政府資料開放授權條款－第1版',
            referenceUrl: 'https://liquefaction.gsmma.gov.tw',
            notice: expect.any(String),
            version: undefined,
            featureCount: 0,
            checkedAt: undefined,
            dataChangedAt: undefined,
            nextCheckAt: undefined,
            checkIntervalDays: 30,
            isAvailable: false,
            isLastSyncFailed: false,
          },
          expect.objectContaining({ code: 'active_fault', featureCount: 134, checkIntervalDays: 365, isAvailable: true, isLastSyncFailed: false }),
        ],
      });
    });

    it('should flag a failed sync without exposing the failure message', async () => {
      const attemptedAt = new Date('2026-11-30T12:00:00.000Z');
      databaseService.geoHazardRepository.findDatasets.mockResolvedValue([
        dataset(GeoHazardDatasetCode.LIQUEFACTION, { attemptedAt, failureMessage: 'request to gis.liquid.net.tw failed: connect ETIMEDOUT' }),
      ]);

      const [liquefaction] = (await service.getDatasets()).list;

      expect(liquefaction).toMatchObject({ isAvailable: true, isLastSyncFailed: true, nextCheckAt: new Date('2026-11-30T18:00:00.000Z') });
      expect(JSON.stringify(liquefaction)).not.toContain('ETIMEDOUT');
    });
  });
});
