import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { nhostEndpoints } from '../nhost-keepalive.mjs';

test('the project addresses are worked out from the Postgres host, and nothing else is ever contacted', () => {
  assert.deepEqual(nhostEndpoints('postgres://postgres:pw@abcdefg.db.eu-central-1.nhost.run:5432/abcdefg'),
    ['https://abcdefg.hasura.eu-central-1.nhost.run/healthz', 'https://abcdefg.auth.eu-central-1.nhost.run/v1/version']);
  assert.deepEqual(nhostEndpoints('postgres://u:p@evil.example.com:5432/x'), []);
  assert.deepEqual(nhostEndpoints('postgres://u:p@abc.db.eu-central-1.nhost.run.evil.com/x'), []);
  assert.deepEqual(nhostEndpoints('not a url'), []);
});

test('the workflow runs daily, uses the backup secret only, is pinned by SHA, and files an issue when the project is paused', () => {
  const y = fs.readFileSync(new URL('../../.github/workflows/keepalive-nhost.yml', import.meta.url), 'utf8');
  assert.match(y, /cron: '\d+ \d+ \* \* \*'/); assert.match(y, /secrets\.BACKUP_TARGET_DATABASE_URL/);
  for (const line of y.split('\n').filter((l) => /uses: actions\//.test(l))) assert.match(line, /@[0-9a-f]{40}/);
  assert.match(y, /Nhost keep-alive is failing/); assert.match(y, /issues: write/);
});
