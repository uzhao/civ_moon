/**
 * 声音：全部由 WebAudio 现场合成，没有任何音频文件。
 *
 * 世界观决定混音。月球没有空气，听见的一切都是贴着地面传来的震动，所以声音分两条通路：
 *   地（ground）低频、闷，拖着极长的余响——月壤会把震动反复散射，真实月震能响近一小时；
 *   心（mind）  思维、科技、光。它们不经过地面，是在脑子里响起的，所以可以清亮。
 * 唯一的例外是 'signal'：人造卫星的滴滴声，音高故意不跟随月面音乐的调性，因为它来自别处。
 *
 * 结构：
 *   buildRig       总线：两条通路、余响、限幅
 *   Voice          一次发声：建节点、掐断、拆除
 *   SOUNDS         全部音效的配方
 *   Composer       自适应环境音乐：生成式，没有循环
 *   createAudio    对外接口：解锁、静音、页面可见性、发声名额、定时器
 * 前四者只依赖 BaseAudioContext，可以放进 OfflineAudioContext 渲染成采样来测量。
 */

// ───────────────────────── 对外接口 ─────────────────────────

export type SoundId =
  | 'click' | 'select' | 'deny' | 'move' | 'found' | 'attack' | 'shot' | 'hit' | 'die' | 'capture'
  | 'built' | 'grow' | 'tech' | 'doctrine' | 'landmark' | 'covenant' | 'war' | 'link' | 'cut' | 'meteor'
  | 'sunrise' | 'sunset' | 'eclipse' | 'signal' | 'launch' | 'ring' | 'victory' | 'defeat' | 'turn';

export interface Scene {
  /** 0 白昼 .. 1 深夜 */
  night: number;
  /** 纪元 0..4 */
  era: number;
  /** 0 太平 .. 1 大战 */
  tension: number;
}

export interface GameAudio {
  /** 在用户手势里调用，可重复。手势若还不够格（触屏的 pointerdown 就不够），会在随后的抬手或按键时自动补上 */
  unlock(): void;
  /** pan 取 -1..1 */
  play(id: SoundId, pan?: number): void;
  setScene(s: Scene): void;
  setMuted(m: boolean): void;
  readonly muted: boolean;
}

// ───────────────────────── 小工具 ─────────────────────────

const TAU = Math.PI * 2;
const clamp = (x: number, lo: number, hi: number): number => (x < lo ? lo : x > hi ? hi : x);
const lerp = (a: number, b: number, k: number): number => a + (b - a) * k;
const db = (d: number): number => 10 ** (d / 20);
/** x 从 a 走到 b 时，平滑地从 0 升到 1 */
const ramp = (x: number, a: number, b: number): number => {
  const k = clamp((x - a) / (b - a), 0, 1);
  return k * k * (3 - 2 * k);
};

export type Rng = () => number;

/** mulberry32。只影响声音的细节，与对局的随机数无关 */
export function audioRng(seed: number): Rng {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let x = Math.imul(s ^ (s >>> 15), 1 | s);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

/** 按权重抽取；全为零时返回第一项 */
function weighted<T>(rnd: Rng, items: readonly (readonly [T, number])[]): T {
  let sum = 0;
  for (const [, w] of items) sum += w;
  let r = rnd() * sum;
  for (const [x, w] of items) if ((r -= w) < 0) return x;
  return items[0]![0];
}

// ───────────────────────── 素材：波形、噪声、冲激响应 ─────────────────────────

/**
 * 各音色的谐波配比，第一项是基频。
 * earth 特意带一串渐弱的谐波：小喇叭放不出 50 Hz，但耳朵能从谐波里"猜"出那个基频。
 */
const WAVES = {
  earth: [1, 0.5, 0.27, 0.13, 0.06],
  horn: [1, 0.72, 0.5, 0.33, 0.2, 0.11, 0.06],
  valve: [1, 0.36, 0.2, 0.08, 0.03],
  glass: [1, 0.03, 0.08, 0, 0.015],
  light: [1, 0.18, 0.06, 0.02],
  pure: [1],
} as const;
type Wave = keyof typeof WAVES;

export interface Kit {
  /** 月尘：粉红噪声，首尾已交叉淡化，可以无缝循环 */
  readonly dust: AudioBuffer;
  /** 碎砾：稀疏的小颗粒，用于脚步与崩落 */
  readonly gravel: AudioBuffer;
  readonly waves: Readonly<Record<Wave, PeriodicWave>>;
}

function buildKit(ctx: BaseAudioContext, rnd: Rng): Kit {
  const waves = {} as Record<Wave, PeriodicWave>;
  for (const id of Object.keys(WAVES) as Wave[]) {
    const imag = new Float32Array([0, ...WAVES[id]]);
    waves[id] = ctx.createPeriodicWave(new Float32Array(imag.length), imag, { disableNormalization: true });
  }
  return { waves, dust: dustBuffer(ctx, rnd), gravel: gravelBuffer(ctx, rnd) };
}

function dustBuffer(ctx: BaseAudioContext, rnd: Rng): AudioBuffer {
  const sr = ctx.sampleRate;
  const n = Math.round(sr * 3);
  const seam = Math.round(sr * 0.25);
  const raw = new Float32Array(n + seam);
  let a = 0;
  let b = 0;
  let c = 0;
  for (let i = 0; i < raw.length; i++) {
    const w = rnd() * 2 - 1;
    a = 0.99765 * a + w * 0.099046;
    b = 0.963 * b + w * 0.2965164;
    c = 0.57 * c + w * 1.0526913;
    raw[i] = (a + b + c + w * 0.1848) * 0.2;
  }
  const buf = ctx.createBuffer(1, n, sr);
  const out = buf.getChannelData(0);
  out.set(raw.subarray(0, n));
  for (let i = 0; i < seam; i++) {
    const k = i / seam;
    out[i] = raw[i]! * Math.sqrt(k) + raw[n + i]! * Math.sqrt(1 - k);
  }
  return buf;
}

function gravelBuffer(ctx: BaseAudioContext, rnd: Rng): AudioBuffer {
  const sr = ctx.sampleRate;
  const n = Math.round(sr * 2.4);
  const buf = ctx.createBuffer(1, n, sr);
  const out = buf.getChannelData(0);
  let peak = 0;
  // 每粒都是一小段从零相位起振的阻尼正弦，所以颗粒再密也不会有爆点
  for (let at = 0; at < n; at += (-Math.log(1 - rnd()) * sr) / 130) {
    const amp = rnd() ** 3 + 0.03;
    const w = (TAU * 150 * 9 ** rnd()) / sr;
    const tau = sr * lerp(0.0015, 0.008, rnd());
    const r = Math.exp(-1 / tau);
    const k = 2 * r * Math.cos(w);
    const start = Math.floor(at);
    let y1 = 0;
    let y2 = -amp * Math.sin(w) / r;
    for (let i = 0; i < tau * 7; i++) {
      const j = (start + i) % n;
      const v = out[j]! + y1;
      out[j] = v;
      peak = Math.max(peak, Math.abs(v));
      const y = k * y1 - r * r * y2;
      y2 = y1;
      y1 = y;
    }
  }
  for (let i = 0; i < n; i++) out[i] = out[i]! / peak;
  return buf;
}

interface Band { lo: number; hi: number; t60: number; amp: number }

/**
 * 冲激响应。能量在月壤里像墨水在水里一样扩散开，振幅包络取三维扩散方程的解
 * t^(-3/4)·exp(-3·rise/4t)，再乘以介质吸收：先慢慢鼓起，再极慢地退去，和真实月震图一样是纺锤形。
 * 归一化以"带内稳态增益约为 1"为准，与采样率无关。
 */
function impulse(ctx: BaseAudioContext, seconds: number, rise: number, bands: readonly Band[]): AudioBuffer {
  const sr = ctx.sampleRate;
  const n = Math.round(sr * seconds);
  const buf = ctx.createBuffer(1, n, sr);
  const out = buf.getChannelData(0);
  const HOP = 64;
  const hops = Math.ceil(n / HOP) + 1;
  const shape = new Float32Array(hops);
  for (let h = 1; h < hops; h++) {
    const t = (h * HOP) / sr;
    const tail = clamp((seconds - t) / 0.5, 0, 1);
    shape[h] = (t / rise) ** -0.75 * Math.exp(0.75 - (0.75 * rise) / t) * tail * tail;
  }
  // 这里要连掷上百万次骰子，用最省事的线性同余即可
  let seed = 20240607;
  for (const b of bands) {
    const lp = Math.exp((-TAU * b.hi) / sr);
    const hp = Math.exp((-TAU * b.lo) / sr);
    const fall = Math.exp((-Math.log(1000) / b.t60) * (HOP / sr));
    let l1 = 0;
    let l2 = 0;
    let h1 = 0;
    let h2 = 0;
    let decay = b.amp;
    for (let h = 0; h < hops - 1; h++) {
      const from = shape[h]! * decay;
      decay *= fall;
      const step = (shape[h + 1]! * decay - from) / HOP;
      const end = Math.min(n, (h + 1) * HOP);
      for (let i = h * HOP, k = 0; i < end; i++, k++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
        const w = seed * 4.656612873e-10;
        l1 = w + (l1 - w) * lp;
        l2 = l1 + (l2 - l1) * lp;
        h1 = l2 + (h1 - l2) * hp;
        const x = l2 - h1;
        h2 = x + (h2 - x) * hp;
        out[i] = out[i]! + (x - h2) * (from + step * k);
      }
    }
  }
  let power = 0;
  for (let i = 0; i < n; i++) power += out[i]! ** 2;
  const width = Math.max(...bands.map((b) => b.hi)) - Math.min(...bands.map((b) => b.lo));
  const scale = Math.sqrt(width / (sr / 2) / power);
  for (let i = 0; i < n; i++) out[i] = out[i]! * scale;
  return buf;
}

// ───────────────────────── 总线 ─────────────────────────

/** 一条通路的干声入口与余响入口 */
interface Port { readonly dry: AudioNode; readonly wet: AudioNode }
type Bus = 'ground' | 'mind';
type Ports = Readonly<Record<Bus, Port>>;

export interface Rig {
  readonly ctx: BaseAudioContext;
  readonly kit: Kit;
  /** 音效的两条通路 */
  readonly sfx: Ports;
  /** 音乐的入口：铺底、地下、近处（清亮）、远处（清亮而遥远） */
  readonly music: Readonly<Record<'pad' | 'low' | 'near' | 'far', Ports>>;
  /** 铺底的音色与音量，随昼夜缓变 */
  readonly padTone: BiquadFilterNode;
  readonly padLevel: GainNode;
  /** 总淡入淡出：静音与页面隐藏时用 */
  readonly fade: GainNode;
  /** 从 at 起把音乐压到 depth 倍，保持 hold 秒后慢慢放回 */
  duck(depth: number, at: number, hold: number): void;
}

/** 限幅器门限。压缩器按规范自带补偿增益，下面用 trim 还回去，否则安静的环境音会被莫名抬高 */
const LIMIT_DB = -6;
const LIMIT_RATIO = 20;
/** 最后一道软削波的绝对上限：无论叠多少声音，采样值都不会超过它 */
const CEILING = 0.93;
/** 音乐整体音量。想让环境音更响或更轻，只动这一个数 */
const MUSIC_LEVEL = 0.98;

/**
 * later 决定何时装填两条余响。算冲激响应和浏览器内部的 FFT 分区合计要几十毫秒，
 * 实时播放时推迟到解锁之后分批做，免得玩家的第一次点击顿一下；离线渲染时立即执行。
 */
export function buildRig(
  ctx: BaseAudioContext, dest: AudioNode, rnd: Rng, later: (job: () => void) => void = (job) => job(),
): Rig {
  const kit = buildKit(ctx, rnd);
  const gain = (value: number, to?: AudioNode): GainNode => {
    const g = ctx.createGain();
    g.gain.value = value;
    if (to) g.connect(to);
    return g;
  };
  const filter = (type: BiquadFilterType, f: number, q: number, to: AudioNode, gainDb = 0): BiquadFilterNode => {
    const b = ctx.createBiquadFilter();
    b.type = type;
    b.frequency.value = f;
    b.Q.value = q;
    b.gain.value = gainDb;
    b.connect(to);
    return b;
  };
  // 长卷积很贵，所以只做单声道的，再用一条短延迟展宽：左 = y + 0.6·y'，右 = y - 0.6·y'。
  // 两边的梳状谱恰好互补，合成单声道时延迟项完全抵消
  const reverb = (seconds: number, rise: number, bands: readonly Band[], spread: number, to: AudioNode): ConvolverNode => {
    const c = ctx.createConvolver();
    c.normalize = false;
    c.channelCount = 1;
    c.channelCountMode = 'explicit';
    later(() => { c.buffer = impulse(ctx, seconds, rise, bands); });
    const merge = ctx.createChannelMerger(2);
    const late = ctx.createDelay(0.1);
    late.delayTime.value = spread;
    c.connect(merge, 0, 0);
    c.connect(merge, 0, 1);
    c.connect(late);
    for (const side of [0, 1]) {
      const g = gain(side ? -0.6 : 0.6);
      late.connect(g);
      g.connect(merge, 0, side);
    }
    merge.connect(gain(0.86, to));
    return c;
  };

  // 总线末端：去直流与次声 → 限幅 → 还回补偿增益 → 软削波 → 淡入淡出
  const fade = gain(1, dest);
  const clip = ctx.createWaveShaper();
  clip.curve = clipCurve();
  clip.connect(fade);
  const trim = gain(0.5 * db(0.6 * LIMIT_DB * (1 - 1 / LIMIT_RATIO)), clip);
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = LIMIT_DB;
  limiter.knee.value = 0;
  limiter.ratio.value = LIMIT_RATIO;
  limiter.attack.value = 0.002;
  limiter.release.value = 0.2;
  limiter.connect(trim);
  // Firefox 在输入声道数变化时会重建压缩器（静音算零声道），新建的压缩器要十几毫秒才睁开眼，
  // 于是静默之后的每个短促声音，开头都要损失十几分贝。所以把声道数钉死为 2，
  // 再喂一个听不见也量不出的常量（-120 dB），让它永远不以为自己没有输入
  limiter.channelCount = 2;
  limiter.channelCountMode = 'explicit';
  if (typeof ctx.createConstantSource === 'function') {
    const awake = ctx.createConstantSource();
    awake.offset.value = 1e-6;
    awake.connect(limiter);
    awake.start();
  }
  const sum = filter('highpass', 24, 0.7, limiter);

  // 地：两级低通把空气里才有的高频全部拿掉，再给胸腔一点共鸣
  const groundTone = filter('lowpass', 780, 0.6, filter('lowpass', 1150, 0.5, filter('peaking', 115, 0.8, sum, 2)));
  const groundCoda = reverb(5, 0.1, [
    { lo: 30, hi: 110, t60: 6.5, amp: 1 },
    { lo: 100, hi: 300, t60: 4.4, amp: 0.7 },
    { lo: 260, hi: 700, t60: 2.2, amp: 0.42 },
  ], 0.019, sum);

  // 心：滤掉低频，收一点刺耳的高频
  const mindTone = filter('highpass', 160, 0.5, filter('highshelf', 4200, 0.7, sum, -5));
  const mindAir = reverb(2.8, 0.018, [
    { lo: 260, hi: 2200, t60: 2.9, amp: 1 },
    { lo: 1800, hi: 5200, t60: 1.5, amp: 0.55 },
  ], 0.0083, sum);

  // 音乐四个入口各自先过一个闸，压低音乐时一起动
  const gates: GainNode[] = [];
  const gate = (): GainNode => {
    const g = gain(MUSIC_LEVEL);
    gates.push(g);
    return g;
  };
  const entry = (g: AudioNode): Ports => ({ ground: { dry: g, wet: g }, mind: { dry: g, wet: g } });
  const low = gate();
  low.connect(groundTone);
  low.connect(gain(0.8, groundCoda));
  const near = gate();
  near.connect(mindTone);
  near.connect(gain(0.45, mindAir));
  const far = gate();
  far.connect(gain(0.3, mindTone));
  far.connect(gain(1, mindAir));
  const pad = gate();
  pad.connect(sum);
  pad.connect(gain(0.35, groundCoda));
  pad.connect(gain(0.25, mindAir));
  const padLevel = gain(1, pad);
  const padTone = filter('lowpass', 1200, 0.4, padLevel);

  /** 还没到期的压低请求 */
  let ducks: { depth: number; from: number; until: number }[] = [];
  return {
    ctx, kit, padTone, padLevel, fade,
    sfx: { ground: { dry: groundTone, wet: groundCoda }, mind: { dry: mindTone, wet: mindAir } },
    music: { pad: entry(padTone), low: entry(low), near: entry(near), far: entry(far) },
    duck(depth, at, hold) {
      // 几个音效会同时要求压低音乐，登记的先后也未必就是响起的先后（有的还在排队），
      // 所以每次都从 at 起重排：任何时刻听其中最深的，它一到期就让位给剩下的
      ducks = ducks.filter((d) => d.until > at);
      const deepest = (t: number): number => Math.min(1, ...ducks.filter((d) => d.from <= t && t < d.until).map((d) => d.depth));
      let last = deepest(at);
      ducks.push({ depth, from: at, until: at + hold });
      const edges = new Set(ducks.flatMap((d) => [d.from, d.until]).filter((t) => t >= at).sort((a, b) => a - b));
      for (const g of gates) g.gain.cancelScheduledValues(at);
      for (const t of edges) {
        const to = deepest(t);
        for (const g of gates) g.gain.setTargetAtTime(MUSIC_LEVEL * to, t, to < last ? 0.12 : 1.1); // 压得快，放得慢
        last = to;
      }
    },
  };
}

/** 输入先乘 0.5 再查表，因此曲线覆盖 ±2；0.7 以内是严格的直线，完全不改变音色 */
function clipCurve(): Float32Array<ArrayBuffer> {
  const n = 4097;
  const knee = 0.7;
  const curve = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = ((i / (n - 1)) * 2 - 1) * 2;
    const m = Math.abs(x);
    const y = m <= knee ? m : knee + (CEILING - knee) * Math.tanh((m - knee) / (CEILING - knee));
    curve[i] = Math.sign(x) * y;
  }
  return curve;
}

