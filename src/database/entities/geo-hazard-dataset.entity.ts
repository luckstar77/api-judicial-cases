import { Column, Entity, Unique } from 'typeorm';
import { GeoHazardDatasetCode } from '../repositories/interfaces/geo-hazard.interface';
import { BaseEntity } from './base.entity';

/** 官方地質圖資的同步狀態，每份圖資一列（土壤液化潛勢、活動斷層） */
@Entity('geo_hazard_dataset')
@Unique('UQ_geo_hazard_dataset_code', ['code'])
export class GeoHazardDataset extends BaseEntity {
  @Column({ name: 'code', type: 'varchar', length: 40 })
  code: GeoHazardDatasetCode;

  @Column({ name: 'version', type: 'varchar', length: 200, nullable: true })
  version?: string;

  @Column({ name: 'content_hash', type: 'char', length: 64, nullable: true })
  contentHash?: string;

  @Column({ name: 'etag', type: 'varchar', length: 255, nullable: true })
  etag?: string;

  @Column({ name: 'source_url', type: 'varchar', length: 500, nullable: true })
  sourceUrl?: string;

  @Column({ name: 'feature_count', type: 'int', default: 0 })
  featureCount: number;

  @Column({ name: 'checked_at', type: 'timestamp', nullable: true })
  checkedAt?: Date;

  @Column({ name: 'data_changed_at', type: 'timestamp', nullable: true })
  dataChangedAt?: Date;

  @Column({ name: 'attempted_at', type: 'timestamp', nullable: true })
  attemptedAt?: Date;

  @Column({ name: 'failure_message', type: 'varchar', length: 1000, nullable: true })
  failureMessage?: string;
}
