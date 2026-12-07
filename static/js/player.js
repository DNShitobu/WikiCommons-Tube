/* HTML5 video + WebVTT subtitle controller (transcode fallback chain, quality selector). */
(function () {
  "use strict";
  var video, qualitySel, trackSel, warning, player;
  var sources = [], current = -1, tried = {}, detail = null, trackEls = [];

  function $(id) { return document.getElementById(id); }

  function init() {
    video = $("video"); qualitySel = $("quality"); trackSel = $("track-select");
    warning = $("pd-warning"); player = $("player");
    qualitySel.addEventListener("change", function () {
      var idx = parseInt(qualitySel.value, 10);
      tried = {};
      play(idx, true);
    });
    trackSel.addEventListener("change", applyTrack);
    video.addEventListener("error", onError);
    // Browsers may auto-enable tracks after they are added or loaded; enforce the user's choice.
    video.addEventListener("loadedmetadata", applyTrack);
    if (video.textTracks && video.textTracks.addEventListener) {
      video.textTracks.addEventListener("addtrack", applyTrack);
    }
  }

  function canPlay(src) {
    if (src.legacy) { return !!video.canPlayType(src.type.split(";")[0]); }
    var t = src.type || "";
    return t === "" || video.canPlayType(t) !== "";
  }

  function load(d, labels) {
    if (!video) init();
    detail = d; tried = {}; labels = labels || {};
    warning.hidden = true; warning.textContent = "";
    video.pause(); video.removeAttribute("src");
    clearTracks();
    video.poster = d.thumb_large || d.thumb || "";
    sources = (d.sources || []).filter(canPlay);

    qualitySel.textContent = "";
    sources.forEach(function (s, i) {
      var o = document.createElement("option");
      o.value = i; o.textContent = s.label;
      qualitySel.appendChild(o);
    });
    qualitySel.disabled = sources.length === 0;

    if (!sources.length) {
      warning.hidden = false;
      warning.textContent = labels.noPlayable || "No browser-playable stream is available. Use the download link.";
      current = -1;
    } else {
      play(0, false);
    }
    buildTracks(d.captions || [], labels);
  }

  function play(idx, keepTime) {
    var t = keepTime ? video.currentTime : 0;
    var wasPlaying = keepTime && !video.paused;
    current = idx; tried[idx] = true;
    qualitySel.value = String(idx);
    video.src = sources[idx].url;
    if (keepTime) {
      video.addEventListener("loadedmetadata", function once() {
        video.removeEventListener("loadedmetadata", once);
        try { video.currentTime = t; } catch (e) { /* ignore */ }
        if (wasPlaying) { video.play().catch(function () {}); }
      });
    }
  }

  // Strict fallback: on failure move to the next source in the chain order.
  function onError() {
    if (!sources.length || !video.getAttribute("src")) { return; }
    for (var i = 0; i < sources.length; i++) {
      if (!tried[i]) { play(i, false); return; }
    }
    warning.hidden = false;
    warning.textContent = (detail && detail.__noStream) || "This video could not be played in your browser. Use the download link.";
  }

  function clearTracks() {
    trackEls.forEach(function (t) { t.remove(); });
    trackEls = [];
    trackSel.textContent = "";
  }

  function langName(code) {
    try { return new Intl.DisplayNames([document.documentElement.lang || "en"], { type: "language" }).of(code) || code; }
    catch (e) { return code; }
  }

  function buildTracks(caps, labels) {
    var off = document.createElement("option");
    off.value = ""; off.textContent = labels.off || "Off";
    trackSel.appendChild(off);
    caps.forEach(function (c) {
      var el = document.createElement("track");
      el.kind = "subtitles"; el.src = c.vtt; el.srclang = c.lang; el.label = langName(c.lang);
      video.appendChild(el);
      trackEls.push(el);
      var o = document.createElement("option");
      o.value = c.lang; o.textContent = langName(c.lang) + " (" + c.lang + ")";
      trackSel.appendChild(o);
    });
    trackSel.disabled = caps.length === 0;
    // Disable every track first (avoids fetching), then enable one matching the UI language.
    applyTrack();
    var ui = document.documentElement.lang;
    var match = caps.filter(function (c) { return c.lang === ui; })[0];
    if (match) { trackSel.value = match.lang; applyTrack(); }
  }

  function applyTrack() {
    var want = trackSel.value;
    Array.prototype.forEach.call(video.textTracks, function (tt) {
      var mode = (want && tt.language === want) ? "showing" : "disabled";
      if (tt.mode !== mode) { tt.mode = mode; }
    });
  }

  function toggleFullscreen() {
    if (document.fullscreenElement) { document.exitFullscreen(); }
    else if (player.requestFullscreen) { player.requestFullscreen(); }
  }

  function stop() {
    if (!video) { return; }
    video.pause(); video.removeAttribute("src"); video.load();
    clearTracks(); sources = []; current = -1;
    if (document.fullscreenElement) { document.exitFullscreen(); }
  }

  // Space / F shortcuts while the dialog is open.
  function onKey(e) {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) { return false; }
    var tag = (e.target.tagName || "").toLowerCase();
    var typing = tag === "input" || tag === "textarea" || tag === "select" || e.target.isContentEditable;
    if (typing || tag === "button" || tag === "a") { return false; }
    if (e.key === " " || e.code === "Space") {
      if (e.target === video) { return false; }   // native control already handles it
      e.preventDefault();
      if (video.paused) { video.play().catch(function () {}); } else { video.pause(); }
      return true;
    }
    if (e.key === "f" || e.key === "F") { e.preventDefault(); toggleFullscreen(); return true; }
    return false;
  }

  window.CVEPlayer = { load: load, stop: stop, onKey: onKey };
})();
