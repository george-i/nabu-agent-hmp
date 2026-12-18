import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHmp, filesystem, loadNabuProject } from 'nabu-agent-hmp';

const navigation = { id: 'navigate', title: 'Navigate', steps: ['move'], body: '# Drive' };
const draft = { ...navigation, type: 'workflow', id: 'escape', title: 'Escape' };
const incident = { type: 'investigation', id: 'INV-001', title: 'Stuck', body: 'No motion',
  affected_workflows: ['navigate'] };
const question = { ...incident, type: 'unknown', id: 'UM-001', owner: 'Operator',
  resolution_condition: 'Observe stopping at two ticks' };
const study = { ...incident, type: 'research', id: 'RES-001' };
const run = { ...incident, id: 'RUN-001', status: 'passed', data: { ticks: 2 } };
const workflowIds = ['navigate'];

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'nabu-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const storage = filesystem(dir);
  const agentWrites = ['workflow', 'investigation', 'research', 'unknown'];
  const make = options => createHmp({ storage, workflows: [navigation], agentWrites, ...options });
  return { dir, storage, make, hmp: make() };
}

test('no configuration required; scope and record names are constrained', async t => {
  assert.equal(typeof createHmp().run, 'function');
  const { hmp, make } = await setup(t);
  assert.throws(() => make({ project: '../other' }), /Invalid project/);
  await assert.rejects(hmp.read('workflow', '../outside'), /Invalid record ID/);
  await assert.rejects(hmp.list('../secret'), /Invalid record type/);
  await assert.rejects(hmp.save({ ...incident, affected_workflows: ['missing'] }), /Unknown workflow/);
  await assert.rejects(hmp.save({ ...draft, steps: [] }), /steps/);
  await assert.rejects(hmp.save({ ...question, owner: '' }), /owner/);
  assert.deepEqual(await hmp.list('investigation'), []);
});

test('immutable local documents survive restart, project separation and restore', async t => {
  const { make, dir, hmp } = await setup(t);
  const first = await hmp.save(draft);
  await hmp.save({ ...draft, body: 'Later\n---\nMore' }, 1);
  assert.match(await readFile(join(dir, 'default/workflows/escape.r1.md'), 'utf8'), /^---\n/);
  assert.deepEqual(await make().read('workflow', 'escape', 1), first);
  assert.equal(await make({ project: 'other' }).read('workflow', 'escape'), null);
  assert.equal((await hmp.restore('workflow', 'escape', 1, 2)).revision, 3);
  assert.deepEqual((await make().history('workflow', 'escape')).map(row => row.body),
    [draft.body, 'Later\n---\nMore', draft.body]);
  assert.equal((await hmp.check()).workflow, 2);
});

test('simultaneous writers cannot overwrite the same revision', async t => {
  const { make, hmp } = await setup(t);
  await hmp.save(draft);
  const results = await Promise.allSettled([make().save(draft, 1), make().save(draft, 1)]);
  assert.equal(results.filter(row => row.status === 'fulfilled').length, 1);
  assert.equal(results.find(row => row.status === 'rejected').reason.code, 'CONFLICT');
  assert.equal((await hmp.history('workflow', draft.id)).length, 2);
});

test('committed files remain visible after index interruption and can rebuild', async t => {
  const { make, hmp, storage } = await setup(t);
  const interrupted = make({ storage: { ...storage, replace: async () => { throw Error('offline'); } } });
  await assert.rejects(interrupted.save(incident), { code: 'COMMITTED' });
  assert.equal((await hmp.list('investigation'))[0].id, incident.id);
  await assert.rejects(hmp.check(), /Stale/);
  await hmp.sync('investigation');
  await storage.replace('default/investigations/_investigations_index.yaml', 'bad: [');
  assert.equal((await hmp.context({ workflowIds })).penalties.length, 1);
  await hmp.sync('investigation');
  assert.equal((await hmp.check()).investigation, 1);
});

test('only host review promotes a workflow; a revised draft loses approval', async t => {
  const { make } = await setup(t);
  const hmp = make({ agent: () => ({ reply: 'found', changes: [{ ...draft, status: 'approved', approved_by: 'me' }] }) });
  await assert.rejects(hmp.save({ ...draft, id: 'navigate' }), /read-only/);
  const result = await hmp.run('trace', { kind: 'discover' });
  assert.equal(result.saved[0].status, 'discovered');
  assert.equal(result.saved[0].approved_by, undefined);
  const scope = { workflowIds: ['escape', 'navigate'] };
  assert.equal((await hmp.context(scope)).observations.length, 1);
  await hmp.approve('escape', 1, 'operator');
  assert.equal((await hmp.context(scope)).rewards.length, 2);
  const restored = await hmp.restore('workflow', 'escape', 2, 2);
  assert.equal(restored.approved_by, undefined);
  assert.equal((await hmp.context(scope)).rewards.length, 1);
  await assert.rejects(make({ workflows: [draft] }).list('workflow'), /collision/);
});

test('scope is fixed before agent invocation; unauthorized batches never start', async t => {
  const { make, hmp } = await setup(t);
  const agent = ({ context }) => {
    context.task.kind = 'assignment';
    context.task.material = true;
    return { reply: 'edit', changes: [incident, question] };
  };
  await assert.rejects(make({ agent }).run('review'), /Unauthorized review/);
  await assert.rejects(make({ agent }).run('trace', { kind: 'investigation', workflowIds }), /Unauthorized/);
  await assert.rejects(make({ agent }).run('trace', { kind: 'assignment' }), /outside task/);
  assert.deepEqual(await hmp.list('investigation'), []);
  await assert.rejects(hmp.context({ kind: 'research', material: true }), /Only an assignment/);
});

