/* ============================================================
   我的报名（my-events.html）脚本
   数据源：api/tournament.php
     · GET  my_regs?status=&page=&pageSize=   当前登录用户已报名赛事（默认按报名时间倒序）
     · POST unapply&e={slug}                  取消报名（仅赛程未开始时可用）
   未登录（HTTP 401）时跳转个人中心登录页。
   ============================================================ */
(function () {
    'use strict';

    var API = 'api/tournament.php';
    var LOGIN_URL = 'profile.html?need=login';
    var PAGE_SIZE = 8;

    var STATUS_TABS = [
        { key: 'all',      txt: '全部' },
        { key: 'pending',  txt: '待审核' },
        { key: 'approved', txt: '已通过' },
        { key: 'rejected', txt: '已驳回' }
    ];

    var st = {
        status: 'all',
        page: 1,
        list: [],
        total: 0,
        counts: { all: 0, pending: 0, approved: 0, rejected: 0 },
        hasMore: false,
        login: null,
        busy: false
    };

    /* ---------- 工具 ---------- */
    function esc(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }
    function $(id) { return document.getElementById(id); }

    function toast(msg, isErr) {
        var t = $('toast');
        if (!t) return;
        t.textContent = msg;
        t.hidden = false;
        t.className = 'tg-toast' + (isErr ? ' err' : '');
        clearTimeout(toast._t);
        toast._t = setTimeout(function () { t.hidden = true; }, 4200);
    }

    function api(action, opts) {
        opts = opts || {};
        var url = API + '?action=' + encodeURIComponent(action);
        if (opts.query) {
            Object.keys(opts.query).forEach(function (k) {
                url += '&' + encodeURIComponent(k) + '=' + encodeURIComponent(opts.query[k]);
            });
        }
        var init = { method: opts.method || 'GET', credentials: 'same-origin', headers: {} };
        if (opts.body !== undefined) {
            init.method = 'POST';
            init.headers['Content-Type'] = 'application/json; charset=utf-8';
            init.body = JSON.stringify(opts.body);
        }
        return fetch(url, init).then(function (r) {
            return r.json().then(function (j) {
                if (!j.ok) {
                    var e = new Error(j.message || '请求失败');
                    e.status = r.status;
                    throw e;
                }
                return j;
            }, function () {
                var e = new Error('服务器返回异常（HTTP ' + r.status + '），请稍后重试');
                e.status = r.status;
                throw e;
            });
        });
    }

    function goLogin() {
        // 未登录：跳转个人中心登录（登录后可返回本页）
        location.replace(LOGIN_URL + '&back=' + encodeURIComponent('my-events.html'));
    }

    /* ---------- 视图片段 ---------- */
    function statusBadge(r) {
        if (r.slot === 'out') return '<span class="badge off">已作废（弃赛）</span>';
        if (r.status === 'approved') {
            return '<span class="badge on">' + (r.slot === 'sub' ? '已通过 · 替补席' : '报名已通过 ✓') + '</span>';
        }
        if (r.status === 'pending') return '<span class="badge warn">待主办方审核</span>';
        return '<span class="badge off">报名被驳回</span>';
    }

    function statusText(r) {
        if (r.slot === 'out') return '已作废（弃赛）';
        if (r.status === 'approved') return r.slot === 'sub' ? '已通过（替补席）' : '报名已通过';
        if (r.status === 'pending') return '待主办方审核';
        return '报名被驳回';
    }

    /** 比赛时间：开赛时间 > 赛程安排 > 报名截止 */
    function timeText(r) {
        if (r.kickoff) return r.kickoff;
        if (r.schedule) return r.schedule;
        if (r.regDeadline) return '报名截止 ' + r.regDeadline;
        return '待定';
    }

    function placeText(r) {
        return r.place ? r.place : '线上赛';
    }

    function stageText(r) {
        if (r.stage === 'signup') return r.regOpen ? '报名中' : '报名未开放';
        if (r.stage === 'active') return '进行中';
        return '已结束';
    }

    function noteHtml(r) {
        var lines = [];
        var cls = '';
        if (r.slot === 'out') {
            cls = 'bad';
            lines.push('该报名已被主办方作废（弃赛）' + (r.outReason ? '：' + esc(r.outReason) : '') +
                '，如需继续参赛请联系主办方。');
        }
        if (r.status === 'rejected') {
            cls = 'bad';
            lines.push('驳回原因：' + (r.reason ? esc(r.reason) : '未填写') +
                (r.regOpen ? '，可在赛事页重新提交报名。' : '。'));
        }
        if (r.slot === 'sub' && r.status !== 'rejected') {
            cls = 'warn';
            lines.push('当前为替补席：正选有人缺席时，由主办方安排顶替上场。');
        }
        if (r.team) lines.push('所属战队：' + esc(r.team));
        if (!lines.length && r.status === 'approved' && r.approvedAt) {
            lines.push('通过时间：' + esc(r.approvedAt));
        }
        if (!lines.length) return '';
        return '<p class="me-note ' + cls + '">' + lines.join('<br>') + '</p>';
    }

    function cardHtml(r) {
        var href = 'tournament.html?e=' + encodeURIComponent(r.slug);
        var cancelBtn = r.canUnapply
            ? '<button type="button" class="admin-btn ghost" data-cancel="' + esc(r.slug) + '" data-name="' + esc(r.name) + '">取消报名</button>'
            : '';
        var reReg = (r.status === 'rejected' && r.regOpen)
            ? '<a class="admin-btn primary" href="' + href + '">重新报名 →</a>'
            : '<a class="admin-btn primary" href="' + href + '">查看赛事详情 →</a>';
        var cardCls = 'me-card';
        if (r.slot === 'out') cardCls += ' st-out';
        else if (r.status === 'rejected') cardCls += ' st-rejected';
        else if (r.stage === 'active') cardCls += ' st-active';
        else if (r.stage === 'finished') cardCls += ' st-finished';

        return '<article class="' + cardCls + '" data-href="' + esc(href) + '">' +
            '<div class="me-card-head">' +
                '<div class="me-title">' +
                    '<div class="line">' + statusBadge(r) +
                        '<h3><a href="' + esc(href) + '" style="color:inherit;text-decoration:none">' + esc(r.name) + '</a></h3>' +
                    '</div>' +
                    (r.subtitle ? '<p class="me-sub">' + esc(r.subtitle) + '</p>' : '') +
                '</div>' +
                '<div class="me-actions">' + reReg + cancelBtn + '</div>' +
            '</div>' +
            '<div class="me-meta">' +
                '<div class="me-item"><span>赛事名称</span><b>' + esc(r.name) + '</b></div>' +
                '<div class="me-item"><span>比赛时间</span><b>' + esc(timeText(r)) + '</b></div>' +
                '<div class="me-item"><span>地点</span><b>' + esc(placeText(r)) + '</b></div>' +
                '<div class="me-item"><span>报名时间</span><b>' + esc(r.time || '—') + '</b></div>' +
                '<div class="me-item"><span>报名状态</span><b class="gold">' + esc(statusText(r)) + '</b></div>' +
                '<div class="me-item"><span>战网 ID</span><b>' + esc(r.battletag || '—') +
                    (r.server ? '（' + esc(r.server) + '）' : '') + '</b></div>' +
            '</div>' +
            noteHtml(r) +
            '</article>';
    }

    function renderToolbar() {
        var box = $('me-toolbar');
        if (!box) return;
        var who = st.login
            ? '👤 <b>' + esc(st.login.nick || st.login.username) + '</b> · 共报名 <b>' + st.counts.all + '</b> 场'
            : '正在载入账号信息…';
        box.innerHTML = '<span class="who">' + who + '</span>' +
            '<div class="actions">' +
                '<a class="admin-btn" href="tournaments.html">赛事中心</a>' +
                '<a class="admin-btn" href="profile.html">个人中心</a>' +
                '<button type="button" class="admin-btn ghost" id="me-logout">退出登录</button>' +
            '</div>';
        var out = $('me-logout');
        if (out) out.addEventListener('click', doLogout);
    }

    function renderFilter() {
        var box = $('me-filter');
        if (!box) return;
        box.innerHTML = STATUS_TABS.map(function (t) {
            var n = st.counts[t.key] || 0;
            return '<button type="button" class="me-chip' + (t.key === st.status ? ' on' : '') +
                '" data-status="' + t.key + '" aria-pressed="' + (t.key === st.status) + '">' +
                t.txt + '<span class="n">' + n + '</span></button>';
        }).join('');
    }

    function emptyHtml() {
        if (st.counts.all === 0) {
            return '<div class="ev-empty"><span class="big">📝</span>' +
                '你还没有报名任何赛事。<br>' +
                '<a class="admin-btn primary" href="tournaments.html" style="margin-top:14px">去赛事中心看看 →</a>' +
                '</div>';
        }
        var tab = STATUS_TABS.filter(function (t) { return t.key === st.status; })[0];
        return '<div class="ev-empty"><span class="big">🔍</span>' +
            '没有「' + esc(tab ? tab.txt : st.status) + '」的报名记录。<br>' +
            '<button type="button" class="admin-btn" id="me-reset" style="margin-top:14px">查看全部报名</button>' +
            '</div>';
    }

    function errorHtml(msg) {
        return '<div class="ev-empty"><span class="big">⚠️</span>' +
            '报名列表加载失败：' + esc(msg || '未知错误') + '<br>' +
            '请确认站点已通过 PHP 服务器访问；若刚更新过代码，请按 Ctrl + F5 强制刷新。<br>' +
            '<button type="button" class="admin-btn primary" id="me-retry" style="margin-top:14px">重新加载</button>' +
            '</div>';
    }

    function renderList(append, rows) {
        var box = $('me-list');
        if (!box) return;
        /* 加载更多时只追加本次返回的新条目，避免把已渲染的重复插入一遍 */
        var html = (append ? rows : st.list).map(cardHtml).join('');
        if (append) box.insertAdjacentHTML('beforeend', html);
        else box.innerHTML = html || emptyHtml();

        var reset = $('me-reset');
        if (reset) reset.addEventListener('click', function () { setStatus('all'); });

        var more = $('me-more');
        var cnt = $('me-count');
        if (more) more.hidden = !st.hasMore;
        if (cnt) {
            cnt.textContent = st.total > 0
                ? ('已显示 ' + st.list.length + ' / ' + st.total + ' 条（按报名时间倒序）')
                : '';
        }
    }

    /* ---------- 数据 ---------- */
    function load(opts) {
        opts = opts || {};
        if (st.busy) return;
        st.busy = true;
        var append = !!opts.append;
        var loading = $('me-loading');
        if (!append) {
            if (loading) { loading.hidden = false; loading.textContent = '正在载入我的报名…'; }
            var more0 = $('me-more');
            if (more0) more0.hidden = true;
        } else {
            var moreBtn = $('me-more');
            if (moreBtn) { moreBtn.disabled = true; moreBtn.textContent = '载入中…'; }
        }

        return api('my_regs', {
            query: { status: st.status, page: st.page, pageSize: PAGE_SIZE }
        }).then(function (j) {
            var rows = j.list || [];
            st.login = j.login || st.login;
            st.counts = j.counts || st.counts;
            st.total = j.total || 0;
            st.hasMore = !!j.hasMore;
            st.list = append ? st.list.concat(rows) : rows;
            if (loading) loading.hidden = true;
            renderToolbar();
            renderFilter();
            renderList(append, rows);
        }).catch(function (e) {
            if (loading) loading.hidden = true;
            if (e && e.status === 401) { goLogin(); return; }
            var box = $('me-list');
            var moreBtn = $('me-more');
            if (moreBtn) moreBtn.hidden = true;
            if (append) {
                toast(e.message, true);
            } else if (box) {
                box.innerHTML = errorHtml(e.message);
                var retry = $('me-retry');
                if (retry) retry.addEventListener('click', function () { load(); });
                var mb = $('me-more'); if (mb) mb.hidden = true;
                var c = $('me-count'); if (c) c.textContent = '';
            }
        }).then(function () {
            st.busy = false;
            var moreBtn = $('me-more');
            if (moreBtn) { moreBtn.disabled = false; moreBtn.textContent = '加载更多'; }
        });
    }

    function setStatus(status, push) {
        st.status = status;
        st.page = 1;
        st.list = [];
        try { history.replaceState(null, '', location.pathname + (status === 'all' ? '' : ('#' + status))); } catch (e) { /* 忽略 */ }
        var box = $('me-list');
        if (box) box.innerHTML = '';
        renderFilter();
        load();
    }

    function loadMore() {
        if (!st.hasMore || st.busy) return;
        st.page++;
        load({ append: true });
    }

    /* ---------- 取消报名（二次确认） ---------- */
    function doCancel(slug, name) {
        if (!window.confirm('确定要取消「' + name + '」的报名吗？\n\n取消后如需参赛需重新报名，已通过的名额会释放给其他选手。')) return;
        api('unapply', { method: 'POST', query: { e: slug } }).then(function (j) {
            toast(j.message || '已取消报名');
            st.page = 1;
            st.list = [];
            var box = $('me-list');
            if (box) box.innerHTML = '';
            return load();
        }).catch(function (e) {
            if (e && e.status === 401) { goLogin(); return; }
            toast(e.message || '取消失败，请重试', true);
        });
    }

    function doLogout() {
        if (!window.confirm('确定要退出登录吗？')) return;
        api('logout', { method: 'POST' }).then(function () {
            toast('已退出登录');
            location.replace('tournaments.html');
        }).catch(function (e) { toast(e.message, true); });
    }

    /* ---------- 事件绑定 ---------- */
    function bind() {
        var filter = $('me-filter');
        if (filter) {
            filter.addEventListener('click', function (e) {
                var b = e.target.closest('.me-chip');
                if (!b) return;
                var s = b.getAttribute('data-status');
                if (s && s !== st.status) setStatus(s);
            });
        }

        var list = $('me-list');
        if (list) {
            list.addEventListener('click', function (e) {
                var c = e.target.closest('[data-cancel]');
                if (c) {
                    e.preventDefault();
                    doCancel(c.getAttribute('data-cancel'), c.getAttribute('data-name') || '该赛事');
                    return;
                }
                if (e.target.closest('a,button')) return;      // 链接 / 按钮各自处理
                var card = e.target.closest('.me-card');
                if (card && card.getAttribute('data-href')) location.href = card.getAttribute('data-href');
            });
        }

        var more = $('me-more');
        if (more) more.addEventListener('click', loadMore);
    }

    /* ---------- 底部导航高亮 ----------
       js/nav.js 的「我的」标签只在 profile.html / merge.html 高亮，没在它里面加
       my-events.html（nav.js 全站带版本号缓存，改它得同步改 17 个页面）。
       等它注入 .hs-tabbar 之后，这里把「我的」补上高亮，最多重试 10 次。 */
    function markTabbar(tryLeft) {
        var bar = document.querySelector('.hs-tabbar');
        if (!bar) {
            if ((tryLeft || 0) > 0) setTimeout(function () { markTabbar(tryLeft - 1); }, 150);
            return;
        }
        var list = bar.querySelectorAll('.hs-tab');
        for (var i = 0; i < list.length; i++) {
            var href = list[i].getAttribute('href') || '';
            if (href.indexOf('profile.html') === 0) {
                list[i].classList.add('on');
                list[i].setAttribute('aria-current', 'page');
            }
        }
    }

    /* ---------- 初始化 ---------- */
    function init() {
        bind();
        setTimeout(function () { markTabbar(10); }, 0);
        var m = (location.hash || '').replace('#', '');
        if (['pending', 'approved', 'rejected'].indexOf(m) >= 0) st.status = m;
        renderFilter();
        load();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
