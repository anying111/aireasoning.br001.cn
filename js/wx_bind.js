/* ============================================================
   微信绑定页（wx_bind.html）脚本
   数据源：api/tournament.php 的 wx_pending / wx_bind_login / wx_register_bind
   进入本页的前提：api/wx_callback.php 已把 openid 暂存到 session
   ============================================================ */
(function () {
    'use strict';

    var API = 'api/tournament.php';
    var mode = 'bind';
    var back = 'tournaments.html';
    var pending = null;

    function $(id) { return document.getElementById(id); }
    function esc(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }
    function param(name) {
        var m = new RegExp('[?&]' + name + '=([^&#]*)').exec(location.search);
        return m ? decodeURIComponent(m[1].replace(/\+/g, ' ')) : '';
    }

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
        var init = { method: opts.method || 'GET', credentials: 'same-origin', headers: {} };
        if (opts.body !== undefined) {
            init.method = 'POST';
            init.headers['Content-Type'] = 'application/json; charset=utf-8';
            init.body = JSON.stringify(opts.body);
        }
        return fetch(API + '?action=' + encodeURIComponent(action), init).then(function (r) {
            // 先取原始文本：接口异常时把真实返回内容显示出来，便于排查
            return r.text().then(function (txt) {
                var j = null;
                try { j = JSON.parse(txt); } catch (e) { /* 非 JSON */ }
                if (j === null || typeof j !== 'object') {
                    var bad = new Error('接口返回异常（HTTP ' + r.status + '）：' + txt.slice(0, 160));
                    bad.raw = true;
                    throw bad;
                }
                if (!j.ok) {
                    var e2 = new Error(j.message || '请求失败');
                    e2.status = r.status;
                    throw e2;
                }
                return j;
            });
        }, function () {
            var e = new Error('网络请求失败（请检查是否通过站点域名访问，而非本地文件）');
            throw e;
        });
    }

    /* 载入区显示错误 + 重试按钮 */
    function loadError(msg, retryApi) {
        var el = $('wxb-loading');
        showOnly('loading');
        el.innerHTML = esc(msg) +
            '<br><br><button type="button" class="admin-btn" id="wxb-reload">重 试</button> ' +
            '<a class="admin-btn" href="tournaments.html">← 返回赛事中心</a>';
        var btn = $('wxb-reload');
        if (btn) btn.addEventListener('click', function () {
            if (retryApi) location.reload();
            else location.reload();
        });
    }

    /* 任何脚本错误都显示出来，避免「卡在载入中」却看不到原因 */
    window.onerror = function (msg) {
        var el = $('wxb-loading');
        if (el && !el.hidden) el.innerHTML = '页面脚本错误：' + esc(msg);
        return false;
    };

    function showOnly(which) {
        $('wxb-loading').hidden = which !== 'loading';
        $('wxb-expired').hidden = which !== 'expired';
        $('wxb-main').hidden = which !== 'main';
    }

    function syncMode() {
        $('wxb-form-bind').hidden = mode !== 'bind';
        $('wxb-form-reg').hidden = mode !== 'reg';
        Array.prototype.slice.call(document.querySelectorAll('#wxb-tabs .tg-tab')).forEach(function (b) {
            b.classList.toggle('on', b.getAttribute('data-mode') === mode);
        });
    }

    function goBack(withFlag) {
        var url = back;
        if (withFlag) {
            url += (url.indexOf('?') === -1 ? '?' : '&') + 'wx=' + withFlag;
        }
        location.href = url;
    }

    /* ---------- 绑定已有账号 ---------- */
    function submitBind() {
        var u = $('wxb-user').value.trim();
        var p = $('wxb-pass').value;
        var msg = $('wxb-bind-msg');
        var btn = $('wxb-bind-submit');
        msg.textContent = '';
        if (!u || !p) { msg.textContent = '请输入用户名和密码'; return; }
        btn.disabled = true;
        msg.textContent = '正在绑定…';
        api('wx_bind_login', { method: 'POST', body: { username: u, password: p } })
            .then(function (j) {
                toast(j.message || '绑定成功');
                goBack('bound');
            })
            .catch(function (e) {
                msg.textContent = e.message || '绑定失败';
                btn.disabled = false;
            });
    }

    /* ---------- 注册新账号并绑定 ---------- */
    function submitReg() {
        var nick = $('wxb-nick').value.trim();
        var msg = $('wxb-reg-msg');
        var btn = $('wxb-reg-submit');
        var pwd = $('wxb-new-pass').value;
        msg.textContent = '';
        if (!nick) { msg.textContent = '请填写昵称'; return; }
        if (pwd && pwd.length < 6) { msg.textContent = '密码至少 6 位，或留空由系统生成'; return; }
        btn.disabled = true;
        msg.textContent = '正在注册…';
        api('wx_register_bind', {
            method: 'POST',
            body: {
                nickname: nick,
                username: $('wxb-new-user').value.trim(),
                password: pwd,
                contact: $('wxb-contact').value.trim()
            }
        }).then(function (j) {
            toast(j.message || '注册成功');
            goBack('bound');
        }).catch(function (e) {
            msg.textContent = e.message || '注册失败';
            btn.disabled = false;
        });
    }

    /* ---------- 初始化 ---------- */
    function init() {
        back = param('back') || 'tournaments.html';
        // 回跳地址只允许站内相对路径
        if (/^https?:\/\//i.test(back) || back.charAt(0) === '/' && back.charAt(1) === '/') back = 'tournaments.html';

        $('wxb-tabs').addEventListener('click', function (e) {
            var b = e.target.closest ? e.target.closest('.tg-tab') : null;
            if (!b) return;
            mode = b.getAttribute('data-mode');
            syncMode();
        });
        $('wxb-bind-submit').addEventListener('click', submitBind);
        $('wxb-pass').addEventListener('keydown', function (e) { if (e.key === 'Enter') submitBind(); });
        $('wxb-reg-submit').addEventListener('click', submitReg);
        $('wxb-retry').addEventListener('click', function () {
            location.href = 'api/wx_login.php?mode=login&back=' + encodeURIComponent(back);
        });

        var nick = param('nick');
        if (nick) $('wxb-wx-nick').textContent = '微信用户 ' + nick;

        showOnly('loading');
        // 15 秒无响应时给出提示，避免永远停在「正在读取」
        var loadTimer = setTimeout(function () {
            var el = $('wxb-loading');
            if (el && !el.hidden) {
                loadError('读取微信授权信息超时：请刷新重试；若反复出现，请确认服务器 api/tournament.php 为最新版本');
            }
        }, 15000);
        api('wx_pending').then(function (j) {
            clearTimeout(loadTimer);
            if (!j.pending) { showOnly('expired'); return; }
            pending = j;
            if (!nick) $('wxb-wx-nick').textContent = j.nick ? ('微信用户 ' + j.nick) : '当前微信';
            if (j.nick && !$('wxb-nick').value) $('wxb-nick').value = j.nick;
            showOnly('main');
        }).catch(function (e) {
            clearTimeout(loadTimer);
            loadError('读取微信授权信息失败：' + (e.message || '未知错误'), true);
        });
        syncMode();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
