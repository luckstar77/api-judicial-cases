import { GeoHazardDatasetVO } from '../database/repositories/interfaces/geo-hazard.interface';
import { SYNC_RETRY_INTERVAL_MS } from './geo-hazard.constants';

/** 下次向官方確認的時間；undefined 代表從未同步過，應立即同步 */
export function getNextCheckAt(dataset: GeoHazardDatasetVO | undefined, checkIntervalMs: number): Date | undefined {
  if (!dataset) return undefined;
  // 上次嘗試失敗：不等完整週期，隔一小段時間就重試
  if (dataset.failureMessage && dataset.attemptedAt) return new Date(dataset.attemptedAt.getTime() + SYNC_RETRY_INTERVAL_MS);
  if (!dataset.checkedAt) return undefined;
  return new Date(dataset.checkedAt.getTime() + checkIntervalMs);
}

/** getNextCheckAt 計算時採用的基準時間：上次失敗時是嘗試時間，否則是上次成功確認的時間 */
function getReferenceAt(dataset: GeoHazardDatasetVO): Date | undefined {
  return dataset.failureMessage && dataset.attemptedAt ? dataset.attemptedAt : dataset.checkedAt;
}

export function isSyncDue(dataset: GeoHazardDatasetVO | undefined, checkIntervalMs: number, now: Date): boolean {
  const nextCheckAt = getNextCheckAt(dataset, checkIntervalMs);
  if (!dataset || !nextCheckAt) return true;
  // 基準時間在未來代表時鐘倒退過；寧可多確認一次，也不要等到「未來時間 + 週期」才恢復同步。
  // 同步後基準時間會寫回現在的時間，所以不會因此反覆同步
  const referenceAt = getReferenceAt(dataset);
  if (referenceAt && referenceAt.getTime() > now.getTime()) return true;
  return nextCheckAt.getTime() <= now.getTime();
}
