import { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { ActiveFaultCategory, ActiveFaultCertainty, GeoHazardDatasetCode, LiquefactionLevel } from '../database/repositories/interfaces/geo-hazard.interface';
import { createActiveFault, createGeoHazardDataset, createLiquefactionZone } from '../database/test/factory';
import { clearAllDataInDB } from '../database/test/utils';
import { createTestApp } from '../test/test-app';
import { GeoHazardService } from './geo-hazard.service';
import { GeoHazardSyncOutcome, GeoHazardSyncService } from './geo-hazard-sync.service';
import { mockGeoHazardHttpService } from './test/mock';

const MAP_SERVER_URL = 'https://gis.liquid.net.tw/arcgis/rest/services/P04032/Soil_cgs_2027/MapServer';
const CAPABILITIES_XML = `<Capabilities><Contents><Layer>
  <ResourceURL format="image/png" resourceType="tile" template="${MAP_SERVER_URL}/WMTS/tile/1.0.0/P04032_Soil_cgs_2027/{Style}/{TileMatrixSet}/{TileMatrix}/{TileRow}/{TileCol}.png" />
</Layer></Contents></Capabilities>`;
const FAULT_ETAG = 'W/"fault-v1"';

function squareRing(minLng: number, minLat: number, size: number): number[][] {
  return [
    [minLng, minLat],
    [minLng + size, minLat],
    [minLng + size, minLat + size],
    [minLng, minLat + size],
    [minLng, minLat],
  ];
}

function zoneFeature(type: string, year: string | null, minLng: number, minLat: number): Record<string, unknown> {
  return { type: 'Feature', properties: { TYPE: type, Yr: year }, geometry: { type: 'Polygon', coordinates: [squareRing(minLng, minLat, 0.1)] } };
}

function faultFeature(name: string, type: string, observe: string, coordinates: number[][]): Record<string, unknown> {
  return { type: 'Feature', properties: { Name: name, Type: type, observe }, geometry: { type: 'LineString', coordinates } };
}

describe('GeoHazardController E2E', () => {
  let app: NestExpressApplication;
  let dataSource: DataSource;
  let syncService: GeoHazardSyncService;

  /** 模擬的官方主機內容；各測試可以改寫 */
  let upstream: { zones: Record<string, unknown>[]; faults: Record<string, unknown>[]; faultEtag: string; isArcGisDown: boolean };

  beforeAll(async () => {
    ({ app, dataSource } = await createTestApp());
    syncService = app.get(GeoHazardSyncService);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await clearAllDataInDB(dataSource);
    // 每個測試都從資料庫重新載入，不沿用上一個測試留在記憶體裡的圖資
    for (const code of Object.values(GeoHazardDatasetCode)) app.get(GeoHazardService).invalidateCache(code);

    upstream = {
      zones: [zoneFeature('HIGH', '2026', 121.5, 25.0), zoneFeature('LOW', '2021', 120.2, 23.0), zoneFeature('NOT', null, 121.0, 24.0)],
      faults: [
        faultFeature('山腳斷層', '第二類', '推測或隱伏', [
          [121.45, 25.0],
          [121.45, 25.1],
        ]),
        faultFeature('車籠埔斷層', '第一類', '觀察', [
          [120.7, 24.0],
          [120.7, 24.2],
        ]),
      ],
      faultEtag: FAULT_ETAG,
      isArcGisDown: false,
    };
    mockGeoHazardHttpService.getText.mockImplementation(async () => CAPABILITIES_XML);
    mockGeoHazardHttpService.getJson.mockImplementation(async (url: string, etag?: string) => {
      const { hostname, pathname, searchParams } = new URL(url);
      if (hostname === 'www.geologycloud.tw') {
        if (etag && etag === upstream.faultEtag) return { isNotModified: true };
        return { isNotModified: false, body: { type: 'FeatureCollection', features: upstream.faults }, etag: upstream.faultEtag };
      }
      if (upstream.isArcGisDown) return { isNotModified: false, body: { error: { code: 500, message: 'Service not started' } } };
      if (pathname.endsWith('/MapServer')) {
        return { isNotModified: false, body: { layers: [{ id: 0, name: 'Soil_20270101', type: 'Feature Layer', geometryType: 'esriGeometryPolygon' }] } };
      }
      if (searchParams.get('returnIdsOnly') === 'true') return { isNotModified: false, body: { objectIds: upstream.zones.map((_zone, index) => index + 1) } };
      return { isNotModified: false, body: { type: 'FeatureCollection', features: upstream.zones } };
    });
  });

  describe('GET /v1/geo_hazards/liquefaction', () => {
    it('should return the level of the zone containing the coordinates', async () => {
      await createGeoHazardDataset(dataSource, {
        code: GeoHazardDatasetCode.LIQUEFACTION,
        version: 'Soil_cgs_2026/Soil_20260921',
        sourceUrl: MAP_SERVER_URL,
        featureCount: 2,
      });
      await createLiquefactionZone(dataSource, { level: LiquefactionLevel.MEDIUM, surveyYear: '2026' });
      await createLiquefactionZone(dataSource, { level: LiquefactionLevel.LOW, surveyYear: '2021', polygons: [[squareRing(120.2, 23.0, 0.1)]] as never });

      const res = await request(app.getHttpServer()).get('/v1/geo_hazards/liquefaction').query({ lat: 25.05, lng: 121.55 }).expect(200);

      expect(res.body).toEqual({
        status: 'ok',
        code: 20000,
        data: {
          level: 'medium',
          label: '中潛勢',
          description: expect.any(String),
          surveyYear: '2026',
          dataset: {
            code: 'liquefaction',
            name: '土壤液化潛勢圖',
            provider: '經濟部地質調查及礦業管理中心',
            license: '政府資料開放授權條款－第1版',
            referenceUrl: 'https://liquefaction.gsmma.gov.tw',
            notice: expect.any(String),
            version: 'Soil_cgs_2026/Soil_20260921',
            featureCount: 2,
            checkedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.000Z$/),
            dataChangedAt: expect.any(String),
            nextCheckAt: expect.any(String),
            checkIntervalDays: 30,
            isAvailable: true,
            isLastSyncFailed: false,
            tileUrlTemplate: `${MAP_SERVER_URL}/tile/{z}/{y}/{x}`,
          },
        },
      });
      const { checkedAt, nextCheckAt } = res.body.data.dataset;
      expect(new Date(nextCheckAt).getTime() - new Date(checkedAt).getTime()).toBe(30 * 86_400_000);
    });

    it('should return unsurveyed for coordinates outside every zone', async () => {
      await createGeoHazardDataset(dataSource, { code: GeoHazardDatasetCode.LIQUEFACTION });
      await createLiquefactionZone(dataSource);

      const res = await request(app.getHttpServer()).get('/v1/geo_hazards/liquefaction').query({ lat: 23.5, lng: 121.0 }).expect(200);

      expect(res.body.data).toMatchObject({ level: 'unsurveyed', label: '未調查區' });
      expect(res.body.data).not.toHaveProperty('surveyYear');
    });

    it('should return code 20400 before the dataset is synced', async () => {
      const res = await request(app.getHttpServer()).get('/v1/geo_hazards/liquefaction').query({ lat: 25.05, lng: 121.55 }).expect(200);

      expect(res.body).toMatchObject({ code: 20400, error: { message: 'geo hazard data is not available yet' } });
      expect(res.body).not.toHaveProperty('data');
    });

    it.each([
      ['lat is missing', { lng: 121.55 }],
      ['lng is missing', { lat: 25.05 }],
      ['lat is not a number', { lat: 'abc', lng: 121.55 }],
      ['lat is outside Taiwan', { lat: 35.68, lng: 121.55 }],
      ['lng is outside Taiwan', { lat: 25.05, lng: 139.76 }],
      ['lat and lng are swapped', { lat: 121.55, lng: 25.05 }],
      ['lat is empty', { lat: '', lng: 121.55 }],
    ])('should return code 40000 when %s', async (_name, query) => {
      const res = await request(app.getHttpServer()).get('/v1/geo_hazards/liquefaction').query(query).expect(200);

      expect(res.body).toMatchObject({ status: 'error', code: 40000 });
    });
  });

  describe('GET /v1/geo_hazards/active_faults', () => {
    beforeEach(async () => {
      await createGeoHazardDataset(dataSource, { code: GeoHazardDatasetCode.ACTIVE_FAULT, featureCount: 2 });
      await createActiveFault(dataSource, { name: '山腳斷層', category: ActiveFaultCategory.SECOND, certainty: ActiveFaultCertainty.INFERRED });
      await createActiveFault(dataSource, {
        name: '車籠埔斷層',
        lineStrings: [
          [
            [120.7, 24.0],
            [120.7, 24.2],
          ],
        ],
      });
    });

    it('should return the nearest fault and the faults within the default 10 km radius', async () => {
      const res = await request(app.getHttpServer()).get('/v1/geo_hazards/active_faults').query({ lat: 25.01, lng: 121.55 }).expect(200);

      const shanchiao = {
        name: '山腳斷層',
        category: 'second',
        categoryLabel: '第二類',
        certainty: 'inferred',
        certaintyLabel: '推測或隱伏',
        distanceMeters: 1112,
      };
      expect(res.body).toEqual({
        status: 'ok',
        code: 20000,
        data: {
          nearest: shanchiao,
          isWithinFaultZone: false,
          faultZoneHalfWidthMeters: 150,
          radiusKm: 10,
          nearbyFaults: [shanchiao],
          dataset: expect.objectContaining({ code: 'active_fault', name: '臺灣活動斷層分布圖', checkIntervalDays: 365, isAvailable: true }),
        },
      });
    });

    it('should widen the search with radiusKm and flag coordinates inside the fault zone', async () => {
      const res = await request(app.getHttpServer()).get('/v1/geo_hazards/active_faults').query({ lat: 25.001, lng: 121.55, radiusKm: 100 }).expect(200);

      expect(res.body.data).toMatchObject({ isWithinFaultZone: true, radiusKm: 100, nearest: { name: '山腳斷層', distanceMeters: 111 } });
      expect(res.body.data.nearbyFaults).toHaveLength(1);

      const wider = await request(app.getHttpServer()).get('/v1/geo_hazards/active_faults').query({ lat: 24.3, lng: 120.9, radiusKm: 100 }).expect(200);
      expect(wider.body.data.nearbyFaults.map((fault: { name: string }) => fault.name)).toEqual(['車籠埔斷層', '山腳斷層']);
    });

    it.each([
      ['radiusKm is over the maximum', { lat: 25.01, lng: 121.55, radiusKm: 101 }],
      ['radiusKm is zero', { lat: 25.01, lng: 121.55, radiusKm: 0 }],
      ['radiusKm is not a number', { lat: 25.01, lng: 121.55, radiusKm: 'far' }],
      ['lat is missing', { lng: 121.55 }],
    ])('should return code 40000 when %s', async (_name, query) => {
      const res = await request(app.getHttpServer()).get('/v1/geo_hazards/active_faults').query(query).expect(200);

      expect(res.body).toMatchObject({ status: 'error', code: 40000 });
    });

    it('should return code 20400 before the dataset is synced', async () => {
      await clearAllDataInDB(dataSource);
      app.get(GeoHazardService).invalidateCache(GeoHazardDatasetCode.ACTIVE_FAULT);

      const res = await request(app.getHttpServer()).get('/v1/geo_hazards/active_faults').query({ lat: 25.01, lng: 121.55 }).expect(200);

      expect(res.body).toMatchObject({ code: 20400, error: { message: 'geo hazard data is not available yet' } });
      expect(res.body).not.toHaveProperty('data');
    });
  });

  describe('GET /v1/geo_hazards/active_fault_traces', () => {
    it('should return every fault trace for drawing on a map', async () => {
      await createGeoHazardDataset(dataSource, { code: GeoHazardDatasetCode.ACTIVE_FAULT, featureCount: 2 });
      await createActiveFault(dataSource, {
        name: '車籠埔斷層',
        lineStrings: [
          [
            [120.7, 24.0],
            [120.7, 24.2],
          ],
        ],
      });
      await createActiveFault(dataSource, { name: '山腳斷層', category: ActiveFaultCategory.SECOND, certainty: ActiveFaultCertainty.INFERRED });

      const res = await request(app.getHttpServer()).get('/v1/geo_hazards/active_fault_traces').expect(200);

      expect(res.body).toMatchObject({ status: 'ok', code: 20000, data: { dataset: { code: 'active_fault', featureCount: 2, isAvailable: true } } });
      expect(res.body.data.list).toEqual([
        {
          name: '山腳斷層',
          category: 'second',
          categoryLabel: '第二類',
          certainty: 'inferred',
          certaintyLabel: '推測或隱伏',
          lines: [
            [
              [121.5, 25.0],
              [121.6, 25.0],
            ],
          ],
        },
        {
          name: '車籠埔斷層',
          category: 'first',
          categoryLabel: '第一類',
          certainty: 'observed',
          certaintyLabel: '觀察',
          lines: [
            [
              [120.7, 24.0],
              [120.7, 24.2],
            ],
          ],
        },
      ]);
    });

    it('should return code 20400 before the dataset is synced', async () => {
      const res = await request(app.getHttpServer()).get('/v1/geo_hazards/active_fault_traces').expect(200);

      expect(res.body).toMatchObject({ code: 20400, error: { message: 'geo hazard data is not available yet' } });
      expect(res.body).not.toHaveProperty('data');
    });
  });

  describe('GET /v1/geo_hazards/datasets', () => {
    it('should offer the official liquefaction map tiles once the data is synced', async () => {
      await syncService.syncAll();

      const res = await request(app.getHttpServer()).get('/v1/geo_hazards/datasets').expect(200);

      const [liquefaction, activeFault] = res.body.data.list;
      expect(liquefaction.tileUrlTemplate).toBe(`${MAP_SERVER_URL}/tile/{z}/{y}/{x}`);
      expect(activeFault).not.toHaveProperty('tileUrlTemplate');
    });

    it('should list both datasets even before the first sync', async () => {
      const res = await request(app.getHttpServer()).get('/v1/geo_hazards/datasets').expect(200);

      expect(res.body).toMatchObject({
        status: 'ok',
        code: 20000,
        data: {
          list: [
            { code: 'liquefaction', featureCount: 0, checkIntervalDays: 30, isAvailable: false, isLastSyncFailed: false },
            { code: 'active_fault', featureCount: 0, checkIntervalDays: 365, isAvailable: false, isLastSyncFailed: false },
          ],
        },
      });
      expect(res.body.data.list[0]).not.toHaveProperty('nextCheckAt');
    });
  });

  describe('sync from the official sources', () => {
    it('should import both datasets and serve them', async () => {
      const results = await syncService.syncAll();

      expect(results).toEqual([
        { code: GeoHazardDatasetCode.LIQUEFACTION, outcome: GeoHazardSyncOutcome.UPDATED, featureCount: 2 },
        { code: GeoHazardDatasetCode.ACTIVE_FAULT, outcome: GeoHazardSyncOutcome.UPDATED, featureCount: 2 },
      ]);
      const liquefaction = await request(app.getHttpServer()).get('/v1/geo_hazards/liquefaction').query({ lat: 25.05, lng: 121.55 }).expect(200);
      expect(liquefaction.body.data).toMatchObject({ level: 'high', surveyYear: '2026', dataset: { version: 'Soil_cgs_2027/Soil_20270101', featureCount: 2 } });
      // 官方的未調查區（NOT）不落地，查詢結果是未調查區
      const unsurveyed = await request(app.getHttpServer()).get('/v1/geo_hazards/liquefaction').query({ lat: 24.05, lng: 121.05 }).expect(200);
      expect(unsurveyed.body.data.level).toBe('unsurveyed');
      const faults = await request(app.getHttpServer()).get('/v1/geo_hazards/active_faults').query({ lat: 25.05, lng: 121.55 }).expect(200);
      expect(faults.body.data.nearest).toMatchObject({ name: '山腳斷層', categoryLabel: '第二類', certaintyLabel: '推測或隱伏' });
    });

    it('should only record the check when nothing changed upstream', async () => {
      await syncService.syncAll();
      const before = await request(app.getHttpServer()).get('/v1/geo_hazards/datasets').expect(200);

      const results = await syncService.syncAll();

      expect(results.map((result) => result.outcome)).toEqual([GeoHazardSyncOutcome.UNCHANGED, GeoHazardSyncOutcome.UNCHANGED]);
      // 活動斷層帶著上次的 ETag 詢問，官方回 304
      expect(mockGeoHazardHttpService.getJson).toHaveBeenCalledWith(expect.stringContaining('www.geologycloud.tw'), FAULT_ETAG);
      const after = await request(app.getHttpServer()).get('/v1/geo_hazards/datasets').expect(200);
      expect(after.body.data.list.map((dataset: { dataChangedAt: string }) => dataset.dataChangedAt)).toEqual(
        before.body.data.list.map((dataset: { dataChangedAt: string }) => dataset.dataChangedAt),
      );
    });

    it('should serve the new version right after the official data changes', async () => {
      await syncService.syncAll();
      await request(app.getHttpServer()).get('/v1/geo_hazards/liquefaction').query({ lat: 25.05, lng: 121.55 }).expect(200);
      upstream.zones = [zoneFeature('MED', '2027', 121.5, 25.0), zoneFeature('LOW', '2021', 120.2, 23.0), zoneFeature('HIGH', '2027', 120.6, 24.1)];
      upstream.faults = [
        ...upstream.faults,
        faultFeature('新城斷層', '第一類', '觀察', [
          [121.0, 24.8],
          [121.05, 24.85],
        ]),
      ];
      upstream.faultEtag = 'W/"fault-v2"';

      const results = await syncService.syncAll();

      expect(results).toEqual([
        { code: GeoHazardDatasetCode.LIQUEFACTION, outcome: GeoHazardSyncOutcome.UPDATED, featureCount: 3 },
        { code: GeoHazardDatasetCode.ACTIVE_FAULT, outcome: GeoHazardSyncOutcome.UPDATED, featureCount: 3 },
      ]);
      const liquefaction = await request(app.getHttpServer()).get('/v1/geo_hazards/liquefaction').query({ lat: 25.05, lng: 121.55 }).expect(200);
      expect(liquefaction.body.data).toMatchObject({ level: 'medium', surveyYear: '2027', dataset: { featureCount: 3 } });
      const faults = await request(app.getHttpServer()).get('/v1/geo_hazards/active_faults').query({ lat: 24.8, lng: 121.0, radiusKm: 1 }).expect(200);
      expect(faults.body.data.nearest).toMatchObject({ name: '新城斷層', distanceMeters: 0 });
    });

    it('should keep serving the last good data when the official service breaks', async () => {
      await syncService.syncAll();
      upstream.isArcGisDown = true;
      upstream.faults = [];
      upstream.faultEtag = 'W/"fault-broken"';

      const results = await syncService.syncAll();

      expect(results).toEqual([
        { code: GeoHazardDatasetCode.LIQUEFACTION, outcome: GeoHazardSyncOutcome.FAILED, message: 'ArcGIS error: Service not started' },
        { code: GeoHazardDatasetCode.ACTIVE_FAULT, outcome: GeoHazardSyncOutcome.FAILED, message: 'upstream returned no features' },
      ]);
      const liquefaction = await request(app.getHttpServer()).get('/v1/geo_hazards/liquefaction').query({ lat: 25.05, lng: 121.55 }).expect(200);
      expect(liquefaction.body.data).toMatchObject({ level: 'high', dataset: { isAvailable: true, isLastSyncFailed: true } });
      const faults = await request(app.getHttpServer()).get('/v1/geo_hazards/active_faults').query({ lat: 25.05, lng: 121.55 }).expect(200);
      expect(faults.body.data.nearest.name).toBe('山腳斷層');
      const datasets = await request(app.getHttpServer()).get('/v1/geo_hazards/datasets').expect(200);
      expect(JSON.stringify(datasets.body)).not.toContain('Service not started');
    });
  });
});
