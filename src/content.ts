/**
 * 全部游戏内容与数值。规则引擎只解释这里的数据，调平衡只改这个文件。
 */
import type {
  BuildingId, DoctrineId, Focus, ProjectId, Resource, TechId, Terrain, TribeId, UnitType, Yields,
} from './types.ts';

// ───────────────────────── 全局常数 ─────────────────────────

export const RULES = {
  days: 4,
  /** 末回合清晨，人类降落在静海 */
  lastTurn: 96,
  /** 着陆时刻的日下点经度：静海基地当地太阳高度约 10.8° */
  landingSubLon: 102.7,
  landing: { lat: 0.674, lon: 23.473 },
  /** 1969 年 4 月 2 日的那次月食，正好是头一个月日的正午。真实的只是半影食，游戏里加深成了全食，当作天黑的预演 */
  eclipses: [7],
  signalTurn: 72,

  cityGap: 3,
  baseCap: 20,
  /** 首都落成时带着的光。白天只带一点，存量看着涨起来；天黑才落脚的多带些，撑到头一个天亮 */
  startEnergy: { lit: 4, dark: 20 },
  /** 市中心格的保底产出 */
  center: { light: 3, prod: 3, water: 1 },
  baseHousing: 6,
  /** 每人口白天、夜里各耗多少光 */
  dayUpkeep: 1,
  nightUpkeep: 2,
  /** 入夜后整座城的固定取暖，与人口无关；熔岩管城市减半 */
  nightBase: 2,
  /** 黑暗中的格子产料打几折（舍去零头）。白天干活、夜里看星星，就是这一条逼出来的 */
  nightProd: 0.5,
  /** 醒着的城市夜里观星，智识倍率 */
  nightSci: 2,
  /** 永昼峰上的城没有黑夜，但太阳贴着地平线打转，背阴处随时能观星 */
  peakSci: 1.5,
  /** 智识加成：背面部族、守夜人、静默学派（背面城市翻倍） */
  farSci: 0.1,
  farEar: 4,
  vigilBonus: 0.15,
  schoolSci: 0.1,
  /** 「测天」项目里几份料换一份智 */
  stargazeRate: 3,
  /** 走到地标旁边得的智：头一个到的、晚到的 */
  landmark: { first: 5, later: 2 },
  /** 望星部第一次看见蓝星时得的智 */
  blueInsight: 40,
  /** 溢出的光折成料 */
  overflowToProd: 1 / 3,
  rushCost: 3,
  /** 正午：时角小于 45° */
  noonHour: 45,

  /** 光路每格的料：镜塔够得着的、要用铝缆的、要用超导索的 */
  linkCost: { relay: 4, alcable: 6, supercable: 8 },
  linkRepair: 3,
  linkSpan: { relay: 8, alcable: 12, supercable: 16 },

  /** 冻僵后每回合掉的生命；最低掉到 frostFloor，天亮了还能救回来 */
  frostDamage: 15,
  frostFloor: 10,
  /** 耀斑里晒着太阳又不在城里的，每回合掉多少生命 */
  flareDamage: 12,
  sunHeal: 10,
  cityHeal: 20,
  darkPenalty: 0.75,
  asleepDefense: 0.5,
  /** 城防 = (底数 + 每人口 + 每纪) × 建筑加成 + 驻军战力的一部分；醒着的城每回合按城防的几成开一炮；满血、每回合修回多少 */
  city: { base: 8, pop: 1.2, era: 4, garrison: 0.3, fire: 0.6, hp: 100, mend: 12, asleepMend: 5 },

  /** 无帆者每过一个月日添多少战力；打倒一个能夺回多少光 */
  wildGrow: 6,
  spoils: 8,

  /** 不耗光的军队：每座城一支，另加两支；再多出来的，每支每回合耗 2 光 */
  freeUnits: 2,
  unitUpkeep: 2,

  /** 光环闭合后要守几回合；掌握超导索的、信奉燃灯派的各省几回合 */
  ringHold: 12,
  cableSave: 3,
  lampSave: 3,
  /** 盟友的光路也能算进光环，但自己架的至少要占这个比例 */
  ringShare: 0.5,
  /** 只有南北纬这个度数以内的光路算进光环：两极的太阳本来就不落，绕着极点转一圈不算数 */
  ringLat: 60,
  /**
   * 谁眼看要赢，旁人就坐不住：光网绕过这个比例（自己架的至少占其中一半）、或造好了奔蓝舟，再过几回合，盟友逐个毁约，旁人逐个宣战。
   * 只有和他架着光路、交情最深的那一家会留下。
   */
  alarm: { coverage: 0.6, grace: 3, quit: 0.5, war: 0.3 },
  /** 城外这么近站着这么多支敌军，就算被围：盟友的光送不进来 */
  siege: { range: 2, units: 2 },
  /** 头一个月日谁也不许动手 */
  truce: 24,
  /** 征服：占住几座原始首都（自己的也算），守几回合 */
  capitals: { need: 3, hold: 5 },
  /** 发射奔蓝舟会清空全国的光，光网里至少要有这么多 */
  arkEnergy: 240,
  /** 飞行途中举国熄灯：全国冬眠，投射器所在的城失守，舟也就回不去了 */
  arkFlight: 8,
  concealCost: 60,
  /** 收到信号后，请盟友把一座正面的城伪装起来要送去多少光；睡着的也算，天亮会醒 */
  hushCost: 20,

  /** 信奉昼夜商盟时，盟约除了免去首都的夜耗，还给其余每座天黑的城几光 */
  leagueLight: 3,
  peaceCooldown: 10,
  /** 每派出一支拓荒队，下一支贵多少料 */
  settlerStep: 8,
  /** 赠光之后，同一家要过几回合才肯再收 */
  giftCooldown: 8,

  /** 比灯火时怎么算分：每人口、每座城、每项科技、每座奇观、每处地标、光网满圈、每座夺来的首都 */
  score: { pop: 2, city: 4, tech: 5, wonder: 12, landmark: 2, ring: 60, capital: 20 },
} as const;

