/* ============================================================
   长歌杯赛事中心（选手端）
   与 api/tournament.php 交互
   ============================================================ */
(function () {
    'use strict';

    var API = 'api/tournament.php';
    var EVENT_SLUG = (function () {          // 从 URL 读取赛事标识，如 tournament.html?e=zhangge-cup-2
        var m = location.search.match(/[?&]e=([^&]+)/);
        return m ? decodeURIComponent(m[1]) : '';
    })();

    // 页面底部宣传区：slug -> 配置。
    //   src:   图片路径（相对根目录）
    //   kind:  'poster' 整图海报（等比完整显示） / 'qr' 交流群二维码（固定尺寸 + 提示文案）
    //   title: 区块标题文字；note: 图片下方提示（仅 qr 使用）
    // 页面打开即生效，不依赖接口返回；未配置的赛事不显示该区块
    var EVENT_POSTER = {
        // src 支持字符串或数组：数组时按顺序从上到下逐张展示（如 背景横幅 + 宣传海报）
        'mowang-cup-13': {
            src: ['images/mowang-bg.jpg', 'images/mowang-poster.jpg'], kind: 'poster', title: '赛事宣传'
        },
        'zhangge-cup-1': {
            src: 'images/changge-qr.png', kind: 'qr', title: '加入交流群',
            note: '微信扫码加入「长歌杯交流群」：找对手、约战、赛事通知都在这'
        },
        'lvgungun-cup-1': {
            src: 'images/lvgungun-qr.png', kind: 'qr', title: '加入交流群',
            note: '扫码加入「驴滚滚杯」赛事群：找对手、约战、开赛与直播通知都在这'
        }
    };
    (function () {
        var sec = document.getElementById('poster-area');
        var img = document.getElementById('poster-img');
        if (!sec || !img) return;
        var cfg = EVENT_SLUG ? EVENT_POSTER[EVENT_SLUG] : null;
        if (!cfg) return;
        var t = document.getElementById('poster-title');
        if (t) t.textContent = cfg.title || '赛事宣传';
        var lb = document.getElementById('poster-label');
        if (lb) lb.textContent = cfg.kind === 'qr' ? 'GROUP' : 'POSTER';
        var note = document.getElementById('poster-note');
        if (note) { note.textContent = cfg.note || ''; note.hidden = !cfg.note; }
        var srcs = Array.isArray(cfg.src) ? cfg.src : [cfg.src];
        if (cfg.kind === 'qr') {
            img.classList.add('qr');
            img.title = '微信扫一扫进群';
        } else {
            img.classList.remove('qr');
        }
        img.src = srcs[0];
        var wrap = img.parentNode;
        if (srcs.length > 1) wrap.classList.add('row');
        for (var i = 1; i < srcs.length; i++) {
            (function (src) {
                var im = document.createElement('img');
                im.src = src;
                im.alt = '宣传图';
                im.title = '点击查看大图';
                im.onclick = function () { window.open(im.src, '_blank'); };
                wrap.insertBefore(im, note || null);
            })(srcs[i]);
        }
        sec.hidden = false;
    })();

    var state = null;
    var silentTimer = null;
    var reportCtx = null;      // 上报弹窗上下文
    var banCtx = null;         // 职业 Ban 弹窗上下文（当前场次）
    var banPick = 0;           // 当前选中的职业索引 1-11
    var HS_CLASSES = ['德鲁伊', '猎人', '法师', '圣骑士', '牧师', '潜行者', '萨满', '术士', '战士', '恶魔猎手', '死亡骑士'];
    function clsName(i) { return HS_CLASSES[i - 1] || '—'; }

    /* ---------- 工具 ---------- */
    function esc(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }
    function nl2br(s) {
        return esc(s).replace(/\n/g, '<br>');
    }
    function $(id) { return document.getElementById(id); }
    function qs(sel, root) { return (root || document).querySelector(sel); }
    function qsa(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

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
        if (EVENT_SLUG) url += '&e=' + encodeURIComponent(EVENT_SLUG);
        var init = { method: opts.method || 'GET', credentials: 'same-origin', headers: {} };
        if (opts.body !== undefined) {
            init.method = 'POST';
            init.headers['Content-Type'] = 'application/json; charset=utf-8';
            init.body = JSON.stringify(opts.body);
        }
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

    /* ---------- 主流程 ---------- */
    function loadState() {
        return api('state').then(function (j) { state = j; return j; });
    }

    function renderAll() {
        if (!state) return;
        // 对战页（battle.html）：已登录且不再需要报名时，隐藏登录/报名卡，让「我的对战」成为页面主角
        if (document.body) {
            document.body.classList.toggle('pg-hide-join',
                !!(state.login && (state.event.stage !== 'signup' ||
                    (state.my && state.my.reg && state.my.reg.status === 'approved'))));
        }
        renderHero();
        renderGroupBanner();
        renderNotice();
        renderStreams();
        renderSchedule();
        renderJoin();
        renderMyMatches();
        renderBracket();
        renderGroupExportOptions();
        renderPlayers();
        renderManual();
        renderSponsor();
        renderSummary();
    }

    /* ---------- 赛果总结（开赛后 / 赛后展示，与主办方后台共用 action=summary） ---------- */
    function renderSummary() {
        var sec = $('summary-area'), box = $('summary-box');
        if (!sec || !box) return;
        var ev = state.event || {};
        if (ev.stage === 'signup') { sec.hidden = true; return; }
        sec.hidden = false;
        box.innerHTML = '<div class="panel tg-hint">正在生成赛果总结…</div>';
        api('summary').then(function (j) {
            renderSummaryBox(j, box);
        }).catch(function () {
            sec.hidden = true;
        });
    }

    function renderSummaryBox(j, box) {
        var s = j.stats || {}, pod = j.podium || {}, ev = j.event || {};
        var h = '<div class="panel">';
        h += '<p class="tg-hint">' + esc(j.stageText || '') + ' · 数据截至 ' + esc(j.generatedAt || '') +
            '　|　' + esc(ev.formatName || '') + ' · ' + esc(ev.bestOfText || '') + '</p>';
        if (pod.champion || pod.runner || (pod.semis || []).length) {
            h += '<div class="sum-podium">';
            if (pod.champion) {
                h += '<div class="sum-item champ"><span class="sum-tag">🏆 冠军</span><b>' + esc(pod.champion.nick) + '</b>' +
                    '<small>' + esc(pod.champion.battletag || '') + (pod.finalScore ? ' · 决赛 ' + esc(pod.finalScore) : '') + '</small></div>';
            }
            if (pod.runner) {
                h += '<div class="sum-item"><span class="sum-tag">🥈 亚军</span><b>' + esc(pod.runner.nick) + '</b>' +
                    '<small>' + esc(pod.runner.battletag || '') + '</small></div>';
            }
            (pod.semis || []).forEach(function (x) {
                h += '<div class="sum-item"><span class="sum-tag">🥉 四强</span><b>' + esc(x.nick) + '</b>' +
                    '<small>' + esc(x.battletag || '') + '</small></div>';
            });
            h += '</div>';
        }
        h += '<p class="tg-hint">总场次 <b>' + (s.matches || 0) + '</b> 场 · 已完赛 <b>' + (s.done || 0) +
            '</b> · 待进行 ' + (s.pending || 0) + ' · 争议 ' + (s.disputed || 0) +
            ' · 参赛 <b>' + (s.approved || 0) + '</b> 人</p>';
        if ((j.standings || []).length) {
            var top = j.standings.slice(0, 5);
            h += '<div class="tbl-wrap"><table class="data-table"><thead><tr>' +
                '<th>名次</th><th>选手</th><th>胜负</th><th>小分</th></tr></thead><tbody>' +
                top.map(function (r) {
                    return '<tr><td>' + r.rank + '</td><td>' + esc(r.nick) + '</td><td>' +
                        r.w + ' - ' + r.l + '</td><td>' + r.gw + ' - ' + r.gl + '</td></tr>';
                }).join('') + '</tbody></table></div>';
        }
        h += '</div>';
        box.innerHTML = h;
    }

    /* ---------- 加入交流群：页面横幅 + 报名成功弹窗（共用一套群信息来源） ---------- */
    function grpQrSrc() {
        var c = EVENT_SLUG ? EVENT_POSTER[EVENT_SLUG] : null;
        if (!c || c.kind !== 'qr') return null;
        return Array.isArray(c.src) ? c.src[0] : c.src;
    }
    function grpQrNote() {
        var c = EVENT_SLUG ? EVENT_POSTER[EVENT_SLUG] : null;
        return (c && c.kind === 'qr') ? (c.note || '') : '';
    }
    function grpGroups() {
        return (state && state.event && state.event.groups) ? state.event.groups : [];
    }
    function hasGroupInfo() {
        return !!(grpQrSrc() || grpGroups().length);
    }
    /* 群入口 HTML：二维码图（如配置）+ 后台填写的赛事群列表 */
    function grpEntryHtml() {
        var h = '';
        var qr = grpQrSrc();
        if (qr) {
            h += '<div class="grp-qr"><img src="' + esc(qr) + '" data-src="' + esc(qr) + '" alt="赛事交流群二维码" title="点击放大">' +
                '<p class="grp-qr-note">' + esc(grpQrNote() || '微信扫一扫，加入赛事交流群') + '</p></div>';
        }
        var list = grpGroups();
        if (list.length) {
            h += '<div class="grp-list">';
            list.forEach(function (g) {
                var isQQ = g.type === 'qq';
                h += '<div class="grp-item"><span class="grp-ico">' + (isQQ ? '🐧' : '💬') + '</span>' +
                    '<div class="grp-txt"><b>' + esc((isQQ ? 'QQ 群' : '微信群') + (g.name ? ' · ' + g.name : '')) + '</b>' +
                    (g.id ? '<span class="grp-id">' + esc((isQQ ? '群号 ' : '微信号 ') + g.id) + '</span>'
                        : '<span class="grp-id dim">群号待主办方公布，可咨询主办方</span>') +
                    '</div></div>';
            });
            h += '</div>';
        }
        return h;
    }
    /* 页面顶部醒目横幅 */
    function renderGroupBanner() {
        var sec = $('group-area'), box = $('group-banner');
        if (!sec || !box) return;
        if (!state || !hasGroupInfo()) { sec.hidden = true; return; }
        var ev = state.event;
        box.innerHTML = '<div class="group-card">' +
            '<div class="grp-head"><p class="grp-label">📢 赛事交流群</p>' +
            '<h3 class="grp-title">加入「' + esc(ev.name || '本场赛事') + '」交流群</h3>' +
            '<p class="grp-sub">找对手 · 约战 · 赛程与规则变动第一时间同步，别忘了留意抽签与开赛通知</p></div>' +
            grpEntryHtml() + '</div>';
        sec.hidden = false;
        var q = qs('.grp-qr img', box);
        if (q) q.addEventListener('click', zoomImg);   // 小图点击放大看清二维码
    }
    /* 报名成功后自动弹出 */
    function openGroupModal(title, sub) {
        if (!hasGroupInfo()) return;
        var m = $('group-modal');
        if (!m) return;
        var t = $('group-modal-title');
        if (t) t.textContent = title || '🎉 报名成功';
        var s = $('group-modal-sub');
        if (s) s.textContent = sub || '';
        var b = $('group-modal-body');
        if (b) {
            b.innerHTML = grpEntryHtml();
            var q = qs('.grp-qr img', b);
            if (q) q.addEventListener('click', zoomImg);
        }
        m.hidden = false;
    }
    (function bindGroupModalClose() {
        qsa('[data-close="group-modal"]').forEach(function (el) {
            el.addEventListener('click', function () { var m = $('group-modal'); if (m) m.hidden = true; });
        });
    })();

    /* ============ 顶部主视觉 ============ */
    function curPhaseLabel(ev) {
        var lab = '第 ' + (ev.round || 1) + ' 轮';
        try {
            if ((ev.format === 'double' || ev.format === 'grouped') && state.bracket && state.bracket.plan && state.bracket.plan.length) {
                var p = state.bracket.plan[(ev.round || 1) - 1];
                if (p && p.label) lab = p.label;
                else if (ev.format === 'grouped' && (ev.round || 1) > state.bracket.plan.length) lab = '总决赛 · 决胜局';
            }
        } catch (e) { /* ignore */ }
        return lab;
    }

    function renderHero() {
        var ev = state.event;
        // 赛事主页 / battle / bracket 页结构不同：元素缺失时跳过，避免整页渲染中断
        var elName = $('ev-name'), elSub = $('ev-subtitle'), elKick = $('ev-kicker'),
            elMeta = $('ev-meta'), acts = $('ev-actions');
        if (elName) elName.textContent = ev.name;
        if (elSub) elSub.textContent = ev.subtitle;
        if (elKick) elKick.textContent = (ev.organizer || 'CHANGE CUP').toUpperCase();
        var meta = [];
        var isDouble = ev.format === 'double';
        var isGrouped = ev.format === 'grouped';
        var fmtName = isDouble ? '双败淘汰' : (isGrouped ? '分组双败' : '单败淘汰');
        if (isGrouped) {
            var secs = (state.bracket && state.bracket.sections) || [];
            var gCount = secs.filter(function (s) { return s.kind === 'group'; }).length;
            if (gCount > 0 && state.bracket && state.bracket.matches && state.bracket.matches.length) {
                meta.push({ cls: 'info', txt: '赛制：分组双败（' + gCount + ' 个小组 · 每组决出 1 名出线）· 小组赛 胜者组BO3 / 败者组BO1 / 败者组决赛BO3 / 小组决赛BO5 → 决赛日双败BO5 · 总决赛BO7' });
                meta.push({ cls: 'warn', txt: ev.gfReset ? '总决赛 BO7 启用「决胜局」：败者组冠军赢下首战则双方再战一场定冠军' : '总决赛 BO7 · 败者组冠军赢下总决赛即夺冠' });
            } else {
                meta.push({ cls: 'info', txt: '赛制：分组双败——报名截止后系统按报名人数随机分组（32 人时即 A/B/C/D 四组、每组 8 人），小组双败出线 → 决赛日' });
            }
        } else if (ev.roundsBrief) {
            meta.push({ cls: 'info', txt: '赛制：' + fmtName + ' · ' + ev.roundsBrief });
        } else {
            meta.push({ cls: 'info', txt: '赛制：' + fmtName + '（输 ' + (isDouble ? '两场' : '一场') + '淘汰）· ' + (ev.bestOfText || ('BO' + ev.bestOf)) });
            if (ev.deckRule && ev.deckRule !== 'free') meta.push({ cls: 'info', txt: (ev.deckRuleName || '') + ' · 每方 ' + (ev.deckCount || 4) + ' 职业' });
        }
        if (isDouble) meta.push({ cls: 'warn', txt: ev.gfReset ? '总决赛启用「决胜局」（Bracket Reset）' : '败者组冠军赢总决赛首战即夺冠' });
        if (eventHasBan(ev)) {
            var banRounds = banSegText(ev);
            meta.push({ cls: 'warn', txt: banRounds ? '职业 Ban（' + banRounds + '）' : '职业 Ban（各禁 1 职业）' });
        }
        if (ev.regLimit > 0) meta.push({ cls: (ev.regUsed >= ev.regLimit) ? 'warn' : 'dim', txt: '名额 ' + ev.regUsed + ' / ' + ev.regLimit });
        if (ev.regOpen) meta.push({ cls: 'on', txt: '报名开放中' });
        else if (ev.stage === 'active') meta.push({ cls: 'warn', txt: '报名已截止' });
        if (ev.stage === 'active') meta.push({ cls: 'warn', txt: '赛程进行中 · ' + curPhaseLabel(ev) });
        if (ev.stage === 'finished') meta.push({ cls: 'off', txt: '赛事已结束' });
        if (ev.stage === 'signup' && !ev.regOpen && ev.regOpenAt) {
            meta.push({ cls: 'dim', txt: '报名 ' + regOpenAtText(ev.regOpenAt) + ' 开放' });
        }
        if (ev.regDeadline) meta.push({ cls: 'dim', txt: '报名截止：' + ev.regDeadline });
        if (elMeta) {
            elMeta.innerHTML = meta.map(function (m) {
                return '<span class="badge ' + m.cls + '">' + esc(m.txt) + '</span>';
            }).join('');
        }

        // 冠军横幅
        if (!acts) return;
        if (ev.stage === 'finished' && ev.championInfo) {
            acts.innerHTML = '<div class="tg-champion"><span>🏆</span> 冠军：<b>' + esc(ev.championInfo.nick) +
                '</b> <small>' + esc(ev.championInfo.battletag) + '</small></div>';
        } else {
            acts.innerHTML = '';
        }
    }

    /* ============ 公告 / 赛程通告 ============ */
    function renderNotice() {
        var box = $('notice-box');
        if (!box) return;
        var txt = state.event.notice || '';
        var sched = state.event.schedule || '';
        if (!txt && !sched) { box.innerHTML = ''; return; }
        var h = '';
        if (sched) h += '<div class="live-note" style="border-color:rgba(240,201,111,.45)">📅 <b style="color:var(--gold)">' + nl2br(esc(sched)) + '</b></div>';
        if (txt) h += '<div class="live-note">📢 ' + nl2br(txt) + '</div>';
        box.innerHTML = h;
    }

    /* ============ 登录 / 报名 ============ */
    /* 报名定时开放：把 "2026-09-07 19:00" 显示为「9 月 7 日 19:00」 */
    function regOpenAtText(s) {
        var m = String(s).match(/^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})/);
        if (!m) return s;
        return (+m[2]) + ' 月 ' + (+m[3]) + ' 日 ' + m[4] + ':' + m[5];
    }
    function regCountdownText(ts) {
        var d = Math.max(0, ts - Date.now());
        var hh = Math.floor(d / 3600000);
        var mm = Math.floor((d % 3600000) / 60000);
        var ss = Math.floor((d % 60000) / 1000);
        if (hh > 0) return hh + ' 小时 ' + mm + ' 分';
        if (mm > 0) return mm + ' 分 ' + ss + ' 秒';
        return ss + ' 秒';
    }
    /* 倒计时走到 0 后自动刷新页面，让报名入口自动出现（无需手动开开关） */
    function startRegCountdown() {
        var el = document.getElementById('reg-countdown');
        if (!el) return;
        var ts = parseInt(el.getAttribute('data-ts') || '0', 10);
        if (!ts) return;
        if (ts - Date.now() <= 0) {
            el.textContent = '即将开放…';
            setTimeout(function () { location.reload(); }, 1200);
            return;
        }
        el.textContent = regCountdownText(ts);
        setTimeout(startRegCountdown, 1000);
    }

    function renderJoin() {
        var box = $('join-box');
        if (!box) return;   // 对阵页（bracket.html）等页面不含登录区，跳过
        if (!state.login) { renderGuest(box); return; }
        renderLogged(box);
    }

    function authPanel() {
        return '<div class="panel">' +
            '<div class="tg-tabs">' +
            '<button type="button" class="tg-tab on" data-tab="login">登录</button>' +
            '<button type="button" class="tg-tab" data-tab="register">注册账号</button>' +
            '</div>' +
            '<div data-page="login">' +
            '<div class="tg-field"><label>用户名</label><input class="tg-input" id="au-user" autocomplete="username"></div>' +
            '<div class="tg-field"><label>密码</label><input class="tg-input" id="au-pass" type="password" autocomplete="current-password"></div>' +
            '<label style="display:flex;gap:8px;align-items:center;margin:2px 0 8px;font-size:13px;color:var(--text-muted)">' +
            '<input type="checkbox" id="au-remember" checked> 记住登录（30 天内免登录）</label>' +
            '<button type="button" class="admin-btn primary" id="au-submit">登 录</button>' +
            '<p class="tg-msg" id="au-msg"></p>' +
            '<div class="wx-or" data-wx-area hidden><span>或</span></div>' +
            '<button type="button" class="wx-btn" data-wx-login hidden><span class="wx-ico">💬</span>微信一键登录</button>' +
            '<p class="wx-tip" data-wx-area hidden>首次使用会引导你绑定已有账号，或注册一个新账号</p>' +
            '</div>' +
            '<div data-page="register" hidden>' +
            '<div class="tg-field"><label>账号名（用于登录，建议英文/数字）<b>*</b></label><input class="tg-input" id="rg-user" autocomplete="username"></div>' +
            '<div class="tg-field"><label>昵称（赛场上公开显示，请勿填手机号）<b>*</b></label><input class="tg-input" id="rg-nick" maxlength="20"></div>' +
            '<div class="tg-row"><div class="grow"><div class="tg-field"><label>密码（至少 6 位）<b>*</b></label><input class="tg-input" id="rg-pass" type="password" autocomplete="new-password"></div></div>' +
            '<div class="grow"><div class="tg-field"><label>联系方式（QQ / 微信，选填）</label><input class="tg-input" id="rg-contact" maxlength="200"></div></div></div>' +
            '<button type="button" class="admin-btn primary" id="rg-submit">注册并登录</button>' +
            '<p class="tg-hint">提示：账号名仅用于登录、不会对外展示；赛场上展示的是你的<b>昵称</b>与报名填写的<b>战网 ID</b>。</p>' +
            '<p class="tg-msg" id="rg-msg"></p>' +
            '</div></div>';
    }

    function renderGuest(box) {
        box.innerHTML = '<div class="tg-grid2">' +
            '<div>' + authPanel() + '</div>' +
            '<div class="panel"><p class="sec-label" style="margin-bottom:6px">为什么需要账号？</p>' +
            '<p style="font-size:.92rem;color:var(--text-muted);line-height:2">' +
            '本系统需要<b style="color:var(--text)">双方选手分别上报比分</b>（无需上传截图）。<br>' +
            '① 先注册账号并报名；<br>' +
            '② 赛前由系统随机抽签生成对阵；<br>' +
            '③ 双方打完后<b style="color:var(--gold)">各自</b>在本页提交比分；<br>' +
            '④ 系统自动核对，<b style="color:var(--green)">一致即通过</b>并晋级，不一致则打回、标记争议，由主办方审批仲裁。</p></div>' +
            '</div>';
        bindAuth();
        if (window.WX) window.WX.mount();   // 动态插入的微信登录按钮需重新扫描挂载
    }

    function bindAuth() {
        var box = $('join-box');
        qsa('.tg-tab', box).forEach(function (b) {
            b.addEventListener('click', function () {
                qsa('.tg-tab', box).forEach(function (x) { x.classList.remove('on'); });
                b.classList.add('on');
                var page = b.getAttribute('data-tab');
                qsa('[data-page]', box).forEach(function (p) { p.hidden = p.getAttribute('data-page') !== page; });
            });
        });
        var loginBtn = qs('#au-submit', box);
        if (loginBtn) loginBtn.addEventListener('click', doLogin);
        var rgBtn = qs('#rg-submit', box);
        if (rgBtn) rgBtn.addEventListener('click', doRegister);
        // 回车提交
        qs('#au-pass', box).addEventListener('keydown', function (e) { if (e.key === 'Enter') doLogin(); });
        qs('#rg-pass', box).addEventListener('keydown', function (e) { if (e.key === 'Enter') doRegister(); });
    }

    function doLogin() {
        var msg = qs('#au-msg', $('join-box'));
        var u = qs('#au-user').value.trim(), p = qs('#au-pass').value;
        var rem = qs('#au-remember', $('join-box'));
        msg.textContent = '';
        if (!u || !p) { msg.textContent = '请输入用户名和密码'; return; }
        api('login', { body: { username: u, password: p, remember: rem ? !!rem.checked : true } })
            .then(function () { toast('登录成功'); return loadState(); })
            .then(renderAll)
            .catch(function (e) { msg.textContent = e.message; });
    }

    function doRegister() {
        var msg = qs('#rg-msg', $('join-box'));
        var u = qs('#rg-user').value.trim(), p = qs('#rg-pass').value;
        var nick = qs('#rg-nick').value.trim();
        var contact = qs('#rg-contact').value.trim();
        var rem = qs('#au-remember', $('join-box'));
        msg.textContent = '';
        if (!u || !p) { msg.textContent = '请输入账号名和密码'; return; }
        if (!nick) { msg.textContent = '请填写昵称（用于赛场上公开显示，请勿填写手机号）'; return; }
        api('register', { body: { username: u, password: p, nickname: nick, contact: contact, remember: rem ? !!rem.checked : true } })
            .then(function () { toast('注册成功，已自动登录'); return loadState(); })
            .then(renderAll)
            .catch(function (e) { msg.textContent = e.message; });
    }

    function renderLogged(box) {
        var me = state.login;
        var reg = state.my ? state.my.reg : null;
        var regOpen = state.event.regOpen;
        var stage = state.event.stage;

        var html = '<div class="panel">' +
            '<div class="tg-admin-top">' +
            '<h3 style="margin:0">👤 ' + esc(me.nick || me.username) + '</h3>' +
            '<div><span class="badge dim">' + esc(me.username) + '</span> ' +
            '<a class="admin-btn" href="profile.html">个人中心</a> ' +
            '<button type="button" class="admin-btn ghost" id="btn-logout">退出登录</button></div>' +
            '</div>' + regCardHtml(reg, regOpen, stage) + '</div>';
        box.innerHTML = html;

        qs('#btn-logout', box).addEventListener('click', function () {
            api('logout', { method: 'POST' }).then(function () { toast('已退出'); state.login = null; renderAll(); });
        });

        bindRegActions(box, reg);
        // 标记本次报名是否为「首次报名 / 被驳回后重报」：报名成功后据此弹出加入交流群提示
        box.dataset.joinFresh = (!reg || reg.status === 'rejected') ? '1' : '0';
    }

    /* 报名席位选择：正选 / 替补（本场未设替补席时不显示） */
    function slotSelectHtml(regFull, curSlot) {
        var subLimit = parseInt((state.event || {}).subLimit || 0, 10);
        var subUsed = parseInt((state.event || {}).subUsed || 0, 10);
        if (subLimit <= 0) return '';
        var def = curSlot === 'sub' ? 'sub' : (regFull ? 'sub' : 'main');
        return '<div class="tg-field"><label>报名席位</label><select class="tg-input" id="ap-slot">' +
            '<option value="main"' + (def === 'main' ? ' selected' : '') + (regFull ? ' disabled' : '') + '>正选（正式参赛名单）'
            + (regFull ? ' · 已满' : '') + '</option>' +
            '<option value="sub"' + (def === 'sub' ? ' selected' : '') + (subUsed >= subLimit ? ' disabled' : '') + '>替补（' +
            subUsed + ' / ' + subLimit + ' 席 · 正选缺席时顶替上场）</option>' +
            '</select>' +
            '<p class="tg-hint" style="margin-top:4px">替补同样需要填写战网 ID 并通过审核；正选有人缺席时，由主办方从替补席安排顶替。</p></div>';
    }

    function regStatusBadge(reg) {
        if (!reg) return '<span class="badge off">未报名</span>';
        if (reg.status === 'approved') return '<span class="badge on">报名已通过 ✓</span>';
        if (reg.status === 'pending') return '<span class="badge warn">报名待审核</span>';
        return '<span class="badge off">报名被驳回</span>';
    }

    function regCardHtml(reg, regOpen, stage) {
        var ev = state.event;
        var regLimit = parseInt(ev.regLimit || 0, 10);
        var regUsed = parseInt(ev.regUsed || 0, 10);
        var regFull = regLimit > 0 && regUsed >= regLimit;
        var h = '<p class="tg-msg" id="reg-msg"></p><div class="status-line">' + regStatusBadge(reg) + '</div>';
        // 席位提示：替补席 / 已被顶替
        if (reg && reg.slot === 'sub') {
            h += '<p class="tg-hint" style="color:var(--gold)">🪑 你在<b>替补席</b>：正选名额已满，正选有人缺席时由主办方安排你顶替上场，请留意赛事群通知。</p>';
        } else if (reg && reg.slot === 'out') {
            h += '<p class="tg-hint" style="color:var(--red)">你的正选席位已被替补顶替（记为弃赛）。如有疑问请联系主办方。</p>';
        }
        if (regLimit > 0) {
            var left = Math.max(0, regLimit - regUsed);
            var subL = parseInt(ev.subLimit || 0, 10);
            var subU = parseInt(ev.subUsed || 0, 10);
            var subLeft = Math.max(0, subL - subU);
            h += '<p class="tg-hint" style="margin-top:8px">报名名额：<b style="color:var(--gold)">' + regUsed + '</b> / ' + regLimit + ' 人' +
                (regFull ? '，<b style="color:var(--red)">已报满</b>' + (subL > 0 ? ('（可报替补席，剩 <b style="color:var(--gold)">' + subLeft + '</b> 席）') : '')
                    : left <= 10 ? '，仅剩 <b style="color:var(--red)">' + left + '</b> 个名额' : '，剩余 <b>' + left + '</b> 个名额') +
                (subL > 0 ? '　·　替补席 <b>' + subU + '</b> / ' + subL + ' 席' : '') + '</p>';
        }
        if (!regOpen) {
            var closedMsg = (stage === 'active') ? '报名已截止，赛程进行中。'
                : (stage === 'finished') ? '赛事已结束，感谢参与。' : '报名尚未开放。';
            var openAt = ev.regOpenAt || '';
            var openTs = openAt ? Date.parse(String(openAt).replace(' ', 'T')) : NaN;
            if (stage === 'signup' && !isNaN(openTs) && openTs > Date.now()) {
                closedMsg = '报名将于 <b style="color:var(--gold)">' + esc(regOpenAtText(openAt)) + '</b> 正式开放，'
                    + '距开放还有 <b id="reg-countdown" data-ts="' + openTs + '" style="color:var(--gold)">'
                    + regCountdownText(openTs) + '</b>。';
                setTimeout(startRegCountdown, 60);
            }
            h += '<p class="tg-hint">' + closedMsg + '</p>';
            if (reg && reg.status === 'approved') {
                h += '<div class="tg-detail"><div class="col"><div class="item"><span class="lbl">战网 ID</span><b>' + esc(reg.battletag) + '</b></div>' +
                    '<div class="item"><span class="lbl">服务器</span>' + esc(reg.server) + '</div>' +
                    (reg.contact ? '<div class="item"><span class="lbl">联系方式</span><b>' + esc(reg.contact) + '</b></div>' : '') +
                    '</div></div>';
            }
            return h;
        }
        if (!reg) {
            var subLimit = parseInt(ev.subLimit || 0, 10);
            var subUsed = parseInt(ev.subUsed || 0, 10);
            var canSub = subLimit > 0 && subUsed < subLimit;
            if (regFull && !canSub) {
                h += '<p class="tg-hint" style="color:var(--red)">⚠️ 正选 ' + regLimit + ' 人'
                    + (subLimit > 0 ? ('与替补席 ' + subLimit + ' 席') : '') + '均已满，已无法继续报名。如有名额变化请关注主办方通知。</p>';
                return h;
            }
            h += regFull
                ? '<p class="tg-hint">正选 ' + regLimit + ' 人已报满 —— 你可以报名<b style="color:var(--gold)">替补席</b>（剩 '
                  + (subLimit - subUsed) + ' 席）：正选有人缺席时，由主办方安排替补顶替上场。</p>'
                : '<p class="tg-hint">报名赛事需填写<b style="color:var(--gold)">战网 ID</b>（游戏内 ID，可与账号名不同）。</p>';
            h += '<div class="tg-grid2"><div>' +
                slotSelectHtml(regFull, '') +
                '<div class="tg-field"><label>战网 ID <b>*</b></label><input class="tg-input" id="ap-battletag" maxlength="40" placeholder="例如：玩家昵称#12345"></div>' +
                '<div class="tg-row">' +
                '<div class="grow"><div class="tg-field"><label>服务器</label><select class="tg-input" id="ap-server"><option>国服</option><option>亚服</option><option>美服</option><option>欧服</option></select></div></div>' +
                '<div class="grow"><div class="tg-field"><label>联系方式（QQ/微信）</label><input class="tg-input" id="ap-contact" maxlength="200"></div></div>' +
                '</div>' +
                '<div class="tg-field"><label>备注（常用职业 / 卡组，选填）</label><textarea class="tg-input" id="ap-note" rows="2" maxlength="500"></textarea></div>' +
                '<button type="button" class="admin-btn primary" id="ap-submit">立即报名</button></div>' +
                '<div class="panel" style="margin:0;background:none;border:none;box-shadow:none;padding:0"><p class="tg-hint">📌 报名即表示你同意下方《赛事手册》中的规则。报名经主办方确认后生效；' +
                (regLimit > 0 ? '本场限报 <b style="color:var(--gold)">' + regLimit + '</b> 人，报满即止。' : '报名人数不限。') +
                '报名截止后将由系统随机抽签生成对阵。</p></div></div>';
            return h;
        }
        // 已报名
        h += '<div class="tg-detail"><div class="col"><h4>我的报名信息</h4>' +
            '<div class="item"><span class="lbl">战网 ID</span><b>' + esc(reg.battletag) + '</b></div>' +
            '<div class="item"><span class="lbl">服务器</span>' + esc(reg.server) + '</div>' +
            (reg.contact ? '<div class="item"><span class="lbl">联系方式</span><b>' + esc(reg.contact) + '</b></div>' : '') +
            '<div class="item"><span class="lbl">报名时间</span>' + esc(reg.time) + '</div>' +
            (reg.approvedAt ? '<div class="item"><span class="lbl">通过时间</span>' + esc(reg.approvedAt) + '</div>' : '') +
            (reg.reason ? '<div class="item"><span class="lbl">驳回原因</span><b style="color:var(--red)">' + esc(reg.reason) + '</b></div>' : '') +
            '</div><div class="col"><h4>报名状态</h4>' +
            (reg.status === 'rejected' ? '<p style="font-size:.9rem;color:var(--text-muted);line-height:1.9">你的报名被驳回，请修改信息后重新提交。</p>' : '') +
            '<div class="admin-actions" style="margin-bottom:0">' +
            (reg.status === 'pending' ? '<span class="pill wait">等待主办方审核…</span>' : '') +
            '<button type="button" class="admin-btn" id="ap-edit">' + (reg.status === 'rejected' ? '重新提交报名' : '修改报名信息') + '</button>' +
            (stage === 'signup' ? '<button type="button" class="admin-btn danger" id="ap-unapply">取消报名</button>' : '') +
            '</div></div></div>';
        return h;
    }

    function bindRegActions(box, reg) {
        var msg = qs('#reg-msg', box);
        var editBtn = qs('#ap-edit', box);
        if (editBtn) editBtn.addEventListener('click', function () {
            if (!reg) return;
            var h = '<div class="status-line">' + regStatusBadge(reg) + '　编辑报名信息：</div>';
            h += '<div class="tg-grid2"><div>' +
                slotSelectHtml(false, reg.slot || 'main') +
                '<div class="tg-field"><label>战网 ID <b>*</b></label><input class="tg-input" id="ap-battletag" maxlength="40" value="' + esc(reg.battletag) + '"></div>' +
                '<div class="tg-row"><div class="grow"><div class="tg-field"><label>服务器</label><select class="tg-input" id="ap-server"><option' + (reg.server === '国服' ? ' selected' : '') + '>国服</option><option' + (reg.server === '亚服' ? ' selected' : '') + '>亚服</option><option' + (reg.server === '美服' ? ' selected' : '') + '>美服</option><option' + (reg.server === '欧服' ? ' selected' : '') + '>欧服</option></select></div></div>' +
                '<div class="grow"><div class="tg-field"><label>联系方式</label><input class="tg-input" id="ap-contact" maxlength="200" value="' + esc(reg.contact || '') + '"></div></div></div>' +
                '<div class="tg-field"><label>备注</label><textarea class="tg-input" id="ap-note" rows="2" maxlength="500">' + esc(reg.note || '') + '</textarea></div>' +
                '<button type="button" class="admin-btn primary" id="ap-submit">保存报名</button></div></div>';
            editBtn.closest('.admin-actions').insertAdjacentHTML('beforebegin', h);
            // 简单重渲染后交由普通流程
            var submit = qs('#ap-submit', box);
            submit.addEventListener('click', function () { submitApply(box); });
            qs('#ap-edit', box).style.display = 'none';
            qs('#ap-unapply', box).style.display = 'none';
        });

        var unBtn = qs('#ap-unapply', box);
        if (unBtn) unBtn.addEventListener('click', function () {
            if (!window.confirm('确定取消报名吗？（报名未截止前可重新报名）')) return;
            api('unapply', { method: 'POST' }).then(function (j) {
                toast(j.message);
                return loadState();
            }).then(renderAll).catch(function (e) { msg.textContent = e.message; });
        });

        var submit = qs('#ap-submit', box);
        if (submit) submit.addEventListener('click', function () { submitApply(box); });
    }

    function submitApply(box) {
        var msg = qs('#reg-msg', box);
        var bt = qs('#ap-battletag', box).value.trim();
        var server = qs('#ap-server', box).value;
        var contact = qs('#ap-contact', box).value.trim();
        var note = qs('#ap-note', box).value.trim();
        var slotEl = qs('#ap-slot', box);
        var slot = slotEl ? slotEl.value : 'main';   // 正选 / 替补
        if (!bt) { msg.textContent = '请填写战网 ID'; return; }
        var pop = box.dataset.joinFresh === '1';   // 首次报名（或被驳回重报）成功 → 弹出加入交流群
        api('apply', { method: 'POST', body: { battletag: bt, server: server, contact: contact, note: note, slot: slot } })
            .then(function (j) { toast(j.message); return loadState(); })
            .then(function () {
                renderAll();
                if (pop) openGroupModal('🎉 报名成功',
                    '欢迎加入「' + (state ? state.event.name : '本场赛事') + '」！进群后可第一时间获取对阵、抽签与开赛通知。');
            })
            .catch(function (e) { msg.textContent = e.message; });
    }

    /* ============ 我的比赛 ============ */
    // 是否个人对战页（battle.html）—— 该页会把「当前要打的场次」做成醒目大卡置顶
    function isBattlePage() {
        return typeof document.body !== 'undefined' && document.body.classList &&
            document.body.classList.contains('pg-battle');
    }
    function battleHref() {
        return 'battle.html' + (EVENT_SLUG ? '?e=' + encodeURIComponent(EVENT_SLUG) : '');
    }
    // 完整赛程对阵表独立页（bracket.html）：规模再大的赛事也不会撑乱主页
    function bracketHref() {
        return 'bracket.html' + (EVENT_SLUG ? '?e=' + encodeURIComponent(EVENT_SLUG) : '');
    }

    function renderMyMatches() {
        var box = $('my-box');
        if (!box) return;
        var ev = state.event;
        var battle = isBattlePage();
        if (!state.login) {
            box.closest('section').style.display = 'none';
            return;
        }
        box.closest('section').style.display = '';
        var mine = state.bracket.matches.filter(function (m) { return m.mine; });
        var html = '<p class="sec-label">MY MATCHES</p>';
        var head = '<div class="sec-head"><h2 class="sec-title">' + (battle ? '我的对战' : '我的比赛') + '</h2>' +
            (mine.length
                ? (battle
                    ? '<span class="sec-head-sub">上面优先展示你当前要打的场次，打完点卡片上报比分即可；完整对阵另开 <a href="' + bracketHref() + '">赛程对阵页</a></span>'
                    : '<a class="admin-btn ghost" href="' + battleHref() + '">🖥 对战大屏模式</a>')
                : '') +
            '</div>';
        if (!mine.length) {
            var msg = '';
            if (ev.stage === 'signup') {
                msg = '<div class="panel tg-hint">还没有我的比赛 —— 报名截止后由系统随机抽签并公布对阵，届时这里会显示需要上报的比赛。</div>';
            } else if (ev.stage === 'finished') {
                msg = '<div class="panel tg-hint">赛事已结束，感谢参与！</div>';
            } else {
                msg = '<div class="panel tg-hint">暂无比赛安排（如果已经进入淘汰赛，请耐心等待对阵生成）。</div>';
            }
            box.innerHTML = html + head + msg;
            return;
        }
        // 排序：老页面按轮次先后；对战页把「待打/争议」场次置顶，其次按时间顺序
        var act = mine.filter(function (m) { return m.status === 'pending' || m.status === 'disputed'; });
        if (battle && act.length) {
            mine.sort(function (a, b) { return a.round - b.round || a.pos - b.pos; });
            var rest = mine.filter(function (m) { return m.status !== 'pending' && m.status !== 'disputed'; });
            mine = act.concat(rest);
        } else if (battle) {
            mine.sort(function (a, b) { return b.round - a.round || a.pos - b.pos; });   // 无待打场次 → 最新赛果置顶
        } else {
            mine.sort(function (a, b) { return a.round - b.round || a.pos - b.pos; });
        }

        html += head + '<div id="my-list" class="my-list' + (battle ? ' vs-list' : '') + '"></div>';
        box.innerHTML = html;
        var list = qs('#my-list', box);
        var frag = '';
        var top = battle ? mine[0] : null;
        var label = '';
        if (top && top.status === 'disputed') {
            label = '<div class="vs-big-label warn">⚠️ 该场比分双方上报不一致，已交主办方仲裁 —— 可「撤回我的上报」修正</div>';
        } else if (top && top.status === 'pending') {
            var oName = myOpponent(top) ? myOpponent(top).nick : '待定';
            label = '<div class="vs-big-label">🎯 当前对战 · 你的对手：<b>' + esc(oName) + '</b> —— 打完比赛后点击卡片右上角「上报比赛数据」</div>';
        } else if (top) {
            var won = top.status === 'bye' || (top.winner != null && String(top.winner) === String(state.login.uid));
            label = '<div class="vs-big-label ' + (won ? 'win' : 'lose') + '">' +
                (won ? '✅' : '❌') + ' 最近赛果：' + esc(top.statusText || '') +
                (won && top.status !== 'bye' ? '，已晋级' : '') + ' —— 等待下一阶段对阵生成</div>';
        }
        if (battle) frag = '<div class="vs-top">' + label + matchCard(top) + '</div>';
        mine.slice(battle ? 1 : 0).forEach(function (m) { frag += matchCard(m); });
        list.innerHTML = frag;
        qsa('.js-report', list).forEach(function (b) {
            b.addEventListener('click', function () { openReport(parseInt(b.getAttribute('data-id'), 10)); });
        });
        qsa('.js-withdraw', list).forEach(function (b) {
            b.addEventListener('click', function () { withdrawReport(parseInt(b.getAttribute('data-id'), 10)); });
        });
        qsa('.js-ban', list).forEach(function (b) {
            b.addEventListener('click', function () { openBan(parseInt(b.getAttribute('data-id'), 10)); });
        });
    }

    function myOpponent(m) {
        return m.mySlot === 'A' ? m.playerB : m.playerA;
    }

    function matchCard(m) {
        var opp = myOpponent(m);
        var oppName = opp ? esc(opp.nick) : '—';
        var oppBn = opp ? esc(opp.battletag || '') : '';
        var oppUid = opp ? opp.uid : 0;
        var myName = esc(state.login.nick);
        // 以“我”为视角解析 [我的胜场, 对方胜场]：已确认取终局比分；否则看任一方的申报
        var myScore = myViewScore(m);
        var scoreHtml = '';
        var statusHtml = '<span class="pill dim">' + esc(m.statusText) + '</span>';
        var ops = '';
        if (myScore) {
            scoreHtml = '<div class="tg-vsmid">' + myScore.map(function (n) {
                return '<span class="big">' + n + '</span>';
            }).join('<span>:</span>') + '</div>';
        }

        if (m.status === 'pending') {
            var iReported = m.mySlot === 'A' ? m.reportedA : m.reportedB;
            var oReported = m.mySlot === 'A' ? m.reportedB : m.reportedA;
            if (!iReported) {
                ops = '<button type="button" class="admin-btn primary js-report" data-id="' + m.id + '">✍ 上报比赛数据</button>';
                statusHtml = '<span class="pill wait">待我上报</span>';
            } else {
                ops = '<button type="button" class="admin-btn ghost js-withdraw" data-id="' + m.id + '">撤回重填</button>' +
                      '<span class="pill wait">已上报 · 等待对方上报</span>';
            }
            if (oReported) statusHtml = '<span class="pill warn">对方已上报 · 请尽快上报核对</span>';
        } else if (m.status === 'bye') {
            statusHtml = '<span class="pill info">轮空 · 直接晋级</span>';
        } else if (m.status === 'confirmed') {
            var won = (m.winner != null) && (String(m.winner) === String(state.login.uid));
            statusHtml = won
                ? '<span class="pill ok">✓ 我胜出，已晋级</span>'
                : '<span class="pill no">本场告负</span>';
            if (m.decided === 'admin') statusHtml += '<span class="pill info">主办方判定</span>';
        } else if (m.status === 'disputed') {
            ops = '<button type="button" class="admin-btn ghost js-withdraw" data-id="' + m.id + '">撤回我的上报</button>';
            statusHtml = '<span class="pill no">⚠ 数据不一致 · 已交主办方仲裁</span>';
        }

        var head = '<div class="tg-match-head">' +
            '<div><span class="badge info">' + esc(m.label) + '</span>' +
            (m.bestOf ? '<span class="badge dim" style="margin-left:6px">BO' + m.bestOf + '</span> ' : '') + statusHtml + '</div>' +
            '<div class="admin-actions" style="margin:0">' + ops + '</div></div>';

        var vs = '<div class="tg-match-vs">' +
            '<div class="tg-p"><b>' + myName + '</b><small>我</small></div>' +
            '<div class="tg-vsmid">' + scoreHtml + '<span class="pill dim">VS</span></div>' +
            '<div class="tg-p"><b>' + oppName + '</b><small>' + (oppBn || '对手') + '</small>' +
            (oppUid && String(oppUid) === String(state.login.uid) ? '' : '') + '</div></div>';

        // 双方上报详情（仅双方可见）
        var details = '';
        if (m.reports) {
            var repHtml = '';
            var selfRep = m.mySlot === 'A' ? m.reports.A : m.reports.B;
            var oppRep = m.mySlot === 'A' ? m.reports.B : m.reports.A;
            if (selfRep) repHtml += reportLine('我方上报', selfRep, myName, oppName);
            if (oppRep) repHtml += reportLine('对方上报', oppRep, oppName, myName);
            if (repHtml) details = '<div class="tg-report-box">' + repHtml + '</div>';
        }
        if (m.status === 'disputed' && m.note) {
            details += '<p class="tg-note-line" style="color:var(--red)">⚑ ' + esc(m.note) + '</p>';
        }

        return '<div class="tg-match-card">' + head + vs + banCardHtml(m) + details + '</div>';
    }

    /* 职业 Ban 条：双盲提交（双方提交后才互相公开）；轮空场不显示 */
    function banCardHtml(m) {
        var b = m.ban;
        if (!b || !b.enabled || m.status === 'bye') return '';
        var my = b.my;
        var c = '<div class="tg-ban-line">';
        if (b.open) {
            c += '<span class="pill ok">职业 Ban 已互相公开：你禁用 ' + esc(clsName((my && my.cls) || null)) +
                ' · 对方禁用 ' + esc(clsName((b.opp && b.opp.cls) || null)) + '</span>';
            if (m.status === 'pending') c += '<span class="dim">可以开始比赛，打完后在下方上报比分</span>';
        } else if (m.status === 'confirmed') {
            return '';   // 主办方裁定等未完成 Ban 即结束的场次，不再显示 Ban 操作
        } else if (my && my.done) {
            c += '<span class="pill info">🔨 我的 Ban：' + esc(clsName(my.cls)) + '（已锁定）</span>' +
                '<span class="pill wait">等待对方提交 Ban…</span>';
        } else {
            c += '<button type="button" class="admin-btn primary js-ban" data-id="' + m.id + '">🔨 提交职业 Ban</button>' +
                '<span class="dim">' + ((b.opp && b.opp.done) ? '对方已提交 · 你提交后互相公开' : '双方各禁对方 1 职业 · 提交后锁定、互相公开') + '</span>';
        }
        c += '</div>';
        return c;
    }

    // 以“我”的视角解析比分 [我的胜场, 对方胜场]：终局取 score，否则取任一方申报
    function myViewScore(m) {
        if (m.status === 'confirmed' && m.scoreA != null && m.scoreB != null) {
            return m.mySlot === 'A' ? [m.scoreA, m.scoreB] : [m.scoreB, m.scoreA];
        }
        if (!m.reports) return null;
        var selfRep = m.mySlot === 'A' ? m.reports.A : m.reports.B;
        var oppRep = m.mySlot === 'A' ? m.reports.B : m.reports.A;
        if (selfRep) return [selfRep.wins, selfRep.opp];
        if (oppRep) return [oppRep.opp, oppRep.wins];
        return null;
    }

    // 展示一条上报，带双方名字与比分，例如「南曦 1 : 2 测试选手」，一眼看懂谁赢谁负
    function reportLine(title, rep, winnerName, loserName) {
        if (!rep) return '<p><b>' + esc(title) + '：</b><span class="pill dim">未上报</span></p>';
        var h = '<p style="margin:4px 0"><b>' + esc(title) + '：</b>' +
            winnerName + ' <b style="color:var(--gold)">' + rep.wins + ' : ' + rep.opp + '</b> ' + loserName +
            (rep.time ? ' <span style="color:var(--text-muted);font-size:.82em">(' + esc(rep.time) + ')</span>' : '') + '</p>';
        if (rep.note) h += '<p style="margin:0 0 2px 10px;color:var(--text-muted)">备注：' + esc(rep.note) + '</p>';
        return h;
    }

    /* ---------- 上报弹窗 ---------- */
    function openReport(matchId) {
        var m = null;
        state.bracket.matches.forEach(function (x) { if (x.id === matchId) m = x; });
        if (!m) return;
        reportCtx = m;
        var opp = myOpponent(m);
        $('report-vs').textContent = '对阵：' + state.login.nick + ' VS ' + (opp ? opp.nick : '对手') +
            (opp && opp.battletag ? '（' + opp.battletag + '）' : '') +
            ' · 本场 BO' + (m.bestOf || state.event.bestOf) + '（先到 ' + (m.firstTo || state.event.firstTo) + ' 胜）';
        buildScoreOptions();
        qs('#rpt-note').value = '';
        $('report-msg').textContent = '';
        $('report-modal').hidden = false;
    }

    function buildScoreOptions() {
        var ft = (reportCtx && reportCtx.firstTo) || state.event.firstTo;
        var bo = (reportCtx && reportCtx.bestOf) || state.event.bestOf;
        var sel = qs('#rpt-score');
        var html = '';
        var list = [];
        for (var w = 0; w <= ft; w++) {
            for (var o = 0; o <= ft; o++) {
                if (Math.max(w, o) === ft && w !== o) list.push([w, o]);
            }
        }
        list.sort(function (a, b) { return (a[0] - a[1]) - (b[0] - b[1]); });
        list.forEach(function (p) {
            var w = p[0], o = p[1];
            var tag = w === ft ? '（我方胜）' : '（我方负）';
            var label = w + ' : ' + o + ' ' + tag;
            html += '<option value="' + w + ':' + o + '">' + label + '</option>';
        });
        sel.innerHTML = html;
    }

    function bindModal() {
        if (!$('report-modal')) return;   // 对阵页（bracket.html）无上报弹窗，跳过
        qsa('[data-close="report-modal"]').forEach(function (el) {
            el.addEventListener('click', function () { var m = $('report-modal'); if (m) m.hidden = true; });
        });
        var btn = qs('#rpt-submit');
        if (btn) btn.addEventListener('click', submitReport);
    }

    function submitReport() {
        var m = reportCtx;
        if (!m) return;
        var msg = qs('#report-msg');
        var score = qs('#rpt-score').value.split(':');
        var wins = parseInt(score[0], 10), opp = parseInt(score[1], 10);
        var note = qs('#rpt-note').value.trim();
        var btn = qs('#rpt-submit');
        btn.disabled = true;
        msg.textContent = '正在提交…';
        api('report', {
            method: 'POST',
            body: { match_id: m.id, wins: wins, opp: opp, note: note }
        }).then(function (j) {
            toast(j.message);
            $('report-modal').hidden = true;
            return loadState();
        }).then(renderAll).catch(function (e) {
            msg.textContent = e.message;
            btn.disabled = false;
        });
    }

    function withdrawReport(matchId) {
        if (!window.confirm('确定撤回本次上报吗？撤回后可以重新填写（对方上报后将无法撤回）。')) return;
        api('withdraw', { method: 'POST', body: { match_id: matchId } })
            .then(function (j) { toast(j.message); return loadState(); })
            .then(renderAll)
            .catch(function (e) { toast(e.message, true); });
    }

    /* ---------- 职业 Ban 弹窗（双盲） ---------- */
    function openBan(matchId) {
        var m = null;
        state.bracket.matches.forEach(function (x) { if (x.id === matchId) m = x; });
        if (!m) return;
        var opp = myOpponent(m);
        banCtx = m;
        banPick = 0;
        qs('#ban-vs').textContent = '对阵：' + state.login.nick + ' VS ' + (opp ? opp.nick : '对手') +
            ' · 本场 BO' + (m.bestOf || state.event.bestOf || 3);
        qs('#ban-tip').textContent = '从炉石传说 11 个职业中选择 1 个禁用。提交后立即锁定；双方都提交后互相公开，未完成 Ban 的场次无法上报比分。';
        qs('#ban-msg').textContent = '';
        qs('#ban-picked').textContent = '';
        qs('#ban-submit').disabled = false;
        renderBanGrid();
        $('ban-modal').hidden = false;
    }

    function renderBanGrid() {
        var grid = qs('#ban-grid');
        grid.innerHTML = HS_CLASSES.map(function (name, i) {
            return '<button type="button" class="tg-cls" data-c="' + (i + 1) + '">' + name + '</button>';
        }).join('');
        qsa('.tg-cls', grid).forEach(function (btn) {
            btn.addEventListener('click', function () {
                qsa('.tg-cls', grid).forEach(function (x) { x.classList.remove('on'); });
                btn.classList.add('on');
                banPick = parseInt(btn.getAttribute('data-c'), 10);
                qs('#ban-picked').textContent = '已选择禁用：' + HS_CLASSES[banPick - 1];
            });
        });
    }

    function submitBan() {
        if (!banCtx) return;
        if (!banPick) { qs('#ban-msg').textContent = '请先选择要禁用的职业。'; return; }
        var msg = qs('#ban-msg');
        var btn = qs('#ban-submit');
        btn.disabled = true;
        msg.textContent = '正在提交…';
        api('match_ban', {
            method: 'POST',
            body: { match_id: banCtx.id, cls: banPick }
        }).then(function (j) {
            toast(j.message);
            $('ban-modal').hidden = true;
            return loadState();
        }).then(renderAll).catch(function (e) {
            msg.textContent = e.message;
            btn.disabled = false;
        });
    }

    function bindBan() {
        if (!$('ban-modal')) return;   // 对阵页（bracket.html）无职业 Ban 弹窗，跳过
        qsa('[data-close="ban-modal"]').forEach(function (el) {
            el.addEventListener('click', function () { var m = $('ban-modal'); if (m) m.hidden = true; });
        });
        var btn = qs('#ban-submit');
        if (btn) btn.addEventListener('click', submitBan);
    }

    /* ============ 对阵表（赛程图） ============ */
    function renderBracket() {
        var box = $('bracket-box');
        if (!box) return;   // 赛事主页已不含对阵表（对阵独立成页），仅 battle / bracket 页渲染
        var br = state.bracket;
        var ev = state.event;
        if (!br.matches.length) {
            if (ev.stage === 'signup') {
                var fmtHint = '';
                if (ev.format === 'double') fmtHint = ' · 本场采用<b>双败淘汰</b>（胜者组 + 败者组）';
                else if (ev.format === 'grouped') fmtHint = ' · 本场采用<b>分组双败</b>（先按小组逐组打完小组赛，各组出线者进入决赛日）';
                box.innerHTML = '<div class="br-empty">报名截止后，系统将按报名人数随机抽签生成对阵。<br>（当前已确认报名 ' +
                    state.approvedCount + ' 人' + fmtHint + '）</div>';
            } else {
                box.innerHTML = '<div class="br-empty">暂无对阵数据</div>';
            }
            return;
        }
        var byRound = {};
        br.matches.forEach(function (m) {
            if (!byRound[m.round]) byRound[m.round] = [];
            byRound[m.round].push(m);
        });
        var fmt = (br.format === 'double' || br.format === 'grouped') ? br.format : ev.format;
        if (fmt === 'double') box.innerHTML = renderDoubleBracket(byRound);
        else if (fmt === 'grouped') box.innerHTML = renderGroupedBracket();
        else box.innerHTML = renderSingleBracket(byRound);
    }

    /* —— 单败：轮次从左到右列式展示（只展示已生成的轮次） —— */
    function renderSingleBracket(byRound) {
        var br = state.bracket;
        var rounds = br.rounds || 1;
        var html = '<div class="br-col">';
        for (var r = 1; r <= rounds; r++) {
            if (!byRound[r]) continue;
            var done = 0, total = byRound[r].length;
            byRound[r].forEach(function (m) { if (m.status === 'confirmed' || m.status === 'bye') done++; });
            var label = byRound[r][0] && byRound[r][0].label ? byRound[r][0].label : ('第 ' + r + ' 轮');
            var boTxt = byRound[r][0] && byRound[r][0].bestOf ? (' · BO' + byRound[r][0].bestOf) : '';
            var roundStats = (br.roundStats || []).filter(function (s) { return s.round === r; })[0];
            if (roundStats) { done = roundStats.done; total = roundStats.total; }
            html += '<div class="br-round"><div class="br-round-title">' + esc(label) + esc(boTxt) +
                '<small>' + done + '/' + total + ' 场完成</small></div><div class="br-list">';
            byRound[r].sort(function (a, b) { return a.pos - b.pos; });
            byRound[r].forEach(function (m) { html += bracketMatch(m); });
            html += '</div></div>';
        }
        html += '</div>';
        return html;
    }

    /* —— 双败：经典赛程图（胜者组在上 / 败者组在下 / 总决赛在右；M=场次号；未定槽位显示 TBD 并接 → 箭头） —— */
    function renderDoubleBracket(byRound) {
        var br = state.bracket;
        var ev = state.event;
        var plan = (br.plan && br.plan.length) ? br.plan : [];
        if (!plan.length) return '<div class="br-empty">暂无对阵数据</div>';

        // 全局场次号：按阶段累计 cards 推算（未生成的阶段也可给出可读编号 M）
        var cum = []; var acc = 0;
        plan.forEach(function (p) { cum.push(acc); acc += (p.cards || 0); });
        function idAt(idx, pos) { return (cum[idx] || 0) + pos; }

        // 已生成比赛：pool#pr#pos -> match
        var mByKey = {};
        br.matches.forEach(function (m) { mByKey[m.pool + '#' + m.pr + '#' + m.pos] = m; });

        // 按池分组，保持组内顺序
        var wPh = plan.filter(function (p) { return p.pool === 'W'; });
        var lPh = plan.filter(function (p) { return p.pool === 'L'; });
        var fPh = plan.filter(function (p) { return p.pool === 'F'; });

        var html = '<div class="de-legend">' +
            '<span class="lg lg-w">胜者组</span>' +
            '<span class="lg lg-l">败者组</span>' +
            '<span class="lg lg-f">总决赛</span>' +
            '<span class="lg lg-dim">输两场淘汰 · M=场次号 · 未定槽位显示 TBD</span></div>';

        html += '<div class="de-bracket"><div class="de-body">';
        if (wPh.length) html += deLane(wPh, 'W', br, ev, mByKey, idAt, plan);
        if (lPh.length) html += deLane(lPh, 'L', br, ev, mByKey, idAt, plan);
        html += '</div>';
        html += deFinal(fPh, br, ev, mByKey, idAt, plan);
        html += '</div>';
        return html;
    }

    /* —— 分组双败：每个小组一个赛区 + 决赛日赛区，自上而下按“逐日进行”的顺序排布 —— */
    function renderGroupedBracket() {
        var br = state.bracket;
        var ev = state.event;
        var sections = (br.sections && br.sections.length) ? br.sections : [];
        var plan = (br.plan && br.plan.length) ? br.plan : [];
        if (!sections.length || !plan.length) return '<div class="br-empty">暂无对阵数据</div>';

        var mByKey = {};
        br.matches.forEach(function (m) { mByKey[(m.sec || '') + '|' + m.pool + '#' + m.pr + '#' + m.pos] = m; });

        function geKey(sec, pool, pr, pos) { return sec + '|' + pool + '#' + pr + '#' + pos; }

        var legend = '<div class="de-legend">' +
            '<span class="lg lg-w">胜者组（BO3）</span>' +
            '<span class="lg lg-l">败者组（BO1 · 决赛BO3）</span>' +
            '<span class="lg lg-f">小组决赛（BO5）</span>' +
            '<span class="lg lg-dim">每组决出 1 名出线 → 决赛日 · 未定槽位显示 TBD</span></div>';

        var html = legend + '<div class="ge-wrap">';
        sections.forEach(function (sec) {
            var phs = plan.filter(function (p) { return p.sec === sec.id; });
            if (!phs.length) return;
            var wPh = phs.filter(function (p) { return p.pool === 'W'; });
            var lPh = phs.filter(function (p) { return p.pool === 'L'; });
            var fPh = phs.filter(function (p) { return p.pool === 'F'; });

            var isFinal = sec.kind === 'final';
            var headTxt, desc;
            if (isFinal) {
                headTxt = '决赛日 · ' + (sec.size || '四强') + ' 名小组出线者双败决冠军';
                desc = '阶段对局 BO5 · 总决赛 BO7';
            } else {
                headTxt = sec.name + ' · ' + sec.size + ' 人 · 决出 1 名出线';
                desc = '胜者组 BO3 · 败者组 BO1 · 败者组决赛 BO3 · 小组决赛 BO5';
            }
            html += '<div class="ge-block' + (isFinal ? ' ge-final' : '') + '" data-sec="' + sec.id + '">' +
                '<div class="ge-head"><b class="ge-sec">' + esc(headTxt) + '</b>' +
                '<span class="ge-desc">' + esc(desc) + '</span></div>';

            html += '<div class="de-bracket"><div class="de-body">';
            if (wPh.length) html += geLane(wPh, 'W', plan, mByKey, ev, geKey);
            if (lPh.length) html += geLane(lPh, 'L', plan, mByKey, ev, geKey);
            html += '</div>';
            if (fPh.length) html += geFinal(sec, fPh[0], plan, mByKey, ev, geKey);
            html += '</div>';

            html += '<div class="ge-foot">' + (isFinal
                ? (ev.stage === 'finished' ? '赛事结束 · 胜者即为冠军' : '胜者组冠军 vs 败者组冠军 · 总决赛 BO' + (fPh[0] ? fPh[0].bo : 7))
                : (br.hasFinal ? '本组全部结束后，组内出线者进入下方决赛日' : '本组全部结束后，组内胜者即赛事冠军')) + '</div>';
            html += '</div>';
        });
        html += '</div>';
        return html;
    }

    function geLane(phs, pool, plan, mByKey, ev, geKey) {
        var html = '<div class="de-lane ' + (pool === 'W' ? 'de-wb' : 'de-lb') + '">';
        phs.forEach(function (ph, i) {
            html += geColumn(ph, plan, mByKey, ev, geKey);
            html += (i < phs.length - 1) ? '<div class="de-arrow">→</div>' : '';
        });
        html += '<div class="de-arrow">→</div>' + geAdvance(pool, phs, mByKey, ev, geKey);
        html += '</div>';
        return html;
    }

    function geColumn(ph, plan, mByKey, ev, geKey) {
        var pool = ph.pool, cards = ph.cards || 0;
        var idx = plan.indexOf(ph);
        var round = idx + 1;
        var on = round === (ev.round || -1) ? ' on' : '';
        var cls = 'br-round pool-' + pool.toLowerCase() + on;
        var items = [], done = 0, total = 0;
        for (var j = 1; j <= cards; j++) {
            var m = mByKey[geKey(ph.sec, pool, ph.pr, j)];
            if (m) { items.push(m); total++; if (m.status === 'confirmed' || m.status === 'bye') done++; }
            else items.push(null);
        }
        var small = (total ? (done + '/' + total + ' 场完成') : ('待定 · ' + cards + ' 场')) + ' · BO' + (ph.bo || 3);
        var h = '<div class="' + cls + '"><div class="br-round-title">' + esc(ph.label) +
            '<small>' + esc(small) + '</small></div><div class="br-list">';
        for (var q = 0; q < items.length; q++) {
            if (items[q]) h += '<div class="br-mwrap"><span class="br-mnum">M' + items[q].id + '</span>' + bracketMatch(items[q]) + '</div>';
            else h += '<div class="br-mwrap"><span class="br-mnum">·</span>' + placeholderBox() + '</div>';
        }
        h += '</div></div>';
        return h;
    }

    function geAdvance(pool, phs, mByKey, ev, geKey) {
        var name = '';
        var last = phs[phs.length - 1];
        for (var j = 1; last && j <= (last.cards || 0); j++) {
            var m = mByKey[geKey(last.sec, last.pool, last.pr, j)];
            if (m && (m.status === 'confirmed' || m.status === 'bye') && m.winner != null) { name = winnerNick(m); break; }
        }
        var tag = pool === 'W' ? '胜者组出线' : '败者组出线';
        return '<div class="br-advance ' + (pool === 'W' ? 'adv-w' : 'adv-l') + '">' +
            '<span class="adv-tag">' + tag + '</span>' +
            '<div class="adv-name">' + (name ? esc(name) : '<b class="tbd-txt">TBD</b>') + '</div></div>';
    }

    function geFinal(sec, f, plan, mByKey, ev, geKey) {
        var br = state.bracket;
        var m = mByKey[geKey(sec.id, 'F', 1, 1)];
        var wb = '', lb = '';
        var lastW = null, lastL = null;
        plan.forEach(function (p) { if (p.sec === sec.id) { if (p.pool === 'W') lastW = p; if (p.pool === 'L') lastL = p; } });
        if (lastW && lastL) {
            for (var j = 1; j <= (lastW.cards || 0); j++) {
                var mw = mByKey[geKey(sec.id, 'W', lastW.pr, j)];
                if (mw && (mw.status === 'confirmed' || mw.status === 'bye') && mw.winner != null) { wb = winnerNick(mw); break; }
            }
            for (var q = 1; q <= (lastL.cards || 0); q++) {
                var ml = mByKey[geKey(sec.id, 'L', lastL.pr, q)];
                if (ml && (ml.status === 'confirmed' || ml.status === 'bye') && ml.winner != null) { lb = winnerNick(ml); break; }
            }
        }
        var slotA = (m && m.playerA) ? esc(m.playerA.nick) : (wb ? esc(wb) : '<b class="tbd-txt">TBD</b>');
        var slotB = (m && m.playerB) ? esc(m.playerB.nick) : (lb ? esc(lb) : '<b class="tbd-txt">TBD</b>');
        var stTxt = m ? esc(m.statusText || '') : '待定';
        var isFinal = sec.kind === 'final';
        var note = isFinal
            ? (ev.gfReset ? '若<b>败者组冠军</b>赢下首战，双方各带一负，须加赛「决胜局」再决冠军；胜者组冠军赢下首战即夺冠。' : '败者组冠军赢下总决赛即夺冠。')
            : '本场为<b>小组决赛</b>：胜者以小组第 1 身份出线，进入决赛日。';
        return '<div class="de-final-col"><div class="de-arrow">→</div>' +
            '<div class="br-final-wrap"><span class="br-mnum">' + esc(f.label) + (m ? (' · M' + m.id) : '') + '</span>' +
            '<div class="br-match">' +
            '<div class="slot fin fin-a"><span class="fin-tag">' + (lastW ? '胜者组晋级' : '晋级') + '</span><b>' + slotA + '</b></div>' +
            '<div class="slot fin fin-b"><span class="fin-tag">' + (lastL ? '败者组晋级' : '晋级') + '</span><b>' + slotB + '</b></div>' +
            '<div class="br-status"><span class="pill dim">' + stTxt + '</span></div></div>' +
            '<div class="br-final-note">' + note + '</div></div></div>';
    }

    /* 某池（胜者组 / 败者组）的通道：各列从左到右、列间 → 箭头，末尾接晋级位 */
    function deLane(phases, pool, br, ev, mByKey, idAt, plan) {
        var html = '<div class="de-lane ' + (pool === 'W' ? 'de-wb' : 'de-lb') + '">';
        phases.forEach(function (ph, i) {
            var idx = plan.indexOf(ph);
            html += deColumn(ph, idx, br, ev, mByKey, idAt);
            html += (i < phases.length - 1) ? '<div class="de-arrow">→</div>' : '';
        });
        html += '<div class="de-arrow">→</div>' + advanceBox(pool, br, mByKey, plan);
        html += '</div>';
        return html;
    }

    /* 双败某一列的渲染：真实场次 + 未开始的 TBD 占位卡，均带 M 场次号 */
    function deColumn(ph, idx, br, ev, mByKey, idAt) {
        var pool = ph.pool, cards = ph.cards || 0;
        var round = idx + 1; // 计划第 idx 个阶段 = round idx+1
        var cls = 'br-round pool-' + pool.toLowerCase() + (round === (ev.round || -1) ? ' on' : '');
        var items = [], done = 0, total = 0;
        for (var j = 1; j <= cards; j++) {
            var m = mByKey[pool + '#' + ph.pr + '#' + j];
            if (m) { items.push(m); total++; if (m.status === 'confirmed' || m.status === 'bye') done++; }
            else items.push(null);
        }
        var small = total ? (done + '/' + total + ' 场完成') : ('待定 · ' + cards + ' 场');
        var h = '<div class="' + cls + '"><div class="br-round-title">' + esc(ph.label) +
            '<small>' + esc(small) + '</small></div><div class="br-list">';
        for (var q = 0; q < items.length; q++) {
            if (items[q]) h += '<div class="br-mwrap"><span class="br-mnum">M' + items[q].id + '</span>' + bracketMatch(items[q]) + '</div>';
            else h += '<div class="br-mwrap"><span class="br-mnum">M' + idAt(idx, q + 1) + '</span>' + placeholderBox() + '</div>';
        }
        h += '</div></div>';
        return h;
    }

    /* 尚未产生选手的空位（TBD）比赛卡 */
    function placeholderBox() {
        return '<div class="br-match tbd">' +
            '<div class="slot"><b class="tbd-txt">TBD</b></div>' +
            '<div class="slot"><b class="tbd-txt">TBD</b></div></div>';
    }

    /* 晋级位：该池最后一阶段（胜者组决赛 / 败者组决赛）的胜者 */
    function advanceBox(pool, br, mByKey, plan) {
        var last = null, idx = -1;
        plan.forEach(function (p, i) { if (p.pool === pool) { last = p; idx = i; } });
        var name = '';
        for (var j = 1; last && j <= (last.cards || 0); j++) {
            var m = mByKey[pool + '#' + last.pr + '#' + j];
            if (m && (m.status === 'confirmed' || m.status === 'bye') && m.winner != null) {
                name = winnerNick(m);
                break;
            }
        }
        var tag = pool === 'W' ? '胜者组晋级' : '败者组晋级';
        return '<div class="br-advance ' + (pool === 'W' ? 'adv-w' : 'adv-l') + '">' +
            '<span class="adv-tag">' + tag + '</span>' +
            '<div class="adv-name">' + (name ? esc(name) : '<b class="tbd-txt">TBD</b>') + '</div></div>';
    }

    /* 右侧总决赛列：胜者组冠军 vs 败者组冠军（含决胜局说明） */
    function deFinal(fPh, br, ev, mByKey, idAt, plan) {
        if (!fPh.length) return '';
        var f = fPh[0]; // pr=1 首战
        var idx = plan.indexOf(f);
        var m = mByKey['F#1#1'];
        var idVal = m ? m.id : idAt(idx, 1);
        var wb = championName('W', br, mByKey, plan);
        var lb = championName('L', br, mByKey, plan);
        var slotA = (m && m.playerA) ? esc(m.playerA.nick) : (wb ? esc(wb) : '<b class="tbd-txt">TBD</b>');
        var slotB = (m && m.playerB) ? esc(m.playerB.nick) : (lb ? esc(lb) : '<b class="tbd-txt">TBD</b>');
        var stTxt = m ? esc(m.statusText || '') : '待定';
        var note = ev.gfReset
            ? '若<b>败者组冠军</b>赢下首战，双方各带一负，须加赛「决胜局」再决冠军；胜者组冠军赢下首战即夺冠。'
            : '败者组冠军赢下总决赛即夺冠（胜者组冠军仍只需一胜）。';
        return '<div class="de-final-col"><div class="de-arrow">→</div>' +
            '<div class="br-final-wrap"><span class="br-mnum">总决赛 M' + idVal + '</span>' +
            '<div class="br-match">' +
            '<div class="slot fin fin-a"><span class="fin-tag">胜者组晋级</span><b>' + slotA + '</b></div>' +
            '<div class="slot fin fin-b"><span class="fin-tag">败者组晋级</span><b>' + slotB + '</b></div>' +
            '<div class="br-status"><span class="pill dim">' + stTxt + '</span></div></div>' +
            '<div class="br-final-note">' + note + '</div></div></div>';
    }

    /* 取某池冠军昵称（最新已生成阶段胜者） */
    function championName(pool, br, mByKey, plan) {
        var last = null;
        plan.forEach(function (p) { if (p.pool === pool) last = p; });
        if (!last) return '';
        for (var j = 1; j <= (last.cards || 0); j++) {
            var m = mByKey[pool + '#' + last.pr + '#' + j];
            if (m && (m.status === 'confirmed' || m.status === 'bye') && m.winner != null) return winnerNick(m);
        }
        return '';
    }

    function winnerNick(m) {
        var a = m.playerA, b = m.playerB;
        if (a && String(m.winner) === String(a.uid)) return a.nick;
        if (b && String(m.winner) === String(b.uid)) return b.nick;
        return a ? a.nick : (b ? b.nick : '');
    }

    /* 遗留（单败仍用）：尚未产生选手的空位比赛卡 */
    function placeholderMatch() {
        return '<div class="br-match tbd">' +
            '<div class="slot"><b class="tbd-txt">TBD</b></div>' +
            '<div class="slot"><b class="tbd-txt">TBD</b></div>' +
            '<div class="br-status"><span class="pill dim">待定 · 上一阶段出结果后显示对阵</span></div></div>';
    }

    function playerSlotName(p) {
        if (!p) return '<b class="tbd-txt">TBD</b>';
        return esc(p.nick) + (p.battletag ? '<span class="bn"> · ' + esc(p.battletag) + '</span>' : '');
    }

    function bracketMatch(m) {
        var a = m.playerA, b = m.playerB;
        var statusTxt = esc(m.statusText || '');
        var note = m.note ? '<span title="' + esc(m.note) + '">⚑</span>' : '';
        var left, right;

        if (m.status === 'bye') {
            left = '<div class="slot win bye"><b>' + playerSlotName(a) + '</b><span class="badge info" style="padding:1px 8px;font-size:11px">轮空晋级</span></div>';
            right = '<div class="slot lose"><b style="color:var(--text-muted)">—</b></div>';
        } else {
            var aWin = m.winner != null && String(m.winner) === String(a && a.uid);
            var bWin = m.winner != null && String(m.winner) === String(b && b.uid);
            var aScore = m.scoreA != null ? m.scoreA : '';
            var bScore = m.scoreB != null ? m.scoreB : '';
            left = '<div class="slot ' + (a ? (aWin ? 'win' : (m.winner ? 'lose' : '')) : '') + '">' +
                '<b>' + playerSlotName(a) + '</b>' + (aScore !== '' ? '<span class="s">' + aScore + '</span>' : '') + '</div>';
            right = '<div class="slot ' + (b ? (bWin ? 'win' : (m.winner ? 'lose' : '')) : '') + '">' +
                '<b>' + playerSlotName(b) + '</b>' + (bScore !== '' ? '<span class="s">' + bScore + '</span>' : '') + '</div>';
        }
        var stCls = m.status === 'confirmed' ? 'ok' : m.status === 'disputed' ? 'no' : m.status === 'bye' ? 'info' : 'dim';
        var st = '<span class="pill ' + stCls + '" style="font-size:11px;padding:0 8px">' + statusTxt + '</span>';
        var banChip = '';
        if (m.ban && m.ban.open && m.ban.a && m.ban.b) {
            banChip = '<span class="pill info" title="双方公开的职业 Ban" style="font-size:10px;padding:0 6px">🔨 ' +
                esc(clsName(m.ban.a.cls)) + '｜' + esc(clsName(m.ban.b.cls)) + '</span>';
        }
        return '<div class="br-match">' + left + right +
            '<div class="br-status"><span>' + st + '</span><span>' + note + '</span>' + banChip + '</div></div>';
    }

    /* ============ 参赛选手 ============ */
    function renderPlayers() {
        var box = $('players-box');
        if (!box) return;
        var approved = state.approved || [];
        if (!approved.length) {
            box.innerHTML = '<div class="br-empty">暂无可展示选手 —— 快来报名吧！</div>';
            return;
        }
        var subLimit = (state.event && state.event.subLimit) || 0;
        var subs = state.substitutes || [];
        var h = '<p style="color:var(--text-muted);font-size:.85rem;margin-bottom:4px">已确认参赛 ' + approved.length + ' 人'
            + (subLimit > 0 ? ('（替补席 ' + subs.length + ' / ' + subLimit + '）') : '') + '</p>' +
            '<div class="tg-player-grid">' + approved.map(function (p) {
                return '<div class="tg-player"><b>' + esc(p.nick) + '</b>' +
                    '<small>报名号 #' + p.uid + '</small>' +
                    '<span class="bt">' + esc(p.battletag) + '</span></div>';
            }).join('') + '</div>';
        // 替补席（正选缺席时由主办方安排顶替）
        if (subLimit > 0) {
            h += '<p style="color:var(--text-muted);font-size:.85rem;margin:16px 0 4px">🪑 替补席 ' + subs.length + ' / ' + subLimit
                + '（正选有人缺席时，由主办方安排顶替上场）</p>';
            h += subs.length
                ? '<div class="tg-player-grid">' + subs.map(function (p) {
                    return '<div class="tg-player sub"><b>' + esc(p.nick) + '</b>' +
                        '<small>报名号 #' + p.uid + '</small>' +
                        '<span class="bt">' + esc(p.battletag) + '</span></div>';
                }).join('') + '</div>'
                : '<div class="br-empty" style="padding:14px">替补席暂空</div>';
        }
        box.innerHTML = h;
    }

    /* ============ 赛事手册 ============ */
    // 是否配置了职业 Ban（分轮表里任一 Ban 勾选，或全局开启）
    function eventHasBan(ev) {
        if (ev.banEnabled) return true;
        return (ev.rounds || []).some(function (r) { return r.ban; });
    }
    // 轮段范围文本（roundSegs 段 → "第N轮 / 第N~M轮"）
    function segRangeText(s) {
        return s.from === s.to ? '第' + s.from + '轮' : '第' + s.from + '~' + s.to + '轮';
    }
    // 分轮表里启用了 Ban 的轮段（后端已把逐轮配置压缩为 roundSegs；无该字段时由 rounds 手动压缩兜底）
    function banSegs(ev) {
        var segs = ev.roundSegs;
        if (segs) return segs.filter(function (s) { return s.ban; });
        var out = [], prev = null;
        (ev.rounds || []).forEach(function (r, i) {
            var cur = !!r.ban;
            if (prev && prev.ban === cur) { prev.to = i + 1; }
            else { prev = { from: i + 1, to: i + 1, ban: cur }; out.push(prev); }
        });
        return out.filter(function (s) { return s.ban; });
    }
    // 启用了 Ban 的轮段文本（如 "第1~2轮、第4轮"）；返回 '' 表示全轮启用
    function banSegText(ev) {
        var parts = banSegs(ev).map(segRangeText);
        if (parts.length) return parts.join('、');
        var start = ev.banStartRound || 1;
        return (ev.banEnabled && start > 1) ? ('第 ' + start + ' 轮起') : '';
    }
    // 职业 Ban 规则说明：按「分轮表启用段 / 全局开启」动态生成描述
    function banRuleDesc(ev, html) {
        var banTxt = (html ? '<b style="color:var(--gold)">禁用对方 1 个职业</b>' : '禁用对方 1 个职业');
        var segs = banSegs(ev);
        if (segs.length) {
            return '以下轮次启用（' + segs.map(segRangeText).join('、') + '）：双方在开赛前各自从炉石 11 个职业中' + banTxt +
                '；提交后锁定，双方都提交后互相公开。未完成 Ban 的场次无法上报比分。';
        }
        if (ev.banEnabled) {
            var start = ev.banStartRound || 1;
            return (start > 1 ? '自第 ' + start + ' 轮起，每场' : '每场') +
                '双方在开赛前各自从炉石 11 个职业中' + banTxt +
                '；提交后锁定，双方都提交后互相公开。未完成 Ban 的场次无法上报比分。';
        }
        return '本赛事未启用职业 Ban';
    }

    function renderManual() {
        var box = $('manual-box');
        if (!box) return;
        var ev = state.event;
        var rules = ev.rules || '';
        var h = '';
        if (ev.intro) h += '<p>' + nl2br(ev.intro) + '</p>';
        // 基本赛制表
        var modeName = (ev.deckRule && ev.deckRule !== 'free' && ev.deckRuleName)
            ? ev.deckRuleName : 'BO 常规（自由组卡）';
        var isDouble = ev.format === 'double';
        var isGrouped = ev.format === 'grouped';
        var elimName = isDouble ? '双败淘汰' : (isGrouped ? '分组双败' : '单败淘汰');
        var formatTxt = ev.roundsBrief
            ? ('炉石传说 · 标准模式 · 分轮赛制（' + ev.roundsBrief + '）' + elimName + '制')
            : ('炉石传说 · 标准模式 · ' + modeName + ' ' + elimName + '制');
        if (isGrouped) formatTxt = '炉石传说 · 标准模式 · 分组双败制（选手分成若干小组，小组双败出线 → 决赛日双败决冠军）';
        h += '<table><tbody>' +
            '<tr><th style="width:110px">主办方</th><td>' + esc(ev.organizer || '—') + (ev.contact ? '（联系：' + esc(ev.contact) + '）' : '') + '</td></tr>' +
            '<tr><th>比赛模式</th><td>' + esc(formatTxt) + '</td></tr>' +
            '<tr><th>单场赛制</th><td>' + (isGrouped
                ? '小组赛：胜者组 BO3 / 败者组 BO1 / 小组决赛 BO5；决赛日：双败 BO5、总决赛 BO7'
                : esc(ev.bestOfText || ('BO' + ev.bestOf)) + '，每场先到对应胜场数者晋级') + '（对阵卡片上标注了该场 BO）</td></tr>' +
            (ev.deckRuleDesc ? '<tr><th>卡组规则</th><td>' + esc(ev.deckRuleDesc) + '</td></tr>' : '') +
            (eventHasBan(ev) ? '<tr><th>职业 Ban</th><td>' + banRuleDesc(ev, true) + '</td></tr>' : '') +
            '<tr><th>报名方式</th><td>本页注册账号 → 填写战网 ID 报名（账号名可与战网 ID 不同）</td></tr>' +
            ((ev.groups && ev.groups.length) ? '<tr><th>赛事群</th><td>' + ev.groups.map(groupChip).join(' ') + '</td></tr>' : '') +
            '<tr><th>报名审核</th><td>' + (ev.autoApprove ? '报名后自动通过，主办方保留驳回权利' : '报名后由主办方人工审核') + '</td></tr>' +
            (ev.regDeadline ? '<tr><th>报名截止</th><td>' + esc(ev.regDeadline) + '</td></tr>' : '') +
            '<tr><th>数据上报</th><td>每场结束后双方选手<b style="color:var(--gold)">分别</b>上报比分（我方胜场 : 对方胜场），系统自动核对，一致即通过；不一致进入争议，由主办方仲裁</td></tr>' +
            '</tbody></table>';
        if (rules) {
            var parts = rules.split(/\n{2,}/);
            parts.forEach(function (p) {
                var t = p.trim();
                if (!t) return;
                h += '<p>' + nl2br(t) + '</p>';
            });
        } else {
            var li = [];
            li.push('<li>报名：注册账号后填写<b>战网 ID</b> 报名；赛前保持战网在线、加对手好友以便约战。</li>');
            if (isDouble) {
                li.push('<li>对阵：系统随机抽签生成<b>双败淘汰</b>赛程——<b>胜者组</b>输一场的选手掉入<b>败者组</b>，败者组再输一场即淘汰；胜者组与败者组的冠军会师总决赛（各阶段按“谁打谁”自动落位，未确定的槽位显示 TBD）。</li>');
                li.push('<li>总决赛：' + (ev.gfReset
                    ? '启用<b>「决胜局」重置</b>（Bracket Reset）——<b>胜者组冠军</b>赢下首战即夺冠；若<b>败者组冠军</b>先赢首战，双方各带一负，须追加一场「决胜局」决出最终冠军。</li>'
                    : '<b>败者组冠军</b>赢下总决赛即夺冠（胜者组冠军仍只需一胜）。</li>'));
                li.push('<li>赛制：全程统一使用「' + esc(modeName) + '」+ 单场 <b>' + esc(ev.bestOfText || ('BO' + ev.bestOf)) + '</b>，先到对应胜场数者胜出，系统在每阶段全部出结果后自动推进。</li>');
            } else if (isGrouped) {
                li.push('<li>对阵：报名截止后系统随机抽签，把选手分成若干小组（32 人即 A/B/C/D 四组、每组 8 人）；<b>先逐组打完小组赛</b>，再进入决赛日。</li>');
                li.push('<li>小组赛：<b>胜者组对局 BO3</b>、<b>败者组对局 BO1</b>、<b>小组决赛 BO5</b>——每组决出 1 名出线者；小组赛按组别顺序逐组进行（A 组打完再开 B 组）。</li>');
                li.push('<li>决赛日：各组出线者进行<b>双败 BO5</b>；<b>总决赛 BO7</b>' + (ev.gfReset
                    ? '。若<b>败者组冠军</b>赢下总决赛首战，双方各带一负，须追加一场「决胜局」决出最终冠军（胜者组冠军赢下首战即夺冠）。'
                    : '，败者组冠军赢下总决赛即夺冠。') + '</li>');
                li.push('<li>赛制：系统在每阶段全部出结果后自动开启下一阶段 / 下一组 / 决赛日，无需手动干预。</li>');
            } else {
                li.push('<li>抽签：报名截止后由系统随机抽签生成<b>单败淘汰</b>对阵，人数不足按签位轮空自动晋级。</li>');
                li.push('<li>赛制：' + (ev.roundsBrief ? esc('分轮赛制（' + ev.roundsBrief + '）') : (esc(modeName) + ' 单败淘汰制')) + '；单场 <b>' + esc(ev.bestOfText || ('BO' + ev.bestOf)) + '</b>，先到对应胜场数者晋级（不同轮次赛制可能不同，以对阵标注为准）。</li>');
            }
            if (eventHasBan(ev)) li.push('<li>职业 Ban：' + banRuleDesc(ev, false) + '</li>');
            li.push('<li>约战：对阵公布后双方自行约时间（建议 48 小时内完成），超时未赛由主办方处理。</li>');
            li.push('<li>上报：比赛结束后<b>双方各自</b>在「我的比赛」上报比分（我方胜场 : 对方胜场）；<span class="hl">双方上报一致即自动通过</span>，胜者晋级。</li>');
            li.push('<li>仲裁：<span class="red">数据不一致 / 存疑场次</span>将标记争议并<b>打回</b>，由主办方人工仲裁（可要求重赛或依据证据判定）。</li>');
            li.push('<li>争议处理：主办方拥有最终解释权，处理结果即终局；对恶意填写者将取消参赛资格。</li>');
            h += '<h3>默认规则约定</h3><ol>' + li.join('') + '</ol>';
        }
        box.innerHTML = h;
    }

    /* ============ 赞助支持 ============ */
    function sponsorQrUrl(f) {
        return API + '?action=sponsor_media&file=' + encodeURIComponent(f);
    }
    var SPONSOR_LEVEL_NAME = { bronze: '青铜赞助', silver: '白银赞助', gold: '黄金赞助', diamond: '钻石赞助' };
    function sponsorLevelName(l) { return SPONSOR_LEVEL_NAME[l] || '爱心赞助'; }
    var SPONSOR_LEVEL_SHORT = { bronze: '铜', silver: '银', gold: '金', diamond: '钻' };
    function sponsorLevelShort(l) { return SPONSOR_LEVEL_SHORT[l] || '♥'; }
    function groupChip(g) {
        var typeLabel = g.type === 'qq' ? 'QQ' : '微信';
        var txt = typeLabel + '群';
        if (g.name) txt += ' · ' + esc(g.name);
        if (g.id) txt += '（' + esc(g.id) + '）';
        return '<span class="tg-grp-chip">' + txt + '</span>';
    }

    function renderSponsor() {
        var sec = $('sponsor-area');
        if (!sec) return;
        var sp = state.sponsor || { open: false };
        if (!sp.open) { sec.hidden = true; return; }
        sec.hidden = false;
        var box = $('sponsor-box');
        if (!box) return;
        var h = '<div class="panel">' +
            '<div class="tg-admin-top" style="align-items:flex-start;gap:16px">' +
            '<div style="min-width:0">' +
            (sp.notice
                ? '<p style="font-size:.92rem;color:var(--text-muted);line-height:1.9">' + nl2br(sp.notice) + '</p>'
                : '<p style="font-size:.92rem;color:var(--text-muted);line-height:1.9">本次赛事接受自愿赞助，款项将用于赛事组织与奖金池。<br>请扫描收款码转账，并在此登记你的赞助信息，主办方核对到账后即展示到下方赞助墙。</p>') +
            '<p class="tg-hint" style="margin-top:6px">金额自愿（最低 ¥' + sp.min + ' 起）· 微信 / 支付宝均可 · 到账后公示</p>' +
            '</div>' +
            '<button type="button" class="admin-btn primary" id="sp-btn-donate">❤ 我要赞助</button>' +
            '</div></div>';

        if (state.login && sp.mine && sp.mine.length) {
            h += '<div class="panel" style="margin-top:10px"><h4 style="margin:0 0 8px">我的赞助记录</h4><div class="tg-mine-list">' +
                sp.mine.map(function (f) {
                    var st = f.status === 'confirmed'
                        ? '<span class="pill ok">已确认到账</span>'
                        : '<span class="pill wait">待主办方确认</span>';
                    return '<div class="tg-mine-item"><b>¥' + esc(f.amount) + '</b>' +
                        '<span>' + esc(f.recipientName) + ' · ' + esc(f.methodLabel) + '</span>' +
                        st + '<small>' + esc(f.time) + '</small></div>';
                }).join('') + '</div></div>';
        }

        if (sp.wallOpen && sp.wall && sp.wall.length) {
            h += '<div class="panel" style="margin-top:10px"><h4 style="margin:0 0 4px">赞助墙 · 感谢以下支持</h4>' +
                '<p class="tg-hint" style="margin-bottom:10px">共 ' + sp.wall.length + ' 笔已确认赞助，感恩每一份心意 · 按累计金额授予青铜 / 白银 / 黄金 / 钻石徽章</p>' +
                '<div class="tg-sponsor-grid">' + sp.wall.map(function (w) {
                    return '<div class="tg-sponsor-card">' +
                        '<div class="tg-sponsor-head">' +
                        (w.level
                            ? '<span class="sponsor-badge lv-' + w.level + '" role="img" aria-label="' + sponsorLevelName(w.level) + '" title="' + sponsorLevelName(w.level) + ' · 按累计赞助金额评级">' + sponsorLevelShort(w.level) + '</span>'
                            : '<span class="sponsor-heart">♥</span>') +
                        '<b>' + esc(w.nick) + '</b>' +
                        '</div>' +
                        (w.note ? '<p class="note">“' + esc(w.note) + '”</p>' : '') +
                        '<small>' + esc(w.time) + '</small></div>';
                }).join('') + '</div></div>';
        }
        box.innerHTML = h;

        var donateBtn = qs('#sp-btn-donate', box);
        if (donateBtn) donateBtn.addEventListener('click', function () {
            if (!state.login) { toast('请先登录后再赞助（便于在赞助墙展示你的昵称）', true); return; }
            openSponsorModal();
        });
    }

    function openSponsorModal() {
        var sp = state.sponsor;
        $('sp-hint').textContent = '感谢你对「' + state.event.name + '」的支持。请选择收款人并扫码转账（金额 ¥' + sp.min + ' 起），提交后待主办方核对到账。';
        qs('#sp-msg').textContent = '';
        qs('#sp-amount').value = '';
        qs('#sp-note').value = '';
        qs('#sp-proof').value = '';
        qs('#sp-anon').checked = false;
        var sel = qs('#sp-rcpt');
        sel.innerHTML = sp.recipients.map(function (r) {
            return '<option value="' + r.id + '">' + esc(r.name) + (r.note ? '（' + esc(r.note) + '）' : '') + '</option>';
        }).join('');
        $('sponsor-modal').hidden = false;
        spRefreshQr();
        setTimeout(function () { qs('#sp-amount').focus(); }, 80);
    }

    function spCurrentRcpt() {
        var id = parseInt(qs('#sp-rcpt').value, 10);
        var list = (state.sponsor.recipients || []).filter(function (r) { return r.id === id; });
        return list[0] || null;
    }

    function spQrOf(r, method) { return method === 'wx' ? (r.wxQr || '') : (r.aliQr || ''); }

    function spRefreshQr() {
        var box = qs('#sp-qr-box');
        var r = spCurrentRcpt();
        var tabs = qsa('#sp-method-tabs .tg-tab');
        if (!r) { box.innerHTML = '<div class="dim" style="font-size:12px">暂无可用收款人</div>'; return; }
        // 标记各渠道是否有码
        var hasAny = false;
        tabs.forEach(function (t) {
            var m = t.getAttribute('data-method');
            var has = !!spQrOf(r, m);
            t.classList.toggle('no', !has);
            if (has) hasAny = true;
        });
        if (!hasAny) { box.innerHTML = '<div class="dim" style="font-size:12px">该收款人暂未提供收款码，请选择其他收款人</div>'; return; }
        // 若当前选中的渠道无码，切到第一个有码的
        var active = qs('#sp-method-tabs .tg-tab.on');
        if (active && active.classList.contains('no')) {
            active.classList.remove('on');
            tabs.filter(function (t) { return !t.classList.contains('no'); })[0].classList.add('on');
        }
        var method = qs('#sp-method-tabs .tg-tab.on').getAttribute('data-method');
        var qf = spQrOf(r, method);
        var url = sponsorQrUrl(qf);
        box.innerHTML = '<div style="text-align:center">' +
            '<img class="tg-qr-img" src="' + url + '" data-src="' + url + '" alt="收款二维码">' +
            '<p class="tg-hint" style="margin-top:8px">请使用<b style="color:var(--text)">' + (method === 'wx' ? '微信' : '支付宝') + '</b>扫码转账' +
            (r.name ? '给「' + esc(r.name) + '」' : '') + '，金额与你在上方填写的金额一致</p></div>';
        qs('.tg-qr-img', box).addEventListener('click', zoomImg);
    }

    function submitSponsor() {
        var msg = qs('#sp-msg');
        var sp = state.sponsor;
        var rcpt = spCurrentRcpt();
        if (!rcpt) { msg.textContent = '请选择收款人'; return; }
        var method = qs('#sp-method-tabs .tg-tab.on').getAttribute('data-method');
        if (!spQrOf(rcpt, method)) { msg.textContent = '该收款人未提供此渠道收款码，请切换渠道'; return; }
        var amount = parseFloat(qs('#sp-amount').value);
        if (!(amount > 0)) { msg.textContent = '请输入有效金额'; return; }
        if (amount < sp.min) { msg.textContent = '金额不能低于 ' + sp.min + ' 元'; return; }
        var note = qs('#sp-note').value.trim();
        var secret = qs('#sp-secret').value.trim();
        var btn = qs('#sp-submit');
        btn.disabled = true;
        msg.textContent = '正在提交…';
        api('sponsor_add', {
            method: 'POST',
            body: {
                recipient_id: rcpt.id,
                method: method,
                amount: amount,
                note: note,
                secret: secret,
                anon: qs('#sp-anon').checked
            }
        }).then(function (j) {
            toast(j.message);
            $('sponsor-modal').hidden = true;
            return loadState();
        }).then(renderAll).catch(function (e) {
            msg.textContent = e.message;
            btn.disabled = false;
        });
    }

    function bindSponsor() {
        if (!$('sponsor-modal')) return;   // 对战页（battle.html）不含赞助弹窗，跳过绑定
        qsa('[data-close="sponsor-modal"]').forEach(function (el) {
            el.addEventListener('click', function () { $('sponsor-modal').hidden = true; });
        });
        qs('#sp-rcpt').addEventListener('change', spRefreshQr);
        qsa('#sp-method-tabs .tg-tab').forEach(function (t) {
            t.addEventListener('click', function () {
                if (t.classList.contains('no')) return;
                qsa('#sp-method-tabs .tg-tab').forEach(function (x) { x.classList.remove('on'); });
                t.classList.add('on');
                spRefreshQr();
            });
        });
        qs('#sp-submit').addEventListener('click', submitSponsor);
        qs('#sp-amount').addEventListener('keydown', function (e) { if (e.key === 'Enter') submitSponsor(); });
    }

    /* ============ 图片放大 ============ */
    function zoomImg(e) {
        var src = e.currentTarget.getAttribute('data-src') || e.currentTarget.src;
        var ov = document.createElement('div');
        ov.className = 'tg-zoom';
        var img = document.createElement('img');
        img.src = src;
        ov.appendChild(img);
        ov.addEventListener('click', function () { ov.remove(); });
        document.body.appendChild(ov);
    }

    /* ============ 直播 / 转播位 ============ */
    function streamPlatformIcon(p) {
        return { bilibili: '📺', douyin: '🎵', huya: '🐯', douyu: '🐠', other: '🔗' }[p] || '🔗';
    }

    function renderStreams() {
        var area = $('streams-area'), box = $('streams-box');
        if (!area || !box) return;   // 仅赛事详情页包含该板块
        var list = state.streams || [];
        if (!list.length) { area.hidden = true; return; }
        area.hidden = false;
        var h = '<div class="stream-list">';
        list.forEach(function (s) {
            h += '<a class="stream-item" href="' + esc(s.url) + '" target="_blank" rel="noopener noreferrer">' +
                '<span class="stm-ico">' + streamPlatformIcon(s.platform) + '</span>' +
                '<span class="stm-info"><b>' + esc(s.name) + '</b>' +
                (s.desc ? '<span class="stm-desc">' + esc(s.desc) + '</span>' : '') +
                '<small>' + esc(s.platformName) + ' · 点击进入直播间</small></span>' +
                '<span class="stm-go">→</span></a>';
        });
        h += '</div>' +
            '<div class="stream-more">' +
            '<button type="button" class="stream-apply" id="btn-stream-apply">🎮 也想转播？点此提交申请</button>' +
            '<small>填写直播间链接与平台，提交后待主办方审核，通过即展示在上方</small></div>';
        box.innerHTML = h;
        var btn = qs('#btn-stream-apply', box);
        if (btn) btn.addEventListener('click', function () {
            qs('#stm-name').value = '';
            qs('#stm-desc').value = '';
            qs('#stm-url').value = '';
            qs('#stm-platform').value = 'bilibili';
            qs('#stm-msg').textContent = '';
            $('stream-modal').hidden = false;
            setTimeout(function () { qs('#stm-name').focus(); }, 80);
        });
    }

    function submitStream() {
        var name = qs('#stm-name').value.trim();
        var url = qs('#stm-url').value.trim();
        var platform = qs('#stm-platform').value;
        var msg = qs('#stm-msg');
        if (name.length < 2) { msg.textContent = '请填写直播间 / 主页名称（2~30 字）'; return; }
        if (!/^https?:\/\/.+/i.test(url)) { msg.textContent = '请填写有效的 http(s) 直播间链接'; return; }
        var btn = qs('#stm-submit');
        btn.disabled = true;
        msg.textContent = '正在提交…';
        api('stream_submit', { method: 'POST', body: { name: name, url: url, platform: platform } })
            .then(function (j) {
                toast(j.message);
                $('stream-modal').hidden = true;
            })
            .catch(function (e) {
                msg.textContent = e.message;
                btn.disabled = false;
            });
    }

    function bindStreams() {
        if (!$('stream-modal')) return;   // 对战 / 对阵页无该弹窗，跳过
        qsa('[data-close="stream-modal"]').forEach(function (el) {
            el.addEventListener('click', function () { $('stream-modal').hidden = true; });
        });
        var btn = qs('#stm-submit');
        if (btn) btn.addEventListener('click', submitStream);
        qs('#stm-url').addEventListener('keydown', function (e) {
            if (e.key === 'Enter') submitStream();
        });
    }

    /* ============ 赛程时间表（按天 / 按组 · 预估场次时间） ============ */
    function scheduleDuration(bo) { return { 1: 10, 3: 25, 5: 40, 7: 70 }[bo] || 25; }

    function parseEventKick(ev) {
        var k = ev && ev.kickoff;
        if (!k) return null;
        var m = String(k).match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T]+(\d{1,2}):(\d{2}))?/);
        if (!m) return null;
        var d = new Date(+m[1], +m[2] - 1, +m[3], m[4] != null ? +m[4] : 18, m[5] != null ? +m[5] : 30, 0, 0);
        return isNaN(d.getTime()) ? null : d;
    }
    function scDateKey(d) { return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); }
    function scCleanLabel(l) {
        return String(l || '').replace(/^(A组|B组|C组|D组|G\d+组|决赛日)\s*·\s*/, '');
    }
    function scPad(n) { return n < 10 ? '0' + n : '' + n; }
    function scFmt(mins) {
        var h = Math.floor(mins / 60), m = mins % 60;
        return scPad(h) + ':' + scPad(m);
    }

    function renderSchedule() {
        var area = $('schedule-area');
        if (!area) return;   // 仅赛事详情页包含
        var ev = state.event, br = state.bracket;
        var secs = (br && br.sections) || [];
        var groupSecs = secs.filter(function (s) { return s.kind === 'group'; });
        var finSec = secs.filter(function (s) { return s.kind === 'final'; })[0] || null;
        var kick = parseEventKick(ev);
        if (!groupSecs.length || !kick || !(br && br.matches && br.matches.length)) { area.hidden = true; return; }
        area.hidden = false;

        var dayList = [];
        groupSecs.forEach(function (s, i) { dayList.push({ id: s.id, name: s.name, day: i + 1 }); });
        if (finSec) dayList.push({ id: 'fin', name: '决赛日', day: groupSecs.length + 1 });
        var kickH = kick.getHours(), kickMin = kick.getMinutes();
        var kBase = kick.getFullYear() + '-' + (kick.getMonth() + 1) + '-' + kick.getDate();

        var sel = $('sc-group');
        var prev = sel.value;
        sel.innerHTML = dayList.map(function (d) {
            var dt = new Date(kick.getFullYear(), kick.getMonth(), kick.getDate() + d.day - 1);
            return '<option value="' + d.id + '">第 ' + d.day + ' 天 · ' + d.name + '（' + (dt.getMonth() + 1) + '月' + dt.getDate() + '日）</option>';
        }).join('');
        if (!prev) {
            var now = new Date(), auto = null;
            dayList.forEach(function (d) {
                var dt = new Date(kick.getFullYear(), kick.getMonth(), kick.getDate() + d.day - 1);
                if (scDateKey(dt) === scDateKey(now)) auto = d.id;
            });
            if (!auto) {
                var firstD = new Date(kick.getFullYear(), kick.getMonth(), kick.getDate());
                auto = (now < firstD) ? dayList[0].id : dayList[dayList.length - 1].id;
            }
            sel.value = auto;
        }

        var key = sel.value;
        var dayObj = dayList.filter(function (d) { return d.id === key; })[0] || dayList[0];
        key = dayObj.id;
        var dt = new Date(kick.getFullYear(), kick.getMonth(), kick.getDate() + dayObj.day - 1);
        var dateTxt = (dt.getMonth() + 1) + '月' + dt.getDate() + '日';

        var mByKey = {};
        (br.matches || []).forEach(function (m) {
            mByKey[(m.sec || '') + '|' + (m.pool || '') + '#' + (m.pr || 0) + '#' + (m.pos || 0)] = m;
        });

        var box = $('schedule-panel');
        var head = '<div class="sc-panel-top"><b>' + esc(ev.name) + ' · 第 ' + dayObj.day + ' 天（' + dateTxt + ' · ' +
            dayObj.name + '）</b><small>开赛 ' + scPad(kickH) + ':' + scPad(kickMin) + ' · 每场按 BO1≈10 / BO3≈25 / BO5≈40 / BO7≈70 分钟连续估算 · 未排位选手显示「待定」</small></div>';

        var plan = (br.plan || []).filter(function (ph) { return (ph.sec || '') === key; });
        var t = kickH * 60 + kickMin;
        var rows = '';
        var any = false;
        plan.forEach(function (ph) {
            for (var j = 1; j <= (ph.cards || 0); j++) {
                var m = mByKey[key + '|' + (ph.pool || '') + '#' + (ph.pr || 0) + '#' + j];
                if (m && m.status === 'bye') continue;   // 轮空自动晋级，不占直播时间
                var bo = parseInt((m && (m.bo || m.bestOf)) || ph.bo || 3, 10);
                var dur = scheduleDuration(bo);
                var start = t;
                t += dur;
                var a = (m && m.playerA && m.playerA.nick) || '待定';
                var b = (m && m.playerB && m.playerB.nick) || '待定';
                var meta = (m ? 'M' + m.id + ' · ' : '') + 'BO' + bo + ' · ' + scCleanLabel(ph.label);
                rows += '<div class="sc-row"><span class="sc-time">' + scFmt(start) + '</span>' +
                    '<span class="sc-vs"><b>' + esc(a) + '</b><span class="sc-mark">vs</span><b>' + esc(b) + '</b></span>' +
                    '<span class="sc-meta">' + esc(meta) + '</span></div>';
                any = true;
            }
        });

        if (!any) {
            box.innerHTML = head + '<p class="tg-hint" style="margin:12px 0 0">该组暂无待打对局。</p>';
            $('sc-note').textContent = '';
            return;
        }
        box.innerHTML = head + '<div class="sc-list">' + rows + '</div>' +
            '<p class="sc-eta">按顺序连续进行，预估约在 <b style="color:var(--gold)">' + scFmt(t) + '</b> 结束当天赛程；实际以直播推进为准，某场提前打完则后续顺延提前。</p>';
        $('sc-note').textContent = '切换日期可查看对应小组 / 决赛日的预估场次时间；点击「导出时间表」可整表截图发群。';
    }

    function exportScheduleImage() {
        var panel = $('schedule-panel');
        if (!panel || !panel.children.length) { toast('暂无可导出的时间表', true); return; }
        exportElAsPng(panel, (state.event && state.event.name || '赛程') + '-赛程时间表', false);
    }

    /* 通用截图导出：临时放开横向滚动整幅截取，加水印后下载 */
    function exportElAsPng(el, fname, addHeader) {
        if (typeof html2canvas !== 'function') { toast('导出组件未加载，请联网后刷新重试', true); return; }
        var oldCss = el.style.cssText;
        el.style.overflow = 'visible';
        el.style.width = 'max-content';
        el.style.maxWidth = 'none';
        html2canvas(el, { scale: 2, useCORS: true, backgroundColor: '#1c1140', logging: false })
            .then(function (shot) {
                el.style.cssText = oldCss;
                var cv = addHeader ? composeBracketShot(shot) : composePlainShot(shot);
                cv.toBlob(function (blob) {
                    if (!blob) { toast('导出失败，请重试', true); return; }
                    var a = document.createElement('a');
                    a.href = URL.createObjectURL(blob);
                    a.download = fname + '.png';
                    document.body.appendChild(a);
                    a.click();
                    a.remove();
                    setTimeout(function () { URL.revokeObjectURL(a.href); }, 3000);
                    toast('已导出图片，可直接发送到群里');
                }, 'image/png');
            })
            .catch(function () {
                el.style.cssText = oldCss;
                toast('导出失败，请重试', true);
            });
    }

    /* 无大标题的导出画布（时间表等自带标题时用）：四周留白 + 平铺水印 + 右下角落款 */
    function composePlainShot(shot) {
        var pad = 24;
        var W = shot.width + pad * 2;
        var H = shot.height + pad * 2;
        var cv = document.createElement('canvas');
        cv.width = W; cv.height = H;
        var ctx = cv.getContext('2d');
        ctx.fillStyle = '#1c1140';
        ctx.fillRect(0, 0, W, H);
        ctx.drawImage(shot, pad, pad);
        drawWatermark(ctx, W, H);
        ctx.globalAlpha = 0.4;
        ctx.textAlign = 'right';
        ctx.fillStyle = '#f3effd';
        ctx.font = 'bold ' + Math.round(Math.max(16, W * 0.012)) + 'px "Microsoft YaHei", sans-serif';
        ctx.fillText('炉石卡牌站', W - 24, H - 20);
        ctx.globalAlpha = 1;
        return cv;
    }

    /* 按组导出：只截取所选分组的那一段 */
    function renderGroupExportOptions() {
        var sel = $('grp-export');
        if (!sel) return;   // 仅对阵页
        var br = state.bracket;
        var secs = (br && br.sections) || [];
        var items = secs.filter(function (s) { return s.kind === 'group' || s.kind === 'final'; });
        if (!items.length) return;
        if (sel.options.length === items.length && sel.value) return;
        var prev = sel.value;
        sel.innerHTML = items.map(function (s) {
            return '<option value="' + s.id + '">' + (s.kind === 'final' ? '决赛日' : s.name) + '</option>';
        }).join('');
        sel.value = prev || (items[0] ? items[0].id : '');
    }

    function exportGroupImage() {
        var sel = $('grp-export');
        var secId = sel ? sel.value : '';
        if (!secId) { toast('请先选择要导出的分组', true); return; }
        var el = qs('#bracket-box .ge-block[data-sec="' + secId + '"]');
        if (!el) { toast('未找到该分组数据，请刷新后再试', true); return; }
        var br = state.bracket;
        var name = '';
        (br.sections || []).forEach(function (s) { if (s.id === secId) name = s.kind === 'final' ? '决赛日' : s.name; });
        exportElAsPng(el, (state.event && state.event.name || '赛程') + '-' + name + '对阵图', true);
    }

    /* ============ 对阵图导出（长图 PNG + 炉石卡牌站水印） ============ */
    function exportBracketImage() {
        var box = $('bracket-box');
        if (!box || !box.children.length) { toast('暂无对阵数据，无法导出', true); return; }
        if (typeof html2canvas !== 'function') { toast('导出组件未加载，请联网后刷新重试', true); return; }
        var btn = $('btn-export-bracket');
        if (btn) { btn.disabled = true; btn.textContent = '⏳ 正在生成图片…'; }
        toast('正在生成对阵长图，人数多时需要几秒钟…');

        // 临时放开横向滚动，保证整幅对阵都截进图里
        var oldCss = box.style.cssText;
        function restoreBox() { box.style.cssText = oldCss; if (btn) { btn.disabled = false; btn.textContent = '📸 导出对阵图（PNG）'; } }
        box.style.overflow = 'visible';
        box.style.width = 'max-content';
        box.style.maxWidth = 'none';

        html2canvas(box, { scale: 2, useCORS: true, backgroundColor: '#1c1140', logging: false })
            .then(function (shot) {
                restoreBox();
                return composeBracketShot(shot);
            })
            .then(function (canvas) {
                canvas.toBlob(function (blob) {
                    if (!blob) { toast('导出失败，请重试', true); return; }
                    var a = document.createElement('a');
                    a.href = URL.createObjectURL(blob);
                    a.download = ((state.event && state.event.name) || '赛程对阵') + '-赛程对阵图.png';
                    document.body.appendChild(a);
                    a.click();
                    a.remove();
                    setTimeout(function () { URL.revokeObjectURL(a.href); }, 3000);
                    toast('已导出对阵长图，可直接发送到群里');
                }, 'image/png');
            })
            .catch(function () {
                restoreBox();
                toast('导出失败，请重试', true);
            });
    }

    /* 顶部补赛事名标题，整图平铺低透明度水印，右下角落款 */
    function composeBracketShot(shot) {
        var pad = 28;
        var W = shot.width + pad * 2;
        var name = (state.event && state.event.name) || '赛程对阵';
        var t1 = Math.round(Math.max(34, Math.min(72, W * 0.03)));
        var t2 = Math.round(t1 * 0.45);
        /* 标题区高度按两行文字实际位置自适应，底部再留余量，避免内容被赛程表压住 */
        var headH = Math.max(150, t1 + 16 + t2 + 14 + 34);
        var footH = Math.round(headH * 0.5);
        var H = headH + shot.height + footH;
        var cv = document.createElement('canvas');
        cv.width = W; cv.height = H;
        var ctx = cv.getContext('2d');

        ctx.fillStyle = '#1c1140';
        ctx.fillRect(0, 0, W, H);

        ctx.textAlign = 'center';
        ctx.fillStyle = '#f3cd74';
        ctx.font = 'bold ' + t1 + 'px "Microsoft YaHei", "PingFang SC", sans-serif';
        ctx.fillText(name, W / 2, t1 + 16);
        var d = new Date();
        ctx.fillStyle = '#bcaadb';
        ctx.font = t2 + 'px "Microsoft YaHei", "PingFang SC", sans-serif';
        ctx.fillText('完整赛程对阵 · 生成于 ' + d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(),
            W / 2, t1 + 16 + t2 + 14);

        ctx.drawImage(shot, pad, headH);
        drawWatermark(ctx, W, H);

        ctx.globalAlpha = 0.4;
        ctx.textAlign = 'right';
        ctx.fillStyle = '#f3effd';
        ctx.font = 'bold ' + Math.round(Math.max(16, W * 0.012)) + 'px "Microsoft YaHei", sans-serif';
        ctx.fillText('炉石卡牌站', W - 24, H - 20);
        ctx.globalAlpha = 1;
        return cv;
    }

    function drawWatermark(ctx, W, H) {
        var size = Math.round(Math.max(18, Math.min(W, 5000) / 46));
        ctx.save();
        ctx.translate(W / 2, H / 2);
        ctx.rotate(-Math.PI / 10);
        ctx.globalAlpha = 0.06;   // 水印透明度：低到不影响看对阵，又能防搬运
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'center';
        ctx.font = 'bold ' + size + 'px "Microsoft YaHei", "PingFang SC", sans-serif';
        var dx = size * 10, dy = size * 4.2;
        var diag = Math.ceil(Math.sqrt(W * W + H * H) / 2);
        for (var y = -diag; y <= diag; y += dy) {
            for (var x = -diag; x <= diag; x += dx) {
                ctx.fillText('炉石卡牌站', x, y);
            }
        }
        ctx.restore();
    }

    /* ============ 初始化 ============ */
    function init() {
        if (!EVENT_SLUG) { location.replace('tournaments.html'); return; }  // 未指定赛事 → 回赛事中心
        bindModal();
        bindBan();
        bindSponsor();
        var exBtn = $('btn-export-bracket');
        if (exBtn) exBtn.addEventListener('click', exportBracketImage);
        var exSc = $('btn-export-schedule');
        if (exSc) exSc.addEventListener('click', exportScheduleImage);
        var exGp = $('btn-export-group');
        if (exGp) exGp.addEventListener('click', exportGroupImage);
        var scSel = $('sc-group');
        if (scSel) scSel.addEventListener('change', renderSchedule);
        bindStreams();
        loadState().then(renderAll).catch(function (e) {
            var box = $('join-box') || $('bracket-box') || $('my-box');
            var where = '';
            try { where = (String(e.stack || '').split('\n')[1] || '').trim(); } catch (err) { where = ''; }
            var html = '<div class="panel error-tip">赛事中心数据加载失败：' + esc(e.message) +
                (where ? '<br><small style="opacity:.65;word-break:break-all">' + esc(where) + '</small>' : '') +
                '<br><br>请确认该页面已通过 PHP 服务器访问（宝塔环境部署后正常），若为本地直接打开文件则需先部署到服务器。<br>若刚更新过代码，请按 Ctrl + F5 强制刷新（旧缓存 JS 会与新版页面不匹配）。</div>';
            if (box) {
                box.innerHTML = html;
            } else if (document.body) {
                document.body.insertAdjacentHTML('afterbegin', html);   // 容器全缺失时也保证能看到原因
            }
            toast(e.message, true);
        });
        silentTimer = setInterval(function () {
            if (document.hidden) return;
            if ($('report-modal') && !$('report-modal').hidden) return;
            var focused = document.querySelector('.tg-input:focus, .tg-textarea:focus, textarea:focus, input:focus, select:focus');
            if (focused) return;
            loadState().then(renderAll).catch(function () { /* 静默忽略 */ });
        }, 20000);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
