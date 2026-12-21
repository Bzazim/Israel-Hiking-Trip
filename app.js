// Installable app: register the service worker when served from the web (not from a local file).
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  // The map library is now checked against a known fingerprint (integrity). A copy that an older version of the app saved on
  // this device cannot be checked, so the browser refuses it once. Then: install the new service worker (it clears the old
  // copies) and reload one time.
  if (typeof L === 'undefined' && navigator.serviceWorker.controller) {
    let again = false;
    try { again = sessionStorage.getItem('ihk-lib-retry') === '1'; sessionStorage.setItem('ihk-lib-retry', '1'); } catch (e) { again = true; }
    if (!again) {
      navigator.serviceWorker.addEventListener('controllerchange', () => location.reload());
      navigator.serviceWorker.register('sw.js').then((r) => r.update()).catch(() => location.reload());
    }
  } else {
    try { sessionStorage.removeItem('ihk-lib-retry'); } catch (e) {}
    window.addEventListener('load', () => { navigator.serviceWorker.register('sw.js').catch(() => {}); });
  }
}

(function () {
  'use strict';
  // Shown every time the app opens, unless the user hid this version of the message.
  const dlg = document.getElementById('news'), ver = dlg.dataset.version;
  let hidden = null;
  try { hidden = localStorage.getItem('ihk-news-hidden'); } catch (e) {}
  if (hidden === ver || typeof dlg.showModal !== 'function') return;
  dlg.addEventListener('close', () => {
    try {
      if (document.getElementById('news-hide').checked) localStorage.setItem('ihk-news-hidden', ver);
      else localStorage.removeItem('ihk-news-hidden');
    } catch (e) {}
  });
  document.getElementById('news-ok').addEventListener('click', () => dlg.close());
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); }); // tap outside the box
  dlg.showModal();
  document.getElementById('news-ok').focus();
})();

