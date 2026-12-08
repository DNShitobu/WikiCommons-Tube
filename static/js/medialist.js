/* Commons Hub: the filtered result list and the dialog address handling that the
 * documents, audio and images views share. No dependencies. */
window.CVEMediaList = function (api, opts) {
  "use strict";

  var $ = api.$, h = api.h, t = api.t;
  var id = function (name) { return $(opts.prefix + "-" + name); };
  var lastKey = null, token = 0, abortCtl = null, nextOffset = 0, fallbackMode = false, autoLoads = 0;
  var openName = "";

  function params() { return new URLSearchParams(location.search); }

  function listParams() {
    var from = params(), u = new URLSearchParams();
    ["q", "category"].concat(opts.fields).forEach(function (k) { if (from.get(k)) { u.set(k, from.get(k)); } });
    return u;
  }

  function href(values) {
    var qs = new URLSearchParams(values).toString();
    return opts.path + (qs ? "?" + qs : "");
  }

  /* ------------------------------------------------------------- the list */
  // By selector: form.elements["length"] is the element count, not the field.
  function field(name) { return id("filters").querySelector('[name="' + name + '"]'); }

  function syncControls() {
    var u = params(), lang = id("lang");
    if (lang) {                                   // images have no language filter
      api.clear(lang);
      lang.appendChild(h("option", { value: "", text: t("any") }));
      api.boot.languages.forEach(function (l) {
        lang.appendChild(h("option", { value: l.qid, text: l.label + " (" + l.code + ")" }));
      });
    }
    opts.fields.forEach(function (k) {
      var el = field(k);
      el.value = u.get(k) || (k === "sort" ? "relevance" : "");
      if (el.selectedIndex < 0) { el.selectedIndex = 0; }
    });

    var topics = id("topics");
    api.clear(topics);
    opts.topics.forEach(function (topic) {
      topics.appendChild(h("li", {}, h("a", { href: href(topic[1]), "data-nav": "1", text: t(topic[0]) })));
    });

    var category = u.get("category") || "";
    id("scope").hidden = !category;
    id("scope-text").textContent = category ? t(opts.strings.scope, { name: category }) : "";
  }

  function route() {
    syncControls();
    $("q").value = params().get("q") || "";
    var key = api.boot.uiLang + "?" + listParams().toString();
    /* Opening or closing the dialog must not reload the list behind it. */
    if (key !== lastKey) { lastKey = key; load(true); }
  }

  function load(reset) {
    var grid = id("grid");
    if (reset) {
      nextOffset = 0; fallbackMode = false; autoLoads = 0;
      api.clear(grid);
      id("count").textContent = t("results");
      id("note").hidden = true;
    }
    id("empty").hidden = true; id("error").hidden = true; id("more").hidden = true;
    id("unfiltered-row").hidden = true;

    var mine = ++token, u = listParams();
    u.set("ui_lang", api.boot.uiLang);
    if (nextOffset) { u.set("offset", nextOffset); }
    if (fallbackMode) { u.set("fallback", "1"); }
    id("sort-note").hidden = opts.screenSorts.indexOf(u.get("sort")) < 0;

    var skeletons = [];
    for (var i = 0; i < 6; i++) { var sk = opts.skeleton(); skeletons.push(sk); grid.appendChild(sk); }
    if (abortCtl) { abortCtl.abort(); }
    abortCtl = ("AbortController" in window) ? new AbortController() : null;

    fetch(opts.api + "?" + u.toString(), abortCtl ? { signal: abortCtl.signal } : {})
      .then(api.okJson).then(function (d) {
        if (mine !== token) { return; }
        skeletons.forEach(function (n) { n.remove(); });
        d.items.forEach(function (item) {
          var li = h("li", {}, opts.card(item));
          if (opts.decorate) { opts.decorate(li, item); }
          grid.appendChild(li);
        });
        if (opts.loaded) { opts.loaded(); }
        nextOffset = d.next_offset;
        if (d.notes.indexOf("lang_category_fallback") >= 0) { fallbackMode = true; }
        var shown = grid.children.length;
        var filtered = opts.postFilters.some(function (k) { return u.get(k); });
        if (d.total_hits !== null && !filtered) {
          id("count").textContent = t("results_n", { n: d.total_hits.toLocaleString(api.boot.uiLang) });
        }
        /* Say when the search was narrowed: a language category, or featured pictures only. */
        var featured = d.notes.indexOf("featured_default") >= 0;
        id("note").hidden = !((fallbackMode || featured) && shown);
        id("note").textContent = fallbackMode ? t(opts.strings.fallback) : featured ? t(opts.strings.featured) : "";
        id("more").hidden = d.next_offset === null;
        if (!shown && d.next_offset === null) { showEmpty(); }
        if (!shown && (d.next_offset === null || autoLoads >= 4)) { offerUnfiltered(); }
        api.announce(shown ? t(opts.strings.announce, { n: shown }) : t(opts.strings.empty));
        // A page filtered to nothing: keep going a few times so users never see a dead end.
        if (!d.items.length && d.next_offset !== null && autoLoads < 4) { autoLoads++; load(false); }
      }).catch(function (err) {
        if ((err && err.name === "AbortError") || mine !== token) { return; }
        skeletons.forEach(function (n) { n.remove(); });
        id("error").hidden = false;
        api.announce(t("error_text"));
      });
  }

  function showEmpty() {
    var qid = params().get("lang_qid");
    var lang = api.boot.languages.filter(function (l) { return l.qid === qid; })[0];
    id("empty").hidden = false;
    id("empty-lang").hidden = !lang;
    if (lang) {
      var link = id("lang-search");
      link.href = href({ q: lang.label });
      link.textContent = t("doc_lang_search", { name: lang.label });
    }
  }

  /* A filter left on from an earlier search can be what hides everything. */
  function offerUnfiltered() {
    var u = params(), keep = {};
    ["q", "category"].forEach(function (k) { if (u.get(k)) { keep[k] = u.get(k); } });
    id("unfiltered-row").hidden = !opts.fields.some(function (k) { return k !== "sort" && u.get(k); });
    id("unfiltered").href = href(keep);
  }

  function search(q) {
    var u = listParams();
    u.delete("category");
    if (q) { u.set("q", q); } else { u.delete("q"); }
    history.pushState(null, "", href(u));
    api.setTitle(api.viewTitle());
    route();
    id("count").focus({ preventScroll: true });
  }

  function onFilter() {
    var u = listParams();
    opts.fields.forEach(function (k) {
      var value = field(k).value;
      if (value && !(k === "sort" && value === "relevance")) { u.set(k, value); } else { u.delete(k); }
    });
    history.replaceState(null, "", href(u));
    route();
  }

  /* ----------------------------------------------------------- the dialog */
  /* opts.dialog = {id, param, show(name), hidden(), closeButton, resync()} */
  var dialog = function () { return $(opts.dialog.id); };

  function cleanUrl() {
    var url = new URL(location.href);
    ["v", "d", "a", "i", "page"].forEach(function (k) { url.searchParams.delete(k); });
    return url;
  }

  function show(name) {
    openName = name;
    if (!dialog().open) { dialog().showModal(); }
    opts.dialog.show(name);
  }

  function open(name) {
    var url = cleanUrl();
    url.searchParams.set(opts.dialog.param, name);
    history.pushState(null, "", url.pathname + url.search);
    show(name);
  }

  /* Move to another file without adding to history, so Back still closes the dialog. */
  function swap(name) {
    var url = cleanUrl();
    url.searchParams.set(opts.dialog.param, name);
    history.replaceState(null, "", url.pathname + url.search);
    show(name);
  }

  /* Make the dialog match the address bar (first load, back and forward). */
  function syncDialog() {
    var name = params().get(opts.dialog.param) || "";
    if (!name) { hide(); return; }
    if (name === openName && dialog().open) { if (opts.dialog.resync) { opts.dialog.resync(); } return; }
    show(name);
  }

  function hide() {
    openName = "";
    opts.dialog.hidden();
    if (dialog().open) { dialog().close(); }
  }

  function close() {
    var url = cleanUrl();
    history.replaceState(null, "", url.pathname + url.search);
    hide();
    api.setTitle(api.viewTitle());
  }

  id("filters").addEventListener("change", onFilter);
  id("filters").addEventListener("submit", function (e) { e.preventDefault(); });
  id("more").addEventListener("click", function () { autoLoads = 0; load(false); });
  id("retry").addEventListener("click", function () { load(false); });
  $(opts.dialog.closeButton).addEventListener("click", close);
  dialog().addEventListener("cancel", function (e) { e.preventDefault(); close(); });
  dialog().addEventListener("click", function (e) {
    if (e.target === dialog()) { close(); }
    /* A category link leads back to the list, so the dialog gets out of the way. */
    else if (e.target.closest("a[data-nav]")) { hide(); }
  });

  return {
    route: route, search: search, open: open, swap: swap, syncDialog: syncDialog, href: href,
    isOpen: function (name) { return openName === name; }
  };
};

/* Copy a read-only box, with the old fallback for browsers without the clipboard API. */
window.CVEMediaList.copy = function (box, done) {
  "use strict";
  var manual = function () { box.select(); document.execCommand("copy"); done(); };
  if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(box.value).then(done, manual); }
  else { manual(); }
};
