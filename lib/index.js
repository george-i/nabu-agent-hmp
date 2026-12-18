import { readFile } from 'node:fs/promises';
import { filesystem } from './storage.js';
import { createStore } from './store.js';
import { bindOperations, executeOperation } from './operations.js';
import { checkId, content, ids, requireThat, text } from './records.js';

export { filesystem, s3 } from './storage.js';
export { loadAgentProject, loadNabuProject } from './records.js';

const manual = await readFile(new URL('../defaults/nabu_manual.md', import.meta.url), 'utf8');
const permitted = new Map([
  ['review', []], ['discover', ['workflow']], ['research', ['research']],
  ['investigation', ['investigation']], ['assignment', ['workflow', 'investigation']]
]);

function scope({ kind = 'review', workflowIds = [], researchIds = [], material = false, edits = [] }) {
  requireThat(permitted.has(kind), 'Unknown task kind');
  requireThat(typeof material === 'boolean' && (!material || kind === 'assignment'),
    'Only an assignment may request material changes');
  requireThat(Array.isArray(edits), 'Expected authorized edits');
  return { kind, workflowIds: ids(workflowIds, true), researchIds: ids(researchIds), material,
    edits: edits.map(({ type, id, revision }) => ({ type, id: checkId(id), revision })) };
}