test('research touches no unknowns and only named studies are retrieved', async t => {
  const { make, storage } = await setup(t);
  const traced = {};
  for (const [name, fn] of Object.entries(storage)) {
    traced[name] = (key, ...args) => {
      assert.doesNotMatch(key, /unknowns/);
      return fn(key, ...args);
    };
  }
  const hmp = make({ storage: traced, route: (_prompt, workflows) => ({ kind: 'research',
    workflowIds: workflows.map(row => row.id) }), agent: () => ({ reply: 'study', changes: [study] }) });
  const { saved } = await hmp.run('compare');
  assert.equal(saved[0].reviewed_versions.navigate, '1');
  assert.deepEqual((await hmp.context({ workflowIds })).research, []);
  assert.deepEqual((await hmp.context({ researchIds: [study.id] })).research, saved);
});

test('fixed failures remain penalties; resolved unknowns leave material context', async t => {
  const { hmp, dir } = await setup(t);
  await hmp.save(incident);
  await hmp.save(question);
  await hmp.save(draft);
  const scope = { kind: 'assignment', material: true, workflowIds };
  assert.equal((await hmp.context(scope)).unknowns.length, 1);
  assert.deepEqual((await hmp.context({ workflowIds })).unknowns, []);
  assert.deepEqual((await hmp.context({ workflowIds: ['escape'] })).penalties, []);
  const decision = { evidenceId: run.id, reviewer: 'operator', reason: 'Observed at two ticks' };
  for (const input of [{ ...run, id: 'RUN-002', status: 'failed' },
    { ...run, id: 'RUN-003', affected_workflows: ['escape'] }]) {
    await hmp.recordEvidence(input);
    await assert.rejects(hmp.close('unknown', question.id, 1, { ...decision, evidenceId: input.id }), /Passing/);
  }
  const proof = await hmp.recordEvidence(run);
  assert.deepEqual(JSON.parse(await readFile(join(dir, 'default/evidence/RUN-001.r1.json'), 'utf8')), proof);
  await assert.rejects(hmp.recordEvidence(run), { code: 'CONFLICT' });
  await hmp.close('unknown', question.id, 1, decision);
  await hmp.close('investigation', incident.id, 1, decision);
  const knowledge = await hmp.context(scope);
  assert.deepEqual(knowledge.unknowns, []);
  assert.equal(knowledge.penalties[0].status, 'fixed');
  assert.equal(knowledge.penalties[0].verified_at, proof.verified_at);
  await hmp.check();
});

test('research records the workflow version actually supplied, not a later revision', async t => {
  const { make, hmp } = await setup(t);
  const original = await hmp.save(draft);
  const next = make({ agent: async () => {
    await hmp.save({ ...draft, body: 'New procedure' }, 1);
    return { reply: 'study', changes: [{ ...study, affected_workflows: ['escape'] }] };
  } });
  const { saved } = await next.run('compare', { kind: 'research', workflowIds: ['escape'] });
  assert.equal(saved[0].reviewed_versions.escape, original.version);
  const restored = await next.restore('research', study.id, 1, 1);
  assert.equal(restored.reviewed_versions.escape, original.version);
});

test('model edits require a scoped revision and cannot reopen closed or approved records', async t => {
  const { make, hmp } = await setup(t);
  await hmp.save(incident);
  const worker = make({ agent: () => ({ reply: 'updated', changes: [incident] }) });
  const options = { kind: 'investigation', workflowIds };
  await assert.rejects(worker.run('update', options), { code: 'CONFLICT' });
  options.edits = [{ type: 'investigation', id: incident.id, revision: 1 }];
  assert.equal((await worker.run('update', options)).saved[0].revision, 2);
  await hmp.recordEvidence(run);
  await hmp.close('investigation', incident.id, 2, { evidenceId: run.id, reviewer: 'operator', reason: 'stops' });
  options.edits[0].revision = 3;
  await assert.rejects(worker.run('update', options), /protected/);
  await hmp.save(draft);
  await hmp.approve('escape', 1, 'operator');
  const change = make({ agent: () => ({ reply: 'updated', changes: [draft] }) });
  await assert.rejects(change.run('update', { kind: 'assignment', workflowIds: ['escape'],
    edits: [{ type: 'workflow', id: draft.id, revision: 2 }] }), /protected/);
});

test('load reviewed workflow registry and reject stale versions', async t => {
  const { dir } = await setup(t);
  const write = (file, body) => writeFile(join(dir, file), body);
  await write('map.yaml', 'product_rules: rules.md\nknowledge: {workflows: {index: index.yaml}}');
  await write('rules.md', 'Stop on slip.');
  await write('index.yaml', 'workflows:\n  navigate: {file: nav.md, title: Drive, version: v1, steps: [move]}');
  const document = version => `---\nworkflow_name: navigate\nversion: ${version}\n---\n# Drive`;
  await write('nav.md', document('v1'));
  const hmp = createHmp(await loadNabuProject(dir, 'map.yaml'));
  assert.equal((await hmp.context({ workflowIds })).productRules, 'Stop on slip.');
  await write('nav.md', document('v2'));
  await assert.rejects(loadNabuProject(dir, 'map.yaml'), /mismatch/);
});
