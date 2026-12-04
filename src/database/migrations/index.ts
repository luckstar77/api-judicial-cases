import { BaselineSchema1764100000000 } from './1764100000000-baseline-schema';
import { FixCaseEngagementKeys1764100000001 } from './1764100000001-fix-case-engagement-keys';
import { AddSearchIndexes1764100000002 } from './1764100000002-add-search-indexes';
import { WidenUserIp1764100000003 } from './1764100000003-widen-user-ip';
import { AddUserTokenVersion1764100000004 } from './1764100000004-add-user-token-version';
import { CreateGeoHazardTables1764100000005 } from './1764100000005-create-geo-hazard-tables';

export const MIGRATIONS = [
  BaselineSchema1764100000000,
  FixCaseEngagementKeys1764100000001,
  AddSearchIndexes1764100000002,
  WidenUserIp1764100000003,
  AddUserTokenVersion1764100000004,
  CreateGeoHazardTables1764100000005,
];
