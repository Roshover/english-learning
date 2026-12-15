/**
 * speech.js — 朗读封装（Web Speech + 在线音频）
 *
 * 默认语音（单词/例句/句型等）的 5 种方式（下拉里按可用性展示）：
 *   youdao      在线 · 有道（单词/短语；<audio> 播放，无 CORS 限制）
 *   baidu       在线 · 百度（整句/中文；<audio> 播放）
 *   edge-female Edge 云端 · 女声（Web Speech，需 Edge）
 *   edge-male   Edge 云端 · 男声（Web Speech，需 Edge）
 *   local       本地系统语音（自动挑，断网兜底）
 * 另会把本机具体的本地英文语音逐个列出（id 形如 local:<voice.name>）。
 * 对话行按角色分两路声音（right = guest/me/self，left = 其他 roleKey），
 * 用 localStorage 的 rte_role_voice_right / rte_role_voice_left 记住用户选择；
 * 未选择时按当前本机语音动态解析为两个不同性别的本地声音。
 * 另支持本地 Kokoro 服务端声音（kind:'server'，id 形如 kokoro:af_heart / am_michael / am_puck）：
 *   由后端 /api/v1/tts/voices 注册；播放走 GET /api/v1/tts（<audio> 播放 16-bit PCM WAV）。
 *   无保存角色偏好且服务端可用时，对话默认右侧 kokoro:af_heart、左侧 kokoro:am_michael；
 *   默认全局语音 rte_voice 不因 Kokoro 出现而自动切换（仍保留已保存值 / 默认 local）。
 *   Kokoro 播放超时、HTTP/网络失败时回退同性别本地声并 emitFallback；本地生成文本超过
 *   服务端上限（400 字符）或服务端声音不可用时直接使用同性别本地声。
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
  var LS_ROLE_VOICE = { right: 'rte_role_voice_right', left: 'rte_role_voice_left' };

  // 服务端 Kokoro 声音：id = 'kokoro:<engineVoice>'，白名单由后端控制
  var SERVER_VOICE_PREFIX = 'kokoro:';
  var SERVER_MAX_TEXT_LENGTH = 400;
  // 首次请求可能包含模型懒加载 + 串行排队，比在线音频（8s）放宽很多
  var SERVER_AUDIO_TIMEOUT_MS = 30000;

  // 后端 voices 接口失败（刷新后暂时拿不到清单）时，用来识别已保存的 Kokoro 偏好性别；
  // 仅作兜底，实际可用清单始终以后端注册结果为准、以后端 available 为准。
  var SERVER_VOICE_FALLBACK = {
    af_heart: { name: 'Heart', gender: 'female', lang: 'en-US' },
    am_michael: { name: 'Michael', gender: 'male', lang: 'en-US' },
    am_puck: { name: 'Puck', gender: 'male', lang: 'en-US' }
  };

  var VOICE_OPTIONS = [
    { id: 'youdao', zh: '在线 · 有道（单词/短语）', en: 'Online · Youdao (words)', gender: 'unknown', kind: 'online' },
    { id: 'baidu', zh: '在线 · 百度（整句）', en: 'Online · Baidu (sentences)', gender: 'unknown', kind: 'online' },
    { id: 'edge-female', zh: 'Edge 云端 · 女声', en: 'Edge cloud · female', gender: 'female', kind: 'edge' },
    { id: 'edge-male', zh: 'Edge 云端 · 男声', en: 'Edge cloud · male', gender: 'male', kind: 'edge' },
    { id: 'local', zh: '本地系统语音（自动）', en: 'Local system voice (auto)', gender: 'unknown', kind: 'local' }
  ];
  var VOICE_IDS = VOICE_OPTIONS.map(function (o) { return o.id; });
  var DEFAULT_VOICE = 'local';

  // Edge 自然语音优先挑启动快的 Multilingual（Aria/Guy 在某些机器上每句要 ~200ms）
  var FEMALE_PREFS = ['Ava Multilingual', 'Ava', 'Aria'];
  var MALE_PREFS = ['William Multilingual', 'William', 'Guy'];

  function normalizeVoiceId(raw) {
    // local:<voice.name> 即使当前语音清单还没加载出来也要保留，避免覆盖用户选择
    if (typeof raw === 'string' && raw.indexOf('local:') === 0 && raw.length > 6) return raw;
    // 已保存的服务端声音同理：后端暂时不可用时也不覆盖，播放时回退同性别本地声
    if (typeof raw === 'string' && raw.indexOf(SERVER_VOICE_PREFIX) === 0 && raw.length > SERVER_VOICE_PREFIX.length) {
      return raw;
    }
    return VOICE_IDS.indexOf(raw) >= 0 ? raw : DEFAULT_VOICE; // 旧值（Web Speech 名称）→ 默认
  }

  var state = {
    rate: parseFloat(localStorage.getItem(LS_RATE)) || 0.95,
    accent: localStorage.getItem(LS_ACCENT) || 'US',
    voiceId: normalizeVoiceId(localStorage.getItem(LS_VOICE)),
    voices: [],
    serverVoices: [], // 后端注册的 Kokoro 声音元数据 [{ id, name, gender, lang }]
    serverAvailable: false, // 后端模型可用（voices 接口的 available）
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

  // 按常见语音名做性别启发式（仅覆盖常见命名，判断不了返回 unknown，不瞎猜）
  var FEMALE_NAME_RE = /(^|[^a-z])(zira|hazel|susan|samantha|victoria|karen|serena|kate|allison|ava|aria|jenny|michelle|eva|monica|paulina|sonia|libby|clara|emily|amber|ashley|cora|elizabeth|jane|nancy|linda|heather|sarah|sara|mia|luna|moira|tessa|veena|fiona|nicky|joelle|kathy|zoe|female|google us english)(?![a-z])/i;
  var MALE_NAME_RE = /(^|[^a-z])(david|mark|george|james|daniel|alex|fred|tom|aaron|guy|william|ryan|thomas|oliver|brian|christopher|eric|jason|roger|steffan|sean|andrew|matthew|arthur|gordon|rishi|evan|nathan|liam|noah|male|google uk english male)(?![a-z])/i;

  function voiceGender(name) {
    var n = String(name || '');
    if (!n) return 'unknown';
    if (FEMALE_NAME_RE.test(n)) return 'female';
    if (MALE_NAME_RE.test(n)) return 'male';
    return 'unknown';
  }

  function localNameFromId(id) {
    return typeof id === 'string' && id.indexOf('local:') === 0 ? id.slice(6) : '';
  }

  function localOptionLabel(id) {
    var name = localNameFromId(id);
    var g = voiceGender(name);
    var zhGender = g === 'male' ? '男声' : g === 'female' ? '女声' : '';
    var enGender = g === 'male' ? 'male' : g === 'female' ? 'female' : '';
    return {
      id: id,
      zh: '本地 · ' + name + (zhGender ? '（' + zhGender + '）' : ''),
      en: 'Local · ' + name + (enGender ? ' (' + enGender + ')' : ''),
      gender: g,
      kind: 'local'
    };
  }

  // ---------- 服务端 Kokoro 声音（kind:'server'） ----------

  /** 'kokoro:af_heart' → 'af_heart'；不是服务端 id 时返回 ''。 */
  function serverEngineVoice(id) {
    if (typeof id !== 'string' || id.indexOf(SERVER_VOICE_PREFIX) !== 0) return '';
    return id.slice(SERVER_VOICE_PREFIX.length);
  }

  function normalizeServerGender(gender) {
    return gender === 'male' || gender === 'female' ? gender : 'unknown';
  }

  function findRegisteredServerVoice(engineVoice) {
    for (var i = 0; i < state.serverVoices.length; i++) {
      if (state.serverVoices[i].id === engineVoice) return state.serverVoices[i];
    }
    return null;
  }

  // 从 id 推断声音性别：优先已注册元数据，其次兜底的三个内置声音。
  // 对于未知 id 仅按 Kokoro 命名习惯（af_/bf_ 女、am_/bm_ 男）兜底，判断不了返回 unknown。
  function serverVoiceMeta(id) {
    var engine = serverEngineVoice(id);
    if (!engine) return null;
    var registered = findRegisteredServerVoice(engine);
    if (registered) return registered;
    if (Object.prototype.hasOwnProperty.call(SERVER_VOICE_FALLBACK, engine)) {
      var fallback = SERVER_VOICE_FALLBACK[engine];
      return { id: engine, name: fallback.name, gender: fallback.gender, lang: fallback.lang };
    }
    var g = /^(af|bf)_/.test(engine) ? 'female' : /^(am|bm)_/.test(engine) ? 'male' : 'unknown';
    return { id: engine, name: engine, gender: g, lang: 'en-US' };
  }

  function serverVoiceGender(id) {
    var meta = serverVoiceMeta(id);
    return meta ? normalizeServerGender(meta.gender) : 'unknown';
  }

  function serverOptionLabel(id) {
    var meta = serverVoiceMeta(id) || { id: serverEngineVoice(id), name: serverEngineVoice(id), gender: 'unknown' };
    var g = normalizeServerGender(meta.gender);
    var zhGender = g === 'male' ? '男声' : g === 'female' ? '女声' : '';
    var enGender = g === 'male' ? 'male' : g === 'female' ? 'female' : '';
    return {
      id: id,
      zh: 'Kokoro 本地 · ' + meta.name + (zhGender ? '（' + zhGender + '）' : ''),
      en: 'Kokoro local · ' + meta.name + (enGender ? ' (' + enGender + ')' : ''),
      gender: g,
      kind: 'server'
    };
  }

  // 服务端声音当前是否可真正请求：后端 available=true 且该声音在注册清单里
  function isServerVoiceAvailable(id) {
    if (!state.serverAvailable) return false;
    var engine = serverEngineVoice(id);
    if (!engine) return false;
    var meta = findRegisteredServerVoice(engine);
    if (!meta) return false;
    var g = normalizeServerGender(meta.gender);
    return g === 'male' || g === 'female';
  }

  /**
   * 注册后端 /api/v1/tts/voices 的结果。
   * info 可能为 null（接口失败/超时）：此时清空并标记不可用，已保存的 kokoro 偏好仍会被保留。
   */
  function registerServerVoices(info) {
    var list = info && Array.isArray(info.voices) ? info.voices : [];
    var cleaned = [];
    var seen = {};
    list.forEach(function (v) {
      if (!v || typeof v.id !== 'string') return;
      var id = v.id.trim();
      if (!id || seen[id]) return;
      var g = normalizeServerGender(v.gender);
      if (g === 'unknown') return;
      seen[id] = true;
      cleaned.push({
        id: id,
        name: typeof v.name === 'string' && v.name ? v.name : id,
        gender: g,
        lang: typeof v.lang === 'string' && v.lang ? v.lang : 'en-US'
      });
    });
    state.serverVoices = cleaned;
    state.serverAvailable = !!(info && info.available) && cleaned.length > 0;
  }

  function optionLabel(id) {
    for (var i = 0; i < VOICE_OPTIONS.length; i++) {
      if (VOICE_OPTIONS[i].id === id) return VOICE_OPTIONS[i];
    }
    if (localNameFromId(id)) return localOptionLabel(id);
    if (serverEngineVoice(id)) return serverOptionLabel(id);
    return { id: id, zh: id, en: id, gender: 'unknown', kind: 'unknown' };
  }

  function optionGender(id) {
    if (id === 'edge-female') return 'female';
    if (id === 'edge-male') return 'male';
    if (localNameFromId(id)) return voiceGender(localNameFromId(id));
    if (serverEngineVoice(id)) return serverVoiceGender(id);
    return 'unknown';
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

  function findLocalVoiceByName(name) {
    if (!name) return null;
    for (var i = 0; i < state.voices.length; i++) {
      if (isLocalVoice(state.voices[i]) && state.voices[i].name === name) return state.voices[i];
    }
    return null;
  }

  // gender 省略时维持旧行为：口音匹配的本地声优先，其次任意本地声
  function pickLocalVoice(gender) {
    if (!state.voices.length) loadVoices();
    var ordered = getEnglishVoices();
    var pref = state.accent === 'UK' ? 'en-gb' : 'en-us';
    var locals = ordered.filter(isLocalVoice);
    function accentFirst(list) {
      var byAccent = list.filter(function (v) {
        return v.lang && v.lang.toLowerCase().indexOf(pref) === 0;
      });
      return byAccent[0] || list[0] || null;
    }
    if (gender === 'male' || gender === 'female') {
      var sameGender = locals.filter(function (v) { return voiceGender(v.name) === gender; });
      if (sameGender.length) return accentFirst(sameGender);
    }
    return accentFirst(locals);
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
    var fixed = VOICE_OPTIONS.map(function (o) {
      var available = true;
      if (o.id === 'youdao' || o.id === 'baidu') available = audioSupported;
      else if (o.id === 'edge-female') available = !!findCloudVoice('female');
      else if (o.id === 'edge-male') available = !!findCloudVoice('male');
      else if (o.id === 'local') available = !!pickLocalVoice();
      var gender = o.gender;
      if (o.id === 'local') {
        // “自动”的实际性别跟随当前选中的本地声；语音还没加载时如实标 unknown
        var auto = pickLocalVoice();
        gender = auto ? voiceGender(auto.name) : 'unknown';
      }
      return { id: o.id, zh: o.zh, en: o.en, available: available, gender: gender, kind: o.kind };
    });
    var seen = {};
    // 本地 Kokoro 服务端声音：默认语音下拉也列出（用户可自选；不自动改全局默认）
    var servers = state.serverVoices.map(function (v) {
      var id = SERVER_VOICE_PREFIX + v.id;
      var lab = serverOptionLabel(id);
      return {
        id: id,
        zh: lab.zh,
        en: lab.en,
        available: isServerVoiceAvailable(id),
        gender: lab.gender,
        kind: 'server'
      };
    });
    var locals = getEnglishVoices().filter(isLocalVoice).filter(function (v) {
      if (seen[v.name]) return false;
      seen[v.name] = true;
      return true;
    }).map(function (v) {
      var id = 'local:' + v.name;
      var lab = localOptionLabel(id);
      return { id: id, zh: lab.zh, en: lab.en, available: true, gender: lab.gender, kind: 'local' };
    });
    return fixed.concat(servers, locals);
  }

  // 角色下拉只列「当前可用 + 性别明确（male/female）」的本地具体声 / Edge 声 / Kokoro 声，
  // 避免选到 unknown 性别导致“一男一女”落空；'local' 自动不参与角色选择。
  function getRoleVoiceOptions() {
    return getVoiceOptions().filter(function (o) {
      if (!o.available) return false;
      if (o.gender !== 'male' && o.gender !== 'female') return false;
      if (o.kind !== 'local' && o.kind !== 'edge' && o.kind !== 'server') return false;
      return o.id !== 'local';
    });
  }

  // ---------------- 对话按角色分声（阶段 1） ----------------

  var RIGHT_ROLE_KEYS = { guest: true, me: true, self: true };

  function roleSide(roleKey) {
    return RIGHT_ROLE_KEYS[roleKey] ? 'right' : 'left';
  }

  function normalizeSide(side) {
    return side === 'left' ? 'left' : 'right';
  }

  // 用户可选择的角色声音：只接受性别明确的 Edge 声 / 本地具体声 / Kokoro 服务端声
  function isRoleVoiceId(id) {
    if (id === 'edge-female' || id === 'edge-male') return true;
    if (localNameFromId(id)) {
      var g = voiceGender(localNameFromId(id));
      return g === 'male' || g === 'female';
    }
    if (serverEngineVoice(id)) {
      var sg = serverVoiceGender(id);
      return sg === 'male' || sg === 'female';
    }
    return false;
  }

  // 已保存偏好只要属于受支持的形状就承认（本地具体名的性别启发式可能随浏览器变化），
  // 这样既不会静默丢弃/覆盖，也能在设置面板里显示“不可用 + 实际生效值”。
  function isStoredRoleVoiceId(id) {
    if (id === 'edge-female' || id === 'edge-male') return true;
    if (localNameFromId(id)) return true;
    return !!serverEngineVoice(id);
  }

  function getDialogueVoicePreference(side) {
    var s = normalizeSide(side);
    var raw = '';
    try { raw = localStorage.getItem(LS_ROLE_VOICE[s]) || ''; } catch (e) {}
    return isStoredRoleVoiceId(raw) ? raw : '';
  }

  // 只挑指定性别的本地声（没有就返回 null，调用方再兜底）
  function bestLocalForGender(gender) {
    var locals = getEnglishVoices().filter(isLocalVoice);
    var matches = locals.filter(function (v) { return voiceGender(v.name) === gender; });
    if (!matches.length) return null;
    var pref = state.accent === 'UK' ? 'en-gb' : 'en-us';
    var byAccent = matches.filter(function (v) {
      return v.lang && v.lang.toLowerCase().indexOf(pref) === 0;
    });
    return byAccent[0] || matches[0];
  }

  function localIdForGender(gender) {
    var v = pickLocalVoice(gender === 'male' || gender === 'female' ? gender : null);
    return v ? 'local:' + v.name : 'local';
  }

  // 未配置角色声音时，右侧默认跟随“默认语音”里的本地声（默认语音是 local 自动 /
  // 在线 / Edge 时取本机自动挑的本地声），尽量让角色默认与用户当前默认语音一致。
  function defaultLocalVoiceForRoles() {
    var id = state.voiceId;
    if (id === 'local') return pickLocalVoice();
    if (localNameFromId(id)) {
      var chosen = findLocalVoiceByName(localNameFromId(id));
      if (chosen) return chosen;
      var g = voiceGender(localNameFromId(id));
      if (g === 'male' || g === 'female') {
        var same = bestLocalForGender(g);
        if (same) return same;
      }
      return pickLocalVoice();
    }
    if (id === 'edge-female' || id === 'edge-male') {
      return bestLocalForGender(id === 'edge-female' ? 'female' : 'male') || pickLocalVoice();
    }
    return pickLocalVoice();
  }

  /**
   * 首次无配置时的动态默认值：右侧=默认本地声（“默认语音”对应的本地声，local 自动时取本机自动挑的那条），
   * 左侧=相反性别的本地声；若本机拿不到不同性别则优雅回退到另一条/同一条本地声。
   * 绝不写 localStorage（只有用户显式选择才持久化）。
   */
  function roleDefaults() {
    // Kokoro 可用时优先：右侧/我方 = af_heart（女），左侧/对方 = am_michael（男）。
    // 默认全局语音 rte_voice 不受影响；两个默认都要求注册成功且后端 available。
    if (isServerVoiceAvailable('kokoro:af_heart') && isServerVoiceAvailable('kokoro:am_michael')) {
      return { right: 'kokoro:af_heart', left: 'kokoro:am_michael' };
    }

    var auto = defaultLocalVoiceForRoles();
    var locals = getEnglishVoices().filter(isLocalVoice);
    var right = null;
    var left = null;

    function otherThan(v) {
      if (!v) return locals[0] || null;
      return locals.filter(function (x) { return x.name !== v.name; })[0] || v;
    }

    if (auto) {
      var autoGender = voiceGender(auto.name);
      if (autoGender === 'male' || autoGender === 'female') {
        right = auto;
        left = bestLocalForGender(autoGender === 'male' ? 'female' : 'male') || otherThan(auto);
      } else {
        // 默认自动声性别不明时，优先用本机性别明确的本地声来组一男一女
        var male = bestLocalForGender('male');
        var female = bestLocalForGender('female');
        if (male && female) {
          var ordered = getEnglishVoices().filter(isLocalVoice);
          if (ordered.indexOf(female) >= 0 && (ordered.indexOf(male) < 0 || ordered.indexOf(female) < ordered.indexOf(male))) {
            right = female;
            left = male;
          } else {
            right = male;
            left = female;
          }
        } else if (male || female) {
          right = male || female;
          left = otherThan(right);
        } else {
          right = auto;
          left = otherThan(auto);
        }
      }
    } else {
      right = null;
      left = null;
    }

    if (right && !left) left = right;
    return {
      right: right ? 'local:' + right.name : 'local',
      left: left ? 'local:' + left.name : (right ? 'local:' + right.name : 'local')
    };
  }

  // 运行时真正生效的对话声音 id（已保存但当前不可用时回退到同性别可用本地声，不改 localStorage）
  function getDialogueVoice(side) {
    var s = normalizeSide(side);
    var pref = getDialogueVoicePreference(s);
    if (!pref) {
      var defaults = roleDefaults();
      return defaults[s];
    }
    if (pref === 'edge-female' || pref === 'edge-male') {
      var kind = pref === 'edge-female' ? 'female' : 'male';
      var cloud = findCloudVoice(kind);
      if (cloud && !failedVoices[cloud.name]) return pref;
      return localIdForGender(kind);
    }
    if (serverEngineVoice(pref)) {
      // 保存过 Kokoro 偏好：可用就继续用；不可用/未加载则回退同性别本地声，不改 localStorage
      if (isServerVoiceAvailable(pref)) return pref;
      var serverGender = serverVoiceGender(pref);
      if (serverGender === 'male' || serverGender === 'female') {
        return localIdForGender(serverGender);
      }
      return roleDefaults()[s];
    }
    var name = localNameFromId(pref);
    if (findLocalVoiceByName(name)) return pref;
    var g = voiceGender(name);
    if (g === 'male' || g === 'female') return localIdForGender(g);
    // 保存的本地声不但本机没有、连性别也判断不了：回退到该侧默认的本地声
    return roleDefaults()[s];
  }

  // 用户显式选择角色声音：只接受性别明确的 Edge 声或本地具体声；写 localStorage
  function setDialogueVoice(side, id) {
    var s = normalizeSide(side);
    if (!isRoleVoiceId(id)) return false;
    try { localStorage.setItem(LS_ROLE_VOICE[s], id); } catch (e) {}
    if (id === 'edge-female' || id === 'edge-male') {
      var cloud = findCloudVoice(id === 'edge-female' ? 'female' : 'male');
      if (cloud) delete failedVoices[cloud.name]; // 显式重新选择：清掉本次会话的失效记录
    }
    return true;
  }

  function getVoiceLabel(id) {
    var l = optionLabel(id);
    return { id: id, zh: l.zh, en: l.en, gender: l.gender || 'unknown', kind: l.kind || 'unknown' };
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

  function playAudio(url, handlers, myGen, timeoutMs) {
    var a = getAudio();
    if (!a) {
      if (handlers && handlers.onError) handlers.onError('unsupported');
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

    function fail(reason) {
      if (finished) return;
      finished = true;
      clearTimer();
      detach();
      try { a.pause(); } catch (e) {}
      if (handlers && handlers.onError) handlers.onError(reason || 'network');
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
    a.onerror = function () { if (myGen !== stopGen) return; fail('network'); };

    a.src = url;
    try { a.load(); } catch (e) {}
    // load() 会把 playbackRate 重置为 defaultPlaybackRate，所以必须在 load 之后设
    try {
      a.defaultPlaybackRate = state.rate;
      a.playbackRate = state.rate;
    } catch (e) {}
    var p = null;
    try { p = a.play(); } catch (e) { fail('network'); return; }
    if (p && typeof p.catch === 'function') {
      p.catch(function () { if (myGen === stopGen) fail('network'); });
    }

    var effectiveTimeout = timeoutMs || AUDIO_TIMEOUT_MS;
    timer = setTimeout(function () {
      if (myGen !== stopGen) return;
      if (!started && !finished) fail('timeout');
    }, effectiveTimeout);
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

  // ---------------- 本地 Kokoro 服务端声音 ----------------

  function serverAudioUrl(engineVoice, text) {
    var base = window.RTE_API_BASE || '';
    return (
      base +
      '/api/v1/tts?voice=' +
      encodeURIComponent(engineVoice) +
      '&text=' +
      encodeURIComponent(text)
    );
  }

  // 播放服务端合成的 WAV；超时/HTTP/网络/播放错误 → 同性别本地声 + 一次回退提示。
  // 所有回调都校验 myGen === stopGen，stop() 之后不会补播。
  function speakServer(text, id, handlers, myGen) {
    var engineVoice = serverEngineVoice(id);

    function fallback(reason) {
      if (myGen !== stopGen) return;
      stopAudio();
      var gender = serverVoiceGender(id);
      var localVoice = pickLocalVoice(gender === 'male' || gender === 'female' ? gender : null);
      var toId = localVoice ? 'local:' + localVoice.name : 'local';
      emitFallback(fallbackInfo(id, toId, reason));
      if (localVoice && supported) {
        startUtterance(myGen, text, localVoice, handlers, false, toId);
      } else if (handlers && handlers.onEnd) {
        handlers.onEnd();
      }
    }

    if (!audioSupported || !engineVoice) {
      fallback('unsupported');
      return;
    }

    playAudio(
      serverAudioUrl(engineVoice, text),
      {
        onStart: function () {
          if (myGen === stopGen && handlers && handlers.onStart) handlers.onStart();
        },
        onEnd: function () {
          if (myGen === stopGen && handlers && handlers.onEnd) handlers.onEnd();
        },
        onError: function (reason) {
          fallback(reason === 'timeout' ? 'timeout' : 'network');
        }
      },
      myGen,
      SERVER_AUDIO_TIMEOUT_MS
    );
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

  // requestedId：这次实际“请求”的语音选项 id（用于回退提示的 fromId，按角色选声时不能看全局 state.voiceId）
  function startUtterance(myGen, text, voice, handlers, allowRetry, requestedId) {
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

    function fallbackFromId() {
      if (requestedId) return requestedId;
      if (isCloudVoice(voice)) {
        var g = voiceGender(voice.name);
        return g === 'male' ? 'edge-male' : 'edge-female';
      }
      return state.voiceId;
    }

    function fallbackOrFinish() {
      if (abandoned || started || myGen !== stopGen) return;
      if (isCloudVoice(voice)) failedVoices[voice.name] = true;
      try { synth.cancel(); } catch (e) {}

      var fromId = fallbackFromId();
      if (allowRetry && isCloudVoice(voice)) {
        // 本地回退优先选同性别：edge-female → 本地女声，edge-male → 本地男声
        var gender = optionGender(fromId);
        if (gender === 'unknown') gender = voiceGender(voice.name);
        var fallback = pickLocalVoice(gender);
        if (fallback && fallback.name !== voice.name) {
          var toId = 'local:' + fallback.name;
          emitFallback(fallbackInfo(fromId, toId, 'timeout'));
          abandoned = true;
          disarm();
          startUtterance(myGen, text, fallback, handlers, false, toId);
          return;
        }
      }

      if (isCloudVoice(voice)) {
        emitFallback(fallbackInfo(fromId, 'local', 'timeout'));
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

  // id 可以是旧选项 id，也可以是 local:<voice.name>；本地具体声暂时找不到时回退到最佳本地声
  function webVoiceForSelection(id) {
    id = normalizeVoiceId(id || state.voiceId);
    if (id === 'edge-female' || id === 'edge-male') {
      var kind = id === 'edge-female' ? 'female' : 'male';
      var v = findCloudVoice(kind);
      if (v && !failedVoices[v.name]) return v;
      return pickLocalVoice(kind);
    }
    if (localNameFromId(id)) {
      var name = localNameFromId(id);
      return findLocalVoiceByName(name) || pickLocalVoice(voiceGender(name));
    }
    return bestLocalVoice();
  }

  // options: { voiceId } 显式指定；{ side: 'left'|'right' }；{ roleKey }；都省略 = 全局默认语音
  function requestVoiceId(options) {
    if (options && options.voiceId) return normalizeVoiceId(options.voiceId);
    if (options && (options.side === 'left' || options.side === 'right')) return getDialogueVoice(options.side);
    if (options && options.roleKey) return getDialogueVoice(roleSide(options.roleKey));
    return state.voiceId;
  }

  function dispatch(text, handlers, myGen, options) {
    var id = requestVoiceId(options);
    stopAudio();
    if (id === 'youdao' || id === 'baidu') {
      speakOnline(text, id, handlers, myGen);
      return;
    }
    if (serverEngineVoice(id)) {
      var tooLong = typeof text === 'string' && text.length > SERVER_MAX_TEXT_LENGTH;
      if (!tooLong && isServerVoiceAvailable(id)) {
        speakServer(text, id, handlers, myGen);
        return;
      }
      // 文本超过服务端上限或服务端声音不可用（后端暂时失败/未注册）：
      // 直接用同性别本地声，不向后端发注定失败的请求，也不弹出“连不上”提示。
      if (!supported) {
        if (handlers && handlers.onEnd) handlers.onEnd();
        return;
      }
      var serverGender = serverVoiceGender(id);
      var localForServer = pickLocalVoice(
        serverGender === 'male' || serverGender === 'female' ? serverGender : null
      );
      if (localForServer) {
        startUtterance(myGen, text, localForServer, handlers, true, 'local:' + localForServer.name);
      } else if (handlers && handlers.onEnd) {
        handlers.onEnd();
      }
      return;
    }
    if (!supported) {
      if (handlers && handlers.onEnd) handlers.onEnd();
      return;
    }
    startUtterance(myGen, text, webVoiceForSelection(id), handlers, true, id);
  }

  // ---------------- 对外 API ----------------

  // speak(text) / speak(text, onEnd) 保持旧签名；第三参数 options 可选：
  //   { roleKey: 'guest' | 'staff' | ... }  对话台词按角色选声
  //   { side: 'right' | 'left' }            直接指定对话左右两路
  //   { voiceId: 'edge-female' | 'local:<name>' | ... }  显式指定（仍受既有看门狗/回退约束）
  // 也兼容 speak(text, options) 的写法。
  function speak(text, onEnd, options) {
    if (onEnd && typeof onEnd === 'object') { options = onEnd; onEnd = null; }
    if (!text) { if (onEnd) onEnd(); return; }
    if (!anySupported) { if (onEnd) onEnd(); return; }
    stop();
    var myGen = stopGen;
    dispatch(text, { onEnd: function () { if (myGen === stopGen && onEnd) onEnd(); } }, myGen, options);
  }

  // 旧调用：字符串数组（按全局默认语音）；新调用：数组项可为 { text, roleKey } 等
  // 带角色的对象项会逐句按角色解析声音（playAll / 连读）。
  function sequenceItem(item) {
    if (typeof item === 'string') return { text: item, options: null };
    if (item && typeof item === 'object') return { text: item.text, options: item };
    return { text: item == null ? '' : String(item), options: null };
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
      var item = sequenceItem(sentences[idx]);
      dispatch(item.text, {
        onStart: function () { if (myGen === stopGen && onSentenceStart) onSentenceStart(idx); },
        onEnd: function () { if (myGen !== stopGen) return; i++; next(); }
      }, myGen, item.options);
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
    getRoleVoiceOptions: getRoleVoiceOptions,
    getEnglishVoices: getEnglishVoices,
    onVoicesReady: onVoicesReady,
    onFallback: onFallback,
    isSupported: isSupported,
    roleSide: roleSide,
    getDialogueVoice: getDialogueVoice,
    getDialogueVoicePreference: getDialogueVoicePreference,
    setDialogueVoice: setDialogueVoice,
    getVoiceLabel: getVoiceLabel,
    // 注册后端 /api/v1/tts/voices 的返回（null/失败时传 null 即可）
    registerServerVoices: registerServerVoices
  };
})();
