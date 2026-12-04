import { Injectable, Logger } from '@nestjs/common';
import { createHash } from 'crypto';
import { DatabaseService } from '../database/database.service';
import {
  ActiveFaultVO,
  GeoHazardDatasetCode,
  GeoHazardDatasetVO,
  GeoHazardSnapshotVO,
  LiquefactionZoneVO,
} from '../database/repositories/interfaces/geo-hazard.interface';
import { describeError } from './error.util';
import { MIN_FEATURE_RETENTION_RATIO } from './geo-hazard.constants';
import { GeoHazardService } from './geo-hazard.service';
import { ActiveFaultSource } from './sources/active-fault.source';
import { SourceSnapshot } from './sources/geojson.util';
import { LiquefactionSource } from './sources/liquefaction.source';

export enum GeoHazardSyncOutcome {
  /** 圖資內容有變，已整批換新 */
  UPDATED = 'updated',
  /** 已向官方確認，內容沒變 */
  UNCHANGED = 'unchanged',
  /** 同步失敗，保留原有圖資 */
  FAILED = 'failed',
}

export interface GeoHazardSyncResult {
  code: GeoHazardDatasetCode;
  outcome: GeoHazardSyncOutcome;
  featureCount?: number;
  message?: string;
}

export interface GeoHazardSyncOptions {
  /** 手動同步：不用 ETag、內容沒變也重寫、不檢查筆數驟減 */
  isForced?: boolean;
}

/** 上游資料沒通過檢查；現有圖資維持不動 */
export class GeoHazardSyncError extends Error {}

/** 一份圖資的同步方式：怎麼向上游取資料、怎麼整批寫入 */
interface DatasetSync<T> {
  /** 回傳 undefined 代表上游確認內容沒變（304） */
  fetch(etag?: string): Promise<SourceSnapshot<T> | undefined>;
  replace(items: T[], snapshot: GeoHazardSnapshotVO): Promise<void>;
}

interface RunningSync {
  promise: Promise<GeoHazardSyncResult>;
  isForced: boolean;
}

const HASH_ALGORITHM = 'sha256';
const SYNC_ORDER = [GeoHazardDatasetCode.LIQUEFACTION, GeoHazardDatasetCode.ACTIVE_FAULT];

/** 與圖徵順序無關的內容雜湊：上游只是調整排序時不算變動 */
function hashFeatures(items: unknown[]): string {
  const hash = createHash(HASH_ALGORITHM);
  for (const serialized of items.map((item) => JSON.stringify(item)).sort()) {
    hash.update(serialized).update('\n');
  }
  return hash.digest('hex');
}

/** 向官方取得最新圖資，內容有變才整批換新；任何失敗都保留原有圖資 */
@Injectable()
export class GeoHazardSyncService {
  private readonly logger = new Logger(GeoHazardSyncService.name);
  private readonly running = new Map<GeoHazardDatasetCode, RunningSync>();

  constructor(
    private readonly databaseService: DatabaseService,
    private readonly liquefactionSource: LiquefactionSource,
    private readonly activeFaultSource: ActiveFaultSource,
    private readonly geoHazardService: GeoHazardService,
  ) {}

  async syncAll(options: GeoHazardSyncOptions = {}): Promise<GeoHazardSyncResult[]> {
    const results: GeoHazardSyncResult[] = [];
    for (const code of SYNC_ORDER) {
      results.push(await this.sync(code, options));
    }
    return results;
  }

  /**
   * 不會拋出例外。同一份圖資同時只跑一個同步，進行中再次呼叫會共用那一次的結果；
   * 例外是強制同步不搭一般同步的便車，而是排在它後面再跑一次。
   */
  sync(code: GeoHazardDatasetCode, options: GeoHazardSyncOptions = {}): Promise<GeoHazardSyncResult> {
    const isForced = Boolean(options.isForced);
    const running = this.running.get(code);
    if (running && (running.isForced || !isForced)) return running.promise;

    const promise = (running?.promise ?? Promise.resolve())
      .then(() => this.runSafely(code, options))
      .finally(() => {
        if (this.running.get(code)?.promise === promise) this.running.delete(code);
      });
    this.running.set(code, { promise, isForced });
    return promise;
  }

