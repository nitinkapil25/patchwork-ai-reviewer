import { createAppAuth } from '@octokit/auth-app';
import type { Environment } from '../config';

interface InstallationTokenCacheEntry {
  token: string;
  expiresAt: number;
}

export class GitHubAppAuth {
  private readonly installationTokens = new Map<number, InstallationTokenCacheEntry>();
  private readonly appAuth: ReturnType<typeof createAppAuth> | null;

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

    const authentication = await this.appAuth({ type: 'app' });
    return authentication.token;
  }

  async getInstallationAccessToken(installationId: number): Promise<string> {
    if (!this.appAuth) {
      throw new Error('GitHub App credentials are not configured');
    }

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
}
