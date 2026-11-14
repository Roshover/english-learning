/**
 * notes.js — 逐句学习笔记（本地缓存 + 登录后接口同步）
 * 以「场景id : 句子序号」为 key，重新打开网页也能看到。
 *
 * 对外接口保持不变：get / has / set / remove / countScene / count / all / onChange。
 * 写操作先改 localStorage 并通知界面，已登录时再异步同步；失败则回滚这一次改动。
 */
(function () {
  'use strict';

  var KEY = 'rte_notes';
  var listeners = [];

  function read() {
    try {
      return JSON.parse(localStorage.getItem(KEY)) || {};
    } catch (e) {
      return {};
    }
  }
  function write(o) {
    localStorage.setItem(KEY, JSON.stringify(o));
    listeners.forEach(function (fn) {
      fn();
    });
  }
  function k(sceneId, idx) {
    return sceneId + ':' + idx;
  }
  function online() {
    return !!(window.Auth && window.Auth.isLoggedIn() && window.API);
  }
  function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }

  // 登录同步完成后刷新界面
  window.addEventListener('rte:data-synced', function () {
    write(read());
  });

  function get(sceneId, idx) {
    return read()[k(sceneId, idx)] || '';
  }
  function has(sceneId, idx) {
    return !!read()[k(sceneId, idx)];
  }

  function set(sceneId, idx, text) {
    var key = k(sceneId, idx);
    var o = read();
    var hadKey = hasOwn(o, key);
    var previous = o[key];

    text = String(text || '').trim();
    if (text) o[key] = text;
    else delete o[key];
    write(o);

    if (!online()) return;

    window.API.putNote(sceneId, idx, text).catch(function () {
      // 回滚：恢复写入前的状态
      var now = read();
      if (hadKey) now[key] = previous;
      else delete now[key];
      write(now);
    });
  }

  function remove(sceneId, idx) {
    var key = k(sceneId, idx);
    var o = read();
    var hadKey = hasOwn(o, key);
    var previous = o[key];

    delete o[key];
    write(o);

    if (!online() || !hadKey) return;

    window.API.removeNote(sceneId, idx).catch(function () {
      // 回滚：恢复被删除的笔记
      var now = read();
      now[key] = previous;
      write(now);
    });
  }

  function countScene(sceneId) {
    var o = read(),
      n = 0,
      pre = sceneId + ':';
    for (var key in o) if (hasOwn(o, key) && key.indexOf(pre) === 0) n++;
    return n;
  }

  function count() {
    return Object.keys(read()).length;
  }

  /** 列出全部笔记：[{sceneId, index, text}]（index 为数字） */
  function all() {
    var o = read(),
      out = [];
    for (var key in o) {
      if (!hasOwn(o, key)) continue;
      var pos = key.lastIndexOf(':');
      out.push({ sceneId: key.slice(0, pos), index: parseInt(key.slice(pos + 1), 10), text: o[key] });
    }
    return out;
  }

  function onChange(fn) {
    listeners.push(fn);
  }

  window.Notes = {
    get: get,
    has: has,
    set: set,
    remove: remove,
    countScene: countScene,
    count: count,
    all: all,
    onChange: onChange,
  };
})();
