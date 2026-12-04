import { LineVO, PolygonVO, PositionVO } from '../../database/repositories/interfaces/geo-hazard.interface';
import { COORDINATE_DECIMALS, TAIWAN_BOUNDS } from '../geo-hazard.constants';
import { isInsideBoundingBox } from '../geometry.util';

/** 上游回應的內容不符預期（格式、分級、座標範圍）；同步會中止並保留現有圖資 */
export class GeoHazardSourceError extends Error {}

export interface SourceSnapshot<T> {
  items: T[];
  sourceUrl: string;
  version?: string;
  etag?: string;
}

const COORDINATE_SCALE = 10 ** COORDINATE_DECIMALS;
const FEATURE_COLLECTION_TYPE = 'FeatureCollection';

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function roundCoordinate(value: number): number {
  return Math.round(value * COORDINATE_SCALE) / COORDINATE_SCALE;
}

/** 上游資料一律視為不可信：座標必須是落在臺灣範圍內的有限數字（也能擋下座標系統錯誤的回應） */
function parsePosition(value: unknown): PositionVO {
  if (!Array.isArray(value)) throw new GeoHazardSourceError('invalid position');
  const [lng, lat] = value as unknown[];
  if (typeof lng !== 'number' || typeof lat !== 'number' || !Number.isFinite(lng) || !Number.isFinite(lat)) throw new GeoHazardSourceError('invalid position');
  const position: PositionVO = [roundCoordinate(lng), roundCoordinate(lat)];
  if (!isInsideBoundingBox(position, TAIWAN_BOUNDS)) throw new GeoHazardSourceError(`position outside Taiwan: ${position.join(',')}`);
  return position;
}

export function parseLine(value: unknown): LineVO {
  if (!Array.isArray(value) || value.length === 0) throw new GeoHazardSourceError('invalid line coordinates');
  return value.map(parsePosition);
}

export function parsePolygon(value: unknown): PolygonVO {
  if (!Array.isArray(value) || value.length === 0) throw new GeoHazardSourceError('invalid polygon coordinates');
  return value.map(parseLine);
}

/** 取出 GeoJSON FeatureCollection 的圖徵 */
export function parseFeatures(body: unknown): Record<string, unknown>[] {
  if (!isRecord(body) || body.type !== FEATURE_COLLECTION_TYPE || !Array.isArray(body.features)) {
    throw new GeoHazardSourceError('response is not a GeoJSON feature collection');
  }
  return body.features.map((feature: unknown) => {
    if (!isRecord(feature)) throw new GeoHazardSourceError('invalid GeoJSON feature');
    return feature;
  });
}
