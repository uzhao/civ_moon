/**
 * 地形层（WebGL2）。一个全屏三角形 + 一个片元着色器画完整张月面：
 * 真实影像反照率、由坡度重建的法线、东西向地平线贴图投下的长阴影、正面之夜的地照、日食、
 * 战争迷雾、六边形网格与领土边界。
 * 另有一个球面版本，用于开局与结局画面。
 */
import { H, W, WORLD_H, WORLD_W } from '../geo.ts';

/** 每格四字节：R=0 未探索/1 已探索/2 可见，G=归属文明+1，B=高亮位，A=地形码 */
export const MARK = { reach: 1, attack: 2, worked: 4, range: 8, site: 16, path: 32 } as const;

export interface ReliefInfo {
  /** 坡度编码的满量程 */
  slopeMax: number;
  /** 地平线正切编码的满量程 */
  horizonMax: number;
}
export interface TerrainImages {
  albedo: TexImageSource;
  slopeX: TexImageSource;
  slopeY: TexImageSource;
  horizonE: TexImageSource;
  horizonW: TexImageSource;
}
export interface TerrainFrame {
  x: number;
  y: number;
  /** 每世界单位的设备像素数 */
  scale: number;
  subLon: number;
  /** 0..1 日食深度 */
  eclipse: number;
  flare: number;
  hover: number;
  selected: number;
  grid: number;
  time: number;
}
export interface GlobeFrame {
  /** 画布上的圆心与半径（设备像素） */
  px: number;
  py: number;
  radius: number;
  lat: number;
  lon: number;
  subLon: number;
  eclipse: number;
  time: number;
}

const COMMON = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
out vec4 frag;
uniform sampler2D uAlbedo, uSlopeX, uSlopeY, uHorE, uHorW, uTiles;
uniform vec2 uView;
uniform float uSub, uEclipse, uFlare, uTime;
uniform vec2 uRelief;            // slopeMax, horizonMax
const float PI = 3.14159265;
const float WW = ${WORLD_W.toFixed(6)};
const float WH = ${WORLD_H.toFixed(6)};

float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
float signedSqrt(float e, float m) { float s = (e * 255.0 - 128.0) / 127.0; return s * abs(s) * m; }
float sqrtDecode(float e, float m) { return e * e * m; }

vec3 stars(vec2 p) {
  vec2 c = floor(p), f = fract(p) - 0.5;
  float h = hash(c);
  float on = step(0.955, h);
  vec2 o = vec2(hash(c + 7.1), hash(c + 3.7)) - 0.5;
  float d = length(f - o * 0.7);
  return vec3(0.85, 0.9, 1.0) * on * smoothstep(0.09, 0.0, d) * (0.35 + 0.65 * hash(c + 11.3));
}

/**
 * 月面着色。uv：贴图坐标；lat/h：纬度与时角（弧度）；lon：经度。
 * dayBoost：玩法上恒亮的格子；nightCut：玩法上恒暗的格子。
 */
