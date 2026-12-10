<?php
/**
 * 网站端：小程序绑定码  api/mp_link.php
 *
 * 供个人中心（profile.html）调用，走网站原有登录态（session / hs_keep）。
 * 接口一览（?action=）：
 *   GET  status   当前账号的小程序绑定状态
 *   POST gen      生成绑定码（10 分钟有效、一次性；旧码自动作废）
 *   POST unbind   解除账号上的小程序绑定
 */

require_once __DIR__ . '/wx_lib.php';
require_once __DIR__ . '/mp_lib.php';   // mp_cfg / mp_link_issue / mp_detach 等函数在此文件

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

function ml_respond($arr, $code = 200) { http_response_code($code); echo json_encode($arr, JSON_UNESCAPED_UNICODE); exit; }
function ml_fail($msg, $code = 400) { ml_respond(['ok' => false, 'message' => $msg], $code); }

wx_session_start();
$uid = wx_logged_uid();
if (!$uid) ml_fail('请先登录网站账号', 401);

$action = isset($_GET['action']) ? trim((string)$_GET['action']) : '';
$method = ($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'POST' ? 'POST' : 'GET';

$users = wx_load_users();
$idx = wx_index_by_id($users, $uid);
if ($idx < 0) ml_fail('账号不存在，请重新登录', 401);

/* ---------- status ---------- */
if ($action === 'status' && $method === 'GET') {
    $u = $users['users'][$idx];
    ml_respond([
        'ok'     => true,
        'bound'  => !empty($u['mpid']),
        'mask'   => !empty($u['mpid']) ? substr($u['mpid'], 0, 6) . '****' : '',
        'time'   => isset($u['mpt']) ? (string)$u['mpt'] : '',
    ]);
}

/* ---------- gen ---------- */
if ($action === 'gen' && $method === 'POST') {
    if (!mp_cfg()['enable'] || mp_cfg()['mp_appid'] === '') {
        ml_fail('小程序接入尚未配置完成，请联系管理员');
    }
    $code = mp_link_issue($uid);
    if ($code === null) ml_fail('绑定码生成失败，请稍后重试', 500);
    ml_respond([
        'ok'   => true,
        'code' => $code,
        'ttl'  => MP_LINK_TTL,
    ]);
}

/* ---------- unbind ---------- */
if ($action === 'unbind' && $method === 'POST') {
    $u = $users['users'][$idx];
    if (empty($u['mpid'])) ml_fail('该账号尚未绑定小程序');
    mp_detach($users, $idx);
    if (!wx_save_users($users)) ml_fail('保存失败，请稍后重试', 500);
    mp_log('[SITE-UNBIND] uid=' . $uid);
    ml_respond(['ok' => true]);
}

ml_fail('未知 action', 404);
