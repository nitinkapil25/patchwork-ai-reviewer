import assert from 'node:assert/strict';
import test from 'node:test';
import { AuthSessionModel } from './auth-session.model';
import { OAuthStateModel } from './oauth-state.model';
import { UserModel } from './user.model';
import { InstallationLinkStateModel } from './installation-link-state.model';
import { GitHubInstallationModel } from './github-installation.model';

test('authentication models keep credentials hashed and expire transient records', () => {
  const userPaths = UserModel.schema.paths;
  assert.equal(userPaths.githubUserId?.options.unique, undefined);
  assert.ok(UserModel.schema.indexes().some(([index, options]) =>
    index.githubUserId === 1 && options.unique === true));
  assert.equal(userPaths.accessToken, undefined);

  const sessionPaths = AuthSessionModel.schema.paths;
  assert.ok(sessionPaths.tokenHash);
  assert.equal(sessionPaths.sessionToken, undefined);
  assert.ok(AuthSessionModel.schema.indexes().some(([index, options]) =>
    index.expiresAt === 1 && options.expireAfterSeconds === 0));

  assert.ok(OAuthStateModel.schema.indexes().some(([index, options]) =>
    index.expiresAt === 1 && options.expireAfterSeconds === 0));

  assert.ok(InstallationLinkStateModel.schema.paths.stateHash);
  assert.equal(InstallationLinkStateModel.schema.paths.userId?.options.immutable, true);
  assert.ok(InstallationLinkStateModel.schema.indexes().some(([index, options]) =>
    index.expiresAt === 1 && options.expireAfterSeconds === 0));
  assert.ok(GitHubInstallationModel.schema.paths.patchworkUserId);
  assert.ok(GitHubInstallationModel.schema.paths.linkedAt);
});
