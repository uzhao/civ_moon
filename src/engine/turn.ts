/** 世界推进：太阳西移、结算光与料、天灾、无帆者、胜负。 */
import { N, NEIGHBORS, dist, tileAtLatLon, within } from '../geo.ts';
import { BUILDING, DIFFICULTY, PROJECT, RESOURCE, RULES, SKY, TRIBE, UNIT } from '../content.ts';
import type { City, Civ, Fx, GameState, Unit, UnitType, VictoryKind } from '../types.ts';
import { WILD } from '../types.ts';
import { dayOf, flaring, isEclipse, isLit, isNearSide, turnsToFlip } from './sun.ts';
import { rand, randInt, pick } from './rng.ts';
import {
  capitalOf, citiesOf, cityAt, covenant, drains, eraOf, frozen, hasDoctrine, hasTech, hostile, isMilitary, maxCharge, maxMove, ownerCiv, resourceAt, touch,
  unitsAt, visibleTo,
} from './world.ts';
import { cityMaxHp, cityPower, cityRange, expectedDamage, defendPower, kill, checkAlive } from './combat.ts';
import { besieged, capOf, claimLand, grow, isEndless, itemCost, itemName, plan, whyNotBuild } from './economy.ts';
import { joins, linkSpan, planLink, ringStatus } from './links.ts';
import { check, declareWar, finishCuts, learnIfReady, linksUnder, mend, refreshVision, showing, toneOf } from './actions.ts';
import { complement, driftAttitudes, loyalTo, menace, refusesCovenant, setRel, shiftAttitude } from './diplomacy.ts';
import { wildTurn } from './wild.ts';
import { log } from './log.ts';

export type Brain = (s: GameState, civ: number, fx: Fx[]) => void;

/** 结束本回合。think 为电脑文明的决策函数。 */
export function endTurn(s: GameState, think: Brain): Fx[] {
  const fx: Fx[] = [];
  if (s.winner) return fx;
  for (const c of s.civs) if (!c.human && c.alive && !s.winner) think(s, c.id, fx);
  wildTurn(s, fx);
  cityFire(s, fx);
  s.turn++;
  touch(s);
  advance(s, fx);
  return fx;
}

/** 醒着的城市自动射击射程内最弱的敌人。躲在自家城里的打不着：两座城挨得再近，也只能派人来攻 */
function cityFire(s: GameState, fx: Fx[]): void {
  for (const c of [...s.cities]) {
    if (!c.awake) continue;
    const foes = s.units.filter((u) => hostile(s, c.civ, u.civ) && dist(u.tile, c.tile) <= cityRange(s, c) && cityAt(s, u.tile)?.civ !== u.civ);
    if (!foes.length) continue;
    const t = foes.reduce((a, b) => (b.hp < a.hp ? b : a));
    const dmg = Math.round(expectedDamage(cityPower(s, c) * RULES.city.fire, defendPower(s, t)) * (0.8 + 0.4 * rand(s)));
    fx.push({ k: 'shot', from: c.tile, to: t.tile, dmg, type: 'city' });
    t.hp -= dmg;
    if (t.hp <= 0) {
      if (t.civ !== WILD) log(s, t.civ, 'bad', `我们的${UNIT[t.type].name}离「${c.name}」太近，被城上的人打倒了`, t.tile);
      if (t.order === 'cut') callOff(s, t, c);
      kill(s, t, fx);
    }
  }
}

/** 来剪玩家光路的人倒在了城下：这回合刚喊的“快派人去赶”撤掉，换成好消息 */
function callOff(s: GameState, u: Unit, c: City): void {
  if (!linksUnder(s, u).some((l) => l.civ === s.human)) return;
  const i = s.log.findLastIndex((l) => l.civ === s.human && l.turn === s.turn && l.tile === u.tile && l.text.includes('在剪'));
  if (i >= 0) s.log.splice(i, 1);
  log(s, s.human, 'good', `${u.civ === WILD ? '无帆者' : `${TRIBE[s.civs[u.civ]!.tribe].name}的${UNIT[u.type].name}`}想剪光路，被「${c.name}」城上的人打倒了`, u.tile);
}

function advance(s: GameState, fx: Fx[]): void {
  finishCuts(s, fx);
  skyEvents(s, fx);
  // 先结算再休整：预告里数过的单位维护费，结算时还是同一批单位；新造出来的这回合不参与休整
  const units = [...s.units];
  for (const c of s.civs) if (c.alive) settleCiv(s, c, fx);
  refreshUnits(s, units, fx);
  repairLinks(s);
  driftAttitudes(s);
  panic(s);
  for (const c of s.civs) if (c.alive) refreshVision(s, c.id, fx);
  for (const c of s.civs) if (c.alive) knock(s, c);
  touch(s);
  judge(s, fx);
}

