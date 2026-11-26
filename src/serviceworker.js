import { cleanupOutdatedCaches, precacheAndRoute } from 'workbox-precaching';

const checklistURL = "./usercontent/data/checklist.json";
const checklistFileName = "checklist.json";

// --- CACHE DEFINITIONS ---
let appCacheNameBase = "static";
let appCacheName = appCacheNameBase + "-v" + import.meta.env.VITE_APP_VERSION;
let userCacheName = "user";
// NEW: Dedicated cache for the critical data file
let dataCacheName = "checklist-data";

let communicationPort;

function isSoftHtmlResponse(response, url = "") {
    const contentType = response?.headers?.get("content-type") || "";
    return contentType.includes("text/html") && !url.toLowerCase().endsWith(".html");
}

function isValidChecklistResponse(response, url = checklistURL) {
    return !!response && response.ok && !isSoftHtmlResponse(response, url);
}

precacheAndRoute(self.__WB_MANIFEST);

// 1. WORKBOX CLEANUP
cleanupOutdatedCaches();

// 2. FORCE IMMEDIATE ACTIVATION
self.addEventListener('install', (event) => {
    self.skipWaiting();
});

// 3. CACHE CLEANUP
self.addEventListener("activate", (event) => {
    event.waitUntil(
        caches.keys().then((cacheNames) => {
            return Promise.all(
                cacheNames.map((cacheName) => {
                    // Only delete old STATIC caches.
                    // Explicitly ignore 'user' and 'checklist-data' caches.
                    if (cacheName.startsWith(appCacheNameBase) && cacheName !== appCacheName) {
                        console.log(`[SW] Deleting old cache: ${cacheName}`);
                        return caches.delete(cacheName);
                    }
                })
            );
        }).then(() => {
            return self.clients.claim();
        })
    );
});

//* Fetch Strategy
self.addEventListener('fetch', function (e) {
    let isChecklistHeadRequest = (e.request.method.toLowerCase() == "head" && e.request.url.toLowerCase().endsWith("/" + checklistFileName));
    let isUpdatePHPRequest = e.request.url.toLowerCase().includes("/update.php");

    // A. Network-Only requests (HEAD checks, PHP scripts)
    if (isChecklistHeadRequest || isUpdatePHPRequest) {
        e.respondWith(fetch(e.request, { cache: "no-cache" }).catch((ex) => {
            return new Response(null, { status: 404, statusText: "Offline" });
        }));
        return;
    }

    // B. Network-Only for Markdown and EML files (User content)
    const isUserMdFile = (
        e.request.url.toLowerCase().includes("/usercontent/") &&
        (e.request.url.toLowerCase().endsWith(".md") || e.request.url.toLowerCase().endsWith(".xml"))
    );
    if (isUserMdFile) {
        e.respondWith(fetch(e.request, { cache: "no-cache" }).catch((ex) => {
            return new Response("", { status: 404 });
        }));
        return;
    }

    // C. STALE-WHILE-REVALIDATE for Checklist.json
    if (e.request.url.toLowerCase().endsWith("/" + checklistFileName)) {
        e.respondWith((async function () {
            const dataCache = await caches.open(dataCacheName);
            const cachedResponse = await dataCache.match(e.request);

            const networkPromise = fetch(e.request).then(networkResponse => {
                if (isValidChecklistResponse(networkResponse, e.request.url)) {
                    dataCache.put(e.request, networkResponse.clone());
                    return networkResponse;
                }
                // Soft 404: server returned HTML instead of JSON — surface a real 404
                // so the app knows the file is absent rather than receiving garbage.
                return new Response(null, { status: 404, statusText: "Not Found" });
            });

            if (cachedResponse) {
                e.waitUntil(networkPromise.catch(() => { }));
                return cachedResponse;
            }

            return networkPromise;
        })());
        return;
    }

    // C2. STALE-WHILE-REVALIDATE for SVG files in usercontent (the maps).
    // Served from the cache straight away, so they work offline, and fetched again
    // in the background so that a replaced file shows up on the next visit.
    const lowerUrl = e.request.url.toLowerCase();
    if (e.request.method === "GET" && lowerUrl.includes("/usercontent/") && !lowerUrl.includes("/usercontent/identity") && lowerUrl.split("?")[0].endsWith(".svg")) {
        e.respondWith((async function () {
            const cache = await caches.open(userCacheName);
            const cached = await cache.match(e.request.url, { ignoreVary: true });
            const refresh = fetch(e.request.url, { cache: "no-cache" }).then(async (response) => {
                if (!response.ok || isSoftHtmlResponse(response, e.request.url)) return null;
                try {
                    await cache.put(e.request.url, response.clone());
                } catch (err) {
                    // e.g. storage full: the map can still be shown this time
                }
                return response;
            });
            if (cached) {
                e.waitUntil(refresh.catch(() => { }));
                return cached;
            }
            return (await refresh.catch(() => null)) || Response.error();
        })());
        return;
    }

    // D. Cache-First Strategy for all other assets (App Shell & Images)
    e.respondWith((async function () {
        // Use URL string + ignoreVary so that request.mode differences
        // (e.g. 'navigate' on Android <object> vs 'same-origin' from CACHE_ASSETS)
        // don't cause a cache miss.
        const r = await caches.match(e.request.url, { ignoreVary: true });
        if (r) { return r; }

        const response = await fetch(e.request).then(function (response) {
            if (!response.ok && response.status != 304) {
                if (communicationPort) communicationPort.postMessage({ type: "FETCHING_RESSOURCE_FAILED" });
                return null;
            }
            return response;
        }).catch(() => null);

        if (!response) return null;

        let cache = null;
        function urlForUserCache(url) {
            const treatedUrl = url.toLowerCase();
            if (treatedUrl.includes("/usercontent/") && treatedUrl.endsWith(".md")) return false;
            if (treatedUrl.includes("/usercontent/") && treatedUrl.endsWith(".xml")) return false; //for eml.xml
            if (treatedUrl.endsWith(".xlsx")) return false; //never cache XLSX files coming thorugh URL
            return treatedUrl.includes("/usercontent/") && !treatedUrl.includes("/usercontent/identity");
        }

        if (urlForUserCache(e.request.url.toLowerCase())) {
            cache = await caches.open(userCacheName);
        } else if (e.request.url.toLowerCase().startsWith(self.location.origin.toLowerCase())) {
            cache = await caches.open(appCacheName);
        }

        if (cache !== null && response.status == 200 && e.request.method.toLowerCase() === "get") {
            cache.put(e.request, response.clone());
        }

        return response;
    })());
});

