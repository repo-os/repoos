import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { h } from "vue";
import { createPinia, setActivePinia } from "pinia";
import * as apiMod from "../src/api";
import TunnelDrawer from "../src/components/TunnelDrawer.vue";
import { useUiStore } from "../src/stores/ui";

const api = vi.spyOn(apiMod, "api");

const DialogStub = {
  props: { open: { type: Boolean, default: false } },
  template: `<div v-if="open"><slot /></div>`,
};
const AttrPassThrough = {
  inheritAttrs: false,
  setup(
    _props: unknown,
    { slots, attrs }: { slots: { default?: () => unknown }; attrs: Record<string, unknown> },
  ) {
    return () => h("div", attrs, slots.default?.() as never);
  },
};
const Slot = {
  setup(_props: unknown, { slots }: { slots: { default?: () => unknown } }) {
    return () => slots.default?.();
  },
};

afterEach(() => {
  api.mockReset();
  document.body.innerHTML = "";
});

describe("TunnelDrawer project serve port", () => {
  it("loads readiness without a port override and pre-fills the project's serve port", async () => {
    setActivePinia(createPinia());
    api.mockResolvedValue({
      serveDefaultPort: 7345,
      localOrigin: { port: 7345, listening: true },
      cloudflared: { installed: false, version: null },
      originCertificate: { usable: false },
      configured: {},
      apiTokenStored: false,
      running: false,
      publishedHostnames: [],
    });
    useUiStore().tunnelOpen = true;

    const wrapper = mount(TunnelDrawer, {
      global: {
        stubs: {
          Dialog: DialogStub,
          DialogContent: AttrPassThrough,
          DialogOverlay: true,
          DialogTitle: Slot,
          DialogDescription: Slot,
          DialogClose: AttrPassThrough,
          Button: { template: `<button><slot /></button>` },
          Input: {
            inheritAttrs: false,
            props: { modelValue: { type: [String, Number], default: "" } },
            emits: ["update:modelValue"],
            template: `<input v-bind="$attrs" :value="modelValue" />`,
          },
        },
      },
    });
    await flushPromises();

    expect(api).toHaveBeenCalledWith("/api/tunnel/readiness");
    expect(wrapper.get('input[type="number"]').element).toHaveProperty("value", "7345");
    wrapper.unmount();
  });
});
