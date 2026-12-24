// Affiche les notifications demandées avec « Me prévenir ». Ne garde aucune copie de la page et ne lit rien d'autre.
const PAGE = new URL('./', self.location).href;
const SERVICE = new URL(self.location).searchParams.get('s');

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

// un message reçu s'affiche toujours : sinon Safari coupe les notifications du site
self.addEventListener('push', e => {
  let n = {};
  try { n = e.data.json().notification || {}; } catch {}
  e.waitUntil(self.registration.showNotification(n.title || 'Runs virtuels', {
    body: n.body || 'Du nouveau sur la page.', icon: 'icone-192.png', badge: 'badge.png', lang: 'fr', tag: n.tag || 'runs', renotify: true,
  }));
});

// un appui ouvre la page, ou revient dessus : le run à valider y est tout en haut
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(l => {
    const c = l.find(x => x.url.startsWith(PAGE));
    return c ? c.focus() : self.clients.openWindow(PAGE);
  }));
});

// le navigateur a changé l'adresse d'envoi : le service garde les mêmes choix
self.addEventListener('pushsubscriptionchange', e => {
  if (!SERVICE) return;
  e.waitUntil((async () => {
    const vieux = e.oldSubscription, cle = vieux?.options?.applicationServerKey;
    const s = e.newSubscription || (cle && await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: cle }));
    if (!s) return;
    const b64 = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    await fetch(SERVICE + '/abonnement', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ endpoint: s.endpoint, p256dh: b64(s.getKey('p256dh')), auth: b64(s.getKey('auth')), ancien: vieux?.endpoint ?? null, reprise: true }) });
  })());
});
