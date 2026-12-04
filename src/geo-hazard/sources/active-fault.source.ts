import { Injectable } from '@nestjs/common';
import { ActiveFaultCategory, ActiveFaultCertainty, ActiveFaultVO, LineVO } from '../../database/repositories/interfaces/geo-hazard.interface';
import { GeoHazardHttpService } from './geo-hazard-http.service';
import { GeoHazardSourceError, isRecord, parseFeatures, parseLine, SourceSnapshot } from './geojson.util';

/** 地質雲加值應用平臺的活動斷層分布圖（GeoJSON，支援 ETag） */
export const ACTIVE_FAULT_URL = 'https://www.geologycloud.tw/api/v1/zh-tw/ActiveFault?all=true';

const CATEGORY_BY_TYPE = new Map<string, ActiveFaultCategory>([
  ['第一類', ActiveFaultCategory.FIRST],
  ['第二類', ActiveFaultCategory.SECOND],
]);
const CERTAINTY_BY_OBSERVE = new Map<string, ActiveFaultCertainty>([
  ['觀察', ActiveFaultCertainty.OBSERVED],
  ['推測或隱伏', ActiveFaultCertainty.INFERRED],
]);
const WHITESPACE_PATTERN = /\s+/g;
/** active_fault.name 是 varchar(100)；不依賴資料庫的 strict 模式擋下超長值（非 strict 時會被默默截斷） */
const NAME_MAX_LENGTH = 100;

/** 去掉官方名稱中夾雜的空白（例：「大茅埔- 雙冬斷層」） */
function normalizeText(value: unknown): string {
  return typeof value === 'string' ? value.replace(WHITESPACE_PATTERN, '') : '';
}

function parseLines(geometry: unknown): LineVO[] {
  if (!isRecord(geometry)) throw new GeoHazardSourceError('active fault without geometry');
  if (geometry.type === 'LineString') return [parseLine(geometry.coordinates)];
  if (geometry.type === 'MultiLineString' && Array.isArray(geometry.coordinates)) return geometry.coordinates.map(parseLine);
  throw new GeoHazardSourceError(`unsupported geometry for an active fault: ${String(geometry.type)}`);
}

/** 不認得的分類直接失敗，避免官方調整屬性值時被默默歸錯類 */
function parseFault(feature: Record<string, unknown>): ActiveFaultVO {
  if (!isRecord(feature.properties)) throw new GeoHazardSourceError('active fault feature without properties');
  const name = normalizeText(feature.properties.Name);
  if (name.length === 0) throw new GeoHazardSourceError('active fault without a name');
  if (name.length > NAME_MAX_LENGTH) throw new GeoHazardSourceError(`active fault name is longer than ${NAME_MAX_LENGTH} characters`);
  const type = normalizeText(feature.properties.Type);
  const category = CATEGORY_BY_TYPE.get(type);
  if (!category) throw new GeoHazardSourceError(`unknown active fault category: ${type}`);
  const observe = normalizeText(feature.properties.observe);
  const certainty = CERTAINTY_BY_OBSERVE.get(observe);
  if (!certainty) throw new GeoHazardSourceError(`unknown active fault certainty: ${observe}`);
  return { name, category, certainty, lines: parseLines(feature.geometry) };
}

@Injectable()
export class ActiveFaultSource {
  constructor(private readonly http: GeoHazardHttpService) {}

  /** 帶上次的 ETag；上游內容沒變時回傳 undefined */
  async fetchFaults(etag?: string): Promise<SourceSnapshot<ActiveFaultVO> | undefined> {
    const response = await this.http.getJson(ACTIVE_FAULT_URL, etag);
    if (response.isNotModified) return undefined;
    return { items: parseFeatures(response.body).map(parseFault), sourceUrl: ACTIVE_FAULT_URL, etag: response.etag };
  }
}
