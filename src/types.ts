/**
 * 游戏状态的类型定义。
 *
 * GameState 是纯 JSON：可以直接序列化存档、跨版本热更新恢复、在 Node 里无头对局。
 * 唯一的写入口是 engine/actions.ts 的 act() 与 engine/turn.ts 的 endTurn()。
 */

export type TribeId = 'tranq' | 'proc' | 'south' | 'far';

/** m 月海 h 高地 r 山脊 b 坑底 p 永夜坑 e 永昼峰 */
export type Terrain = 'm' | 'h' | 'r' | 'b' | 'p' | 'e';

/** i 水冰 l 晶苔 a 气囊果 v 地热裂隙 t 熔岩管 f 陨铁 g 冲击玻璃 T 钛铁矿 K 克里普岩 */
export type Resource = 'i' | 'l' | 'a' | 'v' | 't' | 'f' | 'g' | 'T' | 'K';

/** 四种产出：光、料、水、智 */
export interface Yields {
  light: number;
  prod: number;
  water: number;
  sci: number;
}

export type TechId =
  | 'knap' | 'moss' | 'coldweld' | 'icecut' | 'listen'
  | 'mirror' | 'sinter' | 'gnomon' | 'relay' | 'fiber'
  | 'airlock' | 'pyrolysis' | 'flywheel' | 'valve' | 'deposit'
  | 'alcable' | 'rail' | 'thorium' | 'radio' | 'titanium'
  | 'supercable' | 'massdriver' | 'hull' | 'helium3' | 'conceal';

export type BuildingId =
  | 'stones' | 'mosscellar' | 'anvil' | 'icehouse' | 'earstone'
  | 'heliostat' | 'heatcellar' | 'walls' | 'gnomontower' | 'fiberworks'
  | 'deephome' | 'pyrotower' | 'flywheelvault' | 'comphall' | 'pvfield'
  | 'railworks' | 'thoriumpile' | 'radioear' | 'fusionheart' | 'massdriver'
  // 奇观（全月唯一）
  | 'w_firstmirror' | 'w_greatgnomon' | 'w_lighthouse' | 'w_undercity' | 'w_echohall';

export type UnitType =
  | 'settler' | 'scout' | 'slinger' | 'ironguard' | 'leaper'
  | 'mirrorarray' | 'flywheelcar' | 'railgun' | 'titanguard'
  | 'nightwalker';

export type ProjectId = 'storelight' | 'stargaze' | 'ark' | 'conceal';

export type DoctrineId =
  | 'mirrorpriests' | 'airlocklords' | 'sunchasers'
  | 'vigilants' | 'guilds' | 'nightraiders'
  | 'daynightleague' | 'silentschool' | 'greatworks'
  | 'lampbearers' | 'bluegazers' | 'lampdimmers';

export type Focus = 'balanced' | 'light' | 'prod' | 'water' | 'sci';

export type BuildItem =
  | { k: 'unit'; id: UnitType }
  | { k: 'building'; id: BuildingId }
  | { k: 'link'; to: number }
  | { k: 'project'; id: ProjectId };

export interface Unit {
  id: number;
  type: UnitType;
  /** 所属文明下标；无帆者为 WILD */
  civ: number;
  tile: number;
  hp: number;
  mp: number;
  /** 体光：黑暗中每回合消耗 1，归零冻僵 */
  charge: number;
  /** 造出它的城市有气囊果：体光上限 +3 */
  gourd: boolean;
  /** 原地驻守的回合数，提供防御加成 */
  dug: number;
  /** 玩家下达的待命/长途指令 */
  order: 'none' | 'sleep' | 'fortify' | 'goto' | 'explore' | 'cut';
  goto: number;
  /** 正在剪光路时，剪断的那一回合 */
  due?: number;
}

/** 无帆者的阵营号 */
export const WILD = 9;

export interface City {
  id: number;
  name: string;
  civ: number;
  /** 若是某文明的原始首都，记下那个文明的下标，否则 -1 */
  capitalOf: number;
  tile: number;
  pop: number;
  water: number;
  energy: number;
  hp: number;
  buildings: BuildingId[];
  item: BuildItem | null;
  queue: BuildItem[];
  /** 已投入当前项目的料 */
  stock: number;
  focus: Focus;
  vigil: boolean;
  awake: boolean;
  /** 这一夜已经报过睡下了 */
  dozed?: boolean;
  worked: number[];
  /** 最近一次结算时留在城里观星、汲霜的人数，供界面显示 */
  stars: number;
  frost: number;
  concealed: boolean;
  founded: number;
  /** 最近一次结算的净产出，供界面显示 */
  last: Yields;
}

export interface Link {
  id: number;
  civ: number;
  a: number;
  b: number;
  /** 从 a 城到 b 城逐格的路径（含两端） */
  path: number[];
  /** 被剪断的格子与可修复的回合；-1 表示完好 */
  cutTile: number;
  cutUntil: number;
}

export interface Relation {
  met: boolean;
  war: boolean;
  covenant: boolean;
  /** 状态最近一次变化的回合，用于冷却 */
  since: number;
}

