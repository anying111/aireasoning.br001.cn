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

    // 长列表「展开 / 收起」状态：页面每 20 秒自动刷新会重渲染，用这里保持用户的选择
    var uiExpand = { players: false, subs: false, bounty: false, prelim: {} };
    var PLAYER_SHOW = 12;   // 参赛选手默认展示人数（超出点「展开全部」）
    var SUB_SHOW = 6;       // 替补席默认展示人数
    var BOUNTY_SHOW = 10;   // 赏金榜默认展示人数
    var PRELIM_SHOW = 16;   // 预选赛段每轮默认展示场次（128 场时先露 16 场，点「展开全部」再看）

    // 页面底部宣传区：slug -> 配置。
    //   src:   图片路径（相对根目录）
    //   kind:  'poster' 整图海报（等比完整显示） / 'qr' 交流群二维码（固定尺寸 + 提示文案）
    //   title: 区块标题文字；note: 图片下方提示
    //   qr / qrNote: 可选 · 单独指定「赛事交流群」二维码（顶部横幅 + 报名成功弹窗用），
    //                配了它就不用把底部宣传位设成 qr，海报与群二维码可以并存
    // 页面打开即生效，不依赖接口返回；未配置的赛事不显示该区块
    // ⚠ 换图务必改 URL（加/改 ?v= 版本号，或换文件名），否则浏览器/微信会一直用缓存里的旧图
    var EVENT_POSTER = {
        // src 支持字符串或数组：数组时按顺序从上到下逐张展示（如 背景横幅 + 宣传海报）
        'mowang-cup-13': {
            src: ['images/mowang-bg.jpg', 'images/mowang-poster.jpg'], kind: 'poster', title: '赛事宣传'
        },
        'zhangge-cup-1': {
            src: 'images/changge-poster.jpg?v=20260923a', kind: 'poster', title: '赛事宣传',
            note: '首届长歌杯 · 火热报名中 —— 点击图片可查看大图，图内二维码可扫码报名 / 加入交流群',
            qr: 'images/changge-qr.png?v=20260923a',
            qrNote: '微信扫码加入「长歌杯交流群」：找对手、约战、赛事通知都在这'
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
    var bracketView = 'tree';   // 单败对阵图：tree 树形图 / list 分轮列表
    var findCopyText = '';      // 最近一次搜索结果的「一键复制」文本
    var silentTimer = null;
    var reportCtx = null;      // 上报弹窗上下文
    var banCtx = null;         // 职业 Ban 弹窗上下文（当前场次）
    var banPick = 0;           // 当前选中的职业索引 1-11
    var HS_CLASSES = ['德鲁伊', '猎人', '法师', '圣骑士', '牧师', '潜行者', '萨满', '术士', '战士', '恶魔猎手', '死亡骑士'];
    function clsName(i) { return HS_CLASSES[i - 1] || '—'; }

    /**
     * 职业 Ban 小标签：贴在「做出 Ban 的那位选手」所在签位上，双方都提交后公开（m.ban.open）。
     * 语义：该选手禁用了对手的 1 个职业 —— 这样在对阵图上谁禁谁一眼可见，方便截图发群。
     */
    function banSlotTag(m, side) {
        var b = (m && m.ban) || null;
        if (!b || !b.enabled || !b.open) return '';
        var s = b[side];
        if (!s || !s.cls) return '';
        var nm = clsName(s.cls);
        return '<span class="mg-ban" title="' + esc((side === 'a' ? '上方' : '下方') + '选手禁用对方：' + nm) +
            '（双方已互相公开）">🔨' + esc(nm) + '</span>';
    }
    /** Ban 已启用但尚未双方提交时的提示（放在状态行） */
    function banPendHint(m) {
        var b = (m && m.ban) || null;
        if (!b || !b.enabled || b.open) return '';
        return '<span class="pill wait" style="font-size:11px;padding:0 8px">🔨 Ban 待提交</span>';
    }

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
        if (opts.query) {                       // 额外查询参数（如 ban_options 的 match_id）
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
        return fetch(url, init).then(function (r) {
            /* 先取文本再解析：服务器安全策略拦截时返回的是一页 HTML（例如宝塔 WAF 的
               「Nginx缓冲区溢出」），原来直接 r.json() 失败会把真正的线索全丢掉。
               这里保留原始片段到 e.raw，交给上层翻译成人能看懂的提示。 */
            return r.text().then(function (t) {
                var j = null;
                try { j = JSON.parse(t); } catch (x) { j = null; }
                if (!j) {
                    var e = new Error('服务器返回异常（HTTP ' + r.status + '），请稍后重试');
                    e.status = r.status;
                    e.raw = (t || '').slice(0, 400);
                    throw e;
                }
                if (!j.ok) {
                    var e2 = new Error(j.message || '请求失败');
                    e2.status = r.status;
                    throw e2;
                }
                return j;
            });
        });
    }

    /** 把「被服务器/WAF 拦截」这类非 JSON 错误翻译成用户能看懂的提示 */
    function apiErrText(e) {
        var raw = (e && e.raw) ? String(e.raw) : '';
        if (/宝塔WAF|缓冲区|WAF|拦截|Forbidden/i.test(raw)) {
            return '服务器安全策略拦截了这次请求（多为图片体积过大）。请把截图裁小一点再试，' +
                   '或让主办方在宝塔面板把 /api/tournament.php 加入 WAF 的 URL 白名单。';
        }
        return (e && e.message) || '提交失败，请稍后重试';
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
        renderContact();
        renderGroupBanner();
        renderCasters();
        renderNotice();
        renderStreams();
        renderPromos();
        renderSchedule();
        renderJoin();
        renderLoginTip();
        renderMyMatches();
        renderBracket();
        renderGroupExportOptions();
        renderPlayers();
        /* 选手介绍（选手卡）：按赛事开关（event.cardEnabled）；未开启时后端不下发数据，这里自动隐藏 */
        renderCards();
        renderManual();
        renderPool();
        renderSponsor();
        renderDecks();          // 八强交牌表（用独立缓存，不被 20 秒静默刷新冲掉）
        refreshDeck().then(renderDecks).catch(function () { /* 静默忽略 */ });
        renderSummary();
        renderLottery();
        renderGuess();          // 冠军竞猜（主办方开启后才显示）
    }

    /* ---------- 抽奖（主办方在后台开启后展示，与后台共用 action=lottery_view） ----------
       支持多轮抽奖：页面展示的是主办方指定的「当前轮次」，往期轮次的开奖结果折叠在下方。
       号码规则：人人一个基础号 + 按战绩排行给走得更远的选手加号，因此「人人有机会，
       战至最后的概率更大」。号码与中奖名单由随机数生成，随机种子公示可复核。
       auto  模式：系统自动派号，选手直接看到自己几号；
       claim 模式：选手在赛事页自己抽号 / 填号（先到先得），到开奖时间锁定。 */
    var lotState = null;
    var lotHistory = [];
    var lotTimer = null;

    function lotNum(n) { return (n < 10 ? '00' : (n < 100 ? '0' : '')) + n; }

    /* ---------- 皇冠（👑）：本场赛事单独配置，跨轮次生效 ---------- */
    var _crownCache = null, _crownKey = '';
    function crownSet() {
        var a = ((state && state.crowns) || []).join(',');
        var b = ((lotState && lotState.crowns) || []).join(',');
        var key = a + '|' + b;
        if (_crownCache && _crownKey === key) return _crownCache;
        var m = {};
        ((state && state.crowns) || []).forEach(function (u) { m[parseInt(u, 10)] = 1; });
        ((lotState && lotState.crowns) || []).forEach(function (u) { m[parseInt(u, 10)] = 1; });
        _crownCache = m; _crownKey = key;
        return m;
    }
    function crownOf(uid) { return !!crownSet()[parseInt(uid, 10)]; }
    function crownHtml(uid) { return crownOf(uid) ? '<span class="hs-crown" title="皇冠选手">👑</span>' : ''; }

    /** 开奖倒计时（未设置开奖时间返回空串） */
    function lotCountdown() {
        if (!lotState || !lotState.drawAtTs) return '';
        var left = Math.floor(lotState.drawAtTs - Date.now() / 1000);
        if (left <= 0) return '已到开奖时间';
        var d = Math.floor(left / 86400), h = Math.floor((left % 86400) / 3600),
            m = Math.floor((left % 3600) / 60), s = left % 60;
        if (d > 0) return d + ' 天 ' + h + ' 小时';
        if (h > 0) return h + ' 小时 ' + m + ' 分';
        if (m > 0) return m + ' 分 ' + s + ' 秒';
        return s + ' 秒';
    }

    /** 每秒刷新倒计时文字（只改文字，不重建 DOM） */
    function lotTick() {
        var els = qsa('.lt-count');
        if (!els.length || !lotState) return;
        var txt = lotCountdown();
        els.forEach(function (el) { el.textContent = txt; });
    }

    /* ---------- 冠军竞猜（主办方在后台开启后展示，与后台共用 action=guess_*）
       规则：一人一票，按「战网ID」去重（同一战网ID 即使有多个账号也只有一票）；
       截止前可以改票，但对外不显示谁猜了谁（防跟风），截止 / 结算后统一公开。 */
    var guessState = null, guessLogin = false, guessTimer = null;

    function guessCountdown() {
        if (!guessState || !guessState.deadline) return '';
        var ts = Date.parse(String(guessState.deadline).replace(/-/g, '/'));
        if (!ts) return '';
        var diff = Math.floor((ts - Date.now()) / 1000);
        if (diff <= 0) return '已截止';
        var pad = function (n) { return (n < 10 ? '0' : '') + n; };
        var d = Math.floor(diff / 86400);
        var h = Math.floor((diff % 86400) / 3600);
        var m = Math.floor((diff % 3600) / 60);
        var s = diff % 60;
        return (d > 0 ? d + '天 ' : '') + pad(h) + ':' + pad(m) + ':' + pad(s);
    }

    function guessTick() {
        var els = qsa('.gs-count');
        if (!els.length || !guessState) return;
        var txt = guessCountdown();
        els.forEach(function (el) { el.textContent = txt; });
    }

    function renderGuess() {
        api('guess_view').then(function (j) {
            guessState = (j && j.guess) || null;
            guessLogin = !!(j && j.login);
            renderGuessBox();
            if (guessTimer) { clearInterval(guessTimer); guessTimer = null; }
            if (guessState && guessState.enabled && guessState.deadline && !guessState.closed) {
                guessTimer = setInterval(guessTick, 1000);
            }
        }).catch(function () {
            guessState = null;
            var s = $('guess-area');
            if (s) s.hidden = true;
        });
    }

    function renderGuessBox() {
        var sec = $('guess-area'), box = $('guess-box'), title = $('guess-title');
        if (!sec || !box) return;
        if (!guessState || !guessState.enabled) { sec.hidden = true; return; }
        sec.hidden = false;
        if (title) title.textContent = guessState.title || '冠军竞猜';

        var cd = guessCountdown();
        var mine = guessState.mine;
        var votes = {};
        (guessState.hot || []).forEach(function (x) { votes[x.uid] = x.votes; });

        var h = '<div class="group-card">';
        h += '<div class="grp-head"><p class="grp-label">🏆 ' + esc(guessState.title || '冠军竞猜') + '</p>' +
            (guessState.closed
                ? '<span class="lt-cd">已截止</span>'
                : (cd ? '<span class="lt-cd">距截止 <b class="gs-count">' + esc(cd) + '</b></span>' : '')) +
            '</div>';

        var prizeText = esc(guessState.prize || '神秘奖品');
        var ruleText = (guessState.rule === 'split')
            ? '猜中的 ' + prizeText + ' 由猜中的人平分'
            : '猜中的人里抽 1 位，赢取 ' + prizeText;
        h += '<h3 class="grp-title">' + ruleText + '</h3>';
        h += '<p class="grp-sub">已有 <b>' + (guessState.total || 0) + '</b> 人参与' +
            (guessState.voters === 'players' ? '（仅限本赛事参赛选手，一个战网ID一票）' : '') + '</p>';
        if (guessState.note) h += '<p class="grp-sub">' + esc(guessState.note) + '</p>';

        /* 我的选择 / 资格引导 */
        if (mine) {
            h += '<p class="grp-sub">你猜的是：<b>' + esc(mine.pickName || '') + '</b>' +
                (mine.upd ? '（已改 ' + mine.upd + ' 次）' : '') +
                (guessState.closed ? '' : '，截止前可以改选') + '</p>';
        } else if (!guessLogin) {
            h += '<p class="grp-sub">👉 登录网站账号后即可参与（没账号可直接注册）</p>';
        } else if (guessState.voteWhy) {
            h += '<p class="grp-sub">👉 ' + esc(guessState.voteWhy) + '</p>';
        }

        /* 候选（八强）：点一下就是投票 */
        if (!guessState.contenders || !guessState.contenders.length) {
            h += '<p class="grp-sub">八强名单还没产生，等对阵生成后再来猜。</p>';
        } else {
            h += '<div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:12px">';
            guessState.contenders.forEach(function (c) {
                var picked = mine && parseInt(mine.pickUid, 10) === parseInt(c.uid, 10);
                var n = votes[c.uid] || 0;
                var label = c.nick || ('选手#' + c.uid);
                h += '<button type="button" class="admin-btn' + (picked ? ' primary' : '') + '"' +
                    ' style="display:inline-flex;align-items:center;gap:6px"' +
                    ' data-gs-pick="' + c.uid + '"' +
                    (guessState.closed ? ' disabled' : '') + '>' +
                    '<span>' + (picked ? '✅ ' : '') + esc(label) + '</span>' +
                    (c.battletag && c.battletag !== label ? '<span style="opacity:.6;font-size:12px">' + esc(c.battletag) + '</span>' : '') +
                    (n ? '<span style="opacity:.75;font-size:12px">' + n + '票</span>' : '') +
                    '</button>';
            });
            h += '</div>';
            /* 实时票数排行（只看票数，不暴露谁投的） */
            if (guessState.hot && guessState.hot.length) {
                h += '<p class="grp-sub" style="margin-top:8px">实时票数：' +
                    guessState.hot.slice(0, 5).map(function (x) {
                        return esc(x.name) + ' <b>' + x.votes + '</b>票';
                    }).join('　·　') + '</p>';
            }
            if (!guessState.closed) {
                h += '<p class="grp-sub" style="margin-top:8px">' + esc(cd ? '截止倒计时 ' + cd : '') +
                    (cd ? '　·　' : '') + '票数实时更新，谁猜了谁在截止后才公开</p>';
            }
        }

        /* 结算结果 */
        var r = guessState.result;
        if (r) {
            h += '<div style="margin-top:14px;padding-top:12px;border-top:1px dashed rgba(255,255,255,.15)">';
            h += '<p class="grp-sub">🏅 冠军：<b>' + esc(r.championName || '') + '</b>' +
                (r.settledAt ? '（' + esc(r.settledAt) + ' 结算）' : '') + '</p>';
            if (r.hitNames && r.hitNames.length) {
                h += '<p class="grp-sub">猜中的人（' + r.hitNames.length + '）：' +
                    r.hitNames.map(function (x) { return esc(x.nick); }).join('、') + '</p>';
            } else {
                h += '<p class="grp-sub">这次没有人猜中冠军，感谢参与！</p>';
            }
            if (guessState.rule === 'split' && r.hitNames && r.hitNames.length) {
                h += '<p class="grp-sub">奖品将由以上猜中的人平分</p>';
            }
            if (r.draw) {
                h += '<p class="grp-sub">🎁 抽奖结果：<b>' + esc(r.draw.nick) + '</b> 获得 ' +
                    esc(guessState.prize || '奖品') + '（随机种子 ' + r.draw.seed + '，可复核）</p>';
            }
            h += '</div>';
        }

        /* 截止 / 结算后公开明细（防跟风，所以只在这时展示） */
        if (guessState.list && guessState.list.length) {
            h += '<details style="margin-top:12px"><summary style="cursor:pointer" class="grp-sub">' +
                '查看所有人的竞猜（' + guessState.list.length + '）</summary><div style="margin-top:8px">';
            guessState.list.forEach(function (x) {
                h += '<p class="grp-sub">' + esc(x.nick || '') +
                    (x.bt ? '（' + esc(x.bt) + '）' : '') + ' → ' + esc(x.pickName || '') +
                    (x.upd ? '（改过 ' + x.upd + ' 次）' : '') + '</p>';
            });
            h += '</div></details>';
        }
        h += '</div>';
        box.innerHTML = h;
        bindGuess();
        guessTick();
    }

    function bindGuess() {
        qsa('[data-gs-pick]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                if (!guessState || guessState.closed) { toast('竞猜已截止', true); return; }
                if (!guessLogin) { toast('请先登录网站账号', true); goJoin('login'); return; }
                var pick = parseInt(btn.getAttribute('data-gs-pick'), 10) || 0;
                if (!pick) return;
                var mine = guessState.mine;
                if (mine && parseInt(mine.pickUid, 10) === pick) { toast('你已经选了这一位'); return; }
                if (mine && !window.confirm('改选会影响你原来的选择，确定改成这一位吗？')) return;
                btn.disabled = true;
                api('guess_submit', { body: { pick: pick } }).then(function (j) {
                    toast(j.message || '提交成功');
                    return api('guess_view').then(function (k) {
                        guessState = (k && k.guess) || null;
                        guessLogin = !!(k && k.login);
                        renderGuessBox();
                    });
                }).catch(function (e) {
                    btn.disabled = false;
                    toast(e.message, true);
                });
            });
        });
    }

    function renderLottery() {
        api('lottery_view').then(function (j) {
            lotState = (j && j.lottery) || null;
            lotHistory = (j && j.history) || [];
            renderLotteryPromo();
            renderLotteryCard();
            if (lotTimer) { clearInterval(lotTimer); lotTimer = null; }
            if (lotState && lotState.drawAtTs) lotTimer = setInterval(lotTick, 1000);
        }).catch(function () {
            lotState = null;
            lotHistory = [];
            renderLotteryPromo();
            var s = $('lottery-area');
            if (s) s.hidden = true;
        });
    }

    /** 顶部「抽奖预热」横幅：醒目展示标题 / 倒计时 / 我的号码 / 领号入口 */
    function renderLotteryPromo() {
        var sec = $('lottery-promo-area'), box = $('lottery-promo-banner');
        if (!sec || !box) return;
        if (!lotState) { sec.hidden = true; return; }
        sec.hidden = false;

        var my = lotState.my;
        var isPlayer = !!(my && my.player);
        var mine = isPlayer ? (my.numbers || []) : [];
        var cd = lotCountdown();
        var h = '<div class="group-card lt-promo">' +
            '<div class="grp-head">' +
            '<p class="grp-label">🎲 ' + esc(lotState.title || '抽奖') + '</p>' +
            (cd ? '<span class="lt-cd">' + (cd === '已到开奖时间' ? '🔔 已到开奖时间' : '距开奖 <b class="lt-count">' + esc(cd) + '</b>') + '</span>' : '') +
            '</div>' +
            '<h3 class="grp-title">' + lotPromoTitle(isPlayer, mine) + '</h3>';

        if (mine.length) {
            h += '<div class="lt-mine">' +
                (my && my.crown ? '<span class="hs-crown" title="皇冠选手">👑</span>' : '') +
                '<span class="lt-mine-label">我的抽签号</span>' +
                mine.map(function (n) { return '<b class="lt-num">' + lotNum(n) + '</b>'; }).join('') + '</div>';
        } else if (isPlayer) {
            h += '<p class="grp-sub">你还可领取 <b>' + (my.left || 0) + '</b> 个抽签号' +
                (lotState.claimMode === 'claim' ? '，先到先得' : '') + '。</p>';
        }
        /* 号数构成：让选手知道多出来的号从哪来（基础 / 战绩 / 额外 / 皇冠 / 直播桌） */
        if (isPlayer && my && my.breakdown) {
            h += '<p class="grp-sub">号数构成：' + esc(my.breakdown) + '</p>';
        }
        h += lotClaimHtml() + '</div>';
        box.innerHTML = h;
        bindLotClaim();
    }

    /** 当前登录用户的报名状态：guest（未登录）/ none / pending / rejected / approved */
    function lotRegState() {
        if (!state || !state.login) return 'guest';
        var reg = (state.my && state.my.reg) || null;
        if (!reg) return 'none';
        return reg.status || 'none';
    }

    /** 横幅标题：未登录 → 引导登录；已登录未通过报名 → 引导报名；已报名 → 领号文案 */
    function lotPromoTitle(isPlayer, mine) {
        if (lotState.drawn) return '开奖结果已公布';
        if (isPlayer) {
            if (mine.length) return '你已领取抽签号';
            return (lotState.claimMode === 'claim') ? '快来领取你的抽签号' : '抽签号已分配，看看你几号';
        }
        var rs = lotRegState();
        if (rs === 'guest') return '登录后即可领取抽签号';
        if (rs === 'pending') return '报名审核通过后即可领取抽签号';
        if (rs === 'rejected') return '报名未通过，重新报名后即可领取抽签号';
        return '报名参赛后即可领取抽签号';
    }

    /**
     * 领号入口：
     *   未登录        → 引导去登录（抽签号只发给已报名的选手）
     *   已登录未报名  → 引导去报名（待审核只提示进度）
     *   本场选手      → 按领取模式给「随机抽号 / 填号」按钮
     */
    function lotClaimHtml() {
        if (!lotState) return '';
        var my = lotState.my;

        /* 已开奖 / 已到开奖时间：号码锁定，不再引导领号 */
        if (lotState.locked) {
            if (my && my.player && lotState.claimMode === 'claim') {
                return '<p class="grp-sub">抽签号已锁定（' + (lotState.drawn ? '已开奖' : '已到开奖时间') + '），不能再领号。</p>';
            }
            return '';
        }

        /* ① 未登录 —— 先登录 */
        if (!my) {
            return '<div class="lt-claim lt-claim-cta">' +
                '<button type="button" class="admin-btn primary" data-lt-go="login">🔑 登录后领取抽签号</button>' +
                '<p class="grp-sub">抽签号只发给<b>已报名</b>的选手：已经注册过就登录，没有账号可直接注册。</p></div>';
        }

        /* ② 已登录但不是本场选手 —— 引导报名 */
        if (!my.player) {
            var rs = lotRegState();
            if (rs === 'pending') {
                return '<div class="lt-claim lt-claim-cta">' +
                    '<button type="button" class="admin-btn" data-lt-go="join">👀 查看我的报名进度</button>' +
                    '<p class="grp-sub">你的报名<b>正在审核中</b>，主办方通过后即可领取抽签号。</p></div>';
            }
            var tip = (rs === 'rejected')
                ? '你的报名<b>未通过审核</b>，可修改资料后重新提交，通过后即可领取抽签号。'
                : '本场抽签号只发给<b>已通过报名</b>的选手，先报名再来抽号。';
            return '<div class="lt-claim lt-claim-cta">' +
                '<button type="button" class="admin-btn primary" data-lt-go="join">📝 前往报名参赛</button>' +
                '<p class="grp-sub">' + tip + '</p></div>';
        }

        /* ③ 本场选手：按领取模式渲染领号按钮 */
        if (lotState.claimMode !== 'claim' || !(my.left > 0)) return '';
        var pick = lotState.claimPick;
        var h = '<div class="lt-claim">';
        if (pick !== 'manual') {
            h += '<button type="button" class="admin-btn primary" data-lt-claim="random">🎲 抽取我的抽签号</button>';
        }
        if (pick !== 'random') {
            h += '<input type="number" class="tg-input lt-claim-num" min="1" max="' + (lotState.numberMax || 9999) +
                '" placeholder="填一个喜欢的号码（1 - ' + (lotState.numberMax || 9999) + '）">' +
                '<button type="button" class="admin-btn" data-lt-claim="manual">领取该号码</button>';
        }
        return h + '</div>';
    }

    /** 引导到「登录 / 注册 / 报名」区块，并聚焦对应输入框 */
    function goJoin(kind) {
        toast(kind === 'login'
            ? '请在下方「登录 / 注册」区块登录账号后，再回来领取抽签号'
            : '请在下方「报名」区块提交报名，经主办方审核通过后即可领取抽签号');
        var sec = $('join-area');
        if (sec && sec.scrollIntoView) sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
        setTimeout(function () {
            var box = $('join-box');
            if (!box) return;
            var inp = qs('#ap-battletag', box) || qs('#au-user', box) || qs('#rg-user', box);
            if (inp && inp.focus) { try { inp.focus(); } catch (e) {} }
        }, 420);
    }

    function bindLotClaim() {
        qsa('[data-lt-go]').forEach(function (btn) {
            btn.addEventListener('click', function () { goJoin(btn.getAttribute('data-lt-go')); });
        });
        qsa('[data-lt-claim]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                var kind = btn.getAttribute('data-lt-claim');
                var inp = btn.parentNode.querySelector('.lt-claim-num');
                var body = { round_id: (lotState && lotState.id) || 0 };
                if (kind === 'manual') {
                    var v = inp ? parseInt(inp.value, 10) : 0;
                    if (!v || v < 1) { toast('请填写一个 1 以上的号码', true); return; }
                    body.numbers = [v];
                }
                btn.disabled = true;
                api('lottery_claim', { body: body }).then(function (j) {
                    toast(j.message);
                    return reloadLotteryState();
                }).catch(function (e) {
                    btn.disabled = false;
                    toast(e.message, true);
                });
            });
        });
    }

    /** 领号后只刷新抽奖数据即可（不整页重载，避免打断其它区块） */
    function reloadLotteryState() {
        return api('lottery_view').then(function (j) {
            lotState = (j && j.lottery) || null;
            lotHistory = (j && j.history) || [];
            renderLotteryPromo();
            renderLotteryCard();
        });
    }

    /** 中奖名单块（当前轮 / 往期轮次共用） */
    function lotWinnersHtml(prizes) {
        return '<div class="sum-podium">' + (prizes || []).map(function (p) {
            var inner;
            if ((p.winners || []).length) {
                inner = p.winners.map(function (w) {
                    return '<div class="lt-win"><b>' + crownHtml(w.uid) + esc(w.nick) + '</b>' +
                        (w.number ? ' <span class="lt-num lt-num-sm">' + lotNum(w.number) + '</span>' : '') +
                        (w.battletag ? '<small>' + esc(w.battletag) + '</small>' : '') + '</div>';
                }).join('');
            } else {
                inner = '<small>待开奖</small>';
            }
            return '<div class="sum-item"><span class="sum-tag">🎁 ' + esc(p.name) +
                '（' + (p.count || 1) + ' 名）</span>' + inner + '</div>';
        }).join('') + '</div>';
    }

    /** 往期轮次的开奖结果（折叠展示，默认收起） */
    function lotHistoryHtml() {
        var h = '<details style="margin-top:18px"><summary class="tg-hint" style="cursor:pointer">' +
            '📜 往期开奖结果（' + lotHistory.length + ' 轮，点击展开）</summary>';
        lotHistory.forEach(function (r) {
            h += '<div class="panel" style="margin-top:10px">' +
                '<p class="grp-label" style="margin:0 0 4px">🎲 ' + esc(r.title || ('第 ' + r.id + ' 轮抽奖')) +
                (r.at ? '　<span class="tg-hint">' + esc(r.at) + '</span>' : '') + '</p>';
            if (r.note) h += '<p class="tg-hint" style="margin-top:0">' + esc(r.note) + '</p>';
            h += lotWinnersHtml(r.prizes) + '</div>';
        });
        return h + '</details>';
    }

    /** 抽奖详情卡片（当前轮：奖项 / 中奖名单 / 号码一览 + 往期轮次折叠） */
    function renderLotteryCard() {
        var sec = $('lottery-area'), box = $('lottery-box');
        if (!sec || !box) return;
        var lot = lotState;
        var hist = lotHistory || [];
        var hasCur = !!(lot && (lot.prizes || []).length);
        if (!hasCur && !hist.length) { sec.hidden = true; return; }
        sec.hidden = false;
        var ttl = $('lottery-title');
        if (ttl) ttl.textContent = (lot && lot.title) || '往期抽奖结果';

        var h = '';
        if (hasCur) {
            if (lot.note) h += '<p class="tg-hint">' + esc(lot.note) + '</p>';

            var sub = [];
            if (lot.drawAt) {
                var cd = lotCountdown();
                sub.push('🕒 开奖时间 <b>' + esc(lot.drawAt) + '</b>' +
                    (cd ? '（' + (cd === '已到开奖时间' ? '已到开奖时间' : '还剩 <b class="lt-count">' + esc(cd) + '</b>') + '）' : ''));
            }
            sub.push('🎯 已参与抽奖 <b>' + (lot.claimed || 0) + '</b> 位 · 共 <b>' + (lot.numberCount || 0) + '</b> 个号码');
            h += '<p class="tg-hint">' + sub.join('　|　') + '</p>';
            if (!lot.drawn) h += '<p class="tg-hint">🎲 抽奖已开启，开奖结果将在此公布。</p>';

            h += lotWinnersHtml(lot.prizes);

            /* 只列「已参与抽奖」的选手（已有号码的人） */
            var tk = (lot.tickets || []).filter(function (x) { return (x.numbers || []).length > 0; });
            if (tk.length) {
                var total = 0;
                tk.forEach(function (x) { total += (x.numbers || []).length; });
                h += '<details style="margin-top:14px"><summary class="tg-hint" style="cursor:pointer">' +
                    '查看已参与抽奖的选手（' + tk.length + ' 位 · 共 ' + total + ' 个号）</summary>' +
                    '<div class="tbl-wrap"><table class="data-table"><thead><tr>' +
                    '<th>选手</th><th>名次</th><th>战绩</th><th>激励</th><th>号码</th></tr></thead><tbody>' +
                    tk.map(function (x) {
                        var nums = x.numbers || [];
                        return '<tr><td>' + crownHtml(x.uid) + esc(x.nick) +
                            (x.battletag ? ' <small style="color:var(--text-muted)">' + esc(x.battletag) + '</small>' : '') +
                            '</td><td>' + (x.rank ? x.rank : '—') + '</td><td>' + esc(x.record) + '</td><td>' +
                            (x.tier ? esc(x.tier) + ' +' + (x.tickets - (lot.baseTickets || 0)) : '基础号') +
                            '</td><td>' + nums.map(lotNum).join('、') +
                            '</td></tr>';
                    }).join('') + '</tbody></table></div></details>';
            }
        }
        if (hist.length) h += lotHistoryHtml();
        box.innerHTML = h;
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

    /** 战队全交叉净胜赛的赛果区：两队净胜 + 队员明细 + 奖金结算表 */
    function vsRankHtml(vr, pay) {
        var teams = vr.teams || [], lead = vr.leader || '';
        var h = '<div class="sum-podium">';
        teams.forEach(function (t) {
            h += '<div class="sum-item' + (lead === t.key ? ' champ' : '') + '">' +
                '<span class="sum-tag">' + (lead === t.key ? '🏆 胜出 ' : '战队 ') + esc(t.key) + '</span>' +
                '<b>' + esc(t.name) + '</b>' +
                '<small>全员净胜 <b style="color:var(--gold)">' + (t.net > 0 ? '+' : '') + t.net + '</b>' +
                ' · 战绩 ' + esc(t.record) + ' · 小局 ' + t.gw + '-' + t.gl +
                (t.fineCount ? ' · 惩罚 ' + t.fineCount + ' 次（' + t.fineSum + ' 元）' : '') + '</small></div>';
        });
        h += '</div>';
        if (!lead) h += '<p class="tg-hint">两队全员净胜相同（' + ((teams[0] || {}).net) + '），胜负待定。</p>';
        h += '<p class="tg-hint">' + esc(vr.netRule || '') + '</p>';
        h += '<p class="tg-hint">进度 <b>' + (vr.done || 0) + ' / ' + (vr.total || 0) + '</b> 场已完赛' +
            (vr.finished ? '（全部结束）' : '') + '　|　' + esc(vr.fineRule || '') + '</p>';

        teams.forEach(function (t) {
            h += '<details' + (lead === t.key ? ' open' : '') + ' style="margin-top:10px"><summary class="tg-hint" style="cursor:pointer">' +
                '📋 ' + esc(t.name) + ' 队员净胜明细（' + t.members.length + ' 人）</summary>' +
                '<div class="tbl-wrap"><table class="data-table"><thead><tr>' +
                '<th>选手</th><th>战绩</th><th>小局</th><th>净胜</th><th>已打</th><th>惩罚扣款</th></tr></thead><tbody>' +
                t.members.map(function (m1) {
                    var col = m1.net > 0 ? 'var(--gold)' : (m1.net < 0 ? '#e57373' : 'inherit');
                    return '<tr><td>' + esc(m1.nick) +
                        (m1.battletag ? ' <small style="color:var(--text-muted)">' + esc(m1.battletag) + '</small>' : '') + '</td>' +
                        '<td>' + m1.w + ' - ' + m1.l + '</td><td>' + m1.gw + ' - ' + m1.gl + '</td>' +
                        '<td><b style="color:' + col + '">' + (m1.net > 0 ? '+' : '') + m1.net + '</b></td>' +
                        '<td>' + m1.played + ' / ' + (vr.teamSize || 0) + '</td>' +
                        '<td>' + ((m1.fines || []).length
                            ? m1.fines.map(function (f) { return esc(f.label) + ' −' + f.amount + ' 元'; }).join('<br>')
                            : '—') + '</td></tr>';
                }).join('') + '</tbody></table></div></details>';
        });

        if (pay && pay.enabled) {
            h += '<details style="margin-top:12px"' + (pay.settled ? ' open' : '') +
                '><summary class="tg-hint" style="cursor:pointer">💰 奖金分配与结算表</summary>';
            h += '<p class="tg-hint">总奖金 <b>' + pay.total + '</b> 元　|　胜组 <b>' + pay.potWin + '</b> 元 · 败组 <b>' + pay.potLose +
                '</b> 元（每组 ' + pay.mvpPct + '% 为该组 MVP 单独奖金）' +
                (pay.pool ? '　|　公共奖池 <b>' + pay.pool + '</b> 元' : '') + '</p>';
            if (pay.notice) h += '<p class="tg-hint">' + esc(pay.notice) + '</p>';
            if (pay.settled) {
                (pay.pots || []).forEach(function (p) {
                    h += '<p class="tg-hint">' + (p.group === 'win' ? '🏆 ' : '　') + esc(p.name) + '：奖池 ' + p.pot + ' 元，' +
                        'MVP 单独奖金 ' + p.mvpAmount + ' 元' + (p.mvpPending ? '（<b>MVP 待主办方指定</b>）' : '') +
                        '，其余 ' + p.members + ' 人每人基础 ' + p.share + ' 元</p>';
                });
                h += '<div class="tbl-wrap"><table class="data-table"><thead><tr>' +
                    '<th>选手</th><th>组别</th><th>净胜</th><th>基础</th><th>MVP</th><th>惩罚</th><th>应得</th></tr></thead><tbody>' +
                    (pay.rows || []).map(function (r) {
                        return '<tr><td>' + esc(r.nick) + '</td>' +
                            '<td>' + (r.group === 'win' ? '胜组' : '败组') + '</td>' +
                            '<td>' + (r.net > 0 ? '+' : '') + r.net + '</td>' +
                            '<td>' + r.share + '</td>' +
                            '<td>' + (r.mvp ? '<b style="color:var(--gold)">+' + r.mvp + '</b>' : '—') + '</td>' +
                            '<td>' + (r.fine ? '<span style="color:#e57373">−' + r.fine + '</span>' : '—') + '</td>' +
                            '<td><b>' + r.amount + '</b> 元</td></tr>';
                    }).join('') + '</tbody></table></div>';
            }
            h += '</details>';
        }
        return h;
    }

    function renderSummaryBox(j, box) {
        var s = j.stats || {}, pod = j.podium || {}, ev = j.event || {};
        var h = '<div class="panel">';
        h += '<p class="tg-hint">' + esc(j.stageText || '') + ' · 数据截至 ' + esc(j.generatedAt || '') +
            '　|　' + esc(ev.formatName || '') + ' · ' + esc(ev.bestOfText || '') + '</p>';
        if (j.vsRank) {
            h += vsRankHtml(j.vsRank, j.payout);
            h += '<p class="tg-hint">总场次 <b>' + (s.matches || 0) + '</b> 场 · 已完赛 <b>' + (s.done || 0) +
                '</b> · 待进行 ' + (s.pending || 0) + ' · 争议 ' + (s.disputed || 0) +
                ' · 参赛 <b>' + (s.approved || 0) + '</b> 人</p>';
            h += '</div>';
            box.innerHTML = h;
            return;
        }
        if (pod.champion || pod.runner || pod.third || pod.fourth || (pod.semis || []).length) {
            h += '<div class="sum-podium">';
            if (pod.champion) {
                h += '<div class="sum-item champ"><span class="sum-tag">🏆 冠军</span><b>' + crownHtml(pod.champion.uid) + esc(pod.champion.nick) + '</b>' +
                    '<small>' + esc(pod.champion.battletag || '') +
                    (pod.finalScore ? ' · ' + esc(pod.finalLabel || '决赛') + ' ' + esc(pod.finalScore) : '') + '</small></div>';
            }
            if (pod.runner) {
                h += '<div class="sum-item"><span class="sum-tag">🥈 亚军</span><b>' + crownHtml(pod.runner.uid) + esc(pod.runner.nick) + '</b>' +
                    '<small>' + esc(pod.runner.battletag || '') + '</small></div>';
            }
            if (pod.third) {
                h += '<div class="sum-item"><span class="sum-tag">🥉 季军</span><b>' + crownHtml(pod.third.uid) + esc(pod.third.nick) + '</b>' +
                    '<small>' + esc(pod.third.battletag || '') + '</small></div>';
            }
            if (pod.fourth) {
                h += '<div class="sum-item"><span class="sum-tag">🏅 殿军</span><b>' + crownHtml(pod.fourth.uid) + esc(pod.fourth.nick) + '</b>' +
                    '<small>' + esc(pod.fourth.battletag || '') + '</small></div>';
            }
            (pod.semis || []).forEach(function (x) {
                h += '<div class="sum-item"><span class="sum-tag">🥉 四强</span><b>' + crownHtml(x.uid) + esc(x.nick) + '</b>' +
                    '<small>' + esc(x.battletag || '') + '</small></div>';
            });
            h += '</div>';
        } else if (!j.finished) {
            h += '<p class="tg-hint">赛事进行中，最终名次（冠亚季殿）待定。</p>';
        }
        h += '<p class="tg-hint">总场次 <b>' + (s.matches || 0) + '</b> 场 · 已完赛 <b>' + (s.done || 0) +
            '</b> · 待进行 ' + (s.pending || 0) + ' · 争议 ' + (s.disputed || 0) +
            ' · 参赛 <b>' + (s.approved || 0) + '</b> 人</p>';
        if ((j.standings || []).length) {
            var top = j.standings.slice(0, 5);
            h += '<div class="tbl-wrap"><table class="data-table"><thead><tr>' +
                '<th>名次</th><th>选手</th><th>胜负</th><th>小分</th></tr></thead><tbody>' +
                top.map(function (r) {
                    return '<tr><td>' + r.rank + '</td><td>' + crownHtml(r.uid) + esc(r.nick) + '</td><td>' +
                        r.w + ' - ' + r.l + '</td><td>' + r.gw + ' - ' + r.gl + '</td></tr>';
                }).join('') + '</tbody></table></div>';
        }
        h += '</div>';
        box.innerHTML = h;
    }

    /* ---------- 加入交流群：页面横幅 + 报名成功弹窗（共用一套群信息来源） ----------
       群信息来自后台「赛事设置 → 赛事交流群」：可以只填群号，也可以直接上传群二维码截图
       （微信群只能扫码进群，所以主推截图）。截图存本场 uploads/，经 action=group_media 读取；
       也兼容直接写图片地址（images/xxx.png）。
       仅当后台还没配任何群截图时，才退回使用 JS 里内置的旧二维码（如长歌杯的 images/changge-qr.png）。 */
    function grpImgUrl(qr) {
        if (!qr) return '';
        if (/^(https?:\/\/|\/|images\/|img\/)/i.test(qr)) return qr;   // 直接填的图片地址
        return API + '?action=group_media&e=' + encodeURIComponent(EVENT_SLUG || '') + '&file=' + encodeURIComponent(qr);
    }
    function grpGroups() {
        var list = (state && state.event && state.event.groups) ? state.event.groups : [];
        return list.map(function (g) {
            return { type: g.type, name: g.name || '', id: g.id || '', qr: g.qr || '', url: grpImgUrl(g.qr) };
        });
    }
    /** 后台配置的第一张群截图（有则优先，忽略 JS 内置二维码） */
    function grpOwnImg() {
        var l = grpGroups();
        for (var i = 0; i < l.length; i++) { if (l[i].url) return l[i]; }
        return null;
    }
    function grpQrSrc() {
        var own = grpOwnImg();
        if (own) return own.url;
        var c = EVENT_SLUG ? EVENT_POSTER[EVENT_SLUG] : null;
        if (!c) return null;
        if (c.qr) return Array.isArray(c.qr) ? c.qr[0] : c.qr;   // 独立配置的群二维码：可与底部宣传海报并存
        if (c.kind !== 'qr') return null;
        return Array.isArray(c.src) ? c.src[0] : c.src;
    }
    function grpQrNote() {
        var own = grpOwnImg();
        if (own) {
            return (own.type === 'qq' ? 'QQ 群' : '微信群') + (own.name ? ' · ' + own.name : '') +
                (own.id ? '（' + own.id + '）' : '') + ' · 扫码加入';
        }
        var c = EVENT_SLUG ? EVENT_POSTER[EVENT_SLUG] : null;
        if (!c) return '';
        if (c.qrNote) return c.qrNote;
        return (c.kind === 'qr') ? (c.note || '') : '';
    }
    function hasGroupInfo() {
        return !!(grpQrSrc() || grpGroups().length);
    }
    /* 群入口 HTML：后台配置的群（有截图就显示二维码，没有就显示群号）+ 内置二维码兜底 */
    function grpEntryHtml() {
        var h = '';
        var list = grpGroups();
        var own = grpOwnImg();
        if (!own) {                       // 后台还没配群截图 → 沿用 JS 内置二维码（避免重复展示）
            var qr = grpQrSrc();
            if (qr) {
                h += '<div class="grp-qr"><img src="' + esc(qr) + '" data-src="' + esc(qr) + '" alt="赛事交流群二维码" title="点击放大">' +
                    '<p class="grp-qr-note">' + esc(grpQrNote() || '微信扫一扫，加入赛事交流群') + '</p></div>';
            }
        }
        if (list.length) {
            h += '<div class="grp-list">';
            list.forEach(function (g) {
                var isQQ = g.type === 'qq';
                var title = (isQQ ? 'QQ 群' : '微信群') + (g.name ? ' · ' + g.name : '');
                if (g.url) {
                    /* 已上传二维码截图：直接展示截图，点击可放大 */
                    h += '<div class="grp-item grp-item-qr">' +
                        '<div class="grp-qr"><img src="' + esc(g.url) + '" data-src="' + esc(g.url) +
                            '" alt="' + esc(title + '二维码') + '" title="点击放大">' +
                        '<p class="grp-qr-note">' + esc(title) + ' · 扫码加入' + (g.id ? '（' + esc(g.id) + '）' : '') + '</p></div></div>';
                } else {
                    h += '<div class="grp-item"><span class="grp-ico">' + (isQQ ? '🐧' : '💬') + '</span>' +
                        '<div class="grp-txt"><b>' + esc(title) + '</b>' +
                        (g.id ? '<span class="grp-id">' + esc((isQQ ? '群号 ' : '微信号 ') + g.id) + '</span>'
                            : '<span class="grp-id dim">群号待主办方公布，可咨询主办方</span>') +
                        '</div></div>';
                }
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
        qsa('.grp-qr img', box).forEach(function (q) { q.addEventListener('click', zoomImg); });   // 小图点击放大看清二维码
    }
    /* 页面顶部「主办方联系方式」横幅：赛事配置了联系方式时置顶展示。
       微信群满 200 人后无法再扫码进群，选手可直接添加主办方联系方式由主办方拉进群。 */
    function renderContact() {
        var sec = $('contact-area'), box = $('contact-banner');
        if (!sec || !box) return;   // 仅赛事详情页包含该板块
        var ev = (state && state.event) || null;
        var contact = ev ? String(ev.contact || '').trim() : '';
        if (!contact) { sec.hidden = true; return; }
        sec.hidden = false;
        box.innerHTML = '<div class="contact-card">' +
            '<div class="ct-head">' +
            '<p class="ct-label">📞 联系方式</p>' +
            '<h3 class="ct-title">报名 · 约战 · 申诉，请联系主办方</h3>' +
            '<p class="ct-sub">赛事交流群满 200 人后无法直接扫码进群，可添加下方联系方式，由主办方邀请进群。</p>' +
            '</div>' +
            '<div class="ct-body">' +
            '<span class="ct-value">' + esc(contact) + '</span>' +
            '<button type="button" class="ct-copy" data-copy="' + esc(contact) + '">📋 复制</button>' +
            '</div></div>';
        var btn = qs('.ct-copy', box);
        if (btn) btn.addEventListener('click', function () {
            var txt = btn.getAttribute('data-copy') || '';
            var old = btn.innerHTML;
            copyText(txt, function (ok) {
                btn.innerHTML = ok ? '✅ 已复制' : '长按复制';
                btn.classList.toggle('done', !!ok);
                setTimeout(function () { btn.innerHTML = old; btn.classList.remove('done'); }, 1600);
            });
        });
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
            qsa('.grp-qr img', b).forEach(function (q) { q.addEventListener('click', zoomImg); });
        }
        m.hidden = false;
    }
    (function bindGroupModalClose() {
        qsa('[data-close="group-modal"]').forEach(function (el) {
            el.addEventListener('click', function () { var m = $('group-modal'); if (m) m.hidden = true; });
        });
    })();

    /* ============ 赛事解说（赛前加好友，支持一键复制） ============ */
    /** 复制到剪贴板：优先异步 API，微信 / 旧内核自动回退 execCommand，无论成败都回调（ok） */
    function copyText(text, cb) {
        var done = false;
        var fire = function (ok) { if (!done) { done = true; cb(!!ok); } };
        if (navigator.clipboard && navigator.clipboard.writeText) {
            try {
                navigator.clipboard.writeText(text).then(function () { fire(true); }, function () { fire(copyFallback(text)); });
                setTimeout(function () { fire(copyFallback(text)); }, 900);   // 某些内核 promise 不落地，兜底
                return;
            } catch (e) { /* 继续走回退 */ }
        }
        fire(copyFallback(text));
    }
    function copyFallback(text) {
        var t = document.createElement('textarea');
        t.value = text;
        t.setAttribute('readonly', 'readonly');
        t.style.position = 'fixed';
        t.style.top = '0';
        t.style.opacity = '0';
        document.body.appendChild(t);
        t.select();
        t.setSelectionRange(0, text.length);
        var ok = false;
        try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
        t.remove();
        return ok;
    }

    function renderCasters() {
        var sec = $('casters-area'), box = $('casters-box');
        if (!sec || !box) return;   // 仅赛事详情页包含该板块
        var list = (state.event && state.event.casters) || [];
        if (!list.length) { sec.hidden = true; return; }
        sec.hidden = false;
        var h = '<div class="caster-card">' +
            '<div class="caster-head">' +
            '<p class="caster-label">🎙️ 赛事解说</p>' +
            '<h3 class="caster-title">开赛前请添加以下解说为战网好友</h3>' +
            '<p class="caster-sub">比赛开始前，请确保已把下列解说全部加为战网好友，方便解说进入房间观战；点击任意一条即可复制。</p>' +
            '</div><div class="caster-list">';
        list.forEach(function (c, i) {
            h += '<div class="caster-item"><span class="caster-no">' + (i + 1) + '</span>' +
                '<span class="caster-id">' + esc(c) + '</span>' +
                '<button type="button" class="caster-copy" data-caster="' + esc(c) + '">复制</button></div>';
        });
        h += '</div><div class="caster-foot">' +
            '<button type="button" class="caster-copy-all" data-caster="' + esc(list.join('\n')) + '">📋 一键复制全部（' + list.length + ' 个）</button>' +
            '<span class="caster-tip">复制后打开战网 → 好友 → 添加好友，粘贴即可</span></div></div>';
        box.innerHTML = h;

        /* 点击复制（事件委托：整块区域统一处理） */
        box.addEventListener('click', function (e) {
            var b = e.target.closest ? e.target.closest('[data-caster]') : null;
            if (!b) return;
            var txt = b.getAttribute('data-caster') || '';
            var old = b.textContent;
            copyText(txt, function (ok) {
                b.textContent = ok ? '已复制' : '长按复制';
                b.classList.toggle('done', !!ok);
                setTimeout(function () { b.textContent = old; b.classList.remove('done'); }, 1600);
            });
        });
    }

    /* ============ 顶部主视觉 ============ */
    function curPhaseLabel(ev) {
        var lab = '第 ' + (ev.round || 1) + ' 轮';
        try {
            if ((ev.format === 'double' || ev.format === 'grouped' || ev.format === 'roundtable')
                && state.bracket && state.bracket.plan && state.bracket.plan.length) {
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
        var vsTeams = ev.vsTeams || [];
        var isVs = vsTeams.length >= 2;
        var isDouble = ev.format === 'double';
        var isGrouped = ev.format === 'grouped';
        var isRt = ev.format === 'roundtable';
        var isMixed2 = ev.format === 'mixed';
        var fmtName = isDouble ? '双败淘汰' : (isGrouped ? '分组双败' : (isRt ? '圆桌赛制' : (isMixed2 ? '分段赛制' : '单败淘汰')));
        if (isVs) {
            meta.push({ cls: 'warn', txt: '双战队阵营战 · ' + vsTeams[0].name + ' VS ' + vsTeams[1].name });
            meta.push({ cls: 'info', txt: '首轮双方全员互相交战（战败即个人淘汰）；之后每轮由人数较少一方指定对方阵营对手 1v1，未被选中者轮空' });
            meta.push({ cls: 'dim', txt: (ev.deckRuleName || '牌组模式') + ' · 单场 ' + (ev.bestOfText || ('BO' + ev.bestOf)) });
            if (ev.regOpen) meta.push({ cls: 'on', txt: '报名中 · 报名时请选择所属战队' });
            else if (ev.stage === 'active') meta.push({ cls: 'warn', txt: '赛程进行中' });
        } else if (isGrouped) {
            var secs = (state.bracket && state.bracket.sections) || [];
            var gCount = secs.filter(function (s) { return s.kind === 'group'; }).length;
            if (gCount > 0 && state.bracket && state.bracket.matches && state.bracket.matches.length) {
                meta.push({ cls: 'info', txt: '赛制：分组双败（' + gCount + ' 个小组 · 每组决出 1 名出线）· 小组赛 胜者组BO3 / 败者组BO1 / 败者组决赛BO3 / 小组决赛BO5 → 决赛日双败BO5 · 总决赛BO7' });
                meta.push({ cls: 'warn', txt: ev.gfReset ? '总决赛 BO7 启用「决胜局」：败者组冠军赢下首战则双方再战一场定冠军' : '总决赛 BO7 · 败者组冠军赢下总决赛即夺冠' });
            } else {
                meta.push({ cls: 'info', txt: '赛制：分组双败——报名截止后系统按报名人数随机分组（32 人时即 A/B/C/D 四组、每组 8 人），小组双败出线 → 决赛日' });
            }
        } else if (isRt) {
            var rt = ev.roundtable || {};
            var tbl = rt.tables || 4, q = (rt.qualify === 1 ? 1 : 2);
            var tRule = rt.table || {}, fRule = rt.final || {}, pRule = (rt.prelim || {}).rule || {};
            function ruleTxt(r) {
                return 'BO' + (r.bo || 3) + (((r.mode && r.mode !== 'free') ? '·' + (r.cc || 4) + '职业' : '')) + (r.ban ? '＋Ban' : '');
            }
            var pTxt = rt.prelim && rt.prelim.enabled
                ? '① <b>预选赛段</b>：全部报名者单败筛到 ' + (rt.prelim.toSize || 32) + ' 强（' + ruleTxt(pRule) + '）→ '
                : '';
            meta.push({ cls: 'info', txt: '赛制：圆桌赛制——' + pTxt + '② <b>圆桌段</b>：' + (rt.prelim && rt.prelim.enabled ? (rt.prelim.toSize || 32) + ' 强' : '报名者')
                + '分 ' + tbl + ' 桌同步开赛（每桌桌内双败，' + ruleTxt(tRule) + '），每桌决出 '
                + (q >= 2 ? '2 名出线（胜者组出线 + 败者组出线）' : '1 名出线')
                + ' → ③ ' + (tbl * q) + ' 人<b>出线赛段</b>单败（' + ruleTxt(fRule) + '）' });
        } else if (isMixed2) {
            var stm = ev.staged || {}, stPre = stm.pre || {}, stPost = stm.post || {};
            function stRule(r2) {
                var m2 = (r2.mode === 'kof') ? 'KOF 擂台' : (r2.mode === 'free' ? 'BO 常规' : '征服');
                return m2 + (r2.mode !== 'free' ? '·' + (r2.cc || 2) + ' 职业' : '') + '·BO' + (r2.bo || 3) + (r2.ban ? '＋Ban' : '');
            }
            var runFmt = (state.bracket && state.bracket.format) || 'single';
            meta.push({ cls: 'info', txt: '赛制：<b>分段赛制</b>——① <b>前段单败</b>打到只剩 ' + (stm.size || 8) + ' 人（' + stRule(stPre) + '）→ ② <b>后段双败</b>（' + stRule(stPost) + '）' });
            meta.push({ cls: 'warn', txt: runFmt === 'double'
                ? '当前阶段：<b>双败阶段</b>（前段单败已结束，' + (ev.gfReset ? '总决赛设决胜局' : '败者组冠军赢下总决赛即夺冠') + '）'
                : '当前阶段：<b>前段单败</b>（打到只剩 ' + (stm.size || 8) + ' 人后自动转入双败）' });
        } else if (ev.roundsBrief) {
            meta.push({ cls: 'info', txt: '赛制：' + fmtName + ' · ' + ev.roundsBrief });
        } else {
            meta.push({ cls: 'info', txt: '赛制：' + fmtName + '（输 ' + (isDouble ? '两场' : '一场') + '淘汰）· ' + (ev.bestOfText || ('BO' + ev.bestOf)) });
            if (ev.deckRule && ev.deckRule !== 'free') meta.push({ cls: 'info', txt: (ev.deckRuleName || '') + ' · 每方 ' + (ev.deckCount || 4) + ' 职业' });
        }
        if (!isVs && isDouble) meta.push({ cls: 'warn', txt: ev.gfReset ? '总决赛启用「决胜局」（Bracket Reset）' : '败者组冠军赢总决赛首战即夺冠' });
        if (!isVs && eventHasBan(ev)) {
            var banRounds = banSegText(ev);
            meta.push({ cls: 'warn', txt: banRounds ? '职业 Ban（' + banRounds + '）' : '职业 Ban（各禁 1 职业）' });
        }
        if (isVs) {
            var tc = state.teamCounts || {};
            meta.push({ cls: 'dim', txt: '已报名 ' + vsTeams[0].name + ' ' + (tc.A || 0) + ' 人 · ' + vsTeams[1].name + ' ' + (tc.B || 0) + ' 人' });
        }
        if (ev.regLimit > 0) meta.push({ cls: (ev.regUsed >= ev.regLimit) ? 'warn' : 'dim', txt: '名额 ' + ev.regUsed + ' / ' + ev.regLimit });
        /* 我的报名状态放在最显眼处：手机端掉登录时只看得到「报名已截止」，会误以为没报上名，
           这里直接给出「你已报名 / 报名审核中 / 报名未通过 / 你未报名本场」四种明确结论。 */
        var myReg0 = (state.my && state.my.reg) ? state.my.reg : null;
        if (state.login && myReg0 && myReg0.status === 'approved') {
            meta.push({ cls: 'on', txt: myReg0.slot === 'sub' ? '✅ 你已报名（替补席）' : '✅ 你已报名' });
        } else if (state.login && myReg0 && myReg0.status === 'pending') {
            meta.push({ cls: 'info', txt: '⏳ 你的报名审核中' });
        } else if (state.login && myReg0 && myReg0.status === 'rejected') {
            meta.push({ cls: 'warn', txt: '⚠ 你的报名未通过' });
        } else if (state.login && !myReg0 && !ev.regOpen) {
            meta.push({ cls: 'dim', txt: '你未报名本场' });
        }
        if (!isVs && ev.regOpen) meta.push({ cls: 'on', txt: '报名开放中' });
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

        // 双战队 VS 横幅（两队队标）
        var elVs = $('ev-vs');
        if (elVs) {
            if (isVs) {
                var tc2 = state.teamCounts || {};
                elVs.innerHTML = vsSideHtml(vsTeams[0], tc2.A || 0) +
                    '<div class="tg-vs-mid"><span class="tg-vs-vs">VS</span><span class="tg-vs-sub">双战队阵营战</span></div>' +
                    vsSideHtml(vsTeams[1], tc2.B || 0);
                elVs.classList.add('on');
            } else {
                elVs.innerHTML = '';
                elVs.classList.remove('on');
            }
        }

        // 冠军横幅 + 双战队阵营战入口（放在队标横幅正下方，一进赛事页就能看到）
        if (!acts) return;
        var actsHtml = '';
        if (ev.stage === 'finished' && ev.championInfo) {
            actsHtml += '<div class="tg-champion"><span>🏆</span> 冠军：<b>' + esc(ev.championInfo.nick) +
                '</b> <small>' + esc(ev.championInfo.battletag) + '</small></div>';
        }
        if (isVs) {
            actsHtml += '<div style="margin-top:16px;display:flex;flex-direction:column;align-items:center;gap:8px">' +
                '<a class="admin-btn primary" href="' + teamHref() +
                  '" style="font-size:15px;font-weight:800;padding:13px 32px;border-radius:12px;letter-spacing:0.5px;' +
                  'box-shadow:0 6px 24px rgba(243,205,116,0.38)">⚔ 战队对阵 · 查看我的对手 / 上报比分</a>' +
                '<span class="tg-hint" style="margin:0">完整对阵、单挑权与匹配窗口在「战队对阵」页；本页「我的比赛」也会同步显示你的对手</span>' +
                '</div>';
        }
        acts.innerHTML = actsHtml;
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

    /* ============ 顶部「登录状态」提示条（仅未登录时出现，元素不存在则跳过） ============
       手机端最常见的困惑：浏览器缓存被清 → 掉登录 → 赛事页只看得到「报名已截止」，
       以为自己没报上名（其实报名记录一直在服务器上）。这里在首屏直接说清楚，并给出两条最快的恢复路径：
       微信内一键登录（绑定过就回同一账号）、账号密码登录（账号已按上次登录自动填好）。 */
    function lastUser() { try { return localStorage.getItem('hs_last_user') || ''; } catch (e) { return ''; } }
    function rememberUser(u) { try { if (u) localStorage.setItem('hs_last_user', u); } catch (e) { /* 隐私模式忽略 */ } }

    function renderLoginTip() {
        var box = $('login-tip');
        if (!box) return;
        if ((state.login) || box.getAttribute('data-dismiss') === '1') { box.hidden = true; box.innerHTML = ''; return; }
        var who = lastUser();
        box.hidden = false;
        box.innerHTML = '<div class="panel" style="border-left:3px solid var(--gold)">' +
            '<p style="margin:0 0 6px"><b>你还没登录</b> —— 所以这一页看不到你的报名信息与比赛安排。</p>' +
            '<p class="tg-hint" style="margin:0 0 10px">' +
            (who ? '这台设备上次登录的是「<b>' + esc(who) + '</b>」。' : '') +
            '如果你之前报过名：先别急，多半是<b>浏览器缓存被清后掉登录</b>，<b>不是没报上名</b> —— 登录一下就能看到你的报名与对阵。' +
            '</p>' +
            '<div class="tg-actions" style="justify-content:flex-start;gap:8px;flex-wrap:wrap;margin:0">' +
            '<button type="button" class="wx-btn" data-wx-login="login" hidden><span class="wx-ico">💬</span>微信一键登录</button>' +
            '<button type="button" class="admin-btn primary" id="tip-go-login">账号密码登录</button>' +
            '<button type="button" class="admin-btn ghost" id="tip-dismiss">先不用</button>' +
            '</div></div>';
        var go = $('tip-go-login'), dis = $('tip-dismiss');
        if (go) go.addEventListener('click', function () {
            var area = $('join-area');
            if (area && area.scrollIntoView) area.scrollIntoView({ behavior: 'smooth', block: 'start' });
            var uEl = $('au-user');
            if (uEl) setTimeout(function () { try { uEl.focus({ preventScroll: true }); } catch (e) { uEl.focus(); } }, 320);
        });
        if (dis) dis.addEventListener('click', function () {
            box.setAttribute('data-dismiss', '1');
            box.hidden = true;
            box.innerHTML = '';
        });
        if (window.WX) window.WX.mount();   // 动态插入的微信按钮需重新扫描挂载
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
            '<button type="button" class="tg-tab on" data-tab="login" aria-pressed="true">登录</button>' +
            '<button type="button" class="tg-tab" data-tab="register" aria-pressed="false">注册账号</button>' +
            '</div>' +
            '<div data-page="login">' +
            '<div class="tg-field"><label for="au-user">用户名</label><input class="tg-input" id="au-user" autocomplete="username"></div>' +
            '<div class="tg-field"><label for="au-pass">密码</label><input class="tg-input" id="au-pass" type="password" autocomplete="current-password"></div>' +
            '<label style="display:flex;gap:8px;align-items:center;margin:2px 0 8px;font-size:13px;color:var(--text-muted)">' +
            '<input type="checkbox" id="au-remember" checked> 记住登录（30 天内免登录）</label>' +
            '<button type="button" class="admin-btn primary" id="au-submit">登 录</button>' +
            '<p class="tg-msg" id="au-msg"></p>' +
            (lastUser()
                ? '<p class="tg-hint" style="margin-top:6px">上次在这台设备登录的是「<b>' + esc(lastUser()) + '</b>」，已帮你填好账号，只需输入密码。' +
                  '<br>（网站更新后清浏览器缓存会把登录状态一起清掉 —— 这时页面看起来像「没报上名」，其实报名记录还在服务器上，登录即可恢复。）</p>'
                : '') +
            '<div class="wx-or" data-wx-area hidden><span>或</span></div>' +
            '<button type="button" class="wx-btn" data-wx-login hidden><span class="wx-ico">💬</span>微信一键登录</button>' +
            '<p class="wx-tip" data-wx-area hidden>首次使用会引导你绑定已有账号，或注册一个新账号</p>' +
            '</div>' +
            '<div data-page="register" hidden>' +
            '<div class="tg-field"><label for="rg-user">账号名（用于登录，建议英文/数字）<b>*</b></label><input class="tg-input" id="rg-user" autocomplete="username"></div>' +
            '<div class="tg-field"><label for="rg-nick">昵称（赛场上公开显示，请勿填手机号）<b>*</b></label><input class="tg-input" id="rg-nick" maxlength="20"></div>' +
            '<div class="tg-row"><div class="grow"><div class="tg-field"><label for="rg-pass">密码（至少 6 位）<b>*</b></label><input class="tg-input" id="rg-pass" type="password" autocomplete="new-password"></div></div>' +
            '<div class="grow"><div class="tg-field"><label for="rg-contact">联系方式（QQ / 微信，选填）</label><input class="tg-input" id="rg-contact" maxlength="200"></div></div></div>' +
            '<button type="button" class="admin-btn primary" id="rg-submit">注册并登录</button>' +
            '<p class="tg-hint">提示：账号名仅用于登录、不会对外展示；赛场上展示的是你的<b>昵称</b>与报名填写的<b>战网 ID</b>。</p>' +
            '<p class="tg-msg" id="rg-msg"></p>' +
            '</div></div>';
    }

    function renderGuest(box) {
        /* 内部报名阶段：未登录也先告知「需要密码」，避免以为没这个入口 */
        var lock = '';
        if (state && state.event && state.event.regPassSet) {
            lock = '<p class="tg-hint" style="color:var(--gold);margin-bottom:12px">🔒 本场当前为<b>内部报名阶段</b>：' +
                '登录账号后即可报名，提交时需要输入<b>报名密码</b>' +
                (state.event.regPassHint ? '（提示：' + esc(state.event.regPassHint) + '）' : '') +
                '。正式开放后主办方会取消密码。</p>';
        }
        box.innerHTML = lock + '<div class="tg-grid2">' +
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
        /* 掉登录后再来登录，别让他重新打一遍账号名（缓存被清时 localStorage 往往也跟着没了，
           但能留住就留住 —— 少一步是少一步）。 */
        var uBox = $('au-user'), lu = lastUser();
        if (uBox && lu && !uBox.value) uBox.value = lu;
        if (window.WX) window.WX.mount();   // 动态插入的微信登录按钮需重新扫描挂载
    }

    function bindAuth() {
        var box = $('join-box');
        qsa('.tg-tab', box).forEach(function (b) {
            b.addEventListener('click', function () {
                qsa('.tg-tab', box).forEach(function (x) { x.classList.remove('on'); x.setAttribute('aria-pressed', 'false'); });
                b.classList.add('on');
                b.setAttribute('aria-pressed', 'true');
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
        rememberUser(me.username);   // 记住登录过的账号名（微信一键登录也能记住），下次掉登录可自动填好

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
        if (cardOn()) bindCardForm(box, reg, state.meCard);      // 我的选手卡（按赛事开关）
        // 标记本次报名是否为「首次报名 / 被驳回后重报」：报名成功后据此弹出加入交流群提示
        box.dataset.joinFresh = (!reg || reg.status === 'rejected') ? '1' : '0';
    }

    /* ============ 双战队阵营战：队标横幅 + 报名选战队 ============ */
    function teamsCfg() {
        return (state && state.event && state.event.vsTeams) || [];
    }
    /** 战队 key → 队名 */
    function teamNameOf(key) {
        var list = teamsCfg();
        for (var i = 0; i < list.length; i++) { if (list[i].key === key) return list[i].name; }
        return '';
    }
    /** 顶部 VS 横幅的一侧（队标 + 队名 + 口号 + 报名人数） */
    function vsSideHtml(t, cnt) {
        return '<div class="tg-vs-side">' +
            (t.logo
                ? '<img class="tg-vs-logo" src="' + esc(t.logo) + '" alt="' + esc(t.name) + '队标" loading="lazy">'
                : '<div class="tg-vs-logo ph">' + esc(String(t.name || '?').slice(0, 1)) + '</div>') +
            '<div class="tg-vs-info">' +
            '<div class="tg-vs-name">' + esc(t.name) + '</div>' +
            (t.slogan ? '<div class="tg-vs-slogan">' + esc(t.slogan) + '</div>' : '') +
            '<div class="tg-vs-count">已报名 <b>' + cnt + '</b> 人</div>' +
            '</div></div>';
    }
    /** 报名时选择所属战队（赛事配置了 vsTeams 时显示，必选） */
    function vsTeamSelectHtml(cur) {
        var list = teamsCfg();
        if (list.length < 2) return '';
        var h = '<div class="tg-field"><label>所属战队 <b>*</b></label><div class="tg-vs-pick">';
        h += list.map(function (t) {
            var on = (String(cur) === t.key);
            return '<label class="tg-vs-opt' + (on ? ' on' : '') + '">' +
                '<input type="radio" name="ap-team" value="' + esc(t.key) + '"' + (on ? ' checked' : '') + '>' +
                (t.logo ? '<img src="' + esc(t.logo) + '" alt="" loading="lazy">' : '') +
                '<span class="tg-vs-opt-name">' + esc(t.name) + '</span>' +
                '</label>';
        }).join('');
        h += '</div><p class="tg-hint" style="margin-top:6px">报名请选择你要加入的战队 —— 开赛后按所选战队编入阵营（' +
            esc(list[0].name) + ' VS ' + esc(list[1].name) + '），双方阵营对战、败者淘汰。</p></div>';
        return h;
    }
    /** 战队卡片点选高亮（取值靠原生 radio，这里只做视觉选中态） */
    function bindVsPick(root) {
        qsa('.tg-vs-opt', root).forEach(function (lab) {
            lab.addEventListener('click', function () {
                qsa('.tg-vs-opt', root).forEach(function (x) { x.classList.remove('on'); });
                lab.classList.add('on');
            });
        });
    }
    function pickedTeam(root) {
        var el = root.querySelector('input[name="ap-team"]:checked');
        return el ? el.value : '';
    }

    /* 报名席位选择：正选 / 替补（本场未设替补席时不显示） */
    function slotSelectHtml(regFull, curSlot) {
        var subLimit = parseInt((state.event || {}).subLimit || 0, 10);
        var subUsed = parseInt((state.event || {}).subUsed || 0, 10);
        if (subLimit <= 0) return '';
        var def = curSlot === 'sub' ? 'sub' : (regFull ? 'sub' : 'main');
        return '<div class="tg-field"><label for="ap-slot">报名席位</label><select class="tg-input" id="ap-slot">' +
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
        /* 内部报名阶段提示（设置了报名密码时） */
        if (ev.regPassSet) {
            h += '<p class="tg-hint" style="color:var(--gold);margin-top:6px">🔒 当前为<b>内部报名阶段</b>：提交报名需要输入报名密码；' +
                '正式开放后主办方会取消密码，届时所有人可直接报名。' +
                (ev.regPassHint ? '<br>提示：<b>' + esc(ev.regPassHint) + '</b>' : '') + '</p>';
        }
        // 席位提示：替补席 / 已被顶替 / 重复报名作废
        if (reg && reg.slot === 'sub') {
            h += '<p class="tg-hint" style="color:var(--gold)">🪑 你在<b>替补席</b>：正选名额已满，正选有人缺席时由主办方安排你顶替上场，请留意赛事群通知。</p>';
        } else if (reg && reg.slot === 'out') {
            /* 重复报名被作废（一个人两个号都报了）：要说清楚「不是你不能打了，而是要用保留的账号登录」，
               否则本人会以为被取消资格，白白吓一跳（详见后台「一键剔除重复报名」）。 */
            var dup = reg.dupKeep || null;
            var isDup = (String(reg.outReason || '').indexOf('重复报名') >= 0) || !!dup;
            if (isDup && dup && dup.username) {
                h += '<p class="tg-hint" style="color:var(--gold)">⚠️ 本账号的<b>这次报名已作废</b>：同一个战网 ID（<b>' + esc(reg.battletag || '') + '</b>）已由另一个账号报名参赛。<br>' +
                    '<b>这不影响你本人参赛</b> —— 请改用账号 <b>' + esc(dup.username) + '</b>' +
                    (dup.nick ? '（' + esc(dup.nick) + '）' : '') + ' 登录，即可查看赛程与上报成绩；如有疑问请联系主办方。</p>';
            } else if (isDup) {
                h += '<p class="tg-hint" style="color:var(--gold)">⚠️ 本账号的<b>这次报名已作废</b>：同一个战网 ID 由另一个账号报名参赛。<br>' +
                    '这不影响你本人参赛 —— 请改用<b>保留的账号</b>登录查看赛程与上报成绩；如有疑问请联系主办方。</p>';
            } else {
                h += '<p class="tg-hint" style="color:var(--red)">你的正选席位已被替补顶替（记为弃赛）。如有疑问请联系主办方。</p>';
            }
            if (reg.outReason) {
                h += '<p class="tg-hint" style="color:var(--text-muted)">处理说明：' + esc(reg.outReason) + '</p>';
            }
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
                h += '<div class="tg-detail"><div class="col">' +
                    (reg.team ? '<div class="item"><span class="lbl">所属战队</span><b style="color:var(--gold)">' + esc(teamNameOf(reg.team) || reg.team) + '</b></div>' : '') +
                    '<div class="item"><span class="lbl">战网 ID</span><b>' + esc(reg.battletag) + '</b></div>' +
                    '<div class="item"><span class="lbl">服务器</span>' + esc(reg.server) + '</div>' +
                    (reg.contact ? '<div class="item"><span class="lbl">联系方式</span><b>' + esc(reg.contact) + '</b></div>' : '') +
                    mwCountHtml() +
                    '</div></div>';
            }
            h += mwHintHtml();                                    // 魔王杯查询面板（所有状态可见）
            if (cardOn()) h += cardFormHtml(reg, state.meCard);   // 我的选手卡（按赛事开关）
            fillMowangCount();
            return h;
        }
        if (!reg) {
            var subLimit = parseInt(ev.subLimit || 0, 10);
            var subUsed = parseInt(ev.subUsed || 0, 10);
            var canSub = subLimit > 0 && subUsed < subLimit;
            if (regFull && !canSub) {
                h += '<p class="tg-hint" style="color:var(--red)">⚠️ 正选 ' + regLimit + ' 人'
                    + (subLimit > 0 ? ('与替补席 ' + subLimit + ' 席') : '')                     + '均已满，已无法继续报名。如有名额变化请关注主办方通知。</p>';
                return h;
            }
            var savedBt = (state && state.login && state.login.bt) || '';
            var savedSv = (state && state.login && state.login.sv) || '国服';
            h += regFull
                ? '<p class="tg-hint">正选 ' + regLimit + ' 人已报满 —— 你可以报名<b style="color:var(--gold)">替补席</b>（剩 '
                  + (subLimit - subUsed) + ' 席）：正选有人缺席时，由主办方安排替补顶替上场。</p>'
                : '<p class="tg-hint">报名赛事需填写<b style="color:var(--gold)">战网 ID</b>（游戏内 ID，可与账号名不同）。'
                  + (savedBt ? '已自动填入你账号中保存的战网 ID，可直接提交或修改。' : '') + '</p>';
            var svOpts = ['国服', '亚服', '美服', '欧服'].map(function (s) {
                return '<option' + (s === savedSv ? ' selected' : '') + '>' + s + '</option>';
            }).join('');
            h += '<div class="tg-grid2"><div>' +
                vsTeamSelectHtml('') +
                slotSelectHtml(regFull, '') +
                '<div class="tg-field"><label for="ap-battletag">战网 ID <b>*</b></label><input class="tg-input" id="ap-battletag" maxlength="40" placeholder="例如：玩家昵称#12345" value="' + esc(savedBt) + '"></div>' +
                '<div class="tg-row">' +
                '<div class="grow"><div class="tg-field"><label for="ap-server">服务器</label><select class="tg-input" id="ap-server">' + svOpts + '</select></div></div>' +
                '<div class="grow"><div class="tg-field"><label for="ap-contact">联系方式（QQ/微信）</label><input class="tg-input" id="ap-contact" maxlength="200"></div></div>' +
                '</div>' +
                '<div class="tg-field"><label for="ap-note">备注（常用职业 / 卡组，选填）</label><textarea class="tg-input" id="ap-note" rows="2" maxlength="500"></textarea></div>' +
                /* 内部报名阶段：主办方设了报名密码时才出现（正式开放后取消就不需要填） */
                (ev.regPassSet
                    ? '<div class="tg-field"><label for="ap-regpass">报名密码 <b>*</b>（本场为内部报名阶段）</label>' +
                      '<input class="tg-input" id="ap-regpass" type="password" autocomplete="off" placeholder="' +
                      esc(ev.regPassHint || '请输入主办方发放的报名密码') + '"></div>'
                    : '') +
                '<button type="button" class="admin-btn primary" id="ap-submit">立即报名</button></div>' +
                '<div class="panel" style="margin:0;background:none;border:none;box-shadow:none;padding:0">' + mwHintHtml() +
                '<p class="tg-hint">📌 报名即表示你同意下方《赛事手册》中的规则。报名经主办方确认后生效；' +
                (regLimit > 0 ? '本场限报 <b style="color:var(--gold)">' + regLimit + '</b> 人，报满即止。' : '报名人数不限。') +
                '报名截止后将由系统随机抽签生成对阵。</p></div></div>';
            fillMowangCount();
            return h;
        }
        // 已报名
        h += '<div class="tg-detail"><div class="col"><h4>我的报名信息</h4>' +
            (reg.team ? '<div class="item"><span class="lbl">所属战队</span><b style="color:var(--gold)">' + esc(teamNameOf(reg.team) || reg.team) + '</b></div>' : '') +
            '<div class="item"><span class="lbl">战网 ID</span><b>' + esc(reg.battletag) + '</b></div>' +
            '<div class="item"><span class="lbl">服务器</span>' + esc(reg.server) + '</div>' +
            (reg.contact ? '<div class="item"><span class="lbl">联系方式</span><b>' + esc(reg.contact) + '</b></div>' : '') +
            mwCountHtml() +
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
        h += mwHintHtml();                          // 魔王杯查询面板（所有状态可见）
        if (cardOn()) h += cardFormHtml(reg);   // 我的选手卡（按赛事开关）
        fillMowangCount();
        return h;
    }

    /* ---------- 选手介绍卡（按赛事开关：event.cardEnabled）----------
       开启的赛事（如战队对抗赛）里，选手可在「我的报名」区自助提交：照片 + 炉石年龄 + 最好比赛成绩 + 比赛宣言；
       提交后待主办方审核（后台：报名管理 → 选手卡），通过后展示在赛事页「选手介绍」区。
       未开启的赛事前端不渲染入口、后端也会拒绝提交（默认关闭，普通赛事只填八强交牌表即可）。 */
    function cardOn() { return !!(state && state.event && state.event.cardEnabled); }

    /* ---------- 魔王杯往届参与（mowang-cup* 赛事显示）----------
       数据源 data/mowang_history.json（由 _build_mowang_history.py 生成）。
       识别原则：只按「名字」匹配（编号仅参考，同编号可以是不同人）。
       每位参赛者都可在报名区查询任意选手的往届参与次数（支持模糊匹配，列出多条）。 */
    function isMowangEvent() {
        return /^mowang-cup/.test(EVENT_SLUG || '');
    }
    function mwCountHtml() {
        if (!isMowangEvent()) return '';
        return '<div class="item"><span class="lbl">魔王杯参与</span><span data-mw-slot><span class="dim">…</span></span></div>';
    }
    function mwHintHtml() {
        if (!isMowangEvent()) return '';
        return '<div class="panel" style="margin:0 0 10px">' +
            '<div class="tg-row" style="align-items:flex-end">' +
            '<div class="grow" style="flex:0 1 300px"><div class="tg-field" style="margin:0"><label>🔎 魔王杯往届参与查询</label>' +
            '<input class="tg-input" id="mw-q" placeholder="名字，支持部分匹配（如：小栗宝 / 南曦）" maxlength="40"></div></div>' +
            '<div class="grow" style="flex:0 0 auto"><button type="button" class="admin-btn primary" id="mw-q-btn">查询</button></div>' +
            '</div>' +
            '<div id="mw-q-out" style="font-size:.85rem;line-height:1.8;margin-top:8px"><span class="dim">输入名字即可查询任意选手参加过几届魔王杯（只按名字匹配，编号不作身份依据）</span></div>' +
            '</div>';
    }
    function mwPaint(j) {
        var txt;
        if (j === null) txt = '<span class="dim">暂不可用</span>';
        else if (!j.record) txt = '<span class="dim">未查到往届参与记录</span>';
        else {
            var r = j.record;
            txt = '<b style="color:var(--gold)">' + r.count + '</b> 届' +
                (r.editionLabels && r.editionLabels.length ? '（' + r.editionLabels.join('、') + '）' : '');
        }
        var slots = document.querySelectorAll('[data-mw-slot]');
        for (var i = 0; i < slots.length; i++) slots[i].innerHTML = txt;
    }
    var mwCache = null;   // null=未加载 / false=无记录 / object=有记录
    var mwLastQ = '';     // 记住查询词：页面自动刷新重渲染后恢复
    function mwRenderResults(j) {
        var out = document.getElementById('mw-q-out');
        if (!out) return;
        if (!j.matches || !j.matches.length) {
            var m = /[＃#]\s*(\d{3,6})/.exec(j.q || '') || (/^\d{3,6}$/.test(j.q || '') ? [null, j.q] : null);
            var num = m ? m[1] : '';
            if (num && j.numInfo && j.numInfo.length) {
                out.innerHTML = '<div><span class="dim">⚠ 编号 #' + esc(num) + ' 对应多个名字（编号不作身份依据）：</span>' +
                    j.numInfo.map(function (n) { return '<b>' + esc(n) + '</b>'; }).join('、') +
                    '　<span class="dim">请按名字查询</span></div>';
            } else {
                out.innerHTML = '<span class="dim">未查到「' + esc(j.q || '') + '」的往届记录</span>';
            }
            return;
        }
        out.innerHTML = '<div style="margin-bottom:4px" class="dim">共 ' + j.matches.length + ' 条结果：</div>' +
            j.matches.map(function (rec) {
                var nm = (rec.names || []).slice(0, 3).join('、');
                var un = (rec.nicknames || []).slice(0, 3).join('、');
                return '<div>✅ ' + mwText(rec) +
                    (nm ? '　<span class="dim">名单名：' + esc(nm) + '</span>' : '') +
                    (un ? '　<span class="dim">站点：' + esc(un) + '</span>' : '') + '</div>';
            }).join('');
    }
    function mwText(rec) {
        var labs = mwEditionLabels();
        var es = (rec.editions || []);
        var s = es.map(function (n) { return labs[n] || ('第' + n + '届'); }).join('、');
        return '<b style="color:var(--gold)">' + (rec.count || es.length) + '</b> 届' + (s ? '（' + s + '）' : '');
    }
    function mwEditionLabels() {
        var map = {};
        ((mwCache && mwCache.editions) || []).forEach(function (e) { map[e.n] = e.label; });
        return map;
    }
    function mwRunQuery(q) {
        var out = document.getElementById('mw-q-out');
        if (!out || !q) return;
        out.innerHTML = '<span class="dim">查询中…</span>';
        api('mowang_query', { query: { q: q } }).then(function (j) {
            mwRenderResults(j);
        }).catch(function (e) {
            out.innerHTML = '<span style="color:var(--red)">' + esc(e.message || '查询失败') + '</span>';
        });
    }
    function mwBindQuery() {
        var inp = document.getElementById('mw-q'), btn = document.getElementById('mw-q-btn');
        if (!inp || !btn) return;
        if (mwLastQ) inp.value = mwLastQ;                      // 重渲染后恢复
        btn.addEventListener('click', function () {
            mwLastQ = inp.value.trim();
            if (mwLastQ) mwRunQuery(mwLastQ);
        });
        inp.addEventListener('keydown', function (e) {
            if (e.key === 'Enter') {
                e.preventDefault();
                mwLastQ = inp.value.trim();
                if (mwLastQ) mwRunQuery(mwLastQ);
            }
        });
        if (mwLastQ) mwRunQuery(mwLastQ);                      // 重渲染后自动重查
    }
    function fillMowangCount() {
        if (!isMowangEvent()) return;
        var paint = function () { mwPaint(mwCache); mwBindQuery(); };
        if (mwCache !== null) { paint(); return; }
        api('mowang_me').then(function (j) {
            mwCache = j;   // 保留 editions 标签供查询结果使用；record 为空 = 无记录
            paint();
        }).catch(function () { mwPaint(null); mwBindQuery(); });
    }

    function cardImgUrl(file, v) {
        if (!file) return '';
        /* v = 该卡的提交/审核时间：解锁状态或照片变化后 URL 跟着变，避免浏览器缓存旧图/旧的 403 */
        return API + '?action=card_media&e=' + encodeURIComponent(EVENT_SLUG || '') +
            '&file=' + encodeURIComponent(file) + (v ? ('&v=' + encodeURIComponent(v)) : '');
    }

    /* 个人中心「选手资料」全局照片（站点级 profile_media） */
    function profileMediaUrl(file) {
        if (!file) return '';
        return API + '?action=profile_media&file=' + encodeURIComponent(file);
    }

    function cardStatusPill(c) {
        var s = (c && c.status) || '';
        if (s === 'approved') return '<span class="pill ok">已通过 · 赛事页可见</span>';
        if (s === 'pending')  return '<span class="pill wait">待主办方审核</span>';
        if (s === 'rejected') return '<span class="pill no">已驳回</span>';
        return '<span class="pill dim">未提交</span>';
    }

    function cardFormHtml(reg, meCard) {
        if (!reg || reg.status === 'rejected' || reg.slot === 'out') return '';
        var c = reg.card || {};
        meCard = meCard || {};
        /* 预填：优先用本场已提交的卡内容，否则用个人中心「全局选手资料」 */
        var age   = c.age   || meCard.age   || '';
        var best  = c.best  || meCard.best  || '';
        var motto = c.motto || meCard.motto || '';
        /* 照片：优先展示个人中心的全局照片（提交时会采用），否则展示本场已有卡照片 */
        var photo = meCard.photo ? profileMediaUrl(meCard.photo)
                  : (c.photo ? cardImgUrl(c.photo, c.at) : '');
        /* 收起状态下的摘要（让选手一眼看到填了什么） */
        var sum = [];
        if (photo) sum.push('已设照片');
        if (age)   sum.push('炉石年龄 ' + age);
        if (best)  sum.push('最好成绩 ' + best);
        if (motto) sum.push('宣言「' + motto + '」');
        var sumHtml = sum.length
            ? '<small class="card-mini-sum">' + esc(sum.join('　·　')) + '</small>'
            : '<small class="card-mini-sum" style="color:var(--text-muted)">还没填 —— 点这里展开填写</small>';
        /* 待审 / 已驳回时默认展开，省得本人还要再点一次（驳回原因要能看到） */
        var open = (c.status === 'rejected') ? '' : ' hidden';
        return '<div class="card-mini" id="card-block">' +
            '<button type="button" class="card-mini-btn" id="card-toggle">' +
            '<span class="card-mini-ico">🎴</span>' +
            '<span class="card-mini-main">' +
            '<b>我的选手卡</b> ' + cardStatusPill(c) +
            '<small>用于部分赛事 8 强展示</small>' +
            sumHtml +
            '</span>' +
            '<span class="card-mini-caret" id="card-caret">' + (open ? '展开 ▾' : '收起 ▴') + '</span>' +
            '</button>' +
            '<div class="card-form" id="card-form-wrap"' + open + '>' +
            '<p class="tg-hint" style="line-height:1.8;margin:8px 0 10px">填好后提交，主办方审核通过后会展示在下方「<b>选手介绍</b>」里，' +
            '<b>用于部分赛事 8 强展示</b>，也可能被用于赛事宣传图。<b>修改后需要重新审核</b>。' +
            '照片、炉石年龄、最好成绩、宣言会<b>自动带入你在个人中心设置的「选手资料」</b>，可在此覆盖调整。' +
            (c.status === 'rejected' && c.reason ? '<br>上次驳回原因：<b style="color:var(--red)">' + esc(c.reason) + '</b>' : '') + '</p>' +
            '<div class="card-photo">' + (photo ? '<img src="' + photo + '" alt="选手照片">' : '<span class="tg-hint">尚未上传照片（请在个人中心「选手资料」设置）</span>') + '</div>' +
            '<p class="tg-hint" style="margin:6px 0 10px">📷 照片由「个人中心 → 选手资料」统一管理，提交时自动采用，<a href="profile.html" target="_blank" rel="noopener">前往个人中心设置 →</a></p>' +
            '<div class="card-fields">' +
            '<div class="tg-field"><label>炉石年龄</label><input class="tg-input" id="card-age" maxlength="12" placeholder="如：8年" value="' + esc(age) + '"></div>' +
            '<div class="tg-field"><label>最好比赛成绩</label><input class="tg-input" id="card-best" maxlength="60" placeholder="如：本年度四亚" value="' + esc(best) + '"></div>' +
            '<div class="tg-field"><label>比赛宣言</label><input class="tg-input" id="card-motto" maxlength="60" placeholder="如：四个亚军也该收菜了" value="' + esc(motto) + '"></div>' +
            '<div class="admin-actions" style="margin:4px 0 0">' +
            '<button type="button" class="admin-btn primary" id="card-submit">提交选手卡</button>' +
            '</div>' +
            '<p class="tg-msg" id="card-msg"></p>' +
            '</div>' +        /* card-fields */
            '</div>' +        /* card-form-wrap */
            '</div>';         /* card-mini */
    }

    function bindCardForm(box, reg, meCard) {
        if (!reg || !qs('#card-block', box)) return;
        meCard = meCard || {};
        var msg = qs('#card-msg', box);
        /* 小卡片：点标题栏展开 / 收起 */
        var tg = qs('#card-toggle', box), wrap = qs('#card-form-wrap', box);
        if (tg && wrap) tg.addEventListener('click', function () {
            wrap.hidden = !wrap.hidden;
            var caret = qs('#card-caret', box);
            if (caret) caret.textContent = wrap.hidden ? '展开 ▾' : '收起 ▴';
            if (!wrap.hidden) { var f1 = qs('#card-age', box); if (f1) f1.focus(); }
        });
        var sub = qs('#card-submit', box);
        if (!sub) return;
        sub.addEventListener('click', function () {
            var val = function (id) { var e = qs('#' + id, box); return e ? e.value.trim() : ''; };
            var body = { age: val('card-age'), best: val('card-best'), motto: val('card-motto') };
            /* 至少一项：文字任一非空，或已有照片（个人中心全局照片 / 本场已有卡照片）。
               照片统一在个人中心管理，这里不再单独传图——提交时后端会从全局选手资料同步过来。 */
            var hasPhoto = !!(meCard.photo) || !!(reg.card && reg.card.photo);
            if (!body.age && !body.best && !body.motto && !hasPhoto) {
                if (msg) msg.textContent = '请至少填写一项：照片 / 炉石年龄 / 最好比赛成绩 / 比赛宣言（照片请在个人中心「选手资料」设置）';
                return;
            }
            sub.disabled = true;
            if (msg) msg.textContent = '提交中…';
            api('card_save', { method: 'POST', body: body }).then(function (j) {
                toast(j.message);
                return loadState().then(renderAll);
            }).catch(function (e) {
                sub.disabled = false;
                if (msg) msg.textContent = e.message;
            });
        });
    }

    /* ============ 八强交牌表（职业 + 卡组代码 + 卡组截图 + 个人照片） ============ */
    var deckCache = null;      // 独立缓存：state 每 20 秒整体替换，牌表数据不能被冲掉
    var deckTs = 0;
    /** 本场交牌表的「提交阶段」名（八强 / 四强 …）：后端 deck_view 下发 stageName，默认八强 */
    function deckStageName() { return (deckCache && deckCache.stageName) || '八强'; }
    var deckDraft = { shots: {}, avatar: null };   // 待提交的 base64 图片，shots 按第几套索引

    /* v = 该记录的提交时间 / 版本：解锁状态变化后 URL 随之变化，避免浏览器缓存旧的 403/旧图 */
    function deckShotUrl(uid, i, v) {
        var u = API + '?action=deck_shot&uid=' + uid + '&i=' + i;
        if (EVENT_SLUG) u += '&e=' + encodeURIComponent(EVENT_SLUG);
        if (v) u += '&v=' + encodeURIComponent(v);
        return u;
    }
    function deckAvatarUrl(uid, v) {
        var u = API + '?action=deck_avatar&uid=' + uid;
        if (EVENT_SLUG) u += '&e=' + encodeURIComponent(EVENT_SLUG);
        if (v) u += '&v=' + encodeURIComponent(v);
        return u;
    }

    function loadDeck() {
        return api('deck_view').then(function (j) { deckCache = j.deck || null; return deckCache; })
                              .catch(function () { deckCache = null; return null; });
    }
    /** 带节流的刷新：页面每 20 秒静默重渲染，这里最多 15 秒真请求一次 */
    function refreshDeck() {
        var now = Date.now();
        if (deckCache && (now - deckTs) < 15000) return Promise.resolve(deckCache);
        deckTs = now;
        return loadDeck();
    }

    /** 画到画布并压到 dataURL ≤ maxBytes：先降质量，再逐档缩小尺寸（给出最小的一张） */
    function compressDataUrl(img, w, hh, maxBytes) {
        var quals = [0.85, 0.72, 0.6, 0.5], scales = [1, 0.85, 0.7, 0.55], best = '';
        for (var s = 0; s < scales.length; s++) {
            var ww = Math.max(240, Math.round(w * scales[s])), h2 = Math.max(240, Math.round(hh * scales[s]));
            var cv = document.createElement('canvas');
            cv.width = ww; cv.height = h2;
            var ctx = cv.getContext('2d');
            ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, ww, h2);      // 透明底转白，避免截图发黑
            ctx.drawImage(img, 0, 0, ww, h2);
            for (var k = 0; k < quals.length; k++) {
                var d = cv.toDataURL('image/jpeg', quals[k]);
                if (best === '' || d.length < best.length) best = d;
                if (!maxBytes || d.length <= maxBytes) return d;
            }
        }
        return best;
    }

    /** 选图 → 压到最长边 ≤ max 的 base64（省流，且不超过接口 2.5MB 上限）
     *  maxBytes：单张 dataURL 的字节上限。交牌表走「逐张上传」，每张压到 280KB 以内，
     *  单请求就远低于服务器/WAF 的请求体上限（本站实测约 640KB 就会把请求拦掉）。 */
    function pickImage(file, max, cb, onErr, maxBytes) {
        if (!file) return;
        if (!/^image\//.test(file.type)) { if (onErr) onErr('请选择图片文件（jpg / png / webp）'); return; }
        var fr = new FileReader();
        fr.onload = function () {
            var img = new Image();
            img.onload = function () {
                var w = img.width, hh = img.height;
                if (w > max || hh > max) { var r = Math.min(max / w, max / hh); w = Math.round(w * r); hh = Math.round(hh * r); }
                var data = fr.result;
                try { data = compressDataUrl(img, w, hh, maxBytes) || data; }
                catch (e) { /* 压缩失败就用原图 */ }
                if (cb) cb(data);
            };
            img.onerror = function () { if (onErr) onErr('这张图片无法读取，请换一张'); };
            img.src = fr.result;
        };
        fr.readAsDataURL(file);
    }

    /** 把已有的 dataURL 再压到 ≤ maxBytes（旧后端兜底提交时用） */
    function shrinkData(data, maxBytes) {
        return new Promise(function (resolve) {
            if (!data || data.length <= maxBytes) { resolve(data); return; }
            var img = new Image();
            img.onload = function () {
                var d = data;
                try { d = compressDataUrl(img, img.width, img.height, maxBytes) || data; } catch (e) { d = data; }
                resolve(d);
            };
            img.onerror = function () { resolve(data); };
            img.src = data;
        });
    }

    function deckStatusTip(st) {
        if (st === 'approved') return '<span class="badge on">已通过 ✓</span>';
        if (st === 'rejected') return '<span class="badge off">被驳回</span>';
        if (st === 'pending') return '<span class="badge warn">待审核</span>';
        return '<span class="badge off">未提交</span>';
    }

    /* ---------- 八强交牌表 / 八强选手卡 的【统一解锁状态】----------
       后端 deck_gate() 一份判断：八强全部应提交选手都提交后解锁（或主办方强制解锁）；
       八强交牌表与八强选手卡共用它，前端只做展示，不做权限判断（权限在后端）。 */
    function gateOf(dk) { return (dk && dk.gate) || {}; }

    /** 未解锁提示：本阶段牌表将在全部选手提交后公开，已提交 X / Y */
    function gateLockHtml(g, kind) {
        g = g || {};
        if (!g.enabled) return '';
        var isDeck = (kind === 'deck');
        var what   = isDeck ? (deckStageName() + '牌表') : '选手卡';
        if (g.unlocked) {
            return '<p class="tg-hint" style="color:var(--green)">✓ ' + what + '已公开' +
                (g.forceOpen ? '（主办方已强制解锁）'
                             : ('（已全部提交 ' + (g.submittedCount || 0) + ' / ' + (g.requiredCount || 0) + '）')) +
                '</p>';
        }
        var mine = g.myRole
            ? (isDeck ? (g.mySubmitted ? '你已经提交，等待其他选手' : '你还没有提交牌表')
                      : (g.mySubmitted ? '你的选手卡已提交' : '你还没有提交选手卡'))
            : '';
        return '<div class="panel" style="margin-bottom:14px;border-left:3px solid var(--gold)">' +
            '<b>🔒 ' + what + '将在全部选手提交后公开</b>' +
            '<p class="tg-hint" style="margin:6px 0 0;line-height:1.8">已提交 <b>' +
            (g.submittedCount || 0) + ' / ' + (g.requiredCount || 0) + '</b>' + (mine ? ('　·　' + mine) : '') +
            '<br>全部提交前，只有<b>本人</b>和<b>主办方</b>能看到各自的牌表；主办方也可以强制解锁，' +
            '或把弃权 / 退赛 / 轮空的选手标记为「无需提交」。</p></div>';
    }

    /* 交牌表填写表单（在「提交牌表」弹窗里渲染）：每套 = 职业 + 卡组截图（开启必填时另需卡组代码） */
    function deckFormHtml(cfg, my) {
        var n = (cfg.count || 4);
        var cls = cfg.classes || [];
        var saved = (my && my.decks) ? my.decks : [];
        var needCode = !!cfg.requireCode;
        var h = '<div class="status-line" style="margin-bottom:6px">' + deckStatusTip(my.status) + '</div>' +
            '<p class="tg-hint" style="line-height:1.8">请提交 <b>' + n + '</b> 套卡组：每套选择<b>职业</b>' +
            (needCode ? '、粘贴<b>卡组代码</b>' : '') + '并上传<b>卡组截图</b>' +
            '（职业不可重复；截图为游戏内套牌界面截图）。<br>' +
            '提交后由主办方审核；双方都提交后即可互相查看，并禁用对方 1 个职业。' +
            '下面的<b>最佳成绩 / 比赛宣言</b>会连同<b>风采照片</b>、卡组截图一起展示在「' + deckStageName() + '交牌表」公示卡上' +
            '（审核通过后所有人可见）。' +
            '<b>提交后如需修改，重新提交即可。</b></p>';
        if (my.status === 'rejected' && my.reason) {
            h += '<p class="tg-hint" style="color:var(--red)">驳回原因：<b>' + esc(my.reason) + '</b></p>';
        }
        /* 版本与修改记录：解锁后重新提交不会重新锁定，但会留痕 */
        if (my.version) {
            h += '<p class="tg-hint">当前第 <b>' + my.version + '</b> 版' + (my.at ? ('（' + esc(my.at) + '）') : '') + '。</p>';
        }
        if (my.history && my.history.length) {
            h += '<details style="margin:2px 0 6px"><summary class="tg-hint" style="cursor:pointer">修改记录（' +
                my.history.length + ' 条）</summary><div class="tg-hint" style="line-height:1.9;margin-top:4px">' +
                my.history.slice().reverse().map(function (x) {
                    return 'v' + esc(String(x.version || '')) + '　' + esc(x.at || '') + '　' + esc((x.classes || []).join(' / ') || '—');
                }).join('<br>') + '</div></details>';
        }
        h += '<div class="dk-form">';
        for (var i = 0; i < n; i++) {
            var s = saved[i] || {};
            var opts = cls.map(function (c) {
                return '<option value="' + esc(c) + '"' + (c === s.cls ? ' selected' : '') + '>' + esc(c) + '</option>';
            }).join('');
            var su = s.shot ? deckShotUrl(my.uid, i, my.at) : '';
            h += '<div class="dk-form-row" data-di="' + i + '">' +
                '<div class="dk-form-no">第 ' + (i + 1) + ' 套</div>' +
                '<div class="tg-field" style="margin:0"><label>职业</label>' +
                '<select class="tg-input deck-cls"><option value="">请选择</option>' + opts + '</select></div>' +
                '<div class="tg-field" style="margin:0"><label>卡组截图' + (cfg.requireShot ? ' *' : '') + '</label>' +
                '<div class="dk-shot-row">' +
                '<div class="deck-shot dk-thumb">' +
                (su ? '<img src="' + su + '" alt="第 ' + (i + 1) + ' 套卡组截图">' : '<span class="dk-noimg">未上传</span>') +
                '</div>' +
                '<button type="button" class="admin-btn ghost deck-pick" data-di="' + i + '">' + (su ? '更换截图' : '上传截图') + '</button>' +
                '</div></div>' +
                (needCode
                    ? '<div class="tg-field dk-code-field" style="margin:0"><label>卡组代码 *</label>' +
                      '<textarea class="tg-input deck-code" rows="2" maxlength="800" ' +
                      'placeholder="游戏内「我的收藏 → 复制套牌」粘贴到这里">' + esc(s.code || '') + '</textarea></div>'
                    : '') +
                '</div>';
        }
        h += '<div class="dk-form-row dk-avatar-row">' +
            '<div class="dk-form-no">风采照片' + (cfg.requireAvatar ? ' *' : '') + '</div>' +
            '<div class="tg-field" style="margin:0"><label>个人照片（' + deckStageName() + '风采展示用）</label>' +
            '<div class="dk-shot-row">' +
            '<div class="deck-avatar dk-thumb sq">' +
            (my.hasAvatar ? '<img src="' + deckAvatarUrl(my.uid, my.avatarAt || my.at) + '" alt="个人风采照片">' : '<span class="dk-noimg">未上传</span>') +
            '</div>' +
            '<button type="button" class="admin-btn ghost" id="deck-avatar-pick">' + (my.hasAvatar ? '更换照片' : '上传照片') + '</button>' +
            '</div></div></div>';
        /* 展示信息：最佳成绩 + 比赛宣言（选填，随牌表一起审核，公示在「八强交牌表」卡片上） */
        var tst = (my && my.textStatus) || 'none';
        var tstPill = tst === 'approved' ? '<span class="pill ok">已通过</span>'
            : tst === 'pending' ? '<span class="pill wait">待主办方审核</span>'
                : tst === 'rejected' ? '<span class="pill no">已驳回</span>'
                    : '<span class="pill dim">未填写</span>';
        h += '<div class="dk-form-row dk-text-row">' +
            '<div class="dk-form-no">展示信息</div>' +
            '<div class="dk-text-fields">' +
            '<p class="tg-hint" style="grid-column:1/-1;margin:0;line-height:1.8">' +
            '这两项会展示在「' + deckStageName() + '交牌表」公示卡上（所有人可见）；<b>审核通过后</b>生效。当前：' + tstPill + '</p>' +
            '<div class="tg-field" style="margin:0"><label>最佳成绩（选填，60 字内）</label>' +
            '<input class="tg-input" id="deck-best" maxlength="60" value="' + esc((my && my.best) || '') + '" ' +
            'placeholder="如：2025 城市赛冠军 / 天梯传说 12 名"></div>' +
            '<div class="tg-field" style="margin:0"><label>比赛宣言（选填，60 字内）</label>' +
            '<input class="tg-input" id="deck-motto" maxlength="60" value="' + esc((my && my.motto) || '') + '" ' +
            'placeholder="如：速攻不讲道理，今天也一样"></div>' +
            '</div></div>';
        h += '</div>';
        h += '<div class="tg-field" style="margin-top:10px"><label>给主办方的备注（选填，300 字内，不对外展示）</label>' +
            '<input class="tg-input" id="deck-note" maxlength="300" value="' + esc((my && my.note) || '') + '"></div>' +
            '<div class="admin-actions" style="margin-top:12px"><button type="button" class="admin-btn primary" id="deck-submit">提交牌表</button></div>' +
            '<p class="tg-msg" id="deck-msg"></p>' +
            '<input type="file" id="deck-file" accept="image/png,image/jpeg,image/webp" hidden>';
        return h;
    }

    /** 已公示牌表：只有已解锁（八强全部提交 / 强制解锁）时后端才会下发他人内容。
     *  布局：每位选手一张卡，卡内「职业 + 截图 + 卡组代码」等宽栅格对齐。 */
    function deckListHtml(dk) {
        var adm = !!dk.admin;
        var list = (dk.list || []).filter(function (r) {
            if (r.status !== 'approved') return false;
            if (!r.decks || !r.decks.length) return adm;      // 未解锁时后端不下发内容：非管理员不显示占位
            return true;
        });
        if (!list.length) return '';
        var h = '<div class="dk-cards">';
        list.forEach(function (r) {
            var badges = (r.mine ? ' <span class="badge dim">我</span>' : '') +
                (r.role === 'defender' ? ' <span class="badge warn">空降擂主</span>' : '');
            var shown  = !!(r.decks && r.decks.length);
            h += '<div class="dk-card">';
            if (!shown) {
                h += '<div class="dk-card-head">' + esc(r.nick) + badges + '</div>' +
                    '<p class="tg-hint">（牌表未公示）</p>';
            } else {
                /* 卡头：风采照片 + 昵称 + 最佳成绩 + 比赛宣言
                   （后端只在「已解锁 + 该份审核通过」时才下发这些内容） */
                var av = deckAvatarUrl(r.uid, r.avatarAt || r.at);
                h += '<div class="dk-card-top">' +
                    '<div class="dk-photo"' + (av ? ' data-src="' + av + '" title="点击放大查看"' : '') + '>' + (av
                        ? '<img src="' + av + '" alt="' + esc(r.nick) + ' 风采照片" loading="lazy">'
                        : '<span class="dk-noimg">暂无照片</span>') + '</div>' +
                    '<div class="dk-meta">' +
                    '<div class="dk-meta-name">' + esc(r.nick) + badges + '</div>' +
                    (r.best ? '<div class="dk-line"><span class="dk-k">最佳成绩：</span><b>' + esc(r.best) + '</b></div>' : '') +
                    (r.motto ? '<div class="dk-motto">🏆 ' + esc(r.motto) + '</div>' : '') +
                    '</div></div>';
                h += '<div class="dk-grid">' + r.decks.map(function (d, i) {
                    var su = d.shot ? deckShotUrl(r.uid, i, r.at) : '';
                    var code = (d.code || '').trim();
                    return '<div class="dk-cell">' +
                        '<div class="dk-cls">' + esc(d.cls || '—') + '</div>' +
                        (su
                            ? '<div class="dk-shot" data-src="' + su + '" title="点击放大查看卡组截图">' +
                                '<img src="' + su + '" alt="' + esc(d.cls || '') + ' 卡组截图" loading="lazy"></div>' +
                              '<a class="dk-full" href="' + su + '" target="_blank" rel="noopener">查看原图 ↗</a>'
                            : '<div class="dk-noimg">无截图</div>') +
                        (code
                            ? '<div class="dk-code-box"><code class="dk-code">' + esc(code) + '</code>' +
                              '<button type="button" class="admin-btn ghost dk-code-copy" data-code="' + esc(code) + '">复制代码</button></div>'
                            : '') +
                        '</div>';
                }).join('') + '</div>';
            }
            h += '</div>';
        });
        return h + '</div>';
    }

    /* 赛事详情页只留「入口 + 解锁提示」；整页大图展示在 decks.html（body.pg-decks） */
    function renderDecks() {
        refreshDeckEntry();                          // 对阵区的「提交牌表」入口按钮
        var area = $('decks-area'), box = $('decks-box');
        if (!area || !box) return;
        var dk = deckCache;
        if (!dk || !dk.cfg || !dk.cfg.enabled) { area.hidden = true; box.innerHTML = ''; return; }
        var cfg = dk.cfg, my = dk.my, h = '';
        var g   = gateOf(dk), adm = !!dk.admin;
        var onDeckPage = !!(document.body && document.body.classList &&
            document.body.classList.contains('pg-decks'));
        var stage = deckStageName();
        var titleEl = document.getElementById('decks-title');
        if (titleEl) titleEl.textContent = stage + '交牌表';
        area.hidden = false;
        h += gateLockHtml(g, 'deck');
        if (adm) h += deckGateAdminHtml(dk);         // 主办方：进度 + 强制解锁 + 标记无需提交
        var listHtml = deckListHtml(dk);
        if (onDeckPage) {
            /* 牌表公示页（decks.html）：整页大图展示，截图按原始比例完整呈现 */
            if (listHtml) {
                /* 未解锁时这里只会有「本人的牌表」，标题直接说清楚，避免误以为别人也公示了 */
                h += '<h3 class="dk-sec-h">' + ((g.unlocked || adm) ? '已公示牌表' : ('我的牌表（' + stage + '全部提交后公示）')) + '</h3>' + listHtml;
            } else if (g.enabled && !g.unlocked) {
                h += '<p class="tg-hint">牌表将在' + stage + '全部提交后公示；现在只有本人和主办方能看到自己的牌表。</p>';
            } else {
                h += '<p class="tg-hint">' + (my ? '你的牌表经主办方审核通过后，会公示在这里。' : '还没有已公示的牌表。') + '</p>';
            }
        } else {
            /* 赛事详情页：不再内嵌牌表列表，只留一个醒目入口跳转到独立页，截图在那边更大更清楚 */
            var dkHref = 'decks.html' + (EVENT_SLUG ? '?e=' + encodeURIComponent(EVENT_SLUG) : '');
            h += '<div class="dk-jump">' +
                '<div class="dk-jump-t">📄 ' + stage + '公示牌表</div>' +
                '<span class="tg-hint">' + (listHtml
                    ? '已单独成页展示：截图整幅大图看得更清楚，支持点击放大与查看原图'
                    : (stage + '全部提交并公示后，从这里进入查看')) + '</span>' +
                '<a class="admin-btn primary" href="' + dkHref + '">进入公示牌表页 →</a>' +
                '</div>';
        }
        if (my) {
            h += '<div class="admin-actions" style="margin-top:12px">' +
                '<button type="button" class="admin-btn primary" id="dk-open-2">📋 ' +
                ((my.status && my.status !== 'none') ? '查看 / 修改我的交牌表' : '提交牌表') + '</button></div>';
        }
        box.innerHTML = h;
        /* 风采照片 / 卡组截图：点击放大查看（zoomImg 灯箱） */
        qsa('.dk-shot', box).forEach(function (el) { el.addEventListener('click', zoomImg); });
        qsa('.dk-photo[data-src]', box).forEach(function (el) { el.addEventListener('click', zoomImg); });
        /* 卡组代码：一键复制（微信里方便直接粘贴到游戏） */
        qsa('.dk-code-copy', box).forEach(function (b) {
            b.addEventListener('click', function () {
                var txt = b.getAttribute('data-code') || '';
                var old = b.textContent;
                copyText(txt, function (ok) {
                    b.textContent = ok ? '✅ 已复制' : '长按复制';
                    b.classList.toggle('done', !!ok);
                    setTimeout(function () { b.textContent = old; b.classList.remove('done'); }, 1600);
                });
            });
        });
        var b2 = $('dk-open-2');
        if (b2) b2.addEventListener('click', openDeckModal);
        if (adm) bindDeckGate(box, dk);
    }

    /* ---------- 对阵区的「提交牌表」入口 ---------- */
    function deckEntryHtml() {
        var dk = deckCache;
        if (!$('deck-modal')) return '';                              // 本页没有交牌表弹窗（如对战大屏页）
        if (!dk || !dk.cfg || !dk.cfg.enabled || !dk.my) return '';   // 不是八强选手 / 擂主 → 无入口
        var st = dk.my.status || 'none';
        var pill = st === 'approved' ? '<span class="pill ok">已通过</span>'
            : st === 'pending' ? '<span class="pill wait">待审核</span>'
                : st === 'rejected' ? '<span class="pill no">被驳回</span>'
                    : '<span class="pill dim">未提交</span>';
        var g   = gateOf(dk);
        var cnt = (dk.cfg.count || 4);
        var txt = (st === 'none')
            ? ('📋 提交牌表（' + cnt + ' 套：职业' + (dk.cfg.requireCode ? ' + 代码' : '') + ' + 截图）')
            : '📋 我的交牌表';
        return '<div class="dk-entry">' +
            '<span class="dk-entry-t">' + deckStageName() + '交牌表</span>' + pill +
            '<button type="button" class="admin-btn primary" id="dk-open">' + txt + '</button>' +
            '<span class="tg-hint">' + (g.unlocked
                ? (deckStageName() + '已全部提交，牌表已公开')
                : ('已提交 ' + (g.submittedCount || 0) + ' / ' + (g.requiredCount || 0) + '，全部提交后公开')) + '</span>' +
            '</div>';
    }

    function refreshDeckEntry() {
        var box = $('deck-entry');
        if (!box) return;
        var html = deckEntryHtml();
        box.innerHTML = html;
        box.hidden = !html;
        var b = qs('#dk-open', box);
        if (b) b.addEventListener('click', openDeckModal);
    }

    /* ---------- 「提交牌表」弹窗 ---------- */
    function openDeckModal() {
        var modal = $('deck-modal');
        if (!modal) return;
        if (!deckCache || !deckCache.cfg) { toast('交牌表数据还在加载，请稍后重试', true); return; }
        renderDeckModal();
        modal.hidden = false;
    }

    function renderDeckModal() {
        var box = $('deck-modal-box');
        if (!box) return;
        var dk = deckCache, cfg = dk.cfg, my = dk.my, g = gateOf(dk);
        if (!cfg.enabled) { box.innerHTML = '<p class="tg-hint">本场未启用交牌表。</p>'; return; }
        var h = '';
        if (!dk.open) {
            h += '<p class="tg-hint">本场交牌表尚未开放' +
                (cfg.openMode === 'auto' ? ('（' + deckStageName() + '产生后系统自动开放）') : '（等待主办方手动开启）') + '。</p>';
        }
        h += gateLockHtml(g, 'deck');
        h += my ? deckFormHtml(cfg, my)
                : '<p class="tg-hint">你不是本场' + deckStageName() + '选手 / 空降擂主，无需提交牌表。</p>';
        box.innerHTML = h;
        if (my && dk.open) bindDeckForm(box, cfg, my);
    }

    function bindDeckModal() {
        var modal = $('deck-modal');
        if (!modal) return;
        qsa('[data-close="deck-modal"]', modal).forEach(function (el) {
            el.addEventListener('click', function () { modal.hidden = true; });
        });
    }

    /* ---------- 主办方：解锁进度 + 强制解锁 + 标记无需提交 ---------- */
    function deckGateAdminHtml(dk) {
        var g = gateOf(dk);
        if (!g.enabled) return '';
        var h = '<div class="panel" style="margin-bottom:14px">' +
            '<div class="pf-sec-title">🛠 交牌表解锁进度（主办方）</div>' +
            '<p class="tg-hint" style="margin:0 0 8px;line-height:1.8">已提交 <b>' + (g.submittedCount || 0) + ' / ' + (g.requiredCount || 0) + '</b>' +
            '　·　待审核 <b>' + (g.pendingCount || 0) + '</b>　·　已通过 <b>' + (g.approvedCount || 0) + '</b>' +
            ((g.excluded && g.excluded.length) ? ('　·　已排除 <b>' + g.excluded.length + '</b> 人（弃权 / 退赛 / 轮空）') : '') +
            '<br>当前状态：' + (g.unlocked ? '<b style="color:var(--green)">已公开</b>' : '<b style="color:var(--gold)">未公开（还在等选手提交）</b>') +
            (g.forceOpen ? '　·　<b style="color:var(--gold)">已开启强制解锁</b>' : '') + '</p>' +
            '<div class="admin-actions">' +
            '<button type="button" class="admin-btn' + (g.forceOpen ? '' : ' primary') + '" id="dk-gate-force">' +
            (g.forceOpen ? '取消强制解锁（恢复按提交进度）' : '强制解锁（立即公示）') + '</button></div>';
        var roster = dk.roster || [];
        if (roster.length) {
            h += '<div style="margin-top:10px">';
            roster.forEach(function (r) {
                var st = r.status === 'approved' ? '<span class="badge on">已通过</span>'
                    : (r.status === 'pending' ? '<span class="badge warn">待审核</span>'
                        : (r.status === 'rejected' ? '<span class="badge off">被驳回</span>' : '<span class="badge off">未提交</span>'));
                /* 三态：① 自动判定 ② 手动「无需提交」 ③ 强制「必须提交」（没报名也计入必交人数） */
                var gbtn = r.forced
                    ? '<span class="badge warn">已强制需提交</span><button type="button" class="admin-btn ghost dk-gate-set" data-uid="' + r.uid + '" data-mode="auto">取消手工标记</button>'
                    : (r.excluded && r.excludedByManual
                        ? '<button type="button" class="admin-btn ghost dk-gate-set" data-uid="' + r.uid + '" data-mode="auto">恢复为需提交</button>'
                        : (r.excluded
                            ? '<button type="button" class="admin-btn ghost dk-gate-set" data-uid="' + r.uid + '" data-mode="force" title="当前按报名数据判定为「' + esc(r.excludedReason || '') + '」">强制需提交</button>'
                            : '<button type="button" class="admin-btn ghost dk-gate-set" data-uid="' + r.uid + '" data-mode="waive">标记无需提交</button>'));
                h += '<div class="tg-row" style="align-items:center;gap:8px;flex-wrap:wrap;margin-top:6px">' +
                    '<span style="min-width:110px">' + esc(r.nick) + (r.role === 'defender' ? ' 🏆' : '') + '</span>' + st +
                    (r.excluded ? '<span class="badge dim">无需提交：' + esc(r.excludedReason || '') + '</span>' : '') +
                    gbtn + '</div>';
            });
            h += '</div>';
        }
        h += '</div>';
        return h;
    }

    function bindDeckGate(box, dk) {
        var f = qs('#dk-gate-force', box);
        if (f) f.addEventListener('click', function () {
            adminDeckGate({ forceOpen: !gateOf(dk).forceOpen }, f);
        });
        qsa('.dk-gate-set', box).forEach(function (b) {
            b.addEventListener('click', function () {
                var uid  = parseInt(b.getAttribute('data-uid'), 10);
                var mode = b.getAttribute('data-mode') || 'auto';
                var tips = {
                    waive: '把该选手标记为「无需提交」后，他不计入必交人数（用于弃权 / 退赛 / 轮空）。确定吗？',
                    force: '把他列为「必须提交」？\n\n· 他会计入必交人数，所有人都交齐后才会自动公开\n· 没报名本场也能提交牌表（空降擂主就是这种）\n· 若他始终不交，可用「强制解锁」立即公示',
                    auto:  '取消对该选手的手工标记，回到「按报名数据自动判定」。确定吗？'
                };
                if (!window.confirm(tips[mode] || tips.auto)) return;
                adminDeckGate({ uid: uid, mode: mode }, b);
            });
        });
    }

    function adminDeckGate(body, btn) {
        if (btn) btn.disabled = true;
        api('admin_deck_gate', { method: 'POST', body: body }).then(function (j) {
            toast(j.message || '已更新');
            deckTs = 0;                     // 跳过节流，立刻向后端拿新的解锁状态
            return refreshDeck().then(renderDecks);
        }).catch(function (e) {
            if (btn) btn.disabled = false;
            toast(e.message, true);
        });
    }

    /* ---------- 交牌表提交：图片【逐张上传】----------
       为什么：宝塔 WAF 对「单个请求体」有上限（本站线上实测约 640KB 就会被拦成一页 HTML，
       前端表现为「服务器返回异常（HTTP 403）」）。而 4 套截图 + 1 张照片的 base64 塞在一个
       请求里通常有 1~3MB，必然被拦。所以：
         ① 每张图压到 IMG_BUDGET 以内；
         ② 一张一个请求上传（deck_img），拿回文件名；
         ③ 最后只提交「职业 + 文件名 + 备注」的轻量 JSON。
       若后端还是旧版本（没有 deck_img），自动退回「一次性 base64 提交」并再压一档，
       保证不因后端没同步部署而让选手交不上牌表。 */
    var IMG_BUDGET = 280 * 1024;      // 单张图 dataURL 上限（单请求 ≈285KB，远低于 640KB 拦截线）
    var SUM_BUDGET = 470 * 1024;      // 旧后端兜底：一次请求里所有图的总预算

    function uploadDeckImg(kind, idx, data) {
        return api('deck_img', { method: 'POST', body: { kind: kind, idx: idx, data: data } })
            .then(function (j) {
                if (!j || !j.file) throw new Error('图片上传失败，请重试');
                return j.file;
            });
    }

    /* 串行上传：一次只发一张，避免并发把服务器缓冲打满 */
    function uploadDeckImgs(jobs, msg) {
        var i = 0;
        function step() {
            if (i >= jobs.length) return Promise.resolve();
            var j = jobs[i];
            i++;
            if (msg) msg.textContent = '正在上传图片 ' + i + '/' + jobs.length + '…';
            return uploadDeckImg(j.kind, j.idx, j.data).then(function (f) {
                if (j.kind === 'avatar') j.avatarFile = f; else j.one.shotFile = f;
                return step();
            });
        }
        return step();
    }

    /* 旧后端兜底：把 base64 直接放进一次请求（受体积限制，按总预算重新压一档） */
    function submitDeckOneShot(body, jobs, msg) {
        var each = Math.floor(SUM_BUDGET / Math.max(1, jobs.length)), i = 0;
        function step() {
            if (i >= jobs.length) return Promise.resolve();
            var j = jobs[i];
            i++;
            return shrinkData(j.data, each).then(function (d) {
                if (j.kind === 'avatar') body.avatarData = d; else j.one.shotData = d;
                if (msg) msg.textContent = '正在压缩图片 ' + i + '/' + jobs.length + '…';
                return step();
            });
        }
        return step().then(function () {
            if (msg) msg.textContent = '提交中…';
            return api('deck_submit', { method: 'POST', body: body });
        });
    }

    function bindDeckForm(box, cfg, my) {
        var msg = qs('#deck-msg', box), fileInp = qs('#deck-file', box);
        function openPick(cb) {
            if (!fileInp) return;
            fileInp.value = '';
            fileInp.onchange = function () {
                var f = fileInp.files && fileInp.files[0];
                if (!f) return;
                if (msg) msg.textContent = '正在处理图片…';
                pickImage(f, 1200, cb, function (e) { if (msg) msg.textContent = e; }, IMG_BUDGET);
            };
            fileInp.click();
        }
        qsa('.deck-pick', box).forEach(function (b) {
            b.addEventListener('click', function () {
                var di = parseInt(b.getAttribute('data-di'), 10);
                openPick(function (data) {
                    deckDraft.shots[di] = data;
                    var pv = qs('.dk-form-row[data-di="' + di + '"] .deck-shot', box);
                    if (pv) pv.innerHTML = '<img src="' + data + '" alt="第 ' + (di + 1) + ' 套卡组截图">';
                    if (msg) msg.textContent = '第 ' + (di + 1) + ' 套截图已就绪，点「提交牌表」生效';
                });
            });
        });
        var av = qs('#deck-avatar-pick', box);
        if (av) av.addEventListener('click', function () {
            openPick(function (data) {
                deckDraft.avatar = data;
                var pv = qs('.deck-avatar', box);
                if (pv) pv.innerHTML = '<img src="' + data + '" style="max-width:100%;max-height:100%">';
                if (msg) msg.textContent = '照片已就绪，点「提交牌表」生效';
            });
        });
        var sub = qs('#deck-submit', box);
        if (!sub) return;
        sub.addEventListener('click', function () {
            var decks = [], bad = '', jobs = [];
            qsa('.dk-form-row[data-di]', box).forEach(function (r) {
                var i = parseInt(r.getAttribute('data-di'), 10);
                var c = qs('.deck-cls', r);
                var codeEl = qs('.deck-code', r);
                var one = { cls: c ? c.value : '' };
                if (codeEl) one.code = codeEl.value.trim();
                decks.push(one);
                if (deckDraft.shots[i]) jobs.push({ kind: 'deck', idx: i, one: one, data: deckDraft.shots[i] });
                var old = (my.decks && my.decks[i]) || {};
                var hasOld = !!old.shot;
                /* 与后端一致：留空则沿用「同职业」的旧代码（换职业不继承） */
                var keepCode = (old.cls === one.cls) ? (old.code || '') : '';
                if (!one.cls) bad = bad || ('请选择第 ' + (i + 1) + ' 套的职业');
                else if (cfg.requireCode && !one.code && !keepCode) bad = bad || ('请粘贴第 ' + (i + 1) + ' 套的卡组代码');
                else if (cfg.requireShot && !deckDraft.shots[i] && !hasOld) bad = bad || ('请上传第 ' + (i + 1) + ' 套的卡组截图');
            });
            var body = { decks: decks };
            var note = qs('#deck-note', box);
            if (note) body.note = note.value.trim();
            /* 展示信息（选填）：最佳成绩 / 比赛宣言 —— 公示展示用 */
            var best  = qs('#deck-best', box);
            var motto = qs('#deck-motto', box);
            if (best)  body.best  = best.value.trim();
            if (motto) body.motto = motto.value.trim();
            if (deckDraft.avatar) jobs.push({ kind: 'avatar', idx: 0, one: null, data: deckDraft.avatar });
            if (cfg.requireAvatar && !deckDraft.avatar && !my.hasAvatar) {
                if (msg) msg.textContent = '请先上传个人风采照片'; return;
            }
            if (bad) { if (msg) msg.textContent = bad; return; }
            sub.disabled = true;
            if (msg) msg.textContent = jobs.length ? '正在上传图片…' : '提交中…';
            /* ① 逐张传图（每张一个请求）→ ② 只提交「职业 + 文件名」的轻量 JSON。
               若后端还没更新（没有 deck_img），自动退回一次性 base64 提交。 */
            uploadDeckImgs(jobs, msg).then(function () {
                jobs.forEach(function (j) { if (j.avatarFile) body.avatarFile = j.avatarFile; });
                if (msg) msg.textContent = '提交中…';
                return api('deck_submit', { method: 'POST', body: body });
            }).catch(function (e) {
                if (e && (e.status === 404 || /未知操作/.test(e.message || ''))) {
                    if (msg) msg.textContent = '正在压缩图片…';
                    return submitDeckOneShot(body, jobs, msg);
                }
                throw e;
            }).then(function (j) {
                if (!j) return null;
                toast(j.message);
                deckDraft.shots = {}; deckDraft.avatar = null;
                deckTs = 0;
                var modal = $('deck-modal');
                if (modal) modal.hidden = true;          // 提交成功后自动收起弹窗
                return refreshDeck().then(renderDecks);
            }).catch(function (e) {
                sub.disabled = false;
                if (msg) msg.textContent = apiErrText(e);
            });
        });
    }

    /* ---------- 选手介绍墙（按战队分组，只展示审核通过的卡）---------- */
    function renderCards() {
        var box = $('cards-box'), area = $('cards-area');
        if (!box || !area) return;
        var list = (state && state.cards) || [];
        var cg   = (state && state.cardsGate) || {};      // 八强选手卡：与交牌表同源的统一解锁状态
        var lockHint = gateLockHtml(cg, 'card');
        if (!list.length && !lockHint) { area.hidden = true; box.innerHTML = ''; return; }
        area.hidden = false;
        var vs = teamsCfg();
        var byTeam = { A: [], B: [], none: [] };
        list.forEach(function (c) {
            var k = (c.team === 'A' || c.team === 'B') ? c.team : 'none';
            byTeam[k].push(c);
        });
        function cardOne(c) {
            var img = cardImgUrl(c.photo, c.at);
            var boxes = '';
            if (c.age || c.best) {
                boxes += '<div class="pcard-box"><span class="pcard-ico">👑</span><div>' +
                    (c.age ? '<div>炉石年龄：<b>' + esc(c.age) + '</b></div>' : '') +
                    (c.best ? '<div>最好比赛成绩：<b>' + esc(c.best) + '</b></div>' : '') +
                    '</div></div>';
            }
            if (c.motto) {
                boxes += '<div class="pcard-box motto"><span class="pcard-ico">🏆</span><div>比赛宣言：<b>' + esc(c.motto) + '</b></div></div>';
            }
            return '<div class="pcard">' +
                '<h3 class="pcard-title">选手介绍：' + esc(c.nick) +
                (c.mine ? ' <span class="pill gold">我的选手卡</span>' : '') + '</h3>' +
                '<div class="pcard-main">' +
                '<div class="pcard-boxes">' + (boxes || '<div class="tg-hint">这位选手还没写介绍</div>') + '</div>' +
                '<div class="pcard-photo">' + (img ? '<img src="' + img + '" alt="' + esc(c.nick) + '" loading="lazy">'
                                                  : '<span class="tg-hint">暂无照片</span>') + '</div>' +
                '</div></div>';
        }
        /* 后台可设置展示范围（全部 / 只八强 / 只四强）：这里说明一下，避免选手以为自己的卡没提交成功 */
        var scope = (state && state.cardScope) || 'all';
        var scopeTxt = scope === 'final8' ? '，本场<b>只展示八强选手</b>（含已晋级到八强的）'
            : (scope === 'final4' ? '，本场<b>只展示四强选手</b>（含已晋级到四强的）' : '');
        /* 统一解锁状态提示（八强选手卡）*/
        var h = lockHint + '<p class="tg-hint">已收到 <b>' + list.length + '</b> 位选手的自我介绍' +
            (vs.length >= 2 ? '，按战队分组展示' : '') + scopeTxt + '。</p>';
        if (!list.length) {                                   // 未解锁 / 暂无人提交：只给提示，不画空网格
            box.innerHTML = h;
            return;
        }
        if (vs.length >= 2) {
            h += '<div class="pcard-teams">' + vs.map(function (t, i) {
                var arr = byTeam[t.key] || [];
                return '<div class="pcard-team">' +
                    '<h3 class="pcard-team-head">' + (i === 0 ? '⚔️ ' : '🛡️ ') + esc(t.name) +
                    '　<small>已介绍 ' + arr.length + ' 人</small></h3>' +
                    (arr.length ? '<div class="pcard-grid">' + arr.map(cardOne).join('') + '</div>'
                                : '<p class="tg-hint">该队还没有人提交选手卡。</p>') +
                    '</div>';
            }).join('') + '</div>';
        } else {
            h += '<div class="pcard-grid">' + list.map(cardOne).join('') + '</div>';
        }
        box.innerHTML = h;
    }

    function bindRegActions(box, reg) {
        var msg = qs('#reg-msg', box);
        bindVsPick(box);   // 报名表单：战队卡片点选
        var editBtn = qs('#ap-edit', box);
        if (editBtn) editBtn.addEventListener('click', function () {
            if (!reg) return;
            var h = '<div class="status-line">' + regStatusBadge(reg) + '　编辑报名信息：</div>';
            h += '<div class="tg-grid2"><div>' +
                vsTeamSelectHtml(reg.team || '') +
                slotSelectHtml(false, reg.slot || 'main') +
                '<div class="tg-field"><label for="ap-battletag">战网 ID <b>*</b></label><input class="tg-input" id="ap-battletag" maxlength="40" value="' + esc(reg.battletag) + '"></div>' +
                '<div class="tg-row"><div class="grow"><div class="tg-field"><label for="ap-server">服务器</label><select class="tg-input" id="ap-server"><option' + (reg.server === '国服' ? ' selected' : '') + '>国服</option><option' + (reg.server === '亚服' ? ' selected' : '') + '>亚服</option><option' + (reg.server === '美服' ? ' selected' : '') + '>美服</option><option' + (reg.server === '欧服' ? ' selected' : '') + '>欧服</option></select></div></div>' +
                '<div class="grow"><div class="tg-field"><label for="ap-contact">联系方式</label><input class="tg-input" id="ap-contact" maxlength="200" value="' + esc(reg.contact || '') + '"></div></div></div>' +
                '<div class="tg-field"><label for="ap-note">备注</label><textarea class="tg-input" id="ap-note" rows="2" maxlength="500">' + esc(reg.note || '') + '</textarea></div>' +
                '<button type="button" class="admin-btn primary" id="ap-submit">保存报名</button></div></div>';
            editBtn.closest('.admin-actions').insertAdjacentHTML('beforebegin', h);
            bindVsPick(box);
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
        // 无障碍：读屏 / 键盘用户在报名表单里按回车即可提交（多行备注除外）
        box.addEventListener('keydown', function (e) {
            if (e.key !== 'Enter') return;
            var t = e.target;
            if (!t || t.tagName === 'TEXTAREA') return;
            if (t.tagName !== 'INPUT' && t.tagName !== 'SELECT') return;
            var btn = box.querySelector('#ap-submit');
            if (btn) { e.preventDefault(); btn.click(); }
        });
    }

    function submitApply(box) {
        var msg = qs('#reg-msg', box);
        var bt = qs('#ap-battletag', box).value.trim();
        var server = qs('#ap-server', box).value;
        var contact = qs('#ap-contact', box).value.trim();
        var note = qs('#ap-note', box).value.trim();
        var slotEl = qs('#ap-slot', box);
        var slot = slotEl ? slotEl.value : 'main';   // 正选 / 替补
        var team = pickedTeam(box);                  // 双战队阵营战：所属战队
        if (!bt) { msg.textContent = '请填写战网 ID'; return; }
        if (teamsCfg().length >= 2 && !team) { msg.textContent = '请选择所属战队'; return; }
        /* 内部报名阶段：必须填写报名密码（主办方未设置密码时不会有这个输入框） */
        var pwEl = qs('#ap-regpass', box);
        var regPass = pwEl ? pwEl.value.trim() : '';
        if (pwEl && !regPass) { msg.textContent = '请输入报名密码（本场为内部报名阶段）'; return; }
        var pop = box.dataset.joinFresh === '1';   // 首次报名（或被驳回重报）成功 → 弹出加入交流群
        api('apply', { method: 'POST', body: { battletag: bt, server: server, contact: contact, note: note, slot: slot, team: team, regPass: regPass } })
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
    // 双战队阵营战独立页（team.html）：查对手 / 单挑权与匹配窗口 / 上报比分都在这页
    function teamHref() {
        return 'team.html' + (EVENT_SLUG ? '?e=' + encodeURIComponent(EVENT_SLUG) : '');
    }
    // 成绩上报方式：winner = 本赛事仅胜者上报（上报即生效，败方无需登录）；both = 双方各自上报比对
    function isWinnerReport() {
        return !!(state && state.event && state.event.reportMode === 'winner');
    }

    /* ============ 双战队阵营战：本页也显示「我的比赛」 ============
     * 阵营战的对局存在 data/events/{slug}/team.json 里（不在标准赛程图的 bracket 里），
     * 所以这里额外拉一次 api/team.php 的状态，把「我的对手」也列到本页，方便选手不用来回切页。 */
    function isTeamBattleEvent() {
        var ev = state && state.event;
        if (!ev) return false;
        if (ev.format === 'vsroll') return false;          // 战队全交叉净胜赛走标准 bracket，不在这里
        return !!(ev.vsTeams && ev.vsTeams.length >= 2);
    }

    var teamMeCache = { at: 0, data: undefined, mode: 'both' };

    function fetchTeamMe() {
        var now = Date.now();
        if (teamMeCache.data !== undefined && now - teamMeCache.at < 8000) {
            return Promise.resolve(teamMeCache);
        }
        var u = 'api/team.php?action=state' + (EVENT_SLUG ? ('&e=' + encodeURIComponent(EVENT_SLUG)) : '');
        return fetch(u, { credentials: 'same-origin' })
            .then(function (r) { return r.json(); })
            .then(function (j) {
                teamMeCache = {
                    at: Date.now(),
                    data: (j && j.ok && j.team) ? (j.me || null) : null,
                    mode: (j && j.reportMode === 'winner') ? 'winner' : 'both'
                };
                return teamMeCache;
            })
            .catch(function () { return { data: null, mode: 'both' }; });
    }

    /** 阵营战的一张「我的对局」卡（只读展示；上报在「战队对阵」页） */
    function teamMatchCard(h) {
        var cls = h.status === 'confirmed'
            ? (h.win ? 'ok' : 'no')
            : (h.status === 'disputed' ? 'no' : (h.oppReport && !h.myReport ? 'warn' : 'wait'));
        var statusTxt = h.status === 'confirmed'
            ? (h.win ? '✓ 我胜出' : '本场告负')
            : (h.status === 'disputed' ? '⚠ 比分不一致 · 已交主办方仲裁'
                : (h.myReport ? '✅ 我已上报 ' + h.myReport.wins + ' : ' + h.myReport.opp + ' · 等对手确认'
                    : (h.oppReport
                        ? '⚠ 对方已上报 ' + h.oppReport.wins + ' : ' + h.oppReport.opp + ' · 请尽快上报核对'
                        : '待开赛')));
        var score = (h.status === 'confirmed' && h.scoreMe != null && h.scoreOpp != null)
            ? '<div class="tg-vsmid">' + (parseInt(h.scoreMe, 10) || 0) + ' : ' + (parseInt(h.scoreOpp, 10) || 0) + '</div>'
            : '<div class="tg-vsmid"><span class="pill dim">VS</span></div>';
        return '<div class="tg-match-card">' +
            '<div class="tg-match-head"><div>' +
            '<span class="badge info">' + esc(h.label) + '</span>' +
            '<span class="pill ' + cls + '">' + statusTxt + '</span></div>' +
            '<div class="admin-actions" style="margin:0">' +
            '<a class="admin-btn ghost" href="' + teamHref() + '">去上报</a></div></div>' +
            '<div class="tg-match-vs">' +
            '<div class="tg-p"><b>' + esc(state.login.nick) + '</b><small>我</small></div>' +
            score +
            '<div class="tg-p"><b>' + esc(h.oppName) + '</b><small>' + esc(teamNameOf(h.oppSide) || '对手') + '</small></div>' +
            '</div></div>';
    }

    function renderTeamMyMatches(box, battle) {
        var sec = box.closest('section');
        if (!state.login) { if (sec) sec.style.display = 'none'; return; }
        if (sec) sec.style.display = '';
        /* 列表已存在时不动骨架，避免每 20 秒自动刷新时闪一下「正在读取」 */
        if (!$('my-team-list')) {
            box.innerHTML = '<p class="sec-label">MY MATCHES</p>' +
                '<div class="sec-head"><h2 class="sec-title">' + (battle ? '我的对战' : '我的比赛') + '</h2>' +
                '<a class="admin-btn ghost" href="' + teamHref() + '">⚔ 打开「战队对阵」页</a></div>' +
                '<div id="my-team-list" class="my-list' + (battle ? ' vs-list' : '') + '">' +
                '<div class="panel tg-hint">正在读取阵营战对阵…</div></div>';
        }
        fetchTeamMe().then(function (res) {
            var me = res.data;
            var list = $('my-team-list');
            if (!list) return;
            if (!me) {
                list.innerHTML = '<div class="panel tg-hint">本赛事是<b>双战队阵营战</b>，但你的账号还不在阵营名单里' +
                    '（可能是主办方尚未建队，或你没被编入两队）。建队后这里会自动显示你的对手。</div>';
                return;
            }
            var ms = me.matches || [];
            var head = '<div class="panel tg-hint" style="margin-bottom:10px">我的阵营：<b>' + esc(me.sideName) + '</b> · ' +
                (me.alive ? '<span class="pill ok">在场</span>' : '<span class="pill no">已淘汰</span>') +
                ' · 共 ' + ms.length + ' 场（对局与比分上报在「战队对阵」页，这里同步显示；' +
                (res.mode === 'winner' ? '<b>本赛事仅胜者上报，上报即生效</b>' : '双方各自上报、一致生效') + '）</div>';
            if (!ms.length) {
                list.innerHTML = head + '<div class="panel tg-hint">本轮还没排到你的对局 —— 首轮对阵由主办方建队时生成；' +
                    '之后每轮由人数较少的一方「点人」，未被点到的选手本轮轮空。</div>';
                return;
            }
            list.innerHTML = head + ms.map(teamMatchCard).join('');
        });
    }

    function renderMyMatches() {
        var box = $('my-box');
        if (!box) return;
        var ev = state.event;
        var battle = isBattlePage();
        if (isTeamBattleEvent()) { renderTeamMyMatches(box, battle); return; }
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
                    ? '<span class="sec-head-sub">上面优先展示你当前要打的场次，' + (isWinnerReport() ? '由胜者点卡片上报战绩即可（败方无需操作）' : '打完点卡片上报比分即可') + '；完整对阵另开 <a href="' + bracketHref() + '">赛程对阵页</a></span>'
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
            box.innerHTML = html + head + '<div id="deck-entry" hidden></div>' + msg;
            refreshDeckEntry();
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

        /* 八强交牌表入口就放在对阵区顶部（点按钮弹窗提交，不占版面） */
        html += head + '<div id="deck-entry" hidden></div>' +
            '<div id="my-list" class="my-list' + (battle ? ' vs-list' : '') + '"></div>';
        box.innerHTML = html;
        refreshDeckEntry();
        var list = qs('#my-list', box);
        var frag = '';
        var top = battle ? mine[0] : null;
        var label = '';
        if (top && top.status === 'disputed') {
            label = '<div class="vs-big-label warn">⚠️ 该场比分双方上报不一致，已交主办方仲裁 —— 可「撤回我的上报」修正</div>';
        } else if (top && top.status === 'pending') {
            var oName = myOpponent(top) ? myOpponent(top).nick : '待定';
            label = '<div class="vs-big-label">🎯 当前对战 · 你的对手：<b>' + esc(oName) + '</b> —— ' +
                (isWinnerReport()
                    ? '比赛结束后由<b>胜者</b>点击卡片右上角「我是胜者，上报战绩」（败方无需操作）'
                    : '打完比赛后点击卡片右上角「上报比赛数据」') + '</div>';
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

    /* —— 下一场对手预告 ——
       我这场已出结果、而下一轮对阵还没生成（同轮其它场次没打完）时，
       在「我的比赛」卡片里直接预告下一场：
         · 相邻场次已出结果 → 直接显示下一场对手的名字；
         · 相邻场次没打完   → 显示「等 M 几（甲 vs 乙）的胜者」；
         · 我告负           → 提示落入败者组、败者组对阵何时生成。
       配对规则与后端一致：同阶段内 pos 相邻两两配对（1-2、3-4…）。 */
    function planPhase(sec, pool, pr) {
        var plan = (state.bracket && state.bracket.plan) || [];
        for (var i = 0; i < plan.length; i++) {
            var p = plan[i];
            if (p.sec === sec && p.pool === pool && parseInt(p.pr, 10) === parseInt(pr, 10)) return p;
        }
        return null;
    }
    function findMatch(sec, pool, pr, pos) {
        var ms = (state.bracket && state.bracket.matches) || [];
        for (var i = 0; i < ms.length; i++) {
            var x = ms[i];
            if (x.sec === sec && x.pool === pool && parseInt(x.pr, 10) === parseInt(pr, 10)
                && parseInt(x.pos, 10) === parseInt(pos, 10)) return x;
        }
        return null;
    }
    function haveMatchOfMine(sec, pool, pr) {
        var ms = (state.bracket && state.bracket.matches) || [];
        for (var i = 0; i < ms.length; i++) {
            var x = ms[i];
            if (x.mine && x.sec === sec && x.pool === pool && parseInt(x.pr, 10) === parseInt(pr, 10)) return true;
        }
        return false;
    }
    function nextUpHint(m) {
        try {
            var ev = state.event;
            if (!ev || ['double', 'grouped', 'roundtable'].indexOf(ev.format) < 0) return '';
            if (m.status !== 'confirmed' && m.status !== 'bye') return '';
            if (!m.sec || m.pool !== 'W' || !m.pr) return '';
            var pr = parseInt(m.pr, 10), pos = parseInt(m.pos, 10);
            /* 胜者组决赛的胜者进入下一赛段（负者进败者组决赛），不在本预告范围内 */
            if (!planPhase(m.sec, 'W', pr + 1)) return '';
            /* 下一轮里已经有我的场次 → 真实卡片会显示，无需预告 */
            if (haveMatchOfMine(m.sec, 'W', pr + 1)) return '';
            var sib = findMatch(m.sec, 'W', pr, (pos % 2 === 1) ? pos + 1 : pos - 1);
            var nxt = planPhase(m.sec, 'W', pr + 1);
            var nlab = (nxt && nxt.label) ? nxt.label : '下一轮';
            var won = m.status === 'bye' || (m.winner != null && String(m.winner) === String(state.login.uid));
            if (!won) {
                return '<p class="tg-note-line" style="color:var(--text-muted)">⏭ 你已落入败者组：败者组对阵将在「' +
                    esc(m.label) + '」全部出结果后自动生成，届时这里会显示对手。</p>';
            }
            if (sib && sib.status !== 'confirmed' && sib.status !== 'bye') {
                var a = sib.playerA ? sib.playerA.nick : '待定';
                var b2 = sib.playerB ? sib.playerB.nick : '轮空';
                return '<p class="tg-note-line" style="color:var(--gold)">⏭ 下一场（' + esc(nlab) + '）：等 <b>M' + sib.id +
                    '</b>（' + esc(a) + ' vs ' + esc(b2) + '）的胜者</p>';
            }
            if (sib && sib.winner != null) {
                var w = (sib.playerA && String(sib.playerA.uid) === String(sib.winner)) ? sib.playerA
                      : (sib.playerB && String(sib.playerB.uid) === String(sib.winner)) ? sib.playerB : null;
                if (w) return '<p class="tg-note-line" style="color:var(--gold)">⏭ 下一场对手：<b>' + esc(w.nick) +
                    '</b>（' + esc(nlab) + ' · 本轮全部出结果后自动开赛）</p>';
            }
        } catch (e) { /* 预告只是锦上添花，任何异常都静默跳过 */ }
        return '';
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
            if (isWinnerReport()) {
                // 仅胜者上报：胜方提交后立即生效，败方无需任何操作
                if (!iReported) {
                    ops = '<button type="button" class="admin-btn primary js-report" data-id="' + m.id + '">✍ 我是胜者，上报战绩</button>';
                    statusHtml = '<span class="pill wait">待胜者上报</span>';
                } else {
                    ops = '<button type="button" class="admin-btn ghost js-withdraw" data-id="' + m.id + '">撤回重填</button>' +
                          '<span class="pill wait">已上报</span>';
                }
            } else {
                if (!iReported) {
                    ops = '<button type="button" class="admin-btn primary js-report" data-id="' + m.id + '">✍ 上报比赛数据</button>';
                    statusHtml = '<span class="pill wait">待我上报</span>';
                } else {
                    ops = '<button type="button" class="admin-btn ghost js-withdraw" data-id="' + m.id + '">撤回重填</button>' +
                          '<span class="pill wait">已上报 · 等待对方上报</span>';
                }
                if (oReported) statusHtml = '<span class="pill warn">对方已上报 · 请尽快上报核对</span>';
            }
        } else if (m.status === 'bye') {
            statusHtml = '<span class="pill info">轮空 · 直接晋级</span>';
        } else if (m.status === 'confirmed') {
            var won = (m.winner != null) && (String(m.winner) === String(state.login.uid));
            statusHtml = won
                ? '<span class="pill ok">✓ 我胜出，已晋级</span>'
                : '<span class="pill no">本场告负</span>';
            if (m.decided === 'admin') statusHtml += '<span class="pill info">主办方判定</span>';
            else if (m.decided === 'winner') statusHtml += '<span class="pill info">胜者上报</span>';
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

        return '<div class="tg-match-card">' + head + vs + banCardHtml(m) + details + nextUpHint(m) + '</div>';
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
            ' · 本场 BO' + (m.bestOf || state.event.bestOf) + '（先到 ' + (m.firstTo || state.event.firstTo) + ' 胜）' +
            (isWinnerReport() ? ' · 本赛事仅胜者上报战绩' : '');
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
        var winnerOnly = isWinnerReport();   // 仅胜者上报：只提供「我方胜」的比分选项
        for (var w = 0; w <= ft; w++) {
            for (var o = 0; o <= ft; o++) {
                if (Math.max(w, o) !== ft || w === o) continue;
                if (winnerOnly && w !== ft) continue;
                list.push([w, o]);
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
        var tip = isWinnerReport()
            ? '确定撤回本次上报吗？撤回后该场恢复为「待上报」，可重新填写（下一轮对阵生成后不可撤回）。'
            : '确定撤回本次上报吗？撤回后可以重新填写（对方上报后将无法撤回）。';
        if (!window.confirm(tip)) return;
        api('withdraw', { method: 'POST', body: { match_id: matchId } })
            .then(function (j) { toast(j.message); return loadState(); })
            .then(renderAll)
            .catch(function (e) { toast(e.message, true); });
    }

    /* ---------- 职业 Ban 弹窗 ----------
       八强 / 擂主阶段：双方先各自提交交牌表（职业 + 截图）→ 互相公开 → 各禁用「对方提交的职业」之一。
       候选来自后端 ban_options（不是 11 个职业）；对手或自己还没交牌表时给出提示、不可提交。
       非八强阶段（未启用交牌表）保持原来的 11 选 1。 */
    function openBan(matchId) {
        var m = null;
        state.bracket.matches.forEach(function (x) { if (x.id === matchId) m = x; });
        if (!m) return;
        var opp = myOpponent(m);
        banCtx = m;
        banPick = 0;
        qs('#ban-vs').textContent = '对阵：' + state.login.nick + ' VS ' + (opp ? opp.nick : '对手') +
            ' · 本场 BO' + (m.bestOf || state.event.bestOf || 3);
        qs('#ban-msg').textContent = '';
        qs('#ban-picked').textContent = '';
        qs('#ban-tip').textContent = '正在读取双方交牌表…';
        qs('#ban-grid').innerHTML = '<p class="tg-hint">载入中…</p>';
        qs('#ban-submit').disabled = true;
        $('ban-modal').hidden = false;
        api('ban_options', { query: { match_id: matchId } }).then(function (j) {
            if (banCtx !== m) return;                    // 期间已经切到别的场次
            renderBanOptions(j, m);
        }).catch(function (e) {
            qs('#ban-grid').innerHTML = '';
            qs('#ban-tip').textContent = '';
            qs('#ban-msg').textContent = e.message || '读取 Ban 选项失败，请重试';
        });
    }

    function renderBanOptions(j, m) {
        var grid = qs('#ban-grid');
        qs('#ban-tip').textContent = j.tip || '';
        qs('#ban-msg').textContent = '';
        qs('#ban-submit').disabled = true;

        /* 已提交（锁定）：只读展示 */
        if (j.myBan) {
            grid.innerHTML = '';
            qs('#ban-picked').textContent = '你已禁用：' + (j.myBan.cls || '—') +
                (j.open ? '（双方已互相公开）' : '（已锁定，等待对方提交）');
            return;
        }
        /* 我 / 对方还没交牌表 → 给提示，不能 Ban */
        if (j.blocked) {
            grid.innerHTML = '<p class="tg-hint" style="color:var(--gold);line-height:1.9">' + esc(j.blocked) + '</p>';
            qs('#ban-picked').textContent = '';
            return;
        }
        var choices = j.choices || [];
        if (!choices.length) {
            grid.innerHTML = '<p class="tg-hint">暂无可禁用的职业。</p>';
            return;
        }
        grid.setAttribute('role', 'group');
        grid.setAttribute('aria-label', '选择要禁用的职业');
        grid.innerHTML = choices.map(function (c) {
            return '<button type="button" class="tg-cls" data-c="' + c.i + '" aria-pressed="false">' +
                esc(c.n) + (j.mode === 'deck' ? '<small>对手职业</small>' : '') + '</button>';
        }).join('');
        qsa('.tg-cls', grid).forEach(function (btn) {
            btn.addEventListener('click', function () {
                qsa('.tg-cls', grid).forEach(function (x) { x.classList.remove('on'); x.setAttribute('aria-pressed', 'false'); });
                btn.classList.add('on');
                btn.setAttribute('aria-pressed', 'true');
                banPick = parseInt(btn.getAttribute('data-c'), 10);
                qs('#ban-picked').textContent = '已选择禁用：' + HS_CLASSES[banPick - 1];
            });
        });
        qs('#ban-submit').disabled = false;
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
                else if (ev.format === 'roundtable') {
                    var rt0 = ev.roundtable || {}, p0 = rt0.prelim || {};
                    fmtHint = ' · 本场采用<b>圆桌赛制</b>（'
                        + (p0.enabled ? '先打预选赛段筛到 ' + (p0.toSize || 32) + ' 强 → ' : '')
                        + '分成 ' + (rt0.tables || 4) + ' 桌同步打桌内双败，每桌出线 '
                        + ((rt0.qualify === 1) ? '1' : '2') + ' 人 → 出线赛段单败）';
                }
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
        var fmt = (br.format === 'double' || br.format === 'grouped' || br.format === 'roundtable') ? br.format : ev.format;
        var preSec = null;
        if (fmt === 'roundtable') {
            (br.sections || []).forEach(function (s) { if (s.kind === 'prelim') preSec = s; });
        }
        if (fmt === 'vsroll' && br.vsRoll) box.innerHTML = renderVsRollMatrix(br);
        else if (fmt === 'double') box.innerHTML = renderDoubleBracket(byRound);
        else if (fmt === 'grouped') box.innerHTML = renderGroupedBracket();
        else if (fmt === 'roundtable') {
            // 预选赛段（大表，按轮分组 + 折叠）单独渲染，再接圆桌各桌与出线赛段
            box.innerHTML = ((preSec ? renderPrelimSection(preSec) : '')
                + renderGroupedBracket(preSec ? ['pre'] : [])) || '<div class="br-empty">暂无对阵数据</div>';
            bindPrelimMore();
        }
        else {
            // 单败「重排下一轮」：被重新抽签过的轮次，树形连线不再代表真实晋级路径，给出提示
            var redraw = br.redraw || [];
            var rnote = redraw.length
                ? '<div class="br-redraw-note">🔀 第 ' + redraw.join('、') + ' 轮为「重新抽签」生成：'
                    + '该轮起算是一张新的对阵树，树形连线不再对应真实晋级路径 —— 请切到「📋 分轮列表」查看对阵。</div>'
                : '';
            box.innerHTML = rnote + ((bracketView === 'list') ? renderSingleBracket(byRound) : renderSingleTree(byRound));
        }
        syncBracketFind(false);   // 重绘后保留高亮（不滚动）
    }

    /* —— 战队全交叉净胜赛：N×N 对阵矩阵（行 = A 队选手，列 = B 队选手） ——
       两队每人与对方全员各打一场，格内即该组对局的比分；净胜按小局差累计，两队全员求和定胜负。 */
    function renderVsRollMatrix(br) {
        var vr = br.vsRoll || {}, names = vr.names || {}, roster = vr.roster || {};
        var LA = roster.A || [], LB = roster.B || [];
        if (!LA.length || !LB.length) return '<div class="br-empty">两队名单尚未确定，等主办方生成对阵后再来查看。</div>';

        var cell = {}, infoA = {}, infoB = {};
        var net = { A: 0, B: 0 }, wins = { A: 0, B: 0 }, done = 0, total = 0, pending = 0, disputed = 0;
        (br.matches || []).forEach(function (m) {
            if (!m.playerA || !m.playerB) return;
            var ua = String(m.playerA.uid), ub = String(m.playerB.uid);
            infoA[ua] = m.playerA; infoB[ub] = m.playerB;
            cell[ua + '|' + ub] = m;
            total++;
            if (m.status === 'confirmed') {
                done++;
                var sa = (m.scoreA === null ? 0 : m.scoreA), sb = (m.scoreB === null ? 0 : m.scoreB);
                net.A += sa - sb; net.B += sb - sa;
                if (String(m.winner) === ua) wins.A++; else wins.B++;
            } else if (m.status === 'disputed') { disputed++; } else { pending++; }
        });
        var lead = (net.A === net.B) ? '' : (net.A > net.B ? 'A' : 'B');
        var h = '<div class="vsr-wrap">';
        h += '<div class="vsr-head">' +
            '<div class="vsr-team' + (lead === 'A' ? ' lead' : '') + '"><b>' + (lead === 'A' ? '🏆 ' : '') + esc(names.A || 'A 队') + '</b>' +
                '<small>全员净胜 <b style="color:var(--gold)">' + (net.A > 0 ? '+' : '') + net.A + '</b>　' + wins.A + ' 胜 ' + (done - wins.A) + ' 负</small></div>' +
            '<div class="vsr-mid">VS<small>' + done + ' / ' + total + ' 场已完赛' +
                (pending ? ' · 待打 ' + pending : '') + (disputed ? ' · 争议 ' + disputed : '') + '</small></div>' +
            '<div class="vsr-team' + (lead === 'B' ? ' lead' : '') + '"><b>' + esc(names.B || 'B 队') + (lead === 'B' ? ' 🏆' : '') + '</b>' +
                '<small>全员净胜 <b style="color:var(--gold)">' + (net.B > 0 ? '+' : '') + net.B + '</b>　' + wins.B + ' 胜 ' + (done - wins.B) + ' 负</small></div>' +
            '</div>';

        h += '<div class="tbl-wrap"><table class="data-table vsr-table"><thead><tr>' +
            '<th class="vsr-corner">' + esc(names.A || 'A') + ' ＼ ' + esc(names.B || 'B') + '</th>';
        LB.forEach(function (ub) {
            var p = infoB[String(ub)];
            h += '<th>' + esc(p ? (p.nick || ('#' + ub)) : ('#' + ub)) + '</th>';
        });
        h += '</tr></thead><tbody>';
        LA.forEach(function (ua) {
            var pa = infoA[String(ua)];
            h += '<tr><th class="vsr-rowhead">' + esc(pa ? (pa.nick || ('#' + ua)) : ('#' + ua)) + '</th>';
            LB.forEach(function (ub) {
                var m = cell[String(ua) + '|' + String(ub)];
                if (!m) { h += '<td class="vsr-cell empty">—</td>'; return; }
                var mine = m.mine ? ' mine' : '';
                if (m.status === 'confirmed') {
                    var win = (String(m.winner) === String(ua));
                    h += '<td class="vsr-cell done' + mine + '" data-mid="' + m.id + '" title="M' + m.id + ' · ' + esc(m.label || '') + '">' +
                        '<span class="' + (win ? 'win' : 'lose') + '">' + (m.scoreA === null ? '-' : m.scoreA) + ':' +
                        (m.scoreB === null ? '-' : m.scoreB) + '</span></td>';
                } else if (m.status === 'disputed') {
                    h += '<td class="vsr-cell disput' + mine + '" data-mid="' + m.id + '" title="M' + m.id + ' 争议中">争议</td>';
                } else {
                    h += '<td class="vsr-cell' + mine + '" data-mid="' + m.id + '" title="M' + m.id + ' 待打">待打</td>';
                }
            });
            h += '</tr>';
        });
        h += '</tbody></table></div>';
        h += '<p class="tg-hint">行 = ' + esc(names.A || 'A 队') + ' 选手，列 = ' + esc(names.B || 'B 队') + ' 选手；格内为该组对局比分，' +
            '<b style="color:var(--gold)">金色</b>表示该选手获胜。计分按小局净胜（3-0 记 +3、0-3 记 −3），' +
            '两队全员净胜之和较高的一方胜出。点格内的比分可查看/上报该场。</p></div>';
        return h;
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

    /* —— 单败：树形对阵图（图标形式 · 第 1 轮在最左，决赛在最右，带晋级连线） —— */
    /** 对阵展示名：统一用战网 ID（没有则退回昵称），不再显示注册用户名/昵称 */
    function dispName(p) {
        if (!p) return '';
        return p.battletag || p.nick || '';
    }
    function treeSlotName(p) {
        if (!p) return '<b class="tbd-txt" aria-label="待定">待定</b>';
        return '<b>' + esc(dispName(p)) + '</b>';
    }
    function treeCard(m, r) {
        var bye = m.status === 'bye';
        var aWin = !bye && m.winner != null && String(m.winner) === String(m.playerA && m.playerA.uid);
        var bWin = !bye && m.winner != null && String(m.winner) === String(m.playerB && m.playerB.uid);
        var bo = m.bestOf || (state.event && state.event.bestOf) || 3;
        var cls = 'tr-match' + (bye ? ' bye' : '') + (m.status === 'confirmed' ? ' done' : '') +
                  (m.status === 'disputed' ? ' bad' : '');
        var lb = m.label || ('第 ' + r + ' 轮');
        /* 轮空场次：晋级者可能在 A 位也可能在 B 位（作废 / 换人产生的轮空留在 B 位），
           两个签位都要判 —— 否则轮空方在 B 位时名字会显示成「待定」，看着像对阵被删了。 */
        var aTxt, bTxt, aCls, bCls;
        if (bye) {
            aTxt = m.playerA ? treeSlotName(m.playerA) : '<b class="tbd-txt" aria-label="轮空">轮空晋级</b>';
            bTxt = m.playerB ? treeSlotName(m.playerB) : '<b class="tbd-txt" aria-label="轮空">轮空晋级</b>';
            aCls = m.playerA ? ' win' : '';
            bCls = m.playerB ? ' win' : '';
        } else {
            aTxt = treeSlotName(m.playerA) + (m.scoreA != null ? '<em>' + m.scoreA + '</em>' : '') + banSlotTag(m, 'a');
            bTxt = treeSlotName(m.playerB) + (m.scoreB != null ? '<em>' + m.scoreB + '</em>' : '') + banSlotTag(m, 'b');
            aCls = aWin ? ' win' : (m.winner ? ' lose' : '');
            bCls = bWin ? ' win' : (m.winner ? ' lose' : '');
        }
        return '<div class="' + cls + '" data-mid="' + m.id + '" title="' +
            esc(lb + ' · M' + m.id + ' · BO' + bo + ' · ' + (m.statusText || '')) + '">' +
            '<div class="tr-top"><span class="tr-mid">M' + m.id + '</span><span class="tr-bo">BO' + bo + '</span></div>' +
            '<div class="tr-slot' + aCls + '">' + aTxt + '</div>' +
            '<div class="tr-slot' + bCls + '">' + bTxt + '</div>' +
            '</div>';
    }
    function treeTbdCard(r) {
        return '<div class="tr-match tbd" title="第 ' + r + ' 轮 · 待定">' +
            '<div class="tr-top"><span class="tr-mid">R' + r + '</span><span class="tr-bo">待定</span></div>' +
            '<div class="tr-slot"><b class="tbd-txt" aria-label="待定">TBD</b></div>' +
            '<div class="tr-slot"><b class="tbd-txt" aria-label="待定">TBD</b></div></div>';
    }
    function renderSingleTree(byRound) {
        var br = state.bracket;
        var leaves = (byRound[1] || []).length;
        if (!leaves) return '<div class="br-empty">暂无对阵数据</div>';
        var size = Math.max(2, leaves * 2);
        var rounds = Math.max(1, (br.rounds || 0) || Math.round(Math.log(size) / Math.LN2));

        var map = {};
        Object.keys(byRound).forEach(function (r) {
            byRound[r].forEach(function (m) { map[r + '#' + m.pos] = m; });
        });
        function build(r, pos) {
            var m = map[r + '#' + pos];
            var card = m ? treeCard(m, r) : treeTbdCard(r);
            if (r <= 1) return '<div class="tr-node">' + card + '</div>';
            return '<div class="tr-node"><div class="tr-kids">' +
                build(r - 1, 2 * pos - 1) + build(r - 1, 2 * pos) +
                '</div>' + card + '</div>';
        }
        return '<div class="br-tree-wrap"><p class="br-tree-tip">从左到右：第 1 轮 → 决赛（共 ' + rounds +
            ' 轮 · ' + size + ' 签位）；M=场次号，R=后续轮次占位。卡片内搜索高亮即为你的位置。</p>' +
            '<div class="br-tree">' + build(rounds, 1) + '</div></div>';
    }

    /* —— 找我的对手：按昵称 / 战网 ID 定位自己在对阵图中的位置 —— */
    /** 一键复制（HTTPS 下用剪贴板 API，微信/旧环境回退 execCommand） */
    function copyText(t, btn) {
        var old = btn ? btn.textContent : '';
        function ok() {
            toast('已复制，直接粘贴发群就行');
            if (btn) { btn.textContent = '✓ 已复制'; setTimeout(function () { btn.textContent = old; }, 1600); }
        }
        function fail() { toast('复制失败，请长按结果手动复制', true); }
        function fallback() {
            try {
                var ta = document.createElement('textarea');
                ta.value = t;
                ta.setAttribute('readonly', '');
                ta.style.position = 'fixed';
                ta.style.left = '-9999px';
                document.body.appendChild(ta);
                ta.select();
                ta.setSelectionRange(0, t.length);
                var good = document.execCommand('copy');
                document.body.removeChild(ta);
                if (good) ok(); else fail();
            } catch (e) { fail(); }
        }
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(t).then(ok, fallback);
        } else fallback();
    }

    function playerKey(p) {
        if (!p) return '';
        return ((p.nick || '') + ' ' + (p.battletag || '') + ' ' + (p.name || '')).toLowerCase();
    }
    function matchKey(m) { return playerKey(m.playerA) + ' ' + playerKey(m.playerB); }

    /**
     * 从命中的场次中挑出「该选手当前最该关注的那一场」。
     * 关键：不能永远取第 1 轮 —— 优先未结束（待打 / 争议）的场次，
     * 其余情况取轮次最靠后的一场（即选手最新 / 当前所在轮次）。
     */
    function pickFindMatch(hits) {
        if (!hits || !hits.length) return null;
        var act = hits.filter(function (m) { return m.status === 'pending' || m.status === 'disputed'; });
        var pool = (act.length ? act : hits).slice();
        pool.sort(function (a, b) {
            return (b.round - a.round) || (b.pos - a.pos) || (b.id - a.id);
        });
        return pool[0];
    }

    /** 把视图滚动到指定场次对应的卡片上（而不是 DOM 里的第一张卡片） */
    function scrollToMatchCard(rootSel, mid) {
        var els = qsa(rootSel + ' [data-mid]');
        for (var i = 0; i < els.length; i++) {
            if (String(els[i].getAttribute('data-mid')) === String(mid)) {
                els[i].scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
                return true;
            }
        }
        return false;
    }

    function runBracketFind(scroll) {
        var input = $('br-search');
        var tip = $('br-find-tip');
        if (!input) return;
        var q = String(input.value || '').trim().toLowerCase();
        syncBracketFind(false);
        if (!tip) return;
        if (!q) { tip.textContent = ''; return; }
        var ms = (state && state.bracket && state.bracket.matches) || [];
        var hits = ms.filter(function (m) { return matchKey(m).indexOf(q) >= 0; });
        if (!hits.length) { tip.textContent = '没有找到「' + input.value.trim() + '」，试试只输入昵称的前几个字。'; return; }
        var ids = {};
        hits.forEach(function (m) { ids[m.id] = 1; });
        qsa('#bracket-box [data-mid]').forEach(function (el) {
            if (ids[el.getAttribute('data-mid')]) el.classList.add('hit');
        });
        var m = pickFindMatch(hits);
        var meIsA = playerKey(m.playerA).indexOf(q) >= 0;
        var opp = meIsA ? m.playerB : m.playerA;
        var roundTxt = m.label || ('第 ' + m.round + ' 轮');
        var oppTxt = opp ? dispName(opp) : '轮空';
        var isBye = m.status === 'bye';
        var boTxt = 'BO' + (m.bestOf || (state.event && state.event.bestOf) || 3);
        var statusTxt2 = isBye ? '本轮轮空，自动晋级下一轮' : (m.statusText || '');
        var fresh = (m.status === 'pending' || m.status === 'disputed');
        findCopyText = opp ? oppTxt : '';   // 只复制对手名称
        tip.innerHTML = '找到 <b style="color:var(--gold)">' + hits.length + '</b> 场 · ' +
            (fresh ? '当前一场：' : '最新一场：') + '<b>' + esc(roundTxt) + ' · M' + m.id + '</b> · ' + esc(boTxt) +
            (statusTxt2 ? ' · ' + esc(statusTxt2) : '') +
            ' —— 你的对手：<b style="color:var(--gold)">' + esc(isBye ? '无（本轮轮空）' : oppTxt) + '</b>' +
            (opp ? ' <button type="button" class="vs-export" id="btn-br-copy" title="复制对手名称" ' +
                  'style="padding:2px 10px;font-size:11.5px">📋 复制</button>' : '');
        var cbtn = document.getElementById('btn-br-copy');
        if (cbtn) cbtn.addEventListener('click', function () { copyText(findCopyText, cbtn); });
        if (scroll) scrollToMatchCard('#bracket-box', m.id);
    }
    /** 重绘后保留高亮（不滚动）：页面每 20 秒自动刷新，避免搜索结果被冲掉 */
    function syncBracketFind(scroll) {
        var input = $('br-search');
        if (!input) return;
        var q = String(input.value || '').trim().toLowerCase();
        qsa('#bracket-box .hit').forEach(function (el) { el.classList.remove('hit'); });
        if (!q || !state || !state.bracket) return;
        var ids = {};
        var hitMs = [];
        state.bracket.matches.forEach(function (m) {
            if (matchKey(m).indexOf(q) >= 0) { ids[m.id] = 1; hitMs.push(m); }
        });
        qsa('#bracket-box [data-mid]').forEach(function (el) {
            if (ids[el.getAttribute('data-mid')]) el.classList.add('hit');
        });
        if (scroll) {
            var m = pickFindMatch(hitMs);
            if (m) scrollToMatchCard('#bracket-box', m.id);
        }
    }
    function setBracketView(v) {
        if (bracketView === v) return;
        bracketView = v;
        var bt = $('btn-view-tree'), bl = $('btn-view-list');
        if (bt) { bt.classList.toggle('on', v === 'tree'); bt.setAttribute('aria-pressed', String(v === 'tree')); }
        if (bl) { bl.classList.toggle('on', v === 'list'); bl.setAttribute('aria-pressed', String(v === 'list')); }
        renderBracket();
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
    var grpHint = {};   // 未开赛槽位提示：sec|pool#pr#pos => {a,b} 来源描述

    /* —— 预选赛段：单败大表（128 / 64 场级别），按轮分组，每轮默认只露前 N 场 —— */
    function renderPrelimSection(sec) {
        var br = state.bracket;
        var ev = state.event;
        var rows = [];
        (br.matches || []).forEach(function (m) { if (m.sec === sec.id) rows.push(m); });
        if (!rows.length) return '';
        var byRound = {};
        rows.forEach(function (m) {
            if (!byRound[m.round]) byRound[m.round] = [];
            byRound[m.round].push(m);
        });
        var rounds = Object.keys(byRound).map(Number).sort(function (a, b) { return a - b; });
        var boTxt = rows[0].bestOf ? ('BO' + rows[0].bestOf) : ('BO' + (ev.bestOf || 3));
        var toSize = sec.toSize || 0;

        var html = '<div class="ge-block" data-sec="' + esc(sec.id) + '">' +
            '<div class="ge-head"><b class="ge-sec">' + esc(sec.name || '预选赛段') + '</b>' +
            '<span class="ge-desc">' + esc((sec.bsize || 0) + ' 签位 · ' + rounds.length + ' 轮单败 · ' + boTxt) + '</span></div>' +
            '<div class="de-bracket"><div class="de-body"><div class="de-lane de-wb">';
        rounds.forEach(function (r, i) {
            var list = byRound[r].slice().sort(function (a, b) { return a.pos - b.pos; });
            var done = 0;
            list.forEach(function (m) { if (m.status === 'confirmed' || m.status === 'bye') done++; });
            var lab = (list[0] && list[0].label) ? list[0].label : ('第 ' + r + ' 轮');
            // 阶段序号 = round，高亮当前阶段
            var on = (r === (ev.round || -1)) ? ' on' : '';
            html += '<div class="br-round pool-w' + on + '">' +
                '<div class="br-round-title">' + esc(lab) +
                '<small>' + done + '/' + list.length + ' 场完成 · ' + boTxt + '</small></div><div class="br-list">';
            var exp = !!uiExpand.prelim[r];
            var show = exp ? list.length : Math.min(PRELIM_SHOW, list.length);
            for (var q = 0; q < show; q++) {
                html += '<div class="br-mwrap"><span class="br-mnum">M' + list[q].id + '</span>' + bracketMatch(list[q]) + '</div>';
            }
            html += '</div>';
            if (list.length > PRELIM_SHOW) {
                html += '<div class="tg-more"><button type="button" class="admin-btn ghost" data-pre-round="' + r + '">' +
                    (exp ? '收起 ▲' : '展开全部 ▼（共 ' + list.length + ' 场）') + '</button></div>';
            }
            html += '</div>';
            if (i < rounds.length - 1) html += '<div class="de-arrow">→</div>';
        });
        html += '</div></div></div>';
        html += '<div class="ge-foot">' + (toSize
            ? ('本段打完决出 <b>' + toSize + ' 强</b>，系统自动随机分桌进入下方圆桌段')
            : '本段打完后进入下方赛段') + '</div>';
        html += '</div>';
        return html;
    }

    /* 预选赛段「展开/收起」按钮（重渲染后按 uiExpand.prelim 保持状态） */
    function bindPrelimMore() {
        var btns = document.querySelectorAll('[data-pre-round]');
        for (var i = 0; i < btns.length; i++) {
            btns[i].addEventListener('click', function () {
                var r = this.getAttribute('data-pre-round');
                uiExpand.prelim[r] = !uiExpand.prelim[r];
                renderBracket();
            });
        }
    }

    function renderGroupedBracket(skipSecs) {
        var br = state.bracket;
        var ev = state.event;
        var skip = skipSecs || [];
        var sections = (br.sections && br.sections.length) ? br.sections : [];
        var plan = (br.plan && br.plan.length) ? br.plan : [];
        if (skip.length) sections = sections.filter(function (s) { return skip.indexOf(s.id) < 0; });
        if (!sections.length || !plan.length) return '';

        var mByKey = {};
        br.matches.forEach(function (m) { mByKey[(m.sec || '') + '|' + m.pool + '#' + m.pr + '#' + m.pos] = m; });

        function geKey(sec, pool, pr, pos) { return sec + '|' + pool + '#' + pr + '#' + pos; }

        /* 用与「时间表」相同的规则推导每个未开赛槽位将来自哪场（M?胜者 / M?败者） */
        grpHint = {};
        sections.forEach(function (sec) {
            buildScheduleMatches(sec.id, br, mByKey).forEach(function (r) {
                grpHint[sec.id + '|' + r.ph.pool + '#' + r.ph.pr + '#' + r.pos] = { a: r.a, b: r.b };
            });
        });

        /* 圆桌赛制（roundtable）与分组双败共用同一套「赛区 + 泳道」渲染，仅文案不同 */
        var isRt = (br.format === 'roundtable' || ev.format === 'roundtable');
        var rt = ev.roundtable || {};
        // 是否有预选赛段（它在上方单独渲染，这里只负责圆桌段 + 出线赛段）
        var hasPrelimSec = (br.sections || []).some(function (s) { return s.kind === 'prelim'; });
        var rtQ = (rt.qualify === 1 ? 1 : 2);
        function ruleTxt(r) {
            r = r || {};
            return 'BO' + (r.bo || 3) + ((r.mode && r.mode !== 'free') ? '·' + (r.cc || 4) + '职业' : '') + (r.ban ? '＋Ban' : '');
        }

        var legend = isRt
            ? '<div class="de-legend">' +
              '<span class="lg lg-w">桌内胜者组</span>' +
              '<span class="lg lg-l">桌内败者组</span>' +
              '<span class="lg lg-f">桌内决赛（两人双双出线）</span>' +
              '<span class="lg lg-dim">每桌决出 ' + rtQ + ' 名出线 → ' + rtFinalName(ev) + '赛段单败 · 未开赛槽位标注来源（M?胜者 / 败者）</span></div>'
              + '<p class="tg-hint" style="line-height:1.7;margin-bottom:8px">下方为<b>② 圆桌段</b>（各桌）与'
              + '<b>③ ' + esc(rtFinalName(ev)) + '赛段</b>；'
              + (hasPrelimSec
                  ? '① 预选赛段见上方（打完自动分桌）。'
                  : '本场未启用预选赛段，报名者直接分桌开赛。') + '</p>'
            : '<div class="de-legend">' +
              '<span class="lg lg-w">胜者组（BO3）</span>' +
              '<span class="lg lg-l">败者组（BO1 · 决赛BO3）</span>' +
              '<span class="lg lg-f">小组决赛（BO5）</span>' +
              '<span class="lg lg-dim">每组决出 1 名出线 → 决赛日 · 未开赛槽位标注来源（M?胜者 / 败者）</span></div>';

        var html = legend + '<div class="ge-wrap">';
        sections.forEach(function (sec) {
            var phs = plan.filter(function (p) { return p.sec === sec.id; });
            if (!phs.length) return;
            var wPh = phs.filter(function (p) { return p.pool === 'W'; });
            var lPh = phs.filter(function (p) { return p.pool === 'L'; });
            var fPh = phs.filter(function (p) { return p.pool === 'F'; });

            var isFinal = sec.kind === 'final';
            var headTxt, desc;
            if (isRt) {
                if (isFinal) {
                    headTxt = sec.name + '赛段 · ' + (sec.size || '') + ' 名出线者单败决冠军';
                    desc = ruleTxt(rt.final);
                } else {
                    headTxt = sec.name + ' · ' + sec.size + ' 人 · 决出 ' + rtQ + ' 名出线';
                    desc = '桌内统一 ' + ruleTxt(rt.table);
                }
            } else if (isFinal) {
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
            if (wPh.length) html += geLane(wPh, 'W', plan, mByKey, ev, geKey, (isRt && isFinal) ? '晋级' : '');
            if (lPh.length) html += geLane(lPh, 'L', plan, mByKey, ev, geKey, '');
            html += '</div>';
            if (fPh.length) html += geFinal(sec, fPh, plan, mByKey, ev, geKey);
            html += '</div>';

            html += '<div class="ge-foot">' + (isRt
                ? (isFinal
                    ? (ev.stage === 'finished' ? '赛事结束 · 决赛胜者即为冠军' : '决赛一场定胜负 · BO' + (fPh[0] ? fPh[0].bo : 5))
                    : (br.hasFinal
                        ? '本桌全部结束后，' + rtQ + ' 名出线者进入下方' + rtFinalName(ev) + '赛段'
                        : (ev.stage === 'finished' ? '赛事结束 · 本桌决赛胜者即为冠军' : '本桌全部结束后，本桌胜者即赛事冠军')))
                : (isFinal
                    ? (ev.stage === 'finished' ? '赛事结束 · 胜者即为冠军' : '胜者组冠军 vs 败者组冠军 · 总决赛 BO' + (fPh[0] ? fPh[0].bo : 7))
                    : (br.hasFinal
                        ? '本组全部结束后，组内出线者进入下方决赛日'
                        : (ev.stage === 'finished' ? '赛事结束 · 本组决赛胜者即为冠军' : '本组全部结束后，组内胜者即赛事冠军')))) + '</div>';
            html += '</div>';
        });
        html += '</div>';
        return html;
    }

    function geLane(phs, pool, plan, mByKey, ev, geKey, tagOverride) {
        var html = '<div class="de-lane ' + (pool === 'W' ? 'de-wb' : 'de-lb') + '">';
        phs.forEach(function (ph, i) {
            html += geColumn(ph, plan, mByKey, ev, geKey);
            html += (i < phs.length - 1) ? '<div class="de-arrow">→</div>' : '';
        });
        html += '<div class="de-arrow">→</div>' + geAdvance(pool, phs, mByKey, ev, geKey, tagOverride);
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
        // 计划中的全局 M 编号（与时间表 / 导出图同一套）
        var mBase = 0;
        for (var z = 0; z < plan.indexOf(ph); z++) mBase += (plan[z].cards || 0);
        for (var q = 0; q < items.length; q++) {
            if (items[q]) h += '<div class="br-mwrap"><span class="br-mnum">M' + items[q].id + '</span>' + bracketMatch(items[q]) + '</div>';
            else h += '<div class="br-mwrap"><span class="br-mnum">M' + (mBase + q + 1) + '</span>' + slotHintBox(grpHint[geKey(ph.sec, pool, ph.pr, q + 1)]) + '</div>';
        }
        h += '</div></div>';
        return h;
    }

    /* 未开赛槽位：优先显示来源（M?胜者 / 败者 / 已定真实名），无法推导时退回 TBD */
    function slotHintBox(h) {
        var a = h && h.a && h.a !== '待定' ? h.a : '';
        var b = h && h.b && h.b !== '待定' ? h.b : '';
        if (!a && !b) return placeholderBox();
        return '<div class="br-match tbd hint">' +
            '<div class="slot"><b class="tbd-txt" aria-label="待定">' + esc(a || 'TBD') + '</b></div>' +
            '<div class="slot"><b class="tbd-txt" aria-label="待定">' + esc(b || 'TBD') + '</b></div></div>';
    }

    function geAdvance(pool, phs, mByKey, ev, geKey, tagOverride) {
        var name = '';
        var last = phs[phs.length - 1];
        for (var j = 1; last && j <= (last.cards || 0); j++) {
            var m = mByKey[geKey(last.sec, last.pool, last.pr, j)];
            if (m && (m.status === 'confirmed' || m.status === 'bye') && m.winner != null) { name = winnerNick(m); break; }
        }
        var tag = tagOverride || (pool === 'W' ? '胜者组出线' : '败者组出线');
        return '<div class="br-advance ' + (pool === 'W' ? 'adv-w' : 'adv-l') + '">' +
            '<span class="adv-tag">' + tag + '</span>' +
            '<div class="adv-name">' + (name ? esc(name) : '<b class="tbd-txt" aria-label="待定">TBD</b>') + '</div></div>';
    }

    function geFinal(sec, fPh, plan, mByKey, ev, geKey) {
        var br = state.bracket;
        var isFinal = sec.kind === 'final';
        var lastW = null, lastL = null;
        plan.forEach(function (p) { if (p.sec === sec.id) { if (p.pool === 'W') lastW = p; if (p.pool === 'L') lastL = p; } });
        var wb = '', lb = '';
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
        // 决赛卡片：计划内的决赛（首战）+ 若已触发「决胜局」则一并展示（决胜局不在 plan 里，由引擎动态追加）
        var fs = fPh.slice();
        br.matches.forEach(function (m) {
            if (m.sec === sec.id && m.pool === 'F' && (m.pr | 0) >= 2) fs.push({ pr: m.pr, label: m.label });
        });
        fs.sort(function (a, b) { return (a.pr | 0) - (b.pr | 0); });

        var isRt = (br.format === 'roundtable' || ev.format === 'roundtable');
        var rtQ = (((ev.roundtable || {}).qualify) === 1 ? 1 : 2);
        var cards = fs.map(function (f) {
            var m = mByKey[geKey(sec.id, 'F', f.pr, 1)];
            return renderFinalCard({
                label: (f.label || '决赛') + (m ? (' · M' + m.id) : ''),
                m: m,
                ev: ev,
                fallbackA: wb,
                fallbackB: lb,
                tagA: lastW ? (isRt && !isFinal ? '桌内胜者组冠军' : '胜者组晋级') : '晋级',
                tagB: lastL ? (isRt && !isFinal ? '桌内败者组冠军' : '败者组晋级') : '晋级',
                // 决赛日总决赛 / 单组赛事的小组决赛 = 胜者即赛事冠军；多组赛事的小组决赛 = 胜者即该组冠军
                champText: (isFinal || !br.hasFinal) ? '冠军' : (isRt ? '桌内冠军' : '小组冠军'),
                // 仅决赛日首战可能触发「决胜局」；小组决赛 / 圆桌桌内决赛 / 出线赛段决赛（单败）一场定胜负，不适用
                gfReset: isFinal && !isRt && (f.pr | 0) === 1 && !!ev.gfReset
            });
        }).join('');

        var note = isRt
            ? (isFinal
                ? '本场为<b>出线赛段决赛</b>（单败）：一场定胜负，胜者即为<b>赛事冠军</b>。'
                : (br.hasFinal
                    ? (rtQ >= 2
                        ? '本场为<b>桌内决赛</b>：两人<b>双双出线</b>——胜者＝胜者组出线、负者＝败者组出线（谁赢只决定出线顺位，不影响晋级）。'
                        : '本场为<b>桌内决赛</b>：胜者以本桌第 1 身份出线，进入下方出线赛段。')
                    : '本场为<b>桌内决赛</b>（本桌即全部赛程）：胜者即为<b>赛事冠军</b>。'))
            : (isFinal
                ? (ev.gfReset ? '若<b>败者组冠军</b>赢下首战，双方各带一负，须加赛「决胜局」再决冠军；胜者组冠军赢下首战即夺冠。' : '败者组冠军赢下总决赛即夺冠。')
                : (br.hasFinal
                    ? '本场为<b>小组决赛</b>：胜者即该组冠军，并以小组第 1 身份出线，进入下方决赛日。'
                    : '本场为<b>小组决赛</b>（本组即全部赛程）：胜者即为<b>赛事冠军</b>。'));
        return '<div class="de-final-col"><div class="de-arrow">→</div>' + cards +
            '<div class="br-final-note">' + note + '</div></div>';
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
            '<div class="slot"><b class="tbd-txt" aria-label="待定">TBD</b></div>' +
            '<div class="slot"><b class="tbd-txt" aria-label="待定">TBD</b></div></div>';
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
            '<div class="adv-name">' + (name ? esc(name) : '<b class="tbd-txt" aria-label="待定">TBD</b>') + '</div></div>';
    }

    /* 右侧总决赛列：胜者组冠军 vs 败者组冠军（含决胜局说明） */
    function deFinal(fPh, br, ev, mByKey, idAt, plan) {
        if (!fPh.length) return '';
        var wb = championName('W', br, mByKey, plan);
        var lb = championName('L', br, mByKey, plan);
        // 计划内总决赛（首战）+ 若已触发「决胜局」则一并展示（决胜局由引擎动态追加，不在 plan 中）
        var fs = fPh.map(function (p) { return { pr: p.pr, label: p.label || '总决赛', idx: plan.indexOf(p) }; });
        br.matches.forEach(function (m) {
            if (m.pool === 'F' && (m.pr | 0) >= 2) fs.push({ pr: m.pr, label: m.label || '总决赛 · 决胜局', idx: -1 });
        });
        fs.sort(function (a, b) { return (a.pr | 0) - (b.pr | 0); });

        var cards = fs.map(function (f) {
            var m = mByKey['F#' + f.pr + '#1'];
            return renderFinalCard({
                label: (f.label || '总决赛') + ' · M' + (m ? m.id : idAt(f.idx, 1)),
                m: m,
                ev: ev,
                fallbackA: wb,
                fallbackB: lb,
                tagA: '胜者组晋级',
                tagB: '败者组晋级',
                champText: '冠军',
                gfReset: (f.pr | 0) === 1 && !!ev.gfReset
            });
        }).join('');

        var note = ev.gfReset
            ? '若<b>败者组冠军</b>赢下首战，双方各带一负，须加赛「决胜局」再决冠军；胜者组冠军赢下首战即夺冠。'
            : '败者组冠军赢下总决赛即夺冠（胜者组冠军仍只需一胜）。';
        return '<div class="de-final-col"><div class="de-arrow">→</div>' + cards +
            '<div class="br-final-note">' + note + '</div></div>';
    }

    /**
     * 决赛卡片（双败 / 分组双败共用）：展示双方、比分与胜负高亮，
     * 并在该场已决出最终结果时给出「🏆 冠军 / ✅ 出线」标识。
     * opts = { label, m, ev, fallbackA, fallbackB, tagA, tagB, champText, gfReset }
     *   champText : '冠军'（胜者即冠军）/ '出线'（胜者以小组第 1 出线）
     *   gfReset   : 该场为启用了「决胜局」的总决赛首战（首战胜者未必是冠军）
     */
    function renderFinalCard(opts) {
        var m = opts.m;
        var A = m && m.playerA, B = m && m.playerB;
        var ended = !!(m && m.winner != null);
        var ev = opts.ev || {};
        var aWin = ended && A && String(m.winner) === String(A.uid);
        var bWin = ended && B && String(m.winner) === String(B.uid);
        var slotA = A ? esc(dispName(A)) : (opts.fallbackA ? esc(opts.fallbackA) : '<b class="tbd-txt" aria-label="待定">TBD</b>');
        var slotB = B ? esc(dispName(B)) : (opts.fallbackB ? esc(opts.fallbackB) : '<b class="tbd-txt" aria-label="待定">TBD</b>');
        var sA = (m && m.scoreA != null) ? '<span class="s">' + m.scoreA + '</span>' : '';
        var sB = (m && m.scoreB != null) ? '<span class="s">' + m.scoreB + '</span>' : '';
        var stTxt = m ? esc(m.statusText || '') : '待定';
        // 「冠军」场次 = 胜者即赛事冠军（决赛日总决赛 / 单组赛事的小组决赛）；
        // 「小组冠军」场次 = 多组赛事的小组决赛，胜者只代表本组出线，不能标成赛事冠军。
        var titleMatch = opts.champText === '冠军';
        var champ = ended && titleMatch && ev.champion != null && String(ev.champion) === String(m.winner);
        var result = '';
        if (champ) {
            result = '<div class="br-final-result">🏆 冠军 · ' + esc(winnerNick(m)) + '</div>';
        } else if (ended && opts.gfReset) {
            // 启用「决胜局」的总决赛首战：首战胜者未必是冠军，须等决胜局打完
            result = '<div class="br-final-result pending">⚔ 进入「决胜局」</div>';
        } else if (ended && titleMatch) {
            // 兜底：该场胜者即赛事冠军（赛事尚未回写 champion 字段时也能显示）
            result = '<div class="br-final-result">🏆 冠军 · ' + esc(winnerNick(m)) + '</div>';
        } else if (ended) {
            // 多组赛事的小组决赛：胜者即该组冠军（并晋级决赛日）
            result = '<div class="br-final-result">🏆 ' + esc(opts.champText || '小组冠军') + ' · ' + esc(winnerNick(m)) + '</div>';
        }
        return '<div class="br-final-wrap' + (champ ? ' is-champ' : '') + '">' +
            '<span class="br-mnum">' + esc(opts.label) + '</span>' +
            '<div class="br-match">' +
            '<div class="slot fin fin-a ' + (aWin ? 'win' : (ended ? 'lose' : '')) + '"><span class="fin-tag">' + esc(opts.tagA) + '</span><b>' + slotA + '</b>' + sA + '</div>' +
            '<div class="slot fin fin-b ' + (bWin ? 'win' : (ended ? 'lose' : '')) + '"><span class="fin-tag">' + esc(opts.tagB) + '</span><b>' + slotB + '</b>' + sB + '</div>' +
            '<div class="br-status"><span class="pill ' + (ended ? (champ ? 'ok' : 'info') : 'dim') + '">' + stTxt + '</span></div>' +
            result +
            '</div></div>';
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
        if (a && String(m.winner) === String(a.uid)) return dispName(a);
        if (b && String(m.winner) === String(b.uid)) return dispName(b);
        return a ? dispName(a) : (b ? dispName(b) : '');
    }

    /* 遗留（单败仍用）：尚未产生选手的空位比赛卡 */
    function placeholderMatch() {
        return '<div class="br-match tbd">' +
            '<div class="slot"><b class="tbd-txt" aria-label="待定">TBD</b></div>' +
            '<div class="slot"><b class="tbd-txt" aria-label="待定">TBD</b></div>' +
            '<div class="br-status"><span class="pill dim">待定 · 上一阶段出结果后显示对阵</span></div></div>';
    }

    function playerSlotName(p) {
        if (!p) return '<b class="tbd-txt" aria-label="待定">TBD</b>';
        return esc(dispName(p));   // 只显示战网 ID
    }

    function bracketMatch(m) {
        var a = m.playerA, b = m.playerB;
        var statusTxt = esc(m.statusText || '');
        var note = m.note ? '<span title="' + esc(m.note) + '">⚑</span>' : '';
        var left, right;

        if (m.status === 'bye') {
            /* 轮空场次：晋级者可能在 A 位，也可能在 B 位 ——
               「单场作废 / 换人」产生的轮空会把留下的选手放在 B 位，只认 A 位就会把名字显示成 TBD。 */
            var advSlot = '<div class="slot win bye"><b>' + playerSlotName(a || b) +
                '</b><span class="badge info" style="padding:1px 8px;font-size:11px">轮空晋级</span></div>';
            var emptySlot = '<div class="slot lose"><b style="color:var(--text-muted)">—</b></div>';
            left  = a ? advSlot : emptySlot;
            right = b ? advSlot : emptySlot;
        } else {
            var aWin = m.winner != null && String(m.winner) === String(a && a.uid);
            var bWin = m.winner != null && String(m.winner) === String(b && b.uid);
            var aScore = m.scoreA != null ? m.scoreA : '';
            var bScore = m.scoreB != null ? m.scoreB : '';
            left = '<div class="slot ' + (a ? (aWin ? 'win' : (m.winner ? 'lose' : '')) : '') + '">' +
                '<b>' + playerSlotName(a) + '</b>' + (aScore !== '' ? '<span class="s">' + aScore + '</span>' : '') +
                banSlotTag(m, 'a') + '</div>';
            right = '<div class="slot ' + (b ? (bWin ? 'win' : (m.winner ? 'lose' : '')) : '') + '">' +
                '<b>' + playerSlotName(b) + '</b>' + (bScore !== '' ? '<span class="s">' + bScore + '</span>' : '') +
                banSlotTag(m, 'b') + '</div>';
        }
        var stCls = m.status === 'confirmed' ? 'ok' : m.status === 'disputed' ? 'no' : m.status === 'bye' ? 'info' : 'dim';
        var st = '<span class="pill ' + stCls + '" style="font-size:11px;padding:0 8px">' + statusTxt + '</span>';
        return '<div class="br-match" data-mid="' + m.id + '">' + left + right +
            '<div class="br-status"><span>' + st + '</span><span>' + note + '</span>' + banPendHint(m) + '</div></div>';
    }

    /* ============ 参赛选手 ============ */
    function playerCard(p, sub) {
        return '<div class="tg-player' + (sub ? ' sub' : '') + '"><b>' + crownHtml(p.uid) + esc(p.nick) + '</b>' +
            '<small>报名号 #' + p.uid + '</small>' +
            '<span class="bt">' + esc(p.battletag) + '</span></div>';
    }
    function moreBtn(id, expanded, total, unit) {
        return '<div class="tg-more"><button type="button" class="admin-btn ghost" id="' + id + '">' +
            (expanded ? '收起 ▲' : '展开全部 ▼（共 ' + total + ' ' + (unit || '人') + '）') + '</button></div>';
    }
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
        var vs = teamsCfg();

        /* —— 双战队阵营战：按阵营分列展示，强化对抗感 —— */
        if (vs.length >= 2) {
            var groups = { A: [], B: [], none: [] };
            approved.forEach(function (p) {
                var k = (p.team === 'A' || p.team === 'B') ? p.team : 'none';
                groups[k].push(p);
            });
            var h = '<p style="color:var(--text-muted);font-size:.85rem;margin-bottom:10px">已确认参赛 <b style="color:var(--gold)">'
                + approved.length + '</b> 人'
                + (subLimit > 0 ? ('（替补席 ' + subs.length + ' / ' + subLimit + '）') : '') + '</p>';
            h += '<div class="tg-roster">' + vs.map(function (t, i) {
                var list = groups[t.key] || [];
                var show = uiExpand.players ? list : list.slice(0, PLAYER_SHOW);
                return '<div class="tg-roster-col ' + (i === 0 ? 'a' : 'b') + '">' +
                    '<div class="tg-roster-head">' +
                    (t.logo ? '<img class="tg-roster-logo" src="' + esc(t.logo) + '" alt="' + esc(t.name) + '" loading="lazy">' : '') +
                    '<div class="tg-roster-info"><div class="tg-roster-name">' + esc(t.name) + '</div>' +
                    '<div class="tg-roster-cnt">已报名 <b>' + list.length + '</b> 人</div></div>' +
                    '</div>' +
                    (show.length
                        ? '<div class="tg-player-grid">' + show.map(function (p) { return playerCard(p, false); }).join('') + '</div>'
                        : '<div class="br-empty" style="padding:14px">该阵营暂无选手</div>') +
                    '</div>';
            }).join('') + '</div>';
            var maxLen = Math.max((groups.A || []).length, (groups.B || []).length);
            if (maxLen > PLAYER_SHOW) h += moreBtn('pl-more', uiExpand.players, maxLen, '人');
            if (groups.none.length) {
                h += '<p style="color:var(--text-muted);font-size:.85rem;margin:16px 0 4px">未选择战队 ' + groups.none.length
                    + ' 人（请提醒他们修改报名并选择阵营）</p>';
                var nShow = uiExpand.players ? groups.none : groups.none.slice(0, PLAYER_SHOW);
                h += '<div class="tg-player-grid">' + nShow.map(function (p) { return playerCard(p, false); }).join('') + '</div>';
            }
            if (subLimit > 0) {
                h += '<p style="color:var(--text-muted);font-size:.85rem;margin:16px 0 4px">🪑 替补席 ' + subs.length + ' / ' + subLimit
                    + '（正选有人缺席时，由主办方安排顶替上场）</p>';
                var sShow2 = uiExpand.subs ? subs : subs.slice(0, SUB_SHOW);
                h += sShow2.length
                    ? '<div class="tg-player-grid">' + sShow2.map(function (p) { return playerCard(p, true); }).join('') + '</div>'
                    : '<div class="br-empty" style="padding:14px">替补席暂空</div>';
                if (subs.length > SUB_SHOW) h += moreBtn('sub-more', uiExpand.subs, subs.length, '席');
            }
            box.innerHTML = h;
            var pm2 = qs('#pl-more', box);
            if (pm2) pm2.addEventListener('click', function () { uiExpand.players = !uiExpand.players; renderPlayers(); });
            var sm2 = qs('#sub-more', box);
            if (sm2) sm2.addEventListener('click', function () { uiExpand.subs = !uiExpand.subs; renderPlayers(); });
            return;
        }

        var h = '<p style="color:var(--text-muted);font-size:.85rem;margin-bottom:4px">已确认参赛 ' + approved.length + ' 人'
            + (subLimit > 0 ? ('（替补席 ' + subs.length + ' / ' + subLimit + '）') : '') + '</p>';
        var pShow = uiExpand.players ? approved : approved.slice(0, PLAYER_SHOW);
        h += '<div class="tg-player-grid">' + pShow.map(function (p) { return playerCard(p, false); }).join('') + '</div>';
        if (approved.length > PLAYER_SHOW) h += moreBtn('pl-more', uiExpand.players, approved.length, '人');
        // 替补席（正选缺席时由主办方安排顶替）
        if (subLimit > 0) {
            h += '<p style="color:var(--text-muted);font-size:.85rem;margin:16px 0 4px">🪑 替补席 ' + subs.length + ' / ' + subLimit
                + '（正选有人缺席时，由主办方安排顶替上场）</p>';
            var sShow = uiExpand.subs ? subs : subs.slice(0, SUB_SHOW);
            h += sShow.length
                ? '<div class="tg-player-grid">' + sShow.map(function (p) { return playerCard(p, true); }).join('') + '</div>'
                : '<div class="br-empty" style="padding:14px">替补席暂空</div>';
            if (subs.length > SUB_SHOW) h += moreBtn('sub-more', uiExpand.subs, subs.length, '席');
        }
        box.innerHTML = h;
        var pm = qs('#pl-more', box);
        if (pm) pm.addEventListener('click', function () { uiExpand.players = !uiExpand.players; renderPlayers(); });
        var sm = qs('#sub-more', box);
        if (sm) sm.addEventListener('click', function () { uiExpand.subs = !uiExpand.subs; renderPlayers(); });
    }

    /* ============ 赛事手册 ============ */
    // 圆桌赛：三段（预选 / 圆桌 / 出线）中任一段开了 Ban
    function rtHasBan(rt) {
        rt = rt || {};
        return !!(rt.prelim && rt.prelim.rule && rt.prelim.rule.ban)
            || !!(rt.table && rt.table.ban)
            || !!(rt.final && rt.final.ban);
    }
    // 圆桌赛出线赛段名称（8 人 → 八强）
    function rtFinalName(ev) {
        var rt = ev.roundtable || {};
        var n = (rt.tables || 4) * (rt.qualify === 1 ? 1 : 2);
        if (n <= 2) return '决赛';
        if (n <= 4) return '四强';
        if (n <= 8) return '八强';
        if (n <= 16) return '十六强';
        return '出线赛段';
    }
    // 是否配置了职业 Ban（分轮表里任一 Ban 勾选，或全局开启）
    function eventHasBan(ev) {
        if (ev.format === 'roundtable') {   // 圆桌赛：按三段赛制各自的 Ban 开关判定
            return rtHasBan(ev.roundtable);
        }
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
        if (ev.format === 'roundtable') {   // 圆桌赛：按赛段而非轮次描述
            var rt = ev.roundtable || {};
            var on = [];
            if (rt.prelim && rt.prelim.enabled && rt.prelim.rule && rt.prelim.rule.ban) on.push('预选赛段');
            if (rt.table && rt.table.ban) on.push('圆桌段');
            if (rt.final && rt.final.ban) on.push(rtFinalName(ev) + '起');
            return on.join('、');
        }
        var parts = banSegs(ev).map(segRangeText);
        if (parts.length) return parts.join('、');
        var start = ev.banStartRound || 1;
        return (ev.banEnabled && start > 1) ? ('第 ' + start + ' 轮起') : '';
    }
    // 职业 Ban 规则说明：按「分轮表启用段 / 全局开启」动态生成描述
    function banRuleDesc(ev, html) {
        var banTxt = (html ? '<b style="color:var(--gold)">禁用对方 1 个职业</b>' : '禁用对方 1 个职业');
        if (ev.format === 'roundtable') {
            var rt = ev.roundtable || {};
            var on = [];
            if (rt.prelim && rt.prelim.enabled && rt.prelim.rule && rt.prelim.rule.ban) on.push('预选赛段');
            if (rt.table && rt.table.ban) on.push('圆桌段（桌内全部对局）');
            if (rt.final && rt.final.ban) on.push('出线赛段（' + rtFinalName(ev) + '起）');
            if (!on.length) return '本赛事未启用职业 Ban';
            return '以下赛段启用（' + on.join('、') + '）：双方在开赛前各自从炉石 11 个职业中' + banTxt +
                '；提交后锁定，双方都提交后互相公开。未完成 Ban 的场次无法上报比分。';
        }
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
        var isRt2 = ev.format === 'roundtable';
        var rt2 = ev.roundtable || {};
        function rtRuleTxt(r) {
            r = r || {};
            return 'BO' + (r.bo || 3) + ((r.mode && r.mode !== 'free') ? '·' + (r.cc || 4) + '职业' : '') + (r.ban ? '＋Ban' : '');
        }
        var elimName = isDouble ? '双败淘汰' : (isGrouped ? '分组双败' : (isRt2 ? '圆桌赛制' : '单败淘汰'));
        var formatTxt = ev.roundsBrief
            ? ('炉石传说 · 标准模式 · 分轮赛制（' + ev.roundsBrief + '）' + elimName + '制')
            : ('炉石传说 · 标准模式 · ' + modeName + ' ' + elimName + '制');
        if (isGrouped) formatTxt = '炉石传说 · 标准模式 · 分组双败制（选手分成若干小组，小组双败出线 → 决赛日双败决冠军）';
        if (isRt2) formatTxt = '炉石传说 · 标准模式 · 圆桌赛制（'
            + ((rt2.prelim && rt2.prelim.enabled) ? '预选赛段单败筛到 ' + ((rt2.prelim || {}).toSize || 32) + ' 强 → ' : '')
            + '分 ' + (rt2.tables || 4) + ' 桌同步打桌内双败，每桌出线 '
            + ((rt2.qualify === 1) ? '1' : '2') + ' 人 → ' + rtFinalName(ev) + '赛段单败决冠军）';
        h += '<table><tbody>' +
            '<tr><th style="width:110px">主办方</th><td>' + esc(ev.organizer || '—') + (ev.contact ? '（联系：' + esc(ev.contact) + '）' : '') + '</td></tr>' +
            '<tr><th>比赛模式</th><td>' + esc(formatTxt) + '</td></tr>' +
            '<tr><th>单场赛制</th><td>' + (isGrouped
                ? '小组赛：胜者组 BO3 / 败者组 BO1 / 小组决赛 BO5；决赛日：双败 BO5、总决赛 BO7'
                : (isRt2
                    ? ((rt2.prelim && rt2.prelim.enabled) ? '预选赛段：' + esc(rtRuleTxt((rt2.prelim || {}).rule)) + '；' : '')
                      + '圆桌段（桌内全部对局）：' + esc(rtRuleTxt(rt2.table)) + '；' + esc(rtFinalName(ev))
                      + '赛段（单败）：' + esc(rtRuleTxt(rt2.final))
                    : esc(ev.bestOfText || ('BO' + ev.bestOf)) + '，每场先到对应胜场数者晋级')) + '（对阵卡片上标注了该场 BO）</td></tr>' +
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
            } else if (isRt2) {
                var q = (rt2.qualify === 1 ? 1 : 2);
                var pe = rt2.prelim || {};
                var inTable = pe.enabled ? (pe.toSize || 32) : 0;
                if (pe.enabled) {
                    li.push('<li><b>① 预选赛段</b>：报名截止后系统随机抽签铺进签位表（按报名人数取 2 的幂，'
                        + '人数不满签位的首轮<b>轮空自动晋级</b>），单败打到只剩 <b>' + inTable + ' 强</b>，赛制 <b>'
                        + esc(rtRuleTxt(pe.rule)) + '</b>；报名不足 ' + inTable + ' 人时本段自动跳过。</li>');
                }
                li.push('<li>' + (pe.enabled ? '<b>② 圆桌段</b>：' + inTable + ' 强' : '对阵：报名截止后系统随机抽签，把选手分成 ' + (rt2.tables || 4) + ' 桌')
                    + (pe.enabled ? '自动随机分成 ' + (rt2.tables || 4) + ' 桌（32 强即 A/B/C/D 四桌、每桌 8 人）' : '（32 人即 A/B/C/D 四桌、每桌 8 人）')
                    + '；<b>各桌同步开赛</b>。</li>');
                li.push('<li>桌内赛：每桌内部为<b>双败</b>，全部对局统一 <b>' + esc(rtRuleTxt(rt2.table)) + '</b>；胜者组冠军与败者组冠军会师<b>桌内决赛</b>。</li>');
                li.push('<li>出线：' + (q >= 2
                    ? '桌内决赛的两人<b>双双出线</b>——胜者＝胜者组出线、负者＝败者组出线（谁赢只决定出线顺位，不影响晋级资格，因此桌内决赛一场定胜负、无需决胜局）。'
                    : '桌内决赛的<b>胜者出线</b>（每桌 1 人）。') + '</li>');
                li.push('<li>' + esc(rtFinalName(ev)) + '赛段：' + ((rt2.tables || 4) * q) + ' 名出线者进行<b>单败淘汰</b>，赛制 <b>'
                    + esc(rtRuleTxt(rt2.final)) + '</b>；首轮按「第 i 桌胜者组出线 × 第 i+1 桌败者组出线」交叉配对，避免同桌重逢。最后一场胜者即冠军。</li>');
                li.push('<li>赛制：系统在每阶段全部出结果后自动开启下一阶段 / 出线赛段，无需手动干预。</li>');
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

    /* ============ 奖池 / 赏金榜 ============ */
    function renderPool() {
        var sec = $('pool-area');
        if (!sec) return;
        var bo = state.bounty;
        if (!bo || !bo.enabled) { sec.hidden = true; return; }
        sec.hidden = false;
        var box = $('pool-box');
        if (!box) return;
        /* 规则说明：门槛卡的是「败者能留下的那部分」，不是赏金总额 —— 写清楚，免得被读成「赏金满 ¥5 就能提」 */
        var boPct = Number(bo.loserKeepPct) || 0;
        var boMin = Number(bo.minPayout) || 0;
        var exTxt = '';
        if (bo.mode !== 'fixed' && boMin > 0 && boPct > 0) {
            var needBounty = Math.ceil(boMin * 100 / boPct);          // 赏金到这个数，留下的部分刚好够门槛
            var lowBounty = Math.max(1, needBounty - 4);              // 稍微低一点就不够
            var fmt = function (n) { return String(Math.round(n * 100) / 100); };
            exTxt = '例：赏金 ¥' + needBounty + ' → 败者留 ¥' + fmt(needBounty * boPct / 100) + '（够 ¥' + boMin + '，可提现）；' +
                '赏金 ¥' + lowBounty + ' → 只留 ¥' + fmt(lowBounty * boPct / 100) + '（不到 ¥' + boMin + '，该场全额归胜者）';
        }
        var quitTxt = Number(bo.quitKeepPct) > 0
            ? '弃权 / 离场者保留当前赏金的 ' + bo.quitKeepPct + '%'
            : '弃权 / 离场不保留赏金（赏金全额归对手）';
        var ruleTxt = bo.mode === 'fixed'
            ? '每胜一场 +¥' + esc(bo.perWin) + '（赏金不因输赢转移）'
            : '败者可留下当前赏金的 <b>' + bo.loserKeepPct + '%</b> 提现（<b>门槛算的是「留下的这部分」</b>：' +
              '这部分满 ¥' + boMin + ' 才发放；算出来不足 ¥' + boMin + ' 时，该场一分不发、赏金<b>全额归胜者</b>） · 其余归胜者';
        var h = '<div class="pool-hero">' +
            '<div class="pool-amount"><small>当前总奖池</small><b>¥' + esc(bo.pool) + '</b></div>' +
            '<div class="pool-split">' +
            '<span>报名赏金 ¥' + esc(bo.entryBounty) + '（' + bo.entryCount + ' 人）</span>' +
            '<span>资金赞助 ¥' + esc(bo.sponsor) + '</span>' +
            (Number(bo.likeTop) > 0 ? '<span>点赞联动追加 ¥' + esc(bo.likeTop) + '</span>' : '') +
            '</div></div>';

        // 点赞联动声明
        if (bo.likeCount > 0) {
            h += '<div class="pool-like">🎉 本奖池金额与 B 站视频点赞数保持一致：当前点赞 <b>' + bo.likeCount + '</b>，点赞越多奖池越大！' +
                (bo.likeUrl ? ' <a href="' + esc(bo.likeUrl) + '" target="_blank" rel="noopener noreferrer">去 B 站点赞 →</a>' : '') +
                '</div>';
        }

        h += '<div class="panel" style="margin-top:10px"><h4 style="margin:0 0 6px">赏金榜</h4>' +
            '<p class="tg-hint" style="margin-bottom:10px">规则：奖池按参赛人数均分为每人初始赏金 · ' + ruleTxt + ' · ' + quitTxt +
            (exTxt ? '<br><span style="opacity:.85">' + exTxt + '</span>' : '') + '</p>';
        if (bo.board && bo.board.length) {
            var bShow = uiExpand.bounty ? bo.board : bo.board.slice(0, BOUNTY_SHOW);
            h += '<div class="tg-sponsor-grid">' + bShow.map(function (b, i) {
                return '<div class="tg-sponsor-card pool-card">' +
                    '<div class="tg-sponsor-head"><span class="pool-rank' + (i < 3 ? ' top' + (i + 1) : '') + '">' + (i + 1) + '</span><b>' + esc(b.nick) + '</b></div>' +
                    '<div class="amt">¥' + esc(b.bounty) + '</div>' +
                    (b.quit ? '<small class="pill no">已离场 · 保留 ' + bo.quitKeepPct + '%</small>'
                            : (b.eliminated ? '<small class="pill dim">已出局' + (Number(b.payout) > 0 ? ' · 可提现 ¥' + esc(b.payout) : '') + '</small>' : '')) +
                    '</div>';
            }).join('') + '</div>';
            if (bo.board.length > BOUNTY_SHOW) h += moreBtn('bo-more', uiExpand.bounty, bo.board.length, '人');
        } else {
            h += '<p class="tg-hint">开赛后随赛果自动更新。</p>';
        }
        h += '</div>';

        // 败者提现名单（待发放）
        if (bo.payouts && bo.payouts.length) {
            h += '<div class="panel" style="margin-top:10px"><h4 style="margin:0 0 6px">败者提现名单 · 待主办方发放</h4>' +
                '<p class="tg-hint" style="margin-bottom:10px">应发放合计 <b style="color:var(--gold)">¥' + esc(bo.payoutTotal) + '</b>，共 ' + bo.payouts.length +
                ' 人（每笔提现金额需满 ¥' + esc(bo.minPayout) + '）。请名单内选手联系主办方提交收款方式。</p>' +
                '<div class="tg-sponsor-grid">' + bo.payouts.map(function (p) {
                    return '<div class="tg-sponsor-card"><div class="tg-sponsor-head"><b>' + esc(p.nick) + '</b></div><div class="amt">¥' + esc(p.amount) + '</div></div>';
                }).join('') + '</div></div>';
        }

        // 我的提现（已出局且有可提现金额）
        var po = state.payout || {};
        if (po.open && po.login) {
            if (po.request) {
                var pst = po.request.status === 'paid'
                    ? '<span class="pill ok">已打款</span>'
                    : '<span class="pill wait">待主办方打款</span>';
                h += '<div class="panel" style="margin-top:10px"><h4 style="margin:0 0 6px">我的提现</h4>' +
                    '<p class="tg-hint">已登记 <b style="color:var(--gold)">¥' + esc(po.request.amount) + '</b> · ' +
                    esc(po.request.methodLabel) + (po.request.account ? ' · ' + esc(po.request.account) : '') + ' ' + pst +
                    ' <small>提交于 ' + esc(po.request.time) + '</small></p>' +
                    (po.request.status !== 'paid'
                        ? '<div class="admin-actions" style="margin:0"><button type="button" class="admin-btn" id="po-edit">修改收款信息</button>' +
                          '<button type="button" class="admin-btn danger" id="po-cancel">撤回登记</button></div>'
                        : '') +
                    '</div>';
            } else if (po.eligible) {
                h += '<div class="panel" style="margin-top:10px"><h4 style="margin:0 0 6px">我的提现</h4>' +
                    '<p class="tg-hint">你在本场已出局，可提现 <b style="color:var(--gold)">¥' + esc(po.amount) + '</b>（已满足 ¥' +
                    esc(po.minPayout) + ' 提现门槛）。请登记收款方式，主办方核对后统一打款。</p>' +
                    '<div class="admin-actions" style="margin:0"><button type="button" class="admin-btn primary" id="po-open">💰 登记提现</button></div></div>';
            }
        }
        box.innerHTML = h;
        box.onclick = function (e) {
            var t = (e.target && e.target.closest) ? e.target.closest('#po-open,#po-edit,#po-cancel,#bo-more') : null;
            if (!t) return;
            if (t.id === 'po-cancel') cancelPayout();
            else if (t.id === 'bo-more') { uiExpand.bounty = !uiExpand.bounty; renderPool(); }
            else openPayoutModal();
        };
    }

    /* ---------- 败者提现登记 ---------- */
    var payoutImg = null, payoutClearImg = false;
    function openPayoutModal() {
        var po = state.payout || {};
        var amt = po.amount || (po.request && po.request.amount) || '0';
        $('po-hint').textContent = '你在本场已出局，可提现 ¥' + amt + '。请填写收款方式，主办方核对后统一打款。';
        $('po-method').value = (po.request && po.request.method) || 'wx';
        $('po-account').value = (po.request && po.request.account) || '';
        $('po-note').value = (po.request && po.request.note) || '';
        payoutImg = null; payoutClearImg = false;
        $('po-prev').innerHTML = '<span class="pill dim">未上传</span>';
        $('po-img-clear').hidden = true;
        qs('#po-msg').textContent = '';
        $('payout-modal').hidden = false;
    }
    function pickPayoutImg(e) {
        var f = e.target.files && e.target.files[0];
        e.target.value = '';
        if (!f) return;
        if (!/^image\/(png|jpeg|webp)$/i.test(f.type)) { toast('仅支持 PNG / JPG / WebP 图片', true); return; }
        if (f.size > 2.5 * 1024 * 1024) { toast('图片超过 2.5MB，请压缩后重试', true); return; }
        var rd = new FileReader();
        rd.onload = function () {
            payoutImg = rd.result; payoutClearImg = false;
            $('po-prev').innerHTML = '<img src="' + rd.result + '">';
            $('po-img-clear').hidden = false;
        };
        rd.readAsDataURL(f);
    }
    function submitPayout() {
        var msg = qs('#po-msg');
        var body = {
            method: qs('#po-method').value,
            account: qs('#po-account').value.trim(),
            note: qs('#po-note').value.trim()
        };
        if (!body.account && !payoutImg) { msg.textContent = '请填写收款账号或上传收款码'; return; }
        if (payoutImg) body.imgData = payoutImg;
        else if (payoutClearImg) body.clearImg = true;
        var btn = qs('#po-submit');
        btn.disabled = true;
        msg.textContent = '正在提交…';
        api('payout_submit', { method: 'POST', body: body })
            .then(function (j) { toast(j.message); $('payout-modal').hidden = true; return loadState(); })
            .then(renderAll)
            .catch(function (e) { msg.textContent = e.message; btn.disabled = false; });
    }
    function cancelPayout() {
        if (!window.confirm('确定撤回提现登记吗？撤回后可重新填写。')) return;
        api('payout_cancel', { method: 'POST', body: {} })
            .then(function (j) { toast(j.message); return loadState(); })
            .then(renderAll)
            .catch(function (e) { toast(e.message, true); });
    }
    function bindPayout() {
        if (!$('payout-modal')) return;
        qsa('[data-close="payout-modal"]').forEach(function (el) {
            el.addEventListener('click', function () { $('payout-modal').hidden = true; });
        });
        qs('#po-img-pick').addEventListener('click', function () { qs('#po-img-input').click(); });
        qs('#po-img-input').addEventListener('change', pickPayoutImg);
        qs('#po-img-clear').addEventListener('click', function () {
            payoutImg = null; payoutClearImg = true;
            $('po-prev').innerHTML = '<span class="pill dim">已移除，保存后生效</span>';
            $('po-img-clear').hidden = true;
        });
        qs('#po-submit').addEventListener('click', submitPayout);
    }

    /* ============ 赞助支持 ============ */
    function sponsorQrUrl(f) {
        return API + '?action=sponsor_media&file=' + encodeURIComponent(f);
    }
    function sponsorGiftUrl(f) {
        return API + '?action=sponsor_gift_media&file=' + encodeURIComponent(f);
    }
    var SPONSOR_LEVEL_NAME = { bronze: '青铜赞助', silver: '白银赞助', gold: '黄金赞助', diamond: '钻石赞助' };
    function sponsorLevelName(l) { return SPONSOR_LEVEL_NAME[l] || '爱心赞助'; }
    var SPONSOR_LEVEL_SHORT = { bronze: '铜', silver: '银', gold: '金', diamond: '钻' };
    function sponsorLevelShort(l) { return SPONSOR_LEVEL_SHORT[l] || '♥'; }
    // 赞助人头像：有上传图则用图，否则用昵称首字生成彩色头像（无需配置即可更直观）
    function sponsorAvatar(name, img) {
        if (img) return '<img class="sponsor-avatar" src="' + sponsorGiftUrl(img) + '" alt="' + esc(name || '赞助人') + '头像" loading="lazy">';
        var s = String(name || '♥').trim();
        var ch = s ? s.charAt(0) : '♥';
        var hue = 0;
        for (var i = 0; i < s.length; i++) hue = (hue * 31 + s.charCodeAt(i)) % 360;
        return '<span class="sponsor-avatar fallback" style="background:hsl(' + hue + ',45%,38%)" aria-hidden="true">' + esc(ch) + '</span>';
    }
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
        var wall = (sp.wallOpen && sp.wall) ? sp.wall : [];
        // 仅开启资金赞助、或仅有礼品榜时都展示该板块
        if (!sp.open && !wall.length) { sec.hidden = true; return; }
        sec.hidden = false;
        var box = $('sponsor-box');
        if (!box) return;
        var hasMoney = !!(sp.recipients && sp.recipients.length);
        var h = '<div class="panel">' +
            '<div class="tg-admin-top" style="align-items:flex-start;gap:16px">' +
            '<div style="min-width:0">' +
            (sp.notice
                ? '<p style="font-size:.92rem;color:var(--text-muted);line-height:1.9">' + nl2br(sp.notice) + '</p>'
                : '<p style="font-size:.92rem;color:var(--text-muted);line-height:1.9">本次赛事接受自愿赞助：资金将用于赛事组织与奖金池，也欢迎赞助实物礼品（周边 / 礼盒等）。<br>资金赞助请扫描收款码转账并在此登记，主办方核对到账后即展示到下方赞助榜。</p>') +
            (hasMoney ? '<p class="tg-hint" style="margin-top:6px">金额自愿（最低 ¥' + sp.min + ' 起）· 微信 / 支付宝均可 · 到账后公示</p>' : '') +
            '</div>' +
            (hasMoney ? '<button type="button" class="admin-btn primary" id="sp-btn-donate">❤ 我要赞助</button>' : '') +
            '</div></div>';

        // 收款码直接展示（方便扫码赞助）
        if (hasMoney) {
            var qrs = '';
            sp.recipients.forEach(function (r) {
                if (r.wxQr) qrs += '<div class="qr-item"><img class="tg-qr-img" src="' + sponsorQrUrl(r.wxQr) + '" alt="' + esc(r.name) + ' 微信收款码" title="点击可放大"><small>' + esc(r.name) + ' · 微信</small></div>';
                if (r.aliQr) qrs += '<div class="qr-item"><img class="tg-qr-img" src="' + sponsorQrUrl(r.aliQr) + '" alt="' + esc(r.name) + ' 支付宝收款码" title="点击可放大"><small>' + esc(r.name) + ' · 支付宝</small></div>';
            });
            h += '<div class="panel" style="margin-top:10px"><h4 style="margin:0 0 8px">扫码赞助 · 收款码</h4>' +
                (qrs ? '<div class="tg-qr-inline">' + qrs + '</div>' : '<p class="tg-hint">收款人尚未上传收款码。</p>') +
                '<p class="tg-hint" style="margin-top:8px">扫码转账后，点击上方「❤ 我要赞助」登记金额与留言，主办方核对到账后公示到赞助榜。</p></div>';
        } else if (sp.open) {
            h += '<div class="panel" style="margin-top:10px"><p class="tg-hint">本场暂未配置收款码（主办方可在后台「赞助 / 收款 → 收款人管理」添加并上传收款码）。</p></div>';
        }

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

        if (wall.length) {
            var moneyCnt = sp.moneyCount || 0, itemCnt = sp.itemCount || 0;
            var sumTxt = '共 ' + moneyCnt + ' 笔资金' + (Number(sp.totalMoney) > 0 ? '（¥' + esc(sp.totalMoney) + '）' : '') +
                (itemCnt ? ' · ' + itemCnt + ' 件礼品' : '') + '，感恩每一份心意';
            h += '<div class="panel" style="margin-top:10px"><h4 style="margin:0 0 4px">赞助榜 · 感谢以下支持</h4>' +
                '<p class="tg-hint" style="margin-bottom:10px">' + sumTxt + '</p>' +
                '<div class="tg-sponsor-grid">' + wall.map(function (w) {
                    if (w.type === 'item') {
                        return '<div class="tg-sponsor-card gift">' +
                            (w.img ? '<img class="gift-img" src="' + sponsorGiftUrl(w.img) + '" alt="' + esc(w.itemName || '赞助礼品') + '" loading="lazy">' : '') +
                            '<div class="tg-sponsor-head">' + sponsorAvatar(w.nick, w.avatar) +
                            '<b>' + esc(w.nick) + '</b><span class="sponsor-gift-badge" role="img" aria-label="礼品赞助">🎁</span></div>' +
                            (w.itemName ? '<div class="gift-name">' + esc(w.itemName) + (w.qty > 1 ? ' ×' + w.qty : '') + '</div>' : '') +
                            (w.itemDesc ? '<p class="note">' + esc(w.itemDesc) + '</p>' : '') +
                            '<small>实物礼品 · ' + esc(w.time) + '</small></div>';
                    }
                    return '<div class="tg-sponsor-card">' +
                        '<div class="tg-sponsor-head">' + sponsorAvatar(w.nick, w.avatar) +
                        (w.level
                            ? '<span class="sponsor-badge lv-' + w.level + '" role="img" aria-label="' + sponsorLevelName(w.level) + '" title="' + sponsorLevelName(w.level) + ' · 按累计赞助金额评级">' + sponsorLevelShort(w.level) + '</span>'
                            : '<span class="sponsor-heart">♥</span>') +
                        '<b>' + esc(w.nick) + '</b>' +
                        '</div>' +
                        '<div class="amt">¥' + esc(w.amount) + '</div>' +
                        (w.note ? '<p class="note">“' + esc(w.note) + '”</p>' : '') +
                        '<small>' + esc(w.time) + '</small></div>';
                }).join('') + '</div></div>';
        }
        box.innerHTML = h;

        var donateBtn = qs('#sp-btn-donate', box);
        if (donateBtn) donateBtn.addEventListener('click', function () {
            if (!state.login) { toast('请先登录后再赞助（便于在赞助榜展示你的昵称）', true); return; }
            openSponsorModal();
        });
    }

    function openSponsorModal() {
        var sp = state.sponsor;
        $('sp-hint').textContent = '感谢你对「' + state.event.name + '」的支持。请选择收款人并扫码转账（金额 ¥' + sp.min + ' 起），提交后待主办方核对到账。';
        qs('#sp-msg').textContent = '';
        qs('#sp-amount').value = '';
        qs('#sp-note').value = '';
        var proofEl = qs('#sp-proof'); if (proofEl) proofEl.value = '';   // 旧版凭证字段：当前弹窗已移除，容错处理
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
        return { bilibili: '📺', douyin: '🎵', huya: '🐯', douyu: '🐠',
                 netease: '📰', wechat: '💬', weibo: '🌐', other: '🔗' }[p] || '🔗';
    }

    /* ---------- 赛事宣传 / 媒体报道（event.json 的 promos，主办方配置） ---------- */
    function renderPromos() {
        var area = $('promos-area'), box = $('promos-box');
        if (!area || !box) return;   // 仅赛事详情页包含该板块
        var list = (state.event && state.event.promos) || [];
        if (!list.length) { area.hidden = true; return; }
        area.hidden = false;
        var h = '<div class="stream-list">';
        list.forEach(function (p) {
            h += '<a class="stream-item" href="' + esc(p.url) + '" target="_blank" rel="noopener noreferrer">' +
                '<span class="stm-ico">' + streamPlatformIcon(p.platform) + '</span>' +
                '<span class="stm-info"><b>' + esc(p.name) + '</b>' +
                (p.desc ? '<span class="stm-desc">' + esc(p.desc) + '</span>' : '') +
                '<small>' + esc(p.platformName) + ' · 点击查看</small></span>' +
                '<span class="stm-go">→</span></a>';
        });
        box.innerHTML = h + '</div>';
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
    /* 单场预估时长（分钟） */
    var SC_BO_MIN = { 1: 20, 3: 40, 5: 70, 7: 90 };
    /* 每天统一开赛时间 */
    var SC_START_H = 18, SC_START_M = 30;

    function scheduleDuration(bo) { return SC_BO_MIN[bo] || SC_BO_MIN[3]; }
    function scBoText() {
        return Object.keys(SC_BO_MIN).map(function (b) { return 'BO' + b + '≈' + SC_BO_MIN[b]; }).join(' / ');
    }

    function parseEventKick(ev) {
        var k = ev && ev.kickoff;
        if (!k) return null;
        var m = String(k).match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T]+(\d{1,2}):(\d{2}))?/);
        if (!m) return null;
        var d = new Date(+m[1], +m[2] - 1, +m[3], SC_START_H, SC_START_M, 0, 0);
        return isNaN(d.getTime()) ? null : d;
    }
    function scDateKey(d) { return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); }
    function scCleanLabel(l) {
        return String(l || '').replace(/^(A组|B组|C组|D组|G\d+组|决赛日)\s*·\s*/, '');
    }
    function scPad(n) { return n < 10 ? '0' + n : '' + n; }
    function scFmt(mins) {
        var h = Math.floor(mins / 60), m = mins % 60;
        return (h >= 24 ? '次日' + scPad(h - 24) : scPad(h)) + ':' + scPad(m);
    }

    /**
     * 按后端同款规则推导某赛区每一格对阵的“来处”：
     * 已生成的场次显示真实选手；未生成的用来源占位，如「M1胜者」「M3败者」。
     * 返回按计划顺序排列的 [{a,b,mid,bo,label}]（轮空自动跳过）。
     */
    function buildScheduleMatches(key, br, mByKey) {
        var plan = br.plan || [];
        var cum = [], acc = 0;
        plan.forEach(function (p) { cum.push(acc); acc += (p.cards || 0); });
        var idxOf = {};
        plan.forEach(function (p, i) { idxOf[p.sec + '|' + p.pool + '#' + p.pr] = i; });

        function midOf(ph, pos) { return (cum[idxOf[ph.sec + '|' + ph.pool + '#' + ph.pr]] || 0) + pos; }
        function realM(ph, pos) { return mByKey[key + '|' + ph.pool + '#' + ph.pr + '#' + pos] || null; }

        var W = {}, L = {}, F = null;
        var out = [];

        function mk(ph, pos, aTxt, bTxt, m) {
            var a = (m && m.playerA) ? dispName(m.playerA) : aTxt;
            var b = (m && m.playerB) ? dispName(m.playerB) : bTxt;
            var win = '', lose = '';
            if (m && (m.status === 'confirmed' || m.status === 'bye')) {
                var w = (m.winner != null && m.playerA && String(m.winner) === String(m.playerA.uid)) ? m.playerA : m.playerB;
                win = w ? dispName(w) : '';
                lose = (w === m.playerA) ? (m.playerB ? dispName(m.playerB) : '') : (m.playerA ? dispName(m.playerA) : '');
            }
            return { ph: ph, pos: pos, mid: m ? m.id : midOf(ph, pos), bo: parseInt((m && (m.bo || m.bestOf)) || ph.bo || 3, 10),
                     label: ph.label || '', a: a, b: b, winName: win, loseName: lose, m: m };
        }
        function winT(x) { return x.winName || ('M' + x.mid + '胜者'); }
        function loseT(x) { return x.loseName || ('M' + x.mid + '败者'); }
        function put(pool, pr, list) { if (pool === 'W') W[pr] = list; else L[pr] = list; }
        function pushM(ph, pos, aTxt, bTxt) {
            var m = realM(ph, pos);
            if (m && m.status === 'bye') return null;   // 轮空不占档期
            var r = mk(ph, pos, aTxt, bTxt, m);
            out.push(r);
            return r;
        }

        plan.forEach(function (ph) {
            if ((ph.sec || '') !== key) return;
            var pool = ph.pool, pr = ph.pr, N = ph.cards || 0, list = [];
            if (pool === 'W') {
                if (pr === 1) {
                    for (var j = 1; j <= N; j++) list.push(pushM(ph, j, '待定', '待定'));
                } else {
                    var prev = W[pr - 1] || [];
                    for (var j2 = 1; j2 <= N; j2++) list.push(pushM(ph, j2, prev[2 * j2 - 2] ? winT(prev[2 * j2 - 2]) : '待定', prev[2 * j2 - 1] ? winT(prev[2 * j2 - 1]) : '待定'));
                }
                W[pr] = list;
            } else if (pool === 'L') {
                if (pr === 1) {
                    var w1 = W[1] || [];
                    for (var j3 = 1; j3 <= N; j3++) list.push(pushM(ph, j3, w1[2 * j3 - 2] ? loseT(w1[2 * j3 - 2]) : '待定', w1[2 * j3 - 1] ? loseT(w1[2 * j3 - 1]) : '待定'));
                } else if (pr % 2 === 0) {
                    // 合并列：上一败者组列胜者 × 对应胜者组轮败者；负者取倒序，
                    // 前半区 L 胜者配后半区 W 负者，避免 W1 对手在 L2 立刻重逢（与后端 ge_entrants/de_entrants 一致）
                    var la = L[pr - 1] || [];
                    var wa2 = W[pr / 2 + 1] || [];
                    for (var j4 = 1; j4 <= N; j4++) {
                        var tA = la[j4 - 1] ? winT(la[j4 - 1]) : '待定';
                        var wi = wa2.length - j4;
                        var tB = (wi >= 0 && wa2[wi]) ? loseT(wa2[wi]) : '待定';
                        list.push(pushM(ph, j4, tA, tB));
                    }
                } else {
                    var lp = L[pr - 1] || [];
                    for (var j5 = 1; j5 <= N; j5++) list.push(pushM(ph, j5, lp[2 * j5 - 2] ? winT(lp[2 * j5 - 2]) : '待定', lp[2 * j5 - 1] ? winT(lp[2 * j5 - 1]) : '待定'));
                }
                L[pr] = list;
            } else if (pool === 'F' && pr === 1) {
                // 小组赛 / 决赛日的胜者组冠军 vs 败者组冠军（无双败结构时直接两位选手）
                var wk = W[1] ? Math.max.apply(null, Object.keys(W).map(Number)) : 0;
                var lk = L[1] ? Math.max.apply(null, Object.keys(L).map(Number)) : 0;
                var aT = (wk && W[wk] && W[wk][0]) ? winT(W[wk][0]) : '待定';
                var bT = (lk && L[lk] && L[lk][0]) ? winT(L[lk][0]) : '待定';
                pushM(ph, 1, aT, bT);
            }
        });
        return out;
    }

    /**
     * 把按计划顺序推导出的对局切成「轮次」，用于排时间表：
     *   - 同一轮内的对局全部同时开打（胜者组该轮 × 败者组该列，多桌并行）；
     *   - 轮次之间遵循双败依赖：上一轮出结果后才开下一轮；
     *   - 整轮耗时 = 该轮内耗时最长的一场（单场时长见 SC_BO_MIN）；
     *   - 总决赛 / 小组决赛在双败轮次全部结束后单独成一轮。
     * 返回 [{no, items:[...]}]，no 从 1 起、按时间先后排列。
     */
    function buildScheduleBlocks(out) {
        var ORDER = { W: 1, L: 2, F: 3 };
        var bW = {}, bL = {}, blocks = [], map = {}, fin = [], maxB = 0;

        out.forEach(function (s) {
            var pool = s.ph.pool, pr = parseInt(s.ph.pr, 10) || 0, b;
            if (pool === 'W') {
                b = pr;                                   // 胜者组第 pr 轮 → 第 pr 轮
                bW[pr] = b;
            } else if (pool === 'L') {
                if (pr <= 1) b = 2;                       // 败者组第 1 列：胜者组首轮后
                else if (pr % 2 === 0) b = Math.max(bL[pr - 1] || 2, bW[pr / 2 + 1] || (pr / 2 + 1)) + 1;  // 合并列：上一列 + 对应胜者组轮
                else b = (bL[pr - 1] || 2) + 1;           // 纯列：只依赖上一列
                bL[pr] = b;
            } else {
                fin.push(s);                              // 总决赛 / 小组决赛最后统一收尾
                return;
            }
            if (!map[b]) { map[b] = { no: b, items: [] }; blocks.push(map[b]); }
            map[b].items.push(s);
            if (b > maxB) maxB = b;
        });

        fin.forEach(function (s, i) {
            var o = { no: maxB + 1 + i, items: [s] };
            blocks.push(o);
        });

        blocks.sort(function (a, b) { return a.no - b.no; });
        blocks.forEach(function (b) {
            b.items.sort(function (x, y) {
                return (ORDER[x.ph.pool] - ORDER[y.ph.pool]) || (x.ph.pr - y.ph.pr) || (x.pos - y.pos);
            });
        });
        return blocks;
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
        /* 重建 options 后浏览器会默认选中第一项，必须把用户刚选的（或自动定位的）日期写回去，
           否则切换「第 2 天 / 第 3 天」时取到的还是第一天，表现为点击没反应 */
        var prevOk = prev && dayList.some(function (d) { return d.id === prev; });
        if (prevOk) {
            sel.value = prev;
        } else {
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
            dayObj.name + '）</b><small>开赛 ' + scPad(kickH) + ':' + scPad(kickMin) +
            ' · 同一轮次的胜者组 / 败者组同时开打，单场按 ' + scBoText() + ' 分钟计 · 未产生选手的格子显示来源（如「M1胜者」「M3败者」）</small></div>';

        var out = buildScheduleMatches(key, br, mByKey);
        var blocks = buildScheduleBlocks(out);
        var t = kickH * 60 + kickMin;
        var rows = '';
        blocks.forEach(function (b) {
            var start = t, dur = 0;
            b.items.forEach(function (s) { dur = Math.max(dur, scheduleDuration(s.bo)); });
            t = start + dur;
            var labs = [], seen = {};
            b.items.forEach(function (s) {
                var lb = scCleanLabel(s.label);
                if (lb && !seen[lb]) { seen[lb] = 1; labs.push(lb); }
            });
            rows += '<div class="sc-block"><div class="sc-block-hd">' +
                '<span class="sc-block-no">第 ' + b.no + ' 轮</span>' +
                '<span class="sc-block-time">' + scFmt(start) + ' – ' + scFmt(t) + '</span>' +
                '<span class="sc-block-tip">' + esc(labs.join(' + ')) + ' · ' + b.items.length + ' 场同时开打 · 约 ' + dur + ' 分钟</span>' +
                '</div>';
            b.items.forEach(function (s) {
                var meta = 'M' + s.mid + ' · BO' + s.bo + ' · ' + scCleanLabel(s.label);
                rows += '<div class="sc-row"><span class="sc-time">' + scFmt(start) + '</span>' +
                    '<span class="sc-vs"><b>' + esc(s.a) + '</b><span class="sc-mark">vs</span><b>' + esc(s.b) + '</b></span>' +
                    '<span class="sc-meta">' + esc(meta) + '</span></div>';
            });
            rows += '</div>';
        });

        if (!out.length) {
            box.innerHTML = head + '<p class="tg-hint" style="margin:12px 0 0">该组暂无待打对局。</p>';
            $('sc-note').textContent = '';
            return;
        }
        box.innerHTML = head + '<div class="sc-list">' + rows + '</div>' +
            '<p class="sc-eta">同一轮次内的对局同时开打，整轮以耗时最长的一场计，上一轮全部结束后开下一轮；预估约在 <b style="color:var(--gold)">' +
            scFmt(t) + '</b> 结束当天赛程；「M?胜者 / 败者」指该场次产生后的晋级 / 落败选手，实际以直播推进为准。</p>';
        $('sc-note').textContent = '同一轮次的选手请同时到场候赛；切换日期可查看对应小组 / 决赛日的预估场次时间；点击「导出时间表」可整表截图发群。';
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

    /* 按组导出：只截取所选分组的那一段（分组 / 圆桌的桌 / 圆桌预选段 / 决赛日都可单独导出） */
    function renderGroupExportOptions() {
        var sel = $('grp-export');
        if (!sel) return;   // 仅对阵页
        var br = state.bracket;
        var secs = (br && br.sections) || [];
        var items = secs.filter(function (s) {
            return s.kind === 'group' || s.kind === 'final' || s.kind === 'table' || s.kind === 'prelim';
        });
        if (!items.length) return;
        if (sel.options.length === items.length && sel.value) return;
        var prev = sel.value;
        sel.innerHTML = items.map(function (s) {
            return '<option value="' + esc(s.id) + '">' + esc(s.name || (s.kind === 'final' ? '决赛日' : s.id)) + '</option>';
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
        (br.sections || []).forEach(function (s) { if (s.id === secId) name = s.name || (s.kind === 'final' ? '决赛日' : s.id); });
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
        bindDeckModal();          // 「提交牌表」弹窗的关闭按钮
        bindSponsor();
        bindPayout();
        var exBtn = $('btn-export-bracket');
        if (exBtn) exBtn.addEventListener('click', exportBracketImage);
        var exSc = $('btn-export-schedule');
        if (exSc) exSc.addEventListener('click', exportScheduleImage);
        var exGp = $('btn-export-group');
        if (exGp) exGp.addEventListener('click', exportGroupImage);
        var scSel = $('sc-group');
        if (scSel) scSel.addEventListener('change', renderSchedule);
        bindStreams();

        /* 对阵图：视图切换 + 「找我的对手」 */
        var vTree = $('btn-view-tree'), vList = $('btn-view-list');
        if (vTree) vTree.addEventListener('click', function () { setBracketView('tree'); });
        if (vList) vList.addEventListener('click', function () { setBracketView('list'); });
        if (vTree) { vTree.classList.toggle('on', bracketView === 'tree'); vTree.setAttribute('aria-pressed', String(bracketView === 'tree')); }
        if (vList) { vList.classList.toggle('on', bracketView === 'list'); vList.setAttribute('aria-pressed', String(bracketView === 'list')); }
        var fBtn = $('btn-br-find');
        if (fBtn) fBtn.addEventListener('click', function () {
            try { runBracketFind(true); } catch (e) { toast('定位失败：' + e.message, true); }
        });
        var fIn = $('br-search');
        if (fIn) {
            fIn.addEventListener('keydown', function (e) {
                if (e.key === 'Enter') { try { runBracketFind(true); } catch (e2) { toast('定位失败：' + e2.message, true); } }
            });
            fIn.addEventListener('input', function () {
                try { runBracketFind(false); } catch (e) { /* 输入过程中静默忽略 */ }
            });
        }

        loadState().then(renderAll).catch(function (e) {
            var box = $('join-box') || $('bracket-box') || $('my-box');
            var where = '';
            try { where = (String(e.stack || '').split('\n')[1] || '').trim(); } catch (err) { where = ''; }
            var html = '<div class="panel error-tip">赛事中心数据加载失败：' + esc(e.message) +
                (where ? '<br><small style="opacity:.65;word-break:break-all">' + esc(where) + '</small>' : '') +
                '<br><br>请确认该页面已通过 PHP 服务器访问（宝塔环境部署后正常），若为本地直接打开文件则需先部署到服务器。<br>' +
                '若刚更新过代码：手机<b>下拉刷新</b>一次、电脑按 Ctrl + F5 即可 —— <b>不要清浏览器缓存</b>' +
                '（清缓存会把登录状态一起清掉，看起来就像「没报上名」）。</div>';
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
            var focused = document.querySelector('.tg-input:focus, .tg-textarea:focus, textarea:focus, input:focus, select:focus, button:focus, a:focus, [role="button"]:focus');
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
