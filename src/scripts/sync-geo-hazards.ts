import { Logger, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { EnvironmentVariables, validateEnv } from '../config/env.validation';
import { GeoHazardModule } from '../geo-hazard/geo-hazard.module';
import { GeoHazardSyncOutcome, GeoHazardSyncService } from '../geo-hazard/geo-hazard-sync.service';

/**
 * 手動向官方同步土壤液化潛勢與活動斷層圖資（平常由 API 行程內的排程自動處理，不需要執行）。
 *
 *   npm run geo-hazard:sync              立即確認一次，內容有變才寫入
 *   npm run geo-hazard:sync -- --force   不論內容是否相同都重寫，並略過「筆數驟減」的保護
 *
 * 任一份圖資同步失敗時以結束碼 1 結束。
 */
const FORCE_FLAG = '--force';
const FAILURE_EXIT_CODE = 1;

/** 這個行程只同步一次，不啟動定時排程（不論環境變數怎麼設定） */
function validateCliEnv(config: Record<string, unknown>): EnvironmentVariables {
  return validateEnv({ ...config, GEO_HAZARD_SYNC_ENABLED: 'false' });
}

@Module({ imports: [ConfigModule.forRoot({ isGlobal: true, validate: validateCliEnv }), GeoHazardModule] })
class SyncGeoHazardsModule {}

async function main(): Promise<void> {
  const app = await NestFactory.createApplicationContext(SyncGeoHazardsModule, { logger: ['log', 'warn', 'error'] });
  try {
    const results = await app.get(GeoHazardSyncService).syncAll({ isForced: process.argv.includes(FORCE_FLAG) });
    if (results.some((result) => result.outcome === GeoHazardSyncOutcome.FAILED)) process.exitCode = FAILURE_EXIT_CODE;
  } finally {
    await app.close();
  }
}

main().catch((error: unknown) => {
  new Logger('SyncGeoHazards').error(error instanceof Error ? (error.stack ?? error.message) : String(error));
  process.exitCode = FAILURE_EXIT_CODE;
});
