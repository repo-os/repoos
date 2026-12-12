import { describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import AddServerView from "../src/components/AddServerView.vue";
import { serverUrlOf, validateServer } from "../src/reachability";
import { duplicateNameProblem, duplicateUrlProblem } from "../src/server-entries";

const servers = [
  { id: "one", name: "Dev", url: "https://example.test/base", order: 0, createdAt: 1 },
];

describe("server addresses", () => {
  it.each([
    "http://example.test",
    "file:///tmp/a",
    "javascript:alert(1)",
    "https://user:pass@example.test",
    "https://example.test/?q=1",
    "not a host",
  ])("rejects %s", (url) => {
    expect(serverUrlOf(url)).toBeNull();
  });
  it("normalizes HTTPS hosts and paths", () => {
    expect(serverUrlOf(" EXAMPLE.test:443/base/ ")).toBe("https://example.test/base");
  });
  it("validates the health response and reports offline servers", async () => {
    const good = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    expect(await validateServer("https://example.test/base", 1000, good as typeof fetch)).toEqual({
      ok: true,
    });
    expect(good.mock.calls[0]?.[0]).toBe("https://example.test/base/api/health");
    const offline = vi.fn(async () => {
      throw new Error("offline");
    });
    expect(
      (await validateServer("https://example.test", 1000, offline as typeof fetch)).error,
    ).toContain("Can't reach");
    const impostor = vi.fn(async () => new Response("{}"));
    expect((await validateServer("https://example.test", 1000, impostor as typeof fetch)).ok).toBe(
      false,
    );
  });
  it("detects duplicates while allowing an entry to be edited", () => {
    expect(duplicateNameProblem(servers, " dev ")).toContain("Dev");
    expect(duplicateNameProblem(servers, "dev", "one")).toBeNull();
    expect(duplicateUrlProblem(servers, "https://example.test/base")).toContain("Dev");
    expect(duplicateUrlProblem(servers, "https://example.test/base", "one")).toBeNull();
  });
});

describe("server form", () => {
  it("emits edits and submission and presents validation errors", async () => {
    const wrapper = mount(AddServerView, {
      props: {
        mode: "add",
        name: "",
        url: "",
        busy: false,
        validating: false,
        error: "Invalid address",
        platform: "web",
      },
    });
    await wrapper.get('input[type="text"]').setValue("Dev");
    await wrapper.get('input[type="url"]').setValue("https://example.test");
    await wrapper.get('[data-testid="hub-save-server"]').trigger("click");
    expect(wrapper.emitted("update:name")?.[0]).toEqual(["Dev"]);
    expect(wrapper.emitted("update:url")?.[0]).toEqual(["https://example.test"]);
    expect(wrapper.emitted("submit")).toHaveLength(1);
    expect(wrapper.get('[role="alert"]').text()).toBe("Invalid address");
  });
});
