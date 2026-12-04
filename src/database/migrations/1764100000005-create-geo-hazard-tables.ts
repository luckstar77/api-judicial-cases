import { MigrationInterface, QueryRunner } from 'typeorm';

const BASE_COLUMNS = `
        \`created_at\` timestamp(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
        \`updated_at\` timestamp(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
        \`is_deleted\` tinyint(1) NOT NULL DEFAULT 0,
        PRIMARY KEY (\`id\`)`;
const TABLE_OPTIONS = 'ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci';

/**
 * 土壤液化潛勢與活動斷層圖資（官方開放資料的副本，由應用程式定期同步）。
 * 新表依 Cedars 規範：snake_case、單數表名、UUID 主鍵、created_at / updated_at / is_deleted。
 * 只新增資料表，舊版程式不會讀寫，可直接回退。
 */
export class CreateGeoHazardTables1764100000005 implements MigrationInterface {
  name = 'CreateGeoHazardTables1764100000005';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS \`geo_hazard_dataset\` (
        \`id\` varchar(36) NOT NULL,
        \`code\` varchar(40) NOT NULL,
        \`version\` varchar(200) DEFAULT NULL,
        \`content_hash\` char(64) DEFAULT NULL,
        \`etag\` varchar(255) DEFAULT NULL,
        \`source_url\` varchar(500) DEFAULT NULL,
        \`feature_count\` int NOT NULL DEFAULT 0,
        \`checked_at\` timestamp NULL DEFAULT NULL,
        \`data_changed_at\` timestamp NULL DEFAULT NULL,
        \`attempted_at\` timestamp NULL DEFAULT NULL,
        \`failure_message\` varchar(1000) DEFAULT NULL,${BASE_COLUMNS},
        UNIQUE KEY \`UQ_geo_hazard_dataset_code\` (\`code\`)
      ) ${TABLE_OPTIONS}`);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS \`liquefaction_zone\` (
        \`id\` varchar(36) NOT NULL,
        \`level\` varchar(20) NOT NULL,
        \`survey_year\` varchar(10) DEFAULT NULL,
        \`polygons\` json NOT NULL,${BASE_COLUMNS}
      ) ${TABLE_OPTIONS}`);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS \`active_fault\` (
        \`id\` varchar(36) NOT NULL,
        \`name\` varchar(100) NOT NULL,
        \`category\` varchar(20) NOT NULL,
        \`certainty\` varchar(20) NOT NULL,
        \`line_strings\` json NOT NULL,${BASE_COLUMNS}
      ) ${TABLE_OPTIONS}`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS `active_fault`');
    await queryRunner.query('DROP TABLE IF EXISTS `liquefaction_zone`');
    await queryRunner.query('DROP TABLE IF EXISTS `geo_hazard_dataset`');
  }
}
