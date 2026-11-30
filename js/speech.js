/**
 * speech.js — 基于浏览器原生 Web Speech API 的朗读封装
 * 免费、无需 API key。核心：尽量挑选“自然/神经网络”语音，让声音更接近真人。
 *
 * 想要更像真人的声音（Mac）：
 *   系统设置 → 辅助功能 → 朗读内容 → 系统语音 → 管理语音…
 *   下载英语的「增强 / 高级 (Enhanced / Premium)」版本，例如 Ava、Zoe、Samantha、Evan。
 *   下载后刷新本页面，在“语音”下拉里即可选到。
 */
(function () {
  'use strict';

  var synth = window.speechSynthesis;
  var supported = !!synth && typeof window.SpeechSynthesisUtterance === 'function';

  var LS_VOICE = 'rte_voice';
  var LS_RATE = 'rte_rate';
  var LS_ACCENT = 'rte_accent';

  var state = {
    rate: parseFloat(localStorage.getItem(LS_RATE)) || 0.95,
    accent: localStorage.getItem(LS_ACCENT) || 'US',
    voiceName: localStorage.getItem(LS_VOICE) || '',
    voices: [],
    playingAll: false
  };
  var stopGen = 0; // 每次 stop() 自增，用于让“已作废”的朗读回调失效（避免单句循环停不下来）

  // 本次页面会话内“出不了声”的语音名（内存 blacklist，不写 localStorage）
  var failedVoices = {};
  // 成功 start 过的云端语音：预热后收紧宽限（冷启动可能 2s 以上，之后通常 15~65ms）
  var warmedVoices = {};
  // 当前挂起的「有没有收到 start」看门狗定时器
  var watchdogTimer = null;
  // 云端语音冷启动宽限：覆盖 Edge Online 自然语音 ~2.1s 的首次合成
  var CLOUD_COLD_GRACE_MS = 6000;
  // 云端语音预热后的宽限（实测后续 start 只需 15~65ms，2500ms 足够）
  var CLOUD_WARM_GRACE_MS = 2500;

  // 回退提示订阅者（UI 用来显示「X 连不上，已临时改用本地」）
  var fallbackCbs = [];

  function emitFallback(info) {
    fallbackCbs.forEach(function (cb) { try { cb(info); } catch (e) {} });
    try {
      window.dispatchEvent(new CustomEvent('rte:speech-fallback', { detail: info }));
    } catch (e) {}
  }

  function onFallback(cb) {
    fallbackCbs.push(cb);
  }

  var voicesReadyCbs = [];

  function loadVoices() {
    if (!supported) return;
    state.voices = (synth.getVoices() || []).filter(function (v) {
      return v.lang && v.lang.toLowerCase().indexOf('en') === 0; // 只保留英语语音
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
    // 有些浏览器首帧拿不到，延迟再试
    setTimeout(loadVoices, 250);
    setTimeout(loadVoices, 1000);
  }

  // 给一个“自然度”评分，用于排序：数字越大越优先
  function naturalScore(v) {
    var n = (v.name || '').toLowerCase();
    var score = 0;
    if (/natural|neural/.test(n)) score += 100;      // Microsoft Natural / Neural
    if (/premium|enhanced/.test(n)) score += 90;      // Apple 高级/增强
    if (/online/.test(n)) score += 60;                // 云端音
    if (/google/.test(n)) score += 55;                // Google 语音较自然
    if (/siri/.test(n)) score += 50;
    // 常见较自然的 Apple 声音
    if (/ava|zoe|samantha|allison|evan|serena|daniel|kate|stephanie/.test(n)) score += 30;
    if (v.localService === false) score += 10;        // 云端通常更自然
    return score;
  }

  function isLocalVoice(v) {
    return !!v && v.localService === true;
  }

  /** 返回排序后的英语语音列表：**本地语音一律排在云端语音之前**。
   *  原因：云端语音（尤其 Google）要把文本发给服务器合成，网络受限时会“静默不出声”；
   *  可靠性优先于音色自然度。同一档内仍按自然度降序、再按名字。 */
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

  /** 挑选实际使用的语音：优先用户选的（且本次会话没坏过），其次本地优先 + 口音偏好。 */
  function pickVoice() {
    if (!state.voices.length) loadVoices();

    if (state.voiceName) {
      var chosen = state.voices.filter(function (v) { return v.name === state.voiceName; })[0];
      // 本次会话里已被判定“出不了声”的语音不再使用（用户仍可在下拉里重新选）
      if (chosen && !failedVoices[chosen.name]) return chosen;
    }

    var ordered = getEnglishVoices(); // 本地优先
    var wantUK = state.accent === 'UK';
    var pref = wantUK ? 'en-gb' : 'en-us';
    var byAccent = ordered.filter(function (v) {
      return v.lang && v.lang.toLowerCase().indexOf(pref) === 0;
    });

    // 口音匹配的本地语音 → 任意本地语音 → 口音匹配的云端语音 → 任意
    var localAccent = byAccent.filter(isLocalVoice)[0];
    if (localAccent) return localAccent;
    var localAny = ordered.filter(isLocalVoice)[0];
    if (localAny) return localAny;
    return byAccent[0] || ordered[0] || null;
  }

  /** 用指定语音构造 utterance；voice 为空时退回语言标签。 */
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

  /** 本次会话里剩下的最佳本地语音；没有则返回 null。 */
  function bestLocalVoice() {
    var list = getEnglishVoices();
    for (var i = 0; i < list.length; i++) {
      if (isLocalVoice(list[i])) return list[i];
    }
    return null;
  }

  /** 明确标记为云端的语音（localService === false）。本地/未知一律不用看门狗。 */
  function isCloudVoice(v) {
    return !!v && v.localService === false;
  }

  function clearWatchdog() {
    if (watchdogTimer) {
      clearTimeout(watchdogTimer);
      watchdogTimer = null;
    }
  }

  /**
   * 朗读一段文本。只有**云端语音**才挂「是否收到 start」看门狗：
   *   冷启动宽限 6s（覆盖 Edge Online 自然语音 ~2.1s 的首次合成），
   *   成功 start 过之后收紧到 2.5s；宽限内没 start 才判定“出不了声”，
   *   记黑名单 → cancel → 换最佳本地语音重播一次，并发出回退提示。
   * 本地语音完全不武装：蓝牙耳机唤醒音频流、系统首次合成都可能让 start 慢于阈值，
   * 一旦被看门狗 cancel 就会变成“静音”，这正是要避免的。
   * 重试的 utterance 仍然受 stop() 的代次保护。
   */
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

      // 云端语音没出声：记进本次会话黑名单，换本地语音重播一次
      if (isCloudVoice(voice)) {
        failedVoices[voice.name] = true;
      }
      // 只有真超时/真报错才 cancel；宽限期内绝不打断正在等待的云端语音
      try { synth.cancel(); } catch (e) {}

      if (allowRetry && isCloudVoice(voice)) {
        var fallback = bestLocalVoice();
        if (fallback && fallback.name !== voice.name) {
          emitFallback({ from: voice.name, to: fallback.name, reason: 'timeout' });
          abandoned = true;
          disarm();
          startUtterance(myGen, text, fallback, handlers, false);
          return;
        }
      }

      // 没有可回退的语音：也发一次提示，然后按结束处理，别让上层卡死
      if (isCloudVoice(voice)) emitFallback({ from: voice.name, to: null, reason: 'timeout' });
      finish();
    }

    u.onstart = function () {
      if (myGen !== stopGen || abandoned) return;
      started = true;
      disarm();
      // 成功出声一次即视为预热，之后的云端语音用更短的宽限
      if (isCloudVoice(voice)) warmedVoices[voice.name] = true;
      if (handlers && handlers.onStart) handlers.onStart();
    };

    u.onend = function () {
      if (myGen !== stopGen || abandoned) return;
      finish();
    };

    u.onerror = function () {
      if (myGen !== stopGen || abandoned) return;
      if (started) {
        finish();
        return;
      }
      // 还没 start 就报错：云端语音走回退；本地语音按结束处理（不做重试）
      fallbackOrFinish();
    };

    // 关键：本地语音不挂看门狗（慢启动也不能被自己 cancel 掉）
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

  /** 朗读单段文本；onEnd 在朗读结束（或出错）时回调，用于单句循环。
   *  onEnd 只有在这次朗读未被 stop() 作废时才触发。 */
  function speak(text, onEnd) {
    if (!supported || !text) { if (onEnd) onEnd(); return; }
    stop();                 // 会让 stopGen 自增
    var myGen = stopGen;
    // Safari 有时需要先 resume；只在真的暂停时调用，避免给 Edge 云端语音增加额外延迟
    try { if (synth.paused) synth.resume(); } catch (e) {}

    startUtterance(
      myGen,
      text,
      pickVoice(),
      {
        onEnd: function () { if (myGen === stopGen && onEnd) onEnd(); }
      },
      true
    );
  }

  function speakSequence(sentences, onSentenceStart, onAllDone) {
    if (!supported || !sentences || !sentences.length) return;
    stop();
    var myGen = stopGen;
    state.playingAll = true;
    var i = 0;

    function next() {
      if (myGen !== stopGen) return; // 已被 stop() 作废，不再推进
      if (!state.playingAll || i >= sentences.length) {
        state.playingAll = false;
        if (onAllDone) onAllDone();
        return;
      }
      var idx = i;
      startUtterance(
        myGen,
        sentences[idx],
        pickVoice(),
        {
          onStart: function () { if (myGen === stopGen && onSentenceStart) onSentenceStart(idx); },
          onEnd: function () { if (myGen !== stopGen) return; i++; next(); }
        },
        true
      );
    }

    next();
  }

  function stop() {
    if (!supported) return;
    state.playingAll = false;
    stopGen++;          // 让所有待触发的 onEnd 回调失效
    clearWatchdog();    // 清掉可能挂起的“看门狗”，避免退出页面后又被重播
    // 只在真的有声音/排队时才 cancel：空闲时 cancel 会把 Edge 云端语音的预热状态
    // 打回冷启动（实测下一句 start 会从 ~20ms 变成 ~250ms）。
    try {
      if (synth.speaking || synth.pending) synth.cancel();
    } catch (e) {}
  }

  function setRate(r) { state.rate = r; localStorage.setItem(LS_RATE, String(r)); }
  function setAccent(a) { state.accent = (a === 'UK') ? 'UK' : 'US'; localStorage.setItem(LS_ACCENT, state.accent); }
  function setVoiceName(name) {
    state.voiceName = name || '';
    // 用户重新显式选中同一条语音：清掉“失效”记录，允许再次尝试
    if (state.voiceName) delete failedVoices[state.voiceName];
    localStorage.setItem(LS_VOICE, state.voiceName);
  }
  function getRate() { return state.rate; }
  function getAccent() { return state.accent; }
  function getVoiceName() { return state.voiceName; }
  function isSupported() { return supported; }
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
    getEnglishVoices: getEnglishVoices,
    onVoicesReady: onVoicesReady,
    onFallback: onFallback,
    isSupported: isSupported
  };
})();
