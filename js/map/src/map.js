/**
 * @file
 * The location finder map.
 *
 * One script serves both templates: the classic map (`openy-map.html.twig`)
 * and the Layout Builder map (`openy-map-lb.html.twig`). The template names
 * its mode in `data-openy-map-mode`; the script builds a ClassicMap or a
 * LayoutBuilderMap on Google Maps or Leaflet, as the settings say.
 */
(function (Drupal, drupalSettings, once) {

  'use strict';

  // The distance filter is in miles.
  const EARTH_RADIUS_MILES = 3963;
  const FADE_MS = 400;
  // One marker alone is widened by this much so the map does not zoom in too far.
  const SINGLE_MARKER_SPAN = 0.001;
  const MULTISELECT_MIN_HEIGHT = 50;
  const POLL_MS = 100;

  /**
   * DOM helpers.
   */
  function all(root, selector) {
    return Array.from(root.querySelectorAll(selector));
  }

  function hide(element) {
    element.style.display = 'none';
  }

  function show(element) {
    element.style.display = '';
  }

  function fadeIn(element) {
    show(element);
    element.animate([{ opacity: 0 }, { opacity: 1 }], FADE_MS);
  }

  function emit(element, name, detail) {
    element.dispatchEvent(new CustomEvent(name, { detail }));
  }

  /**
   * Distance helpers.
   */
  function toRad(n) {
    return n * Math.PI / 180;
  }

  /**
   * Great-circle distance in miles between two {lat, lon} points.
   */
  function milesBetween(from, to) {
    const rlat = toRad(to.lat - from.lat);
    const rlon = toRad(to.lon - from.lon);
    const a = Math.sin(rlat / 2) * Math.sin(rlat / 2)
      + Math.sin(rlon / 2) * Math.sin(rlon / 2) * Math.cos(toRad(from.lat)) * Math.cos(toRad(to.lat));
    return EARTH_RADIUS_MILES * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  /**
   * URL helpers.
   */
  // Removes all non-alphanumeric characters, converts to lowercase, replaces
  // spaces with dashes.
  function encodeToUrlFormat(text) {
    return String(text)
      .toLowerCase()
      .replace(/[^\w ]+/g, '')
      .replace(/ +/g, '-');
  }

  function listParam(params, name) {
    const value = params.get(name);
    return value ? value.split(',') : [];
  }

  // Tags that the URL parameter "type" names, else the default tags.
  function activeTags(tagNames, defaultTags) {
    const named = listParam(new URLSearchParams(window.location.search), 'type');
    if (named.length === 0) {
      return defaultTags;
    }
    return tagNames.filter((tag) => named.includes(encodeToUrlFormat(tag)));
  }

  // A trailing comma is cut with the last value, so an empty list leaves a
  // bare `name` (as the URLs of the map have always been).
  function joinParam(name, values) {
    return `${name}=${values.map((value) => `${encodeToUrlFormat(value)},`).join('')}`.slice(0, -1);
  }

  // The query string that keeps the search, the filters and the utm_* parameters.
  function filterQuery(searchText, tags, amenities) {
    const params = new URLSearchParams(window.location.search);
    const typed = searchText || params.get('map_location') || '';
    const place = typed ? `?map_location=${encodeToUrlFormat(typed)}` : '';
    const utm = Array.from(params.entries()).filter(([key]) => key.split('_')[0] === 'utm');
    const utms = utm.length ? `&${new URLSearchParams(utm)}` : '';
    return `${place}${place ? '&' : '?'}${joinParam('type', tags)}&${joinParam('amenities', amenities)}${utms}`;
  }

  function readAmenities(element) {
    try {
      return JSON.parse(element.dataset.amenities || '[]').map(String);
    }
    catch {
      return [];
    }
  }

  function trimmed(value) {
    return value == null ? '' : String(value).trim();
  }

  Drupal.baseLayerWikimedia = {
    tilePattern: 'https://maps.wikimedia.org/osm-intl/{z}/{x}/{y}{r}.png',
    options: {
      attribution: '<a href="https://wikimediafoundation.org/wiki/Maps_Terms_of_Use">Wikimedia</a>',
      minZoom: 1,
      maxZoom: 19
    }
  };

  Drupal.baseLayerEsriWorldStreetMap = {
    tilePattern: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
    options: {
      attribution: 'Tiles &copy; Esri &mdash; Source: Esri, DeLorme, NAVTEQ, USGS, Intermap, iPC, NRCAN, Esri Japan, METI, Esri China (Hong Kong), Esri (Thailand), TomTom, 2012'
    }
  };

  Drupal.baseLayerEsriNatGeoWorldMap = {
    tilePattern: 'https://server.arcgisonline.com/ArcGIS/rest/services/NatGeo_World_Map/MapServer/tile/{z}/{y}/{x}',
    options: {
      attribution: 'Tiles &copy; Esri &mdash; National Geographic, Esri, DeLorme, NAVTEQ, UNEP-WCMC, USGS, NASA, ESA, METI, NRCAN, GEBCO, NOAA, iPC',
      maxZoom: 16
    }
  };

  Drupal.baseLayerOpenStreetMapMapnik = {
    tilePattern: 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
    options: {
      attribution: '&copy; <a href="http://www.openstreetmap.org/copyright">OpenStreetMap</a>',
      maxZoom: 19
    }
  };

  /**
   * Theme function for the map control filter checkbox. To override this, see:
   * https://www.drupal.org/node/3374085
   *
   * @param {bool} checked
   *   Whether the checkbox is checked.
   * @param {string} tag
   *   The tag name.
   * @param {string} imageSource
   *   The source for the checkbox image.
   *
   * @return {string}
   *   The control markup.
   */
  Drupal.theme.openyMapControlCheckbox = (checked, tag, imageSource) =>
    `<label class="btn btn-default ${checked ? 'active' : ''}" for="tag_${tag}">
      <img class="tag_icon inline-hidden-sm" src="${imageSource}" aria-hidden="true" alt="" />
      <input autocomplete="off" id="tag_${tag}" class="tag_${tag}" type="checkbox" value="${tag}" ${checked ? 'checked="checked"' : ''}/>${tag}
    </label>`;

  /**
   * A multiple select shown as a button that opens a list of checkboxes.
   */
  let multiselectCount = 0;
  let multiselectClosing = false;

  function closeMultiselects(except) {
    all(document, '.ms-options-wrap > .ms-options').forEach((options) => {
      if (options !== except) {
        options.hidden = true;
      }
    });
  }

  // One listener for all lists: a click outside of a list closes the open ones.
  function closeMultiselectsOnOutsideClick() {
    if (multiselectClosing) {
      return;
    }
    multiselectClosing = true;
    document.addEventListener('click', (event) => {
      if (!event.target.closest('.ms-options-wrap')) {
        closeMultiselects(null);
      }
    });
  }

  function multiselectOption(option) {
    multiselectCount += 1;
    const item = document.createElement('li');
    const label = document.createElement('label');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.value = option.value;
    box.title = option.text;
    box.id = `ms-opt-${multiselectCount}`;
    box.checked = option.selected;
    label.htmlFor = box.id;
    label.append(box, document.createTextNode(option.text));
    item.append(label);
    item.classList.toggle('selected', option.selected);
    return item;
  }

  function multiselectText(select, button, placeholder) {
    const selected = Array.from(select.selectedOptions).map((option) => option.text.trim());
    button.textContent = selected.join(', ');
    if (button.scrollWidth > button.clientWidth) {
      button.textContent = Drupal.t('@count selected', { '@count': selected.length });
    }
    else if (selected.length === 0) {
      button.textContent = placeholder;
    }
  }

  function openMultiselect(options) {
    options.hidden = false;
    const room = window.innerHeight - options.getBoundingClientRect().top - 20;
    options.style.maxHeight = `${Math.max(room, MULTISELECT_MIN_HEIGHT)}px`;
  }

  function enhanceMultiselect(select, placeholder) {
    const wrap = document.createElement('div');
    const button = document.createElement('button');
    const options = document.createElement('div');
    const list = document.createElement('ul');
    wrap.className = 'ms-options-wrap';
    button.type = 'button';
    options.className = 'ms-options';
    options.hidden = true;
    options.style.minHeight = `${MULTISELECT_MIN_HEIGHT}px`;
    options.style.overflow = 'auto';
    list.append(...Array.from(select.options).map(multiselectOption));
    options.append(list);
    wrap.append(button, options);
    select.after(wrap);
    hide(select);
    multiselectText(select, button, placeholder);

    button.addEventListener('click', (event) => {
      event.preventDefault();
      closeMultiselects(options);
      if (options.hidden) {
        openMultiselect(options);
        return;
      }
      options.hidden = true;
    });
    list.addEventListener('change', (event) => {
      const box = event.target;
      box.closest('li').classList.toggle('selected', box.checked);
      Array.from(select.options).find((option) => option.value === box.value).selected = box.checked;
      select.dispatchEvent(new Event('change', { bubbles: true }));
      multiselectText(select, button, placeholder);
    });
    list.addEventListener('focusin', (event) => event.target.closest('label').classList.add('focused'));
    list.addEventListener('focusout', (event) => event.target.closest('label').classList.remove('focused'));
    closeMultiselectsOnOutsideClick();
  }

  /**
   * Google Maps: everything the maps need from the Google library.
   */
  class GoogleEngine {

    constructor(finder) {
      this.finder = finder;
      this.name = 'gmaps';
      // Any selected amenity is enough to show a location.
      this.matchAllAmenities = false;
    }

    isLoaded() {
      return typeof window.google !== 'undefined';
    }

    initMap() {
      const { finder } = this;
      const maps = window.google.maps;
      finder.map = new maps.Map(finder.map_el, {
        scaleControl: true,
        zoom: 9,
        scrollwheel: false,
        mapTypeId: maps.MapTypeId.ROADMAP
      });
      finder.search_center_marker = finder.search_center_marker || new maps.Marker({
        position: finder.center_point,
        animation: maps.Animation.DROP
      });
      finder.search_center_marker.setVisible(false);
      finder.search_center_marker.setMap(finder.map);
    }

    createMarker(loc, html) {
      const { finder } = this;
      const maps = window.google.maps;
      loc.point = new maps.LatLng(loc.lat, loc.lng);
      const icon = new maps.MarkerImage(loc.icon || finder.marker_image_url);
      const shadow = loc.shadow ? new maps.MarkerImage(loc.shadow) : null;
      const marker = new maps.Marker({
        position: loc.point,
        icon,
        shadow,
        animation: maps.Animation.DROP
      });
      loc.infowindow = new maps.InfoWindow({ content: html });
      maps.event.addListener(marker, 'click', () => {
        finder.locations.forEach((other) => other.infowindow.close());
        loc.infowindow.open(finder.map, marker);
      });
      marker.setVisible(false);
      marker.setMap(finder.map);
      loc.marker = marker;
    }

    initClustering() {
      // Clustering is a Leaflet feature.
    }

    hideAllMarkers() {
      this.finder.locations.forEach((loc) => loc.marker.setVisible(false));
    }

    bounds(locations) {
      const bounds = new window.google.maps.LatLngBounds();
      locations.forEach((loc) => bounds.extend(loc.marker.getPosition()));
      return bounds;
    }

    // Shows the locations and fits the map to them.
    showMarkers(locations) {
      const maps = window.google.maps;
      const bounds = this.bounds(locations);
      locations.forEach((loc) => loc.marker.setVisible(true));
      this.widenSingle(bounds, maps);
      this.finder.map.fitBounds(bounds);
    }

    // Shows the locations and zooms to them as far as they allow.
    revealMarkers(locations) {
      locations.forEach((loc) => loc.marker.setVisible(true));
      if (locations.length > 0) {
        this.finder.map.fitBounds(this.bounds(locations));
      }
    }

    widenSingle(bounds, maps) {
      if (!bounds.getNorthEast().equals(bounds.getSouthWest())) {
        return;
      }
      const corner = bounds.getNorthEast();
      bounds.extend(new maps.LatLng(corner.lat() + SINGLE_MARKER_SPAN, corner.lng() + SINGLE_MARKER_SPAN));
      bounds.extend(new maps.LatLng(corner.lat() - SINGLE_MARKER_SPAN, corner.lng() - SINGLE_MARKER_SPAN));
    }

    recenter(point) {
      this.finder.map.setCenter(point);
    }

    // Looks the address up, fits the map to it and calls `found`.
    geocode(query, found) {
      const { finder } = this;
      const maps = window.google.maps;
      new maps.Geocoder().geocode({ address: query }, (results, status) => {
        if (status !== 'OK') {
          return;
        }
        finder.search_center_point = results[0].geometry.location;
        if (results[0].geometry.bounds) {
          finder.map.fitBounds(results[0].geometry.bounds);
        }
        else {
          const bounds = new maps.LatLngBounds();
          bounds.extend(finder.search_center_point);
          this.widenSingle(bounds, maps);
          finder.map.fitBounds(bounds);
        }
        finder.search_center = finder.map.getCenter();
        found();
      });
    }

    searchCenterCoords() {
      const center = this.finder.search_center;
      return { lat: parseFloat(center.lat()), lon: parseFloat(center.lng()) };
    }

    showSearchCenter() {
      const { finder } = this;
      if (finder.search_center_point) {
        finder.search_center_marker.setPosition(finder.search_center_point);
        finder.search_center_marker.setVisible(true);
      }
    }

    hideSearchCenter() {
      const { finder } = this;
      if (finder.search_center_point) {
        finder.search_center_marker.setPosition(finder.search_center_point);
      }
      finder.search_center_marker.setVisible(false);
    }

    resetSearchCenter() {
      this.hideSearchCenter();
    }
  }

  /**
   * Leaflet: everything the maps need from the Leaflet library.
   */
  class LeafletEngine {

    constructor(finder) {
      this.finder = finder;
      this.name = 'leaflet';
      // Every selected amenity must be on a location to show it.
      this.matchAllAmenities = true;
      this.cluster = null;
    }

    isLoaded() {
      return typeof window.L !== 'undefined';
    }

    initMap() {
      const { finder } = this;
      const leaflet = window.L;
      finder.fitBoundsOptions = {
        paddingTopLeft: leaflet.point(0, 40),
        paddingBottomRight: leaflet.point(0, 10)
      };
      finder.map = leaflet.map(finder.map_el).setView([51.505, -0.09], 13);
      leaflet.tileLayer(finder.baseLayer.tilePattern, finder.baseLayer.options).addTo(finder.map);
      finder.map.scrollWheelZoom.disable();
      if (leaflet.Browser.mobile) {
        finder.map.dragging.disable();
      }
      const icon = leaflet.icon({
        ...finder.searchIconUrls(),
        shadowUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/0.7.7/images/marker-shadow.png',
        iconSize: [25, 41],
        iconAnchor: [12, 41],
        popupAnchor: [1, -34],
        shadowSize: [41, 41]
      });
      finder.search_center_marker = finder.search_center_marker || leaflet.marker(finder.map.getCenter(), { icon });
      finder.search_center_marker.removeFrom(finder.map);
    }

    createMarker(loc, html) {
      const leaflet = window.L;
      loc.point = leaflet.latLng(loc.lat, loc.lng);
      const icon = loc.icon
        ? leaflet.icon({
          iconUrl: `${window.location.origin}/${loc.icon}`,
          iconSize: [32, 42],
          iconAnchor: [16, 38],
          popupAnchor: [0, -36]
        })
        : new leaflet.Icon.Default();
      loc.marker = leaflet.marker(loc.point, { icon });
      loc.marker.bindPopup(html, { maxWidth: 180 }).openPopup();
    }

    initClustering() {
      const { finder } = this;
      const clustering = finder.leaflet_clustering;
      if (!clustering || !clustering.enable) {
        return;
      }
      const options = {
        showCoverageOnHover: Boolean(clustering.cluster_settings.show_coverage_on_hover),
        zoomToBoundsOnClick: Boolean(clustering.cluster_settings.zoom_to_bounds_on_click)
      };
      if (clustering.disable_clustering_at_zoom > 0) {
        options.disableClusteringAtZoom = clustering.disable_clustering_at_zoom;
      }
      this.cluster = window.L.markerClusterGroup(options);
      finder.locations.forEach((loc) => {
        loc.marker.removeFrom(finder.map);
        this.cluster.addLayer(loc.marker);
      });
      finder.map.addLayer(this.cluster);
    }

    hideAllMarkers() {
      const { finder } = this;
      finder.locations.forEach((loc) => loc.marker.removeFrom(finder.map));
    }

    // Shows the locations and fits the map to them.
    showMarkers(locations) {
      const { finder } = this;
      const bounds = window.L.latLngBounds([]);
      if (this.cluster) {
        this.cluster.clearLayers();
      }
      locations.forEach((loc) => {
        bounds.extend(loc.point);
        if (this.cluster) {
          this.cluster.addLayer(loc.marker);
        }
        else {
          loc.marker.addTo(finder.map);
        }
        // This location is never pinned on the map.
        if (loc.name === 'Rochester YMCA') {
          loc.marker.removeFrom(finder.map);
        }
      });
      const corner = bounds.getNorthEast();
      if (corner.equals(bounds.getSouthWest())) {
        // Leaflet returns its own corner object and extend() changes it, so
        // both new corners are made before the bounds grow.
        const above = window.L.latLng(corner.lat + SINGLE_MARKER_SPAN, corner.lng + SINGLE_MARKER_SPAN);
        const below = window.L.latLng(corner.lat - SINGLE_MARKER_SPAN, corner.lng - SINGLE_MARKER_SPAN);
        bounds.extend(above);
        bounds.extend(below);
      }
      finder.map.fitBounds(bounds, finder.fitBoundsOptions);
    }

    // Shows the locations and zooms to them as far as they allow.
    revealMarkers(locations) {
      const { finder } = this;
      const bounds = window.L.latLngBounds();
      locations.forEach((loc) => {
        bounds.extend(loc.point);
        loc.marker.addTo(finder.map);
      });
      if (locations.length > 0) {
        finder.map.fitBounds(bounds, finder.fitBoundsOptions);
      }
    }

    recenter(point) {
      this.finder.map.setView(point);
    }

    // Looks the address up on OSM Nominatim, fits the map to it and calls `found`.
    geocode(query, found) {
      const { finder } = this;
      const leaflet = window.L;
      const suffix = finder.default_search_location ? `+${finder.default_search_location}` : '';
      const url = `https://nominatim.openstreetmap.org/search?format=json&limit=5&q=${encodeURIComponent(query)}${suffix}`;
      fetch(url)
        .then((response) => response.json())
        .then((data) => {
          if (data.length === 0) {
            return;
          }
          finder.search_center_point = leaflet.latLng(data[0].lat, data[0].lon);
          if (data[0].boundingbox) {
            const box = data[0].boundingbox;
            const bounds = leaflet.latLngBounds();
            bounds.extend(leaflet.latLng(box[0], box[2]));
            bounds.extend(leaflet.latLng(box[1], box[3]));
            finder.map.fitBounds(bounds, finder.fitBoundsOptions);
          }
          finder.search_center = finder.search_center_point;
          found();
        })
        .catch(() => {
          // A failed lookup leaves the map as it is.
        });
    }

    searchCenterCoords() {
      const center = this.finder.search_center;
      return { lat: parseFloat(center.lat), lon: parseFloat(center.lng) };
    }

    showSearchCenter() {
      const { finder } = this;
      if (finder.search_center_point) {
        finder.search_center_marker.setLatLng(finder.search_center_point);
        finder.search_center_marker.addTo(finder.map);
      }
    }

    hideSearchCenter() {
      this.finder.search_center_marker.removeFrom(this.finder.map);
    }

    resetSearchCenter() {
      this.showSearchCenter();
    }
  }

  /**
   * What the two maps share: the elements, the search and the list of locations.
   */
  class FinderBase {

    constructor(EngineClass, config) {
      Object.assign(this, config);
      this.engine = new EngineClass(this);
      this.locations = [];
      this.map = null;
      this.center_point = null;
      this.search_center_point = null;
      this.search_center = null;
      this.search_center_marker = null;
      this.fitBoundsOptions = null;
      this.leaflet_clustering = drupalSettings.openyMapSettings.leaflet_clustering;
      this.default_tags = drupalSettings.openyMapSettings.default_tags;
    }

    isLoaded() {
      return this.engine.isLoaded();
    }

    // Finds the parts of the component; a part a template leaves out is an empty
    // one, except the search field, which is null.
    attachElements(component, selectors) {
      this.component_el = component;
      this.map_el = component.querySelector('.openy-map');
      this.messages_el = component.querySelector('.messages') || document.createElement('div');
      // Without controls (`show_controls` off) the control panel is an empty one.
      this.map_controls_el = component.querySelector('.map_controls') || document.createElement('div');
      this.search_field_el = this.map_controls_el.querySelector(selectors.search);
      this.distance_limit_el = this.map_controls_el.querySelector(selectors.distance) || document.createElement('select');
      this.tag_filters_el = this.map_controls_el.querySelector('.tag_filters') || document.createElement('div');
    }

    searchText() {
      return this.search_field_el ? this.search_field_el.value : '';
    }

    // Absolute URLs of the search marker images.
    searchIconUrls() {
      return {
        iconUrl: `${window.location.origin}/${this.search_icon}`,
        iconRetinaUrl: this.search_icon_retina
      };
    }

    // Searching: the button, the Enter key, a changed field and the "map_location" parameter.
    bindSearch(submitSelector) {
      const submits = all(this.component_el, submitSelector);
      submits.forEach((submit) => submit.addEventListener('click', () => this.apply_search()));
      if (this.search_field_el) {
        this.search_field_el.addEventListener('keypress', (event) => {
          if (event.key === 'Enter') {
            this.apply_search();
          }
        });
      }
      const mapLocation = document.location.href.match(/&?[amp;]?map_location=([\w|\+]*)&?[amp;]?/);
      if (mapLocation && this.search_field_el && submits.length > 0) {
        this.search_field_el.value = mapLocation[1].replace(/\+/g, ' ');
        this.preselectDistance();
        submits[0].click();
      }
    }

    // The third option of the distance list is the default for a searched place.
    preselectDistance() {
      const option = this.distance_limit_el.options[2];
      if (option) {
        option.selected = true;
      }
    }

    // Attaches the location name suggestions to the search field.
    attachSuggestions() {
      Drupal.openyMapSuggest.attach(
        this.search_field_el,
        this.locations.map((loc) => loc.name),
        (name) => this.apply_autocomplete_search(name)
      );
    }

    initMapLocations() {
      this.locations.forEach((loc) => {
        this.engine.createMarker(loc, `<div class="marker_tooltip">${loc.markup}</div>`);
      });
      this.engine.initClustering();
    }

    // Attempts a map search; if successful, the map is recentered on the result.
    apply_search() {
      if (this.searchText() === '') {
        this.reset_search_results();
        return;
      }
      this.engine.geocode(this.searchText(), () => {
        this.engine.showSearchCenter();
        this.apply_distance_limit();
      });
    }

    // Shows the markers, or recenters the map on the search when nothing matches.
    drawMarkers(locations) {
      if (locations.length === 0) {
        if (this.search_center_point !== null) {
          this.engine.recenter(this.search_center_point);
        }
        return;
      }
      this.engine.showMarkers(locations);
    }

    showMessage(text) {
      this.messages_el.innerHTML = `<div class="col-xs-12 text-center"><p>${text}</p></div>`;
      fadeIn(this.messages_el);
    }

    // Shows or hides one location in the list, with the heading of its list.
    setListed(loc, listed) {
      if (!loc.element) {
        return;
      }
      const toggle = listed ? show : hide;
      toggle(loc.element);
      const list = loc.element.parentElement.closest(this.listSelector);
      if (list) {
        all(list, '.location-title').forEach(toggle);
      }
    }

    // Renders the list of locations.
    draw_list_locations(locations) {
      this.locations.forEach((loc) => this.setListed(loc, false));
      if (locations.length === 0) {
        this.showMessage(Drupal.t('No locations were found in this area. Please try a different area or increase your search distance.'));
        return;
      }
      hide(this.messages_el);
      locations.forEach((loc) => this.setListed(loc, true));
    }

    distance_filter(locations, limit) {
      if (!this.search_center || !limit) {
        return locations;
      }
      const center = this.engine.searchCenterCoords();
      return locations.filter((loc) => {
        const distance = milesBetween(center, { lat: parseFloat(loc.lat), lon: parseFloat(loc.lng) });
        if (distance <= limit) {
          // Add the distance to the object.
          loc.distance = distance;
          return true;
        }
        return false;
      });
    }

    // The tags, amenities and search that the URL of the page keeps.
    set_url_parameters(tags, amenities) {
      window.history.replaceState(
        null,
        null,
        document.location.pathname + filterQuery(this.searchText(), tags, amenities)
      );
    }
  }

  /**
   * The classic map: filters in the controls, locations listed by a view.
   */
  class ClassicMap extends FinderBase {

    constructor(EngineClass, config) {
      super(EngineClass, config);
      this.listSelector = '.locations-list';
      // Array of tag data, keyed by tag name.
      this.tags = {};
      this.tag_filters = [];
      this.amenities_filters = [];
      this.distance_limit = null;
    }

    init(args) {
      this.attachElements(args.component_el, { search: 'input.search_field', distance: 'select.distance_limit_value' });
      this.tags_style = args.tags_style;
      this.locations = args.map_data;
      this.marker_image_url = args.marker_image_url || null;
      this.search_center_marker = args.search_center_marker || null;

      this.engine.initMap();
      if (this.engine.name === 'gmaps') {
        emit(this.component_el, 'initialized', { map: this.map });
      }
      this.init_tags();
      this.initMapLocations();
      this.draw_map_controls();
      this.hookup_map_controls_events();
      this.update_tag_filters();
      this.update_amenities_filters();
      this.render();

      if (!navigator.geolocation) {
        all(document, '.with-geo').forEach((element) => element.remove());
      }
      this.bindSearch('.zip-code .btn-submit');
    }

    // Extracts unique tag values from the map location data.
    init_tags() {
      this.locations.forEach((loc) => {
        loc.tags = loc.tags ? [].concat(loc.tags) : [];
        loc.tags.forEach((tag) => {
          if (!(tag in this.tags)) {
            this.tags[tag] = { marker_icons: [] };
          }
          if (loc.icon && !this.tags[tag].marker_icons.includes(loc.icon)) {
            this.tags[tag].marker_icons.push(loc.icon);
          }
        });
      });
    }

    // Applies the filters and draws the markers and the list.
    render() {
      const locations = this.apply_filters();
      this.engine.hideAllMarkers();
      this.drawMarkers(locations);
      this.draw_list_locations(locations);
    }

    // Executed every time a checkbox filter state changes.
    filter_change(event) {
      const target = event && event.currentTarget;
      const classes = target && target.getAttribute ? trimmed(target.getAttribute('class')) : '';
      if (classes) {
        const selector = classes.split(/\s+/).map((name) => `.${CSS.escape(name)}`).join('');
        all(this.component_el, `nav.types input${selector}[type=checkbox]`).forEach((matching) => {
          matching.checked = target.checked;
          const label = matching.closest('label');
          if (label) {
            label.classList.toggle('checked', target.checked);
          }
        });
      }
      this.update_tag_filters();
      this.update_amenities_filters();
      this.render();
    }

    // Executed every time a checkbox bar filter state changes.
    bar_filter_change(event) {
      const target = event.currentTarget;
      const selector = trimmed(target.getAttribute('class')).split(/\s+/).map((name) => `.${CSS.escape(name)}`).join('');
      const matching = all(this.map_controls_el, `input${selector}[type=checkbox]`);

      // Uncheck all checkboxes.
      all(this.map_controls_el, 'input[type=checkbox]').forEach((box) => {
        box.checked = false;
      });
      all(this.component_el, 'nav.types input[type=checkbox]').forEach((box) => {
        box.checked = false;
      });
      all(this.component_el, 'nav.types label').forEach((label) => label.classList.remove('checked'));

      // Check the just-clicked one.
      matching.forEach((box) => {
        box.checked = true;
      });
      target.checked = true;
      const label = target.closest('label');
      if (label) {
        label.classList.add('checked');
      }
      this.filter_change();
    }

    // Attaches events to various map controls.
    hookup_map_controls_events() {
      const onFilter = (event) => this.filter_change(event);
      all(this.map_controls_el, '.tag_filters input[type=checkbox]').forEach((box) => box.addEventListener('change', onFilter));
      if (this.search_field_el) {
        this.search_field_el.addEventListener('change', () => this.apply_search());
      }
      this.distance_limit_el.addEventListener('change', () => this.apply_distance_limit());
      all(this.component_el, 'nav.types input[type=checkbox]').forEach((box) => {
        box.addEventListener('change', (event) => this.bar_filter_change(event));
      });
      all(document, '#views-exposed-form-location-by-amenities-block-1 input[type=checkbox]').forEach((box) => {
        box.addEventListener('change', onFilter);
      });
    }

    // Executed every time the viewer sets the distance limit to a new value.
    apply_distance_limit() {
      this.distance_limit = this.distance_limit_el.value;
      this.engine.showSearchCenter();
      this.render();
    }

    // Executed if was provided empty ZIP code.
    reset_search_results() {
      this.distance_limit = '';
      this.engine.resetSearchCenter();
      this.render();
    }

    apply_autocomplete_search(name) {
      const chosen = this.locations.filter((loc) => loc.name === name);
      this.distance_limit = '';
      this.engine.hideSearchCenter();
      this.engine.revealMarkers(chosen);
      this.locations.forEach((loc) => this.setListed(loc, false));
      if (chosen.length === 0) {
        this.showMessage(Drupal.t("We're sorry no results were found in your area"));
        return;
      }
      chosen.forEach((loc) => this.setListed(loc, true));
    }

    // Applies the current checkbox state of the tag filter controls
    // to the internal filters data structure.
    update_tag_filters() {
      this.tag_filters = all(this.map_controls_el, '.tag_filters input[type=checkbox]:checked').map((box) => box.value);
    }

    update_amenities_filters() {
      this.amenities_filters = all(document, '#views-exposed-form-location-by-amenities-block-1 input[type=checkbox]:checked')
        .map((box) => box.value);
    }

    // Applies tag, distance and amenities filters to the locations.
    apply_filters() {
      const tagged = this.apply_tag_filters(this.locations);
      const near = this.distance_filter(tagged, this.distance_limit);
      const filtered = this.apply_amenities_filters(near);
      this.set_url_parameters(this.tag_filters, this.amenities_filters);
      return filtered;
    }

    apply_tag_filters(locations) {
      const selected = this.tag_filters.length;
      const tagsCount = Object.keys(this.tags).length;
      const showFacilities = tagsCount > this.default_tags.length;
      if (selected === 0 || (selected === tagsCount && showFacilities)) {
        // Return all locations if:
        // - Tags not selected.
        // - Selected all tags and we have more items than implemented
        //   in default_tags (exist at least one facility type).
        return locations;
      }
      return locations.filter((loc) => this.tag_filters.some((tag) => loc.tags.includes(tag)));
    }

    apply_amenities_filters(locations) {
      if (this.amenities_filters.length === 0) {
        return locations;
      }
      return locations.filter((loc) => {
        const matched = this.amenities_filters.filter((amenity) => (loc.amenities || []).includes(amenity));
        return this.engine.matchAllAmenities
          ? matched.length === this.amenities_filters.length
          : matched.length > 0;
      });
    }

    tagSelectHtml(names) {
      // YMCA and Camps go first.
      const first = ['YMCA', 'Camps'].filter((name) => names.includes(name));
      const ordered = [...first, ...names.filter((name) => !first.includes(name))];
      const options = ordered.map((tag) => {
        const selected = this.initial_active_tags.includes(tag) ? 'selected' : '';
        return `<option value="${tag}" ${selected}>${tag}</option>`;
      });
      return `<select id="tag-filter" class="form-control multiselect" name="tag_filter" multiple="multiple">${options.join('')}</select>`;
    }

    tagCheckboxHtml(tag) {
      const checked = this.initial_active_tags.includes(tag) ? 'checked="checked"' : '';
      const icons = this.tags[tag].marker_icons
        .map((icon) => `<img class="tag_icon inline-hidden-sm" src="${icon}" aria-hidden="true" alt="" />`)
        .join('');
      return `<label class="btn btn-default" for="tag_${tag}">`
        + `<input autocomplete="off" id="tag_${tag}" class="tag_${tag}" type="checkbox" value="${tag}" ${checked}/>${tag}${icons}</label>`;
    }

    // Renders the tag filters of the map.
    draw_map_controls() {
      const names = Object.keys(this.tags);
      this.initial_active_tags = activeTags(names, this.default_tags);
      const asList = this.tags_style === 'list-checkboxes';
      const html = asList ? this.tagSelectHtml(names.sort()) : names.map((tag) => this.tagCheckboxHtml(tag)).join('');
      this.tag_filters_el.insertAdjacentHTML('beforeend', html);
      if (asList) {
        enhanceMultiselect(this.tag_filters_el.querySelector('select.multiselect'), Drupal.t('Select options'));
      }
      this.attachSuggestions();
    }
  }

  /**
   * The Layout Builder map: filters kept in a state, tags and amenities in the controls.
   */
  class LayoutBuilderMap extends FinderBase {

    constructor(EngineClass, config) {
      super(EngineClass, config);
      this.listSelector = '.locations-list-lb';
      this.origin = `${window.location.origin}${drupalSettings.path.baseUrl}`;
      this.tags = {};
      this.amenities = {};
      this.distance = '';
      this.filters = { tags: [], amenities: [] };
    }

    init(args) {
      this.attachElements(args.component_el, { search: 'input#search_field', distance: 'select#distance_limit' });
      this.selected_amenities_el = this.component_el.querySelector('.selected-amenities');
      this.amenities_filter_el = this.map_controls_el.querySelector('#amenities-filter') || document.createElement('div');
      this.locations = args.map_data;
      this.marker_image_url = args.marker_image_url || null;
      this.search_center_marker = args.search_center_marker || null;

      this.init_state();
      this.engine.initMap();
      this.initMapLocations();
      this.draw_map_controls();
      this.hookup_map_controls_events();
      this.hookup_state_events();
      this.update_tag_filters();
      this.bindSearch('.zip-code button.btn');
    }

    searchIconUrls() {
      return {
        iconUrl: `${this.origin}${this.search_icon}`,
        iconRetinaUrl: `${this.origin}${this.search_icon_retina}`
      };
    }

    /**
     * The state: the filters, and what the locations offer to filter by.
     */
    setTagsFilter(tags) {
      this.filters.tags = tags;
      emit(this.component_el, 'filterChanged:tags', { tags });
    }

    setAmenitiesFilter(amenities) {
      this.filters.amenities = amenities.map(String);
      emit(this.component_el, 'filterChanged:amenities', { amenities: this.filters.amenities });
    }

    setDistance(distance) {
      this.distance = distance;
      emit(this.component_el, 'filterChanged:distance', { distance });
    }

    addTag(tag, data) {
      if (!(tag in this.tags)) {
        this.tags[tag] = data;
        this.amenities[tag] = [];
      }
    }

    addAmenities(tag, values) {
      this.amenities[tag] = [...new Set([...(this.amenities[tag] || []), ...values])];
    }

    // The amenities of the selected tags, or of all tags when none is selected.
    availableAmenities() {
      const tags = this.filters.tags.length > 0 ? this.filters.tags : Object.keys(this.tags);
      const amenities = tags.reduce((found, tag) => [...found, ...(this.amenities[tag] || [])], []);
      return [...new Set(amenities)];
    }

    init_state() {
      this.locations.forEach((loc) => {
        loc.tags = loc.tags ? [].concat(loc.tags) : [];
        loc.tag = loc.tags[0];
        if (loc.tag !== undefined) {
          this.addTag(loc.tag, { marker_icon: loc.icon });
        }
      });
      // Collect amenities.
      this.locations.forEach((loc) => {
        const article = document.querySelector(`article[data-openy-map-location-id="${loc.location_id}"]`);
        if (!article) {
          return;
        }
        loc.element = article.parentElement;
        loc.amenities = readAmenities(article);
        if (loc.tag !== undefined) {
          this.addAmenities(loc.tag, loc.amenities);
        }
        all(article, '.type').forEach((type) => {
          type.insertAdjacentHTML('afterbegin', `<img src='${this.origin}${loc.icon}' alt="marker icon"/>`);
        });
      });
      // Init active filters from the URL.
      this.setTagsFilter(activeTags(Object.keys(this.tags), this.default_tags));
      this.setAmenitiesFilter(listParam(new URLSearchParams(window.location.search), 'amenities'));
    }

    // Attaches events to various map controls.
    hookup_map_controls_events() {
      all(this.tag_filters_el, 'input[type=checkbox]').forEach((box) => {
        box.addEventListener('change', () => this.update_tag_filters());
      });
      if (this.search_field_el) {
        this.search_field_el.addEventListener('change', () => this.apply_search());
      }
      this.distance_limit_el.addEventListener('change', () => this.apply_distance_limit());
      all(this.amenities_filter_el, 'input[type=checkbox]').forEach((box) => {
        box.addEventListener('change', () => this.update_amenities_filters());
      });
      all(this.amenities_filter_el, '.amenities-group header').forEach((header) => this.watchGroupToggle(header));
    }

    // Bootstrap collapse marks the open state on the header that toggles a group.
    watchGroupToggle(header) {
      const icon = header.querySelector('i');
      if (!icon) {
        return;
      }
      new MutationObserver(() => {
        const open = header.getAttribute('aria-expanded') === 'true';
        icon.classList.toggle('fa-times', open);
        icon.classList.toggle('fa-plus', !open);
      }).observe(header, { attributes: true, attributeFilter: ['aria-expanded'] });
    }

    hookup_state_events() {
      const component = this.component_el;
      const onFilterChanged = () => this.apply_filters();
      ['tags', 'amenities', 'distance'].forEach((name) => component.addEventListener(`filterChanged:${name}`, onFilterChanged));
      component.addEventListener('filtersApplied', (event) => {
        this.set_url_parameters(this.filters.tags, this.filters.amenities);
        this.draw_map_locations(event.detail.locations);
      });
      component.addEventListener('filterChanged:tags', () => this.update_amenities_controls());
      component.addEventListener('filterChanged:amenities', () => this.draw_selected_amenities());
    }

    // Executed every time the viewer sets the distance limit to a new value.
    apply_distance_limit() {
      this.engine.showSearchCenter();
      this.setDistance(this.distance_limit_el.value);
    }

    // Executed if was provided empty ZIP code.
    reset_search_results() {
      this.engine.resetSearchCenter();
      this.setDistance('');
    }

    apply_autocomplete_search(name) {
      this.engine.hideSearchCenter();
      this.distance = '';
      this.draw_map_locations(this.locations.filter((loc) => loc.name === name));
    }

    // Shows only the amenities that the selected tags offer.
    update_amenities_controls() {
      const available = this.availableAmenities();
      all(this.amenities_filter_el, 'input[type=checkbox]').forEach((box) => {
        box.closest('li').classList.toggle('hidden', !available.includes(box.value));
        if (this.filters.amenities.includes(box.value)) {
          box.checked = true;
        }
      });
      all(this.amenities_filter_el, '.amenities-group').forEach((group) => {
        const hidden = all(group, 'ul li.hidden').length;
        group.classList.toggle('hidden', Number(group.dataset.total) === hidden);
      });
    }

    // Applies the current checkbox state of the tag filter controls to the state.
    update_tag_filters() {
      this.setTagsFilter(all(this.tag_filters_el, 'input[type=checkbox]:checked').map((box) => box.value));
    }

    update_amenities_filters() {
      this.setAmenitiesFilter(all(this.amenities_filter_el, 'input[type=checkbox]:checked').map((box) => box.value));
    }

    // Applies tag, distance and amenities filters, then tells the map.
    apply_filters() {
      const tagged = this.apply_tag_filters(this.locations);
      const near = this.distance_filter(tagged, this.distance);
      const filtered = this.apply_amenities_filters(near);
      emit(this.component_el, 'filtersApplied', { locations: filtered });
    }

    apply_tag_filters(locations) {
      if (this.filters.tags.length === 0) {
        return locations;
      }
      return locations.filter((loc) => loc.tags.some((tag) => this.filters.tags.includes(tag)));
    }

    apply_amenities_filters(locations) {
      if (this.filters.amenities.length === 0) {
        return locations;
      }
      return locations.filter((loc) => (loc.amenities || []).some((amenity) => this.filters.amenities.includes(amenity)));
    }

    // Renders the tag filters of the map.
    draw_map_controls() {
      const html = Object.entries(this.tags).map(([tag, value]) => {
        const checked = this.filters.tags.includes(tag);
        return Drupal.theme('openyMapControlCheckbox', checked, tag, `${window.location.origin}/${value.marker_icon}`);
      }).join('');
      this.tag_filters_el.insertAdjacentHTML('beforeend', html);
      all(this.tag_filters_el, 'input[type=checkbox]').forEach((box) => {
        box.addEventListener('click', (event) => event.target.parentElement.classList.toggle('active'));
      });
      this.attachSuggestions();
      this.draw_selected_amenities();
    }

    // A selected amenity is a button that unselects it.
    clickSelectedAmenity(event) {
      const box = event.target.querySelector('input') || event.currentTarget.querySelector('input');
      const filter = box ? all(this.amenities_filter_el, 'input').find((input) => input.value === box.value) : null;
      if (filter) {
        filter.click();
      }
    }

    draw_selected_amenities() {
      if (!this.selected_amenities_el) {
        return;
      }
      this.selected_amenities_el.replaceChildren();
      this.filters.amenities.forEach((id) => {
        const box = all(this.amenities_filter_el, 'input').find((input) => input.value === id);
        if (!box) {
          return;
        }
        this.selected_amenities_el.insertAdjacentHTML(
          'beforeend',
          `<label class='btn' id="selected-amenity-${id}" tabindex="0" role="button"><span class="visually-hidden">Remove filter:</span> ${box.parentElement.innerHTML} <i class="fas fa-times"></i></label>`
        );
      });
      all(this.selected_amenities_el, '.btn').forEach((chip) => {
        chip.addEventListener('click', (event) => {
          // The label would click the copy of the checkbox inside it, and that second click would select the amenity again.
          event.preventDefault();
          this.clickSelectedAmenity(event);
        });
        chip.addEventListener('keyup', (event) => {
          if (event.code === 'Space' || event.code === 'Enter') {
            this.clickSelectedAmenity(event);
          }
        });
      });
    }

    // Updates the markers and the list to the filtered locations.
    draw_map_locations(locations) {
      this.engine.hideAllMarkers();
      this.drawMarkers(locations);
      // An empty result leaves the list as it was.
      if (locations.length > 0) {
        this.draw_list_locations(locations);
      }
    }
  }

  /**
   * The maps of one page: a map for every canvas.
   */
  function baseLayerOf(mapSettings) {
    const layers = {
      'Esri.WorldStreetMap': Drupal.baseLayerEsriWorldStreetMap,
      'Esri.NatGeoWorldMap': Drupal.baseLayerEsriNatGeoWorldMap,
      'OpenStreetMap.Mapnik': Drupal.baseLayerOpenStreetMapMapnik,
      Wikimedia: Drupal.baseLayerWikimedia
    };
    const layer = layers[mapSettings.base_layer] || Drupal.baseLayerWikimedia;
    const override = mapSettings.base_layer_override || {};
    return override.enable && override.pattern ? { ...layer, tilePattern: override.pattern } : layer;
  }

  function createFinder(mode, mapSettings) {
    const EngineClass = mapSettings.engine === 'gmaps' ? GoogleEngine : LeafletEngine;
    const config = {
      baseLayer: baseLayerOf(mapSettings),
      default_search_location: mapSettings.default_location,
      search_icon: mapSettings.search_icon,
      search_icon_retina: mapSettings.search_icon_retina
    };
    return mode === 'lb' ? new LayoutBuilderMap(EngineClass, config) : new ClassicMap(EngineClass, config);
  }

  // The template names its mode; a template without the name is the classic
  // one, unless it sits in a Layout Builder block.
  function modeOf(canvas) {
    const wrapper = canvas.closest('[data-openy-map-mode]');
    if (wrapper) {
      return wrapper.dataset.openyMapMode;
    }
    return canvas.closest('.block-openy-map') ? 'lb' : 'classic';
  }

  // The classic map lists its locations in a view: each list item gets the
  // data of the location it shows.
  function connectListItems(data) {
    all(document, '.locations-list .node--view-mode-teaser').forEach((teaser) => {
      const parent = teaser.parentElement;
      if (!teaser.querySelector('.location-item--title')) {
        return;
      }
      const id = trimmed(parent.children[0].getAttribute('data-openy-map-location-id'));
      data.filter((loc) => trimmed(loc.location_id) === id).forEach((loc) => {
        loc.element = parent;
        loc.amenities = readAmenities(teaser);
      });
    });
  }

  function startFinder(canvas, data, settings) {
    const mode = modeOf(canvas);
    if (mode !== 'lb') {
      connectListItems(data);
    }
    const finder = createFinder(mode, settings.openyMapSettings);
    const filters = canvas.closest('.location-finder-filters');
    const timer = setInterval(() => {
      if (!finder.isLoaded()) {
        return;
      }
      finder.init({
        component_el: canvas.closest(mode === 'lb' ? '.block-openy-map' : '.openy-map-wrapper'),
        map_data: data,
        tags_style: filters ? filters.getAttribute('data-tags-style') : undefined
      });
      // Reset openyMap data (fix for old pins on new map after ajax call).
      settings.openyMap = [];
      clearInterval(timer);
    }, POLL_MS);
  }

  // The button that opens the amenities filter shows a plus or a cross.
  function bindAmenitiesToggle(control) {
    control.addEventListener('click', () => {
      const collapsed = control.classList.contains('collapsed');
      all(control, 'i.fas').forEach((icon) => {
        icon.classList.toggle('fa-times', collapsed);
        icon.classList.toggle('fa-plus', !collapsed);
      });
    });
  }

  Drupal.behaviors.openyMap = {
    attach(context, settings) {
      if (typeof settings.openyMap === 'undefined' || typeof settings.openyMapSettings === 'undefined') {
        return;
      }
      const data = settings.openyMap;
      once('amenities-filter-control', '.amenities-filter-control', context).forEach(bindAmenitiesToggle);
      once('openy-map-canvas', '.openy-map-canvas', context).forEach((canvas) => startFinder(canvas, data, settings));
    }
  };

})(Drupal, drupalSettings, once);
