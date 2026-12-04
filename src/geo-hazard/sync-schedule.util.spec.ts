import { GeoHazardDatasetCode, GeoHazardDatasetVO } from '../database/repositories/interfaces/geo-hazard.interface';
import { getNextCheckAt, isSyncDue } from './sync-schedule.util';

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const WEEK_MS = 7 * DAY_MS;
const NOW = new Date('2026-12-01T00:00:00.000Z');

function dataset(overrides: Partial<GeoHazardDatasetVO> = {}): GeoHazardDatasetVO {
  return { code: GeoHazardDatasetCode.LIQUEFACTION, featureCount: 179, ...overrides };
}

function ago(ms: number): Date {
  return new Date(NOW.getTime() - ms);
}

function later(ms: number): Date {
  return new Date(NOW.getTime() + ms);
}

describe('sync-schedule.util', () => {
  describe('getNextCheckAt', () => {
    it('should be undefined (due immediately) when the dataset was never synced', () => {
      expect(getNextCheckAt(undefined, WEEK_MS)).toBeUndefined();
      expect(getNextCheckAt(dataset({ featureCount: 0 }), WEEK_MS)).toBeUndefined();
    });

    it('should be one interval after the last successful check', () => {
      expect(getNextCheckAt(dataset({ checkedAt: ago(DAY_MS), attemptedAt: ago(DAY_MS) }), WEEK_MS)).toEqual(new Date(NOW.getTime() + 6 * DAY_MS));
    });

    it('should retry six hours after a failed attempt instead of waiting a whole interval', () => {
      const failed = dataset({ checkedAt: ago(WEEK_MS), attemptedAt: ago(HOUR_MS), failureMessage: 'timeout' });

      expect(getNextCheckAt(failed, WEEK_MS)).toEqual(new Date(NOW.getTime() + 5 * HOUR_MS));
    });

    it('should retry after a failed first sync as well', () => {
      const neverSynced = dataset({ featureCount: 0, attemptedAt: ago(7 * HOUR_MS), failureMessage: 'timeout' });

      expect(getNextCheckAt(neverSynced, WEEK_MS)).toEqual(ago(HOUR_MS));
    });
  });

  describe('isSyncDue', () => {
    it.each([
      ['never synced', undefined, true],
      ['checked six days ago', dataset({ checkedAt: ago(6 * DAY_MS) }), false],
      ['checked exactly one interval ago', dataset({ checkedAt: ago(WEEK_MS) }), true],
      ['checked eight days ago', dataset({ checkedAt: ago(8 * DAY_MS) }), true],
      ['failed five hours ago', dataset({ checkedAt: ago(8 * DAY_MS), attemptedAt: ago(5 * HOUR_MS), failureMessage: 'x' }), false],
      ['failed seven hours ago', dataset({ checkedAt: ago(8 * DAY_MS), attemptedAt: ago(7 * HOUR_MS), failureMessage: 'x' }), true],
      // 時鐘倒退或資料由時鐘較快的主機寫入：參考時間在未來時寧可多確認一次，不要停擺到「未來時間 + 週期」
      ['checked in the future', dataset({ checkedAt: later(DAY_MS), attemptedAt: later(DAY_MS) }), true],
      ['checked one millisecond in the future', dataset({ checkedAt: later(1) }), true],
      ['that failed in the future', dataset({ checkedAt: ago(DAY_MS), attemptedAt: later(HOUR_MS), failureMessage: 'x' }), true],
      [
        'that just failed after its last check drifted into the future',
        dataset({ checkedAt: later(DAY_MS), attemptedAt: ago(HOUR_MS), failureMessage: 'x' }),
        false,
      ],
    ])('should handle a dataset %s', (_name, value, expected) => {
      expect(isSyncDue(value, WEEK_MS, NOW)).toBe(expected);
    });
  });
});