// ───────── 天象 ─────────

function skyEvents(s: GameState, fx: Fx[]): void {
  if (isEclipse(s.turn)) {
    log(s, -1, 'big', '蓝星遮住了太阳，边缘燃着一圈红，老人们管它叫赤环。整个正面陷入铜红色的黑暗');
    for (const c of s.civs) {
      if (!c.alive || !(s.units.some((u) => u.civ === c.id && isNearSide(u.tile)) || s.cities.some((k) => k.civ === c.id && isNearSide(k.tile)))) continue;
      const n = Math.max(12, Math.round(c.last.sci));
      c.insight += n;
      log(s, c.id, 'good', `我们见证了赤环，得 ${n} 智`);
      learnIfReady(s, c);
    }
  }
  if (s.flare > 0) s.flare--;
  else if (s.turn > 20 && rand(s) < 0.018) {
    s.flare = 3;
    log(s, -1, 'info', `太阳边缘亮起一道白痕。下回合起有两回合耀斑：受光格的光 +50%；晒着太阳又不在城里的队伍，每回合掉 ${RULES.flareDamage} 生命`);
  }
  if (s.turn > 4 && rand(s) < 0.05) {
    const t = randInt(s, N);
    if (!cityAt(s, t) && s.terrain[t] !== 'p') {
      const fresh = s.resource[t] === '.';
      const res = rand(s) < 0.55 ? 'f' : 'g';
      if (fresh) s.resource = s.resource.slice(0, t) + res + s.resource.slice(t + 1);
      fx.push({ k: 'meteor', tile: t });
      for (const u of [...unitsAt(s, t)]) {
        u.hp -= 45;
        if (u.hp > 0) continue;
        if (u.civ !== WILD) log(s, u.civ, 'bad', `一块陨石不偏不倚，砸死了我们的${UNIT[u.type].name}`, t);
        kill(s, u, fx);
      }
      for (const c of s.civs) if (c.alive && visibleTo(s, c.id)[t]) log(s, c.id, 'info', fresh ? `陨石落下，留下了${RESOURCE[res].name}` : '陨石落下', t);
    }
  }
  if (s.turn > 12 && rand(s) < 0.02) {
    const t = pick(s, Array.from({ length: N }, (_, i) => i).filter((i) => s.owner[i]! < 0 && s.resource[i] === '.' && (s.terrain[i] === 'h' || s.terrain[i] === 'r')));
    if (t !== undefined) {
      s.resource = s.resource.slice(0, t) + 'v' + s.resource.slice(t + 1);
      for (const c of s.civs) if (c.alive && hasTech(c, 'listen')) log(s, c.id, 'info', '月震。大地嗡嗡响了很久，某处裂开了新的地热裂隙', t);
    }
  }
  if (s.turn === RULES.signalTurn) {
    log(s, -1, 'big', `所有听石同时响起：滴、滴、滴。蓝星上有人在一遍遍排练怎么落到这里，还有 ${RULES.lastTurn - RULES.signalTurn} 回合。现在可以为城市建造「伪装」`);
  }
  const seen = SKY.find((x) => x.turn === s.turn);
  if (seen) log(s, -1, 'info', seen.text);
  touch(s);
}

// ───────── 单位 ─────────

function refreshUnits(s: GameState, units: Unit[], fx: Fx[]): void {
  for (const u of units) {
    const lit = isLit(s, u.tile);
    const c = cityAt(s, u.tile);
    const home = c && c.civ === u.civ;
    if (u.civ === WILD) {
      if (lit) u.hp -= 25;
    } else {
      // 太阳刚照到脚下的，移动力上限变高了，要按上一回合的算
      const moved = u.mp < maxMove(s, u, s.turn - 1);
      if (!moved) u.dug++;
      const max = maxCharge(s, u);
      if (lit) {
        u.charge = max;
        if (!moved || home) u.hp += home ? RULES.cityHeal : RULES.sunHeal;
        if (flaring(s) && !home) u.hp -= RULES.flareDamage;
      } else if (home && c.awake) {
        u.charge = max;
        if (!moved) u.hp += RULES.cityHeal;
      } else {
        if (drains(u.tile, s.turn)) u.charge = Math.max(0, u.charge - 1);
        // 睡着的城不发光，但屋檐下冻不伤人。冻僵的人一回合只挪得动一格，却也死不了，天亮还能救回来
        if (frozen(u) && !home && u.hp > RULES.frostFloor) u.hp = Math.max(RULES.frostFloor, u.hp - RULES.frostDamage);
      }
    }
    u.hp = Math.min(100, u.hp);
    if (u.hp <= 0) {
      if (u.civ !== WILD) log(s, u.civ, 'bad', `我们的${UNIT[u.type].name}没躲开耀斑，倒在了太阳底下`, u.tile);
      kill(s, u, fx);
      if (u.civ !== WILD) checkAlive(s, u.civ);
      continue;
    }
    u.mp = maxMove(s, u);
  }
  touch(s);
}

