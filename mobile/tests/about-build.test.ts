import { describe, expect, it } from "vitest";
import { nextTick } from "vue";
import { mount } from "@vue/test-utils";
import { buildAge, localBuildTime } from "../src/about-build";
import SettingsView from "../src/components/SettingsView.vue";

describe("buildAge", () => {
  const now = Date.parse("2026-12-23T04:00:00.000Z");

  it.each([
    ["2026-12-23T03:59:57.000Z", "3 seconds ago"],
    ["2026-12-23T03:59:00.000Z", "1 minute ago"],
    ["2026-12-23T03:00:00.000Z", "1 hour ago"],
    ["2026-12-18T04:00:00.000Z", "5 days ago"],
    ["2026-11-23T04:00:00.000Z", "1 month ago"],
    ["2026-10-23T04:00:00.000Z", "2 months ago"],
    ["2025-12-23T04:00:00.000Z", "1 year ago"],
    ["2024-12-23T04:00:00.000Z", "2 years ago"],
    ["2026-12-23T02:00:00.000Z", "2 hours ago"],
    ["2026-12-23T03:58:00.000Z", "2 minutes ago"],
  ])("formats %s as %s", (timestamp, expected) => {
    expect(buildAge(timestamp, now)).toBe(expected);
  });

  it("returns Unknown for an invalid timestamp", () => {
    expect(buildAge("Unknown", now)).toBe("Unknown");
    expect(localBuildTime("Unknown")).toBe("Unknown");
  });
});

describe("SettingsView build details", () => {
  it("shows the stamped build commit independently of the dev update commit", async () => {
    const wrapper = mount(SettingsView, {
      props: {
        designTheme: "classic",
        appearanceMode: "system",
        lock: { enabled: false, scope: "reopen" },
        lockSupported: true,
        platform: "android",
        appVersion: "0.1.0",
        buildTime: "2026-12-23T03:00:00.000Z",
        buildCommit: "stamped-commit",
        devUpdateEnabled: true,
        installedCommit: "runtime-commit",
      },
    });
    await wrapper.get('[data-testid="hub-about-build"]').trigger("click");
    expect(wrapper.get('[data-testid="hub-about-commit"]').text()).toBe("stamped-commit");
    expect(wrapper.text()).toContain("runtime-commit");
    await wrapper.get('[data-testid="hub-about-build"]').trigger("click");
    expect(wrapper.find('[data-testid="hub-about-commit"]').exists()).toBe(false);
    await wrapper.get('[data-testid="hub-about-build"]').trigger("click");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await nextTick();
    expect(wrapper.find('[data-testid="hub-about-commit"]').exists()).toBe(false);
    wrapper.unmount();
  });
});
