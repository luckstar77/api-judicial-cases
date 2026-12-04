/** 官方圖資代碼（geo_hazard_dataset.code） */
export enum GeoHazardDatasetCode {
  LIQUEFACTION = 'liquefaction',
  ACTIVE_FAULT = 'active_fault',
}

/** 土壤液化潛勢分級；未調查區不落地，查不到多邊形即視為未調查 */
export enum LiquefactionLevel {
  HIGH = 'high',
  MEDIUM = 'medium',
  LOW = 'low',
}

/** 第一類：全新世（距今 1 萬年內）曾活動；第二類：更新世晚期（距今約 10 萬年內）曾活動 */
export enum ActiveFaultCategory {
  FIRST = 'first',
  SECOND = 'second',
}

/** 斷層跡的確定程度：野外可觀察，或由資料推測／被覆蓋（隱伏） */
export enum ActiveFaultCertainty {
  OBSERVED = 'observed',
  INFERRED = 'inferred',
}

/** [經度, 緯度]（WGS84），與 GeoJSON 相同順序 */
export type PositionVO = [number, number];

/** 一個多邊形：第一圈是外環，其餘是洞 */
export type PolygonVO = PositionVO[][];

export type LineVO = PositionVO[];

export interface LiquefactionZoneVO {
  level: LiquefactionLevel;
  /** 圖資年份（官方 Yr 欄位），例：2026 */
  surveyYear?: string;
  polygons: PolygonVO[];
}

export interface ActiveFaultVO {
  name: string;
  category: ActiveFaultCategory;
  certainty: ActiveFaultCertainty;
  lines: LineVO[];
}

export interface GeoHazardDatasetVO {
  code: GeoHazardDatasetCode;
  /** 上游的版本標記（例：圖層名稱 Soil_20260921） */
  version?: string;
  /** 正規化後內容的 SHA-256，用來判斷圖資是否真的有變 */
  contentHash?: string;
  etag?: string;
  sourceUrl?: string;
  featureCount: number;
  /** 最近一次成功向上游確認的時間 */
  checkedAt?: Date;
  /** 最近一次圖資內容變動並寫入的時間 */
  dataChangedAt?: Date;
  /** 最近一次嘗試同步的時間（不論成功失敗） */
  attemptedAt?: Date;
  /** 最近一次嘗試失敗的原因；成功後清空 */
  failureMessage?: string;
}

/** 一份圖資與它的版本資訊 */
export interface GeoHazardFeatureSetVO<T> {
  dataset: GeoHazardDatasetVO;
  features: T[];
}

/** 寫入新圖資時一併更新的資料集狀態 */
export interface GeoHazardSnapshotVO {
  contentHash: string;
  sourceUrl: string;
  syncedAt: Date;
  version?: string;
  etag?: string;
}

/** 上游內容沒變時只更新確認時間；有帶的欄位才覆寫 */
export interface GeoHazardCheckVO {
  checkedAt: Date;
  version?: string;
  etag?: string;
  sourceUrl?: string;
}

export interface GeoHazardFailureVO {
  attemptedAt: Date;
  failureMessage: string;
}
