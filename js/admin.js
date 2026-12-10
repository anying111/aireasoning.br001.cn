/* ============================================================
   投票管理后台逻辑 —— 登录 / 实时得分榜 / 导出 / 合并更新排名
   制作者：大神丨啤酒屋南曦
   ============================================================ */
(function () {
    'use strict';

    var API = 'api/admin.php';
    var cards = [];
    var state = { q: '', cls: '', sortKey: 'finalScore', sortDir: -1 };

    var els = {
        loginBox: document.getElementById('login-box'),
        pwd: document.getElementById('admin-pwd'),
        loginBtn: document.getElementById('admin-login-btn'),
        loginMsg: document.getElementById('login-msg'),
        main: document.getElementById('admin-main'),
        alert: document.getElementById('admin-alert'),
        stTotal: document.getElementById('st-total'),
        stVotes: document.getElementById('st-votes'),
        stVoters: document.getElementById('st-voters'),
        stCards: document.getElementById('st-cards'),
        search: document.getElementById('admin-search'),
        classSel: document.getElementById('admin-class'),
        tbody: document.getElementById('admin-tbody'),
        info: document.getElementById('admin-info'),
        preview: document.getElementById('preview-box'),
    };

    function esc(s) { return HSData.esc(s); }

    function showAlert(msg, type) {
        els.alert.innerHTML = msg;
        els.alert.className = 'admin-alert ' + (type || 'info');
    }

    function clearAlert() { els.alert.innerHTML = ''; }

    function apiReq(action, body) {
        var opts = { headers: { 'Accept': 'application/json' } };
        if (body !== undefined) {
            opts.method = 'POST';
            opts.headers['Content-Type'] = 'application/json';
            opts.body = JSON.stringify(body);
        }
        return fetch(API + '?action=' + action, opts).then(function (r) {
            if (action === 'export') return r;
            return r.json().then(function (j) {
                if (!j || j.ok !== true) {
                    var err = new Error((j && j.message) || '请求失败');
                    err.status = r.status;
                    throw err;
                }
                return j;
            });
        });
    }

    // ---------- 登录 ----------
    els.loginBtn.addEventListener('click', doLogin);
    els.pwd.addEventListener('keydown', function (e) { if (e.key === 'Enter') doLogin(); });

    function doLogin() {
        var pwd = els.pwd.value;
        if (!pwd) { els.loginMsg.textContent = '请输入密码'; return; }
        els.loginBtn.disabled = true;
        els.loginMsg.textContent = '登录中…';
        apiReq('login', { password: pwd }).then(function () {
            els.loginMsg.textContent = '';
            els.loginBox.hidden = true;
            els.main.hidden = false;
            return load();
        }).catch(function (err) {
            els.loginMsg.textContent = err.message;
            els.loginBtn.disabled = false;
        });
    }

    // ---------- 加载得分榜 ----------
    function load() {
        return apiReq('stats').then(function (j) {
            cards = j.cards;
            els.stTotal.textContent = j.summary.total;
            els.stVotes.textContent = j.summary.totalVotes;
            els.stVoters.textContent = j.summary.voters;
            els.stCards.textContent = j.summary.votedCards;
            renderClassFilter();
            render();
        });
    }

    function renderClassFilter() {
        var classes = [...new Set(cards.map(function (c) { return c.class; }))].sort(function (a, b) {
            return a.localeCompare(b, 'zh');
        });
        els.classSel.innerHTML = '<option value="">全部职业</option>' + classes.map(function (c) {
            return '<option value="' + esc(c) + '">' + esc(c) + '</option>';
        }).join('');
    }

    function filtered() {
        var q = state.q;
        return cards.filter(function (c) {
            if (state.cls && c.class !== state.cls) return false;
            if (q && c.name.indexOf(q) === -1) return false;
            return true;
        });
    }

    function render() {
        var list = filtered().slice().sort(function (a, b) {
            var va = a[state.sortKey], vb = b[state.sortKey];
            if (typeof va === 'string') return va.localeCompare(vb, 'zh') * state.sortDir;
            return (va - vb) * state.sortDir;
        });
        els.tbody.innerHTML = list.map(function (c, i) {
            return '<tr>' +
                '<td class="num rk">' + (i + 1) + '</td>' +
                '<td><b>' + esc(c.name) + '</b></td>' +
                '<td>' + esc(c.class || '—') + '</td>' +
                '<td class="num">' + c.cost + '</td>' +
                '<td class="num">' + c.totalScore + '</td>' +
                '<td class="num ' + (c.voteScore > 0 ? 'pos' : '') + '">' + (c.voteScore ? '+' + c.voteScore : '—') + '</td>' +
                '<td class="num">' + (c.voters || '—') + '</td>' +
                '<td class="num tot">' + c.finalScore.toFixed(1) + '</td>' +
                '</tr>';
        }).join('');
        els.info.textContent = '共 ' + list.length + ' 张 · 总得分 = 基础分 + 社区加分（实时）';
    }

    els.search.addEventListener('input', function () {
        state.q = this.value.trim();
        render();
    });
    els.classSel.addEventListener('change', function () {
        state.cls = this.value;
        render();
    });
    els.tbody.closest('table').querySelectorAll('th[data-key]').forEach(function (th) {
        th.addEventListener('click', function () {
            var key = this.dataset.key;
            if (state.sortKey === key) state.sortDir = -state.sortDir;
            else {
                state.sortKey = key;
                state.sortDir = key === 'name' || key === 'class' ? 1 : -1;
            }
            render();
        });
    });

    // ---------- 刷新 ----------
    document.getElementById('refresh-btn').addEventListener('click', function () {
        load().then(function () { showAlert('已刷新 ✓'); });
    });

    // ---------- 导出 CSV ----------
    document.getElementById('export-btn').addEventListener('click', function () {
        window.location = API + '?action=export';
    });

    // ---------- 预览合并 ----------
    document.getElementById('preview-btn').addEventListener('click', function () {
        var btn = this;
        btn.disabled = true;
        showAlert('正在计算合并后的排名变化…');
        apiReq('preview', {}).then(function (j) {
            btn.disabled = false;
            clearAlert();
            renderPreview(j);
        }).catch(function (err) {
            btn.disabled = false;
            showAlert(err.message, 'err');
        });
    });

    function renderPreview(j) {
        var html = '<h4 class="admin-preview-title">合并投票分后的排名变化（未写入）</h4>';
        html += '<p class="admin-preview-sub">将把 ' + j.summary.totalVotes + ' 票并入对应卡牌基础分，涉及 ' + j.changedCount + ' 张卡牌排名变化。</p>';
        if (j.changes.length) {
            html += '<p class="admin-preview-sub">排名上升前 ' + Math.min(10, j.changes.filter(function (c) { return c.delta < 0; }).length) + ' 名：</p>';
            html += '<table class="data-table admin-preview-table"><thead><tr><th>卡牌</th><th class="num">票数</th><th class="num">合并前</th><th class="num">合并后</th><th class="num">变化</th></tr></thead><tbody>';
            j.changes.slice(0, 20).forEach(function (c) {
                html += '<tr><td><b>' + esc(c.name) + '</b></td>' +
                    '<td class="num pos">+' + c.voteScore + '</td>' +
                    '<td class="num">' + c.rankBefore + '</td>' +
                    '<td class="num">' + c.rankAfter + '</td>' +
                    '<td class="num ' + (c.delta < 0 ? 'pos' : 'neg') + '">' + (c.delta < 0 ? '↑ ' + (-c.delta) : '↓ ' + c.delta) + '</td></tr>';
            });
            html += '</tbody></table>';
        } else {
            html += '<p class="admin-preview-sub">没有排名变化（投票卡牌较多或票数较少）。</p>';
        }
        els.preview.innerHTML = html;
        els.preview.hidden = false;
    }

    // ---------- 合并投票分 → 更新排名 ----------
    document.getElementById('merge-btn').addEventListener('click', function () {
        var btn = this;
        if (!confirm('确定要把当前所有社区投票分合并进基础分，并重新生成排名数据吗？\n\n合并后投票会被清空（原数据自动备份为 votes-backup-*.json）。')) return;
        btn.disabled = true;
        showAlert('正在合并并更新排名…');
        apiReq('merge', {}).then(function (j) {
            btn.disabled = false;
            els.preview.hidden = true;
            showAlert(j.message, 'ok');
            return load();
        }).catch(function (err) {
            btn.disabled = false;
            showAlert(err.message, 'err');
        });
    });

    // ---------- 清空投票 ----------
    document.getElementById('reset-btn').addEventListener('click', function () {
        var btn = this;
        if (!confirm('确定要清空全部投票记录吗？\n\n原数据会自动备份为 votes-backup-*.json。')) return;
        btn.disabled = true;
        apiReq('reset', {}).then(function (j) {
            btn.disabled = false;
            showAlert(j.message, 'ok');
            return load();
        }).catch(function (err) {
            btn.disabled = false;
            showAlert(err.message, 'err');
        });
    });

    // ---------- 退出 ----------
    document.getElementById('logout-btn').addEventListener('click', function () {
        apiReq('logout', {}).then(function () {
            els.main.hidden = true;
            els.loginBox.hidden = false;
            els.pwd.value = '';
            els.loginMsg.textContent = '已退出登录';
            els.pwd.focus();
        });
    });

    // ---------- 初始化：检查是否已登录（可选） ----------
    apiReq('stats').then(function () {
        els.loginBox.hidden = true;
        els.main.hidden = false;
        return load();
    }).catch(function (err) {
        if (err.status === 401) return;
        els.loginMsg.textContent = err.message;
    });
})();
