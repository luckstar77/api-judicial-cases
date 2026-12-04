import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsNumber, IsOptional, IsPositive, Max, Min } from 'class-validator';
import {
  ActiveFaultCategory,
  ActiveFaultCertainty,
  GeoHazardDatasetCode,
  LiquefactionLevel,
} from '../../database/repositories/interfaces/geo-hazard.interface';
import { DEFAULT_FAULT_RADIUS_KM, LiquefactionLookupLevel, MAX_FAULT_RADIUS_KM, TAIWAN_BOUNDS, UNSURVEYED_LEVEL } from '../geo-hazard.constants';

const LIQUEFACTION_LOOKUP_LEVELS = [...Object.values(LiquefactionLevel), UNSURVEYED_LEVEL];

export class GeoPointQuery {
  @ApiProperty({ description: '緯度（WGS84）', minimum: TAIWAN_BOUNDS.minLat, maximum: TAIWAN_BOUNDS.maxLat, example: 25.033964 })
  @Type(() => Number)
  @IsNumber()
  @Min(TAIWAN_BOUNDS.minLat)
  @Max(TAIWAN_BOUNDS.maxLat)
  lat: number;

  @ApiProperty({ description: '經度（WGS84）', minimum: TAIWAN_BOUNDS.minLng, maximum: TAIWAN_BOUNDS.maxLng, example: 121.564468 })
  @Type(() => Number)
  @IsNumber()
  @Min(TAIWAN_BOUNDS.minLng)
  @Max(TAIWAN_BOUNDS.maxLng)
  lng: number;
}

export class ActiveFaultsQuery extends GeoPointQuery {
  @ApiPropertyOptional({ description: '列出這個半徑（公里）內的活動斷層', maximum: MAX_FAULT_RADIUS_KM, default: DEFAULT_FAULT_RADIUS_KM })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @IsPositive()
  @Max(MAX_FAULT_RADIUS_KM)
  radiusKm: number = DEFAULT_FAULT_RADIUS_KM;
}

export class GeoHazardDatasetResponse {
  @ApiProperty({ description: '圖資代碼', enum: GeoHazardDatasetCode })
  code: GeoHazardDatasetCode;

  @ApiProperty({ description: '圖資名稱', example: '土壤液化潛勢圖' })
  name: string;

  @ApiProperty({ description: '提供機關' })
  provider: string;

  @ApiProperty({ description: '授權方式' })
  license: string;

  @ApiProperty({ description: '官方查詢網站' })
  referenceUrl: string;

  @ApiProperty({ description: '引用圖資時應一併呈現的使用限制' })
  notice: string;

  @ApiPropertyOptional({ description: '官方圖資的版本標記', example: 'Soil_cgs_2026/Soil_20260921' })
  version?: string;

  @ApiProperty({ description: '目前收錄的圖徵數' })
  featureCount: number;

  @ApiPropertyOptional({ description: '最近一次成功向官方確認圖資的時間', format: 'date-time' })
  checkedAt?: Date;

  @ApiPropertyOptional({ description: '最近一次圖資內容變動的時間', format: 'date-time' })
  dataChangedAt?: Date;

  @ApiPropertyOptional({ description: '預計下次向官方確認的時間；尚未同步過時沒有這個欄位', format: 'date-time' })
  nextCheckAt?: Date;

  @ApiProperty({ description: '每隔幾天向官方確認一次' })
  checkIntervalDays: number;

  @ApiProperty({ description: '圖資是否已可查詢' })
  isAvailable: boolean;

  @ApiProperty({ description: '最近一次同步是否失敗（失敗時沿用原有圖資）' })
  isLastSyncFailed: boolean;

  @ApiPropertyOptional({
    description: '官方圖磚的網址樣板（XYZ、Web Mercator），可疊在地圖上；只有土壤液化潛勢圖在可查詢時提供。官方改版時會變，請勿寫死',
    example: 'https://gis.liquid.net.tw/arcgis/rest/services/P04032/Soil_cgs_2026/MapServer/tile/{z}/{y}/{x}',
  })
  tileUrlTemplate?: string;
}

