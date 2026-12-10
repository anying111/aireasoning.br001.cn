/**
 * 双战队对抗（阵营战）前端 —— team.html 专用
 * 数据来自 api/team.php（规则与算法见 api/team_engine.php）
 */
(function () {
    'use strict';

    var qs = function (s, r) { return (r || document).querySelector(s); };
    var qsa = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };

    var m = location.search.match(/[?&]e=([^&]+)/);
    var EVENT_SLUG = m ? decodeURIComponent(m[1]) : '';
    var API = 'api/team.php';

    var state = null;
    var isAdmin = false;
    var searching = false;
    var pickSel = '';            // 当前选中的挑战目标 mid
    var countdownTimer = null;   // 匹配窗口倒计时
    var fetchedAt = 0;           // 上次拉取状态的时间（避免依赖本机时钟）

    function esc(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function toast(msg, isErr) {
        var t = qs('#toast');
        if (!t) return;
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
            init.body = JSON.stringify(Object.assign({ e: EVENT_SLUG }, opts.body));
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
                throw new Error('服务器返回异常（HTTP ' + r.status + '）');
            });
        });
    }

    /* ================= 渲染 ================= */

    function renderHead() {
        var box = qs('#tm-head');
        if (!box) return;
        if (!state || !state.team) {
            box.innerHTML = '<h1 class="tm-title">双战队阵营战</h1>' +
                '<p class="tm-sub">本赛事暂未建立阵营战对阵。主办方在下方「主办方操作台」建队并生成首轮对阵后，这里即可查询对手。</p>';
            return;
        }
        var chips = [];
        chips.push('<span class="tm-chip">' + esc(state.roundLabel) + '</span>');
        chips.push('<span class="tm-chip">BO' + state.bestOf + ' · 先到 ' + state.firstTo + ' 胜</span>');
        if (state.finished) {
            chips.push('<span class="tm-chip gold">已结束</span>');
        } else if (state.privileged) {
            chips.push('<span class="tm-chip gold">单挑权：' + esc(state.privilegedName) + '</span>');
        } else {
            chips.push('<span class="tm-chip">双方人数相等 · 无单挑权</span>');
        }
        var champ = '';
        if (state.finished && state.winnerName) {
            champ = '<p class="tm-champ">🏆 ' + esc(state.winnerName) + ' 阵营获胜</p>';
        }
        box.innerHTML =
            '<p class="tm-kicker">TEAM BATTLE · 双战队阵营战</p>' +
            '<h1 class="tm-title">' + esc(state.eventName || '双战队阵营战') + '</h1>' +
            vsBannerHtml() +
            '<div class="tm-chips">' + chips.join('') + '</div>' + champ;
    }

    /* ================= 尚未建队：醒目引导 =================
     * 建队之前「我的对战 / 阵营战况 / 本轮对阵 / 完整赛程」都没有数据，
     * 以前这些区块只留几个空标题，整页看着像坏了 —— 这里统一收起，并给出一张金框引导卡。
     */
    var SETUP_HIDE_IDS = ['tm-sec-search', 'tm-sec-me', 'tm-sec-lineup', 'tm-match-sec', 'tm-sec-teams', 'tm-sec-beats', 'tm-sec-round'];

    function renderSetup() {
        var box = qs('#tm-setup');
        var need = !(state && state.team);
        SETUP_HIDE_IDS.forEach(function (id) {
            var el = qs('#' + id);
            if (el) el.hidden = need;
        });
        if (!box) return;
        if (!need) { box.hidden = true; box.innerHTML = ''; return; }
        box.hidden = false;
        if (isAdmin) {
            box.innerHTML = '<div class="tm-setup">' +
                '<h2>⚙ 阵营战还没建队 —— 先建队才能查对手</h2>' +
                '<p>点下面「一键建队」＝ 按<b>报名时选的战队</b>把已通过审核的报名选手编入两队，并生成首轮全员对阵（人数多的一方自动轮空）。</p>' +
                '<p class="tm-hint">要手工贴两份名单、或改队名 / 单场赛制，用页面最下方「⚙ 主办方操作台」里的输入框建队。</p>' +
                '<div class="tm-setup-ops">' +
                '<button class="tm-btn" id="tm-quick-init" type="button">⚙ 一键建队并生成首轮对阵</button>' +
                '<a class="tm-btn ghost" href="#tm-admin-panel">↓ 打开主办方操作台</a>' +
                '</div>' +
                '</div>';
            var btn = qs('#tm-quick-init');
            if (btn) btn.addEventListener('click', initFromPlayers);
        } else {
            box.innerHTML = '<div class="tm-setup">' +
                '<h2>阵营战尚未建队</h2>' +
                '<p>「' + esc((state && state.eventName) || '本赛事') + '」的双方阵营与首轮对阵还没生成。主办方建队后，这里会显示两个阵营的在场人数和每个人的对手。</p>' +
                '<p class="tm-hint">如果你是主办方：请先用<b>主办方账号</b>登录（手机端底部「我的」/ 电脑端右上角），刷新本页后会出现「一键建队」。</p>' +
                '</div>';
        }
    }

    /** 顶部双队队标 VS 横幅 */
    function vsBannerHtml() {
        if (!state || !state.team) return '';
        var t0 = state.teams[0], t1 = state.teams[1];
        if (!t0 || !t1) return '';
        var side = function (t, cnt) {
            return '<div class="tm-vs-side">' +
                (t.logo ? '<img class="tm-vs-logo" src="' + esc(t.logo) + '" alt="' + esc(t.name) + '队标" loading="lazy">' : '<div class="tm-vs-logo ph">' + esc(String(t.name || '?').slice(0, 1)) + '</div>') +
                '<div class="tm-vs-info"><div class="tm-vs-name">' + esc(t.name) + '</div>' +
                (t.slogan ? '<div class="tm-vs-slogan">' + esc(t.slogan) + '</div>' : '') +
                '<div class="tm-vs-cnt">在场 <b>' + cnt + '</b> 人</div></div></div>';
        };
        return '<div class="tm-vs">' + side(t0, t0.alive) +
            '<div class="tm-vs-mid"><span>VS</span></div>' +
            side(t1, t1.alive) + '</div>';
    }

    function renderTeams() {
        var box = qs('#tm-teams');
        if (!box) return;
        if (!state || !state.team) { box.innerHTML = ''; return; }
        box.innerHTML = state.teams.map(function (t, i) {
            var cls = i === 0 ? 'a' : 'b';
            var members = t.members.map(function (mm) {
                return '<span class="tm-p' + (mm.alive ? '' : ' out') + '" data-name="' + esc(mm.name) + '">' +
                    esc(mm.name) +
                    (mm.beatCount > 0
                        ? '<i class="tm-beat-chip" title="已击败 ' + mm.beatCount + ' 名对手">' + mm.beatCount + '</i>'
                        : '') +
                    (isAdmin
                        ? '<button type="button" class="tm-del js-del-member" data-mid="' + esc(mm.mid) +
                          '" data-name="' + esc(mm.name) + '" title="把该选手移出阵营">✕</button>'
                        : '') +
                    '</span>';
            }).join('');
            return '<div class="tm-team ' + cls + '">' +
                '<div class="tm-team-head">' +
                '<span class="tm-team-name">' +
                (t.logo ? '<img class="tm-team-logo" src="' + esc(t.logo) + '" alt="" loading="lazy">' : '') +
                esc(t.name) + '</span>' +
                '<span class="tm-team-num">' + t.alive + '<small> / ' + t.total + ' 人在场</small></span></div>' +
                (t.slogan ? '<div class="tm-team-slogan">' + esc(t.slogan) + '</div>' : '') +
                '<div class="tm-team-meta">在场 ' + t.alive + ' 人 · 已淘汰 ' + t.out + ' 人 · 合计击败 <b class="gold">' +
                    (t.beats || 0) + '</b> 人' +
                (isAdmin ? ' · 点成员名字可复制，<b style="color:#ef6b6b">✕</b> 可移出阵营' : '') + '</div>' +
                '<div class="tm-members">' + members + '</div>' +
                '</div>';
        }).join('');
        bindTeams();
    }

    /** 阵营战况：点成员名复制昵称；主办方点 ✕ 移出阵营 */
    function bindTeams() {
        qsa('#tm-teams .tm-p').forEach(function (p) {
            var nm = p.getAttribute('data-name') || '';
            var del = p.querySelector('.js-del-member');
            p.addEventListener('click', function (ev) {
                if (del && ev.target === del) return;      // ✕ 交给它自己的处理器
                copyText(nm, null);
            });
            if (del) del.addEventListener('click', function (ev) {
                ev.stopPropagation();
                var dn = del.getAttribute('data-name') || nm;
                if (!confirm('把「' + dn + '」移出阵营？\n\n· 他未结束的对局会判对手「轮空晋级」\n· 已确认的历史场次不受影响\n· 需要时可在「主办方操作台 → 阵营名单调整」里再加回来')) return;
                api('member_remove', { method: 'POST', body: { mid: del.getAttribute('data-mid') } })
                    .then(function (j) { toast(j.message); return load(); })
                    .catch(function (e) { toast(e.message, true); });
            });
        });
    }

    /* 「已结束」场次是否展开（主办方要撤销 / 改判时才需要看；记在本地，20 秒自动刷新也不会重置） */
    var showFinished = false;
    try { showFinished = localStorage.getItem('tmShowFinished') === '1'; } catch (e) {}

    /** 阵营代号 → 队名（判定按钮上用它，比整串战网 ID 短得多） */
    function sideLabel(key) {
        var ts = (state && state.teams) || [];
        for (var i = 0; i < ts.length; i++) { if (ts[i].key === key) return ts[i].name || key; }
        return key || '?';
    }

    /** 场次状态 → 徽章样式 / 文案：已结束＝绿，争议＝红，已上报＝金，待开赛＝灰 */
    function matchBadge(x) {
        if (x.status === 'confirmed') return { cls: 'done', txt: '✔ 已结束' };
        if (x.status === 'disputed')  return { cls: 'bad',  txt: '⚠ 比分争议' };
        if (x.reportedA || x.reportedB) return { cls: 'wait', txt: '已上报' };
        return { cls: 'idle', txt: '待开赛' };
    }

    /** 一场对局的紧凑单行：M号 · 甲名 VS 乙名 · 状态 · 操作 */
    function roundRowHtml(x) {
        var b = matchBadge(x);
        var done = (x.status === 'confirmed');
        var aWin = done && x.winnerSide === 'A';
        var bWin = done && x.winnerSide === 'B';
        var cls = function (isWin, isLose) { return isWin ? ' win' : (isLose ? ' lose' : ''); };
        var score = done
            ? ((x.scoreA === null ? '-' : x.scoreA) + ' : ' + (x.scoreB === null ? '-' : x.scoreB))
            : 'VS';
        var ops = '';
        if (isAdmin) {
            ops = '<span class="tm-mops">' +
                '<button type="button" class="tm-mini js-win" data-id="' + x.id + '" data-w="a">' +
                (done ? '改判 ' : '') + esc(sideLabel(x.aSide)) + ' 胜</button>' +
                '<button type="button" class="tm-mini js-win" data-id="' + x.id + '" data-w="b">' +
                (done ? '改判 ' : '') + esc(sideLabel(x.bSide)) + ' 胜</button>' +
                (done
                    ? '<button type="button" class="tm-mini js-reopen" data-id="' + x.id +
                      '" title="撤销成绩：本场回到待开赛，双方可重新上报">↺ 撤销成绩</button>'
                    : '<button type="button" class="tm-mini js-clear-match" data-id="' + x.id +
                      '" title="删掉这一场（两人本轮变成轮空）">✕ 撤销这场</button>') +
                '</span>';
        }
        return '<div class="tm-mrow ' + b.cls + '" data-mid="' + x.id + '">' +
            '<span class="tm-mid">M' + x.id + '</span>' +
            '<span class="tm-mnames">' +
                '<b class="a' + cls(aWin, bWin) + '">' + (aWin ? '✓ ' : '') + esc(x.aName) + '</b>' +
                '<i class="tm-mvs">' + score + '</i>' +
                '<b class="b' + cls(bWin, aWin) + '">' + (bWin ? '✓ ' : '') + esc(x.bName) + '</b>' +
            '</span>' +
            '<span class="tm-mst ' + b.cls + '">' + b.txt + '</span>' +
            ops + '</div>';
    }

    /** 应用「已结束」折叠状态（渲染后与点击切换时调用；本轮全部打完则自动摊开，避免只剩空列表） */
    function applyDoneFilter(box) {
        box = box || qs('#tm-round');
        if (!box) return;
        var pendingN = box.querySelectorAll('.tm-mrow:not(.done)').length;
        var doneN = box.querySelectorAll('.tm-mrow.done').length;
        var open = showFinished || pendingN === 0;
        box.classList.toggle('tm-hide-done', !open);
        var btn = box.querySelector('.js-toggle-done');
        if (btn) {
            btn.hidden = (doneN === 0);
            btn.textContent = (open ? '收起已结束（' : '显示已结束（') + doneN + '）';
        }
    }

    /* 本轮对阵的筛选：一次只显示一轮（默认挑「还有没打完的」那轮），
       29 场一轮的赛事不用再一路划到底才能翻到下一轮。 */
    var rfRound = 0;        // 0 = 自动（最早还有未打完场次的轮次）
    var rfState = 'all';    // all / todo 未打完 / done 已结束 / disputed 争议
    var rfName  = '';       // 选手筛选词（昵称 / 战网 ID）
    var rfComposing = false; // 输入法是否正在组字（组字期间不重绘，否则中文打不出来）

    /** 当前要显示的轮次 */
    function activeRound() {
        var rounds = state.rounds || [];
        var cur = state.currentRound | 0;
        if (!rounds.length) return cur;
        if (rfRound > 0 && rounds.some(function (r) { return r.round === rfRound; })) return rfRound;
        var todo = rounds.filter(function (r) { return r.pending > 0; });
        return todo.length ? todo[0].round : cur;      // 都打完了就看当前轮
    }

    function roundChipsHtml(cur) {
        return (state.rounds || []).map(function (r) {
            var on = (r.round === activeRound());
            return '<button type="button" class="tm-rf-chip' + (on ? ' on' : '') + (r.pending > 0 ? ' todo' : '') +
                '" data-r="' + r.round + '">第 ' + r.round + ' 轮' +
                '<small>' + (r.pending > 0 ? '未打 ' + r.pending : '已打完') + '</small>' +
                (r.round === cur ? '<i>当前</i>' : '') + '</button>';
        }).join('');
    }

    function stateChipsHtml() {
        return [['all', '全部'], ['todo', '未打完'], ['done', '已结束'], ['disputed', '争议']].map(function (d) {
            return '<button type="button" class="tm-rf-chip sm' + (rfState === d[0] ? ' on' : '') +
                '" data-s="' + d[0] + '">' + d[1] + '</button>';
        }).join('');
    }

    function roundEmptyHint() {
        return state.finished ? '赛事已结束。' :
            ('本轮暂无对阵 —— ' + (state.privileged
                ? '由「' + esc(state.privilegedName) + '」发起单挑（可指定对方阵营的对手，未被选中者轮空）'
                : '双方人数相等，请由主办方执行「本轮自动配对」'));
    }

    /** 当前轮 + 状态 + 名字 过滤后的场次（渲染与「只刷新列表」共用） */
    function roundFiltered() {
        var r = activeRound();
        var ms = (state.matches || []).filter(function (x) { return x.round === r; });
        var q = (rfName || '').trim().toLowerCase();
        var list = ms.filter(function (x) {
            if (rfState === 'todo' && x.status === 'confirmed') return false;
            if (rfState === 'done' && x.status !== 'confirmed') return false;
            if (rfState === 'disputed' && x.status !== 'disputed') return false;
            if (q && String(x.aName || '').toLowerCase().indexOf(q) < 0 &&
                     String(x.bName || '').toLowerCase().indexOf(q) < 0) return false;
            return true;
        });
        return { r: r, ms: ms, list: list };
    }

    /**
     * 只刷新场次列表与「筛选出 N 场」，绝不重建输入框。
     * 打字（尤其是中文输入法）时走这条 —— 重建输入框会把输入法组字打断，
     * 表现就是「打中文变成英文 / 打不进去」。
     */
    function applyRowFilter() {
        if (!state || !state.team) return;
        var f = roundFiltered();
        var rows = qs('#tm-rows');
        if (rows) {
            rows.innerHTML = f.list.length
                ? '<div class="tm-mlist">' + f.list.map(roundRowHtml).join('') + '</div>'
                : '<div class="tm-empty">这个筛选下没有场次 —— 换个状态、换一轮，或清空右边的名字试试。</div>';
            applyDoneFilter(qs('#tm-round'));
        }
        var n = qs('#tm-fnum');
        if (n) n.textContent = (f.list.length !== f.ms.length) ? '（筛选出 ' + f.list.length + ' 场）' : '';
    }

    function renderRound() {
        var box = qs('#tm-round');
        if (!box) return;
        if (!state || !state.team) { box.innerHTML = ''; return; }
        /* 正在用输入法组字 → 不重建整块（会打断输入法），只刷新列表 */
        if (rfComposing && qs('#tm-rf-q')) { applyRowFilter(); return; }

        var rounds = state.rounds || [];
        var cur = state.currentRound | 0;
        var f = roundFiltered();
        var r = f.r, ms = f.ms, list = f.list;
        var info = rounds.filter(function (x) { return x.round === r; })[0] || null;

        /* 记下输入框的焦点/光标：20 秒自动刷新重建后要放回去，别把正在打字的人打断 */
        var oldInp = qs('#tm-rf-q');
        var hadFocus = !!(oldInp && document.activeElement === oldInp);
        var caret = hadFocus ? oldInp.selectionStart : 0;

        var html = '';
        /* 筛选条：轮次（多轮才给）/ 状态 / 选手 */
        if (rounds.length > 1 || ms.length > 6) {
            html += '<div class="tm-rf">' +
                (rounds.length > 1 ? '<span class="tm-rf-lb">轮次</span><span class="tm-rf-chips">' + roundChipsHtml(cur) + '</span>' : '') +
                '<span class="tm-rf-lb">状态</span><span class="tm-rf-chips">' + stateChipsHtml() + '</span>' +
                '<input class="tg-input tm-rf-q" id="tm-rf-q" autocomplete="off" value="' + esc(rfName) +
                '" placeholder="只看某位选手：输入昵称 / 战网 ID">' +
                '</div>';
        }

        if (ms.length && info) {
            var pct = Math.round(info.done / Math.max(1, info.total) * 100);
            html += '<div class="tm-msum">' +
                    '<div class="tm-msum-top">' +
                        '<span class="tm-msum-title">' + esc(info.label) + (r > cur ? ' · 已排好，可直接开打' : '') + '</span>' +
                        '<span class="tm-msum-num">未结束 <b class="gold">' + info.pending + '</b> 场 · ' +
                            '已结束 <b class="ok">' + info.done + '</b> 场 / 共 ' + info.total + ' 场' +
                            '<span id="tm-fnum">' + (list.length !== ms.length ? '（筛选出 ' + list.length + ' 场）' : '') + '</span></span>' +
                        (rfState === 'all' ? '<button type="button" class="tm-mini js-toggle-done"></button>' : '') +
                        (isAdmin && info.pending > 0
                            ? '<button type="button" class="tm-mini js-clear-round" data-r="' + r +
                              '" title="撤销这一轮还没开打的场次：参与的人退回出战名单，方便重排">↺ 撤销本轮未开打的 ' +
                              info.pending + ' 场</button>'
                            : '') +
                    '</div>' +
                    (r > cur ? '<div class="tm-hint" style="margin:2px 0 8px">这一轮已经排好了：两边在「我的对战」里上报比分即可 —— ' +
                        '<b>不用等前面的轮次全部打完</b>。' +
                        (isAdmin ? '排错了可以点右上「↺ 撤销本轮未开打的 ' + info.pending + ' 场」，人会自动退回出战名单重排。' : '') +
                        '</div>' : '') +
                    '<div class="tm-msum-bar"><i style="width:' + pct + '%"></i></div>' +
                '</div>' +
                '<div id="tm-rows">' + (list.length
                    ? '<div class="tm-mlist">' + list.map(roundRowHtml).join('') + '</div>'
                    : '<div class="tm-empty">这个筛选下没有场次 —— 换个状态、换一轮，或清空右边的名字试试。</div>') +
                '</div>';
        } else {
            html += '<div class="tm-empty">' + roundEmptyHint() + '</div>';
        }

        box.innerHTML = html;
        bindRoundFilter();
        applyDoneFilter(box);
        if (hadFocus) {
            var n = qs('#tm-rf-q');
            if (n) {
                n.focus();
                try { n.setSelectionRange(caret, caret); } catch (e) {}
            }
        }
    }

    function bindRoundFilter() {
        qsa('#tm-round .tm-rf-chip[data-r]').forEach(function (b) {
            b.addEventListener('click', function () {
                rfRound = parseInt(b.getAttribute('data-r'), 10) || 0;
                rfState = 'all';
                renderRound();
            });
        });
        qsa('#tm-round .tm-rf-chip[data-s]').forEach(function (b) {
            b.addEventListener('click', function () {
                rfState = b.getAttribute('data-s') || 'all';
                renderRound();
            });
        });
        var inp = qs('#tm-rf-q');
        if (inp) {
            /* 中文输入法：组字过程中只记值、不碰 DOM；组字结束再过滤。
               否则每敲一个字母就重绘输入框，输入法会被打断（中文打不出来 / 变成英文）。*/
            inp.addEventListener('compositionstart', function () { rfComposing = true; });
            inp.addEventListener('compositionend', function () {
                rfComposing = false;
                rfName = inp.value;
                applyRowFilter();
            });
            inp.addEventListener('input', function (e) {
                rfName = inp.value;
                if (rfComposing || (e && e.isComposing)) return;   // 组字中：等 compositionend
                applyRowFilter();
            });
        }
    }

    /* 完整赛程：只有「往轮」才需要它。
       单轮（赛事进行中且只有第 1 轮）时本轮对阵已经列全，这里整块不显示，
       免得像原来那样退化成一列几十张大卡片铺满一屏。多轮时给每轮一列紧凑行，列内可滚动。 */
    function renderAll() {
        var box = qs('#tm-all');
        if (!box) return;
        var head = qs('#tm-all-head');
        var fold = qs('#tm-all-fold');       // 完整赛程单独折叠：只有多轮时才显示这个入口
        var hide = function () { box.innerHTML = ''; if (fold) fold.hidden = true; };
        if (!state || !state.team) { hide(); return; }
        var byRound = {};
        (state.matches || []).forEach(function (x) {
            if (!byRound[x.round]) byRound[x.round] = [];
            byRound[x.round].push(x);
        });
        var rounds = Object.keys(byRound).map(Number).sort(function (a, b) { return a - b; });
        if (rounds.length <= 1 && !state.finished) { hide(); return; }
        if (head) head.hidden = false;
        if (fold) fold.hidden = false;
        box.innerHTML = rounds.map(function (r) {
            var list = byRound[r];
            var doneN = 0;
            list.forEach(function (x) { if (x.status === 'confirmed') doneN++; });
            return '<div class="tm-round-col">' +
                '<div class="tm-round-title">' + esc(list[0].label) +
                '<small>' + doneN + ' / ' + list.length + ' 场已结束</small></div>' +
                '<div class="tm-round-rows">' +
                list.map(function (x) {
                    var done = (x.status === 'confirmed');
                    var side = done ? (x.winnerSide || '') : '';
                    var score = done ? ((x.scoreA === null ? '-' : x.scoreA) + ' : ' +
                                        (x.scoreB === null ? '-' : x.scoreB)) : 'VS';
                    var cell = function (name, key) {
                        var st = (side === key) ? ' win' : (done ? ' lose' : '');
                        return '<span class="tm-cell-p ' + key + st + '" title="' + esc(name) + '">' +
                            esc(name) + '</span>';
                    };
                    return '<div class="tm-cell' + (done ? ' done' : '') + '">' +
                        '<span class="tm-cell-id">M' + x.id + '</span>' +
                        cell(x.aName, 'a') +
                        '<span class="tm-cell-s">' + score + '</span>' +
                        cell(x.bName, 'b') +
                        '</div>';
                }).join('') +
                '</div></div>';
        }).join('');
    }

    /* ---------- 比分上报（BO N：一方先到 firstTo 胜；双方一致自动生效，不一致转争议） ---------- */

    /** 本场可选的合法比分（以「我」为视角）：max(我,对手) 必须等于 firstTo，且不能打平 */
    /** 本赛事是否「仅胜者上报」（沿用赛事设置的 reportMode）：上报即生效，负方无需操作 */
    function isWinnerMode() {
        return !!(state && state.reportMode === 'winner');
    }

    function reportScoreOpts() {
        var ft = state.firstTo || 2;
        var out = [];
        var i;
        for (i = 0; i < ft; i++) out.push({ me: ft, op: i, win: true });        // 2:0 → 2:1
        if (isWinnerMode()) return out;                                        // 仅胜者上报：负方无需上报
        for (i = ft - 1; i >= 0; i--) out.push({ me: i, op: ft, win: false });  // 1:2 → 0:2
        return out;
    }

    function reportBoxHtml(h) {
        var hint = isWinnerMode()
            ? '本赛事为「<b>仅胜者上报</b>」：点一下<b>立即生效</b> —— 你获胜、对手直接淘汰，<b>不需要对手确认</b>（负方无需任何操作）。'
            : '点一下即为最终比分（<b>你 : 对手</b>）；上报后等对手确认 —— 双方一致自动生效，不一致转主办方仲裁。';
        return '<div class="tm-report-box" id="tm-report-' + h.id + '" hidden>' +
            '<div class="tm-hint" style="margin-bottom:8px">' + hint + '</div>' +
            '<div class="tm-report-opts">' + reportScoreOpts().map(function (o) {
                return '<button type="button" class="tm-score-opt js-score" data-id="' + h.id +
                    '" data-wins="' + o.me + '" data-opp="' + o.op + '">' +
                    o.me + ' : ' + o.op + '<small>' + (o.win ? '我胜' : '我负') + '</small></button>';
            }).join('') + '</div></div>';
    }

    function renderMe() {
        var box = qs('#tm-me');
        if (!box) return;
        var me = state && state.me;
        if (!me) { box.innerHTML = '<div class="tm-empty">登录后（且账号在本赛事阵营名单中）可在此查看自己的对手并上报比分。</div>'; return; }
        var ms = me.matches || [];
        var html = '<div class="tm-me-top">你的阵营：<b>' + esc(me.sideName) + '</b> · ' +
            (me.alive ? '<span class="ok">在场</span>' : '<span class="bad">已淘汰</span>') +
            ' · 已击败 <b class="gold">' + (me.beatCount || 0) + '</b> 人' +
            ' · 出场 ' + (me.played || 0) + ' 场（' + (me.wins || 0) + ' 胜 ' + (me.losses || 0) + ' 负）' +
            (me.inLineup ? ' · <span class="ok">已在本轮出战名单</span>' : '') +
            (isWinnerMode() ? ' · 本赛事为<b>「仅胜者上报」：上报即生效</b>，无需对手确认' : '') + '</div>';
        if (!ms.length) {
            html += '<div class="tm-empty">暂无对局安排。</div>';
        } else {
            html += ms.map(function (h) {
                var statusTxt = h.status === 'confirmed' ? (h.win ? '✅ 你获胜' : '❌ 告负') :
                    (h.status === 'disputed' ? '⚠ 比分争议' : (h.pending ? '待开赛' : '进行中'));
                var score = h.status === 'confirmed' ? (h.scoreMe + ' : ' + h.scoreOpp) : 'VS';
                var ops = '';
                if (h.status === 'pending') {
                    if (h.myReport && !isWinnerMode()) {
                        ops = '<div class="tm-report-line">' +
                            '<span class="tm-me-st">✅ 我已上报 <b>' + h.myReport.wins + ' : ' + h.myReport.opp +
                            '</b>，等待对手确认</span>' +
                            '<button type="button" class="tm-mini js-report" data-id="' + h.id + '">改比分</button>' +
                            '</div>';
                    } else {
                        ops = '<div class="tm-report-line">' +
                            '<button type="button" class="tm-btn js-report" data-id="' + h.id + '">' +
                            (isWinnerMode() ? '✍ 我是胜者，上报战绩' : '✍ 上报比分') + '</button>' +
                            '<span class="tm-me-st">BO' + (state.bestOf || 3) + ' · 一方先到 ' + (state.firstTo || 2) + ' 胜' +
                            (isWinnerMode()
                                ? ' · <b style="color:var(--gold)">上报后立即生效</b>'
                                : (h.oppReport
                                    ? ' · <b style="color:var(--gold)">对方已上报 ' + h.oppReport.wins + ' : ' + h.oppReport.opp + '</b>，请尽快上报核对'
                                    : '')) +
                            '</span></div>';
                    }
                    ops += reportBoxHtml(h);
                } else if (h.status === 'disputed') {
                    ops = '<div class="tm-report-line"><span class="tm-me-st">双方上报不一致，已交主办方仲裁' +
                        (h.myReport ? '（你上报 ' + h.myReport.wins + ' : ' + h.myReport.opp + '）' : '') + '</span></div>';
                }
                return '<div class="tm-me-row">' +
                    '<span class="tm-me-round">' + esc(h.label) + '</span>' +
                    '<span class="tm-me-opp">对手 <b>' + esc(h.oppName) + '</b></span>' +
                    '<button type="button" class="tm-mini js-copy" data-copy="' + esc(h.oppName) +
                    '" title="复制对手昵称">📋 复制</button>' +
                    '<span class="tm-me-score">' + score + '</span>' +
                    '<span class="tm-me-st">' + statusTxt + '</span>' +
                    ops +
                    '</div>';
            }).join('');
        }
        box.innerHTML = html;
        bindReport();
    }

    /** 展开比分区 / 提交上报 / 复制对手 */
    function bindReport() {
        bindCopy(qs('#tm-me'));
        qsa('.js-report').forEach(function (b) {
            b.addEventListener('click', function () {
                var p = qs('#tm-report-' + b.getAttribute('data-id'));
                if (p) p.hidden = !p.hidden;
            });
        });
        qsa('.js-score').forEach(function (b) {
            b.addEventListener('click', function () {
                var id = parseInt(b.getAttribute('data-id'), 10);
                var wins = parseInt(b.getAttribute('data-wins'), 10);
                var opp = parseInt(b.getAttribute('data-opp'), 10);
                api('report', { method: 'POST', body: { match_id: id, wins: wins, opp: opp } })
                    .then(function (j) { toast(j.message || '已上报'); return load(); })
                    .catch(function (e) { toast(e.message, true); });
            });
        });
    }

    function renderAdmin() {
        var box = qs('#tm-admin-panel');
        if (!box) return;
        box.style.display = isAdmin ? '' : 'none';
        var info = qs('#tm-admin-info');
        if (info) {
            info.textContent = state && state.team
                ? '已建队：' + state.teams[0].name + ' ' + state.teams[0].total + ' 人 vs ' + state.teams[1].name + ' ' + state.teams[1].total + ' 人'
                : '尚未建队';
        }

        if (isAdmin) loadRosterOnce();   // 「加入阵营」的下拉候选（已通过报名的选手）

        /* 「阵营名单调整」的下拉用真实队名 */
        var sideSel = qs('#tm-add-side');
        if (sideSel && sideSel.options.length >= 2 && state && state.teams && state.teams.length === 2) {
            sideSel.options[0].textContent = '加入 ' + state.teams[0].name;
            sideSel.options[1].textContent = '加入 ' + state.teams[1].name;
        }

        /* 手动指定对阵：先选轮次，再选两个人（默认排下一轮 —— 第 1 轮通常已经把所有人排满了） */
        fillForceSelects();

        /* 窗口参数回填（避免打断正在输入的主办方） */
        var wm = qs('#tm-window-min'), rm = qs('#tm-repick-min'), pp = qs('#tm-public-pick'), aa = qs('#tm-auto-assign');
        if (state && state.match) {
            if (wm && document.activeElement !== wm) wm.value = state.match.windowMin;
            if (rm && document.activeElement !== rm) rm.value = state.match.repickMin;
            if (pp) pp.checked = !!state.match.publicPick;
            if (aa) aa.checked = !!state.match.autoAssign;
        }
    }

    /* ================= 本轮匹配窗口（限时匹配 / 改选 / 谁在挑战我） ================= */

    function midName(mid) {
        if (!state || !state.team) return mid;
        var ts = state.teams || [];
        for (var i = 0; i < ts.length; i++) {
            var ms = ts[i].members || [];
            for (var k = 0; k < ms.length; k++) if (ms[k].mid === mid) return ms[k].name;
        }
        return mid;
    }

    function fmtClock(sec) {
        sec = Math.max(0, Math.floor(sec));
        var m = Math.floor(sec / 60), s = sec % 60;
        return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
    }

    function renderMatch() {
        var box = qs('#tm-match');
        if (!box) return;
        var sec = qs('#tm-match-sec');
        if (sec) sec.style.display = (state && state.team) ? '' : 'none';
        if (!state || !state.team) { box.innerHTML = ''; clearInterval(countdownTimer); return; }
        var mt = state.match;
        if (!mt) {
            var warn = state.roundWarn || '本轮暂无匹配流程。';
            box.innerHTML = '<div class="tm-empty">' + esc(warn) + '</div>';
            return;
        }

        var cls = mt.phase === 'window' ? 'win' : (mt.phase === 'repick' ? 're' : 'done');
        var h = '<div class="tm-phasebar ' + cls + '">' +
            '<span class="tm-phase-name">' + esc(mt.label) + ' · ' + esc(mt.phaseText) + '</span>' +
            '<span class="tm-cd" id="tm-cd" data-remain="' + mt.remainSec + '">' + fmtClock(mt.remainSec) + '</span>' +
            '</div>';

        h += '<div class="tm-match-meta">单挑权：<b>' + esc(mt.privilegedName) + '</b> · 已登记意向 ' + mt.pickCount + ' 人' +
            (mt.phase === 'repick' ? ' · 待补选 ' + mt.queueCount + ' 人' : '') +
            ' · 主匹配 ' + mt.windowMin + ' 分 / 补选 ' + mt.repickMin + ' 分 · 挑战关系' + (mt.publicPick ? '公开' : '不公开') +
            ' · 超时' + (mt.autoAssign ? '随机分配' : '轮空') +
            '</div>';

        if (state.roundWarn) h += '<div class="tm-warn">' + esc(state.roundWarn) + '</div>';

        /* 我的操作区 */
        if (mt.iCanPick) {
            h += '<div class="tm-pick">';
            if (mt.myPick) {
                h += '<div class="tm-pick-cur">你当前已指定：<b>' + esc(mt.myPickName) + '</b>'
                    + (mt.phase === 'window' ? '（主匹配阶段可随时改选）' : '（已锁定）') + '</div>';
            } else {
                h += '<div class="tm-pick-cur">' + (mt.phase === 'repick'
                    ? '本轮你还没匹配上，请尽快选择对手（<b>先到先得</b>，被别人抢先就要换人）'
                    : '请选择你要挑战的对手 —— 对方阵营在场且未被占用的选手') + '</div>';
            }
            if (state.freeTargets && state.freeTargets.length) {
                h += '<div class="tm-pick-list" id="tm-pick-list">' + state.freeTargets.map(function (t) {
                    return '<button type="button" class="tm-pick-btn" data-mid="' + esc(t.mid) + '">' + esc(t.name) + '</button>';
                }).join('') + '</div>';
                h += '<div class="tm-ops">' +
                    '<button type="button" class="tm-btn" id="tm-pick-submit">提交意向</button>' +
                    (mt.myPick ? '<button type="button" class="tm-btn ghost" id="tm-pick-withdraw">撤回意向</button>' : '') +
                    '</div>';
            } else {
                h += '<div class="tm-empty">当前没有可选对手（对方在场选手都已被指定或已有对局）。</div>';
            }
            h += '</div>';
        } else if (state.me) {
            var txt = !state.me.alive ? '你已被淘汰，本轮无需出战。'
                : (mt.privileged !== state.me.side
                    ? '本轮单挑权在「' + esc(mt.privilegedName) + '」，由他们指定对手；未被选中即本轮轮空。'
                    : (mt.phase === 'repick' ? '你本轮已经有对局了。' : '你本轮已有对局或无需出战。'));
            h += '<div class="tm-empty">' + txt + '</div>';
        }

        /* 谁在挑战我 / 挑战关系（公开） */
        if (mt.phase === 'window' && state.challengers && state.challengers.length) {
            h += '<div class="tm-sub-title">当前挑战关系（公开）</div>';
            h += state.challengers.map(function (c) {
                var by = (c.list || []).map(function (x) { return esc(x.name); }).join('、');
                return '<div class="tm-chal"><span class="tm-chal-t">' + esc(c.targetName) + '</span>' +
                    '<span class="tm-chal-b">被 ' + c.count + ' 人指定：' + by + '</span></div>';
            }).join('');
        }

        /* 抽签与轮空结果 */
        if (mt.log && mt.log.length) {
            h += '<div class="tm-sub-title">抽签与结果（种子可复核）</div>';
            h += mt.log.map(function (g) {
                if (g.mode === 'bye') {
                    return '<div class="tm-chal"><span class="tm-chal-t">' + esc(g.winnerName) + '</span>' +
                        '<span class="tm-chal-b">本轮轮空</span></div>';
                }
                if (g.mode === 'single') {
                    return '<div class="tm-chal"><span class="tm-chal-t">' + esc(g.winnerName) + '</span>' +
                        '<span class="tm-chal-b">仅 1 人指定 → 直接对阵 ' + esc(g.targetName) + '</span></div>';
                }
                if (g.mode === 'auto') {
                    return '<div class="tm-chal"><span class="tm-chal-t">' + esc(g.winnerName) + '</span>' +
                        '<span class="tm-chal-b">超时未选择 → 随机分配对手 ' + esc(g.targetName) +
                        '（种子 ' + esc(String(g.seed)) + '）</span></div>';
                }
                var by = (g.challengers || []).map(function (x) { return esc(midName(x)); }).join('、');
                return '<div class="tm-chal"><span class="tm-chal-t">' + esc(g.winnerName) + '</span>' +
                    '<span class="tm-chal-b">' + (g.challengers || []).length + ' 人抢 ' + esc(g.targetName) +
                    '（' + by + '）→ 抽签中签，种子 ' + esc(String(g.seed)) + '</span></div>';
            }).join('');
        }

        box.innerHTML = h;
        bindPick();
        startCountdown();
    }

    function bindPick() {
        qsa('.tm-pick-btn').forEach(function (b) {
            b.addEventListener('click', function () {
                qsa('.tm-pick-btn').forEach(function (x) { x.classList.remove('on'); });
                b.classList.add('on');
                pickSel = b.getAttribute('data-mid') || '';
            });
        });
        var sub = qs('#tm-pick-submit');
        if (sub) sub.addEventListener('click', function () {
            if (!pickSel) { toast('请先点选一名对手', true); return; }
            api('challenge', { method: 'POST', body: { target: pickSel } })
                .then(function (j) { toast(j.message); pickSel = ''; return load(); })
                .catch(function (e) { toast(e.message, true); });
        });
        var wd = qs('#tm-pick-withdraw');
        if (wd) wd.addEventListener('click', function () {
            api('challenge', { method: 'POST', body: { withdraw: 1 } })
                .then(function (j) { toast(j.message); return load(); })
                .catch(function (e) { toast(e.message, true); });
        });
    }

    function startCountdown() {
        clearInterval(countdownTimer);
        var el = qs('#tm-cd');
        if (!el) return;
        var base = parseInt(el.getAttribute('data-remain'), 10) || 0;
        var deadline = fetchedAt + base * 1000;
        countdownTimer = setInterval(function () {
            var e2 = qs('#tm-cd');
            if (!e2) { clearInterval(countdownTimer); return; }
            var remain = (deadline - Date.now()) / 1000;
            if (remain <= 0) {
                e2.textContent = '00:00';
                clearInterval(countdownTimer);
                load();
                return;
            }
            e2.textContent = fmtClock(remain);
        }, 1000);
    }

    /* ================= 出战名单（点兵点将 / 自告奋勇） =================
     * 谁进名单谁上场；两队各自凑人（人数不等时以少的一方为准），
     * 没进名单的在场选手本轮轮空 —— 不淘汰、不算输。
     * 本轮还没打完也能先把下一轮名单攒起来，本轮一结束就能直接开打。
     */

    var luOpen = { A: false, B: false };        // 「加人」面板是否展开（20 秒自动刷新也不会收起）
    var luFilter = { A: '', B: '' };            // 加人筛选词

    /** 本队在场、且还没进名单的人（帮队友报名 / 主办方点名的候选） */
    function luCandidates(side) {
        var lu = (state && state.lineup) || {};
        var inList = {};
        (lu[side] || []).forEach(function (o) { inList[o.mid] = true; });
        var t = null;
        (state.teams || []).forEach(function (x) { if (x.key === side) t = x; });
        if (!t) return [];
        return (t.members || []).filter(function (mm) { return mm.alive && !inList[mm.mid]; });
    }

    function luCandHtml(side, q) {
        var list = luCandidates(side);
        if (q) {
            var k = String(q).toLowerCase();
            list = list.filter(function (mm) { return mm.name.toLowerCase().indexOf(k) >= 0; });
        }
        if (!list.length) {
            return '<span class="tm-cand-tip">' + (q ? '没有匹配的人' : '在场队友都已在名单里了') + '</span>';
        }
        var html = list.slice(0, 40).map(function (mm) {
            var busy = mm.busyRound > 0;
            return '<button type="button" class="tm-cand-btn js-lu-add' + (busy ? ' wait' : '') +
                '" data-mid="' + esc(mm.mid) + '"' +
                (busy ? ' title="他第 ' + mm.busyRound + ' 轮还没打完 —— 可以先报名，生成对阵时会自动跳过"' : '') +
                '>＋ ' + esc(mm.name) + (busy ? '<small>第' + mm.busyRound + '轮未打完</small>' : '') + '</button>';
        }).join('');
        if (list.length > 40) html += '<span class="tm-cand-tip">还有 ' + (list.length - 40) + ' 人，输入昵称筛选</span>';
        return html;
    }

    /** 单个阵营的名单栏（名单胶囊 + 我要出战 / 撤回 / 加人） */
    function luColHtml(side, t, lu) {
        var v = lu.viewer || {};
        var list = lu[side] || [];
        var pills = list.map(function (one) {
            /* 胶囊只放「名字（+ 本轮待打的场次号）」，谁帮他报的名放进 title，避免长名字把胶囊撑爆。
               busyRound > 0 = 他前面轮次还有没打完的场次 → 生成对阵时会被跳过（打完自动算进来）。 */
            var busy = one.busyRound > 0;
            var title = one.name + (one.byName ? ' · ' + one.byName + ' 报的名' : '') +
                (busy ? ' · 第 ' + one.busyRound + ' 轮还有没打完的场次：生成对阵时会先跳过，他打完那一刻自动算进来'
                      : (one.pendingMatch ? ' · 本轮 M' + one.pendingMatch + ' 还没打完' : ''));
            return '<span class="tm-lu-p' + (one.isMe ? ' me' : '') + (busy ? ' wait' : '') +
                    '" title="' + esc(title) + '">' +
                (one.isMe ? '⭐ ' : '') + '<span class="tm-lu-nm">' + esc(one.name) + '</span>' +
                (busy ? '<span class="tm-lu-by">第' + one.busyRound + '轮未打完</span>'
                      : (one.pendingMatch ? '<span class="tm-lu-by">M' + one.pendingMatch + '</span>' : '')) +
                (one.canRemove
                    ? '<button type="button" class="tm-del js-lu-del" data-mid="' + esc(one.mid) +
                      '" data-name="' + esc(one.name) + '" title="移出出战名单">✕</button>'
                    : '') +
                '</span>';
        }).join('');

        var ops = [];
        var iAmHere = !!(v.mid && v.side === side && v.alive);
        var mine = null;
        list.forEach(function (o) { if (o.isMe) mine = o; });
        if (iAmHere) {
            ops.push(mine
                ? '<button type="button" class="tm-btn ghost js-lu-del" data-mid="' + esc(v.mid) +
                  '" data-name="我的报名">✕ 撤回我的报名</button>'
                : '<button type="button" class="tm-btn js-lu-add" data-mid="' + esc(v.mid) + '">⚔ 我要出战</button>');
        }
        var canNom = !!(v.canNominate && v.canNominate[side]);
        if (canNom) {
            ops.push('<details class="tm-lu-fold js-lu-fold" data-side="' + side + '"' + (luOpen[side] ? ' open' : '') + '>' +
                '<summary>' + (v.admin ? '点名 / 帮队友报名' : '帮队友报名') + '</summary>' +
                '<div class="tm-lu-ops" style="margin-top:8px">' +
                '<input class="tg-input js-lu-filter" data-side="' + side + '" autocomplete="off" value="' +
                    esc(luFilter[side]) + '" placeholder="输入昵称 / 战网 ID 筛选" style="flex:1;min-width:150px">' +
                '</div>' +
                '<div class="tm-lu-cand" id="tm-lu-cand-' + side + '">' + luCandHtml(side, luFilter[side]) + '</div>' +
                '</details>');
        }

        var readyN = ((lu.ready || {})[side]) || 0;
        return '<div class="tm-lu-col ' + (side === 'A' ? 'a' : 'b') + '">' +
            '<div class="tm-lu-head"><span class="tm-lu-name">' + esc(t ? t.name : side) + '</span>' +
            '<span class="tm-lu-cnt">已报名 <b class="gold">' + list.length + '</b> 人' +
                (list.length > readyN ? '（<span class="wait">可出战 ' + readyN + ' 人</span>）' : '') +
                ' · 在场 ' + (t ? t.alive : '?') + ' 人</span></div>' +
            '<div class="tm-lu-list">' + (pills || '<span class="tm-lu-by">还没有人报名</span>') + '</div>' +
            (ops.length ? '<div class="tm-lu-ops">' + ops.join('') + '</div>' : '') +
            '</div>';
    }

    function renderLineup() {
        var box = qs('#tm-lineup');
        if (!box) return;
        if (!state || !state.team || !state.lineup) { box.innerHTML = ''; return; }
        var lu = state.lineup;
        var tA = state.teams[0], tB = state.teams[1];
        var cA = (lu.counts || {}).A || 0, cB = (lu.counts || {}).B || 0;
        var rA = (lu.ready || {}).A || 0, rB = (lu.ready || {}).B || 0;   // 前面轮次都打完、真能上场的人
        var minN = Math.min(rA, rB), maxN = Math.max(rA, rB);
        var busyN = lu.busyTotal || 0;
        var next = (lu.round > lu.curRound);

        var bits = ['这份名单用于 <b class="gold">' + esc(lu.label) + '</b>'];
        bits.push('已报名：' + esc(tA.name) + ' <b class="gold">' + cA + '</b> 人 / ' +
                  esc(tB.name) + ' <b class="gold">' + cB + '</b> 人');
        if (busyN > 0) {
            bits.push('其中 <b class="wait">' + busyN + '</b> 人前面轮次还没打完（<b>生成时会先跳过</b>，打完自动算进来）');
        }
        if (minN > 0) {
            bits.push('可出战 ' + (rA + rB) + ' 人 → 将生成 <b class="gold">' + minN + '</b> 场' +
                (maxN > minN ? '，多出的 ' + (maxN - minN) + ' 人本轮轮空' : ''));
        } else {
            bits.push('两边都有人「前面轮次打完」了就能生成对阵');
        }
        /* 进度提示单独一行（塞进状态条会让它变两行、按钮也被挤走） */
        var pendRound = 0, pendN = 0;
        (state.rounds || []).forEach(function (r) {
            if (!pendRound && r.pending > 0 && r.round <= lu.round) { pendRound = r.round; pendN = r.pending; }
        });
        var hint = '';
        if (pendRound) {
            hint = '第 ' + pendRound + ' 轮还剩 <b class="wait">' + pendN + '</b> 场没打完 —— 名单凑齐点「按名单生成」就能开打，' +
                '<b>不用等第 ' + pendRound + ' 轮结束</b>（生成后两边在「我的对战」上报比分即可）';
        } else if (next && lu.curTotal > 0) {
            hint = esc(lu.curLabel) + '已全部打完，可以开 ' + esc(lu.label) + ' 了';
        }

        var genBtn = '';
        if (isAdmin) {
            genBtn = '<button type="button" class="tm-btn' + (minN > 0 ? '' : ' ghost') + '" id="tm-lu-gen"' +
                (minN > 0 ? '' : ' disabled') + '>' +
                (minN > 0 ? '⚔ 按名单生成' + esc(lu.label) + '（' + minN + ' 场）'
                          : (busyN > 0 ? '按名单生成对阵（前面轮次还没打完）' : '按名单生成对阵（两队都要有人）')) + '</button>';
        }

        var tip = '';
        if (isAdmin && next && lu.curPending === 0 && minN > 0) {
            tip = '<div class="tm-lu-logrow">👉 ' + esc(lu.curLabel) + '已经打完，点上面按钮就能开' + esc(lu.label) +
                  '（名单会清空，下一轮重新报名）</div>';
        } else if (!isAdmin && !lu.viewer.mid) {
            tip = '<div class="tm-lu-logrow">想上场的话，请用<b>报名时的账号</b>登录（手机端底部「我的」／电脑端右上角），刷新本页即可点「⚔ 我要出战」。</div>';
        } else if (!isAdmin && lu.viewer.mid && !lu.viewer.alive) {
            tip = '<div class="tm-lu-logrow">你已被淘汰，只能围观啦（下一届再来）。</div>';
        }

        var log = (lu.log || []).slice(0, 6).map(function (g) {
            return esc(g.name) + (g.act === 'del' ? ' 被移出' : ' 加入') +
                (g.byName ? '（' + esc(g.byName) + '）' : '') + (g.at ? ' · ' + esc(g.at.slice(5, 16)) : '');
        });
        var logHtml = log.length
            ? '<details class="tm-lu-fold" style="margin-top:12px"><summary>最近名单变动</summary>' +
              '<div class="tm-lu-logrow">' + log.join('<br>') + '</div></details>'
            : '';

        box.innerHTML = '<div class="tm-lu-bar">' + bits.join(' · ') + genBtn + '</div>' +
            (hint ? '<div class="tm-lu-logrow">' + hint + '</div>' : '') +
            '<div class="tm-lu-grid">' + luColHtml('A', tA, lu) + luColHtml('B', tB, lu) + '</div>' +
            tip + logHtml;
        bindLineup();
    }

    /** 只绑「报名」按钮（候选列表刷新后单独调用，避免重复绑定） */
    function bindLuAdds(root) {
        qsa('.js-lu-add', root || document).forEach(function (b) {
            b.addEventListener('click', function () {
                b.disabled = true;
                api('lineup', { method: 'POST', body: { act: 'add', mid: b.getAttribute('data-mid') } })
                    .then(function (j) { toast(j.message); return load(); })
                    .catch(function (e) { toast(e.message, true); b.disabled = false; });
            });
        });
    }

    function bindLineup() {
        bindLuAdds();
        qsa('.js-lu-del').forEach(function (b) {
            b.addEventListener('click', function (ev) {
                ev.stopPropagation();
                var nm = b.getAttribute('data-name') || '这位选手';
                if (!confirm('把「' + nm + '」移出出战名单？\n\n· 只是本轮不上场，之后还能重新报名\n· 不淘汰、不影响战绩')) return;
                b.disabled = true;
                api('lineup', { method: 'POST', body: { act: 'del', mid: b.getAttribute('data-mid') } })
                    .then(function (j) { toast(j.message); return load(); })
                    .catch(function (e) { toast(e.message, true); b.disabled = false; });
            });
        });
        qsa('.js-lu-fold').forEach(function (d) {
            d.addEventListener('toggle', function () {
                var side = d.getAttribute('data-side');
                if (side) luOpen[side] = d.open;
            });
        });
        qsa('.js-lu-filter').forEach(function (inp) {
            inp.addEventListener('input', function () {
                var side = inp.getAttribute('data-side');
                luFilter[side] = inp.value;
                var c = qs('#tm-lu-cand-' + side);
                if (c) { c.innerHTML = luCandHtml(side, inp.value); bindLuAdds(c); }
            });
        });
        var gen = qs('#tm-lu-gen');
        if (gen && !gen.disabled) {
            gen.addEventListener('click', function () {
                var lu = state.lineup || {};
                if (!confirm('按出战名单生成「' + (lu.label || '') + '」的对阵？\n\n' +
                    '· 只排「前面轮次都打完」的人；前面还有没打完的会先跳过（他们打完自动算进来）\n' +
                    '· 名单里的人随机一对一配对\n' +
                    '· 没进名单 / 被跳过的人本轮轮空（不淘汰、不算输）\n' +
                    '· 生成后双方立刻就能打（在「我的对战」上报比分），不用等前面的轮次结束\n' +
                    '· 生成后名单清空，下一轮重新报名')) return;
                gen.disabled = true;
                api('lineup_pairs', { method: 'POST', body: {} })
                    .then(function (j) { toast(j.message); return load(); })
                    .catch(function (e) { toast(e.message, true); gen.disabled = false; });
            });
        }
    }

    /* ================= 击败榜（已击败的对手数 + 排名） ================= */

    var btMode = 'top';     // top 前 10 名 / ranked 有击倒数的全部 / all 所有人（含 0 击倒）
    var btOpen = {};        // mid => 是否展开「击败了谁」

    function renderBeats() {
        var box = qs('#tm-beats');
        if (!box) return;
        if (!state || !state.team || !state.beats) { box.innerHTML = ''; return; }
        var rows = state.beats.rows || [];
        var tot = state.beats.totals || { A: 0, B: 0 };
        var tA = state.teams[0], tB = state.teams[1];
        var ranked = rows.filter(function (r) { return r.count > 0; });
        if (!ranked.length) {
            box.innerHTML = '<div class="tm-empty">还没有人击败过对手 —— 第一场比赛出结果后，这里会自动排出来。</div>';
            return;
        }
        var show = (btMode === 'all') ? rows : ((btMode === 'ranked') ? ranked : rows.slice(0, 10));
        var sum = '<div class="tm-bt-sum">' +
            '<span class="tm-bt-side">' + esc(tA.name) + ' 合计击败 <b>' + (tot.A || 0) + '</b> 人</span>' +
            '<span class="tm-bt-vs">VS</span>' +
            '<span class="tm-bt-side">' + esc(tB.name) + ' 合计击败 <b>' + (tot.B || 0) + '</b> 人</span>' +
            '<span class="tm-hint" style="margin-left:auto">已有 ' + ranked.length + ' 人有击倒数（共 ' + rows.length + ' 人参赛）</span>' +
            '</div>';
        var list = show.map(function (r) {
            var open = !!btOpen[r.mid];
            var beats = (r.beats || []).map(function (b) {
                var sc = (b.scoreMe === null || b.scoreOpp === null) ? '' : '（' + b.scoreMe + ' : ' + b.scoreOpp + '）';
                return '· 第 ' + b.round + ' 轮 击败 <b>' + esc(b.name) + '</b>' + sc +
                    (b.at ? ' <span class="tm-lu-by">' + esc(String(b.at).slice(5, 10)) + '</span>' : '');
            }).join('<br>');
            var canOpen = (r.count > 0);
            return '<div class="tm-bt-row side' + (r.side === 'A' ? 'a' : 'b') +
                    (r.rank === 1 && r.count > 0 ? ' top' : '') + (r.alive ? '' : ' out') + '">' +
                '<span class="tm-bt-rank">' + (r.count > 0 ? '#' + r.rank : '—') + '</span>' +
                '<span class="tm-bt-name">' + esc(r.name) +
                    (r.count > 0 ? '<span class="tm-beat-chip">已击败 ' + r.count + ' 人</span>' : '') + '</span>' +
                '<span class="tm-bt-side">' + esc(r.sideName) + (r.alive ? '' : ' · 已离场') + '</span>' +
                '<span class="tm-bt-rec">出场 ' + r.played + ' · ' + r.wins + ' 胜 ' + r.losses + ' 负</span>' +
                (canOpen ? '<button type="button" class="tm-mini js-bt-toggle" data-mid="' + esc(r.mid) + '">' +
                    (open ? '收起 ▴' : '击败了谁 ▾') + '</button>' : '') +
                '</div>' +
                (canOpen && open ? '<div class="tm-bt-beats">' + beats + '</div>' : '');
        }).join('');
        var moreTxt = (btMode === 'top')
            ? '看有击倒的全部 ' + ranked.length + ' 人'
            : (btMode === 'ranked' ? '连 0 击倒也显示（' + rows.length + ' 人）' : '只看前 10 名');
        box.innerHTML = sum + '<div class="tm-bt-list">' + list + '</div>' +
            (rows.length > 10
                ? '<div class="tm-bt-more"><button type="button" class="tm-mini" id="tm-bt-more">' +
                  moreTxt + '</button></div>'
                : '');
        bindBeats();
    }

    function bindBeats() {
        qsa('.js-bt-toggle').forEach(function (b) {
            b.addEventListener('click', function () {
                var mid = b.getAttribute('data-mid');
                btOpen[mid] = !btOpen[mid];
                renderBeats();
            });
        });
        var more = qs('#tm-bt-more');
        if (more) more.addEventListener('click', function () {
            btMode = (btMode === 'top') ? 'ranked' : (btMode === 'ranked' ? 'all' : 'top');
            renderBeats();
        });
    }

    /* ================= 主办方操作台：「手动指定为一场对局」的下拉 ================= */

    /** 该成员在第 round 轮之前还有没有没打完的场次（前端自算，用于下拉里标注） */
    function busyForRound(mid, round) {
        var b = 0;
        ((state && state.matches) || []).forEach(function (x) {
            if (x.round >= round || x.status === 'confirmed') return;
            if (x.aMid === mid || x.bMid === mid) b = x.round;
        });
        return b;
    }

    /**
     * 填充「排到哪一轮」+ 两队选手下拉。
     * 轮次默认选「下一轮」（= 出战名单要排的那一轮）：第 1 轮通常已经排满，
     * 想约下一轮的对手就得先切轮次；要往本轮补一场就手动切回当前轮。
     */
    function fillForceSelects() {
        if (!state || !state.team) return;
        var selR = qs('#tm-force-round'), selA = qs('#tm-force-a'), selB = qs('#tm-force-b');
        if (!selR || !selA || !selB) return;

        var curR = state.currentRound | 0;
        var nextR = ((state.lineup || {}).round) || curR;      // 后端算好的「你现在正在排的那一轮」
        var list = [], seen = {};
        var push = function (v, t) { if (seen[v]) return; seen[v] = 1; list.push({ v: v, t: t }); };
        var curInfo = (state.rounds || []).filter(function (x) { return x.round === curR; })[0];
        push(curR, '第 ' + curR + ' 轮（当前轮 · ' + (curInfo ? '未打 ' + curInfo.pending + ' 场' : '还没有对阵') + '）');
        /* 后面已经排过的轮次也列出来 —— 比如第 2 轮先排了 2 场，可以继续往里加人 */
        var maxR = curR;
        (state.rounds || []).forEach(function (r) {
            if (r.round > maxR) maxR = r.round;
            if (r.round <= curR) return;
            push(r.round, '第 ' + r.round + ' 轮（已排 ' + r.total + ' 场 · 未打 ' + r.pending + '）');
        });
        var emptyR = (nextR > maxR) ? nextR : (maxR + 1);      // 下一个还没有对阵的轮次
        if (!seen[emptyR]) push(emptyR, '第 ' + emptyR + ' 轮（新的一轮 · 还没有对阵）');

        var keep = parseInt(selR.value, 10) || 0;
        if (!seen[keep]) keep = nextR;
        selR.innerHTML = list.map(function (o) { return '<option value="' + o.v + '">' + o.t + '</option>'; }).join('');
        selR.value = String(keep);
        var rd = parseInt(selR.value, 10) || curR;

        var keepA = selA.value, keepB = selB.value;
        var fill = function (t) {
            return (t.members || []).filter(function (m) { return m.alive; }).map(function (m) {
                var b = busyForRound(m.mid, rd);
                return '<option value="' + esc(m.mid) + '">' + esc(m.name) +
                    (b > 0 ? '（第' + b + '轮未打完）' : '') + '</option>';
            }).join('');
        };
        selA.innerHTML = fill(state.teams[0]);
        selB.innerHTML = fill(state.teams[1]);
        var reselect = function (sel, v) {
            Array.prototype.forEach.call(sel.options, function (o) { if (o.value === v) sel.value = v; });
        };
        if (keepA) reselect(selA, keepA);
        if (keepB) reselect(selB, keepB);

        if (!selR.getAttribute('data-bound')) {         // 切轮次要重算「谁第N轮未打完」的标注
            selR.setAttribute('data-bound', '1');
            selR.addEventListener('change', function () { fillForceSelects(); });
        }
    }

    function render() {
        renderHead(); renderSetup(); renderMatch(); renderTeams(); renderRound(); renderAll();
        renderMe(); renderLineup(); renderBeats(); renderAdmin();
        if (state && state.team) {
            document.title = state.eventName + ' · 战队对阵';
        }
    }

    /* ================= 搜索 ================= */

    /** 一键复制（HTTPS 用剪贴板 API，微信 / 旧内核回退 execCommand）—— 与「赛程对阵」页的复制行为一致 */
    function copyText(t, btn) {
        var old = btn ? btn.textContent : '';
        function ok() {
            toast('已复制，直接粘贴发群就行');
            if (btn) {
                btn.textContent = '✓ 已复制';
                setTimeout(function () { btn.textContent = old; }, 1600);
            }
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
        if (!t) { fail(); return; }
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(t).then(ok, fallback);
        } else fallback();
    }

    /** 给 root 内所有 .js-copy 按钮绑定复制（同一按钮只绑一次） */
    function bindCopy(root) {
        qsa('.js-copy', root || document).forEach(function (b) {
            if (b.getAttribute('data-copy-bound') === '1') return;
            b.setAttribute('data-copy-bound', '1');
            b.addEventListener('click', function () { copyText(b.getAttribute('data-copy'), b); });
        });
    }

    function renderSearchResults(j) {
        var box = qs('#tm-search-result');
        if (!box) return;
        var rs = j.results || [];
        if (!rs.length) {
            box.innerHTML = '<div class="tm-empty">没有找到「' + esc(j.query) + '」，试试只输入名字的前几个字。</div>';
            return;
        }
        box.innerHTML = rs.map(function (r) {
            var oppNames = (r.opponents || []).map(function (o) { return o.name; });
            var opp = oppNames.map(function (n) { return '<b class="gold">' + esc(n) + '</b>'; }).join('、');
            var line = (r.opponents && r.opponents.length)
                ? (esc(r.roundLabel) + ' 对手：' + opp)
                : (r.alive ? '本轮轮空休战（暂无对手）' : '该选手已被淘汰出局');
            /* 一键复制对手昵称（战网 ID 含 #数字，方便直接加好友） */
            var copyBtn = oppNames.length
                ? ' <button type="button" class="tm-mini js-copy" data-copy="' + esc(oppNames.join('、')) +
                  '" title="复制对手昵称">📋 复制对手</button>'
                : '';
            return '<div class="tm-sr">' +
                '<div class="tm-sr-head"><b>' + esc(r.name) + '</b>' +
                '<span class="tm-tag">' + esc(r.sideName) + ' · ' + (r.alive ? '在场' : '已淘汰') + '</span></div>' +
                '<div class="tm-sr-body">' + line + copyBtn + '</div>' +
                '</div>';
        }).join('');
        bindCopy(box);
    }

    function doSearch() {
        var inp = qs('#tm-search');
        if (!inp || searching) return;
        var q = String(inp.value || '').trim();
        if (!q) { toast('请输入昵称或战网 ID', true); return; }
        searching = true;
        var url = API + '?action=search&q=' + encodeURIComponent(q) + (EVENT_SLUG ? ('&e=' + encodeURIComponent(EVENT_SLUG)) : '');
        fetch(url, { credentials: 'same-origin' }).then(function (r) { return r.json(); }).then(function (j) {
            searching = false;
            if (!j.ok) { toast(j.message || '查询失败', true); return; }
            renderSearchResults(j);
        }).catch(function (e) {
            searching = false;
            toast(e.message || '查询失败', true);
        });
    }

    /* ================= 主办方操作 ================= */

    /* 「加入阵营」候选：本赛事已通过审核的报名选手（主办方专用，取一次即可）。
       改成「输入即筛 + 点选填入」——原先的 <datalist> 在手机上点开会把全部名单铺成一长条，很难用。 */
    var rosterList = null;
    function loadRosterOnce() {
        if (rosterList) { renderAddCandidates(); return; }
        api('roster', { method: 'GET' }).then(function (j) {
            rosterList = (j && j.roster) || [];
            renderAddCandidates();
        }).catch(function () { rosterList = null; });
    }

    /** 按输入内容筛候选（最多列 30 个），点一下填进输入框 */
    function renderAddCandidates() {
        var box = qs('#tm-add-cand'), inp = qs('#tm-add-name');
        if (!box || !inp) return;
        var q = String(inp.value || '').trim().toLowerCase();
        if (!rosterList || !q) { box.hidden = true; box.innerHTML = ''; return; }
        var hit = rosterList.filter(function (r) { return String(r.name || '').toLowerCase().indexOf(q) >= 0; });
        if (!hit.length) {
            box.hidden = false;
            box.innerHTML = '<span class="tm-cand-tip">没有匹配的报名选手：可直接填完整昵称 / 战网 ID；' +
                '若他还没在本场报名名单里，请先到后台把他加进本场报名。</span>';
            return;
        }
        box.hidden = false;
        box.innerHTML = '<span class="tm-cand-tip">点一下填入（匹配 ' + hit.length + ' 人' +
            (hit.length > 30 ? '，只列前 30' : '') + '）：</span>' +
            hit.slice(0, 30).map(function (r) {
                var hint = r.joined ? ('✔ 已在 ' + r.joined)
                    : (r.team ? ('报名战队：' + (r.team === 'A' ? 'A' : 'B')) : '');
                return '<button type="button" class="tm-cand-btn js-cand" data-name="' + esc(r.name) + '">' +
                    esc(r.name) + (hint ? ' <small style="color:var(--text-muted)">' + esc(hint) + '</small>' : '') +
                    '</button>';
            }).join('');
        qsa('.js-cand', box).forEach(function (b) {
            /* 用 mousedown 抢在输入框失焦之前，点一下就把名字填进去 */
            b.addEventListener('mousedown', function (ev) {
                ev.preventDefault();
                inp.value = b.getAttribute('data-name') || '';
                box.hidden = true;
                box.innerHTML = '';
            });
        });
    }

    /* 「从报名名单建队」：报名时选过战队的直接按所属战队编入，未选战队的平均补进人少的一队。
       （顶部引导卡的「一键建队」和操作台里的同名按钮共用这一份逻辑） */
    function initFromPlayers() {
        var nameAEl = qs('#tm-name-a'), nameBEl = qs('#tm-name-b'), boEl = qs('#tm-bo');
        if (!confirm('按报名时选的战队把「本赛事已通过审核的报名选手」编入两队，并生成首轮全员对阵，确定继续？')) return;
        api('init', { method: 'POST', body: {
                nameA: (nameAEl && nameAEl.value.trim()) || '雾都',
                nameB: (nameBEl && nameBEl.value.trim()) || '啤酒屋',
                fromPlayers: 1,
                bestOf: parseInt((boEl || {}).value, 10) || 3,
                force: 1
            } })
            .then(function (j) { toast(j.message || '建队成功'); return load(); })
            .catch(function (e) { toast(e.message, true); });
    }

    function bindAdmin() {
        var initBtn = qs('#tm-init');
        if (initBtn) initBtn.addEventListener('click', function () {
            var nameA = qs('#tm-name-a').value.trim() || 'A 队';
            var nameB = qs('#tm-name-b').value.trim() || 'B 队';
            var listA = qs('#tm-list-a').value;
            var listB = qs('#tm-list-b').value;
            var bo = parseInt(qs('#tm-bo').value, 10) || 3;
            var force = !!(state && state.team);
            if (force && !confirm('已有阵营战数据，重建会清空现有全部对阵与战绩，确定继续？')) return;
            if (!listA.trim() || !listB.trim()) { toast('请填写两队名单（每行一个）', true); return; }
            api('init', { method: 'POST', body: {
                    nameA: nameA, nameB: nameB, listA: listA, listB: listB, bestOf: bo,
                    force: force ? 1 : 0, seed: 0,
                    windowMin: parseInt((qs('#tm-window-min') || {}).value, 10) || 60,
                    repickMin: parseInt((qs('#tm-repick-min') || {}).value, 10) || 30,
                    publicPick: qs('#tm-public-pick') && qs('#tm-public-pick').checked ? 1 : 0,
                    autoAssign: qs('#tm-auto-assign') && qs('#tm-auto-assign').checked ? 1 : 0
                } })
                .then(function (j) { toast(j.message || '建队成功'); return load(); })
                .catch(function (e) { toast(e.message, true); });
        });

        var fromPlayersBtn = qs('#tm-init-from-players');
        if (fromPlayersBtn) fromPlayersBtn.addEventListener('click', initFromPlayers);

        /* 「加入阵营」输入框：输入即筛候选，点候选填入（不再依赖 datalist） */
        var addName = qs('#tm-add-name');
        if (addName) {
            addName.addEventListener('input', renderAddCandidates);
            addName.addEventListener('focus', renderAddCandidates);
            addName.addEventListener('blur', function () {
                setTimeout(function () { var b = qs('#tm-add-cand'); if (b) { b.hidden = true; b.innerHTML = ''; } }, 200);
            });
        }

        /* 阵营名单调整：开赛后补人（不动已有对阵；可勾选立刻排一场本轮对阵） */
        var addBtn = qs('#tm-add-btn');
        if (addBtn) addBtn.addEventListener('click', function () {
            var sideEl = qs('#tm-add-side'), nameEl = qs('#tm-add-name'), pairEl = qs('#tm-add-pair');
            var side = sideEl ? sideEl.value : 'A';
            var nm = nameEl ? String(nameEl.value || '').trim() : '';
            if (!nm) { toast('请填写要加入的昵称或战网 ID', true); return; }
            var sideName = (state && state.teams && state.teams[side === 'A' ? 0 : 1])
                ? state.teams[side === 'A' ? 0 : 1].name : side;
            if (!confirm('把「' + nm + '」加入『' + sideName + '』阵营？'
                + (pairEl && pairEl.checked ? '\n\n并尝试给他安排一场本轮对阵（对方无空闲选手时改为轮空）。' : '\n\n本轮不安排对手（轮空），下一轮起正常参与。'))) return;
            api('member_add', { method: 'POST', body: {
                    side: side, name: nm, pairNow: (pairEl && pairEl.checked) ? 1 : 0
                } })
                .then(function (j) {
                    toast(j.message);
                    if (nameEl) nameEl.value = '';
                    if (pairEl) pairEl.checked = false;
                    rosterList = null;                        // 名单有变：下次输入重新取候选
                    var cb = qs('#tm-add-cand');
                    if (cb) { cb.hidden = true; cb.innerHTML = ''; }
                    return load().then(function () { if (isAdmin) loadRosterOnce(); });
                })
                .catch(function (e) { toast(e.message, true); });
        });

        var autoBtn = qs('#tm-auto');
        if (autoBtn) autoBtn.addEventListener('click', function () {
            if (!confirm('按当前在场选手随机一一配对（双方人数相等时使用），确定？')) return;
            api('auto_pair', { method: 'POST', body: {} })
                .then(function (j) { toast(j.message || '已配对'); return load(); })
                .catch(function (e) { toast(e.message, true); });
        });

        var settleBtn = qs('#tm-settle');
        if (settleBtn) settleBtn.addEventListener('click', function () {
            if (!confirm('结算并结束本场阵营战？\n\n· 胜负判定：一方全员出局即该方获胜；双方都还有人时，按结算时剩余人数多的一方获胜，人数相同判平。\n· 结算后赛事会标记为「已结束」（赛事中心 / 赛事详情页显示已结束）。\n\n确定结束？')) return;
            api('advance', { method: 'POST', body: { mode: 'settle' } })
                .then(function (j) { toast(j.message || '已结算'); return load(); })
                .catch(function (e) { toast(e.message, true); });
        });

        var resetBtn = qs('#tm-reset');
        if (resetBtn) resetBtn.addEventListener('click', function () {
            if (!confirm('清空本赛事的全部阵营战数据（含对阵与战绩），不可恢复，确定？')) return;
            api('reset', { method: 'POST', body: {} })
                .then(function (j) { toast(j.message || '已清空'); return load(); })
                .catch(function (e) { toast(e.message, true); });
        });

        var testBtn = qs('#tm-selftest');
        if (testBtn) testBtn.addEventListener('click', function () {
            api('selftest', { method: 'GET' })
                .then(function (j) {
                    var bad = (j.cases || []).filter(function (c) { return !c.ok; });
                    toast(j.pass ? '算法自测全部通过（' + j.cases.length + ' 项）' : '自测失败 ' + bad.length + ' 项', !j.pass);
                })
                .catch(function (e) { toast(e.message, true); });
        });

        var settleBtn2 = qs('#tm-settle-window');
        if (settleBtn2) settleBtn2.addEventListener('click', function () {
            if (!confirm('提前结束主匹配窗口并立即抽签？')) return;
            api('settle_window', { method: 'POST', body: {} })
                .then(function (j) { toast(j.message || '已结算'); return load(); })
                .catch(function (e) { toast(e.message, true); });
        });

        var endRepick = qs('#tm-end-repick');
        if (endRepick) endRepick.addEventListener('click', function () {
            if (!confirm('提前结束补选？仍未匹配的选手本轮轮空。')) return;
            api('end_repick', { method: 'POST', body: {} })
                .then(function (j) { toast(j.message || '已结束补选'); return load(); })
                .catch(function (e) { toast(e.message, true); });
        });

        var forceDo = qs('#tm-force-do');
        if (forceDo) forceDo.addEventListener('click', function () {
            var a = qs('#tm-force-a'), b = qs('#tm-force-b'), rd = qs('#tm-force-round');
            if (!a || !b || !a.value || !b.value) { toast('请选择两名选手', true); return; }
            forceDo.disabled = true;
            api('force_match', { method: 'POST', body: { challenger: a.value, target: b.value, round: rd ? rd.value : 0 } })
                .then(function (j) { toast(j.message || '已指定'); forceDo.disabled = false; return load(); })
                .catch(function (e) { toast(e.message, true); forceDo.disabled = false; });
        });

        var cfgSave = qs('#tm-cfg-save');
        if (cfgSave) cfgSave.addEventListener('click', function () {
            api('set_config', { method: 'POST', body: {
                    windowMin: parseInt((qs('#tm-window-min') || {}).value, 10) || 60,
                    repickMin: parseInt((qs('#tm-repick-min') || {}).value, 10) || 30,
                    publicPick: qs('#tm-public-pick') && qs('#tm-public-pick').checked ? 1 : 0,
                    autoAssign: qs('#tm-auto-assign') && qs('#tm-auto-assign').checked ? 1 : 0
                } })
                .then(function (j) { toast(j.message || '参数已更新'); return load(); })
                .catch(function (e) { toast(e.message, true); });
        });

        /* 判 A 胜 / 判 B 胜（已结束的场次 = 改判，会二次确认） */
        document.addEventListener('click', function (e) {
            var b = e.target.closest ? e.target.closest('.js-win') : null;
            if (!b) return;
            var id = parseInt(b.getAttribute('data-id'), 10);
            var w = b.getAttribute('data-w');
            var m = null;
            ((state && state.matches) || []).forEach(function (x) { if (x.id === id) m = x; });
            if (m && m.status === 'confirmed') {
                if (!confirm('M' + id + ' 已有成绩（' + (m.result || '') + '）。\n\n改判会覆盖原比分，并把原胜者改判为淘汰（原负者恢复为在场）。\n确定改判？')) return;
            }
            api('set_result', { method: 'POST', body: { match_id: id, winner: w } })
                .then(function (j) { toast(j.message || '已判定'); return load(); })
                .catch(function (err) { toast(err.message, true); });
        });

        /* 撤销成绩：本场回到「待开赛」，双方可重新上报 */
        document.addEventListener('click', function (e) {
            var b = e.target.closest ? e.target.closest('.js-reopen') : null;
            if (!b) return;
            var id = parseInt(b.getAttribute('data-id'), 10);
            if (!confirm('撤销 M' + id + ' 的成绩？\n\n· 本场回到「待开赛」，比分清空，双方可重新上报\n· 原负者恢复为在场\n· 若原胜者已打过后续轮次，后续场次不会自动重排，请自行核对')) return;
            api('reopen', { method: 'POST', body: { match_id: id } })
                .then(function (j) { toast(j.message || '已撤销'); return load(); })
                .catch(function (err2) { toast(err2.message, true); });
        });

        /* 撤销「还没开打」的单场：直接把这一场删掉（两人本轮变成轮空；不动已打完的场次） */
        document.addEventListener('click', function (e) {
            var b = e.target.closest ? e.target.closest('.js-clear-match') : null;
            if (!b) return;
            var id = parseInt(b.getAttribute('data-id'), 10);
            var m = null;
            ((state && state.matches) || []).forEach(function (x) { if (x.id === id) m = x; });
            var who = m ? ('M' + id + '：' + m.aName + ' vs ' + m.bName) : ('M' + id);
            if (!confirm('撤销 ' + who + '？\n\n· 这一场会被删掉，两人的这一轮变成轮空（不淘汰、不算输）\n' +
                '· 想整轮重排，请用那一轮标题右侧的「↺ 撤销本轮未开打的 N 场」\n' +
                '· 只想改结果的话，请用「判 X 胜」而不是撤销')) return;
            b.disabled = true;
            api('remove_match', { method: 'POST', body: { match_id: id } })
                .then(function (j) { toast(j.message || '已撤销这一场'); return load(); })
                .catch(function (err2) { toast(err2.message, true); b.disabled = false; });
        });

        /* 撤销整轮「还没开打」的场次：参与的人退回出战名单，改完直接重新生成 */
        document.addEventListener('click', function (e) {
            var b = e.target.closest ? e.target.closest('.js-clear-round') : null;
            if (!b) return;
            var r = parseInt(b.getAttribute('data-r'), 10);
            var pend = 0;
            ((state && state.matches) || []).forEach(function (x) { if (x.round === r && x.status !== 'confirmed') pend++; });
            if (!confirm('撤销第 ' + r + ' 轮还没开打的 ' + pend + ' 场？\n\n' +
                '· 这些对阵会被删掉（已经打完的场次不受影响）\n' +
                '· 参与的选手会退回「出战名单」，方便你先改人选\n' +
                '· 撤销后这一轮就空了，名单重新指向第 ' + r + ' 轮，点「按名单生成」即可重排')) return;
            b.disabled = true;
            api('round_clear', { method: 'POST', body: { round: r } })
                .then(function (j) { toast(j.message || '已撤销'); return load(); })
                .catch(function (err2) { toast(err2.message, true); b.disabled = false; });
        });

        /* 展开 / 收起「已结束」场次 */
        document.addEventListener('click', function (e) {
            var b = e.target.closest ? e.target.closest('.js-toggle-done') : null;
            if (!b) return;
            showFinished = !showFinished;
            try { localStorage.setItem('tmShowFinished', showFinished ? '1' : '0'); } catch (e2) {}
            applyDoneFilter(qs('#tm-round'));
        });
    }

    /* ================= 加载 ================= */

    function load() {
        return api('state', { method: 'GET' }).then(function (j) {
            state = j;
            fetchedAt = Date.now();
            render();
        }).catch(function (e) {
            toast(e.message, true);
        });
    }

    function checkAdmin() {
        /* 管理员身份会决定「尚未建队」引导卡的文案与「阵营战况」里的 ✕ 移除按钮，
           拿到结果后整体重绘一次（未加载出数据时先只更引导卡 / 操作台） */
        var done = function () {
            if (state) render();
            else { renderSetup(); renderAdmin(); }
        };
        fetch('api/tournament.php?action=profile', { credentials: 'same-origin' })
            .then(function (r) { return r.json(); })
            .then(function (j) { isAdmin = !!(j && j.ok && j.admin); done(); })
            .catch(function () { isAdmin = false; done(); });
    }

    function init() {
        if (!EVENT_SLUG) {
            var box = qs('#tm-head');
            if (box) box.innerHTML = '<h1 class="tm-title">双战队阵营战</h1><p class="tm-sub">缺少赛事参数（?e=slug）。请从赛事中心进入。</p>';
            return;
        }
        var sInp = qs('#tm-search');
        var sBtn = qs('#tm-search-btn');
        if (sBtn) sBtn.addEventListener('click', doSearch);
        if (sInp) sInp.addEventListener('keydown', function (e) { if (e.key === 'Enter') doSearch(); });

        bindAdmin();
        checkAdmin();
        load();
        setInterval(function () { if (!document.hidden) load(); }, 20000);
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();
