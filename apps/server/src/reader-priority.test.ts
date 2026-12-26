import { existsSync, mkdtempSync, realpathSync, rmdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { openDatabase } from '@dibao/db';
import { expect, it } from 'vitest';
import { ReaderPriority, publishWindow, readerMarker } from './reader-priority.js';

it('publishes only the final window after a reader interrupts a partial write', () => {
  const db = openDatabase(':memory:');
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'dibao-priority-')));
  const file = join(dir, 'waiting');
  const priority = new ReaderPriority(file);
  try {
    expect(readerMarker('../other')).toBeUndefined();
    priority.enter();
    priority.enter();
    priority.leave();
    expect(existsSync(file)).toBe(true);
    priority.leave();
    expect(existsSync(file)).toBe(false);
    db.exec('create table published (id integer primary key, generation integer)');
    const insert = db.prepare('insert into published values (?, ?)');
    const rows = () => db.prepare('select * from published order by id').all();
    let attempt = 0;
    publishWindow(db, file, check => {
      expect(rows()).toEqual([]);
      insert.run(1, ++attempt);
      if (attempt <= 2) {
        priority.enter();
        try { check(); } finally { priority.leave(); }
      }
      insert.run(2, attempt);
    });
    // A second independent action colliding with the retry must also win.
    expect(attempt).toBe(3);
    expect(rows()).toEqual([{ id: 1, generation: 3 }, { id: 2, generation: 3 }]);
    expect(() => publishWindow(db, file, () => {
      insert.run(3, ++attempt);
      insert.run(2, attempt);
    })).toThrow(/UNIQUE/);
    expect(attempt).toBe(4);
    expect(rows()).toHaveLength(2);
    priority.enter();
    try {
      db.transaction(() => publishWindow(db, file, check => { check(); insert.run(3, 4); }))();
      expect(rows()).toHaveLength(3);
    } finally { priority.leave(); }
  } finally {
    db.close();
    if (dirname(dir) !== realpathSync(tmpdir()) || !/^dibao-priority-\w{6}$/.test(basename(dir))) throw Error('Unexpected test directory');
    rmdirSync(dir);
  }
});
