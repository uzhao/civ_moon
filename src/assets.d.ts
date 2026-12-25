/**
 * 打包时定死的开关：给 B 站 Toy 的那一包里是 true，平常的包和直接用 Node 跑时都是 undefined。
 * 写成 (globalThis.TOY && 那边的) ?? 平常的，esbuild 打包时就只留下其中一边。
 * 那边的要一眼看得出不是空值才行：字符串、数组、用加号拼的都行，`${}` 模板和函数调用不行，两边都会留下
 */
declare var TOY: true | undefined;

/** 贴图：平常由 esbuild 以 data: URI 形式内联，Toy 那一包里是单独的文件，这里拿到的是它的相对地址 */
declare module '*.webp' {
  const uri: string;
  export default uri;
}
declare module '*.png' {
  const uri: string;
  export default uri;
}
declare module '*.jpg' {
  const uri: string;
  export default uri;
}
