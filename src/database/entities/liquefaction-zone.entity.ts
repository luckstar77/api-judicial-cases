import { Column, Entity } from 'typeorm';
import { LiquefactionLevel, PolygonVO } from '../repositories/interfaces/geo-hazard.interface';
import { BaseEntity } from './base.entity';

/** 土壤液化潛勢範圍（官方圖資的副本，改版時整批換新） */
@Entity('liquefaction_zone')
export class LiquefactionZone extends BaseEntity {
  @Column({ name: 'level', type: 'varchar', length: 20 })
  level: LiquefactionLevel;

  @Column({ name: 'survey_year', type: 'varchar', length: 10, nullable: true })
  surveyYear?: string;

  /** WGS84 多邊形清單：[[外環, 洞, ...], ...]，座標為 [經度, 緯度] */
  @Column({ name: 'polygons', type: 'json' })
  polygons: PolygonVO[];
}
