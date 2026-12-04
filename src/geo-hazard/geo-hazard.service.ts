import { Injectable, Logger } from '@nestjs/common';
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
import { CachedDataset, DatasetCache } from './dataset-cache';
import {
  ActiveFaultDistanceResponse,
  ActiveFaultsResponse,
  ActiveFaultTraceListResponse,
  ActiveFaultTraceResponse,
  GeoHazardDatasetListResponse,
  GeoHazardDatasetResponse,
  LiquefactionResponse,
} from './dtos/geo-hazard.dto';
import { describeError } from './error.util';
import {
  ACTIVE_FAULT_CATEGORY_LABEL,
  ACTIVE_FAULT_CERTAINTY_LABEL,
  ARCGIS_TILE_PATH_TEMPLATE,
  DAY_MS,
  FAULT_ZONE_HALF_WIDTH_METERS,
  GEO_HAZARD_DATASET_CODES,
  GEO_HAZARD_DATASETS,
  LIQUEFACTION_LEVEL_TEXT,
  LIQUEFACTION_SEVERITY,
  MAP_SERVER_PATH,
  METERS_PER_KILOMETER,
  MIN_LINE_POINTS,
  TRACE_COORDINATE_DECIMALS,
  UNSURVEYED_LEVEL,
} from './geo-hazard.constants';
import { BoundingBox, computeBoundingBox, distanceToLineMeters, isInsideBoundingBox, isPointInPolygon } from './geometry.util';
import { isLiquefactionTileHost, isOfficialSourceUrl } from './sources/official-source.util';
import { getNextCheckAt } from './sync-schedule.util';

/** 圖資尚未完成首次同步，還不能查詢 */
export class GeoHazardDataUnavailableError extends Error {}

const DATA_UNAVAILABLE_MESSAGE = 'geo hazard data is not available yet';

/** 一個多邊形與它的外框；外框用來快速排除不可能包含查詢點的多邊形 */
interface IndexedPolygon {
  level: LiquefactionLevel;
  surveyYear?: string;
  box: BoundingBox;
  polygon: PolygonVO;
}

interface FaultSegment {
  name: string;
  category: ActiveFaultCategory;
  certainty: ActiveFaultCertainty;
  line: LineVO;
}

function indexZones(zones: LiquefactionZoneVO[]): IndexedPolygon[] {
  return zones.flatMap((zone) =>
    zone.polygons
      .filter((polygon) => polygon.length > 0)
      .map((polygon) => ({ level: zone.level, surveyYear: zone.surveyYear, box: computeBoundingBox(polygon[0]), polygon })),
  );
}

/** 同一份斷層圖資的兩種用法：算距離用的線段，以及給地圖畫線用的斷層跡 */
interface FaultIndex {
  segments: FaultSegment[];
  traces: ActiveFaultTraceResponse[];
}

const TRACE_COORDINATE_FACTOR = 10 ** TRACE_COORDINATE_DECIMALS;

function roundTraceCoordinate(value: number): number {
  return Math.round(value * TRACE_COORDINATE_FACTOR) / TRACE_COORDINATE_FACTOR;
}

function compareText(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function byNameThenStyle(left: ActiveFaultTraceResponse, right: ActiveFaultTraceResponse): number {
  return compareText(left.name, right.name) || compareText(left.category, right.category) || compareText(left.certainty, right.certainty);
}

/** 四捨五入後相鄰的點可能重合：去掉重複的點，剩下不到兩個點的折線畫不出來，回傳 undefined */
function toTraceLine(line: LineVO): LineVO | undefined {
  const points: LineVO = [];
  for (const [lng, lat] of line) {
    const point: PositionVO = [roundTraceCoordinate(lng), roundTraceCoordinate(lat)];
    const previous = points.at(-1);
    if (previous && previous[0] === point[0] && previous[1] === point[1]) continue;
    points.push(point);
  }
  return points.length >= MIN_LINE_POINTS ? points : undefined;
}

/** 一段畫得出來的斷層跡：算距離用原始座標，畫線用四捨五入後的座標 */
interface DrawableLine {
  line: LineVO;
  traceLine: LineVO;
}

function toDrawableLines(fault: ActiveFaultVO): DrawableLine[] {
  return fault.lines.flatMap((line) => {
    const traceLine = toTraceLine(line);
    return traceLine ? [{ line, traceLine }] : [];
  });
}

/** 官方把一條斷層拆成很多段；畫圖只需要依「名稱＋分類＋確定程度」（決定線條樣式）合併後的折線 */
function addTraceLines(traces: Map<string, ActiveFaultTraceResponse>, fault: ActiveFaultVO, lines: LineVO[]): void {
  const key = JSON.stringify([fault.name, fault.category, fault.certainty]);
  const known = traces.get(key);
  if (known) {
    // 逐筆加入：push(...lines) 在折線數極多時會超出呼叫堆疊，整份斷層索引就建不起來
    for (const line of lines) known.lines.push(line);
    return;
  }
  traces.set(key, {
    name: fault.name,
    category: fault.category,
    categoryLabel: ACTIVE_FAULT_CATEGORY_LABEL[fault.category],
    certainty: fault.certainty,
    certaintyLabel: ACTIVE_FAULT_CERTAINTY_LABEL[fault.certainty],
    lines,
  });
}

/**
 * 這個網址會交給使用者的瀏覽器載入圖磚，所以回傳前再確認一次，不只依賴「它是同步時寫進資料庫的」：
 * 必須是提供液化圖磚的那台官方主機的 https MapServer 網址，而且不帶查詢參數。不符合時回傳 undefined（前端就不顯示圖層）。
 */
function parseOfficialMapServerUrl(sourceUrl: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(sourceUrl);
  } catch {
    return undefined;
  }
  if (!isOfficialSourceUrl(parsed) || !isLiquefactionTileHost(parsed)) return undefined;
  if (parsed.search !== '' || parsed.hash !== '' || !parsed.pathname.endsWith(MAP_SERVER_PATH)) return undefined;
  return `${parsed.origin}${parsed.pathname}`;
}

