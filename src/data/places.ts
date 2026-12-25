/** 按格子查询真实地点。 */
import { MOON, type Landmark, type ResourceSite } from './moon.ts';

export const LANDMARK_AT: ReadonlyMap<number, Landmark> = new Map(MOON.landmarks.map((l) => [l.tile, l]));
/** 该格资源对应的真实地点；虚构生物与按丰度布置的矿没有条目 */
export const SITE_AT: ReadonlyMap<number, ResourceSite> = new Map(MOON.resourceSites.map((r) => [r.tile, r]));
/** 为平衡而补的资源点 */
export const FILLER: ReadonlySet<number> = new Set(MOON.filler);
