export function downloadUrl(path: string) {
  const url = new URL(path, window.location.origin);
  url.searchParams.set('download', '1');
  return url.href;
}