// Update function - fetches fresh checklist data and saves it to the dedicated cache.
// Returns a Promise that resolves when the cache write is complete (or rejects on failure),
// so callers can wait before notifying the app that new data is ready.
async function refreshCachedChecklistData() {
    const dataRequest = new Request(checklistURL, {
        method: 'GET',
        cache: "reload"
    });
    const response = await fetch(dataRequest);
    if (!isValidChecklistResponse(response, dataRequest.url)) {
        throw new Error(`[SW] Invalid checklist response (${response?.status ?? "no response"})`);
    }
    const cache = await caches.open(dataCacheName);
    await cache.put(dataRequest.clone(), response.clone());
}

self.addEventListener('message', function (message) {
    if (message.data && message.data.type === 'PORT_INITIALIZATION') {
        communicationPort = message.ports[0];
        communicationPort.onmessage = function (portEvent) {
            handleAppMessage(portEvent.data);
        };
        communicationPort.postMessage({ type: 'PORT_INITIALIZED' });
    } else {
        handleAppMessage(message.data);
    }
});

async function handleAppMessage(message) {
    if (message.type == "UPDATE_CHECKLIST_DATA") {
        try {
            await refreshCachedChecklistData();
        } catch (err) {
            console.log("[SW] Could not update checklist data. Fetch or cache write failed.", err);
            if (communicationPort) {
                communicationPort.postMessage({ type: 'CHECKLIST_UPDATE_FAILED' });
            }
            return;
        }
        if (communicationPort) {
            communicationPort.postMessage({
                type: 'CHECKLIST_UPDATED',
                updateMeta: message.updateMeta
            });
        }
    }
    else if (message.type == "SKIP_WAITING") {
        self.skipWaiting();
    }
    else if (message.type === "CACHE_ASSETS" && Array.isArray(message.assets)) {
        // The app's own folder (where this file lives), not the site root: the app may be hosted in a sub-folder.
        const appBase = new URL('./', self.location.href).href;
        const checkInternetConnection = async () => {
            if (!navigator.onLine) return false;
            try {
                const response = await fetch(appBase, { method: 'HEAD', cache: 'no-store' });
                return response.ok;
            } catch (error) {
                return false;
            }
        };

        (async () => {
            const isOnline = await checkInternetConnection();
            if (!isOnline) {
                return;
            }

            try {
                // We still use userCacheName for images/assets
                const cache = await caches.open(userCacheName);
                const assets = message.assets || [];
                const assetMap = new Map();
                assets.forEach(asset => {
                    try {
                        const absUrl = new URL(asset, appBase).href;
                        assetMap.set(absUrl, asset);
                    } catch (e) {
                        console.warn("[SW] Skipping invalid URL:", asset);
                    }
                });

                const cachedRequests = await cache.keys();
                for (const request of cachedRequests) {
                    if (!assetMap.has(request.url)) {
                        await cache.delete(request);
                    }
                }

                // Fetch missing assets...
                const missingAssets = [];
                for (const absUrl of assetMap.keys()) {
                    // Check specific user cache first
                    const match = await cache.match(absUrl);
                    if (!match) {
                        missingAssets.push(absUrl);
                    }
                }

                if (missingAssets.length > 0) {
                    await Promise.all(missingAssets.map(async (url) => {
                        try {
                            const req = new Request(url, {
                                mode: 'same-origin',      // not a navigation
                                credentials: 'same-origin'
                            });
                            const res = await fetch(req);

                            if (res.ok) {
                                const contentType = res.headers.get('content-type') || '';
                                if (contentType.includes('text/html') && !url.endsWith('.html')) {
                                    console.warn(`[SW] Soft 404 for ${url}, skipping.`);
                                    return;
                                }
                                await cache.put(req, res);
                            }
                        } catch (error) {
                            console.warn(`[SW] Network error for ${url}`, error);
                        }
                    }));
                }
            } catch (error) {
                console.error("[SW] Critical error during asset caching:", error);
            }
        })();
    }
}