// ───────────────────────── 一次发声 ─────────────────────────

/** 打击包络：极短的直线起音，指数衰减到 -60 dB，最后几毫秒归零。返回结束时刻 */
function strike(p: AudioParam, t: number, level: number, atk: number, hold: number, dec: number): number {
  const peak = Math.max(level, 1e-5); // 指数曲线到不了零
  const top = t + atk;
  const end = top + hold + dec;
  p.setValueAtTime(0, t);
  p.linearRampToValueAtTime(peak, top);
  if (hold > 0) p.setValueAtTime(peak, top + hold);
  p.exponentialRampToValueAtTime(peak * 0.001, end);
  p.linearRampToValueAtTime(0, end + 0.01);
  return end + 0.012;
}

/** 隆起包络：升余弦起落，用于铺底与长音。返回结束时刻 */
function swell(p: AudioParam, t: number, peak: number, atk: number, hold: number, dec: number): number {
  const up = new Float32Array(33);
  const down = new Float32Array(33);
  for (let i = 0; i < 33; i++) {
    up[i] = peak * (0.5 - 0.5 * Math.cos((Math.PI * i) / 32));
    down[32 - i] = up[i]!;
  }
  p.setValueAtTime(0, t);
  p.setValueCurveAtTime(up, t, atk);
  p.setValueCurveAtTime(down, t + atk + hold + 0.001, dec);
  return t + atk + hold + dec + 0.005;
}

/** 纺锤包络：月震的样子。crest 是最强处的相对位置，震源越远鼓起得越慢 */
function spindle(p: AudioParam, t: number, peak: number, seconds: number, crest: number): number {
  const curve = new Float32Array(97);
  for (let i = 1; i < 96; i++) {
    const x = i / 96 / crest;
    curve[i] = peak * x ** -0.75 * Math.exp(0.75 - 0.75 / x - 0.42 * (x - 1)) * Math.min(1, (96 - i) / 20);
  }
  p.setValueAtTime(0, t);
  p.setValueCurveAtTime(curve, t, seconds);
  return t + seconds + 0.005;
}

interface VoiceInit {
  rig: Rig;
  ports: Ports;
  /** 起始时刻（上下文时钟） */
  at: number;
  /** 当前音乐的主音频率；音效的音高都是它的倍数，所以永远合调 */
  root: number;
  rnd: Rng;
  level: number;
  pan: number;
  /** 送往地面余响与脑内余响的量 */
  coda: number;
  air: number;
  onEnd?: (v: Voice) => void;
}

interface Placed {
  /** 相对于整个声音起点的秒数 */
  at?: number;
  /** 峰值振幅 */
  a: number;
  pan?: number;
  bus?: Bus;
}

interface Tone extends Placed {
  f: number;
  /** 滑向的频率与用时 */
  to?: number;
  glide?: number;
  wave?: Wave;
  atk?: number;
  hold?: number;
  dec: number;
  /** 起落都用升余弦，适合长音 */
  soft?: boolean;
  /** 叠一个略微失谐的弱声部，每秒"拍"这么多次 */
  beat?: number;
  /** 颤音：每秒次数与幅度（音分） */
  vib?: readonly [number, number];
  /** 低通截止频率，以及在衰减期间滑向的值 */
  lp?: number;
  lpTo?: number;
}

/** 一次发声的全部节点。声源放完后自动拆除，也可以中途掐断 */
export class Voice {
  readonly at: number;
  readonly root: number;
  readonly rnd: Rng;
  /** 最后一个声源停止的时刻 */
  end: number;
  private readonly init: VoiceInit;
  private readonly ctx: BaseAudioContext;
  private readonly exits = new Map<Bus, GainNode>();
  private readonly nodes: AudioNode[] = [];
  private readonly sources: AudioScheduledSourceNode[] = [];
  private pending = 0;
  private cut = false;

  constructor(init: VoiceInit) {
    this.init = init;
    this.ctx = init.rig.ctx;
    this.at = init.at;
    this.end = init.at;
    this.root = init.root;
    this.rnd = init.rnd;
  }

  /** 1 上下浮动 ±k 的随机倍率，让重复的声音不像复制粘贴 */
  vary(k: number): number {
    return 1 + (this.rnd() * 2 - 1) * k;
  }

  /**
   * 低沉的一记：音高急坠后稳住，混一点尘土。
   * knock 是鼓身的中频敲击，衰减比基音快得多；没有它，小喇叭上这一记就等于不存在。
   */
  thud(o: Placed & { f: number; dec: number; drop?: number; fall?: number; grit?: number; cut?: number; knock?: number }): void {
    const t = this.at + (o.at ?? 0);
    const hit = (wave: Wave, f: number, a: number, dec: number): void => {
      const osc = this.osc(wave, f);
      osc.frequency.setValueAtTime(f * (o.drop ?? 2.4), t);
      osc.frequency.setTargetAtTime(f, t, o.fall ?? 0.028);
      const g = this.place(o, 'ground');
      osc.connect(g);
      this.run(osc, t, strike(g.gain, t, a, 0.004, 0, dec));
    };
    hit('earth', o.f, o.a, o.dec);
    const knock = o.knock ?? 0.5;
    if (knock > 0) hit('pure', o.f * 3.1, o.a * knock, Math.min(0.16, o.dec * 0.45));
    if (o.grit) this.dust({ ...o, a: o.a * o.grit, dec: Math.min(0.14, o.dec * 0.4), f: o.cut ?? 520 });
  }

  /** 敲石：自由棒的几个振动模态，越高的衰减越快 */
  stone(o: Placed & { f: number; dec: number; hard?: number }): void {
    const hard = o.hard ?? 0.5;
    const modes = [[1, 1, 1], [2.756, 0.5 * hard, 0.42], [5.404, 0.28 * hard, 0.2]] as const;
    for (const [ratio, amp, life] of modes) {
      this.tone({ ...o, bus: o.bus ?? 'ground', wave: 'pure', f: o.f * ratio, a: o.a * amp, atk: 0.004, dec: o.dec * life });
    }
  }

  /** 钟：两算子调频，亮度比音量衰减得快 */
  bell(o: Placed & { f: number; dec: number; index?: number; ratio?: number; atk?: number }): void {
    const t = this.at + (o.at ?? 0);
    const car = this.osc('pure', o.f);
    const mod = this.osc('pure', o.f * (o.ratio ?? 2));
    const depth = this.gain(0);
    const swing = o.f * (o.index ?? 1);
    depth.gain.setValueAtTime(swing, t);
    depth.gain.exponentialRampToValueAtTime(swing * 0.02, t + o.dec * 0.5);
    mod.connect(depth).connect(car.frequency);
    const g = this.place(o, 'mind');
    car.connect(g);
    const end = strike(g.gain, t, o.a, o.atk ?? 0.005, 0, o.dec);
    this.run(car, t, end);
    this.run(mod, t, end);
  }

