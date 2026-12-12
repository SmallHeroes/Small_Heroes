import { describe, expect, it } from 'vitest';
import { nextReaderImageRequest } from '../reader-image-retry';

const source = '/api/engine-site/v1/books/order-1/assets/b5862fe0-1f70-4f94-988e-3e246f44205b';

describe('private Reader illustration retry', () => {
  it('makes a new request for the same asset and preserves operator preview scope', () => {
    const first = nextReaderImageRequest(source + '?preview=1', 'order-1', 'first');
    expect(first).toBe(source + '?preview=1&imageRetry=first');
    expect(nextReaderImageRequest(first!, 'order-1', 'second')).toBe(source + '?preview=1&imageRetry=second');
    expect(nextReaderImageRequest(source, 'order-1', 'first')).toBe(source + '?imageRetry=first');
  });

  it('never changes another order, a signed URL, or a different resource path', () => {
    expect(nextReaderImageRequest(source, 'order-2', 'first')).toBeNull();
    expect(nextReaderImageRequest('https://example.test' + source + '?token=signature', 'order-1', 'first')).toBeNull();
    expect(nextReaderImageRequest(source + '/%2e%2e/another', 'order-1', 'first')).toBeNull();
    expect(nextReaderImageRequest('/api/dev/local-reader?id=art', 'order-1', 'first')).toBeNull();
  });
});
