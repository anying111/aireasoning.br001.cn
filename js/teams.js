/* ============================================================
   战队展示（teams.html）渲染：读取 team_registry_list，展示战队与成员选手卡
   选手卡 = 成员在个人中心维护的「选手资料」（照片 / 炉石年龄 / 最好成绩 / 宣言）
   ============================================================ */
(function () {
    'use strict';

    var API = 'api/tournament.php';

    function esc(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }
    function q(sel) { return document.querySelector(sel); }
    function ppPhotoUrl(file) {
        if (!file) return '';
        return API + '?action=profile_media&file=' + encodeURIComponent(file);
    }

    function memberHtml(m) {
        var pp = m.pp || {};
        var photo = pp.photo ? ppPhotoUrl(pp.photo) : '';
        var lines = '';
        if (pp.age)    lines += '<span>炉石年龄 <b>' + esc(pp.age) + '</b></span> · ';
        if (pp.best)   lines += '<span>最好成绩 <b>' + esc(pp.best) + '</b></span>';
        if (pp.motto)  lines += '<span class="motto">「' + esc(pp.motto) + '」</span>';
        if (!lines)    lines = '<span class="tmz-mpp">尚未填写选手资料</span>';
        var photoHtml = photo
            ? '<img class="tmz-photo" src="' + photo + '" alt="' + esc(m.nick) + ' 的选手照片" loading="lazy">'
            : '<div class="tmz-photo ph">' + esc((m.nick || '?').slice(0, 1)) + '</div>';
        return '<div class="tmz-m">' + photoHtml +
            '<div class="tmz-minfo">' +
                '<div class="tmz-mnick">' + esc(m.nick) + '</div>' +
                '<div class="tmz-mpp">' + lines + '</div>' +
            '</div>' +
        '</div>';
    }

    function teamHtml(t) {
        var members = (t.members && t.members.length) ? t.members.map(memberHtml).join('') :
            '<div class="tmz-mpp" style="grid-column:1/-1;color:var(--text-muted)">该战队还没有登记成员</div>';
        var emoji = t.emoji ? esc(t.emoji) : '🛡';
        return '<div class="tmz-team">' +
            '<div class="tmz-head">' +
                '<div class="tmz-emoji">' + emoji + '</div>' +
                '<div style="min-width:0">' +
                    '<h3 class="tmz-name">' + esc(t.name) + '</h3>' +
                    (t.slogan ? '<p class="tmz-sl">' + esc(t.slogan) + '</p>' : '') +
                '</div>' +
                '<span class="tmz-cnt">' + (t.members ? t.members.length : 0) + ' 名成员</span>' +
            '</div>' +
            '<div class="tmz-members">' + members + '</div>' +
        '</div>';
    }

    function render(list) {
        var box = q('#tmz-box');
        if (!box) return;
        if (!list || !list.length) {
            box.innerHTML = '<div class="tmz-empty">还没有登记任何战队。<br>主办方可在后台「战队管理」里新增战队并加入成员。</div>';
            return;
        }
        box.innerHTML = '<div class="tmz-list">' + list.map(teamHtml).join('') + '</div>';
    }

    function load() {
        fetch(API + '?action=team_registry_list', { credentials: 'same-origin' })
            .then(function (r) { return r.json(); })
            .then(function (j) {
                if (!j.ok) throw new Error(j.message || '加载失败');
                render(j.teams || []);
            })
            .catch(function (e) {
                var box = q('#tmz-box');
                if (box) box.innerHTML = '<div class="tmz-empty">战队数据加载失败：' + esc(e.message) + '</div>';
            });
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', load);
    else load();
})();