  /** 通用乐音 */
  tone(o: Tone): void {
    const t = this.at + (o.at ?? 0);
    const atk = o.atk ?? 0.01;
    const hold = o.hold ?? 0;
    const g = this.place(o, 'mind');
    const end = o.soft ? swell(g.gain, t, o.a, atk, hold, o.dec) : strike(g.gain, t, o.a, atk, hold, o.dec);
    let into: AudioNode = g;
    if (o.lp) {
      const f = this.filter('lowpass', o.lp, 0.6);
      f.frequency.setValueAtTime(o.lp, t);
      if (o.lpTo) f.frequency.exponentialRampToValueAtTime(o.lpTo, end);
      f.connect(g);
      into = f;
    }
    // 两个声部一强一弱：听得出在"拍"，谷底却不会整个消失
    const voices = o.beat ? [[0, 0.72], [o.beat, 0.28]] as const : [[0, 1]] as const;
    for (const [shift, share] of voices) {
      const osc = this.osc(o.wave ?? 'light', o.f + shift);
      if (o.to) {
        osc.frequency.setValueAtTime(o.f + shift, t);
        osc.frequency.exponentialRampToValueAtTime(o.to + shift, t + (o.glide ?? atk + hold + o.dec));
      }
      if (o.vib) {
        const lfo = this.osc('pure', o.vib[0]);
        const depth = this.gain(0);
        depth.gain.setValueAtTime(0, t);
        depth.gain.linearRampToValueAtTime(o.vib[1], t + atk + 0.4);
        lfo.connect(depth).connect(osc.detune);
        this.run(lfo, t, end);
      }
      if (share < 1) osc.connect(this.gain(share)).connect(into);
      else osc.connect(into);
      this.run(osc, t, end);
    }
  }

  /** 一把尘土或碎砾；给出 crest 时用纺锤包络（隆隆的震动） */
  dust(o: Placed & {
    f: number; dec: number; to?: number; atk?: number; hold?: number; q?: number;
    type?: BiquadFilterType; gravel?: boolean; crest?: number;
  }): void {
    const t = this.at + (o.at ?? 0);
    const g = this.place(o, 'ground');
    const end = o.crest ? spindle(g.gain, t, o.a, o.dec, o.crest) : strike(g.gain, t, o.a, o.atk ?? 0.003, o.hold ?? 0, o.dec);
    const f = this.filter(o.type ?? 'lowpass', o.f, o.q ?? 0.6);
    if (o.to) {
      f.frequency.setValueAtTime(o.f, t);
      f.frequency.exponentialRampToValueAtTime(o.to, end);
    }
    f.connect(g);
    const src = this.ctx.createBufferSource();
    src.buffer = o.gravel ? this.init.rig.kit.gravel : this.init.rig.kit.dust;
    src.loop = true;
    src.connect(f);
    this.run(src, t, end, this.rnd() * src.buffer.duration);
  }

  /** 在 fade 秒内掐断 */
  stop(now: number, fade: number): void {
    if (this.cut) return;
    this.cut = true;
    for (const g of this.exits.values()) {
      g.gain.cancelScheduledValues(now);
      g.gain.setTargetAtTime(0, now, fade / 5);
    }
    for (const s of this.sources) s.stop(now + fade);
    this.end = Math.min(this.end, now + fade);
  }

  private osc(wave: Wave, f: number): OscillatorNode {
    const o = this.ctx.createOscillator();
    o.setPeriodicWave(this.init.rig.kit.waves[wave]);
    o.frequency.value = f;
    return o;
  }

  private gain(value: number): GainNode {
    const g = this.ctx.createGain();
    g.gain.value = value;
    return g;
  }

  private filter(type: BiquadFilterType, f: number, q: number): BiquadFilterNode {
    const b = this.ctx.createBiquadFilter();
    b.type = type;
    b.frequency.value = f;
    b.Q.value = q;
    return b;
  }

  /**
   * 建一个包络增益并接到出口，返回它。
   * 居中的音也要过一次声像节点：单声道转立体声会降 3 dB，不能有的音降、有的音不降，
   * 何况各浏览器对"时而单声道时而立体声"的混音算法并不一致。
   */
  private place(o: Placed, fallback: Bus): GainNode {
    const g = this.gain(0);
    g.connect(this.panner(o.pan ?? 0)).connect(this.exit(o.bus ?? fallback));
    return g;
  }

  private exit(bus: Bus): GainNode {
    const old = this.exits.get(bus);
    if (old) return old;
    const { ports, level, pan, coda, air } = this.init;
    const g = this.gain(level);
    g.channelCount = 2;
    g.channelCountMode = 'explicit';
    const out = pan ? g.connect(this.panner(pan)) : g;
    out.connect(ports[bus].dry);
    this.nodes.push(g, out);
    const send = bus === 'ground' ? coda : air;
    if (send > 0) {
      const w = this.gain(send);
      out.connect(w).connect(ports[bus].wet);
      this.nodes.push(w);
    }
    this.exits.set(bus, g);
    return g;
  }

  /** 旧浏览器没有立体声像节点时退回到居中 */
  private panner(pan: number): AudioNode {
    if (typeof this.ctx.createStereoPanner !== 'function') return this.gain(Math.SQRT1_2);
    const p = this.ctx.createStereoPanner();
    p.pan.value = clamp(pan, -1, 1);
    return p;
  }

  private run(src: AudioScheduledSourceNode, from: number, to: number, offset?: number): void {
    this.pending++;
    this.sources.push(src);
    this.end = Math.max(this.end, to);
    src.onended = () => {
      src.disconnect();
      if (--this.pending === 0) this.dispose();
    };
    if (offset === undefined) src.start(from);
    else (src as AudioBufferSourceNode).start(from, offset);
    src.stop(to);
  }

  private dispose(): void {
    for (const n of this.nodes) n.disconnect();
    this.nodes.length = 0;
    this.sources.length = 0;
    this.exits.clear();
    this.init.onEnd?.(this);
  }
}

// ───────────────────────── 音效配方 ─────────────────────────

interface Sound {
  /** 响度校准系数，由离线测量定出 */
  g: number;
  /** 送往地面余响、脑内余响的量 */
  coda: number;
  air: number;
  /** 要紧程度 0..3。名额用尽时先牺牲小的，错峰时小的也更没耐心；3 是大事，无论如何都要响 */
  rank: number;
  /** 同名音效的最小间隔（秒），避免一帧里几十个单位同时行动时糊成一片 */
  gap: number;
  /** 占用错峰通道的秒数：回合结算会同时冒出一堆消息音，让它们依次响；0 表示立即响 */
  lane: number;
  /** 需要时把音乐压到多少、压多久 */
  duck?: readonly [depth: number, hold: number];
  play(v: Voice): void;
}

