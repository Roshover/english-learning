/**
 * app.js — 极简单页应用：hash 路由 + 渲染 + 交互
 * 无框架、无构建，直接跑在浏览器里。
 */
(function () {
  'use strict';

  var app = document.getElementById('app');
  var pick = window.I18N.pick;
  var t = window.I18N.t;

  // 首页状态
  var activeTab = 'all';               // 'all' 或分类 key
  var searchTerm = '';

  // 场景页：是否显示中文（默认跟随界面语言）
  var showTranslation = window.I18N.getLang() === 'zh';

  // 当前场景页的逐句播放器（由 buildControls 创建）
  var player = null;
  // 当前场景（供单词卡片查词汇用）
  var currentScene = null;

  // 课程内容是否已从后端加载成功 / 加载是否失败（用于错误界面与重试）
  var contentLoaded = false;
  var contentLoadFailed = false;
  var lastContentError = null;

  // ---------- 工具 ----------
  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (k === 'class') node.className = attrs[k];
        else if (k === 'html') node.innerHTML = attrs[k];
        else if (k.indexOf('on') === 0 && typeof attrs[k] === 'function') {
          node.addEventListener(k.slice(2).toLowerCase(), attrs[k]);
        } else if (attrs[k] != null) {
          node.setAttribute(k, attrs[k]);
        }
      });
    }
    (children || []).forEach(function (c) {
      if (c == null) return;
      node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    });
    return node;
  }
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); }
  function getScene(id) { return (window.RTE_SCENES || {})[id]; }
  function categories() { return ((window.RTE_INDEX && window.RTE_INDEX.categories) || []); }

  // 对话台词朗读：按 roleKey 选左右两路角色声音（无 roleKey 时与渲染一致归入左侧）
  function dialogueSpeakOptions(line) {
    return line && line.roleKey ? { roleKey: line.roleKey } : { side: 'left' };
  }

  // ---------- 内容加载：只走后端 API（API-only，没有静态回退） ----------
  // 从分类清单里收集去重后的场景 id（保持清单顺序）
  function collectSceneIds(cats) {
    var ids = [];
    cats.forEach(function (c) {
      (c.sceneIds || []).forEach(function (id) { if (ids.indexOf(id) < 0) ids.push(id); });
    });
    return ids;
  }

  /**
   * 加载失败时的明确错误界面（双语 + 重试按钮）。
   * 错误不静默：同时打印到 console，方便排查后端是否启动 / 内容是否校验通过。
   */
  function renderContentError(error) {
    clear(app);
    var detail = error && error.message ? String(error.message) : String(error || '');
    var fileProtocol = !!(window.API && typeof window.API.isProbablyFileProtocol === 'function' && window.API.isProbablyFileProtocol());
    var box = el('div', { class: 'empty-state load-error' }, [
      el('div', { class: 'empty-emoji' }, ['⚠️']),
      el('h2', { class: 'load-error-title' }, [t('contentErrorTitle')]),
      el('p', {}, [t('contentErrorBody')]),
      fileProtocol ? el('p', { class: 'load-error-hint' }, [t('contentErrorFile')]) : null,
      detail ? el('p', { class: 'load-error-detail' }, [detail]) : null,
      el('div', { class: 'load-error-actions' }, [
        el('button', {
          class: 'ctrl-btn primary',
          type: 'button',
          onclick: function () { loadContent(function () { router(); }); }
        }, [t('retry')])
      ])
    ]);
    app.appendChild(box);
  }

  function showContentError(error) {
    contentLoaded = false;
    contentLoadFailed = true;
    lastContentError = error;
    window.RTE_MODE = undefined;
    console.error('[content] 加载课程内容失败：', error);
    renderContentError(error);
  }

  /**
   * 加载内容，全部成功后才填充 window.RTE_INDEX / RTE_PATTERNS / RTE_SCENES /
   * RTE_GLOSSARY / RTE_COMMON，然后回调。
   *   1) 并行请求分类、句型、词库（lexicon）；
   *   2) 按分类里的 sceneIds 取场景 bundle；
   *   3) 任何一步失败（网络错误、接口失败、分类为空、数据不完整）都显示错误界面，
   *      不填充任何内容，也不静默降级（已经没有 data/*.js 静态数据）。
   */
  // 与内容并行请求本地 Kokoro 声音清单；任何失败都静默降级为「不可用」，
  // 绝不影响内容加载（后端未接 / 404 / 超时都只是没有服务端声音可选项）。
  function loadTtsVoices() {
    if (!window.API || typeof window.API.getTtsVoices !== 'function') {
      return Promise.resolve(null);
    }
    try {
      return window.API.getTtsVoices().then(
        function (info) { return info; },
        function () { return null; }
      );
    } catch (e) {
      return Promise.resolve(null);
    }
  }

  // 注册服务器声音（须在 router() 之前完成，对话默认角色声才会优先 Kokoro）
  function applyTtsVoices(info) {
    if (!window.Speech || typeof window.Speech.registerServerVoices !== 'function') return;
    try {
      window.Speech.registerServerVoices(info);
    } catch (e) {
      // 语音注册失败不影响内容与既有朗读
    }
  }

  function loadContent(done) {
    if (!window.API || typeof window.API.getCategories !== 'function' ||
        typeof window.API.getPatterns !== 'function' ||
        typeof window.API.getScenesBundle !== 'function' ||
        typeof window.API.getLexicon !== 'function') {
      showContentError(new Error(pick({ zh: '接口客户端未加载或版本过旧（js/api.js）', en: 'API client is missing or outdated (js/api.js)' })));
      return;
    }

    // file:// 下没有任何后端接口；错误界面会额外提示改用 http://localhost:3000
    if (typeof window.API.isProbablyFileProtocol === 'function' && window.API.isProbablyFileProtocol()) {
      showContentError(new Error('file://'));
      return;
    }

    function finish(cats, patterns, scenes, lexicon) {
      var byId = {};
      scenes.forEach(function (s) { byId[s.id] = s; });
      var ids = collectSceneIds(cats);
      var missing = ids.filter(function (id) { return !byId[id]; });
      if (missing.length) throw new Error('缺少场景：' + missing.join(', '));
      if (!patterns || !Array.isArray(patterns.categories)) throw new Error('句型数据格式不正确');
      if (!lexicon || !lexicon.glossary || typeof lexicon.glossary !== 'object' ||
          !lexicon.common || typeof lexicon.common !== 'object') {
        throw new Error('词库数据格式不正确');
      }
      window.RTE_INDEX = { categories: cats };
      window.RTE_PATTERNS = patterns;
      window.RTE_SCENES = byId;
      window.RTE_GLOSSARY = lexicon.glossary;
      window.RTE_COMMON = lexicon.common;
      window.RTE_MODE = 'api';
      contentLoaded = true;
      contentLoadFailed = false;
      lastContentError = null;
      console.info('[content] 数据来源：后端接口（' + cats.length + ' 个分类 / ' + scenes.length +
        ' 个场景 / ' + Object.keys(lexicon.glossary).length + ' 个词库词条）');
      done();
    }

    try {
      Promise.all([
        window.API.getCategories(),
        window.API.getPatterns(),
        window.API.getLexicon(),
        loadTtsVoices()
      ]).then(function (res) {
        applyTtsVoices(res[3]);
        var cats = res[0];
        if (!Array.isArray(cats) || !cats.length) throw new Error('分类为空');
        var ids = collectSceneIds(cats);
        return window.API.getScenesBundle(ids).then(function (scenes) {
          if (!Array.isArray(scenes)) throw new Error('场景数据格式不正确');
          finish(cats, res[1], scenes, res[2]);
        });
      }).catch(function (error) {
        showContentError(error);
      });
    } catch (error) {
      showContentError(error);
    }
  }

  function scenesOfCategory(cat) {
    return cat.sceneIds.map(getScene).filter(Boolean);
  }
  function allScenesWithCat() {
    var out = [];
    categories().forEach(function (cat) {
      scenesOfCategory(cat).forEach(function (s) { out.push({ cat: cat, scene: s }); });
    });
    return out;
  }

  // 英文句子 → 可点击单词
  function renderClickableEnglish(text) {
    var frag = document.createDocumentFragment();
    var parts = text.match(/[A-Za-z']+|[^A-Za-z']+/g) || [text];
    parts.forEach(function (p) {
      if (/[A-Za-z']/.test(p)) {
        frag.appendChild(el('span', {
          class: 'word',
          onclick: function (e) { e.stopPropagation(); showWordCard(this, p); }
        }, [p]));
      } else {
        frag.appendChild(document.createTextNode(p));
      }
    });
    return frag;
  }

  // ---------- 单词释义卡片 ----------
  var wordCardEl = null;
  var wordCardAnchor = null;

  function closeWordCard() {
    if (!wordCardEl) return;
    if (wordCardEl.parentNode) wordCardEl.parentNode.removeChild(wordCardEl);
    wordCardEl = null; wordCardAnchor = null;
    document.removeEventListener('click', onDocClickForCard, true);
    window.removeEventListener('scroll', repositionCard, true);
    window.removeEventListener('resize', repositionCard);
  }
  function onDocClickForCard(e) {
    if (wordCardEl && !wordCardEl.contains(e.target) && !(e.target.classList && e.target.classList.contains('word'))) {
      closeWordCard();
    }
  }
  // 通用浮层定位：把 cardEl 放到 anchor 附近（放不下就翻到上方/贴边）
  function placeCard(cardEl, anchor) {
    if (!cardEl || !anchor) return;
    var r = anchor.getBoundingClientRect();
    var cw = Math.min(320, window.innerWidth - 24);
    cardEl.style.width = cw + 'px';
    var ch = cardEl.offsetHeight;
    var top = r.bottom + 8;
    if (top + ch > window.innerHeight - 10) {
      var above = r.top - 8 - ch;
      top = above > 10 ? above : Math.max(10, window.innerHeight - 10 - ch);
    }
    var left = r.left;
    if (left + cw > window.innerWidth - 12) left = window.innerWidth - 12 - cw;
    if (left < 12) left = 12;
    cardEl.style.top = top + 'px';
    cardEl.style.left = left + 'px';
  }
  function positionCard() { placeCard(wordCardEl, wordCardAnchor); }
  function repositionCard() { positionCard(); }

  function collocationRow(c) {
    var en = c.en || c;
    return el('div', { class: 'wc-collo', onclick: function () { window.Speech.speak(en); } }, [
      el('span', { class: 'wc-collo-en' }, [en]),
      c.zh ? el('span', { class: 'wc-collo-zh' }, [c.zh]) : null,
      el('span', { class: 'wc-collo-spk' }, ['🔊'])
    ]);
  }

  function showWordCard(anchorEl, rawWord) {
    closeWordCard();
    var vocab = currentScene ? currentScene.vocabulary : null;
    var displayWord = rawWord.replace(/^[^A-Za-z'-]+/, '').replace(/[^A-Za-z'-]+$/, '');

    var card = el('div', { class: 'word-card' });
    var phonSpan = el('span', { class: 'wc-phon' }, ['']);

    // 收藏用的条目（查到释义后会更新 meaning/phonetic）
    var entry = { word: displayWord, phonetic: '', meaning: '', scene: currentScene ? pick(currentScene.title) : '' };
    var starBtn = el('button', { class: 'wc-star', title: t('addFav') }, ['☆']);
    function updateStar() {
      var on = window.WordBook.has(entry.word);
      starBtn.textContent = on ? '★' : '☆';
      starBtn.classList.toggle('on', on);
      starBtn.title = on ? t('remFav') : t('addFav');
    }
    starBtn.addEventListener('click', function (e) { e.stopPropagation(); window.WordBook.toggle(entry); updateStar(); });
    updateStar();

    card.appendChild(el('div', { class: 'wc-head' }, [
      el('span', { class: 'wc-word' }, [displayWord]),
      phonSpan,
      el('button', { class: 'btn-speak', title: '朗读', onclick: function (e) { e.stopPropagation(); window.Speech.speak(displayWord); } }, ['🔊']),
      starBtn,
      el('button', { class: 'wc-close', title: '关闭', onclick: function (e) { e.stopPropagation(); closeWordCard(); } }, ['×'])
    ]));
    var body = el('div', { class: 'wc-body' });
    card.appendChild(body);

    var loading = el('div', { class: 'wc-meaning wc-loading' }, [pick({ zh: '查询中…', en: 'Looking up…' })]);
    body.appendChild(loading);

    document.body.appendChild(card);
    wordCardEl = card; wordCardAnchor = anchorEl;
    positionCard();
    setTimeout(function () {
      document.addEventListener('click', onDocClickForCard, true);
      window.addEventListener('scroll', repositionCard, true);
      window.addEventListener('resize', repositionCard);
    }, 0);

    function clearBody() { clear(body); }

    function renderLocal(local) {
      clearBody();
      if (local.phonetic) phonSpan.textContent = local.phonetic;

      // 词性标签：glossary/词汇自带 pos；ECDICT/common 则从中文释义开头解析（如 "n. 有效性…"）
      var meaningText = local.meaning ? pick(local.meaning) : '';
      var posText = local.pos || '';
      if (!posText && meaningText) {
        var m = /^([a-zA-Z]{1,5}\.)\s*/.exec(meaningText);
        if (m) { posText = m[1]; meaningText = meaningText.slice(m[0].length); }
      }
      if (posText) body.appendChild(el('span', { class: 'wc-pos' }, [posText]));
      if (meaningText) body.appendChild(el('div', { class: 'wc-meaning' }, [meaningText]));

      if (local.collocations && local.collocations.length) {
        body.appendChild(el('div', { class: 'wc-sub' }, [pick({ zh: '常用搭配', en: 'Common collocations' })]));
        body.appendChild(el('div', { class: 'wc-collos' }, local.collocations.map(collocationRow)));
      }
      if (local.example) {
        body.appendChild(el('div', { class: 'wc-example' }, [
          el('span', { class: 'ex-label' }, [t('example') + '：']),
          el('span', { class: 'ex-en' }, [local.example])
        ]));
      } else {
        // ECDICT 无例句：有网时自动补一个例句（无网静默跳过）
        window.Dict.fetchExample(rawWord).then(function (ex) {
          if (wordCardEl !== card || !ex) return;
          body.appendChild(el('div', { class: 'wc-example' }, [
            el('span', { class: 'ex-label' }, [t('example') + '：']),
            el('span', { class: 'ex-en' }, [ex])
          ]));
          positionCard();
        });
      }
      entry.phonetic = local.phonetic || entry.phonetic;
      entry.meaning = meaningText || (local.meaning ? pick(local.meaning) : entry.meaning);
      positionCard();
    }

    function renderOnline() {
      window.Dict.fetchOnline(rawWord).then(function (res) {
        if (wordCardEl !== card) return; // 卡片已关闭或被替换
        clearBody();
        if (!res || (!res.zh && (!res.defs || !res.defs.length))) {
          body.appendChild(el('div', { class: 'wc-meaning' }, [pick({ zh: '没查到该词，点 🔊 可听发音。', en: 'Not found. Tap 🔊 to hear it.' })]));
          positionCard();
          return;
        }
        if (res.phonetic) phonSpan.textContent = res.phonetic;
        if (res.zh) body.appendChild(el('div', { class: 'wc-meaning' }, [res.zh]));
        (res.defs || []).forEach(function (d) {
          body.appendChild(el('div', { class: 'wc-onlinedef' }, [
            d.pos ? el('span', { class: 'wc-pos' }, [d.pos]) : null,
            el('div', { class: 'wc-meaning' }, [d.def]),
            d.example ? el('div', { class: 'wc-example' }, [el('span', { class: 'ex-en' }, ['“' + d.example + '”'])]) : null
          ]));
        });
        body.appendChild(el('div', { class: 'wc-tip' }, [t('onlineHint')]));
        entry.phonetic = entry.phonetic || res.phonetic || '';
        entry.meaning = res.zh || (res.defs[0] && res.defs[0].def) || entry.meaning;
        positionCard();
      });
    }

    // 1) 先用本地词库（场景/glossary/common）即时查，不联网
    var eager = window.Dict.lookupLocal(rawWord, vocab);
    if (eager) { renderLocal(eager); return; }

    // 2) 本地没有 → 问后端词典服务 → 仍没有则联网兜底
    window.Dict.lookup(rawWord, vocab).then(function (local) {
      if (wordCardEl !== card) return;
      if (local) renderLocal(local);
      else renderOnline();
    });
  }

  // ---------- 首页 ----------
  function renderHome() {
    clear(app);

    app.appendChild(el('section', { class: 'hero' }, [
      el('h1', { class: 'hero-title' }, [t('homeHeadline')]),
      el('p', { class: 'hero-sub' }, [t('homeSub')]),
      window.Speech.isSupported() ? null : el('p', { class: 'warn' }, ['⚠️ ' + t('speechUnsupported')])
    ]));

    // 搜索框
    var search = el('input', {
      class: 'search-input', type: 'search',
      placeholder: pick({ zh: '搜索场景，如“酒店”“会议”…', en: 'Search scenarios…' }),
      value: searchTerm
    });
    search.addEventListener('input', function () {
      searchTerm = search.value.trim().toLowerCase();
      renderSceneList(listWrap);
    });
    app.appendChild(el('div', { class: 'search-wrap' }, [
      el('span', { class: 'search-icon' }, ['🔍']), search
    ]));

    // 分类 tab
    var tabs = el('div', { class: 'tabs' });
    var tabDefs = [{ key: 'all', name: { zh: '全部', en: 'All' }, icon: '✨' }].concat(
      categories().map(function (c) { return { key: c.key, name: c.name, icon: c.icon }; })
    );
    tabDefs.forEach(function (td) {
      var count = td.key === 'all'
        ? allScenesWithCat().length
        : scenesOfCategory(categories().filter(function (c) { return c.key === td.key; })[0] || { sceneIds: [] }).length;
      var tab = el('button', { class: 'tab' + (activeTab === td.key ? ' active' : '') }, [
        el('span', {}, [td.icon + ' ' + pick(td.name)]),
        el('span', { class: 'tab-count' }, [String(count)])
      ]);
      tab.addEventListener('click', function () {
        activeTab = td.key;
        tabs.querySelectorAll('.tab').forEach(function (n) { n.classList.remove('active'); });
        tab.classList.add('active');
        renderSceneList(listWrap);
      });
      tabs.appendChild(tab);
    });
    app.appendChild(tabs);

    var listWrap = el('div', { class: 'scene-list' });
    app.appendChild(listWrap);
    renderSceneList(listWrap);
  }

  function sceneMatchesSearch(s) {
    if (!searchTerm) return true;
    var hay = (pick(s.title) + ' ' + pick(s.scene) + ' ' + s.title.en + ' ' +
      (s.vocabulary || []).map(function (v) { return v.word; }).join(' ')).toLowerCase();
    return hay.indexOf(searchTerm) !== -1;
  }

  function renderSceneList(wrap) {
    clear(wrap);
    var items = allScenesWithCat().filter(function (x) {
      var inTab = activeTab === 'all' || x.cat.key === activeTab;
      return inTab && sceneMatchesSearch(x.scene);
    });

    if (!items.length) {
      wrap.appendChild(el('div', { class: 'empty-state' }, [
        el('div', { class: 'empty-emoji' }, ['🗂️']),
        el('p', {}, [pick({ zh: '这个分类还没有场景，敬请期待…', en: 'No scenarios here yet — coming soon.' })])
      ]));
      return;
    }

    var grid = el('div', { class: 'scene-grid' });
    items.forEach(function (x) {
      var s = x.scene;
      grid.appendChild(el('a', { class: 'scene-card', href: '#/scene/' + s.id }, [
        el('div', { class: 'scene-icon' }, [s.icon || '💬']),
        el('div', { class: 'scene-meta' }, [
          el('div', { class: 'scene-catline' }, [x.cat.icon + ' ' + pick(x.cat.name)]),
          el('h3', {}, [pick(s.title)]),
          el('p', {}, [pick(s.scene)]),
          el('div', { class: 'scene-tags' }, [
            el('span', { class: 'scene-tag' }, ['📘 ' + (s.vocabulary ? s.vocabulary.length : 0) + ' ' + pick({ zh: '词', en: 'words' })]),
            el('span', { class: 'scene-tag' }, ['💬 ' + (s.dialogue || []).filter(function (d) { return d.en; }).length + ' ' + pick({ zh: '句', en: 'lines' })]),
            el('span', { class: 'scene-tag' }, ['⏱ ' + (s.minutes || 5) + ' ' + t('minutes')]),
            s.level ? el('span', { class: 'scene-tag level' }, [pick(s.level)]) : null
          ])
        ])
      ]));
    });
    wrap.appendChild(grid);
  }

  // ---------- 场景页 ----------
  function renderScene(id, lineIndex) {
    var s = getScene(id);
    if (!s) { location.hash = '#/'; return; }
    window.Speech.stop();
    closeWordCard();
    closeNoteCard();
    currentScene = s;
    clear(app);

    app.appendChild(el('div', { class: 'scene-top' }, [
      el('a', { class: 'btn-ghost', href: '#/' }, ['← ' + t('backHome')]),
      el('div', { class: 'scene-title-block' }, [
        el('h1', {}, [(s.icon || '') + ' ' + pick(s.title)]),
        s.level ? el('span', { class: 'scene-level-badge' }, [pick(s.level)]) : null,
        el('p', { class: 'scene-desc' }, [pick(s.scene)])
      ])
    ]));

    // 词汇预习（可折叠）
    app.appendChild(buildVocabPanel(s));

    // 控制条（含逐句播放器）
    var controls = buildControls(s);
    player = controls.player;
    app.appendChild(controls.node);

    // 对话
    var dialogueWrap = el('section', { class: 'panel' }, [
      el('div', { class: 'panel-head' }, [
        el('h2', {}, ['💬 ' + t('dialogueTitle')]),
        el('span', { class: 'panel-hint' }, [t('tapWordHint')])
      ])
    ]);
    var lines = el('div', { class: 'dialogue' });
    (s.dialogue || []).forEach(function (line, i) {
      if (line.divider) {
        lines.appendChild(el('div', { class: 'dialogue-divider' }, [
          el('span', {}, [pick(line.divider)])
        ]));
      } else {
        lines.appendChild(renderLine(line, i));
      }
    });
    dialogueWrap.appendChild(lines);
    app.appendChild(dialogueWrap);

    controls.bind(lines, s);

    // 从复习中心「去该句」跳转过来：滚动到该句并闪一下
    if (lineIndex != null && lineIndex !== '') {
      setTimeout(function () {
        var target = lines.querySelector('.turn[data-index="' + lineIndex + '"]');
        if (target) {
          target.scrollIntoView({ behavior: 'smooth', block: 'center' });
          target.classList.add('flash');
          setTimeout(function () { target.classList.remove('flash'); }, 1600);
        }
      }, 60);
    }
  }

  function buildVocabPanel(s) {
    var body = el('div', { class: 'vocab-grid' }, (s.vocabulary || []).map(function (v) {
      return el('div', { class: 'vocab-card' }, [
        el('div', { class: 'vocab-head' }, [
          el('span', { class: 'vocab-word' }, [v.word]),
          v.phonetic ? el('span', { class: 'vocab-phon' }, [v.phonetic]) : null,
          v.pos ? el('span', { class: 'vocab-pos' }, [v.pos]) : null,
          el('button', { class: 'btn-speak', title: '朗读',
            onclick: function () { window.Speech.speak(v.word + '. ' + (v.example || '')); } }, ['🔊'])
        ]),
        el('div', { class: 'vocab-meaning' }, [pick(v.meaning)]),
        v.example ? el('div', { class: 'vocab-example' }, [
          el('span', { class: 'ex-label' }, [t('example') + '：']),
          el('span', { class: 'ex-en' }, [v.example])
        ]) : null
      ]);
    }));

    var panel = el('section', { class: 'panel collapsible open' });
    var chevron = el('span', { class: 'chevron' }, ['▾']);
    var head = el('button', { class: 'panel-head collapsible-head' }, [
      el('h2', {}, ['📘 ' + t('vocabTitle') + ' ',
        el('span', { class: 'count-badge' }, [String((s.vocabulary || []).length)])]),
      el('span', { class: 'collapsible-right' }, [
        el('span', { class: 'panel-hint' }, [t('vocabHint')]), chevron
      ])
    ]);
    head.addEventListener('click', function () { panel.classList.toggle('open'); });
    panel.appendChild(head);
    panel.appendChild(el('div', { class: 'collapsible-body' }, [body]));
    return panel;
  }

  function renderLine(line, index) {
    // roleKey 为 guest / me / self 显示在右侧(学习者一方)，其余(staff/pm/dev…)显示在左侧
    var side = (line.roleKey === 'guest' || line.roleKey === 'me' || line.roleKey === 'self') ? 'right' : 'left';
    var enNode = el('div', { class: 'bubble-en' });
    enNode.appendChild(renderClickableEnglish(line.en));
    enNode.appendChild(el('button', { class: 'btn-speak inline', title: '朗读整句',
      onclick: function (e) { e.stopPropagation(); window.Speech.speak(line.en, null, dialogueSpeakOptions(line)); } }, ['🔊']));

    var zhNode = el('div', { class: 'bubble-zh' + (showTranslation ? '' : ' hidden') }, [line.zh]);

    return el('div', { class: 'turn ' + side, 'data-index': index }, [
      el('div', { class: 'turn-role' }, [pick(line.role), buildNoteButton(currentScene.id, index)]),
      el('div', { class: 'bubble', onclick: function () {
        if (player) player.playDialogueIdx(index); else window.Speech.speak(line.en, null, dialogueSpeakOptions(line));
      } }, [enNode, zhNode])
    ]);
  }

  // 逐句笔记：每句一个小 📝 图标；hover 预览、点击编辑，内容用浮层卡片显示（不占对话空间）
  var noteCardEl = null, noteCardAnchor = null, noteCardMode = null, noteHoverTimer = null;

  function closeNoteCard() {
    if (noteHoverTimer) { clearTimeout(noteHoverTimer); noteHoverTimer = null; }
    if (!noteCardEl) return;
    if (noteCardEl.parentNode) noteCardEl.parentNode.removeChild(noteCardEl);
    noteCardEl = null; noteCardAnchor = null; noteCardMode = null;
    document.removeEventListener('click', onDocClickForNote, true);
    window.removeEventListener('scroll', repositionNote, true);
    window.removeEventListener('resize', repositionNote);
  }
  function onDocClickForNote(e) {
    if (noteCardEl && !noteCardEl.contains(e.target) && !(e.target.closest && e.target.closest('.note-btn2'))) closeNoteCard();
  }
  function repositionNote() { placeCard(noteCardEl, noteCardAnchor); }
  function scheduleHoverClose() {
    if (noteCardMode !== 'view') return;
    noteHoverTimer = setTimeout(function () { if (noteCardMode === 'view') closeNoteCard(); }, 180);
  }

  // hover：只读预览
  function openNoteView(anchor, sceneId, index) {
    var text = window.Notes.get(sceneId, index);
    if (!text) return;
    closeNoteCard();
    var card = el('div', { class: 'word-card note-card' }, [
      el('div', { class: 'wc-head' }, [el('span', { class: 'note-card-title' }, ['📝 ' + t('myNote')])]),
      el('div', { class: 'wc-body' }, [el('div', { class: 'note-text' }, [text])]),
      el('div', { class: 'note-card-hint' }, [t('clickToEdit')])
    ]);
    card.addEventListener('mouseenter', function () { if (noteHoverTimer) { clearTimeout(noteHoverTimer); noteHoverTimer = null; } });
    card.addEventListener('mouseleave', scheduleHoverClose);
    card.addEventListener('click', function (e) { e.stopPropagation(); openNoteEdit(anchor, sceneId, index); });
    document.body.appendChild(card);
    noteCardEl = card; noteCardAnchor = anchor; noteCardMode = 'view';
    placeCard(card, anchor);
    window.addEventListener('scroll', repositionNote, true);
    window.addEventListener('resize', repositionNote);
  }

  // 点击：可编辑
  function openNoteEdit(anchor, sceneId, index) {
    closeNoteCard();
    var card = el('div', { class: 'word-card note-card' });
    var ta = el('textarea', { class: 'note-textarea', rows: '4', placeholder: t('notePlaceholder') });
    ta.value = window.Notes.get(sceneId, index);
    var saveBtn = el('button', { class: 'note-save' }, [t('save')]);
    var delBtn = el('button', { class: 'note-del' }, [t('del')]);
    var cancelBtn = el('button', { class: 'note-cancel' }, [t('cancel')]);
    function upd() {
      saveBtn.classList.toggle('hidden', !ta.value.trim());
      delBtn.classList.toggle('hidden', !window.Notes.has(sceneId, index));
    }
    ta.addEventListener('input', upd);
    saveBtn.addEventListener('click', function (e) { e.stopPropagation(); window.Notes.set(sceneId, index, ta.value); closeNoteCard(); if (anchor._refresh) anchor._refresh(); });
    delBtn.addEventListener('click', function (e) { e.stopPropagation(); window.Notes.remove(sceneId, index); closeNoteCard(); if (anchor._refresh) anchor._refresh(); });
    cancelBtn.addEventListener('click', function (e) { e.stopPropagation(); closeNoteCard(); });
    card.appendChild(el('div', { class: 'wc-head' }, [
      el('span', { class: 'note-card-title' }, ['📝 ' + t('myNote')]),
      el('button', { class: 'wc-close', title: '关闭', onclick: function (e) { e.stopPropagation(); closeNoteCard(); } }, ['×'])
    ]));
    card.appendChild(el('div', { class: 'wc-body' }, [ta, el('div', { class: 'note-actions' }, [saveBtn, delBtn, cancelBtn])]));
    document.body.appendChild(card);
    noteCardEl = card; noteCardAnchor = anchor; noteCardMode = 'edit';
    placeCard(card, anchor);
    upd();
    setTimeout(function () { ta.focus(); }, 0);
    setTimeout(function () {
      document.addEventListener('click', onDocClickForNote, true);
      window.addEventListener('scroll', repositionNote, true);
      window.addEventListener('resize', repositionNote);
    }, 0);
  }

  function buildNoteButton(sceneId, index) {
    var btn = el('button', { class: 'note-btn2' }, ['📝']);
    btn._refresh = function () {
      var has = window.Notes.has(sceneId, index);
      btn.classList.toggle('has-note', has);
      btn.title = has ? t('editNote') : t('addNote');
    };
    btn.addEventListener('click', function (e) {
      e.stopPropagation();
      if (noteCardMode === 'edit' && noteCardAnchor === btn) { closeNoteCard(); return; } // 再点收起
      openNoteEdit(btn, sceneId, index);
    });
    btn.addEventListener('mouseenter', function () {
      if (noteCardMode === 'edit') return;
      if (window.Notes.has(sceneId, index)) openNoteView(btn, sceneId, index);
    });
    btn.addEventListener('mouseleave', scheduleHoverClose);
    btn._refresh();
    return btn;
  }

  function buildControls(scene) {
    var linesRef = null;

    // 可朗读的对话行（跳过分节标题）在 dialogue 中的原始下标
    var playable = [];
    (scene.dialogue || []).forEach(function (d, i) { if (d.en) playable.push(i); });

    // ---- 逐句练习播放器状态 ----
    var pos = 0;              // 指向 playable 的下标（第几句）
    var loopOne = false;     // 单句循环开关
    var gen = 0;             // 代际守卫：新操作让旧的播放回调失效
    var singlePlaying = false;
    var playLineBtn;         // 前置声明，updateLineBtn 会用到

    function highlight(dialogueIdx, speaking) {
      if (!linesRef) return;
      linesRef.querySelectorAll('.turn.speaking').forEach(function (n) { n.classList.remove('speaking'); });
      linesRef.querySelectorAll('.turn.current').forEach(function (n) { n.classList.remove('current'); });
      var cur = linesRef.querySelector('.turn[data-index="' + dialogueIdx + '"]');
      if (cur) {
        cur.classList.add('current');
        if (speaking) cur.classList.add('speaking');
        cur.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }

    function updateLineBtn() {
      if (!playLineBtn) return;
      playLineBtn.textContent = singlePlaying ? ('⏹ ' + t('stopLine')) : ('▶ ' + t('playLine'));
      playLineBtn.classList.toggle('active', singlePlaying);
    }

    var loopTimer = null;
    function playCurrent() {
      if (!playable.length) return;
      resetPlayAll();                 // 与“连读全部”互斥
      gen++; var myGen = gen; singlePlaying = true; updateLineBtn();
      var di = playable[pos];
      highlight(di, true);
      window.Speech.speak(scene.dialogue[di].en, function () {
        if (myGen !== gen) return;    // 已被新操作取代，忽略
        if (loopOne) {
          loopTimer = setTimeout(function () { if (myGen === gen) playCurrent(); }, 500);
        } else {
          singlePlaying = false; highlight(di, false); updateLineBtn();
        }
      }, dialogueSpeakOptions(scene.dialogue[di]));
    }
    function stopSingle() {
      gen++; singlePlaying = false;
      if (loopTimer) { clearTimeout(loopTimer); loopTimer = null; }
      window.Speech.stop(); updateLineBtn();
    }
    // 离开页面/切换场景时“熄火”：作废回调 + 清掉待执行的循环定时器
    function halt() {
      gen++; singlePlaying = false; playingAll = false;
      if (loopTimer) { clearTimeout(loopTimer); loopTimer = null; }
    }
    function toggleSingle() { if (singlePlaying) stopSingle(); else playCurrent(); }
    function goPrev() { if (pos > 0) pos--; playCurrent(); }
    function goNext() { if (pos < playable.length - 1) pos++; playCurrent(); }
    function playDialogueIdx(di) { var p = playable.indexOf(di); if (p >= 0) { pos = p; playCurrent(); } }

    // ---- 连读全部 ----
    var playAllBtn = el('button', { class: 'ctrl-btn primary' }, ['▶ ' + t('playAll')]);
    var playingAll = false;
    function resetPlayAll() {
      playingAll = false;
      playAllBtn.textContent = '▶ ' + t('playAll');
      playAllBtn.classList.remove('active');
    }
    playAllBtn.addEventListener('click', function () {
      if (playingAll) { window.Speech.stop(); resetPlayAll(); return; }
      stopSingle();
      playingAll = true;
      playAllBtn.textContent = '⏹ ' + t('stop');
      playAllBtn.classList.add('active');
      var sentences = playable.map(function (i) {
        var d = scene.dialogue[i];
        var item = { text: d.en };
        if (d.roleKey) item.roleKey = d.roleKey; else item.side = 'left';
        return item;
      });
      window.Speech.speakSequence(sentences, function (seqIdx) {
        pos = seqIdx;                 // 让“上一句/下一句”从当前进度接续
        highlight(playable[seqIdx], true);
      }, function () {
        resetPlayAll();
        var di = playable[pos]; if (di != null) highlight(di, false);
      });
    });

    // ---- 显示/隐藏中文 ----
    var transBtn = el('button', { class: 'ctrl-btn' + (showTranslation ? ' active' : '') },
      [showTranslation ? t('hideTranslation') : t('showTranslation')]);
    transBtn.addEventListener('click', function () {
      showTranslation = !showTranslation;
      transBtn.textContent = showTranslation ? t('hideTranslation') : t('showTranslation');
      transBtn.classList.toggle('active', showTranslation);
      if (linesRef) linesRef.querySelectorAll('.bubble-zh').forEach(function (n) { n.classList.toggle('hidden', !showTranslation); });
    });

    // ---- 逐句练习：上一句 / 本句 / 下一句 / 单句循环 ----
    var prevBtn = el('button', { class: 'ctrl-btn icon', title: t('prevLine') }, ['⏮']);
    prevBtn.addEventListener('click', goPrev);
    playLineBtn = el('button', { class: 'ctrl-btn' }, ['▶ ' + t('playLine')]);
    playLineBtn.addEventListener('click', toggleSingle);
    var nextBtn = el('button', { class: 'ctrl-btn icon', title: t('nextLine') }, ['⏭']);
    nextBtn.addEventListener('click', goNext);
    var loopBtn = el('button', { class: 'ctrl-btn' }, ['🔁 ' + t('loopOne')]);
    loopBtn.addEventListener('click', function () {
      loopOne = !loopOne;
      loopBtn.classList.toggle('active', loopOne);
      if (loopOne && !singlePlaying) playCurrent();   // 打开时立即开始循环当前句
    });

    var node = el('div', { class: 'controls' }, [
      el('div', { class: 'ctrl-row' }, [playAllBtn, transBtn]),
      el('div', { class: 'ctrl-row secondary' }, [
        el('span', { class: 'ctrl-label' }, ['🎧 ' + t('practice')]),
        prevBtn, playLineBtn, nextBtn, loopBtn
      ])
    ]);

    return {
      node: node,
      bind: function (lines) { linesRef = lines; },
      player: { playDialogueIdx: playDialogueIdx, halt: halt }
    };
  }

  // ---------- 复习中心（生词本 + 笔记） ----------
  var reviewTab = 'words'; // 'words' | 'notes'

  // ---------- 精学单词 ----------
  var wsCards = [];  // 当前 4 张卡片的数据

  function renderWordStudy() {
    closeWordCard();
    currentScene = null;
    clear(app);

    app.appendChild(el('div', { class: 'scene-top' }, [
      el('a', { class: 'btn-ghost', href: '#/' }, ['← ' + t('backHome')]),
      el('div', { class: 'scene-title-block' }, [
        el('h1', {}, [t('wordStudyTitle')]),
        el('p', { class: 'scene-desc' }, [t('wordStudySub')])
      ])
    ]));

    // 词库在服务端：随机取词是异步的；拿不到就显示「暂无可学单词」空状态
    window.Dict.randomWords(4).then(function (cards) {
      if (!cards || !cards.length) {
        app.appendChild(el('div', { class: 'empty-state' }, [
          el('div', { class: 'empty-emoji' }, ['📖']),
          el('p', {}, [t('wordStudyNoDict')])
        ]));
        return;
      }
      wsCards = cards || [];
      renderWordCards();
    });
  }

  function renderWordCards() {
    var existing = document.getElementById('ws-cards-area');
    if (existing) existing.parentNode.removeChild(existing);

    var area = el('div', { class: 'ws-area', id: 'ws-cards-area' });

    // 换一批按钮
    var refreshRow = el('div', { class: 'ws-refresh-row' });
    var refreshBtn = el('button', { class: 'ctrl-btn primary' }, ['🔄 ' + t('wordStudyRefresh')]);
    refreshBtn.addEventListener('click', function () {
      window.Dict.randomWords(4).then(function (cards) {
        wsCards = cards || [];
        renderWordCards();
      });
    });
    refreshRow.appendChild(refreshBtn);
    area.appendChild(refreshRow);

    // 后端取不到词（接口失败或返回空）时显示空状态；不能渲染空网格
    if (!wsCards.length) {
      area.appendChild(el('div', { class: 'empty-state' }, [
        el('div', { class: 'empty-emoji' }, ['📖']),
        el('p', {}, [t('wordStudyNoDict')])
      ]));
      app.appendChild(area);
      return;
    }

    // 4 张卡片
    var grid = el('div', { class: 'ws-grid' });
    wsCards.forEach(function (card, idx) {
      var zhShort = card.zh || '';
      // 截取第一个含义（取第一行或前 40 字）
      var firstLine = zhShort.split(/[;；\n]/)[0] || zhShort;
      if (firstLine.length > 40) firstLine = firstLine.slice(0, 40) + '…';

      var cardEl = el('div', { class: 'ws-card', style: 'animation-delay:' + (idx * 0.08) + 's' }, [
        el('div', { class: 'ws-card-word' }, [card.word]),
        card.phonetic ? el('div', { class: 'ws-card-phon' }, [card.phonetic]) : null,
        el('div', { class: 'ws-card-zh' }, [firstLine]),
        el('button', { class: 'btn-speak ws-card-speak', onclick: function (e) {
          e.stopPropagation();
          window.Speech.speak(card.word);
        } }, ['🔊'])
      ]);
      cardEl.addEventListener('click', function () {
        location.hash = '#/words/' + encodeURIComponent(card.word);
      });
      grid.appendChild(cardEl);
    });
    area.appendChild(grid);
    app.appendChild(area);
  }

  function renderWordDetail(word) {
    closeWordCard();
    currentScene = null;
    clear(app);

    app.appendChild(el('div', { class: 'scene-top' }, [
      el('a', { class: 'btn-ghost', href: '#/words' }, ['← ' + t('wordStudyBack')]),
      el('div', { class: 'scene-title-block' }, [
        el('h1', { class: 'wd-title' }, [
          decodeURIComponent(word),
          el('button', { class: 'btn-speak', onclick: function () { window.Speech.speak(decodeURIComponent(word)); } }, ['🔊'])
        ])
      ])
    ]));

    var body = el('div', { class: 'wd-body' });
    var loading = el('div', { class: 'wd-loading' }, [
      el('div', { class: 'wd-spinner' }),
      el('span', {}, [t('wordStudyLoading')])
    ]);
    body.appendChild(loading);
    app.appendChild(body);

    var rawWord = decodeURIComponent(word);

    window.Dict.fetchWordDetail(rawWord).then(function (detail) {
      clear(body);
      if (!detail) {
        // 离线降级：尽量给出服务端词典 / 本地词库里的中文释义
        return window.Dict.lookup(rawWord, null).then(function (localHit) {
          body.appendChild(el('div', { class: 'wd-offline-warn' }, ['⚠️ ' + t('wordStudyOffline')]));
          if (localHit) {
            body.appendChild(el('div', { class: 'wd-fallback' }, [
              localHit.phonetic ? el('div', { class: 'wd-phon' }, [localHit.phonetic]) : null,
              localHit.pos ? el('div', { class: 'wd-pos-badge' }, [localHit.pos]) : null,
              localHit.meaning ? el('div', { class: 'wd-zh-main' }, [
                typeof localHit.meaning === 'string' ? localHit.meaning : (localHit.meaning.zh || localHit.meaning.en || '')
              ]) : null
            ]));
          }
        });
      }

      // 英文详情来自在线词典；中文总释义在线没给时，用服务端词典补上
      if (detail.zhMeaning) {
        renderWordDetailContent(body, detail);
        return;
      }
      return window.Dict.lookup(rawWord, null).then(function (localHit) {
        if (localHit && localHit.meaning) {
          detail.zhMeaning = typeof localHit.meaning === 'string'
            ? localHit.meaning
            : (localHit.meaning.zh || '');
        }
        renderWordDetailContent(body, detail);
      });
    });

    // 底部操作栏
    var actions = el('div', { class: 'wd-actions' });
    var nextBtn = el('button', { class: 'ctrl-btn primary' }, ['🎲 ' + t('wordStudyNext')]);
    nextBtn.addEventListener('click', function () {
      window.Dict.randomWords(1).then(function (arr) {
        if (arr.length) location.hash = '#/words/' + encodeURIComponent(arr[0].word);
      });
    });
    actions.appendChild(nextBtn);
    app.appendChild(actions);
  }

  function renderWordDetailContent(body, detail) {
    // 音标 + 中文总释义
    var header = el('div', { class: 'wd-header' });
    if (detail.phonetic) header.appendChild(el('span', { class: 'wd-phon' }, [detail.phonetic]));
    if (detail.audio) {
      var audioBtn = el('button', { class: 'btn-speak', onclick: function () {
        var a = new Audio(detail.audio);
        a.play();
      } }, ['🔈']);
      header.appendChild(audioBtn);
    }
    body.appendChild(header);

    if (detail.zhMeaning) {
      body.appendChild(el('div', { class: 'wd-zh-main' }, [detail.zhMeaning]));
    }

    // 各词性
    (detail.meanings || []).forEach(function (m) {
      var section = el('div', { class: 'wd-pos-section' });

      section.appendChild(el('div', { class: 'wd-pos-header' }, [
        el('span', { class: 'wd-pos-badge' }, [m.pos])
      ]));

      // 义项列表
      (m.definitions || []).forEach(function (d, idx) {
        var defCard = el('div', { class: 'wd-def-card' });
        defCard.appendChild(el('div', { class: 'wd-def-num' }, [String(idx + 1)]));
        var defContent = el('div', { class: 'wd-def-content' });
        defContent.appendChild(el('div', { class: 'wd-def-text' }, [d.definition]));
        if (d.example) {
          var exWrap = el('div', { class: 'wd-def-example' });
          exWrap.appendChild(renderClickableEnglish(d.example));
          exWrap.appendChild(el('button', { class: 'btn-speak inline', onclick: function (e) {
            e.stopPropagation();
            window.Speech.speak(d.example);
          } }, ['🔊']));
          defContent.appendChild(exWrap);
        }
        if (d.synonyms && d.synonyms.length) {
          defContent.appendChild(el('div', { class: 'wd-tags' }, [
            el('span', { class: 'wd-tag-label' }, [t('wordStudySyn') + ': ']),
            d.synonyms.map(function (s) { return el('a', {
              class: 'wd-tag', href: '#/words/' + encodeURIComponent(s)
            }, [s]); }).reduce(function (frag, a) { frag.appendChild(a); return frag; }, document.createDocumentFragment())
          ]));
        }
        defCard.appendChild(defContent);
        section.appendChild(defCard);
      });

      // 词性级别的同义 / 反义词
      if (m.synonyms && m.synonyms.length) {
        section.appendChild(el('div', { class: 'wd-tags-block' }, [
          el('span', { class: 'wd-tag-label' }, [t('wordStudySyn') + ': ']),
          m.synonyms.map(function (s) { return el('a', {
            class: 'wd-tag', href: '#/words/' + encodeURIComponent(s)
          }, [s]); }).reduce(function (frag, a) { frag.appendChild(a); return frag; }, document.createDocumentFragment())
        ]));
      }
      if (m.antonyms && m.antonyms.length) {
        section.appendChild(el('div', { class: 'wd-tags-block' }, [
          el('span', { class: 'wd-tag-label' }, [t('wordStudyAnt') + ': ']),
          m.antonyms.map(function (s) { return el('a', {
            class: 'wd-tag', href: '#/words/' + encodeURIComponent(s)
          }, [s]); }).reduce(function (frag, a) { frag.appendChild(a); return frag; }, document.createDocumentFragment())
        ]));
      }

      body.appendChild(section);
    });
  }

  // ---------- 句型公式页 ----------
  function renderPatterns() {
    closeWordCard();
    currentScene = null;
    clear(app);

    var data = window.RTE_PATTERNS;
    if (!data || !data.categories || !data.categories.length) {
      app.appendChild(el('div', { class: 'empty-state' }, [
        el('div', { class: 'empty-emoji' }, ['🧩']),
        el('p', {}, [pick({ zh: '句型公式还在准备中…', en: 'Sentence formulas coming soon…' })])
      ]));
      return;
    }

    app.appendChild(el('div', { class: 'scene-top' }, [
      el('a', { class: 'btn-ghost', href: '#/' }, ['← ' + t('backHome')]),
      el('div', { class: 'scene-title-block' }, [
        el('h1', {}, [t('patternsTitle')]),
        el('p', { class: 'scene-desc' }, [t('patternsSub')])
      ])
    ]));

    // 分类快速导航（默认折叠只显示一行）
    var navWrap = el('div', { class: 'patterns-nav-wrap' });
    var nav = el('div', { class: 'tabs patterns-nav collapsed' });
    data.categories.forEach(function (cat) {
      var tab = el('button', { class: 'tab' }, [
        el('span', {}, [cat.icon + ' ' + pick(cat.name)]),
        el('span', { class: 'tab-count' }, [String(cat.patterns.length)])
      ]);
      tab.addEventListener('click', function () {
        var target = document.getElementById('pat-' + cat.key);
        if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
      nav.appendChild(tab);
    });
    navWrap.appendChild(nav);

    var expandBtn = el('button', { class: 'pat-nav-toggle btn-ghost' }, [
      pick({ zh: '展开全部 ▾', en: 'Show all ▾' })
    ]);
    expandBtn.addEventListener('click', function () {
      var isCollapsed = nav.classList.toggle('collapsed');
      expandBtn.textContent = isCollapsed
        ? pick({ zh: '展开全部 ▾', en: 'Show all ▾' })
        : pick({ zh: '收起 ▴', en: 'Collapse ▴' });
    });
    navWrap.appendChild(expandBtn);
    app.appendChild(navWrap);

    // 各分类
    data.categories.forEach(function (cat) {
      var section = el('section', { class: 'pat-section', id: 'pat-' + cat.key });
      section.appendChild(el('h2', { class: 'pat-cat-title' }, [
        cat.icon + ' ' + pick(cat.name),
        el('span', { class: 'count-badge' }, [cat.patterns.length + ' ' + t('patternsCount')])
      ]));

      cat.patterns.forEach(function (p) {
        var card = el('div', { class: 'pat-card' });

        // 公式
        card.appendChild(el('div', { class: 'pat-formula' }, [p.formula]));

        // 释义
        card.appendChild(el('div', { class: 'pat-meaning' }, [pick(p.meaning)]));

        // 用法
        card.appendChild(el('div', { class: 'pat-usage' }, [
          el('span', { class: 'pat-label' }, [t('patternsUsage') + ': ']),
          pick(p.usage)
        ]));

        // 例句
        var exList = el('div', { class: 'pat-examples' });
        (p.examples || []).forEach(function (ex) {
          var exItem = el('div', { class: 'pat-ex' });
          var enWrap = el('div', { class: 'pat-ex-en' });
          enWrap.appendChild(renderClickableEnglish(ex.en));
          var speakBtn = el('button', { class: 'btn-speak inline', onclick: function (e) {
            e.stopPropagation();
            window.Speech.speak(ex.en);
          } }, ['🔊']);
          enWrap.appendChild(speakBtn);
          exItem.appendChild(enWrap);
          if (showTranslation && ex.zh) {
            exItem.appendChild(el('div', { class: 'pat-ex-zh' }, [ex.zh]));
          }
          exList.appendChild(exItem);
        });
        card.appendChild(exList);

        section.appendChild(card);
      });

      app.appendChild(section);
    });
  }

  function renderReview() {
    closeWordCard();
    currentScene = null;
    clear(app);

    app.appendChild(el('div', { class: 'scene-top' }, [
      el('a', { class: 'btn-ghost', href: '#/' }, ['← ' + t('backHome')]),
      el('div', { class: 'scene-title-block' }, [el('h1', {}, ['📚 ' + t('reviewCenter')])])
    ]));

    var body = el('div', { class: 'review-body' });

    var tabs = el('div', { class: 'tabs review-tabs' });
    [
      { key: 'words', label: '⭐ ' + t('tabWords'), count: window.WordBook.count() },
      { key: 'notes', label: '📝 ' + t('tabNotes'), count: window.Notes.count() }
    ].forEach(function (td) {
      var tab = el('button', { class: 'tab' + (reviewTab === td.key ? ' active' : '') }, [
        el('span', {}, [td.label]),
        el('span', { class: 'tab-count' }, [String(td.count)])
      ]);
      tab.addEventListener('click', function () {
        reviewTab = td.key;
        tabs.querySelectorAll('.tab').forEach(function (n) { n.classList.remove('active'); });
        tab.classList.add('active');
        renderReviewBody(body);
      });
      tabs.appendChild(tab);
    });

    app.appendChild(tabs);
    app.appendChild(body);
    renderReviewBody(body);
  }

  function renderReviewBody(body) {
    clear(body);
    if (reviewTab === 'notes') {
      renderNotesList(body);
      return;
    }

    // 生词本页顶部：已登录时显示「开始复习」入口（未登录不渲染）
    if (window.Review) {
      window.Review.renderEntry(body, function () { renderReviewBody(body); });
    }
    renderWordList(body);
  }

  function renderWordList(body) {
    var items = window.WordBook.list();
    if (!items.length) {
      body.appendChild(el('div', { class: 'empty-state' }, [
        el('div', { class: 'empty-emoji' }, ['⭐']),
        el('p', {}, [t('wordbookEmpty')])
      ]));
      return;
    }
    var listEl = el('div', { class: 'wb-list' });
    items.forEach(function (e) {
      var row = el('div', { class: 'wb-item' }, [
        el('div', { class: 'wb-main' }, [
          el('div', { class: 'wb-word-line' }, [
            el('span', { class: 'wb-word' }, [e.word]),
            e.phonetic ? el('span', { class: 'wb-phon' }, [e.phonetic]) : null,
            el('button', { class: 'btn-speak', title: '朗读', onclick: function () { window.Speech.speak(e.word); } }, ['🔊'])
          ]),
          e.meaning ? el('div', { class: 'wb-meaning' }, [e.meaning]) : null,
          e.scene ? el('div', { class: 'wb-scene' }, [t('fromScene') + ' ' + e.scene]) : null
        ]),
        el('button', { class: 'wb-remove', title: t('removeWord'), onclick: function () {
          window.WordBook.remove(e.word);
          renderReviewBody(body);
        } }, ['🗑'])
      ]);
      listEl.appendChild(row);
    });
    body.appendChild(listEl);
  }

  function renderNotesList(body) {
    var items = window.Notes.all();
    if (!items.length) {
      body.appendChild(el('div', { class: 'empty-state' }, [
        el('div', { class: 'empty-emoji' }, ['📝']),
        el('p', {}, [t('notesEmpty')])
      ]));
      return;
    }
    // 按场景归组
    items.sort(function (a, b) { return a.sceneId === b.sceneId ? a.index - b.index : a.sceneId.localeCompare(b.sceneId); });

    var listEl = el('div', { class: 'wb-list' });
    items.forEach(function (n) {
      var scene = getScene(n.sceneId);
      var line = scene && scene.dialogue ? scene.dialogue[n.index] : null;
      var row = el('div', { class: 'nb-item' }, [
        scene ? el('div', { class: 'nb-scene' }, [(scene.icon || '') + ' ' + pick(scene.title)]) : el('div', { class: 'nb-scene' }, [n.sceneId]),
        line && line.en ? el('div', { class: 'nb-line' }, [
          el('span', { class: 'nb-en' }, [line.en]),
          el('button', { class: 'btn-speak', title: '朗读', onclick: function () { window.Speech.speak(line.en, null, dialogueSpeakOptions(line)); } }, ['🔊'])
        ]) : null,
        line && line.zh ? el('div', { class: 'nb-zh' }, [line.zh]) : null,
        el('div', { class: 'nb-note' }, [el('span', { class: 'nb-note-label' }, ['📝 ']), n.text]),
        el('div', { class: 'nb-actions' }, [
          el('a', { class: 'nb-link', href: '#/scene/' + n.sceneId + '/' + n.index }, ['→ ' + t('goToLine')]),
          el('button', { class: 'wb-remove', title: t('removeWord'), onclick: function () {
            window.Notes.remove(n.sceneId, n.index);
            renderReviewBody(body);
          } }, ['🗑'])
        ])
      ]);
      listEl.appendChild(row);
    });
    body.appendChild(listEl);
  }

  // ---------- 路由 ----------
  function router() {
    // 内容还没加载成功时不要渲染业务页面：加载中保持空白，失败时显示错误界面（含重试）。
    // 语言切换等会重新调用 router()，这里要能把错误文案按新语言重画。
    if (!contentLoaded) {
      if (contentLoadFailed) renderContentError(lastContentError);
      return;
    }

    var hash = location.hash || '#/';
    if (player && player.halt) player.halt();  // 先熄火上一个场景的逐句播放器
    window.Speech.stop();
    closeWordCard();
    closeNoteCard();
    if (hash.indexOf('#/scene/') === 0) {
      var rest = hash.slice('#/scene/'.length).split('/');
      renderScene(rest[0], rest[1]);
    } else if (hash.indexOf('#/words/') === 0) {
      renderWordDetail(hash.slice('#/words/'.length));
    } else if (hash === '#/words') {
      renderWordStudy();
    } else if (hash.indexOf('#/patterns') === 0) {
      renderPatterns();
    } else if (hash.indexOf('#/review') === 0 || hash.indexOf('#/wordbook') === 0) {
      renderReview();
    } else {
      renderHome();
    }
    window.scrollTo(0, 0);
  }

  document.getElementById('langToggle').addEventListener('click', function () { window.I18N.toggleLang(); });
  window.I18N.onChange(function (lang) { showTranslation = (lang === 'zh'); router(); });
  window.addEventListener('hashchange', router);

  // 复习中心数量角标（生词 + 笔记）
  function updateReviewCount() {
    var n = document.getElementById('reviewCount');
    if (n) n.textContent = String(window.WordBook.count() + window.Notes.count());
  }
  window.WordBook.onChange(updateReviewCount);
  window.Notes.onChange(updateReviewCount);
  updateReviewCount();

  // ---------- 全局设置：语音 / 语速 / 口音（任何页面可用） ----------
  var settingsHintTimer = null;

  function settingsEl(id) {
    return document.getElementById(id);
  }

  function voiceOptionText(o) {
    var text = pick({ zh: o.zh, en: o.en });
    if (!o.available) text += t('voiceUnavailable');
    return text;
  }

  function fmt(template, vars) {
    return String(template).replace(/\{(\w+)\}/g, function (_, key) {
      return vars[key] != null ? String(vars[key]) : '';
    });
  }

  function findVoiceOption(opts, id) {
    for (var i = 0; i < opts.length; i++) {
      if (opts[i].id === id) return opts[i];
    }
    return null;
  }

  // 默认语音下拉：保留旧行为（local 自动永远保留），但已保存的 local:<name> /
  // 不可用选择也要显示出来，且绝不因为语音清单还没加载完就覆盖 localStorage。
  function renderDefaultVoiceSelect(opts) {
    var sel = settingsEl('settingsVoice');
    if (!sel) return;
    clear(sel);
    var cur = window.Speech.getVoiceName();
    var curOpt = findVoiceOption(opts, cur);
    var curListed = false;
    opts.forEach(function (o) {
      // 本地语音永远保留（不可用时置灰 + 提示）；其它不可用项不显示，但当前保存的那项要显示
      if (!o.available && o.id !== 'local' && o.id !== cur) return;
      var optEl = el('option', { value: o.id }, [voiceOptionText(o)]);
      if (!o.available) optEl.disabled = true;
      if (o.id === cur) { optEl.selected = true; curListed = true; }
      sel.appendChild(optEl);
    });
    if (!curListed) {
      var curLabel = window.Speech.getVoiceLabel(cur);
      var savedOpt = el('option', { value: cur }, [
        pick({ zh: curLabel.zh, en: curLabel.en }) + t('voiceUnavailable')
      ]);
      savedOpt.disabled = true;
      savedOpt.selected = true;
      sel.insertBefore(savedOpt, sel.firstChild);
    }
    sel.value = cur;
    var note = settingsEl('settingsVoiceNote');
    if (note) {
      var unavailable = !curOpt || !curOpt.available;
      note.textContent = unavailable ? t('voiceUnavailableNote') : '';
      note.classList.toggle('hidden', !unavailable);
    }
    var hasLocal = opts.some(function (o) { return o.id === 'local' && o.available; });
    var empty = settingsEl('settingsEmpty');
    if (empty) {
      empty.classList.toggle('hidden', hasLocal);
      empty.textContent = pick({
        zh: '这台设备没有可用的本地语音，断网时可能无法朗读。',
        en: 'No local system voice on this device; offline playback may be unavailable.',
      });
    }
  }

  // 对话角色下拉：只列可用且性别明确的本地具体声 / Edge 声；保存的不可用项置灰保留并说明实际生效值
  function renderRoleVoiceSelect(side, roleOpts) {
    var sel = settingsEl(side === 'right' ? 'settingsVoiceRight' : 'settingsVoiceLeft');
    if (!sel) return;
    var note = settingsEl(side === 'right' ? 'settingsVoiceRightNote' : 'settingsVoiceLeftNote');
    clear(sel);
    var stored = window.Speech.getDialogueVoicePreference(side);
    var effective = window.Speech.getDialogueVoice(side);
    var availableIds = {};
    roleOpts.forEach(function (o) {
      availableIds[o.id] = true;
      sel.appendChild(el('option', { value: o.id }, [voiceOptionText(o)]));
    });
    if (stored && !availableIds[stored]) {
      var storedLabel = window.Speech.getVoiceLabel(stored);
      var storedOpt = el('option', { value: stored }, [
        pick({ zh: storedLabel.zh, en: storedLabel.en }) + t('voiceUnavailable')
      ]);
      storedOpt.disabled = true;
      storedOpt.selected = true;
      sel.insertBefore(storedOpt, sel.firstChild);
    }
    var hasOptions = roleOpts.length > 0;
    var loading = !window.Speech.getEnglishVoices().length;
    var noteText = '';
    if (!hasOptions) {
      sel.disabled = true;
      var placeholder = el('option', { value: '' }, [loading ? t('roleVoiceLoading') : t('roleVoiceNoOptions')]);
      placeholder.disabled = true;
      placeholder.selected = true;
      sel.appendChild(placeholder);
      sel.value = '';
      if (!loading) noteText = t('roleVoiceNoOptions');
    } else {
      sel.disabled = false;
      if (stored && availableIds[stored]) sel.value = stored;
      else if (stored) sel.value = stored; // 已保存但当前不可用：置灰显示，不改 localStorage
      else if (effective && availableIds[effective]) sel.value = effective;
      else if (effective) {
        var effLabel = window.Speech.getVoiceLabel(effective);
        var effOpt = el('option', { value: effective }, [
          pick({ zh: effLabel.zh, en: effLabel.en }) + t('voiceUnavailable')
        ]);
        effOpt.disabled = true;
        effOpt.selected = true;
        sel.insertBefore(effOpt, sel.firstChild);
        sel.value = effective;
      } else {
        sel.selectedIndex = 0;
      }
      if (stored && effective !== stored) {
        var fromLabel = window.Speech.getVoiceLabel(stored);
        var toLabel = window.Speech.getVoiceLabel(effective);
        noteText = fmt(t('roleVoiceFallbackNote'), {
          from: pick({ zh: fromLabel.zh, en: fromLabel.en }),
          to: pick({ zh: toLabel.zh, en: toLabel.en }),
        });
      }
    }
    if (note) {
      note.textContent = noteText;
      note.classList.toggle('hidden', !noteText);
    }
  }

  function renderSettings() {
    var opts = window.Speech.getVoiceOptions();
    var roleOpts = window.Speech.getRoleVoiceOptions();
    renderDefaultVoiceSelect(opts);
    renderRoleVoiceSelect('right', roleOpts);
    renderRoleVoiceSelect('left', roleOpts);
    var rate = settingsEl('settingsRate');
    var rateVal = settingsEl('settingsRateVal');
    if (rate) {
      rate.value = String(window.Speech.getRate());
      if (rateVal) rateVal.textContent = window.Speech.getRate().toFixed(2) + 'x';
    }
    var accent = settingsEl('settingsAccent');
    if (accent) accent.textContent = window.Speech.getAccent();
  }

  function openSettings() {
    var panel = settingsEl('settingsPanel');
    if (!panel) return;
    renderSettings();
    panel.classList.remove('hidden');
    panel.setAttribute('aria-hidden', 'false');
  }

  function closeSettings() {
    var panel = settingsEl('settingsPanel');
    if (!panel) return;
    panel.classList.add('hidden');
    panel.setAttribute('aria-hidden', 'true');
  }

  var settingsBtn = settingsEl('settingsBtn');
  if (settingsBtn) settingsBtn.addEventListener('click', openSettings);
  var settingsClose = settingsEl('settingsClose');
  if (settingsClose) settingsClose.addEventListener('click', closeSettings);
  var settingsPanelEl = settingsEl('settingsPanel');
  if (settingsPanelEl) {
    settingsPanelEl.addEventListener('click', function (event) {
      if (event.target === settingsPanelEl) closeSettings();
    });
  }
  var settingsVoice = settingsEl('settingsVoice');
  if (settingsVoice) {
    settingsVoice.addEventListener('change', function () {
      window.Speech.setVoiceName(settingsVoice.value);
      renderSettings();
    });
  }
  var settingsVoiceRight = settingsEl('settingsVoiceRight');
  if (settingsVoiceRight) {
    settingsVoiceRight.addEventListener('change', function () {
      if (window.Speech.setDialogueVoice('right', settingsVoiceRight.value)) renderSettings();
    });
  }
  var settingsVoiceLeft = settingsEl('settingsVoiceLeft');
  if (settingsVoiceLeft) {
    settingsVoiceLeft.addEventListener('change', function () {
      if (window.Speech.setDialogueVoice('left', settingsVoiceLeft.value)) renderSettings();
    });
  }
  var settingsRate = settingsEl('settingsRate');
  if (settingsRate) {
    settingsRate.addEventListener('input', function () {
      window.Speech.setRate(parseFloat(settingsRate.value));
      var rateVal = settingsEl('settingsRateVal');
      if (rateVal) rateVal.textContent = parseFloat(settingsRate.value).toFixed(2) + 'x';
    });
  }
  var settingsAccent = settingsEl('settingsAccent');
  if (settingsAccent) {
    settingsAccent.addEventListener('click', function () {
      window.Speech.setAccent(window.Speech.getAccent() === 'UK' ? 'US' : 'UK');
      renderSettings();
    });
  }

  window.Speech.onFallback(function (info) {
    var hint = settingsEl('settingsHint');
    if (!hint) return;
    hint.textContent = pick({ zh: info.labelZh, en: info.labelEn });
    hint.classList.remove('hidden');
    if (settingsHintTimer) clearTimeout(settingsHintTimer);
    settingsHintTimer = setTimeout(function () { hint.classList.add('hidden'); }, 8000);
  });

  window.Speech.onVoicesReady(function () {
    var panel = settingsEl('settingsPanel');
    if (panel && !panel.classList.contains('hidden')) renderSettings();
  });
  if (window.I18N && typeof window.I18N.onChange === 'function') {
    window.I18N.onChange(function () {
      var panel = settingsEl('settingsPanel');
      if (panel && !panel.classList.contains('hidden')) renderSettings();
    });
  }
  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape') closeSettings();
  });

  // 生词变化（包括后端失败后的回滚）时，同步当前打开单词卡上的星标
  window.WordBook.onChange(function () {
    var card = document.querySelector('.word-card');
    if (!card) return;
    var wordEl = card.querySelector('.wc-word');
    var star = card.querySelector('.wc-star');
    if (!wordEl || !star) return;
    var on = window.WordBook.has(wordEl.textContent.trim());
    star.textContent = on ? '★' : '☆';
    star.classList.toggle('on', on);
  });

  // ---------- 账号：顶部登录区 + 登录/注册浮层 ----------
  var authMode = 'login'; // 'login' | 'register'

  function authEl(id) {
    return document.getElementById(id);
  }

  function setAuthError(message) {
    var el = authEl('authError');
    if (el) el.textContent = message || '';
  }

  /**
   * 登录失败文案：
   *   - 传输层问题（没有错误码 / 接口 404 / 响应不是 JSON）→ 友好提示，不把 HTTP 状态码抛给用户；
   *   - 有业务错误码（EMAIL_TAKEN / INVALID_CREDENTIALS / VALIDATION_ERROR / TOO_MANY_REQUESTS）
   *     一律原样显示服务端文案，不做任何改写。
   */
  function authErrorMessage(error) {
    if (location.protocol === 'file:') {
      return pick({
        zh: '当前是通过 file:// 直接打开的页面，请先启动后端并访问 http://localhost:3000。',
        en: 'This page was opened via file://. Start the backend, then open http://localhost:3000.',
      });
    }

    var code = error && error.code;
    if (!code || code === 'NOT_FOUND') {
      return pick({
        zh: '无法连接账号服务，登录暂时不可用。你仍可以游客身份使用，数据保存在本机。',
        en: 'Sign-in service is unreachable. You can keep using the app as a guest — your data stays on this device.',
      });
    }

    return (
      (error && error.message) ||
      pick({ zh: '操作失败，请稍后再试', en: 'Something went wrong. Please try again.' })
    );
  }

  function updateAuthHeader() {
    var btn = authEl('authBtn');
    if (!btn) return;

    if (!window.Auth) {
      btn.classList.add('hidden');
      return;
    }

    var user = window.Auth.getUser();
    if (window.Auth.isLoggedIn()) {
      var label = (user && (user.displayName || user.email)) || pick({ zh: '账号', en: 'Account' });
      if (label.length > 16) label = label.slice(0, 15) + '…';
      btn.textContent = label;
      btn.title = (user && user.email ? user.email + ' · ' : '') + pick({ zh: '账号', en: 'Account' });
      btn.classList.add('logged-in');
    } else {
      btn.textContent = pick({ zh: '登录', en: 'Sign in' });
      btn.title = pick({ zh: '登录 / 注册', en: 'Sign in / Sign up' });
      btn.classList.remove('logged-in');
    }
  }

  function renderAuthPanelState() {
    var logged = !!(window.Auth && window.Auth.isLoggedIn());

    ['authEmailRow', 'authPasswordRow', 'authNameRow', 'authSubmit', 'authSwitchMode'].forEach(function (id) {
      var el = authEl(id);
      if (!el) return;
      var hide = logged || (id === 'authNameRow' && authMode !== 'register');
      el.classList.toggle('hidden', hide);
    });

    var logoutBtn = authEl('authLogout');
    if (logoutBtn) logoutBtn.classList.toggle('hidden', !logged);

    var title = authEl('authTitle');
    if (!title) return;
    if (logged) {
      var user = window.Auth.getUser() || {};
      title.textContent = user.email || pick({ zh: '账号', en: 'Account' });
    } else if (authMode === 'register') {
      title.textContent = pick({ zh: '注册账号', en: 'Create account' });
    } else {
      title.textContent = pick({ zh: '登录', en: 'Sign in' });
    }
  }

  function setAuthMode(mode) {
    authMode = mode === 'register' ? 'register' : 'login';

    var submit = authEl('authSubmit');
    if (submit) {
      submit.textContent =
        authMode === 'register'
          ? pick({ zh: '注册并登录', en: 'Create account' })
          : pick({ zh: '登录', en: 'Sign in' });
    }

    var switcher = authEl('authSwitchMode');
    if (switcher) {
      switcher.textContent =
        authMode === 'register'
          ? pick({ zh: '已有账号？去登录', en: 'Have an account? Sign in' })
          : pick({ zh: '没有账号？去注册', en: 'New here? Create an account' });
    }

    var password = authEl('authPassword');
    if (password) {
      password.setAttribute('autocomplete', authMode === 'register' ? 'new-password' : 'current-password');
    }

    setAuthError('');
    renderAuthPanelState();
  }

  function openAuthPanel(mode) {
    var panel = authEl('authPanel');
    if (!panel) return;

    if (!window.Auth) {
      panel.classList.remove('hidden');
      setAuthError(pick({ zh: '账号功能未加载', en: 'Account module is not loaded.' }));
      return;
    }

    setAuthMode(mode || 'login');
    panel.classList.remove('hidden');
    panel.setAttribute('aria-hidden', 'false');

    var email = authEl('authEmail');
    if (email && !window.Auth.isLoggedIn()) {
      setTimeout(function () { email.focus(); }, 0);
    }
  }

  function closeAuthPanel() {
    var panel = authEl('authPanel');
    if (!panel) return;
    panel.classList.add('hidden');
    panel.setAttribute('aria-hidden', 'true');
    setAuthError('');
  }

  function submitAuthForm(event) {
    if (event) event.preventDefault();
    if (!window.Auth || window.Auth.isLoggedIn()) return;

    var emailInput = authEl('authEmail');
    var passwordInput = authEl('authPassword');
    var nameInput = authEl('authName');
    var email = emailInput ? emailInput.value.trim() : '';
    var password = passwordInput ? passwordInput.value : '';
    var displayName = nameInput ? nameInput.value.trim() : '';

    // 客户端只做最基本的格式提示，真正的错误以服务端返回为准
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setAuthError(pick({ zh: '请输入有效的邮箱地址', en: 'Please enter a valid email address.' }));
      return;
    }
    if (password.length < 8) {
      setAuthError(pick({ zh: '密码至少 8 位', en: 'Password must be at least 8 characters.' }));
      return;
    }

    var submit = authEl('authSubmit');
    if (submit) submit.disabled = true;
    setAuthError('');

    var action =
      authMode === 'register'
        ? window.Auth.register(email, password, displayName)
        : window.Auth.login(email, password);

    action
      .then(function () {
        if (passwordInput) passwordInput.value = '';
        closeAuthPanel();
        updateAuthHeader();
        router();
      })
      .catch(function (error) {
        setAuthError(authErrorMessage(error));
      })
      .then(function () {
        if (submit) submit.disabled = false;
      });
  }

  (function wireAuthUi() {
    var btn = authEl('authBtn');
    if (btn) {
      btn.addEventListener('click', function () { openAuthPanel('login'); });
    }

    var closeBtn = authEl('authClose');
    if (closeBtn) closeBtn.addEventListener('click', closeAuthPanel);

    var panel = authEl('authPanel');
    if (panel) {
      panel.addEventListener('click', function (event) {
        if (event.target === panel) closeAuthPanel();
      });
    }

    var form = authEl('authForm');
    if (form) form.addEventListener('submit', submitAuthForm);

    var switcher = authEl('authSwitchMode');
    if (switcher) {
      switcher.addEventListener('click', function () {
        setAuthMode(authMode === 'register' ? 'login' : 'register');
      });
    }

    var logoutBtn = authEl('authLogout');
    if (logoutBtn) {
      logoutBtn.addEventListener('click', function () {
        if (!window.Auth) return;
        logoutBtn.disabled = true;
        window.Auth.logout()
          .then(function () {
            closeAuthPanel();
            updateAuthHeader();
            router();
          })
          .then(function () { logoutBtn.disabled = false; });
      });
    }

    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') closeAuthPanel();
    });

    updateAuthHeader();
    if (!window.Auth) return;

    if (window.I18N && typeof window.I18N.onChange === 'function') {
      window.I18N.onChange(function () { updateAuthHeader(); });
    }

    window.Auth.onChange(function () {
      updateAuthHeader();
      var authPanel = authEl('authPanel');
      if (authPanel && !authPanel.classList.contains('hidden')) renderAuthPanelState();
    });

    // 登录/恢复登录后本地数据同步完成：刷新角标，必要时重渲染当前页面
    window.addEventListener('rte:data-synced', function () {
      updateReviewCount();

      // 复习进行中：只更新角标，绝不重渲染（否则会把当前卡片冲掉）
      if (window.Review && window.Review.isActive()) return;

      // 停在复习中心时，把生词本/笔记列表按最新数据重画
      if ((location.hash || '').indexOf('#/review') === 0) {
        renderReview();
        return;
      }

      router();
    });

    // 静默校验本地令牌：401 会自动回到游客态，不阻塞首屏渲染
    window.Auth.restore();
  })();

  window.I18N.applyStaticText();
  // 内容只来自后端接口（API-only）；加载失败时显示错误界面与重试按钮，成功后正常渲染
  loadContent(function () { router(); });
})();
