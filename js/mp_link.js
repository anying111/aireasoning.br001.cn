/* ============================================================
   个人中心 —— 小程序绑定（profile.html）
   数据源：api/mp_link.php 的 status / gen / unbind
   ============================================================ */
(function () {
    'use strict';

    var API = 'api/mp_link.php';

    function $(id) { return document.getElementById(id); }

    function api(action, opts) {
        opts = opts || {};
        var init = { method: opts.method || 'GET', credentials: 'same-origin', headers: {} };
        if (opts.body !== undefined) {
            init.method = 'POST';
            init.headers['Content-Type'] = 'application/json; charset=utf-8';
            init.body = JSON.stringify(opts.body);
        }
        return fetch(API + '?action=' + encodeURIComponent(action), init).then(function (r) {
            return r.json().then(function (j) {
                if (!j.ok) {
                    var e = new Error(j.message || '请求失败');
                    e.status = r.status;
                    throw e;
                }
                return j;
            }, function () {
                var e = new Error('服务器返回异常（HTTP ' + r.status + '）');
                e.status = r.status;
                throw e;
            });
        });
    }

    function fill(j) {
        var panel = $('pf-mp-panel');
        if (!panel) return;
        panel.hidden = false;   // 接口可达即展示（未登录时接口会 401，整块隐藏）
        $('pf-mp-txt').textContent = j.bound ? ('已绑定小程序' + (j.mask ? '（' + j.mask + '）' : '')) : '未绑定小程序';
        $('pf-mp-sub').textContent = j.bound
            ? ('绑定时间：' + (j.time || '—'))
            : '绑定后可在微信小程序「添加到我的小程序」随时直达赛事系统';
        $('pf-mp-unbind').hidden = !j.bound;
        $('pf-mp-code-box').hidden = true;
        maybeMpBindHash();
    }

    /* 从首页「一键生成绑定码」链接进入（profile.html#mp-bind）：
       自动滚动到绑定卡片；未绑定时直接生成绑定码 */
    function maybeMpBindHash() {
        if (location.hash !== '#mp-bind') return;
        var anchor = document.getElementById('mp-bind') || $('pf-mp-panel');
        if (anchor && anchor.scrollIntoView) anchor.scrollIntoView({ behavior: 'smooth', block: 'center' });
        if (!$('pf-mp-unbind').hidden) return;   // 已绑定：不重复生成
        gen();
    }

    function load() {
        api('status').then(fill).catch(function (e) {
            var panel = $('pf-mp-panel');
            if (panel) panel.hidden = (e && e.status === 401);   // 未登录不展示；其它错误也不打扰用户
            // 从首页「一键生成绑定码」进入但未登录：滚到登录卡片引导登录
            if (e && e.status === 401 && location.hash === '#mp-bind') {
                var login = $('pf-login');
                if (login && login.scrollIntoView) login.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }
        });
    }

    function gen() {
        var btn = $('pf-mp-gen');
        var msg = $('pf-mp-msg');
        btn.disabled = true;
        msg.textContent = '';
        api('gen', { method: 'POST' }).then(function (j) {
            $('pf-mp-code').textContent = j.code;
            $('pf-mp-code-box').hidden = false;
            // 倒计时后自动隐藏
            var left = (j.ttl || 600);
            if (gen._t) clearInterval(gen._t);
            gen._t = setInterval(function () {
                left -= 1;
                if (left <= 0) {
                    clearInterval(gen._t);
                    $('pf-mp-code-box').hidden = true;
                    $('pf-mp-code').textContent = '——————';
                }
            }, 1000);
        }).catch(function (e) {
            msg.textContent = e.message || '生成失败';
        }).then(function () { btn.disabled = false; });
    }

    function unbind() {
        if (!window.confirm('解除后该微信将无法通过小程序访问此账号数据，确定解除绑定吗？')) return;
        var btn = $('pf-mp-unbind');
        var msg = $('pf-mp-msg');
        btn.disabled = true;
        msg.textContent = '';
        api('unbind', { method: 'POST' }).then(function () {
            $('pf-mp-code-box').hidden = true;
            return api('status').then(fill);
        }).catch(function (e) {
            msg.textContent = e.message || '解除失败';
        }).then(function () { btn.disabled = false; });
    }

    function init() {
        if (!$('pf-mp-panel')) return;
        $('pf-mp-gen').addEventListener('click', gen);
        $('pf-mp-unbind').addEventListener('click', unbind);
        load();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
