/**
 * api.js — 后端内容接口的最小客户端（零依赖、无构建、直接 <script> 加载）
 *
 * 设计目标：
 *   1. 任何异常都通过 Promise reject 返回，绝不往外抛同步异常，调用方永远可以 .catch()；
 *   2. 单请求 1500ms 超时，避免后端不可达时把首屏拖死；
 *   3. file:// 协议下（双击 index.html 打开）直接 reject，不白等超时；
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