  private async runSafely(code: GeoHazardDatasetCode, options: GeoHazardSyncOptions): Promise<GeoHazardSyncResult> {
    try {
      const result =
        code === GeoHazardDatasetCode.LIQUEFACTION
          ? await this.run(code, this.liquefactionSync(), options)
          : await this.run(code, this.activeFaultSync(), options);
      this.logger.log(`geo hazard dataset ${code}: ${result.outcome} (${result.featureCount ?? 0} features)`);
      return result;
    } catch (error) {
      const message = describeError(error);
      this.logger.error(`geo hazard dataset ${code} sync failed: ${message}`);
      await this.recordFailure(code, message);
      return { code, outcome: GeoHazardSyncOutcome.FAILED, message };
    }
  }

  private async run<T>(code: GeoHazardDatasetCode, datasetSync: DatasetSync<T>, options: GeoHazardSyncOptions): Promise<GeoHazardSyncResult> {
    const repository = this.databaseService.geoHazardRepository;
    const stored = await repository.findDataset(code);
    const hasStoredData = Boolean(stored?.contentHash) && (stored?.featureCount ?? 0) > 0;

    const snapshot = await datasetSync.fetch(hasStoredData && !options.isForced ? stored?.etag : undefined);
    if (!snapshot) {
      await repository.markChecked(code, { checkedAt: new Date() });
      return { code, outcome: GeoHazardSyncOutcome.UNCHANGED, featureCount: stored?.featureCount };
    }

    const { items, sourceUrl, version, etag } = snapshot;
    this.assertPlausible(items.length, stored, options);
    const contentHash = hashFeatures(items);
    if (hasStoredData && stored?.contentHash === contentHash && !options.isForced) {
      await repository.markChecked(code, { checkedAt: new Date(), sourceUrl, version, etag });
      return { code, outcome: GeoHazardSyncOutcome.UNCHANGED, featureCount: items.length };
    }

    await datasetSync.replace(items, { contentHash, sourceUrl, version, etag, syncedAt: new Date() });
    this.geoHazardService.invalidateCache(code);
    return { code, outcome: GeoHazardSyncOutcome.UPDATED, featureCount: items.length };
  }

  /** 上游暫時故障時常見的症狀是回傳空的或殘缺的資料，不能拿來覆蓋現有圖資 */
  private assertPlausible(featureCount: number, stored: GeoHazardDatasetVO | undefined, options: GeoHazardSyncOptions): void {
    if (featureCount === 0) throw new GeoHazardSyncError('upstream returned no features');
    if (options.isForced || !stored) return;
    if (featureCount < stored.featureCount * MIN_FEATURE_RETENTION_RATIO) {
      throw new GeoHazardSyncError(`feature count dropped from ${stored.featureCount} to ${featureCount}`);
    }
  }

  private async recordFailure(code: GeoHazardDatasetCode, message: string): Promise<void> {
    try {
      await this.databaseService.geoHazardRepository.markFailed(code, { attemptedAt: new Date(), failureMessage: message });
    } catch (error) {
      this.logger.error(`geo hazard dataset ${code}: could not record the failure: ${describeError(error)}`);
    }
  }

  private liquefactionSync(): DatasetSync<LiquefactionZoneVO> {
    return {
      fetch: () => this.liquefactionSource.fetchZones(),
      replace: (items, snapshot) => this.databaseService.geoHazardRepository.replaceLiquefactionZones(items, snapshot),
    };
  }

  private activeFaultSync(): DatasetSync<ActiveFaultVO> {
    return {
      fetch: (etag) => this.activeFaultSource.fetchFaults(etag),
      replace: (items, snapshot) => this.databaseService.geoHazardRepository.replaceActiveFaults(items, snapshot),
    };
  }
}
