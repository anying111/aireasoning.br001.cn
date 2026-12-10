/* ============================================================
   首页 · 炉石传说世界冠军赛战况模块
   数据源：api/world.php（服务端抓取公开战况接口 + 本地缓存）
   页面仅展示「一张完整对阵图」（横向晋级树，仿驴滚滚杯赛程图）：
   M 场次号 · 未定槽位显示来源（M1胜者 / M2败者）· 出线卡 · 冠军卡
   点击任意场次 → 跳转原站战况追踪（引流）；官方直播间按钮直达直播
   ============================================================ */
(function () {
    'use strict';

    var sec     = document.getElementById('world-sec');
    var bodyEl  = document.getElementById('wd-body');    // 首页：入口卡片容器
    var boardEl = document.getElementById('wd-board');   // 独立页：完整对阵图容器
    var metaEl  = document.getElementById('wd-meta');
    var titleEl = document.getElementById('wd-title');
    var isPage  = !!boardEl;                             // 独立页（world.html）才渲染完整对阵图
    if (!sec || !(isPage ? boardEl : bodyEl)) return;

    var HOME = 'https://www.qifaapi.cc/world/';      // 原站战况追踪（对阵详情 / 逐局战报）
    var AUTHOR = '张小邪';                            // 原站作者（对阵图署名，尊重数据来源）
    var LIVE = 'https://www.douyu.com/696178';       // 暴雪游戏官方直播间
    var REFRESH_MS = 5 * 60 * 1000;                  // 自动刷新间隔
    var HIDE_AFTER_DAYS = 7;                         // 赛程结束后多久自动收起板块

    var GROUPS = ['A', 'B', 'C', 'D'];
    /* 每组双败小赛制：胜者组支线 / 败者组支线（id 与数据源一致） */
    var WIN_LINE  = [['第一轮', ['o1', 'o2']], ['胜者组决赛', ['wm']]];
    var LOSE_LINE = [['败者淘汰战', ['el']], ['争夺出线名额', ['dc']]];
    /* 8 强淘汰赛 */
    var PLAYOFF = [
        ['四分之一决赛', ['qf1', 'qf2', 'qf3', 'qf4']],
        ['半决赛', ['sf1', 'sf2']],
        ['决胜日（季军赛 / 总决赛）', ['tp', 'gf']]
    ];

    var D = null;   // 数据包
    var P = {};     // 选手 id -> 选手
    var M = {};     // 场次 id -> 比赛
    var E = {};     // "场次id:win/lose" -> 槽位来源（用于「M1胜者」等占位）
    var state = { fetchedAt: 0, home: HOME };

    /* ---------------- 工具 ---------------- */
    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }
    function toDate(s) {
        if (!s) return null;
        var t = new Date(String(s).replace(/-/g, '/'));
        return isNaN(t.getTime()) ? null : t;
    }
    function playerOf(id) { return id ? (P[id] || null) : null; }
    function sidePlayer(m, slot) { return playerOf(m[slot === 'a' ? 'side_a_player' : 'side_b_player']); }
    function isDone(m) { return m.status === 'final' || m.status === 'live'; }
    function statusText(m) {
        if (m.status === 'final') return '已结束';
        if (m.status === 'live') return '进行中';
        if (m.side_a_player && m.side_b_player) return '待开赛';
        return '待定';
    }
    function statusPill(m) {
        return '<span class="wb-pill ' + esc(m.status || '') + '">' + statusText(m) + '</span>';
    }
    function fmtDate(ts) {
        var d = new Date(ts);
        return (d.getFullYear()) + '-' + (d.getMonth() + 1) + '-' + d.getDate();
    }

    /* ---------------- 片段 ---------------- */
    /** 槽位：有选手显示选手，否则按晋级关系显示「M1胜者 / M2败者」 */
    function slotHTML(m, slot) {
        var p = sidePlayer(m, slot);
        var win = m.winner_slot === slot;
        var lose = m.winner_slot && m.winner_slot !== slot;
        var sc = (slot === 'a' ? m.score_a : m.score_b);
        if (!p) {
            var from = E[m.id + ':' + slot];
            var label = '待定';
            if (from) {
                var kv = from.split(':');
                var src = M[kv[0]];
                label = (src ? 'M' + src.no : '?') + (kv[1] === 'win' ? '胜者' : '败者');
            }
            return '<div class="wb-row tbd"><span class="nm">' + esc(label) + '</span></div>';
        }
        return '<div class="wb-row' + (win ? ' win' : lose ? ' lose' : '') + '">' +
            '<span class="nm">' + esc(p.display_name || p.name) + '</span>' +
            (isDone(m) ? '<span class="sc">' + (win ? sc : (sc || 0)) + '</span>' : '') +
            '</div>';
    }

    function matchCard(m) {
        return '<div class="wb-m" data-mid="' + esc(m.id) + '" title="点击查看对阵详情（原站）">' +
            '<div class="wb-mno"><span>M' + m.no + '</span>' +
            '<span class="wb-mtime">' + esc((m.day || '').slice(5).replace('-', '/') + ' ' + (m.start_time || '')) + '</span></div>' +
            slotHTML(m, 'a') + slotHTML(m, 'b') +
            statusPill(m) + '</div>';
    }

    function outCard(tag, player, note) {
        return '<div class="wb-out"><div class="t">' + esc(tag) + '</div>' +
            '<div class="nm' + (player ? '' : ' tbd') + '">' + (player ? esc(player.display_name || player.name) : 'TBD') + '</div>' +
            (note ? '<div class="d">' + esc(note) + '</div>' : '') + '</div>';
    }

    /** 小组双败支线：每列一个轮次，出线卡收尾 */
    function groupLine(tag, stages, outTag, edgeWinnerOf) {
        var cols = '';
        stages.forEach(function (s) {
            var cards = '';
            s[1].forEach(function (id) {
                var key = 'gs_' + curGroup + '_' + id;
                if (M[key]) cards += matchCard(M[key]);
            });
            if (!cards) return;
            cols += '<div class="wb-col"><div class="wb-ltag">' + esc(s[0]) + '</div>' + cards + '</div>';
        });
        if (!cols) return '';
        return '<div class="wb-line"><div class="wb-ltag">' + esc(tag) + '</div>' +
            '<div class="wb-cols">' + cols +
            '<div class="wb-col" style="flex:0 0 118px">' + outCard(outTag, edgeWinnerOf, '') + '</div>' +
            '</div></div>';
    }

    var curGroup = '';

    /* ---------------- 主体渲染 ---------------- */
    function renderMeta() {
        if (!metaEl) return;
        var ms = D.matches || [];
        var fin = 0, live = 0;
        ms.forEach(function (m) {
            if (m.status === 'final') fin++;
            if (m.status === 'live') live++;
        });
        var t = D.tournament || {};
        var h = '<div class="wd-badges">' +
            '<span class="wd-badge">原站作者 <b>' + esc(AUTHOR) + '</b></span>' +
            '<span class="wd-badge">赛期 <b>' + esc((t.start_date || '').slice(5).replace('-', '/')) +
            ' — ' + esc((t.end_date || '').slice(5).replace('-', '/')) + '</b></span>' +
            '<span class="wd-badge">共 <b>' + ms.length + '</b> 场 · 已完赛 <b>' + fin + '</b></span>';
        if (live) h += '<span class="wd-badge live">进行中 <b>' + live + '</b> 场</span>';
        var ch = (D.standings && D.standings.champion) ? playerOf(D.standings.champion) : null;
        if (ch) h += '<span class="wd-badge">🏆 冠军 <b>' + esc(ch.display_name || ch.name) + '</b></span>';
        h += '</div>';
        if (isPage) {   // 独立页：直播间 / 原站 / 刷新；首页保持精简，按钮放在入口卡里
            h += '<div class="wd-links">' +
                '<a class="wd-link" href="' + esc(LIVE) + '" target="_blank" rel="noopener">📺 官方直播间</a>' +
                '<a class="wd-link" href="' + esc(state.home) + '" target="_blank" rel="noopener">📋 对阵详情 · 回放 ↗</a>' +
                '<a class="wd-link ghost" href="javascript:void(0)" id="wd-refresh">↻ 刷新</a>' +
                '</div>';
        }
        metaEl.innerHTML = h;
        var rb = document.getElementById('wd-refresh');
        if (rb) rb.addEventListener('click', function () {
            rb.textContent = '↻ 刷新中…';
            load(true);
        });
        if (titleEl && t.name) titleEl.textContent = t.name;
    }

    function renderBoard() {
        var t = D.tournament || {};
        var h = '<div class="wb-head"><div class="wb-title">' + esc(t.name || '炉石传说世界冠军赛') + '</div>' +
            '<div class="wb-sub">完整赛程对阵 · 生成于 ' + (state.fetchedAt ? fmtDate(state.fetchedAt) : '—') +
            ' · 点击任意场次查看<b>对阵详情 / 回放</b>（原站）</div>' +
            '<div class="wb-by">原站作者：<b>' + esc(AUTHOR) + '</b> · 数据经本站自动同步，版权归原作者所有</div></div>';

        h += '<div class="wb-scroll"><div class="wb-board">';

        /* 小组赛（每组双败小赛制） */
        GROUPS.forEach(function (g) {
            curGroup = g;
            var has = ['o1', 'o2', 'wm', 'el', 'dc'].some(function (id) { return M['gs_' + g + '_' + id]; });
            if (!has) return;
            var wmWin = M['gs_' + g + '_wm'] && M['gs_' + g + '_wm'].winner_slot
                ? sidePlayer(M['gs_' + g + '_wm'], M['gs_' + g + '_wm'].winner_slot) : null;
            var dcWin = M['gs_' + g + '_dc'] && M['gs_' + g + '_dc'].winner_slot
                ? sidePlayer(M['gs_' + g + '_dc'], M['gs_' + g + '_dc'].winner_slot) : null;
            h += '<div class="wb-group">' +
                '<div class="wb-ghead">' + g + ' 组 · 4 人 <small>双败小组赛 · 决出 2 名出线进 8 强</small></div>' +
                groupLine('胜者组', WIN_LINE, '胜者组出线', wmWin) +
                groupLine('败者组', LOSE_LINE, '败者组出线', dcWin) +
                '<div class="wb-gfoot">本组全部结束后，组内出线者进入 8 强赛</div></div>';
        });

        /* 8 强淘汰赛 */
        var po = '';
        PLAYOFF.forEach(function (col) {
            var cards = '';
            col[1].forEach(function (id) { if (M[id]) cards += matchCard(M[id]); });
            if (!cards) return;
            po += '<div class="wb-col"><div class="wb-ltag">' + esc(col[0]) + '</div>' + cards + '</div>';
        });
        if (po) {
            var ch = (D.standings && D.standings.champion) ? playerOf(D.standings.champion) : null;
            po += '<div class="wb-col" style="flex:0 0 140px">' +
                outCard('🏆 世界冠军', ch, '总决赛胜者加冕') + '</div>';
            h += '<div class="wb-group wb-playoff"><div class="wb-ptitle">8 强淘汰赛</div>' +
                '<div class="wb-cols">' + po + '</div></div>';
        }

        h += '</div></div>';
        h += '<div class="wb-mark"><span>数据来源：' + esc(AUTHOR) +
            ' · qifaapi 战况追踪 · 点击场次直达原站详情</span><b>炉石卡牌站</b></div>';
        boardEl.innerHTML = h;
    }

    /* 首页入口卡：只放简介与跳转按钮，完整对阵图放到 world.html，避免手机端一屏看不全 */
    function renderHomeCard() {
        var t = D.tournament || {};
        var ms = D.matches || [];
        var fin = 0, live = 0;
        ms.forEach(function (m) {
            if (m.status === 'final') fin++;
            if (m.status === 'live') live++;
        });
        var ch = (D.standings && D.standings.champion) ? playerOf(D.standings.champion) : null;
        bodyEl.innerHTML = '<div class="wd-home">' +
            '<div class="wd-home-txt"><b>' + esc(t.name || '炉石传说世界冠军赛') + '</b>' +
            '<span>小组赛 A–D 组 + 8 强淘汰赛完整晋级对阵图，实时同步比分与出线情况' +
            (ch ? '；🏆 冠军已诞生：<b>' + esc(ch.display_name || ch.name) + '</b>' : '') + '</span>' +
            '<span class="wd-home-stat">共 ' + ms.length + ' 场 · 已完赛 ' + fin +
            (live ? ' · 进行中 ' + live : '') + ' · 16 位选手</span></div>' +
            '<div class="wd-home-acts">' +
            '<a class="wd-btn primary" href="world.html">🗂️ 查看完整对阵图</a>' +
            '<a class="wd-btn" href="' + esc(LIVE) + '" target="_blank" rel="noopener">📺 官方直播间</a>' +
            '<a class="wd-btn ghost" href="' + esc(state.home) + '" target="_blank" rel="noopener">原站详情 ↗</a>' +
            '</div></div>';
    }

    /* ---------------- 交互：点击场次 → 原站（引流） ---------------- */
    if (boardEl) {
        boardEl.addEventListener('click', function (e) {
            var card = e.target.closest ? e.target.closest('.wb-m') : null;
            if (!card) return;
            window.open(state.home, '_blank', 'noopener');
        });
    }

    /* 首页：卡组形态数据统计（口径与官方战况页一致）
       套数 = 携带该卡组 / 职业的选手数；
       出战数 = 携带者已进行的对局场次（已结束 + 进行中，含被 ban 的场次）；
       小局数 / 胜率 = 逐局结果（matches[].rounds[] 的 a_hero / b_hero / winner_slot），
                      形态通过「选手 → 该职业对应的卡组名」还原，因此形态也能算出胜率；
       ban率 = 该卡组 / 职业被禁用次数 ÷ 出战数。 */
    function rec(o, k) {
        if (!k) return null;
        if (!o[k]) o[k] = { decks: 0, matches: 0, games: 0, wins: 0, bans: 0 };
        return o[k];
    }
    function deckStats() {
        var heroCnt = {}, nameCnt = {}, heroRec = {}, nameRec = {};
        var deckOf = {};                       // 选手 id -> { hero: 形态名 }
        var total = 0, players = 0, games = 0, done = 0;
        (D.players || []).forEach(function (p) {
            var map = {}, n = 0;
            (p.decks || []).forEach(function (k) {
                total++; n++;
                var hero = k.hero || '';
                if (hero) heroCnt[hero] = (heroCnt[hero] || 0) + 1;
                var dn = String(k.deck_name || '').trim();
                if (dn) { nameCnt[dn] = (nameCnt[dn] || 0) + 1; map[hero] = dn; }
            });
            if (n) { players++; deckOf[p.id] = map; }
        });
        (D.matches || []).forEach(function (m) {
            var played = m.status === 'final' || m.status === 'live';
            if (played) {
                [['a', m.side_a_player], ['b', m.side_b_player]].forEach(function (sd) {
                    var pid = sd[1];
                    if (!pid) return;
                    var dm = deckOf[pid] || {};
                    Object.keys(dm).forEach(function (h) {
                        var rd = rec(nameRec, dm[h]); if (rd) rd.matches++;
                        var rh = rec(heroRec, h); if (rh) rh.matches++;
                    });
                });
            }
            (m.bans || []).forEach(function (b) {
                if (!played || !b.hero) return;
                var dn = (deckOf[b.banner_id] || {})[b.hero];
                var rd = rec(nameRec, dn || ('职业:' + b.hero)); if (rd) rd.bans++;
                var rh = rec(heroRec, b.hero); if (rh) rh.bans++;
            });
            if (played) (m.rounds || []).forEach(function (r) {
                if (!r.winner_slot) return;
                games++;
                var aWin = r.winner_slot === 'a';
                [[r.a_hero, aWin, m.side_a_player], [r.b_hero, !aWin, m.side_b_player]].forEach(function (t) {
                    var h = t[0];
                    if (!h) return;
                    var dn = (deckOf[t[2]] || {})[h];
                    var rd = rec(nameRec, dn || ('职业:' + h));
                    if (rd) { rd.games++; if (t[1]) rd.wins++; }
                    var rh = rec(heroRec, h);
                    if (rh) { rh.games++; if (t[1]) rh.wins++; }
                });
            });
            if (played) done++;
        });
        Object.keys(heroCnt).forEach(function (h) { if (heroRec[h]) heroRec[h].decks = heroCnt[h]; });
        Object.keys(nameCnt).forEach(function (n) { if (nameRec[n]) nameRec[n].decks = nameCnt[n]; });
        return { heroCnt: heroCnt, nameCnt: nameCnt, heroRec: heroRec, nameRec: nameRec,
                 total: total, players: players, games: games, done: done };
    }
    function dsRow(name, o, maxM, kind) {
        var rate = o.games ? (o.wins / o.games * 100).toFixed(1) + '%' : '—';
        var ban = o.matches ? (o.bans / o.matches * 100).toFixed(1) + '%' : '—';
        var rCls = !o.games ? '' : (o.wins / o.games > 0.5 ? ' up' : (o.wins / o.games < 0.5 ? ' down' : ''));
        var w = maxM ? Math.round(o.matches / maxM * 100) : 0;
        return '<div class="ds-row" title="' + esc(name) + ' · 携带 ' + o.decks + ' 套 · 出战 ' + o.matches +
            ' 场 · ' + o.games + ' 小局 ' + o.wins + ' 胜 · 被ban ' + o.bans + ' 次">' +
            '<span class="ds-nm">' + esc(name) + '</span>' +
            '<span class="ds-bar"><i class="' + kind + '" style="width:' + w + '%"></i></span>' +
            '<span class="ds-c">' + o.decks + '</span>' +
            '<span class="ds-c">' + o.matches + '</span>' +
            '<span class="ds-c">' + o.games + '</span>' +
            '<span class="ds-r' + rCls + '">' + rate + '</span>' +
            '<span class="ds-b">' + ban + '</span></div>';
    }
    function dsHead(label) {
        return '<div class="ds-t"><span class="ds-nm">' + esc(label) + '</span><span></span>' +
            '<span class="ds-th">套</span><span class="ds-th">战</span><span class="ds-th">局</span>' +
            '<span class="ds-th">胜率</span><span class="ds-th">ban</span></div>';
    }
    function renderHomeDecks() {
        var box = document.getElementById('wd-deck');
        if (!box) return;
        var s = deckStats();
        if (!s.total) { box.hidden = true; return; }
        var heroArr = Object.keys(s.heroCnt).map(function (h) { return [h, s.heroCnt[h]]; })
            .sort(function (a, b) { return b[1] - a[1]; });
        var nameArr = Object.keys(s.nameCnt).map(function (n) { return [n, s.nameCnt[n]]; })
            .sort(function (a, b) { return b[1] - a[1]; });
        var hMax = heroArr.length ? s.heroRec[heroArr[0][0]].matches : 1;
        /* 形态全量展示；超过 14 种时只合并到「其他形态」，避免榜单过长 */
        var MAX_ROWS = 14;
        var topN = nameArr.slice(0, MAX_ROWS).map(function (x) { return [x[0], s.nameRec[x[0]]]; });
        if (nameArr.length > MAX_ROWS) {
            var rest = { decks: 0, matches: 0, games: 0, wins: 0, bans: 0 };
            nameArr.slice(MAX_ROWS).forEach(function (x) {
                rest.decks += x[1];
                var r = s.nameRec[x[0]];
                if (r) { rest.matches += r.matches; rest.games += r.games; rest.wins += r.wins; rest.bans += r.bans; }
            });
            topN.push(['其他形态', rest]);
        }
        var dMax = topN.length ? Math.max(1, topN[0][1].matches) : 1;
        box.hidden = false;
        box.innerHTML = '<div class="ds-head"><b>📊 卡组形态数据统计</b>' +
            '<span class="ds-badges">' +
            '<span class="wd-badge">选手 <b>' + s.players + '</b> 位</span>' +
            '<span class="wd-badge">卡组 <b>' + s.total + '</b> 套</span>' +
            '<span class="wd-badge">形态 <b>' + nameArr.length + '</b> 种</span>' +
            '<span class="wd-badge">已完赛 <b>' + s.done + '</b> 场 · <b>' + s.games + '</b> 小局</span>' +
            '</span></div>' +
            '<div class="ds-grid">' +
            '<div class="ds-col">' + dsHead('职业出场') +
            heroArr.map(function (x) { return dsRow((D.heroes && D.heroes[x[0]]) || x[0], s.heroRec[x[0]], hMax, 'h'); }).join('') + '</div>' +
            '<div class="ds-col">' + dsHead('卡组形态') +
            topN.map(function (x) { return dsRow(x[0], x[1], dMax, 'd'); }).join('') + '</div>' +
            '</div>' +
            '<p class="ds-note">口径与官方战况页一致：套数=携带选手数；出战=携带者已进行的场次（含被 ban）；' +
            '小局 / 胜率按逐局结果统计；ban率=被禁用次数÷出战数。数据随官方战况同步更新。</p>';
    }

    /* ---------------- 主流程 ---------------- */
    function shouldShow() {
        var ms = (D && D.matches) || [];
        if (!ms.length) return false;
        var t = (D && D.tournament) || {};
        var end = toDate(t.end_date);
        if (!end) return true;
        return Date.now() <= end.getTime() + HIDE_AFTER_DAYS * 86400000;
    }

    function fail(msg) {
        if (!D) { sec.hidden = true; return; }
        if (metaEl) {
            metaEl.innerHTML = '<div class="wd-badges"><span class="wd-badge">数据更新失败：' +
                esc(msg || '网络异常') + '</span></div>';
        }
    }

    function render() {
        renderMeta();
        if (isPage) renderBoard();
        else { renderHomeCard(); renderHomeDecks(); }
    }

    function load(force) {
        fetch('api/world.php' + (force ? '?refresh=1' : ''), { credentials: 'same-origin' })
            .then(function (r) { return r.json(); })
            .then(function (j) {
                if (!j || !j.ok || !j.data) { fail(j && j.error); return; }
                D = j.data;
                P = {}; M = {}; E = {};
                (D.players || []).forEach(function (p) { if (p && p.id) P[p.id] = p; });
                (D.matches || []).forEach(function (m, i) { if (m && m.id) { m.no = i + 1; M[m.id] = m; } });
                (D.edges || []).forEach(function (e) { E[e.to_key] = e.from_key; });
                state.fetchedAt = (j.fetched_at || 0) * 1000;
                if (j.home) state.home = j.home;
                if (!shouldShow()) { sec.hidden = true; return; }
                sec.hidden = false;
                render();
            })
            .catch(function () { fail('网络异常'); });
    }

    load(false);
    setInterval(function () { load(false); }, REFRESH_MS);
})();
