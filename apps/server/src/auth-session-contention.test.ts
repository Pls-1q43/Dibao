import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { openDatabase } from "@dibao/db";
import { expect, it } from "vitest";
import { buildServer } from "./app.js";
import { DEFAULT_SESSION_TOUCH_THROTTLE_MS, SESSION_DURATION_MS } from "./auth-service.js";

it("keeps authenticated session and health requests responsive during a competing WAL write", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dibao-auth-contention-"));
  const databasePath = join(dir, "fixture.sqlite");
  const db = openDatabase(databasePath, { migrate: true });
  db.pragma("journal_mode = WAL");
  const writer = openDatabase(databasePath);
  const customBusyTimeout = 3500;
  db.pragma(`busy_timeout = ${customBusyTimeout}`);
  const initialNow = Date.now();
  let now = initialNow;
  const app = buildServer({ db, databasePath, now: () => now, authRequired: true,
    logger: false, cookieSecure: false, backgroundJobs: false, recordForegroundActivity: false,
    upgradeAutoStart: false, derivedUpgradeRunner: false, webDistDir: false });
  const payload = { username: "AuthFixture", password: "isolated-fixture-only" };
  const status = (cookie?: string) => app.inject({url:"/api/auth/session", headers: cookie ? {cookie} : {}});
  const lastSeen = () => (db.prepare("select last_seen_at from sessions").get() as { last_seen_at: number }).last_seen_at;
  try {
    const setup = await app.inject({ method: "POST", url: "/api/auth/setup", payload });
    expect(setup.statusCode).toBe(200);
    const cookie = setup.cookies.find(({ name }) => name === "dibao_session");
    expect(cookie).toBeDefined();
    const session = `${cookie!.name}=${cookie!.value}`;
    expect(lastSeen()).toBe(initialNow);
    now += DEFAULT_SESSION_TOUCH_THROTTLE_MS + 1;

    writer.exec("BEGIN IMMEDIATE");
    const start = performance.now();
    const [authenticated, health] = await Promise.all([status(session), app.inject("/api/system/health")]);
    const elapsedMs = performance.now() - start;
    expect(authenticated.json().data).toMatchObject({ setupCompleted: true, authenticated: true });
    expect(health.statusCode).toBe(200);
    expect(elapsedMs).toBeLessThan(1500);
    expect(lastSeen()).toBe(initialNow);
    expect(db.pragma("busy_timeout", { simple: true })).toBe(customBusyTimeout);
    writer.exec("ROLLBACK");

    // Skip-on-busy must not suppress later successful updates or change safety semantics.
    expect((await status(session)).json().data.authenticated).toBe(true);
    expect(lastSeen()).toBe(now);
    expect(db.pragma("busy_timeout", { simple: true })).toBe(customBusyTimeout);
    expect((await status()).json().data.authenticated).toBe(false);
    expect((await status("dibao_session=unknown-fixture-token")).json().data.authenticated).toBe(false);
    expect((await app.inject({ method: "POST", url: "/api/auth/logout", headers: { cookie: session } })).statusCode).toBe(200);
    expect((await status(session)).json().data.authenticated).toBe(false);

    const login = await app.inject({ method: "POST", url: "/api/auth/login", payload });
    expect(login.statusCode).toBe(200);
    const renewed = login.cookies.find(({ name }) => name === "dibao_session");
    expect(renewed).toBeDefined();
    const renewedSession = `${renewed!.name}=${renewed!.value}`;
    now += DEFAULT_SESSION_TOUCH_THROTTLE_MS + 1;
    db.exec(`create trigger synthetic_touch_error before update of last_seen_at on sessions
      begin select raise(abort, 'synthetic non-busy timestamp failure'); end;`);
    expect((await status(renewedSession)).statusCode).toBe(500);
    expect(db.pragma("busy_timeout", { simple: true })).toBe(customBusyTimeout);
    db.exec("drop trigger synthetic_touch_error");

    now += SESSION_DURATION_MS;
    expect((await status(renewedSession)).json().data.authenticated).toBe(false);
    expect(db.prepare("select count(*) as count from sessions").get()).toEqual({ count: 0 });
  } finally {
    if (writer.inTransaction) writer.exec("ROLLBACK");
    writer.close();
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}, 12_000);
