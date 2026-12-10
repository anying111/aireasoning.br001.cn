/* ============================================================
   卡牌评分排行页逻辑 —— 加载数据 / 筛选 / 搜索 / 渲染表格
   制作者：大神丨啤酒屋南曦
   ============================================================ */
(function () {
    'use strict';

    var allCards = [];
    var PAGE = 100;                 // 每屏渲染条数：500+ 条一次性渲染会让手机卡住，改为分批
    var lastFilterSig = '';         // 筛选条件签名：条件变化时回到第一屏
    var state = {
        cost: '',
        cls: '',
        q: '',
        sortKey: 'finalScore',
        sortDir: -1,
        limit: 100,
    };

    var els = {
        search: document.getElementById('search'),
        classFilter: document.getElementById('class-filter'),
        chips: document.getElementById('cost-chips'),
        area: document.getElementById('table-area'),
        info: document.getElementById('result-info'),
    };

    // ---------- 渲染费用 chips ----------
    function renderCostChips(costs) {
        var chips = costs.sort(function (a, b) { return a - b; }).map(function (c) {
            return '<button class="chip" data-cost="' + c + '">' + c + ' 费</button>';
        });
        els.chips.innerHTML = '<button class="chip on" data-cost="">全部费用</button>' + chips.join('');

        els.chips.querySelectorAll('.chip').forEach(function (btn) {
            btn.addEventListener('click', function () {
                state.cost = btn.dataset.cost;
                els.chips.querySelectorAll('.chip').forEach(function (b) {
                    b.classList.toggle('on', b === btn);
                });
                render();
            });
        });
    }

    // ---------- 渲染职业下拉 ----------
    function renderClassSelect(classes) {
        var opts = [...classes].sort(function (a, b) { return a.localeCompare(b, 'zh'); }).map(function (c) {
            return '<option value="' + HSData.esc(c) + '">' + HSData.esc(c) + '</option>';
        });
        els.classFilter.insertAdjacentHTML('beforeend', opts.join(''));
        els.classFilter.addEventListener('change', function () {
            state.cls = this.value;
            render();
        });
    }

    // ---------- 表格排序 ----------
    function sortTable(arr) {
        var key = state.sortKey, dir = state.sortDir;
        return arr.slice().sort(function (a, b) {
            var va = a[key], vb = b[key];
            if (typeof va === 'string') {
                return va.localeCompare(vb, 'zh') * dir;
            }
            return (va - vb) * dir;
        });
    }

    // ---------- 渲染 ----------
    function render() {
        var list = allCards.filter(function (c) {
            if (state.cost && String(c.cost) !== String(state.cost)) return false;
            if (state.cls && c.class !== state.cls) return false;
            if (state.q) {
                var q = state.q.toLowerCase();
                var hay = (c.name + ' ' + (c.text || '') + ' ' + c.rarity).toLowerCase();
                if (hay.indexOf(q) === -1) return false;
            }
            return true;
        });

        var sorted = sortTable(list);
        // 筛选条件变化 → 回到第一屏
        var sig = [state.cost || '', state.cls || '', state.q || ''].join('|');
        if (sig !== lastFilterSig) { lastFilterSig = sig; state.limit = PAGE; }
        var limit = Math.max(PAGE, state.limit || PAGE);
        var view = sorted.slice(0, limit);
        els.info.textContent = '共 ' + list.length + ' 张（已筛选项）· 默认按总得分（模型分+社区加分）降序 · 点击表头可排序';

        if (!list.length) {
            els.area.innerHTML = '<div class="error-tip">没有符合条件的卡牌</div>';
            return;
        }

        var rows = view.map(function (c, i) {
            var kws = c.goodKeywords || [];
            var kw = kws.length
                ? kws.slice(0, 3).map(function (k) {
                    return '<span class="kw-tag">' + HSData.esc(k) + '</span>';
                }).join('') + (kws.length > 3
                    ? '<span style="color:var(--text-muted);font-size:11px;margin-left:4px">+' + (kws.length - 3) + '</span>'
                    : '')
                : '<span style="color:var(--text-muted)">—</span>';

            // 社区额外加分：+N 徽标 + “+1”按钮（投过则显示 ✓，纯静态部署时只显示分数无按钮）
            var v = c.voteScore || 0;
            var voted = HSVote.hasVoted(c.id);
            var voteCell;
            if (HSVote.isOk()) {
                voteCell = voted
                    ? '<span class="vote-badge voted" title="你已为这张卡加过 1 分">✓ +' + v + '</span>'
                    : '<span class="vote-badge" title="社区额外加分">' + (v ? '+' + v : '+0') + '</span>' +
                      '<button type="button" class="vote-btn" data-vote="' + HSData.esc(c.id) + '">+1</button>';
            } else {
                voteCell = '<span class="vote-badge" title="投票功能需要 PHP 环境">' + (v ? '+' + v : '—') + '</span>';
            }

            return '<tr>' +
                '<td class="num rk" data-label="#">' + (i + 1) + '</td>' +
                '<td data-label="名称"><b class="name-link" data-id="' + HSData.esc(c.id) + '" title="点击查看卡牌详情">' + HSData.esc(c.name) + '</b></td>' +
                '<td class="num" data-label="攻/血"><b>' + c.attack + '/' + c.health + '</b></td>' +
                '<td data-label="职业"><span class="cls-c" title="' + HSData.esc(c.class) + '">' + HSData.esc(c.class) + '</span></td>' +
                '<td data-label="种族">' + HSData.esc(c.race || '—') + '</td>' +
                '<td data-label="稀有度"><span class="rar-' + HSData.esc(c.rarity) + '">' + HSData.esc(c.rarity || '—') + '</span></td>' +
                '<td data-label="优质词条">' + kw + '</td>' +
                '<td class="num" data-label="身材分">' + c.statScore + '</td>' +
                '<td class="num" data-label="词条分">' + c.keywordScore + '</td>' +
                '<td class="num neg" data-label="负面扣分">' + c.drawbackPenalty + '</td>' +
                '<td class="num tot" data-label="总得分">' + c.finalScore.toFixed(1) + '</td>' +
                '<td class="num" data-label="社区加分">' + voteCell + '</td>' +
                '</tr>';
        }).join('');

        var more = '';
        if (sorted.length > limit) {
            more = '<div style="text-align:center;margin:18px 0 4px">' +
                '<p style="color:var(--text-muted);font-size:13px;margin-bottom:10px">已显示前 <b>' + limit +
                '</b> / 共 ' + sorted.length + ' 张（分批显示，手机更流畅）</p>' +
                '<button type="button" class="admin-btn primary" id="load-more-btn">加载更多（再显示 ' + PAGE + ' 张）</button>' +
                '</div>';
        }

        els.area.innerHTML =
            '<div class="tbl-wrap"><table class="data-table"><thead><tr>' +
            '<th>#</th><th data-key="name">名称</th><th class="num" data-key="stats">攻/血</th>' +
            '<th data-key="class">职业</th><th>种族</th><th data-key="rarity">稀有度</th><th>优质词条</th>' +
            '<th class="num" data-key="statScore">身材分</th><th class="num" data-key="keywordScore">词条分</th>' +
            '<th class="num" data-key="drawbackPenalty">负面扣分</th><th class="num" data-key="finalScore">总得分</th><th>社区加分</th>' +
            '</tr></thead><tbody>' + rows + '</tbody></table></div>' + more;

        var moreBtn = document.getElementById('load-more-btn');
        if (moreBtn) {
            moreBtn.addEventListener('click', function () {
                state.limit = (state.limit || PAGE) + PAGE;
                render();
            });
        }

        els.area.querySelectorAll('th[data-key]').forEach(function (th) {
            th.addEventListener('click', function () {
                var key = this.dataset.key;
                if (state.sortKey === key) {
                    state.sortDir = -state.sortDir;
                } else {
                    state.sortKey = key;
                    state.sortDir = key === 'name' || key === 'class' || key === 'rarity' ? 1 : -1;
                }
                render();
            });
        });
    }

    // ---------- 投票状态提示条 ----------
    function renderVoteTip() {
        var tip = document.getElementById('vote-tip');
        if (!tip) return;
        if (HSVote.isOk()) {
            tip.className = 'vote-tip on';
            tip.innerHTML = '⚡ 社区加分已开启：给心目中好用的随从点 <b>+1 加分</b>（每人每卡限一票，按钮在下方表格“社区加分”列）';
        } else {
            tip.className = 'vote-tip off';
            tip.innerHTML = '🔒 当前为预览模式，未显示 +1 按钮 —— 将网站部署到支持 PHP 的服务器（如宝塔）后即可开启社区加分投票';
        }
    }

    // ---------- 卡牌详情弹层（点击名称查看完整效果与评分明细） ----------
    var cardPop = null;
    var cardById = {};

    function ensureCardPop() {
        if (cardPop) return;
        cardPop = document.createElement('div');
        cardPop.className = 'card-pop';
        cardPop.innerHTML =
            '<div class="card-pop-backdrop"></div>' +
            '<div class="card-pop-panel" role="dialog" aria-modal="true">' +
            '<button type="button" class="card-pop-close" aria-label="关闭">✕</button>' +
            '<div class="card-pop-scroll">' +
            '<div class="card-pop-top">' +
            '<img class="card-pop-img" alt="" loading="lazy">' +
            '<div class="card-pop-head">' +
            '<p class="card-pop-class"></p>' +
            '<h3 class="card-pop-title"></h3>' +
            '<p class="card-pop-meta"></p>' +
            '<div class="card-pop-kw"></div>' +
            '</div>' +
            '</div>' +
            '<p class="card-pop-text"></p>' +
            '<div class="card-pop-scores"></div>' +
            '</div>' +
            '</div>';
        document.body.appendChild(cardPop);
        cardPop.querySelector('.card-pop-backdrop').addEventListener('click', hideCardPop);
        cardPop.querySelector('.card-pop-close').addEventListener('click', hideCardPop);
        cardPop.querySelector('.card-pop-img').addEventListener('error', function () {
            this.style.display = 'none';
        });
    }

    function showCardPop(c) {
        if (!c) return;
        ensureCardPop();
        var img = cardPop.querySelector('.card-pop-img');
        img.style.display = c.image ? '' : 'none';
        img.src = c.image || '';
        img.alt = c.name || '';
        cardPop.querySelector('.card-pop-class').textContent = (c.class || '中立') + ' · ' + (c.rarity || '');
        cardPop.querySelector('.card-pop-title').textContent = c.name;
        var meta = ['费用 ' + c.cost, '身材 ' + c.attack + '/' + c.health];
        if (c.race) meta.push('种族 ' + c.race);
        cardPop.querySelector('.card-pop-meta').textContent = meta.join('　');
        var kws = c.keywords || [];
        cardPop.querySelector('.card-pop-kw').innerHTML = kws.length
            ? kws.slice(0, 6).map(function (k) {
                return '<span class="kw-tag">' + HSData.esc(k) + '</span>';
            }).join('')
            : '<span class="kw-none">无关键词</span>';
        cardPop.querySelector('.card-pop-text').textContent = c.text || '无效果描述。';
        var v = c.voteScore || 0;
        cardPop.querySelector('.card-pop-scores').innerHTML =
            '<span>身材分 <b>' + c.statScore + '</b></span>' +
            '<span>词条分 <b>' + c.keywordScore + '</b></span>' +
            '<span>负面扣分 <b class="neg">' + c.drawbackPenalty + '</b></span>' +
            '<span>社区加分 <b class="pos">+' + v + '</b></span>' +
            '<span>总得分 <b class="tot">' + c.finalScore.toFixed(1) + '</b></span>';
        cardPop.classList.add('show');
        cardPop.querySelector('.card-pop-scroll').scrollTop = 0;
    }

    function hideCardPop() {
        if (cardPop) cardPop.classList.remove('show');
    }

    // ---------- 投票事件委托（+1 按钮） ----------
    els.area.addEventListener('click', function (e) {
        var nameEl = e.target && e.target.closest ? e.target.closest('.name-link') : null;
        if (nameEl) {
            var id = String(nameEl.getAttribute('data-id'));
            showCardPop(cardById[id]);
            return;
        }
        var btn = e.target && e.target.closest ? e.target.closest('.vote-btn') : null;
        if (!btn) return;
        var id = btn.getAttribute('data-vote');
        if (!id || HSVote.hasVoted(id)) return;
        btn.disabled = true;
        HSVote.vote(id).then(function () {
            allCards.forEach(function (c) {
                if (c.id === id) {
                    c.voteScore = HSVote.scoreOf(id);
                    c.finalScore = +(c.totalScore + c.voteScore).toFixed(2);
                }
            });
            render();
        }).catch(function (err) {
            btn.disabled = false;
            alert('投票失败：' + err.message);
        });
    });

    // ---------- 初始化 ----------
    Promise.all([HSData.loadCards(), HSVote.load()]).then(function (res) {
        var cards = res[0];
        cards.forEach(function (c) {
            c.voteScore = HSVote.scoreOf(c.id);
            c.finalScore = +(c.totalScore + c.voteScore).toFixed(2);
            cardById[String(c.id)] = c;
        });
        allCards = cards;
        // 投票不可用时整列隐藏（body.vote-off 由 CSS 控制第 12 列）
        document.body.classList.toggle('vote-off', !HSVote.isOk());
        renderVoteTip();
        var costs = [...new Set(cards.map(function (c) { return c.cost; }))];
        var classes = new Set(cards.map(function (c) { return c.class; }));
        renderCostChips(costs);
        renderClassSelect(classes);
        render();
    }).catch(function (e) {
        els.area.innerHTML = '<div class="error-tip">数据加载失败：' + HSData.esc(e.message) + '<br>请确认 data/ 目录存在且服务器可读取。</div>';
    });

    els.search.addEventListener('input', function () {
        state.q = this.value.trim();
        render();
    });
})();
