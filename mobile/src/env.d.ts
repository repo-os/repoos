/// <reference types="vite/client" />

declare const __HUB_BUILD_TIME__: string;
declare const __HUB_BUILD_COMMIT__: string;

declare module "*.vue" {
  import type { DefineComponent } from "vue";
  const component: DefineComponent<Record<string, unknown>, Record<string, unknown>, unknown>;
  export default component;
}
