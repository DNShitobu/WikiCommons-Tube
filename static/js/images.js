/* Commons Hub: the image grid and the full-screen viewer. List handling is in medialist.js. */
window.CVEImages = (function () {
  "use strict";

  var api, $, h, t, list;
  var TOPICS = [["img_q_featured", { quality: "featured" }], ["img_topic_animals", { q: "animals" }],
                ["img_topic_plants", { q: "flowers" }], ["img_topic_buildings", { q: "architecture" }],
                ["img_topic_paintings", { q: "painting" }], ["img_topic_maps", { q: "map", format: "svg" }]];
  var QUALITY_KEYS = { featured: "img_q_featured", quality: "img_q_quality", valued: "img_q_valued" };
  var current = null, shownName = "";

  /* "width × height" must not be reordered in right-to-left pages, so isolate it as left-to-right. */
  function ltr(text) { return "\u2066" + text + "\u2069"; }

  function dimensions(item) {
    return ltr(item.width.toLocaleString(api.boot.uiLang) + " × " + item.height.toLocaleString(api.boot.uiLang));
  }

  function card(item) {
    var title = api.stripExt(item.name);
    var licence = item.license.key !== "other" ? item.license.name : "";
    var image = h("img", {
      loading: "lazy", decoding: "async", alt: "", src: item.thumb,
      srcset: item.thumb_small !== item.thumb ? item.thumb_small + " 330w, " + item.thumb + " 500w" : null,
      sizes: "(min-width: 600px) 300px, 50vw"
    });
    var badge = item.assessments.indexOf("featured") >= 0
      ? h("span", { class: "badge pic__badge", text: "★", title: t("img_q_featured") }) : null;
    /* The label replaces the button's content for screen readers, so it carries all of it. */
    var label = [title, item.author, licence, dimensions(item)].filter(Boolean).join(", ");
    /* Cropping suits a photograph but cuts the edges off a flag, map or diagram. */
    var whole = item.format === "svg" || item.format === "png";
    var button = h("button", { type: "button", class: whole ? "pic pic--whole" : "pic", "aria-label": label, "data-name": item.name },
      image, badge,
      h("span", { class: "pic__caption", "aria-hidden": "true" },
        h("span", { class: "pic__title", dir: "auto", text: title }),
        h("span", { class: "pic__meta", dir: "auto", text: [item.author, licence].filter(Boolean).join(" · ") })));
    button.addEventListener("click", function () { list.open(item.name); });
    return button;
  }

  /* Each tile takes room in proportion to its shape, so rows fill without cropping much.
     The value is set through the style object: the content security policy bars style attributes. */
  function shape(li, item) {
    var ratio = item.height ? item.width / item.height : 1;
    li.style.setProperty("--ratio", Math.max(0.6, Math.min(2.4, ratio)).toFixed(3));
  }

  function skeleton() {
    var li = h("li", { class: "skeleton", "aria-hidden": "true" });
    li.style.setProperty("--ratio", "1.400");
    return li;
  }

  /* -------------------------------------------------------------- viewer */
  function loadedNames() {
    return Array.prototype.map.call($("img-grid").querySelectorAll(".pic"), function (b) { return b.dataset.name; });
  }

  function updateSteps() {
    var names = loadedNames(), at = names.indexOf(shownName);
    $("iv-steps").hidden = at < 0 || names.length < 2;
    $("iv-prev").disabled = at <= 0;
    $("iv-next").disabled = at < 0 || at >= names.length - 1;
    $("iv-position").textContent = at < 0 ? "" : t("img_of", { n: at + 1, total: names.length });
  }

  function step(by) {
    var names = loadedNames(), at = names.indexOf(shownName);
    if (at >= 0 && names[at + by]) { list.swap(names[at + by]); }
  }

  function show(name) {
    var dlg = $("img-dialog"), image = $("iv-image");
    current = null; shownName = name;
    dlg.classList.remove("is-missing");
    $("iv-title").textContent = t("loading");
    image.removeAttribute("src"); image.hidden = true;
    $("iv-status").textContent = t("loading");
    api.clear($("iv-facts")); $("iv-desc").textContent = ""; $("iv-snippet").value = ""; $("iv-rights").textContent = "";
    $("iv-depicts-row").hidden = true; $("iv-cats-row").hidden = true; $("iv-sizes-row").hidden = true;
    setZoom(false); updateSteps(); updateSave();

    fetch("/api/image/" + encodeURIComponent(name) + "?ui_lang=" + api.boot.uiLang)
      .then(api.okJson).then(function (d) {
        /* A slow answer must not replace the picture the reader has since stepped to. */
        if (!list.isOpen(name)) { return; }
        current = d;
        fill(d);
      }).catch(function () {
        if (!list.isOpen(name)) { return; }
        dlg.classList.add("is-missing");
        $("iv-title").textContent = t("img_missing");
      });
  }

  function display(url) {
    var image = $("iv-image");
    if (image.getAttribute("src") === url) { return; }
    $("iv-status").textContent = t("loading");
    image.hidden = false;
    image.src = url;
  }

  function chips(ul, entries) {
    api.clear(ul);
    entries.forEach(function (entry) {
      var attrs = { href: entry[1], text: entry[0] };
      if (entry[2]) { attrs.target = "_blank"; attrs.rel = "noopener"; } else { attrs["data-nav"] = "1"; }
      ul.appendChild(h("li", {}, h("a", attrs)));
    });
  }

  function fill(d) {
    var title = api.stripExt(d.name), locale = api.boot.uiLang;
    $("iv-title").textContent = title;
    api.setTitle(title);
    $("iv-image").alt = d.description || title;
    display(d.view);
    $("iv-zoom").hidden = !d.large || d.large === d.view;

    var facts = $("iv-facts");
    api.clear(facts);
    api.fact(facts, "img_dimensions", dimensions(d));
    api.fact(facts, "doc_format", d.format.toUpperCase());
    api.fact(facts, "k_size", api.fmtSize(d.size));
    api.fact(facts, "k_license", d.license.name, /^https:/.test(d.license.url) ? d.license.url : "");
    api.fact(facts, "k_author", d.author);
    api.fact(facts, "img_quality", d.assessments.map(function (a) { return t(QUALITY_KEYS[a]); }).join(", "));
    api.fact(facts, "img_taken", d.taken);
    api.fact(facts, "k_uploaded", api.fmtDate(d.uploaded));
    if (d.usage_pages) { api.fact(facts, "k_usage", t("used_n", { n: d.usage_pages.toLocaleString(locale) + (d.usage_pages >= 500 ? "+" : "") })); }
    $("iv-desc").textContent = d.description;

    chips($("iv-depicts"), d.depicts.map(function (x) { return [x.label, list.href({ q: "haswbstatement:P180=" + x.qid })]; }));
    $("iv-depicts-row").hidden = !d.depicts.length;
    chips($("iv-cats"), d.categories.map(function (name) { return [name, list.href({ category: name })]; }));
    $("iv-cats-row").hidden = !d.categories.length;
    chips($("iv-sizes"), d.downloads.map(function (x) { return [ltr(x.width + " × " + x.height), x.url, true]; }));
    $("iv-sizes-row").hidden = !d.downloads.length;

    $("iv-file").href = d.page_url;
    $("iv-download").href = d.url;
    api.showRights(d, $("iv-rights"));
    updateSnippet();
    updateSave();
  }

  function setZoom(on) {
    $("iv-stage").classList.toggle("is-zoomed", on);
    $("iv-zoom").setAttribute("aria-pressed", String(on));
  }

  function snapshot(d) {
    return { kind: "image", name: d.name, author: d.author || "", description: (d.description || "").slice(0, 100),
             license: { name: d.license.name || "", key: d.license.key, url: d.license.url || "" },
             page_url: d.page_url, thumb: d.thumb, poster: d.view, src: d.url, type: d.mime };
  }

  function updateSnippet() {
    if (current) { $("iv-snippet").value = api.buildSnippet(snapshot(current), $("iv-mode").value); }
  }

  function updateSave() {
    var on = !!current && api.inReuse(current.name), button = $("iv-save");
    button.textContent = on ? t("reuse_remove") : t("reuse_add");
    button.setAttribute("aria-pressed", String(on));
    button.disabled = !current;
  }

  /* --------------------------------------------------------------- setup */
  function bind() {
    var dlg = $("img-dialog"), image = $("iv-image");
    image.addEventListener("load", function () { $("iv-status").textContent = ""; });
    image.addEventListener("error", function () {
      if (!image.getAttribute("src")) { return; }
      /* Some large copies cannot be rendered (long animations, for one): show the thumbnail. */
      if (current && image.getAttribute("src") !== current.thumb) { setZoom(false); display(current.thumb); return; }
      $("iv-status").textContent = t("img_view_error");
    });
    dlg.addEventListener("keydown", function (e) {
      if (e.target.closest("input, select, textarea") || e.altKey || e.ctrlKey || e.metaKey) { return; }
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") { return; }
      /* When enlarged, the arrow keys belong to scrolling the picture. */
      if ($("iv-stage").classList.contains("is-zoomed") && e.target === $("iv-stage")) { return; }
      e.preventDefault();
      step((e.key === "ArrowRight") !== (document.documentElement.dir === "rtl") ? 1 : -1);
    });
    $("iv-prev").addEventListener("click", function () { step(-1); });
    $("iv-next").addEventListener("click", function () { step(1); });
    $("iv-zoom").addEventListener("click", function () {
      if (!current) { return; }
      var on = !$("iv-stage").classList.contains("is-zoomed");
      setZoom(on);
      display(on ? current.large : current.view);
    });
    $("iv-mode").addEventListener("change", updateSnippet);
    $("iv-copy").addEventListener("click", function () {
      window.CVEMediaList.copy($("iv-snippet"), function () { api.announce(t("copied")); });
    });
    $("iv-save").addEventListener("click", function () {
      if (!current) { return; }
      api.toggleEntry(snapshot(current));
      updateSave();
    });
  }

  function init(helpers) {
    api = helpers; $ = api.$; h = api.h; t = api.t;
    list = window.CVEMediaList(api, {
      path: "/images", api: "/api/images", prefix: "img", topics: TOPICS,
      fields: ["quality", "format", "size", "orientation", "license", "sort"],
      postFilters: ["orientation", "license"], screenSorts: ["largest", "usage"],
      card: card, decorate: shape, skeleton: skeleton,
      /* A shared link opens the viewer before the grid arrives: add previous and next then. */
      loaded: function () { if (shownName) { updateSteps(); } },
      strings: { scope: "img_scope", fallback: "", announce: "img_announce_n", empty: "img_empty",
                 featured: "img_default_note" },
      dialog: {
        id: "img-dialog", param: "i", closeButton: "iv-close", show: show,
        hidden: function () { current = null; shownName = ""; $("iv-image").removeAttribute("src"); }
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
