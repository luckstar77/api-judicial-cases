import { JsonFetchResult } from '../sources/geo-hazard-http.service';

/** 測試用的官方圖資 HTTP：預設任何請求都失敗，確保測試不會連外；需要回應時由各測試自行設定 */
export function createMockGeoHazardHttpService() {
  return {
    getText: jest.fn(async (url: string, _maxBytes?: number): Promise<string> => {
      throw new Error(`unexpected geo hazard request in test: ${url}`);
    }),
    getJson: jest.fn(async (url: string, _etag?: string): Promise<JsonFetchResult> => {
      throw new Error(`unexpected geo hazard request in test: ${url}`);
    }),
  };
}

export type MockGeoHazardHttpService = ReturnType<typeof createMockGeoHazardHttpService>;

/** E2E 共用同一個 mock（createTestApp 以它取代 GeoHazardHttpService） */
export const mockGeoHazardHttpService = createMockGeoHazardHttpService();
