/**
 * bgm.js —— 全站背景音乐悬浮按钮（炉石传说序曲 - by 哈娜老师）
 * 用法：在页面 </body> 前引入 <script src="js/bgm.js"></script>
 * 纯自包含：无需额外 CSS / HTML，署名标签在唱片正下方
 *
 * 播放策略：完全手动。页面加载后不会自动播放，也不会借"首次点击/滑动"
 * 偷偷开始播放；只有用户点击右下角唱片按钮（或键盘 Enter / 空格）才会播放，
 * 再点一次暂停。
 */
(function () {
  'use strict';

  var AUDIO_SRC = 'music/prelude.m4a'; // 相对路径，各页面均位于站点根目录
  var CREDIT = 'by 哈娜老师';
  var BTN_TITLE = '炉石传说序曲 · by 哈娜老师（点击播放/暂停）';

  function create() {
    if (document.getElementById('bgm-btn')) return;

    // ---- 注入样式 ----
    var style = document.createElement('style');
    style.textContent = [
      '#bgm-wrap{position:fixed;right:18px;bottom:96px;display:flex;flex-direction:column;',
      'align-items:center;gap:6px;z-index:9999;}',
      '#bgm-label{font-size:12px;line-height:1;white-space:nowrap;color:#f3cd74;',
      'background:rgba(28,17,64,.88);border:1px solid rgba(243,205,116,.45);border-radius:999px;',
      'padding:6px 12px;box-shadow:0 4px 14px rgba(0,0,0,.45);cursor:pointer;user-select:none;',
      '-webkit-tap-highlight-color:transparent;font-family:inherit;}',
      '#bgm-btn{width:48px;height:48px;flex-shrink:0;',
      'border-radius:50%;border:2px solid #c89b52;cursor:pointer;',
      'background:radial-gradient(circle at 35% 30%,#3a2a80,#1c1140 70%);',
      'box-shadow:0 4px 14px rgba(0,0,0,.45),0 0 0 4px rgba(243,205,116,.12);',
      'display:flex;align-items:center;justify-content:center;',
      'font-size:20px;line-height:1;color:#f3cd74;',
      'transition:transform .2s ease,box-shadow .2s ease;user-select:none;-webkit-tap-highlight-color:transparent;}',
      '#bgm-btn:hover,#bgm-label:hover{transform:scale(1.06);}',
      '#bgm-btn:hover{box-shadow:0 6px 18px rgba(0,0,0,.5),0 0 0 4px rgba(243,205,116,.25);}',
      '#bgm-btn .bgm-disc{width:30px;height:30px;border-radius:50%;',
      'background:repeating-radial-gradient(circle,#2b1e60 0 2px,#241751 2px 4px);',
      'border:1px solid rgba(243,205,116,.4);display:flex;align-items:center;justify-content:center;}',
      '#bgm-btn.playing .bgm-disc{animation:bgm-spin 4s linear infinite;}',
      '#bgm-btn.playing{box-shadow:0 4px 14px rgba(0,0,0,.45),0 0 16px rgba(243,205,116,.45);}',
      '#bgm-label.playing{border-color:#f3cd74;box-shadow:0 4px 14px rgba(0,0,0,.45),0 0 12px rgba(243,205,116,.35);}',
      /* 待播放状态：呼吸闪烁，提示可点击播放 */
      '#bgm-wrap.idle #bgm-label{animation:bgm-pulse 1.6s ease-in-out infinite;}',
      '#bgm-wrap.idle #bgm-btn{border-color:rgba(243,205,116,.6);animation:bgm-glow 1.6s ease-in-out infinite;}',
      '@keyframes bgm-pulse{0%,100%{color:#f3cd74;border-color:rgba(243,205,116,.45);}',
      '50%{color:#ffe9b8;border-color:#f3cd74;box-shadow:0 4px 18px rgba(243,205,116,.55);}}',
      '@keyframes bgm-glow{0%,100%{box-shadow:0 4px 14px rgba(0,0,0,.45),0 0 0 4px rgba(243,205,116,.12);}',
      '50%{box-shadow:0 4px 18px rgba(0,0,0,.5),0 0 16px rgba(243,205,116,.4);}}',
      '@keyframes bgm-spin{to{transform:rotate(360deg);}}',
      '@media (prefers-reduced-motion:reduce){#bgm-btn.playing .bgm-disc{animation:none;}}',
      '@media (max-width:480px){#bgm-label{font-size:11px;padding:5px 10px;}}'
    ].join('');
    document.head.appendChild(style);

    // ---- 唱片按钮 + 下方署名标签 ----
    var wrap = document.createElement('div');
    wrap.id = 'bgm-wrap';
    document.body.appendChild(wrap);

    var btn = document.createElement('div');
    btn.id = 'bgm-btn';
    btn.setAttribute('role', 'button');
    btn.setAttribute('tabindex', '0');
    btn.setAttribute('aria-label', BTN_TITLE);
    btn.title = BTN_TITLE;
    btn.innerHTML = '<span class="bgm-disc">🎵</span>';
    wrap.appendChild(btn);

    var label = document.createElement('div');
    label.id = 'bgm-label';
    label.textContent = CREDIT;
    label.title = BTN_TITLE;
    wrap.appendChild(label);

    // 初始为"待播放"状态：呼吸闪烁提示可以点击播放（不是自动播放）
    wrap.classList.add('idle');
    wrap.setAttribute('aria-label', BTN_TITLE);

    // ---- 音频（严禁自动播放，只能由 toggle() 触发）----
    var audio = new Audio(AUDIO_SRC);
    audio.loop = true;
    audio.volume = 0.55;
    audio.preload = 'auto';
    audio.autoplay = false;

    // 唯一允许播放的开关：只有 toggle() 会临时置为 true
    var userInitiated = false;
    var rawPlay = audio.play.bind(audio);
    audio.play = function () {
      if (!userInitiated) {
        return Promise.reject(new Error('bgm: blocked, manual click required'));
      }
      return rawPlay();
    };

    // 排查用：控制台出现这行说明加载的是「手动播放」新版
    try { console.log('[bgm] manual-only v20260923 loaded'); } catch (e) {}

    function markPlaying() {
      wrap.classList.remove('idle');
      btn.classList.add('playing');
      label.classList.add('playing');
      label.textContent = CREDIT;
    }
    function markPaused() {
      btn.classList.remove('playing');
      label.classList.remove('playing');
    }

    // ---- 唯一的播放入口：用户手动点击按钮 ----
    function toggle() {
      wrap.classList.remove('idle'); // 用户已作出选择，去掉呼吸提示
      if (audio.paused) {
        userInitiated = true; // 本次播放由用户点击授权
        audio.play().then(function () {
          markPlaying();
        }).catch(function () {
          btn.title = '播放失败，请稍后再试';
        }).then(function () {
          userInitiated = false;
        });
      } else {
        audio.pause();
        markPaused();
      }
    }
    wrap.addEventListener('click', toggle);
    btn.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', create);
  } else {
    create();
  }
})();
