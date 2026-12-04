import { DAY_MS, GEO_HAZARD_DATASET_CODES, GEO_HAZARD_DATASETS } from './geo-hazard.constants';

describe('geo-hazard.constants', () => {
  it.each(GEO_HAZARD_DATASET_CODES)('should check %s every whole number of days, because the API reports the interval in days', (code) => {
    // Act
    const days = GEO_HAZARD_DATASETS[code].checkIntervalMs / DAY_MS;

    // Assert
    expect(Number.isInteger(days)).toBe(true);
    expect(days).toBeGreaterThanOrEqual(1);
  });
});
