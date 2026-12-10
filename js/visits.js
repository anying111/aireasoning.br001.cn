/* ============================================================
   全站访问统计 —— 每个页面加载时上报一次访问（PV）
   · 所有页面：静默 POST api/visit.php 计数，无界面、失败不打扰用户；
   · 首页：若页面上存在 #visit-stats / #visit-chart，
     额外渲染统计卡片 + 近 14 天访问趋势 SVG 图（纯手绘，无第三方依赖）。
   依赖后端 api/visit.php；纯静态环境自动静默降级。
   制作者：大神丨啤酒屋南曦
   ============================================================ */
(function () {
    'use strict';

    var statsEl = document.getElementById('visit-stats');
    var chartEl = document.getElementById('visit-chart');
    var noteEl = document.getElementById('visit-note');
    // 只有首页放了统计面板；其它页面只上报、不渲染任何界面
    var hasPanel = !!(statsEl && chartEl);

    function esc(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function num(n) {
        return Number(n || 0).toLocaleString('en-US');
    }

    function setNum(id, v) {
        var el = document.getElementById(id);
        if (el) el.textContent = v;
    }

    function fail(msg) {
        if (!hasPanel) return; // 无统计面板的页面静默失败
        setNum('v-total', '—');
        setNum('v-today', '—');
        setNum('v-today-uv', '—');
        setNum('v-uv', '—');
        chartEl.innerHTML = '<div class="error-tip">' + esc(msg) + '</div>';
        if (noteEl) {
            noteEl.textContent = '访问统计需要 PHP 接口（api/visit.php）支持：纯静态托管或直接双击打开页面时无法记录与展示。';
        }
    }

    // ---------- 图例 ----------
    function legendHtml() {
        return '<div class="visit-legend">' +
            '<span><i class="legend-dot" style="background:#4f9df7"></i>浏览次数（PV）</span>' +
            '<span><i class="legend-dot" style="background:#6fd08c"></i>独立访客（UV）</span>' +
            '<span><i class="legend-dot" style="background:#f3cd74"></i>今日</span>' +
            '</div>';
    }

    // ---------- 近 14 天趋势：PV 柱 + UV 折线 ----------
    function chartHtml(days) {
        var W = 900, H = 330, mL = 56, mR = 16, mT = 44, mB = 50;
        var plotW = W - mL - mR, plotH = H - mT - mB;
        var maxV = 0;
        days.forEach(function (d) { maxV = Math.max(maxV, d.pv, d.uv); });
        var yMax = Math.max(4, Math.ceil(maxV / 4) * 4);
        var slot = plotW / days.length;
        var barW = Math.min(44, slot * 0.5);
        var X = function (i) { return mL + slot * i + slot / 2; };
        var Y = function (v) { return mT + plotH - (v / yMax) * plotH; };
        var out = [];

        // 网格线
        for (var g = 0; g <= 2; g++) {
            var v = (yMax / 2) * g;
            var y = Y(v);
            out.push('<line x1="' + mL + '" y1="' + y + '" x2="' + (W - mR) + '" y2="' + y + '" stroke="#2c3650" stroke-width="1"/>');
            out.push('<text x="' + (mL - 10) + '" y="' + (y + 4) + '" text-anchor="end" font-size="12" fill="#9aa3b5">' + v + '</text>');
        }
        out.push('<line x1="' + mL + '" y1="' + Y(0) + '" x2="' + (W - mR) + '" y2="' + Y(0) + '" stroke="#4a5670" stroke-width="1.5"/>');

        /* 悬停热区（最底层，不遮挡柱子的 hover 效果）：
           SVG 的 <title> 必须作为图形元素的子元素才生效，之前写成兄弟节点会被当成整个组的提示，
           导致浏览器只取第一条显示（无论悬停在哪儿都是最早那天的数值）。 */
        days.forEach(function (d, i) {
            var isToday = i === days.length - 1;
            out.push(
                '<rect x="' + (mL + slot * i) + '" y="' + mT + '" width="' + slot + '" height="' + plotH + '" fill="transparent">' +
                '<title>' + esc(d.label) + (isToday ? '（今日）' : '') + ' · 浏览 ' + d.pv + ' 次 · 访客 ' + d.uv + ' 人</title>' +
                '</rect>'
            );
        });

        // PV 柱（今日高亮金色）
        days.forEach(function (d, i) {
            if (!d.pv) return;
            var isToday = i === days.length - 1;
            var color = isToday ? '#f3cd74' : '#4f9df7';
            var cx = X(i), h = (d.pv / yMax) * plotH, x = cx - barW / 2, y = Y(d.pv);
            out.push(
                '<rect class="bar" x="' + x + '" y="' + y + '" width="' + barW + '" height="' + h +
                '" rx="4" fill="' + color + '" opacity="' + (isToday ? 1 : 0.85) + '">' +
                '<title>' + esc(d.label) + (isToday ? '（今日）' : '') + ' · 浏览 ' + d.pv + ' 次 · 访客 ' + d.uv + ' 人</title>' +
                '</rect>' +
                '<text x="' + cx + '" y="' + (y - 6) + '" text-anchor="middle" font-size="11" font-weight="700" ' +
                'pointer-events="none" fill="' + (isToday ? '#f3cd74' : '#c9d3e8') + '">' + d.pv + '</text>'
            );
        });

        // UV 折线 + 面积
        var pts = days.map(function (d, i) { return X(i) + ',' + Y(d.uv); }).join(' ');
        out.push('<polygon points="' + (X(0) + ',' + Y(0)) + ' ' + pts + ' ' + (X(days.length - 1) + ',' + Y(0)) +
            '" fill="rgba(111,208,140,0.10)" stroke="none"/>');
        out.push('<polyline points="' + pts + '" fill="none" stroke="#6fd08c" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>');
        days.forEach(function (d, i) {
            var isToday = i === days.length - 1;
            out.push(
                '<circle class="dot" cx="' + X(i) + '" cy="' + Y(d.uv) + '" r="4.5" fill="#6fd08c" stroke="#0b0e14" stroke-width="1.5">' +
                '<title>' + esc(d.label) + (isToday ? '（今日）' : '') + ' · 独立访客 ' + d.uv + ' 人</title>' +
                '</circle>'
            );
        });

        // X 轴日期
        days.forEach(function (d, i) {
            var isToday = i === days.length - 1;
            out.push('<text x="' + X(i) + '" y="' + (H - mB + 22) + '" text-anchor="middle" font-size="11" ' +
                'pointer-events="none" fill="' + (isToday ? '#f3cd74' : '#9aa3b5') + '" font-weight="' + (isToday ? '700' : '400') + '">' +
                esc(d.label) + '</text>');
        });

        return '<svg class="chart" viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="最近 ' + days.length + ' 天网站访问趋势">' +
            '<g>' + out.join('') + '</g>' +
            '<text x="' + mL + '" y="26" font-size="16" font-weight="700" fill="#eef1f7">最近 ' + days.length + ' 天访问趋势（金色为今日，悬停查看数值）</text>' +
            '</svg>';
    }

    function render(d) {
        if (!hasPanel) return; // 只上报，不渲染界面
        setNum('v-total', num(d.total_pv));
        setNum('v-today', num(d.today_pv));
        setNum('v-today-uv', num(d.today_uv));
        setNum('v-uv', num(d.total_uv));
        chartEl.innerHTML = legendHtml() + chartHtml(d.days || []);
        if (noteEl) {
            noteEl.textContent = '全站每个页面加载自动计数 +1；同一访客对同一页面 3 秒内的重复触发不重复计数，正常翻页不受影响。';
        }
    }

    if (typeof fetch !== 'function') { fail('当前浏览器不支持访问统计（fetch 不可用）'); return; }

    // 上报本次访问并取回最新统计（POST 一次完成两件事，减少请求）
    fetch('api/visit.php', { method: 'POST', cache: 'no-store' })
        .then(function (res) { return res.json(); })
        .then(function (j) {
            if (!j || !j.ok) throw new Error((j && j.message) || '接口返回异常');
            render(j);
        })
        .catch(function (e) {
            fail('访问数据加载失败：' + esc(e && e.message ? e.message : '接口不可用'));
        });
})();
