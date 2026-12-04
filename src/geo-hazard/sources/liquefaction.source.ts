import { Injectable } from '@nestjs/common';
import { LiquefactionLevel, LiquefactionZoneVO, PolygonVO } from '../../database/repositories/interfaces/geo-hazard.interface';
import { COORDINATE_DECIMALS, MAP_SERVER_PATH } from '../geo-hazard.constants';
import { GeoHazardHttpService } from './geo-hazard-http.service';
import { GeoHazardSourceError, isRecord, parseFeatures, parsePolygon, SourceSnapshot } from './geojson.util';

/**
 * 官方公告的「土壤液化潛勢圖介接」網址。文件內的圖磚網址指向目前生效的 ArcGIS 圖資服務，
 * 服務名稱帶有年份（Soil_cgs_2026），官方分階段改版時可能換名，所以每次同步都從這裡重新解析。
 */
export const LIQUEFACTION_CAPABILITIES_URL = 'https://liquefaction.gsmma.gov.tw/wmts/';

/** 官方 WMTS 文件只描述單一圖層；上限遠小於一般回應，也限制了解析的工作量 */
const CAPABILITIES_MAX_BYTES = 2 * 1024 * 1024;
const RESOURCE_URL_TAG = '<ResourceURL';
const TEMPLATE_ATTRIBUTE = 'template="';
const ATTRIBUTE_QUOTE = '"';
const TAG_END = '>';
const HTTPS_PREFIX = 'https://';
const WORD_CHARACTER_PATTERN = /\w/;
const WHITESPACE_PATTERN = /\s/;
/** geo_hazard_dataset.source_url 是 varchar(500)；不依賴資料庫的 strict 模式擋下超長值 */
const MAP_SERVER_URL_MAX_LENGTH = 500;
const POLYGON_GEOMETRY_TYPE = 'esriGeometryPolygon';
const WGS84_WKID = '4326';
/** 每次查詢的圖徵數；單一圖徵最多數千個頂點，分批可讓每個回應維持在數 MB 內 */
const OBJECT_ID_BATCH_SIZE = 100;
/** 請求數與記憶體用量由上游決定，超過下列上限視為上游異常（目前 1 個多邊形圖層、489 個物件） */
const MAX_POLYGON_LAYERS = 10;
const MAX_OBJECT_IDS_PER_LAYER = 10_000;
/** 整次下載的時限；每個請求另有自己的逾時，所以最長是這段時間再加上一個請求的逾時 */
const FETCH_ZONES_TIME_LIMIT_MS = 10 * 60_000;
const SURVEY_YEAR_MAX_LENGTH = 10;
/** 官方 TYPE 欄位：NOT 是未調查區，不落地 */
const UNSURVEYED_TYPE = 'NOT';
const LEVEL_BY_TYPE = new Map<string, LiquefactionLevel>([
  ['HIGH', LiquefactionLevel.HIGH],
  ['MED', LiquefactionLevel.MEDIUM],
  ['LOW', LiquefactionLevel.LOW],
]);

interface PolygonLayer {
  id: number;
  name: string;
}

/**
 * 取出第一個 ResourceURL 標籤中圖磚網址的 MapServer 部分。
 * 不用 regex：病態文件（大量未結束的標籤）會讓回溯的時間隨大小平方成長，卡住整個行程；
 * 這裡逐一往後找標籤，每段文字只掃過一次。
 */
export function extractMapServerUrl(capabilitiesXml: string): string {
  let tagStart = capabilitiesXml.indexOf(RESOURCE_URL_TAG);
  while (tagStart !== -1) {
    const attributesStart = tagStart + RESOURCE_URL_TAG.length;
    const tagEnd = capabilitiesXml.indexOf(TAG_END, attributesStart);
    // 之後的標籤也都沒有結尾，不可能再找到
    if (tagEnd === -1) break;
    const isWholeTagName = !WORD_CHARACTER_PATTERN.test(capabilitiesXml.charAt(attributesStart));
    const mapServerUrl = isWholeTagName ? parseMapServerUrl(capabilitiesXml.slice(attributesStart, tagEnd)) : undefined;
    if (mapServerUrl !== undefined) {
      if (mapServerUrl.length > MAP_SERVER_URL_MAX_LENGTH) throw new GeoHazardSourceError('liquefaction map service url is too long');
      return mapServerUrl;
    }
    tagStart = capabilitiesXml.indexOf(RESOURCE_URL_TAG, tagEnd);
  }
  throw new GeoHazardSourceError('liquefaction capabilities document has no tile resource url');
}