vec3 shade(vec2 uv, float lat, float lon, float relief, float dayBoost, float nightCut, vec2 micro) {
  vec3 alb = texture(uAlbedo, uv).rgb;
  float sx = signedSqrt(texture(uSlopeX, uv).r, uRelief.x) + micro.x;
  float sy = signedSqrt(texture(uSlopeY, uv).r, uRelief.x) + micro.y;
  float h = lon - uSub;
  h = mod(h + PI, 2.0 * PI) - PI;

  // 极区真实太阳高度极低；为了可玩性把纬度压缩后再算光照
  float la = lat * 0.74;
  vec3 S = vec3(-sin(h), -sin(la) * cos(h), cos(la) * cos(h));     // 东、北、上
  vec3 N = normalize(vec3(-sx * relief, sy * relief, 1.0));         // 贴图 y 向南，故北向坡度取反
  float ndl = dot(N, S);
  float alt = S.z / max(1e-3, sqrt(max(0.0, 1.0 - S.z * S.z)));

  // 早上太阳在东，看东边的遮挡；下午看西边
  float hor = h < 0.0 ? sqrtDecode(texture(uHorE, uv).r, uRelief.y) : sqrtDecode(texture(uHorW, uv).r, uRelief.y);
  float sun = smoothstep(hor * relief * 0.75 - 0.02, hor * relief * 1.1 + 0.05, alt);
  sun *= smoothstep(-0.03, 0.05, S.z);
  sun = mix(sun, 1.0, dayBoost);
  sun *= 1.0 - nightCut;

  // 正午时地形平坦难辨，掺入一点固定方向的晕渲
  float hill = dot(N, normalize(vec3(-0.55, 0.45, 0.7)));
  float day = mix(clamp(ndl * 1.25 + 0.12, 0.0, 1.35), 0.55 + 0.62 * hill, 0.38 + 0.5 * dayBoost);
  vec3 lit = alb * day * vec3(1.06, 1.03, 0.98);

  // 夜：背面是真正的黑，正面有地球反光。地球的盈亏与月相互补
  float earth = max(0.0, cos(lon) * cos(lat)) * (0.35 + 0.65 * (0.5 - 0.5 * cos(uSub)));
  float nhill = 0.45 + 0.75 * hill;
  vec3 dark = alb * nhill * (vec3(0.105, 0.125, 0.18) + earth * vec3(0.12, 0.20, 0.36));
  dark *= 1.0 - 0.45 * nightCut;

  // 日食：正面的太阳被地球挡住，只剩一圈红
  float ecl = uEclipse * smoothstep(-0.05, 0.12, cos(lon) * cos(lat));
  vec3 red = alb * (0.35 + 0.6 * hill) * vec3(0.55, 0.17, 0.08);
  lit = mix(lit, red, ecl);
  lit *= 1.0 + 0.16 * uFlare * (0.8 + 0.2 * sin(uTime * 5.0));

  // 以上在线性空间计算，输出转回 sRGB，之后的网格与色块都在 sRGB 空间混合
  return pow(max(vec3(0.0), mix(dark, lit, sun)), vec3(1.0 / 2.2));
}
`;

const MAP_FRAG = COMMON + /* glsl */ `
uniform vec2 uCam;
uniform float uScale, uGrid;
uniform int uHover, uSel;
uniform vec3 uCiv[5];
const float S3 = 1.7320508;
const float AP = 0.8660254;
const vec2 DIR[6] = vec2[6](vec2(1.,0.), vec2(.5,-AP), vec2(-.5,-AP), vec2(-1.,0.), vec2(-.5,AP), vec2(.5,AP));
const ivec2 DE[6] = ivec2[6](ivec2(1,0), ivec2(0,-1), ivec2(-1,-1), ivec2(-1,0), ivec2(-1,1), ivec2(0,1));
const ivec2 DO[6] = ivec2[6](ivec2(1,0), ivec2(1,-1), ivec2(0,-1), ivec2(-1,0), ivec2(0,1), ivec2(1,1));

ivec2 hexAt(vec2 p) {
  float q = (S3 / 3.0) * (p.x - S3 * 0.5) - (p.y - 1.0) / 3.0;
  float r = (2.0 / 3.0) * (p.y - 1.0);
  float rx = floor(q + 0.5), rz = floor(r + 0.5), ry = floor(-q - r + 0.5);
  float dx = abs(rx - q), dz = abs(rz - r), dy = abs(ry + q + r);
  if (dx > dy && dx > dz) rx = -ry - rz; else if (dz >= dy) rz = -rx - ry;
  int iz = int(rz);
  return ivec2(int(rx) + ((iz - (iz & 1)) >> 1), iz);
}
vec4 tile(ivec2 cr) {
  if (cr.y < 0 || cr.y >= ${H}) return vec4(0);
  int c = cr.x % ${W}; if (c < 0) c += ${W};
  return floor(texelFetch(uTiles, ivec2(c, cr.y), 0) * 255.0 + 0.5);
}
ivec2 nb(ivec2 cr, int d) { return cr + ((cr.y & 1) == 1 ? DO[d] : DE[d]); }

