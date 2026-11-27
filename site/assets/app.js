/*
  Study site behavior. No libraries.
  Features: tabs with URL hash and localStorage, per-tab table of contents, scrollspy,
  reading progress bar, lesson filter, expand and collapse of Q&A, copy buttons,
  theme switch, back to top, keyboard support, print support.
*/
(function () {
  'use strict';

  var doc = document;
  var root = doc.documentElement;
  var KEY_TAB = 'dsSite.tab';
  var KEY_THEME = 'dsSite.theme';

  function $(id) {
    return doc.getElementById(id);
  }

  function all(selector, ctx) {
    return Array.prototype.slice.call((ctx || doc).querySelectorAll(selector));
  }

  var store = {
    get: function (key) {
      try {
        return window.localStorage.getItem(key);
      } catch (e) {
        return null;
      }
    },
    set: function (key, value) {
      try {
        window.localStorage.setItem(key, value);
      } catch (e) {
        return;
      }
    }
  };

  var tabBtns = all('.tab-btn[data-tab]');
  var tabIds = tabBtns.map(function (b) {
    return b.getAttribute('data-tab');
  });
  var panels = all('.tab-panel');
  var home = $('shell-home');
  var layout = $('shell-layout');
  var toc = $('shell-toc');
  var tocList = $('shell-toc-list');
  var tocToggle = $('shell-toc-toggle');
  var search = $('shell-search');
  var searchFull = $('shell-search-full');
  var statusEl = $('shell-status');
  var emptyEl = $('shell-empty');
  var topBtn = $('shell-top');
  var bar = $('shell-progress-bar');
  var tabbar = doc.querySelector('.tabbar');
  var themeBtn = $('shell-theme');

  var reduceMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  var state = { tab: null, home: false, active: null };
  var tocCache = {};
  var textCache = typeof WeakMap === 'function' ? new WeakMap() : null;

  function barHeight() {
    return tabbar ? tabbar.offsetHeight : 0;
  }

  function currentPanel() {
    return state.tab ? $(state.tab) : null;
  }

  function setHash(id, push) {
    var target = '#' + id;
    if (window.location.hash === target) {
      return;
    }
    try {
      if (push) {
        window.history.pushState(null, '', target);
      } else {
        window.history.replaceState(null, '', target);
      }
    } catch (e) {
      window.location.hash = id;
    }
  }

  /* Theme */
  function effectiveTheme() {
    var set = root.getAttribute('data-theme');
    if (set) {
      return set;
    }
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }

  function paintThemeButton() {
    if (themeBtn) {
      themeBtn.textContent = 'Theme: ' + effectiveTheme();
    }
  }

  var savedTheme = store.get(KEY_THEME);
  if (savedTheme === 'light' || savedTheme === 'dark') {
    root.setAttribute('data-theme', savedTheme);
  }
  paintThemeButton();

  if (themeBtn) {
    themeBtn.addEventListener('click', function () {
      var next = effectiveTheme() === 'dark' ? 'light' : 'dark';
      root.setAttribute('data-theme', next);
      store.set(KEY_THEME, next);
      paintThemeButton();
    });
  }

  /* Table of contents */
  function uniqueId(base) {
    var candidate = base;
    var n = 1;
    while ($(candidate)) {
      n += 1;
      candidate = base + '-' + n;
    }
    return candidate;
  }

  function buildToc(tabId) {
    var cached = tocCache[tabId];
    if (!cached) {
      var panel = $(tabId);
      var heads = all('h2.lesson-title, .lesson h3', panel);
      var key = tabId.replace('tab-', '');
      var rows = [];
      var items = [];
      var group = null;
      var counter = 0;

      heads.forEach(function (h) {
        var isLesson = h.tagName === 'H2';
        var section = isLesson ? h.closest('section') : null;
        var target = isLesson && section && section.id ? section : h;
        if (!target.id) {
          counter += 1;
          target.id = uniqueId('shell-gen-' + key + '-' + counter);
        }
        var link = doc.createElement('a');
        link.href = '#' + target.id;
        link.textContent = h.textContent.replace(/\s+/g, ' ').trim();
        var li = doc.createElement('li');
        li.appendChild(link);

        if (isLesson) {
          li.className = 'toc-group';
          group = { li: li, sub: null, section: section, lessonId: target.id };
          rows.push(li);
          items.push({ head: h, link: link, group: group, lessonId: target.id });
        } else if (group) {
          if (!group.sub) {
            group.sub = doc.createElement('ul');
            group.sub.className = 'toc-sub';
            group.li.appendChild(group.sub);
          }
          group.sub.appendChild(li);
          items.push({ head: h, link: link, group: group, lessonId: group.lessonId });
        } else {
          rows.push(li);
          items.push({ head: h, link: link, group: null, lessonId: target.id });
        }
      });

      cached = { rows: rows, items: items };
      tocCache[tabId] = cached;
    }

    while (tocList.firstChild) {
      tocList.removeChild(tocList.firstChild);
    }
    if (cached.rows.length === 0) {
      var empty = doc.createElement('li');
      empty.className = 'toc-empty';
      empty.textContent = 'No lessons in this tab yet.';
      tocList.appendChild(empty);
    } else {
      cached.rows.forEach(function (li) {
        tocList.appendChild(li);
      });
    }
    state.active = null;
  }

  /* Filter */
  function sectionText(section, full) {
    var cacheKey = full ? 'full' : 'title';
    var store2 = textCache ? textCache.get(section) : null;
    if (store2 && store2[cacheKey] !== undefined) {
      return store2[cacheKey];
    }
    var text;
    if (full) {
      text = section.textContent;
    } else {
      var title = section.querySelector('h2.lesson-title');
      var meta = section.querySelector('.lesson-meta');
      text = (title ? title.textContent : '') + ' ' + (meta ? meta.textContent : '');
    }
    text = text.toLowerCase().replace(/\s+/g, ' ');
    if (textCache) {
      if (!store2) {
        store2 = {};
        textCache.set(section, store2);
      }
      store2[cacheKey] = text;
    }
    return text;
  }

  function lessonSections(panel) {
    return all('.lesson, .refs-block', panel).filter(function (s) {
      return !s.parentElement.closest('.lesson, .refs-block');
    });
  }

  function applyFilter() {
    var panel = currentPanel();
    if (!panel) {
      return;
    }
    var q = search.value.trim().toLowerCase();
    var terms = q ? q.split(/\s+/) : [];
    var full = searchFull.checked;
    var sections = lessonSections(panel);
    var shown = 0;

    sections.forEach(function (s) {
      var ok = true;
      if (terms.length) {
        var text = sectionText(s, full);
        ok = terms.every(function (t) {
          return text.indexOf(t) !== -1;
        });
      }
      s.hidden = !ok;
      if (ok) {
        shown += 1;
      }
    });

    var cached = tocCache[state.tab];
    if (cached) {
      cached.items.forEach(function (it) {
        if (it.group && it.group.section && it.head.tagName === 'H2') {
          it.group.li.hidden = it.group.section.hidden;
        }
      });
    }

    if (sections.length === 0) {
      statusEl.textContent = 'No lessons in this tab yet.';
    } else if (terms.length) {
      statusEl.textContent = 'Showing ' + shown + ' of ' + sections.length + ' lessons.';
    } else {
      statusEl.textContent = sections.length + ' lessons and reference lists in this tab.';
    }
    emptyEl.hidden = !(terms.length && shown === 0);
  }

  var filterTimer = null;
  function onFilterInput() {
    window.clearTimeout(filterTimer);
    filterTimer = window.setTimeout(function () {
      applyFilter();
      update();
    }, 120);
  }

  search.addEventListener('input', onFilterInput);
  searchFull.addEventListener('change', function () {
    applyFilter();
    update();
  });
  search.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && search.value) {
      search.value = '';
      applyFilter();
      update();
    }
  });

  function clearFilter() {
    if (search.value) {
      search.value = '';
    }
    applyFilter();
  }

  /* Tabs and routing */
  function scrollTopNow() {
    window.scrollTo(0, 0);
  }

  function showHome(push) {
    state.tab = null;
    state.home = true;
    state.active = null;
    home.hidden = false;
    layout.hidden = true;
    tabBtns.forEach(function (b, i) {
      b.setAttribute('aria-selected', 'false');
      b.tabIndex = i === 0 ? 0 : -1;
    });
    panels.forEach(function (p) {
      p.hidden = true;
    });
    if (push) {
      setHash('shell-home', true);
    }
    scrollTopNow();
    update();
  }

  function activateTab(id, opts) {
    opts = opts || {};
    if (tabIds.indexOf(id) < 0) {
      id = tabIds[0];
    }
    var changed = state.tab !== id;
    state.tab = id;
    state.home = false;
    home.hidden = true;
    layout.hidden = false;

    tabBtns.forEach(function (b) {
      var on = b.getAttribute('data-tab') === id;
      b.setAttribute('aria-selected', on ? 'true' : 'false');
      b.tabIndex = on ? 0 : -1;
    });
    panels.forEach(function (p) {
      p.hidden = p.id !== id;
    });
    store.set(KEY_TAB, id);

    if (changed) {
      search.value = '';
      toc.classList.remove('open');
      tocToggle.setAttribute('aria-expanded', 'false');
    }
    buildToc(id);
    applyFilter();

    if (opts.push) {
      setHash(id, true);
    } else if (opts.replace) {
      setHash(id, false);
    }
    if (!opts.noScroll) {
      scrollTopNow();
    }
    update();
  }

  function route(hash) {
    var raw = (hash || '').replace(/^#/, '');
    var id = raw;
    try {
      id = decodeURIComponent(raw);
    } catch (e) {
      id = raw;
    }

    if (!id) {
      var saved = store.get(KEY_TAB);
      if (saved && tabIds.indexOf(saved) >= 0) {
        activateTab(saved, { replace: true });
      } else {
        showHome(false);
      }
      return;
    }
    if (id === 'shell-home') {
      showHome(false);
      return;
    }
    if (tabIds.indexOf(id) >= 0) {
      activateTab(id, {});
      return;
    }

    var el = $(id);
    if (!el) {
      route('');
      return;
    }
    var panel = el.closest('.tab-panel');
    if (panel) {
      if (state.tab !== panel.id) {
        activateTab(panel.id, { noScroll: true });
      }
      if (el.closest('[hidden]')) {
        clearFilter();
      }
      var d = el.closest('details');
      while (d) {
        d.open = true;
        d = d.parentElement ? d.parentElement.closest('details') : null;
      }
      window.requestAnimationFrame(function () {
        el.scrollIntoView();
        update();
      });
    } else if (el === home || home.contains(el)) {
      showHome(false);
      window.requestAnimationFrame(function () {
        el.scrollIntoView();
        update();
      });
    }
  }

  tabBtns.forEach(function (btn) {
    btn.addEventListener('click', function () {
      activateTab(btn.getAttribute('data-tab'), { push: true });
    });
  });

  var tablist = $('shell-tabs');
  if (tablist) {
    tablist.addEventListener('keydown', function (e) {
      var idx = tabBtns.indexOf(doc.activeElement);
      if (idx < 0) {
        return;
      }
      var next = -1;
      if (e.key === 'ArrowRight') {
        next = (idx + 1) % tabBtns.length;
      } else if (e.key === 'ArrowLeft') {
        next = (idx + tabBtns.length - 1) % tabBtns.length;
      } else if (e.key === 'Home') {
        next = 0;
      } else if (e.key === 'End') {
        next = tabBtns.length - 1;
      }
      if (next >= 0) {
        e.preventDefault();
        tabBtns[next].focus();
        activateTab(tabBtns[next].getAttribute('data-tab'), { push: true });
      }
    });
  }

  $('shell-home-btn').addEventListener('click', function () {
    showHome(true);
  });
  $('shell-start-btn').addEventListener('click', function () {
    activateTab(tabIds[0], { push: true });
  });

  window.addEventListener('hashchange', function () {
    route(window.location.hash);
  });

  /* TOC toggle on small screens */
  tocToggle.addEventListener('click', function () {
    var open = toc.classList.toggle('open');
    tocToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
  });
  tocList.addEventListener('click', function (e) {
    var a = e.target.closest ? e.target.closest('a') : null;
    if (a && toc.classList.contains('open') && tocToggle.offsetParent !== null) {
      toc.classList.remove('open');
      tocToggle.setAttribute('aria-expanded', 'false');
    }
  });

  /* Expand and collapse Q&A */
  function setAllQa(open) {
    var panel = currentPanel();
    if (!panel) {
      return;
    }
    all('details.qa', panel).forEach(function (d) {
      d.open = open;
    });
  }
  $('shell-expand').addEventListener('click', function () {
    setAllQa(true);
  });
  $('shell-collapse').addEventListener('click', function () {
    setAllQa(false);
  });

  var reopened = [];
  window.addEventListener('beforeprint', function () {
    reopened = [];
    all('details.qa').forEach(function (d) {
      if (!d.open) {
        d.open = true;
        reopened.push(d);
      }
    });
  });
  window.addEventListener('afterprint', function () {
    reopened.forEach(function (d) {
      d.open = false;
    });
    reopened = [];
  });

  /* Copy buttons for code */
  all('pre.code').forEach(function (pre) {
    pre.tabIndex = 0;
    if (pre.parentNode.classList.contains('code-wrap')) {
      return;
    }
    var wrap = doc.createElement('div');
    wrap.className = 'code-wrap';
    pre.parentNode.insertBefore(wrap, pre);
    wrap.appendChild(pre);
    var b = doc.createElement('button');
    b.type = 'button';
    b.className = 'copy-btn';
    b.textContent = 'Copy';
    b.setAttribute('aria-label', 'Copy code to clipboard');
    wrap.appendChild(b);
  });

  function copyText(text, done) {
    function fallback() {
      var ta = doc.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.className = 'sr-copy';
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      doc.body.appendChild(ta);
      ta.select();
      try {
        if (doc.execCommand('copy')) {
          done();
        }
      } catch (e) {
        return;
      } finally {
        doc.body.removeChild(ta);
      }
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, fallback);
    } else {
      fallback();
    }
  }

  doc.addEventListener('click', function (e) {
    var btn = e.target.closest ? e.target.closest('.copy-btn') : null;
    if (!btn) {
      return;
    }
    var pre = btn.parentNode.querySelector('pre');
    copyText(pre.innerText || pre.textContent, function () {
      btn.textContent = 'Copied';
      window.setTimeout(function () {
        btn.textContent = 'Copy';
      }, 1500);
    });
  });

  /* Back to top and keyboard shortcuts */
  topBtn.addEventListener('click', function () {
    window.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' });
  });

  doc.addEventListener('keydown', function (e) {
    if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) {
      return;
    }
    var tag = (e.target && e.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target && e.target.isContentEditable)) {
      return;
    }
    if (!layout.hidden) {
      e.preventDefault();
      search.focus();
      search.select();
    }
  });

  /* Scrollspy, progress and hash sync */
  var ticking = false;
  var hashTimer = null;

  function keepTocLinkVisible(link) {
    if (!toc || toc.scrollHeight <= toc.clientHeight + 4) {
      return;
    }
    var l = link.getBoundingClientRect();
    var t = toc.getBoundingClientRect();
    if (l.top < t.top + 30 || l.bottom > t.bottom - 30) {
      toc.scrollTop += l.top - t.top - toc.clientHeight / 2;
    }
  }

  function updateSpy() {
    var cached = state.tab ? tocCache[state.tab] : null;
    if (!cached) {
      return;
    }
    var limit = barHeight() + 32;
    var current = null;
    for (var i = 0; i < cached.items.length; i += 1) {
      var it = cached.items[i];
      if (it.head.getClientRects().length === 0) {
        continue;
      }
      if (it.head.getBoundingClientRect().top <= limit) {
        current = it;
      } else {
        break;
      }
    }
    if (current === state.active) {
      return;
    }
    if (state.active) {
      state.active.link.removeAttribute('aria-current');
      if (state.active.group) {
        state.active.group.li.classList.remove('is-active');
      }
    }
    state.active = current;
    if (current) {
      current.link.setAttribute('aria-current', 'true');
      if (current.group) {
        current.group.li.classList.add('is-active');
      }
      keepTocLinkVisible(current.link);
    }
    window.clearTimeout(hashTimer);
    hashTimer = window.setTimeout(function () {
      if (state.tab) {
        setHash(current ? current.lessonId : state.tab, false);
      }
    }, 500);
  }

  function updateProgress() {
    var el = state.home ? home : currentPanel();
    if (!el || !bar) {
      return;
    }
    var rect = el.getBoundingClientRect();
    var top = rect.top + window.pageYOffset;
    var total = Math.max(1, rect.height - window.innerHeight);
    var p = (window.pageYOffset - top) / total;
    p = Math.min(1, Math.max(0, p));
    bar.style.transform = 'scaleX(' + p.toFixed(4) + ')';
  }

  function update() {
    updateSpy();
    updateProgress();
    topBtn.classList.toggle('show', window.pageYOffset > 600);
  }

  function onScroll() {
    if (!ticking) {
      ticking = true;
      window.requestAnimationFrame(function () {
        ticking = false;
        update();
      });
    }
  }
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onScroll);

  /* Start */
  route(window.location.hash);
})();
