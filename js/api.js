/**
 * api.js — 后端内容接口的最小客户端（零依赖、无构建、直接 <script> 加载）
 *
 * 设计目标：
 *   1. 任何异常都通过 Promise reject 返回，绝不往外抛同步异常，调用方永远可以 .catch()；
 *   2. 单请求 1500ms 超时，避免后端不可达时把首屏拖死；
 *   3. file:// 协议下直接 reject，不白等超时（本项目只通过 http://localhost:3000 访问，没有离线模式）；
 *   4. 只负责「取数据 + 拆信封」，不做任何降级判断（那是 app.js 的事）。
 *
 * 数据来源可配置：在 api.js 之前设置 window.RTE_API_BASE 就能指向别的地址，
 * 例如 window.RTE_API_BASE = 'https://api.example.com'。留空表示同源相对路径。
 */
(function () {
  'use strict';

  var BASE = window.RTE_API_BASE || '';
  var TIMEOUT_MS = 1500;

  /** file:// 下没有 HTTP 后端，连请求都不用发。 */
  function isProbablyFileProtocol() {
    return location.protocol === 'file:';
  }

  function buildUrl(path) {
    return BASE + path;
  }

  /**
   * 统一的请求入口。
   * 成功：resolve 接口信封里的 data。
   * 失败：reject（HTTP 非 2xx / 非 JSON / ok:false / 网络错误 / 超时 / file://）。
   */
  function request(path, options) {
    return new Promise(function (resolve, reject) {
      // 用标志保证只会 settle 一次，避免「超时后响应才到」时又 resolve 一遍。
      var settled = false;
      function fail(error) {
        if (settled) return;
        settled = true;
        reject(error);
      }
      function succeed(data) {
        if (settled) return;
        settled = true;
        resolve(data);
      }

      try {
        if (isProbablyFileProtocol()) {
          fail(new Error('file:// 下没有后端接口'));
          return;
        }
        if (typeof window.fetch !== 'function') {
          fail(new Error('当前环境不支持 fetch'));
          return;
        }

        var controller = null;
        if (typeof window.AbortController === 'function') {
          controller = new window.AbortController();
        }

        var timer = setTimeout(function () {
          if (controller) {
            try { controller.abort(); } catch (e) { /* 忽略 abort 自身的异常 */ }
          }
          fail(new Error('请求超时：' + path));
        }, TIMEOUT_MS);

        var init = { headers: { Accept: 'application/json' }, method: (options && options.method) || 'GET' };
        if (options && options.body) {
          init.body = options.body;
          init.headers['Content-Type'] = 'application/json';
        }
        if (controller) init.signal = controller.signal;

        window.fetch(buildUrl(path), init).then(function (res) {
          clearTimeout(timer);

          if (!res.ok) {
            fail(new Error('HTTP ' + res.status + '：' + path));
            return;
          }

          res.json().then(function (body) {
            if (!body || body.ok !== true) {
              fail(new Error('接口返回失败：' + path));
              return;
            }
            succeed(body.data);
          }, function () {
            fail(new Error('响应不是合法 JSON：' + path));
          });
        }).catch(function () {
          clearTimeout(timer);
          fail(new Error('网络错误：' + path));
        });
      } catch (e) {
        fail(e);
      }
    });
  }

  /** 把 id 数组拼成接口要求的逗号分隔参数（逐个 encodeURIComponent）。 */
  function encodeIds(ids) {
    var out = [];
    (ids || []).forEach(function (id) {
      if (typeof id === 'string' && id !== '') out.push(encodeURIComponent(id));
    });
    return out.join(',');
  }

  window.API = {
    isProbablyFileProtocol: isProbablyFileProtocol,

    /** GET /api/v1/categories */
    getCategories: function () {
      return request('/api/v1/categories');
    },

    /** GET /api/v1/patterns */
    getPatterns: function () {
      return request('/api/v1/patterns');
    },

    /** GET /api/v1/lexicon —— 全部词库（glossary + common），前端启动时加载一次 */
    getLexicon: function () {
      return request('/api/v1/lexicon');
    },

    /**
     * GET /api/v1/tts/voices —— 本地 Kokoro 声音清单。
     * 失败会 reject（与其它接口一致）；调用方（app.js）自行兜底为不可用，不阻塞内容加载。
     */
    getTtsVoices: function () {
      return request('/api/v1/tts/voices');
    },

    /** GET /api/v1/scenes/:id */
    getScene: function (id) {
      return request('/api/v1/scenes/' + encodeURIComponent(String(id)));
    },

    /** GET /api/v1/scenes/bundle?ids=a,b,c —— 空数组直接返回 []，不发无意义的请求 */
    getScenesBundle: function (ids) {
      var query = encodeIds(ids);
      if (!query) return Promise.resolve([]);
      return request('/api/v1/scenes/bundle?ids=' + query);
    },

    /** GET /api/v1/scenes?category=<key>&q=<关键词> */
    getSceneSummaries: function (query) {
      var params = [];
      if (query && query.category) params.push('category=' + encodeURIComponent(query.category));
      if (query && query.q) params.push('q=' + encodeURIComponent(query.q));
      return request('/api/v1/scenes' + (params.length ? '?' + params.join('&') : ''));
    },

    /** GET /api/v1/glossary/:word */
    getGlossary: function (word) {
      return request('/api/v1/glossary/' + encodeURIComponent(String(word)));
    },

    /** GET /api/v1/dictionary/:word —— 服务端词典（含词形还原） */
    getDictionaryEntry: function (word) {
      return request('/api/v1/dictionary/' + encodeURIComponent(String(word)));
    },

    /** GET /api/v1/dictionary/random?count=N —— 随机取词（精学单词） */
    getRandomWords: function (count) {
      return request('/api/v1/dictionary/random?count=' + encodeURIComponent(String(count)));
    }
  };
})();

