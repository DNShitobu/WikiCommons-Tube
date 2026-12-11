/* Commons Hub: search, filters, category drill-down, modal. No dependencies. */
(function () {
  "use strict";

  var BOOT = JSON.parse(document.getElementById("cve-config").textContent);
  var $ = function (id) { return document.getElementById(id); };
  var FILTER_ARRAYS = ["duration", "res", "license"];

  var state = blank();
  var dict = {}, fallback = {};
  var reqToken = 0, abortCtl = null, autoLoads = 0;

  function blank() {
    return { q: "", category: "", trail: [], deep: false, duration: [], res: [], license: [],
             captions: "", caption_lang: "", lang_qid: "", sort: "relevance" };
  }

  /* ---------------------------------------------------------------- DOM */
  function h(tag, attrs) {
    var el = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === "text") { el.textContent = attrs[k]; }
      else if (k === "class") { el.className = attrs[k]; }
      else if (attrs[k] !== null && attrs[k] !== undefined && attrs[k] !== false) { el.setAttribute(k, attrs[k]); }
    });
    for (var i = 2; i < arguments.length; i++) {
      var c = arguments[i];
      if (c) { el.appendChild(typeof c === "string" ? document.createTextNode(c) : c); }
    }
    return el;
  }
  function clear(el) { while (el.firstChild) { el.removeChild(el.firstChild); } }
  function announce(msg) { var l = $("live"); l.textContent = ""; setTimeout(function () { l.textContent = msg; }, 50); }

  /* --------------------------------------------------------------- i18n */
  function t(key, vars) {
    var s = dict[key] !== undefined ? dict[key] : (fallback[key] !== undefined ? fallback[key] : key);
    if (vars) { Object.keys(vars).forEach(function (k) { s = s.replace("{" + k + "}", vars[k]); }); }
    return s;
  }
  function loadDict(lang) {
    return fetch("/static/i18n/" + lang + ".json").then(function (r) { return r.json(); });
  }
  function applyI18n(root) {
    (root || document).querySelectorAll("[data-i18n]").forEach(function (el) { el.textContent = t(el.getAttribute("data-i18n")); });
    (root || document).querySelectorAll("[data-i18n-placeholder]").forEach(function (el) { el.placeholder = t(el.getAttribute("data-i18n-placeholder")); });
    (root || document).querySelectorAll("[data-i18n-aria]").forEach(function (el) { el.setAttribute("aria-label", t(el.getAttribute("data-i18n-aria"))); });
  }
  function setUiLang(lang, persist) {
    var meta = BOOT.uiLanguages.filter(function (l) { return l.code === lang; })[0] || BOOT.uiLanguages[0];
    return Promise.all([lang === "en" ? Promise.resolve({}) : loadDict(meta.code), fallback.__loaded ? 0 : loadDict("en")])
      .then(function (r) {
        dict = r[0];
        if (r[1]) { fallback = r[1]; fallback.__loaded = true; }
        BOOT.uiLang = meta.code;
        document.documentElement.lang = meta.code;
        document.documentElement.dir = meta.dir;
        applyI18n();
        if (persist) { try { localStorage.setItem("cve-ui", meta.code); } catch (e) { /* ignore */ } }
      });
  }

  /* ----------------------------------------------------------- formatting */
  function fmtDur(s) {
    s = Math.round(s || 0);
    var hh = Math.floor(s / 3600), mm = Math.floor((s % 3600) / 60), ss = s % 60;
    var p = function (n) { return n < 10 ? "0" + n : "" + n; };
    return hh ? hh + ":" + p(mm) + ":" + p(ss) : p(mm) + ":" + p(ss);
  }
  function fmtSize(b) {
    if (!b) { return ""; }
    var u = ["B", "KB", "MB", "GB"], i = 0;
    while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
    return b.toFixed(i ? 1 : 0) + " " + u[i];
  }
  function fmtDate(iso) {
    if (!iso) { return ""; }
    try { return new Date(iso).toLocaleDateString(BOOT.uiLang, { year: "numeric", month: "short", day: "numeric" }); }
    catch (e) { return iso.slice(0, 10); }
  }
  function stripExt(n) { return n.replace(/\.[^.]+$/, ""); }

  /* ----------------------------------------------------------------- URL */
  function parseUrl() {
    var u = new URLSearchParams(location.search), s = blank();
    s.q = u.get("q") || "";
    s.category = u.get("category") || "";
    s.trail = (u.get("trail") || "").split("|").filter(Boolean);
    s.deep = u.get("deep") === "1";
    FILTER_ARRAYS.forEach(function (k) { s[k] = (u.get(k) || "").split(",").filter(Boolean); });
    s.captions = u.get("captions") || "";
    s.caption_lang = u.get("caption_lang") || "";
    s.lang_qid = u.get("lang_qid") || "";
    s.sort = u.get("sort") || "relevance";
    return { state: s, video: u.get("v") || "" };
  }
  function apiParams(offset) {
    var u = new URLSearchParams();
    if (state.q) { u.set("q", state.q); }
    if (state.category) { u.set("category", state.category); if (state.deep) { u.set("deep", "1"); } }
    FILTER_ARRAYS.forEach(function (k) { if (state[k].length) { u.set(k, state[k].join(",")); } });
    if (state.captions) { u.set("captions", state.captions); }
    if (state.caption_lang) { u.set("caption_lang", state.caption_lang); }
    if (state.lang_qid) { u.set("lang_qid", state.lang_qid); }
    if (state.sort !== "relevance") { u.set("sort", state.sort); }
    u.set("ui_lang", BOOT.uiLang);
    if (offset) { u.set("offset", offset); }
    return u;
  }
  function pageUrl(video) {
    var path = location.pathname, u = apiParams(0);
    u.delete("ui_lang");
    if (state.trail.length) { u.set("trail", state.trail.join("|")); }
    if (video) { u.set("v", video); }
    var qs = u.toString();
    return path + (qs ? "?" + qs : "");
  }
  function go(path, s, push) {
    state = Object.assign(blank(), s || {});
    var u = apiParams(0); u.delete("ui_lang");
    if (state.trail.length) { u.set("trail", state.trail.join("|")); }
    var qs = u.toString();
    var url = path + (qs ? "?" + qs : "");
    if (push !== false) { history.pushState(null, "", url); } else { history.replaceState(null, "", url); }
    route();
  }

  /* --------------------------------------------------------------- titles */
  /* Name the current view in the tab title and in the results page heading (WCAG 2.4.2, 1.3.1). */
  function viewTitle() {
    var path = location.pathname;
    if (path === "/about") { return t("about"); }
    if (path === "/reuse") { return t("nav_reuse"); }
    if (path === "/documents") { return new URLSearchParams(location.search).get("q") || t("nav_documents"); }
    if (path === "/audio") { return new URLSearchParams(location.search).get("q") || t("nav_audio"); }
    if (path === "/pronunciation") { return new URLSearchParams(location.search).get("q") || t("nav_pronunciation"); }
    if (path === "/images") { return new URLSearchParams(location.search).get("q") || t("nav_images"); }
    if (path === "/category") { return state.category || t("nav_categories"); }
    if (path === "/search") { return state.q || t("results"); }
    return "";
  }
  function setTitle(part) { document.title = part ? part + " · " + t("app_name") : t("app_name"); }

  /* --------------------------------------------------------------- views */
  var VIEWS = ["view-home", "view-results", "view-documents", "view-audio", "view-images", "view-pronunciation", "view-about", "view-reuse"];
  function show(id) { VIEWS.forEach(function (v) { $(v).hidden = v !== id; }); }

  function route() {
    var parsed = parseUrl();
    state = parsed.state;
    var path = location.pathname;
    syncForm();
    setTitle(viewTitle());
    syncSearchBox(path);
    syncTypeTabs();
    if (path === "/documents") { show("view-documents"); CVEDocs.route(); }
    else if (path === "/audio") { show("view-audio"); CVEAudio.route(); }
    else if (path === "/images") { show("view-images"); CVEImages.route(); }
    else if (path === "/pronunciation") { show("view-pronunciation"); CVEWords.route(); }
    else if (path === "/about") { show("view-about"); }
    else if (path === "/reuse") { show("view-reuse"); $("q").value = ""; renderReuse(); }
    else if (path === "/search" || path === "/category") {
      show("view-results");
      $("view-title").textContent = viewTitle();
      $("q").value = state.q;
      renderCategoryPanel();
      loadResults(true);
    } else {
      show("view-home");
      $("q").value = "";
      renderHome();
    }
    if (parsed.video) { openVideo(parsed.video, true); }
    else if ($("player-dialog").open) { closeDialog(true); }
    CVEDocs.syncReader();
    CVEAudio.syncReader();
    CVEImages.syncReader();
  }

  /* The header search box searches whichever kind of file is on screen. */
  var SEARCH_TEXT = { "/documents": "doc_search", "/audio": "au_search", "/images": "img_search", "/pronunciation": "pr_search" };
  function syncSearchBox(path) {
    var q = $("q"), label = document.querySelector('label[for="q"]'), kind = SEARCH_TEXT[path] || "search";
    q.setAttribute("data-i18n-placeholder", kind + "_placeholder"); q.placeholder = t(kind + "_placeholder");
    label.setAttribute("data-i18n", kind + "_label"); label.textContent = t(kind + "_label");
  }
  function mediaModule(path) { return path === "/documents" ? CVEDocs : path === "/audio" ? CVEAudio : path === "/images" ? CVEImages : path === "/pronunciation" ? CVEWords : null; }

  /* --------------------------------------------------------- type switcher */
  /* A search term can match several kinds of file, each with its own page: show how many of each. */
  var TYPES = [["videos", "/search", "nav_videos"], ["images", "/images", "nav_images"],
               ["audio", "/audio", "nav_audio"], ["documents", "/documents", "nav_documents"]];
  var typeCounts = {};
  function syncTypeTabs() {
    var path = location.pathname, u = new URLSearchParams(location.search), q = (u.get("q") || "").trim();
    var on = !!q && !u.get("category") && TYPES.some(function (x) { return x[1] === path; });
    $("type-tabs").hidden = !on;
    if (!on) { return; }
    drawTypeTabs(q);
    if (typeCounts[q]) { return; }
    fetch("/api/counts?" + new URLSearchParams({ q: q }).toString()).then(okJson).then(function (d) {
      typeCounts[q] = d.counts;
      if ((new URLSearchParams(location.search).get("q") || "").trim() === q && !$("type-tabs").hidden) { drawTypeTabs(q); }
    }).catch(function () { /* the links still work without numbers */ });
  }
  function drawTypeTabs(q) {
    var list = $("type-list"), counts = typeCounts[q] || {};
    var focused = list.contains(document.activeElement) ? document.activeElement.getAttribute("href") : "";
    clear(list);
    TYPES.forEach(function (x) {
      var n = counts[x[0]], current = location.pathname === x[1];
      var a = h("a", { href: x[1] + "?" + new URLSearchParams({ q: q }).toString(), "data-nav": "1",
                       "aria-current": current ? "page" : null }, t(x[2]));
      if (typeof n === "number") { a.appendChild(h("span", { class: "types__n", text: n.toLocaleString(BOOT.uiLang) })); }
      list.appendChild(h("li", {}, a));
      if (focused === a.getAttribute("href")) { a.focus({ preventScroll: true }); }
    });
  }

  /* ---------------------------------------------------------------- home */
  var homeRendered = false;
  function renderHome() {
    if (homeRendered) { return; }
    homeRendered = true;
    var hubs = $("hubs"); clear(hubs);
    hubs.appendChild(h("li", {}, h("a", { href: "/images", "data-nav": "1", text: t("img_title") })));
    hubs.appendChild(h("li", {}, h("a", { href: "/documents", "data-nav": "1", text: t("doc_title") })));
    hubs.appendChild(h("li", {}, h("a", { href: "/pronunciation", "data-nav": "1", text: t("nav_pronunciation") })));
    hubs.appendChild(h("li", {}, h("a", { href: "/audio", "data-nav": "1", text: t("au_title") })));
    BOOT.hubs.forEach(function (hub) {
      var li = h("li", {}, h("a", { href: "/category?category=" + encodeURIComponent(hub.category), "data-nav": "1", text: t("hub_" + hub.id) }));
      hubs.appendChild(li);
    });
    var wrap = $("shelves"); clear(wrap);
    BOOT.shelves.forEach(function (id) {
      var rail = h("ul", { class: "rail" });
      for (var i = 0; i < 5; i++) { rail.appendChild(skeleton()); }
      var more = h("a", { class: "cdx-link", href: "#", "data-nav": "1", text: t("see_all"), hidden: "" });
      var shuffle = id === "explore"
        ? h("button", { type: "button", class: "cdx-button cdx-button--size-medium", text: t("shuffle") }) : null;
      var sec = h("section", { class: "shelf", "aria-labelledby": "shelf-" + id },
        h("div", { class: "shelf__head" }, h("h2", { id: "shelf-" + id, text: t("shelf_" + id) }), shuffle, more), rail);
      wrap.appendChild(sec);
      function loadShelf() {
        clear(rail);
        for (var k = 0; k < 5; k++) { rail.appendChild(skeleton()); }
        fetch("/api/shelves/" + id + "?ui_lang=" + BOOT.uiLang + (shuffle ? "&_=" + Date.now() : "")).then(okJson).then(function (d) {
          clear(rail);
          if (!d.items.length) { sec.hidden = true; return; }
          d.items.forEach(function (it) { rail.appendChild(h("li", {}, card(it))); });
          var s = new URLSearchParams({ q: d.query });
          if (id === "recent") { s.set("sort", "newest"); }
          if (id === "explore") { s.set("sort", "random"); }
          more.href = "/search?" + s.toString(); more.hidden = false;
        }).catch(function () { clear(rail); rail.appendChild(h("li", { class: "muted", text: t("shelf_error") })); });
      }
      if (shuffle) { shuffle.addEventListener("click", loadShelf); }
      loadShelf();
    });
  }

  function skeleton() {
    return h("li", { class: "card skeleton", "aria-hidden": "true" }, h("div", { class: "card__thumb" }));
  }
  function okJson(r) {
    if (!r.ok) { throw new Error("HTTP " + r.status); }
    return r.json();
  }

  /* ---------------------------------------------------------------- cards */
  function card(it) {
    var img = h("img", { loading: "lazy", decoding: "async", alt: "", width: 330, height: 186,
                         src: it.thumb, srcset: it.thumb_srcset || null,
                         sizes: "(min-width: 900px) 280px, 80vw" });
    var play = h("span", { class: "card__play", "aria-hidden": "true" });
    var svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    var path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", "M8 5v14l11-7z"); svg.appendChild(path); play.appendChild(svg);

    var thumb = h("span", { class: "card__thumb" }, img, play,
      h("span", { class: "badge badge--dur", text: fmtDur(it.duration) }));

    var meta1 = it.author || "";
    var meta2 = [it.res_label, it.license.key !== "other" ? it.license.name : "", fmtDate(it.uploaded)].filter(Boolean).join(" · ");
    var initial = (meta1.replace(/^[^\p{L}\p{N}]+/u, "")[0] || "C").toUpperCase();
    var chips = h("span", { class: "chips" });
    it.languages.slice(0, 1).forEach(function (l) { chips.appendChild(h("span", { class: "chip chip--lang", text: l.label })); });
    it.depicts.slice(0, 2).forEach(function (d) { chips.appendChild(h("span", { class: "chip chip--depicts", text: d.label })); });
    if (it.usage) { chips.appendChild(h("span", { class: "chip", text: t("used_n", { n: it.usage }) })); }

    /* The label replaces the button's content for screen readers, so it carries all of it. */
    var label = [stripExt(it.name), fmtDur(it.duration), meta1, meta2].filter(Boolean).join(", ");
    var btn = h("button", { type: "button", class: "card__btn", "aria-label": label },
      thumb, h("span", { class: "card__info" },
        h("span", { class: "card__avatar", "aria-hidden": "true", text: initial }),
        h("span", { class: "card__text" },
          h("span", { class: "card__title", dir: "auto", text: stripExt(it.name) }),
          h("span", { class: "card__meta", text: meta1 }),
          h("span", { class: "card__meta", text: meta2 }))));
    btn.addEventListener("click", function () { history.pushState(null, "", pageUrl(it.name)); openVideo(it.name, false); });
    var li = h("div", { class: "card" }, btn, chips.children.length ? chips : null);
    return li;
  }

  /* -------------------------------------------------------------- results */
  function loadResults(reset) {
    if (reset) { state.__offset = 0; $("grid").textContent = ""; autoLoads = 0; $("empty").hidden = true; }
    resultsDone = false; $("cat-hint").hidden = true; $("results-bar").hidden = false;
    $("error").hidden = true; $("load-more").hidden = true;
    var grid = $("grid"), tok = ++reqToken;
    if (abortCtl) { abortCtl.abort(); }
    abortCtl = ("AbortController" in window) ? new AbortController() : null;

    var skels = [];
    for (var i = 0; i < 6; i++) { var s = skeleton(); skels.push(s); grid.appendChild(s); }
    $("sort-note").hidden = !(state.sort === "duration" || state.sort === "usage");
    $("results-title").textContent = t("results");
    $("unfiltered-row").hidden = true;

    fetch("/api/videos?" + apiParams(state.__offset || 0).toString(), abortCtl ? { signal: abortCtl.signal } : {})
      .then(okJson).then(function (d) {
        if (tok !== reqToken) { return; }
        skels.forEach(function (n) { n.remove(); });
        d.items.forEach(function (it) { var li = h("li", {}, card(it)); grid.appendChild(li); });
        state.__offset = d.next_offset;
        var n = grid.children.length;
        $("empty").hidden = n > 0 || d.next_offset !== null;
        $("load-more").hidden = d.next_offset === null;
        if (d.total_hits !== null && d.total_hits !== undefined && !hasPostFilters()) {
          $("results-title").textContent = t("results_n", { n: d.total_hits.toLocaleString(BOOT.uiLang) });
        }
        announce(n ? t("announce_n", { n: n }) : t("empty_title"));
        resultsDone = d.next_offset === null || n > 0; syncEmpty();
        if (!n && (d.next_offset === null || autoLoads >= 4)) { offerUnfiltered(); }
        // A page filtered to nothing: keep going a few times so users never see a dead end.
        if (!d.items.length && d.next_offset !== null && autoLoads < 4) { autoLoads++; loadResults(false); }
      }).catch(function (err) {
        if (err && err.name === "AbortError") { return; }
        if (tok !== reqToken) { return; }
        skels.forEach(function (n) { n.remove(); });
        $("error").hidden = false;
        announce(t("error_text"));
      });
  }
  function hasPostFilters() {
    return state.duration.length || state.res.length || state.license.length || state.captions;
  }
  /* When filters are on, an empty result offers the same search without them. */
  function offerUnfiltered() {
    $("unfiltered-row").hidden = !(hasPostFilters() || state.caption_lang || state.lang_qid);
    var u = new URLSearchParams();
    if (state.q) { u.set("q", state.q); }
    if (state.category) { u.set("category", state.category); }
    if (state.trail.length) { u.set("trail", state.trail.join("|")); }
    if (state.deep) { u.set("deep", "1"); }
    var qs = u.toString();
    $("unfiltered").href = location.pathname + (qs ? "?" + qs : "");
  }

  /* ------------------------------------------------------ category panel */
  function renderCategoryPanel() {
    var panel = $("category-panel"), crumbs = $("breadcrumbs");
    if (!state.category) { panel.hidden = true; crumbs.hidden = true; return; }
    panel.hidden = false; crumbs.hidden = false;
    $("category-title").textContent = t("loading");
    $("category-link").href = BOOT.commonsBase + "/wiki/Category:" + encodeURIComponent(state.category.replace(/ /g, "_"));
    $("deep").checked = state.deep;
    $("deep-depth").textContent = "(" + t("deep_depth", { n: BOOT.maxDepth }) + ")";

    clear(crumbs);
    var subs = $("subcats"), pars = $("parents");
    clear(subs); clear(pars);
    catData = null; panel.classList.remove("is-missing");
    $("parents-row").hidden = true; $("subcat-find").hidden = true; $("subcat-find").value = "";
    $("subcat-toggle").hidden = true; $("category-stats").textContent = "";
    subsExpanded = false; syncEmpty();
    subs.appendChild(h("li", { class: "muted", text: t("loading") }));
    var wanted = state.category;
    var query = new URLSearchParams({ title: wanted, trail: state.trail.join("|") });
    fetch("/api/category?" + query.toString()).then(okJson).then(function (d) {
      if (wanted !== state.category) { return; }
      catData = d;
      $("category-link").hidden = !d.exists;
      if (!d.exists) {
        panel.classList.add("is-missing");
        $("category-title").textContent = t("cat_missing");
        clear(subs); syncEmpty();
        return;
      }
      $("category-title").textContent = wanted;
      state.trail = d.trail;
      renderCrumbs();
      d.parents.forEach(function (c) { pars.appendChild(h("li", {}, catLink(c, true))); });
      $("parents-row").hidden = !d.parents.length;
      $("category-stats").textContent = d.subcategories.length ? t("cat_subs", { n: d.subcategories.length.toLocaleString(BOOT.uiLang) }) : "";
      $("subcat-find").hidden = d.subcategories.length <= SUBS_SHOWN;
      renderSubcats();
    }).catch(function () { $("category-title").textContent = t("shelf_error"); clear(subs); });
  }
  function renderCrumbs() {
    var crumbs = $("breadcrumbs"), trail = state.trail, ol = h("ol");
    ol.appendChild(h("li", {}, h("a", { href: "/", "data-nav": "1", text: t("home") })));
    trail.forEach(function (c, i) {
      ol.appendChild(h("li", {}, h("a", { href: "/category?category=" + encodeURIComponent(c) + "&trail=" + encodeURIComponent(trail.slice(0, i).join("|")),
                                          "data-nav": "1", text: c })));
    });
    ol.appendChild(h("li", { "aria-current": "page", text: state.category }));
    clear(crumbs); crumbs.appendChild(ol);
  }

  var SUBS_SHOWN = 12, subsExpanded = false, catData = null, resultsDone = false;
  function renderSubcats() {
    if (!catData) { return; }
    var list = $("subcats"), find = $("subcat-find").value.trim().toLowerCase(), all = catData.subcategories;
    var match = find ? all.filter(function (c) { return c.name.toLowerCase().indexOf(find) >= 0; }) : all;
    var shown = (find || subsExpanded) ? match : match.slice(0, SUBS_SHOWN);
    clear(list);
    if (!match.length) { list.appendChild(h("li", { class: "muted", text: t("no_subcats") })); }
    shown.forEach(function (c) { list.appendChild(h("li", {}, catTile(c))); });
    var more = $("subcat-toggle");
    more.hidden = !!find || all.length <= SUBS_SHOWN;
    more.textContent = subsExpanded ? t("show_less") : t("show_all", { n: all.length });
    syncEmpty();
  }
  function catTile(c) {
    var label = c.name.replace(/^Videos (in|of|about|from) (the )?/i, "").replace(/ videos?$/i, "") || c.name;
    label = label.charAt(0).toUpperCase() + label.slice(1);
    var hue = 0;
    for (var i = 0; i < c.name.length; i++) { hue = (hue * 31 + c.name.charCodeAt(i)) % 8; }
    var count = c.files ? t("cat_files", { n: c.files.toLocaleString(BOOT.uiLang) })
      : t("cat_subs", { n: c.subcats.toLocaleString(BOOT.uiLang) });
    var a = catLink(c.name);
    a.className = "tile tile--" + hue;
    a.textContent = ""; a.title = c.name;
    a.appendChild(h("span", { class: "tile__art", "aria-hidden": "true", text: label.charAt(0) }));
    a.appendChild(h("span", { class: "tile__name", dir: "auto", text: label }));
    a.appendChild(h("span", { class: "tile__count", text: count }));
    return a;
  }
  /* A category made only of subcategories is not a failed search: show a hint, not "0 results". */
  function syncEmpty() {
    var none = resultsDone && !$("grid").children.length;
    var onlySubs = !!state.category && none && !state.deep && !state.q && !hasPostFilters() &&
      !!catData && catData.subcategories.length > 0;
    $("cat-hint").hidden = !onlySubs;
    $("results-bar").hidden = onlySubs || (!!state.category && !!catData && catData.exists === false);
    if (!!state.category && !!catData && catData.exists === false) { $("empty").hidden = true; }
    if (onlySubs) { $("empty").hidden = true; }
    /* Videos come first: shrink the tiles to one scrolling row unless the user expanded or is searching. */
    $("subcats").classList.toggle("tiles--row", !!$("grid").querySelector(".card:not(.skeleton)") &&
      !subsExpanded && !$("subcat-find").value.trim());
  }
  function catLink(c, up) {
    var trail = up ? state.trail : state.trail.concat([state.category]);
    var u = new URLSearchParams({ category: c });
    if (!up && trail.length) { u.set("trail", trail.join("|")); }
    return h("a", { href: "/category?" + u.toString(), "data-nav": "1", text: c });
  }

  /* -------------------------------------------------------------- filters */
  function buildSelects() {
    var ls = $("lang-qid"), cl = $("caption-lang");
    ls.appendChild(h("option", { value: "", text: t("any") }));
    cl.appendChild(h("option", { value: "", text: t("any") }));
    BOOT.languages.forEach(function (l) {
      ls.appendChild(h("option", { value: l.qid, text: l.label + " (" + l.code + ")" }));
      cl.appendChild(h("option", { value: l.code, text: l.label + " (" + l.code + ")" }));
    });
    var ui = $("ui-lang");
    BOOT.uiLanguages.forEach(function (l) { ui.appendChild(h("option", { value: l.code, text: l.name })); });
    ui.value = BOOT.uiLang;
  }
  function syncForm() {
    var f = $("filter-form");
    FILTER_ARRAYS.forEach(function (k) {
      f.querySelectorAll('input[name="' + k + '"]').forEach(function (i) { i.checked = state[k].indexOf(i.value) >= 0; });
    });
    f.querySelectorAll('input[name="captions"]').forEach(function (i) { i.checked = i.value === state.captions; });
    $("caption-lang").value = state.caption_lang;
    var known = BOOT.languages.some(function (l) { return l.qid === state.lang_qid; });
    $("lang-qid").value = known ? state.lang_qid : "";
    $("lang-qid-custom").value = known ? "" : state.lang_qid;
    $("sort").value = state.sort;
  }
  function readForm() {
    var f = $("filter-form");
    FILTER_ARRAYS.forEach(function (k) {
      state[k] = Array.prototype.map.call(f.querySelectorAll('input[name="' + k + '"]:checked'), function (i) { return i.value; });
    });
    var c = f.querySelector('input[name="captions"]:checked');
    state.captions = c ? c.value : "";
    state.caption_lang = $("caption-lang").value;
    var custom = $("lang-qid-custom").value.trim().toUpperCase();
    state.lang_qid = /^Q\d+$/.test(custom) ? custom : $("lang-qid").value;
    state.sort = $("sort").value;
  }
  var filterTimer;
  function onFilterChange() {
    readForm();
    clearTimeout(filterTimer);
    filterTimer = setTimeout(function () {
      if (location.pathname !== "/search" && location.pathname !== "/category") {
        go("/search", state, true);
      } else {
        history.replaceState(null, "", pageUrl());
        loadResults(true);
      }
    }, 200);
  }

  /* --------------------------------------------------------------- dialog */
  var currentDetail = null, snipMode = "wikitext";

  function loadRelated(d, name) {
    var list = $("pd-related"); clear(list);
    var generic = /files|uploaded|videos with|licen|^cc-|^pd|self-published|media|webm|ogv|mp4|featured|of the day|wikipedia|campaign|coordinates|competition|\bvideos$/i;
    var cats = (d.categories || []).filter(function (c) { return !generic.test(c); }).slice(0, 3);
    for (var i = 0; i < 6; i++) { list.appendChild(h("li", { class: "related__sk" })); }
    function fetchFor(queue) {
      var u = new URLSearchParams({ ui_lang: BOOT.uiLang });
      if (queue.length) { u.set("category", queue[0]); } else { u.set("sort", "random"); }
      return fetch("/api/videos?" + u.toString()).then(okJson).then(function (r) {
        var items = r.items.filter(function (it) { return it.name !== name; });
        if (!items.length && queue.length) { return fetchFor(queue.slice(1)); }
        return items;
      });
    }
    fetchFor(cats).then(function (items) {
      if (items.length >= 8) { return items; }
      return fetchFor([]).then(function (more) {
        var seen = {}; items.forEach(function (i) { seen[i.name] = 1; });
        return items.concat(more.filter(function (i) { return !seen[i.name]; }));
      });
    }).then(function (items) {
      if ($("player-dialog").dataset.name !== name) { return; }
      clear(list);
      items.slice(0, 14).forEach(function (it) {
        var b = h("button", { type: "button", class: "rel" },
          h("span", { class: "card__thumb" }, h("img", { loading: "lazy", alt: "", src: it.thumb }),
            h("span", { class: "badge badge--dur", text: fmtDur(it.duration) })),
          h("span", { class: "card__text" }, h("span", { class: "card__title", dir: "auto", text: stripExt(it.name) }),
            h("span", { class: "card__meta", text: it.author || "" }),
            h("span", { class: "card__meta", text: [it.res_label, fmtDate(it.uploaded)].filter(Boolean).join(" · ") })));
        b.addEventListener("click", function () { history.pushState(null, "", pageUrl(it.name)); openVideo(it.name, false); $("player-dialog").scrollTo(0, 0); });
        list.appendChild(h("li", {}, b));
      });
    }).catch(function () { clear(list); });
  }

  function openVideo(name, fromUrl) {
    var dlg = $("player-dialog");
    if (dlg.dataset.name === name && dlg.open) { return; }
    dlg.dataset.name = name; dlg.classList.remove("is-missing");
    $("pd-title").textContent = t("loading");
    if (!dlg.open) { dlg.showModal(); }
    clear($("pd-facts")); currentDetail = null; $("pd-rights").textContent = ""; $("pd-rights").className = "rights"; updateSaveButton();
    $("pd-desc").textContent = t("loading"); $("pd-warning").hidden = true;
    fetch("/api/video/" + encodeURIComponent(name) + "?ui_lang=" + BOOT.uiLang).then(okJson).then(function (d) {
      if (dlg.dataset.name !== name) { return; }
      currentDetail = d;
      $("pd-title").textContent = stripExt(d.name);
      setTitle(stripExt(d.name));
      fillDialog(d);
      loadRelated(d, name);
      CVEPlayer.load(d, { off: t("off"), noPlayable: t("no_playable") });
    }).catch(function () { if (dlg.dataset.name !== name) { return; } CVEPlayer.stop(); dlg.classList.add("is-missing"); $("pd-title").textContent = t("video_missing"); $("pd-desc").textContent = ""; clear($("pd-related")); });
  }

  function closeDialog(fromRoute) {
    var dlg = $("player-dialog");
    CVEPlayer.stop();
    dlg.dataset.name = "";
    if (dlg.open) { dlg.close(); }
    if (!fromRoute) { history.replaceState(null, "", pageUrl()); setTitle(viewTitle()); }
  }

  function fact(dl, k, v, href) {
    if (!v) { return; }
    dl.appendChild(h("dt", { text: t(k) }));
    dl.appendChild(h("dd", {}, href ? h("a", { href: href, target: "_blank", rel: "noopener", text: v }) : v));
  }

  function fillDialog(d) {
    var dl = $("pd-facts"); clear(dl);
    fact(dl, "k_duration", fmtDur(d.duration));
    fact(dl, "k_resolution", d.width ? d.width + "×" + d.height + " (" + d.res_label + ")" : "");
    fact(dl, "k_size", fmtSize(d.size));
    fact(dl, "k_license", d.license.name, /^https?:/.test(d.license.url) ? d.license.url : "");
    fact(dl, "k_author", d.author);
    fact(dl, "k_uploaded", fmtDate(d.uploaded));
    if (d.usage_sample && d.usage_sample.length) { fact(dl, "k_usage", t("used_n", { n: d.usage_sample.length + (d.usage_sample.length >= 12 ? "+" : "") })); }
    $("pd-desc").textContent = d.description;

    var dep = $("pd-depicts"); clear(dep);
    d.depicts.forEach(function (x) {
      dep.appendChild(h("li", {}, h("a", { class: "chip--depicts", "data-nav": "1", "data-close": "1",
        href: "/search?" + new URLSearchParams({ q: "haswbstatement:P180=" + x.qid }).toString(), text: x.label })));
    });
    if (!d.depicts.length) { dep.appendChild(h("li", { class: "muted", text: t("none") })); }

    var langs = $("pd-langs"); clear(langs);
    d.languages.forEach(function (x) {
      langs.appendChild(h("li", {}, h("a", { class: "chip--lang", "data-nav": "1", "data-close": "1",
        href: "/search?" + new URLSearchParams({ lang_qid: x.qid }).toString(), text: x.label + (x.code ? " (" + x.code + ")" : "") })));
    });
    if (!d.languages.length) { langs.appendChild(h("li", { class: "muted", text: t("none") })); }

    var caps = $("pd-caps"); clear(caps);
    d.captions.forEach(function (c) {
      caps.appendChild(h("li", {}, h("a", { href: c.edit_url, target: "_blank", rel: "noopener", text: c.lang })));
    });
    if (!d.captions.length) { caps.appendChild(h("li", { class: "muted", text: t("no_captions") })); }

    var sel = $("cap-add-lang"); clear(sel);
    var seen = {};
    [BOOT.uiLang].concat(BOOT.languages.map(function (l) { return l.code; })).forEach(function (c) {
      if (seen[c] || d.captions.some(function (x) { return x.lang === c; })) { return; }
      seen[c] = 1;
      var label = c;
      try { label = new Intl.DisplayNames([BOOT.uiLang], { type: "language" }).of(c) + " (" + c + ")"; } catch (e) { /* ignore */ }
      sel.appendChild(h("option", { value: c, text: label }));
    });
    updateCapLink();

    $("pd-page").href = d.page_url;
    var dl2 = $("pd-download"); dl2.href = d.url;
    updateSnippet();
    showRights(d); updateSaveButton();
  }

  function updateCapLink() {
    if (!currentDetail) { return; }
    var lang = $("cap-add-lang").value || BOOT.uiLang;
    $("cap-add-link").href = BOOT.commonsBase + "/w/index.php?title=" +
      encodeURIComponent("TimedText:" + currentDetail.name + "." + lang + ".srt") + "&action=edit";
  }

  function updateSnippet() {
    if (currentDetail) { $("snippet").value = buildSnippet(snapshot(currentDetail), snipMode); }
  }

  /* The few fields needed to credit and embed a file; also what the reuse list stores. */
  function snapshot(d) {
    var best = (d.sources || []).filter(function (s) { return !s.legacy; })[0];
    return { name: d.name, author: d.author || "", description: (d.description || "").slice(0, 100),
             license: { name: d.license.name || "", key: d.license.key, url: d.license.url || "" },
             page_url: d.page_url, thumb: d.thumb, poster: d.thumb_large || d.thumb,
             src: best ? best.url : d.url, type: best ? best.type : d.mime };
  }

  function buildSnippet(v, mode) {
    var author = v.author || "Unknown author", lic = v.license.name;
    var doc = v.kind === "document", sound = v.kind === "audio", picture = v.kind === "image";
    if (mode === "wikitext") {
      if (sound) { return "[[File:" + v.name + "]]"; }
      return "[[File:" + v.name + "|thumb|" + (doc ? "page=1|" : "") + wikiSafe(v.description || stripExt(v.name)) + "]]";
    }
    if (mode === "html") {
      var media = sound
        ? '  <audio controls preload="none">\n    <source src="' + esc(v.src) + '" type="' + esc(v.type) + '">\n  </audio>\n'
        : picture
        ? '  <a href="' + esc(v.page_url) + '"><img src="' + esc(v.poster) + '" width="640" alt="' + esc(v.description || stripExt(v.name)) + '"></a>\n'
        : doc
        ? '  <a href="' + esc(v.src) + '"><img src="' + esc(v.poster) + '" width="330" alt="' + esc(stripExt(v.name)) + '"></a>\n'
        : '  <video controls preload="none" width="640" poster="' + esc(v.poster) + '">\n' +
          '    <source src="' + esc(v.src) + '" type="' + esc(v.type) + '">\n  </video>\n';
      return "<figure>\n" + media +
             "  <figcaption>" + esc(author) + ' / <a href="' + esc(v.page_url) + '">Wikimedia Commons</a>' +
             (lic ? " / " + (v.license.url ? '<a href="' + esc(v.license.url) + '">' + esc(lic) + "</a>" : esc(lic)) : "") +
             "</figcaption>\n</figure>";
    }
    return stripExt(v.name) + ": " + author + " / Wikimedia Commons / " + lic + "\n" + v.page_url;
  }

  /* ------------------------------------------------------------ reuse list */
  var REUSE_KEY = "cve-reuse", REUSE_MAX = 100;
  function isHttps(u) { return typeof u === "string" && u.indexOf("https://") === 0; }
  function onHost(u, hosts) {
    if (!isHttps(u)) { return false; }
    try { return hosts.indexOf(new URL(u).hostname) >= 0; } catch (e) { return false; }
  }
  var MEDIA = ["upload.wikimedia.org", "thumb.wikimedia.org"], PAGES = ["commons.wikimedia.org"];
  /* Storage can be edited by hand or by an old version, so check each entry before using it. */
  function validEntry(v) {
    return !!v && typeof v.name === "string" && !!v.license && typeof v.license.name === "string" &&
      onHost(v.page_url, PAGES) && (v.kind === "audio" || onHost(v.thumb, MEDIA)) && onHost(v.src, MEDIA) && (!v.poster || onHost(v.poster, MEDIA)) && (!v.license.url || isHttps(v.license.url));
  }
  var reuseMemory = null;
  function reuseList() {
    if (reuseMemory) { return reuseMemory; }
    try {
      var raw = JSON.parse(localStorage.getItem(REUSE_KEY) || "[]");
      return Array.isArray(raw) ? raw.filter(validEntry).slice(0, REUSE_MAX) : [];
    } catch (e) { return []; }
  }
  function saveReuse(list) {
    try { localStorage.setItem(REUSE_KEY, JSON.stringify(list)); reuseMemory = null; }
    catch (e) { reuseMemory = list; }   // storage blocked: keep it for this visit
    updateReuseCount();
  }
  function inReuse(name) { return reuseList().some(function (v) { return v.name === name; }); }
  function updateReuseCount() {
    var n = reuseList().length, b = $("reuse-count");
    b.textContent = n; b.hidden = !n;
  }
  function updateSaveButton() {
    var on = !!currentDetail && inReuse(currentDetail.name), b = $("pd-save");
    b.textContent = on ? t("reuse_remove") : t("reuse_add");
    b.setAttribute("aria-pressed", String(on));
  }
  function toggleSave() {
    if (!currentDetail || currentDetail.name !== $("player-dialog").dataset.name) { return; }
    toggleEntry(snapshot(currentDetail)); updateSaveButton();
  }
  function toggleEntry(entry) {
    var list = reuseList(), name = entry.name;
    var next = list.filter(function (v) { return v.name !== name; });
    if (next.length === list.length) { next = list.concat([entry]).slice(-REUSE_MAX); }
    saveReuse(next); renderReuse();
    announce(inReuse(name) ? t("reuse_added") : t("reuse_removed"));
  }
  function renderReuse() {
    var list = reuseList(), ul = $("reuse-items");
    $("reuse-empty").hidden = list.length > 0;
    $("reuse-body").hidden = !list.length;
    $("reuse-sa").hidden = !list.some(function (v) { return v.license.key === "cc-by-sa"; });
    clear(ul);
    list.forEach(function (v) {
      var open = h("button", { type: "button", class: "rel" },
        v.kind === "audio" ? h("span", { class: "card__thumb card__thumb--audio", "aria-hidden": "true", text: "♪" })
          : h("span", { class: "card__thumb" }, h("img", { loading: "lazy", alt: "", src: v.thumb })),
        h("span", { class: "card__text" }, h("span", { class: "card__title", dir: "auto", text: stripExt(v.name) }),
          h("span", { class: "card__meta", text: [v.author, v.license.name].filter(Boolean).join(" · ") })));
      open.addEventListener("click", function () {
        if (v.kind === "document") { CVEDocs.open(v.name); return; }
        if (v.kind === "audio") { CVEAudio.open(v.name); return; }
        if (v.kind === "image") { CVEImages.open(v.name); return; }
        history.pushState(null, "", "/reuse?v=" + encodeURIComponent(v.name)); openVideo(v.name, false);
      });
      var drop = h("button", { type: "button", class: "cdx-button pill", text: t("reuse_remove"), "aria-label": t("reuse_remove") + ": " + stripExt(v.name) });
      drop.addEventListener("click", function () { saveReuse(reuseList().filter(function (x) { return x.name !== v.name; })); renderReuse(); });
      ul.appendChild(h("li", {}, open, drop));
    });
    var mode = $("reuse-mode").value;
    $("reuse-text").value = list.map(function (v) { return buildSnippet(v, mode); }).join(mode === "wikitext" ? "\n" : "\n\n");
  }

  /* What the license asks of someone reusing the file. A summary, not legal advice. */
  function showRights(d, el) {
    var key = d.license.key;
    el = el || $("pd-rights");
    el.textContent = t(key === "cc0" ? "rights_pd" : key === "cc-by" ? "rights_by" : key === "cc-by-sa" ? "rights_bysa" : "rights_other");
    el.className = "rights rights--" + (key === "other" ? "check" : "ok");
  }

  function esc(s) { return String(s || "").replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/'/g, "&#39;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }
  /* Descriptions are written by anyone: neutralise templates, links and tags before they enter wikitext. */
  function wikiSafe(s) { return String(s || "").replace(/[\[\]{}<>|~]/g, " ").replace(/'{2,}/g, "'").replace(/__/g, "_ _").replace(/\s+/g, " ").trim(); }

  function copySnippet() {
    var ta = $("snippet");
    var done = function () { announce(t("copied")); var b = $("copy"); var o = b.textContent; b.textContent = t("copied"); setTimeout(function () { b.textContent = o; }, 1500); };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(ta.value).then(done, function () { ta.select(); document.execCommand("copy"); done(); });
    } else { ta.select(); document.execCommand("copy"); done(); }
  }

  /* --------------------------------------------------------------- events */
  function bind() {
    document.addEventListener("click", function (e) {
      var a = e.target.closest && e.target.closest("a[data-nav]");
      if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.button) { return; }
      e.preventDefault();
      if (a.dataset.close) { closeDialog(true); }
      var u = new URL(a.href);
      history.pushState(null, "", u.pathname + u.search);
      route();
      window.scrollTo(0, 0);
      var focusEl = !$("view-results").hidden ? $("results-title") : !$("view-documents").hidden ? $("doc-count") : !$("view-audio").hidden ? $("au-count") : !$("view-images").hidden ? $("img-count") : !$("view-pronunciation").hidden ? $("pr-count") : $("main");
      focusEl.focus({ preventScroll: true });
    });
    window.addEventListener("popstate", route);

    $("search-form").addEventListener("submit", function (e) {
      e.preventDefault();
      var q = $("q").value.trim();
      var media = mediaModule(location.pathname);
      if (media) { media.search(q); syncTypeTabs(); return; }
      var keep = location.pathname === "/category" ? state : blank();
      var s = Object.assign(blank(), keep, { q: q });
      if (location.pathname !== "/category") { s.category = ""; s.trail = []; }
      go(location.pathname === "/category" ? "/category" : "/search", s, true);
      $("results-title").focus({ preventScroll: true });
    });
    $("subcat-find").addEventListener("input", renderSubcats);
    $("subcat-toggle").addEventListener("click", function () { subsExpanded = !subsExpanded; renderSubcats(); });
    $("filters-toggle").addEventListener("click", function () {
      var open = $("filters-panel").hidden;
      $("filters-panel").hidden = !open; this.setAttribute("aria-expanded", String(open));
    });
    $("brand-link").addEventListener("click", function (e) { e.preventDefault(); history.pushState(null, "", "/"); route(); });

    var f = $("filter-form");
    f.addEventListener("change", onFilterChange);
    f.addEventListener("submit", function (e) { e.preventDefault(); });
    $("lang-qid-custom").addEventListener("input", onFilterChange);
    $("sort").addEventListener("change", onFilterChange);
    $("filters-clear").addEventListener("click", function () {
      var keep = { q: state.q, category: state.category, trail: state.trail, deep: state.deep };
      go(location.pathname, Object.assign(blank(), keep), false);
    });
    $("deep").addEventListener("change", function () {
      state.deep = $("deep").checked;
      history.replaceState(null, "", pageUrl());
      loadResults(true);
    });
    $("load-more").addEventListener("click", function () { autoLoads = 0; loadResults(false); });
    $("retry").addEventListener("click", function () { loadResults(false); });

    $("ui-lang").addEventListener("change", function () {
      /* Document, audio and image filters live only in the address, so keep it as it is there. */
      var cur = mediaModule(location.pathname) ? location.pathname + location.search : pageUrl();
      setUiLang($("ui-lang").value, true).then(function () {
        homeRendered = false;
        clear($("lang-qid")); clear($("caption-lang"));
        var ui = $("ui-lang").value;
        clear($("ui-lang")); buildSelects(); $("ui-lang").value = ui;
        history.replaceState(null, "", cur);
        route();
      });
    });

    var dlg = $("player-dialog");
    $("pd-close").addEventListener("click", function () { closeDialog(false); });
    dlg.addEventListener("cancel", function (e) { e.preventDefault(); if (!document.fullscreenElement) { closeDialog(false); } });
    dlg.addEventListener("click", function (e) { if (e.target === dlg) { closeDialog(false); } });
    dlg.addEventListener("keydown", function (e) { CVEPlayer.onKey(e); });
    $("cap-add-lang").addEventListener("change", updateCapLink);
    var tabs = Array.prototype.slice.call(document.querySelectorAll(".tab"));
    function selectTab(tab) {
      snipMode = tab.dataset.snip;
      tabs.forEach(function (x) {
        x.setAttribute("aria-selected", x === tab ? "true" : "false");
        x.tabIndex = x === tab ? 0 : -1;
      });
      $("snippet-panel").setAttribute("aria-labelledby", tab.id);
      updateSnippet();
    }
    tabs.forEach(function (tab, i) {
      tab.addEventListener("click", function () { selectTab(tab); });
      /* Arrow keys move between tabs, mirrored in right-to-left layouts. */
      tab.addEventListener("keydown", function (e) {
        var step = document.documentElement.dir === "rtl" ? -1 : 1, n = tabs.length, to = null;
        if (e.key === "ArrowRight") { to = (i + step + n) % n; }
        else if (e.key === "ArrowLeft") { to = (i - step + n) % n; }
        else if (e.key === "Home") { to = 0; }
        else if (e.key === "End") { to = n - 1; }
        if (to === null) { return; }
        e.preventDefault();
        selectTab(tabs[to]);
        tabs[to].focus();
      });
    });
    $("copy").addEventListener("click", copySnippet);
    $("pd-save").addEventListener("click", toggleSave);
    $("reuse-mode").addEventListener("change", renderReuse);
    $("reuse-clear").addEventListener("click", function () { if (window.confirm(t("reuse_confirm"))) { saveReuse([]); renderReuse(); } });
    $("reuse-copy").addEventListener("click", function () {
      var ta = $("reuse-text");
      var done = function () { announce(t("copied")); };
      var manual = function () { ta.select(); document.execCommand("copy"); done(); };
      if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(ta.value).then(done, manual); } else { manual(); }
    });
    window.addEventListener("storage", function () { updateReuseCount(); renderReuse(); });
    updateReuseCount();
  }

  /* ----------------------------------------------------------------- init */
  function init() {
    var helpers = {
      boot: BOOT, $: $, h: h, clear: clear, t: t, announce: announce, okJson: okJson, skeleton: skeleton,
      fmtSize: fmtSize, fmtDate: fmtDate, stripExt: stripExt, setTitle: setTitle, viewTitle: viewTitle,
      fact: fact, buildSnippet: buildSnippet, showRights: showRights, inReuse: inReuse, toggleEntry: toggleEntry
    };
    CVEDocs.init(helpers);
    CVEAudio.init(helpers);
    CVEImages.init(helpers);
    CVEWords.init(helpers);
    var saved = null;
    try { saved = localStorage.getItem("cve-ui"); } catch (e) { /* ignore */ }
    var want = new URLSearchParams(location.search).get("ui") ||
               (BOOT.uiLanguages.some(function (l) { return l.code === saved; }) ? saved : BOOT.uiLang);
    setUiLang(want, false).then(function () {
      buildSelects(); bind(); route();
    }).catch(function () { buildSelects(); bind(); route(); });
  }
  init();
})();
