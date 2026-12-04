import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { GeoHazardController } from './geo-hazard.controller';
import { GeoHazardSchedulerService } from './geo-hazard-scheduler.service';
import { GeoHazardService } from './geo-hazard.service';
import { GeoHazardSyncService } from './geo-hazard-sync.service';
import { ActiveFaultSource } from './sources/active-fault.source';
import { GeoHazardHttpService } from './sources/geo-hazard-http.service';
import { LiquefactionSource } from './sources/liquefaction.source';

/** 土壤液化潛勢與活動斷層：座標查詢 API，圖資自動向官方同步 */
@Module({
  imports: [DatabaseModule],
  controllers: [GeoHazardController],
  providers: [GeoHazardService, GeoHazardSyncService, GeoHazardSchedulerService, GeoHazardHttpService, LiquefactionSource, ActiveFaultSource],
  exports: [GeoHazardSyncService],
})
export class GeoHazardModule {}
