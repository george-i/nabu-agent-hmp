import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmp, s3 } from 'nabu-agent-hmp';

test('S3 adapter supports prefixes, pagination and exclusive writes without a live account', async () => {
  const objects = new Map();
  const client = {
    async send(command) {
      const { Bucket, Key, Prefix, Body, IfNoneMatch, ContinuationToken } = command.input;
      assert.equal(Bucket, 'knowledge');
      assert.match(Key ?? Prefix, /^tenant\/app\//);
      switch (command.constructor.name) {
        case 'PutObjectCommand':
          if (Key.endsWith('.md')) assert.equal(IfNoneMatch, '*');
          if (IfNoneMatch && objects.has(Key)) throw Object.assign(Error('exists'), { $metadata: { httpStatusCode: 412 } });
          objects.set(Key, Body);
          return {};
        case 'GetObjectCommand':
          if (!objects.has(Key)) throw Object.assign(Error('missing'), { name: 'NoSuchKey' });
          return { Body: { transformToString: async () => objects.get(Key) } };
        case 'ListObjectsV2Command': {
          const keys = [...objects.keys()].filter(key => key.startsWith(Prefix));
          const offset = Number(ContinuationToken ?? 0);
          return { Contents: keys.slice(offset, offset + 1).map(Key => ({ Key })),
            NextContinuationToken: offset + 1 < keys.length ? String(offset + 1) : undefined };
        }
        default: assert.fail('Unexpected S3 operation');
      }
    }
  };
  const storage = await s3({ bucket: 'knowledge', prefix: 'tenant', client });
  const hmp = createHmp({ storage, project: 'app' });
  assert.deepEqual(await hmp.list('workflow'), []);
  const doc = { type: 'workflow', id: 'drive', title: 'Drive', body: 'Move', steps: ['go'] };
  await hmp.save(doc);
  await hmp.save({ ...doc, id: 'stop' });
  assert.equal(await storage.create('app/workflows/drive.r1.md', 'overwrite'), false);
  assert.equal((await hmp.read('workflow', doc.id)).body, doc.body);
  assert.equal((await hmp.list('workflow')).length, 2);
  assert.equal((await hmp.check()).workflow, 2);
  client.send = async () => { throw Error('unavailable'); };
  await assert.rejects(hmp.list('workflow'), /unavailable/);
});