/** 從標籤屬性中的 template 取出 https 網址到 /MapServer 為止；不符合時回傳 undefined */
function parseMapServerUrl(attributes: string): string | undefined {
  let attributeStart = attributes.indexOf(TEMPLATE_ATTRIBUTE);
  while (attributeStart !== -1 && !WHITESPACE_PATTERN.test(attributes.charAt(attributeStart - 1))) {
    attributeStart = attributes.indexOf(TEMPLATE_ATTRIBUTE, attributeStart + 1);
  }
  if (attributeStart === -1) return undefined;

  const valueStart = attributeStart + TEMPLATE_ATTRIBUTE.length;
  const valueEnd = attributes.indexOf(ATTRIBUTE_QUOTE, valueStart);
  if (valueEnd === -1) return undefined;
  const template = attributes.slice(valueStart, valueEnd);
  if (!template.startsWith(HTTPS_PREFIX)) return undefined;
  // 主機名稱至少一個字元，所以從 https:// 之後再一個字元開始找
  const mapServerEnd = template.indexOf(`${MAP_SERVER_PATH}/`, HTTPS_PREFIX.length + 1);
  return mapServerEnd === -1 ? undefined : template.slice(0, mapServerEnd + MAP_SERVER_PATH.length);
}

function parsePolygonLayers(serviceInfo: unknown): PolygonLayer[] {
  if (!isRecord(serviceInfo) || !Array.isArray(serviceInfo.layers)) throw new GeoHazardSourceError('invalid liquefaction map service description');
  const layers: PolygonLayer[] = [];
  for (const layer of serviceInfo.layers as unknown[]) {
    if (!isRecord(layer) || layer.geometryType !== POLYGON_GEOMETRY_TYPE) continue;
    if (typeof layer.id !== 'number' || typeof layer.name !== 'string') throw new GeoHazardSourceError('invalid liquefaction layer description');
    layers.push({ id: layer.id, name: layer.name });
  }
  return layers;
}

function parseObjectIds(body: unknown): number[] {
  if (!isRecord(body)) throw new GeoHazardSourceError('invalid object id list');
  const objectIds: unknown = body.objectIds ?? [];
  if (!Array.isArray(objectIds) || !objectIds.every((id: unknown): id is number => Number.isInteger(id))) {
    throw new GeoHazardSourceError('invalid object id list');
  }
  if (objectIds.length > MAX_OBJECT_IDS_PER_LAYER) throw new GeoHazardSourceError(`liquefaction layer has more than ${MAX_OBJECT_IDS_PER_LAYER} objects`);
  return [...objectIds].sort((left, right) => left - right);
}

function parseSurveyYear(value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;
  const year = String(value).trim().slice(0, SURVEY_YEAR_MAX_LENGTH);
  return year.length > 0 ? year : undefined;
}

function parsePolygons(geometry: unknown): PolygonVO[] {
  if (!isRecord(geometry)) throw new GeoHazardSourceError('liquefaction zone without geometry');
  if (geometry.type === 'Polygon') return [parsePolygon(geometry.coordinates)];
  if (geometry.type === 'MultiPolygon' && Array.isArray(geometry.coordinates)) return geometry.coordinates.map(parsePolygon);
  throw new GeoHazardSourceError(`unsupported geometry for a liquefaction zone: ${String(geometry.type)}`);
}

