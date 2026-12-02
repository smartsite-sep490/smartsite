import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { AuthService } from '../../src/modules/auth/auth.service.js';
import { AuthTokenService } from '../../src/modules/auth/auth-token.service.js';
import { createTestConfig } from '../support/config.js';
import { createIsolatedTestDatabase } from '../support/isolated-test-database.js';

test('read-only authentication uses one current DB snapshot without caching roles or session validity', async (t) => {
  const owned = createIsolatedTestDatabase();
  const db = owned.dataSource;
  const userId = randomUUID(),
    sessionId = randomUUID(),
    siteA = randomUUID(),
    siteB = randomUUID();
  const tokens = new AuthTokenService(new JwtService(), createTestConfig());
  const auth = new AuthService(db, tokens);
  const queries: string[] = [];
  let measuring = false;
  const logQuery = db.logger.logQuery.bind(db.logger);
  db.logger.logQuery = (query, params, runner) => {
    if (measuring) queries.push(query);
    logQuery(query, params, runner);
  };
  try {
    await owned.initialize();
    await db.query(
      "INSERT INTO site(id,code,name) VALUES($1,$1::uuid::text,'Synthetic A'),($2,$2::uuid::text,'Synthetic B')",
      [siteA, siteB],
    );
    await db.query(
      "INSERT INTO app_user(id,username,display_name,password_hash,is_active,must_change_password,email,email_verified_at) VALUES($1,$1::uuid::text,'Synthetic identity','fake-password-hash',true,false,'synthetic@example.test','2026-01-01T00:00:00Z')",
      [userId],
    );
    await db.query(
      "INSERT INTO auth_session(id,user_id,client_type,refresh_token_hash,last_refreshed_at,expires_at) VALUES($1,$2,'WEB',repeat('0',64),clock_timestamp(),clock_timestamp()+interval '1 day')",
      [sessionId, userId],
    );
    await db.query(
      "INSERT INTO user_role_assignment(id,user_id,site_id,role) VALUES($1,$2,$3,'SITE_MANAGER'),($4,$2,$5,'SAFETY_OFFICER')",
      [randomUUID(), userId, siteA, randomUUID(), siteB],
    );
    const { accessToken } = await tokens.issueAccessToken(userId, sessionId);

    await t.test(
      'one SQL read preserves the public shape and excludes password/refresh secrets',
      async () => {
        queries.length = 0;
        measuring = true;
        let result;
        try {
          result = await auth.authenticate(accessToken);
        } finally {
          measuring = false;
        }
        assert.equal(
          queries.length,
          1,
          'per-frame auth must not incur three sequential DB round trips',
        );
        assert.equal(result.sessionId, sessionId);
        assert.equal(result.clientType, 'WEB');
        assert.deepEqual(result.user, {
          id: userId,
          username: userId,
          displayName: 'Synthetic identity',
          isActive: true,
          mustChangePassword: false,
          email: 'synthetic@example.test',
          emailVerifiedAt: '2026-01-01T00:00:00.000Z',
          roleAssignments: [
            { role: 'SAFETY_OFFICER', siteId: siteB },
            { role: 'SITE_MANAGER', siteId: siteA },
          ],
        });
        assert.equal(
          /password_hash|refresh_token_hash/.test(queries[0]!),
          false,
          'read-only authority checks must use a minimal projection',
        );
      },
    );

    await t.test('role changes and client type are read again on the next call', async () => {
      await db.query("DELETE FROM user_role_assignment WHERE user_id=$1 AND role='SITE_MANAGER'", [
        userId,
      ]);
      await db.query("UPDATE auth_session SET client_type='MOBILE' WHERE id=$1", [sessionId]);
      const current = await auth.authenticate(accessToken);
      assert.deepEqual(current.user.roleAssignments, [{ role: 'SAFETY_OFFICER', siteId: siteB }]);
      assert.equal(current.clientType, 'MOBILE');
      await db.query(
        'UPDATE app_user SET must_change_password=true,email_verified_at=NULL WHERE id=$1',
        [userId],
      );
      assert.equal((await auth.authenticate(accessToken)).user.mustChangePassword, true);
      assert.equal((await auth.authenticate(accessToken)).user.emailVerifiedAt, null);
    });

    await t.test('revoked, expired and mismatched sessions fail closed', async () => {
      await db.query('UPDATE auth_session SET revoked_at=clock_timestamp() WHERE id=$1', [
        sessionId,
      ]);
      await assert.rejects(auth.authenticate(accessToken), UnauthorizedException);
      await db.query(
        "UPDATE auth_session SET revoked_at=NULL,expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",
        [sessionId],
      );
      await assert.rejects(auth.authenticate(accessToken), UnauthorizedException);
      await db.query(
        "UPDATE auth_session SET expires_at=clock_timestamp()+interval '1 day' WHERE id=$1",
        [sessionId],
      );
      const missingSession = await tokens.issueAccessToken(userId, randomUUID());
      await assert.rejects(auth.authenticate(missingSession.accessToken), UnauthorizedException);
      const wrongUser = await tokens.issueAccessToken(randomUUID(), sessionId);
      await assert.rejects(auth.authenticate(wrongUser.accessToken), UnauthorizedException);
      await assert.rejects(auth.authenticate('malformed-token'), UnauthorizedException);
    });

    await t.test(
      'inactive users and missing roles cannot become an authenticated principal',
      async () => {
        await db.query('UPDATE app_user SET is_active=false WHERE id=$1', [userId]);
        await assert.rejects(auth.authenticate(accessToken), UnauthorizedException);
        await db.query('UPDATE app_user SET is_active=true WHERE id=$1', [userId]);
        await db.query('DELETE FROM user_role_assignment WHERE user_id=$1', [userId]);
        await assert.rejects(auth.authenticate(accessToken), UnauthorizedException);
        await db.query(
          "INSERT INTO user_role_assignment(id,user_id,site_id,role) VALUES($1,$2,NULL,'ADMIN')",
          [randomUUID(), userId],
        );
        assert.deepEqual((await auth.authenticate(accessToken)).user.roleAssignments, [
          { role: 'ADMIN', siteId: null },
        ]);
      },
    );
  } finally {
    await owned.dispose();
  }
});
