// The email assistant on the core's runs: a workspace per sender, the thread as a conversation, the reply from the
// finished run, a failed run marks the email for a retry. The core's run service with a fake harness and mailer.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'famulus-email-runs-'));
process.env.DATA_DIR = dataDir;
process.env.SKILLS_DIR = path.join(dataDir, 'no-skills');

const { DatabaseModule, RunService, parseRunsConfig } = require('@duckpage/famulus');
const { EmailStore, EmailStatus } = require('../dist/store');
const { EmailAssistantModule } = require('../dist/email-assistant');
const { threadKeys } = require('../dist/email-runs');

// The agent: writes RISPOSTA.md in the email's folder named in the prompt, or fails when told to.
const prompts = [];
const harness = {
  id: 'fake',
  async initialize() {},
  async openSession(opts) {
    return {
      id: 's', resumeRef: path.join(opts.cwd, 's.jsonl'),
      async prompt(text) {
        prompts.push(text);
        if (text.includes('please-fail')) throw new Error('model down');
        const slug = text.match(/`(email-[^/`]+)\/email\.md`/)[1];
        fs.writeFileSync(path.join(opts.cwd, slug, 'RISPOSTA.md'), `Reply for ${slug}`);
        return 'done';
      },
      subscribe: () => () => {},
      abort: async () => {},
      dispose: async () => {},
    };
  },
  async testConnection() { return [true, 'ok']; },
  async listModels() { return []; },
};

const sent = [];
const mailer = { available: true, async sendReply(email, text, attachments) { sent.push({ email, text, attachments }); } };

const email = (uid, extra = {}) => ({
  uid, messageId: `<m${uid}@client.it>`, fromAddr: 'Mario Rossi <mario@client.it>', toAddr: 'agent@example.com',
  subject: `Order ${uid}`, body: 'Please quote.', date: '2026-12-18T10:00:00Z', attachments: [], inReplyTo: null, references: [], ...extra,
});

let database;
let runs;
let store;
let assistant;
const events = new EventEmitter();
const inputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'famulus-email-input-'));

test.before(async () => {
  database = new DatabaseModule();
  database.moduleMigrations.set('@duckpage/famulus-email', path.resolve(__dirname, '..', 'drizzle'));
  await database.setup({});
  store = new EmailStore(database.db);
  await store.init();
  runs = new RunService({
    db: () => database.db, dbReady: async () => {}, allReady: async () => {}, harness: async () => harness,
    events, config: parseRunsConfig({}, path.join(dataDir, 'workspaces')),
    systemPrompt: () => 'You help.',
  });
  assistant = new EmailAssistantModule();
  await assistant.setup({ ai: {} }, { runs, modules: new Map([['imap', { store }], ['mailer', mailer]]) });
});

test.after(() => database.teardown());

async function receive(e) {
  await store.insertEmail(e);
  const ctx = { email: e, inputDir, senderUserId: null, modules: new Map(), db: null, store, handled: false };
  await assistant.onEmail(ctx);
  assert.equal(ctx.handled, true);
  const id = Number(ctx.note.match(/^run (\d+)/)[1]);
  const run = await runs.wait(id);
  await new Promise((resolve) => setTimeout(resolve, 30)); // onFinished runs after wait() resolves
  return run;
}

test('the thread keys: In-Reply-To first, then References from the last', () => {
  assert.deepEqual(threadKeys({ inReplyTo: '<b>', references: ['<a>', '<b>'] }), ['<b>', '<a>']);
  assert.deepEqual(threadKeys({}), []);
});

test('an email runs in the sender\'s workspace and its reply goes back in the thread', async () => {
  const run = await receive(email(1));
  assert.equal(run.status, 'done');
  assert.equal(run.workspace.key, 'email:mario@client.it');
  assert.equal(run.workspace.name, 'Mario Rossi');
  assert.equal(run.title, 'Email from Mario Rossi: Order 1');
  assert.ok(fs.existsSync(path.join(run.workspace.path, run.files, 'email.md')));
  assert.ok(fs.existsSync(path.join(run.workspace.path, 'AGENTS.md')));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].text, `Reply for ${run.files}`);
  assert.equal(sent[0].email.messageId, '<m1@client.it>');
  assert.equal(sent[0].email.fromAddr, 'Mario Rossi <mario@client.it>');
  assert.equal(await store.getStatus(1), EmailStatus.COMPLETED);
  // The sender asked, on the owner's behalf; the reply file is the answer and the history line, not "done".
  assert.deepEqual([run.requester, run.principal], ['email:mario@client.it', 'owner']);
  assert.equal(run.answer, `Reply for ${run.files}`);
  assert.match(fs.readFileSync(path.join(run.workspace.path, 'history.md'), 'utf8'), /Order 1 → Reply for email-/);
});

test('a reply to the thread is the same conversation and knows the earlier email', async () => {
  const first = await runs.get(1);
  const run = await receive(email(2, { inReplyTo: '<reply-1@example.com>', references: ['<m1@client.it>', '<reply-1@example.com>'], subject: 'Re: Order 1' }));
  assert.equal(run.conversationId, first.conversationId);
  const prompt = prompts[prompts.length - 1];
  assert.match(prompt, /^## This conversation so far/);
  assert.match(prompt, /Email from Mario Rossi: Order 1/);
  assert.deepEqual(sent[1].email.references, ['<m1@client.it>', '<reply-1@example.com>']);

  const other = await receive(email(3, { subject: 'New topic' }));
  assert.notEqual(other.conversationId, first.conversationId, 'a new email is a new conversation');
});

test('a failed run leaves the email failed, to be retried', async () => {
  const before = sent.length;
  const run = await receive(email(4, { subject: 'please-fail' }));
  assert.equal(run.status, 'error');
  assert.equal(sent.length, before, 'no reply');
  assert.equal(await store.getStatus(4), EmailStatus.FAILED);
});

test('with mail.approve_replies a reply waits for the owner: rejected is not sent, approved is', async () => {
  const approving = new EmailAssistantModule();
  await approving.setup({ ai: { language: 'italiano' }, extra: { mail: { host: 'imap.example.com', approve_replies: true } } },
    { runs, owner: runs.owner, modules: new Map([['imap', { store }], ['mailer', mailer]]) });
  const before = sent.length;
  const asked = () => new Promise((resolve) => events.once('run.request', ({ request }) => resolve(request)));

  let request = asked();
  await store.insertEmail(email(5));
  const ctx = { email: email(5), inputDir, senderUserId: null, modules: new Map(), db: null, store, handled: false };
  await approving.onEmail(ctx);
  const first = await request;
  assert.equal(first.kind, 'approval');
  assert.match(first.questions[0].question, /^Inviare la risposta a Mario Rossi <mario@client\.it>: Order 5$/);
  assert.match(first.questions[0].detail, /^Reply for email-/);
  await runs.owner.answer(first.id, [{ id: 'decision', values: ['reject'], text: 'too vague' }]);
  for (let i = 0; i < 100 && (await store.getStatus(5)) !== EmailStatus.SKIPPED; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(await store.getStatus(5), EmailStatus.SKIPPED);
  assert.equal(sent.length, before, 'a rejected reply is not sent');

  request = asked();
  await store.insertEmail(email(6));
  await approving.onEmail({ ...ctx, email: email(6), handled: false });
  await runs.owner.answer((await request).id, [{ id: 'decision', values: ['approve'] }]);
  for (let i = 0; i < 100 && sent.length === before; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(sent.length, before + 1);
  assert.equal(sent[sent.length - 1].email.uid, 6);
});
