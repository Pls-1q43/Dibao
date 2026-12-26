import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { openDatabase, SqliteArticleRepository, SqliteFeedRepository } from '@dibao/db';
import { expect, it } from 'vitest';
import { buildServer } from './app.js';

it('keeps open and favorite in order behind a short writer without replaying unkeyed actions', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dibao-actions-'));
  const file = join(root, 'case.sqlite');
  const db = openDatabase(file, { migrate: true });
  const writer = openDatabase(file);
  const app = buildServer({ db, authRequired: true, logger: false, backgroundJobs: false,
    recordForegroundActivity: false, cookieSecure: false, webDistDir: false, derivedUpgradeRunner: true });
  try {
    const setup = await app.inject({ method: 'POST', url: '/api/auth/setup',
      payload: { username: 'TestReader', password: 'isolated-only-123' } });
    const cookie = `dibao_session=${setup.cookies.find(c => c.name === 'dibao_session')!.value}`;
    new SqliteFeedRepository(db).upsert({ id: 'f', title: 'Feed', feedUrl: 'http://127.0.0.1:1/f' });
    new SqliteArticleRepository(db).upsert({ id: 'a', feedId: 'f', title: 'Test',
      url: 'http://127.0.0.1:1/a', contentHash: 'h', dedupeKey: 'a' });
    const send = (type: string, value = true) => app.inject({ method: 'POST',
      url: '/api/articles/a/actions', headers: { cookie }, payload: { type, value } }).then(r => r);
    const events = () => writer.prepare('select event_type, id from behavior_events order by rowid').all();
    writer.exec('BEGIN IMMEDIATE');
    const unlock = setTimeout(() => writer.exec('ROLLBACK'), 125);
    const opening = send('open');
    await new Promise(resolve => setTimeout(resolve, 10));
    const saving = send('favorite');
    const detail = await app.inject({ url: '/api/articles/a', headers: { cookie } });
    const duringLock = writer.inTransaction;
    const responses = await Promise.all([opening, saving]);
    clearTimeout(unlock);
    const results = responses.map(r => r.json());
    expect(responses.map(r => r.statusCode), JSON.stringify(results.map(r => r.error?.code))).toEqual([200, 200]);
    expect([detail.statusCode, duringLock]).toEqual([200, true]);
    expect(results[0].data.state.favorited).toBe(false);
    expect(results[1].data.state.favorited).toBe(true);
    expect(events()).toEqual(['open', 'favorite'].map((event_type, i) => ({ event_type, id: results[i].data.eventId })));
    await new Promise(resolve => setTimeout(resolve, 30));
    writer.exec('BEGIN IMMEDIATE');
    const rejected = await send('favorite', false);
    writer.exec('ROLLBACK');
    expect([rejected.statusCode, rejected.json().error.code]).toEqual([503, 'DATABASE_BUSY']);
    await new Promise(resolve => setTimeout(resolve, 40));
    expect(events()).toHaveLength(2);
    expect(writer.prepare('select favorited_at from article_states where article_id=?').pluck().get('a')).toBeTruthy();
    expect(db.pragma('busy_timeout', { simple: true })).toBe(5000);
  } finally {
    if (writer.inTransaction) writer.exec('ROLLBACK');
    writer.close(); await app.close(); db.close();
    const dir = realpathSync(root);
    if (dirname(dir) !== realpathSync(tmpdir()) || !/^dibao-actions-[a-zA-Z0-9]{6}$/.test(basename(dir))) throw new Error('Unexpected test path');
    rmSync(dir, { recursive: true });
  }
});

