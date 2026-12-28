/**
 * v1.0.26 — 密钥/敏感信息保护（plan 32 §9 / Stage D D-2）。
 */
class SecretGuard {
  private secrets = new Set<string>();

  register(secret: string): void {
    if (secret.length >= 4) this.secrets.add(secret);
  }

  unregister(secret: string): void {
    this.secrets.delete(secret);
  }

  clear(): void {
    this.secrets.clear();
  }

  mask(text: string): string {
    let masked = text;
    for (const secret of this.secrets) {
      if (secret.length === 0) continue;
      const replacement =
        secret.length >= 4 ? `${secret.slice(0, 4)}****` : '****';
      masked = masked.split(secret).join(replacement);
    }
    return masked;
  }

  detect(text: string): boolean {
    for (const secret of this.secrets) {
      if (secret.length > 0 && text.includes(secret)) return true;
    }
    return false;
  }

  size(): number {
    return this.secrets.size;
  }
}

export const secretGuard = new SecretGuard();
