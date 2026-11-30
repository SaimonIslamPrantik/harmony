let tokensByDrive = {};

const swBasePath = new URL('./', self.location.href).pathname;
const streamPrefix = `${swBasePath}drive-stream/`;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('message', (event) => {
  if (event.data?.type === 'SET_DRIVE_TOKENS') {
    tokensByDrive = { ...tokensByDrive, ...(event.data.tokens || {}) };
  }
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (!url.pathname.startsWith(streamPrefix)) return;

  // Format: <base>/drive-stream/<driveAccountId>/<driveFileId>
  const remainder = url.pathname.slice(streamPrefix.length);
  const parts = remainder.split('/').filter(Boolean);
  const driveId = parts[0];
  const fileId = parts[1];
  const token = tokensByDrive[driveId];

  if (!driveId || !fileId || !token) {
    event.respondWith(new Response('Missing Drive token', { status: 401 }));
    return;
  }

  const headers = new Headers({
    Authorization: `Bearer ${token}`,
  });

  const range = event.request.headers.get('Range');
  if (range) headers.set('Range', range);

  event.respondWith(
    fetch(`https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`, {
      headers,
      mode: 'cors',
    })
  );
});
