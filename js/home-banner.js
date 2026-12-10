/* ============================================================
   首页赛事通告横幅：展示「未结束」且配置了赛程安排（schedule / kickoff）
   的赛事，自动标注「即将开赛 / 开赛中」，点击直达赛事详情页。
   数据源：api/tournament.php 的 event_list
   ============================================================ */
(function () {
    'use strict';

    var sec = document.getElementById('home-banner');
    var box = document.getElementById('home-banner-box');
    if (!sec || !box) return;

    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }
    function kickTime(k) {
        if (!k) return null;
        var t = new Date(String(k).replace(/-/g, '/'));
        return isNaN(t.getTime()) ? null : t;
    }

    fetch('api/tournament.php?action=event_list', { credentials: 'same-origin' })
        .then(function (r) { return r.json(); })
        .then(function (j) {
            if (!j || !j.ok || !j.events) return;
            var now = new Date();
            var evs = (j.events || []).filter(function (e) {
                /* hidden=true 的赛事（如暂不开放的清风杯）不在首页出现，去掉该标记即可恢复展示 */
                if (e.hidden) return false;
                if (e.stage === 'finished') return false;
                /* 有赛程安排的、或正在开放报名的赛事都上首页通告 */
                return !!(e.schedule || e.kickoff || e.regOpen);
            });
            if (!evs.length) return;
            var h = '';

            /* 抽奖宣传：任何已开启抽奖的赛事都置顶宣传（不限赛程/报名状态） */
            (j.events || []).forEach(function (e) {
                if (e.hidden || !e.lottery) return;
                var L = e.lottery;
                var tag = L.drawn ? '<span class="hb-pill live">已开奖</span>'
                                  : '<span class="hb-pill soon">抽奖进行中</span>';
                var sub = L.drawAt
                    ? ('开奖时间 ' + L.drawAt + (L.claimMode === 'claim' ? ' · 打开赛事页领取抽签号' : ' · 抽签号已分配'))
                    : (L.claimMode === 'claim' ? '打开赛事页即可抽取 / 填写你的抽签号' : '抽签号已分配，打开赛事页看看你几号');
                if (L.rounds > 1) sub += ' · 共 ' + L.rounds + ' 轮抽奖';
                h += '<a class="hb-card hb-lottery" href="tournament.html?e=' + encodeURIComponent(e.slug) + '#lottery-promo-area">' +
                    '<span class="hb-ico">🎲</span>' +
                    '<span class="hb-main"><b>' + esc(e.name) + ' · ' + esc(L.title || '抽奖') + tag + '</b>' +
                    '<span class="hb-sub">' + esc(sub) + '</span></span>' +
                    '<span class="hb-go">参与抽奖 →</span></a>';
            });

            evs.forEach(function (e) {
                var open = !!e.regOpen;          // 报名中：直接把入口做成「立即报名」
                var soon;
                if (e.stage === 'signup') {
                    soon = true;
                } else {
                    var k = kickTime(e.kickoff);
                    soon = !!(k && now < k);
                }
                var tag = open
                    ? '<span class="hb-pill soon">报名中</span>'
                    : (soon ? '<span class="hb-pill soon">即将开赛</span>'
                            : '<span class="hb-pill live">开赛中</span>');
                var sub = e.schedule || (open ? '报名进行中，点击填写战网 ID 即可参赛' : e.subtitle) || '';
                h += '<a class="hb-card" href="tournament.html?e=' + encodeURIComponent(e.slug) +
                    (open ? '#join' : '') + '">' +
                    '<span class="hb-ico">' + (open ? '📝' : '🏆') + '</span>' +
                    '<span class="hb-main"><b>' + esc(e.name) + tag + '</b>' +
                    (sub ? '<span class="hb-sub">' + esc(sub) + '</span>' : '') + '</span>' +
                    '<span class="hb-go">' + (open ? '立即报名 →' : '进入赛事 · 对阵 / 直播 →') + '</span></a>';
            });

            if (!h) return;
            box.innerHTML = h;
            sec.hidden = false;
        })
        .catch(function () { /* 网络错误静默：首页其余模块不受影响 */ });
})();
