/* 贡献者名单渲染：数据源 data/contributors.json */
(function () {
    'use strict';

    var DATA_URL = 'data/contributors.json?v=20261210a';

    function esc(s) {
        return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
            .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function safeUrl(u) {
        var s = String(u || '').trim();
        if (!s) return '';
        if (/^https?:\/\//i.test(s)) return s;
        if (/^\/(?!\/)/.test(s)) return s;
        if (/^[\w.-]+\/[\w.\/-]+$/.test(s)) return s;
        return '';
    }

    function initial(name) {
        var s = String(name || '?').trim();
        return esc(s.charAt(0).toUpperCase());
    }

    function avatarHtml(p) {
        var src = safeUrl(p.avatar);
        if (src) {
            return '<img class="ct-avatar" src="' + esc(src) + '" alt="' + esc(p.name) + ' 的头像" loading="lazy" ' +
                'onerror="this.outerHTML=\'<div class=&quot;ct-avatar&quot; aria-hidden=&quot;true&quot;>' + initial(p.name) + '</div>\'">';
        }
        return '<div class="ct-avatar" aria-hidden="true">' + initial(p.name) + '</div>';
    }

    function cardHtml(p) {
        var gh = safeUrl(p.github);
        var links = gh ? '<a href="' + esc(gh) + '" target="_blank" rel="noopener noreferrer">GitHub 主页 →</a>' : '';
        if (p.homepage) {
            var hp = safeUrl(p.homepage);
            if (hp) links += '<a href="' + esc(hp) + '" target="_blank" rel="noopener noreferrer">个人网站 →</a>';
        }
        var gallery = (p.gallery || []).map(function (img) {
            var u = safeUrl(img);
            return u ? '<a href="' + esc(u) + '" target="_blank" rel="noopener noreferrer"><img src="' + esc(u) + '" alt="贡献作品" loading="lazy"></a>' : '';
        }).join('');
        return '<article class="ct-card">' +
            avatarHtml(p) +
            '<h3 class="ct-name">' + esc(p.name) + '</h3>' +
            (p.role ? '<span class="ct-role">' + esc(p.role) + '</span>' : '') +
            (p.note ? '<p class="ct-note">' + esc(p.note) + '</p>' : '') +
            (links ? '<div class="ct-links">' + links + '</div>' : '') +
            (gallery ? '<div class="ct-gallery">' + gallery + '</div>' : '') +
            '</article>';
    }

    function render(d) {
        var list = (d && d.list) || [];
        document.getElementById('ct-intro').textContent = d.intro || '感谢每一位让这个项目变得更好的人。';
        document.getElementById('ct-count').textContent = String(list.length);
        document.getElementById('ct-grid').innerHTML = list.map(cardHtml).join('');
        document.getElementById('ct-empty').hidden = list.length > 0;
    }

    fetch(DATA_URL, { cache: 'no-store' })
        .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
        .then(render)
        .catch(function () {
            document.getElementById('ct-count').textContent = '0';
            document.getElementById('ct-empty').hidden = false;
        });
})();