export function createHmp({ project = 'default', storage = filesystem(), workflows = [],
  investigations = [], productRules = '', projectRules, agent, route,
  instructions = '', agentWrites = [], operations = {} } = {}) {
  requireThat(typeof productRules === 'string', 'Expected Markdown product rules');
  requireThat(typeof instructions === 'string', 'Expected Markdown instructions');
  requireThat(Array.isArray(agentWrites) && agentWrites.every(type =>
    ['workflow', 'investigation', 'research', 'unknown'].includes(type)), 'Invalid agentWrites');
  const grants = new Set(agentWrites);
  const store = createStore(storage, project, workflows, investigations);
  const plans = bindOperations(workflows, operations);
  const operatingManual = [manual, instructions].filter(Boolean).join('\n\n');

  async function required(type, id, revision) {
    const record = await store.read(type, id, revision);
    requireThat(record, `Missing ${type}: ${id}`);
    return record;
  }

  async function context(options = {}) {
    const task = scope(options);
    const { workflowIds, researchIds, material } = task;
    const selected = await Promise.all(workflowIds.map(id => required('workflow', id)));
    const linked = row => row.affected_workflows.some(id => workflowIds.includes(id));
    async function matches(type, predicate) {
      if (!workflowIds.length) return [];
      const rows = (await store.list(type)).filter(predicate);
      return Promise.all(rows.map(row => required(type, row.id, row.revision)));
    }
    const reviewed = row => ['approved', 'reviewed'].includes(row.status);
    const types = [...permitted.get(task.kind)];
    if (material) types.push('unknown');
    return {
      manual: operatingManual, productRules, task,
      capabilities: {
        writes: types.filter(type => grants.has(type)),
        operations: task.kind === 'assignment' ? workflowIds.filter(id => plans.has(id)) : []
      },
      ...(projectRules && { rules: await projectRules(task) }),
      rewards: selected.filter(reviewed),
      observations: selected.filter(row => !reviewed(row)),
      penalties: await matches('investigation', linked),
      unknowns: material ? await matches('unknown', row => row.status !== 'resolved' && linked(row)) : [],
      research: await Promise.all(researchIds.map(id => required('research', id)))
    };
  }

  // Always rebuild drafts from allowed fields. Restoring or editing never copies
  // a previous approval, decision, timestamp or verification onto new content.
  async function writeDraft(input, expectedRevision, reviewedVersions) {
    const record = content(input);
    const { type, id } = record;
    requireThat(type !== 'evidence', 'Use recordEvidence for trusted evidence');
    if (type === 'workflow') {
      record.status = input.status === 'proposed' ? 'proposed' : 'discovered';
      record.version = `${id}_r${expectedRevision + 1}`;
    } else if (type === 'research') {
      record.status = 'recorded';
      record.reviewed_versions = {};
      for (const workflowId of record.affected_workflows) {
        record.reviewed_versions[workflowId] = reviewedVersions?.[workflowId] ??
          (await required('workflow', workflowId)).version;
      }
    } else {
      record.status = 'open';
    }
    return store.append(record, expectedRevision);
  }

  function save(input, expectedRevision = 0) {
    return writeDraft(input, expectedRevision);
  }

  async function restore(type, id, revision, expectedRevision) {
    const prior = await required(type, id, revision);
    return writeDraft(prior, expectedRevision, prior.reviewed_versions);
  }

  async function approve(id, expectedRevision, reviewer) {
    const current = await required('workflow', id);
    requireThat(['discovered', 'proposed'].includes(current.status), 'Only drafts can be approved');
    return store.append({ ...current, status: 'approved', approved_by: text(reviewer, 'reviewer'),
      approved_at: new Date().toISOString() }, expectedRevision);
  }

  async function recordEvidence(input) {
    const record = content({ ...input, type: 'evidence' });
    return store.append({ ...record, status: input.status, verified_at: new Date().toISOString() }, 0);
  }

  async function close(type, id, expectedRevision, { evidenceId, reviewer, reason }) {
    requireThat(['investigation', 'unknown'].includes(type), 'Only investigations and unknowns can be closed');
    const current = await required(type, id);
    requireThat(!['fixed', 'resolved'].includes(current.status), 'Already closed');
    const evidence = await required('evidence', evidenceId);
    return store.append({ ...current, status: type === 'unknown' ? 'resolved' : 'fixed',
      evidence_id: evidence.id, verified_at: evidence.verified_at,
      decision_by: text(reviewer, 'reviewer'), decision: text(reason, 'reason') }, expectedRevision);
  }

  async function run(prompt, options) {
    text(prompt, 'prompt');
    requireThat(typeof agent === 'function', 'Configure an agent callback to use run');
    if (options === undefined && route) {
      options = await route(prompt, await store.list('workflow'), {
        manual: operatingManual, productRules, operations: [...plans.keys()], writes: [...grants]
      });
    }
    const knowledge = await context(options);
    // A callback can mutate its own copy, never the task used for enforcement.
    const response = await agent({ prompt, context: structuredClone(knowledge) });
    if (response?.operation === undefined) return finalize(response, knowledge);
    requireThat(response.changes === undefined ||
      (Array.isArray(response.changes) && !response.changes.length), 'Submit changes only after verification');
    const execution = await executeOperation(plans, response.operation, prompt, knowledge);
    try {
      const report = await agent({ prompt, context: structuredClone(knowledge), execution: structuredClone(execution) });
      requireThat(report?.operation === undefined, 'Only one operation per request');
      return { ...await finalize(report, knowledge), execution };
    } catch (cause) {
      // Reporting or saving can fail after external side effects have succeeded.
      throw Object.assign(new Error('Operation verified but reporting failed', { cause }),
        { execution, saved: cause?.saved ?? [], code: cause?.code, key: cause?.key });
    }
  }

  async function finalize({ reply, changes = [] }, knowledge) {
    const { task } = knowledge;
    const reviewedVersions = Object.fromEntries([...knowledge.rewards, ...knowledge.observations]
      .map(row => [row.id, row.version]));
    const selected = new Map();
    for (const group of ['rewards', 'observations', 'penalties', 'unknowns', 'research']) {
      for (const row of knowledge[group]) selected.set(`${row.type}:${row.id}`, {
        status: row.status, revision: row.revision, links: [...(row.affected_workflows ?? [])]
      });
    }
    text(reply, 'agent reply');
    requireThat(Array.isArray(changes), 'Expected an array of changes');
    const seen = new Set();
    const drafts = changes.map(input => {
      requireThat(knowledge.capabilities.writes.includes(input.type), `Unauthorized ${task.kind} write: ${input.type}`);
      const draft = content(input);
      const { type, id } = draft;
      const key = `${type}:${id}`;
      requireThat(!seen.has(key), `Duplicate change: ${key}`);
      seen.add(key);
      const edit = task.edits.find(item => item.type === type && item.id === id);
      if (edit) {
        const prior = selected.get(key);
        requireThat(prior && prior.revision === edit.revision && edit.revision > 0,
          'Edit requires a selected runtime revision');
        requireThat(!['approved', 'fixed', 'resolved'].includes(prior.status), 'Record is protected');
        requireThat(prior.links.every(link => task.workflowIds.includes(link)), 'Edit outside task scope');
      }
      if (type === 'workflow') {
        draft.status = task.kind === 'discover' ? 'discovered' : 'proposed';
      } else {
        requireThat(draft.affected_workflows.every(link => task.workflowIds.includes(link)),
          'Workflow link outside task scope');
      }
      return { draft, expected: edit?.revision ?? 0 };
    });
    const saved = [];
    try {
      for (const { draft, expected } of drafts) {
        saved.push(await writeDraft(draft, expected, reviewedVersions));
      }
    } catch (error) {
      error.saved = saved;
      throw error;
    }
    return { reply, saved };
  }

  return { run, context, save, approve, close, recordEvidence, restore,
    read: store.read, list: store.list, history: store.history, sync: store.sync, check: store.check };
}
