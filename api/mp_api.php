<?php
/**
 * 小程序统一 API 入口  api/mp_api.php
 *
 * 请求方式：全部经 AnyService 网关转发到本文件（宝塔服务器）。
 * 鉴权：Authorization: Bearer <jwt>（JWT 由本文件签发，payload.platform='wechat'）。
 *
 * 接口一览（?action=）：
 *   login   POST {code}                       wx.login 的 code 换 openid
 *                                             → 已绑定：签发 JWT + 用户信息
 *                                             → 未绑定：签发 uid=0 的 JWT（用于 bind）
 *   bind    POST {code=绑定码}  需 Bearer      用网站端生成的绑定码，把 openid 绑到网站账号
 *   unbind  POST                需 Bearer      解除当前 openid 的绑定
 *   me      GET                 需 Bearer      当前绑定账号信息（未绑定返回 bound=false）
 *   proxy   GET/POST            需 Bearer      代理转发白名单业务接口（target=api/xxx.php），
 *                                             其余 query / body 原样转发，登录态经 session 桥接注入
 */

require_once __DIR__ . '/mp_lib.php';

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

function mp_respond($arr, $code = 200) { http_response_code($code); echo json_encode($arr, JSON_UNESCAPED_UNICODE); exit; }
function mp_fail($msg, $code = 400, $extra = []) { mp_respond(array_merge(['ok' => false, 'message' => $msg], $extra), $code); }

/* ---------- 网关密钥（可选第二道防线） ---------- */
$gwKey = trim((string)mp_cfg()['gateway_key']);
if ($gwKey !== '') {
    $got = isset($_SERVER['HTTP_X_MP_KEY']) ? (string)$_SERVER['HTTP_X_MP_KEY'] : '';
    if (!hash_equals($gwKey, $got)) mp_fail('网关校验失败', 403);
}

if (!mp_enabled()) mp_fail('小程序登录未启用或配置不完整', 503);

/* 网关自己的动作参数用 mpa（?mpa=login / proxy 等），
   避免与转发给上游业务接口的 ?action=xxx 冲突（PHP 同名参数取最后一个） */
