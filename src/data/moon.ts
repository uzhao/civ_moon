/**
 * 月面数据的类型化入口。moon.json 由 tools/build-moon.ts 从实测数据生成，请勿手改。
 */
import raw from './moon.json' with { type: 'json' };
import type { Resource, TribeId } from '../types.ts';

export interface Landmark {
  id: string;
  tile: number;
  en: string;
  zh: string;
  /** 一句真实知识 */
  fact: string;
  /** 出处网址 */
  source: string;
  lat: number;
  lon: number;
}

/** 落在真实地点上的资源；不在此表、也不在 filler 里的资源见 MoonData.resource 的说明 */
export interface ResourceSite {
  tile: number;
  res: Resource;
  id: string;
  en: string;
  zh: string;
  fact: string;
  source: string;
  lat: number;
  lon: number;
}

export type TextureName = 'albedo' | 'slopeX' | 'slopeY' | 'horizonE' | 'horizonW';

export interface MoonData {
  w: number;
  h: number;
  /** 每格一个字符：m 月海 h 高地 r 山脊 b 坑底 p 永夜坑 e 永昼峰 */
  terrain: string;
  /**
   * 每格一个字符：. 无 i 水冰 l 晶苔 a 气囊果 v 地热裂隙 t 熔岩管 f 陨铁 g 冲击玻璃 T 钛铁矿 K 克里普岩。
   * T、K 由伽马谱仪丰度决定（首都附近没有 T 的另补一处），i 在永夜坑，l、a 为虚构生物，其余见 resourceSites 与 filler。
   */
  resource: string;
  /** LOLA 平均高程，单位 0.1 公里，相对 1737.4 公里参考球 */
  elev: number[];
  /** TiO₂ 质量百分比 ×10 */
  tio2: number[];
  /** 钍 ppm ×10 */
  th: number[];
  landmarks: Landmark[];
  starts: Record<TribeId, number>;
  resourceSites: ResourceSite[];
  /** 为平衡而补的陨铁、冲击玻璃、地热裂隙与钛铁矿所在格：位置是虚构的 */
  filler: number[];
  relief: {
    /** 1 世界单位（赤道东西向）对应的公里数；高度与水平距离同用这一单位 */
    kmPerUnit: number;
    slopeMax: number;
    horizonMax: number;
    /** 贴图在 src/assets/ 下，全部铺满世界坐标 [0,WORLD_W)×[0,WORLD_H]，东西循环 */
    textures: Record<TextureName, { file: string; w: number; h: number }>;
  };
}

export const MOON = raw as MoonData;

/** 坡度贴图采样值（0..1）→ dz/dx 或 dz/dy。x 向东、y 向南，升高为正，不含垂直夸张。 */
export function decodeSlope(t: number): number {
  const s = (t * 255 - 128) / 127;
  return s * Math.abs(s) * MOON.relief.slopeMax;
}

/** 地平线贴图采样值（0..1）→ 遮挡仰角的正切。受光当且仅当 tan(太阳高度) > 垂直夸张 × 此值。 */
export const decodeHorizon = (t: number): number => t * t * MOON.relief.horizonMax;

/** 同样两条公式的 GLSL 版本，拼进片元着色器即可。 */
export const RELIEF_GLSL = `
float decodeSlope(float t) { float s = (t * 255.0 - 128.0) / 127.0; return s * abs(s) * ${MOON.relief.slopeMax.toFixed(4)}; }
float decodeHorizon(float t) { return t * t * ${MOON.relief.horizonMax.toFixed(4)}; }
`;
