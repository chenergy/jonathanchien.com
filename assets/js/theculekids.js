/* The Cule Kids dashboard (/theculekids).
 *
 * Everything here runs in the visitor's browser. Each platform is queried when
 * the page loads (or on Refresh) and nothing is written anywhere. Access is
 * Sign in with Google: the Worker (worker/culekids-worker.js) only serves
 * allowed accounts and holds every token and API key.
 */
(function () {
  'use strict';

  // `studio` is each platform's own creator dashboard, linked from the card header.
  var ACCOUNTS = {
    youtube:   { handle: 'theculekids', url: 'https://www.youtube.com/@theculekids',
                 studio: { label: 'YouTube Studio', url: 'https://studio.youtube.com/channel/UCUN7jzx84uSVdWouKNmOx5A/analytics' } },
    spotify:   { showId: '7I1qyze24fBhYNquCmvDbt', url: 'https://open.spotify.com/show/7I1qyze24fBhYNquCmvDbt',
                 studio: { label: 'Spotify for Creators', url: 'https://creators.spotify.com/' } },
    apple:     { id: '1896851092', country: 'us', url: 'https://podcasts.apple.com/us/podcast/the-cule-kids/id1896851092',
                 studio: { label: 'Apple Podcasts Connect', url: 'https://podcastsconnect.apple.com/' } },
    tiktok:    { handle: 'theculekids', url: 'https://www.tiktok.com/@theculekids',
                 studio: { label: 'TikTok Studio', url: 'https://www.tiktok.com/tiktokstudio/analytics' } },
    instagram: { handle: 'theculekids', url: 'https://www.instagram.com/theculekids/',
                 studio: { label: 'Meta Business Suite', url: 'https://business.facebook.com/latest/insights' } },
  };

  var PLATFORMS = [
    { id: 'youtube',   name: 'YouTube',         load: loadYouTube },
    { id: 'apple',     name: 'Apple Podcasts',  load: loadApple },
    { id: 'spotify',   name: 'Spotify',         load: loadSpotify },
    { id: 'tiktok',    name: 'TikTok',          load: loadTikTok },
    { id: 'instagram', name: 'Instagram',       load: loadInstagram },
  ];

  // Headline tiles at the top. Platform loaders fill these in by key.
  // Platform tag shown on overview tiles; colors live in theculekids.css.
  var PLATFORM_NAMES = { youtube: 'YouTube', instagram: 'Instagram', tiktok: 'TikTok', spotify: 'Spotify', apple: 'Apple Podcasts' };

  var OVERVIEW = [
    { key: 'yt-subs',      platform: 'youtube',   label: 'Subscribers' },
    { key: 'yt-views',     platform: 'youtube',   label: 'Lifetime views' },
    { key: 'yt-30d',       platform: 'youtube',   label: 'Views, last 30 days of uploads' },
    { key: 'yt-engage',    platform: 'youtube',   label: 'Engagement rate' },
    { key: 'ig-followers', platform: 'instagram', label: 'Followers' },
    { key: 'ig-engage',    platform: 'instagram', label: 'Engagement per post' },
    { key: 'tt-followers', platform: 'tiktok',    label: 'Followers' },
    { key: 'tt-30d',       platform: 'tiktok',    label: 'Views, last 30 days of videos' },
    { key: 'sp-plays',     platform: 'spotify',   label: 'Plays & downloads (from upload)' },
    { key: 'ap-episodes',  platform: 'apple',     label: 'Episodes' },
    { key: 'ap-latest',    platform: 'apple',     label: 'Latest episode' },
    { key: 'ap-rating',    platform: 'apple',     label: 'Rating (recent reviews)' },
  ];

  var WORKER_URL = 'https://culekids-api.theculekids.workers.dev';
  var SESSION_KEY = 'ck-session';
  var secrets = null; // { workerUrl, workerToken } once signed in

  // Shared with theculekids-publish.js as window.CuleAuth.
  var auth = window.CuleAuth = {
    url: WORKER_URL,
    read: function () {
      try {
        var s = JSON.parse(localStorage.getItem(SESSION_KEY));
        if (s && s.session && s.expiresAt > Date.now()) return s;
      } catch (e) {}
      return null;
    },
    token: function () { var s = auth.read(); return s && s.session; },
    email: function () { var s = auth.read(); return s && s.email; },
    save: function (s) { try { localStorage.setItem(SESSION_KEY, JSON.stringify(s)); } catch (e) {} },
    clear: function () { try { localStorage.removeItem(SESSION_KEY); } catch (e) {} },
    // The Worker said the session is gone (expired, signed out elsewhere, or removed from the allowlist).
    expired: function () {
      auth.clear();
      window.dispatchEvent(new Event('ck-signed-out'));
    },
    // Opens a platform's one-time login (TikTok or YouTube) in a new tab. The tab
    // is opened before the request so pop-up blockers allow it.
    connect: function (provider) {
      var tab = window.open('about:blank', '_blank');
      return fetch(WORKER_URL + '/' + provider + '/login', { method: 'POST', headers: { Authorization: 'Bearer ' + auth.token() } })
        .then(function (res) {
          return res.json().catch(function () { return {}; }).then(function (body) {
            if (res.status === 401) auth.expired();
            if (!res.ok || !body.url) throw new Error((body.error && body.error.message) || 'HTTP ' + res.status);
            if (tab) { tab.opener = null; tab.location.href = body.url; } else location.href = body.url;
          });
        })
        .catch(function (err) {
          if (tab) tab.close();
          throw err;
        });
    },
    // A button that runs connect() and shows any error next to itself.
    connectButton: function (provider, text, className) {
      var btn = el('button', { type: 'button', class: className || 'ck-btn', text: text });
      btn.addEventListener('click', function () {
        btn.disabled = true;
        auth.connect(provider).catch(function (err) {
          btn.insertAdjacentElement('afterend', el('span', { class: 'ck-gate-error', text: ' ' + err.message }));
        }).finally(function () { btn.disabled = false; });
      });
      return btn;
    },
  };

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

  var nfCompact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
  var nfFull = new Intl.NumberFormat('en-US');
  function num(n) { return n == null || isNaN(n) ? '—' : (Math.abs(n) >= 10000 ? nfCompact.format(n) : nfFull.format(n)); }
  function pct(n) { return n == null || isNaN(n) || !isFinite(n) ? '—' : (n * 100).toFixed(1) + '%'; }
  function date(d) { return d ? new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—'; }
  function daysAgo(d) {
    var days = Math.floor((Date.now() - new Date(d).getTime()) / 86400000);
    if (days <= 0) return 'today';
    if (days === 1) return 'yesterday';
    return days + ' days ago';
  }
  function minutes(ms) {
    if (!ms) return '—';
    var m = Math.round(ms / 60000);
    return m >= 60 ? Math.floor(m / 60) + 'h ' + (m % 60) + 'm' : m + 'm';
  }
  function isoDurationSeconds(iso) {
    var m = /P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/.exec(iso || '');
    if (!m) return 0;
    return (+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0);
  }

  function fetchJson(url, timeoutMs, headers) {
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, timeoutMs || 15000);
    return fetch(url, { signal: ctrl.signal, headers: headers || {} })
      .then(function (res) {
        return res.json().catch(function () { return null; }).then(function (body) {
          if (res.status === 401 && url.indexOf(WORKER_URL) === 0) auth.expired();
          if (!res.ok) {
            var msg = body && body.error && (body.error.message || body.error);
            throw new Error('HTTP ' + res.status + (msg ? ': ' + msg : ''));
          }
          return body;
        });
      })
      .finally(function () { clearTimeout(timer); });
  }

  // Apple's iTunes API supports JSONP, which sidesteps CORS entirely.
  var jsonpCount = 0;
  function jsonp(url, timeoutMs) {
    return new Promise(function (resolve, reject) {
      var name = '__ckJsonp' + (++jsonpCount);
      var script = document.createElement('script');
      var timer = setTimeout(function () { cleanup(); reject(new Error('Timed out')); }, timeoutMs || 15000);
      function cleanup() { clearTimeout(timer); delete window[name]; script.remove(); }
      window[name] = function (data) { cleanup(); resolve(data); };
      script.onerror = function () { cleanup(); reject(new Error('Request blocked or failed')); };
      script.src = url + (url.indexOf('?') > -1 ? '&' : '?') + 'callback=' + name;
      document.head.appendChild(script);
    });
  }

  function tile(label, value, foot, platform) {
    var empty = value == null || value === '—';
    return el('div', { class: 'ck-tile', 'data-platform': platform || null }, [
      platform ? el('div', { class: 'ck-tag', text: PLATFORM_NAMES[platform] }) : null,
      el('div', { class: 'ck-tile-label', text: label }),
      el('div', { class: 'ck-tile-value' + (empty ? ' is-empty' : ''), text: empty ? '—' : String(value) }),
      foot ? el('div', { class: 'ck-tile-foot', text: foot }) : null,
    ]);
  }

  function table(columns, rows) {
    return el('div', { class: 'ck-table-wrap' }, el('table', { class: 'ck-table' }, [
      el('thead', null, el('tr', null, columns.map(function (c) {
        return el('th', { class: c.num ? 'num' : null, scope: 'col', text: c.label });
      }))),
      el('tbody', null, rows.map(function (r) {
        return el('tr', null, columns.map(function (c) {
          var v = c.get(r);
          return el('td', { class: c.num ? 'num' : null }, typeof v === 'object' && v ? v : String(v == null ? '—' : v));
        }));
      })),
    ]));
  }

  function link(href, text) { return el('a', { href: href, target: '_blank', rel: 'noopener noreferrer', text: text }); }

  function setOverview(key, value, foot) {
    var slot = document.querySelector('[data-overview="' + key + '"]');
    if (!slot) return;
    var def = OVERVIEW.filter(function (o) { return o.key === key; })[0];
    slot.replaceChildren(tile(def.label, value, foot, def.platform));
  }

  /* ---------------------------------------------------------- bar chart */

  // Single-series bars. Hover shows the exact value; the table beside it
  // carries the same numbers for anyone who can't use the chart.
  function barChart(items, unit, ariaLabel) {
    unit = unit || 'views';
    var wrap = el('div', { class: 'ck-chart' });
    var tip = el('div', { class: 'ck-tip', hidden: true });
    wrap.appendChild(tip);

    function draw() {
      var old = wrap.querySelector('svg');
      if (old) old.remove();
      var W = Math.max(wrap.clientWidth || 600, 240), H = 150, padL = 36, padB = 4, padT = 6;
      var max = Math.max.apply(null, items.map(function (i) { return i.value; }).concat([1]));
      var niceMax = niceCeil(max);
      var plotW = W - padL, plotH = H - padB - padT;
      var slot = plotW / items.length, gap = 2, bw = Math.max(slot - gap, 2);
      var ns = 'http://www.w3.org/2000/svg';
      var svg = document.createElementNS(ns, 'svg');
      svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
      svg.setAttribute('role', 'img');
      svg.setAttribute('aria-label', ariaLabel || 'Views per upload, oldest to newest');

      [0, 0.5, 1].forEach(function (f) {
        var y = padT + plotH - f * plotH;
        var line = document.createElementNS(ns, 'line');
        line.setAttribute('class', f === 0 ? 'axis' : 'grid');
        line.setAttribute('x1', padL); line.setAttribute('x2', W);
        line.setAttribute('y1', y); line.setAttribute('y2', y);
        svg.appendChild(line);
        var t = document.createElementNS(ns, 'text');
        t.setAttribute('class', 'tick'); t.setAttribute('x', padL - 6); t.setAttribute('y', y + 3);
        t.setAttribute('text-anchor', 'end');
        t.textContent = nfCompact.format(niceMax * f);
        svg.appendChild(t);
      });

      items.forEach(function (item, i) {
        var h = Math.max((item.value / niceMax) * plotH, item.value > 0 ? 2 : 0);
        var x = padL + i * slot + gap / 2, y = padT + plotH - h;
        var r = Math.min(4, bw / 2, h);
        var bar = document.createElementNS(ns, 'path');
        bar.setAttribute('class', 'bar');
        // Rounded top, square base anchored to the axis.
        bar.setAttribute('d', 'M' + x + ',' + (padT + plotH) +
          'V' + (y + r) + 'Q' + x + ',' + y + ' ' + (x + r) + ',' + y +
          'H' + (x + bw - r) + 'Q' + (x + bw) + ',' + y + ' ' + (x + bw) + ',' + (y + r) +
          'V' + (padT + plotH) + 'Z');
        var hit = document.createElementNS(ns, 'rect');
        hit.setAttribute('class', 'hit');
        hit.setAttribute('x', padL + i * slot); hit.setAttribute('width', slot);
        hit.setAttribute('y', padT); hit.setAttribute('height', plotH);
        var title = document.createElementNS(ns, 'title');
        title.textContent = item.label + ': ' + nfFull.format(item.value) + ' ' + unit;
        hit.appendChild(title);
        hit.addEventListener('mouseenter', function () {
          bar.classList.add('is-hover');
          tip.replaceChildren(el('strong', { text: nfFull.format(item.value) + ' ' + unit }), document.createTextNode(item.label));
          tip.hidden = false;
          var left = Math.min(Math.max(x + bw / 2 - 90, 0), W - 180);
          tip.style.left = left + 'px';
          tip.style.top = Math.max(y - 52, -40) + 'px';
        });
        hit.addEventListener('mouseleave', function () { bar.classList.remove('is-hover'); tip.hidden = true; });
        svg.appendChild(bar);
        svg.appendChild(hit);
      });
      wrap.insertBefore(svg, tip);
    }

    requestAnimationFrame(draw);
    if (window.ResizeObserver) new ResizeObserver(function () { draw(); }).observe(wrap);
    return wrap;
  }

  function niceCeil(v) {
    var p = Math.pow(10, Math.floor(Math.log10(v)));
    var m = v / p;
    return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p;
  }

  /* ---------------------------------------------------------- platforms */

  // Through the Worker, which holds the YouTube Data API key.
  function loadYouTube() {
    var q = function (path, params) {
      return fetchJson(secrets.workerUrl + '/youtube/data/' + path + '?' + new URLSearchParams(params),
        15000, { Authorization: 'Bearer ' + secrets.workerToken });
    };
    var channel;
    return q('channels', { part: 'snippet,statistics,contentDetails', forHandle: '@' + ACCOUNTS.youtube.handle })
      .then(function (res) {
        channel = res.items && res.items[0];
        if (!channel) throw new Error('Channel @' + ACCOUNTS.youtube.handle + ' not found');
        return q('playlistItems', { part: 'contentDetails', maxResults: 50, playlistId: channel.contentDetails.relatedPlaylists.uploads });
      })
      .then(function (res) {
        var ids = (res.items || []).map(function (i) { return i.contentDetails.videoId; });
        if (!ids.length) return { items: [] };
        return q('videos', { part: 'snippet,statistics,contentDetails', id: ids.join(',') });
      })
      .then(function (res) {
        var videos = (res.items || []).map(function (v) {
          var s = v.statistics || {};
          return {
            id: v.id, title: v.snippet.title, published: v.snippet.publishedAt,
            seconds: isoDurationSeconds(v.contentDetails.duration),
            views: +s.viewCount || 0, likes: +s.likeCount || 0, comments: +s.commentCount || 0,
          };
        }).sort(function (a, b) { return new Date(b.published) - new Date(a.published); });

        var comments = q('commentThreads', { part: 'snippet', allThreadsRelatedToChannelId: channel.id, maxResults: 8, order: 'time' })
          .then(function (r) { return r.items || []; })
          .catch(function () { return null; });

        return comments.then(function (threads) { return renderYouTube(channel, videos, threads); });
      });
  }

  function renderYouTube(channel, videos, threads) {
    var st = channel.statistics;
    var sum = function (arr, k) { return arr.reduce(function (a, v) { return a + v[k]; }, 0); };
    var cutoff = Date.now() - 30 * 86400000;
    var recent = videos.filter(function (v) { return new Date(v.published).getTime() >= cutoff; });
    var views = sum(videos, 'views'), likes = sum(videos, 'likes'), comments = sum(videos, 'comments');
    var engagement = views ? (likes + comments) / views : null;
    var shorts = videos.filter(function (v) { return v.seconds && v.seconds <= 180; });
    var longs = videos.filter(function (v) { return v.seconds > 180; });
    var subs = st.hiddenSubscriberCount ? null : +st.subscriberCount;

    setOverview('yt-subs', num(subs));
    setOverview('yt-views', num(+st.viewCount));
    setOverview('yt-30d', num(sum(recent, 'views')), recent.length + ' upload' + (recent.length === 1 ? '' : 's'));
    setOverview('yt-engage', pct(engagement), 'likes + comments ÷ views');

    var n = videos.length;
    var tiles = [
      tile('Subscribers', num(subs)),
      tile('Lifetime views', num(+st.viewCount)),
      tile('Videos', num(+st.videoCount)),
      tile('Avg views / video', num(n ? Math.round(views / n) : null), 'last ' + n + ' uploads'),
      tile('Likes', num(likes), 'last ' + n + ' uploads'),
      tile('Comments', num(comments), 'last ' + n + ' uploads'),
      tile('Avg views, Shorts', num(shorts.length ? Math.round(sum(shorts, 'views') / shorts.length) : null), shorts.length + ' Shorts'),
      tile('Avg views, long-form', num(longs.length ? Math.round(sum(longs, 'views') / longs.length) : null), longs.length + ' videos'),
    ];

    var watch = function (v) { return link('https://www.youtube.com/watch?v=' + v.id, v.title); };
    var chartItems = videos.slice(0, 16).reverse().map(function (v) { return { label: v.title, value: v.views }; });
    var top = videos.slice().sort(function (a, b) { return b.views - a.views; }).slice(0, 10);
    var cols = [
      { label: 'Video', get: watch },
      { label: 'Posted', get: function (v) { return date(v.published); } },
      { label: 'Views', num: true, get: function (v) { return nfFull.format(v.views); } },
      { label: 'Likes', num: true, get: function (v) { return nfFull.format(v.likes); } },
      { label: 'Comments', num: true, get: function (v) { return nfFull.format(v.comments); } },
    ];

    var details = [
      el('h3', { class: 'ck-section-title', text: 'Views per upload (last ' + chartItems.length + ', oldest → newest)' }),
      chartItems.length ? barChart(chartItems) : el('p', { class: 'ck-msg', text: 'No uploads yet.' }),
      el('h3', { class: 'ck-section-title', text: 'Top videos (of the last ' + n + ' uploads)' }),
      table(cols, top),
      el('h3', { class: 'ck-section-title', text: 'Recent uploads' }),
      table(cols, videos.slice(0, 10)),
      el('h3', { class: 'ck-section-title', text: 'Recent comments' }),
      threads === null
        ? el('p', { class: 'ck-msg', text: 'Comments could not be loaded (they may be turned off, or the key lacks access).' })
        : threads.length
          ? el('ul', { class: 'ck-quotes' }, threads.map(function (t) {
              var c = t.snippet.topLevelComment.snippet;
              return el('li', null, [
                el('div', { class: 'who', text: c.authorDisplayName + ' · ' + daysAgo(c.publishedAt) }),
                el('div', { text: c.textOriginal }),
              ]);
            }))
          : el('p', { class: 'ck-msg', text: 'No comments yet.' }),
    ];

    return { status: 'ok', statusText: 'Live', tiles: tiles, details: details };
  }

  function loadApple() {
    var a = ACCOUNTS.apple;
    var lookup = jsonp('https://itunes.apple.com/lookup?id=' + a.id + '&country=' + a.country + '&media=podcast&entity=podcastEpisode&limit=200');
    // Apple's public reviews feed. Usually reachable from browsers; if not, the card says so.
    var reviews = fetchJson('https://itunes.apple.com/' + a.country + '/rss/customerreviews/id=' + a.id + '/sortby=mostrecent/json')
      .then(function (res) {
        var entries = res && res.feed && res.feed.entry;
        if (!entries) return [];
        return [].concat(entries).filter(function (e) { return e['im:rating']; }).map(function (e) {
          return {
            author: e.author && e.author.name && e.author.name.label,
            rating: +e['im:rating'].label,
            title: e.title && e.title.label,
            body: e.content && e.content.label,
            updated: e.updated && e.updated.label,
          };
        });
      })
      .catch(function () { return null; });

    return Promise.all([lookup, reviews]).then(function (r) {
      var results = (r[0] && r[0].results) || [];
      var show = results.filter(function (x) { return x.kind === 'podcast' || x.wrapperType === 'track'; })[0];
      var eps = results.filter(function (x) { return x.wrapperType === 'podcastEpisode' || x.kind === 'podcast-episode'; })
        .sort(function (x, y) { return new Date(y.releaseDate) - new Date(x.releaseDate); });
      if (!show && !eps.length) throw new Error('Show not found in the Apple directory');

      var count = eps.length || (show && show.trackCount);
      var latest = eps[0];
      var gaps = [];
      for (var i = 0; i < Math.min(eps.length - 1, 10); i++) {
        gaps.push((new Date(eps[i].releaseDate) - new Date(eps[i + 1].releaseDate)) / 86400000);
      }
      var avgGap = gaps.length ? gaps.reduce(function (s, g) { return s + g; }, 0) / gaps.length : null;
      var lengths = eps.map(function (e) { return e.trackTimeMillis; }).filter(Boolean);
      var avgLen = lengths.length ? lengths.reduce(function (s, l) { return s + l; }, 0) / lengths.length : null;
      var last30 = eps.filter(function (e) { return Date.now() - new Date(e.releaseDate) < 30 * 86400000; }).length;

      var revs = r[1];
      var avgRating = revs && revs.length ? revs.reduce(function (s, x) { return s + x.rating; }, 0) / revs.length : null;

      setOverview('ap-episodes', num(count));
      setOverview('ap-latest', latest ? daysAgo(latest.releaseDate) : '—', latest ? latest.trackName : null);
      setOverview('ap-rating', avgRating ? avgRating.toFixed(1) + ' ★' : '—',
        revs === null ? 'not reachable' : (revs.length + ' written review' + (revs.length === 1 ? '' : 's')));

      var tiles = [
        tile('Episodes', num(count)),
        tile('Episodes, last 30 days', num(last30)),
        tile('Latest episode', latest ? daysAgo(latest.releaseDate) : '—'),
        tile('Avg days between', avgGap == null ? '—' : avgGap.toFixed(1), 'last ' + (gaps.length + 1) + ' episodes'),
        tile('Avg length', avgLen ? minutes(avgLen) : '—'),
        tile('Avg rating', avgRating ? avgRating.toFixed(1) + ' ★' : '—', revs === null ? 'feed not reachable' : 'from ' + revs.length + ' written reviews'),
      ];

      var details = [
        el('h3', { class: 'ck-section-title', text: 'Episodes' }),
        eps.length ? table([
          { label: 'Episode', get: function (e) { return e.trackViewUrl ? link(e.trackViewUrl, e.trackName) : e.trackName; } },
          { label: 'Released', get: function (e) { return date(e.releaseDate); } },
          { label: 'Length', num: true, get: function (e) { return minutes(e.trackTimeMillis); } },
        ], eps.slice(0, 25)) : el('p', { class: 'ck-msg', text: 'No episodes listed yet.' }),
        el('h3', { class: 'ck-section-title', text: 'Recent written reviews' }),
        revs === null
          ? el('p', { class: 'ck-msg', text: "Apple's reviews feed didn't respond to the browser this time." })
          : revs.length
            ? el('ul', { class: 'ck-quotes' }, revs.slice(0, 10).map(function (x) {
                return el('li', null, [
                  el('div', { class: 'who', text: '★'.repeat(x.rating) + '☆'.repeat(5 - x.rating) + ' · ' + (x.author || 'Anonymous') + (x.updated ? ' · ' + date(x.updated) : '') }),
                  x.title ? el('strong', { text: x.title }) : null,
                  el('div', { text: x.body || '' }),
                ]);
              }))
            : el('p', { class: 'ck-msg', text: 'No written reviews yet. Star-only ratings are not published by Apple.' }),
      ];

      return {
        status: 'ok', statusText: 'Live', tiles: tiles, details: details,
        message: 'Apple does not publish play or listener counts. Those are only in Apple Podcasts Connect.',
      };
    });
  }

  /* Spotify: no API. Hosts export CSVs from Spotify for Creators and upload
   * them here; the Worker keeps them privately in KV. Columns are detected
   * from the file, so overview and per-episode exports both work. */
  function loadSpotify() {
    var worker = secrets && secrets.workerUrl && secrets.workerToken;
    if (!worker) {
      return Promise.resolve({
        status: 'off', statusText: 'Not connected',
        message: 'Spotify has no API. Connect the dashboard Worker to upload CSV exports from Spotify for Creators.',
      });
    }
    var base = secrets.workerUrl.replace(/\/$/, '') + '/spotify/files';
    var hdr = { Authorization: 'Bearer ' + secrets.workerToken };

    return fetchJson(base, 20000, hdr).then(function (res) {
      var files = (res && res.files) || [];
      var uploader = spotifyUploader(base, hdr);
      var howTo = el('p', { class: 'ck-msg' }, [
        'Spotify has no API, so numbers here come from CSVs you export: in ',
        link('https://creators.spotify.com', 'Spotify for Creators'),
        ', open Analytics, pick a date range, choose Export (CSV), then upload the file here. Uploading a file with the same name replaces it.',
      ]);
      if (!files.length) {
        return { status: 'off', statusText: 'No data yet', message: null, embed: el('div', null, [howTo, uploader]) };
      }

      // Re-exports of the same report (same columns, new date range) replace the older one.
      var seen = {};
      files.forEach(function (f) {
        var sig = ((f.csv || '').replace(/^\uFEFF/, '').split(/\r?\n/)[0] || '').trim().toLowerCase();
        f.shadowed = !!seen[sig];
        seen[sig] = true;
      });
      var parsed = files.filter(function (f) { return !f.shadowed; }).map(function (f) { return analyzeCsv(f); });
      var tiles = [];
      parsed.forEach(function (p) { tiles = tiles.concat(p.tiles); });
      var withPlays = parsed.filter(function (p) { return p.playsTotal != null; });
      var plays = withPlays.filter(function (p) { return p.series; })[0] || withPlays[0];
      if (plays) setOverview('sp-plays', num(plays.playsTotal), plays.range);

      var newest = files[0].uploadedAt;
      var details = [];
      parsed.forEach(function (p) { details = details.concat(p.details); });
      details.push(el('h3', { class: 'ck-section-title', text: 'Uploaded files' }));
      details.push(el('ul', { class: 'ck-quotes' }, files.map(function (f) {
        var remove = el('button', { type: 'button', class: 'ck-btn ck-btn-quiet', text: 'Remove' });
        remove.addEventListener('click', function () {
          remove.disabled = true;
          fetch(base + '?name=' + encodeURIComponent(f.name), { method: 'DELETE', headers: auth })
            .then(reloadSpotify, reloadSpotify);
        });
        return el('li', { class: 'ck-file' }, [
          el('span', { text: f.name + ' · uploaded ' + (f.uploadedAt ? daysAgo(f.uploadedAt) : '—') + (f.shadowed ? ' · older copy, not shown' : '') }), remove,
        ]);
      })));
      details.push(uploader);

      return {
        status: 'ok', statusText: 'From upload, ' + (newest ? daysAgo(newest) : '—'),
        tiles: tiles.slice(0, 10),
        message: 'From your Spotify for Creators exports (' + files.length + ' file' + (files.length === 1 ? '' : 's') + '). Upload fresh exports to update.',
        details: details,
      };
    });
  }

  function reloadSpotify() {
    var p = PLATFORMS.filter(function (x) { return x.id === 'spotify'; })[0];
    return p.load().catch(function (err) {
      return { status: 'warn', statusText: 'Error', message: "Couldn't load Spotify: " + (err && err.message || err) };
    }).then(function (result) { renderCard(p, result); });
  }

  function spotifyUploader(base, auth) {
    var input = el('input', { type: 'file', accept: '.csv,text/csv', multiple: true, class: 'visually-hidden', id: 'ck-sp-file' });
    var label = el('label', { for: 'ck-sp-file', class: 'ck-btn', text: 'Upload CSV' });
    var status = el('span', { class: 'ck-updated' });
    input.addEventListener('change', function () {
      var files = [].slice.call(input.files || []);
      if (!files.length) return;
      status.textContent = 'Uploading…';
      Promise.all(files.map(function (file) {
        return file.text().then(function (text) {
          var name = file.name.replace(/[^\w .()-]/g, '_').slice(0, 120);
          return fetch(base + '?name=' + encodeURIComponent(name), {
            method: 'POST', body: text, headers: Object.assign({ 'Content-Type': 'text/csv' }, auth),
          }).then(function (res) {
            if (!res.ok) return res.json().catch(function () { return {}; }).then(function (b) {
              throw new Error(name + ': ' + ((b.error && b.error.message) || 'HTTP ' + res.status));
            });
          });
        });
      })).then(reloadSpotify, function (err) { status.textContent = err.message; });
    });
    return el('div', { class: 'ck-upload' }, [input, label, status]);
  }

  // Minimal RFC 4180 CSV parser (quotes, escaped quotes, CRLF).
  function parseCsv(text) {
    var rows = [], row = [], field = '', q = false;
    text = text.replace(/^﻿/, '');
    for (var i = 0; i < text.length; i++) {
      var c = text[i];
      if (q) {
        if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
        else if (c === '"') q = false;
        else field += c;
      } else if (c === '"') q = true;
      else if (c === ',') { row.push(field); field = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(field); field = '';
        if (row.some(function (v) { return v.trim() !== ''; })) rows.push(row);
        row = [];
      } else field += c;
    }
    row.push(field);
    if (row.some(function (v) { return v.trim() !== ''; })) rows.push(row);
    return rows;
  }

  function toNumber(v) {
    if (v == null) return null;
    var t = String(v).trim().replace(/[,\s%]/g, '');
    if (!t || isNaN(+t)) return null;
    return +t;
  }

  function toDate(v) {
    var t = String(v || '').trim();
    if (!/\d/.test(t) || /^\d+(\.\d+)?$/.test(t)) return null;
    var d = new Date(t);
    return isNaN(d) ? null : d;
  }

  function analyzeCsv(file) {
    var rows = parseCsv(file.csv || '');
    var header = (rows.shift() || []).map(function (h) { return h.trim(); });
    var share = function (col, test) {
      var vals = rows.map(function (r) { return r[col]; }).filter(function (v) { return v != null && String(v).trim() !== ''; });
      return vals.length ? vals.filter(test).length / vals.length : 0;
    };
    var cols = header.map(function (h, i) {
      return {
        name: h || 'Column ' + (i + 1), i: i,
        numeric: share(i, function (v) { return toNumber(v) != null; }) > 0.8,
        date: /date|day|week|month|time/i.test(h) || share(i, function (v) { return toDate(v) != null; }) > 0.8,
      };
    });
    // A named episode/title column means a per-episode export, even if it also has a release date.
    var titleCol = cols.filter(function (c) { return !c.numeric && /episode|title|name/i.test(c.name) && !/date/i.test(c.name); })[0];
    var dateCol = titleCol ? null : cols.filter(function (c) { return c.date && !c.numeric; })[0];
    if (!titleCol && !dateCol) titleCol = cols.filter(function (c) { return !c.numeric; })[0];
    var numCols = cols.filter(function (c) { return c.numeric && c !== dateCol; });
    var label = file.name.replace(/\.csv$/i, '').replace(/^TheCuleKids_/i, '').replace(/_/g, ' ');
    var out = { tiles: [], details: [], playsTotal: null, range: null };
    if (!numCols.length) {
      out.details.push(el('p', { class: 'ck-msg', text: file.name + ': no numeric columns found.' }));
      return out;
    }
    var cumulative = function (c) { return /follower|subscriber|total|cumulative|all.?time/i.test(c.name); };
    var playsCol = numCols.filter(function (c) { return /play|stream|start|listen|download/i.test(c.name); })[0];

    if (dateCol) {
      var series = rows.map(function (r) { return { d: toDate(r[dateCol.i]), r: r }; })
        .filter(function (x) { return x.d; })
        .sort(function (a, b) { return a.d - b.d; });
      if (!series.length) return out;
      var range = date(series[0].d) + ' – ' + date(series[series.length - 1].d);
      out.range = range;
      out.series = true;
      numCols.slice(0, 6).forEach(function (c) {
        var vals = series.map(function (x) { return toNumber(x.r[c.i]) || 0; });
        var total = vals.reduce(function (a, v) { return a + v; }, 0);
        if (cumulative(c)) {
          out.tiles.push(tile(c.name, num(vals[vals.length - 1]), 'as of ' + date(series[series.length - 1].d)));
        } else if (/audience|listener|unique/i.test(c.name)) {
          // Daily unique listeners can't be summed (the same person counts every day).
          out.tiles.push(tile(c.name + ', avg / day', num(Math.round(total / vals.length)), range));
        } else {
          out.tiles.push(tile(c.name, num(total), range));
        }
      });
      if (playsCol && !cumulative(playsCol)) {
        out.playsTotal = series.reduce(function (a, x) { return a + (toNumber(x.r[playsCol.i]) || 0); }, 0);
      }
      var chartCol = playsCol || numCols[0];
      var recent = series.slice(-60);
      out.details.push(el('h3', { class: 'ck-section-title', text: chartCol.name + ' by ' + dateCol.name.toLowerCase() + ' (' + label + ')' }));
      out.details.push(barChart(recent.map(function (x) {
        return { label: date(x.d), value: toNumber(x.r[chartCol.i]) || 0 };
      }), chartCol.name.toLowerCase(), chartCol.name + ' over time'));
      return out;
    }

    // Per-episode (or other per-item) export.
    var sortCol = playsCol || numCols[0];
    var items = rows.slice().sort(function (a, b) { return (toNumber(b[sortCol.i]) || 0) - (toNumber(a[sortCol.i]) || 0); });
    out.tiles.push(tile('Episodes', num(rows.length), 'all episodes in export'));
    numCols.slice(0, 2).forEach(function (c) {
      out.tiles.push(tile(c.name + (cumulative(c) ? '' : ', all episodes'),
        num(rows.reduce(function (a, r) { return a + (toNumber(r[c.i]) || 0); }, 0)), 'all episodes in export'));
    });
    if (playsCol) {
      out.playsTotal = rows.reduce(function (a, r) { return a + (toNumber(r[playsCol.i]) || 0); }, 0);
      out.range = 'all episodes, ' + label;
      out.tiles.push(tile(playsCol.name + ', avg / episode', num(rows.length ? Math.round(out.playsTotal / rows.length) : null), 'all episodes in export'));
    }
    var pubCol = cols.filter(function (c) { return c !== titleCol && c.date && !c.numeric; })[0];
    var tableCols = [titleCol || cols[0]].concat(pubCol ? [pubCol] : [], numCols.slice(0, 4));
    out.details.push(el('h3', { class: 'ck-section-title', text: 'Top episodes by ' + sortCol.name.toLowerCase() + ' (' + label + ')' }));
    out.details.push(table(tableCols.map(function (c) {
      return { label: c.name, num: c.numeric, get: function (r) {
        if (c.numeric) return num(toNumber(r[c.i]));
        if (c === pubCol) { var d = toDate(r[c.i]); return d ? date(d) : (r[c.i] || '—'); }
        return (r[c.i] || '').trim() || '—';
      } };
    }), items.slice(0, 15)));
    return out;
  }

  function loadTikTok() {
    var t = ACCOUNTS.tiktok;
    var worker = secrets && secrets.workerUrl && secrets.workerToken;
    var base = worker ? secrets.workerUrl.replace(/\/$/, '') : null;

    function embedFallback(status, statusText, message, extra) {
      // TikTok's official creator embed shows follower and like counts.
      var quote = el('blockquote', {
        class: 'tiktok-embed', cite: t.url, 'data-unique-id': t.handle, 'data-embed-type': 'creator',
        style: 'max-width: 780px; min-width: 288px; margin: 0;',
      }, el('section', null, link(t.url, '@' + t.handle)));
      setTimeout(function () {
        var old = document.querySelector('script[data-ck-tiktok]');
        if (old) old.remove();
        document.body.appendChild(el('script', { src: 'https://www.tiktok.com/embed.js', async: true, 'data-ck-tiktok': true }));
      }, 0);
      return { status: status, statusText: statusText, message: message, embed: el('div', null, [extra, quote]) };
    }

    if (!worker) {
      return Promise.resolve(embedFallback('warn', 'Embed only',
        "TikTok's own profile embed below shows followers and total likes. Detailed stats come through the dashboard's Worker."));
    }

    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, 25000);
    return fetch(base + '/tiktok/summary', { signal: ctrl.signal, headers: { Authorization: 'Bearer ' + secrets.workerToken } })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (body) {
          if (res.ok) return renderTikTok(body.user || {}, body.videos || []);
          if (res.status === 401) auth.expired();
          var err = body.error || {};
          if (err.code === 'not_connected') {
            var connect = el('p', { class: 'ck-msg' }, [
              auth.connectButton('tiktok', 'Connect TikTok', 'ck-link'),
              ' (one-time login as @' + t.handle + '; it stays connected for about a year).',
            ]);
            return embedFallback('off', 'Not connected', err.message + '.', connect);
          }
          throw new Error(err.message || 'HTTP ' + res.status);
        });
      })
      .finally(function () { clearTimeout(timer); });
  }

  function renderTikTok(user, rawVideos) {
    var sum = function (arr, k) { return arr.reduce(function (a, v) { return a + (v[k] || 0); }, 0); };
    var videos = rawVideos.map(function (v) {
      return {
        url: v.share_url, when: v.create_time ? v.create_time * 1000 : null,
        title: ((v.title || v.video_description || '').split('\n')[0].slice(0, 90)) || '(no caption)',
        views: v.view_count || 0, likes: v.like_count || 0, comments: v.comment_count || 0, shares: v.share_count || 0,
      };
    }).sort(function (a, b) { return (b.when || 0) - (a.when || 0); });
    var n = videos.length;
    var views = sum(videos, 'views');
    var engagement = views ? (sum(videos, 'likes') + sum(videos, 'comments') + sum(videos, 'shares')) / views : null;
    var recent = videos.filter(function (v) { return v.when && Date.now() - v.when < 30 * 86400000; });

    setOverview('tt-followers', num(user.follower_count));
    setOverview('tt-30d', num(sum(recent, 'views')), recent.length + ' video' + (recent.length === 1 ? '' : 's'));

    var tiles = [
      tile('Followers', num(user.follower_count)),
      tile('Total likes', num(user.likes_count)),
      tile('Videos', num(user.video_count)),
      tile('Avg views / video', num(n ? Math.round(views / n) : null), 'last ' + n + ' videos'),
      tile('Views, last 30 days', num(sum(recent, 'views')), 'on ' + recent.length + ' new videos'),
      tile('Shares', num(sum(videos, 'shares')), 'last ' + n + ' videos'),
      tile('Engagement rate', pct(engagement), 'likes + comments + shares ÷ views'),
    ];
    var cols = [
      { label: 'Video', get: function (v) { return v.url ? link(v.url, v.title) : v.title; } },
      { label: 'Posted', get: function (v) { return v.when ? date(v.when) : '—'; } },
      { label: 'Views', num: true, get: function (v) { return nfFull.format(v.views); } },
      { label: 'Likes', num: true, get: function (v) { return nfFull.format(v.likes); } },
      { label: 'Comments', num: true, get: function (v) { return nfFull.format(v.comments); } },
      { label: 'Shares', num: true, get: function (v) { return nfFull.format(v.shares); } },
    ];
    var chartItems = videos.slice(0, 16).reverse().map(function (v) { return { label: v.title, value: v.views }; });
    var top = videos.slice().sort(function (a, b) { return b.views - a.views; }).slice(0, 10);

    return {
      status: 'ok', statusText: 'Live', tiles: tiles,
      details: [
        el('h3', { class: 'ck-section-title', text: 'Views per video (last ' + chartItems.length + ', oldest → newest)' }),
        chartItems.length ? barChart(chartItems, 'views', 'TikTok views per video, oldest to newest') : el('p', { class: 'ck-msg', text: 'No videos yet.' }),
        el('h3', { class: 'ck-section-title', text: 'Top videos (of the last ' + n + ')' }),
        table(cols, top),
        el('h3', { class: 'ck-section-title', text: 'Recent videos' }),
        table(cols, videos.slice(0, 10)),
      ],
    };
  }

  // Instagram API with Unified login (graph.facebook.com), through the Worker,
  // which holds the token and isn't caught by ad blockers. Counts need
  // instagram_basic; reach/views/saves/shares need instagram_manage_insights
  // and are skipped quietly if it's missing.
  function loadInstagram() {
    var q = function (path, params) {
      return fetchJson(secrets.workerUrl + '/instagram/' + path + '?' + new URLSearchParams(params || {}),
        20000, { Authorization: 'Bearer ' + secrets.workerToken });
    };

    var igId = ACCOUNTS.instagram.userId
      ? Promise.resolve(ACCOUNTS.instagram.userId)
      : q('me/assigned_instagram_accounts', { fields: 'id,username' })
          .then(function (r) { return pickAccount(r && r.data); })
          .catch(function () {
            // Fallback for tokens tied to a Facebook Page instead of a system user.
            return q('me/accounts', { fields: 'instagram_business_account{id,username}' }).then(function (r) {
              return pickAccount((r.data || []).map(function (p) { return p.instagram_business_account; }).filter(Boolean));
            });
          });

    function pickAccount(list) {
      list = list || [];
      var match = list.filter(function (a) { return a.username && a.username.toLowerCase() === ACCOUNTS.instagram.handle; })[0];
      var acct = match || list[0];
      if (!acct) throw new Error('No Instagram account is shared with this token');
      return acct.id;
    }

    return igId.then(function (id) {
      var since = Math.floor((Date.now() - 28 * 86400000) / 1000), until = Math.floor(Date.now() / 1000);
      var totals = function (metric) {
        return q(id + '/insights', { metric: metric, period: 'day', metric_type: 'total_value', since: since, until: until })
          .then(function (r) {
            var out = {};
            (r.data || []).forEach(function (m) { out[m.name] = m.total_value ? m.total_value.value : null; });
            return out;
          })
          .catch(function () { return null; });
      };
      return Promise.all([
        q(id, { fields: 'username,name,followers_count,follows_count,media_count' }),
        q(id + '/media', { fields: 'id,caption,media_type,media_product_type,permalink,timestamp,like_count,comments_count', limit: 50 }),
        totals('reach,views,accounts_engaged,total_interactions'),
        totals('profile_views'),
        q(id + '/insights', { metric: 'follower_count', period: 'day', since: since, until: until })
          .then(function (r) {
            var vals = (r.data && r.data[0] && r.data[0].values) || [];
            return vals.reduce(function (a, v) { return a + (v.value || 0); }, 0);
          })
          .catch(function () { return null; }),
      ]);
    }).then(function (r) {
      var user = r[0];
      var posts = ((r[1] && r[1].data) || []).map(function (m) {
        return {
          id: m.id, url: m.permalink, when: m.timestamp,
          kind: m.media_product_type === 'REELS' ? 'Reel' : m.media_type === 'CAROUSEL_ALBUM' ? 'Carousel' : m.media_type === 'VIDEO' ? 'Video' : 'Photo',
          caption: (m.caption || '').split('\n')[0].slice(0, 90) || '(no caption)',
          likes: m.like_count || 0, comments: m.comments_count || 0,
        };
      });
      // Per-post reach/views/saves/shares for the most recent posts (insights permission only).
      var recent = posts.slice(0, 12);
      return Promise.all(recent.map(function (p) {
        return q(p.id + '/insights', { metric: 'reach,views,saved,shares' })
          .then(function (res) {
            (res.data || []).forEach(function (m) { p[m.name] = m.values && m.values[0] ? m.values[0].value : null; });
            return true;
          })
          .catch(function () { return false; });
      })).then(function (ok) {
        return renderInstagram(user, posts, r[2], r[3], r[4], ok.some(Boolean));
      });
    });
  }

  function renderInstagram(user, posts, acct, profile, newFollowers, hasPostInsights) {
    var sum = function (arr, k) { return arr.reduce(function (a, v) { return a + (v[k] || 0); }, 0); };
    var n = posts.length;
    var followers = user.followers_count;
    var avgEng = n ? (sum(posts, 'likes') + sum(posts, 'comments')) / n : null;
    var perFollower = followers && avgEng != null ? avgEng / followers : null;
    var last30 = posts.filter(function (p) { return Date.now() - new Date(p.when) < 30 * 86400000; }).length;
    var hasInsights = !!(acct || profile || hasPostInsights);

    setOverview('ig-followers', num(followers), newFollowers != null ? (newFollowers >= 0 ? '+' : '') + num(newFollowers) + ' in 28 days' : null);
    setOverview('ig-engage', avgEng == null ? '—' : num(Math.round(avgEng)), perFollower != null ? pct(perFollower) + ' of followers' : 'likes + comments');

    var tiles = [
      tile('Followers', num(followers), newFollowers != null ? (newFollowers >= 0 ? '+' : '') + num(newFollowers) + ' in 28 days' : null),
      tile('Posts', num(user.media_count), last30 + ' in last 30 days'),
      tile('Avg likes / post', num(n ? Math.round(sum(posts, 'likes') / n) : null), 'last ' + n + ' posts'),
      tile('Avg comments / post', num(n ? Math.round(sum(posts, 'comments') / n) : null), 'last ' + n + ' posts'),
      tile('Engagement rate', pct(perFollower), 'per post, ÷ followers'),
    ];
    if (acct) {
      tiles.push(tile('Accounts reached', num(acct.reach), 'last 28 days'));
      tiles.push(tile('Views', num(acct.views), 'last 28 days'));
      tiles.push(tile('Accounts engaged', num(acct.accounts_engaged), 'last 28 days'));
    }
    if (profile && profile.profile_views != null) tiles.push(tile('Profile visits', num(profile.profile_views), 'last 28 days'));

    var cols = [
      { label: 'Post', get: function (p) { return p.url ? link(p.url, p.caption) : p.caption; } },
      { label: 'Type', get: function (p) { return p.kind; } },
      { label: 'Posted', get: function (p) { return date(p.when); } },
      { label: 'Likes', num: true, get: function (p) { return nfFull.format(p.likes); } },
      { label: 'Comments', num: true, get: function (p) { return nfFull.format(p.comments); } },
    ];
    if (hasPostInsights) {
      ['views', 'reach', 'saved', 'shares'].forEach(function (k) {
        cols.push({ label: k === 'saved' ? 'Saves' : k[0].toUpperCase() + k.slice(1), num: true,
          get: function (p) { return p[k] == null ? '—' : nfFull.format(p[k]); } });
      });
    }
    var chartItems = posts.slice(0, 16).reverse().map(function (p) { return { label: p.caption, value: p.likes + p.comments }; });
    var top = posts.slice().sort(function (a, b) { return (b.likes + b.comments) - (a.likes + a.comments); }).slice(0, 10);

    return {
      status: 'ok', statusText: 'Live', tiles: tiles,
      message: hasInsights ? null : 'Reach, views, saves and shares need the instagram_manage_insights permission on the token.',
      details: [
        el('h3', { class: 'ck-section-title', text: 'Likes + comments per post (last ' + chartItems.length + ', oldest → newest)' }),
        chartItems.length ? barChart(chartItems, 'likes + comments', 'Likes plus comments per post, oldest to newest') : el('p', { class: 'ck-msg', text: 'No posts yet.' }),
        el('h3', { class: 'ck-section-title', text: 'Top posts (of the last ' + n + ')' }),
        table(cols, top),
        el('h3', { class: 'ck-section-title', text: 'Recent posts' + (hasPostInsights ? ' (views, reach, saves and shares for the latest 12)' : '') }),
        table(cols, posts.slice(0, 12)),
      ],
    };
  }

  /* ------------------------------------------------------------ render */

  function renderShell() {
    var overview = document.getElementById('ck-overview');
    overview.replaceChildren.apply(overview, OVERVIEW.map(function (o) {
      return el('div', { 'data-overview': o.key }, tile(o.label, '—', null, o.platform));
    }));

    var host = document.getElementById('ck-platforms');
    host.replaceChildren.apply(host, PLATFORMS.map(function (p) {
      return el('article', { class: 'ck-card', id: 'ck-' + p.id, 'data-platform': p.id }, [
        el('div', { class: 'ck-card-head' }, [
          el('h3', { class: 'ck-card-title' }, link(ACCOUNTS[p.id].url, p.name)),
          el('div', { class: 'ck-card-meta' }, [
            ACCOUNTS[p.id].studio ? el('a', {
              class: 'ck-studio', href: ACCOUNTS[p.id].studio.url, target: '_blank', rel: 'noopener noreferrer',
              text: ACCOUNTS[p.id].studio.label + ' ↗',
            }) : null,
            el('span', { class: 'ck-status', text: 'Loading…' }),
          ]),
        ]),
        el('div', { class: 'ck-card-body' }),
      ]);
    }));
  }

  function renderCard(p, result) {
    var card = document.getElementById('ck-' + p.id);
    var status = card.querySelector('.ck-status');
    status.className = 'ck-status is-' + result.status;
    status.textContent = result.statusText;
    var body = card.querySelector('.ck-card-body');
    body.replaceChildren();
    if (result.tiles) body.appendChild(el('div', { class: 'ck-tiles' }, result.tiles));
    if (result.message) body.appendChild(el('p', { class: 'ck-msg', text: result.message }));
    if (result.embed) body.appendChild(el('div', { class: 'ck-embed' }, result.embed));
    if (result.details) {
      body.appendChild(el('details', { class: 'ck-details' }, [el('summary', { text: 'Details' })].concat(result.details)));
    }
  }

  function loadAll() {
    var btn = document.getElementById('ck-refresh');
    btn.disabled = true;
    renderShell();
    return Promise.all(PLATFORMS.map(function (p) {
      return p.load().catch(function (err) {
        return { status: 'warn', statusText: 'Error', message: "Couldn't load " + p.name + ': ' + (err && err.message || err) };
      }).then(function (result) { renderCard(p, result); });
    })).then(function () {
      btn.disabled = false;
      document.getElementById('ck-updated').textContent = 'Updated ' +
        new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    });
  }

  /* -------------------------------------------------------------- gate */
  // Sign in with Google. The Worker checks Google's ID token against its
  // ALLOWED_EMAILS list and returns a session token (7 days), kept in this
  // browser's localStorage. Every Worker call sends it; nothing secret lives
  // in this page's code.

  function showGate(message) {
    document.getElementById('ck-dash').hidden = true;
    document.getElementById('ck-gate').hidden = false;
    var error = document.getElementById('ck-gate-error');
    error.textContent = message || '';
    error.hidden = !message;
    var slot = document.getElementById('ck-google');
    if (slot.childNodes.length) return;
    fetchJson(WORKER_URL + '/auth/config', 15000)
      .then(function (cfg) {
        return loadScript('https://accounts.google.com/gsi/client').then(function () { return cfg; });
      })
      .then(function (cfg) {
        google.accounts.id.initialize({
          client_id: cfg.clientId,
          callback: onGoogleCredential,
          auto_select: true,
          use_fedcm_for_prompt: true,
        });
        google.accounts.id.renderButton(slot, { theme: 'outline', size: 'large', text: 'signin_with', shape: 'pill' });
      })
      .catch(function (err) {
        error.textContent = 'Sign-in is unavailable right now: ' + (err && err.message || err);
        error.hidden = false;
      });
  }

  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      var s = el('script', { src: src, async: true });
      s.onload = resolve;
      s.onerror = function () { reject(new Error('Could not load Google sign-in (blocked by the browser?)')); };
      document.head.appendChild(s);
    });
  }

  function onGoogleCredential(response) {
    var error = document.getElementById('ck-gate-error');
    error.hidden = true;
    fetch(WORKER_URL + '/auth/google', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ credential: response.credential }),
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (body) {
        if (!res.ok || !body.session) throw new Error((body.error && body.error.message) || 'Sign-in failed (HTTP ' + res.status + ')');
        auth.save(body);
        showDashboard();
      });
    }).catch(function (err) {
      if (window.google) google.accounts.id.disableAutoSelect();
      error.textContent = err.message;
      error.hidden = false;
    });
  }

  function showDashboard() {
    secrets = { workerUrl: WORKER_URL, workerToken: auth.token() };
    document.getElementById('ck-gate').hidden = true;
    document.getElementById('ck-dash').hidden = false;
    document.getElementById('ck-lock').title = 'Signed in as ' + (auth.email() || 'unknown');
    loadAll();
  }

  function signOut() {
    var token = auth.token();
    auth.clear();
    if (window.google) google.accounts.id.disableAutoSelect();
    var done = function () { location.reload(); };
    if (!token) return done();
    fetch(WORKER_URL + '/auth/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + token } }).then(done, done);
  }

  document.getElementById('ck-refresh').addEventListener('click', loadAll);
  document.getElementById('ck-lock').addEventListener('click', signOut);
  window.addEventListener('ck-signed-out', function () { secrets = null; showGate('Your session ended. Sign in again.'); });

  if (auth.token()) showDashboard();
  else showGate();
})();
