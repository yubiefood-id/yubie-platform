import assert from "node:assert/strict";
import test, {before,after} from "node:test";
import { ChatwootSupportProvider, FakeChatwootClient } from "@yubie/integrations";
import { closeDatabase, createDatabase, PostgresAssistantOutboxRepository } from "@yubie/persistence";
import { deliverSupportOutbox } from "../dist/reply-delivery-handler.js";

const databaseUrl = process.env.DATABASE_URL;
let prior;
before(async()=>{
 if(!databaseUrl)return;
 const database=createDatabase(databaseUrl);
 try {const {PostgresRuntimeConfigRepository}=await import('@yubie/persistence');const config=new PostgresRuntimeConfigRepository(database);prior=await config.getSnapshot();await config.set('mode','auto','test',new Date().toISOString());await config.set('assistant_enabled',true,'test',new Date().toISOString());} finally {await closeDatabase(database);}
});
after(async()=>{if(!prior)return;const database=createDatabase(databaseUrl);try{const {PostgresRuntimeConfigRepository}=await import('@yubie/persistence');const config=new PostgresRuntimeConfigRepository(database);await config.set('mode',prior.mode,'test',new Date().toISOString());await config.set('assistant_enabled',prior.assistantEnabled,'test',new Date().toISOString());}finally{await closeDatabase(database);}});


test("drops reply when human has taken over in Chatwoot", { skip: !databaseUrl }, async (t) => {
  const database = createDatabase(databaseUrl);
  t.after(()=>closeDatabase(database));
  const chatwoot = new FakeChatwootClient();
  const support = new ChatwootSupportProvider(chatwoot);
  const outbox = new PostgresAssistantOutboxRepository(database);
  const conversationRef = `race-conv-${Date.now()}`;
  chatwoot.statuses.set(conversationRef, "open");

  const now = new Date().toISOString();
  const inserted = await outbox.enqueue({
    provider: "chatwoot",
    providerThreadId: conversationRef,
    conversationRef,
    actionType: "reply",
    payloadFingerprint: `fp-race-${Date.now()}`,
    payloadJson: JSON.stringify({ content: "should not send" }),
    createdAt: now,
  });
  assert.equal(inserted.ok, true);

  await deliverSupportOutbox(database, support, inserted.value.id);
  assert.equal(chatwoot.messages.length, 0);
  await closeDatabase(database);
});

test("delivers reply when conversation is not human active", { skip: !databaseUrl }, async (t) => {
  const database = createDatabase(databaseUrl);
  t.after(()=>closeDatabase(database));
  const chatwoot = new FakeChatwootClient();
  const support = new ChatwootSupportProvider(chatwoot);
  const outbox = new PostgresAssistantOutboxRepository(database);
  const conversationRef = `ok-conv-${Date.now()}`;

  const now = new Date().toISOString();
  const inserted = await outbox.enqueue({
    provider: "chatwoot",
    providerThreadId: conversationRef,
    conversationRef,
    actionType: "reply",
    payloadFingerprint: `fp-ok-${Date.now()}`,
    payloadJson: JSON.stringify({ content: "Halo dari Yubie" }),
    createdAt: now,
  });

  await deliverSupportOutbox(database, support, inserted.value.id);
  assert.equal(chatwoot.messages.length, 1);
  assert.equal(chatwoot.messages[0].content, "Halo dari Yubie");
  await closeDatabase(database);
});

test("marks outbox failed when local session is HUMAN_ACTIVE", { skip: !databaseUrl }, async (t) => {
  const { PostgresConversationSessionRepository } = await import("@yubie/persistence");
  const database = createDatabase(databaseUrl);
  t.after(()=>closeDatabase(database));
  const chatwoot = new FakeChatwootClient();
  const support = new ChatwootSupportProvider(chatwoot);
  const outbox = new PostgresAssistantOutboxRepository(database);
  const sessions = new PostgresConversationSessionRepository(database);
  const conversationRef = `human-session-${Date.now()}`;
  const now = new Date().toISOString();

  await sessions.upsert({
    provider: "chatwoot",
    providerThreadId: conversationRef,
    providerCustomerId: "c1",
    providerInboxOrChannelId: "i1",
    // inbox_id is NOT NULL without a database default — the port requires it.
    inboxId: "i1",
    state: "HUMAN_ACTIVE",
    lastActivityAt: now,
    createdAt: now,
    updatedAt: now,
  });

  const inserted = await outbox.enqueue({
    provider: "chatwoot",
    providerThreadId: conversationRef,
    conversationRef,
    actionType: "reply",
    payloadFingerprint: `fp-human-${Date.now()}`,
    payloadJson: JSON.stringify({ content: "blocked bot reply" }),
    createdAt: now,
  });

  await deliverSupportOutbox(database, support, inserted.value.id);
  assert.equal(chatwoot.messages.length, 0);
  await closeDatabase(database);
});