(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);

  // ---------- Toast ----------
  let toastTimer;
  function toast(msg) {
    const el = $('toast');
    el.style.bottom = 'calc(' + ($('sheet').offsetHeight + 14) + 'px + env(safe-area-inset-bottom, 0px))';
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 3500);
  }
  // A persistent explanation instead of a silent grey map.
  function showBanner() {
    $('banner-text').textContent = navigator.onLine === false
      ? 'אין חיבור לאינטרנט כרגע. המפה תיטען כשהחיבור יחזור.'
      : 'האפליקציה מורידה את המפות מהאינטרנט. אם פתחת את הקובץ בתוך אפליקציית Claude, התצוגה המקדימה שם חוסמת את ההורדה. פתח את הקובץ בדפדפן כמו Chrome או Safari, או מקישור באינטרנט.';
    $('banner').hidden = false;
  }
  const hideBanner = () => { $('banner').hidden = true; };
  if (!window.L) { showBanner(); return; }

  // ---------- Storage ----------
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  };
  const settings = Object.assign({
    map: null, hiking: true, mtb: false, places: true, roads: true, tracks: true, views: true,
    decl: 5, coordFmt: 'itm', tab: 'map', open: true, view: null
  }, store.get('ihk-settings', {}));
  if (!settings.itm) { settings.coordFmt = 'itm'; settings.itm = true; } // the Israel grid is now the default, once for everyone
  if (!['hiking', 'topo', 'aerial'].includes(settings.map)) settings.map = settings.base === 'aerial' ? 'aerial' : 'hiking';
  ['base', 'blend', 'topoSrc'].forEach((k) => delete settings[k]);
  const saveSettings = () => store.set('ihk-settings', settings);

  // ---------- Geometry and formatting ----------
  const D2R = Math.PI / 180;

  // Transverse Mercator on the ellipsoid and grid given in P (angles in radians).
  function tm(phi, lam, P) {
    const a = 6378137, e2 = P.e2, ep2 = e2 / (1 - e2), e4 = e2 * e2, e6 = e4 * e2;
    const k0 = P.k0, phi0 = P.phi0, lam0 = P.lam0;
    const M = (p) => a * ((1 - e2 / 4 - 3 * e4 / 64 - 5 * e6 / 256) * p
      - (3 * e2 / 8 + 3 * e4 / 32 + 45 * e6 / 1024) * Math.sin(2 * p)
      + (15 * e4 / 256 + 45 * e6 / 1024) * Math.sin(4 * p)
      - (35 * e6 / 3072) * Math.sin(6 * p));
    const s = Math.sin(phi), c = Math.cos(phi), t = Math.tan(phi);
    const N = a / Math.sqrt(1 - e2 * s * s), T = t * t, C = ep2 * c * c, A = (lam - lam0) * c;
    const x = k0 * N * (A + (1 - T + C) * A ** 3 / 6 + (5 - 18 * T + T * T + 72 * C - 58 * ep2) * A ** 5 / 120);
    const y = k0 * (M(phi) - M(phi0) + N * t * (A * A / 2 + (5 - T + 9 * C + 4 * C * C) * A ** 4 / 24
      + (61 - 58 * T + T * T + 600 * C - 330 * ep2) * A ** 6 / 720));
    return { e: P.fe + x, n: P.fn + y };
  }
  // Israeli Transverse Mercator (EPSG:2039): WGS84 -> Israel 1993 datum shift, then TM on GRS80.
  // The shift is EPSG:9676 "Israel 1993 to WGS 84 (2)", 7 parameters from the Survey of Israel, accurate to
  // ~0.5 m; EPSG says to use it rather than the older 3-parameter shift (EPSG:1073: -48, 55, 52), which this
  // app used before and which put every ITM value ~10 m off. Checked against PROJ 9 at 16 points from the
  // Hermon to Eilat: agrees to within 1 cm.
  const ITM = { e2: 0.00669438002290, k0: 1.0000067, phi0: 31.7343936111111 * D2R, lam0: 35.2045169444444 * D2R, fe: 219529.584, fn: 626907.390 };
  const WGS_E2 = 0.00669437999014;
  // EPSG:9676, Israel 1993 -> WGS 84, coordinate frame rotation: translations (m), rotations (arc-seconds), scale (ppm).
  const IL93 = { tx: 23.772, ty: 17.49, tz: 17.859, rx: 0.3132, ry: 1.85274, rz: -1.67299, ds: -5.4262 };
  function toItm(lat, lon) {
    const e2W = WGS_E2, a = 6378137, e2 = ITM.e2;
    let phi = lat * D2R, lam = lon * D2R, s = Math.sin(phi), N = a / Math.sqrt(1 - e2W * s * s);
    const Xw = N * Math.cos(phi) * Math.cos(lam), Yw = N * Math.cos(phi) * Math.sin(lam), Zw = N * (1 - e2W) * s;
    // The transformation runs Israel 1993 -> WGS 84 as  W = T + (1 + ds) R I,  with R = [[1, rz, -ry], [-rz, 1, rx], [ry, -rx, 1]];
    // here it is undone:  I = R^T (W - T) / (1 + ds), as PROJ does.
    const as = D2R / 3600, rx = IL93.rx * as, ry = IL93.ry * as, rz = IL93.rz * as, k = 1 + IL93.ds * 1e-6;
    const u = (Xw - IL93.tx) / k, v = (Yw - IL93.ty) / k, w = (Zw - IL93.tz) / k;
    const X = u - rz * v + ry * w, Y = rz * u + v - rx * w, Z = -ry * u + rx * v + w;
    lam = Math.atan2(Y, X);
    const p = Math.hypot(X, Y);
    phi = Math.atan2(Z, p * (1 - e2));
    for (let i = 0; i < 6; i++) { s = Math.sin(phi); N = a / Math.sqrt(1 - e2 * s * s); phi = Math.atan2(Z + e2 * N * s, p); }
    return tm(phi, lam, ITM);
  }
  // UTM on WGS84. Israel lies in zone 36 (30°-36°E), latitude bands R (south of 32°N) and S.
  const utmZone = (lon) => Math.min(60, Math.max(1, Math.floor((lon + 180) / 6) + 1));
  const utmBand = (lat) => 'CDEFGHJKLMNPQRSTUVWX'[Math.min(19, Math.max(0, Math.floor((lat + 80) / 8)))];
  function toUtm(lat, lon, zone) {
    zone = zone || utmZone(lon);
    const p = tm(lat * D2R, lon * D2R, { e2: WGS_E2, k0: 0.9996, phi0: 0, lam0: (zone * 6 - 183) * D2R, fe: 500000, fn: lat < 0 ? 10000000 : 0 });
    return { e: p.e, n: p.n, zone, band: utmBand(lat) };
  }
  // Grid -> WGS84 by Newton's method on the forward formula, so both directions always agree.
  function fromGrid(fwd, e, n, lat, lon) {
    for (let i = 0; i < 10; i++) {
      const p = fwd(lat, lon), h = 1e-5, pa = fwd(lat + h, lon), po = fwd(lat, lon + h);
      const a = (pa.e - p.e) / h, b = (po.e - p.e) / h, c = (pa.n - p.n) / h, d = (po.n - p.n) / h;
      const de = e - p.e, dn = n - p.n, det = a * d - b * c;
      if (!isFinite(det) || det === 0) return null;
      lat += (d * de - b * dn) / det;
      lon += (a * dn - c * de) / det;
      if (Math.abs(de) + Math.abs(dn) < 0.001) break;
    }
    return isFinite(lat) && isFinite(lon) && Math.abs(lat) < 85 ? L.latLng(lat, lon) : null;
  }
  function bearing(a, b) {
    const p1 = a.lat * D2R, p2 = b.lat * D2R, dl = (b.lng - a.lng) * D2R;
    const y = Math.sin(dl) * Math.cos(p2);
    const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
    return (Math.atan2(y, x) / D2R + 360) % 360;
  }
  const pad = (n, w) => String(n).padStart(w, '0');
  const norm = (d) => ((d % 360) + 360) % 360;
  const fmtDeg = (d) => pad(Math.round(norm(d)) % 360, 3) + '°';
  const fmtMils = (d) => pad(Math.round(norm(d) * 6400 / 360) % 6400, 4);
  function fmtDist(m) {
    if (m < 1000) return Math.round(m) + ' מ׳';
    return (m / 1000).toFixed(m < 10000 ? 2 : 1) + ' ק״מ';
  }
  function fmtWalk(m) {
    const mins = Math.round(m / 1000 / 4 * 60);
    if (mins < 1) return '';
    const h = Math.floor(mins / 60), mm = mins % 60;
    const t = h && mm ? h + ' ש׳ ו־' + mm + ' דק׳' : h ? h + ' ש׳' : mm + ' דק׳';
    return 'כ־' + t + ' הליכה';
  }
  function fmtClock(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    return Math.floor(s / 3600) + ':' + pad(Math.floor(s / 60) % 60, 2) + ':' + pad(s % 60, 2);
  }
  const COORD_NAME = { itm: 'רשת ישראל', utm: 'UTM', wgs: 'WGS84' };
  const COORD_NEXT = { itm: 'utm', utm: 'wgs', wgs: 'itm' };
  // Plain text, as typed into the search box (and copied): easting first in both grids, latitude first in degrees.
  function fmtCoord(lat, lng, kind) {
    if (kind === 'wgs') return lat.toFixed(5) + ', ' + lng.toFixed(5);
    if (kind === 'utm') {
      const u = toUtm(lat, lng);
      return u.zone + u.band + ' ' + Math.round(u.e) + ' ' + Math.round(u.n);
    }
    const p = toItm(lat, lng);
    return Math.round(p.e) + '/' + Math.round(p.n);
  }
  // The same with each number named (E easting, N northing; N latitude, E longitude), for the map readout.
  function coordHtml(lat, lng, kind) {
    const ax = (k, v) => '<i>' + k + '</i>' + v;
    if (kind === 'wgs') return ax('N', lat.toFixed(5) + '°') + ' ' + ax('E', lng.toFixed(5) + '°');
    if (kind === 'utm') {
      const u = toUtm(lat, lng);
      return u.zone + u.band + ' ' + ax('E', Math.round(u.e)) + ' ' + ax('N', Math.round(u.n));
    }
    const p = toItm(lat, lng);
    return ax('E', Math.round(p.e)) + ' ' + ax('N', Math.round(p.n));
  }
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch (e) { /* older browsers, or no permission */ }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
    document.body.append(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e) {}
    ta.remove();
    return ok;
  }
  function pathLen(list) {
    let d = 0;
    for (let i = 1; i < list.length; i++) d += map.distance(list[i - 1], list[i]);
    return d;
  }
  function labelIcon(html, extra) {
    return L.divIcon({ className: 'map-label', html: '<div class="lbl ' + (extra || '') + '">' + html + '</div>', iconSize: [0, 0] });
  }
  const passive = { interactive: false, keyboard: false };

  // ---------- Map and layers ----------
  const ISRAEL = [[29.45, 34.25], [33.35, 35.9]];
  const LIMITS = L.latLngBounds([[29.2, 33.95], [33.6, 36.1]]);
  // leaflet-rotate adds map rotation; without it the map simply stays north-up.
  const ROT_LIB = typeof L.Map.prototype.setBearing === 'function';
  const map = L.map('map', {
    zoomControl: false, attributionControl: false, minZoom: 7, maxZoom: 19,
    rotate: ROT_LIB, rotateControl: false, touchRotate: ROT_LIB, shiftKeyRotate: ROT_LIB, bearing: 0
  });
  const canRotate = ROT_LIB && !!map._rotate && L.Browser.any3d;
  let v3 = null, in3d = false; // the 3D view (MapLibre map) while it is open; see "3D terrain view" below
  let svPick = false;          // street view is open: a tap on the map chooses its place; see "Street view" below
  // Keep the map over Israel. Leaflet's own maxBounds limit breaks on a rotated map: after a pinch, the next
  // drag could throw the view tens of kilometres away, again and again. So the centre is brought back
  // inside the area after each move instead.
  map.on('moveend', () => {
    const c = map.getCenter();
    if (LIMITS.contains(c)) return;
    const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
    map.panTo([clamp(c.lat, LIMITS.getSouth(), LIMITS.getNorth()), clamp(c.lng, LIMITS.getWest(), LIMITS.getEast())]);
  });
  // leaflet-rotate redraws line layers (routes, measurements, trails) whenever the map turns. A two-finger
  // pinch nearly always turns it a little, and that redraw mixed the pinch's new zoom with lines still drawn
  // for the old one, so lines slid away until the fingers lifted. Skip it while a pinch or zoom is under way:
  // the pane itself turns with the map, and the redraw at the end of the gesture puts everything in place.
  // Patched before any line layer is added, since each renderer reads its events when added.
  if (canRotate) {
    const rendererEvents = L.Renderer.prototype.getEvents;
    L.Renderer.include({
      getEvents() { return L.extend(rendererEvents.call(this), { rotate: this._onMapRotate }); },
      _onMapRotate() {
        const m = this._map, g = m.touchGestures;
        if (m._animatingZoom || (g && g._zooming)) return;
        this._update();
      }
    });
  }
  // Panes that turn with the map go in the rotating pane; marker panes stay upright.
  const addPane = (name, z, upright) => {
    const parent = canRotate ? map.getPane(upright ? 'norotatePane' : 'rotatePane') : undefined;
    const p = map.createPane(name, parent);
    p.style.zIndex = z;
    return p;
  };
  L.control.zoom({ position: 'topleft', zoomInTitle: 'התקרבות', zoomOutTitle: 'התרחקות' }).addTo(map);
  const attribution = L.control.attribution({ position: 'topright', prefix: '<a href="https://leafletjs.com">Leaflet</a>' }).addTo(map);
  // The search box and compass sit just below the credits line, however many lines it wraps to.
  const fitAttr = () => document.documentElement.style.setProperty('--attr-h', attribution.getContainer().offsetHeight + 'px');
  if ('ResizeObserver' in window) new ResizeObserver(fitAttr).observe(attribution.getContainer());
  fitAttr();
  L.control.scale({ position: 'bottomleft', imperial: false, maxWidth: 110 }).addTo(map);
  addPane('contours', 260);
  addPane('roadTiles', 335);
  addPane('roads', 340);
  addPane('labels', 370, true);
  addPane('mask', 380);

  // Everything outside Israel, the Golan and Judea & Samaria is covered; the sea to the west stays open.
  // The outline sits ~0.5-1.5 km outside the land border so trails along the border are never hidden.
  const VISIBLE_AREA = [[33.11,34.6],[33.103,35.104],[33.1,35.17],[33.102,35.23],[33.113,35.285],[33.101,35.33],[33.098,35.4],[33.103,35.45],[33.11,35.505],[33.135,35.545],[33.2,35.528],[33.245,35.533],[33.268,35.555],[33.293,35.568],[33.296,35.585],[33.282,35.605],[33.283,35.632],[33.305,35.68],[33.33,35.735],[33.348,35.79],[33.315,35.815],[33.275,35.8],[33.2,35.81],[33.13,35.825],[33.05,35.865],[32.95,35.88],[32.85,35.885],[32.76,35.88],[32.715,35.875],[32.705,35.8],[32.69,35.74],[32.672,35.67],[32.655,35.62],[32.63,35.58],[32.5,35.59],[32.35,35.58],[32.2,35.575],[32.05,35.565],[31.9,35.565],[31.76,35.58],[31.55,35.565],[31.35,35.545],[31.15,35.51],[30.95,35.415],[30.8,35.355],[30.62,35.275],[30.45,35.215],[30.25,35.175],[30.05,35.125],[29.85,35.075],[29.65,35.015],[29.555,34.988],[29.5,34.965],[29.487,34.896],[29.585,34.858],[29.66,34.845],[30.88,34.385],[31.218,34.258],[31.255,34.305],[31.315,34.36],[31.38,34.383],[31.43,34.43],[31.475,34.48],[31.525,34.528],[31.55,34.545],[31.575,34.525],[31.59,34.487],[31.62,34.2]];
  const mask = L.polygon([[[24, 28], [39, 28], [39, 43], [24, 43]], VISIBLE_AREA], {
    pane: 'mask', stroke: false, fillOpacity: .88, interactive: false, fillColor: '#E6E9E2'
  }).addTo(map);
  const paintMask = () => mask.setStyle({ fillColor: getComputedStyle(document.documentElement).getPropertyValue('--mask').trim() || '#E6E9E2' });
  paintMask();
  if (window.matchMedia) {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    if (mq.addEventListener) mq.addEventListener('change', paintMask);
  }

  // ---------- Contour lines and sea, drawn in the browser from open elevation data ----------
  // Main source: Mapterhorn, Copernicus GLO-30 (the most accurate free global elevation model),
  // 512 px Terrarium tiles up to zoom 12. Backup: AWS Terrain Tiles (SRTM). Height = R*256 + G + B/256 - 32768.
  const MTH_URL = 'https://tiles.mapterhorn.com/';
  const AWS_URL = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/';
  const DEM_MAX = 13; // finest grid, in 256 px tile terms (a zoom-12 512 px tile = four zoom-13 tiles)
  const heightCache = new Map();
  function loadHeights(url, size) {
    let p = heightCache.get(url);
    if (!p) {
      p = new Promise((resolve) => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => {
          try {
            const c = document.createElement('canvas');
            c.width = c.height = size;
            const g = c.getContext('2d', { willReadFrequently: true });
            g.drawImage(img, 0, 0, size, size);
            const d = g.getImageData(0, 0, size, size).data;
            c.width = c.height = 0; // give back the canvas memory now: phones cap the total, and Safari frees it late
            const e = new Float32Array(size * size);
            for (let i = 0; i < e.length; i++) e[i] = d[i * 4] * 256 + d[i * 4 + 1] + d[i * 4 + 2] / 256 - 32768;
            resolve(e);
          } catch (err) { resolve(null); }
        };
        img.onerror = () => resolve(null);
        img.src = url;
      });
      heightCache.set(url, p);
      if (heightCache.size > 24) heightCache.delete(heightCache.keys().next().value);
    }
    return p;
  }
  let mthGood = 0, mthBad = 0;
  // Heights for one 256 x 256 tile at zoom z (z <= DEM_MAX).
  async function demTile(z, x, y) {
    if (z >= 1 && !(mthBad >= 3 && mthGood === 0)) {
      const big = await loadHeights(MTH_URL + (z - 1) + '/' + (x >> 1) + '/' + (y >> 1) + '.webp', 512);
      if (big) {
        mthGood++;
        const out = new Float32Array(65536), qx = (x & 1) * 256, qy = (y & 1) * 256;
        for (let j = 0; j < 256; j++) out.set(big.subarray((qy + j) * 512 + qx, (qy + j) * 512 + qx + 256), j * 256);
        return out;
      }
      mthBad++;
    }
    return loadHeights(AWS_URL + z + '/' + x + '/' + y + '.png', 256);
  }

  // Smoothed height grid for one tile, covering tile pixels -2..258. It is built from the tile and its
  // 8 neighbours, so lines continue seamlessly from tile to tile.
  const GO = 2, GW = 256 + 2 * GO + 1;
  const gridCache = new Map();
  function demGrid(z, x, y) {
    const key = z + '/' + x + '/' + y;
    let p = gridCache.get(key);
    if (!p) {
      const jobs = [];
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) jobs.push(demTile(z, x + dx, y + dy));
      p = Promise.all(jobs).then((t) => {
        const C = t[4];
        if (!C) return null;
        const P = 4, W = 256 + 2 * P;
        const a = new Float32Array(W * W);
        for (let j = 0; j < W; j++) {
          const py = j - P, ty = py < 0 ? 0 : py > 255 ? 2 : 1, yy = (py + 256) % 256;
          for (let i = 0; i < W; i++) {
            const px = i - P, tx = px < 0 ? 0 : px > 255 ? 2 : 1, xx = (px + 256) % 256;
            const nb = t[ty * 3 + tx];
            a[j * W + i] = nb ? nb[yy * 256 + xx] : C[Math.min(255, Math.max(0, py)) * 256 + Math.min(255, Math.max(0, px))];
          }
        }
        // One light 3x3 pass removes pixel noise but keeps small spurs and gullies.
        const b = new Float32Array(a);
        for (let j = 1; j < W - 1; j++) {
          for (let i = 1; i < W - 1; i++) {
            const k = j * W + i;
            b[k] = (a[k - W - 1] + a[k - W] + a[k - W + 1] + a[k - 1] + a[k] + a[k + 1] + a[k + W - 1] + a[k + W] + a[k + W + 1]) / 9;
          }
        }
        const out = new Float32Array(GW * GW);
        for (let j = -GO; j <= 256 + GO; j++) {
          for (let i = -GO; i <= 256 + GO; i++) out[(j + GO) * GW + i + GO] = b[(j + P) * W + i + P];
        }
        return out;
      });
      gridCache.set(key, p);
      if (gridCache.size > 24) gridCache.delete(gridCache.keys().next().value);
    }
    return p;
  }
  // Smooth (Catmull-Rom bicubic) height at any point between grid pixels, so lines are curves, not zigzags.
  function heightAt(grid, u, v) {
    const i = Math.floor(u), j = Math.floor(v), tx = u - i, ty = v - j;
    const row = (jj) => {
      const k = (jj + GO) * GW + i + GO;
      const p0 = grid[k - 1], p1 = grid[k], p2 = grid[k + 1], p3 = grid[k + 2];
      return p1 + 0.5 * tx * (p2 - p0 + tx * (2 * p0 - 5 * p1 + 4 * p2 - p3 + tx * (3 * (p1 - p2) + p3 - p0)));
    };
    const q0 = row(j - 1), q1 = row(j), q2 = row(j + 1), q3 = row(j + 2);
    return q1 + 0.5 * ty * (q2 - q0 + ty * (2 * q0 - 5 * q1 + 4 * q2 - q3 + ty * (3 * (q1 - q2) + q3 - q0)));
  }
  // 10 m lines from zoom 13 in, like a printed navigation map; every 5th line is bold and labelled.
  const contourStep = (z) => z >= 13 ? 10 : z === 12 ? 20 : z === 11 ? 50 : 100;

  function drawContours(canvas, grid, coords, f, ratio) {
    const g = canvas.getContext('2d');
    const step = contourStep(coords.z), major = step * 5;
    const n = 256 / f, ox = (coords.x % f) * n, oy = (coords.y % f) * n;
    const G = f === 1 ? 256 : Math.max(n, 128);   // sample spacing on the tile
    const S = 256 * ratio, cs = S / G;
    const westLon = coords.x / Math.pow(2, coords.z) * 360 - 180;
    const inlandLow = westLon > 35.2; // Jordan valley and Dead Sea are real land below sea level
    const R = G + 1, h = new Float32Array(R * R);
    for (let k = 0; k <= G; k++) {
      const v = oy + k * n / G - 0.5;
      for (let m = 0; m <= G; m++) h[k * R + m] = heightAt(grid, ox + m * n / G - 0.5, v);
    }
    const at = (i, j) => h[j * R + i];

    if (!inlandLow) { // paint the sea
      g.fillStyle = '#CFE0EA';
      for (let j = 0; j <= G; j++) {
        let run = -1;
        for (let i = 0; i <= G + 1; i++) {
          const sea = i <= G && at(i, j) < 0.5;
          if (sea && run < 0) run = i;
          else if (!sea && run >= 0) { g.fillRect((run - 0.5) * cs, (j - 0.5) * cs, (i - run) * cs, cs + 0.5); run = -1; }
        }
      }
    }

    const minorPath = new Path2D(), majorPath = new Path2D();
    const cand = [];
    for (let j = 0; j < G; j++) {
      const y0 = j * cs;
      for (let i = 0; i < G; i++) {
        const a = at(i, j), b = at(i + 1, j), c = at(i + 1, j + 1), d = at(i, j + 1);
        const lo = Math.min(a, b, c, d), hi = Math.max(a, b, c, d);
        if (hi - lo < 1e-6) continue;
        const x0 = i * cs;
        for (let lv = Math.floor(lo / step) * step + step; lv <= hi; lv += step) {
          if ((lv <= 0 && !inlandLow) || lv < -440) continue;
          const isMajor = lv % major === 0;
          const path = isMajor ? majorPath : minorPath;
          const idx = (a >= lv ? 8 : 0) | (b >= lv ? 4 : 0) | (c >= lv ? 2 : 0) | (d >= lv ? 1 : 0);
          const tx = x0 + (lv - a) / (b - a) * cs, ty = y0;
          const rx = x0 + cs, ry = y0 + (lv - b) / (c - b) * cs;
          const bx = x0 + (lv - d) / (c - d) * cs, by = y0 + cs;
          const lx = x0, ly = y0 + (lv - a) / (d - a) * cs;
          const sg = (x1, y1, x2, y2) => {
            path.moveTo(x1, y1);
            path.lineTo(x2, y2);
            if (isMajor) cand.push(x1, y1, x2, y2, lv);
          };
          switch (idx) {
            case 1: case 14: sg(lx, ly, bx, by); break;
            case 2: case 13: sg(bx, by, rx, ry); break;
            case 3: case 12: sg(lx, ly, rx, ry); break;
            case 4: case 11: sg(tx, ty, rx, ry); break;
            case 6: case 9: sg(tx, ty, bx, by); break;
            case 7: case 8: sg(tx, ty, lx, ly); break;
            case 5: if ((a + b + c + d) / 4 >= lv) { sg(tx, ty, lx, ly); sg(bx, by, rx, ry); } else { sg(tx, ty, rx, ry); sg(lx, ly, bx, by); } break;
            case 10: if ((a + b + c + d) / 4 >= lv) { sg(tx, ty, rx, ry); sg(lx, ly, bx, by); } else { sg(tx, ty, lx, ly); sg(bx, by, rx, ry); } break;
            default: break;
          }
        }
      }
    }
    g.lineCap = 'round';
    g.lineJoin = 'round';
    g.strokeStyle = 'rgba(160, 98, 48, .62)';
    g.lineWidth = 0.75 * ratio;
    g.stroke(minorPath);
    g.strokeStyle = 'rgba(138, 80, 34, .92)';
    g.lineWidth = 1.35 * ratio;
    g.stroke(majorPath);

    // Height labels on the bold lines, spread out and kept upright.
    if (coords.z < 12 || !cand.length) return;
    const margin = 22 * ratio, gap = 105 * ratio, placed = [];
    const segs = cand.length / 5, stride = Math.max(1, Math.floor(segs / 60));
    g.font = '500 ' + (10 * ratio) + 'px Rubik, Arial, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    for (let k = Math.floor(stride / 2); k < segs && placed.length < 6; k += stride) {
      const x1 = cand[k * 5], y1 = cand[k * 5 + 1], x2 = cand[k * 5 + 2], y2 = cand[k * 5 + 3], lv = cand[k * 5 + 4];
      const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
      if (mx < margin || my < margin || mx > S - margin || my > S - margin) continue;
      if (Math.hypot(x2 - x1, y2 - y1) < 0.4 * cs) continue;
      if (placed.some((q) => Math.hypot(q[0] - mx, q[1] - my) < gap)) continue;
      let ang = Math.atan2(y2 - y1, x2 - x1);
      if (ang > Math.PI / 2) ang -= Math.PI;
      if (ang < -Math.PI / 2) ang += Math.PI;
      g.save();
      g.translate(mx, my);
      g.rotate(ang);
      g.strokeStyle = '#F2EEE4';
      g.lineWidth = 3.5 * ratio;
      g.strokeText(String(lv), 0, 0);
      g.fillStyle = 'rgb(120, 68, 28)';
      g.fillText(String(lv), 0, 0);
      g.restore();
      placed.push([mx, my]);
    }
  }

  const ContourLayer = L.GridLayer.extend({
    createTile(coords, done) {
      const tile = document.createElement('canvas');
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      tile.width = tile.height = 256 * ratio;
      const dz = Math.max(0, coords.z - DEM_MAX), f = 1 << dz; // finer zooms are interpolated from the zoom-13 grid
      demGrid(coords.z - dz, Math.floor(coords.x / f), Math.floor(coords.y / f)).then((grid) => {
        // A canvas the browser could not give memory to has no context: leave that tile empty rather than stuck.
        if (grid && tile.width && tile.getContext('2d')) drawContours(tile, grid, coords, f, ratio);
      }).catch(() => {}).then(() => done(null, tile));
      return tile;
    }
  });

  // ---------- Tiles that never leave a hole when zooming in ----------
  // Esri answers a tile it has no data for with a grey "Map data not yet available" picture (HTTP 200, so it looks
  // like a good tile), and it has aerial photos at zoom 19 only in some cities: zoomed all the way in, the aerial map
  // turned grey almost everywhere. Here such a tile, or one that fails to load, is replaced by the same ground from
  // the nearest lower zoom that has it (up to 3 levels down), enlarged. Each tile stays one 256 px element showing
  // part of the bigger picture, so a fallback costs no more memory than an ordinary tile.
  const PROBE_PTS = [[3, 3], [128, 3], [252, 3], [3, 128], [252, 128], [3, 252], [128, 252], [252, 252], [64, 64], [192, 192], [64, 192], [192, 64], [128, 40], [128, 220]];
  let probeCtx = null;
  // Esri's placeholder is flat grey 204,204,204 with a line of white text in the middle: 14 spread-out pixels all
  // that grey. Checked on 96 real tiles all over Israel at zooms 15-19: no real photo or map tile looks like that.
  function isPlaceholder(img) {
    try {
      if (!probeCtx) {
        const c = document.createElement('canvas');
        c.width = PROBE_PTS.length; c.height = 1;
        probeCtx = c.getContext('2d', { willReadFrequently: true });
      }
      if (!probeCtx || img.naturalWidth !== 256) return false;
      PROBE_PTS.forEach(([x, y], i) => probeCtx.drawImage(img, x, y, 1, 1, i, 0, 1, 1));
      const d = probeCtx.getImageData(0, 0, PROBE_PTS.length, 1).data;
      for (let i = 0; i < d.length; i += 4) {
        if (Math.abs(d[i] - 204) > 3 || Math.abs(d[i + 1] - 204) > 3 || Math.abs(d[i + 2] - 204) > 3 || d[i + 3] < 250) return false;
      }
      return true;
    } catch (e) { return false; } // pixels not readable (no CORS): trust the tile
  }
  const FallbackTileLayer = L.TileLayer.extend({
    options: { fallbackLevels: 3, checkPlaceholder: true },
    createTile(coords, done) {
      const tile = document.createElement('div'), img = document.createElement('img');
      tile.className = 'fb-tile';
      tile.complete = false; // Leaflet drops tiles that are not complete when the zoom changes
      img.alt = '';
      img.setAttribute('role', 'presentation');
      tile.append(img);
      this._tryLevel(tile, img, coords, 0, this.options.checkPlaceholder && !this._noCors, done);
      return tile;
    },
    _tryLevel(tile, img, c, up, cors, done) {
      const ax = c.x >> up, ay = c.y >> up;
      const finish = (err) => { tile.complete = true; done(err, tile); };
      const lower = () => {
        if (up < this.options.fallbackLevels && c.z - up > 1) this._tryLevel(tile, img, c, up + 1, cors, done);
        else finish(new Error('no tile here'));
      };
      img.onload = () => {
        if (tile._dead) return;
        if (cors && isPlaceholder(img)) { lower(); return; }
        // The whole picture, or the right quarter / sixteenth / ... of the bigger one, enlarged to fill the tile.
        const k = 1 << up;
        img.style.width = img.style.height = 100 * k + '%';
        img.style.left = -100 * (c.x - ax * k) + '%';
        img.style.top = -100 * (c.y - ay * k) + '%';
        finish(null);
      };
      img.onerror = () => {
        if (tile._dead) return;
        if (cors) { // maybe the server stopped allowing its pixels to be read: show its tiles unchecked
          this._tryLevel(tile, img, c, up, false, (err, t) => { if (!err) this._noCors = true; done(err, t); });
          return;
        }
        lower();
      };
      if (cors) img.crossOrigin = 'anonymous'; else img.removeAttribute('crossorigin');
      img.src = L.Util.template(this._url, L.extend({ z: c.z - up, x: ax, y: ay, s: this._getSubdomain(c) }, this.options));
    },
    _stopTile(tile) {
      tile._dead = true;
      const img = tile.firstChild;
      if (img && !tile.complete) { img.onload = img.onerror = null; img.src = L.Util.emptyImageUrl; }
    },
    _abortLoading() {
      for (const k in this._tiles) {
        const t = this._tiles[k];
        if (t.coords.z !== this._tileZoom && !t.el.complete) this._stopTile(t.el);
      }
      return L.TileLayer.prototype._abortLoading.call(this);
    },
    _removeTile(key) {
      if (this._tiles[key]) this._stopTile(this._tiles[key].el);
      return L.TileLayer.prototype._removeTile.call(this, key);
    }
  });

  // ---------- Map layers ----------
  const OSM = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>';
  const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services/';
  // maxNativeZoom: the deepest zoom each server draws. Past it the map enlarges that zoom's tiles (and Esri's
  // gaps fall back further, above). OpenTopoMap stops at 17, Esri's hillshade at 16; Esri's photos reach 19 only in
  // some cities (elsewhere 18), and its roads 18.
  const layers = {
    // Hiking map: topographic base without baked-in trail colours, so the trail buttons fully control them.
    otm: L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', {
      subdomains: 'abc', bounds: LIMITS, maxNativeZoom: 17, maxZoom: 19,
      attribution: OSM + ', SRTM, <a href="https://opentopomap.org">OpenTopoMap</a> (CC-BY-SA)'
    }),
    // (Esri's topographic map loses its relief shading past zoom 16 in open country and turns white, tile by tile,
    // so as a stand-in for the hiking map it stops at 16 and is enlarged from there.)
    esriTopo: new FallbackTileLayer(ESRI + 'World_Topo_Map/MapServer/tile/{z}/{y}/{x}', {
      bounds: LIMITS, maxNativeZoom: 16, maxZoom: 19, attribution: 'Map &copy; Esri'
    }),
    aerial: new FallbackTileLayer(ESRI + 'World_Imagery/MapServer/tile/{z}/{y}/{x}', {
      bounds: LIMITS, maxNativeZoom: 19, maxZoom: 19, attribution: 'Imagery &copy; Esri, Maxar, Earthstar Geographics'
    }),
    // Topographic map: shaded relief + contour lines; names, roads and dirt roads are separate switchable layers.
    hillshade: new FallbackTileLayer(ESRI + 'Elevation/World_Hillshade/MapServer/tile/{z}/{y}/{x}', {
      bounds: LIMITS, maxNativeZoom: 16, maxZoom: 19, opacity: .6, className: 'hillshade-tiles', attribution: 'Hillshade &copy; Esri'
    }),
    // Roads come as ready-made transparent tiles, so they show at once, with nothing to load first.
    roadTiles: new FallbackTileLayer(ESRI + 'Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}', {
      pane: 'roadTiles', bounds: LIMITS, maxNativeZoom: 18, maxZoom: 19, attribution: 'Roads &copy; Esri'
    }),
    contours: new ContourLayer({
      pane: 'contours', bounds: LIMITS, minZoom: 7, maxZoom: 19,
      attribution: 'Contours from <a href="https://mapterhorn.com/attribution">Mapterhorn</a> (Copernicus GLO-30)'
    })
  };

  // If OpenTopoMap is down, the hiking map falls back to Esri's topographic map for this session.
  const failed = new Set();
  const tileStats = {};
  let anyTile = false;
  function watchTiles(name) {
    tileStats[name] = { ok: 0, err: 0 };
    layers[name].on('tileload', () => {
      tileStats[name].ok++;
      if (!anyTile) { anyTile = true; hideBanner(); }
    });
    layers[name].on('tileerror', () => {
      const st = tileStats[name];
      st.err++;
      if (st.ok > 0 || st.err < 4 || failed.has(name)) return;
      failed.add(name);
      if (navigator.onLine === false) { showBanner(); return; }
      if (name === 'otm' && settings.map === 'hiking') {
        applyLayers();
        toast('השרת של מפת הטיולים לא עונה כרגע, אז מוצגת מפה חלופית.');
      }
      if (['otm', 'esriTopo', 'aerial', 'hillshade'].every((k) => failed.has(k))) showBanner();
    });
  }
  ['otm', 'esriTopo', 'aerial', 'hillshade'].forEach(watchTiles);
  // Contour tiles are canvases (256-512 px square each). Free each one's memory as soon as it leaves the map, rather
  // than when the browser gets round to it: zooming in and out quickly made many of them at once.
  layers.contours.on('tileunload', (e) => { if (e.tile && e.tile.getContext) e.tile.width = e.tile.height = 0; });
  setTimeout(() => { if (!anyTile) showBanner(); }, 12000);
  window.addEventListener('online', () => { if (!anyTile) { failed.clear(); hideBanner(); applyLayers(); } });

  const setLayer = (layer, on) => { if (on) { if (!map.hasLayer(layer)) layer.addTo(map); } else if (map.hasLayer(layer)) map.removeLayer(layer); };
  function applyLayers() {
    const m = settings.map, flat = !in3d; // in 3D the 3D view draws the map, so Leaflet downloads no tiles
    setLayer(layers.otm, flat && m === 'hiking' && !failed.has('otm'));
    setLayer(layers.esriTopo, flat && m === 'hiking' && failed.has('otm'));
    setLayer(layers.aerial, flat && m === 'aerial');
    setLayer(layers.hillshade, flat && m === 'topo');
    setLayer(layers.contours, flat && m === 'topo');
    setLayer(layers.roadTiles, flat && m === 'topo' && settings.roads);
    $('map').classList.toggle('paper', m === 'topo');
    if (in3d) base3d();

    document.querySelectorAll('[data-map]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.map === m)));
    document.querySelectorAll('[data-overlay]').forEach((b) => b.setAttribute('aria-pressed', String(!!settings[b.dataset.overlay])));
    $('chips-trails').hidden = m === 'topo';
    $('chips-topo').hidden = m !== 'topo';
    saveSettings();
    showTrails();
    showTopo();
    applyRotationLock();
    showViewLayer();
  }
  document.querySelectorAll('[data-map]').forEach((b) => b.addEventListener('click', () => {
    settings.map = b.dataset.map;
    applyLayers();
    loadAll();
  }));
  document.querySelectorAll('[data-overlay]').forEach((b) => b.addEventListener('click', () => {
    const k = b.dataset.overlay;
    settings[k] = !settings[k];
    applyLayers();
    if ((k === 'hiking' || k === 'mtb') && settings[k] && map.getZoom() < TRAIL_MIN_ZOOM) toast('התקרב למפה כדי לראות את השבילים.');
    if (k === 'tracks' && settings[k] && map.getZoom() < 13) toast('התקרב למפה כדי לראות דרכי עפר ושבילים.');
    loadAll();
  }));

  // ---------- Trails, dirt roads, streams and place names: built into the app ----------
  // They live in the data/ folder next to the app, made from OpenStreetMap by tools/build_data.py
  // (a GitHub job refreshes them monthly). Each 0.2° square is a small file from the app's own site,
  // so it shows as soon as the map reaches it, with no waiting on outside servers.
  // Israeli marked trails are mapped in OSM with their marking colour, so each is drawn in its real
  // colour: red, blue, green, black, and the Israel Trail.
  const TRAIL_MIN_ZOOM = 11, TOPO_DETAIL_ZOOM = 13;
  const OVERPASS = [ // still used by the place search
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
    'https://maps.mail.ru/osm/tools/overpass/api/interpreter'
  ];
  const MARK = {
    red: ['#D62828', 'אדום'], blue: ['#1D5FC2', 'כחול'], green: ['#2B8A3E', 'ירוק'], black: ['#222222', 'שחור'],
    orange: ['#F08C00', 'כתום'], purple: ['#8E44AD', 'סגול'], yellow: ['#E6B800', 'צהוב'], brown: ['#8B5A2B', 'חום'],
    white: ['#FFFFFF', 'לבן']
  };
  const OSM_DATA_ATTR = 'Data &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a> (ODbL)';
  addPane('trailLines', 360);
  const trailRenderer = L.canvas({ pane: 'trailLines', tolerance: 8 });
  const trailGroups = { hiking: L.layerGroup(), mtb: L.layerGroup() };
  const seenTrailWays = new Set();
  let overpassIdx = 0, osmAttrOn = false, placeShown = false;
  try { indexedDB.deleteDatabase('ihk-cache'); } catch (e) {} // store of the old loading method, no longer used

  // A line is [lat0, lon0, dlat1, dlon1, ...] in 1e-5 degrees.
  function decode(g) {
    let y = g[0], x = g[1];
    const out = [[y / 1e5, x / 1e5]];
    for (let i = 2; i < g.length; i += 2) { y += g[i]; x += g[i + 1]; out.push([y / 1e5, x / 1e5]); }
    return out;
  }

  function trailPopup(ll, name, kind, int, mark, relId) {
    if (DRAW_TABS.includes(tab) || svPick) return; // in drawing tools (and street view) a tap adds a point instead
    const box = document.createElement('div');
    const title = document.createElement('div');
    title.className = 'pop-title';
    title.textContent = name || (kind === 'mtb' ? 'שביל אופניים' : 'שביל מסומן');
    const sub = document.createElement('div');
    sub.className = 'pop-sub';
    if (mark && !int) {
      const bl = document.createElement('span');
      bl.className = 'blaze';
      bl.style.setProperty('--c', MARK[mark][0]);
      sub.append(bl);
    }
    sub.append(int ? 'שביל ישראל' : (kind === 'mtb' ? 'שביל אופניים' : 'שביל הליכה') + (mark ? ', סימון ' + MARK[mark][1] : ''));
    box.append(title, sub);
    if (name && relId) { // a named trail: its length, climb and time are in the route finder
      const more = document.createElement('button');
      more.type = 'button';
      more.className = 'pop-link';
      more.textContent = 'אורך, טיפוס וזמן הליכה ←';
      more.addEventListener('click', () => { map.closePopup(); openRouteById(relId); });
      box.append(more);
    }
    L.popup({ closeButton: false, offset: [0, -4] }).setLatLng(ll).setContent(box).openOn(map);
  }

  // One square of trails: { r: [[name, mark, 'h'|'m', israelTrail, relationId], ...], w: [[wayId, [route...], line], ...] }
  function drawHike(d) {
    const byRoute = new Map();
    d.w.forEach(([id, rs, g]) => {
      if (seenTrailWays.has(id)) return; // a way crossing squares is in each of them
      seenTrailWays.add(id);
      const line = decode(g);
      rs.forEach((r) => { if (!byRoute.has(r)) byRoute.set(r, []); byRoute.get(r).push(line); });
    });
    byRoute.forEach((lines, r) => {
      const [name, m, k, nat, relId] = d.r[r];
      const kind = k === 'm' ? 'mtb' : 'hiking', mark = MARK[m] ? m : null, int = nat === 1;
      const color = int ? MARK.orange[0] : mark ? MARK[mark][0] : kind === 'mtb' ? '#1F5FA8' : '#C62E2E';
      const g = trailGroups[kind];
      L.polyline(lines, { renderer: trailRenderer, interactive: false, color: mark === 'white' ? '#333333' : '#FFFFFF', weight: 6.5, opacity: .9 }).addTo(g);
      if (int) L.polyline(lines, { renderer: trailRenderer, interactive: false, color: MARK.blue[0], weight: 3.5 }).addTo(g);
      const top = L.polyline(lines, {
        renderer: trailRenderer, color, weight: 3.5, lineCap: 'butt',
        dashArray: int ? '10 10' : kind === 'mtb' ? '8 5' : null
      }).addTo(g);
      top.on('click', (e) => trailPopup(e.latlng, name, kind, int, mark, relId));
    });
  }

  async function overpass(query, wait) {
    let lastErr;
    for (let k = 0; k < OVERPASS.length; k++) {
      const i = (overpassIdx + k) % OVERPASS.length;
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), wait || 45000); // longer than the [timeout:..] the query asks the server for
      try {
        const r = await fetch(OVERPASS[i], {
          method: 'POST', signal: ctl.signal,
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: 'data=' + encodeURIComponent(query)
        });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const data = await r.json();
        if (data.remark && /error/i.test(data.remark)) throw new Error(data.remark);
        overpassIdx = i;
        return data;
      } catch (e) {
        lastErr = e;
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastErr;
  }

  // ---------- Topographic map details: dirt roads, paths, streams, peaks, springs and place names ----------
  addPane('streams', 300);
  const streamRenderer = L.canvas({ pane: 'streams' });
  const roadRenderer = L.canvas({ pane: 'roads' });
  const topoGroups = {
    streams: L.layerGroup(), tracks: L.layerGroup(), peaks: L.layerGroup(),
    placesMajor: L.layerGroup(), placesVillage: L.layerGroup(), placesMinor: L.layerGroup()
  };
  const labelItems = { placesMajor: [], placesVillage: [], placesMinor: [], peaks: [] };
  const seenWays = new Set(), seenPoints = new Set();
  const TRACK_STYLE = [
    { color: '#2F2620', weight: 1.6, dash: '7 4' }, // dirt road (track)
    { color: '#2F2620', weight: 1.1, dash: '2 4' }  // path
  ];
  // In the order of the place codes in data/places.json.
  const PLACE_CLASS = [
    ['tl-city', 'placesMajor'], ['tl-town', 'placesMajor'], ['tl-village', 'placesVillage'],
    ['tl-hamlet', 'placesMinor'], ['tl-hamlet', 'placesMinor'], ['tl-locality', 'placesMinor']
  ];
  // Names come from OpenStreetMap, which anyone can edit: show them as text, never as HTML.
  const textEl = (v) => { const e = document.createElement('span'); e.textContent = String(v == null ? '' : v); return e; };
  const esc = (v) => String(v).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));

  function addLabel(lat, lon, cls, group, html) {
    const marker = L.marker([lat, lon], {
      pane: 'labels', interactive: false, keyboard: false,
      icon: L.divIcon({ className: 'tlabel ' + cls, html: '<span>' + html + '</span>', iconSize: [0, 0] })
    });
    labelItems[group].push({ ll: L.latLng(lat, lon), marker });
  }

  // One square: { t: [[wayId, 0 track | 1 path | 2 stream | 3 river, line], ...], p: [[lat, lon, 0 peak | 1 spring, name, ele], ...] }
  function drawTopo(d) {
    const buckets = [[], [], [], []];
    d.t.forEach(([id, k, g]) => {
      if (seenWays.has(id)) return;
      seenWays.add(id);
      buckets[k].push(decode(g));
    });
    TRACK_STYLE.forEach((st, k) => {
      if (buckets[k].length) L.polyline(buckets[k], { renderer: roadRenderer, interactive: false, color: st.color, weight: st.weight, dashArray: st.dash }).addTo(topoGroups.tracks);
    });
    [2, 3].forEach((k) => {
      if (buckets[k].length) L.polyline(buckets[k], { renderer: streamRenderer, interactive: false, color: '#2E7DBF', weight: k === 3 ? 2.2 : 1.3, opacity: .9 }).addTo(topoGroups.streams);
    });
    d.p.forEach(([y, x, k, name, ele]) => {
      const key = y + ',' + x;
      if (seenPoints.has(key)) return;
      seenPoints.add(key);
      if (k === 0) addLabel(y / 1e5, x / 1e5, 'tl-peak', 'peaks', '<i>▲</i>' + esc(name || '') + (ele == null ? '' : ' <b>' + ele + '</b>'));
      else addLabel(y / 1e5, x / 1e5, 'tl-spring', 'peaks', '<i>●</i>' + esc(name || ''));
    });
    cullLabels();
  }
  // data/places.json: [[lat, lon, place code, name], ...] for the whole country
  function drawPlaces(list) {
    list.forEach(([y, x, k, name]) => { const c = PLACE_CLASS[k]; if (c) addLabel(y / 1e5, x / 1e5, c[0], c[1], esc(name)); });
    cullLabels();
  }

  // Only labels near the screen are kept on the map, so panning stays smooth after visiting many areas.
  function cullLabels() {
    const b = map.getBounds().pad(0.3);
    Object.keys(labelItems).forEach((k) => {
      const g = topoGroups[k];
      labelItems[k].forEach((it) => {
        const want = b.contains(it.ll);
        if (want && !g.hasLayer(it.marker)) g.addLayer(it.marker);
        else if (!want && g.hasLayer(it.marker)) g.removeLayer(it.marker);
      });
    });
  }

  function updateOsmAttr() {
    // OSM data is on screen: trails, topo details, or a place found by the search (Nominatim)
    const want = settings.map === 'topo' || settings.hiking || settings.mtb || placeShown;
    if (want !== osmAttrOn) {
      if (want) attribution.addAttribution(OSM_DATA_ATTR); else attribution.removeAttribution(OSM_DATA_ATTR);
      osmAttrOn = want;
    }
  }
  function showTrails() {
    const zoomOk = map.getZoom() >= TRAIL_MIN_ZOOM && settings.map !== 'topo';
    setLayer(trailGroups.hiking, settings.hiking && zoomOk);
    setLayer(trailGroups.mtb, settings.mtb && zoomOk);
    updateOsmAttr();
    renderStatus();
  }
  function showTopo() {
    const on = settings.map === 'topo', z = map.getZoom();
    setLayer(topoGroups.placesMajor, on && settings.places && z >= 10);
    setLayer(topoGroups.placesVillage, on && settings.places && z >= 12);
    setLayer(topoGroups.placesMinor, on && settings.places && z >= TOPO_DETAIL_ZOOM);
    setLayer(topoGroups.tracks, on && settings.tracks && z >= TOPO_DETAIL_ZOOM);
    setLayer(topoGroups.streams, on && z >= TOPO_DETAIL_ZOOM);
    setLayer(topoGroups.peaks, on && z >= TOPO_DETAIL_ZOOM);
    updateOsmAttr();
    renderStatus();
  }

  // ---------- Reading the built-in data ----------
  // data/meta.json lists the squares that have data, so empty ones (sea, desert) are never asked for.
  let meta = null, metaFailed = false, placesState = '';
  const got = { hike: new Set(), topo: new Set() };
  const getData = (path) => fetch('data/' + path).then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
  getData('meta.json').then((m) => {
    meta = m;
    meta.have = { hike: new Set(m.hike), topo: new Set(m.topo) };
    loadAll();
  }).catch(() => { metaFailed = true; renderStatus(); });

  function loadSquares(kind, draw) {
    const c = meta.cell, bb = map.getBounds().pad(0.15);
    for (let i = Math.floor(bb.getSouth() / c); i <= Math.floor(bb.getNorth() / c); i++) {
      for (let j = Math.floor(bb.getWest() / c); j <= Math.floor(bb.getEast() / c); j++) {
        const key = i + '_' + j;
        if (!meta.have[kind].has(key) || got[kind].has(key)) continue;
        got[kind].add(key);
        getData(kind + '/' + key + '.json').then(draw).catch(() => got[kind].delete(key)); // tried again on the next move
      }
    }
  }
  let loadTimer = 0;
  function loadAll() {
    if (!meta) return;
    const z = map.getZoom();
    if (settings.map !== 'topo' && (settings.hiking || settings.mtb) && z >= TRAIL_MIN_ZOOM) loadSquares('hike', drawHike);
    if (settings.map === 'topo') {
      if (settings.places && !placesState) {
        placesState = 'loading';
        getData('places.json').then((list) => { placesState = 'done'; drawPlaces(list); }).catch(() => { placesState = ''; });
      }
      if (z >= TOPO_DETAIL_ZOOM) loadSquares('topo', drawTopo);
    }
  }

  function renderStatus() {
    const el = $('trail-status'), z = map.getZoom();
    let txt = '';
    if (settings.map === 'topo') {
      const st = contourStep(z);
      txt = 'קווי גובה כל ' + st + ' מ׳, וקו מודגש כל ' + st * 5 + ' מ׳.';
      if (z < TOPO_DETAIL_ZOOM) txt += ' התקרב כדי לראות נחלים, דרכי עפר ופסגות.';
    } else if (settings.hiking || settings.mtb) {
      txt = z < TRAIL_MIN_ZOOM ? 'השבילים מופיעים כשמתקרבים למפה.' : 'הקש על שביל כדי לראות את שמו ואת צבע הסימון.';
    }
    if (metaFailed && (settings.map === 'topo' || settings.hiking || settings.mtb)) txt += ' נתוני השבילים לא זמינים כרגע, נסה לרענן את העמוד.';
    el.textContent = txt;
    el.hidden = !txt;
  }
  map.on('zoomend', () => { showTrails(); showTopo(); });
  map.on('moveend', () => {
    cullLabels();
    clearTimeout(loadTimer);
    loadTimer = setTimeout(loadAll, 150);
  });

  // ---------- Coordinate readout (map centre / crosshair) ----------
  let coordRaf = 0;
  function updateCoord() {
    coordRaf = 0;
    const c = viewCenter(), kind = COORD_NAME[settings.coordFmt] ? settings.coordFmt : 'itm';
    $('coord-k').textContent = COORD_NAME[kind];
    $('coord-v').innerHTML = coordHtml(c.lat, c.lng, kind);
    $('coord-v').setAttribute('aria-label', COORD_NAME[kind] + ' ' + fmtCoord(c.lat, c.lng, kind) + '. הקש כדי להעתיק');
  }
  map.on('move', () => { if (!coordRaf) coordRaf = requestAnimationFrame(updateCoord); });
  // The point under the crosshair: the centre of the 3D view while it is open (on the ground, also when tilted).
  function viewCenter() {
    if (in3d && v3) { const c = v3.getCenter(); return L.latLng(c.lat, c.lng); }
    return map.getCenter();
  }
  function saveView() {
    const c = map.getCenter();
    settings.view = [Number(c.lat.toFixed(5)), Number(c.lng.toFixed(5)), map.getZoom(), Math.round(getRot() * 10) / 10];
    saveSettings();
  }
  map.on('moveend', saveView);
  $('coord-fmt').addEventListener('click', () => {
    settings.coordFmt = COORD_NEXT[settings.coordFmt] || 'itm';
    saveSettings();
    updateCoord();
    renderGps();
  });
  async function copyCoord(lat, lng) {
    const kind = COORD_NAME[settings.coordFmt] ? settings.coordFmt : 'itm', text = fmtCoord(lat, lng, kind);
    toast(await copyText(text) ? 'הועתק (' + COORD_NAME[kind] + '): ' + text : 'לא הצלחתי להעתיק. הנ.צ.: ' + text);
  }
  $('coord-v').addEventListener('click', () => { const c = viewCenter(); copyCoord(c.lat, c.lng); });
  $('g-coord').addEventListener('click', () => { if (fix) copyCoord(fix.lat, fix.lng); });

  // ---------- Map rotation and compass ----------
  // getRot() is how far north is turned clockwise on screen; the view faces the opposite way.
  // In the 3D view the 3D map is turned instead (its bearing is the way the view faces).
  const getRot = () => in3d && v3 ? norm(-v3.getBearing()) : canRotate ? norm(map.getBearing()) : 0;
  const viewHeading = () => norm(-getRot());
  const canTurn = () => canRotate || in3d;
  const rotLocked = () => settings.map === 'topo' && !in3d; // the topographic map always stays north-up (but turns in 3D)
  const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const DIRS = ['צפון', 'צפון־מזרח', 'מזרח', 'דרום־מזרח', 'דרום', 'דרום־מערב', 'מערב', 'צפון־מערב'];
  let rotAnim = 0, rotSaveTimer = 0;
  function setRot(deg) {
    if (in3d && v3) v3.setBearing(norm(-deg)); // Leaflet is turned to match when the 3D view stops moving
    else if (canRotate) map.setBearing(norm(deg));
  }
  function rotateTo(deg) {
    cancelAnimationFrame(rotAnim);
    rotAnim = 0;
    if (!canTurn()) return;
    const from = getRot(), delta = ((deg - from) % 360 + 540) % 360 - 180;
    if (Math.abs(delta) < 0.05) return;
    if (reduceMotion) { setRot(deg); return; }
    const t0 = performance.now();
    const step = (t) => {
      const k = Math.min(1, (t - t0) / 320);
      setRot(from + delta * (1 - Math.pow(1 - k, 3)));
      rotAnim = k < 1 ? requestAnimationFrame(step) : 0;
    };
    rotAnim = requestAnimationFrame(step);
  }
  function renderCompass() {
    const rot = getRot(), h = viewHeading(), locked = rotLocked() || !canTurn();
    $('cmp-rose').setAttribute('transform', 'rotate(' + rot.toFixed(1) + ' 22 22)');
    $('cmp-deg').textContent = fmtDeg(h);
    $('cmp-dir').textContent = DIRS[Math.round(h / 45) % 8];
    const c = $('compass');
    c.classList.toggle('locked', locked);
    const what = 'המפה פונה ל' + DIRS[Math.round(h / 45) % 8] + ', ' + fmtDeg(h);
    c.title = !canTurn() ? 'המפה מכוונת לצפון'
      : rotLocked() ? 'במפה הטופוגרפית הצפון תמיד למעלה'
      : what + '. גרור כדי לסובב, הקש כדי לחזור לצפון.';
    c.setAttribute('aria-label', 'מצפן. ' + what + (locked ? '. הסיבוב נעול.' : '. הקש כדי לכוון לצפון.'));
  }
  function applyRotationLock() {
    if (canRotate) {
      if (rotLocked()) {
        map.touchRotate.disable();
        map.shiftKeyRotate.disable();
        map.scrollWheelZoom.enable(); // shift+wheel rotation may have paused it
        rotateTo(0);
      } else {
        map.touchRotate.enable();
        map.shiftKeyRotate.enable();
      }
    }
    renderCompass();
  }
  map.on('rotate', () => {
    if (rotLocked() && !rotAnim && getRot() !== 0) setRot(0);
    renderCompass();
    turnIcons();
    clearTimeout(rotSaveTimer);
    rotSaveTimer = setTimeout(saveView, 400);
  });

  // Drag the compass to turn the map; a tap turns it back to north.
  (function compassControl() {
    const c = $('compass');
    let drag = null;
    const angleAt = (e) => {
      const r = c.querySelector('svg').getBoundingClientRect();
      return Math.atan2(e.clientX - (r.left + r.width / 2), -(e.clientY - (r.top + r.height / 2))) / D2R;
    };
    c.addEventListener('pointerdown', (e) => {
      if (e.button > 0) return;
      drag = { x: e.clientX, y: e.clientY, a: angleAt(e), rot: getRot(), moved: false };
      try { c.setPointerCapture(e.pointerId); } catch (err) {}
    });
    c.addEventListener('pointermove', (e) => {
      if (!drag || !canTurn() || rotLocked()) return;
      if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 6) return;
      if (!drag.moved) { drag.moved = true; cancelAnimationFrame(rotAnim); rotAnim = 0; }
      setRot(drag.rot + angleAt(e) - drag.a);
    });
    const end = () => {
      if (!drag) return;
      const moved = drag.moved;
      drag = null;
      if (moved) return;
      if (!canTurn()) toast('המפה מכוונת תמיד לצפון.');
      else if (rotLocked()) toast('במפה הטופוגרפית הצפון תמיד למעלה, ואי אפשר לסובב אותה.');
      else if (getRot() !== 0) rotateTo(0);
      else toast('סובב את המפה בשתי אצבעות, או גרור את המצפן. הקשה על המצפן מחזירה לצפון.');
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', () => { drag = null; });
    c.addEventListener('keydown', (e) => {
      if (!canTurn() || rotLocked() || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
      e.preventDefault();
      setRot(getRot() + (e.key === 'ArrowLeft' ? -15 : 15));
    });
    c.addEventListener('click', (e) => { if (e.detail === 0) { if (rotLocked() || !canTurn()) end(); else rotateTo(0); } }); // keyboard Enter/Space
  })();

  // ---------- Coordinate search ----------
  // Accepts UTM ("36R 712345 3512345", zone optional, zone 36 assumed), Israel grid ("219529/626907"),
  // or degrees ("31.77, 35.21", also degrees-minutes-seconds). Either order of the two values works.
  function parseCoord(text) {
    const nums = (text.match(/\d+(?:\.\d+)?/g) || []).map(Number);
    const inIsrael = (ll) => ll && LIMITS.contains(ll);
    const pick = (opts) => opts.find(inIsrael) || opts[0] || null;
    const degrees = (lat, lon) => pick([L.latLng(lat, lon), L.latLng(lon, lat)].filter((ll) => Math.abs(ll.lat) <= 90 && Math.abs(ll.lng) <= 180));
    let zone = 36, v = nums;
    if (nums.length === 3 && Number.isInteger(nums[0]) && nums[0] >= 1 && nums[0] <= 60 && Math.max(nums[1], nums[2]) >= 1e6) {
      zone = nums[0];
      v = nums.slice(1);
    }
    if (v.length === 4 || v.length === 6) { // degrees and minutes (and seconds)
      const k = v.length / 2, dms = (a) => a.reduce((t, x, i) => t + x / Math.pow(60, i), 0);
      const ll = degrees(dms(v.slice(0, k)), dms(v.slice(k)));
      return ll && { ll, kind: 'wgs' };
    }
    if (v.length !== 2) return null;
    const lo = Math.min(v[0], v[1]), hi = Math.max(v[0], v[1]);
    if (hi <= 180) { const ll = degrees(v[0], v[1]); return ll && { ll, kind: 'wgs' }; }
    if (hi >= 1e6 && hi < 1e7 && lo >= 1e5 && lo < 1e6) { // UTM: 6-digit easting, 7-digit northing
      const ll = fromGrid((la, lo2) => toUtm(la, lo2, zone), lo, hi, hi / 110900, zone * 6 - 183);
      return ll && { ll, kind: 'utm' };
    }
    if (hi < 1e6 && lo >= 1e4) { // Israel grid: easting is always the smaller number
      const ll = fromGrid(toItm, lo, hi, 31.7, 35.2);
      return ll && { ll, kind: 'itm' };
    }
    return null;
  }
  const searchPin = L.marker([0, 0], Object.assign({
    icon: L.divIcon({
      className: 'pin-ic', iconSize: [30, 40], iconAnchor: [15, 39],
      html: '<svg viewBox="0 0 30 40" width="30" height="40"><path d="M15 39C15 39 2 23.5 2 14a13 13 0 0 1 26 0c0 9.5-13 25-13 25Z" fill="#1F5FA8" stroke="#fff" stroke-width="2"/><circle cx="15" cy="14" r="5" fill="#fff"/></svg>'
    }), zIndexOffset: 500
  }, passive));
  const searchLabel = L.marker([0, 0], Object.assign({ zIndexOffset: 500 }, passive));
  function showPin(ll, html, cls) {
    searchPin.setLatLng(ll);
    searchLabel.setLatLng(ll).setIcon(labelIcon(html, cls));
    setLayer(searchPin, true);
    setLayer(searchLabel, true);
    $('search-clear').hidden = false;
    if (watchId !== null && follow) { follow = false; renderGps(); }
  }

  // ---------- Place search ----------
  // Names come from OpenStreetMap: Nominatim first, Photon as a backup. "חניון X" (or "חניון לילה X") finds X
  // and then the car park (or overnight campsite) there, since trailhead car parks are often mapped without a full name.
  const PLACE_TYPE = {
    city: 'עיר', town: 'עיר', village: 'יישוב', hamlet: 'יישוב', isolated_dwelling: 'יישוב', locality: 'מקום', suburb: 'שכונה', neighbourhood: 'שכונה',
    peak: 'פסגה', hill: 'גבעה', spring: 'מעיין', stream: 'נחל', river: 'נחל', wadi: 'נחל', valley: 'עמק', cliff: 'מצוק', cave_entrance: 'מערה',
    ridge: 'רכס', water: 'מקווה מים', waterfall: 'מפל', parking: 'חניון', camp_site: 'חניון לילה', picnic_site: 'חניון יום', viewpoint: 'תצפית',
    attraction: 'אתר', nature_reserve: 'שמורת טבע', protected_area: 'שמורת טבע', national_park: 'גן לאומי', park: 'פארק', archaeological_site: 'אתר עתיקות',
    ruins: 'חורבה', museum: 'מוזיאון', information: 'מידע לטיילים', beach: 'חוף', forest: 'יער', wood: 'יער', hiking: 'שביל', foot: 'שביל'
  };
  const FACILITY = [
    { re: /^חניון\s+לילה\s+/, tag: '["tourism"="camp_site"]', type: 'camp_site' },
    { re: /^(חניון|חניית|חנייה|חניה)\s+/, tag: '["amenity"="parking"]', type: 'parking' }
  ];
  const GENERIC = new Set(['נחל', 'הר', 'עין', 'גבעת', 'חניון', 'לילה', 'שמורת', 'גן', 'לאומי', 'יער', 'מצפה', 'תצפית', 'חורבת', 'של']);
  const ISRAEL_BBOX = [LIMITS.getSouth(), LIMITS.getWest(), LIMITS.getNorth(), LIMITS.getEast()].join(',');
  const typeName = (t) => PLACE_TYPE[t] || '';

  async function getJson(url, signal) {
    const r = await fetch(url, { signal });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  }
  async function nominatim(q, signal) {
    const list = await getJson('https://nominatim.openstreetmap.org/search?format=jsonv2&limit=8&accept-language=he&countrycodes=il,ps&bounded=1&viewbox='
      + [LIMITS.getWest(), LIMITS.getNorth(), LIMITS.getEast(), LIMITS.getSouth()].join(',') + '&q=' + encodeURIComponent(q), signal);
    return list.map((r) => {
      const bb = (r.boundingbox || []).map(Number);
      return {
        name: r.name || r.display_name.split(',')[0], type: r.type, ll: L.latLng(+r.lat, +r.lon),
        area: r.display_name.split(',').slice(1, 3).map((x) => x.trim()).filter(Boolean).join(', '),
        bounds: bb.length === 4 ? L.latLngBounds([bb[0], bb[2]], [bb[1], bb[3]]) : null
      };
    });
  }
  async function photon(q, signal) {
    const data = await getJson('https://photon.komoot.io/api/?limit=8&bbox=' + [LIMITS.getWest(), LIMITS.getSouth(), LIMITS.getEast(), LIMITS.getNorth()].join(',')
      + '&q=' + encodeURIComponent(q), signal);
    return (data.features || []).filter((f) => f.properties && f.properties.name).map((f) => {
      const p = f.properties, x = p.extent;
      return {
        name: p.name, type: p.osm_value, ll: L.latLng(f.geometry.coordinates[1], f.geometry.coordinates[0]),
        area: [p.city, p.county || p.state].filter((v) => v && v !== p.name).join(', '),
        bounds: x && x.length === 4 ? L.latLngBounds([x[3], x[0]], [x[1], x[2]]) : null
      };
    });
  }
  async function geocode(q, signal) {
    let out = [];
    try { out = await nominatim(q, signal); } catch (e) { if (signal.aborted) throw e; }
    if (!out.length) { try { out = await photon(q, signal); } catch (e) { if (signal.aborted) throw e; } }
    return out.filter((r) => LIMITS.contains(r.ll));
  }
  // Car parks (or campsites) at a place: ones whose name shares a word with it come first, then the nearest.
  async function facilitySearch(f, rest, base, signal) {
    const words = rest.split(/\s+/).filter((w) => w.length > 1 && !GENERIC.has(w));
    const big = base.bounds && base.bounds.getNorthEast().distanceTo(base.bounds.getSouthWest()) > 2000;
    const near = big ? base.bounds.pad(0.1) : L.latLngBounds([base.ll.lat - 0.025, base.ll.lng - 0.03], [base.ll.lat + 0.025, base.ll.lng + 0.03]);
    const nb = [near.getSouth(), near.getWest(), near.getNorth(), near.getEast()].map((v) => v.toFixed(4)).join(',');
    const re = words.map((w) => w.replace(/[.*+?^${}()|[\]\\"]/g, '')).filter(Boolean).join('|');
    const data = await overpass('[out:json][timeout:25];(nwr' + f.tag + '(' + nb + ');'
      + (re ? 'nwr' + f.tag + '["name"~"' + re + '"](' + ISRAEL_BBOX + ');' : '') + ');out center tags 60;');
    if (signal.aborted) return [];
    return (data.elements || []).map((el) => {
      const t = el.tags || {}, name = t['name:he'] || t.name || '';
      const ll = L.latLng(el.lat != null ? el.lat : el.center.lat, el.lon != null ? el.lon : el.center.lon);
      const isNear = near.contains(ll);
      return {
        name: name || (typeName(f.type) + ' ללא שם'), type: f.type, ll, bounds: null, area: isNear ? 'ליד ' + base.name : '',
        // near and named after the place, then anything near (closest first), then same-named ones elsewhere
        score: (isNear ? 2e6 : 0) + words.filter((w) => name.includes(w)).length * 1e6 - ll.distanceTo(base.ll)
      };
    }).sort((x, y) => y.score - x.score).slice(0, 6);
  }

  let searchCtl = null, results = [];
  function renderPlaceResults(msg, current) { // its own name: it used to share one with the route finder's list, which replaced it
    const ul = $('search-results');
    ul.replaceChildren();
    if (msg) {
      const li = document.createElement('li');
      li.className = 'msg';
      li.textContent = msg;
      ul.append(li);
    }
    results.forEach((r, i) => {
      const li = document.createElement('li'), b = document.createElement('button');
      b.type = 'button';
      b.textContent = r.name;
      if (i === current) b.setAttribute('aria-current', 'true');
      const sub = [typeName(r.type), r.area].filter(Boolean).join(' · ');
      if (sub) { const sm = document.createElement('small'); sm.textContent = sub; b.append(sm); }
      b.addEventListener('click', () => { goToPlace(r); hideResults(); });
      li.append(b);
      ul.append(li);
    });
    ul.hidden = !msg && !results.length;
  }
  const hideResults = () => { $('search-results').hidden = true; };
  function goToPlace(r) {
    placeShown = true; // names from Nominatim are OSM data too
    updateOsmAttr();
    showPin(r.ll, esc(r.name) + (typeName(r.type) ? '<small>' + typeName(r.type) + '</small>' : ''), 'pin place');
    const b = r.bounds;
    if (b && r.type !== 'parking' && r.type !== 'camp_site' && b.getNorthEast().distanceTo(b.getSouthWest()) > 400) map.fitBounds(b, { maxZoom: 15, padding: [30, 30] });
    else map.setView(r.ll, Math.max(map.getZoom(), 15));
  }
  async function placeSearch(q) {
    if (searchCtl) searchCtl.abort();
    const ctl = searchCtl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 30000);
    results = [];
    renderPlaceResults('מחפש…');
    try {
      const f = FACILITY.find((x) => x.re.test(q)), rest = f ? q.replace(f.re, '').trim() : '';
      let found = await geocode(q, ctl.signal);
      if (f && rest) {
        const bases = await geocode(rest, ctl.signal);
        if (bases[0]) {
          let fac = [];
          try { fac = await facilitySearch(f, rest, bases[0], ctl.signal); } catch (e) { if (ctl.signal.aborted) throw e; }
          // the exact match (if the car park is mapped with this name) first, then car parks there, then the place itself
          found = found.filter((r) => r.type === f.type).concat(fac, found.filter((r) => r.type !== f.type), bases.slice(0, 3));
        }
      }
      const seen = new Set();
      results = found.filter((r) => {
        const k = r.name + '|' + r.ll.lat.toFixed(3) + '|' + r.ll.lng.toFixed(3);
        return !seen.has(k) && seen.add(k);
      }).slice(0, 8);
      if (ctl !== searchCtl) return;
      if (!results.length) { renderPlaceResults('לא מצאתי מקום בשם הזה. נסה שם אחר, או הקלד נ.צ.'); return; }
      goToPlace(results[0]);
      if (results.length > 1) renderPlaceResults('', 0); else hideResults();
      $('search-q').blur();
    } catch (e) {
      if (ctl === searchCtl) renderPlaceResults(navigator.onLine === false ? 'אין חיבור לאינטרנט, אז אפשר לחפש רק נ.צ.' : 'שירות החיפוש לא זמין כרגע. נסה שוב בעוד רגע.');
    } finally {
      clearTimeout(timer);
      if (ctl === searchCtl) searchCtl = null;
    }
  }

  // Text with words in it is a place name; digits with at most a zone letter or N/E marks is a coordinate.
  const looksLikeCoord = (q) => /\d/.test(q) && !/[֐-׿]/.test(q) && !/[a-z]{2,}/i.test(q.replace(/^\s*\d{1,2}\s*[a-z](?![a-z])/i, ''));
  function clearSearch() {
    if (searchCtl) { searchCtl.abort(); searchCtl = null; }
    $('search-q').value = '';
    results = [];
    hideResults();
    setLayer(searchPin, false);
    setLayer(searchLabel, false);
    $('search-clear').hidden = true;
    placeShown = false;
    updateOsmAttr();
  }
  $('search').addEventListener('submit', (e) => {
    e.preventDefault();
    const q = $('search-q').value.trim();
    if (!q) { $('search-q').focus(); return; }
    if (!looksLikeCoord(q)) { placeSearch(q); return; }
    hideResults();
    const hit = parseCoord(q);
    if (!hit) {
      toast('לא זיהיתי את הנ.צ. אפשר להקליד UTM (36R 712345 3512345), רשת ישראל (219529/626907) או קו רוחב ואורך (31.77, 35.21).');
      return;
    }
    if (!LIMITS.contains(hit.ll)) { toast('הנ.צ. הזה נמצא מחוץ לאזור המפה.'); return; }
    const ll = hit.ll;
    showPin(ll, esc(fmtCoord(ll.lat, ll.lng, hit.kind)) + '<small>' + COORD_NAME[hit.kind] + '</small>', 'pin');
    map.setView(ll, Math.max(map.getZoom(), 15));
    $('search-q').blur();
  });
  $('search-q').addEventListener('input', () => { $('search-clear').hidden = !$('search-q').value && !map.hasLayer(searchPin); });
  $('search-q').addEventListener('focus', () => { if (results.length) renderPlaceResults('', -1); });
  $('search-q').addEventListener('keydown', (e) => { if (e.key === 'Escape') { clearSearch(); $('search-q').blur(); } });
  $('search-clear').addEventListener('click', () => { clearSearch(); });
  map.on('dragstart click', hideResults);

  // ---------- Tabs and sheet ----------
  const DRAW_TABS = ['measure', 'route', 'azimuth'];
  let tab = settings.tab;
  let sheetOpen = settings.open !== false;
  function setTab(name, forceOpen) {
    if (name === tab && sheetOpen && !forceOpen) sheetOpen = false;
    else { tab = name; sheetOpen = true; }
    document.querySelectorAll('[data-tab]').forEach((b) => b.setAttribute('aria-current', String(b.dataset.tab === tab)));
    document.querySelectorAll('[data-view]').forEach((v) => { v.hidden = v.dataset.view !== tab; });
    $('sheet-body').hidden = !sheetOpen;
    const drawing = DRAW_TABS.includes(tab);
    $('map').classList.toggle('drawing', drawing);
    if (drawing) map.doubleClickZoom.disable(); else map.doubleClickZoom.enable();
    draw3dMode();
    settings.tab = tab;
    settings.open = sheetOpen;
    saveSettings();
    drawRoute();
    if (tab === 'find' && sheetOpen) openFinder();
  }
  document.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab)));
  if ('ResizeObserver' in window) new ResizeObserver(() => map.invalidateSize({ animate: false })).observe($('sheet'));

  map.on('click', (e) => {
    if (svPick) return; // choosing a place for the street view
    if (tab === 'measure') addMeasure(e.latlng);
    else if (tab === 'route') addRoute(e.latlng);
    else if (tab === 'azimuth') addAz(e.latlng);
  });

  // ---------- Distance measuring ----------
  const measure = [];
  const mCasing = L.polyline([], { color: '#fff', weight: 7, opacity: .85, interactive: false }).addTo(map);
  const mLine = L.polyline([], { color: '#1F2A24', weight: 3, dashArray: '10 7', interactive: false }).addTo(map);
  const mDots = L.layerGroup().addTo(map);
  const mLabel = L.marker([0, 0], passive);
  function addMeasure(ll) { measure.push(ll); drawMeasure(); }
  function drawMeasure() {
    mCasing.setLatLngs(measure);
    mLine.setLatLngs(measure);
    mDots.clearLayers();
    measure.forEach((p) => L.circleMarker(p, { radius: 4.5, color: '#fff', weight: 2, fillColor: '#1F2A24', fillOpacity: 1, interactive: false }).addTo(mDots));
    const d = pathLen(measure);
    if (measure.length > 1) {
      mLabel.setLatLng(measure[measure.length - 1]).setIcon(labelIcon(fmtDist(d)));
      setLayer(mLabel, true);
    } else setLayer(mLabel, false);
    $('m-dist').textContent = fmtDist(d);
    $('m-sub').textContent = measure.length > 2 ? (measure.length - 1) + ' קטעים' : '';
    $('m-hint').textContent = !measure.length ? 'הקש על המפה כדי לסמן את נקודת ההתחלה.'
      : measure.length === 1 ? 'עכשיו הקש על הנקודה הבאה.' : 'אפשר להמשיך להוסיף נקודות לאורך הדרך.';
    $('m-undo').disabled = $('m-clear').disabled = !measure.length;
  }
  $('m-undo').addEventListener('click', () => { measure.pop(); drawMeasure(); });
  $('m-clear').addEventListener('click', () => { measure.length = 0; drawMeasure(); });
  $('m-center').addEventListener('click', () => addMeasure(viewCenter()));

  // ---------- Route building (ציר) ----------
  const ROUTE = '#E8590C';
  let route = (store.get('ihk-route', []) || []).map((a) => L.latLng(a[0], a[1]));
  const rCasing = L.polyline([], { color: '#fff', weight: 8, opacity: .9, interactive: false }).addTo(map);
  const rLine = L.polyline([], { color: ROUTE, weight: 4.5, interactive: false }).addTo(map);
  const rMarkers = L.layerGroup().addTo(map);
  const rLabel = L.marker([0, 0], passive);
  const routeKey = () => route.map((p) => [Number(p.lat.toFixed(6)), Number(p.lng.toFixed(6))]);

  function addRoute(ll) { route.push(ll); drawRoute(); }
  function drawRouteLines() {
    rCasing.setLatLngs(route);
    rLine.setLatLngs(route);
    if (route.length > 1) {
      rLabel.setLatLng(route[route.length - 1]).setIcon(labelIcon(fmtDist(pathLen(route))));
      setLayer(rLabel, true);
    } else setLayer(rLabel, false);
  }
  function openWpPopup(i, m) {
    if (tab !== 'route') return;
    const box = document.createElement('div');
    const t = document.createElement('div');
    t.className = 'pop-title';
    t.textContent = 'נקודה ' + (i + 1);
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'pop-del';
    del.textContent = 'מחיקת הנקודה';
    del.addEventListener('click', () => { map.closePopup(); route.splice(i, 1); drawRoute(); });
    box.append(t, del);
    L.popup({ closeButton: false, offset: [0, -8] }).setLatLng(m.getLatLng()).setContent(box).openOn(map);
  }
  function drawRoute() {
    drawRouteLines();
    rMarkers.clearLayers();
    const editable = tab === 'route';
    route.forEach((p, i) => {
      const m = L.marker(p, {
        draggable: editable, keyboard: false, autoPan: true,
        icon: L.divIcon({ className: 'wp' + (i === 0 ? ' first' : ''), html: '<span>' + (i + 1) + '</span>', iconSize: [26, 26] })
      });
      m.on('drag', (e) => { route[i] = e.target.getLatLng(); drawRouteLines(); });
      m.on('dragend', () => drawRoute());
      m.on('click', () => openWpPopup(i, m));
      m.addTo(rMarkers);
    });
    store.set('ihk-route', routeKey());

    const total = pathLen(route);
    $('r-dist').textContent = fmtDist(total);
    $('r-time').textContent = fmtWalk(total);
    $('r-hint').textContent = !route.length ? 'הקש על המפה כדי להוסיף את נקודת המוצא של הציר.'
      : route.length === 1 ? 'עכשיו הקש על נקודת הציון הבאה.'
      : 'גרור נקודה כדי להזיז אותה, או הקש עליה כדי למחוק. זמן ההליכה מחושב לפי 4 קמ״ש, בלי שיפועים.';
    const body = $('r-legs');
    body.replaceChildren();
    let cum = 0;
    for (let i = 1; i < route.length; i++) {
      const d = map.distance(route[i - 1], route[i]);
      cum += d;
      const tr = document.createElement('tr');
      [i + '–' + (i + 1), fmtDist(d), fmtDeg(bearing(route[i - 1], route[i])), fmtDist(cum)].forEach((txt, c) => {
        const td = document.createElement('td');
        td.textContent = txt;
        if (c === 2) td.dir = 'ltr';
        tr.append(td);
      });
      body.append(tr);
    }
    $('r-legs-wrap').hidden = route.length < 2;
    $('r-undo').disabled = !route.length;
    $('r-clear').disabled = !route.length;
    $('r-save').disabled = $('r-gpx').disabled = route.length < 2;
  }
  $('r-undo').addEventListener('click', () => { route.pop(); drawRoute(); });
  $('r-clear').addEventListener('click', () => {
    if (route.length > 3 && !confirm('לנקות את הציר הנוכחי? צירים שמורים לא יימחקו.')) return;
    route = [];
    drawRoute();
  });
  $('r-center').addEventListener('click', () => addRoute(viewCenter()));
  $('r-save').addEventListener('click', () => {
    const fallback = 'ציר מ־' + new Date().toLocaleDateString('he-IL', { day: 'numeric', month: 'short' });
    const name = prompt('איך לקרוא לציר?', fallback);
    if (name === null) return;
    const trips = store.get('itm-trips', []);
    trips.unshift({ id: Date.now().toString(36), name: name.trim() || fallback, pts: routeKey(), km: pathLen(route) / 1000, created: Date.now() });
    store.set('itm-trips', trips);
    toast('הציר נשמר בצירים שלי');
  });
  $('r-gpx').addEventListener('click', () => {
    const pts = route.map((p, i) => '<rtept lat="' + p.lat.toFixed(6) + '" lon="' + p.lng.toFixed(6) + '"><name>' + (i + 1) + '</name></rtept>').join('\n');
    downloadGpx('ציר', '<rte><name>ציר</name>\n' + pts + '\n</rte>');
  });

  function fitTo(latlngs) {
    if (latlngs.length > 1) map.fitBounds(L.latLngBounds(latlngs), { padding: [40, 40] });
    else if (latlngs.length) map.setView(latlngs[0], 15);
  }
  function renderRouteList() {
    const trips = store.get('itm-trips', []);
    const list = $('r-list');
    list.replaceChildren();
    $('r-list-empty').hidden = trips.length > 0;
    trips.forEach((t) => {
      const li = document.createElement('li');
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'trip';
      const n = document.createElement('span'); n.className = 'trip-name'; n.textContent = t.name;
      const d = document.createElement('span'); d.className = 'trip-km'; d.textContent = fmtDist(t.km * 1000);
      open.append(n, d);
      open.addEventListener('click', () => {
        route = t.pts.map((a) => L.latLng(a[0], a[1]));
        showRouteList(false);
        drawRoute();
        fitTo(route);
      });
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'del';
      del.textContent = 'מחיקה';
      del.setAttribute('aria-label', 'מחיקת ' + t.name);
      del.addEventListener('click', () => {
        if (!confirm('למחוק את ' + t.name + '?')) return;
        store.set('itm-trips', store.get('itm-trips', []).filter((x) => x.id !== t.id));
        renderRouteList();
      });
      li.append(open, del);
      list.append(li);
    });
  }
  function showRouteList(on) {
    if (on) renderRouteList();
    $('route-list').hidden = !on;
    $('route-edit').hidden = on;
  }
  $('r-open-list').addEventListener('click', () => showRouteList(true));
  $('r-close-list').addEventListener('click', () => showRouteList(false));

  // ---------- Azimuth ----------
  const AZ = '#B0287A';
  const az = { a: null, b: null, fromMe: false };
  const azCasing = L.polyline([], { color: '#fff', weight: 7, opacity: .85, interactive: false }).addTo(map);
  const azLine = L.polyline([], { color: AZ, weight: 3.5, interactive: false }).addTo(map);
  const azStart = L.circleMarker([0, 0], { radius: 6, color: '#fff', weight: 2, fillColor: AZ, fillOpacity: 1, interactive: false });
  const azEnd = L.marker([0, 0], passive);
  const azLabel = L.marker([0, 0], passive);
  const arrowIcon = (deg) => L.divIcon({
    className: 'arrow-ic', iconSize: [40, 40],
    html: '<div style="transform:rotate(' + deg.toFixed(1) + 'deg)"><svg viewBox="0 0 40 40" width="40" height="40"><path d="M20 20 L27 36 L20 32 L13 36 Z" fill="' + AZ + '" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"/></svg></div>'
  });

  (function buildDial() {
    const g = $('dial-ticks');
    let svg = '';
    for (let d = 0; d < 360; d += 10) {
      if (d === 0) continue;
      const major = d % 90 === 0, r1 = major ? 30 : 33, r2 = 37, a = d * D2R;
      svg += '<line class="dial-tick' + (major ? ' major' : '') + '" x1="' + (40 + r1 * Math.sin(a)).toFixed(2) + '" y1="' + (40 - r1 * Math.cos(a)).toFixed(2)
        + '" x2="' + (40 + r2 * Math.sin(a)).toFixed(2) + '" y2="' + (40 - r2 * Math.cos(a)).toFixed(2) + '"/>';
    }
    g.innerHTML = svg;
  })();

  let azScreenDeg = 0;
  const azOrigin = () => az.fromMe ? (fix ? L.latLng(fix.lat, fix.lng) : null) : az.a;
  function addAz(ll) {
    if (az.fromMe) az.b = ll;
    else if (!az.a || az.b) { az.a = ll; az.b = null; }
    else az.b = ll;
    drawAz();
  }
  function drawAz() {
    const a = azOrigin(), b = az.b;
    if (a && !az.fromMe) { azStart.setLatLng(a); setLayer(azStart, true); } else setLayer(azStart, false);
    let deg = null, d = 0;
    if (a && b) {
      deg = bearing(a, b);
      d = map.distance(a, b);
      azCasing.setLatLngs([a, b]);
      azLine.setLatLngs([a, b]);
      const pa = map.project(a, 16), pb = map.project(b, 16);
      azScreenDeg = Math.atan2(pb.x - pa.x, -(pb.y - pa.y)) / D2R;
      azEnd.setLatLng(b).setIcon(arrowIcon(azScreenDeg + getRot()));
      azLabel.setLatLng(b).setIcon(labelIcon(fmtDeg(deg) + '<small>' + fmtDist(d) + '</small>', 'az'));
      setLayer(azEnd, true);
      setLayer(azLabel, true);
    } else {
      azCasing.setLatLngs([]);
      azLine.setLatLngs([]);
      setLayer(azEnd, false);
      setLayer(azLabel, false);
    }
    const mag = deg === null ? null : norm(deg - settings.decl);
    $('az-deg').textContent = deg === null ? '—' : fmtDeg(deg);
    $('az-mag').textContent = mag === null ? '—' : fmtDeg(mag);
    $('az-mils').textContent = mag === null ? '—' : fmtMils(mag);
    $('az-back').textContent = deg === null ? '—' : fmtDeg(deg + 180);
    $('az-dist').textContent = deg === null ? '—' : fmtDist(d);
    $('needle').setAttribute('transform', 'rotate(' + (deg === null ? 0 : deg).toFixed(1) + ' 40 40)');
    $('az-me').setAttribute('aria-pressed', String(az.fromMe));
    $('az-hint').textContent = az.fromMe
      ? (!fix ? 'מחפש את המיקום שלך…' : !b ? 'הקש על היעד במפה. האזימוט יתעדכן תוך כדי הליכה.' : 'האזימוט והמרחק מתעדכנים לפי המיקום שלך.')
      : !a ? 'הקש על נקודת המוצא, ואחר כך על היעד.'
      : !b ? 'עכשיו הקש על היעד.'
      : 'הקשה נוספת על המפה מתחילה מדידה חדשה.';
    $('az-clear').disabled = !a && !b;
  }
  $('az-me').addEventListener('click', () => {
    if (az.fromMe) {
      az.fromMe = false;
      az.a = fix ? L.latLng(fix.lat, fix.lng) : null;
    } else {
      if (!startGps()) return;
      az.fromMe = true;
    }
    drawAz();
  });
  $('az-center').addEventListener('click', () => addAz(viewCenter()));
  $('az-clear').addEventListener('click', () => { az.a = az.b = null; az.fromMe = false; drawAz(); });
  $('decl').value = settings.decl;
  $('decl').addEventListener('input', (e) => {
    const v = parseFloat(e.target.value);
    if (!isNaN(v) && Math.abs(v) <= 20) { settings.decl = v; saveSettings(); drawAz(); }
  });

  // ---------- GPS tracking ----------
  const GPS = '#1F5FA8';
  let watchId = null, fix = null, follow = true, firstFix = true, lastErrToast = 0, wakeLock = null, recTimer = 0;
  let recording = false;
  let track = store.get('ihk-track', []);
  let locBtn = null, locBtn3 = null; // the "my location" button on the map, and its twin in the 3D view
  const accCircle = L.circle([0, 0], { radius: 1, color: GPS, weight: 1, fillOpacity: .12, interactive: false });
  const meDot = L.circleMarker([0, 0], { radius: 8, color: '#fff', weight: 3, fillColor: GPS, fillOpacity: 1, interactive: false });
  const headMarker = L.marker([0, 0], Object.assign({
    icon: L.divIcon({
      className: 'heading-ic', iconSize: [44, 44],
      html: '<div><svg viewBox="0 0 44 44" width="44" height="44"><path d="M22 1 L29 13 L22 10 L15 13 Z" fill="' + GPS + '" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"/></svg></div>'
    })
  }, passive));
  const trackLine = L.polyline(track.map((p) => [p[0], p[1]]), { color: GPS, weight: 4, opacity: .8, interactive: false }).addTo(map);

  async function keepAwake(on) {
    try {
      if (on && 'wakeLock' in navigator && document.visibilityState === 'visible') {
        if (wakeLock && !wakeLock.released) return;
        wakeLock = await navigator.wakeLock.request('screen');
      }
      else if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
    } catch (e) { /* not supported or refused; tracking still works */ }
  }
  document.addEventListener('visibilitychange', () => { if (watchId !== null && document.visibilityState === 'visible') keepAwake(true); });

  function startGps() {
    if (!navigator.geolocation) { toast('הדפדפן הזה לא תומך באיתור מיקום.'); return false; }
    if (watchId !== null) return true;
    firstFix = true;
    follow = true;
    watchId = navigator.geolocation.watchPosition(onFix, onGpsError, { enableHighAccuracy: true, maximumAge: 1000, timeout: 30000 });
    keepAwake(true);
    renderGps();
    return true;
  }
  function stopGps() {
    if (watchId !== null) navigator.geolocation.clearWatch(watchId);
    watchId = null;
    if (az.fromMe) { az.fromMe = false; az.a = fix ? L.latLng(fix.lat, fix.lng) : null; }
    fix = null;
    [accCircle, meDot, headMarker].forEach((l) => setLayer(l, false));
    setRecording(false);
    keepAwake(false);
    drawAz();
    renderGps();
  }
  function onGpsError(err) {
    if (err.code === 1) {
      toast('אין הרשאת מיקום. אפשר לאשר אותה בהגדרות הדפדפן עבור האתר הזה.');
      stopGps();
    } else if (Date.now() - lastErrToast > 60000) {
      lastErrToast = Date.now();
      toast('אין כרגע קליטת GPS. ממשיך לנסות.');
    }
  }
  function onFix(p) {
    const c = p.coords;
    fix = { lat: c.latitude, lng: c.longitude, acc: c.accuracy, alt: c.altitude, speed: c.speed, heading: c.heading, t: p.timestamp || Date.now() };
    const ll = L.latLng(fix.lat, fix.lng);
    accCircle.setLatLng(ll).setRadius(fix.acc);
    meDot.setLatLng(ll);
    setLayer(accCircle, true);
    setLayer(meDot, true);
    const moving = typeof c.heading === 'number' && !isNaN(c.heading) && (c.speed || 0) > 0.6;
    if (moving) {
      headMarker.setLatLng(ll);
      setLayer(headMarker, true);
      turnIcons();
    } else setLayer(headMarker, false);
    if (follow) {
      if (firstFix) map.setView(ll, Math.max(map.getZoom(), 15));
      else map.panTo(ll, { animate: true });
    }
    firstFix = false;
    if (recording && fix.acc <= 50) addTrackPoint(fix);
    if (az.fromMe) drawAz();
    renderGps();
  }
  map.on('dragstart', () => { if (follow && watchId !== null) { follow = false; renderGps(); } });

  // Arrow icons stay upright on a rotated map, so their direction is turned by the map rotation.
  function turnIcons() {
    const turn = (m, deg) => {
      const el = map.hasLayer(m) && m.getElement();
      if (el && el.firstChild) el.firstChild.style.transform = 'rotate(' + norm(deg).toFixed(1) + 'deg)';
    };
    if (fix && typeof fix.heading === 'number' && !isNaN(fix.heading)) turn(headMarker, fix.heading + getRot());
    turn(azEnd, azScreenDeg + getRot());
    if (svBearing !== null) turn(svCam, svBearing + getRot());
  }

  function addTrackPoint(f) {
    const last = track[track.length - 1];
    if (last && map.distance([last[0], last[1]], [f.lat, f.lng]) < Math.max(4, f.acc / 3)) return;
    track.push([Number(f.lat.toFixed(6)), Number(f.lng.toFixed(6)), f.alt == null ? null : Math.round(f.alt), f.t]);
    trackLine.addLatLng([f.lat, f.lng]);
    store.set('ihk-track', track);
  }
  function setRecording(on) {
    recording = on;
    clearInterval(recTimer);
    if (on) recTimer = setInterval(renderGps, 1000);
  }
  function trackLen() { return pathLen(track.map((p) => L.latLng(p[0], p[1]))); }

  function renderGps() {
    const on = watchId !== null;
    const tg = $('g-toggle');
    tg.textContent = on ? 'עצירת מעקב' : 'הפעלת מעקב';
    tg.classList.toggle('primary', !on);
    $('g-follow').disabled = !on;
    $('g-follow').setAttribute('aria-pressed', String(on && follow));
    $('g-dot').className = 'dot' + (on ? (fix ? ' live' : ' wait') : '');
    $('g-status').textContent = !on ? 'המעקב כבוי.' : !fix ? 'מחפש קליטת GPS…' : follow ? 'המעקב פעיל, המפה עוקבת אחריך.' : 'המעקב פעיל. הקש מרכוז עליי כדי לחזור למיקום.';
    $('g-coord').textContent = fix ? fmtCoord(fix.lat, fix.lng, settings.coordFmt) : '—';
    $('g-alt').textContent = fix && fix.alt != null ? Math.round(fix.alt) + ' מ׳' : '—';
    $('g-speed').textContent = fix && fix.speed != null && !isNaN(fix.speed) ? (fix.speed * 3.6).toFixed(1) + ' קמ״ש' : '—';
    $('g-acc').textContent = fix ? '±' + Math.round(fix.acc) + ' מ׳' : '—';
    $('g-rec').textContent = recording ? 'עצירת הקלטה' : 'הקלטת מסלול';
    $('g-rec').setAttribute('aria-pressed', String(recording));
    $('g-gpx').disabled = track.length < 2;
    $('g-clear').disabled = !track.length;
    $('g-rec-dist').textContent = fmtDist(trackLen());
    const t0 = track.length ? track[0][3] : 0;
    const t1 = recording ? Date.now() : (track.length ? track[track.length - 1][3] : 0);
    $('g-rec-time').textContent = fmtClock(track.length ? t1 - t0 : 0);
    $('g-rec-line').hidden = !track.length && !recording;
    [locBtn, locBtn3].forEach((b) => {
      if (!b) return;
      b.classList.toggle('on', on);
      b.classList.toggle('follow', on && follow);
    });
  }
  $('g-toggle').addEventListener('click', () => { if (watchId === null) startGps(); else stopGps(); });
  $('g-follow').addEventListener('click', () => {
    follow = !follow;
    if (follow && fix) map.panTo([fix.lat, fix.lng]);
    renderGps();
  });
  $('g-rec').addEventListener('click', () => {
    if (!recording) { if (!startGps()) return; setRecording(true); if (fix && fix.acc <= 50) addTrackPoint(fix); }
    else setRecording(false);
    renderGps();
  });
  $('g-clear').addEventListener('click', () => {
    if (!confirm('למחוק את המסלול המוקלט?')) return;
    track = [];
    trackLine.setLatLngs([]);
    store.set('ihk-track', track);
    renderGps();
  });
  $('g-gpx').addEventListener('click', () => {
    const pts = track.map((p) => '<trkpt lat="' + p[0] + '" lon="' + p[1] + '">' + (p[2] != null ? '<ele>' + p[2] + '</ele>' : '') + '<time>' + new Date(p[3]).toISOString() + '</time></trkpt>').join('\n');
    downloadGpx('מסלול מוקלט', '<trk><name>מסלול מוקלט</name><trkseg>\n' + pts + '\n</trkseg></trk>');
  });

  function centerOnMe() { // the "my location" button (on the map, and in the 3D view)
    if (watchId === null) startGps();
    else { follow = true; if (fix) map.setView([fix.lat, fix.lng], Math.max(map.getZoom(), 15)); renderGps(); }
  }
  const Locate = L.Control.extend({
    options: { position: 'topleft' },
    onAdd() {
      const b = L.DomUtil.create('button', 'loc-btn leaflet-bar');
      b.type = 'button';
      b.title = 'המיקום שלי';
      b.setAttribute('aria-label', 'המיקום שלי');
      b.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2.5" fill="currentColor"/><path d="M12 1v4M12 19v4M1 12h4M19 12h4"/></svg>';
      L.DomEvent.disableClickPropagation(b);
      b.addEventListener('click', centerOnMe);
      locBtn = b;
      return b;
    }
  });
  new Locate().addTo(map);

  // ---------- GPX export ----------
  function downloadGpx(name, body) {
    const xml = '<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Israel hiking map" xmlns="http://www.topografix.com/GPX/1/1">\n' + body + '\n</gpx>\n';
    const url = URL.createObjectURL(new Blob([xml], { type: 'application/gpx+xml' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name + ' ' + new Date().toISOString().slice(0, 10) + '.gpx';
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  // ---------- Route finder (מסלולים) ----------
  // data/routes.json, made by tools/build_data.py: facts about every named marked trail (length, climb,
  // shape, start, water, road access). data/featured.json: hand-picked hikes with a description, linked to
  // those trails by name. All the matching runs here on the phone, without a server: hard limits (kind of
  // trail, where), then the wishes. Trails that meet every wish come first; when there are few, trails that
  // miss one wish by a little are shown too, with what is different about them.
  const REGIONS = [
    ['north', 'גליל עליון וגולן'], ['galil', 'גליל תחתון, כנרת ועמקים'], ['carmel', 'כרמל וחוף הצפון'],
    ['center', 'שרון ומרכז'], ['samaria', 'שומרון ובקעת הירדן'], ['jerusalem', 'ירושלים והרי יהודה'],
    ['shfela', 'שפלה והחוף הדרומי'], ['judean', 'מדבר יהודה וים המלח'], ['negevN', 'צפון הנגב'],
    ['negevH', 'הר הנגב ומכתש רמון'], ['arava', 'ערבה'], ['eilat', 'אילת והרי אילת']
  ];
  const REGION_NAME = Object.fromEntries(REGIONS);
  const DESERT = new Set(['judean', 'negevN', 'negevH', 'arava', 'eilat']);
  // Rough lines, good enough to sort trails into the areas walkers know.
  function regionOf(lat, lon) {
    if (lat >= 32.95 || (lat >= 32.7 && lon >= 35.6)) return 'north';
    if (lat >= 32.4) return lon < 35.12 ? 'carmel' : 'galil';
    if (lat >= 31.9) return lon < 35.0 ? 'center' : 'samaria';
    if (lat >= 31.35) return lon >= 35.3 ? 'judean' : lon >= 34.93 ? 'jerusalem' : 'shfela';
    if (lat >= 30.95) return lon >= 35.3 ? 'judean' : 'negevN';
    if (lat >= 30.25) return lon >= 35.1 ? 'arava' : 'negevH';
    return lat >= 29.75 ? 'arava' : 'eilat';
  }
  const SEASONS = [['winter', 'חורף'], ['spring', 'אביב'], ['summer', 'קיץ'], ['autumn', 'סתיו']];
  const SEASON_NAME = Object.fromEntries(SEASONS);
  const seasonNow = () => ['winter', 'winter', 'spring', 'spring', 'spring', 'summer', 'summer', 'summer', 'summer', 'autumn', 'autumn', 'winter'][new Date().getMonth()];
  const DIFF_NAME = ['', 'קל', 'בינוני', 'קשה', 'קשה מאוד'];
  const SHAPE_NAME = ['מעגלי', 'קווי', 'מפוצל'];
  const WATER_NAME = ['מעיין', 'ברזייה', 'מפל'];
  const OPTS = {
    where: [['all', 'בכל הארץ'], ['view', 'באזור שמוצג במפה'], ['me', 'קרוב אליי']].concat(REGIONS),
    radius: [['10', '10 ק״מ'], ['25', '25 ק״מ'], ['50', '50 ק״מ'], ['100', '100 ק״מ']],
    len: [['', 'לא משנה'], ['0-5', 'עד 5 ק״מ'], ['5-10', '5–10 ק״מ'], ['10-15', '10–15 ק״מ'], ['15-25', '15–25 ק״מ'], ['25-50', '25–50 ק״מ'], ['50-', 'מעל 50 ק״מ']],
    time: [['', 'לא משנה'], ['0-2', 'עד שעתיים'], ['2-4', '2–4 שעות'], ['4-6', '4–6 שעות'], ['6-9', 'יום מלא (6–9 שעות)'], ['9-', 'יותר מיום']],
    climb: [['', 'לא משנה'], ['150', 'עד 150 מ׳'], ['300', 'עד 300 מ׳'], ['600', 'עד 600 מ׳'], ['1000', 'עד 1,000 מ׳']],
    season: [['', 'לא משנה'], ['now', 'עכשיו (' + SEASON_NAME[seasonNow()] + ')']].concat(SEASONS)
  };
  const FIND_DEFAULT = { kind: 'h', where: 'all', radius: '25', len: '', time: '', climb: '', season: '', diff: [], shape: '', water: false, family: false, car: false, view: false };
  const F = Object.assign({}, FIND_DEFAULT, settings.find || {});
  const PAGE = 25;
  let routesState = '', routesList = [], routesById = new Map(), myPos = null, locating = false;
  let findView = 'form', found = { full: [], near: [] }, shownCount = PAGE, current = null;
  let findMode = settings.findMode === 'views' ? 'views' : 'routes';

  function fillSelect(id, opts, value) {
    const sel = $(id);
    sel.replaceChildren(...opts.map(([v, t]) => { const o = document.createElement('option'); o.value = v; o.textContent = t; return o; }));
    sel.value = value;
  }
  function fmtHours(h) {
    if (h > 10) return 'כ־' + Math.ceil(h / 8) + ' ימי הליכה';
    const mins = Math.max(5, Math.round(h * 60 / 5) * 5), hh = Math.floor(mins / 60), mm = mins % 60;
    return hh && mm ? hh + ':' + pad(mm, 2) + ' ש׳' : hh ? hh + ' ש׳' : mm + ' דק׳';
  }
  const fmtKm = (km) => km < 1 ? Math.max(10, Math.round(km * 100) * 10) + ' מ׳' : (km < 10 ? km.toFixed(1) : Math.round(km)) + ' ק״מ';

  // Everything the finder needs about one trail, worked out from the build's facts.
  function deriveRoute(r, f) {
    const lat = r.s[0] / 1e5, lon = r.s[1] / 1e5, bike = r.k === 'm', has = r.up != null;
    const km = f && f.km ? f.km : r.km;
    const up = has ? r.up : 0, dn = has ? r.dn : 0, avg = (up + dn) / 2;
    // Walking time: DIN 33466 (4 km/h, 300 m up and 500 m down an hour, the smaller part counts half),
    // averaged over both directions of a one-way trail. Mountain bike: 12 km/h and 600 m up an hour.
    const din = (a, b) => { const h = km / 4, v = a / 300 + b / 500; return Math.max(h, v) + Math.min(h, v) / 2; };
    const hours = f && f.hours ? f.hours : bike ? km / 12 + avg / 600 : (din(up, dn) + din(dn, up)) / 2;
    // Effort: kilometres plus 1 for each 100 m of climbing, plus 2 for a very steep stretch.
    const effort = (bike ? km / 3 : km) + avg / 100 + ((r.st || 0) >= (bike ? 20 : 25) ? 2 : 0);
    const lim = bike ? [6, 12, 20] : [6, 13, 22];
    const diff = effort <= lim[0] ? 1 : effort <= lim[1] ? 2 : effort <= lim[2] ? 3 : 4;
    const region = regionOf(lat, lon);
    const water = f && f.water != null ? f.water : (r.wn || 0) > 0;
    // Season: desert areas are for the cool months; elsewhere summer suits trails with water or height.
    const seasons = f && f.seasons ? f.seasons
      : DESERT.has(region) ? ['winter', 'spring', 'autumn']
      : water || (r.hi || 0) >= 800 ? ['winter', 'spring', 'summer', 'autumn'] : ['winter', 'spring', 'autumn'];
    const shape = f && f.loop != null ? (f.loop ? 0 : 1) : r.sh;
    const family = f && f.family != null ? f.family : !bike && diff === 1 && (r.st || 0) < 25;
    const pts = decodePts(r.p) || [[lat, lon]];
    return { r, f, id: r.id, name: r.n, kind: r.k, lat, lon, km, up: has ? up : null, dn: has ? dn : null, hours, diff, region, water, seasons, shape, family, car: r.car === 1, pts };
  }
  // Points along the trail every ~500 m (routes.json 'p'): 1e-4 degrees, as [lat0, lon0, dlat1, dlon1, ...].
  function decodePts(p) {
    if (!p || p.length < 2) return null;
    let y = p[0], x = p[1];
    const out = [[y / 1e4, x / 1e4]];
    for (let i = 2; i < p.length; i += 2) { y += p[i]; x += p[i + 1]; out.push([y / 1e4, x / 1e4]); }
    return out;
  }
  // Straight-line kilometres from a point to the nearest of a list of points.
  function nearestKm(ref, pts) {
    const k = Math.cos(ref.lat * D2R);
    let best = Infinity;
    for (const [y, x] of pts) {
      const dy = y - ref.lat, dx = (x - ref.lng) * k, d = dy * dy + dx * dx;
      if (d < best) best = d;
    }
    return Math.sqrt(best) * 111.195;
  }

  function loadRoutes() {
    if (routesState === 'done' || routesState === 'loading') return routesState === 'done' ? Promise.resolve() : loadRoutes.p;
    routesState = 'loading';
    renderFindStatus();
    loadRoutes.p = Promise.all([getData('routes.json'), getFeatured()]).then(([rd, fd]) => {
      const feat = new Map();
      (fd.hikes || []).forEach((h) => feat.set(h.osm, h));
      routesList = rd.r.map((r) => {
        const f = feat.get(r.n);
        return deriveRoute(r, f && r.k === 'h' && (!f.mark || f.mark === r.m) ? f : null);
      });
      routesById = new Map(routesList.map((x) => [x.id, x]));
      routesState = 'done';
      renderFindStatus();
      refreshCount();
    }).catch(() => { routesState = 'failed'; renderFindStatus(); });
    return loadRoutes.p;
  }
  // data/featured.json: hand-picked hikes ('hikes') and viewpoints ('views').
  let featuredP = null;
  const getFeatured = () => featuredP || (featuredP = getData('featured.json').catch(() => ({ hikes: [], views: [] })));
  function openFinder() {
    if (findMode === 'views') { loadViews(); if (VF.where === 'me') locateMe(); }
    else { loadRoutes(); if (F.where === 'me') locateMe(); }
    showFindView(findView);
  }
  // back: { label, fn } when opened from another page (a viewpoint), to return there.
  function openRouteById(id, back) {
    loadRoutes().then(() => {
      const x = routesById.get(id);
      if (!x) { toast('אין פרטים על השביל הזה.'); return; }
      findMode = 'routes';
      setTab('find', true);
      showDetail(x, true, back);
    });
  }
  function renderFindStatus() {
    const el = $('f-status');
    let t = '';
    if (routesState === 'loading') t = 'טוען את רשימת המסלולים…';
    else if (routesState === 'failed') t = 'רשימת המסלולים לא זמינה כרגע. בדוק את החיבור ונסה שוב.';
    else if (F.where === 'me' && locating) t = 'מאתר את המיקום שלך…';
    el.textContent = t;
    el.hidden = !t;
  }

  // ---------- Matching ----------
  const parseRange = (spec) => { const [a, b] = spec.split('-'); return [a ? +a : 0, b ? +b : Infinity]; };
  // 0: within the range, 1: a little outside it, 2: far outside it.
  function rangeMiss(v, spec, tolAbs, tolRel) {
    if (!spec) return 0;
    const [lo, hi] = parseRange(spec);
    if (v >= lo && v <= hi) return 0;
    const edge = v < lo ? lo : hi;
    return Math.abs(v - edge) <= Math.max(tolAbs, tolRel * edge) ? 1 : 2;
  }
  const refPoint = (where) => where === 'me' ? myPos : map.getCenter();
  function evaluate(x, ref, view) {
    if (x.kind !== F.kind) return null;
    if (x.km < 0.8 && !x.f) return null; // bits of trail, not walks
    // From the walker, the distance is to the nearest part of the trail (a long trail can start far away
    // and still pass nearby); "in the map area" is any part of the trail on the screen.
    const dist = ref ? nearestKm(ref, x.pts) : null;
    if (F.where === 'me' && (dist == null || dist > +F.radius)) return null;
    if (F.where === 'view' && !x.pts.some((p) => view.contains(p))) return null;
    if (REGION_NAME[F.where] && x.region !== F.where) return null;
    const why = [];
    let out = false;
    const check = (lvl, text) => { if (lvl === 2) out = true; else if (lvl === 1) why.push(text); };
    if (F.len) check(rangeMiss(x.km, F.len, 1.5, 0.3), (x.km > parseRange(F.len)[1] ? 'ארוך יותר: ' : 'קצר יותר: ') + fmtKm(x.km));
    if (F.time) check(rangeMiss(x.hours, F.time, 0.75, 0.3), (x.hours > parseRange(F.time)[1] ? 'ארוך יותר: ' : 'קצר יותר: ') + fmtHours(x.hours));
    if (F.climb && x.up != null) check(rangeMiss(x.up, '0-' + F.climb, 80, 0.3), 'טיפוס של ' + x.up + ' מ׳');
    if (F.diff.length && !F.diff.includes(x.diff)) {
      check(F.diff.some((d) => Math.abs(d - x.diff) === 1) ? 1 : 2, 'רמת קושי: ' + DIFF_NAME[x.diff]);
    }
    if (F.shape === 'loop' && x.shape !== 0) check(1, x.shape === 1 ? 'קווי, לא מעגלי' : 'לא ברור אם הוא מעגלי');
    if (F.shape === 'line' && x.shape !== 1) check(1, x.shape === 0 ? 'מעגלי, לא קווי' : 'לא ברור אם הוא קווי');
    const season = F.season === 'now' ? seasonNow() : F.season;
    if (season && !x.seasons.includes(season)) check(1, 'פחות מתאים ל' + SEASON_NAME[season]);
    if (F.water && !x.water) check(1, 'בלי מים מסומנים בדרך');
    if (F.family && F.kind === 'h' && !x.family) check(x.diff <= 2 ? 1 : 2, 'פחות מתאים למשפחות');
    if (F.car && !x.car) check(1, 'אין כביש סלול ליד ההתחלה');
    if (F.view && !(x.r.vp && x.r.vp.length)) check(1, 'בלי תצפית בדרך');
    if (out || why.length > 1) return null;
    // Near me: strictly by distance. Elsewhere: nearer the map centre first, a hand-picked hike as if nearer.
    const score = F.where === 'me' ? dist : (dist == null ? 0 : dist) * (x.f ? 0.5 : 1) + (x.f ? -1 : 0);
    return { x, why, dist, score };
  }
  function runMatch() {
    if (routesState !== 'done') return { full: [], near: [] };
    const ref = refPoint(F.where), view = map.getBounds();
    const all = routesList.map((x) => evaluate(x, ref, view)).filter(Boolean);
    const by = (a, b) => a.score - b.score;
    return { full: all.filter((m) => !m.why.length).sort(by), near: all.filter((m) => m.why.length).sort(by) };
  }
  function refreshCount() {
    const btn = $('f-go');
    if (routesState !== 'done' || (F.where === 'me' && !myPos)) {
      btn.textContent = 'מצא מסלולים';
      btn.disabled = routesState === 'failed';
      return;
    }
    const m = runMatch();
    btn.disabled = !m.full.length && !m.near.length;
    btn.textContent = m.full.length ? 'הצגת ' + m.full.length + ' מסלולים'
      : m.near.length ? 'הצגת ' + m.near.length + ' מסלולים קרובים' : 'אין מסלולים מתאימים';
  }

  // ---------- Filter form ----------
  function renderForm() {
    fillSelect('f-where', OPTS.where, F.where);
    fillSelect('f-radius', OPTS.radius, F.radius);
    fillSelect('f-len', OPTS.len, F.len);
    fillSelect('f-time', OPTS.time, F.time);
    fillSelect('f-climb', OPTS.climb, F.climb);
    fillSelect('f-season', OPTS.season, F.season);
    syncForm();
  }
  function syncForm() {
    document.querySelectorAll('#f-kind button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === F.kind)));
    document.querySelectorAll('#f-shape button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === F.shape)));
    document.querySelectorAll('#f-diff button').forEach((b) => b.setAttribute('aria-pressed', String(F.diff.includes(+b.dataset.v))));
    document.querySelectorAll('#f-extra button').forEach((b) => b.setAttribute('aria-pressed', String(!!F[b.dataset.v])));
    $('f-radius-row').hidden = F.where !== 'me';
    $('f-extra').querySelector('[data-v="family"]').hidden = F.kind === 'm';
  }
  function changed() {
    settings.find = F;
    saveSettings();
    syncForm();
    if (F.where === 'me') locateMe();
    renderFindStatus();
    refreshCount();
  }
  // The walker's position for "near me": from the GPS tab when it is tracking, else asked for here with
  // high accuracy, and asked again when older than two minutes. Resolves when there is an answer.
  let myAcc = null, myTime = 0, locateP = null;
  function locateMe() {
    const setMe = (lat, lng, acc) => { myPos = L.latLng(lat, lng); myAcc = acc; myTime = Date.now(); };
    if (fix && Date.now() - fix.t < 60000) { setMe(fix.lat, fix.lng, fix.acc); return Promise.resolve(); }
    if (myPos && Date.now() - myTime < 120000) return Promise.resolve();
    if (!navigator.geolocation) return Promise.resolve();
    if (locateP) return locateP;
    locating = true;
    renderFindStatus();
    renderViewStatus();
    locateP = new Promise((resolve) => {
      navigator.geolocation.getCurrentPosition((p) => { setMe(p.coords.latitude, p.coords.longitude, p.coords.accuracy); resolve(); }, () => {
        if (!myPos) toast('לא הצלחתי לאתר את המיקום שלך. אפשר לבחור אזור במקום.');
        resolve();
      }, { enableHighAccuracy: true, timeout: 20000, maximumAge: 60000 });
    }).then(() => {
      locating = false;
      locateP = null;
      renderFindStatus();
      refreshCount();
      renderViewStatus();
      refreshViewCount();
    });
    return locateP;
  }
  // "עד 25 ק״מ ממך, בקו אווירי", and a word when the position is rough.
  const nearMeText = (radius) => 'עד ' + radius + ' ק״מ ממך, בקו אווירי' + (myAcc > 1000 ? ' (המיקום שלך משוער, בטווח של כ־' + fmtDist(myAcc) + ')' : '');
  [['f-where', 'where'], ['f-radius', 'radius'], ['f-len', 'len'], ['f-time', 'time'], ['f-climb', 'climb'], ['f-season', 'season']].forEach(([id, k]) => {
    $(id).addEventListener('change', (e) => { F[k] = e.target.value; changed(); });
  });
  document.querySelectorAll('#f-kind button').forEach((b) => b.addEventListener('click', () => { F.kind = b.dataset.v; changed(); }));
  document.querySelectorAll('#f-shape button').forEach((b) => b.addEventListener('click', () => { F.shape = b.dataset.v; changed(); }));
  document.querySelectorAll('#f-diff button').forEach((b) => b.addEventListener('click', () => {
    const v = +b.dataset.v;
    F.diff = F.diff.includes(v) ? F.diff.filter((d) => d !== v) : F.diff.concat(v).sort();
    changed();
  }));
  document.querySelectorAll('#f-extra button').forEach((b) => b.addEventListener('click', () => { F[b.dataset.v] = !F[b.dataset.v]; changed(); }));
  $('f-reset').addEventListener('click', () => { Object.assign(F, FIND_DEFAULT, { diff: [] }); renderForm(); changed(); });
  $('f-go').addEventListener('click', async () => {
    if (F.where === 'me') { await locateMe(); if (!myPos) return; }
    found = runMatch();
    shownCount = PAGE;
    findLayer.clearLayers();
    renderResults();
    showFindView('results');
  });
  // The map moved: "in the map area" and the distances depend on it.
  map.on('moveend', () => {
    if (tab === 'find' && sheetOpen && findView === 'form') { if (findMode === 'views') refreshViewCount(); else refreshCount(); }
  });

  // ---------- Results ----------
  // Six screens: a form, results and one item's details, for trails and for viewpoints.
  function showFindView(v) {
    findView = v;
    const routes = findMode !== 'views';
    $('find-form').hidden = !(routes && v === 'form');
    $('find-results').hidden = !(routes && v === 'results');
    $('find-detail').hidden = !(routes && v === 'detail');
    $('vf-form').hidden = !(!routes && v === 'form');
    $('vf-results').hidden = !(!routes && v === 'results');
    $('vf-detail').hidden = !(!routes && v === 'detail');
    $('f-mode').hidden = v !== 'form';
    document.querySelectorAll('#f-mode button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === findMode)));
    if (v === 'form') {
      if (routes) { renderForm(); renderFindStatus(); refreshCount(); }
      else { renderViewForm(); renderViewStatus(); refreshViewCount(); }
    }
    $('sheet-body').scrollTop = 0;
  }
  function setFindMode(mode) {
    findMode = mode;
    settings.findMode = mode;
    saveSettings();
    openFinder();
  }
  document.querySelectorAll('#f-mode button').forEach((b) => b.addEventListener('click', () => { if (b.dataset.v !== findMode) { findView = 'form'; setFindMode(b.dataset.v); } }));
  const markColor = (x) => x.r.nat ? MARK.orange[0] : MARK[x.r.m] ? MARK[x.r.m][0] : x.kind === 'm' ? '#1F5FA8' : '#C62E2E';
  function routeItem(m) {
    const x = m.x;
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'rt';
    const bl = document.createElement('span');
    bl.className = 'blaze';
    bl.style.setProperty('--c', markColor(x));
    const main = document.createElement('span');
    main.className = 'rt-main';
    const name = document.createElement('span');
    name.className = 'rt-name';
    name.textContent = x.name;
    if (x.f) { const st = document.createElement('span'); st.className = 'rt-star'; st.textContent = '★ מומלץ'; name.append(st); }
    const sub = document.createElement('span');
    sub.className = 'rt-sub';
    sub.textContent = [fmtKm(x.km), fmtHours(x.hours), x.up != null ? 'עלייה ' + x.up + ' מ׳' : '', DIFF_NAME[x.diff], SHAPE_NAME[x.shape]].filter(Boolean).join(' · ');
    main.append(name, sub);
    const tags = [x.water ? '💧 מים' : '', x.family ? 'למשפחות' : '', x.car ? 'ליד כביש' : '', REGION_NAME[x.region]].filter(Boolean);
    if (tags.length) { const t = document.createElement('span'); t.className = 'rt-tags'; t.textContent = tags.join(' · '); main.append(t); }
    if (m.why.length) { const w = document.createElement('span'); w.className = 'rt-why'; w.textContent = m.why.join(' · '); main.append(w); }
    b.append(bl, main);
    if (m.dist != null && F.where === 'me') {
      const d = document.createElement('span');
      d.className = 'rt-dist';
      d.textContent = fmtKm(m.dist) + ' ממך';
      b.append(d);
    }
    b.addEventListener('click', () => showDetail(x));
    li.append(b);
    return li;
  }
  function renderResults() {
    const { full, near } = found;
    $('fr-title').textContent = full.length ? full.length + ' מסלולים מתאימים' : 'אין התאמה מלאה';
    const where = F.where === 'me' ? nearMeText(F.radius) : F.where === 'view' ? 'באזור שמוצג במפה' : REGION_NAME[F.where] || 'בכל הארץ';
    $('fr-sub').textContent = (F.kind === 'm' ? 'אופני שטח' : 'הליכה') + ', ' + where + '. ' + (!full.length ? '' : F.where === 'me' ? 'הקרובים ראשונים.' : 'המומלצים והקרובים ראשונים.');
    $('fr-list').replaceChildren(...full.slice(0, shownCount).map(routeItem));
    const nearShown = full.length < 10 ? near.slice(0, 10) : [];
    $('fr-near').replaceChildren(...nearShown.map(routeItem));
    $('fr-near-title').hidden = $('fr-near-sub').hidden = !nearShown.length;
    $('fr-more').hidden = full.length <= shownCount;
  }
  $('fr-more').addEventListener('click', () => { shownCount += PAGE; renderResults(); });
  $('fr-edit').addEventListener('click', () => showFindView('form'));

  // ---------- One route: details, on the map, GPX ----------
  addPane('findLine', 365);
  const findLayer = L.layerGroup().addTo(map);
  const lineCache = new Map();
  let fromPopup = false;
  // The trail's lines, from the same squares the map draws trails from.
  function routeLines(x) {
    if (lineCache.has(x.id)) return lineCache.get(x.id);
    const seen = new Set(), lines = [];
    const p = Promise.all(x.r.c.map((c) => getData('hike/' + c + '.json').then((d) => {
      const mine = new Set();
      d.r.forEach((r, i) => {
        if (r[4] === x.id || (r[4] === undefined && r[0] === x.r.n && r[1] === x.r.m && r[2] === x.r.k)) mine.add(i);
      });
      d.w.forEach(([id, rs, g]) => {
        if (!seen.has(id) && rs.some((i) => mine.has(i))) { seen.add(id); lines.push(decode(g)); }
      });
    }).catch(() => {}))).then(() => lines);
    lineCache.set(x.id, p);
    p.then((l) => { if (!l.length) lineCache.delete(x.id); });
    return p;
  }
  async function showOnMap(x) {
    const lines = await routeLines(x);
    findLayer.clearLayers();
    if (!lines.length) { toast('לא הצלחתי לטעון את קו המסלול.'); return; }
    const opt = { pane: 'findLine', interactive: false };
    L.polyline(lines, Object.assign({ color: '#FFC300', weight: 14, opacity: .45 }, opt)).addTo(findLayer);
    L.polyline(lines, Object.assign({ color: '#FFFFFF', weight: 7, opacity: .95 }, opt)).addTo(findLayer);
    L.polyline(lines, Object.assign({ color: markColor(x), weight: 4 }, opt)).addTo(findLayer);
    const dot = (ll, color, label) => L.circleMarker(ll, { pane: 'findLine', radius: 8, color: '#fff', weight: 3, fillColor: color, fillOpacity: 1 })
      .bindTooltip(label, { direction: 'top', offset: [0, -8] }).addTo(findLayer);
    dot([x.lat, x.lon], '#2E8048', 'התחלה' + (x.car ? ', ליד כביש' : ''));
    if (x.r.e && x.shape === 1) dot([x.r.e[0] / 1e5, x.r.e[1] / 1e5], '#C62E2E', 'סוף');
    current = x;
    map.fitBounds(L.latLngBounds(lines.flat()), { padding: [40, 40], maxZoom: 15 });
  }
  let fdBack = null;
  function showDetail(x, viaPopup, back) {
    fromPopup = !!viaPopup;
    fdBack = back || null;
    $('fd-back').textContent = back ? back.label : fromPopup ? 'לחיפוש מסלולים' : 'חזרה לרשימה';
    $('fd-blaze').style.setProperty('--c', markColor(x));
    $('fd-name').textContent = x.name;
    const mark = x.r.nat ? 'שביל ישראל' : MARK[x.r.m] ? 'סימון ' + MARK[x.r.m][1] : '';
    $('fd-sub').textContent = [x.f ? '★ מסלול מומלץ' : '', REGION_NAME[x.region], x.kind === 'm' ? 'שביל אופני שטח' : 'שביל הליכה', mark].filter(Boolean).join(' · ');
    $('fd-desc').textContent = (x.f && x.f.desc) || '';
    $('fd-desc').hidden = !(x.f && x.f.desc);
    $('fd-km').textContent = fmtKm(x.km);
    $('fd-time').textContent = fmtHours(x.hours);
    $('fd-up').textContent = x.up != null ? x.up + ' מ׳' : '—';
    $('fd-dn').textContent = x.dn != null ? x.dn + ' מ׳' : '—';
    $('fd-diff').textContent = DIFF_NAME[x.diff];
    $('fd-diff').className = 'lvl-' + x.diff;
    $('fd-shape').textContent = SHAPE_NAME[x.shape];
    $('fd-alt').textContent = x.r.lo != null ? x.r.lo + ' – ' + x.r.hi + ' מ׳' : '—';
    $('fd-steep').textContent = x.r.st != null ? x.r.st + '%' : '—';
    const notes = [];
    if (x.r.w && x.r.w.length) {
      const named = x.r.w.filter((w) => w[3]).map((w) => w[3]);
      const kinds = [...new Set(x.r.w.map((w) => WATER_NAME[w[2]]))];
      notes.push('💧 מים בדרך: ' + (named.length ? named.slice(0, 5).join(', ') + (x.r.wn > 5 ? ' ועוד' : '') : kinds.join(', ')));
    } else if (x.f && x.f.water) notes.push('💧 יש מים לאורך המסלול');
    else notes.push('אין מעיינות או ברזיות מסומנים ליד השביל. כדאי לקחת מספיק מים.');
    notes.push(x.car ? '🚗 נקודת ההתחלה ליד כביש סלול או חניה' : x.r.car === 2 ? 'הכביש הסלול הקרוב לא בנקודת ההתחלה אלא לאורך השביל' : 'אין כביש סלול ליד נקודת ההתחלה, ייתכן שצריך דרך עפר');
    if (x.shape === 1) notes.push('מסלול קווי: הסוף רחוק מההתחלה, צריך הסעה או חזרה באותה דרך');
    notes.push('עונה מומלצת: ' + x.seasons.map((s) => SEASON_NAME[s]).join(', ') + (x.family ? ' · מתאים למשפחות' : ''));
    if (myPos) {
      const near = nearestKm(myPos, x.pts), start = map.distance(myPos, [x.lat, x.lon]) / 1000;
      notes.push('📍 ' + fmtKm(near) + ' ממך בקו אווירי' + (start - near > 1 ? ' לנקודה הקרובה בשביל, ' + fmtKm(start) + ' לנקודת ההתחלה' : ''));
    }
    if (x.r.vp && x.r.vp.length) notes.push(viewLinks('🔭 תצפיות בדרך: ', x.r.vp, { label: 'חזרה למסלול', fn: () => openRouteById(x.id) }));
    $('fd-notes').replaceChildren(...notes.map((t) => { const li = document.createElement('li'); li.append(t); return li; }));
    const ll = x.lat.toFixed(5) + ',' + x.lon.toFixed(5);
    $('fd-waze').href = 'https://waze.com/ul?ll=' + ll + '&navigate=yes';
    $('fd-gmaps').href = 'https://www.google.com/maps/dir/?api=1&destination=' + ll;
    current = x;
    showFindView('detail');
  }
  $('fd-back').addEventListener('click', () => {
    if (fdBack) fdBack.fn();
    else showFindView(fromPopup || !found.full.length && !found.near.length ? 'form' : 'results');
  });
  $('fd-show').addEventListener('click', () => { if (current) showOnMap(current); });
  $('fd-gpx').addEventListener('click', async () => {
    if (!current) return;
    const x = current, lines = await routeLines(x);
    if (!lines.length) { toast('לא הצלחתי לטעון את קו המסלול.'); return; }
    const segs = lines.map((l) => '<trkseg>' + l.map(([a, b]) => '<trkpt lat="' + a.toFixed(5) + '" lon="' + b.toFixed(5) + '"/>').join('') + '</trkseg>').join('\n');
    downloadGpx(x.name, '<wpt lat="' + x.lat.toFixed(5) + '" lon="' + x.lon.toFixed(5) + '"><name>התחלה</name></wpt>\n<trk><name>' + esc(x.name) + '</name>\n' + segs + '\n</trk>');
  });

  // ---------- Viewpoints (תצפיות) ----------
  // data/views.json, made by tools/build_data.py: marked viewpoints, and named peaks with a wide view that a marked
  // trail reaches; none in a military base or closed to walkers, and in a firing zone ('fz') only ones a marked
  // trail or a paved road reaches. For each,
  // the farthest ground in sight in 36 directions (km, from an elevation model), the ground height, the distance to
  // a paved road or car park, and whether the view takes in flat lowland well below (valley) or high broken land
  // (mountains). Desert and makhtesh come from where the point is. Sunset and sunrise: whether the view is open
  // (8 km or more) towards where the sun sets or rises here over the year, 240-300° and 60-120°.
  const LAND_NAME = { desert: 'מדבר', makhtesh: 'מכתש', valley: 'עמק', mountains: 'הרים' };
  const ACCESS_SHORT = { car: 'ברכב', walk: 'הליכה קצרה', hike: 'בטיול' };
  // The three makhteshim as rough ellipses: centre, half-length and half-width (km), direction of the long axis.
  const MAKHTESH = [[30.60, 34.85, 22, 5, 75], [30.93, 35.02, 5.5, 3, 60], [30.95, 35.22, 3.5, 2.5, 45]];
  function inMakhtesh(lat, lon) {
    return MAKHTESH.some(([cy, cx, a, b, deg]) => {
      const y = (lat - cy) * 111.2, x = (lon - cx) * 111.2 * Math.cos(cy * D2R), t = deg * D2R;
      const u = x * Math.sin(t) + y * Math.cos(t), v = x * Math.cos(t) - y * Math.sin(t);
      return (u / (a + 1.5)) ** 2 + (v / (b + 1.5)) ** 2 <= 1; // 1.5 km more, for the viewpoints on the rim
    });
  }
  function inVisibleArea(lat, lon) {
    let inside = false;
    for (let i = 0, j = VISIBLE_AREA.length - 1; i < VISIBLE_AREA.length; j = i++) {
      const [yi, xi] = VISIBLE_AREA[i], [yj, xj] = VISIBLE_AREA[j];
      if ((yi > lat) !== (yj > lat) && lon < (xj - xi) * (lat - yi) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  const reachText = (km) => (km >= 60 ? '\u206660+\u2069' : km) + ' ק״מ'; // the isolate keeps "60+" in order inside Hebrew text
  const median = (a) => { const b = a.slice().sort((p, q) => p - q); return b[b.length >> 1]; };

  function deriveView(v, f) {
    const lat = v.s[0] / 1e5, lon = v.s[1] / 1e5, region = regionOf(lat, lon), n = v.v.length;
    const at = (deg) => v.v[Math.round(((deg % 360) + 360) % 360 / (360 / n)) % n];
    // 2: open over most of the arc, 1: open in part of it, 0: closed
    const open = (from, to) => {
      let ok = 0, all = 0;
      for (let a = from; a <= to; a += 10) { all++; if (at(a) >= 8) ok++; }
      return ok >= Math.ceil(all / 2) ? 2 : ok >= 2 ? 1 : 0;
    };
    const makh = inMakhtesh(lat, lon);
    let land = [];
    if (DESERT.has(region)) land.push('desert');
    if (makh) land.push('makhtesh');
    if (v.val && !makh) land.push('valley');
    if (v.mtn) land.push('mountains');
    if (f && f.land) land = f.land.slice();
    const access = v.r != null && v.r <= 200 ? 'car' : v.r != null && v.r <= 1200 ? 'walk' : 'hike';
    return {
      v, f, id: v.id, name: (f && f.title) || v.n, lat, lon, region, h: v.h, peak: v.k === 1, guessedName: !!v.nn && !(f && f.title),
      sunset: open(240, 300), sunrise: open(60, 120), land, access, road: v.r, maxReach: Math.max(...v.v), quality: median(v.v),
      fz: !!v.fz
    };
  }

  const VIEW_DEFAULT = { where: 'all', radius: '25', access: '', sunset: false, sunrise: false, land: [], reach: '' };
  const VF = Object.assign({}, VIEW_DEFAULT, settings.findViews || {});
  OPTS.reach = [['', 'לא משנה'], ['10', '10 ק״מ'], ['25', '25 ק״מ'], ['50', '50 ק״מ']];
  let viewsState = '', viewsList = [], viewsById = new Map();
  let vFound = { full: [], near: [] }, vShown = PAGE, vCurrent = null, vdBack = null;

  function loadViews() {
    if (viewsState === 'done') return Promise.resolve();
    if (viewsState === 'loading') return loadViews.p;
    viewsState = 'loading';
    renderViewStatus();
    loadViews.p = Promise.all([getData('views.json'), getFeatured()]).then(([vd, fd]) => {
      const feats = fd.views || [], byName = new Map();
      feats.forEach((f) => { if (f.osm) byName.set(f.osm, f); });
      // Only the area the map shows (not Gaza, nor across the borders).
      viewsList = vd.v.filter((v) => inVisibleArea(v.s[0] / 1e5, v.s[1] / 1e5)).map((v) => deriveView(v, (!v.nn && byName.get(v.n)) || null));
      // A hand-picked viewpoint given by position ('near': [lat, lon]) takes the closest one within 500 m.
      feats.filter((f) => !f.osm && f.near).forEach((f) => {
        let best = null, bd = 500;
        viewsList.forEach((x, i) => { const d = map.distance(f.near, [x.lat, x.lon]); if (!x.f && d < bd) { bd = d; best = i; } });
        if (best != null) viewsList[best] = deriveView(viewsList[best].v, f);
      });
      viewsById = new Map(viewsList.map((x) => [x.id, x]));
      viewsState = 'done';
      renderViewStatus();
      refreshViewCount();
      drawViewMarkers();
    }).catch(() => { viewsState = 'failed'; renderViewStatus(); });
    return loadViews.p;
  }
  function renderViewStatus() {
    const el = $('v-status');
    let t = '';
    if (viewsState === 'loading') t = 'טוען את רשימת התצפיות…';
    else if (viewsState === 'failed') t = 'רשימת התצפיות לא זמינה כרגע. בדוק את החיבור ונסה שוב.';
    else if (VF.where === 'me' && locating) t = 'מאתר את המיקום שלך…';
    el.textContent = t;
    el.hidden = !t;
  }

  // ---------- Matching viewpoints ----------
  function evaluateView(x, ref, view) {
    const dist = ref ? map.distance(ref, [x.lat, x.lon]) / 1000 : null;
    if (VF.where === 'me' && (dist == null || dist > +VF.radius)) return null;
    if (VF.where === 'view' && !view.contains([x.lat, x.lon])) return null;
    if (REGION_NAME[VF.where] && x.region !== VF.where) return null;
    if (VF.land.length && !VF.land.some((l) => x.land.includes(l))) return null;
    const why = [];
    let out = false;
    const check = (lvl, text) => { if (lvl === 2) out = true; else if (lvl === 1) why.push(text); };
    const walkText = x.road != null ? 'הליכה של ' + fmtDist(x.road) + ' מהכביש' : 'רחוק מכביש סלול';
    if (VF.access === 'car' && x.access !== 'car') check(x.access === 'walk' ? 1 : 2, walkText);
    if (VF.access === 'walk' && x.access === 'hike') check(x.road != null && x.road <= 2500 ? 1 : 2, walkText);
    if (VF.sunset) check(2 - x.sunset, 'נוף חלקי לשקיעה');
    if (VF.sunrise) check(2 - x.sunrise, 'נוף חלקי לזריחה');
    if (VF.reach) check(x.maxReach >= +VF.reach ? 0 : x.maxReach >= +VF.reach * 0.6 ? 1 : 2, 'רואים עד ' + reachText(x.maxReach));
    if (out || why.length > 1) return null;
    // Nearer first; hand-picked ones and wide views count as if nearer.
    const score = VF.where === 'me' ? dist : (dist == null ? 0 : dist) * (x.f ? 0.5 : 1) - (x.f ? 1 : 0) - x.quality / 20;
    return { x, why, dist, score };
  }
  function runViewMatch() {
    if (viewsState !== 'done') return { full: [], near: [] };
    const ref = refPoint(VF.where), view = map.getBounds();
    const all = viewsList.map((x) => evaluateView(x, ref, view)).filter(Boolean);
    const by = (a, b) => a.score - b.score;
    return { full: all.filter((m) => !m.why.length).sort(by), near: all.filter((m) => m.why.length).sort(by) };
  }
  function refreshViewCount() {
    const btn = $('v-go');
    if (viewsState !== 'done' || (VF.where === 'me' && !myPos)) {
      btn.textContent = 'מצא תצפיות';
      btn.disabled = viewsState === 'failed';
      return;
    }
    const m = runViewMatch();
    btn.disabled = !m.full.length && !m.near.length;
    btn.textContent = m.full.length ? 'הצגת ' + m.full.length + ' תצפיות'
      : m.near.length ? 'הצגת ' + m.near.length + ' תצפיות קרובות' : 'אין תצפיות מתאימות';
  }

  // ---------- Viewpoint form ----------
  function renderViewForm() {
    fillSelect('v-where', OPTS.where, VF.where);
    fillSelect('v-radius', OPTS.radius, VF.radius);
    fillSelect('v-reach', OPTS.reach, VF.reach);
    syncViewForm();
  }
  function syncViewForm() {
    document.querySelectorAll('#v-access button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === VF.access)));
    document.querySelectorAll('#v-sun button').forEach((b) => b.setAttribute('aria-pressed', String(!!VF[b.dataset.v])));
    document.querySelectorAll('#v-land button').forEach((b) => b.setAttribute('aria-pressed', String(VF.land.includes(b.dataset.v))));
    $('v-radius-row').hidden = VF.where !== 'me';
  }
  function viewChanged() {
    settings.findViews = VF;
    saveSettings();
    syncViewForm();
    if (VF.where === 'me') locateMe();
    renderViewStatus();
    refreshViewCount();
  }
  [['v-where', 'where'], ['v-radius', 'radius'], ['v-reach', 'reach']].forEach(([id, k]) => {
    $(id).addEventListener('change', (e) => { VF[k] = e.target.value; viewChanged(); });
  });
  document.querySelectorAll('#v-access button').forEach((b) => b.addEventListener('click', () => { VF.access = b.dataset.v; viewChanged(); }));
  document.querySelectorAll('#v-sun button').forEach((b) => b.addEventListener('click', () => { VF[b.dataset.v] = !VF[b.dataset.v]; viewChanged(); }));
  document.querySelectorAll('#v-land button').forEach((b) => b.addEventListener('click', () => {
    const v = b.dataset.v;
    VF.land = VF.land.includes(v) ? VF.land.filter((l) => l !== v) : VF.land.concat(v);
    viewChanged();
  }));
  $('v-reset').addEventListener('click', () => { Object.assign(VF, VIEW_DEFAULT, { land: [] }); renderViewForm(); viewChanged(); });
  $('v-go').addEventListener('click', async () => {
    if (VF.where === 'me') { await locateMe(); if (!myPos) return; }
    vFound = runViewMatch();
    vShown = PAGE;
    renderViewResults();
    showFindView('results');
  });

  // ---------- Viewpoint results ----------
  function viewItem(m) {
    const x = m.x;
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'rt';
    const ic = document.createElement('span');
    ic.className = 'vp-dot';
    const main = document.createElement('span');
    main.className = 'rt-main';
    const name = document.createElement('span');
    name.className = 'rt-name';
    name.textContent = x.name;
    if (x.f) { const st = document.createElement('span'); st.className = 'rt-star'; st.textContent = '★ מומלץ'; name.append(st); }
    const sub = document.createElement('span');
    sub.className = 'rt-sub';
    sub.textContent = [x.h + ' מ׳', 'רואים עד ' + reachText(x.maxReach), ACCESS_SHORT[x.access]].join(' · ');
    main.append(name, sub);
    const tags = [x.fz ? '⚠️ שטח אש' : '', x.sunset === 2 ? '🌅 שקיעה' : '', x.sunrise === 2 ? '🌄 זריחה' : ''].concat(x.land.map((l) => LAND_NAME[l]), REGION_NAME[x.region]).filter(Boolean);
    const t = document.createElement('span');
    t.className = 'rt-tags';
    t.textContent = tags.join(' · ');
    main.append(t);
    if (m.why.length) { const w = document.createElement('span'); w.className = 'rt-why'; w.textContent = m.why.join(' · '); main.append(w); }
    b.append(ic, main);
    if (m.dist != null && VF.where === 'me') {
      const d = document.createElement('span');
      d.className = 'rt-dist';
      d.textContent = fmtKm(m.dist) + ' ממך';
      b.append(d);
    }
    b.addEventListener('click', () => showViewDetail(x));
    li.append(b);
    return li;
  }
  function renderViewResults() {
    const { full, near } = vFound;
    $('vr-title').textContent = full.length ? full.length + ' תצפיות מתאימות' : 'אין התאמה מלאה';
    const where = VF.where === 'me' ? nearMeText(VF.radius) : VF.where === 'view' ? 'באזור שמוצג במפה' : REGION_NAME[VF.where] || 'בכל הארץ';
    $('vr-sub').textContent = where + '. ' + (!full.length ? '' : VF.where === 'me' ? 'הקרובות ראשונות.' : 'המומלצות, הקרובות ובעלות הנוף הרחב ראשונות.');
    $('vr-list').replaceChildren(...full.slice(0, vShown).map(viewItem));
    const nearShown = full.length < 10 ? near.slice(0, 10) : [];
    $('vr-near').replaceChildren(...nearShown.map(viewItem));
    $('vr-near-title').hidden = $('vr-near-sub').hidden = !nearShown.length;
    $('vr-more').hidden = full.length <= vShown;
  }
  $('vr-more').addEventListener('click', () => { vShown += PAGE; renderViewResults(); });
  $('vr-edit').addEventListener('click', () => showFindView('form'));

  // ---------- One viewpoint ----------
  const DIR8 = ['צפון', 'צפון־מזרח', 'מזרח', 'דרום־מזרח', 'דרום', 'דרום־מערב', 'מערב', 'צפון־מערב'];
  function viewSentence(x) {
    const r = x.v.v, n = r.length;
    const sec = DIR8.map((name, k) => {
      let m = 0;
      for (let a = k * 45 - 20; a <= k * 45 + 20; a += 10) m = Math.max(m, r[(Math.round(a / (360 / n)) % n + n) % n]);
      return [name, m];
    });
    const wide = sec.filter((q) => q[1] >= 15).sort((a, b) => b[1] - a[1]);
    if (!wide.length) {
      const best = sec.reduce((a, b) => (b[1] > a[1] ? b : a));
      return best[1] < 2 ? 'הנוף מכאן סגור יחסית.' : 'נוף קרוב, עד ' + reachText(best[1]) + ' לכיוון ' + best[0] + '.';
    }
    if (wide.length >= 7) return 'נוף פתוח כמעט לכל הכיוונים, עד ' + reachText(wide[0][1]) + '.';
    return 'נוף פתוח ל' + wide.slice(0, 3).map((q) => q[0] + ' (עד ' + reachText(q[1]) + ')').join(', ל') + '.';
  }
  // A compass with the reach in each direction (log scale: 5, 20 and 60 km rings), and arcs where the sun
  // sets (orange) and rises (yellow) when the view is open there.
  function drawCompass(x) {
    const svg = $('vd-compass'), c = 80, R = 56, r = x.v.v, n = r.length;
    const NS = 'http://www.w3.org/2000/svg';
    const el = (tag, attrs, text) => {
      const e = document.createElementNS(NS, tag);
      Object.entries(attrs).forEach(([k, v]) => e.setAttribute(k, v));
      if (text) e.textContent = text;
      return e;
    };
    const rad = (km) => R * Math.min(1, Math.log1p(km) / Math.log1p(60));
    const pt = (az, d) => [c + d * Math.sin(az * D2R), c - d * Math.cos(az * D2R)];
    const parts = [5, 20, 60].map((km) => el('circle', { cx: c, cy: c, r: rad(km).toFixed(1), class: 'cp-ring' }));
    [5, 20, 60].forEach((km) => { const [px, py] = pt(135, rad(km) - 6); parts.push(el('text', { x: px.toFixed(1), y: py.toFixed(1), class: 'cp-km' }, String(km))); });
    const arc = (a0, a1, cls, faint) => {
      const d = R + 7, [x0, y0] = pt(a0, d), [x1, y1] = pt(a1, d);
      return el('path', { d: 'M' + x0.toFixed(1) + ' ' + y0.toFixed(1) + ' A' + d + ' ' + d + ' 0 0 1 ' + x1.toFixed(1) + ' ' + y1.toFixed(1), class: 'cp-sun ' + cls, opacity: faint ? 0.4 : 1 });
    };
    if (x.sunset) parts.push(arc(240, 300, 'cp-sunset', x.sunset === 1));
    if (x.sunrise) parts.push(arc(60, 120, 'cp-sunrise', x.sunrise === 1));
    parts.push(el('polygon', { class: 'cp-area', points: r.map((km, i) => pt(i * 360 / n, Math.max(2, rad(km))).map((v) => v.toFixed(1)).join(',')).join(' ') }));
    [['צ', 0], ['מז', 90], ['ד', 180], ['מע', 270]].forEach(([t, a]) => { const [px, py] = pt(a, R + 17); parts.push(el('text', { x: px.toFixed(1), y: py.toFixed(1), class: 'cp-lbl' }, t)); });
    svg.replaceChildren(...parts);
  }
  // Inline links to viewpoints (on a trail page) and to trails (on a viewpoint page).
  function viewLinks(prefix, ids, back) {
    const span = document.createElement('span');
    span.append(prefix);
    loadViews().then(() => {
      const known = ids.filter((id) => viewsById.has(id)), MAX = 8;
      let first = true;
      known.slice(0, MAX).forEach((id) => {
        const v = viewsById.get(id);
        if (!first) span.append(', ');
        first = false;
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'inline-link';
        b.textContent = v.name;
        b.addEventListener('click', () => openViewById(id, back));
        span.append(b);
      });
      if (known.length > MAX) span.append(' ועוד ' + (known.length - MAX));
    });
    return span;
  }
  function routeLinks(prefix, x) {
    const span = document.createElement('span');
    loadRoutes().then(() => {
      const here = routesList.filter((rt) => rt.r.vp && rt.r.vp.includes(x.id)).slice(0, 8);
      if (!here.length) { span.parentNode && span.parentNode.remove(); return; }
      span.append(prefix);
      here.forEach((rt, i) => {
        if (i) span.append(', ');
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'inline-link';
        b.textContent = rt.name;
        b.addEventListener('click', () => openRouteById(rt.id, { label: 'חזרה לתצפית', fn: () => openViewById(x.id) }));
        span.append(b);
      });
    });
    return span;
  }
  function showViewDetail(x, back) {
    vdBack = back || null;
    $('vd-back').textContent = back ? back.label : 'חזרה לרשימה';
    $('vd-name').textContent = x.name;
    $('vd-sub').textContent = [x.f ? '★ תצפית מומלצת' : '', REGION_NAME[x.region], x.peak ? 'פסגה עם נוף רחב' : 'תצפית מסומנת',
      x.guessedName ? 'השם לפי המקום הקרוב' : ''].filter(Boolean).join(' · ');
    $('vd-desc').textContent = (x.f && x.f.desc) || '';
    $('vd-desc').hidden = !(x.f && x.f.desc);
    drawCompass(x);
    $('vd-sentence').textContent = viewSentence(x);
    $('vd-h').textContent = x.h + ' מ׳';
    $('vd-reach').textContent = reachText(x.maxReach);
    const sun = (k) => (k === 2 ? 'פתוח' : k === 1 ? 'חלקי' : '—');
    $('vd-sunset').textContent = sun(x.sunset);
    $('vd-sunrise').textContent = sun(x.sunrise);
    const notes = [];
    if (x.fz) notes.push('⚠️ בשטח אש: נכנסים רק בזמנים שהשטח פתוח למטיילים, לרוב בסופי שבוע ובחגים. כדאי לבדוק לפני היציאה.');
    notes.push(x.access === 'car' ? '🚗 אפשר להגיע ברכב: כביש או חניה ' + (x.road <= 30 ? 'ממש ליד' : 'במרחק ' + fmtDist(x.road))
      : x.access === 'walk' ? '🚶 כ־' + fmtDist(x.road) + ' הליכה מהכביש הסלול הקרוב'
      : x.road != null ? '🥾 ' + fmtDist(x.road) + ' מהכביש הסלול הקרוב: מגיעים בטיול או בדרך עפר'
      : '🥾 רחוק יותר מ־3 ק״מ מכביש סלול: מגיעים בטיול או בדרך עפר');
    if (x.land.length) notes.push('נוף: ' + x.land.map((l) => LAND_NAME[l]).join(', '));
    if (myPos) notes.push('📍 ' + fmtKm(map.distance(myPos, [x.lat, x.lon]) / 1000) + ' ממך בקו אווירי');
    const li = document.createElement('li');
    li.append(routeLinks('🥾 שבילים שעוברים כאן: ', x));
    $('vd-notes').replaceChildren(...notes.map((t) => { const e = document.createElement('li'); e.append(t); return e; }), li);
    const ll = x.lat.toFixed(5) + ',' + x.lon.toFixed(5);
    $('vd-waze').href = 'https://waze.com/ul?ll=' + ll + '&navigate=yes';
    $('vd-gmaps').href = 'https://www.google.com/maps/dir/?api=1&destination=' + ll;
    vCurrent = x;
    renderPhotos(x);
    showFindView('detail');
  }
  $('vd-back').addEventListener('click', () => {
    if (vdBack) vdBack.fn();
    else showFindView(!vFound.full.length && !vFound.near.length ? 'form' : 'results');
  });
  function openViewById(id, back) {
    loadViews().then(() => {
      const x = viewsById.get(id);
      if (!x) { toast('אין פרטים על התצפית הזאת.'); return; }
      findMode = 'views';
      setTab('find', true);
      showViewDetail(x, back || { label: 'לחיפוש תצפיות', fn: () => showFindView('form') });
    });
  }

  // ---------- Viewpoint photos ----------
  // data/photos.json, from the build: up to three Wikimedia Commons photos taken near each viewpoint, picked to
  // show the view, with the photographer and licence, which are shown with every photo as the licences ask.
  // Images come from Commons at the size needed (Special:FilePath with a width).
  let photosP = null;
  const getPhotos = () => photosP || (photosP = getData('photos.json').then((d) => d.p || {}).catch(() => { photosP = null; return {}; }));
  const commonsImg = (name, w) => 'https://commons.wikimedia.org/wiki/Special:FilePath/' + encodeURIComponent(name) + '?width=' + w;
  const commonsPage = (name) => 'https://commons.wikimedia.org/wiki/File:' + encodeURIComponent(name.replace(/ /g, '_'));
  function creditLink(name, author, lic) {
    const a = document.createElement('a');
    a.href = commonsPage(name);
    a.target = '_blank';
    a.rel = 'noopener';
    a.textContent = 'צילום: ' + (author || 'ויקישיתוף') + (lic ? ' · ' + lic : '') + ' · ויקישיתוף';
    return a;
  }
  function renderPhotos(x) {
    const box = $('vd-photos'), note = $('vd-photo-note');
    box.hidden = note.hidden = true;
    box.replaceChildren();
    box.scrollLeft = 0;
    getPhotos().then((all) => {
      if (vCurrent !== x) return; // another viewpoint was opened meanwhile
      const list = all[x.id] || [];
      list.forEach(([name, author, lic]) => {
        const fig = document.createElement('figure');
        const b = document.createElement('button');
        b.type = 'button';
        b.setAttribute('aria-label', 'הגדלת התמונה');
        const img = document.createElement('img');
        img.loading = 'lazy';
        img.decoding = 'async';
        img.alt = 'צילום ליד ' + x.name;
        img.src = commonsImg(name, 640);
        img.addEventListener('error', () => { fig.remove(); if (!box.children.length) box.hidden = note.hidden = true; });
        b.append(img);
        b.addEventListener('click', () => openPhoto(name, author, lic, x.name));
        const cap = document.createElement('figcaption');
        cap.append(creditLink(name, author, lic));
        fig.append(b, cap);
        box.append(fig);
      });
      box.hidden = note.hidden = !list.length;
    });
  }
  function openPhoto(name, author, lic, where) {
    const d = $('photo-box');
    $('pb-img').src = commonsImg(name, 1280);
    $('pb-img').alt = 'צילום ליד ' + where;
    $('pb-credit').replaceChildren(creditLink(name, author, lic));
    if (typeof d.showModal === 'function') d.showModal(); else window.open(commonsPage(name), '_blank');
  }
  $('pb-close').addEventListener('click', () => $('photo-box').close());
  $('photo-box').addEventListener('click', (e) => { if (e.target === $('photo-box')) $('photo-box').close(); });
  $('photo-box').addEventListener('close', () => { $('pb-img').removeAttribute('src'); });

  // ---------- Viewpoints on the map ----------
  addPane('viewpoints', 372, true);
  const VP_ICON = L.divIcon({ className: 'vp-ic', html: '<div></div>', iconSize: [18, 18], iconAnchor: [9, 9] });
  const viewGroup = L.layerGroup();
  const vpPin = L.marker([0, 0], { pane: 'viewpoints', icon: VP_ICON, zIndexOffset: 600, keyboard: false, interactive: false });
  let viewMarkers = [];
  function drawViewMarkers() {
    viewMarkers = viewsList.map((x) => {
      const m = L.marker([x.lat, x.lon], { pane: 'viewpoints', icon: VP_ICON, keyboard: false, title: x.name });
      m.on('click', () => viewPopup(x));
      return { ll: m.getLatLng(), m };
    });
    showViewLayer();
  }
  // Shown from zoom 11; only the markers near the screen are on the map.
  function showViewLayer() {
    const on = !!settings.views && map.getZoom() >= 11;
    setLayer(viewGroup, on);
    if (!on) return;
    if (viewsState === '' || viewsState === 'failed') loadViews();
    const b = map.getBounds().pad(0.2);
    viewMarkers.forEach(({ ll, m }) => {
      const want = b.contains(ll);
      if (want !== viewGroup.hasLayer(m)) { if (want) viewGroup.addLayer(m); else viewGroup.removeLayer(m); }
    });
  }
  map.on('moveend', showViewLayer);
  function viewPopup(x) {
    if (DRAW_TABS.includes(tab) || svPick) { map.fire('click', { latlng: L.latLng(x.lat, x.lon) }); return; } // a tap adds a point there
    const box = document.createElement('div');
    const title = document.createElement('div');
    title.className = 'pop-title';
    title.textContent = x.name;
    const sub = document.createElement('div');
    sub.className = 'pop-sub';
    sub.textContent = x.h + ' מ׳ · רואים עד ' + reachText(x.maxReach) + (x.sunset === 2 ? ' · 🌅' : '') + (x.sunrise === 2 ? ' · 🌄' : '');
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'pop-link';
    more.textContent = 'לאן רואים מכאן ←';
    more.addEventListener('click', () => { map.closePopup(); openViewById(x.id); });
    box.append(title, sub, more);
    L.popup({ closeButton: false, offset: [0, -6] }).setLatLng([x.lat, x.lon]).setContent(box).openOn(map);
  }
  $('vd-show').addEventListener('click', () => {
    if (!vCurrent) return;
    vpPin.setLatLng([vCurrent.lat, vCurrent.lon]).addTo(map);
    vpPin.unbindTooltip().bindTooltip(textEl(vCurrent.name), { permanent: true, direction: 'top', offset: [0, -10] });
    map.setView([vCurrent.lat, vCurrent.lon], Math.max(map.getZoom(), 14));
  });

  // ---------- Libraries loaded only when a feature needs them ----------
  // Exact versions from jsDelivr, checked with Subresource Integrity hashes: if the file on the CDN were ever
  // changed, the browser would refuse to run it.
  const libCache = {};
  function loadFile(tag, url, sri) {
    return new Promise((ok, no) => {
      const el = document.createElement(tag);
      if (tag === 'script') { el.src = url; el.async = true; } else { el.rel = 'stylesheet'; el.href = url; }
      el.integrity = sri;
      el.crossOrigin = 'anonymous';
      el.onload = ok;
      el.onerror = () => { el.remove(); no(new Error('could not load ' + url)); };
      document.head.append(el);
    });
  }
  function loadLib(key, files) {
    if (!libCache[key]) libCache[key] = Promise.all(files.map((f) => loadFile(f[0], f[1], f[2]))).catch((e) => { delete libCache[key]; throw e; });
    return libCache[key];
  }

  // ---------- 3D terrain view ----------
  // Leaflet stays the app's map and every tool keeps running on it. The 3D view is a second map laid over it
  // (MapLibre GL JS, BSD-3-Clause, loaded on the first press of the 3D button) that shows the same place and map
  // type on real terrain: heights from Mapterhorn (Copernicus GLO-30, the same data as the contour lines), with
  // AWS Terrain Tiles as backup. The two maps follow each other: Leaflet is kept at the 3D view's centre, zoom and
  // direction, and what is drawn on Leaflet (trails, the route, measurements, azimuth, GPS position and track,
  // search pin, viewpoints, names) is copied into the 3D view, where taps reach the same tools.
  const ML_CDN = 'https://cdn.jsdelivr.net/npm/maplibre-gl@5.24.1/dist/';
  const ML_FILES = [
    ['script', ML_CDN + 'maplibre-gl.js', 'sha384-nXMl9YiLoSG5KBPTFgvxVuIqQQcqIvo0bFrvoEaGJC6r7IibIzF1S36Zbf/sKBtL'],
    ['link', ML_CDN + 'maplibre-gl.css', 'sha384-uTttxo/aOKbdE5RlD/SPzSDoDmNvGlUYPjONi2MN/b7c9HPSvW07OIuyP7uL6jxK']
  ];
  const DEM3D = {
    // Mapterhorn: 512 px tiles to zoom 12 (~16 m a pixel here), finer than the 30 m data, so nothing is lost.
    mth: { type: 'raster-dem', tiles: [MTH_URL + '{z}/{x}/{y}.webp'], tileSize: 512, maxzoom: 12, encoding: 'terrarium',
      attribution: 'Terrain &copy; <a href="https://mapterhorn.com/attribution">Mapterhorn</a> (Copernicus GLO-30)' },
    aws: { type: 'raster-dem', tiles: [AWS_URL + '{z}/{x}/{y}.png'], tileSize: 256, maxzoom: 14, encoding: 'terrarium',
      attribution: 'Terrain: <a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md">Mapzen Terrain Tiles</a> (SRTM, GMTED2010, ETOPO1)' }
  };
  const EXAG = [1, 1.5, 2];
  const STATIC_PANES = new Set(['streams', 'roads', 'trailLines', 'findLine', 'mask']); // drawn once; the rest changes often
  const markers3d = new Map(); // Leaflet layer id -> its copy in the 3D view
  let v3ready = false, from3d = false, lastLz = 0, last2d = null, demKind = 'mth', liveRaf = 0, staticTimer = 0, syncTimer = 0;
  let dirtyLive = false, dirtyMarkers = false, pop3 = null, attrObs = null;
  let net3d = { demOk: 0, demErr: 0, otmOk: 0, otmErr: 0 };
  if (!EXAG.includes(settings.exag3d)) settings.exag3d = 1.5;

  function webglOk() {
    try {
      const c = document.createElement('canvas'), gl = c.getContext('webgl2') || c.getContext('webgl');
      const lose = gl && gl.getExtension('WEBGL_lose_context');
      if (lose) lose.loseContext();
      return !!gl;
    } catch (e) { return false; }
  }

  // ----- The map underneath: the same three map types as the flat map -----
  const BOUNDS3D = [LIMITS.getWest(), LIMITS.getSouth(), LIMITS.getEast(), LIMITS.getNorth()];
  function base3dParts() {
    const m = settings.map, sources = {}, list = [];
    const raster = (id, tiles, maxzoom, attribution, extra) => {
      sources[id] = Object.assign({ type: 'raster', tiles, tileSize: 256, maxzoom, bounds: BOUNDS3D, attribution }, extra);
      list.push({ id, type: 'raster', source: id });
    };
    if (m === 'hiking' && !failed.has('otm')) {
      raster('b-otm', ['a', 'b', 'c'].map((s) => 'https://' + s + '.tile.opentopomap.org/{z}/{x}/{y}.png'), 17, layers.otm.options.attribution);
    } else if (m === 'hiking') {
      raster('b-esritopo', [ESRI + 'World_Topo_Map/MapServer/tile/{z}/{y}/{x}'], 16, layers.esriTopo.options.attribution);
    } else if (m === 'aerial') {
      // 18, not 19: Esri has zoom-19 photos only in some cities and a grey "no data" picture elsewhere.
      raster('b-aerial', [ESRI + 'World_Imagery/MapServer/tile/{z}/{y}/{x}'], 18, layers.aerial.options.attribution);
    } else {
      // Topographic: relief shading from the same heights as the terrain, then the app's own contour lines
      // (drawn in the browser exactly as on the flat map), then Esri's roads.
      list.push({ id: 'b-hs', type: 'hillshade', source: 'dem-hs', paint: {
        'hillshade-exaggeration': 0.45, 'hillshade-shadow-color': '#5C4A36', 'hillshade-highlight-color': '#FFFDF6', 'hillshade-accent-color': '#6E5A44'
      } });
      raster('b-contours', ['ihkc://{z}/{x}/{y}'], 17, layers.contours.options.attribution, { minzoom: 7 });
      if (settings.roads) raster('b-roads', [ESRI + 'Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}'], 18, layers.roadTiles.options.attribution);
    }
    return { sources, list };
  }
  const bg3d = () => settings.map === 'topo' ? '#F2EEE4' : (getComputedStyle(document.documentElement).getPropertyValue('--map-bg').trim() || '#CFD6CC');
  // Swap the map underneath when the map type (or the roads button) changes.
  function base3d() {
    if (!v3 || !v3ready) return;
    v3.getStyle().layers.filter((l) => l.id.startsWith('b-')).forEach((l) => v3.removeLayer(l.id));
    Object.keys(v3.getStyle().sources).filter((k) => k.startsWith('b-')).forEach((k) => v3.removeSource(k));
    const b = base3dParts();
    Object.keys(b.sources).forEach((k) => v3.addSource(k, b.sources[k]));
    b.list.forEach((l) => v3.addLayer(l, 'ov-s-line'));
    v3.setPaintProperty('bg', 'background-color', bg3d());
  }
  // Contour tiles for the 3D view, made by the same code as the flat map's contour layer.
  function contourTile(params) {
    const m = /(\d+)\/(\d+)\/(\d+)$/.exec(params.url);
    const z = +m[1], x = +m[2], y = +m[3], dz = Math.max(0, z - DEM_MAX), f = 1 << dz, ratio = 2;
    return demGrid(z - dz, Math.floor(x / f), Math.floor(y / f)).then((grid) => new Promise((ok, no) => {
      const c = document.createElement('canvas');
      c.width = c.height = 256 * ratio;
      if (grid && c.getContext('2d')) drawContours(c, grid, { x, y, z }, f, ratio);
      c.toBlob((blob) => {
        c.width = c.height = 0;
        if (blob) blob.arrayBuffer().then((data) => ok({ data }), no); else no(new Error('no contour tile'));
      }, 'image/png');
    }));
  }

  // ----- Drawings: lines, areas and dots of the Leaflet map, as GeoJSON -----
  const paneOf = (l) => { const r = l.options.renderer; return (r && r.options.pane) || l.options.pane || 'overlayPane'; };
  const paneZ = (l) => { const p = map.getPane(paneOf(l)); return (p && +p.style.zIndex) || 400; };
  const isStatic = (l) => STATIC_PANES.has(paneOf(l));
  function toFeatures(l) {
    const o = l.options, out = [], id = L.stamp(l), hit = o.interactive !== false && l.listens('click') ? 1 : 0;
    const xy = (p) => [p.lng, p.lat];
    const line = (pts) => {
      if (o.stroke === false || pts.length < 2) return;
      const w = o.weight, dash = o.dashArray ? String(o.dashArray).split(/[\s,]+/).map(Number).filter((v) => v >= 0) : null;
      out.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: pts.map(xy) },
        properties: { k: 'l', id, i: hit, c: o.color, w, o: o.opacity, cap: o.lineCap || 'round', d: dash && dash.length > 1 ? dash.map((v) => v / Math.max(w, 1)) : [1, 0] } });
    };
    const area = (rings) => {
      const closed = rings.filter((r) => r.length > 2).map((r) => r.map(xy).concat([xy(r[0])]));
      if (o.fill && closed.length) out.push({ type: 'Feature', geometry: { type: 'Polygon', coordinates: closed }, properties: { k: 'f', id, i: 0, fc: o.fillColor || o.color, fo: o.fillOpacity } });
      rings.forEach((r) => line(r.concat([r[0]])));
    };
    if (l instanceof L.Circle) { // a radius in metres: a 48-sided polygon
      const c = l.getLatLng(), r = l.getRadius(), pts = [];
      for (let k = 0; k < 48; k++) {
        const a = k / 48 * 2 * Math.PI;
        pts.push(L.latLng(c.lat + r / 111320 * Math.cos(a), c.lng + r / (111320 * Math.cos(c.lat * D2R)) * Math.sin(a)));
      }
      area([pts]);
    } else if (l instanceof L.CircleMarker) {
      out.push({ type: 'Feature', geometry: { type: 'Point', coordinates: xy(l.getLatLng()) },
        properties: { k: 'c', id, i: hit, r: l.getRadius(), c: o.color, w: o.stroke === false ? 0 : o.weight, o: o.opacity, fc: o.fillColor || o.color, fo: o.fill ? o.fillOpacity : 0 } });
    } else if (l instanceof L.Polygon) {
      const ll = l.getLatLngs();
      if (L.LineUtil.isFlat(ll)) area([ll]);
      else if (L.LineUtil.isFlat(ll[0])) area(ll);
      else ll.forEach(area);
    } else if (l instanceof L.Polyline) {
      const ll = l.getLatLngs();
      if (L.LineUtil.isFlat(ll)) line(ll); else ll.forEach(line);
    }
    return out;
  }
  function collect(statics) {
    const list = [];
    map.eachLayer((l) => { if (l instanceof L.Path && isStatic(l) === statics) list.push(l); });
    list.sort((a, b) => (paneZ(a) - paneZ(b)) || (L.stamp(a) - L.stamp(b))); // the flat map's drawing order
    const features = [];
    list.forEach((l) => {
      if (!l._f3d) l._f3d = toFeatures(l);
      for (const f of l._f3d) features.push(f);
    });
    return { type: 'FeatureCollection', features };
  }
  function ovLayers(src, pre, order) {
    const defs = {
      fill: { id: pre + 'fill', type: 'fill', source: src, filter: ['==', ['get', 'k'], 'f'], paint: { 'fill-color': ['get', 'fc'], 'fill-opacity': ['get', 'fo'] } },
      line: { id: pre + 'line', type: 'line', source: src, filter: ['==', ['get', 'k'], 'l'],
        layout: { 'line-join': 'round', 'line-cap': ['get', 'cap'] },
        paint: { 'line-color': ['get', 'c'], 'line-width': ['get', 'w'], 'line-opacity': ['get', 'o'], 'line-dasharray': ['get', 'd'] } },
      circle: { id: pre + 'circle', type: 'circle', source: src, filter: ['==', ['get', 'k'], 'c'],
        paint: { 'circle-radius': ['get', 'r'], 'circle-color': ['get', 'fc'], 'circle-opacity': ['get', 'fo'], 'circle-stroke-width': ['get', 'w'],
          'circle-stroke-color': ['get', 'c'], 'circle-stroke-opacity': ['get', 'o'], 'circle-pitch-alignment': 'viewport' } }
    };
    return order.map((k) => defs[k]);
  }
  // Anything changed on the Leaflet map is redrawn in the 3D view on the next frame (or, for trails, a moment later).
  function sched3d(what) {
    if (!in3d) return;
    if (what === 's') { if (!staticTimer) staticTimer = setTimeout(flushStatic, 200); return; }
    if (what === 'm') dirtyMarkers = true; else dirtyLive = true;
    if (!liveRaf) liveRaf = requestAnimationFrame(flushLive);
  }
  function flushStatic() {
    staticTimer = 0;
    if (v3 && v3ready) v3.getSource('ov-s').setData(collect(true));
  }
  function flushLive() {
    liveRaf = 0;
    if (!v3 || !v3ready) return;
    if (dirtyLive) { dirtyLive = false; v3.getSource('ov-l').setData(collect(false)); }
    if (dirtyMarkers) { dirtyMarkers = false; syncMarkers(); }
  }
  const touch3d = (l) => {
    l._f3d = null;
    if (in3d && l._map) sched3d(l instanceof L.Marker ? 'm' : l instanceof L.Path && isStatic(l) ? 's' : 'l');
  };
  [[L.Polyline, ['setLatLngs', 'addLatLng']], [L.Path, ['setStyle']], [L.CircleMarker, ['setLatLng', 'setRadius']],
    [L.Circle, ['setRadius']], [L.Marker, ['setLatLng', 'setIcon']]].forEach(([C, names]) => names.forEach((n) => {
    const f = C.prototype[n];
    C.prototype[n] = function () { const r = f.apply(this, arguments); touch3d(this); return r; };
  }));
  map.on('layeradd layerremove', (e) => {
    const l = e.layer;
    if (!in3d) return;
    if (l instanceof L.Marker || l instanceof L.Tooltip) sched3d('m');
    else if (l instanceof L.Path) sched3d(isStatic(l) ? 's' : 'l');
  });

  // ----- Markers: route points, labels, pins, viewpoints, names. Copies of the Leaflet ones, kept in step -----
  function turnCopy(e) { // arrows that point somewhere (GPS heading, azimuth) are turned by the same code as on Leaflet
    const src = e.l._icon && e.l._icon.firstChild, dst = e.el.firstChild && e.el.firstChild.firstChild;
    if (src && dst && src.style) dst.style.transform = src.style.transform;
  }
  function makeMarker3d(l) {
    const el = document.createElement('div'), box = document.createElement('div');
    el.className = 'ml-mk';
    let size = L.point(0, 0), anchor = L.point(0, 0);
    if (l instanceof L.Tooltip) { // a label that stays open (the chosen viewpoint)
      box.className = 'map-label';
      const t = document.createElement('div');
      t.className = 'lbl';
      t.style.transform = 'translate(-50%, calc(-100% - 14px))';
      t.textContent = l._contentNode ? l._contentNode.textContent : String(l.getContent() || '');
      box.append(t);
    } else {
      const io = l.options.icon.options;
      size = L.point(io.iconSize || [12, 12]);
      anchor = io.iconAnchor ? L.point(io.iconAnchor) : size.divideBy(2);
      box.className = io.className || '';
      box.style.width = size.x + 'px';
      box.style.height = size.y + 'px';
      if (io.html instanceof Element) box.append(io.html.cloneNode(true)); else box.innerHTML = io.html || '';
      if (l.options.title) el.title = l.options.title;
    }
    el.append(box);
    const lm = l instanceof L.Tooltip ? l._source : l;
    const drag = !!(lm && lm.options && lm.options.draggable) && !(l instanceof L.Tooltip);
    const clickable = !(l instanceof L.Tooltip) && l.options.interactive !== false && (l.listens('click') || drag);
    el.style.pointerEvents = clickable ? 'auto' : 'none';
    const ll = l.getLatLng();
    const mm = new maplibregl.Marker({ element: el, anchor: 'top-left', offset: [-anchor.x, -anchor.y], draggable: drag })
      .setLngLat([ll.lng, ll.lat]).addTo(v3);
    const e = { l, mm, el, icon: l.options.icon, dragging: false, dragged: 0 };
    if (clickable) {
      el.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (Date.now() - e.dragged < 400) return; // the click at the end of a drag
        l.fire('click', { latlng: l.getLatLng(), originalEvent: ev });
      });
    }
    if (drag) {
      mm.on('dragstart', () => { e.dragging = true; if (follow && watchId !== null) { follow = false; renderGps(); } });
      mm.on('drag', () => { const p = mm.getLngLat(); l.setLatLng([p.lat, p.lng]); l.fire('drag'); });
      mm.on('dragend', () => { e.dragging = false; e.dragged = Date.now(); l.fire('dragend'); });
    }
    turnCopy(e);
    return e;
  }
  function syncMarkers() {
    const seen = new Set();
    map.eachLayer((l) => {
      const isTip = l instanceof L.Tooltip && l.options.permanent && l._source;
      if (!isTip && !(l instanceof L.Marker && l.options.icon instanceof L.DivIcon)) return;
      const id = L.stamp(l);
      seen.add(id);
      let e = markers3d.get(id);
      if (e && e.icon !== l.options.icon) { e.mm.remove(); e = null; }
      if (!e) markers3d.set(id, makeMarker3d(l));
      else if (!e.dragging) {
        const ll = l.getLatLng();
        e.mm.setLngLat([ll.lng, ll.lat]);
        turnCopy(e);
      }
    });
    markers3d.forEach((e, id) => { if (!seen.has(id)) { e.mm.remove(); markers3d.delete(id); } });
  }

  // ----- Pop-ups opened by the app (trail name, route point, viewpoint) show in the 3D view -----
  const adjustPan = L.Popup.prototype._adjustPan;
  L.Popup.include({ _adjustPan() { if (!in3d) return adjustPan.apply(this, arguments); } }); // the hidden map must not pan
  map.on('popupopen', (e) => {
    if (!in3d || !v3) return;
    const p = e.popup, content = p.getContent(), ll = p.getLatLng();
    if (pop3) pop3.remove();
    const mp = new maplibregl.Popup({ closeButton: false, offset: 14, maxWidth: '300px' }).setLngLat([ll.lng, ll.lat]);
    if (content instanceof Node) mp.setDOMContent(content); else mp.setHTML(String(content || ''));
    mp.on('close', () => { if (pop3 === mp) { pop3 = null; if (map.hasLayer(p)) map.closePopup(p); } });
    pop3 = mp;
    mp.addTo(v3);
  });
  map.on('popupclose', () => { if (pop3) { const mp = pop3; pop3 = null; mp.remove(); } });

  // ----- Keeping the two maps together -----
  // 3D -> Leaflet when a move ends (Leaflet zoom = 3D zoom + 1: MapLibre counts zoom in 512 px tiles).
  function sync3dTo2d() {
    clearTimeout(syncTimer);
    if (!v3) return;
    const c = v3.getCenter();
    from3d = true;
    try {
      map.setView([c.lat, c.lng], Math.min(19, Math.max(7, Math.round(v3.getZoom() + 1))), { animate: false });
      if (canRotate) map.setBearing(norm(-v3.getBearing()));
    } finally { from3d = false; }
    lastLz = map.getZoom();
    last2d = map.getCenter(); // Leaflet rounds to whole pixels: compare later moves with this, not with the 3D centre
  }
  // Leaflet -> 3D when the app moves the map (search, GPS, "show on map", keeping the map over Israel).
  map.on('moveend', () => {
    if (!in3d || !v3 || from3d) return;
    const c = map.getCenter(), lz = map.getZoom(), zoomed = lz !== lastLz;
    if (!zoomed && last2d && map.distance(c, last2d) < 1) return; // not a real move (an interrupted pitch or turn would stop)
    lastLz = lz;
    last2d = c;
    const to = { center: [c.lng, c.lat] };
    if (zoomed) to.zoom = lz - 1;
    if (reduceMotion) v3.jumpTo(to); else v3.easeTo(Object.assign(to, { duration: 500 }));
  });

  // ----- Opening and closing -----
  function render3dBtn(busy) {
    const b = $('btn-3d');
    b.setAttribute('aria-pressed', String(in3d));
    b.setAttribute('aria-busy', String(!!busy));
    $('btn-3d-k').textContent = in3d ? '2D' : '3D';
    $('btn-3d-t').textContent = busy ? 'טוען…' : in3d ? 'מפה שטוחה' : 'תלת־ממד';
    b.title = in3d ? 'חזרה למפה השטוחה' : 'תצוגת תלת־ממד של פני השטח: הרים, עמקים ורכסים';
  }
  let opening3d = false;
  async function open3d() {
    if (in3d || opening3d) return;
    if (!webglOk()) { toast('תצוגת התלת־ממד צריכה WebGL, והדפדפן או המכשיר הזה לא תומכים בו.'); return; }
    opening3d = true;
    render3dBtn(true);
    try {
      await loadLib('maplibre', ML_FILES);
      if (!libCache.protocol) { maplibregl.addProtocol('ihkc', contourTile); libCache.protocol = true; }
    } catch (e) {
      opening3d = false;
      render3dBtn();
      toast(navigator.onLine === false ? 'אין חיבור לאינטרנט, ותצוגת התלת־ממד צריכה אותו.' : 'לא הצלחתי לטעון את תצוגת התלת־ממד. נסה שוב בעוד רגע.');
      return;
    }
    map.closePopup();
    const c = map.getCenter(), heading = viewHeading();
    if (mthBad >= 3 && mthGood === 0) demKind = 'aws';
    net3d = { demOk: 0, demErr: 0, otmOk: 0, otmErr: 0 };
    const base = base3dParts(), empty = { type: 'FeatureCollection', features: [] };
    const box = $('map3d');
    box.hidden = false;
    try {
      v3 = new maplibregl.Map({
        container: box, center: [c.lng, c.lat], zoom: map.getZoom() - 1, bearing: heading, pitch: settings.pitch3d == null ? 60 : settings.pitch3d,
        minZoom: 6, maxZoom: 18.5, maxPitch: 80, attributionControl: false, pixelRatio: Math.min(window.devicePixelRatio || 1, 2),
        locale: { 'NavigationControl.ZoomIn': 'התקרבות', 'NavigationControl.ZoomOut': 'התרחקות' },
        style: {
          version: 8,
          sources: Object.assign({
            dem: Object.assign({}, DEM3D[demKind]), 'dem-hs': Object.assign({}, DEM3D[demKind]),
            'ov-s': { type: 'geojson', data: empty, attribution: OSM_DATA_ATTR }, 'ov-l': { type: 'geojson', data: empty }
          }, base.sources),
          layers: [{ id: 'bg', type: 'background', paint: { 'background-color': bg3d() } }].concat(
            base.list, ovLayers('ov-s', 'ov-s-', ['line', 'fill', 'circle']), ovLayers('ov-l', 'ov-l-', ['fill', 'line', 'circle'])),
          terrain: { source: 'dem', exaggeration: settings.exag3d },
          sky: { 'sky-color': '#9DC3E6', 'horizon-color': '#E6EDF0', 'fog-color': '#E6EDF0', 'sky-horizon-blend': 0.6, 'horizon-fog-blend': 0.7, 'fog-ground-blend': 0.8 }
        }
      });
    } catch (e) { // e.g. the browser refused a WebGL context
      v3 = null;
      box.hidden = true;
      opening3d = false;
      render3dBtn();
      toast('לא הצלחתי לפתוח את תצוגת התלת־ממד במכשיר הזה.');
      return;
    }
    in3d = true;
    opening3d = false;
    document.body.classList.add('is3d');
    lastLz = map.getZoom();
    last2d = map.getCenter();
    v3.addControl(new maplibregl.AttributionControl({ compact: false }), 'top-right');
    v3.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-left');
    v3.addControl(ctl3d(), 'top-left');
    const attrEl = box.querySelector('.maplibregl-ctrl-attrib');
    const fitAttr3d = () => document.documentElement.style.setProperty('--attr-h', (attrEl ? attrEl.offsetHeight : 14) + 'px');
    if (attrEl && 'ResizeObserver' in window) { attrObs = new ResizeObserver(fitAttr3d); attrObs.observe(attrEl); }
    fitAttr3d();
    v3.on('load', () => {
      v3ready = true;
      flushStatic();
      dirtyLive = dirtyMarkers = true;
      flushLive();
    });
    v3.on('move', () => { if (!coordRaf) coordRaf = requestAnimationFrame(updateCoord); });
    v3.on('rotate', () => { renderCompass(); turnIcons(); markers3d.forEach(turnCopy); });
    v3.on('dragstart', () => { hideResults(); if (follow && watchId !== null) { follow = false; renderGps(); } });
    v3.on('moveend', () => { clearTimeout(syncTimer); syncTimer = setTimeout(sync3dTo2d, 150); });
    v3.on('click', (e) => {
      const ll = L.latLng(e.lngLat.lat, e.lngLat.lng), p = e.point;
      // a trail or dot that answers taps on the flat map (trail name, start of a route) answers here too
      const hits = v3.queryRenderedFeatures([[p.x - 8, p.y - 8], [p.x + 8, p.y + 8]], { layers: ['ov-l-circle', 'ov-l-line', 'ov-s-circle', 'ov-s-line'] });
      const f = hits.find((h) => h.properties.i), l = f && map._layers[f.properties.id];
      if (l) l.fire('click', { latlng: ll, originalEvent: e.originalEvent });
      map.fire('click', { latlng: ll, originalEvent: e.originalEvent });
    });
    v3.on('sourcedata', (e) => {
      if (!e.tile) return;
      if (e.sourceId === 'dem' || e.sourceId === 'dem-hs') net3d.demOk++;
      else if (e.sourceId === 'b-otm') net3d.otmOk++;
    });
    v3.on('error', (e) => {
      const id = e.sourceId;
      if ((id === 'dem' || id === 'dem-hs') && demKind === 'mth' && ++net3d.demErr >= 3 && !net3d.demOk) useAwsDem();
      else if (id === 'b-otm' && ++net3d.otmErr >= 4 && !net3d.otmOk && !failed.has('otm')) {
        failed.add('otm');
        base3d();
        toast('השרת של מפת הטיולים לא עונה כרגע, אז מוצגת מפה חלופית.');
      }
    });
    draw3dMode();
    applyLayers();     // Leaflet stops downloading map tiles while the 3D view covers it
    render3dBtn();
    renderCompass();
    updateCoord();
    if (!settings.hint3d) {
      settings.hint3d = true;
      saveSettings();
      toast(L.Browser.mobile ? 'להטיה: גרור בשתי אצבעות למעלה או למטה. לסיבוב: סובב בשתי אצבעות.' : 'להטיה ולסיבוב: גרור עם הכפתור הימני של העכבר, או עם Ctrl.');
    }
  }
  // Mapterhorn not answering: the same terrain from AWS Terrain Tiles.
  function useAwsDem() {
    demKind = 'aws';
    v3.setTerrain(null);
    if (v3.getLayer('b-hs')) v3.removeLayer('b-hs');
    v3.removeSource('dem');
    v3.removeSource('dem-hs');
    v3.addSource('dem', Object.assign({}, DEM3D.aws));
    v3.addSource('dem-hs', Object.assign({}, DEM3D.aws));
    base3d();
    v3.setTerrain({ source: 'dem', exaggeration: settings.exag3d });
  }
  function close3d() {
    if (!in3d) return;
    sync3dTo2d();
    settings.pitch3d = Math.round(v3.getPitch());
    in3d = false;
    clearTimeout(staticTimer);
    cancelAnimationFrame(liveRaf);
    staticTimer = liveRaf = 0;
    if (pop3) { const mp = pop3; pop3 = null; mp.remove(); }
    map.closePopup();
    markers3d.clear();
    if (attrObs) { attrObs.disconnect(); attrObs = null; }
    v3.remove(); // gives back the WebGL memory; the next opening starts fresh
    v3 = null;
    v3ready = false;
    locBtn3 = null;
    $('map3d').hidden = true;
    $('map3d').classList.remove('drawing');
    document.body.classList.remove('is3d');
    map.eachLayer((l) => { l._f3d = null; });
    fitAttr();
    applyLayers(); // the flat map's tiles again, and north-up again on the topographic map
    render3dBtn();
    renderCompass();
    updateCoord();
    saveSettings();
  }
  // Extra buttons in the 3D view: my location, terrain height exaggeration, tilt.
  function ctl3d() {
    const box = document.createElement('div');
    box.className = 'maplibregl-ctrl maplibregl-ctrl-group ctl3d';
    const btn = (title, html, fn) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.title = title;
      b.setAttribute('aria-label', title);
      b.innerHTML = html;
      b.addEventListener('click', fn);
      box.append(b);
      return b;
    };
    locBtn3 = btn('המיקום שלי', '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2.5" fill="currentColor"/><path d="M12 1v4M12 19v4M1 12h4M19 12h4"/></svg>', centerOnMe);
    const exTitle = () => 'הגבהת התבליט ×' + settings.exag3d + (settings.exag3d === 1 ? ' (גובה אמיתי)' : '') + '. הקש כדי לשנות';
    const ex = btn(exTitle(), '×' + settings.exag3d, () => {
      settings.exag3d = EXAG[(EXAG.indexOf(settings.exag3d) + 1) % EXAG.length];
      saveSettings();
      v3.setTerrain({ source: 'dem', exaggeration: settings.exag3d });
      ex.textContent = '×' + settings.exag3d;
      ex.title = exTitle();
      ex.setAttribute('aria-label', exTitle());
      toast(settings.exag3d === 1 ? 'גובה אמיתי, בלי הגבהה' : 'התבליט מוגבה פי ' + settings.exag3d + ' כדי שיהיה קל לראות אותו. המדידות לא משתנות.');
    });
    btn('הטיה: מבט מהצד או מלמעלה', '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M3 19h18L16 7H8z"/><path d="M12 7v12"/></svg>', () => {
      v3.easeTo({ pitch: v3.getPitch() > 10 ? 0 : 60, duration: reduceMotion ? 0 : 500 });
    });
    renderGps();
    return { onAdd: () => box, onRemove: () => box.remove() };
  }
  // In the measuring, route and azimuth tabs a tap adds a point, so double-tap does not zoom (as on the flat map).
  function draw3dMode() {
    if (!v3) return;
    const d = DRAW_TABS.includes(tab);
    $('map3d').classList.toggle('drawing', d);
    if (d) v3.doubleClickZoom.disable(); else v3.doubleClickZoom.enable();
  }
  $('btn-3d').addEventListener('click', () => { if (in3d) close3d(); else open3d(); });

  // ---------- Street view ----------
  // Photos at eye level from Mapillary: free, open (CC BY-SA 4.0) street-level photos taken by the public, with 360°
  // panoramas where someone took one. Google Street View is not built in: its API needs a Google Cloud billing account
  // (a credit card), which this app must not depend on. Instead there are plain links that open Google Maps or the
  // Mapillary site at the chosen place, which cost nothing and need no key.
  // Reading Mapillary's photos needs a free Mapillary "client token" (starts with MLY|), made by whoever runs the app
  // at mapillary.com/dashboard/developers. A client token is meant for use inside apps like this one, and Mapillary
  // has no billing. Put it here to turn the viewer on for everyone, or paste one in the app (kept on that device only).
  // Never put the app's "client secret" here.
  const MAPILLARY_TOKEN = '';
  const MLY_CDN = 'https://cdn.jsdelivr.net/npm/mapillary-js@4.1.2/dist/';
  const MLY_FILES = [
    ['script', MLY_CDN + 'mapillary.js', 'sha384-1AlAxcgdzKreJ5f2K+t7SW3pEE0ek9u3lUwlZXX+v+FtEk1tWSg6DBVLb3ZKhpB+'],
    ['link', MLY_CDN + 'mapillary.css', 'sha384-IamMZxz60pSNzUk3cW2nl3uYUdpiDoQpLJrBoAAezEE+QaOYCVA9rfi/8Cx0x15T']
  ];
  const SV_NEAR = 60;              // a photo farther than this from the chosen place is only shown after the user agrees
  const SV_RADII = [40, 150, 500]; // metres around the place, searched in turn
  let svBearing = null, svViewer = null, svCtl = null, svAt = null, svImg = null;
  const svPin = L.marker([0, 0], Object.assign({
    icon: L.divIcon({ className: 'pin-ic', iconSize: [24, 32], iconAnchor: [12, 31],
      html: '<svg viewBox="0 0 30 40" width="24" height="32"><path d="M15 39C15 39 2 23.5 2 14a13 13 0 0 1 26 0c0 9.5-13 25-13 25Z" fill="#E8590C" stroke="#fff" stroke-width="2"/><circle cx="15" cy="14" r="5" fill="#fff"/></svg>' }),
    zIndexOffset: 700, title: 'הנקודה שבחרת'
  }, passive));
  // Where the photo on screen was taken, and which way it looks.
  const camIcon = (dir) => L.divIcon({ className: 'sv-cam', iconSize: [56, 56],
    html: '<div><svg viewBox="0 0 56 56" width="56" height="56">' + (dir ? '<path d="M28 28 L14 3 A28 28 0 0 1 42 3 Z" fill="#1F5FA8" fill-opacity=".35" stroke="#1F5FA8" stroke-width="1.5"/>' : '')
      + '<circle cx="28" cy="28" r="7" fill="#1F5FA8" stroke="#fff" stroke-width="3"/></svg></div>' });
  const CAM_DOT = camIcon(false), CAM_DIR = camIcon(true); // the view cone only once the photo's direction is known
  const svCam = L.marker([0, 0], Object.assign({ icon: CAM_DOT, zIndexOffset: 800 }, passive));
  const svToken = () => MAPILLARY_TOKEN || store.get('ihk-mly-token', '');
  const googleSv = (ll) => 'https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=' + ll.lat.toFixed(6) + ',' + ll.lng.toFixed(6);
  const mapillarySite = (ll) => 'https://www.mapillary.com/app/?lat=' + ll.lat.toFixed(6) + '&lng=' + ll.lng.toFixed(6) + '&z=17';
  function svLinks(ll) {
    return '<div class="actions"><a class="btn" target="_blank" rel="noopener" href="' + googleSv(ll) + '">Google Street View</a>'
      + '<a class="btn" target="_blank" rel="noopener" href="' + mapillarySite(ll) + '">אתר Mapillary</a></div>'
      + '<p class="hint">הקישורים פותחים את התמונה הקרובה שיש שם. היא עשויה להיות רחוקה מהנקודה שבחרת, אז כדאי לבדוק במפה שלהם איפה היא צולמה.</p>';
  }
  function svMessage(html) {
    if (svViewer) { svViewer.remove(); svViewer = null; }
    const box = document.createElement('div');
    box.className = 'sv-msg';
    box.innerHTML = html;
    $('sv-view').replaceChildren(box);
    $('sv-info').hidden = true;
    setLayer(svCam, false);
    svBearing = null;
    return box;
  }
  function svOpen() {
    svPick = true;
    $('btn-sv').setAttribute('aria-pressed', 'true');
    $('sv').hidden = false;
    $('sv-title').textContent = 'תצוגת רחוב';
    svMessage('<p>הקש על המפה במקום שתרצה לראות מגובה העיניים.</p><p class="hint">התמונות מ־Mapillary, שבו אנשים משתפים תמונות רחוב ושבילים. בדרכים יש הרבה, בשטח פתוח מעט. המקום של כל תמונה מסומן במפה.</p>');
    map.closePopup();
  }
  function svClose() {
    if (svCtl) { svCtl.abort(); svCtl = null; }
    if (svViewer) { svViewer.remove(); svViewer = null; }
    svPick = false;
    svAt = svImg = null;
    svBearing = null;
    $('sv').hidden = true;
    $('sv').classList.remove('full');
    $('sv-full').setAttribute('aria-pressed', 'false');
    $('btn-sv').setAttribute('aria-pressed', 'false');
    setLayer(svPin, false);
    setLayer(svCam, false);
  }
  // The nearest photos to a place: Mapillary's API, searched in growing squares around it.
  async function svNearest(ll, token, signal) {
    for (const r of SV_RADII) {
      const dLat = r / 111320, dLng = r / (111320 * Math.cos(ll.lat * D2R));
      const url = 'https://graph.mapillary.com/images?access_token=' + encodeURIComponent(token)
        + '&fields=id,computed_geometry,geometry,captured_at,is_pano,creator&limit=200&bbox='
        + [ll.lng - dLng, ll.lat - dLat, ll.lng + dLng, ll.lat + dLat].map((v) => v.toFixed(6)).join(',');
      const res = await fetch(url, { signal });
      if (res.status === 401 || res.status === 403) { const e = new Error('token'); e.token = true; throw e; }
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const list = ((await res.json()).data || []).map((x) => {
        const g = (x.computed_geometry || x.geometry || {}).coordinates;
        if (!g) return null;
        const at = L.latLng(g[1], g[0]);
        return { id: String(x.id), at, dist: map.distance(ll, at), pano: !!x.is_pano, date: x.captured_at, who: x.creator && x.creator.username };
      }).filter((x) => x && x.dist <= r);
      if (list.length) {
        list.sort((a, b) => a.dist - b.dist);
        // a 360° photo almost as close is better for looking around
        return list.find((x) => x.pano && x.dist <= list[0].dist + 15) || list[0];
      }
    }
    return null;
  }
  const svDate = (t) => t ? new Date(t).toLocaleDateString('he-IL', { month: 'long', year: 'numeric' }) : '';
  async function svPickAt(ll) {
    svAt = ll;
    svPin.setLatLng(ll);
    setLayer(svPin, true);
    const token = svToken();
    if (!token) { svNoToken(ll); return; }
    if (svCtl) svCtl.abort();
    const ctl = svCtl = new AbortController();
    svMessage('<p>מחפש תמונות ליד הנקודה…</p>');
    let hit;
    try {
      hit = await svNearest(ll, token, ctl.signal);
    } catch (e) {
      if (ctl.signal.aborted) return;
      svCtl = null;
      if (e.token) { svNoToken(ll, true); return; }
      svMessage('<p>' + (navigator.onLine === false ? 'אין חיבור לאינטרנט.' : 'שירות התמונות של Mapillary לא עונה כרגע. נסה שוב בעוד רגע.') + '</p>' + svLinks(ll));
      return;
    }
    if (ctl !== svCtl) return;
    svCtl = null;
    if (!hit) {
      svMessage('<p><strong>אין כאן תמונות רחוב.</strong> ב־Mapillary אין תמונה במרחק ' + SV_RADII[SV_RADII.length - 1] + ' מ׳ מהנקודה שבחרת. הקש על מקום אחר במפה, למשל על דרך.</p>' + svLinks(ll));
      return;
    }
    if (hit.dist > SV_NEAR) { // never show a far-away photo as if it were taken at the chosen place
      const box = svMessage('<p>אין תמונה בנקודה עצמה. התמונה הקרובה ביותר צולמה <strong>' + fmtDist(hit.dist) + ' משם</strong>'
        + (hit.date ? ', ב' + svDate(hit.date) : '') + '. המקום שלה מסומן במפה בעיגול כחול.</p>'
        + '<div class="actions"><button type="button" class="btn primary" id="sv-go">להציג אותה</button></div>' + svLinks(ll));
      svCam.setLatLng(hit.at).setIcon(CAM_DOT);
      setLayer(svCam, true);
      box.querySelector('#sv-go').addEventListener('click', () => svShow(hit));
      return;
    }
    svShow(hit);
  }
  function svNoToken(ll, bad) {
    const box = svMessage((bad ? '<p><strong>המפתח של Mapillary לא התקבל.</strong> אולי הוא הועתק לא בשלמותו או בוטל.</p>' : '')
      + '<p>כדי להציג כאן תמונות רחוב צריך מפתח חינמי של Mapillary. בינתיים אפשר לפתוח את המקום באתרים עצמם:</p>' + svLinks(ll)
      + '<p><strong>הפעלה באפליקציה (פעם אחת, בחינם):</strong></p><ol>'
      + '<li>נכנסים ל־<a href="https://www.mapillary.com/dashboard/developers" target="_blank" rel="noopener">mapillary.com/dashboard/developers</a> עם חשבון Mapillary חינמי.</li>'
      + '<li>יוצרים אפליקציה (Register application) עם הרשאת קריאה (Read).</li>'
      + '<li>מעתיקים את ה־Client Token שמתחיל ב־MLY| (לא את ה־Client Secret) ומדביקים כאן.</li></ol>'
      + '<input id="sv-token" type="text" inputmode="text" autocomplete="off" spellcheck="false" placeholder="MLY|..." aria-label="Client Token של Mapillary">'
      + '<div class="actions"><button type="button" class="btn primary" id="sv-save">שמירה</button></div>'
      + '<p class="hint">המפתח נשמר רק במכשיר הזה. Mapillary לא גובה תשלום ולא מבקש פרטי אשראי.</p>');
    box.querySelector('#sv-save').addEventListener('click', () => {
      const v = box.querySelector('#sv-token').value.trim();
      if (!/^MLY\|\d+\|[0-9a-f]+$/i.test(v)) { toast('זה לא נראה כמו Client Token של Mapillary. הוא מתחיל ב־MLY|'); return; }
      store.set('ihk-mly-token', v);
      svPickAt(ll);
    });
  }
  async function svShow(hit) {
    svMessage('<p>טוען את התמונה…</p>');
    try { await loadLib('mapillary', MLY_FILES); } catch (e) {
      svMessage('<p>לא הצלחתי לטעון את מציג התמונות. בדוק את החיבור לאינטרנט.</p>' + svLinks(svAt));
      return;
    }
    if (!svPick) return; // closed meanwhile
    const holder = document.createElement('div');
    holder.style.cssText = 'position:absolute;inset:0';
    $('sv-view').replaceChildren(holder);
    try {
      svViewer = new mapillary.Viewer({ accessToken: svToken(), container: holder, imageId: hit.id, component: { cover: false } });
    } catch (e) {
      svViewer = null;
      svMessage('<p>מציג התמונות לא נפתח במכשיר הזה (הוא צריך WebGL).</p>' + svLinks(svAt));
      return;
    }
    svImg = hit;
    svCam.setIcon(CAM_DOT);
    // The image event follows every step to a neighbouring photo, so the map and the distance always match the photo on screen.
    svViewer.on('image', (ev) => {
      const im = ev.image, g = im.computedLngLat || im.lngLat, at = L.latLng(g.lat, g.lng), d = map.distance(svAt, at);
      svCam.setLatLng(at);
      setLayer(svCam, true);
      turnIcons();
      $('sv-title').textContent = (im.cameraType === 'spherical' || im.cameraType === 'equirectangular' ? 'פנורמה 360°' : 'תמונת רחוב') + (im.capturedAt ? ' · ' + svDate(im.capturedAt) : '');
      const info = $('sv-info');
      info.replaceChildren();
      info.append((d < 8 ? 'בנקודה שבחרת' : fmtDist(d) + ' מהנקודה שבחרת') + ' · צילום: ' + (im.creatorUsername || 'משתמש Mapillary') + ', ');
      const a = document.createElement('a');
      a.href = 'https://www.mapillary.com/app/?pKey=' + encodeURIComponent(im.id);
      a.target = '_blank';
      a.rel = 'noopener';
      a.textContent = 'Mapillary';
      info.append(a, ' (CC BY-SA 4.0)');
      info.hidden = false;
    });
    svViewer.on('bearing', (ev) => {
      if (svBearing === null) svCam.setIcon(CAM_DIR);
      svBearing = ev.bearing;
      turnIcons();
    });
    svViewer.moveTo(hit.id).catch(() => { if (svViewer) svMessage('<p>התמונה לא נטענה. נסה תמונה אחרת: הקש על מקום אחר במפה.</p>' + svLinks(svAt)); });
  }
  map.on('click', (e) => { if (svPick) svPickAt(e.latlng); });
  $('btn-sv').addEventListener('click', () => { if (svPick) svClose(); else svOpen(); });
  $('sv-back').addEventListener('click', svClose);
  $('sv-full').addEventListener('click', () => {
    const on = $('sv').classList.toggle('full');
    $('sv-full').setAttribute('aria-pressed', String(on));
    $('sv-full').textContent = on ? 'חצי מסך' : 'מסך מלא';
    if (svViewer) svViewer.resize();
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && svPick && !$('sv').hidden) svClose(); });

  // ---------- Start ----------
  applyLayers();
  const savedRot = settings.view && settings.view[3];
  if (settings.view) map.setView([settings.view[0], settings.view[1]], settings.view[2]);
  else map.fitBounds(ISRAEL);
  if (savedRot && !rotLocked()) setRot(savedRot);
  renderCompass();
  const startOpen = settings.open !== false;
  setTab(tab, true);
  if (!startOpen) setTab(tab);
  drawMeasure();
  drawAz();
  renderGps();
  updateCoord();
})();