/**
 * 头顶上的真事。回合与真实日期一一对应（见 engine/sun.ts 的 dateOf）：
 * 阿波罗 8 号绕月十圈，在开局前三个月日离开；阿波罗 10 号绕了三十一圈，登月舱压到十几公里高又回去；
 * 月球 15 号抢先入轨；阿波罗 11 号在最后一回合落下来。
 */
export const SKY: { turn: number; text: string }[] = [
  { turn: 1, text: '三个月日以前，一个亮点绕着月亮转了十圈，又走了。老人们说，没见过这么守时的星星' },
  { turn: 48, text: '亮点又来了。这回分出一个小的，压得很低，像在数我们的坑' },
  { turn: 50, text: '两个亮点重新抱在一起，绕满三十一圈，走了' },
  { turn: 93, text: '蓝星的边缘亮了一下，有东西升起来了' },
  { turn: 94, text: '一个亮点先到了，正绕着我们转。它不是大家在等的那一个' },
  { turn: 95, text: '第二个亮点慢下来，也开始转圈。来客到门口了' },
];

export const ERAS = ['拾石纪', '聚光纪', '真空纪', '电磁纪', '蓝星纪'] as const;
/** 四个月日，四幕 */
export const ACTS = ['扎营', '接力', '合围', '来客'] as const;

// ───────────────────────── 地形与资源 ─────────────────────────

const y = (light: number, prod: number, water: number, sci = 0): Yields => ({ light, prod, water, sci });

export interface TerrainDef { name: string; yields: Yields; move: number; def: number; desc: string }
export const TERRAIN: Record<Terrain, TerrainDef> = {
  m: { name: '月海', yields: y(4, 1, 0), move: 1, def: 0, desc: '古老熔岩铺成的平原。平坦、好走、晒得足。' },
  h: { name: '高地', yields: y(2, 2, 0), move: 2, def: 0.1, desc: '坑坑洼洼的浅色古老地壳，富含铝。' },
  r: { name: '山脊', yields: y(3, 1, 0), move: 3, def: 0.3, desc: '坑缘与山脉。太阳早来一步、晚走一步，易守难攻。' },
  b: { name: '坑底', yields: y(2, 1, 1), move: 1, def: 0, desc: '盆地与坑底，挥发分愿意在这里停留。' },
  p: { name: '永夜坑', yields: y(0, 1, 1), move: 2, def: 0.1, desc: '太阳从未到过的坑底，冷得能留住几十亿年的冰。' },
  e: { name: '永昼峰', yields: y(4, 1, 0), move: 3, def: 0.3, desc: '极区高处的山脊，太阳几乎从不落下。在此建城，背阴处随时能观星。' },
};