/* ============================================================
 * Stage 4b 追加：认证与用户数据接口
 *
 * 只新增方法，不改动上面的内容接口实现。
 * 与内容接口的区别：
 *   1) 需要携带 Authorization: Bearer <token>（登录/注册除外）；
 *   2) 认证/同步请求超时放宽到 5s；
 *   3) 带了 token 的请求收到 401 时，清掉本地登录态（回到游客）并 reject。
 * ============================================================ */
(function () {
  'use strict';

  var BASE = window.RTE_API_BASE || '';
  var TIMEOUT_MS = 5000;

  function makeError(message, status, body) {
    var error = new Error(message || '请求失败');
    error.status = status || 0;
    error.body = body || null;
    if (body && body.error && body.error.code) error.code = body.error.code;
    return error;
  }

  function currentToken() {
    return window.Auth && typeof window.Auth.getToken === 'function' ? window.Auth.getToken() : null;
  }

  function notifyUnauthorized() {
    if (window.Auth && typeof window.Auth.handleUnauthorized === 'function') {
      window.Auth.handleUnauthorized();
    }
  }

  /**
   * 带鉴权的请求入口。
   * options: { method, body, auth:false }；auth:false 用于登录/注册（不附带旧 token）。
   * 成功 resolve 信封里的 data（204 时 resolve null）；失败 reject（Error 带 status / code / body）。
   */
  function authRequest(path, options) {
    options = options || {};

    return new Promise(function (resolve, reject) {
      try {
        if (location.protocol === 'file:') {
          reject(makeError('当前是通过 file:// 打开的页面，请改用 http://localhost:3000 访问', 0, null));
          return;
        }
        if (typeof window.fetch !== 'function') {
          reject(makeError('当前环境不支持 fetch', 0, null));
          return;
        }

        var token = options.auth === false ? null : currentToken();
        var headers = { Accept: 'application/json' };
        if (options.body !== undefined) {
          headers['Content-Type'] = 'application/json';
        }
        if (token) {
          headers.Authorization = 'Bearer ' + token;
        }

        var controller = null;
        if (typeof window.AbortController === 'function') {
          controller = new window.AbortController();
        }

        var settled = false;
        var timer = setTimeout(function () {
          if (settled) return;
          settled = true;
          if (controller) {
            try {
              controller.abort();
            } catch (e) {
              /* 忽略 abort 自身异常 */
            }
          }
          reject(makeError('请求超时，请检查网络后重试', 0, null));
        }, TIMEOUT_MS);

        var init = { method: options.method || 'GET', headers: headers };
        if (options.body !== undefined) {
          init.body = JSON.stringify(options.body);
        }
        if (controller) {
          init.signal = controller.signal;
        }

        window.fetch(BASE + path, init).then(
          function (res) {
            if (settled) return;
            settled = true;
            clearTimeout(timer);

            if (res.status === 204) {
              resolve(null);
              return;
            }

            res.text().then(
              function (text) {
                var body = null;
                if (text) {
                  try {
                    body = JSON.parse(text);
                  } catch (e) {
                    body = null;
                  }
                }

                if (!res.ok) {
                  // 只有「带着 token 却被拒」才清登录态；登录接口的 401 不能把用户踢下线
                  if (res.status === 401 && token) {
                    notifyUnauthorized();
                  }
                  var message =
                    body && body.error && body.error.message
                      ? body.error.message
                      : 'HTTP ' + res.status;
                  reject(makeError(message, res.status, body));
                  return;
                }

                if (body && body.ok === true) {
                  resolve(body.data);
                  return;
                }
                reject(makeError('接口返回格式不正确', res.status, body));
              },
              function () {
                reject(makeError('读取响应失败', res.status, null));
              }
            );
          },
          function () {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            reject(makeError('网络错误，请检查网络后重试', 0, null));
          }
        );
      } catch (e) {
        reject(makeError('请求出错', 0, null));
      }
    });
  }

  var API = window.API || {};

  API.register = function (email, password, displayName) {
    var body = { email: email, password: password };
    if (displayName) body.displayName = displayName;
    return authRequest('/api/v1/auth/register', { method: 'POST', auth: false, body: body });
  };

  API.login = function (email, password) {
    return authRequest('/api/v1/auth/login', {
      method: 'POST',
      auth: false,
      body: { email: email, password: password },
    });
  };

  API.logout = function () {
    return authRequest('/api/v1/auth/logout', { method: 'POST' });
  };

  API.me = function () {
    return authRequest('/api/v1/auth/me');
  };

  API.getWordbook = function () {
    return authRequest('/api/v1/wordbook');
  };

  API.addWord = function (entry) {
    entry = entry || {};
    return authRequest('/api/v1/wordbook', {
      method: 'POST',
      body: {
        word: entry.word,
        phonetic: entry.phonetic,
        meaning: entry.meaning,
        sceneId: entry.sceneId,
        source: entry.source,
      },
    });
  };

  API.removeWord = function (word) {
    return authRequest('/api/v1/wordbook/' + encodeURIComponent(String(word)), { method: 'DELETE' });
  };

  API.getNotes = function () {
    return authRequest('/api/v1/notes');
  };

  API.putNote = function (sceneId, lineIndex, text) {
    return authRequest(
      '/api/v1/notes/' + encodeURIComponent(String(sceneId)) + '/' + encodeURIComponent(String(lineIndex)),
      { method: 'PUT', body: { text: text } }
    );
  };

  API.removeNote = function (sceneId, lineIndex) {
    return authRequest(
      '/api/v1/notes/' + encodeURIComponent(String(sceneId)) + '/' + encodeURIComponent(String(lineIndex)),
      { method: 'DELETE' }
    );
  };

  API.getPrefs = function () {
    return authRequest('/api/v1/prefs');
  };

  API.putPrefs = function (patch) {
    return authRequest('/api/v1/prefs', { method: 'PUT', body: patch || {} });
  };

  API.sync = function (payload) {
    return authRequest('/api/v1/sync', { method: 'POST', body: payload || {} });
  };

  // ---------- Stage 5b 追加：复习调度 ----------

  /** GET /api/v1/review/queue?limit=N —— 到期复习队列 */
  API.getReviewQueue = function (limit) {
    return authRequest('/api/v1/review/queue?limit=' + encodeURIComponent(String(limit || 100)));
  };

  /** POST /api/v1/review/:word/answer —— 提交一次评分（0~5） */
  API.answerReview = function (word, rating) {
    return authRequest('/api/v1/review/' + encodeURIComponent(String(word)) + '/answer', {
      method: 'POST',
      body: { rating: rating },
    });
  };

  /** GET /api/v1/review/stats —— 复习统计 */
  API.getReviewStats = function () {
    return authRequest('/api/v1/review/stats');
  };

  window.API = API;
})();
