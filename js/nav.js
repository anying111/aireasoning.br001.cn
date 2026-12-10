/* ============================================================
   移动端导航框架（用户端统一入口 · 单一来源）
   · 底部导航 5 项：首页 / 直播桌 / 赏金 / 我的 / 更多（仅手机端显示）
   · 「管理后台」入口只有管理员可见：普通用户与未登录者自动移除（含多余分隔符）
   · 记住最近访问的赛事：localStorage hs_last_event（无赛事时回落到赛事中心）
   · 自动注入 css/mobile.css，避免每页手写 <link>
   · 对外暴露 window.NAV（event / info / ready），供其它脚本复用
   制作者：大神丨啤酒屋南曦
   ============================================================ */
(function () {
    'use strict';

    var VER = '20261210a';
    var EV_KEY = 'hs_last_event';
    var API = 'api/tournament.php';

    function q(sel) { return document.querySelector(sel); }
    function lsGet(k) { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } }
    function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* 隐私模式忽略 */ } }

    /** URL 上的赛事标识（?e=slug） */
    function urlEvent() {
        var m = (location.search || '').match(/[?&]e=([^&]+)/);
        return m ? decodeURIComponent(m[1]) : '';
    }

    /** 当前赛事：URL 优先，其次「最近访问」 */
    function currentEvent() { return urlEvent() || lsGet(EV_KEY); }

    /* URL 带了 e= 就记住它（赛事中心：详情/对阵/大屏 等页面通用） */
    var ue = urlEvent();
    if (ue) lsSet(EV_KEY, ue);

    /* ---------- 注入移动端样式（新 URL，不受浏览器缓存影响） ---------- */
    (function injectCss() {
        var dup = Array.prototype.some.call(document.querySelectorAll('link[rel="stylesheet"]'), function (l) {
            return (l.getAttribute('href') || '').split('?')[0] === 'css/mobile.css';
        });
        if (dup) return;
        var l = document.createElement('link');
        l.rel = 'stylesheet';
        l.href = 'css/mobile.css?v=' + VER;
        document.head.appendChild(l);
    })();

    /* ---------- 底部导航 ---------- */
    function tabs() {
        var e = currentEvent();
        var qs = e ? ('?e=' + encodeURIComponent(e)) : '';
        return [
            { key: 'home',   ico: '🏠', txt: '首页',   href: 'index.html' },
            /* 直播桌 / 赏金 是赛事维度：没选过赛事就先回赛事中心选 */
            { key: 'stream', ico: '📺', txt: '直播桌', href: e ? ('stream.html' + qs) : 'tournaments.html' },
            { key: 'teams',  ico: '🛡', txt: '战队',   href: 'teams.html' },
            { key: 'mine',   ico: '👤', txt: '我的',   href: 'profile.html' + (e ? qs : '') },
            { key: 'more',   ico: '⋯',  txt: '更多',   href: 'more.html' }
        ];
    }

    /** 页面文件 → 导航高亮项 */
    var ACTIVE_MAP = {
        'index.html': 'home', 'tournaments.html': 'home',
        'stream.html': 'stream',
        'teams.html': 'teams',
        'profile.html': 'mine', 'merge.html': 'mine',
        'more.html': 'more', 'hall.html': 'more', 'cards.html': 'more',
        'cost-compare.html': 'more', 'world.html': 'more',
        'contributors.html': 'more', 'feedback.html': 'more'
    };

    function renderTabs() {
        if (q('.hs-tabbar')) return;
        var here = (location.pathname.split('/').pop() || 'index.html').toLowerCase();
        var active = ACTIVE_MAP[here] || '';
        var nav = document.createElement('nav');
        nav.className = 'hs-tabbar';
        nav.setAttribute('aria-label', '主要导航');
        nav.innerHTML = tabs().map(function (t) {
            return '<a class="hs-tab' + (t.key === active ? ' on' : '') + '" href="' + t.href + '"' +
                (t.key === active ? ' aria-current="page"' : '') + '>' +
                '<span class="hs-tab-ico" aria-hidden="true">' + t.ico + '</span>' +
                '<span class="hs-tab-txt">' + t.txt + '</span></a>';
        }).join('');
        document.body.appendChild(nav);
        document.body.classList.add('has-tabbar');
    }

    /* ---------- 管理后台入口：仅管理员可见 ---------- */
    var ADMIN_SEL = 'a[href="tournament-admin.html"], a[href="admin.html"], a[href="admin-teams.html"], a[href="./tournament-admin.html"], .footer-admin';

    /** 隐藏链接并顺手清掉旁边多余的分隔符「·」 */
    function hideLink(a) {
        if (a.getAttribute('data-nav-hidden') === '1') return;
        a.setAttribute('data-nav-hidden', '1');
        var prev = a.previousSibling;
        if (prev && prev.nodeType === 3 && /·\s*$/.test(prev.nodeValue)) {
            prev.nodeValue = prev.nodeValue.replace(/·\s*$/, '');
        } else {
            var next = a.nextSibling;
            if (next && next.nodeType === 3 && /^\s*·/.test(next.nodeValue)) {
                next.nodeValue = next.nodeValue.replace(/^\s*·\s*/, '');
            }
        }
        a.style.display = 'none';
        a.setAttribute('aria-hidden', 'true');
        a.tabIndex = -1;
    }

    function applyAdminLinks(admin) {
        var list = document.querySelectorAll(ADMIN_SEL);
        Array.prototype.forEach.call(list, function (a) {
            /* 管理端页面自身不加载本脚本，这里只处理用户端页脚/导航里的入口 */
            if (admin) {
                if (a.getAttribute('data-nav-hidden') === '1') {
                    a.style.display = '';
                    a.removeAttribute('aria-hidden');
                    a.removeAttribute('data-nav-hidden');
                    a.tabIndex = 0;
                }
            } else {
                hideLink(a);
            }
        });
    }

    /* ---------- 会话信息（决定后台入口是否可见） ---------- */
    var info = { login: null, admin: false };
    var ready = fetch(API + '?action=session_info', { credentials: 'same-origin' })
        .then(function (r) { return r.json(); })
        .then(function (j) { info = j || info; return info; })
        .catch(function () { return info; })
        .then(function (i) {
            applyAdminLinks(!!i.admin);
            return i;
        });

    /* ---------- 「网站建议」入口补全 ----------
       各页导航是静态 HTML；这里再兜一次：老页面（还没加这一项的）也会自动出现入口，
       这样即使只更新了部分文件，用户也能找到建议页。已有则不重复添加。 */
    function ensureFeedbackLink() {
        var lists = document.querySelectorAll('#nav-links, .nav-links');
        Array.prototype.forEach.call(lists, function (ul) {
            if (ul.querySelector('a[href="feedback.html"]')) return;
            var li = document.createElement('li');
            var a = document.createElement('a');
            a.href = 'feedback.html';
            a.textContent = '网站建议';
            li.appendChild(a);
            ul.appendChild(li);
        });
    }

    /* ---------- 「贡献者」入口补全：老页面也会自动出现 ---------- */
    function ensureContributorsLink() {
        var lists = document.querySelectorAll('#nav-links, .nav-links');
        Array.prototype.forEach.call(lists, function (ul) {
            if (ul.querySelector('a[href="contributors.html"]')) return;
            var li = document.createElement('li');
            var a = document.createElement('a');
            a.href = 'contributors.html';
            a.textContent = '贡献者';
            li.appendChild(a);
            ul.appendChild(li);
        });
    }

    /* ---------- 启动 ---------- */
    function boot() { renderTabs(); ensureFeedbackLink(); ensureContributorsLink(); }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();

    window.NAV = {
        version: VER,
        event: currentEvent,
        remember: function (slug) { if (slug) lsSet(EV_KEY, slug); },
        info: function () { return info; },
        applyAdminLinks: applyAdminLinks,
        ready: ready
    };
})();