export interface Civ {
  id: number;
  tribe: TribeId;
  human: boolean;
  alive: boolean;
  techs: TechId[];
  research: TechId | null;
  /** 玩家点了远处的科技时，沿途待研究的队列 */
  plan: TechId[];
  /** 当前科技已累计的智识 */
  insight: number;
  doctrines: DoctrineId[];
  /** 已探索格子位图（每 32 格一个整数） */
  explored: number[];
  /** 发现过的地标 id */
  landmarks: string[];
  settlersBuilt: number;
  /** 对其他文明的态度 -100..100，仅电脑使用 */
  attitude: number[];
  /** 光环此刻是否闭合；已守住的回合数，断开时逐回合倒退 */
  ringOn: boolean;
  ringHeld: number;
  /** 占住足够多的首都后已守住的回合数，-1 表示还不够 */
  capsHeld: number;
  /** 旁人为他眼看要赢而紧张了几回合，-1 表示没有这回事 */
  alarm: number;
  /** 上一次给各家赠光的回合 */
  gifted: number[];
  /** 奔蓝舟抵达回合，-1 表示未发射 */
  arkArrives: number;
  arkBuilt: boolean;
  /** 从哪座城发射的；同一回合升空的几家里排第几个 */
  arkFrom?: number;
  arkNo?: number;
  seenBlue: boolean;
  /** 头一回天黑时，月球另一面是否已经敲过石头来问候 */
  knocked: boolean;
  /** 首都这一夜醒着、睡着的回合数与夜里得的智，天亮时报给玩家听 */
  night: { up: number; down: number; sci: number };
  /** 最近一次结算 */
  last: { light: number; sci: number };
}

export type VictoryKind = 'ring' | 'ark' | 'conquest' | 'silence' | 'score';

export interface LogEntry {
  turn: number;
  /** 谁应该看到；-1 为所有人 */
  civ: number;
  tone: 'good' | 'bad' | 'info' | 'big';
  text: string;
  tile: number;
}

export interface GameState {
  v: number;
  seed: number;
  rng: number;
  turn: number;
  difficulty: number;
  /** 人类玩家下标；全电脑对局时为 -1 */
  human: number;
  terrain: string;
  /** 资源会被事件改变，故进入状态 */
  resource: string;
  /** 每格归属的城市 id，-1 为无主 */
  owner: number[];
  civs: Civ[];
  cities: City[];
  units: Unit[];
  links: Link[];
  relations: Relation[][];
  /** 已被首个发现的地标 */
  claimedLandmarks: string[];
  wonders: { id: BuildingId; civ: number }[];
  log: LogEntry[];
  nextId: number;
  /** 太阳耀斑剩余回合：3 为预警，2、1 为生效 */
  flare: number;
  /** 电脑向玩家提出、尚未答复的提议 */
  offers: { from: number; to: number; kind: 'peace' | 'covenant' }[];
  /** 每个电脑文明下一次可以再提议的回合 */
  offerCooldown: number[];
  winner: { civ: number; kind: VictoryKind; turn: number } | null;
}

/** 供渲染层播放的瞬时效果，不进存档 */
export type Fx =
  | { k: 'move'; unit: number; type: UnitType; civ: number; path: number[] }
  | { k: 'melee'; from: number; to: number; dmg: number; back: number }
  | { k: 'shot'; from: number; to: number; dmg: number; type: UnitType | 'city' }
  | { k: 'die'; tile: number; type: UnitType; civ: number }
  | { k: 'found'; tile: number; civ: number }
  | { k: 'capture'; tile: number; civ: number }
  | { k: 'link'; path: number[]; civ: number }
  | { k: 'cut'; tile: number }
  | { k: 'meteor'; tile: number }
  | { k: 'grow'; tile: number }
  | { k: 'built'; tile: number; id: string }
  | { k: 'landmark'; tile: number; id: string }
  | { k: 'lander'; tile: number };

export type Action =
  | { t: 'move'; unit: number; to: number }
  | { t: 'attack'; unit: number; to: number }
  | { t: 'found'; unit: number }
  /** order 为 goto 时，to 是目的地：这回合走不动了，也能先把下回合的路定下来 */
  | { t: 'order'; unit: number; order: Unit['order']; to?: number }
  | { t: 'disband'; unit: number }
  | { t: 'cut'; unit: number }
  | { t: 'build'; city: number; item: BuildItem | null }
  | { t: 'enqueue'; city: number; item: BuildItem }
  | { t: 'dequeue'; city: number; at: number }
  | { t: 'rush'; city: number }
  | { t: 'focus'; city: number; focus: Focus }
  | { t: 'vigil'; city: number; on: boolean }
  | { t: 'rename'; city: number; name: string }
  | { t: 'research'; tech: TechId }
  | { t: 'doctrine'; id: DoctrineId }
  | { t: 'war'; civ: number }
  | { t: 'peace'; civ: number }
  | { t: 'covenant'; civ: number }
  | { t: 'break'; civ: number }
  | { t: 'gift'; civ: number }
  | { t: 'hush'; civ: number }
  | { t: 'answer'; from: number; yes: boolean }
  | { t: 'launch'; city: number };