export const SOUNDS: Readonly<Record<SoundId, Sound>> = {
  // ── 界面 ──

  /** 指甲碰一下烧结砖 */
  click: {
    g: 0.36, coda: 0, air: 0.05, rank: 0, gap: 0.03, lane: 0,
    play(v) {
      v.thud({ f: 165 * v.vary(0.04), a: 0.5, dec: 0.075, drop: 1.8, fall: 0.012, grit: 0.3, cut: 900 });
      v.bell({ f: v.root * 20, a: 0.06, dec: 0.05, index: 0.4 });
    },
  },
  /** 石头应了一声，心里随之一亮 */
  select: {
    g: 0.8, coda: 0.15, air: 0.3, rank: 0, gap: 0.05, lane: 0,
    play(v) {
      v.stone({ f: v.root * 4, a: 0.5, dec: 0.26, hard: 0.4 });
      v.tone({ at: 0.035, f: v.root * 12, a: 0.16, atk: 0.02, dec: 0.42, wave: 'glass' });
    },
  },
  /** 两记发闷的钝响，后一记低半音：地面不答应 */
  deny: {
    g: 0.32, coda: 0.05, air: 0, rank: 1, gap: 0.12, lane: 0,
    play(v) {
      const f = v.root * 2;
      v.tone({ f, a: 0.5, atk: 0.006, hold: 0.03, dec: 0.12, wave: 'horn', lp: 520, bus: 'ground' });
      v.tone({ at: 0.13, f: f * 15 / 16, a: 0.55, atk: 0.006, hold: 0.05, dec: 0.2, wave: 'horn', lp: 420, bus: 'ground' });
      v.thud({ f: 70, a: 0.4, dec: 0.1, grit: 0.2 });
      v.thud({ at: 0.13, f: 62, a: 0.45, dec: 0.16, grit: 0.2 });
    },
  },
  /** 晷针的影子挪过一格 */
  turn: {
    g: 0.39, coda: 0.25, air: 0.25, rank: 0, gap: 0.2, lane: 0,
    play(v) {
      v.stone({ f: v.root * 6, a: 0.4, dec: 0.16, hard: 0.7 });
      v.stone({ at: 0.11, f: v.root * 4, a: 0.6, dec: 0.4, hard: 0.5 });
      v.thud({ at: 0.11, f: 62, a: 0.3, dec: 0.2, grit: 0.15 });
    },
  },

  // ── 单位 ──

  /** 六分之一重力下的大步：一长一短地蹦，脚下是碎月壤 */
  move: {
    g: 0.9, coda: 0.12, air: 0, rank: 0, gap: 0.07, lane: 0,
    play(v) {
      const steps = [[0, 1], [0.13, 0.7], [0.4, 0.85], [0.52, 0.55]] as const;
      for (const [at, k] of steps) {
        const t = at * v.vary(0.06);
        const side = v.vary(1) - 1;
        v.thud({ at: t, f: 74 * v.vary(0.08), a: 0.5 * k, dec: 0.13, drop: 1.9, fall: 0.018, pan: side * 0.2 });
        v.dust({ at: t + 0.006, a: 0.9 * k, dec: 0.09, f: 760, gravel: true, pan: side * 0.3 });
        v.dust({ at: t, a: 0.28 * k, dec: 0.07, f: 430 * v.vary(0.15), pan: side * 0.2 });
      }
    },
  },
  /** 先是蹬地的沙沙声，然后结结实实撞上 */
  attack: {
    g: 0.39, coda: 0.4, air: 0, rank: 1, gap: 0.08, lane: 0,
    play(v) {
      v.dust({ a: 0.45, atk: 0.09, dec: 0.05, f: 260, to: 620, q: 1.1, type: 'bandpass' });
      v.thud({ at: 0.1, f: 62 * v.vary(0.05), a: 0.9, dec: 0.42, drop: 3, grit: 0.45, cut: 700, knock: 0.6 });
      v.stone({ at: 0.1, f: 196 * v.vary(0.06), a: 0.55, dec: 0.26, hard: 1 });
      v.thud({ at: 0.23, f: 68 * v.vary(0.05), a: 0.4, dec: 0.22, grit: 0.4 });
      v.dust({ at: 0.13, a: 0.6, dec: 0.4, f: 700, gravel: true });
    },
  },
  /** 绷紧的东西突然松开，后坐力先从脚底传来；石头飞过去的时候是没有声音的 */
  shot: {
    g: 0.55, coda: 0.3, air: 0.2, rank: 1, gap: 0.08, lane: 0,
    play(v) {
      v.bell({ f: 330 * v.vary(0.05), a: 0.5, dec: 0.11, index: 3, ratio: 1.41, bus: 'ground' });
      v.thud({ at: 0.004, f: 78 * v.vary(0.05), a: 0.85, dec: 0.32, drop: 3.4, fall: 0.022, grit: 0.35, cut: 800 });
      v.tone({ at: 0.01, f: v.root * 14, to: v.root * 7, glide: 0.2, a: 0.1, atk: 0.006, dec: 0.24, wave: 'pure' });
      v.dust({ at: 0.03, a: 0.35, dec: 0.22, f: 640, gravel: true });
    },
  },
  /** 落点：石头崩开，碎屑慢慢落回来 */
  hit: {
    g: 0.48, coda: 0.4, air: 0, rank: 1, gap: 0.08, lane: 0,
    play(v) {
      v.thud({ f: 68 * v.vary(0.06), a: 0.8, dec: 0.3, drop: 2.7, grit: 0.6, cut: 700, knock: 0.7 });
      v.stone({ f: 151 * v.vary(0.08), a: 0.5, dec: 0.18, hard: 1 });
      v.dust({ at: 0.05, a: 1.5, dec: 0.62, f: 900, to: 420, gravel: true });
    },
  },
  /** 身体倒下很轻，体内那点荧光闪了几下，灭了 */
  die: {
    g: 0.69, coda: 0.35, air: 0.6, rank: 2, gap: 0.12, lane: 0,
    play(v) {
      v.thud({ at: 0.05, f: 57, a: 0.6, dec: 0.4, drop: 1.8, grit: 0.4, cut: 420 });
      const r = v.root;
      const flicker = [[0, 9, 0.34, 0.2], [0.15, 8, 0.3, 0.2], [0.33, 7.2, 0.24, 0.24], [0.58, 6, 0.2, 0.75]] as const;
      for (const [at, n, a, dec] of flicker) {
        v.tone({ at, f: r * n, to: r * n * 0.94, glide: dec, a, atk: 0.012, dec, wave: 'glass' });
      }
    },
  },
  /** 立桩两下，灯次第亮起：这里从此有人 */
  found: {
    g: 0.46, coda: 0.4, air: 0.5, rank: 2, gap: 0.3, lane: 0.3, duck: [0.55, 1.6],
    play(v) {
      const r = v.root;
      v.thud({ f: 58, a: 0.75, dec: 0.35, grit: 0.4 });
      v.stone({ f: r * 3, a: 0.3, dec: 0.25, hard: 0.9 });
      v.thud({ at: 0.24, f: 50, a: 1, dec: 0.85, drop: 2.8, grit: 0.45 });
      v.stone({ at: 0.24, f: r * 4, a: 0.36, dec: 0.6, hard: 0.9 });
      const chord = [[2, 0.26], [3, 0.24], [4, 0.2], [5, 0.15], [6, 0.12]] as const;
      chord.forEach(([n, a], i) => {
        v.tone({ at: 0.28 + i * 0.09, f: r * n, a, atk: 0.3, hold: 0.35, dec: 1.7, soft: true, beat: 0.6, wave: 'valve', bus: i < 2 ? 'ground' : 'mind' });
      });
      v.bell({ at: 0.62, f: r * 12, a: 0.13, dec: 1.4, index: 0.5 });
    },
  },
  /** 三记重鼓；小三度抬成大三度，旗子换了颜色 */
  capture: {
    g: 0.24, coda: 0.45, air: 0.4, rank: 2, gap: 0.3, lane: 0.3, duck: [0.45, 1.6],
    play(v) {
      const r = v.root;
      v.thud({ f: 64, a: 0.7, dec: 0.3, grit: 0.4 });
      v.thud({ at: 0.17, f: 64, a: 0.7, dec: 0.3, grit: 0.4 });
      v.thud({ at: 0.45, f: 49, a: 1, dec: 1, drop: 3, grit: 0.5 });
      v.stone({ at: 0.45, f: r * 4, a: 0.3, dec: 0.7, hard: 1 });
      v.tone({ at: 0.45, f: r * 2, a: 0.3, atk: 0.07, hold: 0.5, dec: 1.2, soft: true, wave: 'horn', lp: 620, bus: 'ground' });
      v.tone({ at: 0.45, f: r * 3, a: 0.24, atk: 0.07, hold: 0.5, dec: 1.2, soft: true, wave: 'horn', lp: 760, bus: 'ground' });
      v.tone({ at: 0.45, f: r * 4.8, to: r * 5, glide: 0.75, a: 0.17, atk: 0.12, hold: 0.6, dec: 1.2, soft: true, beat: 0.8, wave: 'valve' });
      v.tone({ at: 0.8, f: r * 8, a: 0.12, atk: 0.2, hold: 0.3, dec: 1.2, soft: true, wave: 'glass' });
    },
  },

  // ── 城市 ──

  /** 最后三块石头各就各位 */
  built: {
    g: 0.43, coda: 0.35, air: 0.4, rank: 1, gap: 0.12, lane: 0.22,
    play(v) {
      const r = v.root;
      v.stone({ f: r * 4, a: 0.5, dec: 0.28, hard: 0.9 });
      v.thud({ f: 82, a: 0.35, dec: 0.12, grit: 0.4 });
      v.stone({ at: 0.14, f: r * 5, a: 0.5, dec: 0.3, hard: 0.9 });
      v.thud({ at: 0.14, f: 82, a: 0.35, dec: 0.12, grit: 0.4 });
      v.stone({ at: 0.32, f: r * 6, a: 0.6, dec: 0.75, hard: 0.8 });
      v.thud({ at: 0.32, f: 60, a: 0.6, dec: 0.4, grit: 0.4 });
      v.tone({ at: 0.35, f: r * 12, a: 0.12, atk: 0.03, dec: 0.9, wave: 'glass' });
    },
  },
  /** 苔往上拱：三个圆滚滚的上滑音 */
  grow: {
    g: 0.49, coda: 0.2, air: 0.4, rank: 0, gap: 0.12, lane: 0.14,
    play(v) {
      const r = v.root;
      [4, 5, 6].forEach((n, i) => {
        const at = i * 0.115;
        v.tone({ at, f: r * n * 0.72, to: r * n, glide: 0.09, a: 0.36, atk: 0.03, hold: 0.03, dec: 0.2 + i * 0.14, wave: 'light', bus: 'ground' });
        v.tone({ at: at + 0.02, f: r * n * 1.5, to: r * n * 2, glide: 0.09, a: 0.13, atk: 0.035, dec: 0.24 + i * 0.16, wave: 'glass' });
      });
    },
  },

  // ── 心：科技、信条、发现 ──

  /** 想通了：第 8、10、12、15、18 泛音依次点亮，最后留下一片大九和弦 */
  tech: {
    g: 0.48, coda: 0.2, air: 0.55, rank: 2, gap: 0.4, lane: 0.6, duck: [0.6, 1.4],
    play(v) {
      const r = v.root;
      const notes = [[0, 8, 0.9], [0.1, 10, 0.9], [0.2, 12, 1.1], [0.3, 15, 1.2], [0.46, 18, 2.2]] as const;
      notes.forEach(([at, n, dec], i) => {
        v.bell({ at, f: r * n, a: i === 4 ? 0.3 : 0.26, dec, index: 0.9, ratio: 2, pan: (i - 2) * 0.12 });
      });
      v.tone({ at: 0.1, f: r * 4, a: 0.16, atk: 0.25, hold: 0.2, dec: 1.6, soft: true, beat: 0.5, wave: 'valve' });
      v.tone({ at: 0.46, f: r * 6, a: 0.13, atk: 0.12, hold: 0.2, dec: 1.7, soft: true, beat: 0.7, wave: 'light' });
      v.tone({ at: 0.46, f: r * 10, a: 0.08, atk: 0.12, hold: 0.2, dec: 1.7, soft: true, beat: 0.9, wave: 'light' });
    },
  },
  /** 一口调准的大钟，众人齐声应和 */
  doctrine: {
    g: 0.38, coda: 0.45, air: 0.6, rank: 2, gap: 0.5, lane: 0.6, duck: [0.5, 2.4],
    play(v) {
      const r = v.root;
      const chime = [[1, 0.5, 2.6], [2, 0.42, 2.3], [2.4, 0.16, 1.5], [3, 0.2, 1.7], [4, 0.2, 1.4], [6, 0.08, 0.9]] as const;
      for (const [n, a, dec] of chime) v.tone({ f: r * n, a, atk: 0.006, dec, wave: 'pure', bus: 'ground' });
      v.thud({ f: 52, a: 0.45, dec: 0.5, grit: 0.25 });
      const choir = [[4, 0.17], [6, 0.15], [8, 0.11], [9, 0.07]] as const;
      choir.forEach(([n, a], i) => {
        v.tone({ at: 0.22 + i * 0.13, f: r * n, a, atk: 0.55, hold: 0.8, dec: 1.6, soft: true, beat: 1.3, vib: [4.6, 7], wave: 'horn', lp: 900, pan: (i - 1.5) * 0.3 });
      });
      v.bell({ at: 1.15, f: r * 12, a: 0.1, dec: 1.7, index: 0.6 });
    },
  },
  /** 翻过坑缘，第一次看见它：开阔的四五度，慢而远 */
  landmark: {
    g: 0.43, coda: 0.4, air: 0.8, rank: 2, gap: 0.4, lane: 0.6, duck: [0.6, 1.8],
    play(v) {
      const r = v.root;
      v.thud({ f: 54, a: 0.4, dec: 0.6, drop: 1.7, grit: 0.2 });
      const view = [[0, 6, 0.24, -0.35], [0.26, 9, 0.22, 0.3], [0.56, 8, 0.2, -0.1], [0.92, 12, 0.2, 0.2]] as const;
      for (const [at, n, a, pan] of view) {
        v.tone({ at, f: r * n, a, atk: 0.07, hold: 0.12, dec: 1.7, beat: 0.8, wave: 'glass', pan });
      }
      v.tone({ at: 0.05, f: r * 3, a: 0.2, atk: 0.5, hold: 0.6, dec: 1.6, soft: true, beat: 0.4, wave: 'light', bus: 'ground' });
      v.bell({ at: 0.95, f: r * 24, a: 0.045, dec: 1.5, index: 0.5, pan: 0.4 });
    },
  },
  /** 一个在白天，一个在黑夜；两条声部从刺耳的大二度走到纯五度，然后一起落锤 */
  covenant: {
    g: 0.38, coda: 0.4, air: 0.6, rank: 2, gap: 0.5, lane: 0.6, duck: [0.5, 2.2],
    play(v) {
      const r = v.root;
      v.tone({ f: r * 9, to: r * 12, glide: 0.95, a: 0.2, atk: 0.2, hold: 1, dec: 1.5, soft: true, beat: 0.7, wave: 'glass', pan: 0.45 });
      v.tone({ f: r * 4.5, to: r * 4, glide: 0.95, a: 0.27, atk: 0.2, hold: 1, dec: 1.5, soft: true, beat: 0.5, wave: 'valve', pan: -0.45 });
      v.tone({ f: r * 4, to: r * 6, glide: 0.95, a: 0.18, atk: 0.2, hold: 1, dec: 1.5, soft: true, beat: 0.5, wave: 'light', pan: -0.1 });
      v.thud({ at: 1.02, f: 55, a: 0.75, dec: 0.8, grit: 0.3 });
      v.stone({ at: 1.02, f: r * 4, a: 0.34, dec: 0.8, hard: 0.6 });
      v.bell({ at: 1.04, f: r * 16, a: 0.13, dec: 1.6, index: 0.7 });
    },
  },

  // ── 战争与光路 ──

  /** 号角贴着地面传来，两支相差半音；鼓点越收越紧 */
  war: {
    g: 0.25, coda: 0.45, air: 0, rank: 3, gap: 0.8, lane: 0.7, duck: [0.3, 2.6],
    play(v) {
      const r = v.root;
      v.tone({ f: r * 1.94, to: r * 2, glide: 0.4, a: 0.42, atk: 0.14, hold: 0.95, dec: 1, wave: 'horn', lp: 640, lpTo: 200, bus: 'ground', vib: [5.1, 9] });
      v.tone({ at: 0.12, f: r * 2 * 16 / 15, a: 0.3, atk: 0.25, hold: 0.8, dec: 0.9, wave: 'horn', lp: 560, lpTo: 200, bus: 'ground' });
      v.tone({ at: 0.12, f: r * 3, a: 0.2, atk: 0.3, hold: 0.7, dec: 0.9, wave: 'horn', lp: 700, lpTo: 220, bus: 'ground' });
      const drums = [[0, 0.7], [0.36, 0.6], [0.64, 0.65], [0.86, 0.7], [1.03, 0.75], [1.3, 1]] as const;
      for (const [at, a] of drums) {
        v.thud({ at, f: a === 1 ? 46 : 60, a, dec: a === 1 ? 1.1 : 0.28, drop: 2.8, grit: 0.45 });
      }
    },
  },
  /** 第一座塔看见太阳，最后一座塔看见第一座塔：光一站一站地跑过去 */
  link: {
    g: 0.4, coda: 0.2, air: 0.55, rank: 1, gap: 0.25, lane: 0.35,
    play(v) {
      const r = v.root;
      [6, 8, 9, 12, 16].forEach((n, i) => {
        const last = i === 4;
        v.bell({ at: i * 0.085, f: r * n, a: last ? 0.28 : 0.2 + i * 0.012, dec: last ? 1.3 : 0.4, index: 0.8, pan: -0.6 + i * 0.3 });
      });
      v.tone({ f: r * 2, to: r * 3, glide: 0.36, a: 0.3, atk: 0.3, hold: 0.05, dec: 0.8, soft: true, wave: 'valve', bus: 'ground' });
      v.thud({ at: 0.34, f: 66, a: 0.3, dec: 0.3, grit: 0.15 });
    },
  },
  /** 绷断的缆：高音瞬间坠进地里，余下的几座塔挨个熄灭 */
  cut: {
    g: 0.48, coda: 0.35, air: 0.35, rank: 1, gap: 0.2, lane: 0,
    play(v) {
      const r = v.root;
      v.tone({ f: r * 13, to: r * 1.7, glide: 0.2, a: 0.42, atk: 0.003, dec: 0.36, wave: 'valve', lp: 2400, lpTo: 260 });
      v.thud({ at: 0.02, f: 66, a: 0.8, dec: 0.4, drop: 3.2, grit: 0.6, cut: 800 });
      v.dust({ at: 0.02, a: 0.4, dec: 0.3, f: 700, gravel: true });
      const dying = [[0.2, 9.6, 0.15], [0.33, 8, 0.12], [0.5, 6.4, 0.1]] as const;
      dying.forEach(([at, n, a], i) => {
        v.tone({ at, f: r * n, to: r * n * 0.9, glide: 0.16, a, atk: 0.005, dec: 0.16 + i * 0.12, wave: 'glass', pan: -0.4 + i * 0.4 });
      });
    },
  },

  // ── 天象 ──

  /** 没有呼啸，没有预兆：地面突然塌了一下，然后响很久 */
  meteor: {
    g: 0.29, coda: 0.8, air: 0, rank: 3, gap: 0.6, lane: 0.5, duck: [0.35, 2.2],
    play(v) {
      v.thud({ f: 40, a: 0.9, dec: 1.2, drop: 4.2, fall: 0.05, grit: 0.7, cut: 700, knock: 0.7 });
      v.thud({ at: 0.012, f: 92, a: 0.65, dec: 0.4, drop: 2.2, grit: 0.5, cut: 900 });
      v.stone({ f: 124, a: 0.4, dec: 0.35, hard: 1 });
      v.dust({ at: 0.03, a: 0.9, dec: 3.6, f: 560, to: 130, crest: 0.17 });
      v.dust({ at: 0.14, a: 1.8, dec: 2.1, f: 900, to: 380, gravel: true });
    },
  },
  /** 泛音自下而上一层层照亮；石头受热，噼啪开裂（热月震真的发生在日出前后） */
  sunrise: {
    g: 0.38, coda: 0.3, air: 0.6, rank: 2, gap: 1, lane: 0.8, duck: [0.55, 2.6],
    play(v) {
      const r = v.root;
      const light = [[2, 0.3], [3, 0.26], [4, 0.22], [5, 0.17], [6, 0.14], [8, 0.11], [10, 0.08], [12, 0.06]] as const;
      light.forEach(([n, a], i) => {
        v.tone({ at: i * 0.2, f: r * n, a, atk: 0.9, hold: 0.5, dec: 1.9, soft: true, beat: 0.3 + i * 0.1, wave: 'light', bus: i < 2 ? 'ground' : 'mind', pan: i < 2 ? 0 : (i % 2 ? 0.35 : -0.35) });
      });
      v.bell({ at: 1.7, f: r * 16, a: 0.13, dec: 2, index: 0.6, pan: 0.2 });
      v.bell({ at: 1.95, f: r * 24, a: 0.06, dec: 1.7, index: 0.5, pan: -0.2 });
      crackle(v, 5, 0.3, 2.4, 0.2);
    },
  },
  /** 同一束光倒着收回去，只剩最低的一根弦，和石头变冷时的开裂 */
  sunset: {
    g: 0.35, coda: 0.4, air: 0.6, rank: 2, gap: 1, lane: 0.8, duck: [0.55, 2.8],
    play(v) {
      const r = v.root;
      const light = [[12, 0.08], [9, 0.12], [8, 0.13], [6, 0.17], [4, 0.24], [3, 0.27]] as const;
      light.forEach(([n, a], i) => {
        v.tone({ f: r * n, to: r * n * 0.985, glide: 1.4 + i * 0.5, a, atk: 0.35, hold: i * 0.3, dec: 1 + i * 0.25, soft: true, beat: 0.4, wave: 'light', bus: i < 4 ? 'mind' : 'ground', pan: i < 4 ? (i % 2 ? 0.35 : -0.35) : 0 });
      });
      v.tone({ at: 0.9, f: r, a: 0.24, atk: 1, hold: 0.6, dec: 1.9, soft: true, wave: 'earth', bus: 'ground' });
      v.tone({ at: 0.75, f: r * 9, a: 0.14, atk: 0.08, dec: 1.1, wave: 'glass', pan: 0.2 });
      v.tone({ at: 1.35, f: r * 7.2, a: 0.13, atk: 0.08, dec: 1.7, wave: 'glass', pan: -0.2 });
      crackle(v, 6, 0.8, 3.2, 0.22);
    },
  },
  /** 光被弯折、染红：所有音高一起沉下去半音，全黑的一刻地面轻轻一顿，再慢慢浮回来 */
  eclipse: {
    g: 0.44, coda: 0.5, air: 0.7, rank: 3, gap: 1, lane: 0.8, duck: [0.2, 4.6],
    play(v) {
      const r = v.root;
      const red = [[2, 0.34, 'ground'], [3, 0.24, 'ground'], [5.5, 0.16, 'mind'], [7, 0.14, 'mind'], [9, 0.09, 'mind']] as const;
      red.forEach(([n, a, bus], i) => {
        const pan = bus === 'mind' ? (i - 3) * 0.45 : 0;
        v.tone({ at: i * 0.12, f: r * n, to: r * n * 0.944, glide: 2.4, a, atk: 1.3, hold: 0.5, dec: 1, soft: true, beat: 1.6, wave: 'valve', bus, pan });
        v.tone({ at: 2.9 + i * 0.08, f: r * n * 0.944, to: r * n, glide: 1.6, a: a * 0.7, atk: 0.9, hold: 0.2, dec: 1.5, soft: true, beat: 1.1, wave: 'light', bus, pan: -pan });
      });
      v.thud({ at: 2.5, f: 41, a: 0.9, dec: 1.5, drop: 1.9, fall: 0.05, grit: 0.25, cut: 300 });
      v.dust({ at: 0.6, a: 0.5, dec: 4.2, f: 130, crest: 0.17 });
      v.tone({ at: 2.75, f: r * 21, a: 0.05, atk: 0.4, hold: 0.3, dec: 1.6, soft: true, beat: 2.2, wave: 'pure' });
    },
  },

  // ── 终局 ──

  /**
   * 别处来的声音。斯普特尼克一号：0.3 秒响、0.3 秒停。
   * 音高固定，不随月面音乐转调；掠过头顶时因多普勒效应微微下沉。
   */
  signal: {
    g: 0.55, coda: 0, air: 0.18, rank: 3, gap: 1, lane: 0.8, duck: [0.35, 3],
    play(v) {
      for (let i = 0; i < 5; i++) {
        const k = i / 4;
        const f = 1240 - 70 * ramp(k, 0, 1);
        const a = 0.3 * (0.55 + 0.45 * Math.sin(Math.PI * (0.15 + 0.7 * k)));
        const at = i * 0.6;
        const pan = lerp(-0.7, 0.7, k);
        v.tone({ at, f, to: f - 5, glide: 0.3, a, atk: 0.008, hold: 0.28, dec: 0.02, wave: 'valve', pan });
        v.dust({ at, a: a * 0.2, atk: 0.01, hold: 0.28, dec: 0.03, f: 1500, q: 2, type: 'bandpass', bus: 'mind', pan });
      }
      v.dust({ a: 0.035, atk: 0.4, hold: 1.9, dec: 0.6, f: 2100, q: 0.8, type: 'bandpass', bus: 'mind' });
    },
  },
  /**
   * 质量投射器：线圈等距排列、匀加速，所以脉冲时刻正比于序号的平方根，越来越密、越来越高。
   * 脱轨的一刻地面猛地一轻，全国熄灯，只剩一根细线往上飘。
   */
  launch: {
    g: 0.35, coda: 0.45, air: 0.7, rank: 3, gap: 1, lane: 1, duck: [0.15, 5],
    play(v) {
      const r = v.root;
      const coils = 26;
      const T = 2.9;
      for (let i = 0; i < coils; i++) {
        const k = Math.sqrt(i / coils);
        v.thud({ at: k * T, f: r * (1 + 3.4 * k), a: 0.42 + 0.2 * k, dec: lerp(0.3, 0.09, k), drop: 1.6, fall: 0.015, grit: 0.25, cut: 700 });
      }
      v.tone({ f: r * 1.5, to: r * 8, glide: T, a: 0.24, atk: 2.4, hold: 0.45, dec: 0.12, soft: true, wave: 'valve', beat: 2, lp: 1600, bus: 'ground' });
      v.tone({ at: 0.6, f: r * 3, to: r * 16, glide: T - 0.6, a: 0.13, atk: 2, hold: 0.25, dec: 0.12, soft: true, wave: 'light', beat: 3 });
      v.thud({ at: T, f: 38, a: 1, dec: 1.6, drop: 4, fall: 0.045, grit: 0.7, cut: 640 });
      v.dust({ at: T, a: 0.7, dec: 3, f: 210, to: 80, crest: 0.17 });
      v.tone({ at: T + 0.05, f: r * 16, to: r * 24, glide: 2.8, a: 0.13, atk: 0.05, hold: 0.3, dec: 2.8, wave: 'glass', beat: 1, vib: [5, 6] });
      v.tone({ at: T + 0.35, f: r * 6, a: 0.12, atk: 0.8, hold: 0.4, dec: 2, soft: true, wave: 'light', beat: 0.6, pan: -0.35 });
      v.tone({ at: T + 0.5, f: r * 9, a: 0.09, atk: 0.8, hold: 0.4, dec: 2, soft: true, wave: 'light', beat: 0.8, pan: 0.35 });
    },
  },
  /** 光绕月一周：十二个音贴着声场转一圈，回到出发的地方时，整个和弦在脚下合拢 */
  ring: {
    g: 0.27, coda: 0.45, air: 0.65, rank: 3, gap: 1, lane: 1, duck: [0.2, 4.4],
    play(v) {
      const r = v.root;
      const lap = [4, 4.5, 5, 6, 20 / 3, 8, 9, 10, 12, 40 / 3, 15, 16];
      const T = 1.9;
      lap.forEach((n, i) => {
        const k = i / lap.length;
        v.bell({ at: T * k ** 0.86, f: r * n, a: 0.2 + 0.05 * k, dec: 1.1 + 0.8 * k, index: 0.8, pan: 0.85 * Math.sin(TAU * k) });
      });
      v.tone({ f: r * 2, a: 0.15, atk: 1.7, hold: 0.2, dec: 1, soft: true, wave: 'valve', beat: 0.4, bus: 'ground' });
      v.thud({ at: T, f: 47, a: 1, dec: 1.4, drop: 2.8, grit: 0.35 });
      const home = [[2, 0.19], [3, 0.2], [4, 0.19], [5, 0.16], [6, 0.14], [8, 0.12], [12, 0.07]] as const;
      home.forEach(([n, a], i) => {
        v.tone({ at: T, f: r * n, a, atk: 0.12, hold: 1, dec: 2.6, soft: true, wave: 'valve', beat: 0.3 + i * 0.14, bus: i < 2 ? 'ground' : 'mind', pan: i < 2 ? 0 : (i % 2 ? 0.4 : -0.4) });
      });
      v.bell({ at: T, f: r * 16, a: 0.3, dec: 3, index: 0.9 });
      v.bell({ at: T + 0.22, f: r * 20, a: 0.14, dec: 2.6, index: 0.7, pan: -0.3 });
      v.bell({ at: T + 0.44, f: r * 24, a: 0.1, dec: 2.6, index: 0.7, pan: 0.3 });
    },
  },
  /** 太阳升起，且不再落下。主—下属—属—主，旋律一路走到高八度 */
  victory: {
    g: 0.27, coda: 0.45, air: 0.65, rank: 3, gap: 2, lane: 2, duck: [0.1, 7],
    play(v) {
      const r = v.root;
      const pads: readonly (readonly [at: number, len: number, notes: readonly number[]])[] = [
        [0, 1.7, [2, 3, 4, 5, 6]],
        [1.8, 1.1, [8 / 3, 4, 16 / 3, 20 / 3, 8]],
        [3, 1.1, [3, 4.5, 6, 7.5, 9]],
        [4.2, 2, [2, 3, 4, 5, 6, 8, 10]],
      ];
      for (const [at, len, notes] of pads) {
        const home = at > 4;
        notes.forEach((n, i) => {
          v.tone({
            at, f: r * n, a: (home ? 0.22 : 0.18) / (1 + i * 0.22), atk: home ? 0.08 : 0.35, hold: len - 0.35, dec: home ? 2.6 : 0.6,
            soft: true, wave: 'valve', beat: 0.4 + i * 0.12, bus: i < 2 ? 'ground' : 'mind', pan: i < 2 ? 0 : (i % 2 ? 0.4 : -0.4),
          });
        });
      }
      const tune = [[0, 6], [0.45, 8], [0.9, 9], [1.35, 10], [1.8, 12], [2.4, 40 / 3], [3, 12], [3.6, 18], [4.2, 16]] as const;
      tune.forEach(([at, n], i) => {
        const last = i === tune.length - 1;
        v.bell({ at, f: r * n, a: last ? 0.38 : 0.3, dec: last ? 3.4 : 1.4, index: 1 });
      });
      v.bell({ at: 4.42, f: r * 20, a: 0.15, dec: 3, index: 0.8, pan: -0.35 });
      v.bell({ at: 4.64, f: r * 24, a: 0.13, dec: 3, index: 0.8, pan: 0.35 });
      v.bell({ at: 4.86, f: r * 32, a: 0.06, dec: 2.8, index: 0.6 });
      const drums = [[0, 0.5], [1.8, 0.6], [3, 0.65], [3.6, 0.4], [3.9, 0.5], [4.2, 1]] as const;
      for (const [at, a] of drums) v.thud({ at, f: a === 1 ? 44 : 56, a, dec: a === 1 ? 1.6 : 0.45, drop: 2.8, grit: 0.35 });
    },
  },
  /** 灯一盏一盏地灭；最后三下心跳，一下比一下远 */
  defeat: {
    g: 0.38, coda: 0.55, air: 0.6, rank: 3, gap: 2, lane: 2, duck: [0.1, 6.4],
    play(v) {
      const r = v.root;
      const lamps = [[8, 0.12], [7.2, 0.12], [6, 0.15], [4.8, 0.18], [4, 0.2], [3, 0.22], [2, 0.2]] as const;
      lamps.forEach(([n, a], i) => {
        v.tone({ f: r * n, a, atk: 0.5, hold: 0.1 + i * 0.48, dec: 0.8, soft: true, wave: 'light', beat: 0.7, bus: i < 5 ? 'mind' : 'ground', pan: i < 5 ? (i % 2 ? 0.35 : -0.35) : 0 });
      });
      const fall = [[0.55, 8], [1.05, 7.2], [1.6, 6], [2.25, 4.8], [3.05, 4]] as const;
      for (const [at, n] of fall) v.tone({ at, f: r * n, a: 0.2, atk: 0.03, dec: 1.4, wave: 'glass' });
      const heart = [[2.6, 0.9], [3.6, 0.65], [4.9, 0.42]] as const;
      for (const [at, a] of heart) {
        v.thud({ at, f: 46, a, dec: 0.55, drop: 1.7, fall: 0.04, grit: 0.12, cut: 260 });
        v.thud({ at: at + 0.24, f: 41, a: a * 0.7, dec: 0.7, drop: 1.6, fall: 0.04 });
      }
    },
  },
};