// ───────── 文明结算 ─────────

function settleCiv(s: GameState, civ: Civ, fx: Fx[]): void {
  const p = plan(s, civ.id, s.turn);
  let light = 0;
  for (const g of p.grids) {
    light += g.after - g.pool;
    for (const q of g.cities) {
      const c = q.city;
      const was = c.awake;
      c.awake = q.awake;
      c.worked = q.worked;
      c.stars = q.stars;
      c.frost = q.frost;
      c.last = { light: q.out.light - (q.awake ? q.upkeep : 0), prod: q.out.prod, water: q.out.water, sci: q.out.sci };
      // 按容量比例回填电池，这样光网断开时各城带走自己那份
      c.energy = (g.after * capOf(s, c)) / g.cap;
      if (q.lit) c.dozed = false;
      // 夜里攒够了光会醒一阵再睡，一夜只报头一回；举国熄灯时不必挨个报
      if (was && !c.awake && !c.dozed && civ.arkArrives < 0) {
        c.dozed = true;
        log(s, civ.id, 'info', !c.vigil ? `「${c.name}」没留人守夜，全城睡下了` : besieged(s, c) ? `「${c.name}」被围着，光送不进来，全城冬眠` : `「${c.name}」的光用尽了，全城冬眠`, c.tile);
      }
      c.hp = Math.min(cityMaxHp(c), c.hp + (c.awake ? RULES.city.mend : RULES.city.asleepMend));
    }
  }
  civ.last = { light, sci: p.sci };
  civ.insight += p.sci;
  watchNight(s, civ);
  learnIfReady(s, civ);
  for (const g of p.grids) for (const q of g.cities) growAndBuild(s, civ, q.city, fx);
  touch(s);
}

/** 数着首都这一夜醒了几回合、睡了几回合，天亮时报一声 */
function watchNight(s: GameState, civ: Civ): void {
  const cap = capitalOf(s, civ.id);
  if (!cap || isEclipse(s.turn)) return;
  const n = civ.night;
  if (!isLit(s, cap.tile)) {
    if (cap.awake) n.up++;
    else n.down++;
    n.sci += cap.last.sci;
  } else if (n.up + n.down > 0) {
    log(s, civ.id, 'info', `天亮了。这一夜「${cap.name}」${n.down === 0 ? '一直醒着' : n.up === 0 ? `睡了 ${n.down} 回合` : `醒了 ${n.up} 回合，睡了 ${n.down} 回合`}${n.sci >= 0.5 ? `，观星得 ${Math.round(n.sci)} 智` : ''}`, cap.tile);
    civ.night = { up: 0, down: 0, sci: 0 };
  }
}

function growAndBuild(s: GameState, civ: Civ, c: City, fx: Fx[]): void {
  if (grow(s, c, c.last.water)) {
    fx.push({ k: 'grow', tile: c.tile });
    claimLand(s, c);
    touch(s);
  }
  if (!c.item && c.queue.length) c.item = c.queue.shift()!;
  if (!c.item) {
    c.stock = Math.max(c.stock, Math.min(c.stock + c.last.prod, 60));
    return;
  }
  if (isEndless(c.item)) {
    // 换来的光和智在 planGrid() 里已经入账
    if (c.queue.length) c.item = c.queue.shift()!;
    return;
  }
  c.stock += c.last.prod;
  const why = whyNotBuild(s, c, c.item);
  if (why && !(c.item.k === 'unit' && c.item.id === 'settler')) {
    // 条件失效（奇观被抢先、资源丢失、光路目标已连通）：退料换项目
    log(s, civ.id, 'info', `「${c.name}」的${itemName(s, c.item)}造不成了，攒下的料留给下一项`, c.tile);
    c.item = c.queue.shift() ?? null;
    return;
  }
  const cost = itemCost(s, c, c.item);
  if (c.stock < cost || why) return;
  c.stock -= cost;
  complete(s, civ, c, fx);
}

