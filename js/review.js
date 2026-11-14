/**
 * review.js — 逐词复习模式（SM-2 调度）
 *
 * 流程：复习中心「生词本」页 → 开始复习 → 先回忆 → 显示答案 → 4 档评分 → 下一张 → 完成。
 * 所有数据来自后端：
 *   GET  /api/v1/review/queue?limit=100
 *   POST /api/v1/review/:word/answer { rating }
 *
 * 设计要点：
 *   - 未登录时完全不渲染入口（与旧的复习中心一致）；
 *   - 队列/提交失败都给出友好文案，绝不把 HTTP 状态码抛给用户；
 *   - 提交失败停在当前卡片，允许重试（不静默跳过）；
 *   - 答错的词在本轮末尾再出现一次（每个词每轮最多一次），但服务端 SM-2
 *     状态不变（答错仍是 1 天后到期）；
 *   - 用 session 标记作废迟到的异步结果，退出后不再改动界面。
 */
(function () {
  'use strict';

  var RATINGS = [
    { rating: 0, zh: '忘了', en: 'Forgot' },
    { rating: 2, zh: '模糊', en: 'Hard' },
    { rating: 4, zh: '记得', en: 'Good' },
    { rating: 5, zh: '很熟', en: 'Easy' },
  ];

  /** 当前进行中的复习会话；null 表示不在复习模式。 */
  var session = null;

  function pickText(zh, en) {
    if (window.I18N && typeof window.I18N.pick === 'function') {
      return window.I18N.pick({ zh: zh, en: en });
    }
    return zh;
  }

  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (key) {
        if (key === 'class') node.className = attrs[key];
        else if (key === 'html') node.innerHTML = attrs[key];
        else if (key.indexOf('on') === 0 && typeof attrs[key] === 'function') {
          node.addEventListener(key.slice(2).toLowerCase(), attrs[key]);
        } else if (attrs[key] != null) {
          node.setAttribute(key, attrs[key]);
        }
      });
    }
    (children || []).forEach(function (child) {
      if (child == null) return;
      node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
    });
    return node;
  }

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function isActive() {
    return session !== null;
  }

  /** 作废当前会话（不触发回到列表，由调用方决定界面）。 */
  function stopSession() {
    if (!session) return;
    session.cancelled = true;
    session = null;
  }

  /** 结束复习，回到复习中心的生词本列表。 */
  function finish(current) {
    if (!current || current.cancelled) return;
    current.cancelled = true;
    if (session === current) session = null;
    if (current.host) clear(current.host);
    if (typeof current.onRestore === 'function') current.onRestore();
  }

  function exitButton(current) {
    var button = el('button', { class: 'btn-ghost', id: 'reviewExit', type: 'button' }, [
      pickText('退出复习', 'Exit review'),
    ]);
    button.addEventListener('click', function () {
      finish(current);
    });
    return button;
  }

  /**
   * 在复习中心列表上方渲染「开始复习」入口。
   * 未登录 / 拿不到队列时什么都不渲染（保持原来的列表视图，不出现技术错误）。
   */
  function renderEntry(host, onRestore) {
    if (!window.Auth || !window.Auth.isLoggedIn()) return;
    if (!window.API || typeof window.API.getReviewQueue !== 'function') return;

    // 列表视图出现时，任何残留的复习会话都作废
    stopSession();

    window.API.getReviewQueue(100)
      .then(function (items) {
        var count = Array.isArray(items) ? items.length : 0;
        var label =
          count > 0
            ? pickText('开始复习 · ' + count, 'Start review · ' + count)
            : pickText('今天没有要复习的词', 'Nothing due today');

        var button = el('button', { class: 'ctrl-btn primary review-start', id: 'reviewStartBtn' }, [
          label,
        ]);

        if (count > 0) {
          button.addEventListener('click', function () {
            startReview(host, onRestore);
          });
        } else {
          button.disabled = true;
          button.classList.add('is-empty');
        }

        var wrap = el('div', { class: 'review-entry' }, [button]);
        host.appendChild(wrap);
      })
      .catch(function () {
        /* 后端不可用：不显示入口，静默保持列表 */
      });
  }

  /** 进入复习模式（在同一页面内切换视图）。 */
  function startReview(host, onRestore) {
    stopSession();

    var current = {
      host: host,
      onRestore: onRestore,
      items: [],
      index: 0,
      answered: false,
      busy: false,
      cancelled: false,
      // 本轮已重排过的词（小写）：每个词每轮最多重排一次，避免死循环
      requeued: Object.create(null),
    };
    session = current;

    clear(host);
    host.appendChild(
      el('div', { class: 'review-loading' }, [pickText('正在加载复习队列…', 'Loading review queue…')])
    );

    window.API.getReviewQueue(100)
      .then(function (items) {
        if (session !== current || current.cancelled) return;
        current.items = Array.isArray(items) ? items : [];
        if (current.items.length === 0) {
          renderDone(current, true);
          return;
        }
        renderCard(current);
      })
      .catch(function () {
        if (session !== current || current.cancelled) return;
        clear(host);
        host.appendChild(
          el('div', { class: 'review-error', id: 'reviewError' }, [
            el('p', {}, [
              pickText(
                '暂时无法加载复习内容，请检查网络后重试。',
                'Unable to load your review queue. Please check your connection and try again.'
              ),
            ]),
            el('div', { class: 'review-actions' }, [exitButton(current)]),
          ])
        );
      });
  }

  function renderProgress(current) {
    return el('div', { class: 'review-progress' }, [
      pickText(
        '第 ' + (current.index + 1) + ' / ' + current.items.length + ' 个',
        'Card ' + (current.index + 1) + ' / ' + current.items.length
      ),
    ]);
  }

  function renderCard(current) {
    var item = current.items[current.index];
    current.answered = false;
    current.busy = false;

    clear(current.host);
    current.host.appendChild(renderProgress(current));

    var card = el('div', { class: 'review-card', id: 'reviewCard' });

    card.appendChild(
      el('div', { class: 'review-head' }, [
        el('div', { class: 'review-word', id: 'reviewWord' }, [item.word]),
        item.phonetic ? el('span', { class: 'review-phon' }, [item.phonetic]) : null,
        el(
          'button',
          {
            class: 'btn-speak',
            type: 'button',
            title: '朗读',
            onclick: function (event) {
              event.stopPropagation();
              window.Speech.speak(item.word);
            },
          },
          ['🔊']
        ),
      ])
    );

    var showButton = el('button', { class: 'ctrl-btn primary review-show', id: 'reviewShowAnswer', type: 'button' }, [
      pickText('显示答案', 'Show answer'),
    ]);
    card.appendChild(showButton);

    var meaning = el('div', { class: 'review-meaning hidden', id: 'reviewMeaning' });
    card.appendChild(meaning);

    var ratings = el('div', { class: 'review-ratings hidden', id: 'reviewRatings' }, [
      el(
        'button',
        { class: 'review-rating', id: 'reviewRating0', 'data-rating': '0', type: 'button' },
        [pickText('忘了', 'Forgot')]
      ),
      el(
        'button',
        { class: 'review-rating', id: 'reviewRating2', 'data-rating': '2', type: 'button' },
        [pickText('模糊', 'Hard')]
      ),
      el(
        'button',
        { class: 'review-rating', id: 'reviewRating4', 'data-rating': '4', type: 'button' },
        [pickText('记得', 'Good')]
      ),
      el(
        'button',
        { class: 'review-rating', id: 'reviewRating5', 'data-rating': '5', type: 'button' },
        [pickText('很熟', 'Easy')]
      ),
    ]);
    card.appendChild(ratings);

    var error = el('div', { class: 'review-submit-error hidden', id: 'reviewSubmitError' });
    card.appendChild(error);

    card.appendChild(el('div', { class: 'review-foot' }, [exitButton(current)]));

    current.host.appendChild(card);

    showButton.addEventListener('click', function () {
      if (current.answered) return;
      current.answered = true;
      fillMeaning(item, meaning);
      meaning.classList.remove('hidden');
      ratings.classList.remove('hidden');
      showButton.classList.add('hidden');
    });

    ratings.querySelectorAll('.review-rating').forEach(function (button) {
      button.addEventListener('click', function () {
        if (current.busy || !current.answered) return;
        var rating = Number(button.getAttribute('data-rating'));
        submitAnswer(current, item, rating);
      });
    });
  }

  /** 释义优先用生词本里保存的中文，其次查本地词库（glossary/common）补搭配。 */
  function fillMeaning(item, meaningEl) {
    var local = null;
    try {
      local = window.Dict && window.Dict.lookupLocal ? window.Dict.lookupLocal(item.word, null) : null;
    } catch (e) {
      local = null;
    }

    var text = item.meaning || '';
    if (!text && local && local.meaning) {
      text = typeof local.meaning === 'string' ? local.meaning : window.I18N.pick(local.meaning) || '';
    }

    if (text) {
      meaningEl.appendChild(el('div', { class: 'review-meaning-zh' }, [text]));
    }

    var collocations = local && local.collocations;
    if (collocations && collocations.length) {
      meaningEl.appendChild(
        el(
          'div',
          { class: 'review-collos' },
          collocations.map(function (itemCollocation) {
            return el('div', { class: 'review-collo' }, [
              el('span', { class: 'review-collo-en' }, [
                itemCollocation.en || String(itemCollocation),
              ]),
              itemCollocation.zh
                ? el('span', { class: 'review-collo-zh' }, [itemCollocation.zh])
                : null,
            ]);
          })
        )
      );
    }

    if (!text && !(collocations && collocations.length)) {
      meaningEl.appendChild(
        el('div', { class: 'review-meaning-zh' }, [
          pickText('（这个单词暂时没有释义）', '(No meaning available)'),
        ])
      );
    }
  }

  function setRatingsDisabled(current, disabled) {
    var container = current.host.querySelector('#reviewRatings');
    if (!container) return;
    container.querySelectorAll('.review-rating').forEach(function (button) {
      button.disabled = disabled;
    });
  }

  function showSubmitError(current, message) {
    var error = current.host.querySelector('#reviewSubmitError');
    if (!error) return;
    error.textContent = message;
    error.classList.remove('hidden');
  }

  function submitAnswer(current, item, rating) {
    current.busy = true;
    setRatingsDisabled(current, true);

    window.API.answerReview(item.word, rating)
      .then(function () {
        if (session !== current || current.cancelled) return;
        current.busy = false;

        // 答错（rating < 3）→ 追加到本轮队列末尾再练一次；
        // 但同一个词每轮只重排一次，防止连续答错导致无限循环。
        // 只影响本轮 UI 顺序，不改变服务端 SM-2 状态（答错仍是明天到期）。
        var key = String(item.word || '').toLowerCase();
        if (rating < 3 && !current.requeued[key]) {
          current.requeued[key] = true;
          current.items.push(item);
        }

        current.index += 1;
        if (current.index >= current.items.length) {
          renderDone(current, false);
        } else {
          renderCard(current);
        }
      })
      .catch(function () {
        if (session !== current || current.cancelled) return;
        // 提交失败：停在当前卡片，允许重试（不能静默跳过，否则复习记录就丢了）
        current.busy = false;
        setRatingsDisabled(current, false);
        showSubmitError(
          current,
          pickText('提交失败，请重试。', 'Could not save your answer. Please try again.')
        );
      });
  }

  function renderDone(current, empty) {
    clear(current.host);

    var done = el('div', { class: 'review-done', id: 'reviewDone' });
    done.appendChild(el('div', { class: 'review-done-emoji' }, ['🎉']));
    done.appendChild(
      el('p', {}, [
        empty
          ? pickText('今天没有要复习的词。', 'Nothing due today.')
          : pickText('今天的复习完成了 🎉', 'Review complete for today 🎉'),
      ])
    );

    var back = el('button', { class: 'ctrl-btn primary', type: 'button' }, [
      pickText('返回生词本', 'Back to word book'),
    ]);
    back.addEventListener('click', function () {
      finish(current);
    });
    done.appendChild(back);
    done.appendChild(exitButton(current));

    current.host.appendChild(done);
  }

  window.Review = {
    renderEntry: renderEntry,
    startReview: startReview,
    isActive: isActive,
  };
})();
