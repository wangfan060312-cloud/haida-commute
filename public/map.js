const osmAttribution = '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';
const esriAttribution = 'Imagery © <a href="https://www.arcgis.com/home/item.html?id=10df2279f9684e4a9f6a7f08febac2a9">Esri and its data providers</a>';

export function createCampusMap(stops, geometry, key) {
  const leaflet = window.L;
  const map = leaflet.map('map', { zoomControl: false, zoomSnap: .25, minZoom: 10, maxZoom: 18, scrollWheelZoom: true });
  map.attributionControl.setPrefix(false);
  map.attributionControl.addAttribution(osmAttribution);
  leaflet.control.scale({ position: 'bottomright', imperial: false, maxWidth: 85 }).addTo(map);

  const street = leaflet.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 18,
  });
  const streetFallback = leaflet.tileLayer('https://services.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}', {
    attribution: 'Map © <a href="https://www.arcgis.com/home/item.html?id=3b93337983e9436f8db950e38a8629af">Esri</a>', maxZoom: 18,
  });
  const tianditu = 'https://t0.tianditu.gov.cn/img_w/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=img&STYLE=default&TILEMATRIXSET=w&FORMAT=tiles&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}';
  const satellite = key
    ? leaflet.tileLayer(`${tianditu}&tk=${encodeURIComponent(key)}`, { attribution: '影像 © <a href="https://www.tianditu.gov.cn/">天地图</a>', maxZoom: 18 })
    : leaflet.tileLayer('https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { attribution: esriAttribution, maxZoom: 18 });

  const routeLayer = leaflet.layerGroup().addTo(map);
  const stopLayer = leaflet.layerGroup().addTo(map);
  const mapFeedback = document.querySelector('#map-feedback');
  const layers = { street, satellite };
  let currentLayer;
  let activeBounds;
  let attempts = 0;

  function useLayer(layer) {
    if (currentLayer === layer) return;
    if (currentLayer) map.removeLayer(currentLayer);
    attempts = 0;
    mapFeedback.hidden = true;
    currentLayer = layer;
    currentLayer.addTo(map);
  }

  for (const layer of [street, satellite, streetFallback]) {
    layer.on('tileload', () => {
      if (layer === currentLayer) mapFeedback.hidden = true;
    });
    layer.on('tileerror', () => {
      if (layer !== currentLayer || ++attempts < 3) return;
      if (layer === street) return useLayer(streetFallback);
      mapFeedback.textContent = '底图加载失败，仍可查看站点和线路。';
      mapFeedback.hidden = false;
    });
  }

  function fit() {
    if (!activeBounds) return;
    const compact = map.getSize().x <= 520;
    map.fitBounds(activeBounds, {
      paddingTopLeft: compact ? [25, 65] : [75, 102],
      paddingBottomRight: compact ? [75, 117] : [105, 150],
      maxZoom: 15,
      animate: false,
    });
  }

  function showStops(calls, walking) {
    const relevant = new Set(calls.map((call) => call.stop));
    const endpoints = new Set([calls[0]?.stop, calls.at(-1)?.stop]);
    stopLayer.clearLayers();
    for (const stop of Object.values(stops)) {
      if (stop.walkingOnly && stop.id !== walking?.destination) continue;
      const call = calls.find((entry) => entry.stop === stop.id);
      const endpoint = endpoints.has(stop.id);
      const marker = leaflet.circleMarker([stop.lat, stop.lng], {
        radius: endpoint ? 8 : 6, weight: endpoint ? 3 : 2, color: stop.walkingOnly ? '#a65a24' : endpoint ? '#fff' : '#267b70',
        fillColor: stop.walkingOnly ? '#f9e2c8' : endpoint ? '#137365' : '#fff', fillOpacity: 1,
      });
      const label = `${stop.name}${call ? ` · ${call.time}` : stop.walkingOnly ? ' · 步行' : ''}`;
      marker.bindTooltip(label, {
        direction: stop.walkingOnly ? 'bottom' : stop.id === 'cw1' ? 'left' : 'right',
        permanent: relevant.has(stop.id) || stop.walkingOnly,
        className: `stop-label${endpoint ? ' endpoint' : ''}`,
      }).bindPopup(`<strong>${stop.name}</strong><p>${stop.campus} · 近似落点</p>${call ? `<p>计划停靠 ${call.time}</p>` : ''}`);
      marker.addTo(stopLayer);
    }
  }

  function show(calls, refit = true, walking) {
    const ids = new Set(calls.map((call) => call.stop));
    const shape = geometry.features.filter((feature) => feature.properties.kind === 'walk'
      ? Boolean(walking)
      : feature.properties.id.split('-').every((id) => ids.has(id)));
    routeLayer.clearLayers();
    if (shape.length) {
      leaflet.geoJSON(shape, { interactive: false, style: { color: '#fff', weight: 9, opacity: .94 } }).addTo(routeLayer);
      leaflet.geoJSON(shape, {
        interactive: false,
        style: (feature) => feature.properties.kind === 'walk'
          ? { color: '#b56624', weight: 5, dashArray: '5 7' }
          : { color: '#168578', weight: 5, opacity: .97 },
      }).addTo(routeLayer);
    }
    showStops(calls, walking);
    activeBounds = leaflet.latLngBounds(
      shape.length ? shape.flatMap((feature) => feature.geometry.coordinates.map(([lng, lat]) => [lat, lng]))
        : Object.values(stops).filter((stop) => !stop.walkingOnly).map(({ lat, lng }) => [lat, lng]),
    );
    if (refit) fit();
  }

  for (const [id, layer] of Object.entries(layers)) {
    document.querySelector(`#${id}`).addEventListener('click', () => {
      useLayer(layer);
      for (const option of Object.keys(layers)) {
        document.querySelector(`#${option}`).setAttribute('aria-pressed', String(option === id));
      }
    });
  }
  document.querySelector('#zoom-in').addEventListener('click', () => map.zoomIn());
  document.querySelector('#zoom-out').addEventListener('click', () => map.zoomOut());
  document.querySelector('#fit-map').addEventListener('click', fit);
  useLayer(street);
  show([]);
  return { show };
}
