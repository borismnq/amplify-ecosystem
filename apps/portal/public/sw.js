/* Solo se almacenan archivos estáticos del portal. Las respuestas de la API nunca se guardan. */
const PREFIX = "amplify-portal-static-";
const CACHE = PREFIX + "v2";
const SHELL = "/index.html";
const PUBLIC_FILES = [
  "/manifest.webmanifest",
  "/favicon.svg",
  "/icon-192.png",
  "/icon-512.png",
  "/apple-touch-icon.png",
];

function isApi(path) {
  return path === "/api" || path.startsWith("/api/") || path === "/v1" || path.startsWith("/v1/");
}

function isStatic(path) {
  if (isApi(path)) return false;
  return PUBLIC_FILES.includes(path) ||
    (path.startsWith("/assets/") && /\.(js|css|png|svg|jpg|jpeg|webp|gif|ico|woff2?|ttf)$/i.test(path));
}

function validAsset(path, response) {
  if (!response || !response.ok || response.type !== "basic" || response.redirected) return false;
  const type = (response.headers.get("content-type") || "").toLowerCase();
  if (path.endsWith(".js")) return type.includes("javascript") || type.includes("ecmascript");
  if (path.endsWith(".css")) return type.includes("text/css");
  if (path.endsWith(".webmanifest")) return type.includes("manifest") || type.includes("json");
  if (/\.(woff2?|ttf)$/.test(path)) return type.includes("font") || type.includes("application/octet-stream");
  return type.startsWith("image/");
}

function discover(text, base) {
  const found = new Set();
  const pattern = /["'`(]([^"'`()\s<>]+\.(?:js|css|png|svg|jpg|jpeg|webp|gif|woff2?|ttf))["'`)]/g;
  let match;
  while ((match = pattern.exec(text)) !== null) {
    try {
        const ref = match[1];
        const url = new URL(ref.startsWith("assets/") ? "/" + ref : ref, base);
      if (url.origin === self.location.origin && isStatic(url.pathname)) found.add(url.pathname);
    } catch {
      // Ignorar referencias que no sean URL válidas.
    }
  }
  // Vite también incluye rutas relativas a la raíz dentro de sus mapas de dependencias.
  const vite = /["'`](assets\/[^"'`\s]+\.(?:js|css|png|svg|webp|woff2?))["'`]/g;
  while ((match = vite.exec(text)) !== null) {
    const path = "/" + match[1];
    if (isStatic(path)) found.add(path);
  }
  return found;
}

let refreshing = null;

async function refreshShell(response) {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    const shell = response || await fetch("/", { cache: "no-cache" });
    if (!shell.ok || shell.type !== "basic" || !(shell.headers.get("content-type") || "").includes("text/html")) {
      throw new Error("No se pudo cargar el portal.");
    }
    const html = await shell.clone().text();
    const cache = await caches.open(CACHE);
    const queue = [...discover(html, self.location.origin + "/"), ...PUBLIC_FILES];
    const seen = new Set();

    while (queue.length) {
      const path = queue.shift();
      if (seen.has(path)) continue;
      seen.add(path);
      let asset = path.startsWith("/assets/") ? await cache.match(path) : null;
      if (!asset) {
        asset = await fetch(path, { cache: "no-cache" });
        if (!validAsset(path, asset)) throw new Error("No se pudo cargar un archivo estático.");
        await cache.put(path, asset.clone());
      }
      if (path.startsWith("/assets/") && /\.(js|css)$/.test(path)) {
        const text = await asset.text();
        for (const child of discover(text, self.location.origin + path)) {
          if (!seen.has(child)) queue.push(child);
        }
      }
    }

    // Guardar la página solo cuando todos sus archivos estén disponibles.
    await cache.put(SHELL, new Response(html, {
      status: 200,
      headers: { "Content-Type": "text/html; charset=utf-8" },
    }));
    for (const request of await cache.keys()) {
      const path = new URL(request.url).pathname;
      if (path.startsWith("/assets/") && !seen.has(path)) await cache.delete(request);
    }
  })();
  try {
    await refreshing;
  } finally {
    refreshing = null;
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(refreshShell().then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith(PREFIX) && key !== CACHE) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

async function navigate(event) {
  try {
    const response = await fetch(event.request);
    if (response.ok && response.type === "basic" &&
        (response.headers.get("content-type") || "").includes("text/html")) {
      event.waitUntil(refreshShell(response.clone()).catch(() => {}));
      return response;
    }
    if (response.status < 500) return response;
    const cached = await (await caches.open(CACHE)).match(SHELL);
    return cached || response;
  } catch {
    const cached = await (await caches.open(CACHE)).match(SHELL);
    return cached || new Response("Sin conexión. Conéctate a internet para abrir el portal.", {
      status: 503,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }
}

async function staticAsset(event, path) {
  const cache = await caches.open(CACHE);
  if (path.startsWith("/assets/")) {
    const cached = await cache.match(path);
    if (cached) return cached;
  }
  try {
    const response = await fetch(event.request);
    if (validAsset(path, response)) {
      event.waitUntil(cache.put(path, response.clone()));
      return response;
    }
    return response;
  } catch {
    const cached = await cache.match(path);
    if (cached) return cached;
    return new Response("", { status: 503 });
  }
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || isApi(url.pathname)) return;

  if (request.mode === "navigate") {
    // No interceptar descargas ni otros archivos; solo rutas de la aplicación.
    if (url.pathname === "/" || url.pathname === SHELL || !url.pathname.split("/").pop().includes(".")) {
      event.respondWith(navigate(event));
    }
    return;
  }
  if (isStatic(url.pathname)) event.respondWith(staticAsset(event, url.pathname));
});