/** 岩石热胀冷缩的零星开裂 */
function crackle(v: Voice, count: number, from: number, to: number, a: number): void {
  for (let i = 0; i < count; i++) {
    const at = lerp(from, to, (i + v.rnd() * 0.9) / count);
    v.stone({ at, f: lerp(190, 420, v.rnd()), a: a * lerp(0.5, 1, v.rnd()), dec: lerp(0.03, 0.08, v.rnd()), hard: 1, pan: (v.rnd() - 0.5) * 1.2 });
  }
}

/**
 * 把一个音效排进总线。离线测量与实际播放走同一条路。
 * soft 是额外的音量倍率。偏离画面中央的事离得远，所以也轻一些，到边缘与画面之外约轻 4 dB。
 */
export function scheduleSound(
  rig: Rig, id: SoundId, at: number,
  o: { root: number; rnd: Rng; pan?: number; soft?: number; onEnd?: (v: Voice) => void },
): Voice {
  const s = SOUNDS[id];
  const pan = clamp(o.pan ?? 0, -1, 1);
  const soft = (o.soft ?? 1) * (1 - 0.4 * pan * pan);
  const v = new Voice({
    rig, ports: rig.sfx, at, root: o.root, rnd: o.rnd, level: s.g * soft, pan: pan * 0.7,
    coda: s.coda, air: s.air, onEnd: o.onEnd,
  });
  s.play(v);
  if (s.duck) rig.duck(lerp(1, s.duck[0], soft), at, s.duck[1]);
  return v;
}

