/* AI 비서실 대시보드
 * - Google 로그인 게이트(세션 토큰은 sessionStorage, 401이면 로그아웃)
 * - 탭 1 비서실 지시: 대상 선택 → 1회 질문, 25초 폴링, 화면에 뜨면 즉시 ack
 * - 탭 2 에이전트 채팅방: 28초마다 피드 동기화, 3인 말풍선, 정리·되돌리기는 화면에서만
 */
(function () {
  'use strict';

  var CFG = window.AI_OFFICE_CONFIG || {};
  var KEYS = {
    session: 'ai_office_session',
    mode: 'ai_office_mode',
    turns: 'ai_office_turns',
    target: 'ai_office_target',
    hiddenBefore: 'ai_office_hidden_before'
  };
  var POLL_OFFICE_MS = 25000;
  var POLL_ROOM_MS = 28000;
  var POLL_BOARD_MS = 30000;
  var SPEAKERS = {
    pickle: ['피클 실장', '🥒'],
    muse: ['말랑이 매니저', '🌸'],
    claude: ['클로드 팀장', '🧠'],
    gemini: ['제미나이 선임', '💎'],
    chatgpt: ['몽실이 프로', '☁️'],
    hayangi: ['하양이', '🕊️']
  };
  var MEETING_HEADER = /^\[자동 회의\s*\d+\s*\/\s*\d+\]\s*(?:주제\s*:\s*)?/;
  var SPLIT_HEADER = /^\[역할분담·[^\]]*\]\s*/;
  var OWNER_LABEL = { muse: '메타 뮤즈', pickle: '피클 AI' };

  var state = {
    session: null,
    tab: 'office',
    mode: 'once',
    turns: 4,
    target: 'muse',
    feed: [],
    board: [],
    unseen: {},
    officeTimer: null,
    roomTimer: null,
    boardTimer: null,
    sending: false
  };

  // ------------------------------------------------------------ 유틸
  function $(selector, root) {
    return (root || document).querySelector(selector);
  }

  function relayBase() {
    return String(CFG.RELAY_URL || '').replace(/\/+$/, '');
  }

  function isPlaceholder(value) {
    return !value || /YOUR[_-]/i.test(value) || /example\.com/i.test(value);
  }

  function configured() {
    return !isPlaceholder(CFG.RELAY_URL) && !isPlaceholder(CFG.GOOGLE_CLIENT_ID);
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function timeLabel(iso) {
    if (!iso) return '';
    var date = new Date(iso);
    if (isNaN(date.getTime())) return '';
    var hh = String(date.getHours()).padStart(2, '0');
    var mm = String(date.getMinutes()).padStart(2, '0');
    return hh + ':' + mm;
  }

  function stripMeetingHeader(text) {
    var raw = String(text || '');
    var stripped = raw.replace(MEETING_HEADER, '').replace(SPLIT_HEADER, '').trim();
    return stripped || raw.trim();
  }

  function isSplitItem(item) {
    return !!(item && typeof item.message === 'string' && item.message.indexOf('[역할분담·') === 0);
  }

  function splitRole(item) {
    var match = /^\[역할분담·([^\]]*)\]/.exec((item && item.message) || '');
    return match ? match[1] : '';
  }

  // 역할분담 항목은 '질문\n\n역할 지시' 구조라, 화면에는 질문만 보여 준다.
  function splitQuestion(item) {
    var text = stripMeetingHeader(item.message);
    var cut = text.indexOf('\n\n');
    return cut > 0 ? text.slice(0, cut).trim() : text;
  }

  function displayMessage(item) {
    return isSplitItem(item) ? splitQuestion(item) : stripMeetingHeader(item.message);
  }

  function ownerOfSource(source) {
    return source === 'pickle' ? 'pickle' : 'muse';
  }

  function isMeetingItem(item) {
    return !!(item && item.meeting_id && item.max_turns && item.max_turns > 1);
  }

  function setStatus(selector, text, kind) {
    var node = $(selector);
    if (!node) return;
    node.textContent = text || '';
    node.className = 'status' + (kind ? ' ' + kind : '');
  }

  // ------------------------------------------------------------ 세션 / API
  function readSession() {
    try {
      var raw = sessionStorage.getItem(KEYS.session);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || !parsed.token) return null;
      if (parsed.expires_at && parsed.expires_at * 1000 < Date.now() + 5000) return null;
      return parsed;
    } catch (error) {
      return null;
    }
  }

  function saveSession(session) {
    state.session = session;
    try {
      sessionStorage.setItem(KEYS.session, JSON.stringify(session));
    } catch (error) {
      /* 저장 실패해도 이번 화면은 동작한다 */
    }
  }

  function clearSession() {
    state.session = null;
    try {
      sessionStorage.removeItem(KEYS.session);
    } catch (error) {
      /* noop */
    }
  }

  function handleUnauthorized() {
    clearSession();
    stopTimers();
    showLogin('로그인이 만료되었습니다. 다시 로그인해 주세요.');
  }

  function api(path, options) {
    options = options || {};
    var headers = {};
    if (options.auth !== false && state.session && state.session.token) {
      headers.Authorization = 'Bearer ' + state.session.token;
    }
    var init = { method: options.method || 'GET', headers: headers, cache: 'no-store' };
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(options.body);
    }

    return fetch(relayBase() + path, init).then(function (response) {
      return response
        .json()
        .catch(function () {
          return null;
        })
        .then(function (data) {
          if (response.status === 401) {
            handleUnauthorized();
            throw new Error('unauthorized');
          }
          if (!response.ok) {
            var detail = data && (data.detail || data.message);
            if (typeof detail !== 'string') detail = response.status === 429 ? '요청이 많습니다. 잠시 뒤 다시 시도하세요.' : '요청 실패';
            var error = new Error(detail);
            error.status = response.status;
            error.retryAfter = response.headers.get('Retry-After');
            throw error;
          }
          return data || {};
        });
    });
  }

  // ------------------------------------------------------------ 로그인 화면
  function showLogin(message) {
    $('#app-view').classList.add('hidden');
    $('#login-view').classList.remove('hidden');
    var slot = $('#login-message');
    slot.className = 'message';
    slot.textContent = message || '';
  }

  function showApp() {
    $('#login-view').classList.add('hidden');
    $('#app-view').classList.remove('hidden');
    $('#user-email').textContent = (state.session && state.session.email) || '';
    switchTab(state.tab);
    syncFeed();
  }

  function isInAppBrowser() {
    var ua = navigator.userAgent || '';
    if (/KAKAOTALK|Instagram|FBAN|FBAV|Line\/|NAVER\(inapp|DaumApps|everytimeApp/i.test(ua)) return true;
    // Android 앱 내 웹뷰( ; wv )
    return /Android/i.test(ua) && /;\s*wv\)/i.test(ua);
  }

  function renderLoginHint() {
    var hint = $('#login-hint');
    if (!hint) return;
    hint.replaceChildren();
    if (!isInAppBrowser()) {
      hint.classList.add('hidden');
      return;
    }
    hint.classList.remove('hidden');
    hint.appendChild(
      el('span', '', '지금 앱 안의 브라우저로 열려 있어 Google 로그인이 막힐 수 있습니다. ')
    );
    var link = document.createElement('a');
    link.href =
      'intent://tjeon881-jpg.github.io/ai-office-web/#Intent;scheme=https;package=com.android.chrome;end';
    link.textContent = 'Chrome에서 열기';
    hint.appendChild(link);
  }

  function onCredential(response) {
    if (!response || !response.credential) {
      showLogin('Google 로그인 응답이 비어 있습니다. 다시 시도해 주세요.');
      return;
    }
    var slot = $('#login-message');
    slot.className = 'message ok';
    slot.textContent = '로그인 확인 중…';
    api('/api/auth/google', { method: 'POST', auth: false, body: { id_token: response.credential } })
      .then(function (data) {
        saveSession({ token: data.session_token, email: data.email, expires_at: data.expires_at });
        showApp();
      })
      .catch(function (error) {
        var text = error && error.status === 403
            ? '허용되지 않은 계정입니다. tjeon881@gmail.com 계정을 골라 주세요.'
            : '로그인에 실패했습니다: ' + (error ? error.message : '알 수 없음');
        showLogin(text);
      });
  }

  function setupGoogle() {
    var tries = 0;
    var timer = setInterval(function () {
      tries += 1;
      if (window.google && window.google.accounts && window.google.accounts.id) {
        clearInterval(timer);
        window.google.accounts.id.initialize({
          client_id: CFG.GOOGLE_CLIENT_ID,
          callback: onCredential,
          auto_select: false,
          cancel_on_tap_outside: true,
          ux_mode: 'popup',
          itp_support: true
        });
        var slot = $('#google-button');
        var width = 300;
        try {
          width = Math.max(220, Math.min(300, Math.round(slot.clientWidth) || 300));
        } catch (error) {
          width = 300;
        }
        if (slot) {
          window.google.accounts.id.renderButton(slot, {
            type: 'standard',
            theme: 'outline',
            size: 'large',
            text: 'signin_with',
            shape: 'pill',
            logo_alignment: 'center',
            locale: 'ko',
            width: width
          });
        }
      } else if (tries > 40) {
        clearInterval(timer);
        showLogin('Google 로그인 스크립트를 불러오지 못했습니다. 네트워크를 확인하고 새로고침해 주세요.');
      }
    }, 250);
  }

  function logout() {
    if (window.google && window.google.accounts && window.google.accounts.id) {
      try {
        window.google.accounts.id.disableAutoSelect();
      } catch (error) {
        /* noop */
      }
    }
    clearSession();
    stopTimers();
    state.feed = [];
    showLogin('로그아웃했습니다.');
  }

  // ------------------------------------------------------------ 탭
  function switchTab(tab) {
    state.tab = tab;
    ['office', 'room', 'board'].forEach(function (name) {
      var on = name === tab;
      var panel = $('#panel-' + name);
      var button = $('#tab-btn-' + name);
      if (panel) panel.classList.toggle('hidden', !on);
      if (button) {
        button.classList.toggle('active', on);
        button.setAttribute('aria-selected', String(on));
      }
    });
    render();
    if (tab === 'office') {
      state.unseen = {};
      renderTabBadge();
      syncFeed().then(ackUnacked);
    } else if (tab === 'board') {
      syncBoard();
    } else {
      syncFeed();
    }
    restartTimers();
  }

  // ------------------------------------------------------------ 5AI 게시판
  function syncBoard() {
    if (!state.session) return Promise.resolve();
    return api('/api/board?limit=80')
      .then(function (data) {
        state.board = data.items || [];
        renderBoard();
      })
      .catch(function (error) {
        if (error && error.status !== 401) {
          var list = $('#board-list');
          if (list) list.replaceChildren(el('div', 'empty', '게시판을 불러오지 못했습니다: ' + error.message));
        }
      });
  }

  function boardTime(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    var h = d.getHours(), m = d.getMinutes();
    var ap = h < 12 ? '오전' : '오후';
    var hh = h % 12; if (hh === 0) hh = 12;
    return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + ap + ' ' + hh + ':' + String(m).padStart(2, '0');
  }

  function renderBoard() {
    var list = $('#board-list');
    if (!list) return;
    if (!state.board.length) {
      list.replaceChildren(el('div', 'empty', '아직 올라온 발언이 없습니다. 폰의 AI 전략 회의실에서 다섯 명이 답하면 여기로 옮겨집니다. 릴레이가 재배포로 비었으면 회의실을 열거나 5분 확인이 도는 다음 주기에 스스로 다시 채워집니다.'));
      return;
    }
    var nodes = [];
    state.board.slice().sort(function (a, b) {
      return String(b.at || '').localeCompare(String(a.at || ''));
    }).forEach(function (item) {
      var who = SPEAKERS[item.speaker] || [item.speaker || 'AI', '💬'];
      var card = el('div', 'board-item');
      var head = el('div', 'board-head');
      head.appendChild(el('span', 'board-who', who[1] + ' ' + who[0]));
      head.appendChild(el('span', 'board-time', boardTime(item.at)));
      card.appendChild(head);
      var text = el('p', 'board-text', String(item.text || ''));
      card.appendChild(text);
      nodes.push(card);
    });
    list.replaceChildren.apply(list, nodes);
  }

  function renderTabBadge() {
    var button = $('#tab-btn-office');
    var dot = button.querySelector('.dot');
    var count = Object.keys(state.unseen).length;
    if (!dot) {
      dot = el('span', 'dot');
      button.appendChild(dot);
    }
    if (count > 0) {
      dot.hidden = false;
      dot.textContent = String(count);
    } else {
      dot.hidden = true;
      dot.textContent = '';
    }
  }

  // ------------------------------------------------------------ 동기화
  function syncFeed() {
    if (!state.session) return Promise.resolve();
    return api('/api/agent-chat/feed?limit=100')
      .then(function (data) {
        var previous = {};
        state.feed.forEach(function (item) {
          previous[item.id] = item.status;
        });
        state.feed = data.items || [];
        state.feed.forEach(function (item) {
          if (
            item.reply &&
            previous[item.id] === 'pending' &&
            state.tab !== 'office' &&
            !item.meeting_id
          ) {
            state.unseen[item.id] = true;
          }
        });
        renderTabBadge();
        render();
      })
      .catch(function (error) {
        if (error && error.status !== 401) {
          setStatus(state.tab === 'office' ? '#office-status' : '#room-status', '동기화 실패: ' + error.message, 'error');
        }
      });
  }

  function ackUnacked() {
    if (!state.session || state.tab !== 'office' || document.hidden) return Promise.resolve();
    var shown = {};
    state.feed.forEach(function (item) {
      if (!item.meeting_id) shown[item.id] = true;
    });
    return api('/api/muse-chat/replies?limit=50')
      .then(function (data) {
        var ids = (data.items || [])
          .filter(function (item) {
            return shown[item.id];
          })
          .map(function (item) {
            return item.id;
          });
        if (!ids.length) return null;
        return api('/api/muse-chat/ack', { method: 'POST', body: { ids: ids } });
      })
      .catch(function () {
        /* 다음 주기에 다시 확인한다 */
      });
  }

  function stopTimers() {
    if (state.officeTimer) clearInterval(state.officeTimer);
    if (state.roomTimer) clearInterval(state.roomTimer);
    if (state.boardTimer) clearInterval(state.boardTimer);
    state.officeTimer = null;
    state.roomTimer = null;
    state.boardTimer = null;
  }

  function restartTimers() {
    stopTimers();
    state.officeTimer = setInterval(function () {
      if (document.hidden || state.tab !== 'office') return;
      syncFeed().then(ackUnacked);
    }, POLL_OFFICE_MS);
    state.roomTimer = setInterval(function () {
      if (document.hidden || state.tab !== 'room') return;
      syncFeed();
    }, POLL_ROOM_MS);
    state.boardTimer = setInterval(function () {
      if (document.hidden || state.tab !== 'board') return;
      syncBoard();
    }, POLL_BOARD_MS);
  }

  // ------------------------------------------------------------ 렌더
  function render() {
    renderOfficeList();
    renderChat();
    renderBoard();
  }

  function renderOfficeList() {
    var list = $('#office-list');
    if (!list) return;
    var items = state.feed
      .filter(function (item) {
        return !item.meeting_id;
      })
      .slice()
      .reverse();

    if (!items.length) {
      list.replaceChildren(el('div', 'empty', '아직 보낸 지시가 없습니다. 위에서 대상을 고르고 한 줄 적어 보세요.'));
      return;
    }

    list.replaceChildren.apply(
      list,
      items.map(function (item) {
        var card = el('div', 'item-card');
        var head = el('div', 'row');
        head.style.marginTop = '0';
        var chipText = item.status === 'done' ? '답변 도착' : item.source === 'pickle' ? '피클 확인 대기(최대 5분)' : '대기 중';
        var chip = el('span', 'chip ' + (item.status === 'done' ? 'done' : 'pending'), chipText);
        head.appendChild(chip);
        head.appendChild(el('span', 'tiny', timeLabel(item.created_at)));
        card.appendChild(head);
        card.appendChild(el('div', 'item-q', displayMessage(item)));
        if (item.reply) card.appendChild(el('div', 'item-a', item.reply));
        var meta = el('div', 'item-meta');
        meta.appendChild(el('span', '', OWNER_LABEL[ownerOfSource(item.source)] + ' 담당'));
        meta.appendChild(el('span', '', item.acked ? '확인함' : ''));
        card.appendChild(meta);
        return card;
      })
    );
  }

  function myBubble(item) {
    var wrap = el('div', 'msg right');
    var bubble = el('div', 'bubble me', displayMessage(item));
    wrap.appendChild(bubble);
    var meta = el('div', 'msg-meta', '나 · ' + timeLabel(item.created_at));
    if (isMeetingItem(item)) {
      meta.textContent = '나 · 자동 회의 ' + item.max_turns + '턴 시작 · ' + timeLabel(item.created_at);
    } else if (isSplitItem(item)) {
      meta.textContent = '나 · 역할분담 시작 · ' + timeLabel(item.created_at);
    }
    wrap.appendChild(meta);
    return wrap;
  }

  function replyBubble(item) {
    var owner = ownerOfSource(item.source);
    var wrap = el('div', 'msg left');
    var label = OWNER_LABEL[owner];
    if (isSplitItem(item)) {
      var role = splitRole(item);
      if (role) label += ' · ' + role;
    }
    wrap.appendChild(el('div', 'sender ' + owner, label));
    wrap.appendChild(el('div', 'bubble ' + owner, item.reply));
    wrap.appendChild(el('div', 'msg-meta', timeLabel(item.replied_at || item.created_at)));
    return wrap;
  }

  function pendingBubble(item) {
    var owner = ownerOfSource(item.source);
    var wrap = el('div', 'typing');
    wrap.appendChild(document.createTextNode(OWNER_LABEL[owner] + ' 답변 대기 중 '));
    wrap.appendChild(el('i'));
    wrap.appendChild(el('i'));
    wrap.appendChild(el('i'));
    return wrap;
  }

  function meetingBadge(item) {
    var owner = ownerOfSource(item.source);
    var label =
      '🤝 회의 ' +
      item.turn_index +
      '/' +
      item.max_turns +
      ' · ' +
      OWNER_LABEL[owner] +
      (item.status === 'pending' ? '에게 전달 중' : ' 답변 도착');
    var node = el('div', 'meeting-badge ' + (item.status === 'pending' ? 'pending' : 'done'), label);
    return node;
  }

  function renderChat() {
    var chat = $('#chat');
    if (!chat) return;
    var hiddenBefore = null;
    try {
      hiddenBefore = localStorage.getItem(KEYS.hiddenBefore);
    } catch (error) {
      hiddenBefore = null;
    }
    var items = state.feed.filter(function (item) {
      if (!hiddenBefore) return true;
      return (item.created_at || '') > hiddenBefore;
    });

    var nearBottom = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 80;
    var nodes = [];
    var lastSplitKey = null;

    items.forEach(function (item) {
      if (isMeetingItem(item) && item.turn_index >= 2) {
        nodes.push(meetingBadge(item));
      } else if (isSplitItem(item)) {
        // 역할분담은 두 항목이 같은 질문이라, 내 말풍선은 한 번만 그린다.
        var key = splitQuestion(item);
        if (key !== lastSplitKey) nodes.push(myBubble(item));
        lastSplitKey = key;
      } else {
        lastSplitKey = null;
        nodes.push(myBubble(item));
      }
      if (item.reply) {
        nodes.push(replyBubble(item));
      } else if (item.status === 'pending' && !(isMeetingItem(item) && item.turn_index >= 2)) {
        nodes.push(pendingBubble(item));
      }
    });

    if (!nodes.length) {
      chat.replaceChildren(el('div', 'empty', '채팅방이 비어 있습니다. 아래에 말을 걸거나 🤝 자동 회의를 켜 보세요. 릴레이가 재배포로 비었으면 회의실을 열거나 5분 확인이 도는 다음 주기에 스스로 다시 채워집니다.'));
      return;
    }

    chat.replaceChildren.apply(chat, nodes);
    if (nearBottom) chat.scrollTop = chat.scrollHeight;
  }

  // ------------------------------------------------------------ 보내기
  function sendOffice() {
    if (!state.session || state.sending) return;
    var input = $('#office-input');
    var text = (input.value || '').trim();
    if (!text) {
      input.focus();
      return;
    }
    var toPickle = state.target === 'pickle';
    var prefix = toPickle ? '@피클 ' : '@뮤즈 ';
    var button = $('#office-send');
    state.sending = true;
    button.disabled = true;
    setStatus('#office-status', '보내는 중…');
    api('/api/muse-chat/send', {
      method: 'POST',
      body: {
        message: prefix + text,
        // 담당 라우팅: 피클을 고르면 source='pickle'이라 피클 몫(5분 확인)으로 들어간다.
        source: toPickle ? 'pickle' : 'web',
        meeting_turns: 1
      }
    })
      .then(function () {
        input.value = '';
        setStatus(
          '#office-status',
          toPickle
            ? '보냈습니다. 피클은 5분마다 확인하므로 답변까지 최대 5분 걸립니다.'
            : '보냈습니다. 답변이 오면 여기에 뜹니다.',
          'flash'
        );
        return syncFeed();
      })
      .catch(function (error) {
        if (error && error.status !== 401) setStatus('#office-status', '실패: ' + error.message, 'error');
      })
      .then(function () {
        state.sending = false;
        button.disabled = false;
      });
  }

  function sendRoom() {
    if (!state.session || state.sending) return;
    var input = $('#room-input');
    var text = (input.value || '').trim();
    if (!text) {
      input.focus();
      return;
    }
    var meeting = state.mode === 'meeting';
    var split = state.mode === 'split';
    var body = {
      message: text,
      source: 'web',
      meeting_turns: meeting ? state.turns : 1
    };
    if (split) body.split_roles = true;
    state.sending = true;
    setStatus(
      '#room-status',
      meeting ? state.turns + '턴 회의를 시작합니다…' : split ? '둘에게 동시에 보내는 중…' : '보내는 중…'
    );
    api('/api/muse-chat/send', { method: 'POST', body: body })
      .then(function () {
        input.value = '';
        input.style.height = 'auto';
        setStatus(
          '#room-status',
          meeting
            ? '🤝 ' + state.turns + '턴 회의 시작'
            : split
              ? '⚡ 역할분담 시작 — 뮤즈(기획) 1분 내, 피클(실행) 최대 5분'
              : '보냈습니다.',
          'flash'
        );
        return syncFeed();
      })
      .catch(function (error) {
        if (error && error.status !== 401) setStatus('#room-status', '실패: ' + error.message, 'error');
      })
      .then(function () {
        state.sending = false;
      });
  }

  // ------------------------------------------------------------ 모드 / 턴 / 정리
  function applyMode(mode, turns) {
    state.mode = mode === 'meeting' ? 'meeting' : mode === 'split' ? 'split' : 'once';
    state.turns = [4, 6, 8].indexOf(Number(turns)) >= 0 ? Number(turns) : 4;
    try {
      sessionStorage.setItem(KEYS.mode, state.mode);
      sessionStorage.setItem(KEYS.turns, String(state.turns));
    } catch (error) {
      /* noop */
    }
    $('#mode-once').classList.toggle('active', state.mode === 'once');
    $('#mode-meeting').classList.toggle('active', state.mode === 'meeting');
    $('#mode-split').classList.toggle('active', state.mode === 'split');
    $('#turn-pills').classList.toggle('hidden', state.mode !== 'meeting');
    Array.prototype.forEach.call(document.querySelectorAll('#turn-pills .pill'), function (pill) {
      pill.classList.toggle('active', Number(pill.getAttribute('data-turns')) === state.turns);
    });
  }

  function applyTarget(target) {
    state.target = target === 'pickle' ? 'pickle' : 'muse';
    try {
      sessionStorage.setItem(KEYS.target, state.target);
    } catch (error) {
      /* noop */
    }
    Array.prototype.forEach.call(document.querySelectorAll('#target-picker .target'), function (button) {
      button.classList.toggle('active', button.getAttribute('data-target') === state.target);
    });
  }

  function restorePreferences() {
    var mode = 'once';
    var turns = 4;
    var target = 'muse';
    try {
      mode = sessionStorage.getItem(KEYS.mode) || 'once';
      turns = Number(sessionStorage.getItem(KEYS.turns) || 4);
      target = sessionStorage.getItem(KEYS.target) || 'muse';
    } catch (error) {
      /* noop */
    }
    applyMode(mode, turns);
    applyTarget(target);
  }

  function clearRoom() {
    var newest = state.feed.reduce(function (latest, item) {
      return (item.created_at || '') > latest ? item.created_at || '' : latest;
    }, '');
    try {
      if (newest) localStorage.setItem(KEYS.hiddenBefore, newest);
      else localStorage.removeItem(KEYS.hiddenBefore);
    } catch (error) {
      /* noop */
    }
    setStatus('#room-status', '화면에서만 정리했습니다(서버 기록은 그대로).');
    renderChat();
  }

  function undoClearRoom() {
    try {
      localStorage.removeItem(KEYS.hiddenBefore);
    } catch (error) {
      /* noop */
    }
    setStatus('#room-status', '정리하기 전으로 되돌렸습니다.');
    renderChat();
  }

  // ------------------------------------------------------------ 시작
  function bindEvents() {
    $('#logout').addEventListener('click', logout);

    $('#tab-btn-office').addEventListener('click', function () {
      switchTab('office');
    });
    $('#tab-btn-room').addEventListener('click', function () {
      switchTab('room');
    });
    $('#tab-btn-board').addEventListener('click', function () {
      switchTab('board');
    });

    $('#office-send').addEventListener('click', sendOffice);
    $('#office-input').addEventListener('keydown', function (event) {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        sendOffice();
      }
    });

    $('#room-form').addEventListener('submit', function (event) {
      event.preventDefault();
      sendRoom();
    });
    $('#room-input').addEventListener('keydown', function (event) {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        sendRoom();
      }
    });
    $('#room-input').addEventListener('input', function (event) {
      var target = event.target;
      target.style.height = 'auto';
      target.style.height = Math.min(target.scrollHeight, 120) + 'px';
    });

    Array.prototype.forEach.call(document.querySelectorAll('#target-picker .target'), function (button) {
      button.addEventListener('click', function () {
        applyTarget(button.getAttribute('data-target'));
      });
    });

    $('#mode-once').addEventListener('click', function () {
      applyMode('once', state.turns);
    });
    $('#mode-meeting').addEventListener('click', function () {
      applyMode('meeting', state.turns);
    });
    $('#mode-split').addEventListener('click', function () {
      applyMode('split', state.turns);
    });
    Array.prototype.forEach.call(document.querySelectorAll('#turn-pills .pill'), function (pill) {
      pill.addEventListener('click', function () {
        applyMode('meeting', Number(pill.getAttribute('data-turns')));
      });
    });

    $('#room-clear').addEventListener('click', clearRoom);
    $('#room-undo').addEventListener('click', undoClearRoom);

    document.addEventListener('visibilitychange', function () {
      if (document.hidden || !state.session) return;
      syncFeed();
      if (state.tab === 'board') syncBoard();
      if (state.tab === 'office') ackUnacked();
    });
  }

  function boot() {
    bindEvents();
    restorePreferences();

    if (!configured()) {
      var banner = $('#setup-banner');
      banner.classList.remove('hidden');
      banner.textContent =
        '설정이 필요합니다: config.js 의 GOOGLE_CLIENT_ID 와 RELAY_URL 을 실제 값으로 채운 뒤 새로고침하세요.';
      showLogin('아직 설정 값이 비어 있습니다(config.js).');
      return;
    }

    var session = readSession();
    if (session) {
      state.session = session;
      showApp();
    } else {
      showLogin('');
    }
    setupGoogle();
    renderLoginHint();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
