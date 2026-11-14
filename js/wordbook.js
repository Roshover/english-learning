/**
 * wordbook.js — 生词本（本地缓存 + 登录后接口同步）
 * 每条：{ word, phonetic, meaning(中文字符串), scene, ts }
 *
 * 对外接口保持不变：list / count / has / add / remove / toggle / onChange。
 * 内部策略：读永远走 localStorage（同步、瞬时）；写先改本地并通知界面，
 * 已登录时再异步同步到服务端，失败则把这一次改动回滚。
 */
(function () {
  'use strict';

  var KEY = 'rte_wordbook';
  var listeners = [];

  function read() {
    try {
      return JSON.parse(localStorage.getItem(KEY)) || [];
    } catch (e) {
      return [];
    }
  }
  function write(arr) {
    localStorage.setItem(KEY, JSON.stringify(arr));
    listeners.forEach(function (fn) {
      fn(arr);
    });
  }
  function norm(w) {
    return String(w || '').trim().toLowerCase();
  }
  function findIndex(arr, word) {
    var k = norm(word);
    for (var i = 0; i < arr.length; i++) {
      if (norm(arr[i].word) === k) return i;
    }
    return -1;
  }
  function online() {
    return !!(window.Auth && window.Auth.isLoggedIn() && window.API);
  }

  // 登录同步完成后，auth.js 会广播该事件：重新读本地缓存并刷新界面
  window.addEventListener('rte:data-synced', function () {
    write(read());
  });

  function list() {
    return read();
  }
  function count() {
    return read().length;
  }
  function has(word) {
    return findIndex(read(), word) >= 0;
  }

  function add(entry) {
    if (!entry || !entry.word) return;
    var arr = read();
    if (findIndex(arr, entry.word) >= 0) return;

    var item = {
      word: entry.word,
      phonetic: entry.phonetic || '',
      meaning: entry.meaning || '',
      scene: entry.scene || '',
      ts: Date.now(),
    };
    arr.unshift(item);
    write(arr);

    if (!online()) return;

    window.API.addWord({
      word: item.word,
      phonetic: item.phonetic,
      meaning: item.meaning,
      sceneId: item.scene,
      source: 'wordbook',
    }).catch(function () {
      // 回滚：只撤销「这一次」新增（用 ts 精确识别，避免误删后续重复收藏）
      var now = read();
      var index = findIndex(now, item.word);
      if (index >= 0 && now[index].ts === item.ts) {
        now.splice(index, 1);
        write(now);
      }
    });
  }

  function remove(word) {
    var arr = read();
    var index = findIndex(arr, word);
    if (index < 0) {
      write(arr);
      return;
    }

    var removed = arr[index];
    var next = arr.slice();
    next.splice(index, 1);
    write(next);

    if (!online()) return;

    window.API.removeWord(removed.word).catch(function () {
      // 回滚：把被删的那条放回原位（若期间没有被重新收藏）
      var now = read();
      if (findIndex(now, removed.word) < 0) {
        now.splice(Math.min(index, now.length), 0, removed);
        write(now);
      }
    });
  }

  /** 收藏/取消收藏，返回操作后的收藏状态 */
  function toggle(entry) {
    if (has(entry.word)) {
      remove(entry.word);
      return false;
    }
    add(entry);
    return true;
  }

  function onChange(fn) {
    listeners.push(fn);
  }

  window.WordBook = {
    list: list,
    count: count,
    has: has,
    add: add,
    remove: remove,
    toggle: toggle,
    onChange: onChange,
  };
})();
