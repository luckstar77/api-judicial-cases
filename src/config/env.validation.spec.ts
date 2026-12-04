import 'reflect-metadata';
import { validateEnv } from './env.validation';

describe('validateEnv', () => {
  const required = { JWT_SECRET: 'secret', FIREBASE_PROJECT_ID: 'project', S3_BUCKET_NAME: 'bucket' };

  it('should apply defaults', () => {
    expect(validateEnv(required)).toMatchObject({ PORT: 3010, HOST: '127.0.0.1', JWT_EXPIRES_IN: '30d', THROTTLE_LIMIT: 300, AUTH_THROTTLE_LIMIT: 10 });
  });

  it('should throw when JWT_SECRET is missing or empty', () => {
    expect(() => validateEnv({ ...required, JWT_SECRET: undefined })).toThrow(/Invalid environment variables/);
    expect(() => validateEnv({ ...required, JWT_SECRET: '' })).toThrow(/Invalid environment variables/);
  });

  it('should allow an empty DB_PASSWORD', () => {
    expect(validateEnv({ ...required, DB_PASSWORD: '' }).DB_PASSWORD).toBe('');
  });

  it('should reject an unknown NODE_ENV', () => {
    expect(() => validateEnv({ ...required, NODE_ENV: 'staging' })).toThrow(/Invalid environment variables/);
  });

  describe('GEO_HAZARD_SYNC_ENABLED', () => {
    it('should default to enabled', () => {
      expect(validateEnv(required).GEO_HAZARD_SYNC_ENABLED).toBe(true);
      expect(validateEnv({ ...required, GEO_HAZARD_SYNC_ENABLED: '' }).GEO_HAZARD_SYNC_ENABLED).toBe(true);
    });

    it('should parse true and false', () => {
      expect(validateEnv({ ...required, GEO_HAZARD_SYNC_ENABLED: 'false' }).GEO_HAZARD_SYNC_ENABLED).toBe(false);
      expect(validateEnv({ ...required, GEO_HAZARD_SYNC_ENABLED: 'true' }).GEO_HAZARD_SYNC_ENABLED).toBe(true);
    });

    it('should reject anything else instead of guessing', () => {
      expect(() => validateEnv({ ...required, GEO_HAZARD_SYNC_ENABLED: '0' })).toThrow(/Invalid environment variables/);
      expect(() => validateEnv({ ...required, GEO_HAZARD_SYNC_ENABLED: 'no' })).toThrow(/Invalid environment variables/);
    });
  });
});