export interface ResourceDef {
  name: string; bonus: Yields; tech: TechId | null; desc: string;
  /** 产出是否昼夜不停 */
  steady?: boolean;
  /** 是否为虚构生物 */
  fiction?: boolean;
}
export const RESOURCE: Record<Resource, ResourceDef> = {
  i: { name: '水冰', bonus: y(0, 0, 3), tech: 'icecut', desc: '永夜坑底的冰。' },
  l: { name: '晶苔', bonus: y(1, 0, 2), tech: 'moss', desc: '紫黑色的晶状地衣，能吃，也能榨油。', fiction: true },
  a: { name: '气囊果', bonus: y(0, 0, 1), tech: 'moss', desc: '活的气罐。本城造出的队伍体光上限 +3。', fiction: true },
  v: { name: '地热裂隙', bonus: y(4, 0, 1), tech: 'listen', desc: '岩缝里的余温养着一群盲眼管虫。昼夜都有热。', steady: true },
  t: { name: '熔岩管', bonus: y(0, 0, 0), tech: null, desc: '天然的地下长廊。在此建城：夜耗减半、人口上限 +3、城防 +30%。' },
  f: { name: '陨铁', bonus: y(0, 2, 0), tech: 'coldweld', desc: '从天上掉下来、几十亿年几乎没生过锈的铁。' },
  g: { name: '冲击玻璃', bonus: y(0, 1, 0, 1), tech: 'mirror', desc: '撞击与火山喷泉留下的玻璃。能磨镜子。' },
  T: { name: '钛铁矿', bonus: y(0, 3, 0), tech: 'titanium', desc: '让月海发蓝的矿物。太阳风把氦三也埋在里面。' },
  K: { name: '克里普岩', bonus: y(0, 1, 0, 2), tech: 'valve', desc: '钾、稀土、磷，以及会自己发热的钍。' },
};

// ───────────────────────── 科技 ─────────────────────────

