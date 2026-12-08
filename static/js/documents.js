/* Commons Hub: PDF and DjVu results and the page-by-page reader. List handling is in medialist.js. */
window.CVEDocs = (function () {
  "use strict";

  var api, $, h, t, list;
  var TOPICS = [["doc_topic_dictionaries", { q: "dictionary" }], ["doc_topic_grammars", { q: "grammar" }],
                ["doc_topic_children", { q: "children's stories" }], ["doc_topic_newspapers", { q: "newspaper" }],
                ["doc_topic_maps", { q: "atlas" }], ["doc_topic_reports", { q: "annual report" }]];
  var current = null, pageNo = 1;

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
    button.addEventListener("click", function () { list.open(item.name); });
    return button;
  }

  /* -------------------------------------------------------------- reader */
  function requestedPage() { return parseInt(new URLSearchParams(location.search).get("page"), 10) || 1; }

  function show(name) {
    var dlg = $("doc-dialog"), page = requestedPage();
    current = null; pageNo = page;
    dlg.classList.remove("is-missing");
    $("dd-title").textContent = t("loading");
    api.clear($("dd-facts")); $("dd-desc").textContent = ""; $("dd-snippet").value = "";
    $("dd-rights").textContent = ""; $("dd-source-row").hidden = true; $("dd-cats-row").hidden = true;
    $("dd-image").removeAttribute("src"); $("dd-image").hidden = true;
    $("dd-status").textContent = t("loading"); $("dd-total").textContent = "";
    $("dd-prev").disabled = true; $("dd-next").disabled = true;
    setZoom(false); updateSave();

    fetch("/api/document/" + encodeURIComponent(name) + "?ui_lang=" + api.boot.uiLang)
      .then(api.okJson).then(function (d) {
        if (!list.isOpen(name)) { return; }
        current = d;
        fill(d);
        goTo(page, false);
      }).catch(function () {
        if (!list.isOpen(name)) { return; }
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
      cats.appendChild(h("li", {}, h("a", { href: list.href({ category: name }), "data-nav": "1", text: name })));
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

  /* --------------------------------------------------------------- setup */
  function bind() {
    var dlg = $("doc-dialog"), img = $("dd-image");
    img.addEventListener("load", function () {
      $("dd-status").textContent = "";
      /* Fetch the next page early so turning feels immediate. */
      if (current && pageNo < current.pages) { new Image().src = pageImage(current, pageNo + 1, 960); }
    });
    img.addEventListener("error", function () { if (img.getAttribute("src")) { $("dd-status").textContent = t("doc_page_error"); } });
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
    $("dd-copy").addEventListener("click", function () {
      window.CVEMediaList.copy($("dd-snippet"), function () { api.announce(t("copied")); });
    });
    $("dd-save").addEventListener("click", function () {
      if (!current) { return; }
      api.toggleEntry(snapshot(current));
      updateSave();
    });
  }

  function skeleton() {
    return h("li", { class: "skeleton", "aria-hidden": "true" }, h("span", { class: "doc__cover" }));
  }

  function init(helpers) {
    api = helpers; $ = api.$; h = api.h; t = api.t;
    list = window.CVEMediaList(api, {
      path: "/documents", api: "/api/documents", prefix: "doc", topics: TOPICS,
      fields: ["format", "pages", "license", "lang_qid", "sort"], postFilters: ["pages", "license"],
      screenSorts: ["pages", "usage"], card: card, skeleton: skeleton,
      strings: { scope: "doc_scope", fallback: "doc_lang_fallback", announce: "doc_announce_n", empty: "doc_empty" },
      dialog: {
        id: "doc-dialog", param: "d", closeButton: "dd-close", show: show,
        hidden: function () { current = null; },
        resync: function () { if (current) { goTo(requestedPage(), false); } }
      }
    });
    bind();
  }

  return {
    init: init,
    route: function () { list.route(); },
    search: function (q) { list.search(q); },
    open: function (name) { list.open(name); },
    syncReader: function () { list.syncDialog(); }
  };
})();
