import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, EntityTarget, ObjectLiteral, Repository } from 'typeorm';
import { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { ActiveFault, GeoHazardDataset, LiquefactionZone } from '../../entities';
import {
  ActiveFaultVO,
  GeoHazardCheckVO,
  GeoHazardDatasetCode,
  GeoHazardDatasetVO,
  GeoHazardFailureVO,
  GeoHazardFeatureSetVO,
  GeoHazardSnapshotVO,
  LiquefactionZoneVO,
} from '../interfaces/geo-hazard.interface';

/** 多邊形的 JSON 可達數百 KB，分批寫入讓單一 SQL 遠小於 max_allowed_packet */
const INSERT_CHUNK_SIZE = 20;
const FAILURE_MESSAGE_MAX_LENGTH = 1000;
const VERSION_MAX_LENGTH = 200;
const ETAG_MAX_LENGTH = 255;
const SQL_NULL = (): string => 'NULL';
const SNAPSHOT_ISOLATION = 'REPEATABLE READ';

const DATASET_COLUMNS = [
  'd.id',
  'd.code',
  'd.version',
  'd.contentHash',
  'd.etag',
  'd.sourceUrl',
  'd.featureCount',
  'd.checkedAt',
  'd.dataChangedAt',
  'd.attemptedAt',
  'd.failureMessage',
];

/** 土壤液化潛勢與活動斷層圖資：三張表的讀取與整批換新 */
@Injectable()
export class GeoHazardRepository {
  constructor(@InjectRepository(GeoHazardDataset) private readonly datasetRepository: Repository<GeoHazardDataset>) {}

  async findDatasets(): Promise<GeoHazardDatasetVO[]> {
    const rows = await this.datasetRepository.createQueryBuilder('d').select(DATASET_COLUMNS).where('d.isDeleted = false').orderBy('d.code', 'ASC').getMany();
    return rows.map((row) => this.toDatasetVO(row));
  }

  async findDataset(code: GeoHazardDatasetCode, em?: EntityManager): Promise<GeoHazardDatasetVO | undefined> {
    const row = await (em ?? this.datasetRepository.manager)
      .createQueryBuilder(GeoHazardDataset, 'd')
      .select(DATASET_COLUMNS)
      .where('d.code = :code', { code })
      .andWhere('d.isDeleted = false')
      .getOne();
    return row ? this.toDatasetVO(row) : undefined;
  }

  /** 圖資與它的版本資訊；尚未同步過時回傳 undefined */
  async loadLiquefactionZones(): Promise<GeoHazardFeatureSetVO<LiquefactionZoneVO> | undefined> {
    return this.loadFeatures(GeoHazardDatasetCode.LIQUEFACTION, async (em) => {
      const rows = await em
        .createQueryBuilder(LiquefactionZone, 'z')
        .select(['z.id', 'z.level', 'z.surveyYear', 'z.polygons'])
        .where('z.isDeleted = false')
        .orderBy('z.id', 'ASC')
        .getMany();
      return rows.map((row) => ({ level: row.level, surveyYear: row.surveyYear ?? undefined, polygons: row.polygons }));
    });
  }

  async loadActiveFaults(): Promise<GeoHazardFeatureSetVO<ActiveFaultVO> | undefined> {
    return this.loadFeatures(GeoHazardDatasetCode.ACTIVE_FAULT, async (em) => {
      const rows = await em
        .createQueryBuilder(ActiveFault, 'f')
        .select(['f.id', 'f.name', 'f.category', 'f.certainty', 'f.lineStrings'])
        .where('f.isDeleted = false')
        .orderBy('f.id', 'ASC')
        .getMany();
      return rows.map((row) => ({ name: row.name, category: row.category, certainty: row.certainty, lines: row.lineStrings }));
    });
  }

  /** 以新版圖資整批取代；刪除、寫入與狀態更新在同一個交易內，查詢端只會看到完整的舊版或新版 */
  async replaceLiquefactionZones(zones: LiquefactionZoneVO[], snapshot: GeoHazardSnapshotVO): Promise<void> {
    await this.replaceFeatures(GeoHazardDatasetCode.LIQUEFACTION, LiquefactionZone, zones, snapshot);
  }

  async replaceActiveFaults(faults: ActiveFaultVO[], snapshot: GeoHazardSnapshotVO): Promise<void> {
    const rows = faults.map((fault) => ({ name: fault.name, category: fault.category, certainty: fault.certainty, lineStrings: fault.lines }));
    await this.replaceFeatures(GeoHazardDatasetCode.ACTIVE_FAULT, ActiveFault, rows, snapshot);
  }

  /** 上游內容沒變：只記錄確認時間並清除先前的失敗紀錄 */
  async markChecked(code: GeoHazardDatasetCode, check: GeoHazardCheckVO): Promise<void> {
    await this.ensureDataset(code);
    const values: QueryDeepPartialEntity<GeoHazardDataset> = { checkedAt: check.checkedAt, attemptedAt: check.checkedAt, failureMessage: SQL_NULL };
    if (check.version !== undefined) values.version = this.clampVersion(check.version);
    if (check.etag !== undefined) values.etag = this.storableEtag(check.etag) ?? SQL_NULL;
    if (check.sourceUrl !== undefined) values.sourceUrl = check.sourceUrl;
    await this.datasetRepository.createQueryBuilder().update(GeoHazardDataset).set(values).where('code = :code', { code }).execute();
  }

  async markFailed(code: GeoHazardDatasetCode, failure: GeoHazardFailureVO): Promise<void> {
    await this.ensureDataset(code);
    await this.datasetRepository
      .createQueryBuilder()
      .update(GeoHazardDataset)
      .set({ attemptedAt: failure.attemptedAt, failureMessage: failure.failureMessage.slice(0, FAILURE_MESSAGE_MAX_LENGTH) })
      .where('code = :code', { code })
      .execute();
  }

  /** 版本資訊與圖資在同一個快照內讀取，不會把新版圖資配上舊版的版本資訊 */
  private async loadFeatures<T>(code: GeoHazardDatasetCode, findFeatures: (em: EntityManager) => Promise<T[]>): Promise<GeoHazardFeatureSetVO<T> | undefined> {
    return this.datasetRepository.manager.transaction(SNAPSHOT_ISOLATION, async (em) => {
      const dataset = await this.findDataset(code, em);
      if (!dataset?.contentHash) return undefined;
      return { dataset, features: await findFeatures(em) };
    });
  }

  private async replaceFeatures<T extends ObjectLiteral>(
    code: GeoHazardDatasetCode,
    entity: EntityTarget<T>,
    features: QueryDeepPartialEntity<T>[],
    snapshot: GeoHazardSnapshotVO,
  ): Promise<void> {
    // 先確保資料集列存在（自動提交），交易內才能用它當鎖；放在交易內會讓並行的同步互相死結
    await this.ensureDataset(code);
    await this.datasetRepository.manager.transaction(async (em) => {
      await this.lockDataset(em, code);
      // 官方圖資的副本隨時可由上游重建，改版時直接刪除舊列，不保留軟刪除的歷史版本
      await em.createQueryBuilder().delete().from(entity).execute();
      for (let start = 0; start < features.length; start += INSERT_CHUNK_SIZE) {
        await em
          .createQueryBuilder()
          .insert()
          .into(entity)
          .values(features.slice(start, start + INSERT_CHUNK_SIZE))
          .updateEntity(false)
          .execute();
      }
      await em
        .createQueryBuilder()
        .update(GeoHazardDataset)
        .set({
          version: this.clampVersion(snapshot.version) ?? SQL_NULL,
          contentHash: snapshot.contentHash,
          etag: this.storableEtag(snapshot.etag) ?? SQL_NULL,
          sourceUrl: snapshot.sourceUrl,
          featureCount: features.length,
          checkedAt: snapshot.syncedAt,
          dataChangedAt: snapshot.syncedAt,
          attemptedAt: snapshot.syncedAt,
          failureMessage: SQL_NULL,
        })
        .where('code = :code', { code })
        .execute();
    });
  }

  private async ensureDataset(code: GeoHazardDatasetCode): Promise<void> {
    await this.datasetRepository.createQueryBuilder().insert().into(GeoHazardDataset).values({ code }).orIgnore().updateEntity(false).execute();
  }

  /** 鎖住資料集列，同一份圖資同時只會有一個同步在換資料 */
  private async lockDataset(em: EntityManager, code: GeoHazardDatasetCode): Promise<void> {
    await em.createQueryBuilder(GeoHazardDataset, 'd').select(['d.id']).where('d.code = :code', { code }).setLock('pessimistic_write').getOne();
  }

  /** 版本標記只供顯示，過長就截斷 */
  private clampVersion(version: string | undefined): string | undefined {
    return version?.slice(0, VERSION_MAX_LENGTH);
  }

  /** 截斷的 ETag 永遠比對不到，放不下就不存，下次改為下載完整內容比對 */
  private storableEtag(etag: string | undefined): string | undefined {
    return etag !== undefined && etag.length <= ETAG_MAX_LENGTH ? etag : undefined;
  }

  private toDatasetVO(row: GeoHazardDataset): GeoHazardDatasetVO {
    return {
      code: row.code,
      version: row.version ?? undefined,
      contentHash: row.contentHash ?? undefined,
      etag: row.etag ?? undefined,
      sourceUrl: row.sourceUrl ?? undefined,
      featureCount: row.featureCount,
      checkedAt: row.checkedAt ?? undefined,
      dataChangedAt: row.dataChangedAt ?? undefined,
      attemptedAt: row.attemptedAt ?? undefined,
      failureMessage: row.failureMessage ?? undefined,
    };
  }
}
