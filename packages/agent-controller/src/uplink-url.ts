/** The Relay's Host WebSocket address for the origin a Host is paired with. */
export function uplinkUrl(value: string): string {
  const url = new URL(value);
  if (!['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol)) throw new Error('Agent Host server URL is invalid.');
  url.protocol = url.protocol === 'https:' || url.protocol === 'wss:' ? 'wss:' : 'ws:';
  url.pathname = '/ws/remote-host'; url.search = ''; url.hash = '';
  return url.href;
}
