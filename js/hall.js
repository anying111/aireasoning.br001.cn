/* ============================================================
   名人堂脚本 —— 数据渲染 + 用户申请入堂 + 管理员管理面板
   数据源：api/hall.php（list / me / apply / admin_list / save_master / ...）
   ============================================================ */
(function () {
    'use strict';

    var API = 'api/hall.php';
    var me = { uid: null, admin: false, myPending: 0 };
    var data = { masters: [], gzh: [] };

    function $(id) { return document.getElementById(id); }
    function qs(sel, root) { return (root || document).querySelector(sel); }
    function qsa(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
    function esc(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;')
            .replace(/\r?\n/g, '<br>');
    }
    function escAttr(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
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
            return r.text().then(function (txt) {
                var j = null;
                try { j = JSON.parse(txt); } catch (e) { /* ignore */ }
                if (!j || typeof j !== 'object') {
                    var bad = new Error('接口返回异常（HTTP ' + r.status + '）：' + txt.slice(0, 120));
                    throw bad;
                }
                if (!j.ok) { var e2 = new Error(j.message || '请求失败'); e2.status = r.status; throw e2; }
                return j;
            });
        });
    }

    /* ================= 公开渲染 ================= */

    function streamHtml(s) {
        s = s || {};
        if (s.url) {
            return '<a class="h-stream ' + escAttr(s.type || 'live') + '" href="' + escAttr(s.url) +
                '" target="_blank" rel="noopener noreferrer"><span class="pdot"></span>' + esc(s.text || '进入直播间') + '</a>';
        }
        return '<span class="h-stream off"><span class="pdot"></span>' + esc(s.text || '暂未公开直播') + '</span>';
    }

    function footHtml(m) { return '<div class="hall-foot">' + streamHtml(m.stream) + adminToolsHtml(m) + '</div>'; }

    /* 管理员视角的小工具按钮（非管理员不渲染） */
    function adminToolsHtml(m) {
        if (!me.admin) return '';
        return '<span class="hall-admin-tools">' +
            '<button type="button" class="hall-mini-btn" data-edit="' + m.id + '">编辑</button>' +
            '<button type="button" class="hall-mini-btn danger" data-del="' + m.id + '">删除</button>' +
            '</span>';
    }

    function masterHtml(m) {
        var meta = (m.sig ? '<p class="hall-sig">' + esc(m.sig) + '</p>' : '') +
            (m.bio ? '<p class="hall-bio">' + esc(m.bio) + '</p>' : '');
        if (m.layout === 'photo') {
            return '<article class="hall-card hall-feature hall-photo-card">' +
                '<img loading="lazy" class="hall-photo-bg" src="' + escAttr(m.avatar) + '" alt="" aria-hidden="true">' +
                '<div class="hall-photo-mask" aria-hidden="true"></div>' +
                '<div class="hall-photo-body"><div class="hall-photo-left"><div class="hall-photo-text">' +
                '<h2 class="hall-name">' + esc(m.name) + '</h2>' + meta + footHtml(m) +
                '</div></div><div class="hall-photo-right">' +
                '<img loading="lazy" class="hall-photo-fg" src="' + escAttr(m.avatar) + '" alt="' + escAttr(m.name) + '">' +
                '</div></div><span class="hall-tag">' + esc(m.tag) + '</span></article>';
        }
        if (m.layout === 'feature' || m.layout === 'quote') {
            var right;
            if (m.layout === 'quote') {
                right = '<div class="hall-quote" aria-hidden="true">' +
                    '<span class="hall-quote-ico">' + esc(m.quoteIco || '💬') + '</span>' +
                    '<span class="hall-quote-txt">' + esc(m.quote) + '</span></div>';
            } else {
                right = '<img loading="lazy" class="hall-emblem-img" src="' + escAttr(m.avatar) + '" alt="' + escAttr(m.name) + '">';
            }
            return '<article class="hall-card hall-feature">' +
                '<span class="hall-tag">' + esc(m.tag) + '</span>' +
                '<div class="hall-feat-body"><div class="hall-feat-main">' +
                '<h2 class="hall-name">' + esc(m.name) + '</h2>' + meta + footHtml(m) +
                '</div>' + right + '</div></article>';
        }
        return '<article class="hall-card">' +
            '<span class="hall-tag">' + esc(m.tag) + '</span>' +
            '<h2 class="hall-name">' + esc(m.name) + '</h2>' + meta + footHtml(m) +
            '</article>';
    }

    function gzhHtml(g) {
        var tools = '';
        if (me.admin) {
            tools = '<span class="hall-admin-tools">' +
                '<button type="button" class="hall-mini-btn" data-gedit="' + g.id + '">编辑</button>' +
                '<button type="button" class="hall-mini-btn danger" data-gdel="' + g.id + '">删除</button></span>';
        }
        var ico = g.avatar
            ? '<img loading="lazy" class="hall-icobox app-icon gzh-icon" src="' + escAttr(g.avatar) + '" alt="' + escAttr(g.name) + ' 头像">'
            : '<span class="hall-icobox app-icon gzh-icon hall-ico-text">📢</span>';
        return '<div class="hall-block-card">' + ico +
            '<div class="hall-meta"><h3>' + esc(g.name) + '<span class="sub-name">微信公众号</span></h3>' +
            '<p>' + esc(g.desc) + '</p></div>' +
            '<span class="hall-tagline">' + esc(g.tagline || '') + tools + '</span></div>';
    }

    function render() {
        var mBox = $('hall-masters');
        var gBox = $('hall-gzh');
        mBox.innerHTML = (data.masters || []).map(masterHtml).join('');
        gBox.innerHTML = (data.gzh || []).length
            ? (data.gzh).map(gzhHtml).join('')
            : '<div class="hall-block-card"><div class="hall-meta"><p>暂无推荐公众号。</p></div></div>';
        if (me.admin) bindCardAdmin();
    }

    /* ================= 申请入堂 ================= */

    function openApply() {
        if (!me.uid) { toast('请先到「赛事中心 / 个人中心」登录账号后再申请', true); return; }
        if (me.myPending) { toast('你已有一条待审核的申请，请耐心等待', true); return; }
        ['hp-name', 'hp-tag', 'hp-sig', 'hp-bio', 'hp-url', 'hp-msg'].forEach(function (id) { var e = $(id); if (e) e.value = ''; });
        $('hp-avatar').value = '';
        $('hp-avatar-data').value = '';
        $('apply-modal').hidden = false;
    }

    function pickFile(inputId, dataId, cb) {
        var input = $(inputId);
        var file = input.files && input.files[0];
        if (!file) return;
        if (!/^image\/(png|jpe?g|webp)$/i.test(file.type)) { toast('仅支持 jpg / png / webp 图片', true); return; }
        if (file.size > 2 * 1024 * 1024) { toast('图片请小于 2MB', true); return; }
        var fr = new FileReader();
        fr.onload = function () {
            $(dataId).value = fr.result;
            if (cb) cb(file.name);
        };
        fr.readAsDataURL(file);
    }

    function submitApply() {
        var msg = $('hp-msg');
        msg.textContent = '';
        var name = $('hp-name').value.trim();
        if (name.length < 2) { msg.textContent = '请填写名称（2 个以上字符）'; return; }
        if (!$('hp-tag').value.trim()) { msg.textContent = '请填写标签（如：⚔️ 某某战队队长）'; return; }
        if (!$('hp-sig').value.trim() && !$('hp-bio').value.trim()) { msg.textContent = '宣言与简介至少填写一项'; return; }
        msg.textContent = '正在提交…';
        api('apply', {
            method: 'POST',
            body: {
                name: name,
                tag: $('hp-tag').value.trim(),
                sig: $('hp-sig').value.trim(),
                bio: $('hp-bio').value.trim(),
                streamUrl: $('hp-url').value.trim(),
                avatar: $('hp-avatar-data').value
            }
        }).then(function (j) {
            $('apply-modal').hidden = true;
            me.myPending = 1;
            toast(j.message || '申请已提交');
        }).catch(function (e) { msg.textContent = e.message; });
    }

    /* ================= 管理面板 ================= */

    var apps = [];
    var adminTab = 'apps';
    var mFormId = 0;   // >0 编辑，0 新增
    var gFormId = 0;

    function openAdmin() {
        adminTab = 'apps';
        switchAdminTab('apps');
        $('admin-modal').hidden = false;
        loadAdmin();
    }

    function loadAdmin() {
        api('admin_list').then(function (j) {
            apps = j.applications || [];
            data.masters = j.masters || [];
            data.gzh = j.gzh || [];
            renderAdmin();
            render();          // 同步页面（管理员工具按钮）
        }).catch(function (e) { toast(e.message, true); });
    }

    function switchAdminTab(tab) {
        adminTab = tab;
        qsa('#admin-tabs .tg-tab').forEach(function (b) {
            b.classList.toggle('on', b.getAttribute('data-tab') === tab);
        });
        $('adm-apps').hidden = tab !== 'apps';
        $('adm-masters').hidden = tab !== 'masters';
        $('adm-gzh').hidden = tab !== 'gzh';
    }

    function renderAdmin() {
        /* 申请审核 */
        $('adm-apps').innerHTML = apps.length
            ? apps.map(function (a) {
                return '<div class="adm-item">' +
                    '<div class="adm-head"><b>' + esc(a.name) + '</b>' +
                    '<span class="adm-sub">' + esc(a.tag) + (a.uname ? ' · 申请人：' + esc(a.uname) : '') + '</span></div>' +
                    (a.sig ? '<p class="adm-line">宣言：' + esc(a.sig) + '</p>' : '') +
                    (a.bio ? '<p class="adm-line">简介：' + esc(a.bio) + '</p>' : '') +
                    (a.streamUrl ? '<p class="adm-line">直播：' + esc(a.streamUrl) + '</p>' : '') +
                    (a.avatar ? '<img class="adm-ava" src="' + escAttr(a.avatar) + '" alt="">' : '') +
                    '<div class="adm-actions">' +
                    '<button type="button" class="admin-btn primary" data-approve="' + a.id + '">通过</button>' +
                    '<button type="button" class="admin-btn ghost" data-reject="' + a.id + '">驳回</button></div></div>';
            }).join('')
            : '<p class="tg-hint">暂无待审核的申请。</p>';

        /* 申请审核：通过 / 驳回（列表每次重绘都重新绑定，避免点了没反应） */
        qsa('[data-approve], [data-reject]', $('adm-apps')).forEach(function (b) {
            b.addEventListener('click', function () {
                var isApprove = b.hasAttribute('data-approve');
                var id = parseInt(b.getAttribute(isApprove ? 'data-approve' : 'data-reject'), 10);
                if (!id) return;
                if (!window.confirm(isApprove ? '通过该申请？通过后该选手将展示在名人堂页面。' : '确定驳回该申请？')) return;
                b.disabled = true;
                api(isApprove ? 'approve' : 'reject', { method: 'POST', body: { id: id } })
                    .then(function (j) {
                        toast(j.message || (isApprove ? '已通过' : '已驳回'));
                        return loadAdmin();          // 刷新申请列表 + 首页名人堂展示
                    })
                    .catch(function (e) { toast(e.message, true); b.disabled = false; });
            });
        });

        /* 大神条目 */
        if (adminTab === 'masters' && $('adm-masters').dataset.mode !== 'form') renderMasterList();

        /* 公众号 */
        if (adminTab === 'gzh' && $('adm-gzh').dataset.mode !== 'form') renderGzhList();
    }

    function renderMasterList() {
        var box = $('adm-masters');
        box.dataset.mode = 'list';
        box.innerHTML = '<div class="adm-top"><button type="button" class="admin-btn primary" id="adm-m-add">＋ 新增大神</button></div>' +
            (data.masters || []).map(function (m) {
                return '<div class="adm-item"><div class="adm-head"><b>' + esc(m.name) + '</b>' +
                    '<span class="adm-sub">' + esc(m.tag) + ' · ' + esc(m.layout) + '</span></div>' +
                    '<div class="adm-actions">' +
                    '<button type="button" class="admin-btn" data-medit="' + m.id + '">编辑</button>' +
                    '<button type="button" class="admin-btn ghost" data-mdel="' + m.id + '">删除</button></div></div>';
            }).join('');
        $('adm-m-add').addEventListener('click', function () { showMasterForm(0); });
        qsa('[data-medit]', box).forEach(function (b) {
            b.addEventListener('click', function () { showMasterForm(parseInt(b.getAttribute('data-medit'), 10)); });
        });
        qsa('[data-mdel]', box).forEach(function (b) {
            b.addEventListener('click', function () {
                if (!window.confirm('确定删除该条目？')) return;
                api('del_master', { method: 'POST', body: { id: parseInt(b.getAttribute('data-mdel'), 10) } })
                    .then(loadAdmin).catch(function (e) { toast(e.message, true); });
            });
        });
    }

    function streamTextOf(s) { return s && s.url ? (s.text || '') : (s && s.text !== '暂未公开直播' ? (s.text || '') : ''); }

    function showMasterForm(id) {
        mFormId = id;
        var m = null;
        if (id) m = (data.masters || []).filter(function (x) { return x.id === id; })[0] || null;
        var box = $('adm-masters');
        box.dataset.mode = 'form';
        box.innerHTML =
            '<div class="adm-top"><b>' + (id ? '编辑：' + esc(m ? m.name : '') : '新增大神') + '</b>' +
            '<button type="button" class="admin-btn ghost" id="adm-m-back">返回列表</button></div>' +
            mfField('名称 *', 'mf-name', m ? m.name : '', 30) +
            mfField('标签（如：⚔️ 清风渡月队长）', 'mf-tag', m ? m.tag : '', 40) +
            mfField('宣言（一句话金句，可空）', 'mf-sig', m ? m.sig : '', 60) +
            '<div class="tg-field"><label>简介</label><textarea class="tg-textarea" id="mf-bio" rows="3">' + escAttr(m ? m.bio : '') + '</textarea></div>' +
            '<div class="tg-row"><div class="grow"><div class="tg-field"><label>展示样式</label><select class="tg-input" id="mf-layout">' +
            ['card|普通卡片', 'feature|图文通栏（右侧图）', 'photo|照片大卡（整图铺底）', 'quote|通栏金句'].map(function (o) {
                var p = o.split('|'), v = p[0], t = p[1];
                return '<option value="' + v + '"' + (m && m.layout === v ? ' selected' : '') + '>' + t + '</option>';
            }).join('') + '</select></div></div>' +
            '<div class="grow"><div class="tg-field"><label>金句（样式=通栏金句时显示）</label><input class="tg-input" id="mf-quote" value="' + escAttr(m ? m.quote : '') + '"></div></div>' +
            '<div class="grow"><div class="tg-field"><label>金句图标</label><input class="tg-input" id="mf-quoteico" value="' + escAttr(m ? m.quoteIco : '') + '" placeholder="🧀"></div></div></div>' +
            '<div class="tg-field"><label>直播 / 主页链接（留空 = 暂未公开）</label><input class="tg-input" id="mf-url" value="' + escAttr(m && m.stream ? m.stream.url : '') + '"></div>' +
            '<div class="tg-field"><label>直播按钮文字（可空）</label><input class="tg-input" id="mf-urltxt" value="' + escAttr(m ? streamTextOf(m.stream) : '') + '"></div>' +
            '<div class="tg-field"><label>头像 / 图片（jpg/png/webp，≤2MB' + (m && m.avatar ? '，不选则保留原图' : '') + '）</label>' +
            '<input type="file" class="tg-input" id="mf-avatar" accept="image/*"><input type="hidden" id="mf-avatar-data"></div>' +
            '<div class="pf-form-foot"><button type="button" class="admin-btn primary" id="mf-save">保 存</button>' +
            '<p class="tg-msg" id="mf-msg"></p></div>';

        $('adm-m-back').addEventListener('click', renderMasterList);
        $('mf-avatar').addEventListener('change', function () {
            pickFile('mf-avatar', 'mf-avatar-data');
        });
        $('mf-save').addEventListener('click', function () {
            var msg = $('mf-msg');
            msg.textContent = '';
            var name = $('mf-name').value.trim();
            if (name.length < 2) { msg.textContent = '请填写名称（2 个以上字符）'; return; }
            var body = {
                id: mFormId || undefined,
                name: name,
                tag: $('mf-tag').value.trim(),
                sig: $('mf-sig').value.trim(),
                bio: $('mf-bio').value,
                layout: $('mf-layout').value,
                quote: $('mf-quote').value,
                quoteIco: $('mf-quoteico').value,
                streamUrl: $('mf-url').value.trim(),
                streamText: $('mf-urltxt').value.trim()
            };
            var av = $('mf-avatar-data').value;
            if (av) body.avatar = av;
            api('save_master', { method: 'POST', body: body })
                .then(function (j) {
                    data.masters = j.masters || data.masters;
                    toast(j.message || '已保存');
                    render();
                    renderMasterList();
                })
                .catch(function (e) { msg.textContent = e.message; });
        });
    }

    function mfField(label, id, val) {
        return '<div class="tg-field"><label>' + label + '</label>' +
            '<input class="tg-input" id="' + id + '" value="' + escAttr(val || '') + '"></div>';
    }

    function renderGzhList() {
        var box = $('adm-gzh');
        box.dataset.mode = 'list';
        box.innerHTML = '<div class="adm-top"><button type="button" class="admin-btn primary" id="adm-g-add">＋ 新增公众号</button></div>' +
            (data.gzh || []).map(function (g) {
                return '<div class="adm-item"><div class="adm-head"><b>' + esc(g.name) + '</b></div>' +
                    (g.desc ? '<p class="adm-line">' + esc(g.desc) + '</p>' : '') +
                    '<div class="adm-actions">' +
                    '<button type="button" class="admin-btn" data-gedit="' + g.id + '">编辑</button>' +
                    '<button type="button" class="admin-btn ghost" data-gdel="' + g.id + '">删除</button></div></div>';
            }).join('');
        $('adm-g-add').addEventListener('click', function () { showGzhForm(0); });
        qsa('[data-gedit]', box).forEach(function (b) {
            b.addEventListener('click', function () {
                showGzhForm(parseInt(b.getAttribute('data-gedit'), 10));
            });
        });
        qsa('[data-gdel]', box).forEach(function (b) {
            b.addEventListener('click', function () {
                if (!window.confirm('确定删除该公众号？')) return;
                api('del_gzh', { method: 'POST', body: { id: parseInt(b.getAttribute('data-gdel'), 10) } })
                    .then(loadAdmin).catch(function (e) { toast(e.message, true); });
            });
        });
    }

    function showGzhForm(id) {
        gFormId = id;
        var g = null;
        if (id) g = (data.gzh || []).filter(function (x) { return x.id === id; })[0] || null;
        var box = $('adm-gzh');
        box.dataset.mode = 'form';
        box.innerHTML =
            '<div class="adm-top"><b>' + (id ? '编辑：' + esc(g ? g.name : '') : '新增公众号') + '</b>' +
            '<button type="button" class="admin-btn ghost" id="adm-g-back">返回列表</button></div>' +
            mfField('公众号名称 *', 'gf-name', g ? g.name : '', 30) +
            '<div class="tg-field"><label>简介</label><textarea class="tg-textarea" id="gf-desc" rows="3">' + escAttr(g ? g.desc : '') + '</textarea></div>' +
            mfField('角标文字（如：🔍 微信搜索「××」即可关注）', 'gf-tagline', g ? g.tagline : '', 100) +
            '<div class="tg-field"><label>头像（不选则保留原图）</label>' +
            '<input type="file" class="tg-input" id="gf-avatar" accept="image/*"><input type="hidden" id="gf-avatar-data"></div>' +
            '<div class="pf-form-foot"><button type="button" class="admin-btn primary" id="gf-save">保 存</button>' +
            '<p class="tg-msg" id="gf-msg"></p></div>';

        $('adm-g-back').addEventListener('click', renderGzhList);
        $('gf-avatar').addEventListener('change', function () { pickFile('gf-avatar', 'gf-avatar-data'); });
        $('gf-save').addEventListener('click', function () {
            var msg = $('gf-msg');
            msg.textContent = '';
            if (!$('gf-name').value.trim()) { msg.textContent = '请填写公众号名称'; return; }
            var body = {
                id: gFormId || undefined,
                name: $('gf-name').value.trim(),
                desc: $('gf-desc').value,
                tagline: $('gf-tagline').value.trim()
            };
            var av = $('gf-avatar-data').value;
            if (av) body.avatar = av;
            api('save_gzh', { method: 'POST', body: body })
                .then(function (j) {
                    data.gzh = j.gzh || data.gzh;
                    toast(j.message || '已保存');
                    render();
                    renderGzhList();
                })
                .catch(function (e) { msg.textContent = e.message; });
        });
    }

    function bindCardAdmin() {
        qsa('[data-edit]').forEach(function (b) {
            b.addEventListener('click', function () {
                switchAdminTab('masters');
                $('admin-modal').hidden = false;
                loadAdmin();
                setTimeout(function () { showMasterForm(parseInt(b.getAttribute('data-edit'), 10)); }, 60);
            });
        });
        qsa('[data-del]').forEach(function (b) {
            b.addEventListener('click', function () {
                if (!window.confirm('确定删除该条目？')) return;
                api('del_master', { method: 'POST', body: { id: parseInt(b.getAttribute('data-del'), 10) } })
                    .then(loadAdmin).catch(function (e) { toast(e.message, true); });
            });
        });
        qsa('[data-gedit]').forEach(function (b) {
            b.addEventListener('click', function () {
                switchAdminTab('gzh');
                $('admin-modal').hidden = false;
                loadAdmin();
                setTimeout(function () { showGzhForm(parseInt(b.getAttribute('data-gedit'), 10)); }, 60);
            });
        });
        qsa('[data-gdel]').forEach(function (b) {
            b.addEventListener('click', function () {
                if (!window.confirm('确定删除该公众号？')) return;
                api('del_gzh', { method: 'POST', body: { id: parseInt(b.getAttribute('data-gdel'), 10) } })
                    .then(loadAdmin).catch(function (e) { toast(e.message, true); });
            });
        });
    }

    /* ================= 初始化 ================= */

    function bindModalClose() {
        qsa('[data-close]').forEach(function (el) {
            el.addEventListener('click', function () { $(el.getAttribute('data-close')).hidden = true; });
        });
    }

    function init() {
        bindModalClose();
        $('hall-apply-btn').addEventListener('click', openApply);
        $('hall-admin-btn').addEventListener('click', openAdmin);
        $('hp-submit').addEventListener('click', submitApply);
        $('hp-avatar').addEventListener('change', function () { pickFile('hp-avatar', 'hp-avatar-data'); });
        qsa('#admin-tabs .tg-tab').forEach(function (b) {
            b.addEventListener('click', function () { switchAdminTab(b.getAttribute('data-tab')); });
        });

        api('list').then(function (j) {
            data.masters = j.masters || [];
            data.gzh = j.gzh || [];
            return api('me');
        }).then(function (j) {
            me = { uid: j.uid || null, admin: !!j.admin, myPending: j.myPending || 0 };
            $('hall-admin-btn').hidden = !me.admin;
            $('hall-apply-btn').textContent = me.myPending ? '⏳ 申请审核中' : '✨ 申请入堂';
            render();
        }).catch(function (e) {
            render();
            var box = $('hall-masters');
            box.innerHTML = '<div class="hall-card"><p class="hall-bio">名人堂数据加载失败：' + esc(e.message) + '</p></div>';
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