export class GeoHazardDatasetListResponse {
  @ApiProperty({ type: [GeoHazardDatasetResponse], description: '圖資與同步狀態' })
  list: GeoHazardDatasetResponse[];
}

export class LiquefactionResponse {
  @ApiProperty({ description: '土壤液化潛勢等級；unsurveyed 為未調查區', enum: LIQUEFACTION_LOOKUP_LEVELS })
  level: LiquefactionLookupLevel;

  @ApiProperty({ description: '等級名稱', example: '中潛勢' })
  label: string;

  @ApiProperty({ description: '等級說明' })
  description: string;

  @ApiPropertyOptional({ description: '這個位置的圖資年份', example: '2026' })
  surveyYear?: string;

  @ApiProperty({ type: () => GeoHazardDatasetResponse, description: '圖資來源與更新狀態' })
  dataset: GeoHazardDatasetResponse;
}

export class ActiveFaultDistanceResponse {
  @ApiProperty({ description: '斷層名稱', example: '山腳斷層' })
  name: string;

  @ApiProperty({ description: '活動斷層分類', enum: ActiveFaultCategory })
  category: ActiveFaultCategory;

  @ApiProperty({ description: '分類名稱', example: '第二類' })
  categoryLabel: string;

  @ApiProperty({ description: '最近一段斷層跡的確定程度', enum: ActiveFaultCertainty })
  certainty: ActiveFaultCertainty;

  @ApiProperty({ description: '確定程度名稱', example: '推測或隱伏' })
  certaintyLabel: string;

  @ApiProperty({ description: '到斷層跡的最短距離（公尺）' })
  distanceMeters: number;
}

export class ActiveFaultTraceResponse {
  @ApiProperty({ description: '斷層名稱', example: '山腳斷層' })
  name: string;

  @ApiProperty({ description: '活動斷層分類', enum: ActiveFaultCategory })
  category: ActiveFaultCategory;

  @ApiProperty({ description: '分類名稱', example: '第二類' })
  categoryLabel: string;

  @ApiProperty({ description: '這幾段斷層跡的確定程度', enum: ActiveFaultCertainty })
  certainty: ActiveFaultCertainty;

  @ApiProperty({ description: '確定程度名稱', example: '推測或隱伏' })
  certaintyLabel: string;

  @ApiProperty({
    description: '斷層跡折線；每條折線是一串 [經度, 緯度]（WGS84，小數 5 位）',
    type: 'array',
    items: { type: 'array', items: { type: 'array', items: { type: 'number' } } },
    example: [
      [
        [121.45, 25.0],
        [121.45, 25.1],
      ],
    ],
  })
  lines: [number, number][][];
}

export class ActiveFaultTraceListResponse {
  @ApiProperty({ type: [ActiveFaultTraceResponse], description: '全部活動斷層跡；同一條斷層依分類與確定程度各一筆，依名稱排序' })
  list: ActiveFaultTraceResponse[];

  @ApiProperty({ type: () => GeoHazardDatasetResponse, description: '圖資來源與更新狀態' })
  dataset: GeoHazardDatasetResponse;
}

export class ActiveFaultsResponse {
  @ApiPropertyOptional({ type: () => ActiveFaultDistanceResponse, description: '最近的活動斷層（不受半徑限制）' })
  nearest?: ActiveFaultDistanceResponse;

  @ApiProperty({ description: '是否落在斷層跡兩側 faultZoneHalfWidthMeters 公尺內（估算值，非主管機關公告的地質敏感區）' })
  isWithinFaultZone: boolean;

  @ApiProperty({ description: '判定斷層帶所用的單側寬度（公尺）' })
  faultZoneHalfWidthMeters: number;

  @ApiProperty({ description: '查詢半徑（公里）' })
  radiusKm: number;

  @ApiProperty({ type: [ActiveFaultDistanceResponse], description: '半徑內的活動斷層，由近到遠' })
  nearbyFaults: ActiveFaultDistanceResponse[];

  @ApiProperty({ type: () => GeoHazardDatasetResponse, description: '圖資來源與更新狀態' })
  dataset: GeoHazardDatasetResponse;
}
