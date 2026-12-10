/* ============================================================
   社区额外加分投票模块 —— HSVote
   ------------------------------------------------------------
   依赖后端 api/vote.php（宝塔 + PHP 环境）。
   后端不可用（纯静态部署）时自动降级为"不可投票"，
   页面照常显示基础评分，仅隐藏 +1 按钮。
   制作者：大神丨啤酒屋南曦
   ============================================================ */
(function (global) {
    'use strict';

    var API = 'api/vote.php';
    var state = { ok: false, votes: {}, mine: {} };

    /** 加载投票数据（失败静默降级，不阻断页面） */
    function load() {
        return fetch(API, { headers: { 'Accept': 'application/json' } })
            .then(function (r) {
                if (!r.ok) throw new Error('HTTP ' + r.status);
                return r.json();
            })
            .then(function (j) {
                if (!j || j.ok !== true) throw new Error('投票接口异常');
                state.ok = true;
                state.votes = j.votes || {};
                state.mine = {};
                (j.mine || []).forEach(function (id) { state.mine[id] = true; });
                return state;
            })
            .catch(function () {
                state.ok = false;
                return state;
            });
    }

    /** 为一张卡 +1 分 */
    function vote(id) {
        if (!state.ok) return Promise.reject(new Error('投票功能暂不可用'));
        return fetch(API, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: id })
        })
            .then(function (r) { return r.json(); })
            .then(function (j) {
                if (!j || j.ok !== true) throw new Error((j && j.message) || '投票失败');
                state.votes[id] = j.score;
                state.mine[id] = true;
                return state;
            });
    }

    function scoreOf(id) { return state.votes[id] || 0; }
    function hasVoted(id) { return !!state.mine[id]; }
    function isOk() { return state.ok; }

    global.HSVote = { load: load, vote: vote, scoreOf: scoreOf, hasVoted: hasVoted, isOk: isOk };
})(window);