// ───────────────────────── 环境音乐 ─────────────────────────

/**
 * 五声音阶，全部用纯律。
 * 大三度只在白天出现；夜里换成小三度；晨昏悬在中间，没有三度，不明不暗。
 */
const MODES = {
  day: [1, 9 / 8, 5 / 4, 3 / 2, 5 / 3],
  /** 第 8、9、10、12、14 泛音：第七泛音不在任何人类的琴键上，留给小帆人 */
  overtone: [1, 9 / 8, 5 / 4, 3 / 2, 7 / 4],
  dusk: [1, 9 / 8, 4 / 3, 3 / 2, 16 / 9],
  night: [1, 6 / 5, 4 / 3, 3 / 2, 9 / 5],
  dread: [1, 16 / 15, 4 / 3, 3 / 2, 8 / 5],
} as const;
type Mode = keyof typeof MODES;
/** 场景要求的是一族调式；白天这一族里有两个可选 */
type Mood = 'light' | 'dusk' | 'dark' | 'dread';

/** 主音在 G、A、C、D 之间游走，只走四度、五度与邻音，转调时新旧和声总有共同音 */
const TONICS = [49, 55, 65.41, 73.42] as const;
const NEXT_TONIC = [[2, 3, 1], [3, 0, 2], [0, 3, 1], [0, 1, 2]] as const;

/** 铺底可用的泛音：序号、白天的权重、夜里的权重 */
const PARTIALS = [
  [1, 0.35, 1], [2, 1, 1], [3, 1, 0.9], [4, 0.95, 0.5], [5, 0.8, 0], [6, 0.7, 0.4],
  [7, 0.3, 0], [8, 0.45, 0.15], [9, 0.36, 0.2], [10, 0.3, 0], [12, 0.2, 0.08],
] as const;

/**
 * 有些泛音只和某些调式相容：第 5、10 泛音是大三度，第 7 泛音比小七度低近半个半音，
 * 第 9 泛音会撞上都节的小二度。纯律里差这么一点点不是"丰富"，是发涩。
 */
const fits = (partial: number, mode: Mode): boolean => {
  if (partial % 5 === 0) return mode === 'day' || mode === 'overtone';
  if (partial === 7) return mode === 'overtone';
  return partial !== 9 || mode !== 'dread';
};

/** 光晕的几种排列（音级差）：疏的、密的、只有三个音的 */
const HALOS = [[0, 2, 4, 6], [0, 3, 5], [0, 1, 3, 5], [0, 2, 5, 7], [0, 4, 6]] as const;

type Timbre = 'stone' | 'glass' | 'valve' | 'pluck';

/** 一句旋律的骨架：相邻音级之差、相邻起音之间的间隔 */
interface Motif { steps: number[]; gaps: number[] }

interface Layer {
  next: number;
  /** 在 t 时刻做一件事，返回多久之后再来 */
  step(t: number): number;
}

/** 音乐同时存在的声音数上限，正常情况下远远用不满 */
const MAX_MUSIC = 40;
/** 换过一次调式后至少停留多久（秒），免得场景来回跳时音乐也跟着乱跳 */
const MOOD_HOLD = 24;

/**
 * 生成式环境音乐。每一层各有自己的时钟，彼此不对齐，所以不会出现可辨认的循环；
 * 调性、疏密、动机都在几十秒到几分钟的尺度上缓慢游走。
 * 用法：反复调用 advance(到哪一刻为止)。它只往上下文里排事件，不碰定时器。
 */
export class Composer {
  /** 当前主音频率，音效据此定音高 */
  root: number;
  readonly live = new Set<Voice>();
  private readonly rig: Rig;
  private readonly rnd: Rng;
  private readonly layers: Layer[];
  private readonly region: Layer;
  private target: Scene = { night: 0, era: 0, tension: 0 };
  /** 平滑过的场景，跟着 target 慢慢走 */
  private cur: Scene = { night: 0, era: 0, tension: 0 };
  private clock: number;
  private tonic: number;
  /** 上一次转调、上一次换调式的时刻 */
  private settled: number;
  private turned: number;
  private mode: Mode;
  private degree = 2;
  private motif: Motif | null = null;
  /** 正在响的铺底泛音，以及它们何时淡到可以重来 */
  private readonly sounding = new Map<number, { until: number; voice: Voice | null }>();
  private readonly tide: readonly [number, number];
  /** 正数：鼓还要打几小节；负数：还要歇几小节 */
  private bars = 0;
  private weariness = 0;
  /** 上一次调整铺底音色的时刻 */
  private shaded = 0;
  /** 脉动还剩几下就歇一阵 */
  private beats = 3;

  constructor(rig: Rig, rnd: Rng, at: number, scene?: Scene) {
    this.rig = rig;
    this.rnd = rnd;
    this.clock = at;
    this.settled = at;
    this.turned = at;
    this.tide = [rnd() * TAU, rnd() * TAU];
    this.tonic = Math.floor(rnd() * TONICS.length);
    this.root = TONICS[this.tonic] ?? 55;
    if (scene) this.target = { ...scene };
    this.cur = { ...this.target };
    this.mode = this.choose(this.wanted());
    this.region = { next: at, step: (t) => this.regionStep(t) };
    this.layers = [
      this.region,
      { next: at + 0.1, step: (t) => this.padStep(t) },
      { next: at + 5 + rnd() * 3, step: (t) => this.phraseStep(t) },
      { next: at + 3 + rnd() * 3, step: (t) => this.pulseStep(t) },
      { next: at + 9 + rnd() * 12, step: (t) => this.rumbleStep(t) },
      { next: at + 6 + rnd() * 4, step: (t) => this.starStep(t) },
      { next: at + 12 + rnd() * 10, step: (t) => this.sparkStep(t) },
      { next: at + 14 + rnd() * 10, step: (t) => this.haloStep(t) },
      { next: at + 4 + rnd() * 4, step: (t) => this.crackStep(t) },
      { next: at + 1, step: (t) => this.drumStep(t) },
    ];
    this.shade(at, 0.05);
  }

  setScene(s: Scene): void {
    this.target = { night: clamp(s.night, 0, 1), era: clamp(s.era, 0, 4), tension: clamp(s.tension, 0, 1) };
  }

  /** 把 until 之前该发生的事都排进上下文 */
  advance(until: number): void {
    for (;;) {
      let first = this.region;
      for (const l of this.layers) if (l.next < first.next) first = l;
      if (!(first.next < until)) break; // 写成否定式：万一算出 NaN 也会停下，不会把页面卡死
      const t = first.next;
      this.follow(t);
      first.next = t + Math.max(0.05, first.step(t));
    }
  }

  /** 主线程卡顿过后不补课：把落在过去的事件挪到现在 */
  skipTo(now: number): void {
    for (const l of this.layers) if (l.next < now) l.next = now + this.rnd() * 0.5;
  }

  private follow(t: number): void {
    const dt = Math.max(0, t - this.clock);
    this.clock = Math.max(this.clock, t);
    const k = 1 - Math.exp(-dt / 3.5);
    this.cur = {
      night: lerp(this.cur.night, this.target.night, k),
      era: lerp(this.cur.era, this.target.era, k),
      tension: lerp(this.cur.tension, this.target.tension, k),
    };
    // 长期战争里鼓声会渐渐退到背景中去，停战后再慢慢恢复新鲜
    this.weariness += (ramp(this.cur.tension, 0.3, 0.8) - this.weariness) * (1 - Math.exp(-dt / 150));
    // 昼夜或战和一变，调式要尽快跟上，不等这一段走完
    if (this.wanted() !== this.mood()) {
      const soon = Math.max(t + 5, this.turned + MOOD_HOLD);
      if (this.region.next > soon) this.region.next = soon;
    }
  }