$action = isset($_GET['mpa']) ? trim((string)$_GET['mpa']) : '';
$method = ($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'POST' ? 'POST' : 'GET';
$body = [];
if ($method === 'POST') {
    $body = json_decode((string)file_get_contents('php://input'), true);
    if (!is_array($body)) $body = $_POST;
}

/* ================= login：code 换 openid，签发 JWT ================= */
if ($action === 'login' && $method === 'POST') {
    $jsCode = trim((string)($body['code'] ?? ''));
    if ($jsCode === '') mp_fail('缺少 code');
    $s = mp_code2session($jsCode);
    if (empty($s['openid'])) {
        mp_fail('微信登录失败（' . ($s['errcode'] ?? 'unknown') . '）', 401, ['errcode' => $s['errcode'] ?? 'unknown']);
    }
    $openid = (string)$s['openid'];
    $users = wx_load_users();
    $idx = mp_index_by_mpid($users, $openid);
    if ($idx < 0) {
        // 未绑定：签发 uid=0 的 JWT，仅用于 bind
        $token = mp_jwt_issue(0, 0, $openid);
        mp_respond(['ok' => true, 'bound' => false, 'token' => $token]);
    }
    $u = $users['users'][$idx];
    $token = mp_jwt_issue((int)$u['id'], !empty($u['adm']), $openid);
    mp_log('[LOGIN] uid=' . $u['id'] . ' name=' . $u['u'] . ' admin=' . (!empty($u['adm']) ? 1 : 0));
    mp_respond([
        'ok'    => true,
        'bound' => true,
        'token' => $token,
        'user'  => [
            'id'    => (int)$u['id'],
            'name'  => wx_display_name($u),
            'admin' => !empty($u['adm']) ? 1 : 0,
        ],
    ]);
}

/* ================= 以下接口均需 Bearer JWT ================= */
$auth = mp_auth();
if (!$auth) mp_fail('未登录或登录已过期，请重新进入小程序', 401);
$openid = (string)$auth['op'];

/* ---------- bind：绑定码绑定网站账号 ---------- */
if ($action === 'bind' && $method === 'POST') {
    $code = trim((string)($body['code'] ?? ''));
    if ($code === '') mp_fail('请输入绑定码');
    $r = mp_link_consume($code);
    if (!is_int($r)) {
        $msgs = [
            'invalid' => '绑定码不存在，请检查是否输入正确',
            'expired' => '绑定码已过期，请在网站个人中心重新生成',
            'locked'  => '绑定码错误次数过多已失效，请在网站重新生成',
        ];
        mp_log('[BIND] 失败 openid=' . substr($openid, 0, 10) . ' code=' . $code . ' err=' . $r);
        mp_fail($msgs[$r] ?? '绑定失败', 400, ['errcode' => $r]);
    }
    $uid = $r;
    $users = wx_load_users();
    // openid 已绑到别的账号？
    $exist = mp_index_by_mpid($users, $openid);
    if ($exist >= 0 && (int)$users['users'][$exist]['id'] !== $uid) {
        mp_fail('该微信已绑定账号「' . wx_display_name($users['users'][$exist]) . '」，请先在小程序里解绑后再操作');
    }
    $idx = wx_index_by_id($users, $uid);
    if ($idx < 0) mp_fail('要绑定的账号不存在', 404);
    mp_attach($users, $idx, $openid);
    if (!wx_save_users($users)) mp_fail('保存失败，请稍后重试', 500);
    $u = $users['users'][$idx];
    $token = mp_jwt_issue($uid, !empty($u['adm']), $openid);
    mp_log('[BIND] 成功 uid=' . $uid . ' openid=' . substr($openid, 0, 10) . '...');
    mp_respond([
        'ok'    => true,
        'bound' => true,
        'token' => $token,
        'user'  => ['id' => (int)$u['id'], 'name' => wx_display_name($u), 'admin' => !empty($u['adm']) ? 1 : 0],
    ]);
}

/* ---------- unbind ---------- */
if ($action === 'unbind' && $method === 'POST') {
    $users = wx_load_users();
    $idx = mp_index_by_mpid($users, $openid);
    if ($idx < 0) mp_fail('当前微信未绑定任何账号');
    $name = wx_display_name($users['users'][$idx]);
    mp_detach($users, $idx);
    if (!wx_save_users($users)) mp_fail('保存失败，请稍后重试', 500);
    $token = mp_jwt_issue(0, 0, $openid);
    mp_log('[UNBIND] uid=' . (int)$users['users'][$idx]['id'] . ' name=' . $name);
    mp_respond(['ok' => true, 'bound' => false, 'token' => $token]);
}

/* ---------- me ---------- */
if ($action === 'me' && $method === 'GET') {
    $users = wx_load_users();
    $idx = mp_index_by_mpid($users, $openid);
    if ($idx < 0) mp_respond(['ok' => true, 'bound' => false]);
    $u = $users['users'][$idx];
    mp_respond([
        'ok'    => true,
        'bound' => true,
        'user'  => [
            'id'     => (int)$u['id'],
            'name'   => wx_display_name($u),
            'admin'  => !empty($u['adm']) ? 1 : 0,
            'wx'     => wx_user_wx($u),
        ],
    ]);
}

/* ---------- proxy：代理转发白名单业务接口 ---------- */
if ($action === 'proxy') {
    $target = mp_target_allowed(isset($_GET['target']) ? (string)$_GET['target'] : '');
    if ($target === null) mp_fail('目标接口不在白名单内', 403);

    // 未绑定账号的 token（uid=0）不允许调用业务接口
    if ((int)$auth['uid'] <= 0) mp_fail('请先绑定网站账号', 401);

    // 上游 query：网关自己的参数除外，其余原样转发（action 会转发给上游业务接口）
    $reserved = ['mpa', 'target'];
    $q = [];
    foreach ($_GET as $k => $v) {
        if (in_array($k, $reserved, true)) continue;
        if (is_array($v)) { foreach ($v as $vv) $q[] = rawurlencode($k) . '[]=' . rawurlencode((string)$vv); }
        else $q[] = rawurlencode($k) . '=' . rawurlencode((string)$v);
    }

    list($cName, $cSid) = mp_bridge_session((int)$auth['uid'], !empty($auth['adm']));
    $out = mp_forward($target, $method, implode('&', $q), $method === 'POST' ? (string)file_get_contents('php://input') : '', $cName, $cSid);
    http_response_code($out['status']);
    header('Content-Type: ' . $out['ctype']);
    echo $out['body'];
    exit;
}

mp_fail('未知 action', 404);
