/* Commons Hub: audio results with players, and the details panel. List handling is in medialist.js. */
window.CVEAudio = (function () {
  "use strict";

  var api, $, h, t, list;
  var TOPICS = [["au_k_pronunciation", { kind: "pronunciation" }], ["au_k_spoken", { kind: "spoken" }],
                ["au_k_music", { kind: "music" }], ["au_topic_birds", { q: "bird song" }],
                ["au_topic_speeches", { q: "speech" }], ["au_topic_nature", { q: "rain" }]];
  var current = null;

  function fmtLength(seconds) {
    var s = Math.max(1, Math.round(seconds || 0)), m = Math.floor(s / 60), rest = s % 60;
    if (m >= 60) { return Math.floor(m / 60) + ":" + ("0" + (m % 60)).slice(-2) + ":" + ("0" + rest).slice(-2); }
    return m + ":" + ("0" + rest).slice(-2);
  }

  /* Sources are added only when the list or panel shows a file; nothing downloads until play. */
  function setSources(audio, item) {
    api.clear(audio);
    item.sources.forEach(function (source) {
      audio.appendChild(h("source", { src: source.url, type: source.type }));
    });
    audio.load();
  }

  function card(item) {
    var meta = [fmtLength(item.duration), item.author,
                item.languages.map(function (l) { return l.label; }).slice(0, 2).join(", "),
                item.license.key !== "other" ? item.license.name : ""].filter(Boolean).join(" · ");
    var open = h("button", { type: "button", class: "au__open" },
      h("span", { class: "card__title", dir: "auto", text: item.label }),
      h("span", { class: "card__meta", dir: "auto", text: meta }));
    open.addEventListener("click", function () { list.open(item.name); });

    var player = null;
    if (item.sources.length) {
      player = h("audio", { controls: "", preload: "none", "aria-label": t("au_play", { name: item.label }) });
      item.sources.forEach(function (source) { player.appendChild(h("source", { src: source.url, type: source.type })); });
    } else {
      player = h("span", { class: "muted", text: t("au_no_playable") });
    }

    var match = null;
    /* A pronunciation's description is boilerplate, so its matches add nothing. */
    if (!item.pronunciation && item.match && item.match.length) {
      match = h("span", { class: "doc__match", dir: "auto" });
      item.match.forEach(function (part) {
        match.appendChild(part.hit ? h("mark", { text: part.t }) : document.createTextNode(part.t));
      });
    }
    return h("div", { class: "au" }, open, player, match);
  }

  function skeleton() { return h("li", { class: "au skeleton", "aria-hidden": "true" }); }

  /* ------------------------------------------------------------- details */
  function show(name) {
    var dlg = $("au-dialog"), audio = $("ad-audio");
    current = null;
    pauseAll(null);
    dlg.classList.remove("is-missing");
    $("ad-title").textContent = t("loading");
    api.clear(audio); audio.load();
    api.clear($("ad-facts")); $("ad-desc").textContent = ""; $("ad-snippet").value = "";
    $("ad-rights").textContent = ""; $("ad-cats-row").hidden = true; $("ad-status").hidden = true;
    updateSave();

    fetch("/api/audio/" + encodeURIComponent(name) + "?ui_lang=" + api.boot.uiLang)
      .then(api.okJson).then(function (d) {
        if (!list.isOpen(name)) { return; }
        current = d;
        fill(d);
      }).catch(function () {
        if (!list.isOpen(name)) { return; }
        dlg.classList.add("is-missing");
        $("ad-title").textContent = t("au_missing");
      });
  }

  function fill(d) {
    $("ad-title").textContent = d.label;
    api.setTitle(d.label);
    setSources($("ad-audio"), d);
    $("ad-status").hidden = d.sources.length > 0;
    $("ad-status").textContent = t("au_no_playable");

    var facts = $("ad-facts");
    api.clear(facts);
    api.fact(facts, "k_duration", fmtLength(d.duration));
    api.fact(facts, "k_size", api.fmtSize(d.size));
    api.fact(facts, "k_license", d.license.name, /^https:/.test(d.license.url) ? d.license.url : "");
    api.fact(facts, d.pronunciation ? "au_speaker" : "k_author", d.author);
    api.fact(facts, "doc_language", d.languages.map(function (l) { return l.label; }).join(", "));
    api.fact(facts, "k_uploaded", api.fmtDate(d.uploaded));
    if (d.usage_pages) { api.fact(facts, "k_usage", t("used_n", { n: d.usage_pages + (d.usage_pages >= 500 ? "+" : "") })); }
    $("ad-desc").textContent = d.description;

    var cats = $("ad-cats");
    api.clear(cats);
    d.categories.forEach(function (name) {
      cats.appendChild(h("li", {}, h("a", { href: list.href({ category: name }), "data-nav": "1", text: name })));
    });
    $("ad-cats-row").hidden = !d.categories.length;

    $("ad-file").href = d.page_url;
    $("ad-download").href = d.url;
    api.showRights(d, $("ad-rights"));
    updateSnippet();
    updateSave();
  }

  function snapshot(d) {
    var best = d.sources[0];
    return { kind: "audio", name: d.name, author: d.author || "", description: (d.description || "").slice(0, 100),
             license: { name: d.license.name || "", key: d.license.key, url: d.license.url || "" },
             page_url: d.page_url, thumb: "", src: best ? best.url : d.url, type: best ? best.type : d.mime };
  }

  function updateSnippet() {
    if (current) { $("ad-snippet").value = api.buildSnippet(snapshot(current), $("ad-mode").value); }
  }

  function updateSave() {
    var on = !!current && api.inReuse(current.name), button = $("ad-save");
    button.textContent = on ? t("reuse_remove") : t("reuse_add");
    button.setAttribute("aria-pressed", String(on));
    button.disabled = !current;
  }

  /* One recording at a time. */
  function pauseAll(except) {
    document.querySelectorAll("audio").forEach(function (other) { if (other !== except) { other.pause(); } });
  }

  function init(helpers) {
    api = helpers; $ = api.$; h = api.h; t = api.t;
    list = window.CVEMediaList(api, {
      path: "/audio", api: "/api/audio", prefix: "au", topics: TOPICS,
      fields: ["kind", "lang_qid", "length", "license", "sort"], postFilters: ["length", "license"],
      screenSorts: ["duration", "usage"], card: card, skeleton: skeleton,
      strings: { scope: "au_scope", fallback: "au_lang_fallback", announce: "au_announce_n", empty: "au_empty" },
      dialog: {
        id: "au-dialog", param: "a", closeButton: "ad-close", show: show,
        hidden: function () { current = null; $("ad-audio").pause(); }
      }
    });
    document.addEventListener("play", function (e) { if (e.target.tagName === "AUDIO") { pauseAll(e.target); } }, true);
    /* Leaving the list (or reloading it) must not leave a recording playing out of sight. */
    window.addEventListener("popstate", function () { pauseAll(null); });
    document.addEventListener("click", function (e) { if (e.target.closest("a[data-nav]")) { pauseAll(null); } }, true);
    $("ad-mode").addEventListener("change", updateSnippet);
    $("ad-copy").addEventListener("click", function () {
      window.CVEMediaList.copy($("ad-snippet"), function () { api.announce(t("copied")); });
    });
    $("ad-save").addEventListener("click", function () {
      if (!current) { return; }
      api.toggleEntry(snapshot(current));
      updateSave();
    });
  }

  return {
    init: init,
    route: function () { list.route(); },
    search: function (q) { list.search(q); },
    open: function (name) { list.open(name); },
    syncReader: function () { list.syncDialog(); }
  };
})();
