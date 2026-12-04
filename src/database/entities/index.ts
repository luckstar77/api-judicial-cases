import { ActiveFault } from './active-fault.entity';
import { Case } from './case.entity';
import { CaseComment } from './case-comment.entity';
import { CaseLike } from './case-like.entity';
import { GeoHazardDataset } from './geo-hazard-dataset.entity';
import { Judgment } from './judgment.entity';
import { JudgmentComment } from './judgment-comment.entity';
import { JudgmentLike } from './judgment-like.entity';
import { LiquefactionZone } from './liquefaction-zone.entity';
import { User } from './user.entity';

export { ActiveFault, Case, CaseComment, CaseLike, GeoHazardDataset, Judgment, JudgmentComment, JudgmentLike, LiquefactionZone, User };

export const ENTITIES = [User, Judgment, JudgmentComment, JudgmentLike, Case, CaseComment, CaseLike, GeoHazardDataset, LiquefactionZone, ActiveFault];
