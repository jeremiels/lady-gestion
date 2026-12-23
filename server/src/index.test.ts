import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import worker from "./index.ts";

type Env = Parameters<typeof worker.fetch>[1];

/** Every statement the Worker prepared. */
let statements: string[];

const env = (PUSH_ENABLED: string): Env => {
  const statement = {
    bind: () => statement,
    run: async () => ({ success: true }),
    all: async () => ({ results: [] }),
  };
  return {
    DB: {
      prepare: (sql: string) => {
        statements.push(sql);
        return statement;
      },
    },
    VAPID_PRIVATE_KEY: "{}",
    ALLOWED_ORIGINS: "",
    PUSH_ENABLED,
  } as unknown as Env;
};

const putReminders = (on: string) =>
  worker.fetch(
    new Request("https://worker.example/reminders", {
      method: "PUT",
      body: JSON.stringify({
        subscription: {
          endpoint: "https://web.push.apple.com/QGuQyavXutnMH",
          keys: { p256dh: "BCVxsr7N", auth: "BTBZMqHH" },
        },
        reminders: [],
      }),
    }) as Parameters<typeof worker.fetch>[0],
    env(on),
    {} as ExecutionContext,
  );

const runCron = (on: string) =>
  worker.scheduled({} as ScheduledController, env(on), {} as ExecutionContext);

beforeEach(() => {
  statements = [];
});

test("switched off, takes no reminder and stores nothing", async () => {
  assert.equal((await putReminders("false")).status, 404);
  assert.deepEqual(statements, []);
});

test("switched off, the cron still cleans up the Drive sign-ins", async () => {
  await runCron("false");
  assert.equal(statements.length, 2);
  assert.match(statements[0]!, /DELETE FROM drive_claims/);
  assert.match(statements[1]!, /DELETE FROM drive_sessions/);
});

test("switched off, the Drive routes still answer", async () => {
  const response = await worker.fetch(
    new Request("https://worker.example/auth/claim", {
      method: "POST",
      body: "{}",
    }) as Parameters<typeof worker.fetch>[0],
    env("false"),
    {} as ExecutionContext,
  );
  assert.equal(response.status, 400);
});

test("switched on, takes reminders and sends what is due", async () => {
  assert.equal((await putReminders("true")).status, 204);
  await runCron("true");
  assert.ok(statements.some((sql) => sql.includes("INTO subscriptions")));
  assert.ok(statements.some((sql) => sql.includes("FROM subscriptions")));
});