/** 名字说的是家伙而不是人的队伍，不能论「一支」 */
const MACHINE: ReadonlySet<UnitType> = new Set(['mirrorarray', 'flywheelcar', 'railgun']);

function complete(s: GameState, civ: Civ, c: City, fx: Fx[]): void {
  const it = c.item!;
  c.item = c.queue.shift() ?? null;
  switch (it.k) {
    case 'unit': {
      const u: Unit = {
        id: s.nextId++, type: it.id, civ: c.civ, tile: c.tile, hp: 100, mp: 0, charge: 0,
        gourd: hasTech(civ, 'moss') && within(c.tile, 2).some((i) => s.resource[i] === 'a' && s.owner[i] === c.id),
        dug: 0, order: 'none', goto: -1,
      };
      const spot = [c.tile, ...NEIGHBORS[c.tile]!].find((t) => {
        const o = ownerCiv(s, t);
        return (o < 0 || o === c.civ) && !unitsAt(s, t).some((x) => x.civ !== c.civ || isMilitary(x) === isMilitary(u));
      });
      if (spot === undefined) {
        // 城里城外都站满了：退料等位
        c.stock += itemCost(s, c, it);
        if (c.item) c.queue.unshift(c.item);
        c.item = it;
        return;
      }
      if (it.id === 'settler') {
        c.pop = Math.max(1, c.pop - 1);
        c.worked = c.worked.slice(0, c.pop);
        civ.settlersBuilt++;
      }
      u.tile = spot;
      u.charge = maxCharge(s, u);
      s.units.push(u);
      touch(s);
      u.mp = maxMove(s, u);
      break;
    }
    case 'building':
      c.buildings.push(it.id);
      if (BUILDING[it.id].wonder) {
        s.wonders.push({ id: it.id, civ: c.civ });
        log(s, -1, 'big', `${TRIBE[civ.tribe].name}在「${c.name}」建成奇观「${BUILDING[it.id].name}」`, c.tile);
      }
      if (it.id === 'massdriver') log(s, -1, 'big', `${TRIBE[civ.tribe].name}建成了质量投射器`, c.tile);
      break;
    case 'link': {
      const to = s.cities.find((x) => x.id === it.to);
      const path = to && planLink(s, civ, c, to, linkSpan(s, civ));
      if (path) {
        const was = ringStatus(s, to.civ).coverage;
        s.links = s.links.filter((l) => !joins(l, c.id, it.to));
        s.links.push({ id: s.nextId++, civ: c.civ, a: c.id, b: it.to, path, cutTile: -1, cutUntil: 0 });
        fx.push({ k: 'link', path, civ: c.civ });
        if (to.civ !== c.civ) {
          const now = ringStatus(s, to.civ).coverage;
          const pct = (n: number): string => `${Math.round(n * 100)}%`;
          log(s, to.civ, 'good', `${TRIBE[civ.tribe].name}从「${c.name}」把光路架进了「${to.name}」，两家的光网连上了${now > was ? `：光网绕月 ${pct(was)} → ${pct(now)}` : ''}`, to.tile);
        }
      }
      break;
    }
    case 'project':
      if (it.id === 'conceal') c.concealed = true;
      if (it.id === 'ark') {
        civ.arkBuilt = true;
        const wait = s.turn < RULES.signalTurn ? `第 ${RULES.signalTurn} 回合收到信号后，` : '';
        if (civ.human) log(s, civ.id, 'big', `我们造好了奔蓝舟。${wait}攒够 ${RULES.arkEnergy} 光，就到「${c.name}」里点「发射奔蓝舟」`, c.tile);
        else log(s, -1, 'big', `${TRIBE[civ.tribe].name}造好了奔蓝舟。${wait}攒够 ${RULES.arkEnergy} 光就能发射`, c.tile);
      }
  }
  fx.push({ k: 'built', tile: c.tile, id: 'id' in it ? it.id : 'link' });
  log(s, civ.id, 'info', it.k === 'link' ? `「${c.name}」到「${s.cities.find((x) => x.id === it.to)?.name ?? ''}」的光路接通了`
    : it.k === 'unit' ? (it.id === 'settler' ? `「${c.name}」的拓荒队上路了，城里少了 1 人` : `「${c.name}」${MACHINE.has(it.id) ? '造好了' : '多了一支'}${itemName(s, it)}`)
    : `「${c.name}」造好了${itemName(s, it)}`, c.tile);
  touch(s);
}

