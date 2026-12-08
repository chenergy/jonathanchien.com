/* The Cule Kids: "New post" form (/theculekids, behind the dashboard password).
 *
 * Two kinds of post, each with its own fields, checks, artwork and platforms:
 *   - Full episode: Spotify (Apple Podcasts reads Spotify's RSS feed) and YouTube.
 *   - Short video: YouTube Shorts, Instagram Reels and TikTok.
 *
 * Everything lands as a draft or private upload; nothing here makes a post
 * public. It uploads to YouTube (private) and TikTok (inbox draft) when asked,
 * and gives by-hand steps for Spotify (draft) and Instagram (scheduled in
 * Meta Business Suite).
 *
 * Everything runs in this browser. Text fields are kept as a draft in
 * localStorage (one per kind) so a reload doesn't lose them; images and video
 * are never uploaded or stored.
 */
(function () {
  'use strict';

  var DRAFT_PREFIX = 'ck-post-draft-';
  var MODE_KEY = 'ck-post-mode';
  var TEMPLATE_KEY = 'ck-post-template-v2';

  /* ------------------------------------------------- platform rules */
  // Sizes and limits from each platform's docs (checked Dec 2026).

  // `ratio` is width / height; `minW`/`maxW` are pixel widths; `types` are accepted formats.
  var ART = {
    square: { id: 'square', name: 'Spotify & Apple cover', note: 'Square, 1400 to 3000 px, JPG or PNG.',
      ratio: 1, minW: 1400, maxW: 3000, types: ['image/jpeg', 'image/png'], typeNames: 'JPG or PNG' },
    youtube: { id: 'youtube', name: 'YouTube thumbnail', note: '16:9, 1280 × 720 recommended, under 2 MB, JPG or PNG.',
      ratio: 16 / 9, minW: 640, maxBytes: 2 * 1024 * 1024, types: ['image/jpeg', 'image/png', 'image/gif', 'image/bmp'], typeNames: 'JPG, PNG, GIF or BMP' },
    vertical: { id: 'vertical', name: 'Reels & TikTok cover', note: 'Optional. 9:16, 1080 × 1920 recommended, JPG under 8 MB. Without one, each platform uses a frame from the video. YouTube Shorts covers are picked in the YouTube app.',
      ratio: 9 / 16, minW: 540, maxBytes: 8 * 1024 * 1024, types: ['image/jpeg'], typeNames: 'JPG' },
  };


  // Chapters only work on YouTube. They go where the description says
  // {chapters}, or after it if it doesn't; elsewhere that spot is dropped,
  // along with the separator after it.
  function withChapters(desc, chapters) {
    chapters = (chapters || '').trim();
    if (desc.indexOf('{chapters}') < 0) return chapters ? join([desc, chapters]) : desc;
    if (chapters) return desc.replace('{chapters}', chapters);
    return desc.replace(/\{chapters\}(\s*(\u2014\u2014|---)\s*)?/, '').replace(/\n{3,}/g, '\n\n').trim();
  }

  var TEXTS = {
    'spotify-title': { platform: 'spotify', label: 'title', max: 200, rows: 1,
      make: function (d) { return d.title; } },
    'spotify-description': { platform: 'spotify', label: 'description', max: 4000, rows: 6,
      make: function (d) { return withChapters(d.description, ''); } },
    'youtube-title': { platform: 'youtube', label: 'title', max: 100, rows: 1,
      make: function (d) { return d.title; },
      check: function (v) { return /[<>]/.test(v) ? 'YouTube doesn\u2019t allow < or > here.' : null; } },
    'youtube-description': { platform: 'youtube', label: 'description', max: 5000, rows: 6,
      make: function (d) { return join([withChapters(d.description, d.chapters), d.hashtags]); },
      check: function (v) { return /[<>]/.test(v) ? 'YouTube doesn\u2019t allow < or > here.' : null; } },
    'shorts-title': { platform: 'youtube', name: 'YouTube Shorts', label: 'title', max: 100, rows: 1,
      make: function (d) { return d.title; },
      check: function (v) { return /[<>]/.test(v) ? 'YouTube doesn\u2019t allow < or > here.' : null; } },
    'shorts-description': { platform: 'youtube', name: 'YouTube Shorts', label: 'description', max: 5000, rows: 4,
      make: function (d) { return join([withChapters(d.description, ''), d.hashtags]); },
      check: function (v) { return /[<>]/.test(v) ? 'YouTube doesn\u2019t allow < or > here.' : null; } },
    'instagram-caption': { platform: 'instagram', label: 'caption', max: 2200, rows: 4,
      make: function (d) { return join([withChapters(d.description, ''), d.hashtags]); },
      check: function (v) { return hashtagCount(v) > 30 ? 'Instagram allows at most 30 hashtags.' : null; } },
    'tiktok-caption': { platform: 'tiktok', label: 'caption', max: 2200, rows: 4,
      make: function (d) { return join([withChapters(d.description, ''), d.hashtags]); } },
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
      if (m.duration > 10 * 60) return warn('Over 10 minutes, the most TikTok accepts from apps. Post a shorter clip.');
      if (m.duration > 3 * 60) return warn('Over 3 minutes. Every account can post 3 minutes; longer depends on your account.');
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
      steps: function (c) { return ['Start a new episode and upload ' + c.file + '.', 'Copy the details above and set the cover image.', 'Save it as a draft. Publish when you are ready.']; },
      rows: function (c) { return [
        ['Title', null, null, 'spotify-title'], ['Description', null, null, 'spotify-description'],
        ['Episode number', c.d.number], ['Season', c.d.season, 'none'], ['Explicit', c.d.explicit ? 'Yes' : 'No'],
      ]; }, art: 'square' },
    apple: { platform: 'apple', name: 'Apple Podcasts', how: 'Nothing to do. Apple reads Spotify’s feed, so the episode appears there a few hours after you publish the Spotify draft.' },
    youtube: { platform: 'youtube', name: 'YouTube', how: 'Uploads from here as a private video, with the thumbnail. Publish it from YouTube Studio when you are ready.',
      upload: { title: 'youtube-title', description: 'youtube-description', thumbnail: 'youtube' },
      link: { label: 'YouTube Studio', url: 'https://studio.youtube.com/channel/UCUN7jzx84uSVdWouKNmOx5A/videos/upload' },
      steps: function (c) { return ['Upload ' + c.file + ' and paste the title and description.', 'Set the thumbnail.', 'Under Visibility, choose Private and save. Publish from Studio when you are ready.']; },
      rows: function (c) { return [['Title', null, null, 'youtube-title'], ['Description', null, null, 'youtube-description']]; },
      art: 'youtube' },
    shorts: { platform: 'youtube', name: 'YouTube Shorts', how: 'Uploads from here as a private Short. Pick its cover frame in the YouTube app, then publish when you are ready.',
      upload: { title: 'shorts-title', description: 'shorts-description' },
      link: { label: 'YouTube Studio', url: 'https://studio.youtube.com/channel/UCUN7jzx84uSVdWouKNmOx5A/videos/upload' },
      steps: function (c) { return ['Upload ' + c.file + ' and paste the title and description.', 'Under Visibility, choose Private and save.', 'To pick a cover frame, open the Short in the YouTube app. Publish when you are ready.']; },
      rows: function (c) { return [['Title', null, null, 'shorts-title'], ['Description', null, null, 'shorts-description']]; } },
    instagram: { platform: 'instagram', name: 'Instagram Reels', how: 'Scheduled by hand in Meta Business Suite on your computer. Instagram’s API can only publish right away, with no drafts or scheduling, so this step stays by hand. Until it goes out, you can edit or reschedule the Reel in Business Suite’s Planner.',
      link: { label: 'Meta Business Suite', url: 'https://business.facebook.com/latest/reels_composer' },
      steps: function (c) { return ['In Business Suite, create a Reel for Instagram and upload ' + c.file + '.', 'Paste the caption above and upload the cover image (download it here first).', 'Under scheduling options, pick a time a week out and schedule it. Edit or reschedule it from the Planner until then.']; },
      rows: function (c) { return [['Caption', null, null, 'instagram-caption']]; }, art: 'vertical' },
    tiktok: { platform: 'tiktok', name: 'TikTok', how: 'Sends the video to your TikTok inbox as a draft. TikTok doesn\u2019t accept a caption or cover from apps, so you add those in the TikTok app before posting.',
      tiktok: true,
      link: { label: 'TikTok Studio', url: 'https://www.tiktok.com/tiktokstudio/upload' },
      steps: function (c) { return ['Upload ' + c.file + ' and paste the caption.', 'Set the cover image.', 'Choose Save draft (in the app) or Save as draft (on the web). Post when you are ready.']; },
      rows: function (c) { return [['Caption', null, null, 'tiktok-caption']]; }, art: 'vertical' },
  };

  var MODES = {
    episode: {
      intro: 'Fill this in once. You get artwork sized for each platform, text checked against each platform’s limits, and the steps to save it as a draft on Spotify and YouTube. Apple Podcasts follows Spotify. Your text is kept as a draft in this browser only. Images and video leave your computer only when you press an upload button, and go straight to that platform.',
      art: ['square', 'youtube'],
      texts: ['spotify-title', 'spotify-description', 'youtube-title', 'youtube-description'],
      media: ['spotify', 'youtube'],
      dests: ['spotify', 'apple', 'youtube'],
    },
    short: {
      intro: 'For clips and trailers. They go to YouTube Shorts, Instagram Reels and TikTok, not Spotify. Your text is kept as a draft in this browser only. Images and video leave your computer only when you press an upload button, and go straight to that platform.',
      art: ['vertical'],
      texts: ['shorts-title', 'shorts-description', 'instagram-caption', 'tiktok-caption'],
      media: ['shorts', 'reels', 'tiktok'],
      dests: ['shorts', 'instagram', 'tiktok'],
    },
  };

  var PLATFORM_NAMES = { spotify: 'Spotify', youtube: 'YouTube', instagram: 'Instagram', tiktok: 'TikTok', apple: 'Apple Podcasts' };
  var FIELD_IDS = ['pub-number', 'pub-season', 'pub-title', 'pub-description', 'pub-chapters', 'pub-hashtags', 'pub-explicit'];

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
    return { fields: {}, images: {}, media: null };
  }
  var mode = 'episode';
  var states = { episode: freshState(), short: freshState() };
  function S() { return states[mode]; }
  function M() { return MODES[mode]; }

  function shared() {
    var d = {
      number: $('pub-number').value.trim(),
      season: mode === 'episode' ? $('pub-season').value.trim() : '',
      hashtags: $('pub-hashtags').value,
      chapters: mode === 'episode' ? $('pub-chapters').value : '',
      explicit: mode === 'episode' && $('pub-explicit').checked,
    };
    d.title = fillIn($('pub-title').value, d);
    d.description = fillIn($('pub-description').value, d);
    return d;
  }
  // Replace {number} and {season} with the episode's values.
  function fillIn(s, d) {
    return (s || '').replace(/\{(number|season)\}/g, function (_, k) { return d[k] || ''; });
  }

  /* ---------------------------------------------------------- template */
  // Defaults for every new post, one template per kind, kept in localStorage.
  // They're copied into a new or cleared draft (or on request); the episode
  // number and season are never part of a template.

  var TPL_FIELDS = { 'tpl-title': 'pub-title', 'tpl-description': 'pub-description',
    'tpl-hashtags': 'pub-hashtags', 'tpl-explicit': 'pub-explicit' };
  // Built-in defaults, taken from the show's past posts. A browser that has
  // saved its own template uses that instead; "Reset to defaults" goes back.
  // [CHANGE: ...] marks the parts that differ on every post.
  var SEP = '——';
  var BOILERPLATE = [
    SEP,
    'Follow the five of us as we build a life, a home and a future together on our own terms in The Polycule, a new unscripted docuseries coming exclusively to WOW Presents Plus.\n' +
    '#ThePolycule starring @theculekids, coming soon to @wowpresentsplus.',
    SEP,
    '{chapters}',
    SEP,
    'ABOUT THE CULE KIDS',
    'We’re the Cule Kids, a 5-person polycule based in the SF Bay Area, consisting of Eric, Michael, Milty, JC, and JJ. In this podcast, we hope to share with you our experiences and thoughts, and give a window into what it’s like being gaysian, poly, and just generally human. We’ll answer questions that we have gotten about our relationship, and chat about topics that we think we are able to give interesting perspectives on. New episodes every so often! Subscribe to the show here on Youtube, or check out our Instagram and TikTok accounts @theculekids for other cute (and maybe spicy?) content.',
    'Leave comments down below or send us messages about anything you would like us to cover. With five sets of eyes, we promise we read everything!',
    SEP,
    'FOLLOW THE CULE!',
    '“The Cule Kids” Instagram: https://www.instagram.com/theculekids/\n' +
    '“The Cule Kids” TikTok: @theculekids  https://www.tiktok.com/@theculekids\n' +
    'Eric: https://www.instagram.com/ericwongpokemon/\n' +
    'Michael: https://www.instagram.com/limichaelc/\n' +
    'Milty: https://www.instagram.com/mixofmilty/\n' +
    'JC: https://www.instagram.com/jcislobster/\n' +
    'JJ: https://www.instagram.com/stlbreadho/',
    SEP,
    'Animations by:',
    'https://www.instagram.com/mixofmiltyart\nhttps://www.instagram.com/bdumotion',
  ];
  var DEFAULTS = {
    episode: {
      'tpl-title': '[CHANGE: episode title] - The Cule Kids Podcast Ep {number}',
      'tpl-description': ['[CHANGE: episode summary]'].concat(BOILERPLATE).join('\n\n'),
      'tpl-hashtags': '',
      'tpl-explicit': false,
    },
    short: {
      'tpl-title': '[CHANGE: title]',
      'tpl-description': [
        '[CHANGE: caption]',
        'Clip from episode {number} \u201c[CHANGE: episode title]\u201d of our podcast. Check out the full episode on YouTube and Spotify!\n' +
        '---\n' +
        'Follow the five of us as we build a life, a home and a future together on our own terms in The Polycule, a new unscripted docuseries coming exclusively to WOW Presents Plus.\n' +
        '#ThePolycule starring @theculekids, coming soon to @wowpresentsplus.',
      ].join('\n\n'),
      'tpl-hashtags': '#theculekidspodcast #theculekids #gaysian #polycule',
    },
  };
  function copyOf(o) { return JSON.parse(JSON.stringify(o)); }
  var templates = { episode: copyOf(DEFAULTS.episode), short: copyOf(DEFAULTS.short) };
  function T() { return templates[mode]; }

  // Parts of a text still marked for changing.
  var CHANGE_RE = /\[CHANGE:[^\]]*\]/g;
  function changesLeft(s) { return (s || '').match(CHANGE_RE) || []; }

  function loadTemplates() {
    var t;
    try { t = JSON.parse(localStorage.getItem(TEMPLATE_KEY)); } catch (e) { t = null; }
    if (t) Object.keys(templates).forEach(function (m) { if (t[m]) templates[m] = t[m]; });
  }
  function saveTemplates() {
    try { localStorage.setItem(TEMPLATE_KEY, JSON.stringify(templates)); } catch (e) {}
  }
  function readTemplate() {
    var t = {};
    Object.keys(TPL_FIELDS).forEach(function (id) {
      var n = $(id);
      t[id] = n.type === 'checkbox' ? n.checked : n.value;
    });
    if (mode !== 'episode') delete t['tpl-explicit'];
    return t;
  }
  function writeTemplate() {
    var t = T();
    Object.keys(TPL_FIELDS).forEach(function (id) {
      var n = $(id), v = t[id];
      if (n.type === 'checkbox') n.checked = !!v; else n.value = v || '';
    });
    writeTemplateState();
  }
  function writeTemplateState() {
    var t = T();
    var custom = JSON.stringify(t) !== JSON.stringify(DEFAULTS[mode]);
    $('pub-tpl-state').textContent = custom ? 'your own, saved in this browser' : 'the built-in defaults';
    $('tpl-reset').hidden = !custom;
  }
  // Copy the template into the draft's fields. Blank template fields leave the
  // draft's value alone.
  function applyTemplate() {
    var t = T();
    Object.keys(TPL_FIELDS).forEach(function (id) {
      if (!has(t, id)) return;
      var n = $(TPL_FIELDS[id]);
      if (n.type === 'checkbox') n.checked = !!t[id];
      else if (t[id]) n.value = t[id];
    });
  }
  function textValue(id) { return TEXTS[id].make(shared()); }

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
        localStorage.setItem(DRAFT_PREFIX + m, JSON.stringify({ fields: st.fields }));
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

  // Check an image against a platform's rules. Returns a list of warnings.
  function checkImage(a, file, img) {
    var w = img.naturalWidth, h = img.naturalHeight, issues = [];
    if (a.types && a.types.indexOf(file.type) < 0) issues.push('Needs ' + a.typeNames + '.');
    if (Math.abs(w / h - a.ratio) > 0.02) {
      issues.push('Should be ' + (a.ratio === 1 ? 'square' : a.ratio > 1 ? '16:9' : '9:16') + ', or the platform may crop it.');
    }
    if (a.minW && w < a.minW) issues.push('At least ' + a.minW + ' px wide.');
    if (a.maxW && w > a.maxW) issues.push('At most ' + a.maxW + ' px wide.');
    if (a.maxBytes && file.size > a.maxBytes) issues.push('Must be under ' + bytes(a.maxBytes) + '.');
    return issues;
  }

  function renderArts() {
    fill($('pub-arts'), M().art.map(function (key) {
      var a = ART[key];
      var pick = S().images[a.id];
      var inputId = 'pub-art-' + a.id;
      var input = el('input', { type: 'file', accept: a.types.join(','), class: 'visually-hidden', id: inputId });
      input.addEventListener('change', function () {
        var f = input.files[0];
        if (!f) return;
        var st = S();
        loadImage(f).then(function (img) {
          st.images[a.id] = { file: f, img: img, issues: checkImage(a, f, img) };
        }, function (err) {
          st.images[a.id] = { file: f, img: null, issues: [err.message] };
        }).then(function () { if (st === S()) { renderArts(); renderDests(); } });
      });
      var status = pick
        ? (pick.issues.length
            ? el('ul', { class: 'ck-art-issues' }, pick.issues.map(function (t) { return el('li', { text: t }); }))
            : el('p', { class: 'ck-art-ok', text: 'Fits.' }))
        : null;
      var remove = pick ? el('button', { type: 'button', class: 'ck-link', text: 'Remove' }) : null;
      if (remove) remove.addEventListener('click', function () { delete S().images[a.id]; renderArts(); renderDests(); });
      return el('div', { class: 'ck-art' + (a.ratio < 1 ? ' is-tall' : '') }, [
        el('div', { class: 'ck-art-thumb', style: 'aspect-ratio:' + a.ratio }, pick && pick.img ? el('img', { src: pick.img.src, alt: '' }) : null),
        el('div', { class: 'ck-art-body' }, [
          el('strong', { text: a.name }),
          el('span', { class: 'ck-sub', text: a.note }),
          el('div', { class: 'ck-drop' }, [
            el('label', { class: 'ck-btn' + (pick ? ' ck-btn-quiet' : ''), for: inputId, text: pick ? 'Change' : 'Choose image' }),
            input,
            pick ? el('span', { class: 'ck-drop-name', text: pick.file.name + (pick.img ? ' · ' + pick.img.naturalWidth + ' × ' + pick.img.naturalHeight : '') + ' · ' + bytes(pick.file.size) }) : null,
            remove,
          ]),
          status,
        ]),
      ]);
    }));
  }

  /* -------------------------------------------------------------- text */

  // A read-only preview of one platform text, with its length against the
  // platform's limit, any rule it breaks, and a copy button.
  // Text with each [CHANGE: ...] part highlighted.
  function marked(v) {
    var out = [], last = 0;
    v.replace(CHANGE_RE, function (m, at) {
      out.push(v.slice(last, at), el('mark', { class: 'ck-change', text: m }));
      last = at + m.length;
    });
    out.push(v.slice(last));
    return out.filter(function (x) { return x !== ''; });
  }

  function textRow(label, id) {
    var t = TEXTS[id], v = textValue(id), length = len(v);
    var problem = length > t.max ? 'Too long by ' + (length - t.max) + '.' : ((t.check && t.check(v)) || '');
    var btn = el('button', { type: 'button', class: 'ck-link', text: 'Copy', disabled: !v });
    btn.addEventListener('click', function () { copyText(v, btn); });
    return el('div', { class: 'ck-kit-row' }, [
      el('div', { class: 'ck-kit-label' }, [label, el('span', { class: 'ck-count' + (length > t.max ? ' is-over' : ''), text: length + ' / ' + t.max })]),
      el('div', {}, [
        el('div', { class: 'ck-kit-value' + (v ? '' : ' is-empty') }, v ? marked(v) : '\u2014'),
        problem ? el('div', { class: 'ck-count-note', text: problem }) : null,
      ]),
      btn,
    ]);
  }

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
        rows.length ? el('div', { class: 'ck-kit-rows' }, rows.map(function (r) { return r[3] ? textRow(r[0], r[3]) : kitRow(r[0], r[1], r[2]); })) : null,
        dest.upload ? youtubePanel(dest) : null,
        dest.tiktok ? tiktokPanel() : null,
      ].concat(dest.upload || dest.tiktok
        ? [el('details', { class: 'ck-details ck-manual' }, [el('summary', { text: 'Do it by hand instead' })].concat(manual(dest, ctx, art)))]
        : manual(dest, ctx, art)));
    }).concat([missingNote(d)]));
  }

  function manual(dest, ctx, art) {
    return [
      dest.steps ? el('ol', { class: 'ck-kit-steps' }, dest.steps(ctx).map(function (s) { return el('li', { text: s }); })) : null,
      art ? el('p', { class: 'ck-dest-art' }, [art.name + ': ', S().images[art.id] ? S().images[art.id].file.name : el('span', { class: 'ck-opt', text: 'not chosen' })]) : null,
    ];
  }

  /* ------------------------------------------------------ YouTube upload */
  // The Worker holds the Google login and hands out short-lived upload-only
  // tokens; the browser sends the video straight to YouTube with a resumable
  // upload, so large episode files never pass through the Worker.

  var YT_UPLOAD = 'https://www.googleapis.com/upload/youtube/v3/';

  function worker() {
    try {
      var saved = JSON.parse(sessionStorage.getItem('ck-secrets'));
      var sec = saved && saved.secrets;
      if (sec && sec.workerUrl && sec.workerToken) return { url: sec.workerUrl.replace(/\/$/, ''), token: sec.workerToken };
    } catch (e) {}
    return null;
  }

  function ytToken() {
    var w = worker();
    return fetch(w.url + '/youtube/token', { headers: { Authorization: 'Bearer ' + w.token } }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (body) {
        if (res.ok && body.access_token) return body.access_token;
        var err = new Error((body.error && body.error.message) || ('Worker error (HTTP ' + res.status + ')'));
        err.code = body.error && body.error.code;
        throw err;
      });
    });
  }

  function googleError(xhrOrBody, fallback) {
    var body = xhrOrBody;
    if (xhrOrBody && typeof xhrOrBody.responseText === 'string') {
      try { body = JSON.parse(xhrOrBody.responseText); } catch (e) { body = null; }
    }
    var e = body && body.error;
    var reason = e && e.errors && e.errors[0] && e.errors[0].reason;
    var msg = (e && e.message) || fallback;
    if (reason === 'quotaExceeded') msg = 'YouTube\u2019s daily upload quota for this app is used up. Try again tomorrow.';
    if (reason === 'uploadLimitExceeded') msg = 'This channel has hit YouTube\u2019s upload limit for now. Try again later.';
    return new Error(msg);
  }

  // Send `file` (from `offset`) to a resumable session. Resolves with the video resource.
  function ytSend(job, token, offset) {
    return new Promise(function (resolve, reject) {
      var file = job.file;
      var xhr = new XMLHttpRequest();
      job.xhr = xhr;
      xhr.open('PUT', job.session);
      xhr.setRequestHeader('Authorization', 'Bearer ' + token);
      xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
      if (offset) xhr.setRequestHeader('Content-Range', 'bytes ' + offset + '-' + (file.size - 1) + '/' + file.size);
      xhr.upload.onprogress = function (e) { job.sent = offset + e.loaded; updateYt(); };
      xhr.onload = function () {
        if (xhr.status === 200 || xhr.status === 201) {
          try { resolve(JSON.parse(xhr.responseText)); } catch (e) { reject(new Error('YouTube sent an unreadable reply.')); }
        } else reject(Object.assign(googleError(xhr, 'Upload failed (HTTP ' + xhr.status + ').'), { resumable: xhr.status >= 500 || xhr.status === 308 }));
      };
      xhr.onerror = function () { reject(Object.assign(new Error('The connection dropped.'), { resumable: true })); };
      xhr.onabort = function () { reject(Object.assign(new Error('Upload stopped.'), { resumable: true, aborted: true })); };
      xhr.send(offset ? file.slice(offset) : file);
    });
  }

  // Ask the session how much YouTube already has. Resolves with the next byte offset, or the finished video.
  function ytProbe(job, token) {
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      xhr.open('PUT', job.session);
      xhr.setRequestHeader('Authorization', 'Bearer ' + token);
      xhr.setRequestHeader('Content-Range', 'bytes */' + job.file.size);
      xhr.onload = function () {
        if (xhr.status === 200 || xhr.status === 201) return resolve({ video: JSON.parse(xhr.responseText) });
        if (xhr.status === 308) {
          var m = /bytes=0-(\d+)/.exec(xhr.getResponseHeader('Range') || '');
          return resolve({ offset: m ? +m[1] + 1 : 0 });
        }
        reject(googleError(xhr, 'The upload session ended (HTTP ' + xhr.status + '). Start the upload again.'));
      };
      xhr.onerror = function () { reject(new Error('Still offline. Check the connection and resume.')); };
      xhr.send();
    });
  }

  function ytStart(dest) {
    var st = S(), up = dest.upload;
    var file = st.media && st.media.file;
    var job = st.yt = { state: 'starting', file: file, sent: 0, title: textValue(up.title) };
    updateYt();
    var token;
    ytToken().then(function (t) {
      token = t;
      var meta = {
        snippet: { title: textValue(up.title).trim(), description: textValue(up.description), categoryId: '22' },
        status: { privacyStatus: 'private', selfDeclaredMadeForKids: false },
      };
      return fetch(YT_UPLOAD + 'videos?uploadType=resumable&part=snippet,status', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + token,
          'Content-Type': 'application/json; charset=UTF-8',
          'X-Upload-Content-Length': String(file.size),
          'X-Upload-Content-Type': file.type || 'video/*',
        },
        body: JSON.stringify(meta),
      });
    }).then(function (res) {
      if (!res.ok) return res.json().catch(function () { return null; }).then(function (b) { throw googleError(b, 'YouTube refused the upload (HTTP ' + res.status + ').'); });
      job.session = res.headers.get('Location');
      if (!job.session) throw new Error('YouTube did not start an upload session.');
      job.state = 'uploading';
      updateYt();
      return ytSend(job, token, 0);
    }).then(function (video) { ytFinish(job, video, up); }, function (err) { ytFail(job, err); });
  }

  function ytResume() {
    var job = S().yt;
    if (!job || !job.session) return;
    job.state = 'uploading'; job.error = null;
    updateYt();
    var token;
    ytToken().then(function (t) { token = t; return ytProbe(job, token); }).then(function (r) {
      if (r.video) return r.video;
      job.sent = r.offset;
      return ytSend(job, token, r.offset);
    }).then(function (video) { ytFinish(job, video, DESTS[mode === 'episode' ? 'youtube' : 'shorts'].upload); },
      function (err) { ytFail(job, err); });
  }

  function ytFail(job, err) {
    job.state = 'error';
    job.error = err.message;
    job.notConnected = err.code === 'not_connected';
    job.resumable = !!(err.resumable && job.session);
    updateYt();
  }

  function ytFinish(job, video, up) {
    job.videoId = video.id;
    job.sent = job.file.size;
    var thumb = up.thumbnail && S().images[up.thumbnail];
    if (!thumb) { job.state = 'done'; updateYt(); return; }
    job.state = 'thumbnail';
    updateYt();
    ytToken().then(function (token) {
      return fetch(YT_UPLOAD + 'thumbnails/set?videoId=' + encodeURIComponent(video.id), {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': thumb.file.type },
        body: thumb.file,
      });
    }).then(function (res) {
      if (res.ok) return;
      return res.json().catch(function () { return null; }).then(function (b) {
        var reason = b && b.error && b.error.errors && b.error.errors[0] && b.error.errors[0].reason;
        throw reason === 'forbidden'
          ? new Error('YouTube only allows custom thumbnails on verified channels. Verify the channel at youtube.com/verify, then set it in Studio.')
          : googleError(b, 'The thumbnail didn\u2019t upload (HTTP ' + res.status + ').');
      });
    }).then(function () { job.state = 'done'; updateYt(); }, function (err) {
      job.state = 'done'; job.thumbError = err.message; updateYt();
    });
  }

  function ytProblems(dest) {
    var st = S(), up = dest.upload, out = [];
    if (!st.media) out.push('Choose the video file above.');
    else if (st.media.isAudio) out.push('YouTube needs a video file.');
    else if (!st.media.file) out.push('Choose the video file again (files aren\u2019t kept after a reload).');
    var title = textValue(up.title).trim();
    if (!title) out.push('Add a title.');
    if (changesLeft(shared().title + shared().description).length) out.push('Replace the [CHANGE] parts above.');
    if (mode === 'episode' && (!shared().number || !shared().season)) out.push('Add the episode number and season.');
    [up.title, up.description].forEach(function (id) {
      var v = textValue(id), t = TEXTS[id];
      if (len(v) > t.max || (t.check && t.check(v))) out.push('Fix the ' + (t.name || 'YouTube') + ' ' + t.label + ' above.');
    });
    return out;
  }

  var ytDest = null;
  function youtubePanel(dest) {
    ytDest = dest;
    var box = el('div', { class: 'ck-upload-box', id: 'pub-yt' });
    paintYt(box, dest);
    return box;
  }
  function updateYt() {
    var box = $('pub-yt');
    if (box && ytDest) paintYt(box, ytDest);
  }

  function paintYt(box, dest) {
    var w = worker();
    var job = S().yt;
    var kids = [];
    if (!w) {
      kids.push(el('p', { class: 'ck-msg', text: 'The dashboard\u2019s Worker isn\u2019t set up in this vault, so uploads aren\u2019t available. Use the steps below.' }));
    } else if (job && (job.state === 'starting' || job.state === 'uploading')) {
      var pct = job.file.size ? Math.floor(job.sent / job.file.size * 100) : 0;
      kids.push(
        el('div', { class: 'ck-progress' }, el('div', { class: 'ck-progress-bar', style: 'width:' + pct + '%' })),
        el('p', { class: 'ck-msg', text: job.state === 'starting' ? 'Starting the upload\u2026' :
          'Uploading ' + job.file.name + ': ' + pct + '% (' + bytes(job.sent) + ' of ' + bytes(job.file.size) + '). Keep this tab open.' })
      );
      var stop = el('button', { type: 'button', class: 'ck-btn ck-btn-quiet', text: 'Pause' });
      stop.addEventListener('click', function () { if (job.xhr) job.xhr.abort(); });
      if (job.state === 'uploading') kids.push(stop);
    } else if (job && job.state === 'thumbnail') {
      kids.push(el('p', { class: 'ck-msg', text: 'Video uploaded. Adding the thumbnail\u2026' }));
    } else if (job && job.state === 'done') {
      kids.push(
        el('p', { class: 'ck-upload-ok' }, ['Uploaded as private: \u201c' + job.title + '\u201d. ',
          el('a', { href: 'https://studio.youtube.com/video/' + encodeURIComponent(job.videoId) + '/edit', target: '_blank', rel: 'noopener noreferrer', text: 'Open in YouTube Studio \u2197' })]),
        job.thumbError ? el('p', { class: 'ck-art-issues', text: job.thumbError }) : null,
        el('p', { class: 'ck-msg', text: 'YouTube takes a few minutes to process it. Publish from Studio when you are ready.' })
      );
      var again = el('button', { type: 'button', class: 'ck-link', text: 'Upload another copy' });
      again.addEventListener('click', function () { S().yt = null; updateYt(); });
      kids.push(again);
    } else {
      if (job && job.state === 'error') {
        kids.push(el('p', { class: 'ck-art-issues', text: job.error }));
        if (job.notConnected) {
          kids.push(el('a', { class: 'ck-btn', href: w.url + '/youtube/login?key=' + encodeURIComponent(w.token), target: '_blank', rel: 'noopener', text: 'Connect YouTube' }),
            el('p', { class: 'ck-msg', text: 'Sign in as the channel\u2019s Google account, then come back and press Upload again.' }));
        }
        if (job.resumable) {
          var resume = el('button', { type: 'button', class: 'ck-btn', text: 'Resume upload (' + Math.floor(job.sent / job.file.size * 100) + '% done)' });
          resume.addEventListener('click', ytResume);
          kids.push(resume);
        }
      }
      var problems = ytProblems(dest);
      var go = el('button', { type: 'button', class: job && job.resumable ? 'ck-btn ck-btn-quiet' : 'ck-btn',
        text: (job && job.resumable ? 'Start over: ' : '') + 'Upload to YouTube as private', disabled: problems.length > 0 });
      go.addEventListener('click', function () { ytStart(dest); });
      kids.push(el('div', { class: 'ck-actions' }, go));
      if (problems.length) kids.push(el('ul', { class: 'ck-upload-todo' }, problems.map(function (t) { return el('li', { text: t }); })));
    }
    box.replaceChildren.apply(box, kids.filter(Boolean));
  }

  /* -------------------------------------------------- TikTok inbox draft */
  // The browser sends the video in chunks to the Worker, which passes each to
  // TikTok. TikTok puts it in the creator's inbox; they finish it in the app.

  var TT_TYPES = ['video/mp4', 'video/quicktime', 'video/webm'];

  function workerCall(method, path, body, headers) {
    var w = worker();
    return fetch(w.url + path, {
      method: method,
      headers: Object.assign({ Authorization: 'Bearer ' + w.token }, headers || {}),
      body: body,
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (res.ok) return data;
        var err = new Error((data.error && data.error.message) || ('Worker error (HTTP ' + res.status + ')'));
        err.code = data.error && data.error.code;
        err.status = res.status;
        throw err;
      });
    });
  }

  function ttChunk(job, index) {
    return new Promise(function (resolve, reject) {
      var w = worker();
      var start = index * job.chunkSize;
      var end = index === job.total - 1 ? job.file.size : start + job.chunkSize;
      var xhr = new XMLHttpRequest();
      job.xhr = xhr;
      xhr.open('PUT', w.url + '/tiktok/upload/chunk?publish_id=' + encodeURIComponent(job.publishId) + '&start=' + start);
      xhr.setRequestHeader('Authorization', 'Bearer ' + w.token);
      xhr.setRequestHeader('Content-Type', job.file.type || 'video/mp4');
      xhr.upload.onprogress = function (e) { job.sent = start + e.loaded; updateTt(); };
      xhr.onload = function () {
        if (xhr.status === 200) return resolve();
        var msg = 'Upload failed (HTTP ' + xhr.status + ').';
        try { msg = JSON.parse(xhr.responseText).error.message || msg; } catch (e) {}
        reject(Object.assign(new Error(msg), { resumable: xhr.status !== 410 && xhr.status !== 409, expired: xhr.status === 410 }));
      };
      xhr.onerror = function () { reject(Object.assign(new Error('The connection dropped.'), { resumable: true })); };
      xhr.onabort = function () { reject(Object.assign(new Error('Upload stopped.'), { resumable: true })); };
      xhr.send(job.file.slice(start, end));
    });
  }

  function ttRun(job) {
    job.state = 'uploading'; job.error = null;
    updateTt();
    function next() {
      if (job.next >= job.total) return Promise.resolve();
      return ttChunk(job, job.next).then(function () { job.next++; job.sent = Math.min(job.file.size, job.next * job.chunkSize); return next(); });
    }
    next().then(function () {
      job.sent = job.file.size;
      job.state = 'processing';
      updateTt();
      ttPoll(job, 0);
    }, function (err) { ttFail(job, err); });
  }

  function ttPoll(job, tries) {
    workerCall('GET', '/tiktok/upload/status?publish_id=' + encodeURIComponent(job.publishId)).then(function (data) {
      var status = data.status;
      if (status === 'SEND_TO_USER_INBOX' || status === 'PUBLISH_COMPLETE') { job.state = 'done'; return updateTt(); }
      if (status === 'FAILED') return ttFail(job, new Error('TikTok couldn\u2019t process the video' + (data.fail_reason ? ' (' + data.fail_reason + ')' : '') + '.'));
      if (tries >= 45) { job.state = 'done'; job.slow = true; return updateTt(); }
      setTimeout(function () { ttPoll(job, tries + 1); }, 4000);
    }, function (err) {
      if (tries >= 45) return ttFail(job, err);
      setTimeout(function () { ttPoll(job, tries + 1); }, 4000);
    });
  }

  function ttStart() {
    var st = S();
    var file = st.media.file;
    var job = st.tt = { state: 'starting', file: file, sent: 0, next: 0 };
    updateTt();
    workerCall('POST', '/tiktok/upload/init', JSON.stringify({ video_size: file.size }), { 'Content-Type': 'application/json' })
      .then(function (data) {
        job.publishId = data.publish_id;
        job.chunkSize = data.chunk_size;
        job.total = data.total_chunk_count;
        ttRun(job);
      }, function (err) { ttFail(job, err); });
  }

  function ttFail(job, err) {
    job.state = 'error';
    if (job.chunkSize) job.sent = Math.min(job.file.size, job.next * job.chunkSize); // a resume restarts the current chunk
    job.error = err.message;
    job.notConnected = err.code === 'not_connected';
    job.resumable = !!(err.resumable && job.publishId);
    updateTt();
  }

  function ttProblems() {
    var st = S(), out = [];
    if (!st.media) out.push('Choose the video file above.');
    else if (st.media.isAudio) out.push('TikTok needs a video file.');
    else if (!st.media.file) out.push('Choose the video file again (files aren\u2019t kept after a reload).');
    else {
      if (TT_TYPES.indexOf(st.media.file.type) < 0) out.push('TikTok takes MP4, MOV or WebM files.');
      if (st.media.duration > 600) out.push('TikTok takes at most 10 minutes from apps.');
    }
    return out;
  }

  function tiktokPanel() {
    var box = el('div', { class: 'ck-upload-box', id: 'pub-tt' });
    paintTt(box);
    return box;
  }
  function updateTt() { var box = $('pub-tt'); if (box) paintTt(box); }

  function paintTt(box) {
    var w = worker();
    var job = S().tt;
    var kids = [];
    if (!w) {
      kids.push(el('p', { class: 'ck-msg', text: 'The dashboard\u2019s Worker isn\u2019t set up in this vault, so uploads aren\u2019t available. Use the steps below.' }));
    } else if (job && (job.state === 'starting' || job.state === 'uploading')) {
      var pct = job.file.size ? Math.floor(job.sent / job.file.size * 100) : 0;
      var stop = el('button', { type: 'button', class: 'ck-btn ck-btn-quiet', text: 'Pause' });
      stop.addEventListener('click', function () { if (job.xhr) job.xhr.abort(); });
      kids.push(
        el('div', { class: 'ck-progress' }, el('div', { class: 'ck-progress-bar', style: 'width:' + pct + '%' })),
        el('p', { class: 'ck-msg', text: job.state === 'starting' ? 'Starting the upload\u2026' :
          'Sending ' + job.file.name + ' to TikTok: ' + pct + '%. Keep this tab open.' }),
        job.state === 'uploading' ? stop : null
      );
    } else if (job && job.state === 'processing') {
      kids.push(el('p', { class: 'ck-msg', text: 'Uploaded. TikTok is processing it\u2026' }));
    } else if (job && job.state === 'done') {
      var copy = el('button', { type: 'button', class: 'ck-btn ck-btn-quiet', text: 'Copy caption' });
      copy.addEventListener('click', function () { copyText(textValue('tiktok-caption'), copy); });
      var again = el('button', { type: 'button', class: 'ck-link', text: 'Send another copy' });
      again.addEventListener('click', function () { S().tt = null; updateTt(); });
      kids.push(
        el('p', { class: 'ck-upload-ok', text: job.slow
          ? 'Sent. TikTok is still processing it; it will show up in your inbox shortly.'
          : 'Sent to your TikTok inbox as a draft.' }),
        el('p', { class: 'ck-msg', text: 'On your phone, open the TikTok notification, paste the caption, pick the cover, then Post or Save draft.' }),
        el('div', { class: 'ck-actions' }, [copy]),
        again
      );
    } else {
      if (job && job.state === 'error') {
        kids.push(el('p', { class: 'ck-art-issues', text: job.error }));
        if (job.notConnected) {
          kids.push(el('a', { class: 'ck-btn', href: w.url + '/tiktok/login?key=' + encodeURIComponent(w.token), target: '_blank', rel: 'noopener', text: 'Reconnect TikTok' }),
            el('p', { class: 'ck-msg', text: 'Approve the new upload permission, then come back and press Send again.' }));
        }
        if (job.resumable) {
          var resume = el('button', { type: 'button', class: 'ck-btn', text: 'Resume (' + Math.floor(job.sent / job.file.size * 100) + '% sent)' });
          resume.addEventListener('click', function () { ttRun(job); });
          kids.push(resume);
        }
      }
      var problems = ttProblems();
      var go = el('button', { type: 'button', class: job && job.resumable ? 'ck-btn ck-btn-quiet' : 'ck-btn',
        text: (job && job.resumable ? 'Start over: ' : '') + 'Send to TikTok inbox', disabled: problems.length > 0 });
      go.addEventListener('click', ttStart);
      kids.push(el('div', { class: 'ck-actions' }, go));
      if (problems.length) kids.push(el('ul', { class: 'ck-upload-todo' }, problems.map(function (t) { return el('li', { text: t }); })));
    }
    box.replaceChildren.apply(box, kids.filter(Boolean));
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
    if (changesLeft(d.title).length) missing.push('the [CHANGE] part of the title');
    if (changesLeft(d.description).length) missing.push('the [CHANGE] parts of the ' + (mode === 'episode' ? 'description' : 'caption'));
    if (mode === 'episode' && !d.number) missing.push('the episode number');
    if (mode === 'episode' && !d.season) missing.push('the season');
    if (mode === 'short' && !d.number && /\{number\}/.test($('pub-title').value + $('pub-description').value)) missing.push('the episode it\u2019s from');
    if (mode === 'episode' && !S().images.square) missing.push('the Spotify cover');
    if (mode === 'episode' && !S().images.youtube) missing.push('the YouTube thumbnail');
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
    $('pub-number').required = mode === 'episode';
    writeFields(S().fields);
    writeTemplate();
    if (!S().restored && !S().fields['pub-title'] && !S().prefilled) { applyTemplate(); S().prefilled = true; S().fields = readFields(); }
    $('pub-saved').textContent = S().restored ? 'Draft restored from this browser.' : '';
    renderMedia();
    renderArts();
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
    loadTemplates();

    form.addEventListener('submit', function (e) { e.preventDefault(); });
    // 'input' only: 'change' fires on blur, and re-rendering then would swallow
    // the click that caused the blur (e.g. on a Download button).
    FIELD_IDS.forEach(function (id) {
      $(id).addEventListener('input', function () { renderDests(); saveDraft(); });
    });

    Object.keys(TPL_FIELDS).forEach(function (id) {
      $(id).addEventListener('input', function () {
        templates[mode] = readTemplate();
        saveTemplates();
        writeTemplateState();
      });
    });
    $('tpl-reset').addEventListener('click', function () {
      templates[mode] = copyOf(DEFAULTS[mode]);
      saveTemplates();
      writeTemplate();
    });
    $('tpl-apply').addEventListener('click', function () {
      applyTemplate();
      renderDests(); saveDraft();
    });

    $('pub-media').addEventListener('change', function () {
      var f = $('pub-media').files[0];
      if (!f) return;
      var st = S();
      $('pub-media-name').textContent = 'Reading ' + f.name + '…';
      readMedia(f).then(function (m) { m.file = f; st.media = m; if (st === S()) { renderMedia(); renderDests(); } });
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