/**
 * 距離查詢與地圖用同一批斷層跡：畫不出來的碎段（座標四捨五入到小數 5 位、約 1 公尺後縮成一個點）兩邊都不收，
 * 查詢結果才不會列出一條地圖上看不到的斷層。
 */
function indexFaults(faults: ActiveFaultVO[]): FaultIndex {
  const segments: FaultSegment[] = [];
  const traces = new Map<string, ActiveFaultTraceResponse>();
  for (const fault of faults) {
    const drawable = toDrawableLines(fault);
    if (drawable.length === 0) continue;
    for (const { line } of drawable) segments.push({ name: fault.name, category: fault.category, certainty: fault.certainty, line });
    addTraceLines(
      traces,
      fault,
      drawable.map(({ traceLine }) => traceLine),
    );
  }
  return { segments, traces: [...traces.values()].sort(byNameThenStyle) };
}

function byDistanceThenName(left: ActiveFaultDistanceResponse, right: ActiveFaultDistanceResponse): number {
  if (left.distanceMeters !== right.distanceMeters) return left.distanceMeters - right.distanceMeters;
  return compareText(left.name, right.name);
}

/** 以座標查詢土壤液化潛勢與鄰近活動斷層；圖資由 GeoHazardSyncService 定期向官方同步 */
@Injectable()
export class GeoHazardService {
  private readonly logger = new Logger(GeoHazardService.name);
  private readonly liquefactionCache: DatasetCache<LiquefactionZoneVO, IndexedPolygon[]>;
  private readonly activeFaultCache: DatasetCache<ActiveFaultVO, FaultIndex>;

  constructor(private readonly databaseService: DatabaseService) {
    const repository = this.databaseService.geoHazardRepository;
    this.liquefactionCache = new DatasetCache({
      findDataset: () => repository.findDataset(GeoHazardDatasetCode.LIQUEFACTION),
      loadFeatures: () => repository.loadLiquefactionZones(),
      buildIndex: indexZones,
      onRevalidationFailure: (error) => this.warnServingCached(GeoHazardDatasetCode.LIQUEFACTION, error),
    });
    this.activeFaultCache = new DatasetCache({
      findDataset: () => repository.findDataset(GeoHazardDatasetCode.ACTIVE_FAULT),
      loadFeatures: () => repository.loadActiveFaults(),
      buildIndex: indexFaults,
      onRevalidationFailure: (error) => this.warnServingCached(GeoHazardDatasetCode.ACTIVE_FAULT, error),
    });
  }

  /** 查詢點落在哪一級土壤液化潛勢區；不在任何調查範圍內時回傳未調查區 */
  async lookupLiquefaction(lat: number, lng: number): Promise<LiquefactionResponse> {
    const { dataset, index } = this.requireAvailable(await this.liquefactionCache.get());
    const point: PositionVO = [lng, lat];

    let match: IndexedPolygon | undefined;
    for (const candidate of index) {
      if (match && LIQUEFACTION_SEVERITY[candidate.level] <= LIQUEFACTION_SEVERITY[match.level]) continue;
      if (!isInsideBoundingBox(point, candidate.box) || !isPointInPolygon(point, candidate.polygon)) continue;
      match = candidate;
    }

    const level = match?.level ?? UNSURVEYED_LEVEL;
    return {
      level,
      ...LIQUEFACTION_LEVEL_TEXT[level],
      surveyYear: match?.surveyYear,
      dataset: this.describeDataset(GeoHazardDatasetCode.LIQUEFACTION, dataset),
    };
  }

