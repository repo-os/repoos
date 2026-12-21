export function errorAfterServerUrlInput(error: string, url: string): string {
  return url.trim() ? "" : error;
}

/** A reachability result must not be applied to a URL edited during the check. */
export function serverUrlInputMatches(submittedUrl: string, currentUrl: string): boolean {
  return submittedUrl === currentUrl;
}
