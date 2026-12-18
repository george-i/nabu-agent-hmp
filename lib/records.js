import { readFile, realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import { parse, stringify } from 'yaml';

export const indexes = new Map([
  ['workflow', 'workflows/workflow_schema.yaml'],
  ['investigation', 'investigations/_investigations_index.yaml'],
  ['unknown', 'unknowns/_unknowns_index.yaml'],
  ['research', 'research/_research_index.yaml'],
  ['evidence', 'evidence/_evidence_index.yaml']
]);

const statuses = new Map([
  ['workflow', ['discovered', 'proposed', 'approved']],
  ['investigation', ['open', 'partially_fixed', 'fixed']],
  ['unknown', ['open', 'blocked', 'under_review', 'resolved']],
  ['research', ['recorded']],
  ['evidence', ['passed', 'failed', 'observed']]
]);

export function requireThat(condition, message) {
  if (!condition) throw new Error(message);
}

export function text(value, field) {
  requireThat(typeof value === 'string' && value.trim(), `Expected nonempty ${field}`);
  return value;
}

export function checkId(id, workflow = false) {
  // Disjoint formats avoid case-only aliases on Windows.
  requireThat(typeof id === 'string' && id.length <= 80 &&
    (/^[a-z][a-z0-9_]*$/.test(id) || (!workflow && /^[A-Z]+-[0-9]+$/.test(id))),
  `Invalid record ID: ${id}`);
  return id;
}

export function ids(values, workflow = false) {
  requireThat(Array.isArray(values), 'Expected an array of IDs');
  return [...new Set(values.map(id => checkId(id, workflow)))];
}

export function content(input) {
  const { type, id, title } = input;
  requireThat(indexes.has(type), 'Invalid record type');
  checkId(id, type === 'workflow');
  const record = { type, id, title: text(title, 'title') };
  if (type === 'evidence') {
    const data = JSON.stringify(input.data);
    requireThat(data && data !== 'null', 'Missing JSON evidence');
    record.data = JSON.parse(data);
  } else {
    record.body = text(input.body, 'Markdown body');
  }
  if (type === 'workflow') {
    requireThat(Array.isArray(input.steps) && input.steps.length, 'Workflow steps required');
    record.steps = input.steps.map(step => text(step, 'step'));
    record.workflow_name = id;
  } else {
    record.affected_workflows = ids(input.affected_workflows, true);
    requireThat(record.affected_workflows.length || type === 'research', 'Workflow link required');
  }
  if (type === 'unknown') {
    record.owner = text(input.owner, 'owner');
    record.resolution_condition = text(input.resolution_condition, 'resolution condition');
  }
  return record;
}

export function validate(record) {
  content(record);
  requireThat(statuses.get(record.type).includes(record.status), 'Invalid status');
  requireThat(Number.isSafeInteger(record.revision) && record.revision > 0, 'Invalid revision');
  for (const key of ['created_at', 'updated_at']) {
    requireThat(Number.isFinite(Date.parse(record[key])), `Invalid ${key}`);
  }
  if (record.status === 'approved') text(record.approved_by, 'reviewer');
  if (['fixed', 'resolved'].includes(record.status)) {
    checkId(record.evidence_id);
    text(record.decision_by, 'decision maker');
    text(record.verified_at, 'verification time');
  }
  return record;
}

export function summary({ body, data, ...metadata }) {
  return metadata;
}

export function encode(record) {
  if (record.type === 'evidence') return JSON.stringify(record, null, 2) + '\n';
  return `---\n${stringify(summary(record))}---\n${record.body}`;
}

function markdown(source) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(source);
  requireThat(match, 'Missing YAML front matter');
  return { ...parse(match[1]), body: match[2] };
}

export function decode(type, source) {
  return validate(type === 'evidence' ? JSON.parse(source) : markdown(source));
}