export interface TechDef { name: string; era: number; cost: number; pre: TechId[]; quote: string; note?: string }
export const TECH: Record<TechId, TechDef> = {
  knap: { name: '敲石', era: 0, cost: 10, pre: [], quote: '石头不会跑，它只是需要被说服。' },
  moss: { name: '苔圃', era: 0, cost: 15, pre: [], quote: '它长得很慢。好在白天有半个月那么长。', note: '可利用晶苔与气囊果' },
  coldweld: { name: '冷锻冷焊', era: 0, cost: 20, pre: [], quote: '把两块亮铁贴在一起，别松手。好了，现在是一块了。', note: '可利用陨铁' },
  icecut: { name: '凿冰', era: 0, cost: 26, pre: [], quote: '坑底的寒气从不上来，所以得有人下去。', note: '可利用水冰' },
  relay: { name: '镜塔', era: 0, cost: 40, pre: ['coldweld'], quote: '第一座塔看见太阳，最后一座塔看见第一座塔。', note: `可架设光路（跨度 ${RULES.linkSpan.relay} 格）` },

  listen: { name: '地听', era: 1, cost: 55, pre: [], quote: '在这里喊叫没有用。但大地会替你传话，而且要说很久。', note: '可利用地热裂隙' },
  mirror: { name: '磨镜', era: 1, cost: 65, pre: ['coldweld'], quote: '太阳太大方了，光洒得到处都是。我们只是请它专心一点。', note: '可利用冲击玻璃' },
  sinter: { name: '月壤烧结', era: 1, cost: 100, pre: ['mirror'], quote: '灰变成了砖，砖记住了白天。' },
  gnomon: { name: '日晷', era: 1, cost: 60, pre: [], quote: '影子不会说谎，它只是走得慢。' },
  fiber: { name: '玄武岩纤维', era: 1, cost: 110, pre: ['mirror'], quote: '能把山拧成绳子的人，就不怕断。' },

  airlock: { name: '气闸', era: 2, cost: 145, pre: ['sinter'], quote: '谁管门，谁就是领主。' },
  pyrolysis: { name: '真空热解', era: 2, cost: 240, pre: ['sinter'], quote: '石头里有将近一半是气。把气赶走，剩下的才是金属。' },
  flywheel: { name: '飞轮', era: 2, cost: 190, pre: ['fiber'], quote: '没有风来拦它，它就一直转，转到你想起它为止。' },
  valve: { name: '敞口电子管', era: 2, cost: 220, pre: ['gnomon', 'fiber'], quote: '听说在别处，真空要装在玻璃泡里卖。', note: '可利用克里普岩' },
  deposit: { name: '真空蒸镀', era: 2, cost: 250, pre: ['pyrolysis'], quote: '让铝像雾一样飘过去，落下来就是镜子。' },

  alcable: { name: '铝缆', era: 3, cost: 360, pre: ['pyrolysis', 'relay'], quote: '高地的白石头里，睡着一条银色的河。', note: `光路跨度增至 ${RULES.linkSpan.alcable} 格` },
  rail: { name: '电磁轨道', era: 3, cost: 510, pre: ['flywheel', 'valve'], quote: '掷石手的梦想：一块再也不落回来的石头。' },
  thorium: { name: '钍堆', era: 3, cost: 495, pre: ['valve', 'pyrolysis'], quote: '有一种石头自己会发热。放够多在一起，它们就聊个没完。' },
  radio: { name: '射电天文', era: 3, cost: 450, pre: ['valve', 'deposit'], quote: '把耳朵背对那颗蓝星，才听得见别的星星。' },
  titanium: { name: '钛冶', era: 3, cost: 540, pre: ['pyrolysis', 'airlock'], quote: '静海为什么发蓝？因为它在等我们。', note: '可利用钛铁矿' },

  supercable: { name: '超导索', era: 4, cost: 680, pre: ['alcable', 'thorium'], quote: '在永夜的坑底，电流找到了一条不收过路费的路。', note: `光路跨度增至 ${RULES.linkSpan.supercable} 格；光环少守 ${RULES.cableSave} 回合` },
  massdriver: { name: '质量投射器', era: 4, cost: 700, pre: ['rail'], quote: '每秒二点四公里。跑得比这快，就不必回来了。' },
  hull: { name: '加压舱', era: 4, cost: 720, pre: ['titanium'], quote: '为了登上一颗裹满毒气的星球，我们发明了一个把自己关起来的罐子。' },
  helium3: { name: '氦三聚变', era: 4, cost: 800, pre: ['thorium', 'titanium'], quote: '太阳把火种一粒一粒埋进灰里，埋了四十亿年。' },
  conceal: { name: '掩光术', era: 4, cost: 560, pre: ['radio'], quote: '最高明的灯，是让人以为这里从来没有灯。', note: '「伪装」造价减半' },
};
export const TECH_IDS = Object.keys(TECH) as TechId[];
/** 进入各纪需要掌握上一纪的科技数 */
export const ERA_GATE = [0, 3, 3, 3, 4] as const;

// ───────────────────────── 建筑 ─────────────────────────

