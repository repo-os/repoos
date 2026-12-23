export function buildAge(timestamp: string, now = Date.now()): string {
  const builtAt = Date.parse(timestamp);
  if (!Number.isFinite(builtAt)) return "Unknown";

  const seconds = Math.max(0, Math.floor((now - builtAt) / 1_000));
  const units: [string, number][] = [
    ["year", 365 * 24 * 60 * 60],
    ["month", 30 * 24 * 60 * 60],
    ["day", 24 * 60 * 60],
    ["hour", 60 * 60],
    ["minute", 60],
    ["second", 1],
  ];
  const [unit, size] = units.find(([, unitSeconds]) => seconds >= unitSeconds) ?? units.at(-1)!;
  const count = Math.floor(seconds / size);
  return `${count} ${unit}${count === 1 ? "" : "s"} ago`;
}

export function localBuildTime(timestamp: string): string {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return "Unknown";
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "medium",
  }).format(date);
}
