import { describeError } from './error.util';

const MAX_DESCRIPTION_LENGTH = 500;

describe('describeError', () => {
  it('should keep short messages exactly as they are', () => {
    expect(describeError(new Error('ArcGIS error: Service not started'))).toBe('ArcGIS error: Service not started');
    expect(describeError('upstream returned no features')).toBe('upstream returned no features');
    expect(describeError(new Error('unknown active fault category: 第三類'))).toBe('unknown active fault category: 第三類');
  });

  it('should replace control characters and line breaks so upstream text cannot forge log lines', () => {
    const message = 'ArcGIS error: down\r\n[Nest] 1  - ERROR forged\u0000\u001b[31m\u0085 ‮end';

    expect(describeError(new Error(message))).toBe('ArcGIS error: down  [Nest] 1  - ERROR forged  [31m   end');
  });

  it('should truncate long messages', () => {
    const description = describeError(new Error(`unknown liquefaction level: ${'X'.repeat(10_000)}`));

    expect(description).toHaveLength(MAX_DESCRIPTION_LENGTH);
    expect(description.startsWith('unknown liquefaction level: XXX')).toBe(true);
  });

  it.each([
    ['an even offset', ''],
    ['an odd offset', 'a'],
  ])('should not cut a surrogate pair in half when truncating at %s', (_name, prefix) => {
    const description = describeError(new Error(`${prefix}${'😀'.repeat(MAX_DESCRIPTION_LENGTH)}`));

    expect(description).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
    expect(description.length).toBeLessThanOrEqual(MAX_DESCRIPTION_LENGTH);
  });
});
