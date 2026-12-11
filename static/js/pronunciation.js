/* Commons Hub: type a word, hear it. Uses the audio search for Lingua Libre recordings. */
window.CVEWords = (function () {
  "use strict";

  var api, $, h, t;
  var DEFAULT_LANGUAGE = "Q32238";            // Dagbani; any other preset language can be chosen
  var token = 0, abortCtl = null, nextOffset = 0, lastKey = null, loaded = [];

  function params() { return new URLSearchParams(location.search); }
  function word() { return (params().get("q") || "").trim(); }
  function hiding() { return params().get("hide") === "1"; }
  function known(qid) { return api.boot.languages.some(function (l) { return l.qid === qid; }); }
  function langQid() {
    var qid = params().get("lang_qid") || "";
    return known(qid) ? qid : known(DEFAULT_LANGUAGE) ? DEFAULT_LANGUAGE : api.boot.languages[0].qid;
  }
  function language() { return api.boot.languages.filter(function (l) { return l.qid === langQid(); })[0]; }

  function address(q, extra) {
    var u = new URLSearchParams();
    if (params().get("lang_qid")) { u.set("lang_qid", params().get("lang_qid")); }
    if (q) { u.set("q", q); }
    if (hiding()) { u.set("hide", "1"); }
    Object.keys(extra || {}).forEach(function (k) { if (extra[k] === null) { u.delete(k); } else { u.set(k, extra[k]); } });
    var qs = u.toString();
    return "/pronunciation" + (qs ? "?" + qs : "");
  }

  function fmtLength(seconds) { return Math.max(0.1, seconds || 0).toFixed(1) + " s"; }

  function snapshot(item) {
    var best = item.sources[0];
    return { kind: "audio", name: item.name, author: item.author || "", description: (item.description || "").slice(0, 100),
             license: { name: item.license.name || "", key: item.license.key, url: item.license.url || "" },
             page_url: item.page_url, thumb: "", src: best.url, type: best.type };
  }

  /* ----------------------------------------------------------------- rows */
  function row(item, n) {
    var li = h("li", { class: "pr" });
    li._item = item; li._n = n;
    var title = h("span", { class: "pr__title" },
      h("span", { class: "pr__word", dir: "auto", text: item.label }),
      h("span", { class: "pr__mask", text: t("pr_hidden_word", { n: n }) }));
    var reveal = h("button", { type: "button", class: "cdx-button pill pr__reveal", text: t("pr_show_word") });
    reveal.addEventListener("click", function () { li.classList.add("is-shown"); labelRow(li); });

    var player;
    if (item.sources.length) {
      player = h("audio", { controls: "", preload: "none" });
      item.sources.forEach(function (source) { player.appendChild(h("source", { src: source.url, type: source.type })); });
    } else {
      player = h("span", { class: "muted", text: t("au_no_playable") });
    }

    var meta = [t("au_speaker") + ": " + (item.author || "?"), fmtLength(item.duration),
                item.license.key !== "other" ? item.license.name : ""].filter(Boolean).join(" · ");
    var save = h("button", { type: "button", class: "cdx-button pill", "aria-pressed": "false" });
    function syncSave() {
      var on = api.inReuse(item.name);
      save.textContent = on ? t("reuse_remove") : t("reuse_add");
      save.setAttribute("aria-pressed", String(on));
    }
    syncSave();
    if (item.sources.length) {
      save.addEventListener("click", function () { api.toggleEntry(snapshot(item)); syncSave(); });
    } else { save.disabled = true; }
    var file = h("a", { class: "cdx-link", href: item.page_url, target: "_blank", rel: "noopener", text: t("file_page") });

    li.appendChild(h("div", { class: "pr__head" }, title, reveal));
    li.appendChild(player);
    li.appendChild(h("p", { class: "card__meta pr__meta", dir: "auto", text: meta }));
    li.appendChild(h("div", { class: "pr__actions" }, save, file));
    labelRow(li);
    return li;
  }

  /* While the words are hidden, nothing that reads the page may give them away. */
  function labelRow(li) {
    var audio = li.querySelector("audio");
    if (!audio) { return; }
    var secret = hiding() && !li.classList.contains("is-shown");
    audio.setAttribute("aria-label", t("au_play", { name: secret ? t("pr_hidden_word", { n: li._n }) : li._item.label }));
  }

  function applyHide() {
    var grid = $("pr-grid");
    grid.classList.toggle("pr--hide", hiding());
    $("pr-hide").checked = hiding();
    Array.prototype.forEach.call(grid.children, function (li) { if (li._item) { li.classList.remove("is-shown"); labelRow(li); } });
  }

  /* ----------------------------------------------------------------- list */
  function matches(item) { return item.label.normalize("NFC").toLowerCase() === word().normalize("NFC").toLowerCase(); }

  function syncMissing() {
    var q = word(), none = !!q && loaded.length > 0 || (!!q && nextOffset === null);
    var found = loaded.some(matches);
    var show = !!q && none && !found && !$("pr-grid").querySelector(".skeleton");
    $("pr-missing").hidden = !show;
    if (show) { $("pr-missing-text").textContent = t("pr_missing", { word: q, language: language().label }); }
  }

  function load(reset) {
    var grid = $("pr-grid");
    if (reset) {
      nextOffset = 0; loaded = [];
      api.clear(grid);
      $("pr-count").textContent = t("results");
      $("pr-missing").hidden = true;
    }
    $("pr-empty").hidden = true; $("pr-error").hidden = true; $("pr-more").hidden = true;

    var mine = ++token, q = word();
    var u = new URLSearchParams({ kind: "pronunciation", lang_qid: langQid(), ui_lang: api.boot.uiLang });
    /* Search matches whole words, so a plain word also finds the ones that start with it. */
    if (q) { u.set("q", /^[^\s"*:*]+$/.test(q) ? q + "*" : q); } else { u.set("sort", "newest"); }
    if (nextOffset) { u.set("offset", nextOffset); }

    var skeletons = [];
    for (var i = 0; i < 4; i++) { var sk = h("li", { class: "pr skeleton", "aria-hidden": "true" }); skeletons.push(sk); grid.appendChild(sk); }
    if (abortCtl) { abortCtl.abort(); }
    abortCtl = ("AbortController" in window) ? new AbortController() : null;

    fetch("/api/audio?" + u.toString(), abortCtl ? { signal: abortCtl.signal } : {})
      .then(api.okJson).then(function (d) {
        if (mine !== token) { return; }
        skeletons.forEach(function (n) { n.remove(); });
        var items = d.items.slice();
        if (q && !loaded.length) {                    // the exact word first, then the close ones
          items.sort(function (a, b) { return (matches(b) ? 1 : 0) - (matches(a) ? 1 : 0); });
        }
        items.forEach(function (item) { loaded.push(item); grid.appendChild(row(item, loaded.length)); });
        nextOffset = d.next_offset;
        if (d.total_hits !== null && d.total_hits !== undefined) {
          var n = d.total_hits.toLocaleString(api.boot.uiLang);
          $("pr-count").textContent = q ? t("results_n", { n: n }) : t("pr_count_all", { n: n, language: language().label });
        }
        $("pr-more").hidden = d.next_offset === null;
        if (!loaded.length && d.next_offset === null && !q) { $("pr-empty").hidden = false; }
        syncMissing();
        api.announce(loaded.length ? t("au_announce_n", { n: loaded.length }) : t("au_empty"));
      }).catch(function (err) {
        if ((err && err.name === "AbortError") || mine !== token) { return; }
        skeletons.forEach(function (n) { n.remove(); });
        $("pr-error").hidden = false;
        api.announce(t("error_text"));
      });
  }

  function syncControls() {
    var select = $("pr-lang");
    if (!select.options.length) {
      api.boot.languages.forEach(function (l) { select.appendChild(h("option", { value: l.qid, text: l.label })); });
    }
    select.value = langQid();
    $("pr-hide").checked = hiding();
    $("pr-grid").classList.toggle("pr--hide", hiding());
  }

  function route() {
    syncControls();
    $("q").value = word();
    var key = api.boot.uiLang + "|" + langQid() + "|" + word();
    if (key !== lastKey) { lastKey = key; load(true); }
    else { applyHide(); }
  }

  function search(q) {
    history.pushState(null, "", address(q));
    api.setTitle(api.viewTitle());
    route();
    $("pr-count").focus({ preventScroll: true });
  }

  function init(helpers) {
    api = helpers; $ = api.$; h = api.h; t = api.t;
    $("pr-form").addEventListener("submit", function (e) { e.preventDefault(); });
    $("pr-lang").addEventListener("change", function () {
      history.pushState(null, "", address(word(), { lang_qid: $("pr-lang").value }));
      route();
    });
    $("pr-hide").addEventListener("change", function () {
      history.replaceState(null, "", address(word(), { hide: $("pr-hide").checked ? "1" : null }));
      applyHide();
    });
    $("pr-more").addEventListener("click", function () { load(false); });
    $("pr-retry").addEventListener("click", function () { load(false); });
  }

  return { init: init, route: route, search: search, syncReader: function () {}, open: function () {} };
})();