/** 未調查區回傳 undefined；不認得的分級直接失敗，避免官方新增分級時被默默丟掉 */
function parseZone(feature: Record<string, unknown>): LiquefactionZoneVO | undefined {
  if (!isRecord(feature.properties)) throw new GeoHazardSourceError('liquefaction feature without properties');
  const type = String(feature.properties.TYPE ?? '')
    .trim()
    .toUpperCase();
  if (type === UNSURVEYED_TYPE) return undefined;
  const level = LEVEL_BY_TYPE.get(type);
  if (!level) throw new GeoHazardSourceError(`unknown liquefaction level: ${type}`);
  return { level, surveyYear: parseSurveyYear(feature.properties.Yr), polygons: parsePolygons(feature.geometry) };
}

/** 經濟部地質調查及礦業管理中心「土壤液化潛勢查詢系統」背後的 ArcGIS 圖資服務 */
@Injectable()
export class LiquefactionSource {
  constructor(private readonly http: GeoHazardHttpService) {}

  async fetchZones(): Promise<SourceSnapshot<LiquefactionZoneVO>> {
    const deadline = Date.now() + FETCH_ZONES_TIME_LIMIT_MS;
    const mapServerUrl = extractMapServerUrl(await this.http.getText(LIQUEFACTION_CAPABILITIES_URL, CAPABILITIES_MAX_BYTES));
    const layers = parsePolygonLayers(await this.getJson(`${mapServerUrl}?f=json`, deadline));
    if (layers.length === 0) throw new GeoHazardSourceError('liquefaction map service has no polygon layer');
    if (layers.length > MAX_POLYGON_LAYERS) throw new GeoHazardSourceError(`liquefaction map service has more than ${MAX_POLYGON_LAYERS} polygon layers`);

    const items: LiquefactionZoneVO[] = [];
    for (const layer of layers) {
      items.push(...(await this.fetchLayerZones(`${mapServerUrl}/${layer.id}/query`, deadline)));
    }
    const serviceName = mapServerUrl.split('/').at(-2) ?? '';
    return { items, sourceUrl: mapServerUrl, version: `${serviceName}/${layers.map((layer) => layer.name).join('+')}` };
  }

  /** 先取得全部物件 ID 再分批下載，並逐批核對筆數，確保拿到完整的圖層（不受服務單次筆數上限影響） */
  private async fetchLayerZones(queryUrl: string, deadline: number): Promise<LiquefactionZoneVO[]> {
    const idParams = new URLSearchParams({ where: '1=1', returnIdsOnly: 'true', f: 'json' });
    const objectIds = parseObjectIds(await this.getJson(`${queryUrl}?${idParams.toString()}`, deadline));

    const zones: LiquefactionZoneVO[] = [];
    for (let start = 0; start < objectIds.length; start += OBJECT_ID_BATCH_SIZE) {
      const batch = objectIds.slice(start, start + OBJECT_ID_BATCH_SIZE);
      const params = new URLSearchParams({
        objectIds: batch.join(','),
        outFields: 'TYPE,Yr',
        outSR: WGS84_WKID,
        geometryPrecision: String(COORDINATE_DECIMALS),
        f: 'geojson',
      });
      const features = parseFeatures(await this.getJson(`${queryUrl}?${params.toString()}`, deadline));
      if (features.length !== batch.length) throw new GeoHazardSourceError(`expected ${batch.length} features but received ${features.length}`);
      for (const feature of features) {
        const zone = parseZone(feature);
        if (zone) zones.push(zone);
      }
    }
    return zones;
  }

  /** ArcGIS 的錯誤是 HTTP 200 加上 { error } 內容；每個請求前先確認整次下載還在時限內 */
  private async getJson(url: string, deadline: number): Promise<unknown> {
    if (Date.now() > deadline) throw new GeoHazardSourceError('liquefaction fetch exceeded its time limit');
    const { body } = await this.http.getJson(url);
    if (isRecord(body) && isRecord(body.error)) throw new GeoHazardSourceError(`ArcGIS error: ${String(body.error.message ?? 'unknown')}`);
    return body;
  }
}
