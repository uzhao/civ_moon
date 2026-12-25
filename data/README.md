# data/

- `raw/`：原始科学数据（不入库，由 `pnpm data` 按需下载）。
  - `ldem_16_uint.tif`：LRO/LOLA 高程，16 像素/度，uint16，单位半米，基准半径 1727.4 km。
  - `lroc_color_16bit_srgb_4k.tif`：LRO/LROC 彩色影像，红=643nm、绿=566nm、蓝=415nm。
  - `lpgrs_high1_elem_abundance_2deg.tab`：月球勘探者号伽马谱仪元素丰度（等面积 2° 分箱）。
  - `moon_names.zip`：IAU 月面地名（USGS Gazetteer）。
- `sites.json`：真实地点清单，决定地标与资源落在哪一格。字段见下。
- `facts.json`：游戏内"真实性注记"的文本与出处。

## sites.json 条目

```ts
interface Site {
  id: string;            // 小写英文短名，唯一
  kinds: Kind[];         // 一个地点可以同时是地标和资源点
  en: string;            // IAU 名称或通用英文名
  zh: string;            // 通行中文译名
  lat: number;           // 北纬为正
  lon: number;           // 东经为正，范围 -180..180
  fact?: string;         // 地标必填：一句真实知识，不超过 45 个汉字
  source?: string;       // 出处 URL
}
type Kind =
  | 'landmark'           // 地标：首个发现者得智识
  | 'tube'               // 熔岩管（天坑与月溪）
  | 'vent'               // 地热裂隙（热流异常、较年轻的熔岩、火山喷口、年轻地堑、瞬变现象地点）
  | 'iron'               // 陨铁（磁异常与月面漩涡；南极-艾特肯盆地一处是质量异常）
  | 'glass'              // 冲击/火山玻璃（年轻辐射纹坑、火成碎屑沉积）
  | 'psr' | 'peak';      // 永久阴影坑 / 高光照山脊
```
