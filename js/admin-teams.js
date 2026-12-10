/* ============================================================
   战队管理（admin-teams.html）：主办方登记 / 修改 / 删除战队
   成员以账号 uid 关联；保存走 team_registry_save，删除走 team_registry_del
   ============================================================ */
(function () {
    'use strict';

    var API = 'api/tournament.php';
    var editingId = 0;            // 0 = 新增
    var selected = [];            // [{uid, nick}]

    function esc(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }
    function $(id) { return document.getElementById(id); }
    function toast(msg, isErr) {
        var t = $('toast');
        t.textContent = msg; t.hidden = false;
        t.className = 'tg-toast' + (isErr ? ' err' : '');
        clearTimeout(toast._t);
        toast._t = setTimeout(function () { t.hidden = true; }, 3200);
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
                if (!j.ok) throw new Error(j.message || '请求失败');
                return j;
            });
        });
    }

    /* ---------- 权限 ---------- */
    function boot() {
        api('session_info').then(function (j) {
            if (!j.admin) {
                $('at-list').innerHTML = '<div class="at-empty">需要主办方账号才能管理战队。请先在管理后台登录。</div>';
                $('at-add').disabled = true;
                return;
            }
            bind();
            loadList();
        }).catch(function () {
            $('at-list').innerHTML = '<div class="at-empty">会话检查失败，请确认通过 PHP 服务器访问。</div>';
        });
    }

    /* ---------- 列表 ---------- */
    function loadList() {
        api('team_registry_list').then(function (j) {
            var list = (j.teams || []);
            var box = $('at-list');
            if (!list.length) {
                box.innerHTML = '<div class="at-empty">还没有战队。点上方「＋ 新增战队」登记第一个。</div>';
                return;
            }
            box.innerHTML = list.map(function (t) {
                var emj = t.emoji ? esc(t.emoji) : '🛡';
                return '<div class="at-item" data-id="' + t.id + '">' +
                    '<span class="at-emj">' + emj + '</span>' +
                    '<div style="min-width:0">' +
                        '<div class="at-nm">' + esc(t.name) + '</div>' +
                        (t.slogan ? '<div class="at-sl">' + esc(t.slogan) + '</div>' : '') +
                    '</div>' +
                    '<span class="at-sl">' + (t.members ? t.members.length : 0) + ' 名成员</span>' +
                    '<div class="at-ops">' +
                        '<button class="at-btn ghost" data-act="edit">编辑</button>' +
                        '<button class="at-btn danger" data-act="del">删除</button>' +
                    '</div>' +
                '</div>';
            }).join('');

            Array.prototype.forEach.call(box.querySelectorAll('.at-item'), function (el) {
                var id = parseInt(el.getAttribute('data-id'), 10);
                el.querySelector('[data-act="edit"]').addEventListener('click', function () { openEdit(id); });
                el.querySelector('[data-act="del"]').addEventListener('click', function () { doDel(id, el); });
            });
        });
    }

    /* ---------- 表单 ---------- */
    function bind() {
        $('at-add').addEventListener('click', openAdd);
        $('at-cancel').addEventListener('click', closeForm);
        $('at-save').addEventListener('click', save);
        var s = $('at-search');
        var to;
        s.addEventListener('input', function () {
            clearTimeout(to);
            to = setTimeout(function () { searchMembers(s.value.trim()); }, 220);
        });
    }

    function openAdd() {
        editingId = 0; selected = [];
        $('at-name').value = ''; $('at-emoji').value = ''; $('at-slogan').value = '';
        $('at-search').value = '';
        $('at-cand').hidden = true; $('at-cand').innerHTML = '';
        renderChips();
        $('at-msg').textContent = '';
        $('at-form').hidden = false;
        $('at-name').focus();
        $('at-form').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    function openEdit(id) {
        api('team_registry_list').then(function (j) {
            var t = (j.teams || []).filter(function (x) { return x.id === id; })[0];
            if (!t) return;
            editingId = id;
            $('at-name').value = t.name || '';
            $('at-emoji').value = t.emoji || '';
            $('at-slogan').value = t.slogan || '';
            selected = (t.members || []).map(function (m) { return { uid: m.uid, nick: m.nick }; });
            renderChips();
            $('at-cand').hidden = true; $('at-cand').innerHTML = '';
            $('at-msg').textContent = '';
            $('at-form').hidden = false;
            $('at-form').scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
    }

    function closeForm() { $('at-form').hidden = true; }

    function renderChips() {
        var box = $('at-chips');
        if (!selected.length) { box.innerHTML = '<span class="at-tip">尚未添加成员</span>'; return; }
        box.innerHTML = selected.map(function (m, i) {
            return '<span class="at-chip">' + esc(m.nick) + ' <b data-i="' + i + '" title="移除">✕</b></span>';
        }).join('');
        Array.prototype.forEach.call(box.querySelectorAll('b'), function (b) {
            b.addEventListener('click', function () {
                selected.splice(parseInt(b.getAttribute('data-i'), 10), 1);
                renderChips();
                if (!$('at-cand').hidden) searchMembers($('at-search').value.trim());
            });
        });
    }

    function searchMembers(q) {
        var box = $('at-cand');
        if (q === '') { box.hidden = true; box.innerHTML = ''; return; }
        api('admin_user_search', { query: { q: q, mode: 'like' } }).then(function (j) {
            var us = (j.users || []);
            if (!us.length) { box.hidden = false; box.innerHTML = '<span class="at-cand-tip">没有匹配的账号，换个关键词试试</span>'; return; }
            var inSel = {};
            selected.forEach(function (m) { inSel[m.uid] = true; });
            box.hidden = false;
            box.innerHTML = us.slice(0, 30).map(function (u) {
                var name = u.nick || u.u || ('#' + u.id);
                var picked = !!inSel[u.id];
                return '<button class="at-cand-btn" data-uid="' + u.id + '"' + (picked ? ' disabled' : '') + '>' +
                    esc(name) + (u.bt ? (' · ' + esc(u.bt)) : '') + (picked ? ' ✓已加入' : '') + '</button>';
            }).join('');
            Array.prototype.forEach.call(box.querySelectorAll('.at-cand-btn'), function (b) {
                b.addEventListener('click', function () {
                    var uid = parseInt(b.getAttribute('data-uid'), 10);
                    if (inSel[uid]) return;
                    var u = us.filter(function (x) { return x.id === uid; })[0];
                    selected.push({ uid: uid, nick: u.nick || u.u || ('#' + uid) });
                    renderChips();
                    searchMembers($('at-search').value.trim());
                });
            });
        }).catch(function (e) {
            box.hidden = false; box.innerHTML = '<span class="at-cand-tip">搜索失败：' + esc(e.message) + '</span>';
        });
    }

    function save() {
        var name = $('at-name').value.trim();
        if (!name) { $('at-msg').textContent = '请填写战队名称'; return; }
        var body = {
            id: editingId || undefined,
            name: name,
            slogan: $('at-slogan').value.trim(),
            emoji: $('at-emoji').value.trim(),
            members: selected.map(function (m) { return m.uid; })
        };
        var btn = $('at-save');
        btn.disabled = true;
        api('team_registry_save', { method: 'POST', body: body }).then(function (j) {
            toast(j.message || '已保存');
            closeForm();
            loadList();
        }).catch(function (e) {
            $('at-msg').textContent = e.message;
        }).then(function () { btn.disabled = false; });
    }

    function doDel(id, el) {
        var nm = (el.querySelector('.at-nm') || {}).textContent || '该战队';
        if (!window.confirm('确定删除「' + nm + '」？此操作不可撤销。')) return;
        api('team_registry_del', { method: 'POST', body: { id: id } }).then(function (j) {
            toast(j.message || '已删除');
            loadList();
        }).catch(function (e) { toast(e.message, true); });
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();
})();
