import { GeoHazardDatasetVO, GeoHazardFeatureSetVO } from '../database/repositories/interfaces/geo-hazard.interface';
import { CACHE_REVALIDATE_MS } from './geo-hazard.constants';

export interface CachedDataset<TIndex> {
  dataset: GeoHazardDatasetVO;
  index: TIndex;
}

export interface DatasetCacheSource<TFeature, TIndex> {
  findDataset(): Promise<GeoHazardDatasetVO | undefined>;
  /** 尚未同步過時回傳 undefined */
  loadFeatures(): Promise<GeoHazardFeatureSetVO<TFeature> | undefined>;
  buildIndex(features: TFeature[]): TIndex;
  /** 記憶體裡已有可用的索引，但向資料庫確認或重新載入失敗（查詢會先沿用現有索引） */
  onRevalidationFailure(error: unknown): void;
}

/**
 * 一份圖資在記憶體中的查詢索引。
 * 每隔一段時間向資料庫確認內容雜湊，沒變就沿用索引，同步寫入新版後約一分鐘內自動換新。
 */
export class DatasetCache<TFeature, TIndex> {
  private current?: CachedDataset<TIndex>;
  private validatedAt = 0;
  /** 每次 invalidate 加一；在那之前開始的載入可能讀到換新前的資料，結果不寫進快取 */
  private generation = 0;
  private pending?: Promise<CachedDataset<TIndex> | undefined>;

  constructor(private readonly source: DatasetCacheSource<TFeature, TIndex>) {}

  /** 圖資尚未同步過時回傳 undefined */
  async get(): Promise<CachedDataset<TIndex> | undefined> {
    if (this.current && Date.now() - this.validatedAt < CACHE_REVALIDATE_MS) return this.current;
    // 同時進來的查詢共用同一次載入
    if (this.pending) return this.pending;

    const refresh = this.refresh(this.generation).finally(() => {
      if (this.pending === refresh) this.pending = undefined;
    });
    this.pending = refresh;
    return refresh;
  }

  /** 圖資剛被換新：之後的查詢立刻向資料庫確認，而且不併入在這之前就開始的載入 */
  invalidate(): void {
    this.generation += 1;
    this.validatedAt = 0;
    this.pending = undefined;
  }

  private async refresh(generation: number): Promise<CachedDataset<TIndex> | undefined> {
    const current = this.current;
    if (!current) return this.load(generation);

    try {
      const dataset = await this.source.findDataset();
      if (dataset && dataset.contentHash === current.dataset.contentHash) return this.store({ dataset, index: current.index }, generation);
      return await this.load(generation);
    } catch (error) {
      // 資料庫暫時連不上：記憶體裡的圖資仍然有效，先沿用，下一個確認間隔再試
      this.source.onRevalidationFailure(error);
      return this.store(current, generation);
    }
  }

  private async load(generation: number): Promise<CachedDataset<TIndex> | undefined> {
    const loaded = await this.source.loadFeatures();
    if (!loaded) {
      if (generation === this.generation) this.current = undefined;
      return undefined;
    }
    return this.store({ dataset: loaded.dataset, index: this.source.buildIndex(loaded.features) }, generation);
  }

  private store(cached: CachedDataset<TIndex>, generation: number): CachedDataset<TIndex> {
    if (generation !== this.generation) return cached;
    this.current = cached;
    this.validatedAt = Date.now();
    return cached;
  }
}
