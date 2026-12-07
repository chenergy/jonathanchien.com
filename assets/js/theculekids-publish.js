/* The Cule Kids: "New post" form (/theculekids, behind the dashboard password).
 *
 * Two kinds of post, each with its own fields, checks, artwork and platforms:
 *   - Full episode: Spotify (Apple Podcasts reads Spotify's RSS feed) and YouTube.
 *   - Short video: YouTube Shorts, Instagram Reels and TikTok.
 *
 * Everything lands as a draft or private upload; nothing here makes a post
 * public. This phase uploads nothing itself: it prepares artwork, text and
 * file checks, and gives draft steps for each platform.
 *
 * Everything runs in this browser. Text fields are kept as a draft in
 * localStorage (one per kind) so a reload doesn't lose them; images and video
 * are never uploaded or stored.
 */
(function () {
  'use strict';

  var DRAFT_PREFIX = 'ck-post-draft-';
  var MODE_KEY = 'ck-post-mode';

  /* ------------------------------------------------- platform rules */
  // Sizes and limits from each platform's docs (checked Dec 2026).

  var ART = {
    square: { id: 'square', name: 'Spotify & Apple', note: 'Square episode art, 1400 to 3000 px JPG. Saved as large as your image allows.',
      w: 3000, h: 3000, minW: 1400, maxBytes: null, dl: 'Download cover' },
    youtube: { id: 'youtube', name: 'YouTube thumbnail', note: '1280 × 720 JPG, under 2 MB.',
      w: 1280, h: 720, maxBytes: 2 * 1024 * 1024, dl: 'Download thumbnail' },
    vertical: { id: 'vertical', name: 'Reels & TikTok cover', note: '1080 × 1920 JPG, under 8 MB. The dotted box is the square Instagram shows on your profile grid. YouTube Shorts covers are picked in the YouTube app.',
      w: 1080, h: 1920, maxBytes: 8 * 1024 * 1024, gridSquare: true, dl: 'Download cover' },
  };

  function fullEpisodeLine(d) { return d.number ? 'Full episode: Ep ' + d.number + ' of The Cule Kids, on Spotify, Apple Podcasts and YouTube.' : ''; }

  var TEXTS = {
    'spotify-title': { platform: 'spotify', label: 'title', max: 200, rows: 1,
      make: function (d) { return d.title; } },
    'spotify-description': { platform: 'spotify', label: 'description', max: 4000, rows: 6,
      make: function (d) { return d.description; } },
    'youtube-title': { platform: 'youtube', label: 'title', max: 100, rows: 1,
      make: function (d) { return d.title; } },
    'youtube-description': { platform: 'youtube', label: 'description', max: 5000, rows: 6,
      make: function (d) { return join([d.description, d.hashtags]); } },
    'shorts-title': { platform: 'youtube', name: 'YouTube Shorts', label: 'title', max: 100, rows: 1,
      make: function (d) { return d.title; } },
    'shorts-description': { platform: 'youtube', name: 'YouTube Shorts', label: 'description', max: 5000, rows: 4,
      make: function (d) { return join([d.description, fullEpisodeLine(d), d.hashtags]); } },
    'instagram-caption': { platform: 'instagram', label: 'caption', max: 2200, rows: 4,
      make: function (d) { return join([d.description, fullEpisodeLine(d), d.hashtags]); },
      check: function (v) { return hashtagCount(v) > 30 ? 'Instagram allows at most 30 hashtags.' : null; } },
    'tiktok-caption': { platform: 'tiktok', label: 'caption', max: 2200, rows: 4,
      make: function (d) { return join([d.description, fullEpisodeLine(d), d.hashtags]); } },
  };

  function isLandscape(m) { return m.width && m.height && m.width > m.height; }

  var MEDIA_RULES = {
    spotify: { platform: 'spotify', name: 'Spotify', check: function (m) {
      return ok(m.isAudio ? 'Audio episode. Fits.' : 'Video episode. Spotify for Creators takes the video directly.');
    } },
    youtube: { platform: 'youtube', name: 'YouTube', check: function (m) {
      if (m.isAudio) return warn('YouTube needs a video file. Skip YouTube or export a video version.');
      if (!isLandscape(m) && m.duration <= 180) return warn('Vertical or square and under 3 minutes, so YouTube would post it as a Short. Use a 16:9 export for the full episode.');
      if (m.duration > 15 * 60) return ok('Over 15 minutes, which needs a verified YouTube account (yours likely is).');
      return ok('Fits.');
    } },
    shorts: { platform: 'youtube', name: 'YouTube Shorts', check: function (m) {
      if (m.isAudio) return warn('Shorts need a video file.');
      if (isLandscape(m)) return warn('Landscape, so YouTube would post it as a regular video, not a Short. Export it vertical (9:16) or square.');
      if (m.duration > 180) return warn('Over 3 minutes, so YouTube would post it as a regular video, not a Short.');
      return ok('Fits as a Short.');
    } },
    reels: { platform: 'instagram', name: 'Instagram Reels', check: function (m) {
      if (m.isAudio) return warn('Reels need a video file.');
      var issues = [];
      if (m.duration > 15 * 60) issues.push('over the 15 minute limit');
      if (m.duration < 3) issues.push('under the 3 second minimum');
      if (m.size > 300 * 1024 * 1024) issues.push('over the 300 MB limit');
      if (issues.length) return warn('Too long or large for a Reel (' + issues.join(', ') + ').');
      if (m.width && m.width > 1920) return warn('Wider than 1920 px, which Instagram rejects. Export at 1080 × 1920.');
      if (isLandscape(m)) return warn('Fits, but it is landscape. Reels are 9:16, so it will show with bars.');
      return ok('Fits.');
    } },
    tiktok: { platform: 'tiktok', name: 'TikTok', check: function (m) {
      if (m.isAudio) return warn('TikTok needs a video file.');
      if (m.duration > 60 * 60) return warn('Over 60 minutes, the most TikTok accepts.');
      if (m.duration > 10 * 60) return warn('Over 10 minutes. TikTok allows up to 60 on most accounts, but short clips do far better.');
      if (isLandscape(m)) return warn('Fits, but it is landscape. TikTok is 9:16, so it will show with bars.');
      return ok('Fits.');
    } },
  };

  /* Draft destinations. `how` says how it lands as a draft; `steps` is what to
     do until automatic uploads are set up; `texts` and `art` are shown with
     copy and download buttons. */
  var DESTS = {
    spotify: { platform: 'spotify', name: 'Spotify', how: 'Draft in Spotify for Creators. Spotify has no upload API, so this one is always by hand.',
      link: { label: 'Spotify for Creators', url: 'https://creators.spotify.com/' },
      steps: function (c) { return ['Start a new episode and upload ' + c.file + '.', 'Paste the details below and set the cover from the downloaded image.', 'Save it as a draft. Publish when you are ready.']; },
      rows: function (c) { return [
        ['Title', c.text('spotify-title')], ['Description', c.text('spotify-description')],
        ['Episode number', c.d.number], ['Season', c.d.season, 'none'], ['Explicit', c.d.explicit ? 'Yes' : 'No'],
      ]; }, art: 'square' },
    apple: { platform: 'apple', name: 'Apple Podcasts', how: 'Nothing to do. Apple reads Spotify’s feed, so the episode appears there a few hours after you publish the Spotify draft.' },
    youtube: { platform: 'youtube', name: 'YouTube', how: 'Private upload. Once the Google sign-in is set up, this form will upload it as private for you to publish from YouTube Studio.',
      link: { label: 'YouTube Studio', url: 'https://studio.youtube.com/channel/UCUN7jzx84uSVdWouKNmOx5A/videos/upload' },
      steps: function (c) { return ['Upload ' + c.file + ' and paste the title and description.', 'Set the thumbnail from the downloaded image.', 'Under Visibility, choose Private and save. Publish from Studio when you are ready.']; },
      rows: function (c) { return [['Title', c.text('youtube-title')], ['Description', c.text('youtube-description')]]; },
      art: 'youtube' },
    shorts: { platform: 'youtube', name: 'YouTube Shorts', how: 'Private upload. Once the Google sign-in is set up, this form will upload it as private for you to publish from YouTube Studio.',
      link: { label: 'YouTube Studio', url: 'https://studio.youtube.com/channel/UCUN7jzx84uSVdWouKNmOx5A/videos/upload' },
      steps: function (c) { return ['Upload ' + c.file + ' and paste the title and description.', 'Under Visibility, choose Private and save.', 'To pick a cover frame, open the Short in the YouTube app. Publish when you are ready.']; },
      rows: function (c) { return [['Title', c.text('shorts-title')], ['Description', c.text('shorts-description')]]; } },
    instagram: { platform: 'instagram', name: 'Instagram Reels', how: 'Saved as a draft from your phone. Instagram’s API can only publish, not save drafts, so this step stays by hand.',
      link: { label: 'Instagram', url: 'https://www.instagram.com/' },
      steps: function (c) { return ['Get ' + c.file + ' and the cover image onto your phone (AirDrop works).', 'In Instagram, start a new Reel, add the video, paste the caption, and set the cover from your photos.', 'Go back and choose Save draft. Publish from Drafts when you are ready.']; },
      rows: function (c) { return [['Caption', c.text('instagram-caption')]]; }, art: 'vertical' },
    tiktok: { platform: 'tiktok', name: 'TikTok', how: 'Draft in your TikTok inbox. Once the TikTok upload permission is set up, this form will send it there, and you finish posting in the app.',
      link: { label: 'TikTok Studio', url: 'https://www.tiktok.com/tiktokstudio/upload' },
      steps: function (c) { return ['Upload ' + c.file + ' and paste the caption.', 'Set the cover from the downloaded image.', 'Choose Save draft (in the app) or Save as draft (on the web). Post when you are ready.']; },
      rows: function (c) { return [['Caption', c.text('tiktok-caption')]]; }, art: 'vertical' },
  };

  var MODES = {
    episode: {
      intro: 'Fill this in once. You get artwork sized for each platform, text checked against each platform’s limits, and the steps to save it as a draft on Spotify and YouTube. Apple Podcasts follows Spotify. Your text is kept as a draft in this browser only; images and video never leave your computer.',
      artHint: 'Use your biggest version. Spotify and YouTube each get their own crop below, and you can swap in a different image for either.',
      art: ['square', 'youtube'],
      texts: ['spotify-title', 'spotify-description', 'youtube-title', 'youtube-description'],
      media: ['spotify', 'youtube'],
      dests: ['spotify', 'apple', 'youtube'],
    },
    short: {
      intro: 'For clips and trailers. They go to YouTube Shorts, Instagram Reels and TikTok, not Spotify. Your text is kept as a draft in this browser only; images and video never leave your computer.',
      artHint: 'Optional. A 9:16 cover for Reels and TikTok; otherwise each platform uses a frame from the video.',
      art: ['vertical'],
      texts: ['shorts-title', 'shorts-description', 'instagram-caption', 'tiktok-caption'],
      media: ['shorts', 'reels', 'tiktok'],
      dests: ['shorts', 'instagram', 'tiktok'],
    },
  };

  var PLATFORM_NAMES = { spotify: 'Spotify', youtube: 'YouTube', instagram: 'Instagram', tiktok: 'TikTok', apple: 'Apple Podcasts' };
  var FIELD_IDS = ['pub-number', 'pub-season', 'pub-title', 'pub-description', 'pub-hashtags', 'pub-explicit'];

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
  function fill(host, nodes) { host.replaceChildren.apply(host, nodes.filter(Boolean)); }
  function join(parts) { return parts.map(function (p) { return (p || '').trim(); }).filter(Boolean).join('\n\n'); }
  function hashtagCount(s) { return ((s || '').match(/(^|\s)#[^\s#]+/g) || []).length; }
  function ok(text) { return { level: 'ok', text: text }; }
  function warn(text) { return { level: 'warn', text: text }; }
  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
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

  /* ------------------------------------------------------------- state */

  function freshState() {
    var crops = {};
    Object.keys(ART).forEach(function (k) { crops[k] = { zoom: 1, fx: 0.5, fy: 0.5 }; });
    return { fields: {}, overrides: {}, crops: crops, sources: {}, mainImage: null, mainImageName: '', media: null };
  }
  var mode = 'episode';
  var states = { episode: freshState(), short: freshState() };
  function S() { return states[mode]; }
  function M() { return MODES[mode]; }

  function shared() {
    return {
      number: $('pub-number').value.trim(),
      season: mode === 'episode' ? $('pub-season').value.trim() : '',
      title: $('pub-title').value,
      description: $('pub-description').value,
      hashtags: $('pub-hashtags').value,
      explicit: mode === 'episode' && $('pub-explicit').checked,
    };
  }
  function textValue(id) { return has(S().overrides, id) ? S().overrides[id] : TEXTS[id].make(shared()); }

  function slugBase() {
    var n = $('pub-number').value;
    return 'theculekids' + (mode === 'short' ? '-short' : '') + (n ? '-ep' + n : '');
  }

  /* ------------------------------------------------------------- draft */

  function readFields() {
    var f = {};
    FIELD_IDS.forEach(function (id) { var n = $(id); f[id] = n.type === 'checkbox' ? n.checked : n.value; });
    return f;
  }
  function writeFields(f) {
    FIELD_IDS.forEach(function (id) {
      var n = $(id);
      if (n.type === 'checkbox') n.checked = !!f[id]; else n.value = f[id] || '';
    });
  }

  var saveTimer = null;
  function saveDraft() {
    S().fields = readFields();
    var m = mode, st = S();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(function () {
      try {
        localStorage.setItem(DRAFT_PREFIX + m, JSON.stringify({ fields: st.fields, overrides: st.overrides, crops: st.crops }));
        $('pub-saved').textContent = 'Draft saved in this browser.';
      } catch (e) { $('pub-saved').textContent = "Couldn't save the draft in this browser."; }
    }, 400);
  }
  function loadDrafts() {
    Object.keys(states).forEach(function (m) {
      var d;
      try { d = JSON.parse(localStorage.getItem(DRAFT_PREFIX + m)); } catch (e) { d = null; }
      if (!d) return;
      var st = states[m];
      st.fields = d.fields || {};
      st.overrides = d.overrides || {};
      Object.keys(d.crops || {}).forEach(function (k) { if (st.crops[k]) st.crops[k] = d.crops[k]; });
      st.restored = true;
    });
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
    var m = S().media;
    if (!m) { $('pub-media-name').textContent = 'No file chosen'; return; }
    var facts = [bytes(m.size)];
    if (m.duration) facts.push(clock(m.duration));
    if (m.width) facts.push(m.width + ' × ' + m.height);
    facts.push(m.isAudio ? 'audio' : 'video');
    $('pub-media-name').textContent = m.name + ' · ' + facts.join(' · ');
    if (m.unreadable) {
      host.appendChild(el('p', { class: 'ck-msg', text: "This browser couldn't read the file's length or size, so the checks are skipped. It may still upload fine." }));
      return;
    }
    host.appendChild(el('ul', { class: 'ck-checks' }, M().media.map(function (k) {
      var r = MEDIA_RULES[k], res = r.check(m);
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
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, -(dw - w) * crop.fx, -(dh - h) * crop.fy, dw, dh);
  }

  // Output size. Square art scales between Apple's 1400 and 3000 px so a smaller
  // source isn't blown up past what it has; the others are fixed sizes.
  function sizeFor(a, img, crop) {
    if (!a.minW || !img) return { w: a.w, h: a.h };
    var native = Math.floor(Math.min(img.naturalWidth, img.naturalHeight) / crop.zoom);
    var side = Math.max(a.minW, Math.min(a.w, native));
    return { w: side, h: side };
  }

  function sourceFor(a) { return S().sources[a.id] || S().mainImage; }

  // Full-size JPEG, stepping quality down until it fits the platform's size cap.
  function exportJpeg(a) {
    var img = sourceFor(a), crop = S().crops[a.id];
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

  function downloadButton(a, label) {
    var btn = el('button', { type: 'button', class: 'ck-btn', text: label, disabled: !sourceFor(a) });
    btn.addEventListener('click', function () {
      if (!sourceFor(a)) return;
      btn.disabled = true;
      exportJpeg(a).then(function (blob) { saveBlob(blob, slugBase() + '-' + a.id + '.jpg'); })
        .finally(function () { btn.disabled = false; });
    });
    return btn;
  }

  function renderArtName() {
    var st = S();
    $('pub-art-name').textContent = st.mainImage
      ? st.mainImageName + ' · ' + st.mainImage.naturalWidth + ' × ' + st.mainImage.naturalHeight
      : M().artHint;
  }

  function renderCrops() {
    renderArtName();
    fill($('pub-crops'), M().art.map(function (key) {
      var a = ART[key];
      var crop = S().crops[a.id];
      var preview = el('canvas', { class: 'ck-crop-canvas', role: 'img', 'aria-label': a.name + ' preview' });
      var frame = el('div', { class: 'ck-crop-frame' + (a.h > a.w ? ' is-tall' : ''), style: 'aspect-ratio:' + a.w + '/' + a.h }, [
        preview,
        a.gridSquare ? el('div', { class: 'ck-crop-grid', title: 'Profile grid crop' }) : null,
        el('div', { class: 'ck-crop-empty', text: 'Choose an image above' }),
      ]);
      var sizeLine = el('p', { class: 'ck-crop-size' });
      var warnLine = el('p', { class: 'ck-crop-warn' });
      var swap = el('input', { type: 'file', accept: 'image/*', class: 'visually-hidden', id: 'pub-swap-' + a.id });

      function slider(label, key2, min, max, step) {
        var input = el('input', { type: 'range', min: min, max: max, step: step, value: crop[key2], 'aria-label': a.name + ' ' + label });
        input.addEventListener('input', function () { crop[key2] = +input.value; draw(); saveDraft(); if (a.minW) renderDests(); });
        return el('label', { class: 'ck-slider' }, [el('span', { text: label }), input]);
      }

      function draw() {
        var img = sourceFor(a);
        frame.classList.toggle('has-image', !!img);
        download.disabled = !img;
        if (!img) { warnLine.textContent = ''; sizeLine.textContent = ''; return; }
        // Preview at a fraction of full size; downloads render at full size.
        var pw = Math.min(a.w, 640), ph = Math.round(pw * a.h / a.w);
        drawCrop(preview, img, pw, ph, crop);
        var out = sizeFor(a, img, crop);
        var fitScale = Math.max(out.w / img.naturalWidth, out.h / img.naturalHeight) * crop.zoom;
        sizeLine.textContent = 'Saves as ' + out.w + ' × ' + out.h + '.';
        warnLine.textContent = fitScale > 1.05
          ? 'This image is ' + img.naturalWidth + ' × ' + img.naturalHeight + ', so it is enlarged to fill ' + out.w + ' × ' + out.h + ' and may look soft.'
          : '';
      }

      var download = downloadButton(a, 'Download');
      swap.addEventListener('change', function () {
        var f = swap.files[0];
        if (!f) return;
        loadImage(f).then(function (img) { S().sources[a.id] = img; draw(); renderDests(); }, showArtError);
      });
      var reset = el('button', { type: 'button', class: 'ck-btn ck-btn-quiet', text: 'Recenter' });
      reset.addEventListener('click', function () {
        S().crops[a.id] = { zoom: 1, fx: 0.5, fy: 0.5 };
        renderCrops();
        saveDraft();
      });

      var card = el('div', { class: 'ck-crop' }, [
        el('div', { class: 'ck-crop-head' }, [el('strong', { text: a.name }), el('span', { class: 'ck-sub', text: a.note })]),
        frame, sizeLine, warnLine,
        el('div', { class: 'ck-sliders' }, [
          slider('Zoom', 'zoom', 1, 3, 0.01),
          slider('Left / right', 'fx', 0, 1, 0.005),
          slider('Up / down', 'fy', 0, 1, 0.005),
        ]),
        el('div', { class: 'ck-crop-actions' }, [
          download,
          el('label', { class: 'ck-btn ck-btn-quiet', for: swap.id, text: 'Use a different image' }),
          swap, reset,
        ]),
      ]);
      draw();
      return card;
    }));
  }

  function showArtError(err) { $('pub-art-name').textContent = err.message || String(err); }

  /* -------------------------------------------------------------- text */

  var textNodes = {};
  function renderTexts() {
    textNodes = {};
    fill($('pub-texts'), M().texts.map(function (id) {
      var t = TEXTS[id];
      var inputId = 'pub-t-' + id;
      var input = t.rows > 1 ? el('textarea', { id: inputId, rows: t.rows }) : el('input', { id: inputId, type: 'text' });
      var count = el('span', { class: 'ck-count' });
      var note = el('span', { class: 'ck-count-note' });
      var reset = el('button', { type: 'button', class: 'ck-link', text: 'Reset' });
      var copy = el('button', { type: 'button', class: 'ck-link', text: 'Copy' });
      input.addEventListener('input', function () {
        S().overrides[id] = input.value;
        refreshText(id); renderDests(); saveDraft();
      });
      reset.addEventListener('click', function () {
        delete S().overrides[id];
        refreshText(id); renderDests(); saveDraft();
      });
      copy.addEventListener('click', function () { copyText(input.value, copy); });
      textNodes[id] = { input: input, count: count, note: note, reset: reset };
      var block = el('div', { class: 'ck-text', 'data-platform': t.platform }, [
        el('div', { class: 'ck-text-head' }, [
          el('label', { for: inputId }, [el('span', { class: 'ck-tag', text: t.name || PLATFORM_NAMES[t.platform] }), ' ', t.label]),
          el('span', { class: 'ck-text-tools' }, [count, reset, copy]),
        ]),
        input, note,
      ]);
      refreshText(id);
      return block;
    }));
  }

  function refreshText(id) {
    var n = textNodes[id], t = TEXTS[id];
    if (!n) return;
    var v = textValue(id);
    if (n.input.value !== v && document.activeElement !== n.input) n.input.value = v;
    var length = len(n.input.value);
    n.count.textContent = length + ' / ' + t.max;
    n.count.classList.toggle('is-over', length > t.max);
    n.note.textContent = length > t.max ? 'Too long by ' + (length - t.max) + '.' : ((t.check && t.check(n.input.value)) || '');
    n.reset.hidden = !has(S().overrides, id);
  }
  function refreshAllText() { Object.keys(textNodes).forEach(refreshText); }

  /* -------------------------------------------------------- destinations */

  function renderDests() {
    var d = shared();
    var ctx = { d: d, text: textValue, file: S().media ? S().media.name : 'the video file' };
    if (mode === 'episode' && !S().media) ctx.file = 'the episode file';

    fill($('pub-dests'), M().dests.map(function (key) {
      var dest = DESTS[key];
      var rows = dest.rows ? dest.rows(ctx) : [];
      var art = dest.art && ART[dest.art];
      return el('div', { class: 'ck-dest', 'data-platform': dest.platform }, [
        el('div', { class: 'ck-dest-head' }, [
          el('strong', { class: 'ck-dest-name', text: dest.name }),
          dest.link ? el('a', { class: 'ck-studio', href: dest.link.url, target: '_blank', rel: 'noopener noreferrer', text: dest.link.label + ' ↗' }) : null,
        ]),
        el('p', { class: 'ck-dest-how', text: dest.how }),
        dest.steps ? el('ol', { class: 'ck-kit-steps' }, dest.steps(ctx).map(function (s) { return el('li', { text: s }); })) : null,
        rows.length ? el('div', { class: 'ck-kit-rows' }, rows.map(function (r) { return kitRow(r[0], r[1], r[2]); })) : null,
        art ? el('div', { class: 'ck-crop-actions' }, [downloadButton(art, art.dl)]) : null,
      ]);
    }).concat([missingNote(d)]));
  }

  function kitRow(label, value, empty) {
    var btn = el('button', { type: 'button', class: 'ck-link', text: 'Copy', disabled: !value });
    btn.addEventListener('click', function () { copyText(value, btn); });
    return el('div', { class: 'ck-kit-row' }, [
      el('div', { class: 'ck-kit-label', text: label }),
      el('div', { class: 'ck-kit-value' + (value ? '' : ' is-empty'), text: value || empty || '—' }),
      btn,
    ]);
  }

  function missingNote(d) {
    var missing = [];
    if (!d.title.trim()) missing.push('a title');
    if (mode === 'episode' && !d.number) missing.push('an episode number');
    if (mode === 'episode' && !S().mainImage) missing.push('a thumbnail');
    if (!S().media) missing.push(mode === 'episode' ? 'the episode file' : 'the video file');
    return missing.length ? el('p', { class: 'ck-msg', text: 'Still missing: ' + missing.join(', ') + '.' }) : null;
  }

  /* -------------------------------------------------------------- modes */

  function setMode(next) {
    if (next !== mode) S().fields = readFields();
    mode = next;
    try { localStorage.setItem(MODE_KEY, mode); } catch (e) {}
    document.querySelectorAll('.ck-mode').forEach(function (b) {
      b.setAttribute('aria-checked', String(b.getAttribute('data-mode') === mode));
    });
    $('ck-view-publish').setAttribute('data-mode', mode);
    $('pub-intro').textContent = M().intro;
    $('pub-media').setAttribute('accept', mode === 'episode' ? 'video/*,audio/*' : 'video/*');
    $('pub-media').value = '';
    $('pub-art').value = '';
    writeFields(S().fields);
    $('pub-saved').textContent = S().restored ? 'Draft restored from this browser.' : '';
    renderMedia();
    renderCrops();
    renderTexts();
    renderDests();
  }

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
    loadDrafts();

    form.addEventListener('submit', function (e) { e.preventDefault(); });
    // 'input' only: 'change' fires on blur, and re-rendering then would swallow
    // the click that caused the blur (e.g. on a Download button).
    FIELD_IDS.forEach(function (id) {
      $(id).addEventListener('input', function () { refreshAllText(); renderDests(); saveDraft(); });
    });

    $('pub-media').addEventListener('change', function () {
      var f = $('pub-media').files[0];
      if (!f) return;
      var st = S();
      $('pub-media-name').textContent = 'Reading ' + f.name + '…';
      readMedia(f).then(function (m) { st.media = m; if (st === S()) { renderMedia(); renderDests(); } });
    });

    $('pub-art').addEventListener('change', function () {
      var f = $('pub-art').files[0];
      if (!f) return;
      var st = S();
      loadImage(f).then(function (img) {
        st.mainImage = img;
        st.mainImageName = f.name;
        if (st === S()) { renderCrops(); renderDests(); }
      }, showArtError);
    });

    $('pub-clear').addEventListener('click', function () {
      try { localStorage.removeItem(DRAFT_PREFIX + mode); } catch (e) {}
      states[mode] = freshState();
      setMode(mode);
      $('pub-saved').textContent = 'Draft cleared.';
    });

    document.querySelectorAll('.ck-mode').forEach(function (b) {
      b.addEventListener('click', function () { setMode(b.getAttribute('data-mode')); });
    });
    document.querySelectorAll('.ck-views [data-view]').forEach(function (b) {
      b.addEventListener('click', function () { setView(b.getAttribute('data-view')); });
    });

    var savedMode = null, savedView = null;
    try { savedMode = localStorage.getItem(MODE_KEY); savedView = sessionStorage.getItem('ck-view'); } catch (e) {}
    setMode(savedMode === 'short' ? 'short' : 'episode');
    setView(savedView === 'publish' ? 'publish' : 'stats');
  }

  init();
})();
