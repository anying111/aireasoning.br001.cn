/* ============================================================
   网站建议（feedback.html）
   · 任何人都能看建议墙；登录后可以提建议（提交后自己也能删）
   · 主办方可以在每条下面回复 / 采纳 / 隐藏 / 删除；
     回复框带「一键感谢模板」，自动带上提出者的昵称与用户名
   · 数据：api/tournament.php?action=feedback_list / feedback_save
   ============================================================ */
(function () {
    'use strict';

    var API = 'api/tournament.php';
    var me = { login: false, uid: 0, admin: false };
    var all = [];
    var stats = { total: 0, open: 0, doing: 0, done: 0, deny: 0, hidden: 0 };
    var filter = 'all';

    function $(id) { return document.getElementById(id); }
    function esc(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    /* ---------- 轻量 toast（页面没有 #toast 时自己造一个） ---------- */
    function toast(msg, bad) {
        var t = $('toast');
        if (!t) {
            t = document.createElement('div');
            t.id = 'toast';
            t.style.cssText = 'position:fixed;left:50%;bottom:84px;transform:translateX(-50%);z-index:9999;' +
                'max-width:86vw;padding:10px 16px;border-radius:12px;font-size:13.5px;line-height:1.7;' +
                'background:rgba(28,18,58,.96);border:1px solid rgba(243,205,116,.45);color:#f3f6ff;' +
                'box-shadow:0 10px 30px rgba(6,2,22,.55);text-align:center';
            document.body.appendChild(t);
        }
        t.textContent = msg;
        t.hidden = false;
        t.style.borderColor = bad ? 'rgba(239,107,107,.6)' : 'rgba(243,205,116,.45)';
        clearTimeout(toast._t);
        toast._t = setTimeout(function () { t.hidden = true; }, bad ? 4200 : 2600);
    }

    /* ---------- 请求（非 JSON 响应也给出人话提示） ---------- */
    function api(action, opt) {
        opt = opt || {};
        var url = API + '?action=' + action + (opt.query ? ('&' + opt.query) : '');
        var init = { credentials: 'same-origin', method: opt.method || 'GET' };
        if (opt.body) {
            init.method = 'POST';
            init.headers = { 'Content-Type': 'application/json' };
            init.body = JSON.stringify(opt.body);
        }
        return fetch(url, init).then(function (r) {
            return r.text().then(function (t) {
                var j = null;
                try { j = JSON.parse(t); } catch (e) { j = null; }
                if (!j) {
                    var e1 = new Error('服务器返回异常（HTTP ' + r.status + '），请稍后重试');
                    e1.status = r.status;
                    throw e1;
                }
                if (!j.ok) {
                    var e2 = new Error(j.message || '请求失败');
                    e2.status = r.status;
                    throw e2;
                }
                return j;
            });
        });
    }

    /* ---------- 统计行 ---------- */
    function statLine() {
        var t = '共 <b>' + stats.total + '</b> 条建议';
        if (stats.done) t += ' · 已采纳 <b>' + stats.done + '</b> 条';
        if (stats.doing) t += ' · 已排期 <b>' + stats.doing + '</b> 条';
        if (stats.open) t += ' · 待处理 <b>' + stats.open + '</b> 条';
        if (me.admin && stats.hidden) t += ' · <span style="color:#ef6b6b">已隐藏 ' + stats.hidden + ' 条（仅你看得到）</span>';
        if (me.admin) t += '<br><span style="color:var(--gold)">你是主办方：每条下面可以直接回复 / 采纳 / 隐藏，回复会立刻公开</span>';
        return t;
    }

    /* ---------- 一条建议 ---------- */
    var ST_CLS = { open: 'open', doing: 'doing', done: 'done', deny: 'deny' };

    function find(id) {
        var s = String(id);
        for (var i = 0; i < all.length; i++) { if (String(all[i].id) === s) return all[i]; }
        return null;
    }

    function thanksTpl(it) {
        if (!it) return '感谢你的建议，已添加';
        /* 匿名提交：模板里不写名字，避免公开回复把对方身份说出来 */
        if (it.anon) return '感谢这位朋友的建议，已添加';
        return '感谢' + (it.nick ? ('「' + it.nick + '」') : '') + (it.username ? ('（@' + it.username + '）') : '') + '的建议，已添加';
    }

    function itemHtml(r) {
        var mine = (me.login && me.uid && r.uid === me.uid);
        var anon = !!r.anon;
        /* 匿名：对外显示「匿名选手」；主办方看到的是真实身份（后端只在管理员视图里给真实昵称） */
        var who = anon
            ? (me.admin ? ('🕶 匿名（真实：' + esc(r.nick) + (r.username ? ' @' + esc(r.username) : '') + '）') : '🕶 匿名选手')
            : esc(r.nick);
        var h = '<div class="panel fb-item ' + (ST_CLS[r.status] || 'open') + (r.hidden ? ' hidden' : '') + '" data-id="' + r.id + '">';
        h += '<div class="fb-head">' +
            '<span class="fb-who">' + who + '</span>' +
            (!anon && r.username ? '<span class="fb-user">@' + esc(r.username) + '</span>' : '') +
            '<span class="pill ' + (r.status === 'done' ? 'ok' : (r.status === 'deny' ? 'no' : 'wait')) + '">' + esc(r.statusText) + '</span>' +
            (r.hidden ? '<span class="pill no">已隐藏</span>' : '') +
            '<span class="fb-at">' + esc(r.at) + '</span></div>';
        h += '<div class="fb-body">' + esc(r.content) + '</div>';
        if (r.page) h += '<div class="fb-from">关于：' + esc(r.page) + '</div>';
        /* 只给主办方看的提示：这条是匿名提交，别在公开回复里把对方身份写出来 */
        if (anon && me.admin) {
            h += '<div class="fb-from">🔒 这条是匿名提交（对外显示「匿名选手」），真实身份只有你看得到；' +
                '你的回复会公开显示，建议不要写出对方昵称或用户名。</div>';
        }
        if (r.reply) {
            h += '<div class="fb-reply"><div class="fb-reply-h">💬 站长回复</div>' +
                '<div class="fb-reply-b">' + esc(r.reply) + '</div>' +
                (r.replyAt ? '<div class="fb-reply-a">' + esc(r.replyAt) + '</div>' : '') + '</div>';
        }
        if (me.admin || mine) {
            h += '<div class="fb-admin"><div class="fb-admin-ops">';
            if (me.admin) {
                h += '<button type="button" class="admin-btn primary fb-act-reply" data-id="' + r.id + '">' +
                    (r.reply ? '修改回复' : '回复 / 采纳') + '</button>';
                if (r.status !== 'done')  h += '<button type="button" class="admin-btn fb-act-status" data-id="' + r.id + '" data-status="done">标记已采纳</button>';
                if (r.status !== 'doing') h += '<button type="button" class="admin-btn fb-act-status" data-id="' + r.id + '" data-status="doing">标记已排期</button>';
                if (r.status !== 'deny')  h += '<button type="button" class="admin-btn fb-act-status" data-id="' + r.id + '" data-status="deny">暂不采纳</button>';
                if (r.status !== 'open')  h += '<button type="button" class="admin-btn fb-act-status" data-id="' + r.id + '" data-status="open">回到待处理</button>';
                h += '<button type="button" class="admin-btn ghost fb-act-hide" data-id="' + r.id + '" data-hidden="' + (r.hidden ? '0' : '1') + '">' +
                    (r.hidden ? '恢复显示' : '隐藏') + '</button>';
            }
            h += '<button type="button" class="admin-btn danger fb-act-del" data-id="' + r.id + '">删除' + (me.admin ? '' : '我的建议') + '</button>';
            h += '</div>';
            if (me.admin) {
                h += '<div class="fb-reply-box" id="fb-edit-' + r.id + '" hidden>' +
                    '<div class="fb-quick">' +
                    '<button type="button" class="admin-btn ghost fb-tpl" data-id="' + r.id + '">插入感谢模板</button>' +
                    '<span class="tg-hint">' + (anon ? '匿名建议：模板不会写名字（也可自己在回复里写）' : '模板会自动写上对方的昵称与用户名') + '</span></div>' +
                    '<textarea id="fb-reply-' + r.id + '" maxlength="400" placeholder="例如：感谢「雪糕哥」（@xuegao）的建议，已添加「我的报名」——"></textarea>' +
                    '<div class="fb-admin-ops" style="margin-top:8px">' +
                    '<select class="tg-input" id="fb-st-' + r.id + '" style="width:auto;min-width:130px">' +
                    '<option value="done">同时标为：已采纳</option>' +
                    '<option value="doing">同时标为：已排期</option>' +
                    '<option value="deny">同时标为：暂不采纳</option>' +
                    '<option value="">不改状态</option></select>' +
                    '<button type="button" class="admin-btn primary fb-act-publish" data-id="' + r.id + '">发布回复</button>' +
                    '<button type="button" class="admin-btn ghost fb-act-cancel" data-id="' + r.id + '">取消</button>' +
                    '</div></div>';
            }
            h += '</div>';
        }
        h += '</div>';
        return h;
    }

    /* ---------- 列表渲染 ---------- */
    function renderList() {
        var box = $('fb-list');
        if (!box) return;
        var list = all.filter(function (r) {
            if (filter === 'open') return r.status === 'open' && !r.reply;
            if (filter === 'done') return r.status !== 'open' || r.reply;
            return true;
        });
        if (!list.length) {
            box.innerHTML = '<p class="tg-hint" style="margin:6px 0">' +
                (all.length ? '这个筛选下暂时没有建议。' : '还没有人提建议，来当第一个吧 👆') + '</p>';
            return;
        }
        box.innerHTML = list.map(itemHtml).join('');
        bindAdmin(box);
    }

    function load() {
        return api('feedback_list').then(function (j) {
            all   = j.list || [];
            stats = j.stats || stats;
            me    = j.me || me;
            var f = $('fb-form-box'), n = $('fb-need-login');
            if (f) f.hidden = !me.login;
            if (n) n.hidden = !!me.login;
            var s = $('fb-stat');
            if (s) s.innerHTML = statLine();
            renderList();
        }).catch(function (e) {
            var s = $('fb-stat');
            if (s) s.textContent = e.message;
        });
    }

    function save(body, btn) {
        api('feedback_save', { body: body }).then(function (j) {
            toast(j.message || '已更新');
            return load();
        }).catch(function (e) {
            toast(e.message, true);
            if (btn) btn.disabled = false;
        });
    }

    function each(box, sel, fn) {
        Array.prototype.forEach.call(box.querySelectorAll(sel), fn);
    }

    /* ---------- 主办方：回复 / 采纳 / 隐藏 / 删除 ---------- */
    function bindAdmin(box) {
        each(box, '.fb-act-reply', function (b) {
            b.addEventListener('click', function () {
                var id = b.getAttribute('data-id'), ed = $('fb-edit-' + id);
                if (!ed) return;
                ed.hidden = !ed.hidden;
                if (ed.hidden) return;
                var ta = $('fb-reply-' + id), it = find(id);
                if (ta && !ta.value) ta.value = (it && it.reply) ? it.reply : thanksTpl(it);
                if (ta) ta.focus();
            });
        });
        each(box, '.fb-tpl', function (b) {
            b.addEventListener('click', function () {
                var id = b.getAttribute('data-id'), ta = $('fb-reply-' + id);
                if (ta) { ta.value = thanksTpl(find(id)); ta.focus(); }
            });
        });
        each(box, '.fb-act-cancel', function (b) {
            b.addEventListener('click', function () {
                var ed = $('fb-edit-' + b.getAttribute('data-id'));
                if (ed) ed.hidden = true;
            });
        });
        each(box, '.fb-act-publish', function (b) {
            b.addEventListener('click', function () {
                var id = b.getAttribute('data-id'), ta = $('fb-reply-' + id), sel = $('fb-st-' + id);
                var reply = ta ? ta.value.trim() : '';
                if (!reply) { toast('请先写回复内容（可点「插入感谢模板」）', true); if (ta) ta.focus(); return; }
                b.disabled = true;
                save({ act: 'reply', id: parseInt(id, 10), reply: reply, status: sel ? sel.value : '' }, b);
            });
        });
        each(box, '.fb-act-status', function (b) {
            b.addEventListener('click', function () {
                b.disabled = true;
                save({ act: 'status', id: parseInt(b.getAttribute('data-id'), 10), status: b.getAttribute('data-status') }, b);
            });
        });
        each(box, '.fb-act-hide', function (b) {
            b.addEventListener('click', function () {
                var hid = b.getAttribute('data-hidden') === '1';
                if (hid && !window.confirm('隐藏后普通访客看不到这条建议（你仍能看到，可随时恢复）。确定吗？')) return;
                b.disabled = true;
                save({ act: 'hide', id: parseInt(b.getAttribute('data-id'), 10), hidden: hid ? 1 : 0 }, b);
            });
        });
        each(box, '.fb-act-del', function (b) {
            b.addEventListener('click', function () {
                var id = b.getAttribute('data-id'), it = find(id);
                var who = it ? (it.nick + (it.username ? '（@' + it.username + '）' : '')) : ('#' + id);
                if (!window.confirm('删除 ' + who + ' 的这条建议？\n\n删除后不可恢复（建议内容与站长回复一起消失）。')) return;
                b.disabled = true;
                save({ act: 'del', id: parseInt(id, 10) }, b);
            });
        });
    }

    /* ---------- 提交建议 ---------- */
    function bindSubmit() {
        var ta = $('fb-input'), len = $('fb-len'), sub = $('fb-submit'), msg = $('fb-msg');
        if (ta && len) ta.addEventListener('input', function () { len.textContent = ta.value.length + ' / 600'; });
        if (!sub) return;
        sub.addEventListener('click', function () {
            var content = ta ? ta.value.trim() : '';
            if (content.length < 4) { if (msg) msg.textContent = '请把建议写清楚一点（至少 4 个字）'; if (ta) ta.focus(); return; }
            var sel = $('fb-page');
            sub.disabled = true;
            if (msg) msg.textContent = '提交中…';
            var anon = $('fb-anon');
            api('feedback_save', { body: { act: 'submit', content: content, page: sel ? sel.value : '', anon: !!(anon && anon.checked) ? 1 : 0 } })
                .then(function (j) {
                    if (msg) msg.textContent = '';
                    if (ta) ta.value = '';
                    if (len) len.textContent = '0 / 600';
                    toast(j.message);
                    return load();
                })
                .catch(function (e) { if (msg) msg.textContent = e.message; })
                .then(function () { sub.disabled = false; });
        });
    }

    function bindFilters() {
        each(document, '.fb-chip', function (b) {
            b.addEventListener('click', function () {
                filter = b.getAttribute('data-f') || 'all';
                each(document, '.fb-chip', function (x) { x.classList.remove('on'); });
                b.classList.add('on');
                renderList();
            });
        });
        var r = $('fb-refresh');
        if (r) r.addEventListener('click', function () { load(); toast('已刷新'); });
    }

    function boot() {
        bindSubmit();
        bindFilters();
        load();
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();
})();
