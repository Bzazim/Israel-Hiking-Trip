# Israel Hiking Trip

A hiking map of Israel that installs on a phone as an app: https://bzazim.github.io/Israel-Hiking-Trip/

## License

The app's code (`index.html`, `sw.js`, `tools/`) is licensed under the
[GNU General Public License v3.0](LICENSE). It uses
[leaflet-rotate](https://github.com/Raruto/leaflet-rotate), which is GPL-3.0.

The map data in [`data/`](data/) comes from OpenStreetMap and is under the
[Open Database License](data/LICENSE.md). © OpenStreetMap contributors.

## Credits and sources

| What | Source | License / terms |
|---|---|---|
| Trails, dirt roads, streams, place names, place search | © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright); search via [Nominatim](https://nominatim.org) and [Photon](https://photon.komoot.io) | ODbL |
| Hiking map background | [OpenTopoMap](https://opentopomap.org) | CC-BY-SA |
| Aerial imagery, hillshade, roads, backup map | Esri, Maxar, Earthstar Geographics | Esri terms of use |
| Contour lines, route climb and height, view ranges, 3D terrain | [Mapterhorn](https://mapterhorn.com/attribution), Copernicus GLO-30 DEM; backup: [AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) ([sources](https://github.com/tilezen/joerd/blob/master/docs/attribution.md)) | see Mapterhorn attribution; Terrain Tiles attribution |
| Map library | [Leaflet](https://leafletjs.com) | BSD-2-Clause |
| Map rotation | [leaflet-rotate](https://github.com/Raruto/leaflet-rotate) | GPL-3.0 |
| 3D view (loaded only when opened) | [MapLibre GL JS](https://maplibre.org) 5.24.1 | BSD-3-Clause |
| Street view photos (loaded only when opened) | [Mapillary](https://www.mapillary.com), photographer shown with each photo; viewer [MapillaryJS](https://github.com/mapillary/mapillary-js) 4.1.2 | photos CC BY-SA 4.0; MapillaryJS MIT |
| Viewpoint photos | [Wikimedia Commons](https://commons.wikimedia.org), photographer and licence shown with each photo | each photo's own licence (mostly CC BY-SA) |
| Font | [Rubik](https://fonts.google.com/specimen/Rubik) | SIL Open Font License |

None of these needs an account or a key, except the street view photos, which need a free Mapillary client
token (see below). None of them asks for payment details, so the app cannot run up a bill.

## Street view: turning on the photos

Without a token the street view button still opens the chosen place in Google Maps or on the Mapillary site
(plain links: no key, no cost). To show Mapillary's photos inside the app:

1. Sign in at [mapillary.com/dashboard/developers](https://www.mapillary.com/dashboard/developers) (a free account).
2. Register an application with read access.
3. Copy its **Client Token** (starts with `MLY|`). Never use the **Client Secret**.
4. Either paste the token in the app (it stays on that device), or put it in `MAPILLARY_TOKEN` in `index.html`
   to turn the photos on for everyone. A client token is meant to be used inside apps; it can be revoked and
   replaced on the same page at any time.

Google Street View is not built into the app, because Google's Street View API needs a Google Cloud billing
account.

## Security notes (for whoever edits the app)

- The app's code is in `app.js`; `index.html` holds the page and the "what's new" text. No script runs from inside `index.html`.
- `index.html` has a Content Security Policy (a `<meta>` tag near the top) that lists every site the page may load code, data or images from. A site not on that list is blocked, so when adding a new map, library or service, add its address there.
- Every library from a CDN is loaded with an `integrity` fingerprint. When changing a library version, the fingerprint must be updated too, or the browser will refuse the file.
- Names from OpenStreetMap (trails, places, viewpoints) can be edited by anyone, so they are always shown as text, never as HTML.
- No keys or secrets are stored in this repository. The Mapillary token is entered by each user and stays on their own device.
