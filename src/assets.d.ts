/** 贴图由 esbuild 以 data: URI 形式内联 */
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
