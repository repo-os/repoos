import { connect } from "node:net";

/** Find open TCP ports with bounded concurrency, without spawning a shell. */
export async function scanDeployPorts(
  host: string,
  from: number,
  to: number,
  options: { concurrency?: number; timeoutMs?: number } = {},
): Promise<number[]> {
  const concurrency = options.concurrency ?? 128;
  const timeoutMs = options.timeoutMs ?? 1000;
  if (
    !host ||
    !Number.isInteger(from) ||
    !Number.isInteger(to) ||
    from < 1 ||
    to > 65535 ||
    from > to ||
    !Number.isInteger(concurrency) ||
    concurrency < 1 ||
    concurrency > 256 ||
    !Number.isFinite(timeoutMs) ||
    timeoutMs <= 0
  )
    throw new Error("Invalid deploy port scan options");

  const open: number[] = [];
  let next = from;
  async function worker(): Promise<void> {
    while (next <= to) {
      const port = next++;
      const reachable = await new Promise<boolean>((resolve) => {
        const socket = connect({ host, port });
        const finish = (result: boolean): void => {
          socket.destroy();
          resolve(result);
        };
        socket.setTimeout(timeoutMs, () => finish(false));
        socket.once("error", () => finish(false));
        socket.once("connect", () => finish(true));
      });
      if (reachable) open.push(port);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, to - from + 1) }, worker));
  return open.sort((a, b) => a - b);
}