void main() {
  vec2 p = uCam + (gl_FragCoord.xy - 0.5 * uView) * vec2(1.0, -1.0) / uScale;
  float px = 1.0 / uScale;
  vec3 space = vec3(0.022, 0.024, 0.03) + stars(gl_FragCoord.xy / 26.0) * 0.55;
  if (p.y < 0.0 || p.y > WH) { frag = vec4(space, 1.0); return; }

  float v = p.y / WH;
  vec2 uv = vec2(fract(p.x / WW), v);
  float u = 1.0 - 2.0 * v;
  float lat = (PI / 2.0) * (0.6 * u + 0.4 * sin(PI / 2.0 * u));
  float lon = fract(p.x / WW) * 2.0 * PI - PI;

  ivec2 cr = hexAt(p);
  vec4 t = tile(cr);
  vec2 ctr = vec2(S3 * (float(cr.x) + 0.5 + 0.5 * float(cr.y & 1)), 1.5 * float(cr.y) + 1.0);
  vec2 q = p - ctr;

  float edge = 9.0, fogEdge = 9.0, dimEdge = 9.0, ownEdge = 9.0;
  int own = int(t.g);
  for (int d = 0; d < 6; d++) {
    float e = AP - dot(q, DIR[d]);
    vec4 n = tile(nb(cr, d));
    edge = min(edge, e);
    if (n.r < 0.5) fogEdge = min(fogEdge, e);
    if (n.r < 1.5) dimEdge = min(dimEdge, e);
    if (int(n.g) != own) ownEdge = min(ownEdge, e);
  }

  // 永昼峰恒亮、永夜坑恒暗：在格子范围内柔和过渡
  float core = smoothstep(1.02, 0.45, length(q));
  float boost = int(t.a) == 5 ? core : 0.0;
  float cut = int(t.a) == 4 ? core * 0.9 : 0.0;

  // 放大时补一点程序化的细碎起伏，避免贴图发糊
  vec2 micro = vec2(0.0);
  float fine = smoothstep(34.0, 90.0, uScale);
  if (fine > 0.0) {
    vec2 g = p * 9.0;
    float n0 = noise(g), nx = noise(g + vec2(0.12, 0.0)), ny = noise(g + vec2(0.0, 0.12));
    vec2 g2 = p * 23.0;
    float m0 = noise(g2), mx = noise(g2 + vec2(0.12, 0.0)), my = noise(g2 + vec2(0.0, 0.12));
    micro = fine * (vec2(nx - n0, ny - n0) * 0.030 + vec2(mx - m0, my - m0) * 0.018);
  }

  vec3 col;
  if (t.r < 0.5) {
    // 未测绘：一张还没画的月面图，只有经纬网
    float day = smoothstep(-0.12, 0.12, cos(lat * 0.74) * cos(lon - uSub));
    vec3 ink = mix(vec3(0.060, 0.066, 0.085), vec3(0.155, 0.152, 0.150), day);
    vec2 deg = vec2(lon, lat) * 180.0 / PI / 15.0;
    vec2 w = vec2(px * 360.0 / WW / 15.0, px * 180.0 / WH / 15.0) * 1.1;
    vec2 g = abs(fract(deg - 0.5) - 0.5);
    float line = max(smoothstep(w.x, 0.0, g.x), smoothstep(w.y, 0.0, g.y));
    col = ink + line * 0.05 + (noise(p * 3.0) - 0.5) * 0.012;
  } else {
    col = shade(uv, lat, lon, 1.0, boost, cut, micro);
    if (t.r < 1.5) {
      float g = dot(col, vec3(0.3, 0.55, 0.15));
      col = mix(col, vec3(g) * vec3(0.92, 0.96, 1.05), 0.55) * 0.62;
    } else col *= 1.0 - 0.18 * smoothstep(0.5, 0.0, dimEdge);
    col *= 1.0 - 0.55 * smoothstep(0.42, 0.0, fogEdge);
  }

  // 网格
  float gl = smoothstep(px * 1.3, 0.0, edge) * uGrid;
  float lum = dot(col, vec3(0.33));
  col = mix(col, lum > 0.32 ? vec3(0.0) : vec3(1.0), gl * (t.r < 0.5 ? 0.05 : 0.17));

  // 领土
  if (own > 0 && t.r > 0.5) {
    vec3 cc = uCiv[own - 1];
    col = mix(col, cc, 0.10);
    float bw = max(0.055, 2.4 * px);
    float band = smoothstep(0.30, 0.0, ownEdge) * 0.30;
    float line = smoothstep(bw, bw * 0.55, ownEdge);
    col = mix(col, cc, max(band, line * 0.95));
  }

  // 高亮
  int m = int(t.b);
  if ((m & 1) != 0) { col = mix(col, vec3(0.98, 0.97, 0.92), 0.09 + 0.30 * smoothstep(0.075, 0.0, edge)); }
  if ((m & 8) != 0) { col = mix(col, vec3(1.0), 0.07 + 0.22 * smoothstep(0.07, 0.0, edge)); }
  if ((m & 16) != 0) { col = mix(col, vec3(0.55, 0.85, 0.75), 0.15 + 0.35 * smoothstep(0.12, 0.0, edge)); }
  if ((m & 32) != 0) { col = mix(col, vec3(1.0, 0.86, 0.5), 0.35 * smoothstep(0.45, 0.0, length(q))); }
  if ((m & 2) != 0) { col = mix(col, vec3(0.92, 0.22, 0.12), 0.26 + 0.5 * smoothstep(0.12, 0.0, edge)); }

  int id = cr.y * ${W} + ((cr.x % ${W}) + ${W}) % ${W};
  if (id == uHover) col = mix(col, vec3(1.0), 0.75 * smoothstep(px * 2.6, px * 1.0, edge) + 0.05);
  if (id == uSel) {
    float pulse = 0.75 + 0.25 * sin(uTime * 4.0);
    col = mix(col, vec3(1.0, 0.98, 0.92), pulse * smoothstep(0.10 + px, 0.03, edge));
  }

  // 南北边缘淡入太空
  float rim = min(p.y, WH - p.y);
  col = mix(space, col, smoothstep(0.0, 0.5, rim));
  frag = vec4(col, 1.0);
}`;

const GLOBE_FRAG = COMMON + /* glsl */ `
uniform vec3 uDisc;      // 圆心与半径（设备像素，y 向下）
uniform vec2 uLook;      // 正对观者的纬度、经度（弧度）
void main() {
  vec2 s = vec2(gl_FragCoord.x, uView.y - gl_FragCoord.y);
  vec2 d = (s - uDisc.xy) / uDisc.z;
  float r2 = dot(d, d);
  vec3 col = vec3(0.018, 0.02, 0.026) + stars(gl_FragCoord.xy / 30.0) * 0.8;
  float aa = 1.5 / uDisc.z;
  float cover = smoothstep(1.0 + aa, 1.0 - aa, sqrt(r2));
  if (cover > 0.0) {
    float z = sqrt(max(0.0, 1.0 - r2));
    // 视坐标 → 月面坐标
    float cl = cos(uLook.x), sl = sin(uLook.x);
    float yy = -d.y;
    float up = yy * cl + z * sl;
    float fw = -yy * sl + z * cl;
    float lat = asin(clamp(up, -1.0, 1.0));
    float lon = uLook.y + atan(d.x, fw);
    // 纬度 → 贴图 v，牛顿迭代反解 latOfY
    float u = lat / (PI / 2.0), k = u;
    for (int i = 0; i < 4; i++) k -= (0.6 * k + 0.4 * sin(PI / 2.0 * k) - u) / (0.6 + 0.2 * PI * cos(PI / 2.0 * k));
    vec2 uv = vec2(fract((lon + PI) / (2.0 * PI)), (1.0 - k) * 0.5);
    vec3 c = shade(uv, lat, mod(lon + PI, 2.0 * PI) - PI, 0.9, 0.0, 0.0, vec2(0.0));
    c *= 0.72 + 0.28 * smoothstep(0.0, 0.5, z);
    col = mix(col, c, cover);
  }
  frag = vec4(col, 1.0);
}`;

const VERT = `#version 300 es
void main() { vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); }`;

type Uniforms = Record<string, WebGLUniformLocation | null>;

export class TerrainRenderer {
  private gl: WebGL2RenderingContext;
  private map!: { prog: WebGLProgram; u: Uniforms };
  private globe!: { prog: WebGLProgram; u: Uniforms };
  private tiles!: WebGLTexture;
  private images: TerrainImages;
  private relief: ReliefInfo;
  private civ: Float32Array;
  private data: Uint8Array = new Uint8Array(W * H * 4);
  lost = false;

  constructor(canvas: HTMLCanvasElement, images: TerrainImages, relief: ReliefInfo, civColors: readonly string[]) {
    const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, powerPreference: 'high-performance', preserveDrawingBuffer: false });
    if (!gl) throw new Error('WebGL2 is not available');
    this.gl = gl;
    this.images = images;
    this.relief = relief;
    this.civ = new Float32Array(15);
    [...civColors, '#d8d4c8'].slice(0, 5).forEach((c, i) => this.civ.set(rgb(c), i * 3));
    this.init();
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.lost = true;
    });
    canvas.addEventListener('webglcontextrestored', () => {
      this.init();
      this.setTiles(this.data);
      this.lost = false;
    });
  }

  private init(): void {
    const { gl } = this;
    this.map = this.program(MAP_FRAG);
    this.globe = this.program(GLOBE_FRAG);
    const max = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    const { albedo, slopeX, slopeY, horizonE, horizonW } = this.images;
    [albedo, slopeX, slopeY, horizonE, horizonW].forEach((img, i) => {
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
      const src = fit(img, max);
      if (i === 0) gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, src);
      else gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, gl.RED, gl.UNSIGNED_BYTE, src);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    });
    gl.activeTexture(gl.TEXTURE5);
    this.tiles = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.tiles);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]] as const)
      gl.texParameteri(gl.TEXTURE_2D, k, v);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, W, H, 0, gl.RGBA, gl.UNSIGNED_BYTE, this.data);
    gl.bindVertexArray(gl.createVertexArray());
  }

  private program(frag: string): { prog: WebGLProgram; u: Uniforms } {
    const { gl } = this;
    const prog = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, frag]] as const) {
      const sh = gl.createShader(type)!;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(`Shader compile failed: ${gl.getShaderInfoLog(sh)}`);
      gl.attachShader(prog, sh);
    }
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(`Program link failed: ${gl.getProgramInfoLog(prog)}`);
    const u: Uniforms = {};
    const n = (gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS) as number) || 0;
    for (let i = 0; i < n; i++) {
      const name = gl.getActiveUniform(prog, i)!.name;
      u[name.replace('[0]', '')] = gl.getUniformLocation(prog, name);
    }
    return { prog, u };
  }

  setTiles(data: Uint8Array): void {
    this.data = data;
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D, this.tiles);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, data);
  }

  private begin(p: { prog: WebGLProgram; u: Uniforms }, f: { subLon: number; eclipse: number; time: number }, flare: number): void {
    const { gl } = this;
    const { u } = p;
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.useProgram(p.prog);
    ['uAlbedo', 'uSlopeX', 'uSlopeY', 'uHorE', 'uHorW', 'uTiles'].forEach((n, i) => u[n] && gl.uniform1i(u[n], i));
    gl.uniform2f(u.uView!, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.uniform2f(u.uRelief!, this.relief.slopeMax, this.relief.horizonMax);
    gl.uniform1f(u.uSub!, (f.subLon * Math.PI) / 180);
    gl.uniform1f(u.uEclipse!, f.eclipse);
    gl.uniform1f(u.uTime!, f.time);
    gl.uniform1f(u.uFlare!, flare);
  }

  draw(f: TerrainFrame): void {
    if (this.lost) return;
    const { gl } = this;
    this.begin(this.map, f, f.flare);
    const { u } = this.map;
    gl.uniform2f(u.uCam!, f.x, f.y);
    gl.uniform1f(u.uScale!, f.scale);
    gl.uniform1f(u.uGrid!, f.grid);
    gl.uniform1i(u.uHover!, f.hover);
    gl.uniform1i(u.uSel!, f.selected);
    gl.uniform3fv(u.uCiv!, this.civ);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  drawGlobe(f: GlobeFrame): void {
    if (this.lost) return;
    const { gl } = this;
    this.begin(this.globe, f, 0);
    const { u } = this.globe;
    gl.uniform3f(u.uDisc!, f.px, f.py, f.radius);
    gl.uniform2f(u.uLook!, (f.lat * Math.PI) / 180, (f.lon * Math.PI) / 180);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}

/** 球面投影，供在球上叠画城市与光环 */
export function projectGlobe(g: GlobeFrame, lat: number, lon: number): { x: number; y: number; front: number } {
  const la = (lat * Math.PI) / 180;
  const lo = ((lon - g.lon) * Math.PI) / 180;
  const c = (g.lat * Math.PI) / 180;
  const x = Math.cos(la) * Math.sin(lo);
  const up = Math.sin(la);
  const fw = Math.cos(la) * Math.cos(lo);
  return { x: g.px + g.radius * x, y: g.py - g.radius * (up * Math.cos(c) - fw * Math.sin(c)), front: up * Math.sin(c) + fw * Math.cos(c) };
}

function rgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

/** 超出显卡贴图上限时先缩小 */
function fit(img: TexImageSource, max: number): TexImageSource {
  const w = (img as HTMLImageElement).naturalWidth || (img as HTMLCanvasElement).width;
  const h = (img as HTMLImageElement).naturalHeight || (img as HTMLCanvasElement).height;
  if (w <= max) return img;
  const c = document.createElement('canvas');
  c.width = max;
  c.height = Math.round((h * max) / w);
  c.getContext('2d')!.drawImage(img as CanvasImageSource, 0, 0, c.width, c.height);
  return c;
}
