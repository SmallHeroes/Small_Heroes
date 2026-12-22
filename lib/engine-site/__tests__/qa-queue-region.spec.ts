import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '../../..');
const source = readFileSync(path.join(root, 'lib/engine-site/qa-queue.ts'), 'utf8');

describe('engine-qa-queue-region/v1 (QA P2-2)', () => {
  it('the queue route region in vercel.json equals the one region every publisher sends to', () => {
    const region = /export const ENGINE_QA_QUEUE_REGION = '([a-z0-9]+)';/.exec(source)?.[1];
    expect(region).toBe('iad1');
    const config = JSON.parse(readFileSync(path.join(root, 'vercel.json'), 'utf8'));
    expect(config.functions['app/api/queues/engine-qa-book/route.ts'].regions).toEqual([region]);
  });

  it('every send in the QA queue passes that region (no publisher falls back to its own region)', () => {
    const sends = source.match(/\bsend\(/g) ?? [];
    expect(sends).toHaveLength(1);
    expect(source).toMatch(/await send\(ENGINE_QA_QUEUE_TOPIC,[\s\S]{0,900}region: ENGINE_QA_QUEUE_REGION,/);
  });
});