  /** 场景要求的调式族 */
  private wanted(): Mood {
    const { night, tension } = this.target;
    if (night > 0.68) return tension > 0.6 ? 'dread' : 'dark';
    return night > 0.32 || tension > 0.75 ? 'dusk' : 'light';
  }

  /** 眼下的调式属于哪一族 */
  private mood(): Mood {
    if (this.mode === 'night') return 'dark';
    return this.mode === 'day' || this.mode === 'overtone' ? 'light' : this.mode;
  }

  private choose(m: Mood): Mode {
    if (m === 'light') return this.rnd() < 0.62 ? 'day' : 'overtone';
    return m === 'dark' ? 'night' : m;
  }

  /** 潮汐：两个互不成比例的长周期相叠，让疏密像呼吸一样起落。取值约 0.45..1.55 */
  private density(t: number): number {
    return 1 + 0.32 * (Math.sin((TAU * t) / 173 + this.tide[0]) + 0.7 * Math.sin((TAU * t) / 281 + this.tide[1]));
  }

  private vary(k: number): number {
    return 1 + (this.rnd() * 2 - 1) * k;
  }

  private voice(to: 'pad' | 'low' | 'near' | 'far', at: number, pan: number, write: (v: Voice) => void): Voice | null {
    let busy = 0;
    for (const v of this.live) if (v.end > at) busy++;
    if (busy >= MAX_MUSIC) return null;
    const v = new Voice({
      rig: this.rig, ports: this.rig.music[to], at, root: this.root, rnd: this.rnd,
      level: 1, pan, coda: 0, air: 0, onEnd: (x) => this.live.delete(x),
    });
    write(v);
    this.live.add(v);
    return v;
  }

  private pitch(degree: number, base: number): number {
    const scale = MODES[this.mode];
    const n = scale.length;
    const oct = Math.floor(degree / n);
    return this.root * base * 2 ** oct * scale[degree - oct * n]!;
  }

  /** 铺底的音色跟着太阳走：正午敞亮，入夜只剩闷响 */
  private shade(t: number, tau: number): void {
    this.shaded = t;
    const { night, era } = this.cur;
    this.rig.padTone.frequency.setTargetAtTime(lerp(1050 + era * 120, 380, night) * this.vary(0.12), t, tau);
    this.rig.padLevel.gain.setTargetAtTime(lerp(1, 0.72, night), t, tau);
  }

  // ── 各层 ──

  /** 段落：每隔一两分钟换一个主音或调式 */
  private regionStep(t: number): number {
    this.turned = t;
    const from = this.mood();
    const want = this.wanted();
    const changed = want !== from;
    // 亮与暗之间总要经过一段晨昏。游戏往往只说得出"有太阳"或"没太阳"，天色却不是一下子变的
    const leap = (from === 'light') !== (want === 'light') && from !== 'dusk' && want !== 'dusk';
    this.mode = this.choose(leap ? 'dusk' : want);
    // 与新调式不相容的旧泛音提前退场
    for (const [n, x] of this.sounding) {
      if (fits(n, this.mode)) continue;
      x.voice?.stop(t, 3.5);
      this.sounding.delete(n);
    }
    // 主音另有自己的钟。昼夜一两分钟就轮一次，若每次变天都不许转调，整局就会钉死在一个调上；
    // 若每次变天都转调，听感又成了"换了首曲子"而不是"天色变了"
    if (t - this.settled > (changed ? 100 : 70)) {
      this.settled = t;
      this.tonic = NEXT_TONIC[this.tonic]![weighted(this.rnd, [[0, 3], [1, 2], [2, 1]])]!;
      this.root = TONICS[this.tonic]!;
      this.motif = null;
    }
    return lerp(75, 130, this.rnd());
  }

  /** 泛音铺底：每个泛音独自缓缓亮起又熄灭，此起彼伏 */
  private padStep(t: number): number {
    const { night, era } = this.cur;
    if (t - this.shaded > 6) this.shade(t, 3);
    for (const [n, x] of this.sounding) if (x.until < t) this.sounding.delete(n);
    const room = lerp(6.4, 3.4, night) + ramp(era, 1, 4) * 1.6 * (1 - night);
    if (this.sounding.size < room * lerp(0.35, 1, this.density(t))) {
      const n = weighted(this.rnd, PARTIALS.map(([p, day, dark]) => {
        const high = p >= 8 ? 0.5 + 0.8 * ramp(era, 0, 3) : 1;
        return [p, this.sounding.has(p) || !fits(p, this.mode) ? 0 : lerp(day, dark, night) * high] as const;
      }));
      if (!this.sounding.has(n)) {
        const atk = lerp(3.5, 7, this.rnd());
        const hold = lerp(2, 7, this.rnd());
        const dec = lerp(5, 9, this.rnd());
        const voice = this.voice('pad', t, n < 3 ? 0 : (this.rnd() - 0.5) * 1.1, (v) => {
          v.tone({ f: this.root * n, a: (0.0165 / n ** 0.4) * v.vary(0.2), atk, hold, dec, soft: true, beat: lerp(0.12, 0.42, v.rnd()), wave: n < 4 ? 'valve' : 'light' });
        });
        this.sounding.set(n, { until: t + atk + hold + dec * 0.6, voice });
      }
    }
    return (lerp(1.5, 3, night) * this.vary(0.4)) / this.density(t);
  }

  /** 旋律：在音阶上随机漫步。约四成的句子是上一句的变形，听着像有人在想事情，而不是在掷骰子 */
  private phraseStep(t: number): number {
    const { night, era } = this.cur;
    const rnd = this.rnd;
    this.motif = this.motif && rnd() < 0.42 ? this.develop(this.motif) : this.invent(night);
    const timbre = weighted<Timbre>(rnd, [
      ['stone', lerp(1, 0.12, ramp(era, 0, 3))],
      ['glass', 0.25 + 0.75 * ramp(era, 0.2, 1.2)],
      ['valve', 0.8 * ramp(era, 1.2, 2.2)],
      ['pluck', ramp(era, 2, 3.2)],
    ]);
    const pan = (rnd() - 0.5) * 0.9;
    const loud = lerp(1, 0.75, night) * this.vary(0.15);
    let at = t;
    let last = 0;
    const { steps, gaps } = this.motif;
    for (let i = 0; i < steps.length; i++) {
      this.degree += steps[i]!;
      if (this.degree > 7) this.degree -= 5;
      if (this.degree < -2) this.degree += 5;
      const gap = gaps[i]!;
      const accent = i === 0 ? 1 : lerp(0.6, 0.95, rnd());
      last = this.note(timbre, at, this.degree, loud * accent, gap, pan, last);
      at += gap;
    }
    // 句子结束后往中间收一收，免得越走越偏
    this.degree = Math.round(lerp(this.degree, 2, 0.4));
    // 偶尔长长地停一下：耳朵需要休息，音乐才经得起听一个小时
    const breath = rnd() < 0.16 ? 2.6 : 1;
    return at - t + (lerp(4.5, 9, night) * this.vary(0.45) * breath) / this.density(t);
  }

  private invent(night: number): Motif {
    const rnd = this.rnd;
    const n = 2 + Math.floor(rnd() * lerp(4.6, 2.8, night));
    const pace = lerp(0.75, 1.25, rnd()) * lerp(1, 1.5, night);
    const steps: number[] = [];
    const gaps: number[] = [];
    for (let i = 0; i < n; i++) {
      steps.push(weighted(rnd, [[-2, 1.2], [-1, 3], [0, 0.6], [1, 3], [2, 1.4], [3, 0.4], [-3, 0.4]]));
      gaps.push(pace * weighted(rnd, [[0.5, 1], [1, 3], [1.5, 1.2], [2, 0.8]]));
    }
    return { steps, gaps };
  }

  /** 动机变形：模进、倒影、逆行、截短、拉宽 */
  private develop(m: Motif): Motif {
    const rnd = this.rnd;
    const steps = [...m.steps];
    const gaps = [...m.gaps];
    switch (Math.floor(rnd() * 5)) {
      case 0: steps[0] = (steps[0] ?? 0) + (rnd() < 0.5 ? 1 : -1); break;
      case 1: return { steps: steps.map((x) => -x), gaps };
      case 2: return { steps: steps.reverse(), gaps: gaps.reverse() };
      case 3: if (steps.length > 2) { steps.pop(); gaps.pop(); } break;
      default: return { steps, gaps: gaps.map((x) => x * 1.25) };
    }
    return { steps, gaps };
  }

  /** 按音色奏一个音，返回频率，供下一个音滑奏 */
  private note(timbre: Timbre, at: number, degree: number, loud: number, gap: number, pan: number, from: number): number {
    switch (timbre) {
      case 'stone': {
        const f = this.pitch(degree, 4);
        this.voice('low', at, pan * 0.6, (v) => v.stone({ f, a: 0.058 * loud, dec: 1.1, hard: 0.55 }));
        return f;
      }
      case 'glass': {
        const f = this.pitch(degree, 6);
        this.voice('near', at, pan, (v) => v.tone({ f, a: 0.026 * loud, atk: 0.22, hold: gap * 0.3, dec: 2.4, beat: v.vary(0.4) * 0.7, wave: 'glass' }));
        return f;
      }
      case 'valve': {
        const f = this.pitch(degree, 4);
        this.voice('near', at, pan, (v) => v.tone({ f: from || f, to: f, glide: 0.11, a: 0.018 * loud, atk: 0.14, hold: gap * 0.55, dec: 0.9, lp: 1500, vib: [4.4, 8], wave: 'valve' }));
        return f;
      }
      default: {
        const f = this.pitch(degree, 6);
        this.voice('near', at, pan, (v) => v.bell({ f, a: 0.032 * loud, dec: 1.9, index: 0.85, ratio: 2 }));
        return f;
      }
    }
  }

  /** 夜的脉动：很低、很慢、不准时，几下一组，组间长长地歇着 */
  private pulseStep(t: number): number {
    const { night, tension } = this.cur;
    const depth = ramp(night, 0.25, 0.9);
    if (depth < 0.05 || tension > 0.45) return 3;
    const f = this.root * (this.rnd() < 0.2 && this.root > 50 ? 0.75 : 1);
    this.voice('low', t, 0, (v) => {
      v.tone({ f, to: f * 0.985, glide: 2, a: 0.026 * depth * v.vary(0.25), atk: 0.12, dec: 2.3, wave: 'earth', bus: 'ground' });
      if (v.rnd() < 0.35) v.tone({ at: 0.62, f: this.root * 1.5, a: 0.016 * depth, atk: 0.1, dec: 1.7, wave: 'earth', bus: 'ground' });
    });
    const gap = (lerp(8, 5, depth) * this.vary(0.25)) / this.density(t);
    if (--this.beats > 0) return gap;
    this.beats = 2 + Math.floor(this.rnd() * 5);
    return gap + lerp(9, 24, this.rnd());
  }

  /** 远处的地鸣：先有极轻的一下，再是纺锤形的隆隆声 */
  private rumbleStep(t: number): number {
    const { night, tension } = this.cur;
    const k = 0.45 + 0.55 * Math.max(night, tension);
    const pan = (this.rnd() - 0.5) * 1.6;
    this.voice('low', t, pan, (v) => {
      v.thud({ f: 52 * v.vary(0.15), a: 0.025 * k, dec: 0.5, drop: 1.4 });
      v.dust({ at: 0.6, a: 0.052 * k * v.vary(0.25), dec: lerp(6, 11, v.rnd()), f: lerp(120, 230, v.rnd()), crest: 0.28 });
    });
    return lerp(48, 26, night) * this.vary(0.5);
  }

  /** 夜里的星：观星是夜晚的意义。越到后来，听得见的星越多 */
  private starStep(t: number): number {
    const { night, era, tension } = this.cur;
    const clear = ramp(night, 0.45, 0.95) * (1 - 0.6 * tension);
    if (clear < 0.05) return 4;
    const pan = (this.rnd() - 0.5) * 1.7;
    // 2.4 kHz 封顶，且越高越轻：再往上就是耳朵最敏感、最容易觉得刺的地方
    const f = this.pitch(Math.floor(this.rnd() * 8), 12);
    const soft = Math.min(1, Math.sqrt(1000 / f));
    this.voice('far', t, pan, (v) => {
      v.tone({ f, a: 0.017 * soft * clear * v.vary(0.35), atk: 0.012, dec: 2.4, wave: 'pure', beat: 0.8 });
      if (v.rnd() < 0.15 + era * 0.07) v.tone({ at: lerp(0.18, 0.4, v.rnd()), f: f * 1.5, a: 0.007 * soft * clear, atk: 0.012, dec: 2, wave: 'pure' });
    });
    return (lerp(10, 4.6, era / 4) * this.vary(0.65)) / this.density(t);
  }

