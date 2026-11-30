/**
 * speech.js — 朗读封装（Web Speech + 在线音频）
 *
 * 5 种朗读方式（下拉里按可用性展示）：
 *   youdao      在线 · 有道（单词/短语；<audio> 播放，无 CORS 限制）
 *   baidu       在线 · 百度（整句/中文；<audio> 播放）
 *   edge-female Edge 云端 · 女声（Web Speech，需 Edge）
 *   edge-male   Edge 云端 · 男声（Web Speech，需 Edge）
 *   local       本地系统语音（自动挑，断网兜底）
 *
 * 设计要点：
 *   - 本地语音永不武装看门狗（慢启动不能被 cancel）；
 *   - 云端语音冷启动宽限 6s、预热后 2.5s，只有真超时才回退本地并发提示；
 *   - 在线音频 8s 内没 canplay / error → 有道→百度→本地（提示只在最终回退本地时发一次）；
 *   - 只复用一个 <audio>，stop() 立刻静音且不会补播。
 */
(function () {
  'use strict';

  var synth = window.speechSynthesis;
  var supported = !!synth && typeof window.SpeechSynthesisUtterance === 'function';
  var audioSupported = typeof window.Audio === 'function';
  var anySupported = supported || audioSupported;

  var LS_VOICE = 'rte_voice';
  var LS_RATE = 'rte_rate';
  var LS_ACCENT = 'rte_accent';

  var VOICE_OPTIONS = [
    { id: 'youdao', zh: '在线 · 有道（单词/短语）', en: 'Online · Youdao (words)' },
    { id: 'baidu', zh: '在线 · 百度（整句）', en: 'Online · Baidu (sentences)' },
    { id: 'edge-female', zh: 'Edge 云端 · 女声', en: 'Edge cloud · female' },
    { id: 'edge-male', zh: 'Edge 云端 · 男声', en: 'Edge cloud · male' },
    { id: 'local', zh: '本地系统语音（自动）', en: 'Local system voice (auto)' }
  ];
  var VOICE_IDS = VOICE_OPTIONS.map(function (o) { return o.id; });
  var DEFAULT_VOICE = 'local';

  // Edge 自然语音优先挑启动快的 Multilingual（Aria/Guy 在某些机器上每句要 ~200ms）
  var FEMALE_PREFS = ['Ava Multilingual', 'Ava', 'Aria'];
  var MALE_PREFS = ['William Multilingual', 'William', 'Guy'];

  function normalizeVoiceId(raw) {
    return VOICE_IDS.indexOf(raw) >= 0 ? raw : DEFAULT_VOICE; // 旧值（Web Speech 名称）→ 默认
  }

  var state = {
    rate: parseFloat(localStorage.getItem(LS_RATE)) || 0.95,
    accent: localStorage.getItem(LS_ACCENT) || 'US',
    voiceId: normalizeVoiceId(localStorage.getItem(LS_VOICE)),
    voices: [],
    playingAll: false
  };
  var stopGen = 0; // 每次 stop() 自增，让作废的朗读回调失效

  var failedVoices = {}; // 本次会话内“出不了声”的云端语音名
  var warmedVoices = {}; // 成功 start 过的云端语音：预热后收紧宽限
  var watchdogTimer = null;
  var CLOUD_COLD_GRACE_MS = 6000;
  var CLOUD_WARM_GRACE_MS = 2500;
  var AUDIO_TIMEOUT_MS = 8000;

  var fallbackCbs = [];
  var voicesReadyCbs = [];

  function emitFallback(info) {
    fallbackCbs.forEach(function (cb) { try { cb(info); } catch (e) {} });
    try {
      window.dispatchEvent(new CustomEvent('rte:speech-fallback', { detail: info }));
    } catch (e) {}
  }

  function onFallback(cb) {
    fallbackCbs.push(cb);
  }

  function optionLabel(id) {
    for (var i = 0; i < VOICE_OPTIONS.length; i++) {
      if (VOICE_OPTIONS[i].id === id) return VOICE_OPTIONS[i];
    }
    return { id: id, zh: id, en: id };
  }

  function fallbackInfo(fromId, toId, reason) {
    var f = optionLabel(fromId);
    var t = optionLabel(toId);
    return {
      fromId: fromId,
      toId: toId,
      from: f.zh,
      to: t.zh,
      reason: reason || 'timeout',
      labelZh: '「' + f.zh + '」连不上，已临时改用「' + t.zh + '」',
      labelEn: '“' + f.en + '” is unreachable; using “' + t.en + '” for now'
    };
  }

  function loadVoices() {
    if (!supported) return;
    state.voices = (synth.getVoices() || []).filter(function (v) {
      return v.lang && v.lang.toLowerCase().indexOf('en') === 0;
    });
    if (state.voices.length) {
      voicesReadyCbs.forEach(function (cb) { cb(getEnglishVoices()); });
    }
  }

  if (supported) {
    loadVoices();
    if (typeof synth.onvoiceschanged !== 'undefined') {
      synth.onvoiceschanged = loadVoices;
    }
    setTimeout(loadVoices, 250);
    setTimeout(loadVoices, 1000);
  }

  function naturalScore(v) {
    var n = (v.name || '').toLowerCase();
    var score = 0;
    if (/natural|neural/.test(n)) score += 100;
    if (/premium|enhanced/.test(n)) score += 90;
    if (/online/.test(n)) score += 60;
    if (/google/.test(n)) score += 55;
    if (/siri/.test(n)) score += 50;
    if (/ava|zoe|samantha|allison|evan|serena|daniel|kate|stephanie/.test(n)) score += 30;
    if (v.localService === false) score += 10;
    return score;
  }

  function isLocalVoice(v) {
    return !!v && v.localService === true;
  }

  function isCloudVoice(v) {
    return !!v && v.localService === false;
  }

  function getEnglishVoices() {
    var list = state.voices.slice();
    list.sort(function (a, b) {
      var localDiff = (isLocalVoice(b) ? 1 : 0) - (isLocalVoice(a) ? 1 : 0);
      if (localDiff !== 0) return localDiff;
      var d = naturalScore(b) - naturalScore(a);
      if (d !== 0) return d;
      return (a.name || '').localeCompare(b.name || '');
    });
    return list;
  }

  function pickLocalVoice() {
    if (!state.voices.length) loadVoices();
    var ordered = getEnglishVoices();
    var pref = state.accent === 'UK' ? 'en-gb' : 'en-us';
    var byAccent = ordered.filter(function (v) {
      return isLocalVoice(v) && v.lang && v.lang.toLowerCase().indexOf(pref) === 0;
    });
    if (byAccent.length) return byAccent[0];
    var localAny = ordered.filter(isLocalVoice)[0];
    return localAny || null;
  }

  // 记住本次会话为 edge 选项选中的云端语音，避免语音清单刷新时在
  // “Ava Multilingual / Ava” 之间来回切换（换 voice 会重新冷启动）。
  var cloudCache = {};

  function findCloudVoice(kind) {
    var cached = cloudCache[kind];
    // 直接复用同一个 voice 对象：Edge 的语音清单会刷新/改名，
    // 只要还握着旧对象就不要换 voice（换 voice 会重新冷启动）。
    if (cached && isCloudVoice(cached)) return cached;
    var prefs = kind === 'female' ? FEMALE_PREFS : MALE_PREFS;
    var clouds = state.voices.filter(isCloudVoice);
    for (var i = 0; i < prefs.length; i++) {
      var hit = clouds.filter(function (v) { return (v.name || '').indexOf(prefs[i]) >= 0; })[0];
      if (hit) { cloudCache[kind] = hit; return hit; }
    }
    // 兜底：任意一条英语云端语音（仍只用于 edge 选项）
    var any = clouds.filter(function (v) { return /online|natural/i.test(v.name || ''); })[0] || null;
    if (any) cloudCache[kind] = any;
    return any;
  }

  function getVoiceOptions() {
    return VOICE_OPTIONS.map(function (o) {
      var available = true;
      if (o.id === 'youdao' || o.id === 'baidu') available = audioSupported;
      else if (o.id === 'edge-female') available = !!findCloudVoice('female');
      else if (o.id === 'edge-male') available = !!findCloudVoice('male');
      else if (o.id === 'local') available = !!pickLocalVoice();
      return { id: o.id, zh: o.zh, en: o.en, available: available };
    });
  }

  // ---------------- 在线音频（有道 / 百度） ----------------

  var audioEl = null;

  function getAudio() {
    if (audioEl) return audioEl;
    try {
      audioEl = new Audio();
      audioEl.id = 'speechAudio';
      audioEl.preload = 'auto';
      audioEl.style.display = 'none';
      (document.body || document.documentElement).appendChild(audioEl);
    } catch (e) {
      audioEl = null;
    }
    return audioEl;
  }

  function stopAudio() {
    if (!audioEl) return;
    try { audioEl.oncanplay = audioEl.onplaying = audioEl.onended = audioEl.onerror = null; } catch (e) {}
    try { audioEl.pause(); } catch (e) {}
    try { audioEl.removeAttribute('src'); audioEl.load(); } catch (e) {}
  }

  function shouldRouteYoudaoToBaidu(text) {
    if (!text) return false;
    if (text.length > 20) return true;
    var ends = text.match(/[.!?]/g);
    return !!ends && ends.length > 1;
  }

  function youdaoUrl(text) {
    var type = state.accent === 'UK' ? 1 : 2;
    return 'https://dict.youdao.com/dictvoice?audio=' + encodeURIComponent(text) + '&type=' + type;
  }

  function baiduUrl(text) {
    var lan = /[\u4e00-\u9fa5]/.test(text) ? 'zh' : 'en';
    var spd = Math.max(1, Math.min(5, Math.round(3 * state.rate)));
    return 'https://fanyi.baidu.com/gettts?lan=' + lan + '&text=' + encodeURIComponent(text) + '&spd=' + spd + '&source=web';
  }

  function playAudio(url, handlers, myGen) {
    var a = getAudio();
    if (!a) {
      if (handlers && handlers.onError) handlers.onError();
      return;
    }
    stopAudio();
    var started = false;
    var finished = false;
    var timer = null;

    function clearTimer() {
      if (timer) { clearTimeout(timer); timer = null; }
    }

    function detach() {
      try { a.oncanplay = a.onplaying = a.onended = a.onerror = null; } catch (e) {}
    }

    function markStart() {
      if (started || finished || myGen !== stopGen) return;
      started = true;
      clearTimer();
      if (handlers && handlers.onStart) handlers.onStart();
    }

    function fail() {
      if (finished) return;
      finished = true;
      clearTimer();
      detach();
      try { a.pause(); } catch (e) {}
      if (handlers && handlers.onError) handlers.onError();
    }

    function done() {
      if (finished) return;
      finished = true;
      clearTimer();
      detach();
      if (handlers && handlers.onEnd) handlers.onEnd();
    }

    a.oncanplay = markStart;
    a.onplaying = markStart;
    a.onended = function () { if (myGen !== stopGen) return; done(); };
    a.onerror = function () { if (myGen !== stopGen) return; fail(); };

    a.src = url;
    try { a.load(); } catch (e) {}
    // load() 会把 playbackRate 重置为 defaultPlaybackRate，所以必须在 load 之后设
    try {
      a.defaultPlaybackRate = state.rate;
      a.playbackRate = state.rate;
    } catch (e) {}
    var p = null;
    try { p = a.play(); } catch (e) { fail(); return; }
    if (p && typeof p.catch === 'function') {
      p.catch(function () { if (myGen === stopGen) fail(); });
    }

    timer = setTimeout(function () {
      if (myGen !== stopGen) return;
      if (!started && !finished) fail();
    }, AUDIO_TIMEOUT_MS);
  }

  function speakOnline(text, id, handlers, myGen) {
    var chain = [];
    if (id === 'youdao') chain = shouldRouteYoudaoToBaidu(text) ? ['baidu'] : ['youdao', 'baidu'];
    else chain = ['baidu'];

    var idx = 0;

    function next() {
      if (myGen !== stopGen) return;
      if (idx >= chain.length) {
        localFallback();
        return;
      }
      var kind = chain[idx++];
      playAudio(kind === 'youdao' ? youdaoUrl(text) : baiduUrl(text), {
        onStart: function () { if (myGen === stopGen && handlers && handlers.onStart) handlers.onStart(); },
        onEnd: function () { if (myGen === stopGen && handlers && handlers.onEnd) handlers.onEnd(); },
        onError: next
      }, myGen);
    }

    function localFallback() {
      var from = chain[chain.length - 1] || id; // 提示“最后尝试的那一项”连不上
      emitFallback(fallbackInfo(from, 'local', 'network'));
      var voice = pickLocalVoice();
      if (voice && supported) {
        startUtterance(myGen, text, voice, handlers, false);
      } else if (handlers && handlers.onEnd) {
        handlers.onEnd();
      }
    }

    next();
  }

  // ---------------- Web Speech ----------------

  function buildUtterance(text, voice) {
    var u = new SpeechSynthesisUtterance(text);
    u.rate = state.rate;
    u.pitch = 1;
    if (voice) {
      u.voice = voice;
      u.lang = voice.lang;
    } else {
      u.lang = state.accent === 'UK' ? 'en-GB' : 'en-US';
    }
    return u;
  }

  function bestLocalVoice() {
    return pickLocalVoice();
  }

  function clearWatchdog() {
    if (watchdogTimer) {
      clearTimeout(watchdogTimer);
      watchdogTimer = null;
    }
  }

  function startUtterance(myGen, text, voice, handlers, allowRetry) {
    var u = buildUtterance(text, voice);
    var started = false;
    var abandoned = false;
    var timer = null;

    function disarm() {
      if (timer) {
        clearTimeout(timer);
        if (watchdogTimer === timer) watchdogTimer = null;
        timer = null;
      }
    }

    function finish() {
      if (abandoned) return;
      abandoned = true;
      disarm();
      if (handlers && handlers.onEnd) handlers.onEnd();
    }

    function fallbackOrFinish() {
      if (abandoned || started || myGen !== stopGen) return;
      if (isCloudVoice(voice)) failedVoices[voice.name] = true;
      try { synth.cancel(); } catch (e) {}

      if (allowRetry && isCloudVoice(voice)) {
        var fallback = bestLocalVoice();
        if (fallback && fallback.name !== voice.name) {
          var fromId = state.voiceId === 'edge-female' || state.voiceId === 'edge-male' ? state.voiceId : 'edge-female';
          emitFallback(fallbackInfo(fromId, 'local', 'timeout'));
          abandoned = true;
          disarm();
          startUtterance(myGen, text, fallback, handlers, false);
          return;
        }
      }

      if (isCloudVoice(voice)) {
        var fromId2 = state.voiceId === 'edge-female' || state.voiceId === 'edge-male' ? state.voiceId : 'edge-female';
        emitFallback(fallbackInfo(fromId2, 'local', 'timeout'));
      }
      finish();
    }

    u.onstart = function () {
      if (myGen !== stopGen || abandoned) return;
      started = true;
      disarm();
      if (isCloudVoice(voice)) warmedVoices[voice.name] = true;
      if (handlers && handlers.onStart) handlers.onStart();
    };

    u.onend = function () {
      if (myGen !== stopGen || abandoned) return;
      finish();
    };

    u.onerror = function () {
      if (myGen !== stopGen || abandoned) return;
      if (started) { finish(); return; }
      fallbackOrFinish();
    };

    if (isCloudVoice(voice)) {
      var grace = warmedVoices[voice.name] ? CLOUD_WARM_GRACE_MS : CLOUD_COLD_GRACE_MS;
      timer = setTimeout(function () {
        if (watchdogTimer === timer) watchdogTimer = null;
        timer = null;
        if (myGen !== stopGen || abandoned || started) return;
        fallbackOrFinish();
      }, grace);
      watchdogTimer = timer;
    }

    synth.speak(u);
  }

  function webVoiceForSelection() {
    var id = state.voiceId;
    if (id === 'edge-female' || id === 'edge-male') {
      var v = findCloudVoice(id === 'edge-female' ? 'female' : 'male');
      if (v && !failedVoices[v.name]) return v;
      return bestLocalVoice();
    }
    return bestLocalVoice();
  }

  function dispatch(text, handlers, myGen) {
    var id = state.voiceId;
    stopAudio();
    if (id === 'youdao' || id === 'baidu') {
      speakOnline(text, id, handlers, myGen);
      return;
    }
    startUtterance(myGen, text, webVoiceForSelection(), handlers, true);
  }

  // ---------------- 对外 API ----------------

  function speak(text, onEnd) {
    if (!text) { if (onEnd) onEnd(); return; }
    if (!anySupported) { if (onEnd) onEnd(); return; }
    stop();
    var myGen = stopGen;
    dispatch(text, { onEnd: function () { if (myGen === stopGen && onEnd) onEnd(); } }, myGen);
  }

  function speakSequence(sentences, onSentenceStart, onAllDone) {
    if (!sentences || !sentences.length) return;
    if (!anySupported) return;
    stop();
    var myGen = stopGen;
    state.playingAll = true;
    var i = 0;

    function next() {
      if (myGen !== stopGen) return;
      if (!state.playingAll || i >= sentences.length) {
        state.playingAll = false;
        if (onAllDone) onAllDone();
        return;
      }
      var idx = i;
      dispatch(sentences[idx], {
        onStart: function () { if (myGen === stopGen && onSentenceStart) onSentenceStart(idx); },
        onEnd: function () { if (myGen !== stopGen) return; i++; next(); }
      }, myGen);
    }

    next();
  }

  function stop() {
    state.playingAll = false;
    stopGen++;
    clearWatchdog();
    stopAudio();
    if (supported) {
      try {
        if (synth.speaking || synth.pending) synth.cancel();
      } catch (e) {}
    }
  }

  function setRate(r) {
    var v = parseFloat(r);
    if (!isFinite(v) || v <= 0) return;
    state.rate = v;
    localStorage.setItem(LS_RATE, String(v));
    if (audioEl) {
      try { audioEl.playbackRate = v; } catch (e) {}
    }
  }

  function setAccent(a) {
    state.accent = a === 'UK' ? 'UK' : 'US';
    localStorage.setItem(LS_ACCENT, state.accent);
  }

  function setVoiceName(name) {
    state.voiceId = normalizeVoiceId(name);
    if (state.voiceId === 'edge-female' || state.voiceId === 'edge-male') {
      var v = findCloudVoice(state.voiceId === 'edge-female' ? 'female' : 'male');
      if (v) delete failedVoices[v.name]; // 用户重新显式选中：清失效，允许再次尝试
    }
    localStorage.setItem(LS_VOICE, state.voiceId);
  }

  function getRate() { return state.rate; }
  function getAccent() { return state.accent; }
  function getVoiceName() { return state.voiceId; }
  function isSupported() { return anySupported; }

  function onVoicesReady(cb) {
    voicesReadyCbs.push(cb);
    if (state.voices.length) cb(getEnglishVoices());
  }

  window.Speech = {
    speak: speak,
    speakSequence: speakSequence,
    stop: stop,
    setRate: setRate,
    setAccent: setAccent,
    setVoiceName: setVoiceName,
    getRate: getRate,
    getAccent: getAccent,
    getVoiceName: getVoiceName,
    getVoiceOptions: getVoiceOptions,
    getEnglishVoices: getEnglishVoices,
    onVoicesReady: onVoicesReady,
    onFallback: onFallback,
    isSupported: isSupported
  };
})();
