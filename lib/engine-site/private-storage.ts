import 'server-only';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { assertEngineStorageProjectBinding } from './storage-project';

export const ENGINE_PRIVATE_BUCKET = 'engine-site-private';
export interface EnginePrivateStorage {
  put(key: string, bytes: Buffer, contentType: string): Promise<void>;
  read(key: string): Promise<Buffer>;
  archiveGenerations?(keys: readonly string[]): Promise<StorageGeneration[]>;
  sign(key: string, downloadName?: 'small-heroes-book.pdf' | 'small-heroes-diagnostic.pdf'): Promise<string>;
}
export type StorageGeneration = { name: string; id: string; updated: string; version: string | null; etag: string; size: number };
const safeKey = (key: string) => {
  if (!/^[a-f0-9]{64}\/[a-f0-9]{64}\/[a-f0-9-]{36}\/[a-f0-9]{64}$/.test(key)) throw Error('engine_private_key_invalid');
};
/** No public URL, bucket creation, upsert or default-bucket fallback. SDK injection keeps tests key-free. */
export function enginePrivateStorage(client: SupabaseClient): EnginePrivateStorage {
  async function privateBucket() {
    const result = await client.storage.getBucket(ENGINE_PRIVATE_BUCKET);
    if (result.error || !result.data || result.data.public !== false || result.data.id !== ENGINE_PRIVATE_BUCKET)
      throw Error('engine_private_bucket_required');
    return client.storage.from(ENGINE_PRIVATE_BUCKET);
  }
  // engine-boundary-ttl/v1: a verified private bucket is reused for reads for one minute (a replay read 60+ receipts, each with its own
  // getBucket round trip). A failed check is never cached, and writes still check the bucket every time.
  let pendingReadBucket: ReturnType<typeof privateBucket> | undefined;
  let verifiedRead: { bucket: Awaited<ReturnType<typeof privateBucket>>; at: number } | undefined;
  return {
    async put(key, bytes, contentType) {
      safeKey(key);
      const result = await (await privateBucket()).upload(key, bytes, { contentType, upsert: false, cacheControl: '0' });
      if (result.error) throw Error('engine_private_upload_failed');
    },
    async read(key) {
      safeKey(key);
      let bucket = verifiedRead && Date.now() - verifiedRead.at < 60_000 ? verifiedRead.bucket : undefined;
      if (!bucket) {
        pendingReadBucket ??= privateBucket().finally(() => { pendingReadBucket = undefined; });
        bucket = await pendingReadBucket;
        verifiedRead = { bucket, at: Date.now() };
      }
      const result = await bucket.download(key);
      if (result.error || !result.data) throw Error('engine_private_read_failed');
      return Buffer.from(await result.data.arrayBuffer());
    },
    async archiveGenerations(keys) {
      const wanted = new Set(keys);
      const prefixes = new Set(keys.map(key => {
        safeKey(key);
        return key.split('/').slice(0, 2).join('/') + '/';
      }));
      const generations = new Map<string, StorageGeneration>();
      const bucket = await privateBucket();
      for (const prefix of prefixes) {
        let cursor: string | undefined;
        const seen = new Set<string>();
        do {
          const result = await bucket.listV2({ prefix, cursor, limit: 1000, with_delimiter: false }, { cache: 'no-store' });
          if (result.error || !result.data) throw Error('engine_private_archive_list_failed');
          for (const object of result.data.objects) {
            const name = object.key ?? object.name;
            if (!wanted.has(name)) continue;
            const metadata = object.metadata;
            const etag = metadata?.eTag ?? metadata?.etag;
            const version = (object as { version?: unknown }).version;
            if (!object.id || !object.updated_at || typeof etag !== 'string' || !etag ||
                typeof metadata?.size !== 'number' || !Number.isSafeInteger(metadata.size) || metadata.size <= 0 ||
                generations.has(name)) throw Error('engine_private_archive_metadata_invalid');
            generations.set(name, { name, id: object.id, updated: object.updated_at, etag, size: metadata.size,
              version: typeof version === 'string' && version ? version : null });
          }
          cursor = result.data.hasNext ? result.data.nextCursor : undefined;
          if (result.data.hasNext && (!cursor || seen.has(cursor))) throw Error('engine_private_archive_cursor_invalid');
          if (cursor) seen.add(cursor);
        } while (cursor);
      }
      return keys.flatMap(key => {
        const entry = generations.get(key);
        return entry ? [entry] : [];
      });
    },
    async sign(key, downloadName) {
      safeKey(key);
      const result = await (await privateBucket()).createSignedUrl(key, 60, ...(downloadName ? [{ download: downloadName }] as const : []));
      if (result.error || !result.data?.signedUrl) throw Error('engine_private_sign_failed');
      const url = new URL(result.data.signedUrl);
      if (url.protocol !== 'https:' || !url.pathname.includes(`/object/sign/${ENGINE_PRIVATE_BUCKET}/`))
        throw Error('engine_private_signed_url_invalid');
      return url.href;
    },
  };
}
/** Called only by an authorized production request, never at import time. No credential logging. */
export function productionEnginePrivateStorage() {
  const url = process.env.SUPABASE_URL;
  assertEngineStorageProjectBinding(url, process.env.DATABASE_URL);
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw Error('engine_private_storage_unconfigured');
  return enginePrivateStorage(createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (input, init) => fetch(input, { ...init, signal: init?.signal
      ? AbortSignal.any([init.signal, AbortSignal.timeout(45_000)]) : AbortSignal.timeout(45_000) }) } }));
}