export interface Effects {
  /** 储光容量 */
  cap?: number;
  /** 恒定光（冬眠时也有） */
  steadyLight?: number;
  /** 受光时的光 */
  dayLight?: number;
  prod?: number;
  /** 受光时的料，正午翻倍 */
  mirrorProd?: number;
  prodPct?: number;
  water?: number;
  sci?: number;
  sciPct?: number;
  housing?: number;
  /** 每人口夜耗减免 */
  nightSave?: number;
  defense?: number;
  hp?: number;
  vision?: number;
  unitDiscount?: number;
}
export interface BuildingDef {
  name: string; tech: TechId; cost: number; fx: Effects; desc: string;
  needs?: Resource; wonder?: boolean; far?: boolean;
  /** 需要城市范围内有某种地形或本格资源 */
  site?: 'peak' | 'tube';
}
export const BUILDING: Record<BuildingId, BuildingDef> = {
  stones: { name: '热石堆', tech: 'knap', cost: 25, fx: { cap: 30 }, desc: '白天晒烫，夜里抱着睡。' },
  mosscellar: { name: '苔窖', tech: 'moss', cost: 30, fx: { water: 2 }, desc: '在暗处慢慢养苔。' },
  anvil: { name: '冷砧', tech: 'coldweld', cost: 34, fx: { prod: 2 }, desc: '不用火的铁匠铺。' },
  icehouse: { name: '冰窖', tech: 'icecut', cost: 34, fx: { water: 1, housing: 2 }, desc: '存水，也存人。' },
  earstone: { name: '听石', tech: 'listen', cost: 28, fx: { sci: 1, defense: 0.25, vision: 2 }, desc: '把脸贴上去，能听见两格外的脚步。' },

  heliostat: { name: '聚光坛', tech: 'mirror', cost: 50, fx: { mirrorProd: 3 }, desc: '白天料 +3，正午翻倍。小帆人没有火，只有这个。' },
  heatcellar: { name: '蓄热窖', tech: 'sinter', cost: 65, fx: { cap: 50 }, desc: '用烧结月壤把正午留到半夜。' },
  walls: { name: '烧结墙', tech: 'sinter', cost: 45, fx: { defense: 0.5, hp: 50 }, desc: '灰做的城墙，和石头一样硬。' },
  gnomontower: { name: '晷台', tech: 'gnomon', cost: 45, fx: { sci: 3 }, desc: '白天量影子，夜里量星星。' },
  fiberworks: { name: '纤维工坊', tech: 'fiber', cost: 48, fx: { housing: 2, unitDiscount: 0.15 }, desc: '石头纺的绳、布和帆。' },

  deephome: { name: '深居', tech: 'airlock', cost: 75, fx: { housing: 4, nightSave: 0.75 }, desc: '挖到一米以下，那里不分昼夜。' },
  pyrotower: { name: '热解塔', tech: 'pyrolysis', cost: 95, fx: { prodPct: 0.25, mirrorProd: 2 }, desc: '把石头里的氧赶出去。' },
  flywheelvault: { name: '飞轮库', tech: 'flywheel', cost: 105, fx: { cap: 100 }, desc: '几十只大轮子在真空里安静地转。' },
  comphall: { name: '演算所', tech: 'valve', cost: 95, fx: { sci: 4, sciPct: 0.2 }, desc: '敞着口的电子管排满整面岩壁，像发光的苔。' },
  pvfield: { name: '光伏场', tech: 'deposit', cost: 90, fx: { dayLight: 8 }, desc: '一片铺在月壤上的人造背帆。' },

  railworks: { name: '磁轨工场', tech: 'rail', cost: 150, fx: { prodPct: 0.3 }, desc: '货物不走路，货物飞过去。' },
  thoriumpile: { name: '钍堆', tech: 'thorium', cost: 160, needs: 'K', fx: { steadyLight: 16 }, desc: '不看太阳脸色的热源。' },
  radioear: { name: '寂静之耳', tech: 'radio', cost: 150, fx: { sci: 4 }, far: true, desc: '最好建在月球背面，那里听不见蓝星的嘈杂。' },
  fusionheart: { name: '聚变心', tech: 'helium3', cost: 260, needs: 'T', fx: { steadyLight: 45 }, desc: '一颗关在磁场里的小太阳。' },
  massdriver: { name: '质量投射器', tech: 'massdriver', cost: 300, needs: 'T', fx: {}, desc: '几百公里长的加速轨。「奔蓝」的起点。' },

  w_firstmirror: { name: '第一面镜', tech: 'mirror', cost: 130, wonder: true, fx: { mirrorProd: 4, sci: 2 }, desc: '奇观。全月第一面磨到能照见自己的镜子。' },
  w_greatgnomon: { name: '巨晷', tech: 'gnomon', cost: 130, wonder: true, fx: { sci: 4, sciPct: 0.2 }, desc: '奇观。一座山那么高的指针，影子扫过半片海。' },
  w_lighthouse: { name: '永昼灯塔', tech: 'relay', cost: 170, wonder: true, site: 'peak', fx: { steadyLight: 14 }, desc: '奇观。城市范围内须有永昼峰。站在这盏灯下，看得见下一盏。' },
  w_undercity: { name: '地下长城', tech: 'airlock', cost: 220, wonder: true, site: 'tube', fx: { housing: 6, defense: 0.5, nightSave: 1 }, desc: '奇观。须建在熔岩管城市。一座从不见天日、也从不熄灯的城。' },
  w_echohall: { name: '回声厅', tech: 'valve', cost: 230, wonder: true, fx: { sci: 8 }, desc: '奇观。敲一下，隔着半个月亮的朋友都听得见。' },
};
export const BUILDING_IDS = Object.keys(BUILDING) as BuildingId[];

