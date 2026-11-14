/**
 * auth.js — 账号状态与登录/注册/登出（依赖 js/api.js 的 window.API）
 *
 * 设计：
 *   - 未登录时完全不联网，游客模式由 wordbook.js / notes.js 直接读写 localStorage；
 *   - 令牌存 localStorage['rte_token']，用户信息存 localStorage['rte_user']；
 *   - 登录/注册成功后，把本地生词与笔记整体 POST /api/v1/sync，再用合并结果覆盖本地缓存；
 *   - 登出只清账号，本地数据保留（回到游客模式，用户不会丢数据）。
 */
(function () {
  'use strict';

  var TOKEN_KEY = 'rte_token';
  var USER_KEY = 'rte_user';
  var WORDBOOK_KEY = 'rte_wordbook';
  var NOTES_KEY = 'rte_notes';

  var token = null;
  var user = null;
  var listeners = [];

  function readJson(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) {
      return fallback;
    }
  }

  function writeJson(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (e) {
      /* 隐私模式等写入失败时忽略 */
    }
  }

  function removeKey(key) {
    try {
      localStorage.removeItem(key);
    } catch (e) {
      /* 忽略 */
    }
  }

  // 启动时先读本地状态（不等网络，保证首屏立刻知道是不是已登录）
  token = (function () {
    try {
      return localStorage.getItem(TOKEN_KEY) || null;
    } catch (e) {
      return null;
    }
  })();
  user = readJson(USER_KEY, null);

  function notify() {
    listeners.forEach(function (fn) {
      try {
        fn(user);
      } catch (e) {
        /* 单个监听器出错不影响其它监听器 */
      }
    });
  }

  function setSession(newToken, newUser) {
    token = newToken;
    user = newUser || null;
    try {
      localStorage.setItem(TOKEN_KEY, newToken);
    } catch (e) {
      /* 忽略 */
    }
    writeJson(USER_KEY, user);
    notify();
  }

  /** 只清账号信息；本地生词 / 笔记 / 偏好一概不动。 */
  function clearSession() {
    if (!token && !user) return;
    token = null;
    user = null;
    removeKey(TOKEN_KEY);
    removeKey(USER_KEY);
    notify();
  }

  function getToken() {
    return token;
  }

  function getUser() {
    return user;
  }

  function isLoggedIn() {
    return !!token;
  }

  function readLocalArray(key) {
    var value = readJson(key, []);
    return Array.isArray(value) ? value : [];
  }

  function readLocalObject(key) {
    var value = readJson(key, {});
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  }

  /**
   * 登录 / 注册成功后同步本地数据：
   *   本地生词（含 ts）→ 服务端合并 → 用返回的完整状态覆盖本地缓存。
   * 同步失败不阻塞登录，本地数据保持原样。
   */
  function syncLocalData() {
    if (!isLoggedIn() || !window.API) {
      return Promise.resolve();
    }

    var wordbook = readLocalArray(WORDBOOK_KEY);
    var notes = readLocalObject(NOTES_KEY);

    var payload = {
      wordbook: wordbook.map(function (item) {
        return {
          word: item.word,
          phonetic: item.phonetic || '',
          meaning: item.meaning || '',
          scene: item.scene || '',
          ts: typeof item.ts === 'number' ? item.ts : Date.now(),
        };
      }),
      notes: Object.keys(notes).map(function (key) {
        var pos = key.lastIndexOf(':');
        return {
          sceneId: key.slice(0, pos),
          index: parseInt(key.slice(pos + 1), 10),
          text: notes[key],
        };
      }),
    };

    return window.API.sync(payload)
      .then(function (data) {
        if (!data) return;

        var mergedWordbook = (data.wordbook || []).map(function (item) {
          return {
            word: item.word,
            phonetic: item.phonetic || '',
            meaning: item.meaning || '',
            scene: item.sceneId || '',
            ts: item.updatedAt ? Date.parse(item.updatedAt) : Date.now(),
          };
        });

        var mergedNotes = {};
        (data.notes || []).forEach(function (note) {
          mergedNotes[note.sceneId + ':' + note.lineIndex] = note.text;
        });

        writeJson(WORDBOOK_KEY, mergedWordbook);
        writeJson(NOTES_KEY, mergedNotes);
        // 通知 wordbook.js / notes.js 重新读取并刷新界面（角标、复习中心）
        window.dispatchEvent(new CustomEvent('rte:data-synced'));
      })
      .catch(function () {
        /* 同步失败：本地数据保持原样，不影响登录态 */
      });
  }

  function register(email, password, displayName) {
    if (!window.API) return Promise.reject(new Error('接口不可用'));
    return window.API.register(email, password, displayName).then(function (data) {
      if (!data || !data.token) throw new Error('注册响应异常');
      setSession(data.token, data.user);
      return syncLocalData().then(function () {
        return data.user;
      });
    });
  }

  function login(email, password) {
    if (!window.API) return Promise.reject(new Error('接口不可用'));
    return window.API.login(email, password).then(function (data) {
      if (!data || !data.token) throw new Error('登录响应异常');
      setSession(data.token, data.user);
      return syncLocalData().then(function () {
        return data.user;
      });
    });
  }

  function logout() {
    var hadToken = !!token;
    var request =
      hadToken && window.API
        ? window.API.logout().catch(function () {
            /* 登出接口失败也要清掉本地账号，避免卡在“假登录”状态 */
          })
        : Promise.resolve();

    return request.then(function () {
      clearSession();
    });
  }

  /** 供 api.js 在收到 401 时调用：清掉本地令牌，静默回到游客态。 */
  function handleUnauthorized() {
    clearSession();
  }

  /**
   * 启动时校验令牌：
   *   401 → 清除本地登录态，静默回游客；
   *   网络失败 → 保持「离线已登录」，等写操作失败时再回滚；
   *   校验成功 → 后台拉取一次服务端数据并合并到本地（跨设备同步的关键路径）。
   * 注意：拉取不阻塞首屏——restore() 在 me() 成功后立刻 resolve，
   * syncLocalData() 异步完成后通过 rte:data-synced 事件刷新界面。
   */
  function restore() {
    if (!token) return Promise.resolve(false);
    if (!window.API) return Promise.resolve(true);

    return window.API.me()
      .then(function (data) {
        if (data && data.user) {
          user = data.user;
          writeJson(USER_KEY, user);
          notify();
        }

        // 令牌有效：拉取 + 合并服务端数据（失败会在 syncLocalData 内静默处理）
        syncLocalData();
        return true;
      })
      .catch(function (error) {
        if (error && error.status === 401) {
          clearSession();
          return false;
        }
        return true;
      });
  }

  function onChange(fn) {
    if (typeof fn === 'function') listeners.push(fn);
  }

  window.Auth = {
    getToken: getToken,
    getUser: getUser,
    isLoggedIn: isLoggedIn,
    register: register,
    login: login,
    logout: logout,
    restore: restore,
    onChange: onChange,
    handleUnauthorized: handleUnauthorized,
  };
})();
