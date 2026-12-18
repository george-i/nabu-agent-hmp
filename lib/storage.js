import { randomUUID } from 'node:crypto';
import { link, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

function checked(key) {
  if (typeof key !== 'string' || !key.split('/').every(part => /^[\w-][\w.-]*$/.test(part))) {
    throw new Error('Invalid storage key');
  }
  return key;
}

export function filesystem(directory = '.nabu-agent-hmp') {
  const root = resolve(directory);
  const path = key => join(root, checked(key));

  async function publish(key, text, exclusive) {
    const target = path(key);
    await mkdir(dirname(target), { recursive: true });
    const temp = `${target}.${randomUUID()}.tmp`;
    try {
      await writeFile(temp, text, { flag: 'wx', mode: 0o600 });
      // Linking a complete sibling file publishes it only if the revision is free.
      if (exclusive) await link(temp, target);
      else await rename(temp, target);
      return true;
    } catch (error) {
      if (exclusive && error.code === 'EEXIST') return false;
      throw error;
    } finally {
      await rm(temp, { force: true });
    }
  }

  return {
    async read(key) {
      try { return await readFile(path(key), 'utf8'); }
      catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
      }
    },
    async list(folder) {
      try { return await readdir(path(folder)); }
      catch (error) {
        if (error.code === 'ENOENT') return [];
        throw error;
      }
    },
    create: (key, text) => publish(key, text, true),
    replace: (key, text) => publish(key, text, false)
  };
}

export async function s3({ bucket, prefix = '', client, ...options }) {
  if (!bucket) throw new Error('An S3 bucket is required');
  const { S3Client, GetObjectCommand, ListObjectsV2Command, PutObjectCommand } =
    await import('@aws-sdk/client-s3');
  const connection = client ?? new S3Client(options);
  const name = key => prefix ? `${checked(prefix)}/${checked(key)}` : checked(key);

  async function publish(key, text, exclusive) {
    try {
      await connection.send(new PutObjectCommand({
        Bucket: bucket, Key: name(key), Body: text,
        ...(exclusive ? { IfNoneMatch: '*' } : {})
      }));
      return true;
    } catch (error) {
      if (exclusive && (error.$metadata?.httpStatusCode === 412 ||
        error.name === 'ConditionalRequestConflict')) return false;
      throw error;
    }
  }

  return {
    async read(key) {
      try {
        const result = await connection.send(new GetObjectCommand({ Bucket: bucket, Key: name(key) }));
        return await result.Body.transformToString();
      } catch (error) {
        if (error.name === 'NoSuchKey') return null;
        throw error;
      }
    },
    async list(folder) {
      const Prefix = `${name(folder)}/`;
      const names = [];
      let token;
      do {
        const page = await connection.send(new ListObjectsV2Command({
          Bucket: bucket, Prefix, Delimiter: '/', ContinuationToken: token
        }));
        for (const item of page.Contents ?? []) names.push(item.Key.slice(Prefix.length));
        token = page.NextContinuationToken;
      } while (token);
      return names;
    },
    create: (key, text) => publish(key, text, true),
    replace: (key, text) => publish(key, text, false)
  };
}
