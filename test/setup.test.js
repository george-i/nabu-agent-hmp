import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse, stringify } from 'yaml';
import { createHmp, filesystem, loadAgentProject } from 'nabu-agent-hmp';

const source = fileURLToPath(new URL('../', import.meta.url));
const setup = join(source, 'lib/setup.js');
const files = [
  'investigations/_investigations_index.yaml', 'investigations/_investigations_rules.md',
  'product_rules.md', 'research/_research_rules.md', 'unknowns/_unknowns_matrix_rules.md',
  'workflows/_workflows_index.yaml', 'workflows/_workflows_rules.md'
];

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'nabu app '));
  t.after(() => rm(root, { recursive: true, force: true }));
  const folder = join(root, 'nabu-agent-hmp');
  const init = () => execFileSync(process.execPath, [setup, 'init'], { cwd: root });
  const read = file => readFile(join(folder, file), 'utf8');
  const write = (file, text) => writeFile(join(folder, file), text);
  return { root, folder, init, read, write };
}

test('dependency postinstall creates only the seven project files, not runtime data', async t => {
  const { root, folder, read } = await fixture(t);
  const dependency = join(root, 'node_modules/nabu-agent-hmp');
  await mkdir(join(dependency, 'lib'), { recursive: true });
  await cp(setup, join(dependency, 'lib/setup.js'));
  await cp(join(source, 'package.json'), join(dependency, 'package.json'));
  await cp(join(source, 'defaults'), join(dependency, 'defaults'), { recursive: true });
  execFileSync(process.execPath, ['lib/setup.js', '--install'], { cwd: dependency,
    env: { ...process.env, INIT_CWD: join(root, 'subdirectory'), npm_config_global: 'false' } });
  assert.deepEqual((await readdir(root)).sort(), ['nabu-agent-hmp', 'node_modules']);
  const paths = (await readdir(folder, { recursive: true })).map(path => path.split(sep).join('/'));
  assert.deepEqual(paths.sort(), [...files, 'investigations', 'research', 'unknowns', 'workflows'].sort());
  for (const group of ['workflows', 'investigations']) {
    const index = parse(await read(`${group}/_${group}_index.yaml`));
    assert.deepEqual(index[group], {});
    assert.equal(index.rules_file, `nabu-agent-hmp/${group}/_${group}_rules.md`);
  }
  const config = await loadAgentProject(root);
  assert.deepEqual(config.workflows, []);
  assert.deepEqual(config.investigations, []);
});

test('repeat initialization preserves custom files and restores only missing templates', async t => {
  const { root, folder, init, read, write } = await fixture(t);
  init();
  await write('product_rules.md', 'Approved by operator');
  await write(files[0], 'custom: true');
  await write('workflows/my-process.md', 'Keep me');
  await rm(join(folder, files[3]));
  init();
  assert.equal(await read('product_rules.md'), 'Approved by operator');
  assert.equal(await read(files[0]), 'custom: true');
  assert.equal(await read('workflows/my-process.md'), 'Keep me');
  assert.match(await read(files[3]), /Research rules/);
  assert.deepEqual(await readdir(root), ['nabu-agent-hmp']);
});

test('project files provide read-only workflows, incidents and scoped rules', async t => {
  const { root, folder, init, read, write } = await fixture(t);
  init();
  const workflowIds = ['process'];
  const incident = 'investigations/failure.md';
  await write('workflows/_workflows_index.yaml', stringify({ workflows: { process: {
    file: 'nabu-agent-hmp/workflows/process.md', title: 'Process', version: 'v1', steps: ['perform']
  } } }));
  await write('workflows/process.md', '---\nworkflow_name: process\nversion: v1\n---\n# Process\n');
  await write('investigations/_investigations_index.yaml', stringify({ investigations: { failure: {
    file: `nabu-agent-hmp/${incident}`, title: 'Failure', status: 'open', affected_workflows: workflowIds
  } } }));
  await write(incident, '---\nid: failure\nstatus: open\naffected_workflows: [process]\n' +
    'current_behavior_verified_at: 2026-12-15T10:00:00Z\n---\n# Failure\n');
  await write('product_rules.md', 'Operator approval required.');
  const storage = filesystem(join(root, '.nabu-agent-hmp'));
  const hmp = createHmp({ ...await loadAgentProject(root), storage });
  const review = await hmp.context({ workflowIds });
  assert.equal(review.rewards[0].id, workflowIds[0]);
  assert.equal(review.penalties[0].id, 'failure');
  assert.equal(review.productRules, 'Operator approval required.');
  assert.deepEqual(Object.keys(review.rules).sort(), ['investigations', 'workflows']);
  assert.equal((await hmp.list('investigation'))[0].origin, 'static');
  await assert.rejects(hmp.save(review.penalties[0]), /read-only/);
  assert.equal((await hmp.check()).investigation, 1);
  const material = await hmp.context({ kind: 'assignment', material: true, workflowIds });
  assert.equal(material.rules.research, undefined);
  assert.equal(material.rules.unknowns, await read(files[4]));
  await rm(join(folder, 'unknowns/_unknowns_matrix_rules.md'));
  const research = await hmp.context({ kind: 'research', workflowIds });
  assert.equal(research.rules.unknowns, undefined);
  assert.equal(research.rules.research, await read(files[3]));
  await write(incident, (await read(incident)).replace('status: open', 'status: fixed'));
  await assert.rejects(loadAgentProject(root), /Investigation registry mismatch/);
});
