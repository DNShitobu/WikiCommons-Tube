/* Commons Hub: PDF and DjVu discovery and the page-by-page reader. No dependencies. */
window.CVEDocs = (function () {
  "use strict";

  var api, $, h, t;
  var FIELDS = ["format", "pages", "license", "lang_qid", "sort"];
  var TOPICS = [["doc_topic_dictionaries", "dictionary"], ["doc_topic_grammars", "grammar"],
                ["doc_topic_children", "children's stories"], ["doc_topic_newspapers", "newspaper"],
                ["doc_topic_maps", "atlas"], ["doc_topic_reports", "annual report"]];
  var lastKey = null, token = 0, abortCtl = null, nextOffset = 0, fallbackMode = false, autoLoads = 0;
  var current = null, pageNo = 1, openName = "";

  /* ------------------------------------------------------------- results */
  function params() { return new URLSearchParams(location.search); }

  function listParams() {
    var from = params(), u = new URLSearchParams();
    ["q", "category"].concat(FIELDS).forEach(function (k) { if (from.get(k)) { u.set(k, from.get(k)); } });
    return u;
  }

  function href(values) {
    var qs = new URLSearchParams(values).toString();
    return "/documents" + (qs ? "?" + qs : "");
  }

  function syncControls() {
    var u = params(), form = $("doc-filters"), lang = $("doc-lang");
    api.clear(lang);
    lang.appendChild(h("option", { value: "", text: t("any") }));
    api.boot.languages.forEach(function (l) {
      lang.appendChild(h("option", { value: l.qid, text: l.label + " (" + l.code + ")" }));
    });
    FIELDS.forEach(function (k) {
      var el = form.elements[k];
      el.value = u.get(k) || (k === "sort" ? "relevance" : "");
      if (el.selectedIndex < 0) { el.selectedIndex = 0; }
    });

    var topics = $("doc-topics");
    api.clear(topics);
    TOPICS.forEach(function (pair) {
      topics.appendChild(h("li", {}, h("a", { href: href({ q: pair[1] }), "data-nav": "1", text: t(pair[0]) })));
    });

    var category = u.get("category") || "";
    $("doc-scope").hidden = !category;
    $("doc-scope-text").textContent = category ? t("doc_scope", { name: category }) : "";
  }

  function route() {
    syncControls();
    $("q").value = params().get("q") || "";
    var key = api.boot.uiLang + "?" + listParams().toString();
    /* Opening or closing the reader must not reload the list behind it. */
    if (key !== lastKey) { lastKey = key; load(true); }
  }

  function load(reset) {
    if (reset) {
      nextOffset = 0; fallbackMode = false; autoLoads = 0;
      api.clear($("doc-grid"));
      $("doc-count").textContent = t("results");
    }
    $("doc-empty").hidden = true; $("doc-error").hidden = true; $("doc-more").hidden = true;
    if (reset) { $("doc-note").hidden = true; }

    var grid = $("doc-grid"), mine = ++token, u = listParams();
    u.set("ui_lang", api.boot.uiLang);
    if (nextOffset) { u.set("offset", nextOffset); }
    if (fallbackMode) { u.set("fallback", "1"); }
    var sort = u.get("sort");
    $("doc-sort-note").hidden = !(sort === "pages" || sort === "usage");

    var skeletons = [];
    for (var i = 0; i < 6; i++) {
      var sk = h("li", { class: "skeleton", "aria-hidden": "true" }, h("span", { class: "doc__cover" }));
      skeletons.push(sk); grid.appendChild(sk);
    }
    if (abortCtl) { abortCtl.abort(); }
    abortCtl = ("AbortController" in window) ? new AbortController() : null;

    fetch("/api/documents?" + u.toString(), abortCtl ? { signal: abortCtl.signal } : {})
      .then(api.okJson).then(function (d) {
        if (mine !== token) { return; }
        skeletons.forEach(function (n) { n.remove(); });
        d.items.forEach(function (item) { grid.appendChild(h("li", {}, card(item))); });
        nextOffset = d.next_offset;
        if (d.notes.indexOf("lang_category_fallback") >= 0) { fallbackMode = true; }
        var shown = grid.children.length;
        var filtered = u.get("pages") || u.get("license");
        if (d.total_hits !== null && !filtered) {
          $("doc-count").textContent = t("results_n", { n: d.total_hits.toLocaleString(api.boot.uiLang) });
        }
        $("doc-note").hidden = !(fallbackMode && shown);
        $("doc-note").textContent = t("doc_lang_fallback");
        $("doc-more").hidden = d.next_offset === null;
        if (!shown && d.next_offset === null) { showEmpty(); }
        api.announce(shown ? t("doc_announce_n", { n: shown }) : t("doc_empty"));
        // A page filtered to nothing: keep going a few times so users never see a dead end.
        if (!d.items.length && d.next_offset !== null && autoLoads < 4) { autoLoads++; load(false); }
      }).catch(function (err) {
        if ((err && err.name === "AbortError") || mine !== token) { return; }
        skeletons.forEach(function (n) { n.remove(); });
        $("doc-error").hidden = false;
        api.announce(t("error_text"));
      });
  }

  function showEmpty() {
    var qid = params().get("lang_qid");
    var lang = api.boot.languages.filter(function (l) { return l.qid === qid; })[0];
    $("doc-empty").hidden = false;
    $("doc-empty-lang").hidden = !lang;
    if (lang) {
      var link = $("doc-lang-search");
      link.href = href({ q: lang.label });
      link.textContent = t("doc_lang_search", { name: lang.label });
    }
  }

  function pageImage(item, n, width) {
    return item.page_template.replace("{page}", n).replace("{width}", width);
  }

  function card(item) {
    var cover = h("span", { class: "doc__cover" });
    if (item.thumb) {
      cover.appendChild(h("img", {
        loading: "lazy", decoding: "async", alt: "", src: item.thumb,
        srcset: item.page_template ? pageImage(item, 1, 330) + " 330w, " + pageImage(item, 1, 500) + " 500w" : null,
        sizes: "(min-width: 600px) 220px, 45vw"
      }));
    }
    var pages = item.pages === 1 ? t("doc_one_page") : t("doc_n_pages", { n: item.pages.toLocaleString(api.boot.uiLang) });
    cover.appendChild(h("span", { class: "badge doc__format", text: item.format === "djvu" ? "DjVu" : "PDF" }));
    cover.appendChild(h("span", { class: "badge doc__pages", text: pages }));

    var title = api.stripExt(item.name);
    var meta = [item.license.key !== "other" ? item.license.name : "",
                item.languages.map(function (l) { return l.label; }).slice(0, 2).join(", ")].filter(Boolean).join(" · ");
    var match = null, matchText = "";
    if (item.match && item.match.length) {
      match = h("span", { class: "doc__match", dir: "auto" });
      item.match.forEach(function (part) {
        match.appendChild(part.hit ? h("mark", { text: part.t }) : document.createTextNode(part.t));
        matchText += part.t;
      });
    }
    /* The label replaces the button's content for screen readers, so it carries all of it. */
    var label = [title, item.format === "djvu" ? "DjVu" : "PDF", pages, item.author, meta, matchText].filter(Boolean).join(", ");
    var button = h("button", { type: "button", class: "doc", "aria-label": label }, cover,
      h("span", { class: "card__title", dir: "auto", text: title }),
      h("span", { class: "card__meta", dir: "auto", text: item.author }),
      h("span", { class: "card__meta", text: meta }),
      match);
    button.addEventListener("click", function () { open(item.name); });
    return button;
  }

  function search(q) {
    var u = listParams();
    u.delete("category");
    if (q) { u.set("q", q); } else { u.delete("q"); }
    history.pushState(null, "", href(u));
    api.setTitle(api.viewTitle());
    route();
    $("doc-count").focus({ preventScroll: true });
  }

  function onFilter() {
    var u = listParams(), form = $("doc-filters");
    FIELDS.forEach(function (k) {
      var value = form.elements[k].value;
      if (value && !(k === "sort" && value === "relevance")) { u.set(k, value); } else { u.delete(k); }
    });
    history.replaceState(null, "", href(u));
    route();
  }

  /* -------------------------------------------------------------- reader */
  function open(name) {
    var url = new URL(location.href);
    url.searchParams.delete("v");
    url.searchParams.delete("page");
    url.searchParams.set("d", name);
    history.pushState(null, "", url.pathname + url.search);
    show(name, 1);
  }

  /* Make the reader match the address bar (first load, back and forward). */
  function syncReader() {
    var u = params(), name = u.get("d") || "";
    if (!name) { hide(); return; }
    var page = parseInt(u.get("page"), 10) || 1;
    if (name === openName && $("doc-dialog").open) {
      if (current) { goTo(page, false); }
      return;
    }
    show(name, page);
  }

  function show(name, page) {
    var dlg = $("doc-dialog");
    openName = name; current = null; pageNo = page;
    dlg.classList.remove("is-missing");
    $("dd-title").textContent = t("loading");
    api.clear($("dd-facts")); $("dd-desc").textContent = ""; $("dd-snippet").value = "";
    $("dd-rights").textContent = ""; $("dd-source-row").hidden = true; $("dd-cats-row").hidden = true;
    $("dd-image").removeAttribute("src"); $("dd-image").hidden = true;
    $("dd-status").textContent = t("loading"); $("dd-total").textContent = "";
    $("dd-prev").disabled = true; $("dd-next").disabled = true;
    setZoom(false); updateSave();
    if (!dlg.open) { dlg.showModal(); }

    fetch("/api/document/" + encodeURIComponent(name) + "?ui_lang=" + api.boot.uiLang)
      .then(api.okJson).then(function (d) {
        if (openName !== name) { return; }
        current = d;
        fill(d);
        goTo(page, false);
      }).catch(function () {
        if (openName !== name) { return; }
        dlg.classList.add("is-missing");
        $("dd-title").textContent = t("doc_missing");
      });
  }

  function fill(d) {
    var title = api.stripExt(d.name), locale = api.boot.uiLang;
    $("dd-title").textContent = title;
    api.setTitle(title);
    var facts = $("dd-facts");
    api.clear(facts);
    api.fact(facts, "doc_format", d.format === "djvu" ? "DjVu" : "PDF");
    api.fact(facts, "doc_k_pages", d.pages.toLocaleString(locale));
    api.fact(facts, "k_size", api.fmtSize(d.size));
    api.fact(facts, "k_license", d.license.name, /^https:/.test(d.license.url) ? d.license.url : "");
    api.fact(facts, "k_author", d.author);
    api.fact(facts, "doc_language", d.languages.map(function (l) { return l.label; }).join(", "));
    api.fact(facts, "k_uploaded", api.fmtDate(d.uploaded));
    if (d.usage_pages) { api.fact(facts, "k_usage", t("used_n", { n: d.usage_pages + (d.usage_pages >= 500 ? "+" : "") })); }
    $("dd-desc").textContent = d.description;

    var source = $("dd-source");
    api.clear(source);
    d.wikisource.forEach(function (link) {
      source.appendChild(h("li", {}, h("a", { href: link.url, target: "_blank", rel: "noopener", text: link.wiki })));
    });
    $("dd-source-row").hidden = !d.wikisource.length;

    var cats = $("dd-cats");
    api.clear(cats);
    d.categories.forEach(function (name) {
      cats.appendChild(h("li", {}, h("a", { href: href({ category: name }), "data-nav": "1", text: name })));
    });
    $("dd-cats-row").hidden = !d.categories.length;

    $("dd-page").max = d.pages;
    $("dd-total").textContent = t("doc_of", { n: d.pages.toLocaleString(locale) });
    $("dd-file").href = d.page_url;
    $("dd-download").href = d.url;
    api.showRights(d, $("dd-rights"));
    updateSnippet();
    updateSave();
  }

  function goTo(page, record) {
    if (!current) { return; }
    pageNo = Math.max(1, Math.min(current.pages, Math.round(page) || 1));
    $("dd-page").value = pageNo;
    $("dd-prev").disabled = pageNo <= 1;
    $("dd-next").disabled = pageNo >= current.pages;
    var img = $("dd-image");
    if (!current.page_template) {
      $("dd-status").textContent = t("doc_no_preview");
      return;
    }
    $("dd-status").textContent = t("loading");
    img.hidden = false;
    img.alt = t("doc_page_alt", { n: pageNo, name: api.stripExt(current.name) });
    img.src = pageImage(current, pageNo, $("dd-sheet").classList.contains("is-zoomed") ? 1280 : 960);
    $("dd-sheet").scrollTop = 0;
    if (record) {
      var url = new URL(location.href);
      if (pageNo > 1) { url.searchParams.set("page", pageNo); } else { url.searchParams.delete("page"); }
      history.replaceState(null, "", url.pathname + url.search);
    }
  }

  function setZoom(on) {
    $("dd-sheet").classList.toggle("is-zoomed", on);
    $("dd-zoom").setAttribute("aria-pressed", String(on));
  }

  function hide() {
    var dlg = $("doc-dialog");
    openName = ""; current = null;
    if (dlg.open) { dlg.close(); }
  }

  function close() {
    var url = new URL(location.href);
    url.searchParams.delete("d");
    url.searchParams.delete("page");
    history.replaceState(null, "", url.pathname + url.search);
    hide();
    api.setTitle(api.viewTitle());
  }

  function snapshot(d) {
    return { kind: "document", name: d.name, author: d.author || "", description: (d.description || "").slice(0, 100),
             license: { name: d.license.name || "", key: d.license.key, url: d.license.url || "" },
             page_url: d.page_url, thumb: d.thumb, poster: d.thumb, src: d.url, type: d.mime };
  }

  function updateSnippet() {
    if (current) { $("dd-snippet").value = api.buildSnippet(snapshot(current), $("dd-mode").value); }
  }

  function updateSave() {
    var on = !!current && api.inReuse(current.name), button = $("dd-save");
    button.textContent = on ? t("reuse_remove") : t("reuse_add");
    button.setAttribute("aria-pressed", String(on));
    button.disabled = !current;
  }

  function copy() {
    var box = $("dd-snippet");
    var done = function () { api.announce(t("copied")); };
    var manual = function () { box.select(); document.execCommand("copy"); done(); };
    if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(box.value).then(done, manual); }
    else { manual(); }
  }

  /* --------------------------------------------------------------- setup */
  function bind() {
    $("doc-filters").addEventListener("change", onFilter);
    $("doc-filters").addEventListener("submit", function (e) { e.preventDefault(); });
    $("doc-more").addEventListener("click", function () { autoLoads = 0; load(false); });
    $("doc-retry").addEventListener("click", function () { load(false); });

    var dlg = $("doc-dialog"), img = $("dd-image");
    img.addEventListener("load", function () {
      $("dd-status").textContent = "";
      /* Fetch the next page early so turning feels immediate. */
      if (current && pageNo < current.pages) { new Image().src = pageImage(current, pageNo + 1, 960); }
    });
    img.addEventListener("error", function () { if (img.getAttribute("src")) { $("dd-status").textContent = t("doc_page_error"); } });
    $("dd-close").addEventListener("click", close);
    dlg.addEventListener("cancel", function (e) { e.preventDefault(); close(); });
    dlg.addEventListener("click", function (e) {
      if (e.target === dlg) { close(); }
      /* A category link leads back to the list, so the reader gets out of the way. */
      else if (e.target.closest("a[data-nav]")) { hide(); }
    });
    dlg.addEventListener("keydown", function (e) {
      if (e.target.closest("input, select, textarea") || e.altKey || e.ctrlKey || e.metaKey) { return; }
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") { return; }
      if ($("dd-sheet").classList.contains("is-zoomed") && e.target === $("dd-sheet")) { return; }
      var forward = (e.key === "ArrowRight") !== (document.documentElement.dir === "rtl");
      e.preventDefault();
      goTo(pageNo + (forward ? 1 : -1), true);
    });
    $("dd-prev").addEventListener("click", function () { goTo(pageNo - 1, true); });
    $("dd-next").addEventListener("click", function () { goTo(pageNo + 1, true); });
    $("dd-page").addEventListener("change", function () { goTo(Number($("dd-page").value), true); });
    $("dd-zoom").addEventListener("click", function () {
      setZoom(!$("dd-sheet").classList.contains("is-zoomed"));
      goTo(pageNo, false);
    });
    $("dd-mode").addEventListener("change", updateSnippet);
    $("dd-copy").addEventListener("click", copy);
    $("dd-save").addEventListener("click", function () {
      if (!current) { return; }
      api.toggleEntry(snapshot(current));
      updateSave();
    });
  }

  function init(helpers) {
    api = helpers; $ = api.$; h = api.h; t = api.t;
    bind();
  }

  return { init: init, route: route, search: search, open: open, syncReader: syncReader };
})();
