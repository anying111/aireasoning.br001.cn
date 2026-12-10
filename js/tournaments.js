/* ============================================================
   赛事中心（多赛事列表页）脚本
   数据源：api/tournament.php 的 event_list / login / register / event_new
   ============================================================ */
(function () {
    'use strict';

    var API = 'api/tournament.php';
    var data = null;          // event_list 返回

    /* ---------- 工具 ---------- */
    function esc(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }
    function $(id) { return document.getElementById(id); }
    function qs(sel, root) { return (root || document).querySelector(sel); }
    function qsa(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

    function toast(msg, isErr) {
        var t = $('toast');
        t.textContent = msg;
        t.hidden = false;
        t.className = 'tg-toast' + (isErr ? ' err' : '');
        clearTimeout(toast._t);
        toast._t = setTimeout(function () { t.hidden = true; }, 4200);
    }

    function api(action, opts) {
        opts = opts || {};
        var url = API + '?action=' + encodeURIComponent(action);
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

    /* ---------- 主流程 ---------- */
    function loadList() {
        return api('event_list').then(function (j) { data = j; return j; });
    }

    function groupChip(g) {
        var typeLabel = g.type === 'qq' ? 'QQ' : '微信';
        var txt = typeLabel + '群';
        if (g.name) txt += ' · ' + esc(g.name);
        if (g.id) txt += '（' + esc(g.id) + '）';
        return '<span class="tg-grp-chip">' + txt + '</span>';
    }

    function stageBadge(ev) {
        if (ev.regOpen) return '<span class="badge on">报名中</span>';
        if (ev.stage === 'signup') return '<span class="badge dim">报名未开放</span>';
        if (ev.stage === 'active') return '<span class="badge warn">进行中 · 第 ' + (ev.round || 1) + ' 轮</span>';
        return '<span class="badge off">已结束</span>';
    }

    function mineHtml(ev) {
        var m = ev.mine;
        if (!m) {
            if (!data.login) return '<span class="lbl">报名状态：</span><span class="badge dim">登录后即可报名</span>';
            if (ev.regOpen) return '<span class="lbl">我的报名：</span><span class="badge dim">未报名</span>';
            return '<span class="lbl">我的报名：</span><span class="badge dim">未报名</span>';
        }
        var st = m.status === 'approved'
            ? '<span class="badge on">已通过 ✓</span>'
            : m.status === 'pending'
                ? '<span class="badge warn">待审核</span>'
                : '<span class="badge off">被驳回</span>';
        return '<span class="lbl">我的报名：</span>' + st;
    }

    function cardHtml(ev) {
        var groups = (ev.groups || []).map(groupChip).join('');
        var champ = '';
        if (ev.stage === 'finished' && ev.champion && ev.championInfo) {
            champ = '<span class="ev-champ">🏆 冠军：' + esc(ev.championInfo.nick) +
                (ev.championInfo.battletag ? ' · ' + esc(ev.championInfo.battletag) : '') + '</span>';
        }
        var enterTxt = ev.regOpen ? '立即报名 / 进入赛事 →'
            : (ev.stage === 'active' ? '进入赛场 →'
                : (ev.stage === 'signup' ? '查看详情 · 报名预告 →' : '查看赛后 →'));
        // 管理员：卡片上直接给「管理」入口（主办方后台）
        var adminLink = data.admin
            ? '<a class="admin-btn" href="tournament-admin.html?e=' + encodeURIComponent(ev.slug) + '" title="进入主办方后台">⚙ 管理</a>'
            : '';
        return '<article class="ev-card st-' + ev.stage + '">' +
            '<div class="ev-card-head">' +
            '<div class="ev-card-title">' +
            '<div class="line">' + stageBadge(ev) + '<h3>' + esc(ev.name) + '</h3></div>' +
            (ev.subtitle ? '<p class="ev-sub">' + esc(ev.subtitle) + '</p>' : '') +
            '</div>' +
            '<div class="ev-enter"><a class="admin-btn primary" href="tournament.html?e=' + encodeURIComponent(ev.slug) + '">' + enterTxt + '</a>' + adminLink + '</div>' +
            '</div>' +
            (ev.organizer || groups
                ? '<div class="ev-meta">' +
                  (ev.organizer ? '<span class="org">' + esc(ev.organizer) + '</span>' : '') +
                  groups +
                  '</div>'
                : '') +
            '<div class="ev-foot">' +
            '<div class="ev-stats">' +
            '<span>已报 <b>' + ev.regUsed + '</b>' + (ev.regLimit > 0 ? ' / ' + ev.regLimit : '') + ' 人</span>' +
            '<span class="gold">已确认 <b>' + ev.approvedCount + '</b> 人</span>' +
            (ev.regFull ? '<span class="pill no">已满员</span>' : '') +
            (ev.regDeadline ? '<span>报名截止 <b>' + esc(ev.regDeadline) + '</b></span>' : '') +
            '</div>' +
            '<div class="ev-mine">' + mineHtml(ev) + '</div>' +
            '</div>' +
            (champ ? '<div>' + champ + '</div>' : '') +
            '</article>';
    }

    /* 页面容器缺失时的兜底提示（避免直接对 null 赋值导致白屏 + 真实错误被吞掉） */
    function fatal(html) {
        var box = $('ev-list') || document.querySelector('main') || document.body;
        if (!box) return;
        box.insertAdjacentHTML('afterbegin', '<div class="ev-empty"><span class="big">⚠️</span>' + html + '</div>');
    }

    function renderAll() {
        var toolbar = $('ev-toolbar');
        var listBox = $('ev-list');
        if (!listBox) {
            fatal('页面结构缺少 <b>#ev-list</b> 容器，请确认 tournaments.html 已更新到最新版本后重新上传。');
            return;
        }
        var login = data.login;
        var isAdmin = !!data.admin;

        // 工具条
        var h = '';
        if (login) {
            h += '<span class="who">👤 <b>' + esc(login.nick || login.username) + '</b> · ' +
                esc(login.username) + ' · 一个账号可报名任意赛事</span>';
            h += '<div class="actions">' +
                (isAdmin ? '<button type="button" class="admin-btn primary" id="btn-new-event">＋ 创建赛事</button>' : '') +
                '<a class="admin-btn" href="profile.html">个人中心</a>' +
                '<button type="button" class="admin-btn ghost" id="btn-logout">退出登录</button>' +
                '</div>';
        } else {
            h += '<span class="who">未登录 —— 想参赛？注册一个账号即可报名任意赛事。</span>';
            h += '<div class="actions"><button type="button" class="admin-btn primary" id="btn-login">登录 / 注册</button></div>';
        }
        if (toolbar) toolbar.innerHTML = h;

        var lBtn = $('btn-login');
        if (lBtn) lBtn.addEventListener('click', function () { openAuth(); });
        var outBtn = $('btn-logout');
        if (outBtn) outBtn.addEventListener('click', function () {
            api('logout', { method: 'POST' }).then(function () {
                toast('已退出登录');
                return loadList();
            }).then(renderAll).catch(function (e) { toast(e.message, true); });
        });
        var newBtn = $('btn-new-event');
        if (newBtn) newBtn.addEventListener('click', function () { openNewEvent(); });

        // 卡片
        if (!data.events.length) {
            listBox.innerHTML = '<div class="ev-empty"><span class="big">🏟️</span>' +
                '还没有进行中的赛事。<br>' +
                (isAdmin
                    ? '点击上方<b>「＋ 创建赛事」</b>，马上开始举办第一场比赛吧！'
                    : '敬请期待 —— 主办方正在筹备中。' +
                      (login ? '' : '<br>（若你是主办方，请先<b>登录主办方账号</b>，即可看到创建入口）')) +
                '</div>';
            return;
        }
        listBox.innerHTML = data.events.map(cardHtml).join('');
    }

    /* ---------- 登录 / 注册 ---------- */
    var authMode = 'login';

    function openAuth(mode) {
        authMode = mode || 'login';
        syncAuthMode();
        $('auth-msg').textContent = '';
        $('auth-user').value = '';
        $('auth-pass').value = '';
        $('auth-nick').value = '';
        $('auth-contact').value = '';
        $('auth-modal').hidden = false;
        setTimeout(function () { $('auth-user').focus(); }, 80);
    }

    function syncAuthMode() {
        $('auth-title').textContent = authMode === 'login' ? '登录账号' : '注册账号';
        $('auth-submit').textContent = authMode === 'login' ? '登 录' : '注册并登录';
        $('auth-nick-field').hidden = authMode !== 'register';
        $('auth-contact-field').hidden = authMode !== 'register';
        $('auth-hint').style.display = authMode === 'register' ? '' : 'none';
        qsa('#auth-tabs .tg-tab').forEach(function (b) {
            var on = b.getAttribute('data-mode') === authMode;
            b.classList.toggle('on', on);
            b.setAttribute('aria-pressed', String(on));
        });
    }

    function submitAuth() {
        var msg = $('auth-msg');
        var u = $('auth-user').value.trim();
        var p = $('auth-pass').value;
        msg.textContent = '';
        if (!u || !p) { msg.textContent = '请输入用户名和密码'; return; }
        var act = authMode === 'login' ? 'login' : 'register';
        var remEl = $('auth-remember');
        var body = { username: u, password: p, remember: remEl ? !!remEl.checked : true };
        if (authMode === 'register') {
            if (!$('auth-nick').value.trim()) { msg.textContent = '请填写昵称（用于赛场上公开显示，请勿填写手机号）'; return; }
            body.nickname = $('auth-nick').value.trim();
            body.contact = $('auth-contact').value.trim();
        }
        api(act, { method: 'POST', body: body })
            .then(function (j) {
                toast(authMode === 'login' ? '登录成功' : j.message || '注册成功');
                $('auth-modal').hidden = true;
                return loadList();
            })
            .then(renderAll)
            .catch(function (e) { msg.textContent = e.message; });
    }

    /* ---------- 创建赛事 ---------- */
    function openNewEvent() {
        ['ne-name', 'ne-slug', 'ne-subtitle', 'ne-organizer', 'ne-deadline'].forEach(function (id) {
            $(id).value = '';
        });
        $('ne-regopen').checked = true;
        $('ne-autoapprove').checked = true;
        $('ne-msg').textContent = '';
        $('new-event-modal').hidden = false;
        setTimeout(function () { $('ne-name').focus(); }, 80);
    }

    function submitNewEvent() {
        var msg = $('ne-msg');
        var name = $('ne-name').value.trim();
        var slug = $('ne-slug').value.trim();
        msg.textContent = '';
        if (!name) { msg.textContent = '请填写赛事名称'; return; }
        if (!slug) { msg.textContent = '请填写赛事标识（slug），创建后用于网址且不可修改'; return; }
        var btn = $('ne-submit');
        btn.disabled = true;
        msg.textContent = '正在创建…';
        api('event_new', {
            method: 'POST',
            body: {
                name: name,
                slug: slug,
                subtitle: $('ne-subtitle').value.trim(),
                organizer: $('ne-organizer').value.trim(),
                regDeadline: $('ne-deadline').value.trim(),
                regOpen: $('ne-regopen').checked,
                autoApprove: $('ne-autoapprove').checked
            }
        }).then(function (j) {
            toast(j.message);
            $('new-event-modal').hidden = true;
            return loadList();
        }).then(function () {
            renderAll();
            // 滚动到新赛事
            var link = qs('.ev-card a[href="tournament.html?e=' + encodeURIComponent(slug) + '"]');
            if (link) link.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }).catch(function (e) {
            msg.textContent = e.message;
            btn.disabled = false;
        });
    }

    /* ---------- 事件绑定 ---------- */
    function bind() {
        qsa('[data-close]').forEach(function (el) {
            var id = el.getAttribute('data-close');
            el.addEventListener('click', function () { $(id).hidden = true; });
        });
        qs('#auth-tabs').addEventListener('click', function (e) {
            var b = e.target.closest('.tg-tab');
            if (!b) return;
            authMode = b.getAttribute('data-mode');
            syncAuthMode();
        });
        qs('#auth-submit').addEventListener('click', submitAuth);
        qs('#auth-pass').addEventListener('keydown', function (e) { if (e.key === 'Enter') submitAuth(); });
        qs('#ne-submit').addEventListener('click', submitNewEvent);
    }

    function init() {
        bind();
        loadList().then(renderAll).catch(function (e) {
            var listBox = $('ev-list');
            var where = '';
            try { where = (String(e.stack || '').split('\n')[1] || '').trim(); } catch (err) { where = ''; }
            var html = '赛事列表加载失败：' + esc(e.message) +
                (where ? '<br><small style="opacity:.65;word-break:break-all">' + esc(where) + '</small>' : '') +
                '<br><br>请确认站点已通过 PHP 服务器访问（宝塔环境部署后正常）。若刚更新过代码，请按 Ctrl + F5 强制刷新。';
            if (listBox) listBox.innerHTML = '<div class="ev-empty"><span class="big">⚠️</span>' + html + '</div>';
            else fatal(html);
            toast(e.message, true);
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
