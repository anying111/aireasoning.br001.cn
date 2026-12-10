/* ============================================================
   费用段平均分对比页逻辑 —— 柱状图 / 折线图 / 下钻明细
   纯 SVG 渲染，无第三方依赖。制作者：大神丨啤酒屋南曦
   ============================================================ */
(function () {
    'use strict';

    var summary = [];
    var allCards = [];
    var els = {
        area: document.getElementById('chart-area'),
        detail: document.getElementById('detail-card'),
        detailTitle: document.getElementById('detail-title'),
        detailGrid: document.getElementById('detail-grid'),
        back: document.getElementById('detail-back'),
    };

    // ---------- 柱状图 ----------
    function barChart(rows) {
        var W = 880, H = 420, mL = 64, mR = 24, mT = 50, mB = 56;
        var plotW = W - mL - mR, plotH = H - mT - mB;
        var yMax = Math.max(1, Math.ceil(Math.max.apply(null, rows.map(function (r) { return r.total; })) / 2) * 2);
        var slot = plotW / rows.length;
        var barW = Math.min(64, slot * 0.56);
        var out = [];

        for (var g = 0; g <= 2; g++) {
            var v = (yMax / 2) * g;
            var y = plotH - (v / yMax) * plotH;
            out.push('<line x1="0" y1="' + y + '" x2="' + plotW + '" y2="' + y + '" stroke="#2c3650" stroke-width="1"/>');
            out.push('<text x="-10" y="' + (y + 4) + '" text-anchor="end" font-size="12" fill="#9aa3b5">' + v + '</text>');
        }
        out.push('<line x1="0" y1="' + plotH + '" x2="' + plotW + '" y2="' + plotH + '" stroke="#4a5670" stroke-width="1.5"/>');

        rows.forEach(function (r, i) {
            var cx = slot * (i + 0.5);
            var h = (r.total / yMax) * plotH;
            var x = cx - barW / 2;
            var y = plotH - h;
            out.push(
                '<title>' + r.cost + ' 费 平均综合分 ' + r.total.toFixed(2) + ' 分（' + r.n + ' 张）· 点击查看明细</title>' +
                '<rect class="bar" onclick="HSCompare.showDetail(' + r.cost + ')" x="' + x + '" y="' + y +
                '" width="' + barW + '" height="' + h + '" rx="6" fill="#4f9df7"/>'
            );
            out.push('<text x="' + cx + '" y="' + (y - 8) + '" text-anchor="middle" font-size="14" font-weight="700" fill="#f0c96f">' + r.total.toFixed(1) + '</text>');
        });
        rows.forEach(function (r, i) {
            var cx = slot * (i + 0.5);
            out.push('<text x="' + cx + '" y="' + (plotH + 26) + '" text-anchor="middle" font-size="15" font-weight="600" fill="#eef1f7">' + r.cost + ' 费</text>');
            out.push('<text x="' + cx + '" y="' + (plotH + 45) + '" text-anchor="middle" font-size="11" fill="#9aa3b5">' + r.n + ' 张 · 点击查看</text>');
        });
        return '<svg class="chart" viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="各费用段平均综合分对比">' +
            '<g transform="translate(' + mL + ',' + mT + ')">' + out.join('') + '</g>' +
            '<text x="' + mL + '" y="26" font-size="17" font-weight="700" fill="#eef1f7">各费用段平均综合分对比（点击柱子查看该费用卡牌明细）</text>' +
            '</svg>';
    }

    // ---------- 折线图 ----------
    function lineChart(rows) {
        var W = 880, H = 420, mL = 64, mR = 24, mT = 50, mB = 56;
        var plotW = W - mL - mR, plotH = H - mT - mB;
        var maxV = Math.max.apply(null, rows.map(function (r) {
            return Math.max(r.total, r.stat, r.kw);
        }));
        var yMax = Math.max(1, Math.ceil(maxV / 2) * 2);
        var slot = plotW / (rows.length - 1);
        var X = function (i) { return mL + slot * i; };
        var Y = function (v) { return mT + plotH - (v / yMax) * plotH; };
        var series = [
            { key: 'total', label: '平均综合分', color: '#f0c96f' },
            { key: 'stat', label: '平均身材分', color: '#4f9df7' },
            { key: 'kw', label: '平均词条分', color: '#6fd08c' },
        ];
        var out = [];

        for (var g = 0; g <= 2; g++) {
            var v = (yMax / 2) * g;
            var y = Y(v);
            out.push('<line x1="' + mL + '" y1="' + y + '" x2="' + (W - mR) + '" y2="' + y + '" stroke="#2c3650" stroke-width="1"/>');
            out.push('<text x="' + (mL - 10) + '" y="' + (y + 4) + '" text-anchor="end" font-size="12" fill="#9aa3b5">' + v + '</text>');
        }
        out.push('<line x1="' + mL + '" y1="' + Y(0) + '" x2="' + (W - mR) + '" y2="' + Y(0) + '" stroke="#4a5670" stroke-width="1.5"/>');

        series.forEach(function (s) {
            var pts = rows.map(function (r, i) {
                return X(i) + ',' + Y(r[s.key]);
            }).join(' ');
            out.push('<polyline points="' + pts + '" fill="none" stroke="' + s.color + '" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>');
            rows.forEach(function (r, i) {
                out.push(
                    '<title>' + r.cost + ' 费 ' + s.label + ' ' + r[s.key].toFixed(2) + ' · 点击查看明细</title>' +
                    '<circle class="dot" onclick="HSCompare.showDetail(' + r.cost + ')" cx="' + X(i) + '" cy="' + Y(r[s.key]) +
                    '" r="5" fill="' + s.color + '" stroke="#0b0e14" stroke-width="1.5"/>'
                );
            });
        });

        rows.forEach(function (r, i) {
            out.push('<text x="' + X(i) + '" y="' + (H - mB + 26) + '" text-anchor="middle" font-size="15" font-weight="600" fill="#eef1f7">' + r.cost + ' 费</text>');
        });
        var lx = W - mR - 330;
        series.forEach(function (s) {
            out.push(
                '<rect x="' + lx + '" y="16" width="14" height="14" rx="3" fill="' + s.color + '"/>' +
                '<text x="' + (lx + 20) + '" y="28" font-size="13" fill="#eef1f7">' + s.label + '</text>'
            );
            lx += 110;
        });
        out.push('<text x="' + mL + '" y="26" font-size="17" font-weight="700" fill="#eef1f7">各费用段平均分趋势（点击数据点查看该费用卡牌明细）</text>');
        return '<svg class="chart" viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="各费用段平均分趋势">' + out.join('') + '</svg>';
    }

    // ---------- 汇总表格 ----------
    function summaryTable(rows) {
        var overall = rows.reduce(function (acc, r) {
            acc.n += r.n;
            acc.stat += r.stat * r.n;
            acc.kw += r.kw * r.n;
            acc.neg += r.neg * r.n;
            acc.total += r.total * r.n;
            return acc;
        }, { n: 0, stat: 0, kw: 0, neg: 0, total: 0 });
        var div = function (a, b) { return b ? +(a / b).toFixed(2) : 0; };

        var rowsHtml = rows.map(function (r) {
            return '<tr style="cursor:pointer" onclick="HSCompare.showDetail(' + r.cost + ')" title="点击查看 ' + r.cost + ' 费卡牌明细">' +
                '<td class="num"><b>' + r.cost + ' 费</b></td>' +
                '<td class="num">' + r.n + '</td>' +
                '<td class="num">' + r.stat.toFixed(2) + '</td>' +
                '<td class="num">' + r.kw.toFixed(2) + '</td>' +
                '<td class="num neg">' + r.neg.toFixed(2) + '</td>' +
                '<td class="num tot">' + r.total.toFixed(2) + '</td>' +
                '<td>' + HSData.esc(r.maxName) + '（' + r.maxScore + '）</td></tr>';
        }).join('');

        return '<div class="tbl-wrap"><table class="data-table"><thead><tr>' +
            '<th>费用</th><th>卡牌数</th><th>平均身材分</th><th>平均词条分</th><th>平均负面扣分</th><th>平均综合分</th><th>该费最高分随从</th>' +
            '</tr></thead><tbody>' + rowsHtml +
            '<tr><td><b>全部</b></td><td class="num"><b>' + overall.n + '</b></td>' +
            '<td class="num"><b>' + div(overall.stat, overall.n).toFixed(2) + '</b></td>' +
            '<td class="num"><b>' + div(overall.kw, overall.n).toFixed(2) + '</b></td>' +
            '<td class="num neg"><b>' + div(overall.neg, overall.n).toFixed(2) + '</b></td>' +
            '<td class="num tot"><b>' + div(overall.total, overall.n).toFixed(2) + '</b></td><td></td></tr>' +
            '</tbody></table></div>';
    }

    // ---------- 下钻明细 ----------
    function showDetail(cost) {
        var list = allCards.filter(function (c) { return c.cost === cost; });
        if (!list.length) return;
        list.sort(function (a, b) { return b.totalScore - a.totalScore || (b.attack + b.health) - (a.attack + a.health); });

        els.detailTitle.textContent = cost + ' 费随从详细评分（共 ' + list.length + ' 张，按综合分降序）';
        els.detailGrid.innerHTML = list.map(function (c, i) {
            var kw = c.goodKeywords.length
                ? c.goodKeywords.map(function (k) { return '<span class="kw-tag">' + HSData.esc(k) + '</span>'; }).join('')
                : '<span style="color:var(--text-muted);font-size:12px">—</span>';
            var eff = c.text ? HSData.esc(c.text) : '—';
            return '<div style="background:#121828;border:1px solid var(--border);border-radius:12px;padding:14px">' +
                '<div style="display:flex;justify-content:space-between;gap:8px;align-items:baseline">' +
                '<b style="font-size:15px">' + HSData.esc(c.name) + '</b>' +
                '<span style="color:var(--text-muted);font-size:12px;flex-shrink:0">#' + (i + 1) + '</span></div>' +
                '<div style="display:flex;gap:10px;align-items:baseline;margin:6px 0 8px;flex-wrap:wrap">' +
                '<span style="font-size:24px;font-weight:800">' + c.attack + '/' + c.health + '</span>' +
                '<span style="font-size:12px;color:var(--text-muted)">' + HSData.esc(c.class) + ' · ' + HSData.esc(c.rarity) + '</span></div>' +
                '<div style="margin-bottom:8px">' + kw + '</div>' +
                '<div style="display:flex;justify-content:space-between;border-top:1px dashed var(--border);padding-top:8px;font-size:12px;color:var(--text-muted)">' +
                '<span>身材<br><b style="color:var(--text);font-size:15px">' + c.statScore + '</b></span>' +
                '<span>词条<br><b style="color:var(--text);font-size:15px">' + c.keywordScore + '</b></span>' +
                '<span>负面<br><b style="color:var(--red);font-size:15px">' + c.drawbackPenalty + '</b></span>' +
                '<span>综合<br><b style="color:var(--gold);font-size:15px">' + c.totalScore.toFixed(1) + '</b></span></div>' +
                '<div style="font-size:12px;line-height:1.6;color:var(--text-muted);margin-top:8px">' + eff + '</div>' +
                '</div>';
        }).join('');

        els.detail.style.display = 'block';
        els.detail.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    function back() {
        els.detail.style.display = 'none';
        window.scrollTo({ top: 0, behavior: 'smooth' });
    }

    // ---------- 渲染主区域 ----------
    function render() {
        els.area.innerHTML =
            '<div class="panel" style="margin-bottom:20px">' + barChart(summary) + '</div>' +
            '<div class="panel" style="margin-bottom:20px">' + lineChart(summary) + '</div>' +
            '<h2 style="font-size:1.15rem;margin-bottom:12px">平均分一览（点击行查看该费用卡牌明细）</h2>' +
            summaryTable(summary);
    }

    // ---------- 初始化 ----------
    Promise.all([HSData.loadSummary(), HSData.loadCards()]).then(function (res) {
        summary = res[0];
        allCards = res[1];
        if (!summary.length) {
            els.area.innerHTML = '<div class="error-tip">暂无数据，请先运行评分脚本生成 data 文件。</div>';
            return;
        }
        render();
    }).catch(function (e) {
        els.area.innerHTML = '<div class="error-tip">数据加载失败：' + HSData.esc(e.message) + '</div>';
    });

    els.back.addEventListener('click', back);

    // 暴露给 SVG 内联 onclick 使用
    window.HSCompare = { showDetail: showDetail, back: back };
})();
