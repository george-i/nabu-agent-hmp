import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHmp, filesystem } from 'nabu-agent-hmp';

const workflow = { id: 'process', title: 'Process', steps: ['first', 'last'], version: 'v1', body: 'Procedure' };
const task = { kind: 'assignment', workflowIds: [workflow.id] };
const request = { operation: { workflowId: workflow.id, input: 1 } };

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'operations-'));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const events = [];
  const handler = {
    execute: ({ step, input, previous }) => {
      events.push(`execute:${step}`);
      return (previous ?? input) + 1;
    },
    verify: ({ step, result }) => {
      events.push(`verify:${step}`);
      return result > 1;
    }
  };
  const binding = {
    version: 'v1', steps: { last: handler, first: handler },
    authorize: ({ step }) => { events.push(`authorize:${step}`); return true; }
  };
  const make = overrides => createHmp({
    workflows: [workflow], storage: filesystem(dir), operations: { process: binding },
    agent: ({ execution }) => execution ? { reply: 'verified' } : request,
    ...overrides
  });
  return { make, dir, events, binding };
}

test('prompt routing provides rules and history; only the host controls execution order', async t => {
  const { make, events } = await fixture(t);
  const hmp = make({
    instructions: 'Host instructions', productRules: 'Host constraints',
    route: (prompt, catalog, policy) => {
      assert.equal(prompt, 'request');
      assert.match(policy.manual, /Host instructions/);
      assert.equal(policy.productRules, 'Host constraints');
      return { kind: 'assignment', workflowIds: [catalog[0].id] };
    },
    agent({ context, execution }) {
      assert.equal(context.penalties[0].id, 'prior');
      assert.deepEqual(context.capabilities, { operations: ['process'], writes: [] });
      context.rewards[0].steps.reverse();
      if (!execution) return request;
      assert.equal(execution.result, 3);
      execution.verifiedSteps.length = 0;
      return { reply: 'verified' };
    }
  });
  await hmp.save({ type: 'investigation', id: 'prior', title: 'Prior', body: 'Details', affected_workflows: ['process'] });
  const result = await hmp.run('request');
  assert.deepEqual(events, ['authorize:first', 'execute:first', 'verify:first', 'authorize:last', 'execute:last', 'verify:last']);
  assert.deepEqual(result.execution.verifiedSteps, ['first', 'last']);
  assert.deepEqual(result.saved, []);
  assert.equal((await hmp.history('investigation', 'prior')).length, 1);
});

test('default access cannot write or execute; task and model fields cannot expand access', async t => {
  const { make, dir, events } = await fixture(t);
  await assert.rejects(make().run('request'), /Unauthorized operation/);
  await assert.rejects(make().run('request', { kind: 'assignment' }), /Unauthorized operation/);
  await assert.rejects(make({ operations: {} }).run('request', task), /Unauthorized operation/);
  await assert.rejects(make().run('request', { ...task, kind: 'research' }), /Unauthorized operation/);
  const hmp = make({ agent({ context }) {
    context.capabilities.writes.push('workflow');
    return { reply: 'proposal', changes: [{ ...workflow, type: 'workflow', id: 'new_id' }] };
  } });
  await assert.rejects(hmp.run('request', { ...task, agentWrites: ['workflow'] }), /Unauthorized assignment write/);
  assert.deepEqual(events, []);
  assert.deepEqual(await readdir(dir), []);
});

test('invalid bindings fail at startup before a side effect is possible', async t => {
  const { make, binding } = await fixture(t);
  assert.throws(() => make({ workflows: [] }), /developer-defined/);
  assert.throws(() => make({ agentWrites: ['evidence'] }), /agentWrites/);
  binding.version = 'v2';
  assert.throws(() => make(), /version mismatch/);
  binding.version = 'v1';
  delete binding.steps.last;
  assert.throws(() => make(), /Missing execute or verify/);
});

test('denial and failed verification stop execution without running later steps', async t => {
  const { make, events, binding } = await fixture(t);
  const authorize = binding.authorize;
  binding.authorize = () => false;
  await assert.rejects(make().run('request', task), /Authorization denied/);
  assert.deepEqual(events, []);
  binding.authorize = authorize;
  binding.steps.first.verify = () => false;
  await assert.rejects(make().run('request', task), error => {
    assert.equal(error.execution.phase, 'verify');
    assert.deepEqual(error.execution.verifiedSteps, []);
    return true;
  });
  assert.deepEqual(events, ['authorize:first', 'execute:first']);
});

test('later steps receive the verified snapshot, not a shared mutable result', async t => {
  const { make, binding } = await fixture(t);
  const shared = { value: 1 };
  binding.steps.first = {
    execute: () => shared,
    verify({ result }) {
      assert.equal(result.value, 1);
      shared.value = 2;
      result.value = 3;
      return true;
    }
  };
  binding.steps.last = { execute: ({ previous }) => previous.value, verify: ({ result }) => result === 1 };
  const { execution } = await make().run('request', task);
  assert.equal(execution.result, 1);
});

test('non-Error rejection preserves the failed step and previously verified steps', async t => {
  const { make, binding } = await fixture(t);
  binding.steps.last = { execute: () => Promise.reject(null), verify: () => true };
  await assert.rejects(make().run('request', task), error => {
    assert.equal(error.execution.step, 'last');
    assert.equal(error.execution.phase, 'execute');
    assert.deepEqual(error.execution.verifiedSteps, ['first']);
    return true;
  });
});

test('a second operation cannot replay a verified workflow and the caller receives completion state', async t => {
  const { make, events } = await fixture(t);
  await assert.rejects(make({ agent: () => request }).run('request', task), error => {
    assert.match(error.cause.message, /one operation/);
    assert.deepEqual(error.execution.verifiedSteps, ['first', 'last']);
    return true;
  });
  assert.equal(events.length, 6);
});

test('knowledge writes are optional and constrained by both the developer and the task', async t => {
  const { make } = await fixture(t);
  const changes = [{ type: 'investigation', id: 'finding', title: 'Finding', body: 'Details', affected_workflows: ['process'] }];
  const agent = () => ({ reply: 'finding', changes });
  await assert.rejects(make({ agent, agentWrites: ['research'] }).run('request', task), /Unauthorized/);
  const hmp = make({ agent, agentWrites: ['investigation'] });
  await assert.rejects(hmp.run('request', { ...task, kind: 'research' }), /Unauthorized/);
  assert.equal((await hmp.run('request', task)).saved[0].id, 'finding');
});
