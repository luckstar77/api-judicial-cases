import { ActiveFaultCategory, ActiveFaultCertainty } from '../../database/repositories/interfaces/geo-hazard.interface';
import { createMockGeoHazardHttpService, MockGeoHazardHttpService } from '../test/mock';
import { ACTIVE_FAULT_URL, ActiveFaultSource } from './active-fault.source';
import { GeoHazardSourceError } from './geojson.util';
import { GeoHazardHttpService } from './geo-hazard-http.service';

const LINE = [
  [120.97908408, 24.61745312],
  [120.97839528, 24.61654994],
];
const NAME_MAX_LENGTH = 100;
const ROUNDED_LINE = [
  [120.979084, 24.617453],
  [120.978395, 24.61655],
];

function feature(properties: unknown, geometry: unknown = { type: 'LineString', coordinates: LINE }): Record<string, unknown> {
  return { type: 'Feature', geometry, properties };
}

describe('ActiveFaultSource', () => {
  let http: MockGeoHazardHttpService;
  let source: ActiveFaultSource;

  function respondWith(features: unknown, etag?: string): void {
    http.getJson.mockResolvedValue({ isNotModified: false, body: { type: 'FeatureCollection', features }, etag });
  }

  beforeEach(() => {
    http = createMockGeoHazardHttpService();
    source = new ActiveFaultSource(http as unknown as GeoHazardHttpService);
  });

  it('should normalize names, categories, certainty and coordinates', async () => {
    respondWith(
      [
        feature({ Name: '獅潭斷層', Type: '第一類', observe: '觀察' }),
        feature({ Name: '大茅埔- 雙冬斷層', Type: '第二類', observe: '推測或隱伏' }, { type: 'MultiLineString', coordinates: [LINE, LINE] }),
      ],
      'W/"abc"',
    );

    const snapshot = await source.fetchFaults('W/"old"');

    expect(http.getJson).toHaveBeenCalledWith(ACTIVE_FAULT_URL, 'W/"old"');
    expect(snapshot).toEqual({
      sourceUrl: ACTIVE_FAULT_URL,
      etag: 'W/"abc"',
      items: [
        { name: '獅潭斷層', category: ActiveFaultCategory.FIRST, certainty: ActiveFaultCertainty.OBSERVED, lines: [ROUNDED_LINE] },
        { name: '大茅埔-雙冬斷層', category: ActiveFaultCategory.SECOND, certainty: ActiveFaultCertainty.INFERRED, lines: [ROUNDED_LINE, ROUNDED_LINE] },
      ],
    });
  });

  it('should return undefined when the upstream content has not changed', async () => {
    http.getJson.mockResolvedValue({ isNotModified: true });

    await expect(source.fetchFaults('W/"abc"')).resolves.toBeUndefined();
  });

  it.each([
    ['an unknown category', feature({ Name: '某斷層', Type: '第三類', observe: '觀察' }), 'unknown active fault category: 第三類'],
    ['an unknown certainty', feature({ Name: '某斷層', Type: '第一類', observe: '不明' }), 'unknown active fault certainty: 不明'],
    ['a missing name', feature({ Name: ' ', Type: '第一類', observe: '觀察' }), 'active fault without a name'],
    [
      'a geometry that is not a line',
      feature({ Name: '某斷層', Type: '第一類', observe: '觀察' }, { type: 'Point', coordinates: LINE[0] }),
      'unsupported geometry',
    ],
    [
      'a line outside Taiwan',
      feature({ Name: '某斷層', Type: '第一類', observe: '觀察' }, { type: 'LineString', coordinates: [[0, 0]] }),
      'position outside Taiwan',
    ],
  ])('should fail on %s', async (_name, invalidFeature, message) => {
    respondWith([invalidFeature]);

    await expect(source.fetchFaults()).rejects.toThrow(message);
  });

  it('should accept a name that fills the name column and reject a longer one instead of relying on the database to refuse it', async () => {
    const longestName = '斷'.repeat(NAME_MAX_LENGTH);
    respondWith([feature({ Name: longestName, Type: '第一類', observe: '觀察' })]);
    await expect(source.fetchFaults()).resolves.toMatchObject({ items: [{ name: longestName }] });

    respondWith([feature({ Name: `${longestName}層`, Type: '第一類', observe: '觀察' })]);
    await expect(source.fetchFaults()).rejects.toBeInstanceOf(GeoHazardSourceError);
  });

  it('should fail when the response is not a feature collection', async () => {
    http.getJson.mockResolvedValue({ isNotModified: false, body: { message: 'maintenance' } });

    await expect(source.fetchFaults()).rejects.toBeInstanceOf(GeoHazardSourceError);
  });
});
