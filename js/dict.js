/**
 * dict.js — 单词查询
 *
 * 两级查询：
 *   1. lookupLocal：只查内存里的词库（场景词汇 → glossary → common-words）。这些词库由
 *      js/app.js 启动时从后端 /api/v1/lexicon 取回并填入 window.RTE_GLOSSARY / RTE_COMMON，
 *      同步、即时、不联网；
 *   2. lookup：本地没有再问后端词典服务 /api/v1/dictionary/:word（1.5 万词，含词形还原）。
 *
 * 大词典（server/seed/dict-core.js，1.5MB）只存在服务端，前端不再下载。
 * fetchOnline / fetchExample / fetchWordDetail 仍然由浏览器直连第三方词典 API。
 */
(function () {
  'use strict';

  // 把一个词还原成几个可能的原形，用于匹配词库
  function variants(raw) {
    var w = String(raw || '').toLowerCase().replace(/[^a-z']/g, '');
    if (!w) return [];
    var arr = [w];
    if (w.length > 3 && /ies$/.test(w)) arr.push(w.slice(0, -3) + 'y');
    if (w.length > 3 && /(ches|shes|xes|ses|zes)$/.test(w)) arr.push(w.slice(0, -2));
    if (w.length > 2 && /s$/.test(w) && !/ss$/.test(w)) arr.push(w.slice(0, -1));
    if (w.length > 3 && /ed$/.test(w)) { arr.push(w.slice(0, -2)); arr.push(w.slice(0, -1)); }
    if (w.length > 4 && /ing$/.test(w)) { arr.push(w.slice(0, -3)); arr.push(w.slice(0, -3) + 'e'); }
    // 去重
    return arr.filter(function (v, i, a) { return v && a.indexOf(v) === i; });
  }

  function matchVocab(sceneVocab, v) {
    if (!sceneVocab) return null;
    for (var i = 0; i < sceneVocab.length; i++) {
      var word = (sceneVocab[i].word || '').toLowerCase();
      if (word === v || word.split(' ')[0] === v) return sceneVocab[i];
    }
    return null;
  }

  // 大词典已迁到服务端（window.RTE_DICT 不再加载）。保留这个函数是因为 fetchWordDetail
  // 仍会调用它补中文释义；正常情况下返回 null，由后端词典服务负责。
  function matchDict(v) {
    var dict = window.RTE_DICT;
    if (!dict) return null;
    var hit = dict[v];
    if (!hit && window.RTE_DICT_FORMS && window.RTE_DICT_FORMS[v]) hit = dict[window.RTE_DICT_FORMS[v]];
    if (!hit) return null;
    // 生成格式为数组 [phonetic, translation]
    return { phonetic: hit[0] || '', meaning: { zh: hit[1] || '' } };
  }

  /** 本地查询（同步、不联网）：场景词汇 → glossary → common-words（均来自 API lexicon）。返回统一结构或 null */
  function lookupLocal(raw, sceneVocab) {
    var vs = variants(raw);
    var glossary = window.RTE_GLOSSARY || {};
    var common = window.RTE_COMMON || {};
    var vocabHit = null, glossHit = null, commonHit = null;
    for (var i = 0; i < vs.length; i++) {
      if (!vocabHit) vocabHit = matchVocab(sceneVocab, vs[i]);
      if (!glossHit) glossHit = glossary[vs[i]] || null;
      if (!commonHit && typeof common[vs[i]] === 'string') commonHit = { meaning: { zh: common[vs[i]] } };
    }
    if (!vocabHit && !glossHit && !commonHit) return null;
    var rich = vocabHit || glossHit;
    return {
      word: (rich && rich.word) || String(raw).replace(/[^A-Za-z'-]/g, ''),
      phonetic: (rich && rich.phonetic) || '',
      pos: (rich && rich.pos) || '',
      meaning: (rich && rich.meaning) || (commonHit && commonHit.meaning) || null,
      example: (rich && rich.example) || '',
      collocations: (glossHit && glossHit.collocations) || (vocabHit && vocabHit.collocations) || [],
      source: vocabHit ? 'vocab' : (glossHit ? 'glossary' : 'common')
    };
  }

  /**
   * 异步查询：本地快路径 → 后端词典服务。
   * 返回与 lookupLocal 完全相同的统一结构；任何失败（无网 / 后端没起 / 404 / file://）
   * 都 resolve(null)，绝不 reject，调用方可以放心接着走在线兜底。
   */
  function lookup(raw, sceneVocab) {
    var local = lookupLocal(raw, sceneVocab);
    if (local) return Promise.resolve(local);

    var w = String(raw || '').toLowerCase().replace(/[^a-z']/g, '');
    if (!w) return Promise.resolve(null);
    if (!window.API || window.API.isProbablyFileProtocol()) return Promise.resolve(null);

    return window.API.getDictionaryEntry(w).then(function (entry) {
      if (!entry || !entry.word) return null;
      return {
        word: entry.word,
        phonetic: entry.phonetic || '',
        pos: '',
        meaning: { zh: entry.translationZh || '' },
        example: '',
        collocations: [],
        source: 'dict'
      };
    }).catch(function () { return null; });
  }

  // 源 1：MyMemory 翻译（免费无 key，给中文释义），支持 CORS
  function fetchChinese(w) {
    var url = 'https://api.mymemory.translated.net/get?q=' + encodeURIComponent(w) + '&langpair=en|zh-CN';
    return fetch(url).then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
      if (d && d.responseData && d.responseData.translatedText) {
        var txt = String(d.responseData.translatedText).trim();
        // 过滤掉“翻译失败/原样返回”的无效结果
        if (!txt || txt.toLowerCase() === w.toLowerCase()) return null;
        if (/NO QUERY SPECIFIED|INVALID|MYMEMORY WARNING/i.test(txt)) return null;
        return txt;
      }
      return null;
    }).catch(function () { return null; });
  }

  // 源 2：免费英文词典（音标 + 英文释义），支持 CORS
  function fetchEnglish(w) {
    var url = 'https://api.dictionaryapi.dev/api/v2/entries/en/' + encodeURIComponent(w);
    return fetch(url).then(function (r) { return r.ok ? r.json() : null; }).then(function (data) {
      if (!Array.isArray(data) || !data.length) return null;
      var e = data[0];
      var phon = e.phonetic || '';
      if (!phon && Array.isArray(e.phonetics)) {
        var p = e.phonetics.filter(function (x) { return x && x.text; })[0];
        if (p) phon = p.text;
      }
      var defs = [];
      (e.meanings || []).forEach(function (m) {
        (m.definitions || []).slice(0, 1).forEach(function (d) {
          defs.push({ pos: m.partOfSpeech || '', def: d.definition || '', example: d.example || '' });
        });
      });
      return { word: e.word || w, phonetic: phon, defs: defs.slice(0, 3) };
    }).catch(function () { return null; });
  }

  /** 只取一个英文例句（给本地词典命中的词补例句用）。无网/无例句返回 null */
  function fetchExample(raw) {
    var w = String(raw || '').toLowerCase().replace(/[^a-z']/g, '');
    if (!w) return Promise.resolve(null);
    return fetchEnglish(w).then(function (en) {
      if (!en || !en.defs) return null;
      var d = en.defs.filter(function (x) { return x.example; })[0];
      return d ? d.example : null;
    }).catch(function () { return null; });
  }

  /** 在线查询：并行取中文翻译 + 英文释义，合并。返回 {word,phonetic,zh,defs[]} 或 null */
  function fetchOnline(raw) {
    var w = String(raw || '').toLowerCase().replace(/[^a-z']/g, '');
    if (!w) return Promise.resolve(null);
    return Promise.all([fetchChinese(w), fetchEnglish(w)]).then(function (res) {
      var zh = res[0], en = res[1];
      if (!zh && !en) return null;
      return {
        word: (en && en.word) || w,
        phonetic: (en && en.phonetic) || '',
        zh: zh || '',
        defs: (en && en.defs) || []
      };
    }).catch(function () { return null; });
  }

  /** 深度查询：返回完整词条（多词性、多义项、动词短语、同义反义词）。
   *  合并离线中文 + 在线英文详情。返回 Promise<{word, phonetic, zhMeaning, audio, meanings[]}|null> */
  function fetchWordDetail(raw) {
    var w = String(raw || '').toLowerCase().replace(/[^a-z'-]/g, '');
    if (!w) return Promise.resolve(null);
    var url = 'https://api.dictionaryapi.dev/api/v2/entries/en/' + encodeURIComponent(w);
    return fetch(url).then(function (r) { return r.ok ? r.json() : null; }).then(function (data) {
      if (!Array.isArray(data) || !data.length) return null;
      var e = data[0];
      var phon = e.phonetic || '';
      var audio = '';
      if (Array.isArray(e.phonetics)) {
        for (var i = 0; i < e.phonetics.length; i++) {
          if (e.phonetics[i].text && !phon) phon = e.phonetics[i].text;
          if (e.phonetics[i].audio && !audio) audio = e.phonetics[i].audio;
        }
      }
      var meanings = (e.meanings || []).map(function (m) {
        return {
          pos: m.partOfSpeech || '',
          definitions: (m.definitions || []).map(function (d) {
            return {
              definition: d.definition || '',
              example: d.example || '',
              synonyms: (d.synonyms || []).slice(0, 5),
              antonyms: (d.antonyms || []).slice(0, 3)
            };
          }),
          synonyms: (m.synonyms || []).slice(0, 6),
          antonyms: (m.antonyms || []).slice(0, 4)
        };
      });
      // 离线中文释义补充
      var zhMeaning = '';
      var localHit = matchDict(w);
      if (localHit && localHit.meaning && localHit.meaning.zh) zhMeaning = localHit.meaning.zh;
      if (!zhMeaning) {
        var common = window.RTE_COMMON || {};
        if (common[w]) zhMeaning = common[w];
      }
      return { word: e.word || w, phonetic: phon, audio: audio, zhMeaning: zhMeaning, meanings: meanings };
    }).catch(function () { return null; });
  }

  /**
   * 随机取 N 个适合学习的词，只走后端 /api/v1/dictionary/random。
   * 没有离线词池：接口不可用 / 返回空 / file:// 时一律 resolve([])，
   * 由界面显示空状态（绝不 reject，调用方不用再兜底）。
   * 返回 Promise<[{word, phonetic?, zh}]>。
   */
  function randomWords(count) {
    var n = count || 4;

    if (!window.API || window.API.isProbablyFileProtocol()) {
      return Promise.resolve([]);
    }

    return window.API.getRandomWords(n).then(function (list) {
      if (!Array.isArray(list) || !list.length) {
        return [];
      }
      return list.map(function (item) {
        var word = { word: item.word, zh: item.translationZh || '' };
        if (item.phonetic) word.phonetic = item.phonetic;
        return word;
      });
    }).catch(function () {
      return [];
    });
  }

  window.Dict = {
    lookupLocal: lookupLocal,
    lookup: lookup,
    fetchOnline: fetchOnline,
    fetchExample: fetchExample,
    fetchWordDetail: fetchWordDetail,
    randomWords: randomWords
  };
})();
