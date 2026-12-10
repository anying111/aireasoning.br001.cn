<?php
/**
 * 微信登录入口：api/wx_login.php
 *
 * 用法（前端）：
 *   location.href = 'api/wx_login.php?mode=login&back=' + encodeURIComponent(当前页地址)
 *   mode: login = 登录（默认） / bind = 把当前登录账号绑定到微信
 *   back: 授权结束后回跳的站内地址
 *
 * 流程：
 *   本文件保存 state / back / mode 到 session → 跳转微信授权页（或已授权域名的中转页）→
 *   微信回调 api/wx_callback.php?code=xxx&state=xxx → 换取 openid → 登录或进入绑定页。
 */

require_once __DIR__ . '/wx_lib.php';

wx_session_start();

$mode = isset($_GET['mode']) ? strtolower(trim((string)$_GET['mode'])) : 'login';
if ($mode !== 'bind') $mode = 'login';
$back = wx_safe_back(isset($_GET['back']) ? (string)$_GET['back'] : '', 'tournaments.html');

if (!wx_enabled()) {
    wx_log('[LOGIN] 微信登录未启用或配置不完整');
    wx_redirect(wx_with_param(wx_path($back), 'wx_error', 'disabled'));
}

// 绑定模式必须有登录态，否则退化成普通登录
if ($mode === 'bind' && !wx_logged_uid()) $mode = 'login';

$state = function_exists('random_bytes') ? bin2hex(random_bytes(8)) : md5(uniqid('', true));
$_SESSION['wx_state'] = $state;
$_SESSION['wx_back']  = $back;
$_SESSION['wx_mode']  = $mode;

$c = wx_cfg();
$scope = ($c['scope'] === 'snsapi_base') ? 'snsapi_base' : 'snsapi_userinfo';
$callback = wx_abs_url('api/wx_callback.php');

$proxy = trim((string)$c['proxy']);
if ($proxy !== '') {
    // 授权中转：本站域名未配置为「网页授权域名」时，借道已授权域名上的 wx_proxy.html
    $target = $callback . '?state=' . urlencode($state);
    $sep = (strpos($proxy, '?') === false) ? '?' : '&';
    $url = $proxy . $sep . 'target=' . urlencode($target)
        . '&scope=' . urlencode($scope)
        . '&appid=' . urlencode($c['appid'])
        . '&state=' . urlencode($state);
} else {
    $url = 'https://open.weixin.qq.com/connect/oauth2/authorize'
        . '?appid=' . urlencode($c['appid'])
        . '&redirect_uri=' . urlencode($callback)
        . '&response_type=code'
        . '&scope=' . $scope
        . '&state=' . urlencode($state)
        . '#wechat_redirect';
}

wx_log('[LOGIN] mode=' . $mode . ' back=' . $back . ' proxy=' . ($proxy !== '' ? 'yes' : 'no'));
wx_redirect($url);