/**
 * 头一回天黑，昼夜与自己最互补的部族会敲石头来问候，并提议结盟。
 * 外交的全部理由就是昼夜互补，所以要趁第一夜就让人碰上；声音在这里走地下，不靠空气。
 */
function knock(s: GameState, me: Civ): void {
  const cap = capitalOf(s, me.id);
  if (me.knocked || !cap || isLit(s, cap.tile) || isEclipse(s.turn)) return;
  const o = s.civs.filter((x) => x.id !== me.id && capitalOf(s, x.id)).sort((a, b) => complement(s, me.id, b.id) - complement(s, me.id, a.id))[0];
  if (!o) return;
  me.knocked = true;
  const r = s.relations[me.id]![o.id]!;
  if (r.covenant || r.war) return;
  if (!r.met) {
    setRel(s, me.id, o.id, { met: true });
    log(s, me.id, 'big', `天黑了。脚底下的石头响了三声，声音从很远的地方传来，敲石头的人自称${TRIBE[o.tribe].name}`);
    log(s, o.id, 'info', `很远的地方有人在敲石头，是${TRIBE[me.tribe].name}`);
  }
  if (me.human && !refusesCovenant(s, o.id, me.id) && !s.offers.some((x) => x.from === o.id && x.to === me.id)) s.offers.push({ from: o.id, to: me.id, kind: 'covenant' });
}

function repairLinks(s: GameState): void {
  // 断口上站着自己人的，立刻接好
  for (const u of s.units) if (s.links.some((l) => l.cutTile === u.tile)) mend(s, u);
  for (const l of s.links) {
    if (l.cutTile < 0 || s.turn < l.cutUntil) continue;
    if (unitsAt(s, l.cutTile).some((u) => hostile(s, l.civ, u.civ))) continue;
    l.cutTile = -1;
  }
  touch(s);
}

/** 眼看要赢的人会让旁人坐不住：盟友逐个毁约，旁人逐个宣战。两家光路相连、交情最深的那一家会留下 */
function panic(s: GameState): void {
  const A = RULES.alarm;
  for (const c of s.civs) {
    if (!c.alive) continue;
    const by = menace(s, c);
    if (!by) {
      // 从前的存档记过头的，也照封顶的数往下退
      c.alarm = Math.max(-1, Math.min(A.grace, c.alarm) - 1);
      continue;
    }
    // 记到头就不再往上加：光网一塌，几回合后各家也就消了气
    c.alarm = Math.min(A.grace, c.alarm + 1);
    if (c.alarm === 0) log(s, -1, 'big', `${c.human ? '我们' : TRIBE[c.tribe].name}${by === 'ring' ? '的光网绕过了大半个月面' : '造好了奔蓝舟'}，各家都坐不住了`);
    if (c.alarm < A.grace) continue;
    const friend = loyalTo(s, c.id);
    for (const o of s.civs) {
      if (o.human || !o.alive || o.id === c.id || o.id === friend) continue;
      const r = s.relations[o.id]![c.id]!;
      if (!r.met || r.war) continue;
      if (r.covenant) {
        if (rand(s) >= A.quit) continue;
        setRel(s, o.id, c.id, { covenant: false, since: s.turn });
        shiftAttitude(s, o.id, c.id, -30);
        log(s, -1, toneOf(s, o.id, c.id), `${TRIBE[o.tribe].name}怕${c.human ? '我们' : TRIBE[c.tribe].name}${by === 'ring' ? '独占太阳' : '先到了蓝星'}，撕了盟约`);
      } else if (check(s, o.id, { t: 'war', civ: c.id }) === null && rand(s) < A.war * DIFFICULTY[s.difficulty]!.war) declareWar(s, o.id, c.id);
    }
  }
}

// ───────── 胜负 ─────────

export function scoreOf(s: GameState, civ: number): number {
  const c = s.civs[civ]!;
  if (!c.alive) return 0;
  const cities = citiesOf(s, civ);
  const K = RULES.score;
  return Math.round(
    cities.reduce((n, x) => n + x.pop * K.pop, 0) + cities.length * K.city + c.techs.length * K.tech +
    s.wonders.filter((w) => w.civ === civ).length * K.wonder + c.landmarks.length * K.landmark +
    ringStatus(s, civ).coverage * K.ring + cities.filter((x) => x.capitalOf >= 0 && x.capitalOf !== civ).length * K.capital,
  );
}

