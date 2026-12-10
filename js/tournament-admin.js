/* ============================================================
   长歌杯赛事主办方后台
   ============================================================ */
(function () {
    'use strict';

    var API = 'api/tournament.php';
    var EVENT_SLUG = (function () {          // tournament-admin.html?e=slug → 管理指定赛事
        var m = location.search.match(/[?&]e=([^&]+)/);
        return m ? decodeURIComponent(m[1]) : '';
    })();
    var state = null;
    var amState = null;   // 弹窗上下文
    var sumState = null;  // 赛果总结数据
    var urState = null;   // 未上报名单（@催报弹窗）上下文
    var HS_CLASSES = ['德鲁伊', '猎人', '法师', '圣骑士', '牧师', '潜行者', '萨满', '术士', '战士', '恶魔猎手', '死亡骑士'];
    function clsName(i) { return HS_CLASSES[i - 1] || null; }

    function $(id) { return document.getElementById(id); }
    function qs(sel, root) { return (root || document).querySelector(sel); }
    function qsa(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
    function esc(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }
    function toast(msg, isErr) {
        var t = document.createElement('div');
        t.className = 'tg-toast' + (isErr ? ' err' : '');
        t.textContent = msg;
        document.body.appendChild(t);
        setTimeout(function () { t.remove(); }, 3800);
    }
    function mediaUrl(f) {
        var u = API + '?action=media&file=' + encodeURIComponent(f);
        if (EVENT_SLUG) u += '&e=' + encodeURIComponent(EVENT_SLUG);
        return u;
    }

    function api(action, opts) {
        opts = opts || {};
        var url = API + '?action=' + encodeURIComponent(action);
        if (EVENT_SLUG) url += '&e=' + encodeURIComponent(EVENT_SLUG);
        if (opts.query) url += '&' + opts.query;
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
                var e = new Error('服务器返回异常（HTTP ' + r.status + '）');
                e.status = r.status;
                throw e;
            });
        });
    }

    /* ---------- 加载 ---------- */
    function loadAdmin() {
        $('adm-login').hidden = true;
        $('adm-dash').hidden = false;
        return api('admin_state').then(function (j) {
            state = j;
            render();
            /* 报名名单到手后补全「空降擂主」下拉（deck_view 可能比 admin_state 先返回） */
            if (deckAdmin) fillDefenderUi(deckAdmin.defender || {});
        }).catch(function (e) {
            $('adm-dash').hidden = true;
            if (e.status === 400 || e.status === 404) {
                // 赛事标识缺失 / 无效 → 回到赛事选择
                $('adm-login').hidden = true;
                showPicker(e.message);
            } else if (e.status === 401) {
                $('adm-login').hidden = false;
                $('adm-picker').hidden = true;
                setTimeout(function () {
                    var acc = $('adm-account');
                    if (acc) acc.focus(); else $('adm-pass').focus();
                }, 60);
                $('adm-login-msg').textContent = '';
            } else {
                $('adm-login').hidden = false;
                $('adm-picker').hidden = true;
                $('adm-login-msg').textContent = e.message;
            }
        });
    }

    /* ---------- 赛事选择视图（未带 e= 时进入） ---------- */
    function showPicker(msg) {
        $('adm-login').hidden = true;
        $('adm-dash').hidden = true;
        $('adm-picker').hidden = false;
        $('picker-msg').textContent = msg || '';
        loadPickerEvents();
    }

    function loadPickerEvents() {
        var tip = $('picker-tip');
        var list = $('picker-events');
        tip.innerHTML = '选择要运营的比赛，或创建一场新赛事。每场比赛有独立的报名 / 对阵 / 战报 / 赞助数据，账号库与站点收款人全场共用。';
        $('picker-msg').textContent = '';
        api('event_list').then(function (j) {
            if (!j.admin) {
                list.innerHTML = '<div class="ev-empty"><span class="big">🔒</span>请使用<b>主办方账号</b>登录后管理赛事。<br>' +
                    (j.login ? '' : '如果你已是主办方，请先登录：') + '</div>';
                $('picker-foot').hidden = true;
                // 弹起登录
                $('adm-login').hidden = false;
                setTimeout(function () { var acc = $('adm-account'); if (acc) acc.focus(); else $('adm-pass').focus(); }, 60);
                return;
            }
            $('picker-foot').hidden = false;
            if (!j.events.length) {
                list.innerHTML = '<div class="ev-empty"><span class="big">🏟️</span>还没有任何赛事。<br>点击上方<b>「＋ 创建新赛事」</b>开始举办第一场比赛！</div>';
                return;
            }
            list.innerHTML = j.events.map(function (ev) {
                var st = ev.regOpen ? '<span class="badge on">报名中</span>'
                    : ev.stage === 'active' ? '<span class="badge warn">进行中 · 第 ' + (ev.round || 1) + ' 轮</span>'
                    : '<span class="badge off">已结束</span>';
                return '<article class="ev-card st-' + ev.stage + '">' +
                    '<div class="ev-card-head"><div class="ev-card-title">' +
                    '<div class="line">' + st + '<h3>' + esc(ev.name) + '</h3></div>' +
                    (ev.subtitle ? '<p class="ev-sub">' + esc(ev.subtitle) + '</p>' : '') +
                    '</div>' +
                    '<div class="ev-enter"><a class="admin-btn primary" href="tournament-admin.html?e=' + encodeURIComponent(ev.slug) + '">管理该赛事 →</a></div>' +
                    '</div>' +
                    '<div class="ev-foot"><div class="ev-stats">' +
                    '<span>报名 <b>' + ev.playerCount + '</b> 人</span>' +
                    '<span class="gold">已确认 <b>' + ev.approvedCount + '</b> 人</span>' +
                    (ev.regDeadline ? '<span>截止 <b>' + esc(ev.regDeadline) + '</b></span>' : '') +
                    '</div></div></article>';
            }).join('');
        }).catch(function (e) {
            $('picker-msg').textContent = e.message;
        });
    }

    function openNewEventModal() {
        var r = { kind: 'event_new' };
        amState = r;
        openModal('＋ 创建新赛事',
            '<div class="ev-form-grid">' +
            '<div class="tg-field"><label>赛事名称 <b>*</b></label><input class="tg-input" id="ne2-name" maxlength="60" placeholder="例如：第二届长歌杯"></div>' +
            '<div class="tg-field"><label>赛事标识（slug，网址用，创建后不可改）<b>*</b></label><input class="tg-input" id="ne2-slug" maxlength="40" placeholder="例如：zhangge-cup-2" style="font-family:Consolas,monospace"></div>' +
            '<div class="tg-field"><label>副标题</label><input class="tg-input" id="ne2-subtitle" maxlength="100"></div>' +
            '<div class="tg-field"><label>主办方</label><input class="tg-input" id="ne2-organizer" maxlength="40"></div>' +
            '</div>' +
            '<div class="tg-field"><label>报名截止（可留空）</label><input class="tg-input" id="ne2-deadline" maxlength="30" placeholder="例如：9 月 20 日 20:00"></div>' +
            '<label style="display:flex;gap:8px;align-items:center;margin:2px 0 6px;font-size:13px;color:var(--text-muted)"><input type="checkbox" id="ne2-regopen" checked> 创建后立即开放报名</label>' +
            '<label style="display:flex;gap:8px;align-items:center;margin-bottom:12px;font-size:13px;color:var(--text-muted)"><input type="checkbox" id="ne2-autoapprove" checked> 报名后自动通过（关闭则逐个审核）</label>',
            '创建赛事');
    }

    /* ---------- 开启下一期：以当前赛事为模板创建新一期 ----------
       自动推算「届数」与 slug，复用赛制 / 规则 / 公告，成绩与名单默认不带入。 */
    var CN_DIG = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
    function cn2int(s) {
        if (!s) return NaN;
        if (s === '十') return 10;
        var m = String(s).match(/^([一二三四五六七八九])?十([一二三四五六七八九])?$/);
        if (m) return (m[1] ? CN_DIG.indexOf(m[1]) : 1) * 10 + (m[2] ? CN_DIG.indexOf(m[2]) : 0);
        var i = CN_DIG.indexOf(s);
        return i > 0 ? i : NaN;
    }
    function int2cn(n) {
        if (n <= 0) return '';
        if (n < 10) return CN_DIG[n];
        if (n < 20) return '十' + (n % 10 ? CN_DIG[n % 10] : '');
        if (n < 100) return CN_DIG[Math.floor(n / 10)] + '十' + (n % 10 ? CN_DIG[n % 10] : '');
        return String(n);
    }
    /* 第十四届魔王杯 → 第十五届魔王杯；第 14 届 → 第 15 届 */
    function bumpSeasonText(name) {
        name = String(name || '');
        if (/\d/.test(name)) {
            return name.replace(/(\d+)(?![\s\S]*\d)/, function (m) { return String(parseInt(m, 10) + 1); });
        }
        var m = name.match(/([一二三四五六七八九十]{1,3})(?=(届|期))/);
        if (m) {
            var n = cn2int(m[1]);
            if (!isNaN(n)) return name.replace(m[1], int2cn(n + 1));
        }
        return name;
    }
    /* mowang-cup-13 → mowang-cup-14；无数字则追加 -2 */
    function bumpSlug(slug) {
        var m = String(slug || '').match(/^(.*?)(\d+)$/);
        if (m) return m[1] + (parseInt(m[2], 10) + 1);
        return slug ? slug + '-2' : '';
    }

    function openNextSeasonModal() {
        var ev = (state && state.event) || {};
        var curSlug = (state && state.slug) || EVENT_SLUG || '';
        var curName = ev.name || '';
        amState = { kind: 'event_clone' };
        openModal('↻ 开启下一期（复制本届设置）',
            '<p class="tg-hint" style="margin:0 0 10px">以「' + esc(curName) + '」为模板新建一期：赛制 / 规则 / 公告会复制过去，本期的成绩与名单默认不带入；<b>本期数据原样保留</b>，勾选下方可同时封存（在赛事中心隐藏）。</p>' +
            '<div class="ev-form-grid">' +
            '<div class="tg-field"><label>新一期名称 <b>*</b></label><input class="tg-input" id="ns-name" maxlength="60" value="' + esc(bumpSeasonText(curName)) + '"></div>' +
            '<div class="tg-field"><label>新一期标识（slug，创建后不可改）<b>*</b></label><input class="tg-input" id="ns-slug" maxlength="40" value="' + esc(bumpSlug(curSlug)) + '" style="font-family:Consolas,monospace"></div>' +
            '<div class="tg-field"><label>副标题</label><input class="tg-input" id="ns-subtitle" maxlength="100" value="' + esc(ev.subtitle || '') + '"></div>' +
            '<div class="tg-field"><label>主办方署名</label><input class="tg-input" id="ns-organizer" maxlength="40" value="' + esc(ev.organizer || '') + '"></div>' +
            '</div>' +
            '<label style="display:flex;gap:8px;align-items:center;margin:6px 0;font-size:13px;color:var(--text-muted)"><input type="checkbox" id="ns-copyconfig" checked> 复制本届赛制 / 规则 / 公告 / 赛程等设置</label>' +
            '<label style="display:flex;gap:8px;align-items:center;margin:6px 0;font-size:13px;color:var(--text-muted)"><input type="checkbox" id="ns-copyplayers"> 带入本届报名名单（一般不用勾，新一期重新报名）</label>' +
            '<label style="display:flex;gap:8px;align-items:center;margin:6px 0;font-size:13px;color:var(--text-muted)"><input type="checkbox" id="ns-archive" checked> 封存本届（在赛事中心隐藏当前赛事，数据保留）</label>',
            '创建新一期');
    }

    /* ---------- 渲染 ---------- */
    function render() {
        var ev = state.event, sum = state.summary;
        $('ev-name-top').textContent = ev.name;
        var slug = state.slug || EVENT_SLUG;
        $('adm-view-player').href = 'tournament.html?e=' + encodeURIComponent(slug);
        $('adm-switch').title = '切换管理其他赛事';
        renderAlert();
        renderStats(ev, sum);
        fillSettings(ev);
        renderPlayers();
        renderMatches();
        renderSponsor();
        renderStreams();
    }

    function renderAlert() {
        var box = $('adm-alert');
        var tips = [];
        if (state.sponsorCfg && state.sponsorCfg.open) {
            var spPend = (state.sponsorFlows || []).filter(function (f) { return f.status === 'pending'; }).length;
            if (spPend > 0) tips.push('有 <b style="color:var(--gold)">' + spPend + '</b> 笔赞助待确认到账（请在「赞助 / 收款」处理）');
        }
        if (state.summary.pending > 0) tips.push('有 <b>' + state.summary.pending + '</b> 名选手等待报名审核');
        if (state.summary.disputed > 0) tips.push('有 <b style="color:var(--red)">' + state.summary.disputed + '</b> 场争议比赛等待仲裁');
        var stmPend = (state.streams || []).filter(function (s) { return s.status === 'pending'; }).length;
        if (stmPend > 0) tips.push('有 <b style="color:var(--gold)">' + stmPend + '</b> 条直播 / 转播申请待审核（请在「直播 / 转播」处理）');
        if (evStageState().stage === 'signup' && state.summary.approved > 0) {
            tips.push(isTeamBattle()
                ? '本赛事为<b>双战队阵营战</b>，已确认 <b>' + state.summary.approved + '</b> 名选手；请到「战队对阵」页建立阵营并生成首轮对阵'
                : '已确认 <b>' + state.summary.approved + '</b> 名选手，可在「赛事设置」中生成对阵开始比赛');
        }
        if (evStageState().stage === 'active') {
            var urAll = collectUnreported(true);
            if (urAll.list.length) {
                tips.push('有 <b style="color:var(--gold)">' + urAll.list.length + '</b> 人尚未上报比分（「对阵与战绩审批」→ 📢 未上报名单 可一键生成 @ 催报文本）');
            }
        }
        if (evStageState().stage === 'signup' && state.summary.approved === 0 && !state.event.regOpen) {
            tips.push('当前无已确认选手且报名已关闭，可重新开启报名');
        }
        var regLimitN = parseInt(state.event.regLimit || 0, 10);
        var regUsedN = parseInt(state.event.regUsed || 0, 10);
        if (evStageState().stage === 'signup' && regLimitN > 0 && regUsedN >= regLimitN && state.event.regOpen) {
            tips.push('报名人数已达上限（' + regLimitN + ' 人），新选手将无法报名；如需扩容请在「赛事设置」调整人数上限');
        }
        if (!tips.length) { box.innerHTML = ''; return; }
        box.innerHTML = '📌 ' + tips.join('；') + '。';
    }

    function evStageState() { return state.event; }

    /* 双战队阵营战（event.json 配了 vsTeams 两队）：对阵由阵营战引擎在 team.html 生成，
       后台的「生成 / 重抽第 1 轮对阵」对它无效，这里统一做识别与引导，避免误生成一份普通签表。 */
    function isTeamBattle() {
        var ev = state && state.event;
        if (!ev) return false;
        if (ev.format === 'vsroll') return false;               // 战队全交叉净胜赛：仍走后台生成对阵
        if (ev.teamMode) return true;
        return !!(ev.vsTeams && ev.vsTeams.length >= 2);
    }
    function teamBattleUrl() {
        return 'team.html' + (EVENT_SLUG ? ('?e=' + encodeURIComponent(EVENT_SLUG)) : '');
    }

    function renderStats(ev, sum) {
        var stageCls = ev.stage === 'signup' ? 'wait' : ev.stage === 'active' ? 'info' : 'ok';
        var stageTxt = ev.stage === 'signup' ? '报名阶段' : ev.stage === 'active'
            ? (function () {
                var lab = '第 ' + (ev.round || 1) + ' 轮';
                if (ev.format === 'double' || ev.format === 'grouped' || ev.format === 'roundtable' || ev.format === 'mixed') {
                    var s = (state.roundStats || []).filter(function (x) { return x.round === ev.round; })[0];
                    lab = (s && s.label) ? s.label : ('阶段 ' + (ev.round || 1));
                }
                return '进行中 · ' + lab;
            })()
            : '已结束';
        var champ = '';
        if (ev.stage === 'finished') {
            champ = '';
            var pl = (state.players || []).filter(function (p) { return String(p.uid) === String(ev.champion); })[0];
            champ = pl ? (pl.nick + '（' + pl.battletag + '）') : ('选手#' + ev.champion);
        }
        $('adm-stats').innerHTML =
            stat('当前阶段', stageTxt, stageCls) +
            stat('报名通过', sum.approved, '') +
            stat('待审核', sum.pending, sum.pending ? 'wait' : '') +
            stat('进行中/完成场次', sum.pendingMatches + ' / ' + sum.confirmed, '') +
            stat('争议待仲裁', sum.disputed, sum.disputed ? 'no' : '') +
            stat('总对局数', sum.matches, '') +
            stat('冠军', champ || '—', ev.stage === 'finished' ? 'ok' : 'dim');
    }

    function stat(label, val, cls) {
        return '<div class="stat-card"><b style="' + (cls === 'wait' ? 'color:var(--gold)' : cls === 'no' ? 'color:var(--red)' : cls === 'ok' ? 'color:var(--green)' : '') + '">' +
            esc(val == null ? '' : String(val)) + '</b><span>' + esc(label) + '</span></div>';
    }

    /* ---------- 赛果总结 / 战报 ---------- */
    function loadSummary() {
        var box = $('summary-box');
        if (!box) return Promise.resolve();
        box.innerHTML = '<p class="tg-hint">正在生成总结…</p>';
        return api('summary').then(function (j) {
            sumState = j;
            renderSummary(j);
        }).catch(function (e) {
            sumState = null;
            box.innerHTML = '<p class="tg-hint" style="color:var(--red)">生成失败：' + esc(e.message) + '</p>';
        });
    }

    function sumTable(cols, bodyHtml) {
        return '<div class="tbl-wrap"><table class="data-table admin-table"><thead><tr>' +
            cols.map(function (c) { return '<th>' + esc(c) + '</th>'; }).join('') +
            '</tr></thead><tbody>' + bodyHtml + '</tbody></table></div>';
    }

    function renderSummary(j) {
        var box = $('summary-box');
        if (!box || !j) return;
        var s = j.stats || {};
        var pod = j.podium || {};
        var ev = j.event || {};
        var h = '';

        h += '<div class="admin-alert">📌 ' + esc(j.stageText || '') + ' · 数据截至 ' + esc(j.generatedAt || '') +
            '　|　' + esc(ev.formatName || '') + ' · ' + esc(ev.bestOfText || '') + '</div>';

        /* 战队全交叉净胜赛：以「两队净胜 + 队员净胜榜 + 奖金结算表」替代个人名次与战绩排行 */
        if (j.vsRank) {
            var vr = j.vsRank, pay = j.payout;
            h += '<h3 style="margin:12px 0 6px">战队净胜（按小局净胜累计）</h3><div class="admin-stats">' +
                vr.teams.map(function (t) {
                    return stat((vr.leader === t.key ? '🏆 ' : '战队 ') + t.name,
                        (t.net > 0 ? '+' : '') + t.net + '　' + t.record, vr.leader === t.key ? 'ok' : '');
                }).join('') +
                stat('完赛进度', vr.done + ' / ' + vr.total, vr.finished ? 'ok' : 'wait') +
                stat('争议待仲裁', vr.disputed, vr.disputed ? 'no' : '') +
                '</div>';
            if (!vr.leader) {
                h += '<p class="tg-hint">两队全员净胜相同（' + (vr.teams[0] || {}).net + '），胜负待定' +
                    (vr.finished ? '（真实平局，需加赛或协商）' : '（比赛尚未打完）') + '。</p>';
            }
            h += '<p class="tg-hint" style="line-height:1.7">' + esc(vr.netRule || '') + '<br>' + esc(vr.fineRule || '') + '</p>';

            h += '<h3 style="margin:16px 0 6px">队员净胜榜</h3>';
            vr.teams.forEach(function (t) {
                h += '<p class="tg-hint" style="margin:8px 0 4px"><b>' + esc(t.name) + '</b>　' + t.members.length + ' 人　全员净胜 ' +
                    (t.net > 0 ? '+' : '') + t.net + '　惩罚 ' + t.fineCount + ' 次 / ' + t.fineSum + ' 元</p>' +
                    sumTable(['选手', '战网 ID', '战绩', '小局', '净胜', '已打', '惩罚扣款'],
                        t.members.map(function (m1) {
                            var col = m1.net > 0 ? 'var(--gold)' : (m1.net < 0 ? 'var(--red)' : '');
                            return '<tr><td>' + esc(m1.nick) + '</td><td>' + esc(m1.battletag || '—') + '</td>' +
                                '<td>' + m1.w + ' - ' + m1.l + '</td><td>' + m1.gw + ' - ' + m1.gl + '</td>' +
                                '<td><b' + (col ? ' style="color:' + col + '"' : '') + '>' + (m1.net > 0 ? '+' : '') + m1.net + '</b></td>' +
                                '<td>' + m1.played + ' / ' + vr.teamSize + '</td>' +
                                '<td>' + ((m1.fines || []).length
                                    ? m1.fines.map(function (f) { return esc(f.label) + ' −' + f.amount + ' 元（M' + f.matchId + '）'; }).join('<br>')
                                    : '—') + '</td></tr>';
                        }).join(''));
            });

            if (pay && pay.enabled) {
                h += '<h3 style="margin:16px 0 6px">奖金结算表</h3>';
                h += '<p class="tg-hint">总奖金 <b>' + pay.total + '</b> 元　|　胜组 <b>' + pay.potWin + '</b> · 败组 <b>' + pay.potLose +
                    '</b> 元（每组 ' + pay.mvpPct + '% 为 MVP 单独奖金）' +
                    (pay.pool ? '　|　公共奖池 <b>' + pay.pool + '</b> 元' : '') +
                    (pay.paid ? '　|　实发合计 <b>' + pay.paid + '</b> 元' : '') + '</p>';
                if (pay.notice) h += '<p class="tg-hint" style="color:var(--gold);line-height:1.7">' + esc(pay.notice) + '</p>';
                if (pay.settled) {
                    h += sumTable(['选手', '组别', '净胜', '基础份额', 'MVP 奖金', '惩罚扣款', '应得', '扣款明细'],
                        pay.rows.map(function (r) {
                            return '<tr><td>' + esc(r.nick) + '</td>' +
                                '<td>' + (r.group === 'win' ? '胜组' : '败组') + '</td>' +
                                '<td>' + (r.net > 0 ? '+' : '') + r.net + '</td>' +
                                '<td>' + r.share + '</td>' +
                                '<td>' + (r.mvp ? '<b style="color:var(--gold)">+' + r.mvp + '</b>' : '—') + '</td>' +
                                '<td>' + (r.fine ? '<span style="color:var(--red)">−' + r.fine + '</span>' : '—') + '</td>' +
                                '<td><b>' + r.amount + '</b> 元</td>' +
                                '<td>' + ((r.fines || []).length
                                    ? r.fines.map(function (f) { return esc(f.label) + '（M' + f.matchId + '）'; }).join('、')
                                    : '—') + '</td></tr>';
                        }).join(''));
                    h += '<p class="tg-hint">MVP 可在「赛事设置 → 战队全交叉净胜赛设置」里指定；改完保存后此表会重新计算。</p>';
                }
            }
            box.innerHTML = h;
            return;
        }

        /* 最终名次 */
        var cards = '';
        if (pod.champion) {
            cards += stat('🏆 冠军', pod.champion.nick + (pod.finalScore ? '（决赛 ' + pod.finalScore + '）' : ''), 'ok');
            cards += stat('战绩', pod.champion.record || '', '');
        } else {
            cards += stat('🏆 冠军', '待定', 'dim');
        }
        if (pod.runner) cards += stat('🥈 亚军', pod.runner.nick, '');
        if (pod.third) cards += stat('🥉 季军', pod.third.nick, '');
        if (pod.fourth) cards += stat('🏅 殿军', pod.fourth.nick, '');
        if ((pod.semis || []).length) {
            cards += stat('🥉 四强', pod.semis.map(function (x) { return x.nick; }).join('、'), '');
        }
        h += '<h3 style="margin:12px 0 6px">最终名次' + (pod.finalLabel ? '（' + esc(pod.finalLabel) + '）' : '') + '</h3>' +
            '<div class="admin-stats">' + cards + '</div>';

        /* 数据概览 */
        h += '<h3 style="margin:16px 0 6px">数据概览</h3><div class="admin-stats">' +
            stat('报名 / 已确认', (s.players || 0) + ' / ' + (s.approved || 0) + ' 人', '') +
            stat('总场次', s.matches || 0, '') +
            stat('已完赛', s.done || 0, 'ok') +
            stat('待进行', s.pending || 0, s.pending ? 'wait' : '') +
            stat('争议待仲裁', s.disputed || 0, s.disputed ? 'no' : '') +
            stat('轮空晋级', s.bye || 0, '') +
            '</div>';

        /* 阶段概况 */
        if ((j.phases || []).length) {
            h += '<h3 style="margin:16px 0 6px">阶段概况</h3>' + sumTable(['阶段', '场次', '已完成', '进度'],
                j.phases.map(function (p) {
                    var pct = p.total ? Math.round(p.done * 100 / p.total) : 0;
                    return '<tr><td>' + esc(p.label) + '</td><td>' + p.total + '</td><td>' + p.done + '</td><td>' + pct + '%</td></tr>';
                }).join(''));
        }

        /* 战绩排行 */
        if ((j.standings || []).length) {
            var top = j.standings.slice(0, 20);
            h += '<h3 style="margin:16px 0 6px">战绩排行' + (j.standings.length > top.length ? '（前 ' + top.length + ' / 共 ' + j.standings.length + ' 人）' : '') + '</h3>' +
                sumTable(['名次', '选手', '战网 ID', '胜负', '小分', '轮空'],
                    top.map(function (r) {
                        return '<tr><td>' + r.rank + '</td><td>' + esc(r.nick) + '</td><td>' + esc(r.battletag || '—') +
                            '</td><td>' + r.w + ' - ' + r.l + '</td><td>' + r.gw + ' - ' + r.gl + '</td><td>' + (r.bye || 0) + '</td></tr>';
                    }).join(''));
        } else if (!(j.phases || []).length) {
            h += '<p class="tg-hint" style="margin-top:12px">当前还没有任何对阵数据（赛事尚未抽签开赛），总结将在生成对阵并产生成绩后自动填充。</p>';
        }

        /* 焦点场次 */
        if ((j.highlights || []).length) {
            h += '<h3 style="margin:16px 0 6px">焦点场次</h3>' + sumTable(['阶段', '对阵', '比分', '胜者'],
                j.highlights.map(function (x) {
                    return '<tr><td>' + esc(x.label) + '</td><td>' + esc(x.a) + ' vs ' + esc(x.b) +
                        '</td><td>' + x.scoreA + ' : ' + x.scoreB + '</td><td>' + esc(x.winnerNick) + '</td></tr>';
                }).join(''));
        }

        /* 待仲裁 */
        if ((j.disputedRows || []).length) {
            h += '<h3 style="margin:16px 0 6px">待仲裁场次</h3>' + sumTable(['阶段', '对阵', '上报比分'],
                j.disputedRows.map(function (d) {
                    return '<tr><td>' + esc(d.label) + '</td><td>' + esc(d.a) + ' vs ' + esc(d.b) + '</td><td>' +
                        (d.scoreA === null ? '—' : (d.scoreA + ' : ' + d.scoreB)) + '</td></tr>';
                }).join(''));
        }

        box.innerHTML = h;
        var md = $('sum-md');
        if (md) md.textContent = j.report || '';
    }

    function copyText(text) {
        if (navigator.clipboard && navigator.clipboard.writeText) {
            return navigator.clipboard.writeText(text);
        }
        return new Promise(function (resolve, reject) {
            var ta = document.createElement('textarea');
            ta.value = text;
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            try { document.execCommand('copy'); resolve(); } catch (e) { reject(e); }
            ta.remove();
        });
    }

    /* ============ 八强交牌表：配置 + 审核 ============ */
    var deckAdmin = null;   // deck_view_all 的返回（cfg / roster / list / stats / top8 / defender / final）

    function deckShotUrlA(uid, i) {
        var u = API + '?action=deck_shot&uid=' + uid + '&i=' + i;
        if (EVENT_SLUG) u += '&e=' + encodeURIComponent(EVENT_SLUG);
        return u;
    }
    function deckAvatarUrlA(uid) {
        var u = API + '?action=deck_avatar&uid=' + uid;
        if (EVENT_SLUG) u += '&e=' + encodeURIComponent(EVENT_SLUG);
        return u;
    }

    function loadDecks() {
        // 后台以管理员身份调用 deck_view，roster 会带出完整牌表内容
        return api('deck_view').then(function (j) {
            deckAdmin = j.deck || null;
            fillDeckCfg((j.deck && j.deck.cfg) || {});
            fillDefenderUi((j.deck || {}).defender || {});
            renderDeckList(j.deck || {});
        }).catch(function (e) { toast(e.message, true); });
    }

    function fillDeckCfg(c) {
        if ($('dk-enabled')) $('dk-enabled').checked = !!c.enabled;
        if ($('dk-openMode')) $('dk-openMode').value = (c.openMode === 'manual') ? 'manual' : 'auto';
        if ($('dk-openManual')) $('dk-openManual').checked = !!c.openManual;
        if ($('dk-size')) $('dk-size').value = String(c.size || 8);
        if ($('dk-count')) $('dk-count').value = String(c.count || 4);
        if ($('dk-requireCode')) $('dk-requireCode').checked = !!c.requireCode;
        if ($('dk-requireShot')) $('dk-requireShot').checked = !!c.requireShot;
        if ($('dk-requireAvatar')) $('dk-requireAvatar').checked = !!c.requireAvatar;
        if ($('dk-publicDecks')) $('dk-publicDecks').checked = !!c.publicDecks;
        syncDeckCfgUI();
    }

    /** 「开放方式 = 手动」时才显示手动开关 */
    function syncDeckCfgUI() {
        var box = $('dk-manual-box');
        if (box) box.style.display = ($('dk-openMode') && $('dk-openMode').value === 'manual') ? '' : 'none';
    }

    function saveDeckCfg() {
        var body = {
            enabled: !!($('dk-enabled') || {}).checked,
            openMode: ($('dk-openMode') || {}).value === 'manual' ? 'manual' : 'auto',
            openManual: !!($('dk-openManual') || {}).checked,
            size: parseInt(($('dk-size') || {}).value, 10) || 8,
            count: parseInt(($('dk-count') || {}).value, 10) || 4,
            requireCode: !!($('dk-requireCode') || {}).checked,
            requireShot: !!($('dk-requireShot') || {}).checked,
            requireAvatar: !!($('dk-requireAvatar') || {}).checked,
            publicDecks: !!($('dk-publicDecks') || {}).checked
        };
        var msg = $('dk-cfg-msg');
        if (msg) msg.textContent = '保存中…';
        return api('admin_deck_cfg', { method: 'POST', body: body }).then(function (j) {
            toast(j.message || '已保存');
            if (msg) msg.textContent = '';
            return loadDecks();
        }).catch(function (e) {
            toast(e.message, true);
            if (msg) msg.textContent = e.message;
        });
    }

    /* ---- 空降擂主（八强之外的挑战者，同样可交牌表 + 个人风采照片）---- */
    function defenderFind(uid) {
        var l = (state && state.players) ? state.players : [];
        for (var i = 0; i < l.length; i++) if (String(l[i].uid) === String(uid)) return l[i];
        return null;
    }

    /** 擂主展示名（本场报名名单里有就用名单里的昵称 / 战网 ID） */
    function defenderLabel(uid) {
        var p = defenderFind(uid);
        if (p) return (p.nick || p.battletag || ('#' + uid)) + (p.battletag ? '（' + p.battletag + '）' : '');
        return '账号 #' + uid;
    }

    /** 搜站内账号（与「玩家管理」同一个接口）：不限本场报名，搜到本人点「设为擂主」即可 */
    function searchDefAccounts() {
        var qEl = $('dk-def-q'), box = $('dk-def-results');
        if (!qEl || !box) return;
        var q = qEl.value.trim();
        if (!q) { box.innerHTML = '<span class="tg-hint">输入账号 / 昵称 / 战网 ID 后再搜索（不需要本场报名）</span>'; return; }
        box.innerHTML = '<span class="tg-hint">检索中…</span>';
        api('admin_user_search', { query: 'q=' + encodeURIComponent(q) + '&mode=like' }).then(function (j) {
            var list = j.users || [];
            if (!list.length) { box.innerHTML = '<span class="tg-hint">没有匹配的账号，换个关键词试试</span>'; return; }
            /* 被合并掉的旧号排到最后，并明确提示「要用主账号」 */
            list.sort(function (a, b) { return (a.merged ? 1 : 0) - (b.merged ? 1 : 0); });
            var h = '<div class="tg-hint" style="margin-bottom:6px">匹配 <b>' + list.length + '</b> 个账号' +
                (list.length >= 50 ? '（仅显示前 50 个，请细化关键词）' : '') +
                '　·　带「已合并」的是旧号，请用它的主账号</div>' +
                '<div style="max-height:260px;overflow:auto;border:1px solid var(--border);border-radius:10px;padding:0 10px">';
            list.forEach(function (u) {
                var isReg = !!defenderFind(u.uid);
                if (u.merged) {
                    h += '<div class="tg-row" style="align-items:center;gap:8px;flex-wrap:wrap;padding:8px 0;border-bottom:1px solid var(--border);opacity:.72">' +
                        '<span style="flex:1;min-width:170px;line-height:1.7"><b>' + esc(u.nick || u.username) + '</b> ' +
                        '<small style="color:var(--text-muted)">' + esc(u.username) + '</small>' +
                        ' <span class="badge off">已合并（旧号）</span>' +
                        '<br><small style="color:var(--red)">这是被并掉的旧账号，登录不了；报名与参赛数据都在主账号 <b>' +
                        esc(u.mergedToName || ('#' + (u.mergedInto || '?'))) + '</b>' +
                        (u.mergedToUser ? '（' + esc(u.mergedToUser) + '）' : '') + '</small></span>' +
                        (u.mergedInto
                            ? '<button type="button" class="admin-btn dk-def-pick" data-uid="' + (parseInt(u.mergedInto, 10) || 0) + '"' +
                              ' data-label="' + esc(u.mergedToName || ('#' + u.mergedInto)) + '">改用主账号设为擂主</button>'
                            : '') +
                        '</div>';
                    return;
                }
                h += '<div class="tg-row" style="align-items:center;gap:8px;flex-wrap:wrap;padding:8px 0;border-bottom:1px solid var(--border)">' +
                    '<span style="flex:1;min-width:170px;line-height:1.7"><b>' + esc(u.nick || u.username) + '</b>' +
                    ' <small style="color:var(--text-muted)">' + esc(u.username) +
                    (u.battletag ? ' · ' + esc(u.battletag) : '') + '</small>' +
                    (u.admin ? ' <span class="badge on">管理员</span>' : '') +
                    (isReg ? ' <span class="badge dim">本场已报名</span>' : ' <span class="badge ok">本场未报名</span>') +
                    '</span>' +
                    '<button type="button" class="admin-btn primary dk-def-pick" data-uid="' + (parseInt(u.uid, 10) || 0) + '"' +
                    ' data-label="' + esc(u.nick || u.username) + '">设为擂主</button></div>';
            });
            box.innerHTML = h + '</div>';
            qsa('.dk-def-pick', box).forEach(function (b) {
                b.addEventListener('click', function () {
                    var uid = parseInt(b.getAttribute('data-uid'), 10) || 0;
                    if (!uid) return;
                    if (!window.confirm('把「' + (b.getAttribute('data-label') || uid) + '」设为本场空降擂主？\n\n'
                        + '· 他可以在赛事页提交牌表与个人风采照片（与该阶段选手完全一样）\n'
                        + '· 若已有擂主会被替换；称号 / 备注取下方的输入框')) return;
                    saveDefender(uid);
                });
            });
        }).catch(function (e) {
            box.innerHTML = '<span class="tg-hint">' + esc(e.message) + '</span>';
        });
    }

    function fillDefenderUi(def) {
        def = def || {};
        var uid = parseInt(def.uid || 0, 10) || 0;
        var tEl = $('dk-defender-title'), nEl = $('dk-defender-note');
        if (tEl) tEl.value = (def.title && def.title !== '空降擂主') ? def.title : '';
        if (nEl) nEl.value = def.note || '';
        var res = $('dk-def-results');
        if (res) res.innerHTML = '';
        var now = $('dk-defender-now');
        if (!now) return;
        if (!uid) { now.innerHTML = '当前：<b>未设置擂主</b>（当前阶段之外没有人交牌表与风采照片）。'; return; }
        var p = defenderFind(uid);
        now.innerHTML = '当前擂主：<b>' + esc(def.title || '空降擂主') + '</b>　·　' + esc(defenderLabel(uid)) +
            (!p ? '　<span class="badge dim">本场未报名</span>' : '') +
            (p && p.slot === 'out' ? '　<span class="badge off">报名已作废</span>' : '') +
            (p && p.status === 'pending' ? '　<span class="badge warn">报名待审核</span>' : '') +
            (def.note ? '<br>备注：' + esc(def.note) : '');
    }

    function saveDefender(uid) {
        var msg = $('dk-defender-msg');
        if (msg) msg.textContent = '保存中…';
        return api('admin_deck_cfg', {
            method: 'POST',
            body: {
                defenderUid: parseInt(uid, 10) || 0,
                defenderTitle: ($('dk-defender-title') || {}).value || '',
                defenderNote: ($('dk-defender-note') || {}).value || ''
            }
        }).then(function (j) {
            toast(j.message || '已保存');
            if (msg) msg.textContent = '';
            return loadDecks();
        }).catch(function (e) {
            toast(e.message, true);
            if (msg) msg.textContent = e.message;
        });
    }

    function renderDeckList(j) {
        var st = j.stats || {}, box = $('dk-list'), stat = $('dk-stats');
        var g  = j.gate || {};                 // 统一解锁状态（八强交牌表 / 八强选手卡共用）
        var stage = j.stageName || '八强';
        if (stat) {
            var top8 = (j.top8 || []).length;
            stat.innerHTML = stage + ' ' + top8 + ' 人 · 已提交 <b>' + (st.done || 0) + '</b>（需提交 '
                + (st.total || top8) + '）· 待审核 <b>' + (st.pending || 0) + '</b> · 已通过 <b>'
                + (st.approved || 0) + '</b> · 被驳回 <b>' + (st.rejected || 0) + '</b>'
                + ((st.excluded || 0) ? ('　·　已排除（无需提交）<b>' + st.excluded + '</b> 人') : '');
        }
        /* 解锁状态 + 强制解锁（避免有人不交导致永远锁死） */
        var gbox = $('dk-gate');
        if (gbox) {
            if (!g.enabled) {
                gbox.innerHTML = '';
            } else {
                gbox.innerHTML = '<div class="panel" style="margin:0;border-left:3px solid ' +
                    (g.unlocked ? 'var(--green)' : 'var(--gold)') + '">' +
                    '<b>解锁状态：' + (g.unlocked ? '已公开' : '未公开（还在等' + stage + '全部提交）') + '</b>' +
                    '<p class="tg-hint" style="margin:6px 0 0;line-height:1.8">已提交 <b>' + (g.submittedCount || 0) + ' / ' + (g.requiredCount || 0) + '</b>' +
                    '　·　未提交 <b>' + (g.missingCount || 0) + '</b>' +
                    (g.forceOpen ? '　·　<b style="color:var(--gold)">已开启强制解锁</b>' : '') +
                    '<br>规则：只有' + stage + '所有应提交选手都提交后，交牌表（含风采照片 / 最佳成绩 / 比赛宣言）才对非管理员、非本人公开；' +
                    '弃权 / 退赛 / 轮空的选手请点下方「标记无需提交」，避免一直卡在未公开。' +
                    '<br>空降擂主若没报名本场，会被自动排除（标为「无本场报名记录」）；' +
                    '想让他也计入必交人数、必须交牌表，就在他那一行点「<b>强制需提交</b>」。</p>' +
                    '<div class="admin-actions" style="margin-top:8px">' +
                    '<button type="button" class="admin-btn' + (g.forceOpen ? '' : ' primary') + '" id="dk-gate-force">' +
                    (g.forceOpen ? '取消强制解锁（恢复按提交进度）' : '强制解锁（立即公示）') + '</button></div></div>';
                var f = $('dk-gate-force');
                if (f) f.addEventListener('click', function () { deckGateSave({ forceOpen: !g.forceOpen }); });
            }
        }
        if (!box) return;
        var roster = j.roster || [];
        if (!roster.length) { box.innerHTML = '<p class="tg-hint">暂无需要提交牌表的选手（' + stage + '尚未产生）。</p>'; return; }
        var h = '';
        roster.forEach(function (r) {
            var decks = r.decks || [];
            h += '<div class="panel" style="margin-bottom:10px" data-dk-uid="' + r.uid + '">' +
                '<div class="tg-row" style="align-items:flex-start;flex-wrap:wrap;gap:8px">' +
                '<div style="flex:1;min-width:200px">' +
                '<b>' + esc(r.nick) + '</b> ' +
                (r.role === 'defender' ? '<span class="badge warn">空降擂主</span> ' : '') +
                (r.status === 'approved' ? '<span class="badge on">已通过</span>'
                    : (r.status === 'pending' ? '<span class="badge warn">待审核</span>'
                        : (r.status === 'rejected' ? '<span class="badge off">被驳回</span>'
                            : '<span class="badge off">未提交</span>'))) +
                (r.excluded ? ' <span class="badge dim">无需提交：' + esc(r.excludedReason || '') + '</span>' : '') +
                (r.mine ? ' <span class="badge dim">本人</span>' : '') +
                (r.at ? ' <span class="tg-hint">' + esc(r.at) + '</span>' : '') +
                (r.status === 'rejected' && r.reason ? '<div class="tg-hint">驳回原因：<b>' + esc(r.reason) + '</b></div>' : '') +
                (r.note ? '<div class="tg-hint">备注：' + esc(r.note) + '</div>' : '') +
                (function () {
                    /* 展示信息随牌表一起审核公示：这里显示内容 + 来源 + 审核状态 */
                    if (!r.best && !r.motto && (!r.textStatus || r.textStatus === 'none')) return '';
                    var st = { approved: '已通过', pending: '待审核', rejected: '已驳回' }[r.textStatus] || '未填写';
                    return '<div class="tg-hint">公示展示（' + (r.textFrom === 'card' ? '旧选手卡数据 · ' : '牌表 · ') + st + '）：' +
                        (r.best ? '最佳成绩 <b>' + esc(r.best) + '</b>' : '') +
                        (r.best && r.motto ? '　·　' : '') +
                        (r.motto ? '宣言「' + esc(r.motto) + '」' : '') + '</div>';
                })() +
                '</div>' +
                '<div class="tg-row" style="gap:6px;flex-wrap:wrap;margin:0">' +
                '<div style="width:80px;height:80px;border:1px solid var(--line);border-radius:8px;overflow:hidden;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.2)">' +
                (r.hasAvatar ? '<a href="' + deckAvatarUrlA(r.uid) + '" target="_blank" rel="noopener"><img src="' + deckAvatarUrlA(r.uid) + '" style="max-width:100%;max-height:100%"></a>'
                             : '<span class="tg-hint" style="font-size:11px">无照片</span>') +
                '</div>' +
                '</div></div>';
            if (decks.length) {
                /* 与选手端一致：等宽栅格展示「职业 + 截图 + 卡组代码」 */
                h += '<div class="dk-grid" style="margin-top:8px">' + decks.map(function (d, i) {
                    var su = d.shot ? deckShotUrlA(r.uid, i) : '';
                    var code = (d.code || '').trim();
                    return '<div class="dk-cell"><div class="dk-cls">' + esc(d.cls || '—') + '</div>' +
                        (su ? '<a href="' + su + '" target="_blank" rel="noopener"><img src="' + su + '" alt="' + esc(d.cls || '') + ' 卡组截图" loading="lazy"></a>'
                            : '<div class="dk-noimg">无截图</div>') +
                        (code ? '<div class="dk-code-box"><code class="dk-code">' + esc(code) + '</code></div>' : '') +
                        '</div>';
                }).join('') + '</div>';
            } else if (r.status === 'none' || !r.status) {
                h += '<p class="tg-hint">尚未提交牌表。</p>';
            }
            h += '<div class="admin-actions" style="margin-top:8px">';
            if (r.status && r.status !== 'none') {
                h += '<button type="button" class="admin-btn primary dk-ok" data-uid="' + r.uid + '">通过</button>' +
                    '<button type="button" class="admin-btn danger dk-no" data-uid="' + r.uid + '">驳回</button>' +
                    '<button type="button" class="admin-btn ghost dk-del" data-uid="' + r.uid + '" data-nick="' + esc(r.nick) + '">删除提交</button>';
            }
            /* 三态：① 按报名数据自动判定 ② 手动「无需提交」 ③ 强制「必须提交」（没报名也能计入必交人数） */
            if (r.forced) {
                h += '<span class="badge warn">已强制需提交</span>' +
                    '<button type="button" class="admin-btn ghost dk-gate-set" data-uid="' + r.uid + '" data-mode="auto">取消手工标记（回到自动判定）</button>';
            } else if (r.excluded && r.excludedByManual) {
                h += '<button type="button" class="admin-btn ghost dk-gate-set" data-uid="' + r.uid + '" data-mode="auto">恢复为需提交</button>';
            } else if (r.excluded) {
                h += '<button type="button" class="admin-btn ghost dk-gate-set" data-uid="' + r.uid + '" data-mode="force"' +
                    ' title="当前按报名数据判定为「' + esc(r.excludedReason || '') + '」；强制后他会计入必交人数">强制需提交</button>';
            } else {
                h += '<button type="button" class="admin-btn ghost dk-gate-set" data-uid="' + r.uid + '" data-mode="waive">标记无需提交（弃权 / 退赛 / 轮空）</button>';
            }
            h += '</div>';
            h += '</div>';
        });
        box.innerHTML = h;
        qsa('.dk-ok', box).forEach(function (b) {
            b.addEventListener('click', function () {
                deckReview(parseInt(b.getAttribute('data-uid'), 10), 'approve', '');
            });
        });
        qsa('.dk-no', box).forEach(function (b) {
            b.addEventListener('click', function () {
                var r = prompt('驳回原因（会显示在选手的提交页）：');
                if (r === null) return;
                deckReview(parseInt(b.getAttribute('data-uid'), 10), 'reject', r.trim());
            });
        });
        /* 删除这份提交（含截图与个人风采照片）：测试提交 / 交错人时用；删掉后他可以重新提交 */
        qsa('.dk-del', box).forEach(function (b) {
            b.addEventListener('click', function () {
                var uid = parseInt(b.getAttribute('data-uid'), 10);
                var nm  = b.getAttribute('data-nick') || ('#' + uid);
                if (!window.confirm('删除「' + nm + '」的这份牌表提交？\n\n'
                    + '· 他的卡组截图与个人风采照片会一起删掉（不可恢复）\n'
                    + '· 他的「已交」状态会一并取消，需要的话可以重新提交\n'
                    + '· 不影响其它选手与比赛结果')) return;
                deckReview(uid, 'del');
            });
        });

        /* 三态切换：无需提交 / 强制需提交 / 回到自动判定 */
        qsa('.dk-gate-set', box).forEach(function (b) {
            b.addEventListener('click', function () {
                var uid  = parseInt(b.getAttribute('data-uid'), 10);
                var mode = b.getAttribute('data-mode') || 'auto';
                var tips = {
                    waive: '标记「无需提交」后，该选手不计入必交人数（其余人交齐即自动公开）。确定吗？',
                    force: '把他列为「必须提交」？\n\n· 他会计入必交人数，所有人都交齐后才会自动公开\n'
                        + '· 没报名本场也能提交牌表（空降擂主就是这种）\n· 若他始终不交，可用上面的「强制解锁」立即公示',
                    auto:  '取消对该选手的手工标记，回到「按报名数据自动判定」。确定吗？'
                };
                if (!window.confirm(tips[mode] || tips.auto)) return;
                deckGateSave({ uid: uid, mode: mode });
            });
        });
    }

    /** 保存统一解锁状态设置（强制解锁 / 标记无需提交） */
    function deckGateSave(body) {
        api('admin_deck_gate', { method: 'POST', body: body })
            .then(function (j) {
                toast(j.message || '已更新');
                deckAdmin = j.deck || deckAdmin;
                return loadDecks();
            }).catch(function (e) { toast(e.message, true); });
    }

    function deckReview(uid, act, reason) {
        api('admin_deck_decide', { method: 'POST', body: { uid: uid, act: act, reason: reason } })
            .then(function (j) {
                toast(j.message || '已处理');
                deckAdmin = j.deck || deckAdmin;
                return loadDecks();
            }).catch(function (e) { toast(e.message, true); });
    }

    /** 报名密码状态提示（是否已设置 / 是否待清除） */
    function refreshRegPassState() {
        var el = $('cf-regPass-state');
        if (!el) return;
        var isSet = !!(state.event && state.event.regPassSet);
        var willClear = $('cf-regPassClear') ? $('cf-regPassClear').checked : false;
        var typed = $('cf-regPass') ? $('cf-regPass').value.trim() : '';
        if (willClear) {
            el.innerHTML = isSet
                ? '<b style="color:var(--gold)">保存后将清除报名密码</b>：报名不再需要密码（正式开放用）。'
                : '当前本来就没有设置报名密码。';
        } else if (typed) {
            el.innerHTML = '<b style="color:var(--green)">保存后将设置新报名密码</b>：报名时必须输入该密码。';
        } else if (isSet) {
            el.innerHTML = '当前状态：<b style="color:var(--gold)">已设置报名密码</b>（内部报名阶段）。' +
                '输入新密码可修改；勾选下方「清除报名密码」并保存即可正式开放。';
        } else {
            el.innerHTML = '当前状态：未设置（所有人可直接报名）。设置后可先给队内报名，明天取消即可对所有人开放。';
        }
    }

    function refreshRegLimitHint() {
        var el = $('cf-regLimit-hint');
        if (!el) return;
        var lim = Math.max(0, parseInt($('cf-regLimit').value, 10) || 0);
        var used = parseInt((state.event || {}).regUsed || 0, 10);
        el.innerHTML = lim > 0
            ? '已报 <b>' + used + '</b> / ' + lim + ' 人' + (used >= lim ? '，<b style="color:var(--red)">已报满</b>' : '，剩 ' + (lim - used) + ' 名额')
            : '不限人数' + (used ? '，当前已报 <b>' + used + '</b> 人' : '') + '。';
    }

    function syncBanRoundUI() {
        var el = $('cf-banEnabled');
        var on = el ? el.checked : false;
        if ($('cf-ban-row')) $('cf-ban-row').style.display = on ? '' : 'none';
        if ($('cf-banStartRound')) $('cf-banStartRound').disabled = !on;
    }

    /* ---------- 战队全交叉赛：奖金结算参数回填 / 读取 ---------- */
    function fillPayout(po) {
        if (!$('cf-pay-on')) return;
        $('cf-pay-on').checked = !!po.enabled;
        $('cf-pay-total').value = String(po.total != null ? po.total : 800);
        $('cf-pay-win').value = String(po.winnerPct != null ? po.winnerPct : 70);
        $('cf-pay-mvp').value = String(po.mvpPct != null ? po.mvpPct : 20);
        $('cf-pay-fine').value = String(po.fine != null ? po.fine : 8);
        $('cf-pay-swept').checked = po.fineSwept !== false;
        $('cf-pay-streak').checked = po.fineStreak !== false;
        $('cf-pay-memo').value = po.memo || '';
        fillMvpOptions(po.mvpA, po.mvpB);
    }

    /** MVP 下拉选项 = 报名名单里该队成员（含未通过的，便于提前指定） */
    function fillMvpOptions(selA, selB) {
        var list = (state && state.players) ? state.players : [];
        [['A', selA], ['B', selB]].forEach(function (pair) {
            var k = pair[0], cur = String(pair[1] || 0);
            var sel = $('cf-pay-mvp' + k);
            if (!sel) return;
            var opts = ['<option value="0">未指定</option>'];
            list.forEach(function (p) {
                if (p.team !== k) return;
                opts.push('<option value="' + p.uid + '">' + esc(p.nick || p.battletag || ('#' + p.uid)) +
                    (p.battletag ? '（' + esc(p.battletag) + '）' : '') + '</option>');
            });
            sel.innerHTML = opts.join('');
            sel.value = cur;
            if (sel.value !== cur) sel.value = '0';
        });
    }

    function collectPayout() {
        if (!$('cf-pay-on')) return null;
        return {
            enabled: $('cf-pay-on').checked,
            total: parseFloat($('cf-pay-total').value) || 0,
            winnerPct: Math.max(0, Math.min(100, parseInt($('cf-pay-win').value, 10) || 0)),
            mvpPct: Math.max(0, Math.min(100, parseInt($('cf-pay-mvp').value, 10) || 0)),
            fine: parseFloat($('cf-pay-fine').value) || 0,
            fineSwept: $('cf-pay-swept').checked,
            fineStreak: $('cf-pay-streak').checked,
            mvpA: parseInt(($('cf-pay-mvpA') || {}).value, 10) || 0,
            mvpB: parseInt(($('cf-pay-mvpB') || {}).value, 10) || 0,
            memo: $('cf-pay-memo').value.trim(),
        };
    }

    /* 对阵赛制（单败 / 双败 / 分组 / 战队全交叉）与「决胜局」开关：联动隐藏分轮配置 + 提示文案 */
    function syncFormatUI() {
        var sel = $('cf-format');
        if (!sel) return;
        var fmt = sel.value;
        var isDouble = fmt === 'double';
        var isVs = fmt === 'vsroll';
        var isRt = fmt === 'roundtable';
        var isMixed = fmt === 'mixed';
        var isAuto = (fmt === 'double' || fmt === 'grouped' || isRt || isVs || isMixed);
        var ev = state ? state.event : null;
        var hasMatches = !!(state && (
            (state.matches && state.matches.length) ||
            (state.roundStats || []).reduce(function (s, x) { return s + (x.total || 0); }, 0) > 0));
        var locked = !!ev && (ev.stage === 'active' || ev.stage === 'finished' || hasMatches);
        sel.disabled = locked;
        var hint = $('cf-format-hint');
        var desc = $('cf-format-desc');
        if ($('cf-rounds-block')) $('cf-rounds-block').style.display = isAuto ? 'none' : '';
        if ($('cf-gfReset')) $('cf-gfReset').disabled = !(isDouble || fmt === 'grouped' || isMixed);
        if ($('cf-vsroll-block')) $('cf-vsroll-block').style.display = isVs ? '' : 'none';
        if ($('cf-roundtable-block')) $('cf-roundtable-block').style.display = isRt ? '' : 'none';
        if ($('cf-staged-block')) $('cf-staged-block').style.display = isMixed ? '' : 'none';
        var singleHint = '单败淘汰：输一场即淘汰；人数不足 2 的整数次幂时按签位轮空自动晋级。可配合「比赛模式」卡片中的「分轮配置」为不同轮次设置不同赛制。';
        var vsrollHint = '战队全交叉净胜赛：两队各 N 人，每人与对方战队全员各打一场 BO5 征服，共 N×N 场；'
            + '全部打完后按「小局净胜」累计（3-0 记 +3、0-3 记 −3），两队全员净胜之和较高的一方胜出。'
            + '报名时选手须选择所属战队，不分轮、无淘汰，也不支持分轮自定义赛制 —— 相关设置见下方「战队全交叉净胜赛设置」。';
        var doubleHint = '双败淘汰：每位选手有两条命——胜者组输一场进败者组，再输一场淘汰；败者组冠军与胜者组冠军会师总决赛。'
            + '双败全程统一使用「比赛模式 · 成绩上报」卡片中的默认单场赛制与默认比赛模式，不支持分轮自定义；每阶段全部出结果后系统自动开启下一阶段。';
        var groupedHint = '分组双败：先按报名人数分成若干小组（32 人 → A/B/C/D 四组、每组 8 人；人数不同则均衡分组），按组别顺序逐组打完「小组双败」——'
            + '小组内 <b>胜者组 BO3 / 败者组 BO1 / 小组决赛 BO5</b>，每组决出 1 名出线者；随后各组出线者进入<b>决赛日</b>进行双败（阶段对局 BO5），<b>总决赛 BO7</b>。'
            + '每阶段全部出结果后系统自动开启下一阶段 / 下一组 / 决赛日。';
        var rtHint = '圆桌赛制（三段）：'
            + '① <b>预选赛段</b>（可选，勾选后启用）：全部报名者按 2 的幂签位打<b>单败</b>，'
            + '打到只剩「打进圆桌的人数」（256 人 → 3 轮：256进128 → 128进64 → 64进32），赛制见下方「预选赛段赛制」；'
            + '② <b>圆桌段</b>：进圆桌的人随机分成若干<b>桌</b>（32 人 → A/B/C/D 四桌、每桌 8 人）<b>各桌同步开赛</b>，'
            + '桌内为<b>双败</b>，全部对局统一使用下方「圆桌段赛制」；桌内决赛（胜者组冠军 vs 败者组冠军）的'
            + '<b>两人双双出线</b>——胜者＝胜者组出线、负者＝败者组出线；'
            + '③ <b>出线赛段</b>：各桌出线者（4 桌×2 人 = 八强）进行<b>单败淘汰</b>，赛制见下方「出线赛段赛制」。'
            + '各阶段全部出结果后系统自动开启下一阶段。';
        /* 分段赛制：同一赛事内「前段单败 → 指定人数起双败」自动衔接 */
        var st = (ev && ev.staged) ? ev.staged : { size: 8, pre: { mode: 'conquest', cc: 2, bo: 3, ban: false }, post: { mode: 'conquest', cc: 4, bo: 5, ban: false } };
        var stName = { free: 'BO 常规', conquest: '征服 Conquest', kof: 'KOF 擂台' };
        var stSeg = function (r, name) {
            var t = name + '：<b>' + (stName[r.mode] || '征服') + '</b>';
            if (r.mode !== 'free') t += ' · 每方 ' + r.cc + ' 职业';
            t += ' · 单场 <b>BO' + r.bo + '</b>';
            if (r.ban) t += ' · 开赛前各 Ban 1 职业';
            return t;
        };
        var mixedHint = '分段赛制（<b>同一赛事内</b>自动衔接，不用分成两个赛事）：<br>'
            + '① ' + stSeg(st.pre, '前段（单败）') + ' —— 一路打到只剩 <b>' + st.size + ' 人</b>；<br>'
            + '② ' + stSeg(st.post, '后段（双败）') + ' —— 剩 ' + st.size + ' 人起双败，'
            + (ev && ev.gfReset ? '总决赛启用「决胜局」（败者组冠军须连胜两场夺冠）' : '败者组冠军赢下总决赛即夺冠（不设决胜局）') + '；<br>'
            + '转双败时按<b>对阵树顺序固定配对</b>（相邻两场胜者相遇）、不重抽，前段对阵与成绩作为历史保留。'
            + '<br>细项见下方「分段赛制设置」。';
        /* 双战队阵营战：赛制设置对阵营战不生效，开赛按钮改为直达「战队对阵」页 */
        var genBtn = $('cfg-gen');
        if (genBtn) genBtn.textContent = isTeamBattle() ? '去「战队对阵」页建队开赛' : '生成 / 重抽第 1 轮对阵';
        if (hint) {
            var canTweak = locked && (fmt === 'single' || fmt === 'mixed');   // 单败 ⇄ 分段赛：机制切换不影响已有对阵
            var hintBody = canTweak
                ? '<span style="color:var(--gold)">已开赛 / 已生成对阵，但<b>单败 ⇄ 分段赛制</b>可以直接切换：'
                  + '前段结构一致，<b>已有对阵与成绩原样保留</b>，只改机制（' + (isMixed ? '转双败前仍按单败进行' : '不再自动转双败') + '）。</span>'
                : (locked
                    ? '<span style="color:var(--red)">已开赛或已生成对阵，赛制不可修改；如需更换请先点击下方「重置赛事」清空对阵。</span>'
                    : (isMixed ? mixedHint
                        : (isDouble ? doubleHint
                            : (isRt ? rtHint
                                : (fmt === 'grouped' ? groupedHint : (isVs ? vsrollHint : singleHint))))));
            hint.innerHTML = (isTeamBattle()
                ? '<span style="color:var(--gold)"><b>本赛事为双战队阵营战</b>：对阵不在后台抽签生成，请到'
                  + '<a href="' + teamBattleUrl() + '" target="_blank">「战队对阵」页</a>的「主办方操作台」点击'
                  + '「建队并生成首轮阵营战」开赛；下方「赛制 / 卡组 / 职业 Ban」对阵营战不生效，'
                  + '但<b>「成绩上报方式」仍然生效</b>（选「仅胜者上报」= 谁报谁赢、立即生效，不用对手确认）。</span><br>'
                : '') + hintBody;
        }
        if (desc) {
            desc.innerHTML = isDouble
                ? '勾选上方「决胜局」开关即为标准双败（Bracket Reset）：若败者组冠军赢下总决赛首战，双方战绩变为各一负，需再赛一场决出最终冠军（败者组冠军须连胜两场夺冠）；不勾选则败者组冠军赢首战即夺冠（赛程更短但欠公平）。'
                : (isRt
                    ? '圆桌段的桌内决赛<b>一场定胜负、无需决胜局</b>：桌内决赛两人双双晋级，谁赢只决定出线顺位（第 1 / 第 2 出线），不影响晋级资格。<b>出线赛段为单败淘汰</b>，最后一场胜者即冠军，「决胜局 Bracket Reset」对圆桌赛制无效。'
                    : (fmt === 'grouped'
                        ? '分组赛的小组决赛为一「场」定胜负（无重置）；「决胜局」仅作用于<b>决赛日的总决赛</b>：若败者组冠军赢下总决赛首战，双方各带一负，须追加一场「决胜局」再决冠军（不勾选则败者组冠军赢下总决赛即夺冠）。'
                        : '单败淘汰：每场败者直接淘汰，轮空自动晋级，直至决出冠军。'));
        }
        syncFmtCards(locked, fmt);
    }

    /* 对阵赛制可视化卡片：与隐藏的 cf-format 同步（选中态 / 锁定态）
       单败 ⇄ 分段赛：前段结构一致，即使已开赛 / 已有对阵也允许互相切换（对阵与成绩不动） */
    function syncFmtCards(locked, fmt) {
        var box = $('fmt-cards');
        if (!box) return;
        var compatible = { single: 1, mixed: 1 };
        var cards = box.querySelectorAll('.fmt-card');
        for (var i = 0; i < cards.length; i++) {
            var c = cards[i];
            var r = c.querySelector('input');
            var v = c.getAttribute('data-fmt');
            var on = v === fmt;
            var cardLocked = !!locked && !(compatible[fmt] && compatible[v]);
            if (r) { r.checked = on; r.disabled = cardLocked; }
            c.classList.toggle('on', on);
            c.classList.toggle('locked', cardLocked);
        }
        var tag = $('fmt-locked-tag');
        if (tag) tag.style.display = locked ? '' : 'none';
    }

    /* ---------- 分段赛制配置（format = mixed：前段单败 → 指定人数起双败） ---------- */
    function fillStaged(ev) {
        var d = {
            size: 8,
            pre: { mode: 'conquest', cc: 2, bo: 3, ban: false },
            post: { mode: 'conquest', cc: 4, bo: 5, ban: false }
        };
        var st = (ev && ev.staged) ? ev.staged : d;
        var pre = st.pre || d.pre, post = st.post || d.post;
        if ($('cf-st-size')) $('cf-st-size').value = String(st.size || 8);
        if ($('cf-st-pmode')) $('cf-st-pmode').value = pre.mode || 'conquest';
        if ($('cf-st-pcc')) $('cf-st-pcc').value = String(pre.cc || 2);
        if ($('cf-st-pbo')) $('cf-st-pbo').value = String(pre.bo || 3);
        if ($('cf-st-pban')) $('cf-st-pban').checked = !!pre.ban;
        if ($('cf-st-qmode')) $('cf-st-qmode').value = post.mode || 'conquest';
        if ($('cf-st-qcc')) $('cf-st-qcc').value = String(post.cc || 4);
        if ($('cf-st-qbo')) $('cf-st-qbo').value = String(post.bo || 5);
        if ($('cf-st-qban')) $('cf-st-qban').checked = !!post.ban;
    }

    function collectStaged() {
        function bo(v, def) { var n = parseInt(v, 10); return ([1, 3, 5, 7].indexOf(n) >= 0) ? n : def; }
        function mode(v, def) { return (['free', 'conquest', 'kof'].indexOf(v) >= 0) ? v : def; }
        function cc(v, def) { var n = parseInt(v, 10); return (n >= 1 && n <= 6) ? n : def; }
        var size = parseInt(($('cf-st-size') || {}).value, 10) || 8;
        if ([4, 8, 16, 32].indexOf(size) < 0) size = 8;
        return {
            size: size,
            pre: {
                mode: mode(($('cf-st-pmode') || {}).value, 'conquest'),
                cc: cc(($('cf-st-pcc') || {}).value, 2),
                bo: bo(($('cf-st-pbo') || {}).value, 3),
                ban: !!($('cf-st-pban') || {}).checked
            },
            post: {
                mode: mode(($('cf-st-qmode') || {}).value, 'conquest'),
                cc: cc(($('cf-st-qcc') || {}).value, 4),
                bo: bo(($('cf-st-qbo') || {}).value, 5),
                ban: !!($('cf-st-qban') || {}).checked
            }
        };
    }

    /* ---------- 圆桌赛制配置（format = roundtable） ---------- */
    function fillRoundtable(ev) {
        var rt = ev.roundtable || {};
        var t = rt.table || {}, f = rt.final || {}, p = rt.prelim || {};
        if ($('cf-rt-tables')) $('cf-rt-tables').value = rt.tables || 4;
        if ($('cf-rt-perTable')) $('cf-rt-perTable').value = rt.perTable || 8;
        if ($('cf-rt-qualify')) $('cf-rt-qualify').value = String(rt.qualify === 1 ? 1 : 2);
        if ($('cf-rt-tmode')) $('cf-rt-tmode').value = t.mode || ev.deckRule || 'conquest';
        if ($('cf-rt-tcc')) $('cf-rt-tcc').value = String(t.cc || ev.deckCount || 2);
        if ($('cf-rt-tbo')) $('cf-rt-tbo').value = String(t.bo || ev.bestOf || 3);
        if ($('cf-rt-tban')) $('cf-rt-tban').checked = !!t.ban;
        if ($('cf-rt-fmode')) $('cf-rt-fmode').value = f.mode || ev.deckRule || 'conquest';
        if ($('cf-rt-fcc')) $('cf-rt-fcc').value = String(f.cc || ev.deckCount || 4);
        if ($('cf-rt-fbo')) $('cf-rt-fbo').value = String(f.bo || ev.bestOf || 3);
        if ($('cf-rt-fban')) $('cf-rt-fban').checked = !!f.ban;
        /* ① 预选赛段 */
        if ($('cf-rt-prelimOn')) $('cf-rt-prelimOn').checked = !!p.enabled;
        if ($('cf-rt-toSize')) $('cf-rt-toSize').value = p.toSize || 32;
        if ($('cf-rt-pmode')) $('cf-rt-pmode').value = p.rule && p.rule.mode ? p.rule.mode : (ev.deckRule || 'conquest');
        if ($('cf-rt-pcc')) $('cf-rt-pcc').value = String((p.rule && p.rule.cc) || ev.deckCount || 2);
        if ($('cf-rt-pbo')) $('cf-rt-pbo').value = String((p.rule && p.rule.bo) || ev.bestOf || 3);
        if ($('cf-rt-pban')) $('cf-rt-pban').checked = !!(p.rule && p.rule.ban);
        syncPrelimUI();
    }

    /** 预选赛段开关 → 显示/隐藏配置区 */
    function syncPrelimUI() {
        var box = $('cf-rt-prelim-box');
        if (box) box.style.display = ($('cf-rt-prelimOn') && $('cf-rt-prelimOn').checked) ? '' : 'none';
    }

    function collectRoundtable() {
        function num(id, def) { return parseInt(($(id) || {}).value, 10) || def; }
        function bo(id, def) { var v = parseInt(($(id) || {}).value, 10); return ([1, 3, 5, 7].indexOf(v) >= 0) ? v : def; }
        function mode(id, def) { var v = ($(id) || {}).value; return (['free', 'conquest', 'kof'].indexOf(v) >= 0) ? v : def; }
        return {
            prelim: {
                enabled: !!($('cf-rt-prelimOn') || {}).checked,
                toSize: Math.max(2, Math.min(256, num('cf-rt-toSize', 32))),
                rule: { mode: mode('cf-rt-pmode', 'conquest'), cc: num('cf-rt-pcc', 2), bo: bo('cf-rt-pbo', 3), ban: !!($('cf-rt-pban') || {}).checked }
            },
            tables: Math.max(0, Math.min(8, num('cf-rt-tables', 4))),
            perTable: Math.max(2, Math.min(16, num('cf-rt-perTable', 8))),
            qualify: (($('cf-rt-qualify') || {}).value === '1') ? 1 : 2,
            table: { mode: mode('cf-rt-tmode', 'conquest'), cc: num('cf-rt-tcc', 2), bo: bo('cf-rt-tbo', 3), ban: !!($('cf-rt-tban') || {}).checked },
            final: { mode: mode('cf-rt-fmode', 'conquest'), cc: num('cf-rt-fcc', 4), bo: bo('cf-rt-fbo', 5), ban: !!($('cf-rt-fban') || {}).checked }
        };
    }

    function fillSettings(ev) {
        $('cf-name').value = ev.name;
        $('cf-subtitle').value = ev.subtitle;
        $('cf-organizer').value = ev.organizer;
        $('cf-contact').value = ev.contact;
        if ($('cf-place')) $('cf-place').value = ev.place || '';      // 比赛地点（空 = 线上赛）
        $('cf-regDeadline').value = ev.regDeadline || '';
        $('cf-regDeadlineNote').value = ev.regDeadlineNote || '';
        if ($('cf-regOpenAt')) $('cf-regOpenAt').value = ev.regOpenAt || '';
        $('cf-regOpen').checked = !!ev.regOpen;
        $('cf-autoApprove').checked = !!ev.autoApprove;
        if ($('cf-hidden')) $('cf-hidden').checked = !!ev.hidden;
        $('cf-bestOf').value = String(ev.bestOf);
        $('cf-deckRule').value = ev.deckRule || 'free';
        $('cf-deckCount').value = String(ev.deckCount || 4);
        if ($('cf-reportMode')) $('cf-reportMode').value = (ev.reportMode === 'winner') ? 'winner' : 'both';
        if ($('cf-cardScope')) $('cf-cardScope').value = (ev.cardScope === 'final8' || ev.cardScope === 'final4') ? ev.cardScope : 'all';
        if ($('cf-cardEnabled')) $('cf-cardEnabled').checked = !!ev.cardEnabled;
        if ($('cf-format')) {
            $('cf-format').value = (ev.format === 'double' || ev.format === 'grouped'
                || ev.format === 'roundtable' || ev.format === 'mixed' || ev.format === 'vsroll') ? ev.format : 'single';
        }
        if ($('cf-gfReset')) $('cf-gfReset').checked = !!ev.gfReset;
        fillRoundtable(ev);   // 圆桌赛制：桌数 / 每桌出线 / 两段赛制
        fillStaged(ev);       // 分段赛制：转换人数 / 前段与后段赛制
        /* 战队全交叉净胜赛：两队名 + 每队人数 + 奖金结算参数 */
        var vt = (ev.vsTeams && ev.vsTeams.length) ? ev.vsTeams : [];
        if ($('cf-vs-a')) $('cf-vs-a').value = (vt[0] && vt[0].name) || '';
        if ($('cf-vs-b')) $('cf-vs-b').value = (vt[1] && vt[1].name) || '';
        if ($('cf-vs-size')) $('cf-vs-size').value = String((ev.vsRoll && ev.vsRoll.teamSize) || 8);
        fillPayout(ev.payout || {});
        syncFormatUI();
        // 分轮配置（逐轮行，第 i 行 = 第 i+1 轮）：优先用后端返回的 rounds；旧数据（bestOfs/banEnabled）迁移为逐轮行
        var roundRows = [];
        if (ev.rounds && ev.rounds.length) {
            roundRows = ev.rounds;
        } else if ((ev.bestOfs && ev.bestOfs.length) || ev.banEnabled) {
            roundRows = legacyRoundRows(ev);
        }
        fillRoundRows(roundRows);
        setRoundTotal(roundRows.length);
        $('cf-regLimit').value = String(ev.regLimit || 0);
        if ($('cf-subLimit')) $('cf-subLimit').value = String(ev.subLimit || 0);
        refreshRegLimitHint();
        /* 内部报名密码：只显示是否已设置，输入框永远留空（不回显密码） */
        if ($('cf-regPass')) $('cf-regPass').value = '';
        if ($('cf-regPassClear')) $('cf-regPassClear').checked = false;
        if ($('cf-regPassHint')) $('cf-regPassHint').value = ev.regPassHint || '';
        refreshRegPassState();
        $('cf-notice').value = ev.notice || '';
        if ($('cf-schedule')) $('cf-schedule').value = ev.schedule || '';
        if ($('cf-kickoff')) $('cf-kickoff').value = ev.kickoff || '';
        $('cf-intro').value = ev.intro || '';
        $('cf-rules').value = ev.rules || '';
        fillGroups(ev.groups || []);
        /* 同战队规避（站点级）当前状态提示 */
        if ($('cf-clan-hint')) {
            var cl = (state && state.clan) ? state.clan : null;
            $('cf-clan-hint').innerHTML = (cl && cl.enabled)
                ? '<b style="color:var(--gold)">已开启</b>（' + (cl.count || 0) + ' 个战队名' +
                  (cl.aliasCount ? '、' + cl.aliasCount + ' 条别名' : '') + '）'
                : '<b>已关闭</b>（抽签完全随机）';
        }
    }
    function fillGroups(groups) {
        for (var i = 1; i <= 2; i++) {
            var g = groups[i - 1] || {};
            $('cf-g-t' + i).value = g.type || '';
            $('cf-g-n' + i).value = g.name || '';
            $('cf-g-i' + i).value = g.id || '';
            grpImg[i] = ''; grpNote[i] = ''; grpClear[i] = false; grpOldFile[i] = g.qr || '';
            renderGrpPrev(i);
        }
    }

    /* ---------- 分轮配置表（逐轮：第 i 行 = 第 i+1 轮） ---------- */
    /** 旧数据（bestOfs 分轮BO + banEnabled/banStartRound 全局Ban）→ 迁移为逐轮行 */
    function legacyRoundRows(ev) {
        var bestOfs = (ev.bestOfs || []).concat().map(function (x) { return parseInt(x, 10); });
        var defBo = parseInt(ev.bestOf, 10) || 3;
        var cc = parseInt(ev.deckCount, 10) || 4;
        var ban = !!ev.banEnabled;
        var banStart = Math.max(1, parseInt(ev.banStartRound, 10) || 1);
        // 行数：bestOfs 长度（末行沿用到赛事结束）；仅有全局 Ban 时按启用起始轮补行
        var n = Math.max(bestOfs.length, ban ? banStart : 0);
        if (!n) return [];
        var rows = [];
        for (var r = 1; r <= n; r++) {
            rows.push({
                mode: '',
                cc: cc,
                bo: bestOfs.length ? (bestOfs[r - 1] != null ? bestOfs[r - 1] : bestOfs[bestOfs.length - 1]) : defBo,
                ban: ban && r >= banStart
            });
        }
        return rows;
    }

    function roundRowHtml(row, idx) {
        row = row || {};
        var mode = row.mode || '';
        var bo = row.bo || 3;
        var cc = row.cc || 4;
        var ban = !!row.ban;
        function o(v, cur) { return ' value="' + v + '"' + (cur === v ? ' selected' : ''); }
        return '<div class="tg-rounds-row" data-idx="' + idx + '">' +
            '<span class="rnd-label">第' + (idx + 1) + '轮</span>' +
            '<select class="tg-input" data-f="mode" title="该轮比赛模式；选「沿用全局」则用上方默认模式">' +
                '<option' + o('', mode) + '>沿用全局</option>' +
                '<option' + o('free', mode) + '>BO 常规</option>' +
                '<option' + o('conquest', mode) + '>征服 Conquest</option>' +
                '<option' + o('kof', mode) + '>KOF 擂台</option>' +
            '</select>' +
            '<select class="tg-input" data-f="cc" title="该轮每方自备职业数">' +
                '<option' + o(2, cc) + '>2 职业</option>' +
                '<option' + o(3, cc) + '>3 职业</option>' +
                '<option' + o(4, cc) + '>4 职业</option>' +
                '<option' + o(5, cc) + '>5 职业</option>' +
                '<option' + o(6, cc) + '>6 职业</option>' +
            '</select>' +
            '<select class="tg-input" data-f="bo" title="该轮单场赛制 BO">' +
                '<option' + o(1, bo) + '>BO1</option>' +
                '<option' + o(3, bo) + '>BO3</option>' +
                '<option' + o(5, bo) + '>BO5</option>' +
                '<option' + o(7, bo) + '>BO7</option>' +
            '</select>' +
            '<label class="tg-hint" style="display:flex;gap:4px;align-items:center;margin:0;cursor:pointer">' +
                '<input type="checkbox" data-f="ban"' + (ban ? ' checked' : '') + '> Ban</label>' +
            '<button type="button" class="admin-btn danger rnd-del" data-act="rnd-del">删除</button>' +
        '</div>';
    }

    /** 总轮数：决定生成几行 */
    function setRoundTotal(n) {
        var el = $('cf-round-total');
        if (!el) return;
        el.value = Math.max(0, Math.min(32, parseInt(n, 10) || 0));
    }
    function roundTotal() {
        return Math.max(0, Math.min(32, parseInt(($('cf-round-total') || {}).value, 10) || 0));
    }
    /** 按「总轮数」用全局默认生成 N 行（每行均沿用全局，可再逐行调整） */
    function genRoundRowsFromTotal() {
        var n = roundTotal();
        if (!n) { toast('请先填「赛事共 ? 轮」的总轮数（1-32）', true); return; }
        var defCc = parseInt(($('cf-deckCount') || {}).value, 10) || 4;
        var defBo = parseInt(($('cf-bestOf') || {}).value, 10) || 3;
        var rows = [];
        for (var i = 0; i < n; i++) rows.push({ mode: '', cc: defCc, bo: defBo, ban: false });
        fillRoundRows(rows);
    }

    function fillRoundRows(rows) {
        var box = $('cf-rounds');
        if (!box) return;
        box.innerHTML = (rows || []).map(roundRowHtml).join('');
        bindRoundRowEvents();
        refreshRoundRowLabels();
    }

    function bindRoundRowEvents() {
        var box = $('cf-rounds');
        if (!box) return;
        qsa('[data-act="rnd-del"]', box).forEach(function (btn) {
            btn.addEventListener('click', function () {
                box.removeChild(btn.closest('.tg-rounds-row'));
                refreshRoundRowLabels();
                setRoundTotal(box.children.length);
            });
        });
    }

    /** 删除行后重排「第N轮」标签 */
    function refreshRoundRowLabels() {
        var box = $('cf-rounds');
        if (!box) return;
        qsa('.tg-rounds-row', box).forEach(function (row, i) {
            var lbl = row.querySelector('.rnd-label');
            if (lbl) lbl.textContent = '第' + (i + 1) + '轮';
        });
    }

    /** 从分轮表收集逐轮配置 [{mode,cc,bo,ban}]，并做初步清洗 */
    function collectRoundRows() {
        var box = $('cf-rounds');
        var out = [];
        if (!box) return out;
        qsa('.tg-rounds-row', box).forEach(function (row) {
            var mode = (row.querySelector('[data-f="mode"]').value || '');
            if (['', 'free', 'conquest', 'kof'].indexOf(mode) < 0) mode = '';
            var cc = parseInt((row.querySelector('[data-f="cc"]') || {}).value, 10) || 4;
            cc = Math.max(2, Math.min(6, cc));
            var bo = parseInt((row.querySelector('[data-f="bo"]') || {}).value, 10) || 3;
            if ([1, 3, 5, 7].indexOf(bo) < 0) bo = 3;
            var ban = !!(row.querySelector('[data-f="ban"]') || {}).checked;
            out.push({ mode: mode, cc: cc, bo: bo, ban: ban });
        });
        return out;
    }

    /* ---------- 报名管理 ---------- */
    /* ---------- 重复报名处理：逐组选择保留哪个账号 ----------
       同一个人两个号填了同一个战网 ID 时，抽签只会算一个人；这里让主办方直接点选保留谁，
       不必先去「驳回」多余的报名再点按钮（改选还会把场次转记到新账号名下）。 */
    function renderDupGroups() {
        var box = $('pl-dup-groups');
        if (!box) return;
        var gs = (state && state.dupGroups) || [];
        if (!gs.length) { box.innerHTML = ''; return; }
        box.innerHTML = gs.map(function (g) {
            var rows = g.rows || [];
            var keepRow = null;
            rows.forEach(function (r) { if (r.uid === g.keepUid) keepRow = r; });
            var opts = rows.map(function (r) {
                var tag = (r.slot === 'out') ? ' · 已作废' : (r.slot === 'sub' ? ' · 替补' : '');
                return '<option value="' + r.uid + '"' + ((r.uid === g.keepUid) ? ' selected' : '') + '>' +
                    esc(r.name) + (r.nick && r.nick !== r.name ? '（' + esc(r.nick) + '）' : '') + esc(tag) + '</option>';
            }).join('');
            var st = g.processed
                ? '<span class="pill dim">已处理</span> 保留 <b>' + esc(keepRow ? keepRow.name : '') + '</b>，其余账号已作废'
                : '<span class="pill no">待处理</span> 抽签时每个战网 ID 只算一人';
            return '<div style="margin:6px 0;padding:6px 10px;border-left:3px solid var(--border)">' +
                '📛 重复战网 ID <b>' + esc(g.bt) + '</b>　共 ' + rows.length + ' 个账号报名　' + st + '<br>' +
                '保留参赛的账号：<select class="tg-input" data-dup="' + esc(g.bt) + '" ' +
                'style="max-width:320px;display:inline-block;margin:4px 0">' + opts + '</select>' +
                '<span class="tg-hint" style="margin-left:8px">' +
                (g.processed
                    ? '改选后点下方按钮生效：原账号名下的场次会自动转记到新账号名下（含已出结果的），赛程无需重新生成。'
                    : '默认保留先报名 / 正选的那个，也可以在这里改选。') +
                '</span></div>';
        }).join('');
    }

    function renderPlayers() {
        var list = state.players || [];
        var pstat = { pending: 0, approved: 0, rejected: 0 };
        var nMain = 0, nSub = 0, nOut = 0;
        list.forEach(function (p) {
            pstat[p.status] = (pstat[p.status] || 0) + 1;
            if (p.slot === 'sub') nSub++;
            else if (p.slot === 'out') nOut++;
            else nMain++;
        });
        var subTip = (state.event && state.event.subLimit > 0)
            ? '　｜　正选 ' + nMain + ' / ' + state.event.regLimit + ' 人，替补席 ' + nSub + ' / ' + state.event.subLimit + ' 席'
              + (nOut ? ('，已弃赛 ' + nOut + ' 人') : '')
            : '';
        /* 同一战网 ID 的多条报名（一个人两个号）：区分「还没处理」与「已作废」 */
        var dupTodo = list.filter(function (p) { return p.dupWillDrop && p.status !== 'rejected' && p.slot !== 'out'; }).length;
        var dupVoid = list.filter(function (p) { return p.dupBt && p.slot === 'out'; }).length;
        $('players-tip').textContent = '共 ' + list.length + ' 条报名：待审核 ' + pstat.pending + ' / 通过 ' + pstat.approved + ' / 驳回 ' + pstat.rejected +
            '。报名通过后才会进入抽签。' + subTip +
            (dupTodo ? '　⚠ 有 ' + dupTodo + ' 条重复报名待处理（同一人两个号填了同一个战网 ID），抽签时每个战网 ID 只算一人。' : '') +
            (dupVoid ? '　已作废 ' + dupVoid + ' 个重复账号（同一个人仍用保留的账号参赛，不会被取消资格）。' : '');
        if ($('pl-dedupe-row')) $('pl-dedupe-row').hidden = !(dupTodo || dupVoid);
        renderDupGroups();
        /* 选手卡（按赛事开关 event.cardEnabled）：打开时才显示统计、一键通过、导出与逐条审核入口 */
        var cardOn = !!(state.event && state.event.cardEnabled);
        var cardRow = $('pl-card-row');
        if (cardRow) {
            var cardPendN = list.filter(function (p) { return p.card && p.card.status === 'pending'; }).length;
            var cardOkN   = list.filter(function (p) { return p.card && p.card.status === 'approved'; }).length;
            cardRow.style.display = cardOn ? '' : 'none';       // 注意：这个元素有 CSS display，必须用 style 控制
            if (cardOn && cardPendN) {
                $('players-tip').textContent += '　🎴 选手卡待审 ' + cardPendN + ' 张' + (cardOkN ? ('（已通过 ' + cardOkN + ' 张）') : '')
                    + '，可点下方「一键通过全部待审选手卡」。';
            } else if (cardOn && cardOkN) {
                $('players-tip').textContent += '　🎴 选手卡已通过 ' + cardOkN + ' 张（赛事页「选手介绍」已展示）。';
            }
        }
        var trs = list.map(function (p) {
            var st = p.status === 'approved' ? '<span class="pill ok">已通过</span>'
                : p.status === 'pending' ? '<span class="pill wait">待审核</span>'
                : '<span class="pill no">已驳回</span>';
            var slot = p.slot === 'sub' ? '<span class="pill wait">替补</span>'
                : p.slot === 'out' ? '<span class="pill dim">已弃赛</span>'
                : '<span class="pill ok">正选</span>';
            var note = (p.note ? esc(p.note) : '<span class="dim">—</span>') +
                (p.reason ? '<br><span style="color:var(--red)">驳回原因：' + esc(p.reason) + '</span>' : '') +
                (p.outReason ? '<br><span style="color:var(--gold)">' + esc(p.outReason) + '</span>' : '');
            var ops = '';
            if (p.status !== 'approved') {
                ops += '<button type="button" class="admin-btn" data-act="approve" data-id="' + p.uid + '">通过</button>';
            }
            // 替补：可顶替任意正选（缺席换人）
            if (p.slot === 'sub' && p.status !== 'rejected') {
                ops += '<button type="button" class="admin-btn primary" data-act="sub-promote" data-id="' + p.uid + '">↧ 顶替正选</button>';
            }
            /* 剔除这条报名（重复报名 / 改了战网 ID 后重新报名）：可顺手把场次转给新账号 */
            if (p.status !== 'rejected' && p.slot !== 'out') {
                ops += '<button type="button" class="admin-btn danger" data-act="reg-out" data-id="' + p.uid + '" ' +
                    'title="把这条报名作废；若他是改了战网 ID / 换了账号后重新报名，可在弹窗里把场次转记给新账号">⛔ 剔除报名</button>';
            }
            if (p.status !== 'rejected') {
                ops += '<button type="button" class="admin-btn danger" data-act="reject" data-id="' + p.uid + '">驳回</button>';
            }
            /* 阵营战 / 战队赛：在昵称后标出所属战队（A / B → 队名） */
            var teamPill = '';
            if (p.team === 'A' || p.team === 'B') {
                var tn = '';
                ((state.event && state.event.vsTeams) || []).forEach(function (t1) {
                    if (t1.key === p.team) tn = t1.name || '';
                });
                teamPill = ' <span class="pill' + (p.team === 'A' ? ' ok' : ' wait') + '">' + esc(tn || (p.team + ' 队')) + '</span>';
            }
            /* 同一战网 ID 在本场报了不止一次（一个人两个号）：
               分三种状态说清楚 —— 保留参赛 / 重复将作废 / 已作废，避免看起来像「两个人都报了名」。 */
            var dupPill = '';
            if (p.dupBt) {
                if (p.slot === 'out' && String(p.outReason || '').indexOf('重复报名') >= 0) {
                    dupPill = ' <span class="pill dim" title="' + esc(p.outReason || '') + '">⛔ 已作废（重复报名）</span>';
                } else if (p.dupWillDrop) {
                    dupPill = ' <span class="pill no" title="同一战网 ID 已由账号「' + esc(p.dupKeepName || '') + '」报名参赛，'
                        + '抽签时每个战网 ID 只算一人 —— 本条会被作废（可在下方改选保留哪个账号）">⚠ 重复 · 将作废</span>';
                } else {
                    dupPill = ' <span class="pill ok" title="同一战网 ID 的其它报名为重复项，抽签只有这个账号参赛">✅ 保留参赛</span>';
                }
            }
            /* 选手卡（按赛事开关）：打开时显示状态徽章与逐条审核按钮 */
            var cd = p.card || {};
            var cardPill = '';
            if (cardOn) {
                if (cd.status === 'approved')      cardPill = ' <span class="pill ok" title="选手卡已通过，赛事页「选手介绍」可见">🎴 已通过</span>';
                else if (cd.status === 'pending')  cardPill = ' <span class="pill wait" title="选手卡待审核">🎴 待审核</span>';
                else if (cd.status === 'rejected') cardPill = ' <span class="pill no" title="' + esc(cd.reason || '选手卡已驳回') + '">🎴 已驳回</span>';
                if (p.status !== 'rejected' && p.slot !== 'out') {
                    ops += '<button type="button" class="admin-btn" data-act="card" data-id="' + p.uid + '" ' +
                        'title="查看 / 审核该选手提交的选手介绍卡">🎴 选手卡' + (cd.status === 'pending' ? ' ⏳' : '') + '</button>';
                }
            }
            return '<tr' + (p.status === 'rejected' || p.slot === 'out' ? ' style="opacity:.65"' : '') + '>' +
                '<td><b>' + esc(p.nick) + '</b>' + teamPill + dupPill + cardPill +
                    '<br><small style="color:var(--text-muted)">uid ' + p.uid + '</small></td>' +
                '<td>' + esc(p.name) + '</td>' +
                '<td>' + esc(p.battletag) + '</td>' +
                '<td>' + esc(p.server) + '</td>' +
                '<td>' + slot + '</td>' +
                '<td>' + st + '</td>' +
                '<td style="font-size:12px">' + note + '</td>' +
                '<td class="admin-actions">' + ops + '</td>' +
                '</tr>';
        }).join('');
        $('players-body').innerHTML = trs || '<tr><td colspan="8" class="dim" style="text-align:center">暂无报名</td></tr>';
    }

    /* ---------- 赞助管理 ---------- */
    function sponsorQrUrl(f) { return API + '?action=sponsor_media&file=' + encodeURIComponent(f); }
    function sponsorGiftImgUrl(f) { return API + '?action=sponsor_gift_media&file=' + encodeURIComponent(f); }
    function payoutImgUrl(f) { return API + '?action=payout_media&file=' + encodeURIComponent(f) + (EVENT_SLUG ? '&e=' + encodeURIComponent(EVENT_SLUG) : ''); }

    function renderSponsor() {
        if (!state.sponsorCfg) return;
        fillSponsorCfg(state.sponsorCfg);
        renderRecipients();
        renderFlows();
        renderGifts();
        renderBounty();
    }

    /**
     * 奖池规则说明（含具体例子）。
     * 关键点：提现门槛卡的是「败者能留下的那部分」= 当前赏金 ×(100-胜者夺取比例)%，
     * 不是赏金总额 —— 不写清楚会被读成「赏金满 ¥5 就能提现」。
     */
    function boRuleHint(bo) {
        var pct  = Math.max(0, 100 - (Number(bo.winTakePct) || 0));   // 败者保留比例
        var mp   = Number(bo.minPayout) || 0;
        var quit = Number(bo.quitKeepPct) > 0
            ? '弃权 / 离场者保留当前赏金的 ' + bo.quitKeepPct + '%'
            : '弃权 / 离场不保留赏金（赏金全额归对手）';
        if (bo.mode === 'fixed') {
            return '固定制：每胜一场 +¥' + esc(bo.perWin) + '，赏金不因输赢转移（' + quit + '）。';
        }
        var need = (mp > 0 && pct > 0) ? Math.ceil(mp * 100 / pct) : 0;   // 赏金到这个数，留下的部分刚好够门槛
        var low  = Math.max(1, need - 4);
        var fmt  = function (n) { return String(Math.round(n * 100) / 100); };
        return '掠夺制：败者结算时留下当前赏金的 <b>' + pct + '%</b>，其余归胜者；' +
            '<b>提现门槛只看「留下的这部分」</b>：满 ¥' + mp + ' 才发放；算出来不足 ¥' + mp + ' 的该场不发、赏金全额归胜者。' +
            (need > 0
                ? '<br>例：赏金 ¥' + need + ' → 败者留 ¥' + fmt(need * pct / 100) + '（够 ¥' + mp + '，可提现）；' +
                  '赏金 ¥' + low + ' → 只留 ¥' + fmt(low * pct / 100) + '（不足 ¥' + mp + '）→ 该场赏金全额归胜者。'
                : '') +
            '<br>' + quit + '。';
    }

    /* 奖池 / 赏金榜 */
    function renderBounty() {
        var bo = state.bounty;
        if (!bo || !$('bo-enabled')) return;
        $('bo-enabled').checked = !!bo.enabled;
        $('bo-likeAsPool').checked = !!bo.likeAsPool;
        $('bo-likeAuto').checked = !!bo.likeAuto;
        $('bo-perEntry').value = bo.perEntry;
        $('bo-extra').value = bo.extra;
        $('bo-likeCount').value = bo.likeCount;
        $('bo-likeUrl').value = bo.likeUrl || '';
        $('bo-mode').value = bo.mode || 'steal';
        $('bo-winTakePct').value = bo.winTakePct;
        $('bo-minPayout').value = bo.minPayout;
        $('bo-quitKeepPct').value = bo.quitKeepPct;
        $('bo-perWin').value = bo.perWin;
        $('bo-initBounty').value = bo.initBounty;
        $('bo-preview').innerHTML = '当前奖池 <b style="color:var(--gold)">¥' + esc(bo.pool) + '</b>　=　报名赏金 ¥' + esc(bo.entryBounty)
            + '（' + bo.entryCount + ' 人） + 资金赞助 ¥' + esc(bo.sponsor)
            + (Number(bo.likeTop) > 0 ? ' + 点赞联动 ¥' + esc(bo.likeTop) : '');

        /* 规则说明：门槛卡的是「败者留下的那部分」，不是赏金总额 —— 写清楚并给例子，
           免得被读成「赏金满 ¥X 就能提」。随输入框实时更新。 */
        var boFromInputs = function () {
            return {
                mode: ($('bo-mode') || {}).value || 'steal',
                winTakePct: parseInt(($('bo-winTakePct') || {}).value, 10) || 0,
                minPayout: parseFloat(($('bo-minPayout') || {}).value) || 0,
                quitKeepPct: parseInt(($('bo-quitKeepPct') || {}).value, 10) || 0,
                perWin: parseFloat(($('bo-perWin') || {}).value) || 0
            };
        };
        var paintBoHint = function () {
            var box = $('bo-rule-hint');
            if (box) box.innerHTML = boRuleHint(boFromInputs());
        };
        paintBoHint();
        ['bo-mode', 'bo-winTakePct', 'bo-minPayout', 'bo-quitKeepPct', 'bo-perWin'].forEach(function (id) {
            var el = $(id);
            if (!el || el.getAttribute('data-bo-hint')) return;
            el.setAttribute('data-bo-hint', '1');
            el.addEventListener('input', paintBoHint);
            el.addEventListener('change', paintBoHint);
        });
        var list = bo.board || [];
        $('bo-body').innerHTML = list.map(function (b, i) {
            return '<tr><td>' + (i + 1) + '</td><td><b>' + esc(b.nick) + '</b></td>' +
                '<td><b style="color:var(--gold)">¥' + esc(b.bounty) + '</b></td>' +
                '<td>' + (b.quit ? '<span class="pill no">已离场 · 保留 ' + bo.quitKeepPct + '%</span>'
                                : (b.eliminated ? '<span class="pill dim">已出局' + (Number(b.payout) > 0 ? ' · 可提现 ¥' + esc(b.payout) : '') + '</span>'
                                                : '<span class="pill ok">在场</span>')) + '</td></tr>';
        }).join('') || '<tr><td colspan="4" class="dim" style="text-align:center">尚未开启或暂无选手</td></tr>';

        var reqs = state.payoutRequests || [];
        var eligible = bo.payouts || [];
        var regUids = {};
        reqs.forEach(function (r) { regUids[r.uid] = 1; });
        var unreg = eligible.filter(function (p) { return !regUids[p.uid]; });
        var pend = reqs.filter(function (r) { return r.status !== 'paid'; }).length;
        $('bo-payout-summary').innerHTML = '已登记 <b style="color:var(--gold)">' + reqs.length + '</b> 人（待打款 <b style="color:var(--gold)">' + pend + '</b>）· 应发放合计 <b style="color:var(--green)">¥' + esc(bo.payoutTotal) + '</b>' +
            (unreg.length ? ' · 仍有 <b>' + unreg.length + '</b> 人未登记，可提醒其登录后登记收款方式' : '') +
            '。提现门槛只看败者「留下的那部分」：这部分满 ¥' + esc(bo.minPayout) + ' 才发放；' +
            '算出来不足 ¥' + esc(bo.minPayout) + ' 的该场不发、赏金全额归胜者。';
        $('bo-payout-body').innerHTML = reqs.map(function (r) {
            var st = r.status === 'paid' ? '<span class="pill ok">已打款</span>' : '<span class="pill wait">待打款</span>';
            var qr = r.img ? '<img class="qr-thumb" src="' + payoutImgUrl(r.img) + '" title="点击查看大图" alt="收款码">' : '<span class="dim">—</span>';
            var ops = (r.status !== 'paid' ? '<button type="button" class="admin-btn" data-act="pay-paid" data-id="' + r.id + '">标记已打款</button>' : '') +
                '<button type="button" class="admin-btn danger" data-act="pay-del" data-id="' + r.id + '">删除</button>';
            return '<tr><td><b>' + esc(r.nick) + '</b><br><span class="dim" style="font-size:11px">' + esc(r.time) + '</span></td>' +
                '<td><b style="color:var(--gold)">¥' + esc(r.amount) + '</b></td>' +
                '<td>' + esc(r.methodLabel) + (r.account ? '<br><span class="dim" style="font-size:11px">' + esc(r.account) + '</span>' : '') + '</td>' +
                '<td>' + qr + '</td>' +
                '<td style="font-size:12px">' + (r.note ? esc(r.note) : '<span class="dim">—</span>') + '</td>' +
                '<td>' + st + '</td>' +
                '<td class="admin-actions">' + ops + '</td></tr>';
        }).join('') || '<tr><td colspan="7" class="dim" style="text-align:center">暂无提现登记</td></tr>';
    }

    function syncBiliLike() {
        api('bili_like_sync', { method: 'POST', body: { likeUrl: $('bo-likeUrl').value.trim() } })
            .then(function (j) { toast(j.message); return loadAdmin(); })
            .catch(function (e) { toast(e.message, true); });
    }

    function saveBounty() {
        api('event_save', {
            method: 'POST',
            body: {
                bounty: {
                    enabled: $('bo-enabled').checked,
                    likeAsPool: $('bo-likeAsPool').checked,
                    likeAuto: $('bo-likeAuto').checked,
                    perEntry: parseFloat($('bo-perEntry').value) || 0,
                    extra: parseFloat($('bo-extra').value) || 0,
                    likeCount: parseInt($('bo-likeCount').value, 10) || 0,
                    likeUrl: $('bo-likeUrl').value.trim(),
                    mode: $('bo-mode').value,
                    winTakePct: parseInt($('bo-winTakePct').value, 10) || 0,
                    minPayout: parseFloat($('bo-minPayout').value) || 0,
                    quitKeepPct: parseInt($('bo-quitKeepPct').value, 10) || 0,
                    perWin: parseFloat($('bo-perWin').value) || 0,
                    initBounty: parseFloat($('bo-initBounty').value) || 0
                }
            }
        }).then(function (j) { toast(j.message); return loadAdmin(); })
            .catch(function (e) { toast(e.message, true); });
    }

    function fillSponsorCfg(cfg) {
        $('sp-open').checked = !!cfg.open;
        $('sp-wallOpen').checked = !!cfg.wallOpen;
        $('sp-showNote').checked = !!cfg.showNote;
        $('sp-min').value = cfg.min;
        $('sp-notice').value = cfg.notice || '';
        var rcpts = state.sponsorRecipients || [];
        var box = $('sp-recipients');
        if (!rcpts.length) {
            box.innerHTML = '<span class="tg-hint">还没有收款人，请先在下方「收款人管理」中添加（并上传收款码）。</span>';
        } else {
            box.innerHTML = rcpts.map(function (r) {
                var on = cfg.recipients.indexOf(r.id) !== -1;
                return '<label class="tg-hint" style="display:inline-flex;gap:6px;align-items:center;margin:4px 16px 4px 0;cursor:pointer">' +
                    '<input type="checkbox" class="sp-rcpt-cb" value="' + r.id + '"' + (on ? ' checked' : '') + '> ' + esc(r.name) + '</label>';
            }).join('') +
            (cfg.open && !cfg.recipients.length
                ? '<p class="tg-hint" style="color:var(--red);margin-top:6px">已开启赞助，但未勾选任何收款人 —— 选手端不会显示收款码，请勾选后保存。</p>'
                : '');
        }
    }

    function rcptQrThumb(f, big) {
        if (!f) return '<span class="pill dim">未上传</span>';
        var url = sponsorQrUrl(f);
        return '<img class="' + (big ? 'qr-big' : 'qr-thumb') + '" src="' + url + '" data-src="' + url + '" title="点击查看大图">';
    }

    function renderRecipients() {
        var list = state.sponsorRecipients || [];
        $('rcpt-body').innerHTML = list.map(function (r) {
            var ops = '<button type="button" class="admin-btn" data-act="rcpt-edit" data-id="' + r.id + '">编辑</button>' +
                '<button type="button" class="admin-btn danger" data-act="rcpt-del" data-id="' + r.id + '">删除</button>';
            return '<tr>' +
                '<td><b>' + esc(r.name) + '</b>' + (r.note ? '<br><span class="dim" style="font-size:11px">' + esc(r.note) + '</span>' : '') + '</td>' +
                '<td>' + rcptQrThumb(r.wxQr) + '</td>' +
                '<td>' + rcptQrThumb(r.aliQr) + '</td>' +
                '<td class="admin-actions">' + ops + '</td></tr>';
        }).join('') || '<tr><td colspan="4" class="dim" style="text-align:center">暂无收款人</td></tr>';
    }

    function renderFlows() {
        var all = state.sponsorFlows || [];
        var list = all.filter(function (f) { return f.type !== 'item'; });   // 礼品记录在下方单独管理
        var giftCnt = all.length - list.length;
        var total = state.sponsorTotal || 0;
        var pend = list.filter(function (f) { return f.status === 'pending'; }).length;
        $('sp-flow-summary').innerHTML = '资金 ' + list.length + ' 笔 · 待确认 <b style="color:var(--gold)">' + pend + '</b> 笔 · 已确认合计 <b style="color:var(--green)">¥' + Number(total).toFixed(2) + '</b>'
            + (giftCnt ? ' · 礼品 <b style="color:var(--gold)">' + giftCnt + '</b> 件（见下方）' : '')
            + '。确认到账后将自动公示到选手端赞助榜。';
        $('sp-flow-body').innerHTML = list.map(function (f) {
            var st = f.status === 'confirmed' ? '<span class="pill ok">已确认</span>' : '<span class="pill wait">待确认</span>';
            var ops = f.status === 'confirmed'
                ? '<button type="button" class="admin-btn danger" data-act="flow-del" data-id="' + f.id + '">删除</button>'
                : '<button type="button" class="admin-btn" data-act="flow-confirm" data-id="' + f.id + '">确认到账</button>' +
                  '<button type="button" class="admin-btn danger" data-act="flow-del" data-id="' + f.id + '">删除</button>';
            var noteTxt = (f.note ? '💬 ' + esc(f.note) : '') + (f.secret ? '<br><span class="dim" style="font-size:11px">悄悄话：' + esc(f.secret) + '</span>' : '');
            return '<tr>' +
                '<td style="font-size:11.5px">' + esc(f.time) + (f.confirmedAt ? '<br><span class="dim">✓ ' + esc(f.confirmedAt) + '</span>' : '') + '</td>' +
                '<td><b>' + esc(f.nick) + '</b>' + (f.anon ? '<br><span class="dim" style="font-size:11px">匿名展示</span>' : '') +
                (f.name && f.name !== f.nick ? '<br><span class="dim" style="font-size:11px">' + esc(f.name) + '</span>' : '') + '</td>' +
                '<td>' + esc(f.recipientName) + '<br><span class="dim" style="font-size:11px">' + esc(f.methodLabel) + '</span></td>' +
                '<td><b style="color:var(--gold)">¥' + esc(f.amount) + '</b></td>' +
                '<td style="font-size:12px;min-width:120px">' + (noteTxt || '<span class="dim">—</span>') + '</td>' +
                '<td>' + st + '</td>' +
                '<td class="admin-actions">' + ops + '</td></tr>';
        }).join('') || '<tr><td colspan="7" class="dim" style="text-align:center">暂无资金赞助记录</td></tr>';
    }

    /* 礼品 / 实物赞助列表 */
    function giftThumb(f) {
        if (!f) return '<span class="pill dim">未上传</span>';
        var url = sponsorGiftImgUrl(f);
        return '<img class="gift-thumb" src="' + url + '" data-src="' + url + '" title="点击查看大图" alt="礼品图片">';
    }
    function renderGifts() {
        var body = $('gift-body');
        if (!body) return;
        var list = (state.sponsorFlows || []).filter(function (f) { return f.type === 'item'; });
        body.innerHTML = list.map(function (f) {
            var ops = '<button type="button" class="admin-btn" data-act="gift-edit" data-id="' + f.id + '">编辑</button>' +
                '<button type="button" class="admin-btn danger" data-act="gift-del" data-id="' + f.id + '">删除</button>';
            var st = f.status === 'confirmed' ? '' : '<br><span class="pill wait">待确认</span>';
            var av = f.avatar ? '<img class="avatar-thumb" src="' + sponsorGiftImgUrl(f.avatar) + '" alt="头像"> ' : '';
            return '<tr>' +
                '<td style="font-size:11.5px">' + esc(f.time) + '</td>' +
                '<td>' + av + '<b>' + esc(f.sponsorName) + '</b>' + st + '</td>' +
                '<td><b>' + esc(f.itemName) + '</b>' + (f.qty > 1 ? ' <span class="dim">×' + f.qty + '</span>' : '') + '</td>' +
                '<td style="font-size:12px;min-width:140px">' + (f.itemDesc ? esc(f.itemDesc) : '<span class="dim">—</span>') + '</td>' +
                '<td>' + giftThumb(f.img) + '</td>' +
                '<td class="admin-actions">' + ops + '</td></tr>';
        }).join('') || '<tr><td colspan="6" class="dim" style="text-align:center">暂无礼品赞助（点击右上角「＋ 添加礼品赞助」）</td></tr>';
    }

    /* ---------- 直播 / 转播位管理 ---------- */
    var STM_PLAT = { bilibili: 'B站直播', douyin: '抖音直播', huya: '虎牙直播', douyu: '斗鱼直播', other: '其他平台' };

    function renderStreams() {
        var body = $('stm-body');
        if (!body) return;
        var list = state.streams || [];
        var pend = list.filter(function (s) { return s.status === 'pending'; }).length;
        var apv = list.filter(function (s) { return s.status === 'approved'; }).length;
        $('stm-summary').innerHTML = '共 ' + list.length + ' 条 · 待审核 <b style="color:var(--gold)">' + pend + '</b> 条 · 已展示 <b style="color:var(--green)">' + apv + '</b> 条。通过后即刻展示在选手端赛事页「直播 · 转播」板块。';
        body.innerHTML = list.map(function (s) {
            var st = s.status === 'approved' ? '<span class="pill ok">已展示</span>' : '<span class="pill wait">待审核</span>';
            var ops = (s.status !== 'approved'
                ? '<button type="button" class="admin-btn" data-act="stream-approve" data-id="' + s.id + '">通过</button>' : '') +
                '<button type="button" class="admin-btn danger" data-act="stream-del" data-id="' + s.id + '">删除</button>';
            return '<tr>' +
                '<td style="font-size:11.5px">' + esc(s.time || '—') + '</td>' +
                '<td><b>' + esc(s.name) + '</b>' + (s.desc ? '<br><span class="dim" style="font-size:11px">' + esc(s.desc) + '</span>' : '') + '</td>' +
                '<td>' + esc(s.platformName || STM_PLAT[s.platform] || s.platform || '其他平台') + '</td>' +
                '<td style="font-size:11.5px;max-width:220px;word-break:break-all"><a href="' + esc(s.url) + '" target="_blank" rel="noopener noreferrer">' + esc(s.url) + '</a></td>' +
                '<td>' + st + '</td>' +
                '<td class="admin-actions">' + ops + '</td></tr>';
        }).join('') || '<tr><td colspan="6" class="dim" style="text-align:center">暂无直播 / 转播位（可点右上角「＋ 添加直播 / 转播位」直接添加）</td></tr>';
    }

    /* 主办方直接添加直播 / 转播位（免审核，保存即展示） */
    function doStreamOpen() {
        amState = { kind: 'stream-add' };
        var pls = [['bilibili', 'B站直播'], ['douyin', '抖音直播'], ['huya', '虎牙直播'], ['douyu', '斗鱼直播'], ['other', '其他平台']];
        var opts = pls.map(function (p) {
            return '<option value="' + p[0] + '">' + p[1] + '</option>';
        }).join('');
        openModal('＋ 添加直播 / 转播位',
            '<div class="tg-field"><label>直播间 / 主页名称 <b>*</b></label>' +
            '<input class="tg-input" id="stm-add-name" maxlength="30" placeholder="例如：有点紧 · B站官方直播间 / 雪哥解说台"></div>' +
            '<div class="tg-row">' +
            '<div class="grow" style="flex:0 0 180px"><div class="tg-field"><label>平台</label>' +
            '<select class="tg-input" id="stm-add-plat">' + opts + '</select></div></div>' +
            '<div class="grow"><div class="tg-field"><label>直播间链接 <b>*</b></label>' +
            '<input class="tg-input" id="stm-add-url" maxlength="300" placeholder="https://live.bilibili.com/xxxx"></div></div>' +
            '</div>' +
            '<div class="tg-field"><label>说明（选填，展示在名称下方）</label>' +
            '<input class="tg-input" id="stm-add-desc" maxlength="120" placeholder="例如：官方主舞台 · 每天 18:30 开播"></div>' +
            '<p class="tg-hint">主办方添加的直播位<b>免审核</b>，保存后立即展示在选手端赛事页「直播 · 转播」板块。</p>',
            '添加并展示');
        qs('#stm-add-name').focus();
    }

    /* 收款人编辑草稿 */
    var rcptDraft = { id: 0, wx: null, ali: null, clearWx: false, clearAli: false };
    /* 礼品赞助编辑草稿 */
    var giftDraft = { id: 0, img: null, clearImg: false, avatar: null, clearAvatar: false };

    function doRcptOpen(id) {
        var r = null;
        if (id) r = (state.sponsorRecipients || []).filter(function (x) { return x.id === id; })[0];
        rcptDraft = { id: id || 0, wx: null, ali: null, clearWx: false, clearAli: false };
        amState = { kind: 'recipient' };
        function side(method, label, qr, cls) {
            var html = '<div class="tg-field"><label>' + label + '收款码</label>' +
                '<div class="rcpt-prev" id="rcpt-prev-' + cls + '">' + (qr ? rcptQrThumb(qr, true) : '<span class="pill dim">未上传</span>') + '</div>' +
                '<input type="file" id="rcpt-' + cls + '-input" accept="image/png,image/jpeg,image/webp" hidden>' +
                '<div class="admin-actions" style="margin:0">' +
                '<button type="button" class="admin-btn" id="rcpt-' + cls + '-pick">选择图片</button>' +
                (qr ? '<button type="button" class="admin-btn danger" id="rcpt-' + cls + '-clear">移除</button>' : '') +
                '</div></div>';
            return html;
        }
        var html = '<div class="tg-field"><label>收款人名称（显示给选手，如「长歌杯组委会」）<b>*</b></label>' +
            '<input class="tg-input" id="rcpt-name" maxlength="40" value="' + (r ? esc(r.name) : '') + '"></div>' +
            '<div class="tg-field"><label>备注（选填）</label><input class="tg-input" id="rcpt-note" maxlength="200" value="' + (r ? esc(r.note) : '') + '"></div>' +
            '<div class="tg-row">' +
            '<div class="grow">' + side('wx', '微信', r ? r.wxQr : '', 'wx') + '</div>' +
            '<div class="grow">' + side('ali', '支付宝', r ? r.aliQr : '', 'ali') + '</div>' +
            '</div>' +
            '<p class="tg-hint">请上传「收款二维码」图片（他人扫码即可向你付款），微信/支付宝均可各一张。选图后立即生效预览。</p>';
        openModal((id ? '编辑收款人' : '添加收款人'), html, '保存收款人');

        qs('#rcpt-name').focus();
        qs('#rcpt-wx-pick').addEventListener('click', function () { qs('#rcpt-wx-input').click(); });
        qs('#rcpt-ali-pick').addEventListener('click', function () { qs('#rcpt-ali-input').click(); });
        qs('#rcpt-wx-input').addEventListener('change', function (e) { pickRcptQr(e, 'wx'); });
        qs('#rcpt-ali-input').addEventListener('change', function (e) { pickRcptQr(e, 'ali'); });
        var cw = qs('#rcpt-wx-clear');
        if (cw) cw.addEventListener('click', function () { rcptDraft.clearWx = true; qs('#rcpt-prev-wx').innerHTML = '<span class="pill no">已标记移除，保存后生效</span>'; });
        var ca = qs('#rcpt-ali-clear');
        if (ca) ca.addEventListener('click', function () { rcptDraft.clearAli = true; qs('#rcpt-prev-ali').innerHTML = '<span class="pill no">已标记移除，保存后生效</span>'; });
    }

    function pickRcptQr(e, cls) {
        var f = e.target.files && e.target.files[0];
        e.target.value = '';
        if (!f) return;
        if (!/^image\/(png|jpeg|webp)$/i.test(f.type)) { toast('仅支持 PNG / JPG / WebP 图片', true); return; }
        if (f.size > 2.5 * 1024 * 1024) { toast('图片超过 2.5MB，请压缩后重试', true); return; }
        var rd = new FileReader();
        rd.onload = function () {
            rcptDraft[cls] = rd.result;
            if (cls === 'wx') rcptDraft.clearWx = false;
            if (cls === 'ali') rcptDraft.clearAli = false;
            var box = qs('#rcpt-prev-' + cls);
            box.innerHTML = '<img class="qr-big" src="' + rd.result + '">';
        };
        rd.readAsDataURL(f);
    }

    /* 礼品 / 实物赞助：新增 / 编辑弹窗 */
    function doGiftOpen(id) {
        var g = null;
        if (id) g = (state.sponsorFlows || []).filter(function (x) { return x.id === id && x.type === 'item'; })[0];
        giftDraft = { id: id || 0, img: null, clearImg: false, avatar: null, clearAvatar: false };
        amState = { kind: 'gift' };
        var html = '<div class="tg-row">' +
            '<div class="grow"><div class="tg-field"><label>赞助人 / 单位 <b>*</b></label><input class="tg-input" id="gift-sponsor" maxlength="40" value="' + (g ? esc(g.sponsorName) : '') + '" placeholder="如：月光浅酌丨雪霁 / 哈娜老师"></div></div>' +
            '<div class="grow"><div class="tg-field"><label>礼品名称 <b>*</b></label><input class="tg-input" id="gift-name" maxlength="60" value="' + (g ? esc(g.itemName) : '') + '" placeholder="如：旺旺大礼包 / 炉石收藏卡盒"></div></div>' +
            '</div>' +
            '<div class="tg-field"><label>礼品说明 / 寄语（选填）</label><textarea class="tg-input" id="gift-desc" rows="2" maxlength="200">' + (g ? esc(g.itemDesc || '') : '') + '</textarea></div>' +
            '<div class="tg-row">' +
            '<div class="grow"><div class="tg-field"><label>数量</label><input class="tg-input" id="gift-qty" type="number" min="1" max="999" value="' + (g ? (g.qty || 1) : 1) + '" style="width:120px"></div></div>' +
            '<div class="grow"><div class="tg-field"><label>赞助人头像（选填）</label>' +
            '<div class="gift-prev" id="gift-av-prev">' + (g && g.avatar ? giftThumb(g.avatar) : '<span class="pill dim">未上传</span>') + '</div>' +
            '<input type="file" id="gift-av-input" accept="image/png,image/jpeg,image/webp" hidden>' +
            '<div class="admin-actions" style="margin:0">' +
            '<button type="button" class="admin-btn" id="gift-av-pick">选择头像</button>' +
            (g && g.avatar ? '<button type="button" class="admin-btn danger" id="gift-av-clear">移除头像</button>' : '') +
            '</div></div></div>' +
            '</div>' +
            '<div class="tg-field"><label>礼品图片（选填）</label>' +
            '<div class="gift-prev" id="gift-prev">' + (g && g.img ? giftThumb(g.img) : '<span class="pill dim">未上传</span>') + '</div>' +
            '<input type="file" id="gift-img-input" accept="image/png,image/jpeg,image/webp" hidden>' +
            '<div class="admin-actions" style="margin:0">' +
            '<button type="button" class="admin-btn" id="gift-img-pick">选择图片</button>' +
            (g && g.img ? '<button type="button" class="admin-btn danger" id="gift-img-clear">移除</button>' : '') +
            '</div><p class="tg-hint">建议正方形或 4:3，≤2.5MB。保存后展示在选手端赞助榜。头像未上传时，前台会用昵称首字生成彩色头像。</p></div>';
        openModal(id ? '编辑礼品赞助' : '添加礼品赞助', html, '保存礼品赞助');

        qs('#gift-sponsor').focus();
        qs('#gift-img-pick').addEventListener('click', function () { qs('#gift-img-input').click(); });
        qs('#gift-img-input').addEventListener('change', pickGiftImg);
        var clearBtn = qs('#gift-img-clear');
        if (clearBtn) clearBtn.addEventListener('click', function () {
            giftDraft.img = null; giftDraft.clearImg = true;
            qs('#gift-prev').innerHTML = '<span class="pill no">已标记移除，保存后生效</span>';
        });
        qs('#gift-av-pick').addEventListener('click', function () { qs('#gift-av-input').click(); });
        qs('#gift-av-input').addEventListener('change', pickGiftAvatar);
        var avClear = qs('#gift-av-clear');
        if (avClear) avClear.addEventListener('click', function () {
            giftDraft.avatar = null; giftDraft.clearAvatar = true;
            qs('#gift-av-prev').innerHTML = '<span class="pill no">已标记移除，保存后生效</span>';
        });
    }

    function pickGiftAvatar(e) {
        var f = e.target.files && e.target.files[0];
        e.target.value = '';
        if (!f) return;
        if (!/^image\/(png|jpeg|webp)$/i.test(f.type)) { toast('仅支持 PNG / JPG / WebP 图片', true); return; }
        if (f.size > 2.5 * 1024 * 1024) { toast('图片超过 2.5MB，请压缩后重试', true); return; }
        var rd = new FileReader();
        rd.onload = function () {
            giftDraft.avatar = rd.result;
            giftDraft.clearAvatar = false;
            qs('#gift-av-prev').innerHTML = '<img src="' + rd.result + '">';
        };
        rd.readAsDataURL(f);
    }

    function pickGiftImg(e) {
        var f = e.target.files && e.target.files[0];
        e.target.value = '';
        if (!f) return;
        if (!/^image\/(png|jpeg|webp)$/i.test(f.type)) { toast('仅支持 PNG / JPG / WebP 图片', true); return; }
        if (f.size > 2.5 * 1024 * 1024) { toast('图片超过 2.5MB，请压缩后重试', true); return; }
        var rd = new FileReader();
        rd.onload = function () {
            giftDraft.img = rd.result;
            giftDraft.clearImg = false;
            qs('#gift-prev').innerHTML = '<img src="' + rd.result + '">';
        };
        rd.readAsDataURL(f);
    }

    function saveSponsorCfg() {
        var recipients = qsa('.sp-rcpt-cb').filter(function (x) { return x.checked; }).map(function (x) { return parseInt(x.value, 10); });
        var min = parseFloat($('sp-min').value);
        if (!(min > 0)) min = 1;
        if (min > 100000) min = 100000;
        api('admin_sponsor_save', {
            method: 'POST',
            body: {
                open: $('sp-open').checked,
                wallOpen: $('sp-wallOpen').checked,
                showNote: $('sp-showNote').checked,
                min: min,
                notice: $('sp-notice').value.trim(),
                recipients: recipients
            }
        }).then(function (j) {
            toast(j.message);
            return loadAdmin();
        }).catch(function (e) { toast(e.message, true); });
    }

    /* ---------- 抽奖 ----------
       支持多轮抽奖（预热抽奖 / 比赛期间抽奖 / 赛后抽奖…）：每一轮独立拥有奖项、开奖时间
       和自己的一套抽签号，新一轮从零开始，选手可重新领号。选手端只展示「当前轮次」。
       每位已确认参赛选手有基础抽签号（人人有机会），走得更远的按战绩排行额外加号，
       单人不超过上限；主办方可对个别选手手动改号。开奖用随机数生成并把随机种子一并公示，
       拿同一种子即可复算出同一份中奖名单。 */
    var ltState = null;

    /** "2026-09-25 21:00" → datetime-local 需要的 "2026-09-25T21:00" */
    function ltToLocalInput(s) {
        var m = String(s || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
        return m ? (m[1] + '-' + m[2] + '-' + m[3] + 'T' + m[4] + ':' + m[5]) : '';
    }
    /** datetime-local 的 "2026-09-25T21:00" → "2026-09-25 21:00" */
    function ltFromLocalInput(v) {
        var m = String(v || '').trim().match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/);
        return m ? (m[1] + ' ' + m[2]) : '';
    }

    /* ---------- 冠军竞猜（后台） ---------- */
    var gsState = null;

    /** datetime-local 值（2026-09-29T19:00）→ 后端格式（2026-09-29 19:00:00） */
    function gsFromLocal(v) {
        var m = String(v || '').trim().match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/);
        return m ? (m[1] + ' ' + m[2] + ':00') : '';
    }
    /** 后端格式 → datetime-local 值 */
    function gsToLocal(v) {
        var m = String(v || '').trim().match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/);
        return m ? (m[1] + 'T' + m[2]) : '';
    }

    function loadGuess() {
        return api('guess_admin_state').then(function (j) {
            gsState = j.guess || null;
            renderGuessAdmin();
        }).catch(function (e) { toast(e.message, true); });
    }

    function gsNames(list) {
        return (list || []).map(function (c) {
            var n = c.nick || ('选手#' + c.uid);
            return esc(n) + (c.battletag && c.battletag !== n ? '（' + esc(c.battletag) + '）' : '');
        }).join('、');
    }

    function renderGuessAdmin() {
        var g = gsState;
        if (!g) return;
        $('gs-open').checked    = !!g.enabled;
        $('gs-reveal').checked  = !!g.reveal;
        $('gs-lock').checked    = !!(g.contenders && g.contenders.length);
        $('gs-title').value     = g.title || '';
        $('gs-note').value      = g.note || '';
        $('gs-prize').value     = g.prize || '';
        $('gs-deadline').value  = gsToLocal(g.deadline);
        $('gs-rule').value      = (g.rule === 'split') ? 'split' : 'draw';
        $('gs-voters').value    = (g.voters === 'all') ? 'all' : 'players';

        var cs = g.contenders || [];
        var auto = g.autoContenders || [];
        var h = '<p class="tg-hint">当前候选（' + cs.length + ' 人）：' +
            (cs.length ? gsNames(cs) : '（还没取到，八强对阵生成后会自动出现）') + '</p>';
        if (auto.length) {
            h += '<p class="tg-hint">自动识别的八强（' + auto.length + ' 人）：' + gsNames(auto) + '</p>';
        }
        $('gs-contenders').innerHTML = h;

        var sel = $('gs-champion');
        sel.innerHTML = '<option value="0">选择冠军选手…</option>' + cs.map(function (c) {
            return '<option value="' + c.uid + '">' + esc(c.nick || ('选手#' + c.uid)) + '</option>';
        }).join('');

        var r = g.result;
        $('gs-result').innerHTML = r
            ? '<p class="tg-hint">已结算：冠军 <b>' + esc(r.championName || '') + '</b>，猜中 <b>' +
              ((r.hits || []).length) + '</b> 人' +
              (r.draw ? '；抽中 <b>' + esc(r.draw.nick) + '</b>（随机种子 ' + r.draw.seed + '，可复核）' : '') +
              '</p>'
            : '<p class="tg-hint">尚未结算：冠军产生后，选择冠军并点「结算」，系统会自动算出猜中的人。</p>';

        var rows = g.rows || [];
        var e = '<p class="tg-hint">共 <b>' + rows.length + '</b> 票' + (g.closed ? '（已截止）' : '') + '</p>';
        if (rows.length) {
            e += '<table style="width:100%;border-collapse:collapse;font-size:13px;margin-top:6px">' +
                '<thead><tr>' +
                '<th style="text-align:left;padding:6px 4px">选手</th>' +
                '<th style="text-align:left;padding:6px 4px">战网ID</th>' +
                '<th style="text-align:left;padding:6px 4px">猜的冠军</th>' +
                '<th style="text-align:left;padding:6px 4px">提交时间</th>' +
                '<th style="text-align:left;padding:6px 4px">改票</th>' +
                '<th></th></tr></thead><tbody>';
            rows.forEach(function (x) {
                e += '<tr' + (x.hit ? ' style="background:rgba(90,200,120,.12)"' : '') + '>' +
                    '<td style="padding:6px 4px">' + esc(x.nick || '') + '</td>' +
                    '<td style="padding:6px 4px">' + esc(x.bt || '') + '</td>' +
                    '<td style="padding:6px 4px">' + esc(x.pickName || '') + (x.hit ? ' ✅' : '') + '</td>' +
                    '<td style="padding:6px 4px">' + esc(x.at || '') + '</td>' +
                    '<td style="padding:6px 4px">' + (x.upd || 0) + '</td>' +
                    '<td style="padding:6px 4px;text-align:right">' +
                    '<button type="button" class="admin-btn ghost" data-gs-del="' + x.uid + '">删除</button></td></tr>';
            });
            e += '</tbody></table>';
        }
        $('gs-entries').innerHTML = e;

        qsa('[data-gs-del]').forEach(function (b) {
            b.addEventListener('click', function () {
                var uid = parseInt(b.getAttribute('data-gs-del'), 10) || 0;
                if (!uid || !confirm('删除该选手的竞猜记录？（用于处理误投 / 刷票）')) return;
                api('guess_del_entry', { method: 'POST', body: { uid: uid } }).then(function (j) {
                    gsState = j.guess || gsState;
                    renderGuessAdmin();
                    toast(j.message);
                }).catch(function (e2) { toast(e2.message, true); });
            });
        });
    }

    function collectGuessCfg() {
        var body = {
            enabled:  $('gs-open').checked,
            reveal:   $('gs-reveal').checked,
            title:    $('gs-title').value.trim(),
            note:     $('gs-note').value.trim(),
            prize:    $('gs-prize').value.trim(),
            deadline: gsFromLocal($('gs-deadline').value),
            rule:     $('gs-rule').value,
            voters:   $('gs-voters').value,
        };
        if ($('gs-lock').checked) {
            var ids = [];
            ((gsState && gsState.contenders) || []).forEach(function (c) { if (c.uid > 0) ids.push(c.uid); });
            body.contenders = ids;         // 锁定：把当前八强名单写死
        } else {
            body.contenders = [];          // 解除锁定：继续自动跟随八强
        }
        return body;
    }

    function saveGuessCfg(silent) {
        return api('guess_save', { method: 'POST', body: collectGuessCfg() }).then(function (j) {
            gsState = j.guess || null;
            renderGuessAdmin();
            if (!silent) toast(j.message || '已保存');
            return j;
        });
    }

    function loadLottery(roundId) {
        var opts = (roundId > 0) ? { query: 'round_id=' + encodeURIComponent(roundId) } : {};
        return api('lottery_state', opts).then(function (j) {
            ltState = j.lottery || null;
            renderLottery();
        }).catch(function (e) { toast(e.message, true); });
    }

    /** 轮次切换栏：点卡片切到该轮编辑，「设为当前」决定选手端展示哪一轮 */
    function renderLotteryRounds() {
        var box = $('lt-rounds');
        if (!box || !ltState) return;
        var rounds = ltState.rounds || [];
        if (!rounds.length) { box.innerHTML = '<p class="tg-hint">还没有轮次</p>'; return; }
        box.innerHTML = rounds.map(function (r) {
            var on   = (r.id === ltState.id);
            var stat = r.prizes ? (r.drawn + '/' + r.prizes + ' 个奖项已开奖') : '未设置奖项';
            return '<div class="lt-round-card' + (on ? ' on' : '') + '" data-rid="' + r.id + '"' +
                ' style="border:1px solid ' + (on ? 'var(--gold)' : 'var(--border)') + ';border-radius:12px;' +
                'padding:10px 12px;margin:0 10px 10px 0;min-width:210px;cursor:pointer;display:inline-block;vertical-align:top' + '">' +
                '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">' +
                '<b>第 ' + r.id + ' 轮 · ' + esc(r.title || '抽奖') + '</b>' +
                (r.active ? '<span class="pill ok">当前轮</span>' : '') +
                (!r.enabled ? '<span class="pill">未开启</span>' : '') +
                '</div>' +
                '<small style="color:var(--text-muted);display:block;margin-top:4px">' + esc(stat) +
                (r.drawAt ? ' · 开奖 ' + esc(r.drawAt) : '') +
                (r.claims ? ' · 已领号 ' + r.claims + ' 人' : '') + '</small>' +
                (r.active ? '' : '<button type="button" class="admin-btn lt-round-set" data-rid="' + r.id +
                    '" style="margin-top:6px">设为当前轮</button>') +
                '</div>';
        }).join('');
    }

    function addLotteryRound() {
        var n = (ltState && ltState.rounds ? ltState.rounds.length : 0);
        var def = (n === 1) ? '比赛期间抽奖' : ('第 ' + (n + 1) + ' 轮抽奖');
        var title = window.prompt('新轮次的名称（例：预热抽奖 / 比赛期间抽奖 / 赛后抽奖）', def);
        if (title === null) return;
        api('lottery_round_add', { method: 'POST', body: { title: title.trim() } }).then(function (j) {
            ltState = j.lottery || ltState;
            renderLottery();
            toast(j.message);
        }).catch(function (e) { toast(e.message, true); });
    }

    function delLotteryRound() {
        if (!ltState) return;
        var cur = null;
        (ltState.rounds || []).forEach(function (r) { if (r.id === ltState.id) cur = r; });
        if (!cur) return;
        if ((ltState.rounds || []).length <= 1) { toast('至少要保留一个轮次', true); return; }
        if (!window.confirm('删除轮次「' + cur.title + '」？该轮的奖项、抽签号与开奖记录都会一并删除。')) return;
        api('lottery_round_del', { method: 'POST', body: { round_id: cur.id } }).then(function (j) {
            ltState = j.lottery || ltState;
            renderLottery();
            toast(j.message);
        }).catch(function (e) { toast(e.message, true); });
    }

    function activateLotteryRound(rid) {
        api('lottery_round_activate', { method: 'POST', body: { round_id: rid } }).then(function (j) {
            ltState = j.lottery || ltState;
            renderLottery();
            toast(j.message);
        }).catch(function (e) { toast(e.message, true); });
    }

    function renderLottery() {
        if (!ltState) return;
        renderLotteryRounds();
        var lbl = $('lt-round-label');
        if (lbl) {
            var cur = null;
            (ltState.rounds || []).forEach(function (r) { if (r.id === ltState.id) cur = r; });
            lbl.textContent = '（第 ' + (ltState.id || 1) + ' 轮' +
                (cur && cur.active ? ' · 选手端展示中' : '') + '）';
        }
        $('lt-open').checked = !!ltState.enabled;
        $('lt-noRepeat').checked = !!ltState.noRepeat;
        $('lt-showTickets').checked = !!ltState.showTickets;
        $('lt-title').value = ltState.title || '';
        $('lt-note').value = ltState.note || '';
        $('lt-base').value = ltState.baseTickets;
        $('lt-cap').value = ltState.maxTickets;
        /* 额外加号（名单 / 皇冠 / 直播桌） */
        if ($('lt-crownbonus')) $('lt-crownbonus').value = (ltState.crownBonus == null ? 0 : ltState.crownBonus);
        if ($('lt-streambonus')) $('lt-streambonus').value = (ltState.streamTableBonus == null ? 0 : ltState.streamTableBonus);
        if ($('lt-streamside')) $('lt-streamside').value = (ltState.streamTableSide === 'host') ? 'host' : 'both';
        $('lt-drawAt').value = ltToLocalInput(ltState.drawAt);
        $('lt-claimMode').value = (ltState.claimMode === 'claim') ? 'claim' : 'auto';
        $('lt-claimPick').value = ltState.claimPick || 'both';
        $('lt-numberMax').value = ltState.numberMax || 9999;
        $('lt-autoFill').checked = !!ltState.autoFill;
        renderLotteryBonus();
        renderLotteryPrizes();
        renderLotteryTickets();
    }

    function renderLotteryBonus() {
        var box = $('lt-bonus');
        if (!box) return;
        var tiers = ltState.tiers || [];
        var bonus = ltState.bonus || {};
        box.innerHTML = tiers.map(function (t) {
            var v = (bonus[t.key] == null) ? 0 : bonus[t.key];
            return '<div class="grow"><div class="tg-field"><label>' + esc(t.label) + '（额外加号）</label>' +
                '<input type="number" class="tg-input lt-bonus-input" data-key="' + esc(t.key) +
                '" min="0" max="20" value="' + esc(v) + '"></div></div>';
        }).join('');
    }

    function renderLotteryPrizes() {
        var box = $('lt-prizes');
        if (!box) return;
        var prizes = ltState.prizes || [];
        if (!prizes.length) {
            box.innerHTML = '<p class="tg-hint">还没有奖项，点右上角「＋ 添加奖项」开始。</p>';
            return;
        }
        box.innerHTML = prizes.map(function (p) {
            var d = p.drawn;
            var isNew = p.id < 0;
            var body;
            if (d) {
                var names = (d.winners || []).map(function (w) {
                    return '<span class="pill ok" style="margin:2px 6px 0 0">' + esc(w.nick) +
                        (w.tickets ? '（' + w.tickets + ' 号）' : '') + '</span>';
                }).join('');
                body = '<div style="margin-top:8px">' + names + '</div>' +
                    '<p class="tg-hint" style="margin:6px 0 0">🎲 ' + esc(d.at) + ' · 随机种子 <b>' + d.seed +
                    '</b> · 参与号数 ' + d.poolSize + ' 个 · 任何人可用同一种子复算复核</p>';
            } else {
                body = '<p class="tg-hint" style="margin:8px 0 0">尚未开奖</p>';
            }
            return '<div class="lt-prize-row" data-pid="' + p.id + '" style="border:1px solid var(--border);border-radius:12px;padding:12px 14px;margin-bottom:10px">' +
                '<div class="tg-row">' +
                '<div class="grow" style="flex:3"><div class="tg-field" style="margin:0"><label>奖项名称</label>' +
                '<input class="tg-input lt-prize-name" maxlength="60" value="' + esc(p.name) + '" placeholder="例如：一等奖 · 60 战网点"></div></div>' +
                '<div class="grow" style="flex:1"><div class="tg-field" style="margin:0"><label>名额</label>' +
                '<input type="number" class="tg-input lt-prize-count" min="1" max="200" value="' + esc(Math.max(1, p.count || 1)) + '"></div></div>' +
                '<div class="grow" style="flex:0 0 auto;display:flex;align-items:flex-end;gap:8px">' +
                (isNew
                    ? '<button type="button" class="admin-btn lt-prize-save">先保存</button>'
                    : '<button type="button" class="admin-btn primary lt-draw" data-pid="' + p.id + '">' + (d ? '🎲 重新开奖' : '🎲 开奖') + '</button>' +
                      (d ? '<button type="button" class="admin-btn lt-clr" data-pid="' + p.id + '">清除</button>' : '')) +
                '<button type="button" class="admin-btn lt-pr-del" data-pid="' + p.id + '">删除</button>' +
                '</div></div>' + body + '</div>';
        }).join('');
    }

    function renderLotteryTickets() {
        var tb = $('lt-tickets');
        if (!tb) return;
        var pool = $('lt-pool');
        if (pool) {
            var extra = '';
            if (ltState.claimMode === 'claim') {
                extra = ' · 已参与抽奖 <b>' + (ltState.claimed || 0) + '</b> / ' + (ltState.players || 0) + ' 人';
            }
            if (ltState.locked) extra += ' · <b style="color:var(--gold)">号码已锁定</b>';
            pool.innerHTML = '共 <b>' + (ltState.players || 0) + '</b> 位选手 · 号码 <b>' +
                (ltState.poolSize || 0) + '</b> 个' + extra;
        }
        var ticks = ltState.tickets || [];
        if (!ticks.length) {
            tb.innerHTML = '<tr><td colspan="10" class="tg-hint">暂无已通过报名的选手</td></tr>';
            return;
        }
        tb.innerHTML = ticks.map(function (t, i) {
            var manual = (t.manual === null || t.manual === undefined) ? '' : t.manual;
            var nums = t.numbers || [];
            return '<tr>' +
                '<td>' + (i + 1) + '</td>' +
                '<td>' + (t.crown ? '<span class="hs-crown" title="皇冠选手">👑</span>' : '') + esc(t.nick) +
                    (t.battletag ? ' <small style="color:var(--text-muted)">' + esc(t.battletag) + '</small>' : '') + '</td>' +
                '<td>' + (t.rank ? t.rank : '—') + '</td>' +
                '<td>' + esc(t.record) + '</td>' +
                '<td>' + (t.tier ? esc(t.tier) + ' +' + t.bonus : '—') + '</td>' +
                '<td><input type="number" class="tg-input lt-tk-input" style="width:70px" min="0" max="50" ' +
                    'data-uid="' + t.uid + '" value="' + esc(manual) + '" placeholder="' + t.auto + '"> ' +
                    '<b>' + t.tickets + '</b></td>' +
                '<td style="text-align:center"><input type="checkbox" class="lt-crown-input" data-uid="' + t.uid + '"' +
                    (t.crown ? ' checked' : '') + ' title="佩戴皇冠 👑"></td>' +
                '<td><input type="number" class="tg-input lt-extra-input" style="width:62px" min="0" max="50" ' +
                    'data-uid="' + t.uid + '" value="' + (t.extra ? t.extra : '') + '" placeholder="0" title="额外加号数"> ' +
                    '<input type="text" class="tg-input lt-extra-label" style="width:84px;margin-top:4px" maxlength="20" ' +
                    'data-uid="' + t.uid + '" value="' + esc(t.extraLabel || '') + '" placeholder="标签(狙击)"></td>' +
                '<td><small style="color:var(--text-muted)">' + esc(t.breakdown || '—') + '</small></td>' +
                '<td>' + (nums.length ? nums.join('、') : '<span class="tg-hint">未领号</span>') + '</td>' +
                '</tr>';
        }).join('');
    }

    function collectLotteryCfg() {
        var bonus = {};
        qsa('#lt-bonus .lt-bonus-input').forEach(function (inp) {
            bonus[inp.getAttribute('data-key')] = parseInt(inp.value, 10) || 0;
        });
        var prizes = [];
        qsa('#lt-prizes .lt-prize-row').forEach(function (row) {
            var name = qs('.lt-prize-name', row).value.trim();
            if (!name) return;
            prizes.push({
                id: parseInt(row.getAttribute('data-pid'), 10) || 0,
                name: name,
                count: Math.max(1, parseInt(qs('.lt-prize-count', row).value, 10) || 1)
            });
        });
        var manual = {};
        qsa('#lt-tickets .lt-tk-input').forEach(function (inp) {
            var v = inp.value.trim();
            if (v === '') return;
            manual[inp.getAttribute('data-uid')] = parseInt(v, 10) || 0;
        });
        /* 皇冠名单（本场赛事）+ 名单型额外号 {uid: {n, label}} */
        var crowns = [];
        qsa('#lt-tickets .lt-crown-input').forEach(function (inp) {
            if (!inp.checked) return;
            var uid = parseInt(inp.getAttribute('data-uid'), 10);
            if (uid > 0) crowns.push(uid);
        });
        var extra = {};
        qsa('#lt-tickets .lt-extra-input').forEach(function (inp) {
            var uid = parseInt(inp.getAttribute('data-uid'), 10);
            var n = Math.max(0, parseInt(inp.value, 10) || 0);
            if (uid <= 0) return;
            var lab = qs('.lt-extra-label[data-uid="' + uid + '"]', $('lt-tickets'));
            var label = lab ? lab.value.trim() : '';
            if (n <= 0 && label === '') return;
            extra[uid] = { n: n, label: label };
        });
        return {
            round_id: (ltState && ltState.id) || 0,   // 保存到当前编辑的轮次
            enabled: $('lt-open').checked,
            noRepeat: $('lt-noRepeat').checked,
            showTickets: $('lt-showTickets').checked,
            title: $('lt-title').value.trim(),
            note: $('lt-note').value.trim(),
            baseTickets: Math.max(0, parseInt($('lt-base').value, 10) || 0),
            /* 0 = 不限制（额外号不受上限约束） */
            maxTickets: Math.max(0, parseInt($('lt-cap').value, 10) || 0),
            crownBonus: $('lt-crownbonus') ? Math.max(0, parseInt($('lt-crownbonus').value, 10) || 0) : 0,
            streamTableBonus: $('lt-streambonus') ? Math.max(0, parseInt($('lt-streambonus').value, 10) || 0) : 0,
            streamTableSide: $('lt-streamside') ? ($('lt-streamside').value === 'host' ? 'host' : 'both') : 'both',
            drawAt: ltFromLocalInput($('lt-drawAt').value),
            claimMode: $('lt-claimMode').value === 'claim' ? 'claim' : 'auto',
            claimPick: $('lt-claimPick').value || 'both',
            numberMax: Math.max(10, parseInt($('lt-numberMax').value, 10) || 9999),
            autoFill: $('lt-autoFill').checked,
            bonus: bonus,
            prizes: prizes,
            manual: manual,
            crowns: crowns,
            extra: extra
        };
    }

    function saveLotteryCfg(silent) {
        return api('lottery_save', { method: 'POST', body: collectLotteryCfg() }).then(function (j) {
            ltState = j.lottery || null;
            renderLottery();
            if (!silent) toast(j.message);
            return j;
        });
    }

    function addLotteryPrize() {
        if (!ltState) { toast('抽奖数据尚未加载完成，请先点「刷新」再试', true); return; }
        if (!ltState.prizes) ltState.prizes = [];
        ltState.prizes.push({ id: -Date.now(), name: '', count: 1, drawn: null });
        renderLotteryPrizes();
        var rows = qsa('#lt-prizes .lt-prize-row');
        var last = rows[rows.length - 1];
        if (last) qs('.lt-prize-name', last).focus();
    }

    function delLotteryPrize(pid) {
        if (!ltState || !ltState.prizes) return;
        var saved = pid > 0;
        if (saved && !confirm('删除该奖项？其开奖记录也会一并删除。')) return;
        ltState.prizes = ltState.prizes.filter(function (p) { return p.id !== pid; });
        renderLotteryPrizes();
        if (saved) {
            saveLotteryCfg(true).then(function () { toast('奖项已删除'); })
                .catch(function (e) { toast(e.message, true); });
        }
    }

    function drawLotteryPrize(pid) {
        var list = ltState.prizes || [];
        var target = null;
        for (var i = 0; i < list.length; i++) { if (list[i].id === pid) { target = list[i]; break; } }
        if (!target) return;
        var wantName = target.name;
        /* 开奖前先落盘当前设置，避免「改了没保存」导致结果与界面不一致 */
        return saveLotteryCfg(true).then(function () {
            var cur = (ltState && ltState.prizes) || [];
            var real = null;
            for (var j = 0; j < cur.length; j++) { if (cur[j].id === pid) { real = cur[j]; break; } }
            if (!real) {   // 极端情况：奖项被重排，按名称回找
                for (var k = 0; k < cur.length; k++) { if (cur[k].name === wantName) { real = cur[k]; break; } }
            }
            if (!real || !(real.id > 0)) throw new Error('请先补全奖项名称并保存');
            return api('lottery_draw', { method: 'POST', body: { prize_id: real.id, round_id: (ltState && ltState.id) || 0 } });
        }).then(function (j) {
            ltState = j.lottery || ltState;
            renderLottery();
            toast(j.message);
        }).catch(function (e) { toast(e.message, true); });
    }

    function drawLotteryAll() {
        saveLotteryCfg(true).then(function () {
            var prizes = (ltState && ltState.prizes) || [];
            if (!prizes.length) { toast('请先添加奖项', true); return; }
            var chain = Promise.resolve();
            prizes.forEach(function (p) {
                chain = chain.then(function () {
                    return api('lottery_draw', { method: 'POST', body: { prize_id: p.id, round_id: (ltState && ltState.id) || 0 } });
                }).then(function (j) { ltState = j.lottery || ltState; renderLottery(); });
            });
            return chain.then(function () { toast('全部奖项已开奖'); });
        }).catch(function (e) { toast(e.message, true); });
    }

    function resetLottery(pid) {
        if (!confirm(pid ? '清空该奖项的开奖记录？' : '清空本轮全部开奖记录？')) return;
        var body = { round_id: (ltState && ltState.id) || 0 };
        if (pid) body.prize_id = pid;
        api('lottery_reset', { method: 'POST', body: body }).then(function (j) {
            ltState = j.lottery || ltState;
            renderLottery();
            toast(j.message);
        }).catch(function (e) { toast(e.message, true); });
    }

    function copyLotteryWinners() {
        var prizes = (ltState && ltState.prizes) || [];
        var evName = (state && state.event && state.event.name) || '赛事';
        var lines = ['🎉 ' + evName + ' · ' + ((ltState.title) || '抽奖') + ' 中奖名单'];
        var any = false;
        prizes.forEach(function (p) {
            if (!p.drawn) return;
            any = true;
            lines.push('');
            lines.push('【' + p.name + '】共 ' + p.count + ' 名');
            (p.drawn.winners || []).forEach(function (w, i) {
                lines.push('  ' + (i + 1) + '. ' + w.nick + (w.battletag ? '（' + w.battletag + '）' : '') +
                    (w.tickets ? ' — ' + w.tickets + ' 号' : ''));
            });
            lines.push('  随机种子：' + p.drawn.seed + '（可用同一种子复算复核）');
        });
        if (!any) { toast('还没有开奖记录', true); return; }
        copyText(lines.join('\n'));
        toast('中奖名单已复制');
    }

    /* ---------- 对阵与战绩 ---------- */
    /* 圆桌赛「分桌排阵」草稿：预览 → 点两名选手交换所在桌 → 发布。
       草稿（state.rtDraft）仅在后台可见，发布前选手端看不到分桌。 */
    var rtSel = null;   // 当前选中的选手 {uid, sec, nick}

    function renderRtDraftBox(box, d) {
        var tables = d.tables || [];
        var total = 0;
        tables.forEach(function (t) { total += (t.players || []).length; });
        var h = '<div class="rt-draft">' +
            '<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">' +
            '<b>🎲 排阵预览（未发布）</b>' +
            '<span class="pill wait">' + tables.length + ' 桌 · ' + total + ' 人</span>' +
            '<span class="tg-hint" style="margin:0">草稿仅你可见；<b>点两名选手可交换所在桌</b>（每桌人数不变）。确认无误后再「确认发布」。</span>' +
            '</div>' +
            '<div class="rt-draft-tables">';
        tables.forEach(function (t) {
            h += '<div class="rt-draft-table"><div class="rt-draft-head">' + esc(t.name) +
                ' <span class="dim" style="font-weight:400">' + (t.players || []).length + ' 人</span></div>' +
                '<div class="rt-draft-players">';
            (t.players || []).forEach(function (p) {
                var sel = (rtSel && rtSel.uid === p.uid) ? ' rt-sel' : '';
                var clan = p.clan ? ' <span class="dim" style="font-size:11px">[' + esc(p.clan) + ']</span>' : '';
                h += '<button type="button" class="rt-chip' + sel + '" data-rt-uid="' + p.uid + '" data-rt-sec="' + esc(t.id) + '" ' +
                    'data-rt-nick="' + esc(p.nick) + '" ' +
                    'title="' + esc(p.nick + (p.battletag ? '（' + p.battletag + '）' : '')) + '">' +
                    esc(p.nick) + clan + '</button>';
            });
            h += '</div></div>';
        });
        h += '</div>' +
            '<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:10px">' +
            '<button type="button" class="admin-btn primary" data-act="rt-publish">✅ 确认发布（各桌正式开赛）</button>' +
            '<button type="button" class="admin-btn ghost" data-act="rt-shuffle">🔀 重新随机分桌</button>' +
            (rtSel ? '<button type="button" class="admin-btn ghost" data-act="rt-clear-sel">取消选中</button>' : '') +
            (rtSel ? '<span class="tg-hint" style="margin:0">已选中：<b>' + esc(rtSel.nick) + '</b>，再点另一名选手即可交换</span>'
                   : '<span class="tg-hint" style="margin:0">提示：先点一名选手选中，再点另一名即可交换两人所在桌。</span>') +
            '</div></div>';
        box.innerHTML = h;

        qsa('.rt-chip', box).forEach(function (btn) {
            btn.addEventListener('click', function () {
                var uid = parseInt(btn.getAttribute('data-rt-uid'), 10) || 0;
                var sec = btn.getAttribute('data-rt-sec') || '';
                if (!uid || !sec) return;
                if (!rtSel) { rtSel = { uid: uid, sec: sec, nick: btn.getAttribute('data-rt-nick') || ('#' + uid) }; renderRoundBar(); return; }
                if (rtSel.uid === uid) { rtSel = null; renderRoundBar(); return; }
                if (rtSel.sec === sec) { toast('两名选手在同一桌，无需交换'); return; }
                swapRtPlayers(rtSel.uid, sec, uid, rtSel.sec);
            });
        });
    }

    /* 交换两名选手所在桌，并把整份分桌结果回存为草稿（保持每桌人数不变） */
    function swapRtPlayers(uidA, secB, uidB, secA) {
        var d = state.rtDraft || {};
        var map = {};
        (d.tables || []).forEach(function (t) { map[t.id] = (t.players || []).map(function (p) { return p.uid; }); });
        var ia = (map[secA] || []).indexOf(uidA);
        var ib = (map[secB] || []).indexOf(uidB);
        if (ia < 0 || ib < 0) { rtSel = null; toast('排阵数据已变化，请刷新后重试', true); return; }
        map[secA][ia] = uidB;
        map[secB][ib] = uidA;
        rtSel = null;
        api('rt_tables_save', { method: 'POST', body: { tables: map } })
            .then(function (j) { state.rtDraft = j.rtDraft || state.rtDraft; renderRoundBar(); toast(j.message); })
            .catch(function (e) { toast(e.message, true); });
    }

    function renderRoundBar() {
        var box = $('round-bar');
        if (!box) return;
        var ev = state.event;
        var stats = state.roundStats || [];
        /* 双战队阵营战：场次与战绩都存在 team.json（本页读的是 matches.json）→ 这里永远是空的，直接给入口提示 */
        if (isTeamBattle()) {
            box.innerHTML = '<span class="tg-hint" style="margin:0">本赛事为<b>双战队阵营战</b>：全部场次、比分审批与改判都在'
                + '<a href="' + teamBattleUrl() + '" target="_blank">「战队对阵」页</a> —— 每场对阵卡片上可'
                + '「判 X 胜 / 改判 / 撤销成绩」，选手自行上报比分也在那一页。'
                + '本页的「对阵与战绩审批」只对普通签表赛事生效。</span>';
            return;
        }
        /* 圆桌赛分桌排阵草稿：优先展示「预览 → 手调 → 发布」面板（此时可能还没有任何对阵行） */
        if (state.rtDraft) { renderRtDraftBox(box, state.rtDraft); return; }
        if (!ev || !stats.length) { box.innerHTML = ''; return; }
        /* 运行态赛制（meta.format）：分段赛制（mixed）的「前段」就是单败，必须保留手动
           「开启下一轮」；只有真正转入后段双败（runtime = double）后才按自动推进处理。
           此前把 mixed 一律当作自动推进，导致前段赛事看不到「开启下一轮」按钮。 */
        var runFmt = (state.event && state.event.runtimeFormat) ? state.event.runtimeFormat : (ev.format || 'single');
        var isAuto = (ev.format === 'double' || ev.format === 'grouped' || ev.format === 'roundtable')
            || (ev.format === 'mixed' && runFmt !== 'single');
        var isDouble = ev.format === 'double';
        var isGrouped = ev.format === 'grouped';
        var isRt = ev.format === 'roundtable';
        var isMixed = ev.format === 'mixed';
        var autoNote = isRt
            ? '（本场为<b>圆桌赛制</b>：各桌同步打桌内双败，每桌决出 '
              + (((ev.roundtable || {}).qualify === 1) ? '1' : '2') + ' 名出线者，全部出线后进入出线赛段单败）'
            : (isGrouped
                ? '（本场为<b>分组双败</b>：按小组逐组打完小组赛——胜者组BO3 / 败者组BO1 / 小组决赛BO5，各组出线后进入决赛日）'
                : (isMixed
                    ? '（本场为<b>分段赛制</b>：前段单败打到只剩 ' + (((ev.staged || {}).size) || 8) + ' 人后，自动在本赛事内转入双败）'
                    : '（本场为<b>双败淘汰</b>：生成后从胜者组第 1 轮开打，自动按胜者组 / 败者组交替推进）'));
        var autoNote2 = isRt
            ? '圆桌赛自动推进：本阶段全部出结果后自动进入下一阶段 / 出线赛段，无需手动操作'
            : (isGrouped
                ? '分组赛自动推进：本阶段全部出结果后自动进入下一阶段 / 下一组 / 决赛日，无需手动操作'
                : (isMixed
                    ? '分段赛制（已转入<b>后段双败</b>）：本阶段全部出结果后系统自动开启下一阶段，无需手动操作'
                    : '双败赛制自动推进：本阶段全部出结果后即自动进入下一阶段（胜者组 / 败者组交替），无需手动操作'));
        var cur = (ev.round || 1);
        var curStat = null;
        for (var i = 0; i < stats.length; i++) {
            if (stats[i].round === cur) { curStat = stats[i]; break; }
        }
        if (ev.stage === 'signup') {
            box.innerHTML = isTeamBattle()
                ? '<span class="tg-hint" style="margin:0">本赛事为<b>双战队阵营战</b>，对阵不在后台生成 —— 请到'
                  + '<a href="' + teamBattleUrl() + '" target="_blank">「战队对阵」页</a>的「主办方操作台」点击'
                  + '「建队并生成首轮阵营战」开赛。</span>'
                : '<span class="tg-hint" style="margin:0">尚未生成对阵 —— 请在「赛事设置」点击「生成 / 重抽第 1 轮对阵」开始比赛。' +
                  (isAuto ? autoNote : '') + '</span>';
            return;
        }
        if (ev.stage === 'finished') {
            box.innerHTML = '<span style="margin:0;color:var(--green)">🏆 赛事已结束，冠军已产生。</span>';
            return;
        }
        if (!curStat) { box.innerHTML = ''; return; }
        // 双败 / 分组赛：无需手动开启下一轮，全部出结果后系统自动创建下一阶段
        if (isAuto) {
            var dDone = curStat.total > 0 && curStat.done === curStat.total;
            box.innerHTML =
                '<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">' +
                '<b>' + esc(curStat.label || ('第 ' + cur + ' 阶段')) + '</b>' +
                '<span class="' + (dDone ? 'pill ok' : 'pill wait') + '">' + curStat.done + ' / ' + curStat.total + ' 场已出结果</span>' +
                (dDone
                    ? '<span class="tg-hint" style="margin:0">本阶段全部锁定，系统已自动创建下一阶段 / 判定最终冠军</span>'
                    : '<span class="tg-hint" style="margin:0">' + autoNote2 + '</span>') +
                '</div>';
            return;
        }
        var doneAll = curStat.total > 0 && curStat.done === curStat.total;
        // 以抽签时确定的计划总轮数判断是否决赛轮（避免每轮只动态生成当前轮对局时误判）
        // 兼容旧数据：后端未下发 roundsTotal 时退化为按已生成的最大轮次判断
        var totalRounds = (state.roundsTotal > 0) ? state.roundsTotal : 0;
        var maxSeen = 0;
        for (var i = 0; i < stats.length; i++) { if (stats[i].round > maxSeen) maxSeen = stats[i].round; }
        var isLast = totalRounds > 0 ? cur >= totalRounds : cur >= maxSeen;
        var btnTxt = doneAll
            ? (isLast ? '🏆 锁定决赛成绩，产生冠军' : '▶ 开启下一轮')
            : '▶ 开启下一轮（剩 ' + (curStat.total - curStat.done) + ' 场未出结果）';
        box.innerHTML =
            '<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">' +
            '<b>' + esc(curStat.label || ('第 ' + cur + ' 轮')) + '</b>' +
            '<span class="' + (doneAll ? 'pill ok' : 'pill wait') + '">' + curStat.done + ' / ' + curStat.total + ' 场已出结果</span>' +
            (doneAll
                ? '<span class="tg-hint" style="margin:0">当前轮成绩已全部锁定，可以开启下一轮</span>'
                : '<span class="tg-hint" style="margin:0">仍有场次等待上报 / 争议，全部出结果后才能开启下一轮</span>') +
            '</div>' +
            '<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">' +
            '<button type="button" class="admin-btn primary" data-act="next-round">' + btnTxt + '</button>' +
            (doneAll && isLast
                ? ''
                : '<button type="button" class="admin-btn ghost" data-act="redraw-next" title="把晋级者重新随机抽签、重新配对（同战队尽量错开）；只在目标轮还没开打时可以重排">🔀 重排（重新抽签）</button>') +
            '<button type="button" class="admin-btn ghost" data-act="to-roundtable" title="把本赛事改为圆桌赛制：已打完的预选签表保留为「预选赛段」，从当前晋级人数开始随机分桌（桌内双败，每桌出线 2 人 → 八强单败）">🏁 转入圆桌赛</button>' +
            '</div>';
    }

    /* ---------- 全轮次上报进度总览：每轮一行，谁打了 / 谁没报一眼看清 ----------
       纯前端聚合 state.matches，不新增接口；点任意一轮 → 下方明细表跳到该轮。
       对所有赛制通用（单败 / 双败 / 分组 / 分段 / 圆桌…）。 */
    function renderMatchOverview() {
        var box = $('mch-overview');
        if (!box) return;
        var ms = state.matches || [];
        if (!ms.length) { box.innerHTML = ''; return; }
        var ev = state.event || {};
        var curRound = (ev.round || 0);
        /* 轮次顺序：优先按 roundStats（与轮次进度条一致），缺失的按出现顺序补在后面 */
        var order = [], seen = {};
        (state.roundStats || []).forEach(function (s) { if (!seen[s.round]) { seen[s.round] = 1; order.push(s.round); } });
        ms.forEach(function (m) { if (!seen[m.round]) { seen[m.round] = 1; order.push(m.round); } });
        var labelOf = {};
        (state.roundStats || []).forEach(function (s) { labelOf[s.round] = s.label; });
        ms.forEach(function (m) { if (!labelOf[m.round]) labelOf[m.round] = m.label; });

        var rows = order.map(function (r) {
            var rms = ms.filter(function (m) { return m.round === r; });
            var st = { total: rms.length, done: 0, bye: 0, disp: 0, one: 0, none: 0, both: 0, tbd: 0 };
            var un = [];
            rms.forEach(function (m) {
                if (m.status === 'bye') { st.bye++; st.done++; return; }
                if (m.status === 'confirmed') { st.done++; return; }
                if (m.status === 'disputed') { st.disp++; }
                var a = m.reports && m.reports.A, b = m.reports && m.reports.B;
                /* 对手还没确定的占位场次（预生成签表里双方都未知）：不算未上报 */
                if (!m.playerA && !m.playerB) { st.tbd++; return; }
                if (a && b) st.both++;
                else if (a || b) st.one++;
                else st.none++;
                /* 未上报 = 还没打 / 还没填战绩的一方（争议场双方都已报，不计入） */
                if (m.status !== 'disputed') {
                    if (!a && m.playerA) un.push(m.playerA.nick || ('选手#' + m.playerA.uid));
                    if (!b && m.playerB) un.push(m.playerB.nick || ('选手#' + m.playerB.uid));
                }
            });
            return { r: r, label: labelOf[r] || ('第 ' + r + ' 轮'), st: st, un: un };
        }).filter(function (x) { return x.st.total > 0; });

        box.innerHTML =
            '<div class="tg-admin-top" style="margin:0 0 6px">' +
            '<h3 style="margin:0;font-size:1rem">📋 全轮次上报进度总览</h3>' +
            '<span class="tg-hint" style="margin:0">点任意一轮 → 下方明细表跳到该轮；「未上报」= 还没打 / 还没填战绩的选手</span>' +
            '</div>' +
            '<div class="tbl-wrap" style="max-height:280px;overflow:auto"><table class="data-table" style="font-size:12px"><thead><tr>' +
            '<th>轮次</th><th>场次</th><th>✅ 已出结果</th><th>⏳ 一方已报</th><th>💤 双方未报</th><th>⚠️ 待办（双方已报 / 争议）</th><th>对手待定</th><th style="min-width:220px">未上报选手</th>' +
            '</tr></thead><tbody>' +
            rows.map(function (x) {
                var isCur = x.r === curRound;
                var unTxt = x.un.length
                    ? esc(x.un.slice(0, 6).join('、')) + (x.un.length > 6 ? ' <span class="dim">…等 ' + x.un.length + ' 人</span>' : '')
                    : '<span class="dim">—</span>';
                return '<tr data-mv-round="' + x.r + '" style="cursor:pointer;' + (isCur ? 'background:rgba(255,255,255,.06)' : '') + '">' +
                    '<td style="white-space:nowrap"><b>' + esc(x.label) + '</b>' +
                    (isCur ? ' <span class="pill info" style="font-size:11px">当前</span>' : '') + '</td>' +
                    '<td>' + x.st.total + '</td>' +
                    '<td>' + (x.st.done ? '<b style="color:var(--green)">' + x.st.done + '</b>' : '0') +
                        (x.st.bye ? ' <span class="dim">(含轮空' + x.st.bye + ')</span>' : '') + '</td>' +
                    '<td>' + (x.st.one || '0') + '</td>' +
                    '<td>' + (x.st.none ? '<b style="color:var(--gold)">' + x.st.none + '</b>' : '0') + '</td>' +
                    '<td>' + ((x.st.both + x.st.disp) ? '<b style="color:var(--red)">' + (x.st.both + x.st.disp) + '</b>' : '0') + '</td>' +
                    '<td>' + (x.st.tbd || '0') + '</td>' +
                    '<td>' + unTxt + '</td>' +
                    '</tr>';
            }).join('') +
            '</tbody></table></div>' +
            renderNextRoundPreview(ms, ev, curRound);

        /* 点击行 → 明细表跳到该轮（清掉状态筛选） */
        box.querySelectorAll('tr[data-mv-round]').forEach(function (tr) {
            tr.addEventListener('click', function () {
                var rs = $('flt-round');
                if (rs) rs.value = tr.getAttribute('data-mv-round');
                var fs = $('flt-status');
                if (fs) fs.value = '';
                renderMatches();
                var t = $('matches-body');
                if (t && t.scrollIntoView) t.scrollIntoView({ behavior: 'smooth', block: 'start' });
            });
        });
    }

    /* ---------- 下一轮对阵预览 ----------
       下一轮还没生成时，按签表位置提前排出「谁可能对谁」：
       后端生成规则 = 当前轮按 pos 顺序两两配对（pos1+2 → 下一轮 pos1，pos3+4 → pos2…），
       单败（try_advance）与圆桌预选段（ge_make_rows）都是这个规则 → 纯前端即可预排。
       已出结果的场次直接显示胜者（绿），未出的显示该场对阵供参考；
       双败 / 分组 / 圆桌桌内阶段推进规则不同，不做预览。 */
    function renderNextRoundPreview(ms, ev, curRound) {
        if (!curRound) return '';
        var fmt = ev.format || 'single';
        var runFmt = ev.runtimeFormat || fmt;
        var nextNote = '';

        var curRows = ms.filter(function (m) { return m.round === curRound; })
            .sort(function (a, b) { return (a.pos || 0) - (b.pos || 0); });
        if (curRows.length < 2) return '';
        var sec = curRows[0].sec || '';      // 圆桌/分组行带 sec（pre=预选段 / A..H=桌 / fin=出线段）
        var pool = curRows[0].pool || '';

        /* 该赛制/阶段是否可预览 */
        var ok = false, isPre = false;
        if (fmt === 'single' || (fmt === 'mixed' && runFmt === 'single')) {
            ok = !state.roundsTotal || curRound < state.roundsTotal;
        } else if (fmt === 'roundtable' && pool === 'W') {
            var winners = curRows.length;    // 本轮每行（含轮空）出 1 人
            if (sec === 'pre') {
                isPre = true;
                /* 预选打完的判定：出线人数已到 toSize → 下一阶段是随机分桌，无法按签表预排 */
                var toSize = ((ev.roundtable || {}).prelim || {}).toSize || 0;
                if (toSize && winners <= toSize) {
                    nextNote = '预选赛段打完后将<b>随机分桌</b>进入圆桌段：分桌草稿生成后会在上方出现「分桌排阵」面板，可预览并手调后再发布。';
                } else ok = true;
            } else if (sec === 'fin') {
                ok = winners >= 2;           // 出线赛段单败：还剩 2 人以上才有下一场
            }
            /* 桌内阶段（sec = A/B/C…）是桌内双败，推进规则不同 → 不预览 */
        }
        if (!ok) {
            return nextNote
                ? '<div class="tg-hint" style="margin-top:8px">🔮 ' + nextNote + '</div>'
                : '';
        }
        /* 下一轮已生成（存在轮次号更大的行）→ 不再重复预览 */
        for (var i = 0; i < ms.length; i++) {
            if ((ms[i].round || 0) > curRound) return '';
        }

        /* 一侧的显示：已定 → 胜者名（绿）；未定 → 该场对阵 */
        function side(row) {
            if (!row) return '<span class="dim">轮空</span>';
            if (!row.playerA && !row.playerB) return '<span class="dim">待定</span>';
            var done = (row.status === 'confirmed' || row.status === 'bye') && row.winner != null;
            if (done) {
                var wu = String(row.winner);
                var p = (row.playerA && String(row.playerA.uid) === wu) ? row.playerA
                    : (row.playerB || row.playerA);
                return '<b style="color:var(--green)">' + esc(p ? (p.nick || '选手#' + p.uid) : '?') + '</b>' +
                    ' <span class="dim" style="font-size:11px">(第 ' + row.pos + ' 场胜者)</span>';
            }
            var a = row.playerA ? (row.playerA.nick || '选手#' + row.playerA.uid) : '?';
            var b = row.playerB ? (row.playerB.nick || '选手#' + row.playerB.uid) : '?';
            return '<span class="dim">⏳ 第 ' + row.pos + ' 场胜者</span>' +
                ' <span class="dim" style="font-size:11px">（' + esc(a) + ' / ' + esc(b) + '）</span>';
        }

        var w = curRows.length;                       // 本轮每人出线 → 下一轮人数
        var nextLabel = '下一轮（' + w + ' 进 ' + Math.ceil(w / 2) + (w % 2 ? '，末位轮空' : '') + '）';
        if (isPre) nextLabel = '预选赛段 · ' + nextLabel;

        var rowsHtml = '';
        for (var j = 0; j < curRows.length; j += 2) {
            var np = j / 2 + 1;
            rowsHtml += '<tr>' +
                '<td style="white-space:nowrap">第 ' + np + ' 场</td>' +
                '<td>' + side(curRows[j]) + '</td>' +
                '<td style="text-align:center" class="dim">VS</td>' +
                '<td>' + side(curRows[j + 1]) + '</td>' +
                '</tr>';
        }

        return '<div class="tg-admin-top" style="margin:12px 0 6px">' +
            '<h3 style="margin:0;font-size:1rem">🔮 下一轮对阵预览 — ' + esc(nextLabel) + '</h3>' +
            '<span class="tg-hint" style="margin:0">按签表位置预排：第 1、2 场胜者互打，第 3、4 场胜者互打……' +
            '实际以「开启下一轮」生成结果为准（若使用重排功能会重新抽签）</span>' +
            '</div>' +
            '<div class="tbl-wrap" style="max-height:280px;overflow:auto"><table class="data-table" style="font-size:12px"><thead><tr>' +
            '<th>预排场次</th><th>上方一侧</th><th></th><th>下方一侧</th>' +
            '</tr></thead><tbody>' + rowsHtml + '</tbody></table></div>' +
            (nextNote ? '<div class="tg-hint" style="margin-top:6px">🔮 ' + nextNote + '</div>' : '');
    }

    function renderMatches() {
        renderRoundBar();
        renderMatchOverview();
        var ms = state.matches || [];
        var rounds = [];
        ms.forEach(function (m) { if (rounds.indexOf(m.round) === -1) rounds.push(m.round); });
        var rs = $('flt-round');
        var cur = rs.value;
        rs.innerHTML = '<option value="">全部轮次</option>' + rounds.map(function (r) {
            var label = (ms.filter(function (x) { return x.round === r; })[0] || {}).label || ('第 ' + r + ' 轮');
            return '<option value="' + r + '">' + esc(label) + '</option>';
        }).join('');
        rs.value = cur;

        var fStatus = $('flt-status').value;
        var fRound = rs.value;
        var list = ms.filter(function (m) {
            if (fStatus && m.status !== fStatus) return false;
            if (fRound && String(m.round) !== String(fRound)) return false;
            return true;
        });

        $('matches-body').innerHTML = list.map(function (m) { return matchRow(m); }).join('') ||
            '<tr><td colspan="6" class="dim" style="text-align:center">没有符合条件的场次</td></tr>';
    }

    function pName(p) {
        if (!p) return '—';
        return esc(p.nick) +
            (p.battletag ? ' <span class="dim" style="font-weight:400">(' + esc(p.battletag) + ')</span>' : '') +
            '<br><span class="dim" style="font-weight:400;font-size:11px">uid ' + p.uid + '</span>';
    }

    function matchRow(m) {
        var stPill = m.status === 'confirmed' ? '<span class="pill ok">' + esc(m.statusText) + '</span>'
            : m.status === 'disputed' ? '<span class="pill no">⚠ ' + esc(m.statusText) + '</span>'
            : m.status === 'bye' ? '<span class="pill info">轮空</span>'
            : '<span class="pill wait">' + esc(m.statusText) + '</span>';

        var score = m.scoreA != null ? ('<b>' + m.scoreA + ' : ' + m.scoreB + '</b>') : '—';
        if (m.decided === 'admin') score += ' <span class="dim" style="font-size:11px">(判定)</span>';
        if (m.status === 'confirmed' && m.winner != null) {
            var wu = String(m.winner);
            if (m.playerA && String(m.playerA.uid) === wu) score += '<br><span class="pill ok" style="font-size:11px">A 胜</span>';
            if (m.playerB && String(m.playerB.uid) === wu) score += '<br><span class="pill ok" style="font-size:11px">B 胜</span>';
        }

        var rep = 'A：' + (m.reports.A ? '<span class="pill ok" style="font-size:11px">' + m.reports.A.wins + ':' + m.reports.A.opp + '</span>' : '<span class="pill dim" style="font-size:11px">未上报</span>') +
            '　B：' + (m.reports.B ? '<span class="pill ok" style="font-size:11px">' + m.reports.B.wins + ':' + m.reports.B.opp + '</span>' : '<span class="pill dim" style="font-size:11px">未上报</span>');

        // 判定是最高频操作，放在首位；争议行用 data-status 标记（手机端卡片化后靠它描红边）
        var ops = '';
        if (m.status !== 'bye') {
            ops += '<button type="button" class="admin-btn" data-act="judge" data-id="' + m.id + '">判定</button>';
        }
        if (m.status !== 'confirmed') {
            ops += '<button type="button" class="admin-btn" data-act="match-player" data-id="' + m.id + '" ' +
                'title="把这个签位换成另一个账号（换人 / 把多余签位改派给别人）；该账号本轮原有的签位会自动作废、判对手轮空">🔁 换人</button>';
        }
        ops += '<button type="button" class="admin-btn" data-act="view" data-id="' + m.id + '">详情</button>';
        if (m.status === 'pending' || m.status === 'disputed') {
            ops += '<button type="button" class="admin-btn" data-act="rematch" data-id="' + m.id + '">打回重传</button>';
            ops += '<button type="button" class="admin-btn danger" data-act="match-void" data-id="' + m.id + '" ' +
                'title="作废本场（多余签位 / 弃权），判另一方轮空晋级：不写比分、不计入小局净胜与战绩">作废</button>';
        }
        if (m.status === 'confirmed') {
            ops += '<button type="button" class="admin-btn danger" data-act="reopen" data-id="' + m.id + '">标记异议</button>';
        }
        if (m.note) {
            rep += '<br><span class="dim" style="font-size:11px">' + esc(m.note) + '</span>';
        }
        /* 职业 Ban：贴在做 Ban 的那位选手下方（含「未提交」提示），一眼看清谁禁了谁 */
        var banLine = function (side) {
            var b = m.ban;
            if (!b || !b.enabled || !m.playerA || !m.playerB) return '';
            var who = (side === 'A') ? 'A' : 'B';
            var s = b[side === 'A' ? 'a' : 'b'];   // 后台视图的键是小写 a / b
            if (!s || !s.done) {
                return '<div class="mg-ban wait" title="该选手尚未提交职业 Ban">🔨 ' + who + ' 未提交 Ban</div>';
            }
            return '<div class="mg-ban" title="' + who + ' 禁用对方 1 个职业">🔨 ' + who + ' 禁：<b>' +
                esc(clsName(s.cls) || '—') + '</b>' +
                (s.t ? ' <span class="dim" style="font-size:11px">' + esc(s.t) + '</span>' : '') + '</div>';
        };
        return '<tr data-status="' + esc(m.status) + '">' +
            '<td data-label="轮次"><span class="badge info">' + esc(m.label) + '</span><br><span class="dim" style="font-size:11px">第' + m.round + '轮 #' + m.pos + (m.bestOf ? ' · BO' + m.bestOf : '') + '</span></td>' +
            '<td data-label="对阵" style="min-width:180px"><div>' + (m.playerA ? pName(m.playerA) : '—') + '</div>' + banLine('A') +
            '<div class="dim" style="font-size:11px;margin:2px 0">VS</div>' +
            '<div>' + (m.playerB ? pName(m.playerB) : '—') + '</div>' + banLine('B') + '</td>' +
            '<td data-label="比分" style="text-align:center">' + score + '</td>' +
            '<td data-label="状态">' + stPill + '</td>' +
            '<td data-label="上报情况" style="font-size:12px;min-width:120px">' + rep + '</td>' +
            '<td class="admin-actions" data-label="操作">' + ops + '</td>' +
            '</tr>';
    }

    /* ---------- 本轮对阵＋职业 Ban：生成可直接发群的文本 ----------
       范围：优先用「轮次」下拉框当前选择；选「全部轮次」时用赛事当前轮（如四强 / 决赛）。
       只有启用了职业 Ban 的轮次才会出现 Ban 行（m.ban.enabled 已按分轮配置判定）。 */
    function banAnnounceText() {
        var ms = (state && state.matches) || [];
        var ev = (state && state.event) || {};
        var fRound = $('flt-round') ? $('flt-round').value : '';
        var curRound = parseInt(ev.round, 10) || 0;
        var useRound = fRound || (curRound > 0 ? String(curRound) : '');
        var list = ms.filter(function (m) {
            if (m.status === 'bye' || !m.playerA || !m.playerB) return false;
            if (useRound && String(m.round) !== String(useRound)) return false;
            return true;
        }).sort(function (a, b) { return (a.round - b.round) || (a.pos - b.pos); });
        if (!list.length) return '';
        var nm = function (p) { return (p && (p.battletag || p.nick)) || '？'; };
        var lines = ['【' + (ev.name || '对阵') + ' · ' + (list[0].label || ('第 ' + list[0].round + ' 轮')) + '】'];
        list.forEach(function (m) {
            var head = nm(m.playerA) + ' vs ' + nm(m.playerB);
            if (m.scoreA != null) head += '（' + m.scoreA + ':' + m.scoreB + '）';
            lines.push(head);
            var b = m.ban;
            if (!b || !b.enabled) return;
            /* 双盲：双方都提交后才公开 —— 发群文本不提前泄露单方 Ban */
            if (!b.open) { lines.push('　🔨 职业 Ban：待双方提交后公开'); return; }
            lines.push('　🔨 ' + nm(m.playerA) + ' 禁《' + (clsName(b.a.cls) || '—') + '》　|　' +
                nm(m.playerB) + ' 禁《' + (clsName(b.b.cls) || '—') + '》');
        });
        return lines.join('\n');
    }

    /* ---------- 未上报名单 · 一键 @ 催报 ---------- */
    // 统计范围：默认以「轮次」下拉框当前选择为准（选「全部轮次」= 全场）；all=true 时忽略轮次筛选
    // 已出结果 / 轮空场次不计
    function collectUnreported(all) {
        var ms = (state && state.matches) || [];
        var ev = (state && state.event) || {};
        var winnerMode = ev.reportMode === 'winner';
        var fRound = (!all && $('flt-round')) ? $('flt-round').value : '';
        var map = {}, order = [], mCount = 0, skippedReported = 0;

        ms.forEach(function (m) {
            if (m.status === 'confirmed' || m.status === 'bye') return;
            if (fRound && String(m.round) !== String(fRound)) return;
            var a = m.playerA, b = m.playerB;
            if (!a && !b) return;
            var ra = (m.reports || {}).A, rb = (m.reports || {}).B;
            // 仅胜者上报：已有一方上报即应生效，未生效属于待结算 / 待仲裁，不列入催报
            if (winnerMode && (ra || rb)) { skippedReported++; return; }
            mCount++;
            [['A', a, b, ra], ['B', b, a, rb]].forEach(function (t) {
                var p = t[1], opp = t[2] || {};
                if (!p || t[3]) return;                       // 该方已上报 → 不算未上报
                var key = String(p.uid);
                if (!map[key]) {
                    map[key] = { uid: p.uid, nick: p.nick || '', battletag: p.battletag || '', items: [] };
                    order.push(key);
                }
                map[key].items.push({
                    round: m.round,
                    label: m.label || ('第 ' + m.round + ' 轮'),
                    oppName: opp.nick || '', oppTag: opp.battletag || ''
                });
            });
        });
        return { list: order.map(function (k) { return map[k]; }), mCount: mCount, skippedReported: skippedReported, winnerMode: winnerMode };
    }

    function urName(p, field) {
        if (!p) return '';
        var v = field === 'nick' ? (p.nick || '') : (p.battletag || p.nick || '');
        return v || ('选手#' + p.uid);
    }

    function urOppText(p, field) {
        var seen = {}, out = [];
        p.items.forEach(function (it) {
            var n = (field === 'nick' ? (it.oppName || it.oppTag) : (it.oppTag || it.oppName)) || '待定';
            if (!seen[n]) { seen[n] = 1; out.push(n); }
        });
        return out.join('、');
    }

    function urLabels() {
        var seen = {}, out = [];
        (urState.list || []).forEach(function (p) {
            p.items.forEach(function (it) { if (!seen[it.label]) { seen[it.label] = 1; out.push(it.label); } });
        });
        return out;
    }

    function urDefaultHead() {
        var ev = (state && state.event) || {};
        var ls = urLabels();
        var scope = ls.length === 1 ? ls[0] : (ls.length > 1 ? '未完赛场次' : '当前赛程');
        return '【' + (ev.name || '赛事') + '】' + scope + '还有 ' + urState.list.length + ' 位选手未上报比分，请尽快到赛事页提交：';
    }

    function buildUrText() {
        if (!urState) return '';
        var field = $('ur-field').value;
        var fmt = $('ur-fmt').value;
        var L = [];
        var head = $('ur-head').value.trim();
        var foot = $('ur-foot').value.trim();
        if (head) L.push(head);
        if (fmt === 'inline') {
            L.push(urState.list.map(function (p) { return '@' + urName(p, field); }).join(' '));
            L.push('');
            urState.list.forEach(function (p) {
                L.push(urName(p, field) + '（vs ' + urOppText(p, field) + '）');
            });
        } else {
            urState.list.forEach(function (p) {
                if (fmt === 'plain') L.push(urName(p, field));
                else if (fmt === 'at') L.push('@' + urName(p, field));
                else L.push('@' + urName(p, field) + '（vs ' + urOppText(p, field) + '）');
            });
        }
        if (foot) { L.push(''); L.push(foot); }
        return L.join('\n');
    }

    function csvCell(v) {
        var s = String(v == null ? '' : v);
        return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    }

    function urCsv() {
        var rows = [['昵称', '战网ID', '场次', '对手昵称', '对手战网ID']];
        (urState.list || []).forEach(function (p) {
            if (!p.items.length) { rows.push([p.nick, p.battletag, '', '', '']); return; }
            p.items.forEach(function (it) { rows.push([p.nick, p.battletag, it.label, it.oppName, it.oppTag]); });
        });
        return rows.map(function (r) { return r.map(csvCell).join(','); }).join('\r\n');
    }

    function urFileBase() {
        var ev = (state && state.event) || {};
        var ls = urLabels();
        var d = new Date();
        var p2 = function (n) { return (n < 10 ? '0' : '') + n; };
        var stamp = d.getFullYear() + p2(d.getMonth() + 1) + p2(d.getDate());
        return '未上报名单_' + (ev.name || EVENT_SLUG || '赛事') + '_' + (ls.length === 1 ? ls[0] : '多轮') + '_' + stamp;
    }

    function downloadText(filename, text, mime, bom) {
        var blob = new Blob([bom ? '\ufeff' + text : text], { type: (mime || 'text/plain') + ';charset=utf-8' });
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(function () { URL.revokeObjectURL(url); }, 3000);
    }

    function renderUr() {
        if (!urState) return;
        var d = urState;
        var scope = $('flt-round') && $('flt-round').value ? '当前筛选轮次' : '全部轮次';
        var sum = '共 <b style="color:var(--gold)">' + d.list.length + '</b> 人未上报，来自 ' + d.mCount + ' 场未出结果的比赛（统计范围：' + scope + '）。';
        if (d.winnerMode) sum += '　本赛事为「仅胜者上报」，已有一方上报但尚未生效的 ' + d.skippedReported + ' 场属待结算 / 待仲裁，未列入催报。';
        $('ur-sum').innerHTML = sum;

        $('ur-list').innerHTML = d.list.map(function (p) {
            return '<tr><td>' + esc(p.nick || '—') + '</td><td>' + esc(p.battletag || '—') + '</td>' +
                '<td>' + esc(p.items.map(function (it) { return it.label; }).join('、')) + '</td>' +
                '<td>' + esc(urOppText(p)) + '</td></tr>';
        }).join('');

        $('ur-out').value = buildUrText();
        $('ur-msg').textContent = '';
    }

    function openUnreported() {
        if (!state) return;
        var d = collectUnreported();
        if (!d.list.length) {
            toast(d.mCount
                ? '这些场次的双方都已上报（多半是争议待仲裁），没有需要催报的人'
                : '当前范围内没有未上报的选手');
            return;
        }
        urState = d;
        $('ur-head').value = urDefaultHead();
        $('ur-foot').value = '（请尽快提交，谢谢配合～）';
        if ($('ur-field')) $('ur-field').value = 'bt';
        if ($('ur-fmt')) $('ur-fmt').value = 'at_opp';
        renderUr();
        $('ur-modal').hidden = false;
    }

    function closeUnreported() { $('ur-modal').hidden = true; }

    /* ---------- 通用弹窗 ---------- */
    function openModal(title, bodyHtml, submitLabel) {
        $('am-title').textContent = title;
        $('am-body').innerHTML = bodyHtml;
        $('am-submit').textContent = submitLabel || '确认执行';
        $('am-msg').textContent = '';
        $('am-submit').disabled = false;
        $('adm-modal').hidden = false;
    }
    function closeModal() { $('adm-modal').hidden = true; amState = null; }

    /* ---------- 动作 ---------- */
    function doJudge(matchId) {
        var m = state.matches.filter(function (x) { return x.id === matchId; })[0];
        if (!m) return;
        amState = { kind: 'judge', id: matchId, match: m };
        var ft = (m && m.firstTo) || state.event.firstTo;
        var opts = '';
        for (var l = 0; l <= ft - 1; l++) {
            var tag = l === 0 ? '（完胜/弃权）' : '';
            opts += '<option value="' + ft + ':' + l + '">' + ft + ' : ' + l + tag + '</option>';
        }
        var sel = '<select class="tg-input" id="judge-score">' + opts + '</select>';
        var html = '<div class="tg-field"><label>裁定胜者</label><select class="tg-input" id="judge-winner">' +
            (m.playerA ? '<option value="' + m.playerA.uid + '">A · ' + esc(m.playerA.nick) + '（' + esc(m.playerA.battletag) + '）</option>' : '') +
            (m.playerB ? '<option value="' + m.playerB.uid + '">B · ' + esc(m.playerB.nick) + '（' + esc(m.playerB.battletag) + '）</option>' : '') +
            '</select></div>' +
            '<div class="tg-field"><label>比分（胜方 : 败方，默认完胜）</label>' + sel + '</div>' +
            '<div class="tg-field"><label>判定说明（选填，用于存档）</label><textarea class="tg-input" id="judge-reason" rows="3" placeholder="选填。例如：依据双方上报与备注，判定 A 方 2:1 胜出"></textarea></div>' +
            '<div class="tg-hint">适用：数据争议仲裁、一方未按时开赛判负（弃权）、双方无法统一时由主办方裁定。裁定后胜者晋级。</div>';
        openModal('⚖ 人工判定 #' + matchId, html, '提交判定');
    }

    function doRematch(matchId) {
        amState = { kind: 'rematch', id: matchId };
        openModal('↺ 打回重传 #' + matchId,
            '<div class="tg-field"><label>打回原因（选手可见）</label><textarea class="tg-input" id="rematch-reason" rows="3" placeholder="例如：双方上报不一致，请核对后重新上报"></textarea></div>' +
            '<div class="tg-hint">打回后双方上报将被清空，需重新填写。仅限“待开赛 / 争议”场次。</div>',
            '打回重传');
    }

    function doReopen(matchId) {
        var m = state.matches.filter(function (x) { return x.id === matchId; })[0];
        amState = { kind: 'reopen', id: matchId, match: m };
        openModal('⚑ 标记异议 #' + matchId,
            '<div class="tg-field"><label>异议说明</label><textarea class="tg-input" id="reopen-reason" rows="3" placeholder="例如：该场成绩存疑，需复核"></textarea></div>' +
            '<div class="tg-hint">撤销该场已通过的成绩并标记争议。若胜者已进行下一轮且产生数据，将无法直接撤销，需在下一轮人工判定纠正。</div>',
            '标记异议');
    }

    function doRejectPlayer(uid) {
        var p = state.players.filter(function (x) { return String(x.uid) === String(uid); })[0];
        if (!p) return;
        amState = { kind: 'reject', uid: uid };
        openModal('驳回报名 · ' + p.nick,
            '<div class="tg-field"><label>驳回原因（选手可见）</label><textarea class="tg-input" id="reject-reason" rows="3" placeholder="例如：战网 ID 格式不正确 / 不符合参赛资格"></textarea></div>',
            '确认驳回');
    }

    /* ---------- 可搜索的选手选择器（替代「挨着下拉找」） ----------
       输入昵称 / 战网 ID / uid 即时过滤，点行或回车选中；
       真正提交用的仍是隐藏 input（id = hiddenId），原提交流程无需改动。 */
    function bindPlayerPicker(hiddenId, cands, opts) {
        opts = opts || {};
        var hidden = qs('#' + hiddenId);
        var search = qs('#' + hiddenId + '-search');
        var list = qs('#' + hiddenId + '-list');
        var sel = qs('#' + hiddenId + '-sel');
        if (!hidden || !search || !list) return;
        if (opts.presetUid) hidden.value = opts.presetUid;
        function hits() {
            var q = (search.value || '').trim().toLowerCase();
            return cands.filter(function (p) {
                if (!q) return true;
                return String(p.nick || '').toLowerCase().indexOf(q) >= 0
                    || String(p.battletag || '').toLowerCase().indexOf(q) >= 0
                    || String(p.name || '').toLowerCase().indexOf(q) >= 0
                    || String(p.uid) === q;
            });
        }
        function render() {
            var hs = hits();
            var used = opts.usedMap || {};
            list.innerHTML = hs.length
                ? hs.slice(0, 60).map(function (p) {
                    var badge = used[p.uid]
                        ? '<span class="pp-badge warn">本轮 M' + used[p.uid] + ' 已有签位</span>' : '';
                    return '<button type="button" class="pp-row' + (String(hidden.value) === String(p.uid) ? ' on' : '')
                        + '" data-uid="' + p.uid + '"><b>' + esc(p.nick) + '</b><span class="pp-sub">'
                        + esc(p.battletag || p.name || '未填战网 ID') + ' · uid ' + p.uid + '</span>' + badge + '</button>';
                }).join('')
                : '<p class="pp-empty">没有匹配的选手（可搜昵称 / 战网 ID / uid）</p>';
        }
        function markSel() {
            var uid = hidden.value;
            qsa('.pp-row', list).forEach(function (b) {
                b.classList.toggle('on', String(b.getAttribute('data-uid')) === String(uid));
            });
            if (!sel) return;
            var p = cands.filter(function (x) { return String(x.uid) === String(uid); })[0];
            if (p) {
                sel.textContent = '已选：' + p.nick + '（' + (p.battletag || p.name || '') + ' · uid ' + p.uid + '）';
                sel.classList.add('show');
            } else {
                sel.textContent = '';
                sel.classList.remove('show');
            }
        }
        list.addEventListener('click', function (e) {
            var b = e.target;
            while (b && b !== list && !(b.classList && b.classList.contains('pp-row'))) b = b.parentNode;
            if (!b || b === list) return;
            hidden.value = b.getAttribute('data-uid');
            markSel();
            if (opts.onPick) opts.onPick(hidden.value);
        });
        search.addEventListener('input', render);
        search.addEventListener('keydown', function (e) {
            if (e.key !== 'Enter') return;
            e.preventDefault();
            var hs = hits();
            if (hs.length) { hidden.value = hs[0].uid; markSel(); if (opts.onPick) opts.onPick(hidden.value); }
        });
        render(); markSel();
        if (opts.autoFocus !== false) search.focus();
    }

    /* 替补顶替正选：选一位正选，由该替补顶上（对阵已生成时同步换人）。
       正选名单支持搜索（昵称 / 战网 ID / uid），不再挨个下拉找。 */
    function doSubPromote(uid) {
        var sub = (state.players || []).filter(function (x) { return String(x.uid) === String(uid); })[0];
        if (!sub) return;
        var mains = (state.players || []).filter(function (p) {
            return p.slot !== 'sub' && p.slot !== 'out' && p.status !== 'rejected';
        });
        if (!mains.length) { toast('当前没有可被顶替的正选选手', true); return; }
        amState = { kind: 'sub-promote', uid: parseInt(uid, 10) };
        openModal('↧ 用替补顶替正选 · ' + sub.nick,
            '<p class="tg-hint" style="line-height:1.8">替补 <b>' + esc(sub.nick) + '</b>（' + esc(sub.battletag) +
            '）将顶替下方选中的正选：替补转为正选并自动通过审核，被顶替者标记为「已弃赛」（保留记录、不再占正选名额）。<br>' +
            '若对阵已生成，该选手<b>未开赛</b>的场次会自动换成替补（原上报作废），已出结果的场次保持不变。</p>' +
            '<div class="tg-field"><label>选择要顶替的正选选手（搜索：昵称 / 战网 ID / uid）</label>' +
            '<input class="tg-input" id="sp-target-search" placeholder="🔍 输入昵称 / 战网 ID / uid 过滤，回车选中第一个">' +
            '<div class="pp-sel" id="sp-target-sel"></div>' +
            '<div class="pp-list" id="sp-target-list"></div>' +
            '<input type="hidden" id="sp-target"></div>',
            '确认顶替');
        bindPlayerPicker('sp-target', mains, {});
    }

    /* 换人工作台：把某场的一侧换成另一个账号（换人 / 把多余签位改派给别人）。
       · 选手用搜索选择（昵称 / 战网 ID / uid），不用挨个下拉找；
       · 弹窗内可直接切换同轮其他场次，换完一场接着换，已选的人自动保留；
       · 目标账号本轮若已有别的签位，那场会自动作废、判其对手轮空晋级；
       · 候选行会标出「本轮 M? 已有签位」，避免误选导致那场被作废。 */
    function doMatchPlayer(mid, opts) {
        opts = opts || {};
        var all = state.matches || [];
        var m = all.filter(function (x) { return String(x.id) === String(mid); })[0];
        if (!m) return;
        var cands = (state.players || []).filter(function (p) {
            return p.slot !== 'out' && p.status !== 'rejected';
        });
        if (!cands.length) { toast('本场没有可用的报名账号', true); return; }
        /* 可切换的场次：同轮同池且未出成绩（战队全交叉赛不分组，列全部未出成绩场次） */
        var sameRound = all.filter(function (x) {
            if (x.status === 'confirmed') return false;
            if ((state.event || {}).format === 'vsroll') return true;
            return (x.round === m.round) && (String(x.pool || '') === String(m.pool || ''));
        });
        if (!sameRound.some(function (x) { return String(x.id) === String(m.id); })) sameRound.unshift(m);
        amState = { kind: 'match-player', id: parseInt(m.id, 10), workbench: true, lastUid: opts.keepUid || 0 };
        var matchOpts = sameRound.map(function (x) {
            var a = x.playerA ? x.playerA.nick : '空';
            var b = x.playerB ? x.playerB.nick : '空';
            return '<option value="' + x.id + '"' + (String(x.id) === String(m.id) ? ' selected' : '') + '>'
                + esc('M' + x.id + ' · ' + (x.label || ('第 ' + x.round + ' 轮')) + ' · ' + a + ' vs ' + b + ' · ' + (x.statusText || x.status)) + '</option>';
        }).join('');
        openModal('🔁 换人工作台' + (opts.note ? ' · 上一笔已生效' : ''),
            (opts.note
                ? '<p class="tg-hint" style="color:var(--green);line-height:1.7;margin:0 0 8px">✅ ' + esc(opts.note) + '　可直接继续换下一场；全部换完点「关闭」。</p>'
                : '') +
            '<p class="tg-hint" style="line-height:1.8;margin:0 0 8px">换人后：<b>被换进来的账号继承本场状态</b>（轮空签位换人后仍是轮空晋级）。' +
            '如果该账号<b>本轮已经有别的签位</b>（列表里已标出），那一场会自动作废、判其对手轮空晋级 —— 保证同一个人在同一轮只有一场。' +
            '旧签位若<b>已有成绩</b>，不会自动作废，会提示你人工处理。</p>' +
            '<div class="tg-field"><label>场次（换完一场可在这里直接切到下一场，不用退出重进）</label>' +
            '<select class="tg-input" id="mp-mid">' + matchOpts + '</select></div>' +
            '<p class="tg-hint" id="mp-now" style="line-height:1.8;margin:6px 0"></p>' +
            '<div class="tg-field"><label>要换掉哪一方</label><select class="tg-input" id="mp-side"></select></div>' +
            '<div class="tg-field" style="margin-bottom:0"><label>换成谁（搜索：昵称 / 战网 ID / uid）</label>' +
            '<input class="tg-input" id="mp-uid-search" placeholder="🔍 输入昵称 / 战网 ID / uid 过滤，回车选中第一个">' +
            '<div class="pp-sel" id="mp-uid-sel"></div>' +
            '<div class="pp-list" id="mp-uid-list"></div>' +
            '<input type="hidden" id="mp-uid">' +
            '</div>',
            '确认换人');

        function cur() { return (state.matches || []).filter(function (x) { return String(x.id) === String(amState.id); })[0]; }
        function usedMap() {
            var c = cur(), map = {};
            if (!c) return map;
            (state.matches || []).forEach(function (x) {
                if (String(x.id) === String(c.id)) return;
                if ((state.event || {}).format !== 'vsroll') {
                    if (x.round !== c.round || String(x.pool || '') !== String(c.pool || '')) return;
                }
                if (x.playerA) map[x.playerA] = x.id;
                if (x.playerB) map[x.playerB] = x.id;
            });
            return map;
        }
        function renderInner(preserve) {
            var c = cur();
            if (!c) return;
            var selMid = $('mp-mid');
            if (selMid) selMid.value = String(c.id);
            var now = $('mp-now');
            if (now) now.innerHTML = '当前：<b>' + (c.playerA ? esc(c.playerA.nick) : '—') + '</b> vs <b>'
                + (c.playerB ? esc(c.playerB.nick) : '—') + '</b>' + (c.status === 'bye' ? '　<span class="pill info">轮空</span>' : '');
            var sideSel = $('mp-side');
            if (sideSel) {
                var prev = preserve && sideSel.value ? sideSel.value : 'A';
                var sides = [
                    { k: 'A', p: c.playerA }, { k: 'B', p: c.playerB }
                ];
                sideSel.innerHTML = sides.map(function (s) {
                    return '<option value="' + s.k + '"' + (s.k === prev ? ' selected' : '') + '>'
                        + s.k + ' 方：' + (s.p ? esc(s.p.nick) + '（' + esc(s.p.battletag || '未填战网 ID') + '）' : '（空签位 · 补人）') + '</option>';
                }).join('');
            }
            /* 重建搜索列表（换场次后「已有签位」标记要刷新）；保留已搜关键字与已选人 */
            var keepQ = preserve && $('mp-uid-search') ? $('mp-uid-search').value : '';
            var keepUid = preserve && $('mp-uid') ? $('mp-uid').value : (opts.keepUid || '');
            bindPlayerPicker('mp-uid', cands, { usedMap: usedMap(), autoFocus: !preserve, presetUid: keepUid });
            if (preserve && keepQ) $('mp-uid-search').value = keepQ;
            /* 重设搜索词后需重渲染一次列表 */
            if (preserve && keepQ) {
                var ev = document.createEvent('HTMLEvents');
                ev.initEvent('input', true, false);
                $('mp-uid-search').dispatchEvent(ev);
            }
        }
        renderInner(false);
        if ($('mp-mid')) $('mp-mid').addEventListener('change', function () {
            amState.id = parseInt(this.value, 10) || amState.id;
            renderInner(true);
        });
    }

    /* 选手介绍卡审核：预览照片与文案 → 通过 / 驳回 / 删除 */
    function doCard(uid) {
        var p = (state.players || []).filter(function (x) { return String(x.uid) === String(uid); })[0];
        if (!p) return;
        var c = p.card || {};
        var st = c.status === 'approved' ? '<span class="pill ok">已通过</span>'
            : c.status === 'pending' ? '<span class="pill wait">待审核</span>'
            : c.status === 'rejected' ? '<span class="pill no">已驳回</span>'
            : '<span class="pill dim">未提交</span>';
        var img = c.photo
            ? (API + '?action=card_media&e=' + encodeURIComponent(EVENT_SLUG || '') + '&file=' + encodeURIComponent(c.photo))
            : '';
        amState = { kind: 'card', uid: parseInt(uid, 10) };
        openModal('🎴 选手卡 · ' + esc(p.nick) + '（用于部分赛事 8 强展示）',
            '<p class="tg-hint" style="line-height:1.8">状态：' + st +
            (c.at ? '　提交时间 ' + esc(c.at) : '') + (c.atBy ? '　审核时间 ' + esc(c.atBy) : '') + '</p>' +
            '<div class="card-form">' +
            '<div class="card-photo">' + (img ? '<img src="' + img + '" alt="选手照片">' : '<span class="tg-hint">未上传照片</span>') + '</div>' +
            '<div class="card-fields">' +
            '<p class="tg-hint" style="line-height:2">炉石年龄：<b>' + esc(c.age || '—') + '</b><br>' +
            '最好比赛成绩：<b>' + esc(c.best || '—') + '</b><br>' +
            '比赛宣言：<b>' + esc(c.motto || '—') + '</b>' +
            (c.status === 'rejected' && c.reason ? '<br>上次驳回原因：<b style="color:var(--red)">' + esc(c.reason) + '</b>' : '') + '</p>' +
            '<div class="tg-field"><label>操作</label><select class="tg-input" id="cd-act">' +
            '<option value="approve">通过（赛事页「选手介绍」立即展示）</option>' +
            '<option value="reject">驳回（须填原因，选手可见）</option>' +
            '<option value="del">删除该选手卡（照片一并删除，选手可重新提交）</option>' +
            '</select></div>' +
            '<div class="tg-field"><label>驳回原因（驳回时必填）</label><input class="tg-input" id="cd-reason" maxlength="100" ' +
            'placeholder="如：照片不清晰 / 请补充比赛宣言"></div>' +
            '</div></div>',
            '确认执行');
    }

    /* 单场作废：把「多余签位」那一场作废掉，判另一方轮空晋级。
       与「判 2-0」的区别：作废不写比分，不计入小局净胜与战绩。 */
    function doMatchVoid(mid) {
        var m = (state.matches || []).filter(function (x) { return String(x.id) === String(mid); })[0];
        if (!m) return;
        var A = m.playerA, B = m.playerB;
        if (!A || !B) { toast('本场缺少一方选手，无需作废', true); return; }
        amState = { kind: 'match-void', id: parseInt(mid, 10) };
        var opt = function (keep, drop, tag) {
            return '<option value="' + keep.uid + '">判 ' + tag + '「' + esc(keep.nick) + '」轮空晋级（作废 ' +
                esc(drop.nick) + ' 一侧）</option>';
        };
        openModal('⛔ 作废本场 · ' + esc(m.label || ('第' + m.round + '轮')),
            '<p class="tg-hint" style="line-height:1.8">把 <b>' + esc(A.nick) + '</b> vs <b>' + esc(B.nick) +
            '</b> 这场<b>作废</b>：本场不写比分、不计入小局净胜与战绩，被作废那一侧的对手直接<b>轮空晋级</b>。</p>' +
            '<p class="tg-hint" style="line-height:1.8">常见用法：同一人两个号都进了签表（重复报名 / 改了战网 ID 后重报），' +
            '把<b>多余那一个签位</b>作废掉。<br>' +
            '注意：作废<b>不是</b>判 2-0 —— 判 2-0 会把两个小局算进对手的净胜与战绩，作废不会。</p>' +
            '<div class="tg-field"><label>谁晋级？（另一方即被作废）</label><select class="tg-input" id="mv-dir">' +
            opt(A, B, 'A 方') + opt(B, A, 'B 方') + '</select></div>',
            '确认作废');
    }

    /* 剔除某条报名（重复报名 / 改了战网 ID 后重新报名）：
       可选把该报名名下的场次「转记」给另一个账号 —— 同一个人换了新号时用，
       这样本人继续比赛、赛程不必重新生成（详见后端 admin_reg_out）。 */
    function doRegOut(uid) {
        var p = (state.players || []).filter(function (x) { return String(x.uid) === String(uid); })[0];
        if (!p) return;
        var others = (state.players || []).filter(function (x) {
            return String(x.uid) !== String(uid) && x.slot !== 'out' && x.status !== 'rejected';
        });
        /* 联系方式相同的排前面：同一人两个账号往往留同一个 QQ/微信，便于一眼找到 */
        others.sort(function (x, y) {
            var cx = (x.contact && p.contact && x.contact === p.contact) ? 0 : 1;
            var cy = (y.contact && p.contact && y.contact === p.contact) ? 0 : 1;
            if (cx !== cy) return cx - cy;
            return (parseInt(x.uid, 10) || 0) - (parseInt(y.uid, 10) || 0);
        });
        amState = { kind: 'reg-out', uid: parseInt(uid, 10) };
        var opts = '<option value="0">不转记 — 该账号未开打的场次判对手轮空</option>' +
            others.map(function (x) {
                var same = (x.contact && p.contact && x.contact === p.contact) ? ' ★联系方式相同' : '';
                return '<option value="' + x.uid + '">转记给 ' + esc(x.nick) + '（' + esc(x.battletag || x.name) +
                    ' · uid ' + x.uid + '）' + same + '</option>';
            }).join('');
        openModal('⛔ 剔除报名 · ' + esc(p.nick),
            '<p class="tg-hint" style="line-height:1.8">把 <b>' + esc(p.nick) + '</b>（' +
            esc(p.battletag || '未填战网 ID') + ' · 用户名 ' + esc(p.name) + ' · uid ' + p.uid +
            '）的这条报名标记为「<b>已弃赛</b>」：记录保留可赛后查档，不再占正选名额、不再进入抽签。</p>' +
            '<p class="tg-hint" style="line-height:1.8">' +
            '<b>如果是同一个人改了战网 ID / 换了账号后重新报名</b>，请选「转记给 …」：该报名名下的场次（含已出结果的）会改挂到新账号名下，' +
            '此前判给他的「轮空」也会撤销 —— <b>本人继续比赛，赛程不用重新生成</b>。<br>' +
            '选「不转记」则只作废这条报名：其未开打的场次判对手轮空晋级（战队全交叉赛则删除该场）。</p>' +
            '<div class="tg-field"><label>这条报名名下的场次怎么处理</label><select class="tg-input" id="ro-target">' +
            opts + '</select></div>',
            '确认剔除');
    }

    function doViewMatch(matchId) {
        var m = state.matches.filter(function (x) { return x.id === matchId; })[0];
        if (!m) return;
        amState = { kind: 'view', id: matchId };
        var info = '<p style="color:var(--text-muted);font-size:13px;line-height:1.8">' +
            esc(m.label || ('第 ' + m.round + ' 轮')) + ' · ' + esc(m.statusText) + '</p>';
        info += '<div class="tg-detail"><div class="col"><h4>选手 A</h4>';
        info += '<div class="item"><span class="lbl">昵称</span><b>' + (m.playerA ? esc(m.playerA.nick) : '—') + '</b></div>';
        info += '<div class="item"><span class="lbl">战网</span><b>' + (m.playerA ? esc(m.playerA.battletag) : '—') + '</b></div>';
        info += reportBlock(m, m.reports && m.reports.A, 'A');
        info += '</div><div class="col"><h4>选手 B</h4>';
        info += '<div class="item"><span class="lbl">昵称</span><b>' + (m.playerB ? esc(m.playerB.nick) : '—') + '</b></div>';
        info += '<div class="item"><span class="lbl">战网</span><b>' + (m.playerB ? esc(m.playerB.battletag) : '—') + '</b></div>';
        info += reportBlock(m, m.reports && m.reports.B, 'B');
        info += '</div></div>';
        if (m.scoreA != null) info += '<p style="margin-top:10px;font-size:13px">比分：<b style="color:var(--gold)">' + m.scoreA + ' : ' + m.scoreB + '</b>（' + (m.decided === 'admin' ? '主办方判定' : '双方一致') + '）</p>';
        if (m.ban && m.ban.enabled) info += banAdminBlock(m);
        if (m.note) info += '<p style="margin-top:6px;font-size:12.5px;color:var(--text-muted)">备注：' + esc(m.note) + '</p>';
        var log = (m.adminLog || []).map(function (l) { return '<div>· ' + esc(l) + '</div>'; }).join('');
        if (log) info += '<div class="tg-hint" style="margin-top:8px">主办方操作记录：' + log + '</div>';
        openModal('📋 场次详情 #' + matchId, info, '关闭');
    }

    function banAdminBlock(m) {
        var b = m.ban;
        var row = function (slot, tag) {
            var s = b[slot];
            if (!s || !s.done) return '<div><span class="dim">' + tag + ' · 未提交</span></div>';
            return '<div>' + tag + ' · 禁 <b style="color:var(--gold)">' + esc(clsName(s.cls)) + '</b>' +
                (s.t ? ' <span class="dim">' + esc(s.t) + '</span>' : '') + '</div>';
        };
        var h = '<div style="margin:10px 0;padding:10px 12px;background:rgba(255,255,255,.04);border-radius:8px;font-size:12.5px;display:flex;gap:16px;flex-wrap:wrap;align-items:center">' +
            '<div><b>职业 Ban</b> ' + (b.open ? '<span class="pill ok" style="font-size:11px">已互相公开</span>' : '<span class="pill wait" style="font-size:11px">未公开</span>') + '</div>' +
            row('a', 'A') + row('b', 'B') + '</div>';
        if (m.status !== 'confirmed' && m.status !== 'bye') {
            h += '<div style="margin:-2px 0 8px"><button type="button" class="admin-btn danger" data-act="admin_ban_reset" data-id="' + m.id + '">重置本场 Ban</button>' +
                '<span class="dim" style="font-size:12px;margin-left:8px">重置后双方重新提交（用于误选 / 更换选手等情况）</span></div>';
        }
        return h;
    }

    function reportBlock(m, rep, slot) {
        if (!rep) return '<div class="item"><span class="lbl">上报</span><span class="pill dim">未上报</span></div>';
        var me = (m[slot === 'A' ? 'playerA' : 'playerB']) || {};
        var h = '<div class="item"><span class="lbl">上报人</span><b>' + esc(me.nick || me.name || ('#' + rep.uid)) + '</b></div>' +
            '<div class="item"><span class="lbl">比分</span><b>' + rep.wins + ' : ' + rep.opp + '</b></div>' +
            '<div class="item"><span class="lbl">时间</span>' + esc(rep.time) + '</div>';
        if (rep.note) h += '<div class="item"><span class="lbl">备注</span>' + esc(rep.note) + '</div>';
        if (rep.shots && rep.shots.length) {
            h += '<div class="item" style="margin-top:6px">截图：<div class="tg-shots">' + rep.shots.map(function (f) {
                return '<img class="tg-shot" src="' + mediaUrl(f) + '" data-src="' + mediaUrl(f) + '">';
            }).join('') + '</div></div>';
        }
        return h;
    }

    /* ---------- 弹窗提交 ---------- */
    function submitModal() {
        var st = amState;
        if (!st) return;
        var msg = qs('#am-msg');
        var btn = $('am-submit');
        btn.disabled = true;
        var prom;

        if (st.kind === 'judge') {
            var winner = parseInt(qs('#judge-winner').value, 10);
            var sc = qs('#judge-score').value.split(':');
            var reason = qs('#judge-reason').value.trim();
            prom = api('judge', { method: 'POST', body: { match_id: st.id, winner: winner, score_winner: parseInt(sc[0], 10), score_loser: parseInt(sc[1], 10), reason: reason } });
        } else if (st.kind === 'rematch') {
            var rr = qs('#rematch-reason').value.trim() || '数据有误，请重新上传';
            prom = api('rematch', { method: 'POST', body: { match_id: st.id, reason: rr } });
        } else if (st.kind === 'reopen') {
            var rr2 = qs('#reopen-reason').value.trim() || '主办方标记异议，请复核';
            prom = api('reopen', { method: 'POST', body: { match_id: st.id, reason: rr2 } });
        } else if (st.kind === 'reject') {
            var rz = qs('#reject-reason').value.trim();
            if (!rz) { msg.textContent = '请填写驳回原因'; btn.disabled = false; return; }
            prom = api('admin_player_decide', { method: 'POST', body: { uid: st.uid, ok: false, reason: rz } });
        } else if (st.kind === 'sub-promote') {
            var target = qs('#sp-target');
            var rid = parseInt(target ? target.value : '0', 10);
            if (!rid) { msg.textContent = '请选择要顶替的正选选手'; btn.disabled = false; return; }
            prom = api('admin_sub_promote', { method: 'POST', body: { uid: st.uid, replaceUid: rid } });
        } else if (st.kind === 'reg-out') {
            var ro = qs('#ro-target');
            var rto = parseInt(ro ? ro.value : '0', 10) || 0;
            prom = api('admin_reg_out', { method: 'POST', body: { uid: st.uid, to: rto } });
        } else if (st.kind === 'match-player') {
            var mps = qs('#mp-side'), mpu = qs('#mp-uid'), mpm = qs('#mp-mid');
            var mpMid = parseInt(mpm ? mpm.value : '0', 10) || st.id;
            var mpSide = mps ? mps.value : '';
            var mpUid = parseInt(mpu ? mpu.value : '0', 10) || 0;
            if (!mpSide || !mpUid) { msg.textContent = '请选择要换掉的一方与目标账号'; btn.disabled = false; return; }
            st.id = mpMid; st.lastUid = mpUid;
            prom = api('admin_match_player', { method: 'POST', body: { match_id: mpMid, side: mpSide, uid: mpUid } });
        } else if (st.kind === 'card') {
            var ca = qs('#cd-act');
            var cact = ca ? ca.value : 'approve';
            var cre = (qs('#cd-reason') || {}).value || '';
            if (cact === 'reject' && !cre.trim()) { msg.textContent = '驳回需要填写原因'; btn.disabled = false; return; }
            prom = api('card_decide', { method: 'POST', body: { uid: st.uid, act: cact, reason: cre.trim() } });
        } else if (st.kind === 'match-void') {
            var mv = qs('#mv-dir');
            var mwid = parseInt(mv ? mv.value : '0', 10);
            if (!mwid) { msg.textContent = '请选择晋级的一方'; btn.disabled = false; return; }
            prom = api('admin_match_void', { method: 'POST', body: { match_id: st.id, keep: mwid } });
        } else if (st.kind === 'event_new') {
            var nn = qs('#ne2-name').value.trim();
            var ns = qs('#ne2-slug').value.trim();
            if (!nn) { msg.textContent = '请填写赛事名称'; btn.disabled = false; return; }
            if (!ns) { msg.textContent = '请填写赛事标识（slug）'; btn.disabled = false; return; }
            prom = api('event_new', {
                method: 'POST',
                body: {
                    name: nn,
                    slug: ns,
                    subtitle: qs('#ne2-subtitle').value.trim(),
                    organizer: qs('#ne2-organizer').value.trim(),
                    regDeadline: qs('#ne2-deadline').value.trim(),
                    regOpen: qs('#ne2-regopen').checked,
                    autoApprove: qs('#ne2-autoapprove').checked
                }
            });
        } else if (st.kind === 'event_clone') {
            var cnName = qs('#ns-name').value.trim();
            var cnSlug = qs('#ns-slug').value.trim();
            if (!cnName) { msg.textContent = '请填写新一期名称'; btn.disabled = false; return; }
            if (!cnSlug) { msg.textContent = '请填写新一期标识（slug）'; btn.disabled = false; return; }
            prom = api('event_clone', {
                method: 'POST',
                body: {
                    source: (state && state.slug) || EVENT_SLUG,
                    slug: cnSlug,
                    name: cnName,
                    subtitle: qs('#ns-subtitle').value.trim(),
                    organizer: qs('#ns-organizer').value.trim(),
                    copyConfig: qs('#ns-copyconfig').checked,
                    copyPlayers: qs('#ns-copyplayers').checked,
                    archiveSource: qs('#ns-archive').checked,
                    regOpen: true
                }
            });
        } else if (st.kind === 'recipient') {
            var rn = qs('#rcpt-name').value.trim();
            var rnote = qs('#rcpt-note').value.trim();
            if (!rn) { msg.textContent = '请填写收款人名称'; btn.disabled = false; return; }
            var rbody = { id: rcptDraft.id, name: rn, note: rnote };
            if (rcptDraft.wx) { rbody.wxQrData = rcptDraft.wx; } else if (rcptDraft.clearWx) { rbody.clearWx = true; }
            if (rcptDraft.ali) { rbody.aliQrData = rcptDraft.ali; } else if (rcptDraft.clearAli) { rbody.clearAli = true; }
            prom = api('admin_recipient_save', { method: 'POST', body: rbody });
        } else if (st.kind === 'gift') {
            var gn = qs('#gift-sponsor').value.trim();
            var gi = qs('#gift-name').value.trim();
            var gd = qs('#gift-desc').value.trim();
            var gq = parseInt(qs('#gift-qty').value, 10) || 1;
            if (!gn) { msg.textContent = '请填写赞助人 / 单位'; btn.disabled = false; return; }
            if (!gi) { msg.textContent = '请填写礼品名称'; btn.disabled = false; return; }
            var gbody = { id: giftDraft.id, sponsorName: gn, itemName: gi, itemDesc: gd, qty: gq };
            if (giftDraft.img) { gbody.imgData = giftDraft.img; } else if (giftDraft.clearImg) { gbody.clearImg = true; }
            if (giftDraft.avatar) { gbody.avatarData = giftDraft.avatar; } else if (giftDraft.clearAvatar) { gbody.clearAvatar = true; }
            prom = api('admin_sponsor_item_save', { method: 'POST', body: gbody });
        } else if (st.kind === 'stream-add') {
            var sna = qs('#stm-add-name').value.trim();
            var surl = qs('#stm-add-url').value.trim();
            if (!sna) { msg.textContent = '请填写直播间 / 主页名称'; btn.disabled = false; return; }
            if (!/^https?:\/\//i.test(surl)) { msg.textContent = '请填写有效的 http(s) 直播间链接'; btn.disabled = false; return; }
            prom = api('stream_admin_add', {
                method: 'POST',
                body: {
                    name: sna,
                    url: surl,
                    platform: qs('#stm-add-plat').value,
                    desc: qs('#stm-add-desc').value.trim()
                }
            });
        } else if (st.kind === 'view') {
            closeModal();
            return;
        } else {
            btn.disabled = false;
            return;
        }

        prom.then(function (j) {
            toast(j.message);
            /* 换人工作台：成功后保持弹窗打开，刷新数据并重开，可连续换下一场
               （若用户在刷新期间已点「关闭」，amState 被清空，就不再重开） */
            if (st.kind === 'match-player' && st.workbench) {
                return loadAdmin().then(function () {
                    if (amState && amState.kind === 'match-player') {
                        doMatchPlayer(st.id, { note: j.message, keepUid: st.lastUid });
                    }
                });
            }
            closeModal();
            if ((st.kind === 'event_new' || st.kind === 'event_clone') && j.slug) {
                location.href = 'tournament-admin.html?e=' + encodeURIComponent(j.slug);
                return;
            }
            return loadAdmin();
        }).catch(function (e) {
            msg.textContent = e.message;
            btn.disabled = false;
        });
    }

    /* ---------- 同战队规避（站点级抽签设置）----------
       抽签时把顺序重排，让首轮相邻的两位尽量不同战队；单败 / 双败 / 分组赛都生效。 */
    var clState = null;

    function loadClanState() {
        var box = $('cl-probe');
        if (box) box.innerHTML = '<p class="tg-hint">正在检测各战队名在当前赛事的命中情况…</p>';
        return api('clan_state').then(function (j) {
            clState = j.clan || null;
            renderClan();
        }).catch(function (e) {
            clState = null;
            if (box) box.innerHTML = '<p class="tg-hint" style="color:var(--red)">加载失败：' + esc(e.message) + '</p>';
        });
    }

    function renderClan() {
        if (!clState) return;
        if ($('cl-on')) $('cl-on').checked = clState.enabled !== false;
        /* 优先回显「原样文本」：保存后与刚才输入完全一致（旧数据没有 text 时才按清单拼） */
        if ($('cl-names')) $('cl-names').value = (typeof clState.text === 'string' && clState.text !== '')
            ? clState.text
            : (clState.names || []).join('\n');
        if ($('cl-updated')) {
            $('cl-updated').innerHTML = clState.enabled === false
                ? '<span style="color:var(--red)">当前已关闭，抽签不做任何规避</span>'
                : ('当前生效中' + (clState.updated ? ' · 上次保存 ' + esc(clState.updated) : ''));
        }
        var box = $('cl-probe');
        if (!box) return;
        var total = clState.total || 0, none = clState.none || 0;
        var h = '<p class="tg-hint">当前赛事：<b>' + esc((clState.event || {}).name || '—') + '</b>　已通过正选 <b>' + total + '</b> 人';
        if (total) h += '，其中命中清单 <b style="color:var(--gold)">' + (total - none) + '</b> 人、未命中 ' + none + ' 人';
        h += '</p>';
        var aliases = clState.aliases || [];
        var alMap = {};
        aliases.forEach(function (a) { (alMap[a.to] = alMap[a.to] || []).push(a); });
        if (!(clState.probe || []).length) {
            h += '<p class="tg-hint">清单还是空的：请在上面填入战队名并保存（例：地表 / 啤酒屋 / 雾都 / WDG）。</p>';
        } else {
            h += '<div class="tbl-wrap tbl-admin"><table class="data-table admin-table"><thead><tr>' +
                '<th>战队名</th><th>本场命中人数</th><th>别名</th></tr></thead><tbody>' +
                clState.probe.map(function (p) {
                    var als = (alMap[p.name] || []).map(function (a) {
                        return esc(a.from) + '<small style="color:var(--text-muted)">（本场 ' + a.count + ' 人靠别名认出）</small>';
                    }).join('、');
                    return '<tr><td>' + esc(p.name) + '</td><td>' +
                        (p.count
                            ? '<b style="color:var(--gold)">' + p.count + '</b> 人'
                            : '<span class="tg-hint">0 人（清单里没有对应选手，可能是写错了）</span>') +
                        '</td><td>' + (als || '<span class="tg-hint">—</span>') + '</td></tr>';
                }).join('') + '</tbody></table></div>';
        }
        h += '<p class="tg-hint" style="line-height:1.7">保存后到「赛事设置 → 生成对阵」重新抽签即可生效；' +
            '生成后的提示会告诉你首轮实际出现了几场同战队内战。</p>';
        box.innerHTML = h;
    }

    function saveClan() {
        /* 整段文本原样交给后端解析：每行一个战队名，「别名=正式名」表示别名归到该战队 */
        api('clan_save', {
            method: 'POST',
            body: {
                enabled: $('cl-on') ? $('cl-on').checked : true,
                text: $('cl-names') ? $('cl-names').value : ''
            }
        }).then(function (j) {
            clState = j.clan || clState;
            renderClan();
            toast(j.message);
        }).catch(function (e) { toast(e.message, true); });
    }

    /* 从当前赛事报名名单里扫描「候选战队名」：把战网 ID 按分隔符拆开，统计高频片段，
       点一下即可加入清单 —— 省得一个个手打（尤其像「大神丨西格玛丨宁」「西格玛丨闻道」这类带前缀的）。 */
    var clSuggest = [];
    function scanClanSuggest() {
        var box = $('cl-suggest');
        if (!box) return;
        var players = (state && state.players) || [];
        var SEP = /[丨|｜丶ヽ・･\/／\\\-—]+/;
        var cnt = {};
        players.forEach(function (p) {
            if (p.status !== 'approved' && p.status !== 'pending') return;
            if (p.slot === 'out') return;
            var bt = String(p.battletag || p.nick || '').replace(/#.*$/, '').replace(/＃.*$/, '');
            bt.split(SEP).forEach(function (seg) {
                seg = seg.trim();
                if (seg.length < 2 || seg.length > 6) return;      // 过短易误伤、过长不像战队名
                if (/^[0-9A-Za-z]+$/.test(seg)) return;            // 纯英数片段（多为个人名）跳过
                cnt[seg] = (cnt[seg] || 0) + 1;
            });
        });
        clSuggest = Object.keys(cnt).map(function (k) { return { name: k, n: cnt[k] }; })
            .filter(function (x) { return x.n >= 2; })
            .sort(function (a, b) { return (b.n - a.n) || (a.name < b.name ? -1 : 1); })
            .slice(0, 40);
        if (!clSuggest.length) {
            box.innerHTML = '<p class="tg-hint">没扫到明显的战队前缀（报名名单为空，或大家的名字里没有共同前缀）。</p>';
            return;
        }
        var have = {};
        ((clState && clState.names) || []).forEach(function (n) { have[n] = 1; });
        box.innerHTML = '<p class="tg-hint">从当前报名名单扫到的候选（数字 = 出现人数，点一下加入清单，加完记得点「保存」）：</p>' +
            '<div style="display:flex;flex-wrap:wrap;gap:6px">' +
            clSuggest.map(function (x, i) {
                return '<button type="button" class="admin-btn ghost" data-clan-idx="' + i + '" style="padding:5px 12px;font-size:12.5px"' +
                    (have[x.name] ? ' title="已在清单里"' : '') + '>' + esc(x.name) + ' · ' + x.n + (have[x.name] ? ' ✓' : '') + '</button>';
            }).join('') + '</div>';
    }

    /* ---------- 事件 ---------- */
    function bindEvents() {
        $('adm-login-btn').addEventListener('click', adminLogin);
        $('adm-pass').addEventListener('keydown', function (e) { if (e.key === 'Enter') adminLogin(); });
        $('adm-login-acc-btn').addEventListener('click', adminLoginAcc);
        $('adm-account').addEventListener('keydown', function (e) { if (e.key === 'Enter') adminLoginAcc(); });
        $('adm-acc-pass').addEventListener('keydown', function (e) { if (e.key === 'Enter') adminLoginAcc(); });
        $('adm-mode-link').addEventListener('click', toggleLoginMode);
        $('adm-logout').addEventListener('click', function () {
            api('logout', { method: 'POST' }).then(function () {
                toast('已退出登录');
                location.reload();
            }).catch(function (e) { toast(e.message, true); });
        });
        $('adm-refresh').addEventListener('click', function () { loadAdmin(); });
        $('adm-switch').addEventListener('click', function () { location.href = 'tournament-admin.html'; });
        /* 「修改主办方」：跳到「赛事设置」并聚焦署名输入框，改完保存即生效 */
        if ($('adm-edit-org')) $('adm-edit-org').addEventListener('click', function () {
            var t = null;
            qsa('.tg-subtab').forEach(function (x) { if (x.getAttribute('data-sub') === 'overview') t = x; });
            if (t) t.click();
            var f = $('cf-organizer');
            if (f) { f.scrollIntoView({ behavior: 'smooth', block: 'center' }); f.focus(); f.select && f.select(); }
        });
        if ($('adm-next-season')) $('adm-next-season').addEventListener('click', openNextSeasonModal);
        $('picker-new').addEventListener('click', openNewEventModal);
        $('adm-export').addEventListener('click', function () {
            var u = API + '?action=export';
            if (EVENT_SLUG) u += '&e=' + encodeURIComponent(EVENT_SLUG);
            window.open(u, '_blank');
        });
        if ($('sum-refresh')) $('sum-refresh').addEventListener('click', function () {
            loadSummary().then(function () { toast('赛果总结已刷新'); });
        });
        if ($('sum-copy')) $('sum-copy').addEventListener('click', function () {
            if (!sumState || !sumState.report) { toast('总结尚未生成，请稍候再试', true); return; }
            copyText(sumState.report).then(function () {
                toast('战报已复制（Markdown 格式，可直接粘贴发布）');
            }).catch(function () {
                toast('复制失败，请展开下方 Markdown 原文手动复制', true);
            });
        });
        if ($('sum-download')) $('sum-download').addEventListener('click', function () {
            var u = API + '?action=summary_md';
            if (EVENT_SLUG) u += '&e=' + encodeURIComponent(EVENT_SLUG);
            window.open(u, '_blank');
        });
        $('cf-regLimit').addEventListener('input', refreshRegLimitHint);
        if ($('cf-regPass')) $('cf-regPass').addEventListener('input', refreshRegPassState);
        if ($('cf-regPassClear')) $('cf-regPassClear').addEventListener('change', refreshRegPassState);
        // 直播 / 转播位：主办方直接添加
        if ($('stm-add')) $('stm-add').addEventListener('click', doStreamOpen);
        // 玩家管理：检索 / 刷新日志 / 重置密码
        if ($('u-search')) $('u-search').addEventListener('click', function () { loadUsers(); });
        if ($('u-refresh')) $('u-refresh').addEventListener('click', function () { loadUsers(); });
        if ($('u-mode')) $('u-mode').addEventListener('change', function () { if ($('u-q') && $('u-q').value.trim()) loadUsers(); });
        if ($('u-q')) $('u-q').addEventListener('keydown', function (e) { if (e.key === 'Enter') loadUsers(); });
        if ($('u-body')) {
            $('u-body').addEventListener('click', function (ev) {
                var b = ev.target;
                while (b && b !== this && b.tagName !== 'BUTTON') b = b.parentNode;
                if (!b || b === this || b.tagName !== 'BUTTON') return;
                if (b.classList.contains('u-reset')) {
                    resetUserPw(parseInt(b.getAttribute('data-uid'), 10) || 0,
                        b.getAttribute('data-name') || '', b.getAttribute('data-nick') || '');
                }
            });
        }
        if ($('cl-save')) $('cl-save').addEventListener('click', saveClan);
        if ($('cl-refresh')) $('cl-refresh').addEventListener('click', function () { loadClanState(); });
        if ($('cl-scan')) $('cl-scan').addEventListener('click', scanClanSuggest);
        if ($('cl-suggest')) $('cl-suggest').addEventListener('click', function (e) {
            var b = e.target.closest ? e.target.closest('[data-clan-idx]') : null;
            if (!b) return;
            var i = parseInt(b.getAttribute('data-clan-idx'), 10);
            var nm = (clSuggest[i] || {}).name;
            var ta = $('cl-names');
            if (!ta || !nm) return;
            var cur = ta.value.split(/\r?\n/).map(function (s) { return s.trim(); });
            if (cur.indexOf(nm) >= 0) { toast('清单里已有「' + nm + '」'); return; }
            var v = ta.value.replace(/\s+$/, '');
            ta.value = v ? (v + '\n' + nm) : nm;
            b.innerHTML = esc(nm) + ' · ✓';
            toast('已加入「' + nm + '」，记得点保存');
        });
        if ($('cf-banEnabled')) $('cf-banEnabled').addEventListener('change', syncBanRoundUI);
        if ($('cf-format')) $('cf-format').addEventListener('change', syncFormatUI);
        /* 赛制可视化卡片：点击卡片 → 写回隐藏的 cf-format 并触发联动 */
        (function () {
            var box = $('fmt-cards');
            if (!box) return;
            box.addEventListener('click', function (e) {
                var t = e.target;
                while (t && t !== box && !(t.classList && t.classList.contains('fmt-card'))) t = t.parentNode;
                if (!t || t === box || !t.classList || !t.classList.contains('fmt-card')) return;
                if (t.classList.contains('locked')) return;
                var sel = $('cf-format');
                if (!sel) return;
                var v = t.getAttribute('data-fmt');
                if (!v || sel.value === v) return;
                sel.value = v;
                try { sel.dispatchEvent(new Event('change')); } catch (err) { syncFormatUI(); }
            });
        })();
        if ($('cf-rt-prelimOn')) $('cf-rt-prelimOn').addEventListener('change', syncPrelimUI);
        if ($('cf-round-total')) {
            $('cf-round-total').addEventListener('keydown', function (e) { if (e.key === 'Enter') genRoundRowsFromTotal(); });
        }
        if ($('cf-rounds-gen')) $('cf-rounds-gen').addEventListener('click', genRoundRowsFromTotal);
        if ($('cf-rounds-clear')) $('cf-rounds-clear').addEventListener('click', function () {
            fillRoundRows([]);
            setRoundTotal(0);
        });
        if ($('cf-rounds')) bindRoundRowEvents();
        /* 赛事交流群：二维码截图上传 / 清除 */
        for (var gi = 1; gi <= 2; gi++) {
            (function (i) {
                if ($('cf-g-f' + i)) $('cf-g-f' + i).addEventListener('change', function () { pickGroupImg(i); });
                if ($('cf-g-c' + i)) $('cf-g-c' + i).addEventListener('click', function () {
                    grpImg[i] = ''; grpClear[i] = true; renderGrpPrev(i);
                    toast('已标记清除该群二维码，保存后生效');
                });
            })(gi);
        }
        /* 「同战队规避」入口：赛事设置页里的按钮 → 切到对应页签 */
        if ($('cf-goto-clans')) $('cf-goto-clans').addEventListener('click', function () {
            var target = null;
            qsa('.tg-subtab').forEach(function (x) { if (x.getAttribute('data-sub') === 'clans') target = x; });
            if (target) { target.click(); target.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }
        });
        /* 八强交牌表：配置保存 / 刷新 / 手动开关联动 */
        if ($('dk-cfg-save')) $('dk-cfg-save').addEventListener('click', function () { saveDeckCfg(); });
        if ($('dk-refresh')) $('dk-refresh').addEventListener('click', function () { loadDecks(); });
        if ($('dk-openMode')) $('dk-openMode').addEventListener('change', syncDeckCfgUI);
        /* 空降擂主：搜账号 → 点「设为擂主」保存；这个按钮只用来更新称号 / 备注 */
        if ($('dk-def-search')) $('dk-def-search').addEventListener('click', searchDefAccounts);
        if ($('dk-def-q')) $('dk-def-q').addEventListener('keydown', function (ev) {
            if (ev.key === 'Enter') { ev.preventDefault(); searchDefAccounts(); }
        });
        if ($('dk-defender-save')) $('dk-defender-save').addEventListener('click', function () {
            var cur = (deckAdmin && deckAdmin.defender) ? (parseInt(deckAdmin.defender.uid, 10) || 0) : 0;
            if (!cur) { toast('还没有擂主：先搜索账号并点「设为擂主」', true); return; }
            saveDefender(cur);
        });
        if ($('dk-defender-clear')) $('dk-defender-clear').addEventListener('click', function () {
            if (!window.confirm('清除空降擂主？清除后他不能再提交牌表（已提交的牌表与照片仍保留在数据里，重新设回即可继续）。')) return;
            if ($('dk-defender-title')) $('dk-defender-title').value = '';
            if ($('dk-defender-note')) $('dk-defender-note').value = '';
            saveDefender(0);
        });

        /* 选手介绍卡：一键通过全部待审（战队赛 16 人最省事） */
        if ($('pl-card-all')) $('pl-card-all').addEventListener('click', function () {
            var n = (state && state.players ? state.players : []).filter(function (p) {
                return p.card && p.card.status === 'pending';
            }).length;
            if (!n) { toast('当前没有待审核的选手卡', true); return; }
            if (!window.confirm('通过全部 ' + n + ' 张待审选手卡？通过后立即展示在赛事页「选手介绍」。')) return;
            api('card_decide', { method: 'POST', body: { act: 'approve_all' } })
                .then(function (j) { toast(j.message); return loadAdmin(); })
                .catch(function (e2) { toast(e2.message, true); });
        });
        /* 选手介绍卡：导出 CSV（昵称 / 内容 / 审核状态 / 时间 / 照片文件名） */
        if ($('pl-card-export')) $('pl-card-export').addEventListener('click', function () {
            var u = API + '?action=card_export';
            if (EVENT_SLUG) u += '&e=' + encodeURIComponent(EVENT_SLUG);
            window.location.href = u;
        });

        /* 处理「重复报名」（同一战网 ID 的多个账号）：保留哪个账号由上方逐组选择决定 */
        if ($('pl-dedupe')) $('pl-dedupe').addEventListener('click', function () {
            var list = (state && state.players) ? state.players : [];
            var fmt = (state && state.event && state.event.format) || 'single';
            var keep = {}, lines = [];
            qsa('[data-dup]').forEach(function (sel) {
                var bt = sel.getAttribute('data-dup');
                var uid = parseInt(sel.value, 10) || 0;
                if (bt && uid > 0) keep[bt] = uid;
                var nm = '';
                Array.prototype.forEach.call(sel.options || [], function (o) {
                    if (String(o.value) === String(uid)) nm = o.textContent;
                });
                lines.push('· ' + bt + ' → 保留 ' + nm);
            });
            if (!lines.length) lines.push('· 按默认规则保留（正选优先，同级先报名者）');
            var todo = list.filter(function (p) {
                return p.dupWillDrop && p.slot !== 'out' && p.status !== 'rejected';
            }).length;
            var tip = '将处理重复报名（' + (todo ? todo + ' 组待处理' : '按下方选择') + '）：\n\n'
                + lines.join('\n') + '\n\n执行内容：\n'
                + '1）被作废的账号标记为「已弃赛」（记录保留，可赛后查档）；\n'
                + (fmt === 'vsroll'
                    ? '2）删除其尚未开打的战队赛场次（已上报 / 已出结果的场次不动）。\n'
                    : '2）其尚未开打的场次判对手「轮空晋级」（已出结果的场次一律不动）。\n')
                + '改选保留账号时：原账号名下的场次会自动转记到新账号名下，本人继续比赛。\n'
                + '若保留的账号在签表里已经一场不剩（先前被「作废本场 / 换人」清空），会把原账号名下的场次补回给本人 —— 包含此前被判给对手的「轮空」，该场会恢复成待打。\n\n确定执行？';
            if (!window.confirm(tip)) return;
            api('admin_dedupe_matches', { method: 'POST', body: { keep: keep } }).then(function (j) {
                toast(j.message);
                return loadAdmin();
            }).catch(function (e) { toast(e.message, true); });
        });
        $('cf-save').addEventListener('click', saveSettings);
        $('cfg-gen').addEventListener('click', function () {
            var ev0 = (state && state.event) || {};
            /* 双战队阵营战：不能按普通赛制抽签（后端也会拦），直接送到阵营战页 */
            if (isTeamBattle()) {
                toast('双战队阵营战需在「战队对阵」页建队开赛');
                var w = window.open(teamBattleUrl(), '_blank');
                if (!w) location.href = teamBattleUrl();
                return;
            }
            var tip = (ev0.format === 'vsroll')
                ? '将按两队名单生成【战队全交叉净胜赛】对阵：两队各 ' + ((ev0.vsRoll && ev0.vsRoll.teamSize) || 8) +
                  ' 人，每人跟对方全队各打一场（共 N×N 场，每场 BO' + (ev0.bestOf || 3) + '）。\n' +
                  '两队人数必须各为 N 人才能生成；若已有对阵且未产生成绩，会重新生成。确定继续？'
                : (ev0.format === 'roundtable'
                    ? (function () {
                        var rt0 = ev0.roundtable || {};
                        var pe = rt0.prelim || {};
                        var nm = state.summary.approved;
                        var pre = pe.enabled
                            ? '先打【预选赛段】：' + nm + ' 人单败筛到 ' + (pe.toSize || 32) + ' 强；'
                              + '预选结束后系统自动随机分 ' + (rt0.tables || 4) + ' 桌（桌内双败，每桌决出 '
                              + ((rt0.qualify === 1) ? '1' : '2') + ' 名出线者）→ 出线赛段单败。'
                            : '随机抽签分成 ' + (rt0.tables || 4) + ' 桌同步开赛（每桌桌内双败，每桌决出 '
                              + ((rt0.qualify === 1) ? '1' : '2') + ' 名出线者）→ 出线赛段单败。';
                        return '将按当前已确认的 ' + nm + ' 名选手生成【圆桌赛制】对阵：\n' + pre
                            + '\n（报名人数不足进圆桌人数时预选段自动跳过）\n'
                            + '\n若已有对阵且未产生成绩，会重新抽签。确定继续？';
                    })()
                    : (ev0.format === 'grouped'
                        ? '将按当前已确认的 ' + state.summary.approved + ' 名选手随机抽签分组，逐组打完小组赛后进入决赛日。\n若已有对阵且未产生成绩，会重新抽签。确定继续？'
                        : '将按当前已确认的 ' + state.summary.approved + ' 名选手随机抽签生成第 1 轮对阵（若已有对阵且未产生成绩，会重新抽签）。确定继续？'));
            if (!window.confirm(tip)) return;
            api('bracket_gen', { method: 'POST', body: {} }).then(function (j) {
                toast(j.message);
                return loadAdmin();
            }).catch(function (e) { toast(e.message, true); });
        });
        $('cfg-back-signup').addEventListener('click', function () {
            if (!window.confirm('回退到报名阶段将清空已有对阵（未产生成绩时允许）。确认？')) return;
            api('stage_set', { method: 'POST', body: { stage: 'signup' } }).then(function (j) {
                toast(j.message);
                return loadAdmin();
            }).catch(function (e) { toast(e.message, true); });
        });
        $('cfg-reset').addEventListener('click', function () {
            if (!window.confirm('将清空所有报名与对阵（会自动备份数据文件），账号保留。\n确定重置赛事？')) return;
            api('reset_event', { method: 'POST', body: {} }).then(function (j) {
                toast(j.message);
                return loadAdmin();
            }).catch(function (e) { toast(e.message, true); });
        });
        $('am-submit').addEventListener('click', submitModal);
        qsa('[data-close="adm-modal"]').forEach(function (el) {
            el.addEventListener('click', closeModal);
        });

        // 子页签
        qsa('.tg-subtab').forEach(function (b) {
            b.addEventListener('click', function () {
                var sub = b.getAttribute('data-sub');
                qsa('.tg-subtab').forEach(function (x) { x.classList.remove('on'); });
                b.classList.add('on');
                qsa('.sub-page').forEach(function (p) { p.hidden = p.getAttribute('data-page') !== sub; });
                if (sub === 'accounts') loadAccounts();
                if (sub === 'summary') loadSummary();
                if (sub === 'lottery') loadLottery();
                if (sub === 'guess') loadGuess();
                if (sub === 'users') loadUsers();
                if (sub === 'clans') loadClanState();
                if (sub === 'decks') loadDecks();
            });
        });

        // 冠军竞猜
        if ($('gs-save')) $('gs-save').addEventListener('click', function () {
            saveGuessCfg().catch(function (e) { toast(e.message, true); });
        });
        if ($('gs-refresh')) $('gs-refresh').addEventListener('click', function () { loadGuess(); });
        if ($('gs-settle')) $('gs-settle').addEventListener('click', function () {
            var champ = parseInt($('gs-champion').value, 10) || 0;
            if (!champ) { toast('请先选择冠军选手', true); return; }
            if (!confirm('按选中的冠军结算？系统会自动算出猜中的人。')) return;
            api('guess_settle', { method: 'POST', body: { championUid: champ } }).then(function (j) {
                gsState = j.guess || gsState;
                renderGuessAdmin();
                toast(j.message);
            }).catch(function (e) { toast(e.message, true); });
        });
        if ($('gs-draw')) $('gs-draw').addEventListener('click', function () {
            if (!confirm('在猜中冠军的人里随机抽 1 位拿走奖品？')) return;
            api('guess_draw', { method: 'POST' }).then(function (j) {
                gsState = j.guess || gsState;
                renderGuessAdmin();
                toast(j.message);
            }).catch(function (e) { toast(e.message, true); });
        });
        if ($('gs-reset')) $('gs-reset').addEventListener('click', function () {
            if (!confirm('重置结算结果（保留所有人的投票）？')) return;
            api('guess_reset', { method: 'POST', body: {} }).then(function (j) {
                gsState = j.guess || gsState;
                renderGuessAdmin();
                toast(j.message);
            }).catch(function (e) { toast(e.message, true); });
        });
        if ($('gs-clear')) $('gs-clear').addEventListener('click', function () {
            if (!confirm('清空全部投票记录？此操作不可恢复。')) return;
            api('guess_reset', { method: 'POST', body: { clear_entries: true } }).then(function (j) {
                gsState = j.guess || gsState;
                renderGuessAdmin();
                toast(j.message);
            }).catch(function (e) { toast(e.message, true); });
        });

        // 抽奖
        if ($('lt-save')) $('lt-save').addEventListener('click', function () {
            saveLotteryCfg().catch(function (e) { toast(e.message, true); });
        });
        if ($('lt-refresh')) $('lt-refresh').addEventListener('click', function () { loadLottery(); });
        if ($('lt-prize-add')) $('lt-prize-add').addEventListener('click', addLotteryPrize);
        if ($('lt-draw-all')) $('lt-draw-all').addEventListener('click', drawLotteryAll);
        if ($('lt-copy')) $('lt-copy').addEventListener('click', copyLotteryWinners);
        if ($('lt-reset')) $('lt-reset').addEventListener('click', function () { resetLottery(0); });
        if ($('lt-drawAt-clear')) $('lt-drawAt-clear').addEventListener('click', function () {
            $('lt-drawAt').value = '';
        });
        if ($('lt-clear-claims')) $('lt-clear-claims').addEventListener('click', function () {
            if (!confirm('清空本轮全部已领号码？选手需要重新领号。')) return;
            api('lottery_reset', { method: 'POST', body: { clear_claims: true, round_id: (ltState && ltState.id) || 0 } }).then(function (j) {
                ltState = j.lottery || ltState;
                renderLottery();
                toast(j.message);
            }).catch(function (e) { toast(e.message, true); });
        });
        // 轮次：新增 / 删除 / 切换编辑 / 设为当前
        if ($('lt-round-add')) $('lt-round-add').addEventListener('click', addLotteryRound);
        if ($('lt-round-del')) $('lt-round-del').addEventListener('click', delLotteryRound);
        if ($('lt-rounds')) {
            $('lt-rounds').addEventListener('click', function (ev) {
                var t = ev.target;
                while (t && t !== this && t.tagName !== 'DIV' && t.tagName !== 'BUTTON') t = t.parentNode;
                if (!t || t === this) return;
                if (t.tagName === 'BUTTON' && t.classList.contains('lt-round-set')) {
                    return activateLotteryRound(parseInt(t.getAttribute('data-rid'), 10));
                }
                var card = t.classList.contains('lt-round-card') ? t : t.parentNode;
                while (card && card !== this && !card.classList.contains('lt-round-card')) card = card.parentNode;
                if (!card || card === this) return;
                var rid = parseInt(card.getAttribute('data-rid'), 10);
                if (!rid || (ltState && rid === ltState.id)) return;
                loadLottery(rid);
            });
        }
        if ($('lt-prizes')) {
            $('lt-prizes').addEventListener('click', function (ev) {
                var b = ev.target;
                while (b && b !== this && b.tagName !== 'BUTTON') b = b.parentNode;
                if (!b || b === this || b.tagName !== 'BUTTON') return;
                var pid = parseInt(b.getAttribute('data-pid'), 10);
                if (b.classList.contains('lt-draw')) return drawLotteryPrize(pid);
                if (b.classList.contains('lt-clr')) return resetLottery(pid);
                if (b.classList.contains('lt-pr-del')) return delLotteryPrize(pid);
                if (b.classList.contains('lt-prize-save')) {
                    return saveLotteryCfg().catch(function (e) { toast(e.message, true); });
                }
            });
        }

        // 筛选变化
        $('flt-status').addEventListener('change', renderMatches);
        $('flt-round').addEventListener('change', renderMatches);

        // 未上报名单 / 一键 @ 催报
        if ($('mch-notify')) $('mch-notify').addEventListener('click', openUnreported);
        // 本轮对阵＋职业 Ban：一键复制发群
        if ($('mch-ban-copy')) $('mch-ban-copy').addEventListener('click', function () {
            var t = banAnnounceText();
            if (!t) { toast('当前筛选范围内没有可发布的内容（该轮未启用职业 Ban，或还没有对阵）', true); return; }
            copyText(t).then(function () { toast('已复制「对阵＋职业 Ban」，可直接粘贴到群里'); })
                .catch(function () { toast('复制失败，请手动复制', true); });
        });
        ['ur-field', 'ur-fmt', 'ur-head', 'ur-foot'].forEach(function (id) {
            if (!$(id)) return;
            var h = function () { $('ur-out').value = buildUrText(); };
            $(id).addEventListener('input', h);
            $(id).addEventListener('change', h);
        });
        if ($('ur-copy')) $('ur-copy').addEventListener('click', function () {
            var t = $('ur-out').value;
            if (!t.trim()) { toast('没有可复制的内容', true); return; }
            copyText(t).then(function () { toast('催报文本已复制，可直接粘贴到群里'); })
                .catch(function () { toast('复制失败，请手动全选文本框内容复制', true); });
        });
        if ($('ur-txt')) $('ur-txt').addEventListener('click', function () {
            downloadText(urFileBase() + '.txt', $('ur-out').value, 'text/plain', true);
            toast('已下载 TXT');
        });
        if ($('ur-csv')) $('ur-csv').addEventListener('click', function () {
            downloadText(urFileBase() + '.csv', urCsv(), 'text/csv', true);
            toast('已导出战网 ID 名单 CSV');
        });
        qsa('[data-close="ur-modal"]').forEach(function (el) {
            el.addEventListener('click', closeUnreported);
        });

        // 一键结算待上报（用于切换「胜者上报」后遗留的旧上报）
        if ($('mch-auto-settle')) $('mch-auto-settle').addEventListener('click', function () {
            if (!window.confirm('将把「已有一方上报」的待定场次自动通过：\n· 胜者上报模式下，单方上报即可判定（上报称胜则其胜，称负则对手胜）；\n· 双方上报一致的一并通过；不一致的留待人工仲裁。\n已出结果（已通过/轮空）的场次不受影响。\n\n确定继续？')) return;
            api('auto_settle', { method: 'POST', body: {} })
                .then(function (j) { toast(j.message); return loadAdmin(); })
                .catch(function (e) { toast(e.message, true); });
        });

        // 赞助
        $('sp-cfg-save').addEventListener('click', saveSponsorCfg);
        $('rcpt-add').addEventListener('click', function () { doRcptOpen(0); });
        if ($('gift-add')) $('gift-add').addEventListener('click', function () { doGiftOpen(0); });
        if ($('bo-save')) $('bo-save').addEventListener('click', saveBounty);
        if ($('bo-sync-like')) $('bo-sync-like').addEventListener('click', syncBiliLike);

        // 表格操作（事件委托）
        document.body.addEventListener('click', function (e) {
            var b = e.target.closest ? e.target.closest('[data-act]') : null;
            if (!b) return;
            var act = b.getAttribute('data-act');
            var id = b.getAttribute('data-id');
            if (act === 'approve') {
                if (!window.confirm('通过该选手的报名？')) return;
                api('admin_player_decide', { method: 'POST', body: { uid: parseInt(id, 10), ok: true } })
                    .then(function (j) { toast(j.message); return loadAdmin(); })
                    .catch(function (e2) { toast(e2.message, true); });
            } else if (act === 'reject') {
                doRejectPlayer(id);
            } else if (act === 'sub-promote') {
                doSubPromote(id);
            } else if (act === 'reg-out') {
                doRegOut(id);
            } else if (act === 'view') {
                doViewMatch(parseInt(id, 10));
            } else if (act === 'judge') {
                doJudge(parseInt(id, 10));
            } else if (act === 'rematch') {
                doRematch(parseInt(id, 10));
            } else if (act === 'reopen') {
                doReopen(parseInt(id, 10));
            } else if (act === 'match-void') {
                doMatchVoid(parseInt(id, 10));
            } else if (act === 'card') {
                doCard(id);
            } else if (act === 'match-player') {
                doMatchPlayer(parseInt(id, 10));
            } else if (act === 'rcpt-edit') {
                doRcptOpen(parseInt(id, 10));
            } else if (act === 'rcpt-del') {
                if (!window.confirm('删除该收款人？其收款码图片将一并删除，历史赞助流水仍保留显示。确认？')) return;
                api('admin_recipient_del', { method: 'POST', body: { id: parseInt(id, 10) } })
                    .then(function (j) { toast(j.message); return loadAdmin(); })
                    .catch(function (e2) { toast(e2.message, true); });
            } else if (act === 'flow-confirm') {
                if (!window.confirm('确认该笔赞助已到账？确认后将在选手端赞助墙公示。')) return;
                api('admin_sponsor_decide', { method: 'POST', body: { flow_id: parseInt(id, 10), act: 'confirm' } })
                    .then(function (j) { toast(j.message); return loadAdmin(); })
                    .catch(function (e2) { toast(e2.message, true); });
            } else if (act === 'flow-del') {
                if (!window.confirm('删除该条赞助记录？凭证截图将一并删除。确认？')) return;
                api('admin_sponsor_decide', { method: 'POST', body: { flow_id: parseInt(id, 10), act: 'del' } })
                    .then(function (j) { toast(j.message); return loadAdmin(); })
                    .catch(function (e2) { toast(e2.message, true); });
            } else if (act === 'gift-edit') {
                doGiftOpen(parseInt(id, 10));
            } else if (act === 'gift-del') {
                if (!window.confirm('删除该条礼品赞助？礼品图片将一并删除，并从选手端赞助榜移除。确认？')) return;
                api('admin_sponsor_item_del', { method: 'POST', body: { id: parseInt(id, 10) } })
                    .then(function (j) { toast(j.message); return loadAdmin(); })
                    .catch(function (e2) { toast(e2.message, true); });
            } else if (act === 'pay-paid') {
                if (!window.confirm('确认已向该选手打款？确认后将标记为已打款。')) return;
                api('admin_payout_decide', { method: 'POST', body: { id: parseInt(id, 10), act: 'paid' } })
                    .then(function (j) { toast(j.message); return loadAdmin(); })
                    .catch(function (e2) { toast(e2.message, true); });
            } else if (act === 'pay-del') {
                if (!window.confirm('删除该条提现登记？收款码图片将一并删除，确认？')) return;
                api('admin_payout_decide', { method: 'POST', body: { id: parseInt(id, 10), act: 'del' } })
                    .then(function (j) { toast(j.message); return loadAdmin(); })
                    .catch(function (e2) { toast(e2.message, true); });
            } else if (act === 'acc-grant' || act === 'acc-revoke') {
                var grant = act === 'acc-grant';
                var who = id;
                if (!window.confirm(grant
                    ? '确认将账号「' + who + '」设为管理员？该账号登录后即可直接进入本后台管理全部赛事数据。'
                    : '确认取消账号「' + who + '」的管理员权限？')) return;
                api('admin_set_admin', { method: 'POST', body: { username: who, adm: grant } })
                    .then(function (j) { toast(j.message); return loadAccounts(); })
                    .catch(function (e2) { toast(e2.message, true); });
            } else if (act === 'stream-approve') {
                if (!window.confirm('通过该直播 / 转播申请？通过后将展示在选手端赛事页。建议先点开链接确认直播间内容合规。')) return;
                api('stream_review', { method: 'POST', body: { id: parseInt(id, 10), op: 'approve' } })
                    .then(function (j) { toast(j.message); return loadAdmin(); })
                    .catch(function (e2) { toast(e2.message, true); });
            } else if (act === 'stream-del') {
                if (!window.confirm('删除该条直播 / 转播申请？')) return;
                api('stream_review', { method: 'POST', body: { id: parseInt(id, 10), op: 'delete' } })
                    .then(function (j) { toast(j.message); return loadAdmin(); })
                    .catch(function (e2) { toast(e2.message, true); });
            } else if (act === 'next-round') {
                // 修复：不依赖前端可能滞后的 roundStats 本地预判（判定刚落盘时点按钮会因旧数据
                // 走 toast 分支直接 return，表现为“点了没反应”）。
                // 改为直接请求后端：后端 next_round 会以最新数据返回明确成功信息或错误提示。
                if (!window.confirm('确认开启下一轮？将为晋级的选手生成下一轮对阵，并立即对选手可见。')) return;
                api('next_round', { method: 'POST', body: {} })
                    .then(function (j) { toast(j.message); return loadAdmin(); })
                    .catch(function (e2) { toast(e2.message, true); });
            } else if (act === 'redraw-next') {
                if (!window.confirm('确认重新抽签重排？将把晋级者重新随机配对（同战队尽量错开）并立即对选手可见。\n只能对「还没开打」的那一轮生效；可反复重抽。')) return;
                api('redraw_next', { method: 'POST', body: {} })
                    .then(function (j) { toast(j.message); return loadAdmin(); })
                    .catch(function (e2) { toast(e2.message, true); });
            } else if (act === 'to-roundtable') {
                if (!window.confirm('确认把本赛事转入【圆桌赛制】？\n\n· 已打完的预选签表会保留为「预选赛段」（成绩不动）；\n· 预选打完后生成「分桌排阵草稿」（仅后台可见）：可预览、点选手交换所在桌；\n· 点「确认发布」后各桌才正式开赛、选手端才看到分桌；\n· 系统会先自动备份原对阵数据；\n· 此操作不可撤销（如需还原请用数据目录里的 matches-backup 文件）。\n\n确定继续？')) return;
                api('to_roundtable', { method: 'POST', body: {} })
                    .then(function (j) { toast(j.message); return loadAdmin(); })
                    .catch(function (e2) { toast(e2.message, true); });
            } else if (act === 'rt-shuffle') {
                if (!window.confirm('重新随机分桌？\n\n会覆盖当前排阵草稿（仍未发布，选手端看不到）。')) return;
                api('rt_tables_shuffle', { method: 'POST', body: {} })
                    .then(function (j) { state.rtDraft = j.rtDraft || state.rtDraft; renderRoundBar(); toast(j.message); })
                    .catch(function (e2) { toast(e2.message, true); });
            } else if (act === 'rt-publish') {
                if (!window.confirm('确认发布当前排阵？\n\n· 立即写入正式分桌，各桌同步开赛；\n· 选手端立刻可见分桌与对阵；\n· 系统会先自动备份原对阵数据；\n· 发布后本面板即关闭（如需再改请用「重置赛事」或数据目录里的 matches-backup 还原）。\n\n确定发布？')) return;
                api('rt_tables_publish', { method: 'POST', body: {} })
                    .then(function (j) { toast(j.message); return loadAdmin(); })
                    .catch(function (e2) { toast(e2.message, true); });
            } else if (act === 'rt-clear-sel') {
                rtSel = null; renderRoundBar();
            } else if (act === 'admin_ban_reset') {
                if (!window.confirm('确认重置本场职业 Ban？双方选手需要重新提交。')) return;
                api('admin_ban_reset', { method: 'POST', body: { match_id: id } })
                    .then(function (j) { toast(j.message); return loadAdmin(); })
                    .catch(function (e2) { toast(e2.message, true); });
            }
        });

        // 弹窗内截图/收款码缩略图放大
        document.body.addEventListener('click', function (e) {
            var img = e.target.closest ? e.target.closest('.tg-shot, .qr-thumb') : null;
            if (img) {
                var src = img.getAttribute('data-src') || img.src;
                var ov = document.createElement('div');
                ov.className = 'tg-zoom';
                var im2 = document.createElement('img');
                im2.src = src;
                ov.appendChild(im2);
                ov.addEventListener('click', function () { ov.remove(); });
                document.body.appendChild(ov);
            }
        });
    }

    function adminLogin() {
        var pwd = $('adm-pass').value;
        var msg = $('adm-login-msg');
        if (!pwd) { msg.textContent = '请输入管理密码'; return; }
        api('login', {
            method: 'POST',
            body: { role: 'admin', password: pwd, remember: $('adm-remember').checked }
        }).then(function (j) {
            toast(j.message);
            return EVENT_SLUG ? loadAdmin() : loadPickerEvents();
        }).catch(function (e) { msg.textContent = e.message; });
    }

    function adminLoginAcc() {
        var username = $('adm-account').value.trim();
        var pwd = $('adm-acc-pass').value;
        var msg = $('adm-login-msg');
        if (!username || !pwd) { msg.textContent = '请输入管理员账号和密码'; return; }
        api('login', {
            method: 'POST',
            body: { username: username, password: pwd, remember: $('adm-remember').checked }
        }).then(function (j) {
            if (j.admin) {
                toast('欢迎，' + j.nick + '（管理员账号）');
                $('adm-login').hidden = true;
                return EVENT_SLUG ? loadAdmin() : loadPickerEvents();
            }
            msg.textContent = '该账号不是管理员账号。请先使用管理密码登录后台，在「管理员账号」页把此账号设为管理员。';
        }).catch(function (e) { msg.textContent = e.message; });
    }

    function toggleLoginMode() {
        var acc = $('adm-login-acc');
        var pwdBox = $('adm-login-pwd');
        var link = $('adm-mode-link');
        var showAcc = acc.hidden;
        acc.hidden = !showAcc;
        pwdBox.hidden = showAcc;
        link.textContent = showAcc ? '使用管理密码登录' : '使用管理员账号登录';
        if (showAcc) $('adm-account').focus(); else $('adm-pass').focus();
    }

    /* ---------- 玩家管理（站点级：检索 / 重置密码 / 操作日志） ---------- */
    function loadUsers() {
        var q = ($('u-q') ? $('u-q').value.trim() : '');
        var mode = ($('u-mode') ? $('u-mode').value : 'like');
        var msg = $('u-msg');
        if (msg) msg.textContent = q ? '检索中…' : '';
        return api('admin_user_search', { query: 'q=' + encodeURIComponent(q) + '&mode=' + encodeURIComponent(mode) })
            .then(function (j) {
                renderUsers(j.users || []);
                renderUserAudit(j.audit || []);
                if (msg) {
                    msg.textContent = j.q
                        ? ('匹配 ' + (j.users || []).length + ' 个账号'
                            + ((j.users || []).length >= 50 ? '（仅显示前 50 个，请细化关键词）' : '')
                            + '；账号库共 ' + j.total + ' 个')
                        : ('账号库共 ' + j.total + ' 个账号，输入战网 ID 或用户名开始检索');
                }
            })
            .catch(function (e) { if (msg) msg.textContent = e.message; });
    }

    function renderUsers(list) {
        var tb = $('u-body');
        if (!tb) return;
        if (!list.length) {
            tb.innerHTML = '<tr><td colspan="9" class="tg-hint">没有匹配的账号</td></tr>';
            return;
        }
        tb.innerHTML = list.map(function (u, i) {
            var role = u.admin ? '<span class="badge on">管理员</span>' : '<span class="badge off">玩家</span>';
            var tags = [];
            if (u.wx) tags.push('微信');
            if (u.mp) tags.push('小程序');
            /* 被合并掉的旧号：直接写清「已并到哪个主账号」，否则同名两个账号不知道用哪个 */
            if (u.merged) {
                tags.push('<b style="color:var(--red)">已合并</b>');
                tags.push('<b style="color:var(--red)">→ 主账号 ' + esc(u.mergedToName || ('#' + (u.mergedInto || '?'))) +
                    (u.mergedToUser ? '（' + esc(u.mergedToUser) + '）' : '') + '，请用主账号登录</b>');
            }
            if (!(u.regs || []).length) tags.push('未报名');
            /* 战网 ID：账号里登记的优先；账号没登记就显示「赛事报名时填写的」并标出来源 */
            var bt;
            if (u.battletag) {
                bt = esc(u.battletag) +
                    (u.btFrom === 'event'
                        ? '<br><small style="color:var(--gold)">来自「' + esc(u.btEvent || '赛事') + '」报名</small>'
                        : '');
            } else {
                bt = '<span class="tg-hint">未登记</span>';
            }
            /* 其它赛事报名时用过的战网 ID（最多再列 2 条，避免撑爆单元格） */
            var others = (u.regs || []).filter(function (r) { return r.battletag !== u.battletag; });
            if (others.length) {
                bt += '<br><small style="color:var(--text-muted)">' +
                    others.slice(0, 2).map(function (r) {
                        return esc(r.event) + '：' + esc(r.battletag);
                    }).join('<br>') +
                    (others.length > 2 ? '<br>…等 ' + others.length + ' 场' : '') + '</small>';
            }
            return '<tr' + (u.merged ? ' style="opacity:.68"' : '') + '>' +
                '<td>' + (i + 1) + '</td>' +
                '<td><code style="color:var(--gold)">#' + u.uid + '</code></td>' +
                '<td>' + esc(u.username) + '</td>' +
                '<td>' + esc(u.nick) +
                    (tags.length ? ' <small style="color:var(--text-muted)">' + tags.join('·') + '</small>' : '') + '</td>' +
                '<td>' + bt + '</td>' +
                '<td>' + esc(u.server || '—') + '</td>' +
                '<td>' + (u.contact ? esc(u.contact) : '—') + '</td>' +
                '<td><small style="color:var(--text-muted)">' + esc(u.reg || '—') + '</small></td>' +
                '<td>' + role + '</td>' +
                '<td>' + (u.merged
                    ? '<span class="tg-hint" style="color:var(--red)">旧号已并走</span>'
                    : '<button type="button" class="admin-btn danger u-reset" data-uid="' + u.uid +
                      '" data-name="' + esc(u.username) + '" data-nick="' + esc(u.nick) + '">重置密码</button>') + '</td>' +
                '</tr>';
        }).join('');
    }

    function renderUserAudit(list) {
        var tb = $('u-log');
        if (!tb) return;
        var total = $('u-log-total');
        if (total) total.textContent = list.length ? ('最近 ' + list.length + ' 条') : '';
        if (!list.length) {
            tb.innerHTML = '<tr><td colspan="6" class="tg-hint">暂无操作记录</td></tr>';
            return;
        }
        var TYPE = { reset_password: '重置密码', edit_user: '编辑资料' };
        tb.innerHTML = list.map(function (r) {
            return '<tr>' +
                '<td><small style="color:var(--text-muted)">' + esc(r.at) + '</small></td>' +
                '<td>' + esc(TYPE[r.type] || r.type) + '</td>' +
                '<td>' + esc(r.adminName) + ' <small style="color:var(--text-muted)">#' + r.adminUid + '</small></td>' +
                '<td>' + esc(r.targetName) + ' <small style="color:var(--text-muted)">#' + r.targetUid + '</small></td>' +
                '<td><small style="color:var(--text-muted)">' + esc(r.detail) + '</small></td>' +
                '<td><small style="color:var(--text-muted)">' + esc(r.ip) + '</small></td>' +
                '</tr>';
        }).join('');
    }

    /** 重置玩家密码为 666666：二次确认 → 成功后给出可复制的提示 */
    function resetUserPw(uid, username, nick) {
        if (!uid) return;
        var label = username || nick || ('#' + uid);
        if (!window.confirm('确认将玩家 ' + label + ' 密码重置为 666666？\n\n重置后该玩家所有登录状态会立即失效，需用新密码重新登录。')) return;
        api('admin_user_reset_pw', { method: 'POST', body: { uid: uid } }).then(function (j) {
            var msg = $('u-msg');
            if (msg) {
                msg.innerHTML = '✅ ' + esc(j.message) +
                    '　<button type="button" class="admin-btn ghost" id="u-copy">复制新密码 666666</button>';
                var cp = $('u-copy');
                if (cp) cp.addEventListener('click', function () { copyText('666666'); toast('已复制：666666'); });
            }
            toast('已重置为 666666');
            loadUsers();
        }).catch(function (e) { toast(e.message, true); });
    }

    /* ---------- 管理员账号管理 ---------- */
    function loadAccounts() {
        return api('admin_accounts').then(function (j) {
            renderAccounts(j.users || []);
        }).catch(function (e) { toast(e.message, true); });
    }

    function renderAccounts(list) {
        var tip = $('acc-tip');
        tip.innerHTML = '“管理员账号”就是选手账号本身。账号设为管理员后，用该账号登录即拥有后台全部权限，且与选手端登录互通（同一浏览器会话），无需再记管理密码。<br>' +
            '首次使用：先用<b>管理密码</b>登录本后台 → 在下方把要用的账号<b>设为管理员</b> → 之后用账号登录即可。<br>' +
            '共 ' + list.length + ' 个账号' + (list.length === 0 ? '（暂无人注册：选手在选手端注册账号后会出现在这里）' : '') + '。';
        var rows = list.map(function (u) {
            var btn = u.adm
                ? '<button type="button" class="admin-btn danger" data-act="acc-revoke" data-id="' + esc(u.username) + '">取消管理员</button>'
                : '<button type="button" class="admin-btn primary" data-act="acc-grant" data-id="' + esc(u.username) + '">设为管理员</button>';
            return '<tr>' +
                '<td>' + esc(u.username) + '</td>' +
                '<td>' + esc(u.nick) + '</td>' +
                '<td>' + esc(u.reg) + '</td>' +
                '<td>' + (u.adm ? '<span style="color:var(--gold);font-weight:600">主办方</span>' : '<span class="tg-hint">选手</span>') + '</td>' +
                '<td>' + btn + '</td>' +
                '</tr>';
        });
        $('acc-body').innerHTML = rows.join('') || '<tr><td colspan="5" class="tg-hint">暂无注册账号</td></tr>';
    }

    function saveSettings() {
        var body = {
            name: $('cf-name').value.trim(),
            subtitle: $('cf-subtitle').value.trim(),
            organizer: $('cf-organizer').value.trim(),
            contact: $('cf-contact').value.trim(),
            place: ($('cf-place') ? $('cf-place').value.trim() : ''),
            regDeadline: $('cf-regDeadline').value.trim(),
            regDeadlineNote: $('cf-regDeadlineNote').value.trim(),
            regOpenAt: $('cf-regOpenAt') ? $('cf-regOpenAt').value.trim() : '',
            regOpen: $('cf-regOpen').checked,
            autoApprove: $('cf-autoApprove').checked,
            hidden: ($('cf-hidden') ? $('cf-hidden').checked : false),
            /* 内部报名密码：留空 = 不修改；regPassClear=1 = 清除（正式开放） */
            regPass: ($('cf-regPass') ? $('cf-regPass').value.trim() : ''),
            regPassClear: ($('cf-regPassClear') ? $('cf-regPassClear').checked : false),
            regPassHint: ($('cf-regPassHint') ? $('cf-regPassHint').value.trim() : ''),
            regLimit: parseInt($('cf-regLimit').value, 10) || 0,
            subLimit: $('cf-subLimit') ? (parseInt($('cf-subLimit').value, 10) || 0) : 0,
            bestOf: parseInt($('cf-bestOf').value, 10) || 3,
            bestOfs: [],
            format: ($('cf-format') ? $('cf-format').value : 'single'),
            roundtable: collectRoundtable(),
            staged: collectStaged(),
            gfReset: ($('cf-gfReset') ? $('cf-gfReset').checked : true),
            deckRule: $('cf-deckRule').value,
            deckCount: parseInt($('cf-deckCount').value, 10) || 4,
            reportMode: ($('cf-reportMode') ? $('cf-reportMode').value : 'both'),
            cardScope: ($('cf-cardScope') ? $('cf-cardScope').value : 'all'),
            cardEnabled: !!($('cf-cardEnabled') || {}).checked,       // 选手卡开关（按赛事）
            banEnabled: ($('cf-banEnabled') ? $('cf-banEnabled').checked : false),
            banStartRound: Math.max(1, Math.min(16, parseInt(($('cf-banStartRound') || {}).value, 10) || 1)),
            rounds: collectRoundRows(),
            notice: $('cf-notice').value,
            schedule: $('cf-schedule').value,
            kickoff: $('cf-kickoff').value,
            intro: $('cf-intro').value,
            rules: $('cf-rules').value,
            groups: collectGroups()
        };
        /* 战队全交叉净胜赛：两队名（留空 = 关闭阵营战/战队赛）+ 每队人数 + 奖金结算参数 */
        if ($('cf-vs-a') || $('cf-vs-b')) {
            body.vsTeams = [
                { key: 'A', name: ($('cf-vs-a') ? $('cf-vs-a').value.trim() : '') },
                { key: 'B', name: ($('cf-vs-b') ? $('cf-vs-b').value.trim() : '') }
            ];
        }
        if ($('cf-vs-size')) {
            body.vsRoll = { teamSize: Math.max(2, Math.min(16, parseInt($('cf-vs-size').value, 10) || 8)) };
        }
        var po = collectPayout();
        if (po) body.payout = po;
        if (!body.name) { toast('赛事名称不能为空', true); return; }
        /* 预检只关心赛制，不需要图片：把群二维码的大 dataURL 摘掉，避免白传一遍 3MB */
        var pvBody = {};
        for (var pk in body) { if (Object.prototype.hasOwnProperty.call(body, pk)) pvBody[pk] = body[pk]; }
        if (pvBody.groups) {
            pvBody.groups = pvBody.groups.map(function (g) {
                return { type: g.type, name: g.name, id: g.id };
            });
        }
        // 赛事开赛、对阵已生成时：先让后端评估本次修改会影响哪些轮次，确认后再真正保存
        api('event_rule_preview', { method: 'POST', body: pvBody }).then(function (j) {
            var risk = j.risk || 'none';
            var changedLines = (j.lines || []).filter(function (s) { return !!s; });
            if (risk !== 'none' && changedLines.length) {
                var stageTxt = j.stage === 'finished' ? '赛事已结束'
                    : j.stage === 'active' ? ('赛事进行中（当前第 ' + (j.cur || 1) + ' 轮）')
                    : '赛事对阵已生成';
                var head = risk === 'high'
                    ? '【高风险】' + stageTxt + '，以下改动会直接影响正在进行/待上报的比赛场次：'
                    : stageTxt + '，以下赛制改动请确认：';
                var lines = [head, ''];
                changedLines.forEach(function (s) { lines.push('· ' + s); });
                lines.push('', '规则会在保存后立即生效；对已结束轮次的修改只会更新页面标注，不会改动已锁定的成绩。');
                if (!window.confirm(lines.join('\n'))) return;
            }
            return api('event_save', { method: 'POST', body: body });
        }).then(function (j) {
            if (!j) return;                       // 用户在确认框中点了“取消”
            toast(j.message);
            return loadAdmin();
        }).catch(function (e) { toast(e.message, true); });
    }
    /* ---------- 赛事交流群：微信群 / QQ 群各一条，支持上传二维码截图 ----------
       微信群只能扫码进群，所以这里以上传截图为主；QQ 群可以只填群号，也支持截图。
       截图走 dataURL 提交，后端存进本场 uploads/ 并把文件名记进 event.json。 */
    var grpImg     = { 1: '', 2: '' };    // 本次新选的截图（dataURL）
    var grpNote    = { 1: '', 2: '' };    // 压缩说明（如 2.3MB → 320KB）
    var grpClear   = { 1: false, 2: false };
    var grpOldFile = { 1: '', 2: '' };    // 已保存的截图文件名 / 地址

    /** 图片地址 → 可直接用的 URL（文件名走 group_media 接口读取） */
    function grpUrl(qr) {
        if (!qr) return '';
        if (/^(https?:\/\/|\/|images\/|img\/)/i.test(qr)) return qr;
        return 'api/tournament.php?action=group_media&e=' + encodeURIComponent(EVENT_SLUG) + '&file=' + encodeURIComponent(qr);
    }

    function renderGrpPrev(i) {
        var box = $('cf-g-p' + i);
        if (!box) return;
        var src = grpImg[i] || (grpClear[i] ? '' : grpUrl(grpOldFile[i]));
        box.innerHTML = src
            ? '<div style="display:flex;align-items:center;gap:10px">' +
              '<img src="' + esc(src) + '" alt="群二维码预览" style="width:120px;height:120px;object-fit:contain;background:#fff;border:1px solid var(--border);border-radius:10px">' +
              '<small class="tg-hint">' + (grpImg[i]
                    ? ('已选新截图（保存后生效）' + (grpNote[i] ? '<br>' + esc(grpNote[i]) : ''))
                    : '当前已保存的群二维码') + '</small></div>'
            : '<small class="tg-hint">未上传群二维码（' + (i === 1 ? '第一条' : '第二条') + '群）</small>';
        if ($('cf-g-c' + i)) $('cf-g-c' + i).hidden = !src;
    }

    /** 大图先用 canvas 压到「最长边 ≤ 1400px + JPEG 0.92」再上传：
        微信 / QQ 导出的群二维码截图动辄 3-5MB，原样上传很容易撞上服务器 post_max_size 而保存失败。 */
    function shrinkGrpImg(file, cb) {
        var url = URL.createObjectURL(file);
        var im = new Image();
        im.onload = function () {
            var out = null;
            try {
                var w = im.naturalWidth || 0, h = im.naturalHeight || 0;
                if (w > 0 && h > 0) {
                    var k  = Math.min(1, 1400 / Math.max(w, h));
                    var cw = Math.max(1, Math.round(w * k)), ch = Math.max(1, Math.round(h * k));
                    var cv = document.createElement('canvas');
                    cv.width = cw; cv.height = ch;
                    var cx = cv.getContext('2d');
                    cx.fillStyle = '#fff';                 // 透明 PNG 转 JPEG：铺白底，二维码边缘不发黑
                    cx.fillRect(0, 0, cw, ch);
                    cx.drawImage(im, 0, 0, cw, ch);
                    out = cv.toDataURL('image/jpeg', 0.92);
                }
            } catch (e) { out = null; }
            URL.revokeObjectURL(url);
            cb(out);
        };
        im.onerror = function () { URL.revokeObjectURL(url); cb(null); };
        im.src = url;
    }

    function pickGroupImg(i) {
        var input = $('cf-g-f' + i);
        var f = input && input.files && input.files[0];
        if (input) input.value = '';                 // 允许连续选同一个文件
        if (!f) return;
        if (!/^image\//i.test(f.type)) { toast('请选择图片文件（支持 PNG / JPG / WebP）', true); return; }
        if (f.size > 20 * 1024 * 1024) { toast('图片过大（超过 20MB），请先裁剪后再选', true); return; }

        var done = function (dataUrl, note) {
            grpImg[i] = dataUrl; grpClear[i] = false; grpNote[i] = note || '';
            renderGrpPrev(i);
            toast('已选好截图' + (note ? '（' + note + '）' : '') + '，别忘了点「保存设置」');
        };
        var readRaw = function () {
            var rd = new FileReader();
            rd.onload = function () { done(rd.result, ''); };
            rd.readAsDataURL(f);
        };
        if (f.size > 1.2 * 1024 * 1024) {            // 大图压一压再传，避免超过服务器上限
            toast('图片较大，正在自动压缩…');
            shrinkGrpImg(f, function (out) {
                if (out) { done(out, Math.round(f.size / 1024) + 'KB → ' + Math.round(out.length * 0.75 / 1024) + 'KB（已压缩）'); return; }
                readRaw();                            // 压缩失败就原图直传（小概率，会走后端校验）
            });
            return;
        }
        readRaw();
    }

    function collectGroups() {
        var groups = [];
        for (var i = 1; i <= 2; i++) {
            var type = $('cf-g-t' + i).value;
            var name = $('cf-g-n' + i).value.trim();
            var id = $('cf-g-i' + i).value.trim();
            var qr = grpImg[i] || (grpClear[i] ? '' : grpOldFile[i]);
            if (!type) continue;
            if (name === '' && id === '' && qr === '') continue;
            var g = { type: type, name: name, id: id, qr: qr };
            if (grpClear[i] && !grpImg[i]) g.clearQr = true;
            groups.push(g);
        }
        return groups;
    }

    function init() {
        bindEvents();
        if (EVENT_SLUG) {
            loadAdmin();           // 指定了赛事 → 直接进入该赛事后台
        } else {
            showPicker();          // 未指定 → 赛事选择 / 创建
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
