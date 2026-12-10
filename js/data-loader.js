/* ============================================================
   数据加载器 —— PHP API 优先，静态 JSON 回退
   ------------------------------------------------------------
   部署在启用了 PHP 的站点时：走 api/cards.php（与许愿墙接口同模式），
   数据更新只需替换 data/*.json，页面自动生效；
   部署在纯静态站点时：自动回退为直接 fetch data/*.json，同样可用。
   制作者：大神丨啤酒屋南曦
   ============================================================ */
(function (global) {
    'use strict';

    const API = 'api/cards.php';
    const STATIC_FILES = ['data/ranked_3.json', 'data/ranked_4-10.json'];

    async function fetchJson(url) {
        const res = await fetch(url, { headers: { 'Accept': 'application/json' } });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
    }

    async function loadStaticCards() {
        const lists = await Promise.all(STATIC_FILES.map(fetchJson));
        return lists.reduce(function (acc, arr) {
            return acc.concat(Array.isArray(arr) ? arr : []);
        }, []);
    }

    async function loadApiCards(params) {
        const qs = params ? '?' + new URLSearchParams(params).toString() : '';
        const j = await fetchJson(API + qs);
        if (!j || j.ok !== true || !Array.isArray(j.list)) throw new Error('API 数据格式异常');
        return j.list;
    }

    // 加载全部卡牌：API 优先，失败回退静态文件
    async function loadCards(params) {
        try {
            return await loadApiCards(params);
        } catch (e) {
            return loadStaticCards();
        }
    }

    // 加载费用段平均分汇总：API 优先，失败则本地计算
    async function loadSummary() {
        try {
            const j = await fetchJson(API + '?summary=1');
            if (j && j.ok === true && Array.isArray(j.list)) return j.list;
            throw new Error('API summary 异常');
        } catch (e) {
            const cards = await loadStaticCards();
            return computeSummary(cards);
        }
    }

    // 本地计算费用段平均分（API 不可用时的回退）
    function computeSummary(cards) {
        const groups = new Map();
        for (const c of cards) {
            if (!groups.has(c.cost)) groups.set(c.cost, []);
            groups.get(c.cost).push(c);
        }
        const costs = [...groups.keys()].sort((a, b) => a - b);
        const avg = (arr, key) => +(arr.reduce((s, c) => s + c[key], 0) / arr.length).toFixed(2);
        return costs.map(function (cost) {
            const list = groups.get(cost);
            let maxCard = list[0];
            for (const c of list) if (c.totalScore > maxCard.totalScore) maxCard = c;
            return {
                cost: cost,
                n: list.length,
                stat: avg(list, 'statScore'),
                kw: avg(list, 'keywordScore'),
                neg: avg(list, 'drawbackPenalty'),
                total: avg(list, 'totalScore'),
                maxName: maxCard.name,
                maxScore: +maxCard.totalScore.toFixed(1),
            };
        });
    }

    // 文本转义
    function esc(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    global.HSData = { loadCards, loadSummary, computeSummary, esc };
})(window);
