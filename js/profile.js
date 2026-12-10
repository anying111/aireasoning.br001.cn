/* ============================================================
   个人中心（profile.html）脚本
   数据源：api/tournament.php 的 profile / profile_update / login / logout
   ============================================================ */
(function () {
    'use strict';

    var API = 'api/tournament.php';
    var me = null;              // profile 返回的账号资料
    var ppPhotoData = null;     // 待保存的选手照片 dataURL（未改动时为 null）
    var ppClear = false;        // 是否标记删除照片

    /* 从「我的报名」等页面跳转过来时带 ?need=login&back=xxx：
       未登录时在这里登录，登录成功后自动跳回原页面 */
    var NEED_LOGIN = /[?&]need=login\b/.test(location.search);
    var BACK = (function () {
        var m = (location.search || '').match(/[?&]back=([^&]+)/);
        if (!m) return '';
        var v = decodeURIComponent(m[1]);
        /* 只允许站内相对路径，避免被构造成外站跳转 */
        return (/^[A-Za-z0-9_\-./?=&%#]+$/.test(v) && v.indexOf('//') < 0) ? v : '';
    })();

    /* ---------- 工具 ---------- */
    function esc(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }
    function $(id) { return document.getElementById(id); }

    /* 个人中心「选手资料」全局照片的访问地址（站点级 profile_media） */
    function profileMediaUrl(file) {
        if (!file) return '';
        return API + '?action=profile_media&file=' + encodeURIComponent(file);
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
        /* GET 请求加时间戳，避免浏览器/CDN 缓存旧的接口响应 */
        if (init.method === 'GET') url += '&_=' + Date.now();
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

    /* ---------- 视图切换 ---------- */
    function showOnly(which) {
        $('pf-loading').hidden = which !== 'loading';
        $('pf-login').hidden = which !== 'login';
        $('pf-main').hidden = which !== 'main';
    }

    /* ---------- 加载账号资料 ---------- */
    function loadProfile() {
        showOnly('loading');
        return api('profile').then(function (j) {
            me = j;
            fillMain();
            showOnly('main');
            loadRegCount();
            return j;
        });
    }

    /* 我的报名场次（个人中心的入口面板，失败不打扰用户） */
    function loadRegCount() {
        var el = $('pf-regs-txt');
        if (!el) return;
        api('my_regs', { query: { page: 1, pageSize: 1 } }).then(function (j) {
            var n = (j.counts && j.counts.all) || 0;
            el.textContent = n > 0 ? (n + ' 场赛事') : '暂无报名';
        }).catch(function () { el.textContent = '—'; });
    }

    function loadFail(err) {
        if (err && err.status === 401) {
            showOnly('login');
            if (NEED_LOGIN) {
                var m = $('pf-login-msg');
                if (m) m.textContent = '请先登录，登录后将自动返回「我的报名」';
            }
            return;
        }
        // 网络等异常：载入区给出提示
        showOnly('loading');
        var box = $('pf-loading');
        box.innerHTML = '<div>账号信息加载失败：' + esc(err && err.message ? err.message : '未知错误') +
            '<br><br>请确认站点已通过 PHP 服务器访问。<br>' +
            '<a class="admin-btn" href="tournaments.html" style="margin-top:14px">← 返回赛事中心</a></div>';
    }

    function fillMain() {
        $('pf-nick-big').textContent = me.nick || me.username;
        $('pf-user-txt').textContent = me.username;
        $('pf-reg-txt').textContent = me.reg || '—';
        $('pf-contact-txt').textContent = me.contact || '未填写';
        $('pf-role-txt').textContent = me.admin ? '主办方 / 管理员' : '普通玩家';
        $('pf-role-badge').hidden = !me.admin;
        if (me.admin) $('pf-role-badge').textContent = '管理员账号';
        fillWx();

        $('pf-user-now').value = me.username;
        $('pf-nick').value = me.nick || '';
        $('pf-contact').value = me.contact || '';
        $('pf-bt').value = me.battletag || '';
        $('pf-sv').value = me.server || '国服';
        $('pf-user-new').value = '';
        $('pf-user-pwd').value = '';
        $('pf-pass-old').value = '';
        $('pf-pass-new').value = '';
        $('pf-pass-new2').value = '';
        clearMsg('pf-nick-msg', 'pf-user-msg', 'pf-pass-msg');

        // 选手资料（全赛事共用的选手卡素材）
        var pp = me.pp || {};
        ppPhotoData = null; ppClear = false;
        $('pf-pp-age').value = pp.age || '';
        $('pf-pp-best').value = pp.best || '';
        $('pf-pp-motto').value = pp.motto || '';
        ppRenderPhoto(pp.photo || '');
    }

    /* 渲染「选手资料」照片预览（file 为空或已标记删除时显示占位） */
    function ppRenderPhoto(file) {
        var box = $('pf-pp-photo');
        var clr = $('pf-pp-clear');
        if (!box) return;
        if (ppClear) {
            box.innerHTML = '<span class="tg-hint">提交后将删除照片</span>';
            if (clr) clr.hidden = true;
            return;
        }
        if (file) {
            box.innerHTML = '<img src="' + profileMediaUrl(file) + '" alt="选手照片">';
            if (clr) clr.hidden = false;
        } else {
            box.innerHTML = '<span class="tg-hint">尚未上传照片</span>';
            if (clr) clr.hidden = true;
        }
    }

    /** 选图 → 压到 ≤900px 再上传（省流、避免超过接口 2.5MB 上限） */
    function ppPickPhoto() {
        var inp = $('pf-pp-file');
        var box = $('pf-pp-photo');
        if (!inp) return;
        inp.value = '';
        inp.click();
        inp.onchange = function () {
            var f = inp.files && inp.files[0];
            if (!f) return;
            if (!/^image\//.test(f.type)) { toast('请选择图片文件（jpg / png / webp）', true); return; }
            var fr = new FileReader();
            fr.onload = function () {
                var img = new Image();
                img.onload = function () {
                    var max = 900, w = img.width, hh = img.height;
                    if (w > max || hh > max) { var r = Math.min(max / w, max / hh); w = Math.round(w * r); hh = Math.round(hh * r); }
                    var data = fr.result;
                    try {
                        var cv = document.createElement('canvas');
                        cv.width = w; cv.height = hh;
                        cv.getContext('2d').drawImage(img, 0, 0, w, hh);
                        data = cv.toDataURL('image/jpeg', 0.85);
                    } catch (e) { /* 压缩失败就用原图 */ }
                    ppPhotoData = data; ppClear = false;
                    if (box) box.innerHTML = '<img src="' + data + '" alt="选手照片">';
                    var clr = $('pf-pp-clear'); if (clr) clr.hidden = false;
                };
                img.onerror = function () { toast('这张图片无法读取，请换一张', true); };
                img.src = fr.result;
            };
            fr.readAsDataURL(f);
        };
    }

    /* ---------- 保存选手资料（全赛事共用的选手卡素材） ---------- */
    function savePp() {
        var age = $('pf-pp-age').value.trim();
        var best = $('pf-pp-best').value.trim();
        var motto = $('pf-pp-motto').value.trim();
        var body = { age: age, best: best, motto: motto };
        if (ppPhotoData) body.photoData = ppPhotoData;
        else if (ppClear) body.clearPhoto = 1;
        return api('profile_card_save', { method: 'POST', body: body }).then(function (j) {
            toast(j.message || '选手资料已保存');
            return api('profile').then(function (j2) {
                me = j2;
                var pp = me.pp || {};
                ppPhotoData = null; ppClear = false;
                $('pf-pp-age').value = pp.age || '';
                $('pf-pp-best').value = pp.best || '';
                $('pf-pp-motto').value = pp.motto || '';
                ppRenderPhoto(pp.photo || '');
            }).then(function () { return (j.message || '选手资料已保存'); });
        });
    }

    /* ---------- 微信绑定 ---------- */
    /* 面板显隐依赖 js/wx.js 提供的状态（未启用微信登录时整块隐藏） */
    function fillWx() {
        var panel = $('pf-wx-panel');
        if (!panel) return;
        var st = me.wx || {};
        $('pf-wx-txt').textContent = st.bound
            ? ('已绑定微信' + (st.nick ? '（' + st.nick + '）' : ''))
            : '未绑定微信';
        $('pf-wx-sub').textContent = st.bound
            ? ('绑定时间：' + (st.time || '—'))
            : '绑定后可在微信里一键登录，无需记住密码';
        $('pf-wx-bind').hidden = !!st.bound;
        $('pf-wx-unbind').hidden = !st.bound;

        if (window.WX) {
            window.WX.ready(function (s) {
                panel.hidden = !(s.enabled && (s.wechatOnly === false || window.WX.inWx()));
            });
        } else {
            panel.hidden = true;
        }
    }

    function doWxBind() {
        if (window.WX) { window.WX.go('bind', 'profile.html'); return; }
        location.href = 'api/wx_login.php?mode=bind&back=' + encodeURIComponent('profile.html');
    }

    function doWxUnbind() {
        var btn = $('pf-wx-unbind');
        var msg = $('pf-wx-msg');
        if (!window.confirm('解除后该微信将无法一键登录此账号，确定解除绑定吗？')) return;
        msg.textContent = '';
        btn.disabled = true;
        api('wx_unbind', { method: 'POST' }).then(function (j) {
            toast(j.message || '已解除绑定');
            return loadProfile();
        }).catch(function (e) {
            msg.textContent = e.message || '解除失败';
        }).then(function () {
            btn.disabled = false;
        });
    }

    /* 消息助手 */
    function clearMsg() {
        for (var i = 0; i < arguments.length; i++) {
            var m = $(arguments[i]);
            if (m) { m.textContent = ''; m.classList.remove('ok'); }
        }
    }
    function errMsg(id, txt) {
        var m = $(id);
        m.classList.remove('ok');
        m.textContent = txt;
        var e = new Error(txt);
        e.alerted = true;   // 已在表单内展示，不再二次弹出
        throw e;
    }
    function okMsg(id, txt) {
        var m = $(id);
        m.classList.add('ok');
        m.textContent = '✓ ' + txt;
    }

    /* 表单提交通用封装：成功后 resolve(成功文案)；校验失败请在 run 内 errMsg() 抛错 */
    function submit(btnId, msgId, run) {
        var btn = $(btnId);
        btn.disabled = true;
        var m = $(msgId);
        m.textContent = '';
        m.classList.remove('ok');
        Promise.resolve(run()).then(function (okTxt) {
            if (okTxt) okMsg(msgId, okTxt);
            btn.disabled = false;
        }).catch(function (e) {
            if (!(e && e.alerted)) m.textContent = e.message || '保存失败，请重试';
            btn.disabled = false;
        });
    }

    /* ---------- 登录 ---------- */
    function doLogin() {
        var u = $('pf-login-user').value.trim();
        var p = $('pf-login-pass').value;
        var msg = $('pf-login-msg');
        var btn = $('pf-login-submit');
        msg.textContent = '';
        msg.classList.remove('ok');
        if (!u || !p) { msg.textContent = '请输入用户名和密码'; return; }
        btn.disabled = true;
        msg.textContent = '正在登录…';
        api('login', {
            method: 'POST',
            body: { username: u, password: p, remember: !!$('pf-login-remember').checked }
        }).then(function () {
            btn.disabled = false;
            $('pf-login-user').value = '';
            $('pf-login-pass').value = '';
            toast('登录成功');
            if (BACK) { location.replace(BACK); return; }   // 从「我的报名」等页面跳来：登录后回到原页面
            return loadProfile();
        }).catch(function (e) {
            btn.disabled = false;
            msg.textContent = e.message || '登录失败';
        });
    }

    /* ---------- 退出 ---------- */
    function doLogout() {
        var btn = $('pf-logout');
        btn.disabled = true;
        api('logout', { method: 'POST' }).then(function () {
            me = null;
            toast('已退出登录');
            clearMsg('pf-login-msg');
            $('pf-login-submit').disabled = false;
            showOnly('login');
            btn.disabled = false;
        }).catch(function (e) {
            toast(e.message, true);
            btn.disabled = false;
        });
    }

    /* ---------- 保存基本资料 ---------- */
    function saveNick() {
        var nick = $('pf-nick').value.trim();
        var contact = $('pf-contact').value.trim();
        var bt = $('pf-bt').value.trim();
        var sv = $('pf-sv').value;
        if (!nick) errMsg('pf-nick-msg', '昵称不能为空');
        if (nick.length > 20) errMsg('pf-nick-msg', '昵称最多 20 个字符');
        return api('profile_update', {
            method: 'POST',
            body: { nick: nick, contact: contact, bt: bt, sv: sv }
        }).then(function (j) {
            toast(j.message || '资料已更新');
            var syncTxt = btSyncText(j.btSync);      // 战网 ID 已报名赛事的同步结果
            return api('profile').then(function (j2) {
                me = j2;
                $('pf-nick-big').textContent = me.nick || me.username;
                $('pf-contact-txt').textContent = me.contact || '未填写';
            }).then(function () {
                return (j.message || '资料已更新') + syncTxt;
            });
        });
    }

    /** 战网 ID 同步结果文案（后端 profile_update 返回的 btSync） */
    function btSyncText(s) {
        if (!s) return '';
        var up = s.updated || [], sk = s.skipped || [];
        var t = '';
        if (up.length) {
            t += '；战网 ID 已同步到 ' + up.length + ' 场赛事的报名记录（' +
                up.slice(0, 3).join('、') + (up.length > 3 ? (' 等 ' + up.length + ' 场') : '') + '）';
        }
        if (sk.length) {
            t += '；' + sk.length + ' 场未同步：' +
                sk.slice(0, 2).map(function (x) { return (x.event || '') + '（' + (x.reason || '') + '）'; }).join('；') +
                (sk.length > 2 ? ' 等' : '');
        }
        return t;
    }

    /* ---------- 修改登录名 ---------- */
    function saveUsername() {
        var nu = $('pf-user-new').value.trim();
        var pwd = $('pf-user-pwd').value;
        if (!nu) errMsg('pf-user-msg', '请填写新的用户名');
        if (!/^[\p{L}\p{N}_\-]+$/u.test(nu) || nu.length < 2) {
            errMsg('pf-user-msg', '用户名需为 2 个以上字符，仅可包含中英文、数字、下划线与连字符');
        }
        if (!pwd) errMsg('pf-user-msg', '请输入当前密码确认');
        return api('profile_update', {
            method: 'POST',
            body: { username: nu, oldPass: pwd }
        }).then(function (j) {
            toast(j.message || '登录名已更新');
            return api('profile').then(function (j2) {
                me = j2;
                $('pf-user-txt').textContent = me.username;
                $('pf-user-now').value = me.username;
            }).then(function () {
                return j.message + '，下次登录请使用新用户名';
            });
        });
    }

    /* ---------- 修改密码 ---------- */
    function savePassword() {
        var old = $('pf-pass-old').value;
        var n1 = $('pf-pass-new').value;
        var n2 = $('pf-pass-new2').value;
        if (!old) errMsg('pf-pass-msg', '请输入当前密码');
        if (!n1) errMsg('pf-pass-msg', '请输入新密码');
        if (n1.length < 6) errMsg('pf-pass-msg', '新密码至少 6 位');
        if (n1 !== n2) errMsg('pf-pass-msg', '两次输入的新密码不一致');
        return api('profile_update', {
            method: 'POST',
            body: { oldPass: old, newPass: n1 }
        }).then(function (j) {
            toast(j.message || '密码已更新');
            $('pf-pass-old').value = '';
            $('pf-pass-new').value = '';
            $('pf-pass-new2').value = '';
            return j.message || '密码已更新';
        });
    }

    /* ---------- 初始化 ---------- */
    function init() {
        $('pf-login-submit').addEventListener('click', doLogin);
        $('pf-login-pass').addEventListener('keydown', function (e) { if (e.key === 'Enter') doLogin(); });
        $('pf-logout').addEventListener('click', doLogout);
        $('pf-nick-save').addEventListener('click', function () { submit('pf-nick-save', 'pf-nick-msg', saveNick); });
        $('pf-user-save').addEventListener('click', function () { submit('pf-user-save', 'pf-user-msg', saveUsername); });
        $('pf-pass-save').addEventListener('click', function () { submit('pf-pass-save', 'pf-pass-msg', savePassword); });
        if ($('pf-pp-pick')) $('pf-pp-pick').addEventListener('click', ppPickPhoto);
        if ($('pf-pp-clear')) $('pf-pp-clear').addEventListener('click', function () {
            ppClear = true; ppPhotoData = null; ppRenderPhoto('');
        });
        if ($('pf-pp-save')) $('pf-pp-save').addEventListener('click', function () { submit('pf-pp-save', 'pf-pp-msg', savePp); });
        if ($('pf-wx-bind')) $('pf-wx-bind').addEventListener('click', doWxBind);
        if ($('pf-wx-unbind')) $('pf-wx-unbind').addEventListener('click', doWxUnbind);

        loadProfile().catch(loadFail);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