// ───────────────────────── 单位 ─────────────────────────

export interface UnitDef {
  name: string; cost: number; move: number; charge: number;
  str: number; ranged?: number; range?: number;
  tech?: TechId; needs?: Resource; desc: string;
  civilian?: boolean; leap?: boolean; nightborn?: boolean;
  /** 黑暗中的远程战力（镜阵没有太阳就只是一堆镜子） */
  darkRanged?: number;
  vision: number;
  /** 对城市的伤害倍率 */
  siege?: number;
}
export const UNIT: Record<UnitType, UnitDef> = {
  settler: { name: '拓荒队', cost: 30, move: 2, charge: 8, str: 0, civilian: true, vision: 2, desc: '背着整个家走路。可建立城市。' },
  scout: { name: '斥候', cost: 14, move: 3, charge: 10, str: 8, vision: 3, desc: '腿长，话少，走得远。' },
  slinger: { name: '掷石手', cost: 18, move: 2, charge: 6, str: 10, ranged: 14, range: 2, vision: 2, tech: 'knap', desc: '六分之一的重力，六倍的射程。' },
  ironguard: { name: '陨铁卫', cost: 32, move: 2, charge: 6, str: 22, vision: 2, tech: 'coldweld', needs: 'f', desc: '披着天上掉下来的铁。' },
  leaper: { name: '跃击兵', cost: 46, move: 4, charge: 7, str: 25, vision: 2, tech: 'fiber', leap: true, desc: '一跳三十步，不在乎脚下是山是坑。' },
  mirrorarray: { name: '镜阵', cost: 72, move: 2, charge: 5, str: 12, ranged: 40, range: 2, darkRanged: 8, siege: 1.5, vision: 2, tech: 'pyrolysis', needs: 'g', desc: '白天是攻城利器，夜里是一堆镜子。' },
  flywheelcar: { name: '飞轮车', cost: 82, move: 4, charge: 14, str: 38, vision: 2, tech: 'flywheel', nightborn: true, desc: '自带动力，摸黑打仗不打折。体光耗尽照样会冻僵。' },
  railgun: { name: '轨炮', cost: 135, move: 2, charge: 8, str: 20, ranged: 58, range: 3, siege: 1.3, vision: 2, tech: 'rail', desc: '打得很远，远到看不清打中了谁。' },
  titanguard: { name: '钛甲卫', cost: 125, move: 3, charge: 10, str: 54, vision: 2, tech: 'titanium', needs: 'T', desc: '静海的蓝石头，炼出来是灰的。' },
  nightwalker: { name: '无帆者', cost: 0, move: 2, charge: 99, str: 11, vision: 3, nightborn: true, desc: '没有背帆的同类。只在黑暗里出现，来偷光。' },
};
export const UNIT_IDS = (Object.keys(UNIT) as UnitType[]).filter((u) => u !== 'nightwalker');