function win(s: GameState, civ: number, kind: VictoryKind): void {
  s.winner = { civ, kind, turn: s.turn };
}

/** 光环闭合后要守几回合 */
export const holdOf = (c: Civ): number =>
  RULES.ringHold - (hasTech(c, 'supercable') ? RULES.cableSave : 0) - (hasDoctrine(c, 'lampbearers') ? RULES.lampSave : 0);
/** 占着几座原始首都，自己的也算 */
export const capitalsOf = (s: GameState, civ: number): number => s.cities.filter((c) => c.capitalOf >= 0 && c.civ === civ).length;

/** 这一回合走通的各家里谁算赢：几艘奔蓝舟同到，先升空的算；别的比灯火 */
function firstOf(s: GameState, done: { civ: number; kind: VictoryKind }[]): { civ: number; kind: VictoryKind } | undefined {
  const no = (x: { civ: number }): number => s.civs[x.civ]!.arkNo ?? 0;
  const ship = done.filter((x) => x.kind === 'ark').sort((a, b) => no(a) - no(b))[0];
  return done.filter((x) => x.kind !== 'ark' || x === ship).sort((a, b) => scoreOf(s, b.civ) - scoreOf(s, a.civ))[0];
}

function judge(s: GameState, fx: Fx[]): void {
  const done: { civ: number; kind: VictoryKind }[] = [];
  for (const c of s.civs) {
    if (!c.alive) continue;
    const name = c.human ? '我们' : TRIBE[c.tribe].name;
    if (ringStatus(s, c.id).closed) {
      const need = holdOf(c);
      if (c.ringOn) c.ringHeld++;
      else log(s, -1, 'big', `${name}的光环闭合了！${s.turn + need - c.ringHeld <= RULES.lastTurn ? `再守 ${need - c.ringHeld} 回合，那里的太阳就再也不会落下` : '可惜来客先到，守不满了'}`);
      c.ringOn = true;
      if (c.ringHeld >= need) done.push({ civ: c.id, kind: 'ring' });
    } else {
      // 断开不清零，一回合退一步，好让争夺有来有回
      if (c.ringOn) log(s, -1, 'big', `${name}的光环断开了`);
      c.ringOn = false;
      c.ringHeld = Math.max(0, c.ringHeld - 1);
    }
    if (c.arkArrives >= 0 && s.turn >= c.arkArrives) done.push({ civ: c.id, kind: 'ark' });
    const caps = capitalsOf(s, c.id);
    if (caps < RULES.capitals.need) c.capsHeld = -1;
    else {
      c.capsHeld++;
      if (c.capsHeld === 0) log(s, -1, 'big', `${name}占住了 ${caps} 座首都。${s.turn + RULES.capitals.hold <= RULES.lastTurn ? `再守 ${RULES.capitals.hold} 回合，月面就归一面帆了` : '可惜来客先到，守不满了'}`);
      if (c.capsHeld >= RULES.capitals.hold) done.push({ civ: c.id, kind: 'conquest' });
    }
  }
  const first = firstOf(s, done);
  if (first) return win(s, first.civ, first.kind);
  const alive = s.civs.filter((c) => c.alive);
  if (alive.length === 1 && s.turn > 20) return win(s, alive[0]!.id, 'conquest');
  if (s.human >= 0 && !s.civs[s.human]!.alive) return win(s, best(s), 'score');
  if (s.turn >= RULES.lastTurn) {
    const at = tileAtLatLon(RULES.landing.lat, RULES.landing.lon);
    fx.push({ k: 'lander', tile: at });
    log(s, -1, 'big', '一只四条腿的铁虫子，落在了静海', at);
    const h = s.human >= 0 ? s.human : best(s);
    if (silent(s, h)) return win(s, h, 'silence');
    win(s, best(s), 'score');
  }
}

/** 大静默：来客抬头望去，正面没有一座亮着的城，不论是谁家的；而且还在的每一家都与你有盟约 */
export function silent(s: GameState, civ: number): boolean {
  return citiesOf(s, civ).length > 0 && s.civs.every((o) => !o.alive || (!showing(s, o.id).length && (o.id === civ || covenant(s, civ, o.id))));
}

export const best = (s: GameState): number =>
  s.civs.filter((c) => c.alive).sort((a, b) => scoreOf(s, b.id) - scoreOf(s, a.id))[0]?.id ?? 0;

export { dayOf, turnsToFlip, resourceAt, DIFFICULTY, PROJECT };
