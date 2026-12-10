/** True when every changed path matches a bookkeeping/docs-only pattern. */
export function isBookkeepingOnlyChange(changedPaths: string[], patterns: string[]): boolean {
  if (!changedPaths.length) return false;
  if (!patterns.length) return false;
  const tests = patterns.map((pattern) => new RegExp(pattern));
  return changedPaths.every((path) => tests.some((test) => test.test(path)));
}
