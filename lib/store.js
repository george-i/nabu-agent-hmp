import { isDeepStrictEqual } from 'node:util';
import { parse, stringify } from 'yaml';
import { checkId, content, decode, encode, indexes, requireThat, summary, validate } from './records.js';

function conflict() {
  throw Object.assign(new Error('Revision conflict; reload the record'), { code: 'CONFLICT' });
}

export function createStore(storage, project, workflows, investigations) {
  requireThat(typeof project === 'string' && /^[a-z][a-z0-9_-]{0,63}$/.test(project), 'Invalid project');
  for (const method of ['read', 'list', 'create', 'replace']) {
    requireThat(typeof storage[method] === 'function', `Missing storage.${method}`);
  }
  const predefined = new Map([['workflow', new Map()], ['investigation', new Map()]]);
  const reviewed = predefined.get('workflow');
  for (const input of workflows) {
    const workflow = content({ ...input, type: 'workflow' });
    requireThat(!reviewed.has(input.id), `Duplicate workflow: ${input.id}`);
    reviewed.set(input.id, {
      ...workflow, version: input.version ?? '1', revision: 0, origin: 'static', status: 'reviewed'
    });
  }
  const incidents = predefined.get('investigation');
  for (const input of investigations) {
    const incident = content({ ...input, type: 'investigation' });
    requireThat(!incidents.has(input.id), `Duplicate investigation: ${input.id}`);
    requireThat(incident.affected_workflows.every(id => reviewed.has(id)), `Unknown workflow in ${input.id}`);
    requireThat(['open', 'partially_fixed', 'fixed'].includes(input.status), 'Invalid incident status');
    incidents.set(input.id, { ...incident, revision: 0, origin: 'static',
      status: input.status, verified_at: input.verified_at });
  }

  function paths(type) {
    requireThat(indexes.has(type), 'Invalid record type');
    const index = `${project}/${indexes.get(type)}`;
    const folder = index.slice(0, index.lastIndexOf('/'));
    const ext = type === 'evidence' ? 'json' : 'md';
    return { index, folder, file: (id, revision) => `${folder}/${id}.r${revision}.${ext}` };
  }

  async function revisions(type) {
    const { folder, file } = paths(type);
    const result = new Map();
    for (const name of (await storage.list(folder)).sort()) {
      if (name.endsWith('.tmp') || name.endsWith('.yaml')) continue;
      const match = /^([\w-]+)\.r([1-9]\d*)\.(md|json)$/.exec(name);
      requireThat(match, `Unexpected file: ${name}`);
      const id = checkId(match[1], type === 'workflow');
      const revision = Number(match[2]);
      requireThat(Number.isSafeInteger(revision) && file(id, revision) === `${folder}/${name}`, 'Invalid filename');
      requireThat(!predefined.get(type)?.has(id), `Static ${type} collision: ${id}`);
      const entry = result.get(id) ?? { count: 0, latest: 0 };
      entry.count++;
      entry.latest = Math.max(entry.latest, revision);
      result.set(id, entry);
    }
    for (const [id, entry] of result) requireThat(entry.count === entry.latest, `History gap: ${id}`);
    return result;
  }

  async function load(type, id, revision) {
    const key = paths(type).file(id, revision);
    const source = await storage.read(key);
    requireThat(source !== null, `Missing revision: ${key}`);
    const record = decode(type, source);
    requireThat(record.origin === 'runtime' && record.type === type && record.id === id &&
      record.revision === revision, `Metadata mismatch: ${key}`);
    return record;
  }

  async function read(type, id, revision) {
    checkId(id, type === 'workflow');
    const record = predefined.get(type)?.get(id);
    if (record) {
      return revision === undefined || revision === 0 ? structuredClone(record) : null;
    }
    const entry = (await revisions(type)).get(id);
    if (!entry) return null;
    const number = revision ?? entry.latest;
    if (!Number.isSafeInteger(number) || number < 1 || number > entry.latest) return null;
    return load(type, id, number);
  }

  async function history(type, id) {
    const current = await read(type, id);
    if (!current) return [];
    const records = [];
    for (let i = 1; i < current.revision; i++) records.push(await load(type, id, i));
    return [...records, current];
  }

  async function build(type, entries) {
    const records = [];
    for (const [id, { latest }] of entries) {
      records.push(summary(await load(type, id, latest)));
    }
    return records;
  }

  async function sync(type) {
    const records = await build(type, await revisions(type));
    await storage.replace(paths(type).index, stringify({ records }));
    return records;
  }

  async function list(type) {
    // A concurrent writer or an interrupted sync can leave an older cache.
    // Compare against immutable filenames before trusting the cached selection.
    const entries = await revisions(type);
    const source = await storage.read(paths(type).index);
    let records;
    if (source) {
      try { records = parse(source)?.records; }
      catch { /* A damaged cache must not hide a committed record. */ }
    }
    const keys = [...entries.keys()];
    if (!Array.isArray(records) || records.length !== entries.size || records.some((row, i) =>
      row?.id !== keys[i] || row.type !== type || row.revision !== entries.get(row.id).latest)) {
      records = await build(type, entries);
    }
    const fixed = predefined.get(type);
    return fixed ? [...structuredClone(Array.from(fixed.values(), summary)), ...records] : records;
  }

  async function checkLinks(record) {
    for (const id of record.affected_workflows ?? []) {
      requireThat(await read('workflow', id), `Unknown workflow: ${id}`);
    }
    if (record.evidence_id) {
      const evidence = await read('evidence', record.evidence_id);
      requireThat(evidence?.status === 'passed' && record.affected_workflows.every(id =>
        evidence.affected_workflows.includes(id)), 'Passing evidence for all affected workflows required');
    }
  }

  async function append(record, expectedRevision) {
    const { type, id } = record;
    const current = await read(type, id);
    requireThat(current?.origin !== 'static', `Static ${type} is read-only`);
    if ((current?.revision ?? 0) !== expectedRevision) conflict();
    const now = new Date().toISOString();
    const next = validate({ ...record, origin: 'runtime', revision: expectedRevision + 1,
      created_at: current?.created_at ?? now, updated_at: now });
    await checkLinks(next);
    const key = paths(type).file(id, next.revision);
    if (!await storage.create(key, encode(next))) conflict();
    try {
      const saved = await load(type, id, next.revision);
      requireThat(isDeepStrictEqual(saved, next), `Read-back mismatch: ${key}`);
      await sync(type);
      return saved;
    } catch (cause) {
      throw Object.assign(new Error(`Committed ${key}; check storage and sync ${type}`, { cause }),
        { code: 'COMMITTED', key });
    }
  }

  async function check() {
    const counts = {};
    for (const type of indexes.keys()) {
      const entries = await revisions(type);
      const records = await build(type, entries);
      const raw = await storage.read(paths(type).index);
      requireThat(raw === null ? !entries.size : isDeepStrictEqual(parse(raw)?.records, records),
        `Stale ${type} index`);
      for (const { id } of records) {
        for (const record of await history(type, id)) await checkLinks(record);
      }
      counts[type] = entries.size + (predefined.get(type)?.size ?? 0);
    }
    return counts;
  }

  return { read, list, history, append, sync, check };
}
