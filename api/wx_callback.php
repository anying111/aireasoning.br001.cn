<?php
/**
 * 微信授权回调：api/wx_callback.php?code=xxx&state=xxx
 *
 * 1. 校验 state，防止伪造回调
 * 2. code → openid（+ 可选昵称）
 * 3. 已绑定  → 直接登录，回跳 back?wx=ok
 *    已登录且是绑定模式 → 写入当前账号，回跳 back?wx=bound
 *    未绑定  → openid 暂存 session，跳转 wx_bind.html 让用户「绑定已有账号 / 注册新账号」
 */

require_once __DIR__ . '/wx_lib.php';

wx_session_start();

$back  = wx_safe_back(isset($_SESSION['wx_back']) ? (string)$_SESSION['wx_back'] : '', 'tournaments.html');
$mode  = (isset($_SESSION['wx_mode']) && $_SESSION['wx_mode'] === 'bind') ? 'bind' : 'login';
$state = isset($_SESSION['wx_state']) ? (string)$_SESSION['wx_state'] : '';

/** 带错误码回跳 */
function wx_fail($back, $code) {
    wx_log('[CALLBACK] 失败: ' . $code);
    wx_redirect(wx_with_param(wx_path($back), 'wx_error', $code));
}

$getState = isset($_GET['state']) ? (string)$_GET['state'] : '';
wx_log('[CALLBACK] 收到回调 mode=' . $mode . ' state_ok=' . ($state !== '' && hash_equals($state, $getState) ? 1 : 0));

if (empty($_GET['code'])) wx_fail($back, 'no_code');
if ($state === '' || !hash_equals($state, $getState)) wx_fail($back, 'bad_state');

if (!wx_enabled()) wx_fail($back, 'disabled');

$res = wx_oauth_token((string)$_GET['code']);
if (!is_array($res) || empty($res['openid'])) {
    $code = is_array($res) && isset($res['errcode']) ? 'wx_' . $res['errcode'] : 'wx_fail';
    wx_fail($back, $code);
}

$openid  = $res['openid'];
$unionid = isset($res['unionid']) ? (string)$res['unionid'] : '';

$nick = '';
$info = wx_oauth_userinfo(isset($res['access_token']) ? $res['access_token'] : '', $openid);
if ($info) $nick = isset($info['nick']) ? (string)$info['nick'] : '';

// 清掉一次性 state
unset($_SESSION['wx_state'], $_SESSION['wx_back'], $_SESSION['wx_mode']);

$users = wx_load_users();
$idx   = wx_index_by_wx($users, $openid, $unionid);
$curUid = wx_logged_uid();

/* ---- 场景一：该微信已绑定过账号 ---- */
if ($idx !== -1) {
    $u = $users['users'][$idx];
    if ($mode === 'bind' && $curUid && (int)$u['id'] !== $curUid) {
        wx_fail($back, 'bound_other');
    }
    wx_login_as($u);
    wx_redirect(wx_with_param(wx_path($back), 'wx', 'ok'));
}

/* ---- 场景二：已登录 + 绑定模式 → 绑到当前账号 ---- */
if ($mode === 'bind' && $curUid) {
    $i = wx_index_by_id($users, $curUid);
    if ($i === -1) wx_fail($back, 'no_account');
    wx_attach($users, $i, $openid, $unionid, $nick);
    if (!wx_save_users($users)) wx_fail($back, 'save_failed');
    wx_login_as($users['users'][$i]);
    wx_redirect(wx_with_param(wx_path($back), 'wx', 'bound'));
}

/* ---- 场景三：未绑定 → 去绑定页 ---- */
wx_pending_set($openid, $unionid, $nick);
$bindUrl = wx_path('wx_bind.html');
$bindUrl = wx_with_param($bindUrl, 'back', $back);
if ($nick !== '') $bindUrl = wx_with_param($bindUrl, 'nick', $nick);
wx_redirect($bindUrl);