  /** 电磁纪之后：偶尔掠过的一小串拨音，像远处有机器在算 */
  private sparkStep(t: number): number {
    const { night, era } = this.cur;
    const k = ramp(era, 2.3, 3.6);
    if (k < 0.05) return 6;
    const rnd = this.rnd;
    const n = 5 + Math.floor(rnd() * 5);
    const gap = lerp(0.13, 0.21, rnd());
    const dir = rnd() < 0.5 - 0.3 * night ? 1 : -1;
    let deg = dir > 0 ? Math.floor(rnd() * 3) : 5 + Math.floor(rnd() * 3);
    const sweep = (rnd() - 0.5) * 1.4;
    for (let i = 0; i < n; i++) {
      const fade = Math.sin((Math.PI * (i + 1)) / (n + 1));
      const f = this.pitch(deg, 8);
      this.voice('far', t + i * gap, lerp(-sweep, sweep, i / n), (v) => v.bell({ f, a: 0.021 * k * fade, dec: 0.9, index: 0.5 }));
      deg += dir * (rnd() < 0.75 ? 1 : 2);
      if (rnd() < 0.15) deg -= dir * 2;
    }
    return n * gap + (lerp(21, 32, night) * this.vary(0.45)) / this.density(t);
  }

  /** 蓝星纪：一片宽而薄的光晕 */
  private haloStep(t: number): number {
    const { night, era } = this.cur;
    const k = ramp(era, 3.1, 4);
    if (k < 0.05) return 8;
    const base = Math.floor(this.rnd() * 3);
    const shape = HALOS[Math.floor(this.rnd() * HALOS.length)]!;
    for (const [i, d] of shape.entries()) {
      const f = this.pitch(base + d, 8);
      this.voice('far', t + i * 0.5, (i - 1.5) * 0.5, (v) => {
        v.tone({ f, a: 0.0085 * k * lerp(1, 0.7, night), atk: 3, hold: 1.2, dec: 5, soft: true, beat: 1 + i * 0.3, wave: 'light' });
      });
    }
    return lerp(24, 46, this.rnd()) / this.density(t);
  }

  /** 晨昏线附近，岩石因冷热骤变而轻轻开裂 */
  private crackStep(t: number): number {
    const { night, tension } = this.cur;
    // 大战时白天也会用上晨昏的调式，那不是天色在变，石头不该裂
    const k = Math.max(1 - Math.abs(night - 0.5) * 2, this.mode === 'dusk' && tension < 0.5 ? 0.8 : 0);
    if (k < 0.3) return 5;
    this.voice('low', t, (this.rnd() - 0.5) * 1.6, (v) => crackle(v, 1 + Math.floor(v.rnd() * 3), 0, 0.4, 0.05 * k));
    return 5 * this.vary(0.6);
  }

  /** 战鼓：打几小节歇几小节，每小节重新掷一次节奏型 */
  private drumStep(t: number): number {
    const ten = this.cur.tension;
    if (ten < 0.15) {
      this.bars = 0;
      return 1;
    }
    const beat = 60 / lerp(50, 66, ten);
    if (this.bars === 0) this.bars = 3 + Math.floor(this.rnd() * lerp(2, 6, ten));
    if (this.bars < 0) {
      this.bars++;
      return beat * 4;
    }
    if (--this.bars === 0) this.bars = -1 - Math.floor(this.rnd() * lerp(4, 2, ten));
    const loud = 0.046 * lerp(0.15, 1, ten) * lerp(1, 0.6, this.weariness);
    const hits = ten < 0.4 ? 2 : ten < 0.7 ? 3 : 5;
    const turnBy = this.rnd() < 0.25 ? 1 + Math.floor(this.rnd() * 3) : 0;
    for (let i = 0; i < 8; i++) {
      const on = (((i + turnBy) % 8) * hits) % 8 < hits;
      const ghost = !on && this.rnd() < 0.12 * ten;
      if (!on && !ghost) continue;
      const accent = i === 0 ? 1 : ghost ? 0.25 : lerp(0.45, 0.7, this.rnd());
      const at = t + i * beat * 0.5 + this.rnd() * 0.012;
      this.voice('low', at, i % 2 ? 0.25 : -0.1, (v) => {
        v.thud({ f: (i === 0 ? 47 : 58) * v.vary(0.03), a: loud * accent, dec: i === 0 ? 0.7 : 0.35, drop: 2.2, grit: 0.25, cut: 320 });
      });
    }
    return beat * 4;
  }
}

// ───────────────────────── 实时播放 ─────────────────────────

/** 音效同时发声的上限，以及其中同名音效的上限 */
const MAX_VOICES = 14;
const MAX_SAME = 4;
/**
 * 月面上没有高频：全部声音的能量都在 8 kHz 以下。
 * 因此用 24 kHz 采样就够了，混响与合成的开销随之减半，输出时由浏览器升到设备采样率。
 */
const SAMPLE_RATE = 24000;
/** 音乐提前多久排好、多久看一次表（秒） */
const LOOKAHEAD = 1.8;
const TICK = 0.4;
/** 错峰时最多肯等多久（秒），按要紧程度排。等不到就不响了，唯独大事会插进来 */
const PATIENCE = [0.5, 1, 1.6, 1.6] as const;
/**
 * 听久了会淡：同一种声音每多响一次就再轻一点，歇上几秒便恢复。
 * 一回合里可以有十几处发现、几十次行军，头一声要听得清楚，后面的退到背景里去。
 */
const WEAR = 0.82;
const WEAR_FLOOR = 0.3;
const WEAR_REST = 8;
/** 界面声是对玩家动作的直接回应，再频繁也不能听不见 */
const INTERFACE: ReadonlySet<SoundId> = new Set(['click', 'select', 'deny', 'turn']);
/** 限幅器从零爬到正常增益要这么久（秒）。上下文诞生后的第一声得等它，否则会轻上十几分贝 */
const WARM_UP = 0.15;
/** 哪些事件算得上用户手势。触屏的 pointerdown 不算，要等抬手 */
const GESTURES = ['pointerup', 'touchend', 'click', 'keydown'] as const;

export function createAudio(): GameAudio {
  const page = typeof document === 'undefined' ? null : document;
  let ctx: AudioContext | null = null;
  let rig: Rig | null = null;
  let composer: Composer | null = null;
  let broken = false;
  let muted = false;
  let scene: Scene = { night: 0, era: 0, tension: 0 };
  let armed = false;
  let unlockedAt = 0;
  let laneFree = 0;
  let ticker: ReturnType<typeof setInterval> | undefined;
  let sleeper: ReturnType<typeof setTimeout> | undefined;
  const rnd = audioRng((Math.random() * 2 ** 32) >>> 0);
  const live: { id: SoundId; voice: Voice; rank: number }[] = [];
  /** 每种声音上次响起的时刻，以及耳朵对它的厌倦程度 */
  const heard = new Map<SoundId, { at: number; worn: number }>();

  /** 每次现查，不缓存：页面可能在后台打开，等解锁装上监听时早已切到前台 */
  const hidden = (): boolean => page?.visibilityState === 'hidden';

  /** 声音坏了不能连累游戏 */
  const quietly = (fn: () => void): void => {
    try {
      fn();
    } catch {
      // 有意忽略
    }
  };

  const tick = (): void => quietly(() => {
    if (!ctx || !composer || ctx.state !== 'running') return;
    composer.skipTo(ctx.currentTime + 0.03);
    composer.advance(ctx.currentTime + LOOKAHEAD);
  });

  /** 让上下文的运行状态追上"现在该不该出声" */
  const sync = (): void => quietly(() => {
    if (!ctx || !rig) return;
    const audible = !muted && !hidden();
    clearTimeout(sleeper);
    sleeper = undefined;
    const now = ctx.currentTime;
    rig.fade.gain.cancelScheduledValues(now);
    if (audible) {
      if (ctx.state !== 'running') ctx.resume().then(tick, () => undefined);
      // 首次解锁时增益本来就是 1，这一句不起作用，玩家的第一下点击因此听得见
      rig.fade.gain.setTargetAtTime(1, now, 0.2);
      ticker ??= setInterval(tick, TICK * 1000);
      tick();
    } else {
      rig.fade.gain.setTargetAtTime(0, now, 0.07);
      clearInterval(ticker);
      ticker = undefined;
      const sleeping = ctx;
      sleeper = setTimeout(() => {
        sleeper = undefined;
        sleeping.suspend().catch(() => undefined);
      }, 500);
    }
  });

  const build = (): void => {
    const AC = globalThis.AudioContext
      ?? (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) {
      broken = true;
      return;
    }
    try {
      ctx = new AC({ latencyHint: 'interactive', sampleRate: SAMPLE_RATE });
    } catch {
      ctx = new AC(); // 个别旧浏览器不许自选采样率，那就用设备默认的
    }
    let wait = 0;
    rig = buildRig(ctx, ctx.destination, rnd, (job) => {
      setTimeout(() => quietly(job), (wait += 70));
    });
    composer = new Composer(rig, rnd, ctx.currentTime + 0.1, scene);
    page?.addEventListener('visibilitychange', sync);
  };

  const unlock = (): void => {
    if (broken) return;
    // 这一次没成，或者日后被系统打断（来电、拔耳机），都会在下一个手势里重新启动
    if (!armed) {
      armed = true;
      for (const e of GESTURES) page?.addEventListener(e, unlock, { capture: true, passive: true });
    }
    // 浏览器还不认这是用户手势时，建了也只会得到一个停着的上下文和一条警告
    if (!ctx && globalThis.navigator?.userActivation?.hasBeenActive === false) return;
    try {
      if (!ctx) build();
    } catch {
      broken = true;
      return;
    }
    if (ctx?.state !== 'running' || !ticker) {
      unlockedAt = Date.now();
      sync();
    }
  };

  return {
    unlock,

    play(id, pan = 0) {
      if (broken || muted || hidden() || !ctx || !rig || !composer) return;
      // 刚解锁时上下文要过一小会儿才真正开始走，这时先排几个无妨；
      // 除此之外停着就不排队，免得恢复时一起炸响，也免得没有声卡的机器上越积越多
      if (ctx.state !== 'running' && (live.length > 3 || Date.now() - unlockedAt > 1500)) return;
      const s = SOUNDS[id];
      if (!s) return;
      const now = Math.max(ctx.currentTime, WARM_UP);
      const before = heard.get(id);
      if (before && now - before.at < s.gap) return;
      const worn = before && !INTERFACE.has(id) ? before.worn * Math.exp((before.at - now) / WEAR_REST) : 0;
      const patience = PATIENCE[s.rank] ?? 0;
      const wait = s.lane ? Math.max(0, laneFree - now) : 0;
      if (wait > patience && s.rank < 3) return;
      const at = now + Math.min(wait, patience);
      const bus = rig;
      const root = composer.root;
      quietly(() => {
        const same = live.filter((x) => x.id === id);
        let victim = same.length >= MAX_SAME ? same[0] : undefined;
        if (!victim && live.length >= MAX_VOICES) {
          // 先牺牲最不要紧的；同样要紧时牺牲最早的
          victim = live.reduce((a, b) => (b.rank < a.rank ? b : a));
          if (victim.rank > s.rank) return;
        }
        if (victim) {
          live.splice(live.indexOf(victim), 1);
          victim.voice.stop(now, 0.06);
        }
        const voice = scheduleSound(bus, id, at + 0.004, {
          root, rnd, pan: Number.isFinite(pan) ? pan : 0, soft: Math.max(WEAR_FLOOR, WEAR ** worn),
          onEnd: (v) => {
            const i = live.findIndex((x) => x.voice === v);
            if (i >= 0) live.splice(i, 1);
          },
        });
        live.push({ id, voice, rank: s.rank });
        heard.set(id, { at: now, worn: worn + 1 });
        if (s.lane) laneFree = Math.max(laneFree, at + s.lane);
      });
    },

    setScene(s) {
      if (![s.night, s.era, s.tension].every(Number.isFinite)) return;
      scene = { night: clamp(s.night, 0, 1), era: clamp(s.era, 0, 4), tension: clamp(s.tension, 0, 1) };
      composer?.setScene(scene);
    },

    setMuted(m) {
      if (muted === m) return;
      muted = m;
      sync();
    },

    get muted() {
      return muted;
    },
  };
}
