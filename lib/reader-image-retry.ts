/** Refresh the transport request only for the current book's private image endpoint. */
export function nextReaderImageRequest(currentUrl: string, bookId: string, nonce: string): string | null {
  const assetPath = '/api/engine-site/v1/books/' + encodeURIComponent(bookId) + '/assets/';
  if (!currentUrl.startsWith(assetPath)) return null;
  const url = new URL(currentUrl, 'https://reader.invalid');
  const rawPath = currentUrl.split(/[?#]/, 1)[0];
  const assetId = rawPath.slice(assetPath.length);
  if (url.pathname !== rawPath || !/^[a-zA-Z0-9_-]+$/.test(assetId)) return null;
  url.searchParams.set('imageRetry', nonce);
  return url.pathname + url.search + url.hash;
}