  /** 最近的活動斷層（不受半徑限制）與半徑內的所有活動斷層 */
  async lookupActiveFaults(lat: number, lng: number, radiusKm: number): Promise<ActiveFaultsResponse> {
    const { dataset, index } = this.requireAvailable(await this.activeFaultCache.get());
    const point: PositionVO = [lng, lat];

    // 同一條斷層有多段斷層跡，取最近的一段代表這條斷層
    const nearestByName = new Map<string, ActiveFaultDistanceResponse>();
    for (const segment of index.segments) {
      const distanceMeters = Math.round(distanceToLineMeters(point, segment.line));
      const known = nearestByName.get(segment.name);
      if (known && known.distanceMeters <= distanceMeters) continue;
      nearestByName.set(segment.name, {
        name: segment.name,
        category: segment.category,
        categoryLabel: ACTIVE_FAULT_CATEGORY_LABEL[segment.category],
        certainty: segment.certainty,
        certaintyLabel: ACTIVE_FAULT_CERTAINTY_LABEL[segment.certainty],
        distanceMeters,
      });
    }

    const faults = [...nearestByName.values()].sort(byDistanceThenName);
    const nearest = faults.at(0);
    const radiusMeters = radiusKm * METERS_PER_KILOMETER;
    return {
      nearest,
      isWithinFaultZone: nearest !== undefined && nearest.distanceMeters <= FAULT_ZONE_HALF_WIDTH_METERS,
      faultZoneHalfWidthMeters: FAULT_ZONE_HALF_WIDTH_METERS,
      radiusKm,
      nearbyFaults: faults.filter((fault) => fault.distanceMeters <= radiusMeters),
      dataset: this.describeDataset(GeoHazardDatasetCode.ACTIVE_FAULT, dataset),
    };
  }

  /** 全部活動斷層跡，給地圖畫線用；內容只在圖資換新時重建 */
  async getActiveFaultTraces(): Promise<ActiveFaultTraceListResponse> {
    const { dataset, index } = this.requireAvailable(await this.activeFaultCache.get());
    return { list: index.traces, dataset: this.describeDataset(GeoHazardDatasetCode.ACTIVE_FAULT, dataset) };
  }

  /** 圖資剛被換新時呼叫：這個行程的下一次查詢就會用到新版（其他行程會在固定的確認間隔內跟上） */
  invalidateCache(code: GeoHazardDatasetCode): void {
    if (code === GeoHazardDatasetCode.LIQUEFACTION) {
      this.liquefactionCache.invalidate();
      return;
    }
    this.activeFaultCache.invalidate();
  }

  /** 兩份圖資的來源與同步狀態（含尚未同步過的） */
  async getDatasets(): Promise<GeoHazardDatasetListResponse> {
    const datasets = await this.databaseService.geoHazardRepository.findDatasets();
    return {
      list: GEO_HAZARD_DATASET_CODES.map((code) =>
        this.describeDataset(
          code,
          datasets.find((dataset) => dataset.code === code),
        ),
      ),
    };
  }

  private requireAvailable<TIndex>(cached: CachedDataset<TIndex> | undefined): CachedDataset<TIndex> {
    if (!cached) throw new GeoHazardDataUnavailableError(DATA_UNAVAILABLE_MESSAGE);
    return cached;
  }

  private warnServingCached(code: GeoHazardDatasetCode, error: unknown): void {
    this.logger.warn(`geo hazard dataset ${code}: could not revalidate, serving the data in memory: ${describeError(error)}`);
  }

  /** 失敗原因只記在資料庫與日誌，對外只給「上次同步是否失敗」 */
  private describeDataset(code: GeoHazardDatasetCode, dataset: GeoHazardDatasetVO | undefined): GeoHazardDatasetResponse {
    const { checkIntervalMs, ...descriptor } = GEO_HAZARD_DATASETS[code];
    return {
      code,
      ...descriptor,
      version: dataset?.version,
      featureCount: dataset?.featureCount ?? 0,
      checkedAt: dataset?.checkedAt,
      dataChangedAt: dataset?.dataChangedAt,
      nextCheckAt: getNextCheckAt(dataset, checkIntervalMs),
      checkIntervalDays: checkIntervalMs / DAY_MS,
      isAvailable: Boolean(dataset?.contentHash),
      isLastSyncFailed: Boolean(dataset?.failureMessage),
      tileUrlTemplate: this.buildTileUrlTemplate(code, dataset),
    };
  }

  /** 液化圖資來自官方的 ArcGIS 圖資服務，同一個服務也提供圖磚；服務改版換網址時，同步會把新的來源網址寫回資料庫 */
  private buildTileUrlTemplate(code: GeoHazardDatasetCode, dataset: GeoHazardDatasetVO | undefined): string | undefined {
    if (code !== GeoHazardDatasetCode.LIQUEFACTION || !dataset?.contentHash || !dataset.sourceUrl) return undefined;
    const mapServerUrl = parseOfficialMapServerUrl(dataset.sourceUrl);
    return mapServerUrl ? `${mapServerUrl}${ARCGIS_TILE_PATH_TEMPLATE}` : undefined;
  }
}
