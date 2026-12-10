/* ============================================================
   账号合并页：选手自助把「另一个账号」并入当前登录账号
   后端：api/tournament.php?action=profile / login / logout / account_merge
   ============================================================ */
(function () {
    'use strict';

    var API = 'api/tournament.php';
    var box = document.getElementById('merge-box');
    if (!box) return;

    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }
    function toast(msg, bad) {
        var t = document.getElementById('toast');
        if (!t) return;
        t.textContent = msg;
        t.className = 'tg-toast show' + (bad ? ' bad' : '');
        t.hidden = false;
        clearTimeout(t._tm);
        t._tm = setTimeout(function () { t.hidden = true; t.className = 'tg-toast'; }, 3200);
    }
    function api(action, opt) {
        opt = opt || {};
        var url = API + '?action=' + action;
        var init = { credentials: 'same-origin', headers: { 'Content-Type': 'application/json' } };
        if (opt.method) init.method = opt.method;
        if (opt.body) init.body = JSON.stringify(opt.body);
        return fetch(url, init).then(function (r) {
            return r.json().catch(function () { return { ok: false, message: '服务器返回异常（HTTP ' + r.status + '）' }; });
        }).then(function (j) {
            if (!j || j.ok !== true) {
                var e = new Error((j && j.message) || '操作失败');
                e.data = j;
                throw e;
            }
            return j;
        });
    }

    function loginCard(tip) {
        box.innerHTML =
            '<div class="merge-card">' +
            '<h3>① 先登录你的账号</h3>' +
            '<p class="merge-notes">合并需要以「你想保留的那个账号」登录后操作：你登录谁，就把另一个账号并进它。</p>' +
            '<div class="merge-field"><label>用户名（或昵称 / 战网 ID）</label>' +
            '<input class="tg-input" id="mg-user" autocomplete="username" style="width:100%"></div>' +
            '<div class="merge-field"><label>密码</label>' +
            '<input class="tg-input" id="mg-pass" type="password" autocomplete="current-password" style="width:100%"></div>' +
            '<label class="merge-check"><input type="checkbox" id="mg-remember" checked>记住我（30 天免登录，微信里更省事）</label>' +
            '<button class="merge-btn" id="mg-login" type="button">登录</button>' +
            '<p class="merge-msg' + (tip && tip.bad ? ' no' : '') + '" id="mg-msg">' + esc(tip ? tip.text : '') + '</p>' +
            '</div>' +
            '<div class="merge-card"><h3>没有账号 / 忘了密码？</h3>' +
            '<p class="merge-notes">· 没账号：去 <a href="tournaments.html">赛事中心</a> 注册，或用微信一键注册；<br>' +
            '· 忘了某个账号的密码：用你还记得的那个账号登录后，在 <a href="profile.html">个人中心</a> 改密码；两个都忘了请联系主办方。</p></div>';

        document.getElementById('mg-login').addEventListener('click', function () {
            var u = (document.getElementById('mg-user').value || '').trim();
            var p = document.getElementById('mg-pass').value || '';
            var rm = document.getElementById('mg-remember').checked;
            if (!u || !p) { toast('请填写用户名和密码', true); return; }
            var btn = this;
            btn.disabled = true;
            api('login', { method: 'POST', body: { username: u, password: p, remember: rm } })
                .then(function (j) { toast(j.message || '登录成功'); return load(); })
                .catch(function (e) { loginCard({ text: e.message, bad: true }); })
                .then(function () { btn.disabled = false; });
        });
        document.getElementById('mg-pass').addEventListener('keydown', function (e) {
            if (e.key === 'Enter') document.getElementById('mg-login').click();
        });
    }

    function meCard(me) {
        var wxTxt = me.wx && (me.wx.bound ? '已绑定微信' : '未绑定微信');
        return '<div class="merge-card"><h3>② 当前登录的账号（会保留）</h3>' +
            '<div class="merge-me">' +
            '<span>昵称：<b>' + esc(me.nick) + '</b></span>' +
            '<span>用户名：<b>' + esc(me.username) + '</b></span>' +
            '<span class="merge-tag' + (me.wx && me.wx.bound ? '' : ' grey') + '">' + esc(wxTxt) + '</span>' +
            (me.admin ? '<span class="merge-tag">主办方账号</span>' : '') +
            '</div>' +
            '<p class="merge-notes" style="margin-top:10px">合并后：另一个账号的<b>报名、对阵、比分记录</b>会转到这个账号名下，' +
            '它如果绑过微信也会一并转过来；<b>另一个账号将无法再登录</b>。</p>' +
            '</div>';
    }

    function mergeCard(me) {
        return '<div class="merge-card"><h3>③ 填入「要合并掉」的另一个账号</h3>' +
            '<p class="merge-notes">需要输入那个账号的<b>密码</b>来证明是你本人的（这是为了防止误并别人的账号）。</p>' +
            '<div class="merge-field"><label>另一个账号：用户名 / 昵称 / 战网 ID（任填其一）</label>' +
            '<input class="tg-input" id="mg-other" placeholder="例如：玩家昵称#12345 或 your_username" style="width:100%"></div>' +
            '<div class="merge-field"><label>该账号的密码</label>' +
            '<input class="tg-input" id="mg-other-pass" type="password" autocomplete="off" style="width:100%"></div>' +
            '<label class="merge-check"><input type="checkbox" id="mg-confirm">' +
            '<span>我确认这两个账号都是<b>我本人</b>的，并理解合并后「另一个账号」无法再登录、该账号的报名与比赛记录会转到当前账号名下。</span></label>' +
            '<button class="merge-btn" id="mg-do" type="button">确认合并</button>' +
            '<p class="merge-msg" id="mg-result"></p>' +
            '</div>' +
            '<div class="merge-card"><h3>合并后要做什么</h3>' +
            '<p class="merge-notes">· 用当前这个账号登录即可，原来另一个账号的报名和比赛都会挂在它下面（不需要重新报名）；<br>' +
            '· 有正在进行 / 待上报的比赛，去 <a href="tournament.html">赛事详情 → 我的比赛</a> 继续操作；<br>' +
            '· 对阵图里的名字以<b>战网 ID</b>显示，合并后不会再出现两个你。</p></div>';
    }

    function load() {
        api('profile', { method: 'GET' })
            .then(function (me) {
                box.innerHTML = meCard(me) + mergeCard(me);
                document.getElementById('mg-do').addEventListener('click', function () {
                    var other = (document.getElementById('mg-other').value || '').trim();
                    var pwd = document.getElementById('mg-other-pass').value || '';
                    var ok = document.getElementById('mg-confirm').checked;
                    var res = document.getElementById('mg-result');
                    var btn = this;
                    if (!other || !pwd) { res.className = 'merge-msg no'; res.textContent = '请填写另一个账号和它的密码'; return; }
                    if (!ok) { res.className = 'merge-msg no'; res.textContent = '请先勾选确认后再合并'; return; }
                    btn.disabled = true;
                    res.className = 'merge-msg';
                    res.textContent = '正在合并，请稍候…';
                    api('account_merge', { method: 'POST', body: { username: other, password: pwd, confirm: true } })
                        .then(function (j) {
                            res.className = 'merge-msg ok';
                            res.innerHTML = '✅ ' + esc(j.message) + '<br>可以刷新 <a href="tournament.html">赛事详情</a> / <a href="battle.html">我的比赛</a> 查看。';
                            toast('合并完成');
                            setTimeout(function () { load(); }, 1500);
                        })
                        .catch(function (e) {
                            res.className = 'merge-msg no';
                            res.textContent = e.message;
                        })
                        .then(function () { btn.disabled = false; });
                });
            })
            .catch(function () { loginCard(); });
    }

    load();
})();
