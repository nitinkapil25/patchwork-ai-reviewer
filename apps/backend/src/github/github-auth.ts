import { createAppAuth } from '@octokit/auth-app';
import { createPrivateKey } from 'node:crypto';
import type { Environment } from '../config';
import { AppError } from '../utils/errors';

interface InstallationTokenCacheEntry {
  token: string;
  expiresAt: number;
}

export class GitHubAppAuth {
  private readonly installationTokens = new Map<number, InstallationTokenCacheEntry>();
  private readonly appAuth: ReturnType<typeof createAppAuth> | null;
  private privateKeyValidated = false;

  constructor(private readonly env: Environment) {
    if (env.GITHUB_APP_ID && env.GITHUB_APP_PRIVATE_KEY) {
      this.appAuth = createAppAuth({
        appId: env.GITHUB_APP_ID,
        privateKey: env.GITHUB_APP_PRIVATE_KEY,
        baseUrl: env.GITHUB_API_BASE_URL,
      });
    } else {
      this.appAuth = null;
    }
  }

  isConfigured(): boolean {
    return this.appAuth !== null
      && this.env.GITHUB_APP_ID !== undefined
      && this.env.GITHUB_APP_PRIVATE_KEY !== undefined
      && this.env.GITHUB_WEBHOOK_SECRET !== undefined;
  }

  async createAppJwt(): Promise<string> {
    if (!this.appAuth) {
      throw new Error('GitHub App credentials are not configured');
    }

    this.validatePrivateKey();
    const authentication = await this.appAuth({ type: 'app' });
    return authentication.token;
  }

  async getInstallationAccessToken(installationId: number): Promise<string> {
    if (!this.appAuth) {
      throw new Error('GitHub App credentials are not configured');
    }

    this.validatePrivateKey();
    const cached = this.installationTokens.get(installationId);
    if (cached && cached.expiresAt - Date.now() > 60_000) {
      return cached.token;
    }

    const authentication = await this.appAuth({
      type: 'installation',
      installationId,
    });
    const expiresAt = authentication.expiresAt
      ? Date.parse(authentication.expiresAt)
      : Date.now() + 55 * 60_000;

    this.installationTokens.set(installationId, {
      token: authentication.token,
      expiresAt,
    });

    return authentication.token;
  }

  clearInstallationToken(installationId: number): void {
    this.installationTokens.delete(installationId);
  }

  private validatePrivateKey(): void {
    if (this.privateKeyValidated) return;
    const pem = this.env.GITHUB_APP_PRIVATE_KEY;
    try {
      if (!pem) throw new Error('Missing key');
      const key = createPrivateKey(pem);
      if (key.asymmetricKeyType !== 'rsa'
        || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) {
        throw new Error('Unsupported key type');
      }
      this.privateKeyValidated = true;
    } catch {
      // Never attach the parser error or key as a cause: OpenSSL error objects
      // and configuration values must not escape into logs or API responses.
      throw new AppError(
        500,
        'GITHUB_APP_PRIVATE_KEY_INVALID',
        'GITHUB_APP_PRIVATE_KEY must be an unencrypted RSA PEM key with at least 2048-bit strength',
      );
    }
  }
}
