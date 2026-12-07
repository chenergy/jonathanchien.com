/* The Cule Kids: "New episode" form (/theculekids, behind the dashboard password).
 *
 * Phase 1 publishes nothing by itself. It takes the episode details once and
 * prepares everything each platform needs: artwork cropped and sized per
 * platform, text checked against each platform's limits, a check of the episode
 * file against upload limits, and a Spotify kit to paste into Spotify for
 * Creators (Apple Podcasts reads Spotify's RSS feed, so it follows on its own).
 *
 * Everything runs in this browser. Text fields are kept as a draft in
 * localStorage so a reload doesn't lose them; images and video are never
 * uploaded or stored.
 */
(function () {
  'use strict';

  var DRAFT_KEY = 'ck-episode-draft';

  // Artwork targets. Sizes and limits from each platform's docs (checked Dec 2026).
  var ART = [
    { id: 'square', name: 'Spotify & Apple', note: 'Square episode art, 1400 to 3000 px JPG. Saved as large as your image allows.',
      w: 3000, h: 3000, minW: 1400, maxBytes: null },
    { id: 'youtube', name: 'YouTube thumbnail', note: '1280 × 720 JPG, under 2 MB.',
      w: 1280, h: 720, maxBytes: 2 * 1024 * 1024 },
    { id: 'vertical', name: 'Reels & TikTok cover', note: '1080 × 1920 JPG, under 8 MB. The dotted box is the square Instagram shows on your profile grid.',
      w: 1080, h: 1920, maxBytes: 8 * 1024 * 1024, gridSquare: true },
  ];

  // Text targets. `make` builds the default from the shared fields.
  var TEXTS = [
    { id: 'spotify-title', platform: 'spotify', label: 'Spotify title', max: 200, rows: 1,
      make: function (d) { return d.title; } },
    { id: 'spotify-description', platform: 'spotify', label: 'Spotify description', max: 4000, rows: 6,
      make: function (d) { return d.description; } },
    { id: 'youtube-title', platform: 'youtube', label: 'YouTube title', max: 100, rows: 1,
      make: function (d) { return d.title; } },
    { id: 'youtube-description', platform: 'youtube', label: 'YouTube description', max: 5000, rows: 6,
      make: function (d) { return join([d.description, d.hashtags]); } },
    { id: 'instagram-caption', platform: 'instagram', label: 'Instagram caption', max: 2200, rows: 5,
      make: function (d) { return join([d.title, d.description, d.hashtags]); },
      check: function (v) { return hashtagCount(v) > 30 ? 'Instagram allows at most 30 hashtags.' : null; } },
    { id: 'tiktok-caption', platform: 'tiktok', label: 'TikTok caption', max: 2200, rows: 3,
      make: function (d) { return join([d.title, d.hashtags]); } },
  ];

  // Upload limits for the episode file, per platform.
  var MEDIA_RULES = [
    { platform: 'spotify', name: 'Spotify', check: function (m) {
      if (m.isAudio) return ok('Audio episode. Upload it in Spotify for Creators.');
      return ok('Video episode. Spotify for Creators takes the video directly.');
    } },
    { platform: 'youtube', name: 'YouTube', check: function (m) {
      if (m.isAudio) return warn('YouTube needs a video file.');
      if (m.duration > 15 * 60) return ok('Over 15 minutes, which needs a verified YouTube account (yours likely is).');
      return ok('Fits.');
    } },
    { platform: 'instagram', name: 'Instagram Reels', check: function (m) {
      if (m.isAudio) return warn('Reels need a video file.');
      var issues = [];
      if (m.duration > 15 * 60) issues.push('over the 15 minute limit');
      if (m.duration < 3) issues.push('under the 3 second minimum');
      if (m.size > 300 * 1024 * 1024) issues.push('over the 300 MB limit');
      if (issues.length) return warn('Too long or large for a Reel (' + issues.join(', ') + '). Post a clip instead.');
      if (m.width && m.width > 1920) return warn('Wider than 1920 px; Instagram will reject it. Export at 1080 × 1920.');
      if (m.width && m.height && m.width >= m.height) return warn('Fits, but it is landscape. Reels are 9:16, so it will show with bars.');
      return ok('Fits.');
    } },
    { platform: 'tiktok', name: 'TikTok', check: function (m) {
      if (m.isAudio) return warn('TikTok needs a video file.');
      if (m.duration > 60 * 60) return warn('Over 60 minutes, the most TikTok accepts. Post a clip instead.');
      if (m.duration > 10 * 60) return warn('Over 10 minutes. TikTok allows up to 60 on most accounts, but shorter clips do far better.');
      if (m.width && m.height && m.width >= m.height) return warn('Fits, but it is landscape. TikTok is 9:16, so it will show with bars.');
      return ok('Fits.');
    } },
  ];

  var PLATFORM_NAMES = { spotify: 'Spotify', youtube: 'YouTube', instagram: 'Instagram', tiktok: 'TikTok', apple: 'Apple Podcasts' };

  /* ------------------------------------------------------------ helpers */

  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v == null || v === false) return;
      if (k === 'text') node.textContent = v;
      else if (k === 'class') node.className = v;
      else node.setAttribute(k, v === true ? '' : v);
    });
    [].concat(children || []).forEach(function (c) {
      if (c == null || c === false) return;
      node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    });
    return node;
  }
  function $(id) { return document.getElementById(id); }
  function join(parts) { return parts.map(function (p) { return (p || '').trim(); }).filter(Boolean).join('\n\n'); }
  function hashtagCount(s) { return ((s || '').match(/(^|\s)#[^\s#]+/g) || []).length; }
  function ok(text) { return { level: 'ok', text: text }; }
  function warn(text) { return { level: 'warn', text: text }; }
  function bytes(n) {
    if (n >= 1024 * 1024 * 1024) return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB';
    if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
    return Math.round(n / 1024) + ' KB';
  }
  function clock(sec) {
    sec = Math.round(sec || 0);
    var h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60;
    return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(2, '0');
  }
  // Text length the way the platforms count it (characters, not UTF-16 units).
  function len(s) { return Array.from(s || '').length; }

  function copyText(text, button) {
    var done = function () {
      var was = button.textContent;
      button.textContent = 'Copied';
      setTimeout(function () { button.textContent = was; }, 1200);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, function () { fallbackCopy(text); done(); });
    } else { fallbackCopy(text); done(); }
  }
  function fallbackCopy(text) {
    var ta = el('textarea', { class: 'visually-hidden' });
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch (e) {}
    ta.remove();
  }

  function slugBase() {
    var n = $('pub-number').value;
    return 'theculekids' + (n ? '-ep' + n : '');
  }

  /* ------------------------------------------------------------- state */

  var state = {
    overrides: {},       // text id -> edited value (absent = follow the shared fields)
    crops: {},           // art id -> { zoom, fx, fy }
    sources: {},         // art id -> HTMLImageElement used for that target (only when swapped)
    mainImage: null,     // HTMLImageElement
    media: null,         // { name, size, duration, width, height, isAudio }
  };
  ART.forEach(function (a) { state.crops[a.id] = { zoom: 1, fx: 0.5, fy: 0.5 }; });

  function shared() {
    return {
      number: $('pub-number').value.trim(),
      season: $('pub-season').value.trim(),
      title: $('pub-title').value,
      description: $('pub-description').value,
      hashtags: $('pub-hashtags').value,
      explicit: $('pub-explicit').checked,
    };
  }
  function textValue(t) {
    return Object.prototype.hasOwnProperty.call(state.overrides, t.id) ? state.overrides[t.id] : t.make(shared());
  }

  /* ------------------------------------------------------------- draft */

  var saveTimer = null;
  function saveDraft() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(function () {
      try {
        localStorage.setItem(DRAFT_KEY, JSON.stringify({ fields: shared(), overrides: state.overrides, crops: state.crops }));
        $('pub-saved').textContent = 'Draft saved in this browser.';
      } catch (e) { $('pub-saved').textContent = "Couldn't save the draft in this browser."; }
    }, 400);
  }
  function loadDraft() {
    var d;
    try { d = JSON.parse(localStorage.getItem(DRAFT_KEY)); } catch (e) { d = null; }
    if (!d) return;
    var f = d.fields || {};
    $('pub-number').value = f.number || '';
    $('pub-season').value = f.season || '';
    $('pub-title').value = f.title || '';
    $('pub-description').value = f.description || '';
    $('pub-hashtags').value = f.hashtags || '';
    $('pub-explicit').checked = !!f.explicit;
    state.overrides = d.overrides || {};
    Object.keys(d.crops || {}).forEach(function (k) { if (state.crops[k]) state.crops[k] = d.crops[k]; });
    $('pub-saved').textContent = 'Draft restored from this browser.';
  }

  /* ------------------------------------------------------------- media */

  function readMedia(file) {
    var url = URL.createObjectURL(file);
    var isAudio = /^audio\//.test(file.type) || /\.(mp3|m4a|wav|aac|flac|ogg)$/i.test(file.name);
    var tag = document.createElement(isAudio ? 'audio' : 'video');
    tag.preload = 'metadata';
    return new Promise(function (resolve) {
      var finish = function (meta) { URL.revokeObjectURL(url); resolve(meta); };
      tag.onloadedmetadata = function () {
        finish({ name: file.name, size: file.size, duration: tag.duration, isAudio: isAudio || !tag.videoWidth,
                 width: tag.videoWidth || 0, height: tag.videoHeight || 0 });
      };
      tag.onerror = function () {
        finish({ name: file.name, size: file.size, duration: 0, isAudio: isAudio, width: 0, height: 0, unreadable: true });
      };
      tag.src = url;
    });
  }

  function renderMedia() {
    var host = $('pub-media-report');
    host.replaceChildren();
    var m = state.media;
    if (!m) return;
    var facts = [bytes(m.size)];
    if (m.duration) facts.push(clock(m.duration));
    if (m.width) facts.push(m.width + ' × ' + m.height);
    facts.push(m.isAudio ? 'audio' : 'video');
    $('pub-media-name').textContent = m.name + ' · ' + facts.join(' · ');
    if (m.unreadable) {
      host.appendChild(el('p', { class: 'ck-msg', text: "This browser couldn't read the file's length or size, so the checks below are skipped. It may still upload fine." }));
      return;
    }
    host.appendChild(el('ul', { class: 'ck-checks' }, MEDIA_RULES.map(function (r) {
      var res = r.check(m);
      return el('li', { class: 'is-' + res.level, 'data-platform': r.platform }, [
        el('span', { class: 'ck-tag', text: r.name }),
        el('span', { text: res.text }),
      ]);
    })));
  }

  /* --------------------------------------------------------------- art */

  function loadImage(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error("Couldn't read that image.")); };
      img.src = url;
    });
  }

  // Draw `img` into a w × h canvas with cover-fit, zoom and focus point.
  function drawCrop(canvas, img, w, h, crop) {
    canvas.width = w;
    canvas.height = h;
    var ctx = canvas.getContext('2d');
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, w, h);
    var scale = Math.max(w / img.naturalWidth, h / img.naturalHeight) * crop.zoom;
    var dw = img.naturalWidth * scale, dh = img.naturalHeight * scale;
    var dx = -(dw - w) * crop.fx, dy = -(dh - h) * crop.fy;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, dx, dy, dw, dh);
  }

  // Output size. Square art scales between Apple's 1400 and 3000 px so a smaller
  // source isn't blown up past what it has; the others are fixed sizes.
  function sizeFor(a, img, crop) {
    if (!a.minW || !img) return { w: a.w, h: a.h };
    var native = Math.floor(Math.min(img.naturalWidth, img.naturalHeight) / crop.zoom);
    var side = Math.max(a.minW, Math.min(a.w, native));
    return { w: side, h: side };
  }

  function sourceFor(a) { return state.sources[a.id] || state.mainImage; }

  function renderCrops() {
    var host = $('pub-crops');
    host.replaceChildren.apply(host, ART.map(function (a) {
      var crop = state.crops[a.id];
      var preview = el('canvas', { class: 'ck-crop-canvas', role: 'img', 'aria-label': a.name + ' preview' });
      var frame = el('div', { class: 'ck-crop-frame' + (a.h > a.w ? ' is-tall' : ''), style: 'aspect-ratio:' + a.w + '/' + a.h }, [
        preview,
        a.gridSquare ? el('div', { class: 'ck-crop-grid', title: 'Profile grid crop' }) : null,
        el('div', { class: 'ck-crop-empty', text: 'Choose a thumbnail above' }),
      ]);
      var warnLine = el('p', { class: 'ck-crop-warn' });
      var sizeLine = el('p', { class: 'ck-crop-size' });
      var swap = el('input', { type: 'file', accept: 'image/*', class: 'visually-hidden', id: 'pub-swap-' + a.id });

      function slider(label, key, min, max, step) {
        var input = el('input', { type: 'range', min: min, max: max, step: step, value: crop[key] });
        input.addEventListener('input', function () { crop[key] = +input.value; draw(); saveDraft(); if (a.minW) renderKit(); });
        return el('label', { class: 'ck-slider' }, [el('span', { text: label }), input]);
      }

      function draw() {
        var img = sourceFor(a);
        frame.classList.toggle('has-image', !!img);
        if (!img) { warnLine.textContent = ''; sizeLine.textContent = ''; return; }
        // Preview at a fraction of full size; downloads render at full size.
        var pw = Math.min(a.w, 640), ph = Math.round(pw * a.h / a.w);
        drawCrop(preview, img, pw, ph, crop);
        var out = sizeFor(a, img, crop);
        var fitScale = Math.max(out.w / img.naturalWidth, out.h / img.naturalHeight) * crop.zoom;
        warnLine.textContent = fitScale > 1.05
          ? 'This image is ' + img.naturalWidth + ' × ' + img.naturalHeight + ', so it is enlarged to fill ' + out.w + ' × ' + out.h + ' and may look soft.'
          : '';
        sizeLine.textContent = 'Saves as ' + out.w + ' × ' + out.h + '.';
      }

      var download = el('button', { type: 'button', class: 'ck-btn', text: 'Download' });
      download.addEventListener('click', function () {
        var img = sourceFor(a);
        if (!img) return;
        download.disabled = true;
        exportJpeg(a, img, crop).then(function (blob) {
          saveBlob(blob, slugBase() + '-' + a.id + '.jpg');
        }).finally(function () { download.disabled = false; });
      });

      swap.addEventListener('change', function () {
        var f = swap.files[0];
        if (!f) return;
        loadImage(f).then(function (img) { state.sources[a.id] = img; draw(); renderKit(); }, alertMsg);
      });
      var reset = el('button', { type: 'button', class: 'ck-btn ck-btn-quiet', text: 'Recenter' });
      reset.addEventListener('click', function () {
        crop.zoom = 1; crop.fx = 0.5; crop.fy = 0.5;
        renderCrops();
        saveDraft();
      });

      var card = el('div', { class: 'ck-crop' }, [
        el('div', { class: 'ck-crop-head' }, [el('strong', { text: a.name }), el('span', { class: 'ck-sub', text: a.note })]),
        frame,
        sizeLine,
        warnLine,
        el('div', { class: 'ck-sliders' }, [
          slider('Zoom', 'zoom', 1, 3, 0.01),
          slider('Left / right', 'fx', 0, 1, 0.005),
          slider('Up / down', 'fy', 0, 1, 0.005),
        ]),
        el('div', { class: 'ck-crop-actions' }, [
          download,
          el('label', { class: 'ck-btn ck-btn-quiet', for: swap.id, text: 'Use a different image' }),
          swap,
          reset,
        ]),
      ]);
      draw();
      return card;
    }));
  }

  // Full-size JPEG, stepping quality down until it fits the platform's size cap.
  function exportJpeg(a, img, crop) {
    var canvas = document.createElement('canvas');
    var out = sizeFor(a, img, crop);
    drawCrop(canvas, img, out.w, out.h, crop);
    var qualities = [0.92, 0.85, 0.78, 0.7, 0.6, 0.5];
    function attempt(i) {
      return new Promise(function (resolve) { canvas.toBlob(resolve, 'image/jpeg', qualities[i]); })
        .then(function (blob) {
          if (!a.maxBytes || blob.size <= a.maxBytes || i === qualities.length - 1) return blob;
          return attempt(i + 1);
        });
    }
    return attempt(0);
  }

  function saveBlob(blob, name) {
    var url = URL.createObjectURL(blob);
    var a = el('a', { href: url, download: name });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  }

  function alertMsg(err) { $('pub-art-name').textContent = err.message || String(err); }

  /* -------------------------------------------------------------- text */

  var textNodes = {};
  function renderTexts() {
    var host = $('pub-texts');
    host.replaceChildren.apply(host, TEXTS.map(function (t) {
      var id = 'pub-t-' + t.id;
      var input = t.rows > 1 ? el('textarea', { id: id, rows: t.rows }) : el('input', { id: id, type: 'text' });
      var count = el('span', { class: 'ck-count' });
      var note = el('span', { class: 'ck-count-note' });
      var reset = el('button', { type: 'button', class: 'ck-link', text: 'Reset' });
      var copy = el('button', { type: 'button', class: 'ck-link', text: 'Copy' });
      input.addEventListener('input', function () {
        state.overrides[t.id] = input.value;
        refreshText(t);
        renderKit();
        saveDraft();
      });
      reset.addEventListener('click', function () {
        delete state.overrides[t.id];
        refreshText(t);
        renderKit();
        saveDraft();
      });
      copy.addEventListener('click', function () { copyText(input.value, copy); });
      textNodes[t.id] = { input: input, count: count, note: note, reset: reset };
      var block = el('div', { class: 'ck-text', 'data-platform': t.platform }, [
        el('div', { class: 'ck-text-head' }, [
          el('label', { for: id }, [el('span', { class: 'ck-tag', text: PLATFORM_NAMES[t.platform] }), ' ', t.label.replace(PLATFORM_NAMES[t.platform] + ' ', '')]),
          el('span', { class: 'ck-text-tools' }, [count, reset, copy]),
        ]),
        input,
        note,
      ]);
      refreshText(t);
      return block;
    }));
  }

  function refreshText(t) {
    var n = textNodes[t.id];
    if (!n) return;
    var v = textValue(t);
    if (n.input.value !== v && document.activeElement !== n.input) n.input.value = v;
    var length = len(n.input.value);
    n.count.textContent = length + ' / ' + t.max;
    var problem = length > t.max ? 'Too long by ' + (length - t.max) + '.' : (t.check && t.check(n.input.value));
    n.count.classList.toggle('is-over', length > t.max);
    n.note.textContent = problem || '';
    n.reset.hidden = !Object.prototype.hasOwnProperty.call(state.overrides, t.id);
  }
  function refreshAllText() { TEXTS.forEach(refreshText); }

  /* --------------------------------------------------------------- kit */

  function renderKit() {
    var d = shared();
    var title = textValue(TEXTS[0]);
    var desc = textValue(TEXTS[1]);
    var square = ART[0];
    var img = sourceFor(square);

    function row(label, value, empty) {
      var btn = el('button', { type: 'button', class: 'ck-link', text: 'Copy', disabled: !value });
      btn.addEventListener('click', function () { copyText(value, btn); });
      return el('div', { class: 'ck-kit-row' }, [
        el('div', { class: 'ck-kit-label', text: label }),
        el('div', { class: 'ck-kit-value' + (value ? '' : ' is-empty'), text: value || empty || '—' }),
        btn,
      ]);
    }

    var coverSize = img ? sizeFor(square, img, state.crops[square.id]) : null;
    var cover = el('button', { type: 'button', class: 'ck-btn', disabled: !img,
      text: 'Download cover' + (coverSize ? ' (' + coverSize.w + ' × ' + coverSize.h + ')' : '') });
    cover.addEventListener('click', function () {
      cover.disabled = true;
      exportJpeg(square, img, state.crops[square.id]).then(function (blob) {
        saveBlob(blob, slugBase() + '-' + square.id + '.jpg');
      }).finally(function () { cover.disabled = false; });
    });

    var missing = [];
    if (!d.title.trim()) missing.push('a title');
    if (!d.number) missing.push('an episode number');
    if (!img) missing.push('a thumbnail');
    if (!state.media) missing.push('the episode file');

    $('pub-kit').replaceChildren.apply($('pub-kit'), [
      el('ol', { class: 'ck-kit-steps' }, [
        el('li', null, ['Open ', el('a', { href: 'https://creators.spotify.com/', target: '_blank', rel: 'noopener noreferrer', text: 'Spotify for Creators ↗' }), ' and start a new episode.']),
        el('li', { text: 'Upload ' + (state.media ? state.media.name : 'the episode file') + '.' }),
        el('li', { text: 'Paste the details below, and set the cover image from the downloaded file.' }),
        el('li', { text: 'Publish. Apple Podcasts picks it up from the feed, usually within a few hours.' }),
      ]),
      el('div', { class: 'ck-kit-rows' }, [
        row('Title', title),
        row('Description', desc),
        row('Episode number', d.number),
        row('Season', d.season, 'none'),
        row('Explicit', d.explicit ? 'Yes' : 'No'),
      ]),
      el('div', { class: 'ck-crop-actions' }, [cover]),
      missing.length ? el('p', { class: 'ck-msg', text: 'Still missing: ' + missing.join(', ') + '.' }) : null,
    ].filter(Boolean));
  }

  /* -------------------------------------------------------------- view */

  function setView(view) {
    document.querySelectorAll('.ck-views [data-view]').forEach(function (b) {
      b.setAttribute('aria-pressed', String(b.getAttribute('data-view') === view));
    });
    $('ck-view-stats').hidden = view !== 'stats';
    $('ck-view-publish').hidden = view !== 'publish';
    $('ck-refresh').hidden = view !== 'stats';
    $('ck-updated').hidden = view !== 'stats';
    try { sessionStorage.setItem('ck-view', view); } catch (e) {}
  }

  /* -------------------------------------------------------------- init */

  function init() {
    var form = $('ck-pub-form');
    if (!form) return;
    loadDraft();
    renderTexts();
    renderCrops();
    renderKit();

    form.addEventListener('submit', function (e) { e.preventDefault(); });
    ['pub-number', 'pub-season', 'pub-title', 'pub-description', 'pub-hashtags', 'pub-explicit'].forEach(function (id) {
      $(id).addEventListener('input', function () { refreshAllText(); renderKit(); saveDraft(); });
      $(id).addEventListener('change', function () { refreshAllText(); renderKit(); saveDraft(); });
    });

    $('pub-media').addEventListener('change', function () {
      var f = $('pub-media').files[0];
      if (!f) return;
      $('pub-media-name').textContent = 'Reading ' + f.name + '…';
      readMedia(f).then(function (m) { state.media = m; renderMedia(); renderKit(); });
    });

    $('pub-art').addEventListener('change', function () {
      var f = $('pub-art').files[0];
      if (!f) return;
      loadImage(f).then(function (img) {
        state.mainImage = img;
        $('pub-art-name').textContent = f.name + ' · ' + img.naturalWidth + ' × ' + img.naturalHeight;
        renderCrops();
        renderKit();
      }, alertMsg);
    });

    $('pub-clear').addEventListener('click', function () {
      try { localStorage.removeItem(DRAFT_KEY); } catch (e) {}
      form.reset();
      state.overrides = {};
      state.sources = {};
      state.mainImage = null;
      state.media = null;
      ART.forEach(function (a) { state.crops[a.id] = { zoom: 1, fx: 0.5, fy: 0.5 }; });
      $('pub-media-name').textContent = 'No file chosen';
      $('pub-art-name').textContent = 'Choose a thumbnail to crop it for each platform.';
      $('pub-media-report').replaceChildren();
      $('pub-saved').textContent = 'Draft cleared.';
      renderTexts();
      renderCrops();
      renderKit();
    });

    document.querySelectorAll('.ck-views [data-view]').forEach(function (b) {
      b.addEventListener('click', function () { setView(b.getAttribute('data-view')); });
    });
    var saved = null;
    try { saved = sessionStorage.getItem('ck-view'); } catch (e) {}
    setView(saved === 'publish' ? 'publish' : 'stats');
  }

  init();
})();
