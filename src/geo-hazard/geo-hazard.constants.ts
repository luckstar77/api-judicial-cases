import { ActiveFaultCategory, ActiveFaultCertainty, GeoHazardDatasetCode, LiquefactionLevel } from '../database/repositories/interfaces/geo-hazard.interface';
import { BoundingBox } from './geometry.util';

const HOUR_MS = 3_600_000;
export const DAY_MS = 24 * HOUR_MS;
const MONTH_MS = 30 * DAY_MS;
const YEAR_MS = 365 * DAY_MS;

export const GEO_HAZARD_DATASET_CODES = Object.values(GeoHazardDatasetCode);

export interface GeoHazardDatasetDescriptor {
  name: string;
  provider: string;
  license: string;
  /** 給使用者看的官方查詢網站 */
  referenceUrl: string;
  /** 引用圖資時必須一併呈現的使用限制 */
  notice: string;
  /** 多久向官方確認一次是否有新版；必須是整天數，因為 API 以天數（checkIntervalDays）對外說明 */
  checkIntervalMs: number;
}

const PROVIDER = '經濟部地質調查及礦業管理中心';
const OPEN_DATA_LICENSE = '政府資料開放授權條款－第1版';

export const GEO_HAZARD_DATASETS: Record<GeoHazardDatasetCode, GeoHazardDatasetDescriptor> = {
  [GeoHazardDatasetCode.LIQUEFACTION]: {
    name: '土壤液化潛勢圖',
    provider: PROVIDER,
    license: OPEN_DATA_LICENSE,
    referenceUrl: 'https://liquefaction.gsmma.gov.tw',
    notice: '圖資以 100 公尺網格製作，供國土規劃與防災參考；個別基地的潛勢等級為初步評估結果，實際狀況以該基地的地質調查為準。',
    // 官方正分階段改版（115 年 9 月北部六縣市，其餘縣市 116～118 年），每月確認一次，改版後最慢一個月內跟上；
    // 想在官方公告改版時立刻更新，執行 npm run geo-hazard:sync
    checkIntervalMs: MONTH_MS,
  },
  [GeoHazardDatasetCode.ACTIVE_FAULT]: {
    name: '臺灣活動斷層分布圖',
    provider: PROVIDER,
    license: OPEN_DATA_LICENSE,
    referenceUrl: 'https://www.geologycloud.tw',
    notice: '斷層位置依比例尺二萬五千分之一的活動斷層分布圖，距離為估算值；是否位於活動斷層地質敏感區以主管機關公告為準。',
    // 官方數年才改版一次（2010、2012、2021），每年以 ETag 確認一次即可，沒變動時不會下載內容
    checkIntervalMs: YEAR_MS,
  },
};

/** 上次同步失敗時，不等完整週期，隔這段時間就重試 */
export const SYNC_RETRY_INTERVAL_MS = 6 * HOUR_MS;
/** 排程每隔這段時間檢查一次哪些圖資到期 */
export const SCHEDULER_TICK_MS = HOUR_MS;
/** 啟動後稍等再做第一次檢查，避開部署時的健康檢查 */
export const SCHEDULER_STARTUP_DELAY_MS = 30_000;
/** 新圖資筆數低於原本的這個比例時視為上游異常，不覆寫現有資料 */
export const MIN_FEATURE_RETENTION_RATIO = 0.5;
/** 查詢服務多久向資料庫確認一次圖資是否已更新 */
export const CACHE_REVALIDATE_MS = 60_000;

/** 查詢座標與上游圖資座標的合理範圍（含金門、馬祖、澎湖、東沙） */
export const TAIWAN_BOUNDS: BoundingBox = { minLng: 116, minLat: 20, maxLng: 124, maxLat: 27 };

/** 座標保留到小數 6 位（約 0.1 公尺），遠高於圖資精度 */
export const COORDINATE_DECIMALS = 6;

/** 給地圖畫線用的斷層跡保留到小數 5 位（約 1 公尺）：1:25,000 的圖資不需要更細，回應也小得多 */
export const TRACE_COORDINATE_DECIMALS = 5;

/** ArcGIS 圖資服務網址的結尾 */
export const MAP_SERVER_PATH = '/MapServer';

/** ArcGIS 圖資服務的圖磚路徑，接在 MapServer 網址之後；z / y / x 由前端的地圖元件代入 */
export const ARCGIS_TILE_PATH_TEMPLATE = '/tile/{z}/{y}/{x}';

/** 少於兩個點畫不成線 */
export const MIN_LINE_POINTS = 2;

/** 活動斷層地質敏感區通常劃定斷層兩側合計約 300 公尺，以單側 150 公尺估算是否落在斷層帶 */
export const FAULT_ZONE_HALF_WIDTH_METERS = 150;
export const DEFAULT_FAULT_RADIUS_KM = 10;
export const MAX_FAULT_RADIUS_KM = 100;
export const METERS_PER_KILOMETER = 1000;

export const UNSURVEYED_LEVEL = 'unsurveyed';
export type LiquefactionLookupLevel = LiquefactionLevel | typeof UNSURVEYED_LEVEL;

/** 同一點落在多個分級時取較高者 */
export const LIQUEFACTION_SEVERITY: Record<LiquefactionLevel, number> = {
  [LiquefactionLevel.LOW]: 1,
  [LiquefactionLevel.MEDIUM]: 2,
  [LiquefactionLevel.HIGH]: 3,
};

export interface LevelText {
  label: string;
  description: string;
}

/** 文字依官方土壤液化潛勢查詢系統的說明 */
export const LIQUEFACTION_LEVEL_TEXT: Record<LiquefactionLookupLevel, LevelText> = {
  [LiquefactionLevel.HIGH]: { label: '高潛勢', description: '強震時發生土壤液化的可能性較高，建議先確認建物屋齡、樓層與基礎型式，必要時請專業技師評估。' },
  [LiquefactionLevel.MEDIUM]: { label: '中潛勢', description: '強震時可能發生土壤液化，建議先確認建物屋齡、樓層與基礎型式，必要時請專業技師評估。' },
  [LiquefactionLevel.LOW]: { label: '低潛勢', description: '發生土壤液化的可能性很小、甚至沒有。' },
  [UNSURVEYED_LEVEL]: { label: '未調查區', description: '不在官方調查範圍內；未調查區包含山區、臺地、海埔新生地、河岸兩側及面積較小的平地等。' },
};

export const ACTIVE_FAULT_CATEGORY_LABEL: Record<ActiveFaultCategory, string> = {
  [ActiveFaultCategory.FIRST]: '第一類',
  [ActiveFaultCategory.SECOND]: '第二類',
};

export const ACTIVE_FAULT_CERTAINTY_LABEL: Record<ActiveFaultCertainty, string> = {
  [ActiveFaultCertainty.OBSERVED]: '觀察',
  [ActiveFaultCertainty.INFERRED]: '推測或隱伏',
};
