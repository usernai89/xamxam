// XamXam : fonctionnement hors ligne.
// Changer VERSION à chaque mise à jour de l'appli pour rafraîchir le cache.
const VERSION = 'xamxam-v130';
// Ces caches-là sont gardés d'une version à l'autre : les bibliothèques (lecture des PDF et des photos, environ 10 Mo)
// et les polices ne sont pas retéléchargées à chaque mise à jour.
const LIB = 'xamxam-lib-1', FONTS = 'xamxam-fonts-1', SHARE = 'xamxam-share', LESSONS = 'xamxam-internat-2';
// Cartes des cours : gardées d'une version à l'autre, pour réviser sans connexion et sans retélécharger.
const CARDS = 'xamxam-cards-1';
// Photos de l'examen clinique : gardées sur l'appareil après la première ouverture, d'une version à l'autre.
const MEDIA = 'xamxam-media-1';
const KEEP = [VERSION, LIB, FONTS, SHARE, LESSONS, MEDIA, CARDS];
const SHELL = [
  './',
  'index.html',
  'manifest.webmanifest',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-512-maskable.png',
  'icons/apple-touch-icon.png'
];
const isFont = u => u.hostname === 'fonts.googleapis.com' || u.hostname === 'fonts.gstatic.com';
const isLib = u => u.origin === self.location.origin && u.pathname.includes('/lib/');
const isCards = u => u.origin === self.location.origin && u.pathname.includes('/cours/cartes/');

// À l'installation, les fichiers sont pris sur le serveur (pas dans le cache du navigateur, qui peut garder
// l'ancienne version quelques minutes) : la version gardée pour le hors ligne est bien la nouvelle.
self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) {
      if (KEEP.includes(k) || k.startsWith('aplomb-')) continue;
      try { // on récupère les bibliothèques et les polices des anciennes versions avant de les effacer
        const old = await caches.open(k);
        for (const req of await old.keys()) {
          const u = new URL(req.url);
          const to = isFont(u) ? FONTS : isLib(u) ? LIB : isCards(u) ? CARDS : null;
          if (!to) continue;
          const res = await old.match(req);
          if (res) await (await caches.open(to)).put(req, res);
        }
      } catch (err) {}
      await caches.delete(k);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', e => {
  const req = e.request;
  const url = new URL(req.url);
  // L'appli Aplomb (dossier aplomb/) a son propre fonctionnement hors ligne : on n'y touche pas.
  if (url.origin === self.location.origin && url.pathname.includes('/aplomb/')) return;
  // Partagé vers XamXam depuis une autre appli (WhatsApp, Drive, Fichiers…) : fichiers, texte ou lien.
  // On les garde, puis on ouvre l'appli, qui demande la matière, la leçon et ce qu'il faut en faire.
  if (req.method === 'POST' && url.pathname.endsWith('/share-target')) {
    e.respondWith((async () => {
      try {
        const fd = await req.formData();
        const files = fd.getAll('file').filter(f => f && typeof f === 'object' && f.size > 0).slice(0, 20);
        const c = await caches.open(SHARE);
        for (const k of await c.keys()) await c.delete(k);
        for (let i = 0; i < files.length; i++) await c.put('shared-file-' + i, new Response(files[i]));
        const meta = { at: Date.now(), title: String(fd.get('title') || ''), text: String(fd.get('text') || ''), url: String(fd.get('url') || ''),
          files: files.map((f, i) => ({ name: f.name || ('Fichier ' + (i + 1)), type: f.type || '' })) };
        await c.put('shared-meta', new Response(JSON.stringify(meta), { headers: { 'Content-Type': 'application/json' } }));
      } catch (err) {}
      return Response.redirect(new URL('./?shared=1', self.registration.scope).href, 303);
    })());
    return;
  }
  if (req.method !== 'GET') return;

  // Page de l'appli : réseau d'abord pour avoir la dernière version, mais sans attendre plus de 3 secondes.
  // Réseau lent ou absent : on ouvre la version gardée sur l'appareil.
  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      const cache = await caches.open(VERSION);
      const net = fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' }).then(res => {
        if (res.ok && !res.redirected && new URL(res.url).origin === self.location.origin) cache.put('index.html', res.clone());
        return res;
      });
      try {
        return await Promise.race([net, new Promise((_, no) => setTimeout(() => no(new Error('lent')), 3000))]);
      } catch (err) {
        const hit = await cache.match('index.html');
        if (hit) { net.catch(() => {}); return hit; }
        return net;
      }
    })());
    return;
  }

  // Fichiers de l'appli, bibliothèques et polices : cache d'abord, puis réseau.
  const sameOrigin = url.origin === self.location.origin;
  if (!sameOrigin && !isFont(url)) return;
  // Leçons d'internat : la version gardée s'affiche tout de suite, et elle est rafraîchie en arrière-plan.
  if (url.pathname.includes('/internat/')) {
    e.respondWith((async () => {
      const cache = await caches.open(LESSONS);
      const hit = await cache.match(req);
      const net = fetch(req).then(res => { if (res.ok) cache.put(req, res.clone()); return res; });
      if (hit) { net.catch(() => {}); return hit; }
      return net;
    })());
    return;
  }
  // Cartes des cours : la version gardée s'affiche tout de suite (même sans réseau), et elle est
  // rafraîchie en arrière-plan pour la prochaine fois.
  if (isCards(url)) {
    e.respondWith((async () => {
      const cache = await caches.open(CARDS);
      const hit = await cache.match(req);
      const net = fetch(req).then(res => { if (res.ok) cache.put(req, res.clone()); return res; });
      if (hit) { net.catch(() => {}); return hit; }
      return net;
    })());
    return;
  }
  // Examen clinique : les vidéos se lisent directement depuis le serveur (lecture par morceaux) ;
  // les photos sont gardées dans leur propre cache, qui survit aux mises à jour de l'appli.
  if (url.pathname.includes('/media/')) {
    if (req.headers.has('range') || /\.(mp4|webm)$/i.test(url.pathname)) return;
    e.respondWith((async () => {
      const cache = await caches.open(MEDIA);
      const hit = await cache.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok && res.status === 200) cache.put(req, res.clone());
      return res;
    })());
    return;
  }
  const name = isFont(url) ? FONTS : isLib(url) ? LIB : VERSION;
  e.respondWith(
    caches.match(req).then(hit => hit || fetch(req).then(res => {
      if (res.ok || res.type === 'opaque') { const copy = res.clone(); caches.open(name).then(c => c.put(req, copy)); }
      return res;
    }))
  );
});
