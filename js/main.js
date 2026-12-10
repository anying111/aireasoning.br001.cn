/* ============================================================
   hearthstone 网站通用脚本 —— 导航 / 页脚 / 初始化
   制作者：大神丨啤酒屋南曦
   ============================================================ */
(function () {
    'use strict';

    // ---------- 移动端导航 ----------
    const toggle = document.getElementById('nav-toggle');
    const navLinks = document.getElementById('nav-links');
    if (toggle && navLinks) {
        toggle.addEventListener('click', function () {
            const expanded = this.getAttribute('aria-expanded') === 'true';
            this.setAttribute('aria-expanded', String(!expanded));
            navLinks.classList.toggle('open');
        });
        navLinks.querySelectorAll('a').forEach(function (link) {
            link.addEventListener('click', function () {
                toggle.setAttribute('aria-expanded', 'false');
                navLinks.classList.remove('open');
            });
        });
    }

    // ---------- 当前页高亮 ----------
    const path = location.pathname.split('/').pop() || 'index.html';
    navLinks && navLinks.querySelectorAll('a').forEach(function (a) {
        const href = (a.getAttribute('href') || '').split('?')[0].split('#')[0];
        if (href === path) a.classList.add('active');
    });

    // ---------- 页脚：网站开发者信息（全站生效） ----------
    const footer = document.getElementById('footer');
    if (footer) {
        const dev = document.createElement('p');
        dev.style.cssText = 'margin-top:8px;font-size:12.5px;color:rgba(255,255,255,.42)';
        dev.innerHTML = '本站由社区共同维护 · Bug 反馈 / 功能建议 / 合作洽谈请前往「网站建议」页面';
        footer.appendChild(dev);
    }
})();

/* ============================================================
   无障碍（a11y）增强 —— 读屏 / 键盘用户支持
   只补充语义属性与焦点管理，不改变任何视觉外观，鼠标用户完全无感
   制作者：大神丨啤酒屋南曦
   ============================================================ */
(function () {
    'use strict';

    /* 轻提示（toast）→ 变成读屏可播报的状态区 */
    function markToast(el) {
        if (!el || el.dataset.a11yToast) return;
        el.dataset.a11yToast = '1';
        el.setAttribute('role', 'status');
        el.setAttribute('aria-live', 'polite');
        el.setAttribute('aria-atomic', 'true');
    }

    /* 表单/操作反馈（.tg-msg）→ 出错立刻朗读 */
    function markMsg(el) {
        if (!el || el.dataset.a11yMsg) return;
        el.dataset.a11yMsg = '1';
        if (!el.getAttribute('role')) el.setAttribute('role', 'alert');
    }

    /* 弹窗 → dialog 语义 + 用标题当可访问名 */
    function markModal(el) {
        if (!el || el.dataset.a11yModal) return;
        el.dataset.a11yModal = '1';
        el.setAttribute('role', 'dialog');
        el.setAttribute('aria-modal', 'true');
        var panel = el.querySelector('.tg-modal-panel') || el;
        var title = panel.querySelector('h3, h2');
        if (title) {
            if (!title.id) title.id = (el.id || 'tg-modal') + '-title';
            el.setAttribute('aria-labelledby', title.id);
        }
    }

    /* 弹窗关闭按钮 ✕ → 补一个可读名称 */
    function markCloseBtns(root) {
        (root || document).querySelectorAll('.tg-modal-x').forEach(function (b) {
            if (!b.getAttribute('aria-label')) b.setAttribute('aria-label', '关闭');
        });
    }

    /* 页面上没有任何文字的图标按钮 → 用 title 兜底补 aria-label */
    function markIconBtns(root) {
        (root || document).querySelectorAll('button').forEach(function (b) {
            if (b.getAttribute('aria-label') || b.getAttribute('aria-labelledby')) return;
            var txt = (b.textContent || '').replace(/\s+/g, '');
            if (txt.length > 0) return;                 // 有文字就不用管
            var t = b.getAttribute('title');
            if (t) b.setAttribute('aria-label', t);
        });
    }

    function enhance(root) {
        root = root || document;
        root.querySelectorAll('.tg-toast').forEach(markToast);
        root.querySelectorAll('.tg-msg').forEach(markMsg);
        root.querySelectorAll('.tg-modal').forEach(markModal);
        markCloseBtns(root);
        markIconBtns(root);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', function () { enhance(); });
    } else {
        enhance();
    }

    /* 动态生成的面板（登录/报名/上报等）自动补属性 */
    if (window.MutationObserver && document.body) {
        var pending = null;
        new MutationObserver(function () {
            if (pending) return;
            pending = setTimeout(function () { pending = null; enhance(); }, 200);
        }).observe(document.body, { childList: true, subtree: true });
    }

    /* ---------- 弹窗焦点管理：打开移入焦点、关闭归还焦点、Esc 关闭 ---------- */
    var lastFocus = null;
    var curModal = null;

    function visibleModal() {
        var list = document.querySelectorAll('.tg-modal');
        for (var i = 0; i < list.length; i++) {
            if (!list[i].hidden) return list[i];
        }
        return null;
    }

    document.addEventListener('keydown', function (e) {
        if (e.key !== 'Escape' && e.key !== 'Esc') return;
        var m = visibleModal();
        if (!m) return;
        var x = m.querySelector('[data-close]');
        if (x) { e.preventDefault(); x.click(); }
    });

    /* 轮询弹窗显隐：比给每个「打开弹窗」的代码挂钩子更稳，且不影响原有逻辑 */
    setInterval(function () {
        var m = visibleModal();
        if (m === curModal) return;

        if (m) {                       // 刚打开
            lastFocus = document.activeElement;
            curModal = m;
            var panel = m.querySelector('.tg-modal-panel') || m;
            var first = panel.querySelector(
                'input:not([type="hidden"]):not([disabled]), select:not([disabled]), ' +
                'textarea:not([disabled]), button:not([disabled]), [href]');
            var target = first || panel;
            setTimeout(function () {
                try {
                    if (!target.hasAttribute('tabindex') && target === panel) target.setAttribute('tabindex', '-1');
                    target.focus();
                } catch (err) { /* ignore */ }
            }, 40);
        } else {                       // 刚关闭
            curModal = null;
            if (lastFocus && document.contains(lastFocus) && typeof lastFocus.focus === 'function') {
                try { lastFocus.focus(); } catch (err) { /* ignore */ }
            }
            lastFocus = null;
        }
    }, 150);
})();
