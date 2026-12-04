import { LiquefactionLevel } from '../../database/repositories/interfaces/geo-hazard.interface';
import { createMockGeoHazardHttpService, MockGeoHazardHttpService } from '../test/mock';
import { GeoHazardSourceError } from './geojson.util';
import { GeoHazardHttpService } from './geo-hazard-http.service';
import { extractMapServerUrl, LIQUEFACTION_CAPABILITIES_URL, LiquefactionSource } from './liquefaction.source';

const MAP_SERVER_URL = 'https://gis.liquid.net.tw/arcgis/rest/services/P04032/Soil_cgs_2026/MapServer';
const CAPABILITIES_MAX_BYTES = 2 * 1024 * 1024;
const HOSTILE_DOCUMENT_BYTES = 1024 * 1024;
const LINEAR_TIME_BUDGET_MS = 500;
const SOURCE_URL_MAX_LENGTH = 500;
const MAX_POLYGON_LAYERS = 10;
const MAX_OBJECT_IDS_PER_LAYER = 10_000;
const FETCH_TIME_LIMIT_MS = 10 * 60_000;

/** 與官方 WMTS 文件相同的結構：ServiceMetadataURL 指向另一台主機的舊服務，不能拿來用 */
const CAPABILITIES_XML = `<?xml version="1.0" encoding="UTF-8"?>
<Capabilities>
  <ows:Get xlink:href="${MAP_SERVER_URL}/WMTS/1.0.0/WMTSCapabilities.xml" />
  <Contents><Layer>
    <ResourceURL format="image/png" resourceType="tile" template="${MAP_SERVER_URL}/WMTS/tile/1.0.0/P04032_Soil_cgs_2026/{Style}/{TileMatrixSet}/{TileMatrix}/{TileRow}/{TileCol}.png" />
  </Layer></Contents>
  <ServiceMetadataURL xlink:href="https://pace.nco.gov.taipei/arcgis/rest/services/04032/Soil_cgs/MapServer/WMTS/1.0.0/WMTSCapabilities.xml" />
</Capabilities>`;

const SERVICE_INFO = {
  layers: [
    { id: 0, name: 'Soil_20260921', type: 'Feature Layer', geometryType: 'esriGeometryPolygon' },
    { id: 1, name: 'Boreholes', type: 'Feature Layer', geometryType: 'esriGeometryPoint' },
  ],
};

const SQUARE = [
  [121.5, 25.0],
  [121.6, 25.0],
  [121.6, 25.1],
  [121.5, 25.1],
  [121.5, 25.0],
];

function feature(type: unknown, year: unknown, geometry: unknown): Record<string, unknown> {
  return { type: 'Feature', properties: { TYPE: type, Yr: year }, geometry };
}