// The installed project belongs to the application, never to a runtime adapter.
export async function loadAgentProject(root = process.cwd()) {
  const base = await realpath(resolve(root, 'nabu-agent-hmp'));
  async function read(file) {
    const path = await realpath(resolve(base, file));
    const rel = relative(base, path);
    requireThat(!isAbsolute(rel) && !rel.startsWith('..'), `Outside project knowledge: ${file}`);
    return readFile(path, 'utf8');
  }

  async function entries(group) {
    const index = parse(await read(`${group}/_${group}_index.yaml`));
    const mapping = index?.[group];
    requireThat(mapping && typeof mapping === 'object' && !Array.isArray(mapping),
      `Expected ${group} mapping`);
    return Object.entries(mapping);
  }

  async function document(group, id, entry) {
    const prefix = `nabu-agent-hmp/${group}/`;
    const file = text(entry?.file, 'file');
    requireThat(file.startsWith(prefix) && /^[a-zA-Z0-9][\w.-]*\.md$/.test(file.slice(prefix.length)),
      `Expected ${prefix}<name>.md for ${id}`);
    const doc = markdown(await read(`${group}/${file.slice(prefix.length)}`));
    requireThat(doc.body.match(/^# (.+)$/m)?.[1].trim() === text(entry.title, 'title'),
      `Title mismatch: ${id}`);
    return doc;
  }

  const workflows = [];
  for (const [id, entry] of await entries('workflows')) {
    const doc = await document('workflows', id, entry);
    requireThat(doc.workflow_name === id && doc.version === text(entry.version, 'version'),
      `Workflow registry mismatch: ${id}`);
    workflows.push({ ...content({ type: 'workflow', id, title: entry.title, steps: entry.steps,
      body: doc.body }), version: doc.version });
  }
  const registered = new Set(workflows.map(row => row.id));
  const investigations = [];
  for (const [id, entry] of await entries('investigations')) {
    const doc = await document('investigations', id, entry);
    const incident = content({ type: 'investigation', id, title: entry.title,
      affected_workflows: entry.affected_workflows, body: doc.body });
    const linked = ids(doc.affected_workflows, true);
    requireThat(doc.id === id && statuses.get('investigation').includes(entry.status) &&
      doc.status === entry.status && linked.length === incident.affected_workflows.length &&
      linked.every(key => registered.has(key) && incident.affected_workflows.includes(key)),
    `Investigation registry mismatch: ${id}`);
    const verified = text(doc.current_behavior_verified_at, 'current_behavior_verified_at');
    requireThat(verified.endsWith('Z') && Number.isFinite(Date.parse(verified)), `Invalid UTC verification: ${id}`);
    investigations.push({ ...incident, status: entry.status, verified_at: verified });
  }

  async function projectRules(task) {
    const rules = {
      workflows: await read('workflows/_workflows_rules.md'),
      investigations: await read('investigations/_investigations_rules.md')
    };
    if (task.material) rules.unknowns = await read('unknowns/_unknowns_matrix_rules.md');
    if (task.kind === 'research' || task.researchIds.length) rules.research = await read('research/_research_rules.md');
    return rules;
  }
  return { productRules: await read('product_rules.md'), workflows, investigations, projectRules };
}

// Import only reviewed product knowledge, not the development CLI's instructions.
export async function loadNabuProject(root, mapPath = 'nabu-hmp/nabu_map.yaml') {
  async function read(file) {
    const path = resolve(root, text(file, 'file'));
    const rel = relative(root, path);
    requireThat(!rel.startsWith('..') && !isAbsolute(rel), 'Expected project-relative path');
    return readFile(path, 'utf8');
  }
  const map = parse(await read(mapPath));
  const registry = parse(await read(map.knowledge.workflows.index));
  const workflows = [];
  for (const [id, entry] of Object.entries(registry.workflows)) {
    const doc = markdown(await read(entry.file));
    requireThat(doc.workflow_name === id && doc.version && doc.version === entry.version,
      `Workflow registry mismatch: ${id}`);
    workflows.push({ id, title: entry.title, version: doc.version, steps: entry.steps, body: doc.body });
  }
  return { productRules: await read(map.product_rules), workflows };
}
