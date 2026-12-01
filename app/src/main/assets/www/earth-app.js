(function () {
  "use strict";

  var ALIGNMENTS = KEE_ALIGNMENT_DATA.alignments;
  var STRUCTURES = typeof KEE_STRUCTURES_DATA !== "undefined" ? KEE_STRUCTURES_DATA : [];
  var Geo = window.KEEGeo;

  var WEAK_GPS_THRESHOLD_M = 30;
  var STALE_GPS_MS = 15000;
  var MANUAL_BRIDGE_RELEASE_M = 38;
  var LOCAL_TILE_URL = "./tiles/{z}/{y}/{x}.jpg";
  var TRANSPARENT_TILE =
    "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

  var INTERCHANGE_VIEWS = {
    busega: { label: "Busega", lat: 0.3095, lon: 32.5138, zoom: 17 },
    kajjansi: { label: "Kajjansi", lat: 0.2145, lon: 32.5322, zoom: 17 },
    lweza: { label: "Lweza", lat: 0.2108, lon: 32.5425, zoom: 17 },
    mpala: { label: "Mpala / AA", lat: 0.1058, lon: 32.5112, zoom: 17 }
  };

  var state = {
    manualBridgeLockId: null,
    activeAlignmentId: "mainline",
    followGps: true,
    hasInitialLock: false,
    headingUp: true,
    showStructures: true,
    smoothedHeadingDeg: null,
    prevTrackPt: null,
    lastFix: null,
    lastGpsArrivalMs: 0,
    lastResolved: null,
    lastStatusCode: null,
    simActive: false,
    simTimer: null,
    simAlignmentId: "mainline",
    simCh: 11720,
    simOffset: 0,
    copyTimer: null,
    photoToastTimer: null,
    labelRefreshTimer: null,
    geoWatchId: null,
    pendingPwaStamp: null,
    lastPwaPhotoFile: null,
    lastPwaPhotoUrl: null,
    lastPwaPhotoName: null
  };

  var el = {
    simBanner: document.getElementById("simBanner"),
    exitSimBtn: document.getElementById("exitSimBtn"),
    hudCard: document.getElementById("hudCard"),
    codeTag: document.getElementById("codeTag"),
    alignmentLabel: document.getElementById("alignmentLabel"),
    gpsPill: document.getElementById("gpsPill"),
    gpsStatusText: document.getElementById("gpsStatusText"),
    setupBtn: document.getElementById("setupBtn"),
    chainageReadout: document.getElementById("chainageReadout"),
    sidePill: document.getElementById("sidePill"),
    copyToast: document.getElementById("copyToast"),
    rampDesc: document.getElementById("rampDesc"),
    altRow: document.getElementById("altRow"),
    weakGpsStrip: document.getElementById("weakGpsStrip"),
    offAlignStrip: document.getElementById("offAlignStrip"),
    retryGpsBtn: document.getElementById("retryGpsBtn"),
    compassBtn: document.getElementById("compassBtn"),
    compassSvg: document.getElementById("compassSvg"),
    cameraBtn: document.getElementById("cameraBtn"),
    followBtn: document.getElementById("followBtn"),
    photoToast: document.getElementById("photoToast"),
    photoToastText: document.getElementById("photoToastText"),
    sharePhotoBtn: document.getElementById("sharePhotoBtn"),
    setupSheet: document.getElementById("setupSheet"),
    closeSetupBtn: document.getElementById("closeSetupBtn"),
    jumpBtns: Array.prototype.slice.call(document.querySelectorAll("[data-jump]")),
    structJumpSelect: document.getElementById("structJumpSelect"),
    toggleStructsBtn: document.getElementById("toggleStructsBtn"),
    fitBtn: document.getElementById("fitBtn"),
    toggleSimBtn: document.getElementById("toggleSimBtn"),
    simDrawer: document.getElementById("simDrawer"),
    simLabel: document.getElementById("simLabel"),
    simRouteSelect: document.getElementById("simRouteSelect"),
    simChSlider: document.getElementById("simChSlider"),
    simOffSlider: document.getElementById("simOffSlider"),
    simDriveBtn: document.getElementById("simDriveBtn"),
    simOffRoadBtn: document.getElementById("simOffRoadBtn"),
    simCloseBtn: document.getElementById("simCloseBtn"),
    pwaCameraInput: document.getElementById("pwaCameraInput"),
    offlineCacheBar: document.getElementById("offlineCacheBar"),
    offlineCacheText: document.getElementById("offlineCacheText"),
    offlineCachePct: document.getElementById("offlineCachePct"),
    offlineCacheFill: document.getElementById("offlineCacheFill"),
    iosInstallHint: document.getElementById("iosInstallHint"),
    dismissIosHintBtn: document.getElementById("dismissIosHintBtn"),
    pwaOfflineBlock: document.getElementById("pwaOfflineBlock"),
    pwaOfflineStatus: document.getElementById("pwaOfflineStatus"),
    syncOfflineBtn: document.getElementById("syncOfflineBtn")
  };

  function getAlignment(id) {
    for (var i = 0; i < ALIGNMENTS.length; i++) {
      if (ALIGNMENTS[i].id === id) return ALIGNMENTS[i];
    }
    return ALIGNMENTS[0];
  }

  // Fix leaflet-rotate float t.y z-index bug so integer CSS z-index always stacks properly
  if (L.Marker && L.Marker.prototype && L.Marker.prototype._resetZIndex) {
    var origResetZIndex = L.Marker.prototype._resetZIndex;
    L.Marker.prototype._resetZIndex = function () {
      this._zIndex = Math.round(this._zIndex || 0);
      return origResetZIndex.call(this);
    };
  }

  // --- Satellite-Only Dual-Layer Rotatable Map (100% Pre-Bundled Inside APK) ---
  var map = L.map("map", {
    zoomControl: false,
    preferCanvas: true,
    fadeAnimation: false,
    rotate: true,
    bearing: 0,
    touchRotate: true,
    shiftKeyRotate: true,
    rotateControl: false,
    maxZoom: 19,
    minZoom: 12
  });

  L.tileLayer(LOCAL_TILE_URL, {
    minZoom: 12,
    maxZoom: 19,
    maxNativeZoom: 16,
    keepBuffer: 4,
    zIndex: 1,
    errorTileUrl: TRANSPARENT_TILE,
    attribution: "Offline Satellite"
  }).addTo(map);

  L.tileLayer(LOCAL_TILE_URL, {
    minZoom: 17,
    maxZoom: 19,
    maxNativeZoom: 17,
    keepBuffer: 3,
    zIndex: 2,
    errorTileUrl: TRANSPARENT_TILE
  }).addTo(map);

  var isProgrammaticRotate = false;
  var isProgrammaticMove = false;

  function setMapBearingSafe(deg) {
    if (!map.setBearing) return;
    isProgrammaticRotate = true;
    map.setBearing(deg);
    isProgrammaticRotate = false;
    updateCompassNeedle();
  }

  function updateCompassNeedle() {
    var b = map.getBearing ? map.getBearing() : 0;
    el.compassSvg.style.transform = "rotate(" + b.toFixed(1) + "deg)";
  }

  function pauseFollow() {
    if (state.followGps) {
      state.followGps = false;
      el.followBtn.classList.remove("active");
    }
  }

  function setNorthUpManual() {
    state.headingUp = false;
    el.compassBtn.classList.remove("active");
    setMapBearingSafe(0);
  }

  map.on("rotate", function () {
    updateCompassNeedle();
    if (!isProgrammaticRotate && state.headingUp) {
      // User manually twisted the map with two fingers: keep their chosen angle until they tap Compass
      state.headingUp = false;
      el.compassBtn.classList.remove("active");
    }
  });

  // Free pan & zoom (Google Maps style): ANY manual drag or pinch-zoom immediately pauses auto-follow
  // with NO 10-second forced snap-back. Tap Follow (◎) whenever YOU want to recenter.
  map.on("dragstart", function () {
    if (!isProgrammaticMove) {
      pauseFollow();
    }
  });

  map.on("zoomstart", function () {
    if (!isProgrammaticMove) {
      pauseFollow();
    }
  });

  map.on("rotateend", function () {
    scheduleRefreshLabels(40);
  });

  // --- Draw All 32 Color-Coded As-Built Alignments ---
  var allLatLngs = [];
  var spines = [];
  var ramps = [];
  for (var i = 0; i < ALIGNMENTS.length; i++) {
    if (ALIGNMENTS[i].kind === "spine") spines.push(ALIGNMENTS[i]);
    else ramps.push(ALIGNMENTS[i]);
  }
  var drawOrder = spines.concat(ramps);

  for (var d = 0; d < drawOrder.length; d++) {
    var align = drawOrder[d];
    var latlngs = [];
    for (var p = 0; p < align.points.length; p++) {
      var ll = [align.points[p][1], align.points[p][2]];
      latlngs.push(ll);
      allLatLngs.push(ll);
    }
    var isSpine = align.kind === "spine";
    var isTaper = align.id === "busega_zk" || align.id === "busega_yk";

    if (!isSpine && !isTaper) {
      L.polyline(latlngs, {
        color: align.color,
        weight: 10,
        opacity: 0.24,
        lineCap: "round",
        interactive: false
      }).addTo(map);
    }

    if (!isTaper) {
      L.polyline(latlngs, {
        color: "#0B1220",
        weight: isSpine ? 7.5 : 5.5,
        opacity: 0.88,
        lineCap: "round",
        interactive: false
      }).addTo(map);
    }

    L.polyline(latlngs, {
      color: align.color,
      weight: isSpine ? 3.8 : isTaper ? 2.0 : 3.0,
      opacity: isTaper ? 0.72 : 0.98,
      dashArray: isTaper ? "5, 6" : null,
      lineCap: "round",
      interactive: false
    }).addTo(map);
  }

  var corridorBounds = L.latLngBounds(allLatLngs);
  isProgrammaticMove = true;
  map.fitBounds(corridorBounds, { paddingTopLeft: [20, 140], paddingBottomRight: [20, 60] });
  isProgrammaticMove = false;

  // --- Structure Popup Builder (18 Overbridges & 18 Underpasses) ---
  function buildStructurePopupHtml(s) {
    var isOb = s.kind === "overbridge";
    var badgeBg = isOb ? "#B45309" : "#0E7490";
    var badgeTxt = isOb ? "OVERBRIDGE" : "UNDERPASS";
    var accent = isOb ? "#FBBF24" : "#22D3EE";

    var distLine = "";
    if (state.lastFix) {
      var step = Geo.bearingBetween(state.lastFix.lat, state.lastFix.lon, s.lat, s.lon);
      distLine = '<div class="popup-line">Distance from you: <b>' + Geo.formatDistance(step.distanceM) + "</b></div>";
    }

    return (
      '<div class="popup-head">' +
      '<span class="popup-badge" style="background:' + badgeBg + '">' + badgeTxt + "</span>" +
      "<span>" + s.title + "</span>" +
      "</div>" +
      '<div class="popup-ch" style="color:' + accent + '">' + s.label + "</div>" +
      (s.size ? '<div class="popup-line">Opening: <b>' + s.size + "</b></div>" : "") +
      (s.note && s.note !== "Mainline" ? '<div class="popup-line">' + s.note + "</div>" : "") +
      distLine
    );
  }

  function openStructurePopup(s) {
    L.popup({ closeButton: true, offset: [0, -8] })
      .setLatLng([s.lat, s.lon])
      .setContent(buildStructurePopupHtml(s))
      .openOn(map);
  }

  // --- Decluttered Style 1 Labels + 36 Overbridges & Underpasses ---
  var labelsLayer = L.layerGroup().addTo(map);
  var structuresLayer = L.layerGroup().addTo(map);

  function refreshStationLabels() {
    labelsLayer.clearLayers();
    structuresLayer.clearLayers();
    var z = map.getZoom();
    var viewBounds = map.getBounds().pad(0.18);
    var placedBoxes = [];

    function tryPlace(lat, lon, halfW, halfH, html, zOffset, pxOffX, pxOffY, layerTarget, interactiveStruct) {
      var pt = map.latLngToContainerPoint([lat, lon]);
      var tx = pt.x + (pxOffX || 0);
      var ty = pt.y + (pxOffY || 0);
      for (var k = 0; k < placedBoxes.length; k++) {
        var b = placedBoxes[k];
        if (Math.abs(tx - b.x) < halfW + b.w && Math.abs(ty - b.y) < halfH + b.h) {
          return false;
        }
      }
      placedBoxes.push({ x: tx, y: ty, w: halfW, h: halfH });
      var targetLL = pxOffX || pxOffY ? map.containerPointToLatLng([tx, ty]) : [lat, lon];
      var icon = L.divIcon({ className: "", html: html, iconSize: [0, 0] });
      var mk = L.marker(targetLL, {
        icon: icon,
        interactive: !!interactiveStruct,
        zIndexOffset: zOffset || 0
      }).addTo(layerTarget || labelsLayer);
      if (interactiveStruct) {
        mk.on("click", function (ev) {
          L.DomEvent.stopPropagation(ev);
          openStructurePopup(interactiveStruct);
        });
      }
      return true;
    }

    // 1) Overview interchange badges when zoomed out (z <= 14)
    if (z <= 14) {
      var keys = Object.keys(INTERCHANGE_VIEWS);
      for (var ki = 0; ki < keys.length; ki++) {
        var info = INTERCHANGE_VIEWS[keys[ki]];
        tryPlace(
          info.lat,
          info.lon,
          34,
          11,
          '<div class="interchange-badge">' + info.label + "</div>",
          260
        );
      }
    }

    // 2) Overbridges & Underpasses (36 verified structures, interactive!)
    if (state.showStructures && STRUCTURES.length > 0) {
      for (var si = 0; si < STRUCTURES.length; si++) {
        var st = STRUCTURES[si];
        if (!viewBounds.contains([st.lat, st.lon])) continue;
        var isOb = st.kind === "overbridge";
        var cls = isOb ? "ob" : "up";
        var kindTag = isOb ? "OB" : "UP";

        // Always place crisp clickable pin dot directly on exact as-built location
        var dotMk = L.marker([st.lat, st.lon], {
          icon: L.divIcon({
            className: "",
            html: '<div class="struct-dot ' + cls + '"></div>',
            iconSize: [10, 10],
            iconAnchor: [5, 5]
          }),
          interactive: true,
          zIndexOffset: 310
        }).addTo(structuresLayer);
        (function (structRef) {
          dotMk.on("click", function (ev) {
            L.DomEvent.stopPropagation(ev);
            openStructurePopup(structRef);
          });
        })(st);

        // At z >= 14 show compact pill beside the road so it never buries mainline ticks
        if (z >= 14) {
          var shortNum = st.label.replace(/^Kajjansi\s+/, "").replace(/^K/, "");
          var pillHtml =
            z >= 15
              ? '<div class="struct-pill ' + cls + '"><span class="struct-pill-kind">' + kindTag + "</span>" + shortNum + "</div>"
              : '<div class="struct-pill ' + cls + '">' + kindTag + "</div>";
          var halfW = z >= 15 ? 32 : 14;
          var offsets = isOb
            ? [[42, -12], [-42, -12], [42, 14], [-42, 14]]
            : [[-42, 12], [42, 12], [-42, -14], [42, -14]];
          for (var oi = 0; oi < offsets.length; oi++) {
            if (
              tryPlace(
                st.lat,
                st.lon,
                halfW,
                10,
                pillHtml,
                320,
                offsets[oi][0],
                offsets[oi][1],
                structuresLayer,
                st
              )
            ) {
              break;
            }
          }
        }
      }
    }

    // 3) Ramp & LK identity badges + Start ● (AK0+000) & End ■ (AK0+545) markers
    if (z >= 15) {
      for (var r = 0; r < ALIGNMENTS.length; r++) {
        var ra = ALIGNMENTS[r];
        if (ra.kind === "spine" && ra.id !== "lk_spur") continue;
        if (ra.id === "busega_zk" || ra.id === "busega_yk") continue;
        if (
          ra.bbox.maxLat < viewBounds.getSouth() ||
          ra.bbox.minLat > viewBounds.getNorth() ||
          ra.bbox.maxLon < viewBounds.getWest() ||
          ra.bbox.minLon > viewBounds.getEast()
        ) {
          continue;
        }

        var midIdx = ra.id === "lk_spur" ? Math.min(25, ra.points.length - 1) : Math.floor(ra.points.length / 2);
        var midPt = ra.points[midIdx];
        if (viewBounds.contains([midPt[1], midPt[2]])) {
          var badgeTxt = ra.code === "ACCESS" ? "ACCESS" : ra.code;
          tryPlace(
            midPt[1],
            midPt[2],
            18,
            11,
            '<div class="ramp-code-badge" style="background:' + ra.pillBg + '">' + badgeTxt + "</div>",
            280
          );
        }

        if (z >= 16) {
          var stPt = ra.points[0];
          if (viewBounds.contains([stPt[1], stPt[2]])) {
            var stDot = L.divIcon({
              className: "",
              html: '<div class="ramp-start-dot"></div>',
              iconSize: [11, 11],
              iconAnchor: [5, 5]
            });
            L.marker([stPt[1], stPt[2]], { icon: stDot, interactive: false, zIndexOffset: 200 }).addTo(labelsLayer);

            if (z >= 17) {
              var stLbl = ra.code === "ACCESS" ? "ACC0+000" : Geo.formatChainage(ra.minCh, ra.prefix);
              var stOffsets = [[24, -14], [-24, -14], [24, 14], [-24, 14]];
              for (var so = 0; so < stOffsets.length; so++) {
                if (
                  tryPlace(
                    stPt[1],
                    stPt[2],
                    26,
                    9,
                    '<div class="start-code-pill">' + stLbl + "</div>",
                    240,
                    stOffsets[so][0],
                    stOffsets[so][1]
                  )
                ) {
                  break;
                }
              }
            }
          }

          var enPt = ra.points[ra.points.length - 1];
          if (viewBounds.contains([enPt[1], enPt[2]])) {
            var enSq = L.divIcon({
              className: "",
              html: '<div class="ramp-end-sq" style="background:' + ra.color + '"></div>',
              iconSize: [11, 11],
              iconAnchor: [5, 5]
            });
            L.marker([enPt[1], enPt[2]], { icon: enSq, interactive: false, zIndexOffset: 200 }).addTo(labelsLayer);

            var enLbl = ra.code === "ACCESS" ? "ACC" + Geo.formatNoPrefix(ra.maxCh) : Geo.formatChainage(ra.maxCh, ra.prefix);
            var enOffsets = [[26, -12], [-26, -12], [26, 12], [-26, 12]];
            for (var eo = 0; eo < enOffsets.length; eo++) {
              if (
                tryPlace(
                  enPt[1],
                  enPt[2],
                  27,
                  9,
                  '<div class="end-code-pill" style="background:' + ra.pillBg + '">' + enLbl + "</div>",
                  250,
                  enOffsets[eo][0],
                  enOffsets[eo][1]
                )
              ) {
                break;
              }
            }
          }
        }
      }
    }

    // 4) Mainline pills (clean whole km at z<=14: "K10", "K12"; 50m/200m when zoomed in) + Ramps haloed ticks
    var mainStep = z >= 16 ? 50 : z === 15 ? 200 : z === 14 ? 1000 : 5000;
    var rampStep = z >= 17 ? 50 : z === 16 ? 100 : null;

    for (var ai = 0; ai < ALIGNMENTS.length; ai++) {
      var al = ALIGNMENTS[ai];
      if (al.id === "busega_zk" || al.id === "busega_yk") continue;
      var isMain = al.id === "mainline";
      var isRhs = al.id === "mainline_rhs";
      var isLk = al.id === "lk_spur";

      if (
        z >= 14 &&
        (al.bbox.maxLat < viewBounds.getSouth() ||
          al.bbox.minLat > viewBounds.getNorth() ||
          al.bbox.maxLon < viewBounds.getWest() ||
          al.bbox.minLon > viewBounds.getEast())
      ) {
        continue;
      }
      if (isRhs && z < 16) continue;

      if (isMain || isRhs) {
        for (var pi = 0; pi < al.points.length; pi++) {
          var ch = al.points[pi][0];
          var lat = al.points[pi][1];
          var lon = al.points[pi][2];
          var isEnd = pi === 0 || pi === al.points.length - 1;
          var onStep = Math.abs(ch % mainStep) < 0.1;
          if (!isEnd && !onStep) continue;
          if (z >= 14 && !viewBounds.contains([lat, lon])) continue;
          if (isRhs && isEnd) continue;

          var txt =
            z <= 14 && Math.abs(ch % 1000) < 0.1
              ? "K" + Math.round(ch / 1000)
              : Geo.formatNoPrefix(ch);

          tryPlace(
            lat,
            lon,
            22,
            9,
            '<div class="main-tick-pill">' + txt + "</div>",
            Math.abs(ch % 1000) < 0.1 ? 180 : 120
          );
        }
      } else {
        var step = isLk ? (z >= 16 ? 50 : z === 15 ? 200 : z === 14 ? 1000 : null) : rampStep;
        if (!step) continue;

        for (var ri = 0; ri < al.points.length; ri++) {
          var rch = al.points[ri][0];
          var rlat = al.points[ri][1];
          var rlon = al.points[ri][2];
          if (ri === 0 || ri === al.points.length - 1) continue;
          if (Math.abs(rch % step) >= 0.1) continue;
          if (!viewBounds.contains([rlat, rlon])) continue;

          var is100 = Math.abs(rch % 100) < 0.1;
          var dotIcon = L.divIcon({
            className: "",
            html: '<div class="tick-dot' + (is100 ? " maj100" : "") + '"></div>',
            iconSize: [is100 ? 9 : 7, is100 ? 9 : 7],
            iconAnchor: [is100 ? 4 : 3, is100 ? 4 : 3]
          });
          L.marker([rlat, rlon], { icon: dotIcon, interactive: false, zIndexOffset: -400 }).addTo(labelsLayer);

          var pPrev = map.latLngToContainerPoint([al.points[Math.max(0, ri - 1)][1], al.points[Math.max(0, ri - 1)][2]]);
          var pNext = map.latLngToContainerPoint([al.points[Math.min(al.points.length - 1, ri + 1)][1], al.points[Math.min(al.points.length - 1, ri + 1)][2]]);
          var dx = pNext.x - pPrev.x;
          var dy = pNext.y - pPrev.y;
          var nm = Math.sqrt(dx * dx + dy * dy) || 1;
          var offX = (-dy / nm) * 18;
          var offY = (dx / nm) * 18;

          var rlbl = Geo.formatNoPrefix(rch);
          tryPlace(
            rlat,
            rlon,
            18,
            8,
            '<div class="halo-tick' + (is100 ? "" : " sub50") + '">' + rlbl + "</div>",
            is100 ? 140 : 110,
            offX,
            offY
          );
        }
      }
    }
  }

  function scheduleRefreshLabels(delayMs) {
    if (state.labelRefreshTimer) clearTimeout(state.labelRefreshTimer);
    state.labelRefreshTimer = setTimeout(function () {
      state.labelRefreshTimer = null;
      refreshStationLabels();
    }, delayMs !== undefined ? delayMs : 80);
  }

  map.on("zoomend moveend", function () {
    scheduleRefreshLabels(80);
  });
  refreshStationLabels();

  // --- Map Markers & Respectful Auto-Follow ---
  var gpsMarker = null;
  var gpsAccCircle = null;
  var tapMarker = null;

  function smoothAngle(prevDeg, nextDeg, alpha) {
    if (prevDeg === null || !isFinite(prevDeg)) return nextDeg;
    var diff = ((nextDeg - prevDeg + 540) % 360) - 180;
    return (prevDeg + alpha * diff + 360) % 360;
  }

  function centerOnLiveFix(lat, lon, forceZoomLevel) {
    var targetZoom = typeof forceZoomLevel === "number" ? forceZoomLevel : map.getZoom();
    var bearingRad = map._bearing || 0;
    var screenShift = L.point(0, -56).rotate(-bearingRad);
    var targetPx = map.project([lat, lon], targetZoom).add(screenShift);
    isProgrammaticMove = true;
    map.setView(map.unproject(targetPx, targetZoom), targetZoom, { animate: false });
    isProgrammaticMove = false;
  }

  function updateGpsMapMarker(lat, lon, accuracyM, bearingDeg, speedMs) {
    var icon = L.divIcon({
      className: "",
      html: '<div class="gps-live-marker"></div>',
      iconSize: [20, 20],
      iconAnchor: [10, 10]
    });
    if (!gpsMarker) {
      gpsMarker = L.marker([lat, lon], { icon: icon, zIndexOffset: 1400 }).addTo(map);
    } else {
      gpsMarker.setLatLng([lat, lon]);
    }

    var accRadius = isFinite(accuracyM) ? Math.max(4, Math.min(accuracyM, 400)) : 10;
    if (!gpsAccCircle) {
      gpsAccCircle = L.circle([lat, lon], {
        radius: accRadius,
        color: "#3B82F6",
        fillColor: "#3B82F6",
        fillOpacity: 0.14,
        weight: 1.5,
        interactive: false
      }).addTo(map);
    } else {
      gpsAccCircle.setLatLng([lat, lon]);
      gpsAccCircle.setRadius(accRadius);
    }

    var measuredHeading = null;
    if (isFinite(bearingDeg) && bearingDeg >= 0 && isFinite(speedMs) && speedMs >= 1.2) {
      measuredHeading = bearingDeg;
    } else if (state.prevTrackPt) {
      var step = Geo.bearingBetween(state.prevTrackPt.lat, state.prevTrackPt.lon, lat, lon);
      if (step.distanceM >= 7.0) {
        measuredHeading = step.bearingDeg;
        state.prevTrackPt = { lat: lat, lon: lon };
      }
    } else {
      state.prevTrackPt = { lat: lat, lon: lon };
    }
    if (measuredHeading !== null && state.prevTrackPt) {
      state.prevTrackPt = { lat: lat, lon: lon };
    }

    // Only auto-rotate when actively following live GPS so panned/zoomed views never spin!
    if (state.followGps && state.headingUp && measuredHeading !== null && map.setBearing) {
      state.smoothedHeadingDeg = smoothAngle(state.smoothedHeadingDeg, measuredHeading, 0.35);
      setMapBearingSafe(-state.smoothedHeadingDeg);
    }

    if (state.followGps) {
      if (!state.hasInitialLock) {
        state.hasInitialLock = true;
        centerOnLiveFix(lat, lon, 17);
      } else {
        // Respect user's exact zoom level while following!
        centerOnLiveFix(lat, lon);
      }
    }
  }

  // --- Tap Anywhere on Satellite Map to Inspect Exact Code & Chainage ---
  map.on("click", function (ev) {
    var lat = ev.latlng.lat;
    var lng = ev.latlng.lng;
    var res = Geo.resolvePosition(lat, lng, ALIGNMENTS, { lockMode: "auto" });

    var headerTitle =
      res.kind === "ramp"
        ? '<span class="popup-badge" style="background:' + res.pillBg + '">' + res.code + "</span> <span>" + res.groupShort + "</span>"
        : "<span>" + res.groupShort + "</span>";

    var displayCh = res.alignmentId === "mainline" || res.alignmentId === "mainline_rhs"
      ? "Km" + Geo.formatNoPrefix(res.chainage)
      : res.formattedChainage;

    var extraDist =
      state.lastResolved && state.lastResolved.alignmentId === res.alignmentId
        ? '<div class="popup-line">Distance from you: <b>' + Geo.formatDistance(res.chainage - state.lastResolved.chainage) + "</b></div>"
        : "";

    var html =
      '<div class="popup-head">' + headerTitle + "</div>" +
      '<div class="popup-ch" style="color:' + res.color + '">' + displayCh + "</div>" +
      (res.plainBound ? '<div class="popup-line"><b>' + res.plainBound + "</b></div>" : "") +
      (res.kind === "ramp" && res.desc ? '<div class="popup-line">' + res.desc + "</div>" : "") +
      (res.offAlignment ? '<div class="popup-line">' + Geo.formatDistance(res.distanceM) + " from road</div>" : "") +
      extraDist;

    var tapIcon = L.divIcon({
      className: "",
      html: '<div class="tap-pin-marker" style="background:' + res.color + '"></div>',
      iconSize: [14, 14],
      iconAnchor: [7, 7]
    });
    if (!tapMarker) {
      tapMarker = L.marker([lat, lng], { icon: tapIcon }).addTo(map);
    } else {
      tapMarker.setLatLng([lat, lng]);
      tapMarker.setIcon(tapIcon);
    }
    tapMarker.bindPopup(html, { closeButton: true, offset: [0, -6] }).openPopup();
  });

  // --- Top Banner HUD Rendering ---
  function renderChainageMarkup(formatted, prefixColor) {
    var m = formatted.match(/^([A-Za-z]+)(\d+)\+(\d{3})$/);
    if (!m) return formatted;
    return '<span class="ch-k" style="color:' + prefixColor + '">' + m[1] + "</span>" + m[2] + '<span class="ch-plus">+</span>' + m[3];
  }

  function handlePositionUpdate(lat, lon, accuracyM, bearingDeg, speedMs) {
    if (state.manualBridgeLockId) {
      var lockedAlign = getAlignment(state.manualBridgeLockId);
      var chk = Geo.projectOntoAlignment(lat, lon, lockedAlign);
      if (!chk || chk.distanceM > MANUAL_BRIDGE_RELEASE_M) {
        state.manualBridgeLockId = null;
      }
    }

    var resolved = Geo.resolvePosition(lat, lon, ALIGNMENTS, {
      lockMode: state.manualBridgeLockId || "auto",
      previousAlignmentId: state.activeAlignmentId
    });
    state.activeAlignmentId = resolved.alignmentId;
    state.lastFix = { lat: lat, lon: lon, accuracyM: accuracyM, bearingDeg: bearingDeg, speedMs: speedMs };
    state.lastGpsArrivalMs = Date.now();
    state.lastResolved = resolved;

    el.retryGpsBtn.classList.add("hidden");

    el.gpsPill.classList.remove("good", "fair", "poor");
    var isWeakGps = !state.simActive && isFinite(accuracyM) && accuracyM > WEAK_GPS_THRESHOLD_M;
    if (state.simActive) {
      el.gpsPill.classList.add("good");
      el.gpsStatusText.textContent = "Test Mode";
    } else if (isFinite(accuracyM)) {
      if (accuracyM <= 12) {
        el.gpsPill.classList.add("good");
        el.gpsStatusText.textContent = "GPS Good";
      } else if (accuracyM <= WEAK_GPS_THRESHOLD_M) {
        el.gpsPill.classList.add("fair");
        el.gpsStatusText.textContent = "GPS Fair";
      } else {
        el.gpsPill.classList.add("poor");
        el.gpsStatusText.textContent = "Weak GPS";
      }
    }

    if (isWeakGps) {
      el.hudCard.classList.add("is-weak");
      el.weakGpsStrip.classList.remove("hidden");
      el.weakGpsStrip.textContent = "Weak GPS — step into open sky before reading chainage.";
    } else {
      el.hudCard.classList.remove("is-weak");
      el.weakGpsStrip.classList.add("hidden");
    }

    if (resolved.offAlignment) {
      el.offAlignStrip.classList.remove("hidden");
      el.offAlignStrip.textContent = Geo.formatDistance(resolved.distanceM) + " from road • Nearest " + resolved.formattedChainage;
    } else {
      el.offAlignStrip.classList.add("hidden");
    }

    var heroFormatted = resolved.formattedChainage;
    if (resolved.kind === "ramp") {
      el.codeTag.classList.remove("hidden");
      el.codeTag.textContent = resolved.code;
      el.codeTag.style.background = resolved.pillBg;
      el.alignmentLabel.textContent = resolved.group;
      el.alignmentLabel.style.color = resolved.color;
    } else if (resolved.alignmentId === "lk_spur") {
      el.codeTag.classList.remove("hidden");
      el.codeTag.textContent = "LK";
      el.codeTag.style.background = resolved.pillBg;
      el.alignmentLabel.textContent = "Kajjansi–Lweza Spur";
      el.alignmentLabel.style.color = resolved.color;
    } else {
      el.codeTag.classList.add("hidden");
      el.alignmentLabel.textContent = "Kampala–Entebbe Expressway";
      el.alignmentLabel.style.color = "#CBD5E1";
      heroFormatted = "Km" + Geo.formatNoPrefix(resolved.chainage);
    }

    el.chainageReadout.innerHTML = renderChainageMarkup(heroFormatted, resolved.color);

    if (resolved.plainBound) {
      el.sidePill.className = "side-pill";
      if (resolved.sideCode === "LHS") el.sidePill.classList.add("lhs");
      else if (resolved.sideCode === "RHS") el.sidePill.classList.add("rhs");
      else el.sidePill.classList.add("median");
      el.sidePill.textContent = resolved.plainBound;
    } else {
      el.sidePill.className = "side-pill hidden";
    }

    if (resolved.kind === "ramp" && !resolved.offAlignment && resolved.desc) {
      el.rampDesc.classList.remove("hidden");
      el.rampDesc.textContent = resolved.desc;
    } else {
      el.rampDesc.classList.add("hidden");
    }

    if (resolved.nearbyAlternatives && resolved.nearbyAlternatives.length > 0) {
      var chips = "<span>Bridge / crossing:</span>";
      for (var a = 0; a < resolved.nearbyAlternatives.length; a++) {
        var alt = resolved.nearbyAlternatives[a];
        chips +=
          '<button type="button" class="alt-chip" data-switch-id="' +
          alt.alignmentId +
          '" style="border-color:' +
          alt.color +
          '">' +
          alt.formattedChainage +
          "</button>";
      }
      el.altRow.classList.remove("hidden");
      el.altRow.innerHTML = chips;
    } else {
      el.altRow.classList.add("hidden");
      el.altRow.innerHTML = "";
    }

    updateGpsMapMarker(lat, lon, accuracyM, bearingDeg, speedMs);
  }

  // Stale GPS Watchdog: warn crew if signal freezes for > 15 seconds (e.g., under an underpass)
  setInterval(function () {
    if (state.simActive || !state.lastFix || !state.lastGpsArrivalMs) return;
    if (Date.now() - state.lastGpsArrivalMs > STALE_GPS_MS) {
      el.gpsPill.classList.remove("good", "poor");
      el.gpsPill.classList.add("fair");
      el.gpsStatusText.textContent = "GPS Stale";
    }
  }, 5000);

  // --- Tap Giant Chainage to Copy Clean Text for WhatsApp ---
  el.chainageReadout.addEventListener("click", function () {
    if (!state.lastResolved) return;
    var stamp = Geo.formatPhotoStamp(state.lastResolved);
    var copyStr = stamp.text + (state.lastResolved.plainBound ? " (" + state.lastResolved.plainBound + ")" : "");
    if (window.AndroidBridge && window.AndroidBridge.copyText) {
      window.AndroidBridge.copyText(copyStr);
    } else if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(copyStr).catch(function () {});
    }
    el.copyToast.textContent = "Copied: " + copyStr;
    el.copyToast.classList.remove("hidden");
    if (state.copyTimer) clearTimeout(state.copyTimer);
    state.copyTimer = setTimeout(function () {
      el.copyToast.classList.add("hidden");
    }, 1800);
  });

  // --- Offline Camera Button (Android Native Bridge OR iPhone/PWA Canvas Stamper) ---
  function formatPwaDateTime(d) {
    var months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    var dd = String(d.getDate());
    if (dd.length < 2) dd = "0" + dd;
    var hr = d.getHours();
    var ampm = hr >= 12 ? "PM" : "AM";
    hr = hr % 12;
    if (hr === 0) hr = 12;
    var hh = hr < 10 ? "0" + hr : String(hr);
    var mm = d.getMinutes() < 10 ? "0" + d.getMinutes() : String(d.getMinutes());
    return dd + " " + months[d.getMonth()] + " " + d.getFullYear() + "  " + hh + ":" + mm + " " + ampm;
  }

  function formatPwaFileStamp(d) {
    function p2(n) { return n < 10 ? "0" + n : String(n); }
    return (
      d.getFullYear() + p2(d.getMonth() + 1) + p2(d.getDate()) + "_" +
      p2(d.getHours()) + p2(d.getMinutes()) + p2(d.getSeconds())
    );
  }

  function stampPwaPhoto(file, stamp) {
    var objUrl = URL.createObjectURL(file);
    var img = new Image();
    img.onload = function () {
      try {
        var maxDim = 2048;
        var w = img.naturalWidth || img.width;
        var h = img.naturalHeight || img.height;
        var scale = Math.max(w, h) > maxDim ? maxDim / Math.max(w, h) : 1;
        var cw = Math.max(1, Math.round(w * scale));
        var ch = Math.max(1, Math.round(h * scale));

        var canvas = document.createElement("canvas");
        canvas.width = cw;
        canvas.height = ch;
        var ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, cw, ch);

        // Option 4: Subtle Bottom Edge Strip (Chainage + Date & Time only)
        var minSide = Math.min(cw, ch);
        var gradH = Math.max(58, minSide * 0.085);
        var grad = ctx.createLinearGradient(0, ch - gradH, 0, ch);
        grad.addColorStop(0, "rgba(0,0,0,0)");
        grad.addColorStop(1, "rgba(0,0,0,0.62)");
        ctx.fillStyle = grad;
        ctx.fillRect(0, ch - gradH, cw, gradH);

        var now = new Date();
        var padX = Math.max(20, cw * 0.028);
        var padBot = Math.max(16, minSide * 0.022);
        var chSize = Math.max(22, minSide * 0.032);
        var dtSize = Math.max(18, minSide * 0.025);
        var dotR = Math.max(5, chSize * 0.24);
        var dotGap = dotR * 1.8;

        var leftTxt = (stamp && stamp.text) ? stamp.text : "Km0+000";
        var rightTxt = formatPwaDateTime(now);
        var accent = (stamp && stamp.color) ? stamp.color : "#F59E0B";

        ctx.font = "700 " + Math.round(chSize) + "px ui-monospace, SFMono-Regular, Menlo, monospace";
        var leftW = ctx.measureText(leftTxt).width;
        ctx.font = "700 " + Math.round(dtSize) + "px -apple-system, BlinkMacSystemFont, sans-serif";
        var rightW = ctx.measureText(rightTxt).width;

        var gapBetween = Math.max(20, cw * 0.03);
        var totalNeed = (dotR * 2 + dotGap) + leftW + gapBetween + rightW;
        var availW = cw - padX * 2;
        if (totalNeed > availW && availW > 80) {
          var shrink = availW / totalNeed;
          chSize *= shrink;
          dtSize *= shrink;
          dotR *= shrink;
          dotGap *= shrink;
        }

        var baselineY = ch - padBot;
        var dotCy = baselineY - chSize * 0.36;
        var dotCx = padX + dotR;

        // Road-color dot with crisp white ring
        ctx.save();
        ctx.beginPath();
        ctx.arc(dotCx, dotCy, dotR, 0, Math.PI * 2);
        ctx.fillStyle = accent;
        ctx.fill();
        ctx.strokeStyle = "rgba(255,255,255,0.88)";
        ctx.lineWidth = Math.max(1.4, dotR * 0.22);
        ctx.stroke();

        // Left: Chainage only
        ctx.shadowColor = "rgba(0,0,0,0.85)";
        ctx.shadowBlur = Math.max(3, chSize * 0.14);
        ctx.shadowOffsetX = 0;
        ctx.shadowOffsetY = Math.max(1.5, chSize * 0.06);
        ctx.textBaseline = "alphabetic";
        ctx.textAlign = "left";
        ctx.font = "700 " + Math.round(chSize) + "px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.fillStyle = "#FFFFFF";
        ctx.fillText(leftTxt, dotCx + dotR + dotGap * 0.65, baselineY);

        // Right: Date & Time
        ctx.textAlign = "right";
        ctx.font = "700 " + Math.round(dtSize) + "px -apple-system, BlinkMacSystemFont, sans-serif";
        ctx.fillStyle = "rgba(241,245,249,0.92)";
        ctx.fillText(rightTxt, cw - padX, baselineY);
        ctx.restore();

        canvas.toBlob(
          function (blob) {
            URL.revokeObjectURL(objUrl);
            if (!blob) {
              showPhotoToast("Could not process photo.", false);
              return;
            }
            if (state.lastPwaPhotoUrl) URL.revokeObjectURL(state.lastPwaPhotoUrl);
            var safeTag = leftTxt.replace(/[^A-Za-z0-9+_-]+/g, "_");
            var fname = "KEE_" + safeTag + "_" + formatPwaFileStamp(now) + ".jpg";
            state.lastPwaPhotoName = fname;
            state.lastPwaPhotoUrl = URL.createObjectURL(blob);
            try {
              state.lastPwaPhotoFile = new File([blob], fname, { type: "image/jpeg" });
            } catch (_) {
              state.lastPwaPhotoFile = null;
            }
            showPhotoToast("Ready: " + leftTxt + " — tap Share to Save / WhatsApp", true);
          },
          "image/jpeg",
          0.92
        );
      } catch (err) {
        URL.revokeObjectURL(objUrl);
        showPhotoToast("Photo stamp failed: " + (err && err.message ? err.message : "error"), false);
      }
    };
    img.onerror = function () {
      URL.revokeObjectURL(objUrl);
      showPhotoToast("Could not load captured photo.", false);
    };
    img.src = objUrl;
  }

  if (el.pwaCameraInput) {
    el.pwaCameraInput.addEventListener("change", function () {
      var f = el.pwaCameraInput.files && el.pwaCameraInput.files[0];
      el.pwaCameraInput.value = "";
      if (!f) return;
      showPhotoToast("Stamping photo…", false);
      stampPwaPhoto(f, state.pendingPwaStamp);
    });
  }

  el.cameraBtn.addEventListener("click", function () {
    if (!state.lastResolved || !state.lastFix) {
      showPhotoToast("Waiting for GPS lock before stamping photo…", false);
      return;
    }
    if (!state.simActive && isFinite(state.lastFix.accuracyM) && state.lastFix.accuracyM > WEAK_GPS_THRESHOLD_M) {
      showPhotoToast("Weak GPS (>30 m) — move to open sky before photo.", false);
      return;
    }
    // Chainage + Date & Time only (no bound/direction on photo strip)
    var stamp = Geo.formatPhotoStamp(state.lastResolved);
    if (window.AndroidBridge && window.AndroidBridge.capturePhoto) {
      window.AndroidBridge.capturePhoto(stamp.text, stamp.badge, stamp.color);
    } else if (el.pwaCameraInput) {
      state.pendingPwaStamp = stamp;
      el.pwaCameraInput.click();
    } else {
      showPhotoToast("Camera stamp preview: " + stamp.text, false);
    }
  });

  function showPhotoToast(msg, showShare) {
    el.photoToastText.textContent = msg;
    if (showShare) el.sharePhotoBtn.classList.remove("hidden");
    else el.sharePhotoBtn.classList.add("hidden");
    el.photoToast.classList.remove("hidden");
    if (state.photoToastTimer) clearTimeout(state.photoToastTimer);
    state.photoToastTimer = setTimeout(function () {
      el.photoToast.classList.add("hidden");
    }, 10000);
  }

  window.onPhotoSaved = function (stampText) {
    showPhotoToast("Saved: " + stampText + " photo", true);
  };

  window.onPhotoError = function (msg) {
    showPhotoToast(msg || "Could not save photo", false);
  };

  el.sharePhotoBtn.addEventListener("click", function () {
    if (window.AndroidBridge && window.AndroidBridge.shareLastPhoto) {
      window.AndroidBridge.shareLastPhoto();
      return;
    }
    if (state.lastPwaPhotoFile && navigator.share && (!navigator.canShare || navigator.canShare({ files: [state.lastPwaPhotoFile] }))) {
      navigator
        .share({
          files: [state.lastPwaPhotoFile],
          title: state.pendingPwaStamp ? state.pendingPwaStamp.text : "KEE Site Photo"
        })
        .catch(function () {});
    } else if (state.lastPwaPhotoUrl) {
      var a = document.createElement("a");
      a.href = state.lastPwaPhotoUrl;
      a.download = state.lastPwaPhotoName || "KEE_Photo.jpg";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    }
  });

  // --- Compass / Heading-Up Toggle ---
  el.compassBtn.addEventListener("click", function () {
    state.headingUp = !state.headingUp;
    if (state.headingUp) {
      el.compassBtn.classList.add("active");
      if (state.smoothedHeadingDeg !== null) {
        setMapBearingSafe(-state.smoothedHeadingDeg);
      }
    } else {
      el.compassBtn.classList.remove("active");
      setMapBearingSafe(0);
    }
    if (state.followGps && state.lastFix) {
      centerOnLiveFix(state.lastFix.lat, state.lastFix.lon);
    } else {
      scheduleRefreshLabels(30);
    }
  });

  // --- Native Android GPS Bridge Hooks ---
  window.onNativeGps = function (lat, lon, accuracyM, bearingDeg, speedMs) {
    if (state.simActive) return;
    handlePositionUpdate(lat, lon, accuracyM, bearingDeg, speedMs);
  };

  window.onNativeGpsStatus = function (code, message) {
    if (state.simActive) return;
    state.lastStatusCode = code;
    el.gpsPill.classList.remove("good", "fair", "poor");
    if (code === "searching") {
      el.gpsStatusText.textContent = "Finding GPS…";
      el.retryGpsBtn.classList.add("hidden");
    } else if (code === "gps_off") {
      el.gpsPill.classList.add("poor");
      el.gpsStatusText.textContent = "GPS Off";
      el.weakGpsStrip.classList.remove("hidden");
      el.weakGpsStrip.textContent = message || "Phone GPS is OFF. Turn Location ON.";
      el.retryGpsBtn.textContent = "Turn On Phone GPS";
      el.retryGpsBtn.classList.remove("hidden");
    } else {
      el.gpsPill.classList.add("poor");
      el.gpsStatusText.textContent = "GPS Blocked";
      el.weakGpsStrip.classList.remove("hidden");
      el.weakGpsStrip.textContent = message || "Allow Location permission to track chainage.";
      el.retryGpsBtn.textContent = "Allow GPS Permission";
      el.retryGpsBtn.classList.remove("hidden");
    }
  };

  function startBrowserGeolocation() {
    if (window.AndroidBridge || !navigator.geolocation) return;
    if (state.geoWatchId !== null) {
      try { navigator.geolocation.clearWatch(state.geoWatchId); } catch (_) {}
      state.geoWatchId = null;
    }
    window.onNativeGpsStatus("searching", "Finding GPS satellites…");
    state.geoWatchId = navigator.geolocation.watchPosition(
      function (pos) {
        if (!state.simActive) {
          handlePositionUpdate(
            pos.coords.latitude,
            pos.coords.longitude,
            pos.coords.accuracy,
            pos.coords.heading !== null ? pos.coords.heading : -1,
            pos.coords.speed !== null ? pos.coords.speed : 0
          );
        }
      },
      function (err) {
        if (state.simActive) return;
        if (err && err.code === 1) {
          window.onNativeGpsStatus(
            "denied",
            "Location blocked — allow Location for Safari in iPhone Settings → Privacy → Location Services."
          );
        } else if (err && err.code === 2) {
          window.onNativeGpsStatus("gps_off", "GPS signal unavailable — step outside with Location ON.");
        }
      },
      { enableHighAccuracy: true, maximumAge: 1000, timeout: 15000 }
    );
  }

  if (!window.AndroidBridge && navigator.geolocation) {
    startBrowserGeolocation();
  }

  // --- UI Event Wiring ---
  el.altRow.addEventListener("click", function (e) {
    var target = e.target;
    while (target && target !== el.altRow && !target.getAttribute("data-switch-id")) {
      target = target.parentNode;
    }
    if (!target || !target.getAttribute("data-switch-id") || !state.lastFix) return;
    state.manualBridgeLockId = target.getAttribute("data-switch-id");
    handlePositionUpdate(state.lastFix.lat, state.lastFix.lon, state.lastFix.accuracyM, -1, 0);
  });

  el.retryGpsBtn.addEventListener("click", function () {
    if (window.AndroidBridge) {
      if (state.lastStatusCode === "gps_off") window.AndroidBridge.openLocationSettings();
      else window.AndroidBridge.requestGpsPermission();
    } else {
      startBrowserGeolocation();
    }
  });

  // Follow button: 1st tap re-centers at YOUR current zoom; tapping again while already following zooms to z17
  el.followBtn.addEventListener("click", function () {
    var wasFollowing = state.followGps;
    state.followGps = true;
    el.followBtn.classList.add("active");
    if (state.lastFix) {
      var desiredZoom = wasFollowing ? 17 : map.getZoom();
      centerOnLiveFix(state.lastFix.lat, state.lastFix.lon, desiredZoom);
    } else if (window.AndroidBridge) {
      window.AndroidBridge.requestGpsPermission();
    } else {
      startBrowserGeolocation();
    }
  });

  el.setupBtn.addEventListener("click", function () {
    el.simDrawer.classList.add("hidden");
    document.body.classList.remove("sim-open");
    el.setupSheet.classList.toggle("hidden");
  });
  el.closeSetupBtn.addEventListener("click", function () {
    el.setupSheet.classList.add("hidden");
  });

  for (var ji = 0; ji < el.jumpBtns.length; ji++) {
    (function (btn) {
      btn.addEventListener("click", function () {
        var target = INTERCHANGE_VIEWS[btn.getAttribute("data-jump")];
        if (!target) return;
        pauseFollow();
        setNorthUpManual();
        el.setupSheet.classList.add("hidden");
        isProgrammaticMove = true;
        map.setView([target.lat, target.lon], target.zoom, { animate: false });
        isProgrammaticMove = false;
      });
    })(el.jumpBtns[ji]);
  }

  // Populate Structures Jump Select (18 Overbridges + 18 Underpasses)
  if (el.structJumpSelect && STRUCTURES.length > 0) {
    var obGroup = document.createElement("optgroup");
    obGroup.label = "Overbridges (18)";
    var upGroup = document.createElement("optgroup");
    upGroup.label = "Underpasses (18)";
    for (var sIdx = 0; sIdx < STRUCTURES.length; sIdx++) {
      var stItem = STRUCTURES[sIdx];
      var sOpt = document.createElement("option");
      sOpt.value = stItem.id;
      sOpt.textContent = stItem.label + " — " + stItem.title;
      if (stItem.kind === "overbridge") obGroup.appendChild(sOpt);
      else upGroup.appendChild(sOpt);
    }
    el.structJumpSelect.appendChild(obGroup);
    el.structJumpSelect.appendChild(upGroup);

    el.structJumpSelect.addEventListener("change", function () {
      var chosenId = el.structJumpSelect.value;
      if (!chosenId) return;
      var found = null;
      for (var k = 0; k < STRUCTURES.length; k++) {
        if (STRUCTURES[k].id === chosenId) {
          found = STRUCTURES[k];
          break;
        }
      }
      el.structJumpSelect.value = "";
      if (!found) return;
      if (!state.showStructures) {
        state.showStructures = true;
        el.toggleStructsBtn.textContent = "Structures: ON";
        el.toggleStructsBtn.classList.add("primary");
      }
      pauseFollow();
      setNorthUpManual();
      el.setupSheet.classList.add("hidden");
      isProgrammaticMove = true;
      map.setView([found.lat, found.lon], 18, { animate: false });
      isProgrammaticMove = false;
      refreshStationLabels();
      openStructurePopup(found);
    });
  }

  if (el.toggleStructsBtn) {
    el.toggleStructsBtn.addEventListener("click", function () {
      state.showStructures = !state.showStructures;
      el.toggleStructsBtn.textContent = state.showStructures ? "Structures: ON" : "Structures: OFF";
      if (state.showStructures) el.toggleStructsBtn.classList.add("primary");
      else el.toggleStructsBtn.classList.remove("primary");
      refreshStationLabels();
    });
  }

  el.fitBtn.addEventListener("click", function () {
    pauseFollow();
    setNorthUpManual();
    el.setupSheet.classList.add("hidden");
    isProgrammaticMove = true;
    map.fitBounds(corridorBounds, { paddingTopLeft: [20, 140], paddingBottomRight: [20, 60] });
    isProgrammaticMove = false;
  });

  // --- Desk Test Simulator (tucked inside ⚙) ---
  for (var si = 0; si < ALIGNMENTS.length; si++) {
    var a = ALIGNMENTS[si];
    var opt = document.createElement("option");
    opt.value = a.id;
    opt.textContent = a.name + " (" + Geo.formatChainage(a.minCh, a.prefix) + "–" + Geo.formatChainage(a.maxCh, a.prefix) + ")";
    el.simRouteSelect.appendChild(opt);
  }

  function emitSim(simSpeed) {
    var align = getAlignment(state.simAlignmentId);
    var pt = Geo.pointAtChainageOffset(align, state.simCh, state.simOffset);
    var ptAhead = Geo.pointAtChainageOffset(align, Math.min(align.maxCh, state.simCh + 15), state.simOffset);
    var brg = Geo.bearingBetween(pt.lat, pt.lon, ptAhead.lat, ptAhead.lon).bearingDeg;
    el.simLabel.textContent = Geo.formatChainage(state.simCh, align.prefix) + " • " + state.simOffset + " m";
    handlePositionUpdate(pt.lat, pt.lon, 4, simSpeed > 0 ? brg : -1, simSpeed || 0);
  }

  function stopSimDrive() {
    if (state.simTimer) {
      clearInterval(state.simTimer);
      state.simTimer = null;
      el.simDriveBtn.textContent = "Drive";
    }
  }

  function enterSim() {
    state.simActive = true;
    state.followGps = true;
    state.hasInitialLock = false;
    state.manualBridgeLockId = null;
    el.followBtn.classList.add("active");
    el.setupSheet.classList.add("hidden");
    el.simBanner.classList.remove("hidden");
    el.simDrawer.classList.remove("hidden");
    document.body.classList.add("sim-open");
    emitSim(0);
  }

  function exitSim() {
    state.simActive = false;
    stopSimDrive();
    el.simBanner.classList.add("hidden");
    el.simDrawer.classList.add("hidden");
    document.body.classList.remove("sim-open");
    if (window.AndroidBridge) window.AndroidBridge.requestGpsPermission();
  }

  el.toggleSimBtn.addEventListener("click", function () {
    if (state.simActive) exitSim();
    else enterSim();
  });
  el.exitSimBtn.addEventListener("click", exitSim);
  el.simCloseBtn.addEventListener("click", exitSim);

  el.simRouteSelect.addEventListener("change", function () {
    stopSimDrive();
    state.simAlignmentId = el.simRouteSelect.value;
    state.manualBridgeLockId = state.simAlignmentId;
    var align = getAlignment(state.simAlignmentId);
    el.simChSlider.min = String(Math.floor(align.minCh));
    el.simChSlider.max = String(Math.ceil(align.maxCh));
    state.simCh = Math.round((align.minCh + align.maxCh) / 2);
    el.simChSlider.value = String(state.simCh);
    emitSim(0);
  });
  el.simChSlider.addEventListener("input", function () {
    state.simCh = Number(el.simChSlider.value);
    emitSim(0);
  });
  el.simOffSlider.addEventListener("input", function () {
    state.simOffset = Number(el.simOffSlider.value);
    emitSim(0);
  });
  el.simOffRoadBtn.addEventListener("click", function () {
    stopSimDrive();
    state.simOffset = state.simOffset > 50 ? 0 : 75;
    el.simOffSlider.value = String(state.simOffset);
    emitSim(0);
  });
  el.simDriveBtn.addEventListener("click", function () {
    if (state.simTimer) {
      stopSimDrive();
      return;
    }
    el.simDriveBtn.textContent = "Pause";
    var align = getAlignment(state.simAlignmentId);
    state.simTimer = setInterval(function () {
      state.simCh += align.kind === "spine" ? 25 : 10;
      if (state.simCh > align.maxCh) state.simCh = align.minCh;
      el.simChSlider.value = String(state.simCh);
      emitSim(14);
    }, 350);
  });

  // --- iPhone / Web Offline PWA Setup (Skipped inside Android APK) ---
  if (!window.AndroidBridge) {
    // 1. One-time dismissible iOS Safari "Add to Home Screen" tip
    var isIos = /iPhone|iPad|iPod/i.test(navigator.userAgent || "");
    var isStandalone = Boolean(window.navigator.standalone) || (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches);
    var hintDismissed = false;
    try { hintDismissed = localStorage.getItem("kee_ios_hint_dismissed") === "1"; } catch (_) {}
    if (isIos && !isStandalone && !hintDismissed && el.iosInstallHint) {
      el.iosInstallHint.classList.remove("hidden");
    }
    if (el.dismissIosHintBtn) {
      el.dismissIosHintBtn.addEventListener("click", function () {
        el.iosInstallHint.classList.add("hidden");
        try { localStorage.setItem("kee_ios_hint_dismissed", "1"); } catch (_) {}
      });
    }

    // 2. Service Worker registration & 672-tile offline pre-caching
    if ("serviceWorker" in navigator) {
      if (el.pwaOfflineBlock) el.pwaOfflineBlock.classList.remove("hidden");
      var swHideTimer = null;

      function updateOfflineProgress(cached, total, ready) {
        var pct = total > 0 ? Math.min(100, Math.round((cached / total) * 100)) : 0;
        if (el.pwaOfflineStatus) {
          el.pwaOfflineStatus.textContent = ready
            ? "Offline Ready (" + cached + "/" + total + ")"
            : cached + " / " + total + " tiles (" + pct + "%)";
        }
        if (el.syncOfflineBtn) {
          el.syncOfflineBtn.textContent = ready ? "Offline Map Ready ✓ (Re-Check)" : "Download Missing Tiles (" + (total - cached) + ")";
        }
        if (!el.offlineCacheBar) return;
        el.offlineCacheFill.style.width = pct + "%";
        el.offlineCachePct.textContent = pct + "%";
        if (ready) {
          el.offlineCacheBar.classList.add("ready");
          el.offlineCacheText.textContent = "Offline map ready (" + cached + " tiles saved)";
          if (swHideTimer) clearTimeout(swHideTimer);
          swHideTimer = setTimeout(function () {
            el.offlineCacheBar.classList.add("hidden");
          }, 3000);
        } else {
          el.offlineCacheBar.classList.remove("hidden", "ready");
          el.offlineCacheText.textContent = "Saving offline map (" + cached + "/" + total + ")…";
        }
      }

      navigator.serviceWorker.addEventListener("message", function (ev) {
        var d = ev.data || {};
        if (d.type === "TILE_CACHE_PROGRESS") {
          updateOfflineProgress(d.cached, d.total, false);
        } else if (d.type === "TILE_CACHE_STATUS") {
          if (d.ready) {
            updateOfflineProgress(d.cached, d.total, true);
          } else if (navigator.onLine) {
            sendSwMessage({ type: "CACHE_ALL_TILES" });
          } else {
            updateOfflineProgress(d.cached, d.total, false);
          }
        }
      });

      function sendSwMessage(msg) {
        if (navigator.serviceWorker.controller) {
          navigator.serviceWorker.controller.postMessage(msg);
        } else {
          navigator.serviceWorker.ready.then(function (reg) {
            if (reg.active) reg.active.postMessage(msg);
          });
        }
      }

      navigator.serviceWorker
        .register("./sw.js")
        .then(function () {
          return navigator.serviceWorker.ready;
        })
        .then(function () {
          sendSwMessage({ type: "CHECK_TILE_CACHE" });
        })
        .catch(function () {
          if (el.pwaOfflineStatus) el.pwaOfflineStatus.textContent = "Requires HTTPS";
        });

      if (el.syncOfflineBtn) {
        el.syncOfflineBtn.addEventListener("click", function () {
          if (el.offlineCacheBar) el.offlineCacheBar.classList.remove("hidden");
          sendSwMessage({ type: "CACHE_ALL_TILES" });
        });
      }
    }
  }
})();
