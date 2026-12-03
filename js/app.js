/* 親子彙整網站 — 前端邏輯
 * 防白頁鐵律：fetch cache:'no-cache' + 時間戳 + 失敗重試
 */
(function () {
  'use strict';

  var DATA = [];
  var META = {};
  var CHARGE_SET = { '公家設施': 1, '免費設施': 1, '收費設施': 1 };
  var SRC_RE = /^來源(Google|Facebook|Instagram|部落格|論壇|官方|YouTube|票務平台)$/;
  var CITY_PREFIX = [];  // 由資料 location.city 推得，避免正則誤判

  // 區域分組（新竹以北＝北台灣；宜蘭照地理習慣歸東台灣）
  var REGION_SETS = {
    north: ['台北市', '新北市', '基隆市', '桃園市', '新竹市', '新竹縣'],
    central: ['苗栗縣', '台中市', '彰化縣', '南投縣', '雲林縣'],
    south: ['嘉義市', '嘉義縣', '台南市', '高雄市', '屏東縣'],
    east: ['宜蘭縣', '花蓮縣', '台東縣'],
    island: ['金門縣', '連江縣', '澎湖縣']
  };

  function isCityTag(t) {
    if (t === '台灣') return true;
    for (var i = 0; i < CITY_PREFIX.length; i++) {
      if (t.indexOf(CITY_PREFIX[i]) === 0) return true;
    }
    return false;
  }
  function tagGroup(t) {
    if (CHARGE_SET[t]) return 'charge';
    if (SRC_RE.test(t)) return 'src';
    if (t === '已歇業') return 'flag';
    if (isCityTag(t)) return 'city';
    return 'type';
  }

  var state = {
    q: '',
    charge: '',      // dropdown（同組 OR 於 tag 選取之上再收窄）
    city: '',
    region: '',      // 區域（north/central/south/east/island）
    type: '',
    date: '',        // 蒐集日期（YYYY-MM-DD）
    pub: '',         // 發佈時間區段（recent:天數 / year:YYYY / unknown）
    tags: new Set()  // tag cloud 點選（跨組 AND、同組 OR）
  };

  /* ---------- 標籤分組（isCityTag 於載入後建 CITY_PREFIX） ---------- */

  /* ---------- 防白頁 fetch ---------- */
  function fetchJSON(url, attempt) {
    attempt = attempt || 0;
    var sep = url.indexOf('?') >= 0 ? '&' : '?';
    return fetch(url + sep + '_=' + Date.now(), { cache: 'no-cache' })
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .catch(function (e) {
        if (attempt < 3) {
          return new Promise(function (res) {
            setTimeout(res, 400 * (attempt + 1));
          }).then(function () { return fetchJSON(url, attempt + 1); });
        }
        throw e;
      });
  }

  /* ---------- 筛选 ---------- */
  function selectedByGroup() {
    var g = { charge: new Set(), city: new Set(), type: new Set(), src: new Set(), flag: new Set() };
    state.tags.forEach(function (t) { g[tagGroup(t)].add(t); });
    if (state.charge) g.charge.add(state.charge);
    if (state.city) g.city.add(state.city);
    if (state.type) g.type.add(state.type);
    return g;
  }

  function matchSpot(s) {
    var g = selectedByGroup();
    // 跨組 AND：每個有選取的組，至少命中一個（同組 OR）
    var groups = ['charge', 'city', 'type', 'src', 'flag'];
    for (var i = 0; i < groups.length; i++) {
      var gname = groups[i];
      var set = g[gname];
      if (set.size > 0) {
        var hit = false;
        for (var j = 0; j < s.tags.length; j++) {
          var t = s.tags[j];
          if (set.has(t)) { hit = true; break; }
          // city 組支援「縣市 → 城市+區 標籤」前綴匹配
          if (gname === 'city') {
            var it = set.values(); var v;
            while (!(v = it.next()).done) {
              if (t.indexOf(v.value) === 0) { hit = true; break; }
            }
            if (hit) break;
          }
        }
        if (!hit) return false;
      }
    }
    // 區域篩選（北部含新竹；宜蘭歸東）
    if (state.region) {
      var set = REGION_SETS[state.region] || [];
      if (set.indexOf(s.location.city) < 0) return false;
    }
    // 蒐集日期篩選（collected_at 日期前綴）
    if (state.date) {
      var d = String(s.collected_at || s.first_seen_at || '');
      if (d.indexOf(state.date) !== 0) return false;
    }
    // 發佈時間區段篩選（published_at；無發佈時間者只在 unknown 區段出現）
    if (state.pub) {
      var p = String(s.published_at || '');
      if (state.pub === 'unknown') { if (p) return false; }
      else if (state.pub.indexOf('year:') === 0) { if (p.slice(0, 4) !== state.pub.slice(5)) return false; }
      else if (state.pub.indexOf('recent:') === 0) {
        if (!p) return false;
        var days = parseInt(state.pub.slice(7), 10);
        var cut = Date.now() - days * 86400000;
        var pt = Date.parse(p);
        if (!(pt >= cut)) return false;
      }
    }
    // 多重關鍵字（名稱／地點／評論，空格分隔，AND）
    if (state.q.trim()) {
      var blob = (s.name + ' ' + (s.location.city || '') + (s.location.district || '') + ' ' +
        (s.location.address || '') + ' ' + (s.comment || '') + ' ' + (s.sub_type || '') + ' ' + s.tags.join(' ')).toLowerCase();
      var words = state.q.trim().toLowerCase().split(/\s+/);
      for (var k = 0; k < words.length; k++) {
        if (blob.indexOf(words[k]) < 0) return false;
      }
    }
    return true;
  }

  /* ---------- 渲染 ---------- */
  function esc(x) {
    return String(x == null ? '' : x).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function kindIcon(k) { return k === '住宿' ? '🏨' : (k === '設施' ? '🎠' : '🏞️'); }

  function renderCard(s) {
    var closed = s.tags.indexOf('已歇業') >= 0;
    var img = s.image_url
      ? '<img class="img" loading="lazy" src="' + esc(s.image_url) + '" alt="' + esc(s.name) + '" onerror="this.outerHTML=\'<div class=ph>🧸</div>\'">'
      : '<div class="ph">' + kindIcon(s.kind) + '</div>';
    var tags = s.tags.filter(function (t) {
      return !CHARGE_SET[t] && !isCityTag(t) && t !== '已歇業';
    }).slice(0, 5).map(function (t) { return '<span class="mini">' + esc(t) + '</span>'; }).join('');
    var price = s.price && s.price !== '待彙整' && s.price.indexOf('待彙整') < 0
      ? esc(s.price) : '價格待彙整';
    var hours = s.hours && s.hours.indexOf('待彙整') < 0 ? esc(s.hours) : '營業時間待彙整';
    return '<article class="card">' + img +
      '<div class="body">' +
      '<h3>' + esc(s.name) +
        '<span class="badge kind">' + esc(s.kind) + '</span>' +
        (closed ? '<span class="badge closed">已歇業</span>' : '') +
        (CHARGE_SET[s.tags[0]] ? '<span class="badge charge">' + esc(s.tags.filter(function (t) { return CHARGE_SET[t]; })[0] || '') + '</span>' : '') +
      '</h3>' +
      '<div class="tags">' + tags + '</div>' +
      '<div class="meta">📍 ' + esc(s.location.address || (s.location.city + (s.location.district || ''))) + '</div>' +
      '<div class="meta">🕒 ' + hours + '</div>' +
      (s.collected_at ? '<div class="meta">🗓 蒐集於 ' + esc(String(s.collected_at).replace('T', ' ').slice(0, 16)) + '</div>' : '') +
      (s.published_at ? '<div class="meta">📤 來源發佈於 ' + esc(String(s.published_at).replace('T', ' ').slice(0, 16)) + '</div>' : '') +
      '<div class="price">💰 ' + price + '</div>' +
      (s.comment ? '<div class="cmt">💬 ' + esc(s.comment) + '</div>' : '') +
      '<a class="srcbtn" href="' + esc(s.source_url) + '" target="_blank" rel="noopener">查看來源 ↗</a>' +
      '</div></article>';
  }

  function render() {
    var list = DATA.filter(matchSpot);
    document.getElementById('grid').innerHTML = list.map(renderCard).join('');
    document.getElementById('count').textContent = list.length;
    document.getElementById('empty').hidden = list.length > 0;
    // 收合钮上的作用中篩選數
    var n = state.tags.size;
    if (state.charge) n++;
    if (state.city) n++;
    if (state.region) n++;
    if (state.type) n++;
    if (state.date) n++;
    if (state.pub) n++;
    if (state.q.trim()) n++;
    document.getElementById('foldCount').textContent = n ? '（' + n + '）' : '';
    // tag 雲高亮
    var chips = document.querySelectorAll('#tagCloud .tag');
    for (var i = 0; i < chips.length; i++) {
      var t = chips[i].dataset.tag;
      var on = state.tags.has(t) ||
        (CHARGE_SET[t] && state.charge === t) ||
        (isCityTag(t) && state.city === t) ||
        (!CHARGE_SET[t] && !isCityTag(t) && !SRC_RE.test(t) && t !== '已歇業' && state.type === t);
      chips[i].classList.toggle('on', on);
    }
  }

  /* ---------- 控件初始化 ---------- */
  function uniq(arr) { return Object.keys(arr.reduce(function (m, k) { m[k] = 1; return m; }, {})); }

  function initControls() {
    var charges = [], cities = {}, types = [], cloud = {};
    DATA.forEach(function (s) {
      var c = (s.location && s.location.city) || '';
      if (c) cities[c] = (cities[c] || 0) + 1;
      s.tags.forEach(function (t) {
        var g = tagGroup(t);
        if (g === 'charge' && charges.indexOf(t) < 0) charges.push(t);
        if (g === 'type' && types.indexOf(t) < 0) types.push(t);
        cloud[t] = (cloud[t] || 0) + 1;
      });
    });
    var selC = document.getElementById('selCharge');
    charges.forEach(function (t) { var o = document.createElement('option'); o.value = t; o.textContent = t; selC.appendChild(o); });
    var selCity = document.getElementById('selCity');
    Object.keys(cities).sort().forEach(function (t) { var o = document.createElement('option'); o.value = t; o.textContent = t + '（' + cities[t] + '）'; selCity.appendChild(o); });
    // 區域下拉補筆數（依資料實際分佈）
    var selR = document.getElementById('selRegion');
    var regN = {};
    DATA.forEach(function (s) {
      Object.keys(REGION_SETS).forEach(function (r) {
        if (REGION_SETS[r].indexOf(s.location.city) >= 0) regN[r] = (regN[r] || 0) + 1;
      });
    });
    Array.prototype.forEach.call(selR.options, function (o) {
      if (o.value && regN[o.value]) o.textContent = o.text + '（' + regN[o.value] + '）';
    });
    var selT = document.getElementById('selType');
    types.sort().forEach(function (t) { var o = document.createElement('option'); o.value = t; o.textContent = t; selT.appendChild(o); });
    // 蒐集日期下拉（由資料 collected_at 推得，附筆數）
    var dates = {};
    DATA.forEach(function (s) {
      var d = String(s.collected_at || s.first_seen_at || '').slice(0, 10);
      if (d) dates[d] = (dates[d] || 0) + 1;
    });
    var selD = document.getElementById('selDate');
    Object.keys(dates).sort().reverse().forEach(function (d) {
      var o = document.createElement('option'); o.value = d; o.textContent = d + '（' + dates[d] + '）'; selD.appendChild(o);
    });
    // 發佈時間區段下拉（近N天＋逐年＋未標註；依資料實際分佈生成）
    var pubY = {}, pubN = { '90': 0, '180': 0, '365': 0 }, pubUnknown = 0;
    var now = Date.now();
    DATA.forEach(function (s) {
      var p = String(s.published_at || '');
      if (!p) { pubUnknown++; return; }
      pubY[p.slice(0, 4)] = (pubY[p.slice(0, 4)] || 0) + 1;
      var pt = Date.parse(p);
      if (pt >= now - 90 * 86400000) pubN['90']++;
      if (pt >= now - 180 * 86400000) pubN['180']++;
      if (pt >= now - 365 * 86400000) pubN['365']++;
    });
    var selP = document.getElementById('selPub');
    [['90', '近 3 個月'], ['180', '近半年'], ['365', '近一年']].forEach(function (r) {
      if (pubN[r[0]]) { var o = document.createElement('option'); o.value = 'recent:' + r[0]; o.textContent = r[1] + '（' + pubN[r[0]] + '）'; selP.appendChild(o); }
    });
    Object.keys(pubY).sort().reverse().forEach(function (y) {
      var o = document.createElement('option'); o.value = 'year:' + y; o.textContent = y + ' 年（' + pubY[y] + '）'; selP.appendChild(o);
    });
    if (pubUnknown) { var ou = document.createElement('option'); ou.value = 'unknown'; ou.textContent = '未標註（' + pubUnknown + '）'; selP.appendChild(ou); }

    var tc = document.getElementById('tagCloud');
    var order = Object.keys(cloud).filter(function (t) { return tagGroup(t) !== 'city' && cloud[t] >= 2; })
      .sort(function (a, b) { return cloud[b] - cloud[a]; }).slice(0, 28);
    tc.innerHTML = order.map(function (t) {
      return '<button type="button" class="tag' + (t === '已歇業' ? ' closed' : '') + '" data-tag="' + esc(t) + '">' + esc(t) + ' ' + cloud[t] + '</button>';
    }).join('');
    tc.addEventListener('click', function (e) {
      var b = e.target.closest('.tag');
      if (!b) return;
      var t = b.dataset.tag;
      if (state.tags.has(t)) { state.tags.delete(t); }
      else {
        state.tags.add(t);
        // 若與 dropdown 同組重疊，清掉 dropdown 避免互斥混淆
        var g = tagGroup(t);
        if (g === 'charge') { state.charge = ''; selC.value = ''; }
        if (g === 'city') { state.city = ''; selCity.value = ''; }
        if (g === 'type') { state.type = ''; selT.value = ''; }
      }
      render();
    });

    selC.addEventListener('change', function () { state.charge = this.value; syncDrop('charge'); render(); });
    selR.addEventListener('change', function () { state.region = this.value; state.city = ''; selCity.value = ''; render(); });
    selCity.addEventListener('change', function () { state.city = this.value; if (this.value && state.region && REGION_SETS[state.region].indexOf(this.value) < 0) { state.region = ''; selR.value = ''; } syncDrop('city'); render(); });
    selT.addEventListener('change', function () { state.type = this.value; syncDrop('type'); render(); });
    selD.addEventListener('change', function () { state.date = this.value; render(); });
    selP.addEventListener('change', function () { state.pub = this.value; render(); });

    document.getElementById('q').addEventListener('input', function () { state.q = this.value; render(); });
    document.getElementById('resetBtn').addEventListener('click', function () {
      state.q = ''; state.charge = ''; state.city = ''; state.region = ''; state.type = ''; state.date = ''; state.pub = ''; state.tags.clear();
      document.getElementById('q').value = ''; selC.value = ''; selCity.value = ''; selR.value = ''; selT.value = ''; selD.value = ''; selP.value = '';
      render();
    });
  }

  // dropdown 選了某 tag → 從 tag 雲同組移除點選，保持單一事實來源
  function syncDrop(g) {
    Array.from(state.tags).forEach(function (t) { if (tagGroup(t) === g) state.tags.delete(t); });
  }

  function renderMeta() {
    var st = document.getElementById('stats');
    var srcN = Object.keys(META.per_source_file || {}).length;
    st.textContent = '共 ' + META.total + ' 筆景點／住宿／設施｜' +
      (META.cities ? Object.keys(META.cities).length : 0) + ' 個縣市｜' + srcN + ' 類來源' +
      (META.updated ? '｜更新時間 ' + META.updated.replace('T', ' ') : '');
    document.getElementById('total').textContent = META.total || DATA.length;
  }

  /* ---------- 篩選面板收合 ---------- */
  function initFold() {
    var btn = document.getElementById('foldBtn');
    var body = document.getElementById('filterBody');
    function setFold(collapsed) {
      body.classList.toggle('collapsed', collapsed);
      btn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
      try { localStorage.setItem('ffFold', collapsed ? '1' : '0'); } catch (e) {}
    }
    btn.addEventListener('click', function () {
      setFold(!body.classList.contains('collapsed'));
    });
    // 記憶偏好；無偏好時手機預設收起、桌面展開
    var saved = null;
    try { saved = localStorage.getItem('ffFold'); } catch (e) {}
    setFold(saved !== null ? saved === '1' : window.innerWidth <= 640);
  }

  /* ---------- 啟動 ---------- */
  Promise.all([fetchJSON('data/spots.json'), fetchJSON('data/meta.json')])
    .then(function (res) {
      DATA = res[0]; META = res[1] || {};
      if (!Array.isArray(DATA) || DATA.length === 0) throw new Error('spots.json 空');
      // 由資料建立城市前綴表（供標籤分組與前綴匹配）
      CITY_PREFIX = Object.keys(DATA.reduce(function (m, s) {
        var c = (s.location && s.location.city) || '';
        if (c) m[c] = 1;
        return m;
      }, {}));
      initControls();
      initFold();
      renderMeta();
      render();
    })
    .catch(function (e) {
      document.getElementById('stats').textContent = '資料載入失敗：' + e.message + '（請重新整理或確認 data/ 目錄）';
      document.getElementById('grid').innerHTML = '<p style="grid-column:1/-1;color:#dc2626">載入失敗：' + esc(e.message) + '</p>';
    });
})();
