import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EnvironmentVariables } from '../config/env.validation';
import { DatabaseService } from '../database/database.service';
import { describeError } from './error.util';
import { GEO_HAZARD_DATASET_CODES, GEO_HAZARD_DATASETS, SCHEDULER_STARTUP_DELAY_MS, SCHEDULER_TICK_MS } from './geo-hazard.constants';
import { GeoHazardSyncResult, GeoHazardSyncService } from './geo-hazard-sync.service';
import { isSyncDue } from './sync-schedule.util';

/**
 * 圖資自動更新：每小時檢查一次哪些圖資「到期」，到期才向官方確認。
 * 到期與否依資料庫裡的上次確認時間判斷，所以重新部署或重啟不會打亂週期，也不需要另外設定 crontab。
 */
@Injectable()
export class GeoHazardSchedulerService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(GeoHazardSchedulerService.name);
  private startupTimer?: NodeJS.Timeout;
  private tickTimer?: NodeJS.Timeout;
  private isRunning = false;

  constructor(
    private readonly config: ConfigService<EnvironmentVariables, true>,
    private readonly databaseService: DatabaseService,
    private readonly syncService: GeoHazardSyncService,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.get('GEO_HAZARD_SYNC_ENABLED', { infer: true })) {
      this.logger.log('geo hazard auto sync is disabled');
      return;
    }
    // unref：計時器不該讓行程無法結束
    this.startupTimer = setTimeout(() => void this.runDueSyncs(), SCHEDULER_STARTUP_DELAY_MS).unref();
    this.tickTimer = setInterval(() => void this.runDueSyncs(), SCHEDULER_TICK_MS).unref();
  }

  onModuleDestroy(): void {
    clearTimeout(this.startupTimer);
    clearInterval(this.tickTimer);
  }

  /** 同步所有到期的圖資；不會拋出例外，上一輪還沒跑完時直接略過 */
  async runDueSyncs(): Promise<GeoHazardSyncResult[]> {
    if (this.isRunning) return [];
    this.isRunning = true;
    try {
      const datasets = await this.databaseService.geoHazardRepository.findDatasets();
      const now = new Date();
      const results: GeoHazardSyncResult[] = [];
      for (const code of GEO_HAZARD_DATASET_CODES) {
        const dataset = datasets.find((candidate) => candidate.code === code);
        if (!isSyncDue(dataset, GEO_HAZARD_DATASETS[code].checkIntervalMs, now)) continue;
        results.push(await this.syncService.sync(code));
      }
      return results;
    } catch (error) {
      this.logger.error(`geo hazard scheduler run failed: ${describeError(error)}`);
      return [];
    } finally {
      this.isRunning = false;
    }
  }
}