describe('LiquefactionSource', () => {
  let http: MockGeoHazardHttpService;
  let source: LiquefactionSource;

  /** 依網址回應：服務資訊、物件 ID 清單、分批的圖徵 */
  function respondWith(objectIds: number[], featuresByChunk: Record<string, unknown[]>, serviceInfo: unknown = SERVICE_INFO): void {
    http.getJson.mockImplementation(async (url: string) => {
      const { pathname, searchParams } = new URL(url);
      if (pathname.endsWith('/MapServer')) return { isNotModified: false, body: serviceInfo };
      if (searchParams.get('returnIdsOnly') === 'true') return { isNotModified: false, body: { objectIdFieldName: 'OBJECTID', objectIds } };
      return { isNotModified: false, body: { type: 'FeatureCollection', features: featuresByChunk[searchParams.get('objectIds') ?? ''] ?? [] } };
    });
  }

  beforeEach(() => {
    http = createMockGeoHazardHttpService();
    http.getText.mockResolvedValue(CAPABILITIES_XML);
    source = new LiquefactionSource(http as unknown as GeoHazardHttpService);
  });

  describe('extractMapServerUrl', () => {
    it('should take the map service from the tile resource url', () => {
      expect(extractMapServerUrl(CAPABILITIES_XML)).toBe(MAP_SERVER_URL);
    });

    it('should throw when the document has no tile resource url', () => {
      expect(() => extractMapServerUrl('<Capabilities />')).toThrow(GeoHazardSourceError);
    });

    it('should skip a ResourceURL without a template and ignore templates on other elements', () => {
      const xml = `<Other template="https://evil.example/x/MapServer/tile" /><ResourceURL format="image/png" />
        <ResourceURL template="${MAP_SERVER_URL}/tile/{TileRow}" />`;

      expect(extractMapServerUrl(xml)).toBe(MAP_SERVER_URL);
    });

    it.each([
      ['unclosed tags', '<ResourceURL template="https://a/MapServer'],
      ['closed tags with an unterminated template', '<ResourceURL template="https://a/MapServer>'],
    ])('should reject a hostile document with %s in linear time', (_name, fragment) => {
      const hostileXml = fragment.repeat(Math.ceil(HOSTILE_DOCUMENT_BYTES / fragment.length));
      const startedAt = performance.now();

      expect(() => extractMapServerUrl(hostileXml)).toThrow(GeoHazardSourceError);
      expect(performance.now() - startedAt).toBeLessThan(LINEAR_TIME_BUDGET_MS);
    });

    it('should accept a map service url that fills the source_url column and reject a longer one', () => {
      const prefix = 'https://gis.liquid.net.tw/';
      const suffix = '/MapServer';
      const longestUrl = `${prefix}${'a'.repeat(SOURCE_URL_MAX_LENGTH - prefix.length - suffix.length)}${suffix}`;
      const tooLongUrl = `${prefix}a${longestUrl.slice(prefix.length)}`;

      expect(extractMapServerUrl(`<ResourceURL template="${longestUrl}/tile" />`)).toBe(longestUrl);
      expect(() => extractMapServerUrl(`<ResourceURL template="${tooLongUrl}/tile" />`)).toThrow(GeoHazardSourceError);
    });
  });

  describe('fetchZones', () => {
    it('should resolve the service from the official capabilities document and normalize every zone', async () => {
      respondWith([2, 1, 3], {
        '1,2,3': [
          feature('HIGH', '2026', { type: 'Polygon', coordinates: [SQUARE] }),
          feature('MED', null, { type: 'MultiPolygon', coordinates: [[SQUARE], [SQUARE]] }),
          feature('LOW', 2021, { type: 'Polygon', coordinates: [SQUARE.map(([lng, lat]) => [lng + 0.00000049, lat])] }),
        ],
      });

      const snapshot = await source.fetchZones();

      expect(http.getText).toHaveBeenCalledWith(LIQUEFACTION_CAPABILITIES_URL, CAPABILITIES_MAX_BYTES);
      expect(snapshot).toEqual({
        sourceUrl: MAP_SERVER_URL,
        version: 'Soil_cgs_2026/Soil_20260921',
        items: [
          { level: LiquefactionLevel.HIGH, surveyYear: '2026', polygons: [[SQUARE]] },
          { level: LiquefactionLevel.MEDIUM, surveyYear: undefined, polygons: [[SQUARE], [SQUARE]] },
          { level: LiquefactionLevel.LOW, surveyYear: '2021', polygons: [[SQUARE]] },
        ],
      });
    });

    it('should only query polygon layers, in WGS84 with 6 decimals', async () => {
      respondWith([7], { '7': [feature('LOW', '2021', { type: 'Polygon', coordinates: [SQUARE] })] });

      await source.fetchZones();

      const urls = http.getJson.mock.calls.map(([url]) => new URL(url));
      expect(urls.map((url) => url.pathname)).toEqual([
        '/arcgis/rest/services/P04032/Soil_cgs_2026/MapServer',
        '/arcgis/rest/services/P04032/Soil_cgs_2026/MapServer/0/query',
        '/arcgis/rest/services/P04032/Soil_cgs_2026/MapServer/0/query',
      ]);
      expect(Object.fromEntries(urls[2].searchParams)).toEqual({
        objectIds: '7',
        outFields: 'TYPE,Yr',
        outSR: '4326',
        geometryPrecision: '6',
        f: 'geojson',
      });
    });

    it('should drop unsurveyed areas', async () => {
      respondWith([1, 2], {
        '1,2': [feature('NOT', null, { type: 'Polygon', coordinates: [SQUARE] }), feature('HIGH', '2026', { type: 'Polygon', coordinates: [SQUARE] })],
      });

      const snapshot = await source.fetchZones();

      expect(snapshot.items).toEqual([{ level: LiquefactionLevel.HIGH, surveyYear: '2026', polygons: [[SQUARE]] }]);
    });

    it('should fetch object ids in batches', async () => {
      const objectIds = Array.from({ length: 101 }, (_value, index) => index + 1);
      const firstBatch = objectIds.slice(0, 100);
      respondWith(objectIds, {
        [firstBatch.join(',')]: firstBatch.map(() => feature('LOW', '2021', { type: 'Polygon', coordinates: [SQUARE] })),
        '101': [feature('HIGH', '2026', { type: 'Polygon', coordinates: [SQUARE] })],
      });

      const snapshot = await source.fetchZones();

      expect(snapshot.items).toHaveLength(101);
      expect(snapshot.items[100].level).toBe(LiquefactionLevel.HIGH);
    });

    it('should fail when a batch returns fewer features than requested', async () => {
      respondWith([1, 2], { '1,2': [feature('HIGH', '2026', { type: 'Polygon', coordinates: [SQUARE] })] });

      await expect(source.fetchZones()).rejects.toThrow('expected 2 features but received 1');
    });

    it('should fail on a level it does not know instead of silently dropping it', async () => {
      respondWith([1], { '1': [feature('EXTREME', '2027', { type: 'Polygon', coordinates: [SQUARE] })] });

      await expect(source.fetchZones()).rejects.toThrow('unknown liquefaction level: EXTREME');
    });

    it('should fail when the coordinates are not in Taiwan (wrong spatial reference)', async () => {
      respondWith([1], { '1': [feature('HIGH', '2026', { type: 'Polygon', coordinates: [[[13361771.17, 2498995.33]]] })] });

      await expect(source.fetchZones()).rejects.toThrow('position outside Taiwan');
    });

    it.each([
      ['a surveyed zone without geometry', feature('HIGH', '2026', null)],
      ['a geometry type other than polygon', feature('HIGH', '2026', { type: 'Point', coordinates: [121.5, 25.0] })],
      ['a ring that is not an array of positions', feature('HIGH', '2026', { type: 'Polygon', coordinates: [[121.5, 25.0]] })],
      ['a feature without properties', { type: 'Feature', geometry: { type: 'Polygon', coordinates: [SQUARE] } }],
    ])('should fail on %s', async (_name, invalidFeature) => {
      respondWith([1], { '1': [invalidFeature] });

      await expect(source.fetchZones()).rejects.toBeInstanceOf(GeoHazardSourceError);
    });

    it('should surface an ArcGIS error payload returned with HTTP 200', async () => {
      respondWith([1], {}, { error: { code: 500, message: 'Service not started' } });

      await expect(source.fetchZones()).rejects.toThrow('ArcGIS error: Service not started');
    });

    it('should fail when the service has no polygon layer', async () => {
      respondWith([1], {}, { layers: [{ id: 1, name: 'Boreholes', type: 'Feature Layer', geometryType: 'esriGeometryPoint' }] });

      await expect(source.fetchZones()).rejects.toThrow('no polygon layer');
    });

    it('should fail when the object id list is malformed', async () => {
      http.getJson.mockImplementation(async (url: string) =>
        new URL(url).pathname.endsWith('/MapServer') ? { isNotModified: false, body: SERVICE_INFO } : { isNotModified: false, body: { objectIds: ['a'] } },
      );

      await expect(source.fetchZones()).rejects.toThrow('invalid object id list');
    });

    describe('upstream limits', () => {
      function polygonLayers(count: number): unknown {
        return { layers: Array.from({ length: count }, (_value, id) => ({ id, name: `Soil_${id}`, geometryType: 'esriGeometryPolygon' })) };
      }

      function countQueries(): number {
        return http.getJson.mock.calls.filter(([url]) => new URL(url).pathname.endsWith('/query')).length;
      }

      afterEach(() => {
        jest.restoreAllMocks();
      });

      it('should accept as many polygon layers as the limit', async () => {
        respondWith([], {}, polygonLayers(MAX_POLYGON_LAYERS));

        await expect(source.fetchZones()).resolves.toMatchObject({ items: [] });
      });

      it('should fail without querying when the service has too many polygon layers', async () => {
        respondWith([1], {}, polygonLayers(MAX_POLYGON_LAYERS + 1));

        await expect(source.fetchZones()).rejects.toThrow(GeoHazardSourceError);
        expect(countQueries()).toBe(0);
      });

      it('should fail without downloading features when a layer has too many object ids', async () => {
        respondWith(
          Array.from({ length: MAX_OBJECT_IDS_PER_LAYER + 1 }, (_value, index) => index + 1),
          {},
        );

        await expect(source.fetchZones()).rejects.toThrow(GeoHazardSourceError);
        expect(countQueries()).toBe(1);
      });

      it('should stop before the next request once the whole fetch runs past its time limit', async () => {
        const startedAt = Date.now();
        const clock = jest.spyOn(Date, 'now').mockReturnValue(startedAt);
        http.getJson.mockImplementation(async (url: string) => {
          if (new URL(url).pathname.endsWith('/MapServer')) return { isNotModified: false, body: SERVICE_INFO };
          // 物件 ID 清單回來時，整次同步已經跑超過時限
          clock.mockReturnValue(startedAt + FETCH_TIME_LIMIT_MS + 1);
          return { isNotModified: false, body: { objectIds: [1] } };
        });

        await expect(source.fetchZones()).rejects.toThrow(GeoHazardSourceError);
        expect(countQueries()).toBe(1);
      });
    });
  });
});