export const PROJECT: Record<ProjectId, { name: string; cost: number; desc: string; tech?: TechId }> = {
  storelight: { name: '聚能', cost: 0, desc: '持续项目：把料换成光（1:1），存进光网。存满了就是白忙。' },
  stargaze: { name: '测天', cost: 0, desc: '持续项目：把料换成智（3:1），夜里不翻倍。' },
  ark: { name: '奔蓝舟', cost: 480, tech: 'hull', desc: `加压的罐子、降落伞，外加一位抽签抽输了的船长。须在有质量投射器的城市建造，最迟第 ${RULES.lastTurn - RULES.arkFlight} 回合发射。` },
  conceal: { name: '伪装', cost: 60, desc: '把整座城埋进月壤色里。为「大静默」做准备。' },
};

// ───────────────────────── 信条 ─────────────────────────

export interface DoctrineDef { name: string; era: number; desc: string }
export const DOCTRINE: Record<DoctrineId, DoctrineDef> = {
  mirrorpriests: { name: '圣镜祭司', era: 1, desc: '聚光坛与第一面镜各 +2 智' },
  airlocklords: { name: '气闸领主', era: 1, desc: '冬眠时城防不再减半，所有城市人口上限 +1' },
  sunchasers: { name: '逐日游团', era: 1, desc: '拓荒队造价 −30%，队伍在日照下移动 +1' },
  vigilants: { name: '守夜人', era: 2, desc: '夜里醒着的城市，料与智 +15%' },
  guilds: { name: '行会', era: 2, desc: '建筑造价 −20%' },
  nightraiders: { name: '夜袭团', era: 2, desc: '黑暗中的队伍战力 +30%，不再打折；体光上限 +3' },
  daynightleague: { name: '昼夜商盟', era: 3, desc: '盟友亮着时，首都以外每座天黑的城也得 3 光；别的部族更愿意亲近' },
  silentschool: { name: '静默学派', era: 3, desc: '全国智识 +10%，背面城市再 +10%' },
  greatworks: { name: '大工程局', era: 3, desc: '光路造价 −40%，奇观与质量投射器造价 −20%' },
  lampbearers: { name: '燃灯派', era: 4, desc: `光环少守 ${RULES.lampSave} 回合，光路被剪断后 1 回合即修复` },
  bluegazers: { name: '望蓝派', era: 4, desc: '奔蓝舟与质量投射器造价 −30%' },
  lampdimmers: { name: '掩灯派', era: 4, desc: '「伪装」造价再减半，城防 +50%' },
};
export const DOCTRINE_IDS = Object.keys(DOCTRINE) as DoctrineId[];

// ───────────────────────── 部族 ─────────────────────────

