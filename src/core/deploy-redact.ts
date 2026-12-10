/** Strip capability tokens and secrets from deploy logs. */
export function redactDeployText(input: string, secrets: string[]): string {
  let out = input;
  for (const secret of secrets) {
    if (!secret || secret.length < 8) continue;
    out = out.split(secret).join("[redacted]");
  }
  return out;
}

export function collectDeploySecrets(token?: string): string[] {
  return token ? [token] : [];
}