it.each([0.25, 0.5])('saves a lone %s checkpoint after WAL contention and lost acknowledgement', async progress => {
  const root = mkdtempSync(join(tmpdir(), 'dibao-checkpoint-'));
  const file = join(root, 'case.sqlite');
  const db = openDatabase(file, { migrate: true });
  const writer = openDatabase(file);
  const instant = Date.now();
  const app = buildServer({ db, now: () => instant, authRequired: true, logger: false, backgroundJobs: false,
    recordForegroundActivity: false, cookieSecure: false, webDistDir: false, derivedUpgradeRunner: true });
  try {
    const setup = await app.inject({ method: 'POST', url: '/api/auth/setup',
      payload: { username: 'TestReader', password: 'isolated-only-123' } });
    const cookie = `dibao_session=${setup.cookies.find(c => c.name === 'dibao_session')!.value}`;
    new SqliteFeedRepository(db).upsert({ id: 'f', title: 'Feed', feedUrl: 'http://127.0.0.1:1/f' });
    new SqliteArticleRepository(db).upsert({ id: 'a', feedId: 'f', title: 'Test',
      url: 'http://127.0.0.1:1/a', contentHash: 'h', dedupeKey: 'a' });
    const send = (clientActionId: string, value = progress) => app.inject({ method: 'POST',
      url: '/api/articles/a/actions', headers: { cookie }, payload: { type: 'read_progress', progress: value, clientActionId } });
    writer.exec('BEGIN IMMEDIATE');
    const unlock = setTimeout(() => writer.exec('ROLLBACK'), 125);
    const first = await send('checkpoint-first');
    clearTimeout(unlock);
    expect(first.statusCode, first.body).toBe(200);
    expect((await send('checkpoint-first')).json().data.deduplicated).toBe(true);
    const reopened = openDatabase(file);
    try {
      expect(reopened.prepare('select reading_progress from article_states where article_id=?').pluck().get('a')).toBe(progress);
      expect(reopened.prepare('select id from behavior_events').pluck().all()).toEqual(['checkpoint-first']);
    } finally { reopened.close(); }
    await send('checkpoint-later', 0.75);
    expect((await send('checkpoint-first')).json().data.state.readingProgress).toBe(0.75);
    await new Promise(resolve => setTimeout(resolve, 25));
    writer.exec('BEGIN IMMEDIATE');
    const failed = await send('checkpoint-locked', 0.9);
    writer.exec('ROLLBACK');
    expect(failed.statusCode).toBe(503);
    await new Promise(resolve => setTimeout(resolve, 40));
    expect(db.prepare('select count(*) from behavior_events').pluck().get()).toBe(2);
    // An event ID earlier than a committed watermark is still a new event.
    const watermark = instant;
    db.prepare(`insert or replace into behavior_projection_cursors
      (projector_id, last_created_at, last_event_id, updated_at) values ('profile', ?, 'zz-event', ?)`)
      .run(watermark, watermark);
    writer.exec('BEGIN IMMEDIATE');
    const a = send('aa-progress', 0.8).then(response => response);
    await new Promise(resolve => setTimeout(resolve, 12));
    const reset = app.inject({ method: 'POST', url: '/api/articles/a/actions', headers: { cookie },
      payload: { type: 'mark_unread', clientActionId: 'aa-manual' } });
    setTimeout(() => writer.exec('ROLLBACK'), 40);
    const responses = await Promise.all([a, reset]);
    expect(responses.map(response => response.statusCode)).toEqual([200, 200]);
    expect((await send('aa-progress', 0.8)).json().data.state.readingProgress).toBe(0);
    expect(db.prepare(`select id from behavior_events where (created_at, id) > (?, 'zz-event')
      order by created_at, id`).pluck().all(watermark)).toEqual(['aa-progress', 'aa-manual']);
    expect(db.pragma('busy_timeout', { simple: true })).toBe(5000);
  } finally {
    if (writer.inTransaction) writer.exec('ROLLBACK');
    writer.close(); await app.close(); db.close();
    const dir = realpathSync(root);
    if (dirname(dir) !== realpathSync(tmpdir()) || !/^dibao-checkpoint-[a-zA-Z0-9]{6}$/.test(basename(dir))) throw new Error('Unexpected test path');
    rmSync(dir, { recursive: true });
  }
});