export interface TribeDef {
  name: string; home: string; leader: string; trait: string; traitDesc: string;
  color: string; ink: string; hard: string; blurb: string; cities: string[];
  greet: string; angry: string; pact: string; refuse: string;
  /** 除敲石外，开局就会的科技 */
  opens?: TechId;
  /** 电脑性格：扩张、好战、科研 0..1；edge 是产出的微调，抵消出生地的优劣；goals 是各条胜利之路的权重，每局按种子抽一条 */
  ai: { expand: number; war: number; sci: number; edge: number; goals: Partial<Record<Goal, number>> };
}
export type Goal = 'ring' | 'ark' | 'conquest';
export const TRIBES: TribeId[] = ['tranq', 'proc', 'south', 'far'];
export const TRIBE: Record<TribeId, TribeDef> = {
  tranq: {
    name: '逐日部', home: '静海', leader: '追影', hard: '易',
    trait: '逐日', traitDesc: '队伍在日照下移动 +1；拓荒队造价 −25%',
    color: '#e2672a', ink: '#ffffff',
    blurb: '开局即是日出。脚下是平坦好走的月海，跑得快一点，太阳就不会下山。',
    cities: ['晨曦', '静水', '橙土', '追影', '朝发', '平澜', '日脚', '暖砂', '东岸', '迎光', '长跑', '启明'],
    greet: '你们也在追太阳吗？跟得上就一起跑。', angry: '你挡住了我们的光。', pact: '你那边天黑的时候，我这边正亮着。成交。', refuse: '跑得太慢的人，我们不等。',
    ai: { expand: 0.9, war: 0.4, sci: 0.5, edge: 1.081, goals: { ring: 0.6, ark: 0.2, conquest: 0.2 } },
  },
  proc: {
    name: '穴居部', home: '风暴洋', leader: '深息', hard: '中',
    trait: '深眠', traitDesc: '冬眠的城市仍有一半产出；所有城市储光上限 +10',
    color: '#1f9e7a', ink: '#ffffff',
    blurb: '在熔岩管里醒来，离天亮还有四个回合。没关系，他们最擅长的就是睡觉。',
    cities: ['深息', '回声', '暗河', '垂石', '安眠', '风暴口', '灯芯', '厚土', '窖底', '长眠', '石肺', '地脉'],
    greet: '说话轻一点。整片风暴洋都听得见。', angry: '你把我们吵醒了。', pact: '你守上半夜，我守下半夜。', refuse: '困了。改天再说。',
    ai: { expand: 0.6, war: 0.6, sci: 0.4, edge: 0.881, goals: { conquest: 0.5, ark: 0.1, ring: 0.4 } },
  },
  south: {
    name: '守峰部', home: '南极', leader: '长明', hard: '中',
    trait: '守峰', traitDesc: '开局就会「凿冰」；永昼峰光 +2，水冰水 +2', opens: 'icecut',
    color: '#2f7fd0', ink: '#ffffff',
    blurb: '一边是永远不落的太阳，一边是永远不化的冰。地方小了点，但什么都不缺。',
    cities: ['长明', '冰檐', '环峰', '不昏', '霜阶', '寒井', '守一', '白脊', '极冠', '冬至', '灯山', '冰镜'],
    greet: '这里没有夜晚，所以也没有客房。', angry: '离开冰。', pact: '我们的灯一直亮着，分你一点也无妨。', refuse: '山顶很窄，站不下两个人。',
    ai: { expand: 0.6, war: 0.3, sci: 0.7, edge: 1.181, goals: { ring: 0.5, ark: 0.5 } },
  },
  far: {
    name: '望星部', home: '背面', leader: '朔望', hard: '难',
    trait: '静听', traitDesc: `全国智识 +10%；第一次看见蓝星时顿悟，得 ${RULES.blueInsight} 智`,
    color: '#8f5fd1', ink: '#ffffff',
    blurb: '四回合后就是日落。这里的夜最黑、路最难走，但也没有哪里的星星比这里更多。',
    cities: ['望舒', '群星', '无晨', '静听', '独醒', '天漏', '星槎', '背灯', '远岸', '朔夜', '数星', '幽明'],
    greet: '你们说天上有一颗蓝色的星？我们从没见过。', angry: '你们太吵了，星星都躲起来了。', pact: '隔着整个月亮的人，才最懂彼此的夜晚。', refuse: '我们在听。请安静。',
    ai: { expand: 0.6, war: 0.25, sci: 0.95, edge: 1.027, goals: { ark: 0.5, ring: 0.5 } },
  },
};

export const FOCUS: Record<Focus, { name: string; w: Yields }> = {
  balanced: { name: '均衡', w: y(1, 1.15, 1.2, 1.1) },
  light: { name: '蓄光', w: y(2.4, 0.8, 0.8, 0.8) },
  prod: { name: '劳作', w: y(0.8, 2.4, 0.8, 0.8) },
  water: { name: '生长', w: y(0.8, 0.8, 2.6, 0.8) },
  sci: { name: '求知', w: y(0.8, 0.8, 0.8, 2.6) },
};

export const YIELD_NAME: Record<keyof Yields, string> = { light: '光', prod: '料', water: '水', sci: '智' };

/** ai 为电脑产出倍率，wild 为无帆者密度，war 为电脑宣战意愿，peace 之前电脑不会先动手，pace 是一心合环的电脑每几回合多要一座城 */
export const DIFFICULTY = [
  { name: '初升', ai: 0.7, wild: 0.6, war: 0.4, peace: 42, pace: 8, desc: '对手慢吞吞，也不爱动手，无帆者稀少' },
  { name: '当空', ai: 1.0, wild: 1.0, war: 1, peace: 26, pace: 6.5, desc: '势均力敌' },
  { name: '长夜', ai: 1.25, wild: 1.5, war: 1.4, peace: 25, pace: 5.5, desc: '对手产出多出约三成，更好战，无帆者成群' },
] as const;
