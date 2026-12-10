import { createServer } from "node:net";
import { describe, expect, it } from "vitest";
import { scanDeployPorts } from "./deploy-port-scan.js";

describe("deploy port discovery", () => {
  it("finds a listening endpoint on loopback", async () => {
    const server = createServer((socket) => socket.destroy());
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("No TCP address");
      expect(await scanDeployPorts("127.0.0.1", address.port, address.port)).toEqual([
        address.port,
      ]);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });

  it.each([
    [0, 10, 1],
    [10, 9, 1],
    [1, 65536, 1],
    [1, 2, 0],
    [1, 2, 257],
  ])("rejects invalid bounds %i-%i and concurrency %i", async (from, to, concurrency) => {
    await expect(scanDeployPorts("127.0.0.1", from, to, { concurrency })).rejects.toThrow();
  });
});
