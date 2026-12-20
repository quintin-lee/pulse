/// <reference types="vite/client" />

declare module "*?uint8array" {
  const data: Uint8Array;
  export default data;
}
