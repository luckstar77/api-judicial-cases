import { Column, Entity } from 'typeorm';
import { ActiveFaultCategory, ActiveFaultCertainty, LineVO } from '../repositories/interfaces/geo-hazard.interface';
import { BaseEntity } from './base.entity';

/** 活動斷層的一段斷層跡（官方圖資的副本，改版時整批換新）；同一條斷層會有多段 */
@Entity('active_fault')
export class ActiveFault extends BaseEntity {
  @Column({ name: 'name', type: 'varchar', length: 100 })
  name: string;

  @Column({ name: 'category', type: 'varchar', length: 20 })
  category: ActiveFaultCategory;

  @Column({ name: 'certainty', type: 'varchar', length: 20 })
  certainty: ActiveFaultCertainty;

  /** WGS84 折線清單，座標為 [經度, 緯度] */
  @Column({ name: 'line_strings', type: 'json' })
  lineStrings: LineVO[];
}