/** Synthetic provider state only; CI uses its disposable PostgreSQL database.
 * Reuse this file's runtime-config setup/restore and serialize cases.
 */
const DAY_MS = 24 * 60 * 60 * 1000;
const windowCases = [
  { name: "one millisecond inside the window", age: DAY_MS - 1, sends: true },
  { name: "exactly at the 24-hour boundary", age: DAY_MS },
  { name: "outside the window", age: DAY_MS + 1 },
  { name: "provider explicitly closed the window", age: 1000, serviceWindowOpen: false },
  { name: "missing customer timestamp" },
  { name: "invalid customer timestamp", timestamp: "invalid" },
  { name: "customer timestamp too far in the future", age: -60_001 },
  { name: "valid payload fallback timestamp", fallbackAge: 1000, sends: true },
  { name: "expired payload fallback timestamp", fallbackAge: DAY_MS },
  { name: "stale provider timestamp takes precedence over payload", age: DAY_MS, fallbackAge: 1000 },
  { name: "human takeover overrides an open window", age: 1000, humanActive: true, reason: "human_takeover" },
];

for (const scenario of windowCases) {
  test(`Zammad reply: ${scenario.name}`, { skip: !databaseUrl }, async (t) => {
    const database = createDatabase(databaseUrl);
    t.after(() => closeDatabase(database));
    const outbox = new PostgresAssistantOutboxRepository(database);
    const nowMs = Date.now();
    // Freeze only Date.now for exact-boundary assertions; SQL lease timing stays real.
    t.mock.method(Date, "now", () => nowMs);
    const now = new Date(nowMs).toISOString();
    const conversationRef = `window-${globalThis.crypto.randomUUID()}`;
    const human = {
      humanActive: scenario.humanActive ?? false,
      ...(scenario.age !== undefined ? { lastCustomerAt: new Date(nowMs - scenario.age).toISOString() } : {}),
      ...(scenario.timestamp !== undefined ? { lastCustomerAt: scenario.timestamp } : {}),
      ...(scenario.serviceWindowOpen !== undefined ? { serviceWindowOpen: scenario.serviceWindowOpen } : {}),
    };
    let sends = 0;
    const support = {
      provider: "zammad",
      getCurrentHumanState: async () => human,
      sendReply: async (command) => {
        sends++;
        if (!await command.authorizeDispatch()) return { ok: false, code: "FORBIDDEN" };
        return { ok: true, code: "SUCCESS", providerMessageId: `synthetic-${conversationRef}` };
      },
    };
    const inserted = await outbox.enqueue({
      provider: "zammad",
      providerThreadId: conversationRef,
      conversationRef,
      actionType: "reply",
      payloadFingerprint: `fp-${conversationRef}`,
      payloadJson: JSON.stringify({
        content: "Synthetic reply",
        ...(scenario.fallbackAge !== undefined ? { customerReceivedAt: new Date(nowMs - scenario.fallbackAge).toISOString() } : {}),
      }),
      createdAt: now,
    });
    assert.equal(inserted.ok, true);
    assert.equal(inserted.value.status, "inserted");
    await deliverSupportOutbox(database, support, inserted.value.id);
    const row = await outbox.get(inserted.value.id);
    assert.equal(sends, scenario.sends ? 1 : 0);
    assert.equal(row.status, scenario.sends ? "accepted" : "cancelled");
    if (scenario.sends) {
      assert.equal(row.providerMessageId, `synthetic-${conversationRef}`);
    } else {
      assert.equal(row.lastError, scenario.reason ?? "service_window_closed");
    }
  });
}
