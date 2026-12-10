/* ============================================================
   微信登录通用组件（全站可用）
   ------------------------------------------------------------
   用法：
     1) 页面引入 <script src="js/wx.js"></script>
     2) 任意元素加 data-wx-login（值为模式：login / bind），组件会自动
        在「已启用 + 微信内」时显示该元素，并绑定点击跳转微信授权
     3) 仅需要跟随显隐的元素加 data-wx-area
     4) 授权结束后会带 wx=ok / wx=bound / wx_error=xxx 回到 back 页面，
        组件自动给出提示并清理地址栏参数
   ============================================================ */
(function () {
    'use strict';

    var API = 'api/tournament.php';
    var cache = null;

    var ERR = {
        disabled:     '本站尚未启用微信登录',
        no_code:      '微信授权被取消或未返回授权码，请重试',
        bad_state:    '页面停留过久或来源异常，请重新点击微信登录',
        wx_fail:      '微信授权失败，请稍后重试',
        wx_40029:     '授权码已失效，请重新点击微信登录',
        wx_40163:     '授权码已被使用，请重新点击微信登录',
        bound_other:  '该微信已绑定其它账号，请直接微信登录或先解绑',
        no_account:   '账号状态异常，请重新登录后再绑定',
        save_failed:  '保存失败，请检查服务器 data/ 目录写权限',
        network:      '网络异常，请稍后重试'
    };

    function $(id) { return document.getElementById(id); }
    function qsa(sel) {
        return Array.prototype.slice.call(document.querySelectorAll(sel));
    }
    function inWx() { return /micromessenger/i.test(navigator.userAgent || ''); }
    function param(name) {
        var m = new RegExp('[?&]' + name + '=([^&#]*)').exec(location.search);
        return m ? decodeURIComponent(m[1].replace(/\+/g, ' ')) : '';
    }

    function status() {
        if (cache) return Promise.resolve(cache);
        return fetch(API + '?action=wx_status', { credentials: 'same-origin' })
            .then(function (r) { return r.json(); })
            .then(function (j) {
                cache = (j && j.ok) ? j : { enabled: false, wechatOnly: true, bound: false };
                return cache;
            })
            .catch(function () {
                cache = { enabled: false, wechatOnly: true, bound: false };
                return cache;
            });
    }

    /** 跳转微信授权：mode = login（登录）/ bind（绑定到当前账号） */
    function go(mode, back) {
        if (!back) back = location.pathname + location.search + location.hash;
        location.href = 'api/wx_login.php?mode=' + encodeURIComponent(mode || 'login') +
            '&back=' + encodeURIComponent(back);
    }

    function toast(msg, isErr) {
        var t = $('toast');
        if (t) {
            t.textContent = msg;
            t.hidden = false;
            t.className = 'tg-toast' + (isErr ? ' err' : '');
            clearTimeout(toast._t);
            toast._t = setTimeout(function () { t.hidden = true; }, 4200);
        } else if (msg) {
            alert(msg);
        }
    }

    /* ---------- 回跳结果提示 ---------- */
    function handleResult() {
        var err = param('wx_error');
        var okv = param('wx');
        var msg = '';
        var isErr = false;
        if (err) {
            isErr = true;
            msg = ERR[err] || (err.indexOf('wx_') === 0 ? ('微信返回错误：' + err.slice(3)) : ('微信登录失败：' + err));
        } else if (okv === 'ok') {
            msg = '微信登录成功';
        } else if (okv === 'bound') {
            msg = '微信绑定成功，以后可一键登录';
        }
        if (!msg) return;
        toast(msg, isErr);
        // 清掉地址栏里的回跳参数，避免刷新重复提示
        if (window.history && window.history.replaceState) {
            var q = location.search.replace(/^\?/, '');
            var keep = [];
            q.split('&').forEach(function (kv) {
                if (!kv) return;
                var k = kv.split('=')[0];
                if (k !== 'wx' && k !== 'wx_error' && k !== 'wx_errmsg') keep.push(kv);
            });
            window.history.replaceState({}, '', location.pathname + (keep.length ? '?' + keep.join('&') : '') + location.hash);
        }
    }

    /* ---------- 自动渲染按钮 ---------- */
    function paint(st) {
        // 调试：URL 加 ?wxdebug=1 可强制显示按钮，便于排查「按钮不显示」的问题
        var debug = /(^|[?&])wxdebug=1/.test(location.search);
        var show = !!st.enabled && (st.wechatOnly === false || inWx());
        if (debug) show = true;
        if (debug && !st.enabled) {
            toast('【调试】后端 wx_status 返回 enabled=false：请确认 api/wx_config.php 已上传且 enable 为 true' +
                '（当前返回：' + JSON.stringify(st) + '）', true);
        }
        if (window.console && window.console.log) {
            console.log('[WX] status=', st, 'inWx=', inWx(), 'show=', show);
        }
        qsa('[data-wx-login]').forEach(function (el) {
            el.hidden = !show;
            if (!show || el.dataset.wxBound) return;
            el.dataset.wxBound = '1';
            el.addEventListener('click', function () {
                go(el.getAttribute('data-wx-login') || 'login');
            });
        });
        qsa('[data-wx-area]').forEach(function (el) { el.hidden = !show; });
        try {
            document.dispatchEvent(new CustomEvent('wx:ready', { detail: st }));
        } catch (e) {
            var ev = document.createEvent('CustomEvent');
            ev.initCustomEvent('wx:ready', false, false, st);
            document.dispatchEvent(ev);
        }
    }

    function init() {
        handleResult();
        status().then(paint);
    }

    window.WX = {
        inWx: inWx,
        status: status,
        go: go,
        /** 页面动态插入新的 [data-wx-login] 元素后调用一次即可重新扫描挂载 */
        mount: function () { status().then(paint); },
        toast: toast,
        ready: function (fn) {
            if (cache) { fn(cache); return; }
            document.addEventListener('wx:ready', function (e) { fn(e.detail); }, { once: true });
        }
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
